'use strict';
const planning = typeof journalPlanning === 'undefined' ? require('./planning.cjs') : journalPlanning;

const START = '<!-- mt4-journal:auto:start -->';
const END = '<!-- mt4-journal:auto:end -->';
const TYPES = new Set(['buy', 'sell', 'buy_limit', 'sell_limit', 'buy_stop', 'sell_stop', 'balance', 'credit', 'unknown']);
const TRADES = new Set(['buy', 'sell']);
const PENDING = new Set(['buy_limit', 'sell_limit', 'buy_stop', 'sell_stop']);
const ORDER_FIELDS = ['ticket', 'type', 'symbol', 'lots', 'open_time', 'close_time', 'open_price', 'close_price', 'stop_loss', 'take_profit', 'profit', 'commission', 'swap', 'comment', 'magic'];
const DEFAULT_ZONE = 'UTC';
const TRUSTED_CELL = Symbol('mt4-journal-internal-markdown');

function fail(message) { throw new Error(`MT4 数据无效：${message}`); }
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} 必须是对象`);
}
function string(value, label, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) fail(`${label} 必须是${allowEmpty ? '' : '非空'}字符串`);
}
function number(value, label, { integer = false, min = -Infinity, max = Infinity } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || value < min || value > max) fail(`${label} 不是合法数字`);
}
function epoch(value, label, positive = false) {
  number(value, label, { integer: true, min: positive ? 1 : 0, max: 253402300799 });
}
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function serverDate(value) { return new Date(value * 1000).toISOString().slice(0, 10); }
function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new Error('日期必须是有效的 YYYY-MM-DD');
  return day;
}

function dateKey(epochSeconds, timeZone = DEFAULT_ZONE) {
  epoch(epochSeconds, '时间戳');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(epochSeconds * 1000));
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function todayKey(timeZone = DEFAULT_ZONE) { return dateKey(Math.floor(Date.now() / 1000), timeZone); }

function parseSnapshot(text) {
  if (typeof text !== 'string') fail('输入必须是 JSON 文本');
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (error) { fail(`JSON 不完整或无法解析（${error.message}）`); }
  object(data, '快照');
  if (data.schema_version !== 1) fail('不支持的 schema_version');
  if (data.complete !== true) fail('快照未完整写入');
  object(data.source, 'source');
  for (const key of ['id', 'terminal_id', 'login', 'server', 'currency']) string(data.source[key], `source.${key}`);
  string(data.source.broker, 'source.broker', true);
  if (!['demo', 'live', 'contest', 'unknown'].includes(data.source.account_type)) fail('账户类型不合法');
  if (!/^\d+$/.test(data.source.login)) fail('source.login 必须以字符串保存数字账号');
  epoch(data.captured_at_utc, 'captured_at_utc', true);
  epoch(data.server_time, 'server_time', true);
  if (data.server_utc_offset_minutes !== null) number(data.server_utc_offset_minutes, 'server_utc_offset_minutes', { integer: true, min: -840, max: 840 });
  if (data.connected !== undefined && typeof data.connected !== 'boolean') fail('connected 必须是布尔值');
  object(data.history, 'history');
  for (const key of ['lookback_days', 'loaded_count', 'exported_count']) number(data.history[key], `history.${key}`, { integer: true, min: 0 });
  epoch(data.history.earliest_close_time, 'history.earliest_close_time');
  if (data.history.loaded_count < data.history.exported_count) fail('导出历史数超过已加载历史数');
  if (!Array.isArray(data.orders)) fail('orders 必须是数组');
  if (!Array.isArray(data.warnings) || data.warnings.some(warning => typeof warning !== 'string')) fail('warnings 必须是字符串数组');
  const tickets = new Set();
  for (const order of data.orders) {
    object(order, '订单');
    for (const key of ORDER_FIELDS) if (!Object.hasOwn(order, key)) fail(`订单缺少 ${key}`);
    if (order.observed_period !== undefined && ![60, 240, 1440].includes(order.observed_period)) fail('不支持的观测周期');
    string(order.ticket, 'ticket');
    if (!/^[0-9]+$/.test(order.ticket)) fail('ticket 必须是数字字符串');
    if (tickets.has(order.ticket)) fail(`同一来源票号重复：${order.ticket}`);
    tickets.add(order.ticket);
    if (!TYPES.has(order.type)) fail(`不支持的订单类型：${order.type}`);
    string(order.symbol, 'symbol', !TRADES.has(order.type) && !PENDING.has(order.type));
    string(order.comment, 'comment', true);
    for (const key of ['lots', 'open_price', 'close_price', 'stop_loss', 'take_profit']) number(order[key], key, { min: 0 });
    for (const key of ['profit', 'commission', 'swap']) number(order[key], key);
    number(order.magic, 'magic', { integer: true });
    epoch(order.open_time, 'open_time', true);
    epoch(order.close_time, 'close_time');
    if (order.close_time && order.close_time < order.open_time) fail(`票号 ${order.ticket} 的平仓时间早于开仓时间`);
    if ((TRADES.has(order.type) || PENDING.has(order.type)) && order.lots <= 0) fail(`票号 ${order.ticket} 的手数必须大于 0`);
  }
  const historicalCount = data.orders.filter(order => order.close_time > 0).length;
  if (historicalCount !== data.history.exported_count) fail('历史导出计数与订单行不符，拒绝半份快照');
  return data;
}

function settings(previous, options) {
  const dateBasis = options.dateBasis || (previous && previous.dateBasis) || 'server';
  if (!['server', 'local'].includes(dateBasis)) throw new Error('dateBasis 只支持 server 或 local');
  const timeZone = options.timeZone || (previous && previous.timeZone) || DEFAULT_ZONE;
  // Validate the zone even when using server dates.
  todayKey(timeZone);
  return { dateBasis, timeZone, startDate: validDay(options.startDate || (previous && previous.startDate) || todayKey(timeZone)) };
}
function recordDay(seconds, record, account, options) {
  if (!seconds) return null;
  const dateBasis = options.dateBasis || account.dateBasis || 'server';
  if (dateBasis === 'local') {
    const offset = record.observed_server_utc_offset_minutes;
    if (typeof offset === 'number' && Number.isFinite(offset)) return dateKey(seconds - offset * 60, options.timeZone || account.timeZone || DEFAULT_ZONE);
  }
  return serverDate(seconds);
}
function eventDay(snapshot, config) {
  return config.dateBasis === 'local' ? dateKey(snapshot.captured_at_utc, config.timeZone) : serverDate(snapshot.server_time);
}
function addDays(set, record) {
  if (record.openDay) set.add(record.openDay);
  if (record.closeDay) set.add(record.closeDay);
}
function rawOrder(order) { return Object.fromEntries(ORDER_FIELDS.map(field => [field, order[field]])); }
function sameIdentity(left, right) { return left.id === right.id && left.login === right.login && left.server === right.server; }
function countExisting(account, snapshot) { return snapshot.orders.filter(order => Object.hasOwn(account.records || {}, order.ticket)).length; }

// Retain only the amounts and timestamps required to reconcile a balance.
// Never create pre-journal notes, replay entries or trading statistics from these rows.
function rememberBeforeStart(account,snapshot,config){
  const prior=account.beforeJournal||{};
  for(const r of snapshot.orders){
    if(account.records[r.ticket]){delete prior[r.ticket];continue}
    if(!['balance','credit','buy','sell'].includes(r.type)||(!r.close_time&&TRADES.has(r.type)))continue;
    const day=recordDay(r.close_time||r.open_time,{observed_server_utc_offset_minutes:snapshot.server_utc_offset_minutes},account,config);
    if(day>=config.startDate)continue;
    const {type,open_time,close_time,profit,commission,swap}=r;
    prior[r.ticket]={type,open_time,close_time,profit,commission,swap};
  }
  if(Object.keys(prior).length)account.beforeJournal=prior;
  else delete account.beforeJournal;
}

function mergeSnapshot(previousAccountOrNull, input, options = {}) {
  // Revalidate object callers too; partial in-memory objects must never be accepted.
  const snapshot = parseSnapshot(JSON.stringify(input));
  const previous = previousAccountOrNull;
  if (previous && !sameIdentity(previous.source, snapshot.source)) throw new Error('快照来源与已保存账户的 id/server/login 不一致，拒绝合并');
  const config = settings(previous, options);
  const warnings = [...snapshot.warnings];
  if (config.dateBasis === 'local') warnings.push('本地日期根据每笔首次观察到的服务器时差估算；历史夏令时未经校准，不能视为准确 UTC。时差未知的订单保留服务器日期。');
  if (snapshot.server_utc_offset_minutes === null && config.dateBasis === 'local') warnings.push('本次服务器时差未知；新订单回退到服务器日期，不推算 UTC。');
  if (previous && snapshot.captured_at_utc < previous.captured_at_utc) {
    warnings.push('已忽略过期快照，保留较新账户数据。');
    return { account: copy(previous), inserted: 0, updated: 0, unchanged: countExisting(previous, snapshot), changedDays: [], warnings: [...new Set(warnings)] };
  }
  if (previous && snapshot.captured_at_utc === previous.captured_at_utc) {
    const differs = snapshot.orders.some(order => !previous.records[order.ticket] || ORDER_FIELDS.some(field => previous.records[order.ticket][field] !== order[field]));
    if (differs) warnings.push('已忽略同一采集秒内存在冲突的快照，避免覆盖先保存的数据。');
    const account=copy(previous);
    if(!previous.beforeJournal&&snapshot.server_time===previous.server_time&&
       snapshot.orders.every(r=>!previous.records[r.ticket]||ORDER_FIELDS.every(k=>previous.records[r.ticket][k]===r[k])))
      rememberBeforeStart(account,snapshot,config);
    return { account, inserted: 0, updated: 0, unchanged: countExisting(previous, snapshot), changedDays: [], warnings: [...new Set(warnings)] };
  }
  const account = previous ? copy(previous) : { schema_version: 1, source: copy(snapshot.source), records: {} };
  Object.assign(account, config, {
    source: copy(snapshot.source), captured_at_utc: snapshot.captured_at_utc,
    server_time: snapshot.server_time, server_utc_offset_minutes: snapshot.server_utc_offset_minutes,
    connected: snapshot.connected ?? null, history: copy(snapshot.history),
    planning: planning.snapshot(snapshot),
    lastSnapshotSourceMeta: { ...copy(snapshot.source), captured_at_utc: snapshot.captured_at_utc, connected: snapshot.connected ?? null },
    lastSnapshotWarnings: [...snapshot.warnings]
  });
  if(account.planning)account.lastBalanceCheck={value:account.planning.balance,at:account.server_time};
  else if(!account.lastBalanceCheck&&previous?.planning)
    account.lastBalanceCheck={value:previous.planning.balance,at:previous.server_time};
  const changedDays = new Set();
  let inserted = 0, updated = 0, unchanged = 0;
  const observationDay = eventDay(snapshot, config);
  for (const order of snapshot.orders) {
    let record = account.records[order.ticket];
    if (!record) {
      const candidate = { ...rawOrder(order), observed_server_utc_offset_minutes: snapshot.server_utc_offset_minutes };
      if (order.observed_period) candidate.observed_period = order.observed_period;
      candidate.openDay = recordDay(order.open_time, candidate, account, config);
      candidate.closeDay = recordDay(order.close_time, candidate, account, config);
      const active = !order.close_time && (TRADES.has(order.type) || PENDING.has(order.type));
      if (!active && candidate.openDay < config.startDate && (!candidate.closeDay || candidate.closeDay < config.startDate)) continue;
      record = {
        ...candidate, first_seen_at: snapshot.captured_at_utc, first_seen_server_time: snapshot.server_time, last_seen_at: snapshot.captured_at_utc, last_seen_server_time: snapshot.server_time,
        detected_open_at: !order.close_time && TRADES.has(order.type) ? snapshot.captured_at_utc : null,
        detected_close_at: order.close_time ? snapshot.captured_at_utc : null,
        initial_stop_observed: { value: order.stop_loss, observed_at_utc: snapshot.captured_at_utc, guaranteed_initial: false },
        orderChanges: []
      };
      account.records[order.ticket] = record;
      inserted++;
      addDays(changedDays, record);
      if (active) changedDays.add(observationDay);
      continue;
    }
    if (order.observed_period && !record.observed_period) {
      record.observed_period = order.observed_period;
      addDays(changedDays, record);
    }
    const changes = {};
    for (const field of ORDER_FIELDS) if (record[field] !== order[field]) changes[field] = { from: record[field], to: order[field] };
    record.last_seen_at = snapshot.captured_at_utc;
    record.last_seen_server_time = snapshot.server_time;
    if (!Object.keys(changes).length) { unchanged++; continue; }
    // The daily report does not show live mark-to-market values. Keep those values in
    // the in-memory account, but avoid making cloud-backed diary files dirty per tick.
    if (!record.close_time && !order.close_time && (TRADES.has(order.type) || PENDING.has(order.type)) && Object.keys(changes).every(field => field === 'profit' || field === 'close_price')) {
      Object.assign(record, rawOrder(order));
      unchanged++;
      continue;
    }
    addDays(changedDays, record);
    const wasClosed = !!record.close_time;
    const wasPending = PENDING.has(record.type);
    Object.assign(record, rawOrder(order));
    record.openDay = recordDay(record.open_time, record, account, config);
    record.closeDay = recordDay(record.close_time, record, account, config);
    if (!wasClosed && record.close_time) record.detected_close_at = snapshot.captured_at_utc;
    if (wasPending && TRADES.has(record.type) && !record.detected_open_at) record.detected_open_at = snapshot.captured_at_utc;
    const meaningful = { ...changes };
    delete meaningful.profit;
    // MT4 can expose the current quote as an open position's ClosePrice.
    if (!wasClosed && !record.close_time) delete meaningful.close_price;
    if (Object.keys(meaningful).length) {
      let kind = 'modified';
      if (!wasClosed && record.close_time) kind = 'closed';
      else if (wasPending && TRADES.has(record.type)) kind = 'opened';
      else if (changes.lots) kind = 'volume';
      else if (changes.stop_loss || changes.take_profit) kind = 'risk';
      const effectiveDay = kind === 'closed' ? record.closeDay : kind === 'opened' ? record.openDay : observationDay;
      record.orderChanges.push({ at_utc: snapshot.captured_at_utc, server_time: snapshot.server_time, day: effectiveDay, kind, changes: meaningful });
      // Keep the full small state-change history; dropping events would make historical reconstruction unsafe.
      changedDays.add(effectiveDay);
    }
    addDays(changedDays, record);
    // Floating P&L updates affect today's card, without producing a change-history event.
    if (!record.close_time) changedDays.add(observationDay);
    updated++;
  }
  rememberBeforeStart(account,snapshot,config);
  return { account, inserted, updated, unchanged, changedDays: [...changedDays].sort(), warnings: [...new Set(warnings)] };
}

function escape(value) { return String(value ?? '').replace(/\\/g, '\\\\').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' '); }
function trustedCell(text) { return { [TRUSTED_CELL]: true, text }; }
function tableCell(value) { return value && value[TRUSTED_CELL] ? value.text.replace(/\|/g, '\\|') : escape(value); }
function fixed(value, places = 2) { return Number(value).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: false }); }
function rawTime(value) { return value ? new Date(value * 1000).toISOString().replace('T', ' ').slice(0, 19) : '—'; }
function net(order) { return order.profit + order.commission + order.swap; }
function orderType(type) { return ({ buy: '买入', sell: '卖出', buy_limit: '买入限价', sell_limit: '卖出限价', buy_stop: '买入止损挂单', sell_stop: '卖出止损挂单', balance: '资金流水', credit: '信用调整', unknown: '未知' })[type] || type; }
function accountType(type) { return ({ demo: '模拟', live: '实盘', contest: '竞赛', unknown: '类型未知' })[type] || '类型未知'; }
function accountLabel(type) { return ({ demo: '模拟账户', live: '实盘账户', contest: '竞赛账户', unknown: '待确认账户' })[type] || '待确认账户'; }
function warningText(code) {
  return ({
    history_loaded_scope_only: '仅包含 MT4 当前已加载的历史；需要补录时请先在账户历史选择相应范围。',
    stop_loss_is_observed: '止损值来自采集时点，不保证是进场时的最初计划。',
    server_time_is_last_quote: '服务器时间取自终端最近报价，休市时可能停止前进。',
    server_utc_offset_is_observed: '保留服务器原始时间，不用当前时差推算历史夏令时。',
    terminal_disconnected: '采集时终端未连接，数据可能尚未补齐。',
    server_utc_offset_unavailable: '本次无法确认服务器时差，日记仍按服务器日期归档。',
    loaded_history_empty: '终端当前未加载历史记录，请检查账户历史的时间范围。',
    loaded_history_does_not_reach_lookback: '已加载历史没有覆盖全部回看天数，可能是新账号或历史范围尚未展开。',
    history_row_without_close_time: '有无法确认结束时间的历史行，已留待下次核对。',
    unknown_order_type: '出现未识别的订单类型，请对照 MT4 核对。'
  })[code] || code;
}
function accountArray(accounts) {
  if (Array.isArray(accounts)) return accounts;
  if (accounts && accounts.source && accounts.records) return [accounts];
  return Object.values(accounts || {});
}
function rowsTable(headers, rows) {
  if (!rows.length) return '无。';
  return [`| ${headers.map(escape).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.map(tableCell).join(' | ')} |`)].join('\n');
}
function positionStatus(record, day, account, config, pending = false) {
  const closedDay = recordDay(record.close_time, record, account, config);
  if (closedDay === day) return pending ? '当天结束挂单' : '当天平仓';
  if (closedDay && closedDay > day) return pending ? '该日日终挂单未结束（据成交时间重建）' : '该日日终仍持有（据成交时间重建）';
  const accountDay = config.dateBasis === 'local' ? dateKey(account.captured_at_utc, config.timeZone) : serverDate(account.server_time);
  let seenDay = null;
  if (config.dateBasis === 'local' && record.last_seen_at) seenDay = dateKey(record.last_seen_at, config.timeZone);
  else if (record.last_seen_server_time) seenDay = serverDate(record.last_seen_server_time);
  else if (typeof record.observed_server_utc_offset_minutes === 'number' && record.last_seen_at) seenDay = serverDate(record.last_seen_at + record.observed_server_utc_offset_minutes * 60);
  else if (record.first_seen_server_time) seenDay = serverDate(record.first_seen_server_time);
  const coverageDay = seenDay && seenDay < accountDay ? seenDay : accountDay;
  if (day < coverageDay && account.connected === true) return pending ? '该日日终仍为挂单（据后续采集重建）' : '该日日终仍持有（据后续采集重建）';
  const observation = pending ? '截至该账号最后采集尚未确认挂单结束' : '截至该账号最后采集尚未确认平仓';
  return `${observation}；${day > coverageDay ? '采集日期后的状态未核对' : '该日日终状态未核对'}`;
}
function asOf(record, day, account, config) {
  const result = { ...record };
  const events = record.orderChanges || [];
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].day > day) for (const [field, change] of Object.entries(events[i].changes || {})) result[field] = change.from;
  }
  // Even a first-ever import may already contain a later close. Its future result
  // must not be rendered as the historical day's then-current position state.
  if (recordDay(result.close_time, record, account, config) > day) {
    result.close_time = 0;
    result.close_price = 0;
  }
  let observedDay = null;
  if (config.dateBasis === 'local') observedDay = dateKey(record.first_seen_at, config.timeZone);
  else if (record.first_seen_server_time) observedDay = serverDate(record.first_seen_server_time);
  else if (typeof record.observed_server_utc_offset_minutes === 'number') observedDay = serverDate(record.first_seen_at + record.observed_server_utc_offset_minutes * 60);
  if (!observedDay || day < observedDay) {
    result._historicalStateUnknown = true;
    result.stop_loss = '未采集';
    result.take_profit = '未采集';
  }
  return result;
}
function renderDailyData(day, accounts, options = {}) {
  validDay(day);
  const lines = [START, '', `## MT4 自动交易数据 · ${day}`, '', '> 此区域由插件维护。人工记录请写在区域外。金额按账户币种分别列示，不跨币种相加。', '> 表内时间均为 MT4 原始服务器时间；已平仓统计只反映已实现结果，不代表完整账户权益或盘中风险。'];
  const list = accountArray(accounts);
  if (!list.length) lines.push('', '尚未收到 MT4 采集记录。请先启用采集器并核对连接；这里没有数据不代表没有交易。');
  for (const account of list) {
    if (!account || !account.source || !account.records) continue;
    const source = account.source;
    const alias = (options.accountAliases || {})[source.id] || `${source.broker || source.server} · ${source.login}`;
    const config = { dateBasis: options.dateBasis || account.dateBasis || 'server', timeZone: options.timeZone || account.timeZone || DEFAULT_ZONE };
    const records = Object.values(account.records);
    const days = record => ({ open: recordDay(record.open_time, record, account, config), close: recordDay(record.close_time, record, account, config) });
    const dayLinks = record => {
      const value = days(record);
      const folder = options.dailyFolder ? `${String(options.dailyFolder).replace(/[\[\]\r\n|]/g, '').replace(/\/$/, '')}/` : '';
      const link = (key, label) => key ? `[[${folder}${key}|${label} ${key}]]` : '';
      return trustedCell([link(value.open, '开仓日'), link(value.close, '平仓日')].filter(Boolean).join(' · '));
    };
    const opened = records.filter(record => TRADES.has(record.type) && days(record).open === day);
    const closed = records.filter(record => TRADES.has(record.type) && record.close_time && days(record).close === day);
    const flows = records.filter(record => ['balance', 'credit'].includes(record.type) && (days(record).close || days(record).open) === day);
    const pending = [], carried = [];
    for (const record of records) {
      const historical = asOf(record, day, account, config);
      const { open, close } = days(historical);
      if (PENDING.has(historical.type) && open <= day && (!close || close > day)) pending.push({ record, historical });
      if (TRADES.has(historical.type) && open < day && (!close || close >= day)) carried.push({ record, historical });
    }
    const changes = records.flatMap(record => (record.orderChanges || []).filter(change => change.day === day).map(change => ({ record, change })));
    lines.push('', `### ${escape(alias)} · ${accountType(source.account_type)}`, '', `账户：${escape(source.login)}；服务器：${escape(source.server)}；币种：${escape(source.currency)}。`, `该快照采集于 ${rawTime(account.captured_at_utc)} UTC；该快照连接状态：${account.connected === true ? '在线' : account.connected === false ? '未连接' : '未知'}。`, '来源：MT4 已保存快照。账户切换后旧账户仍显示缓存；这里的状态和金额不代表账户当前的实时状态。');
    if (config.dateBasis === 'server') lines.push('归档日期：服务器日期。');
    else lines.push('归档日期：本地日期估算。使用各订单首次观察的服务器时差；历史夏令时未经校准，时差未知时保留服务器日期。');
    if (account.history) lines.push(`历史覆盖：终端已加载 ${account.history.loaded_count} 行，本次导出 ${account.history.exported_count} 行；采集回看 ${account.history.lookback_days} 天（0 表示全部）；未出现的旧订单不会被自动判为平仓。`);
    for (const warning of account.lastSnapshotWarnings || []) lines.push(`> 采集提醒：${escape(warningText(warning))}`);
    if (!records.length) lines.push('', `**${accountLabel(source.account_type)} ${escape(source.login)}：截至该快照，未读取到成交/持仓记录。**`, '这里仅说明已采集记录为空，不据此推断账户余额或是否入金。');
    lines.push('', `当日已平仓 ${closed.length} 笔；净盈亏 **${fixed(closed.reduce((sum, record) => sum + net(record), 0))} ${escape(source.currency)}**（profit + commission + swap；不含资金流水和未平仓盈亏）。`);
    const tradeRows = list => list.sort((a, b) => a.open_time - b.open_time || a.ticket.localeCompare(b.ticket)).map(record => {
      const historical = asOf(record, day, account, config);
      return [record.ticket, record.symbol, orderType(historical.type), historical.lots, rawTime(historical.open_time), rawTime(historical.close_time), historical.open_price, historical.close_time ? historical.close_price : positionStatus(record, day, account, config), historical.stop_loss, historical.take_profit, dayLinks(record)];
    });
    lines.push('', '#### 当日开仓 · 按该日状态重建', '', rowsTable(['票号', '品种', '方向', '手数', '开仓（服务器）', '平仓（服务器）', '开仓价', '平仓价/状态', '止损', '止盈', '关联日记'], tradeRows(opened)));
    lines.push('', '#### 当日平仓 · 已实现', '', rowsTable(['票号', '品种', '方向', '手数', '开仓（服务器）', '平仓（服务器）', 'Profit', 'Commission', 'Swap', `净额 ${source.currency}`, '关联日记'], closed.sort((a, b) => a.close_time - b.close_time).map(record => [record.ticket, record.symbol, orderType(record.type), record.lots, rawTime(record.open_time), rawTime(record.close_time), fixed(record.profit), fixed(record.commission), fixed(record.swap), fixed(net(record)), dayLinks(record)])));
    lines.push('', '#### 资金流水 · 不计入交易盈亏', '', rowsTable(['票号', '类型', '原始服务器时间', `金额 ${source.currency}`, '备注'], flows.map(record => [record.ticket, orderType(record.type), rawTime(record.close_time || record.open_time), fixed(net(record)), record.comment])));
    lines.push('', '#### 待处理挂单 · 历史或最后采集状态', '', rowsTable(['票号', '品种', '类型', '手数', '挂单时间（服务器）', '委托价', '止损', '止盈', '确认范围'], pending.map(({ record, historical }) => [historical.ticket, historical.symbol, orderType(historical.type), historical.lots, rawTime(historical.open_time), historical.open_price, historical.stop_loss, historical.take_profit, positionStatus(record, day, account, config, true)])));
    lines.push('', '#### 跨日订单 · 已知持仓区间或最后采集记录', '', rowsTable(['票号', '品种', '方向', '手数', '开仓（服务器）', '该日状态及确认范围'], carried.map(({ record, historical }) => [historical.ticket, historical.symbol, orderType(historical.type), historical.lots, rawTime(historical.open_time), positionStatus(record, day, account, config)])));
    if (changes.length) lines.push('', '#### 订单变化 · 观察记录', '', rowsTable(['票号', '观察时间 UTC', '变化'], changes.map(({ record, change }) => [record.ticket, rawTime(change.at_utc), Object.entries(change.changes).map(([field, value]) => `${field}: ${value.from} → ${value.to}`).join('；')])));
    lines.push('', '> 止损首次捕获值不保证是最初止损。早于首次采集的历史日，开平仓区间可按成交时间重建，但当时手数变化、止损止盈状态不完整；未采集的 SL/TP 显示“未采集”。未采集到的盘中修改、行情路径及历史浮动盈亏无法从成交摘要还原。');
  }
  lines.push('', END);
  return lines.join('\n');
}

function markerCount(text, marker) { return text.split(marker).length - 1; }
function validateBlock(block) {
  if (typeof block !== 'string' || markerCount(block, START) !== 1 || markerCount(block, END) !== 1 || block.indexOf(START) > block.indexOf(END)) throw new Error('自动数据块缺失、重复或标记顺序不合法');
  if (block.slice(0, block.indexOf(START)).trim() || block.slice(block.indexOf(END) + END.length).trim()) throw new Error('自动数据块之外存在内容，拒绝替换');
}
function replaceManagedBlock(existing, block) {
  if (typeof existing !== 'string') throw new Error('原笔记必须是文本');
  validateBlock(block);
  if (markerCount(existing, START) !== 1 || markerCount(existing, END) !== 1 || existing.indexOf(START) > existing.indexOf(END)) throw new Error('原笔记自动区标记缺失或重复；为保护人工内容，拒绝覆盖');
  const begin = existing.indexOf(START), end = existing.indexOf(END) + END.length;
  return existing.slice(0, begin) + block.trim() + existing.slice(end);
}
function createDailyNote(day, autoBlock, options = {}) {
  validDay(day);
  validateBlock(autoBlock);
  const selected = options.account || options.source;
  const source = selected && (selected.source || selected);
  let accountFields = '', title = `${day} · 交易日记`, identity = '';
  if (source) {
    object(source, '日记账户');
    string(source.login, '日记账户 login');
    if (!/^\d+$/.test(source.login)) fail('日记账户 login 必须是数字字符串');
    string(source.server, '日记账户 server');
    if (!['demo', 'live', 'contest', 'unknown'].includes(source.account_type)) fail('日记账户类型不合法');
    const label = accountLabel(source.account_type);
    const name = selected.journalFolderName || `${label}-${source.login}`;
    const fields = {
      account_login: source.login,
      account_type: source.account_type,
      account_server: source.server,
      account_name: name
    };
    if (source.id) fields.account_id = source.id;
    // JSON string literals are valid quoted YAML scalars and prevent account
    // identifiers (including leading zeroes) from being read as numbers.
    accountFields = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(String(value))}`).join('\n') + '\n';
    title = `${day} · ${label} ${source.login} 交易日记`;
    identity = `所属账户：**${label} ${escape(source.login)}**；服务器：${escape(source.server)}。\n\n`;
  }
  return `---\ndate: ${day}\n${accountFields}tags:\n  - 领域/金融\n  - 类型/交易日记\n---\n\n# ${title}\n\n${identity}${autoBlock.trim()}\n\n## 盘中速记\n\n<!-- 不指定订单号的速记写在这里；指定订单号会写到当天对应交易下。 -->\n\n## 今天的整体观察\n\n<!-- 可留空。 -->\n`;

}

function reviewAccount(account) {
  object(account, '逐笔日志账户');
  object(account.source, '逐笔日志 source');
  const source = account.source;
  string(source.login, '逐笔日志 login');
  if (!/^\d+$/.test(source.login)) fail('逐笔日志账号必须是数字字符串');
  for (const key of ['id', 'server', 'currency']) string(source[key], `逐笔日志 ${key}`);
  if (!['demo', 'live', 'contest', 'unknown'].includes(source.account_type)) fail('逐笔日志账户类型不合法');
  return source;
}
function reviewTrade(record) {
  object(record, '逐笔交易');
  string(record.ticket, '逐笔交易 ticket');
  if (!/^\d+$/.test(record.ticket)) fail('逐笔交易票号必须是数字字符串');
  if (!TRADES.has(record.type)) fail('只有已成交的买入或卖出订单建立逐笔复盘');
  string(record.symbol, '逐笔交易 symbol');
  epoch(record.open_time, '逐笔交易 open_time', true);
  epoch(record.close_time, '逐笔交易 close_time');
  for (const key of ['lots', 'open_price', 'close_price', 'stop_loss', 'take_profit']) number(record[key], `逐笔交易 ${key}`, { min: 0 });
  for (const key of ['profit', 'commission', 'swap']) number(record[key], `逐笔交易 ${key}`);
  return record;
}
function reviewConfig(account, options) {
  return { dateBasis: options.dateBasis || account.dateBasis || 'server', timeZone: options.timeZone || account.timeZone || DEFAULT_ZONE };
}
function reviewFolder(value) {
  string(value, '日志链接目录');
  const folder = value.replace(/\/+$/, '');
  if (!folder || folder.startsWith('/') || /^[A-Za-z]:/.test(folder) || /[\[\]|\r\n\u0000-\u001f]/.test(folder)
      || folder.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('日志链接目录必须是库内有效相对目录');
  return folder;
}
function reviewFolders(account, options) {
  const source = reviewAccount(account);
  const daily = reviewFolder(options.dailyFolder || `交易日志/${account.journalFolderName || `${accountLabel(source.account_type)}-${source.login}`}`);
  return { daily, trades: reviewFolder(options.tradeFolder || daily + '/逐笔日志') };
}
function reviewDayLinks(record, account, options) {
  const config = reviewConfig(account, options), folder = reviewFolders(account, options).daily;
  const open = recordDay(record.open_time, record, account, config), close = recordDay(record.close_time, record, account, config);
  return [`[[${folder}/${open}|开仓日 ${open}]]`, close ? `[[${folder}/${close}|平仓日 ${close}]]` : ''].filter(Boolean).join(' · ');
}

function renderTradeData(record, account, options = {}) {
  const source = reviewAccount(account);
  reviewTrade(record);
  const closed = record.close_time > 0;
  const lines = [START, '', '## 交易事实 · 自动更新', '',
    `- 所属账号：**${accountLabel(source.account_type)} ${escape(source.login)}**；服务器：${escape(source.server)}。`,
    `- 票号：**${escape(record.ticket)}**；品种：**${escape(record.symbol)}**；方向：**${orderType(record.type)}**；手数：**${record.lots}**。`,
    `- 状态：${closed ? '已平仓' : '未平仓（截至最后观察，后续状态以采集结果为准）'}。`,
    `- 开仓：${rawTime(record.open_time)}，成交价 **${record.open_price}**。`,
    `- 平仓：${closed ? `${rawTime(record.close_time)}，成交价 **${record.close_price}**。` : '尚未确认平仓。'}`,
    `- 当前止损：${record.stop_loss}；当前止盈：${record.take_profit}（采集时值，非保证初始计划）。`];
  if (closed) lines.push(`- 已实现净盈亏：**${fixed(net(record))} ${escape(source.currency)}**（成交盈亏 ${fixed(record.profit)} ＋ 佣金 ${fixed(record.commission)} ＋ 隔夜费 ${fixed(record.swap)}）。`);
  else lines.push('- 已实现净盈亏：尚未确认平仓，不计入已实现结果。');
  if (record.initial_stop_observed && typeof record.initial_stop_observed.value === 'number') {
    const observed = record.initial_stop_observed;
    lines.push(`- 首次捕获止损：${observed.value}${observed.observed_at_utc ? `；观察时间 ${rawTime(observed.observed_at_utc)} UTC` : ''}。这只是首次捕获值，不保证是进场时的原始止损。`);
  }
  lines.push(`- 关联日记：${reviewDayLinks(record, account, options)}。`, '', '> 上述开平仓时刻为 MT4 原始服务器时间。成交数据不能单独说明当时的判断、情绪或盈亏原因；未记下的信息请保留未知。');
  const changes = (record.orderChanges || []).filter(change => change && change.changes && Object.keys(change.changes).length);
  if (changes.length) {
    const labels = { lots: '手数', stop_loss: '止损', take_profit: '止盈', close_time: '平仓时间', close_price: '平仓价', open_time: '开仓时间', open_price: '开仓价', commission: '佣金', swap: '隔夜费', type: '订单类型', symbol: '品种', comment: '备注' };
    lines.push('', '> [!info]- 已观察到的订单变化');
    for (const change of changes) {
      const detail = Object.entries(change.changes).map(([key, value]) => `${labels[key] || key}：${escape(value.from)} → ${escape(value.to)}`).join('；');
      lines.push(`> - ${change.at_utc ? rawTime(change.at_utc) + ' UTC' : '观察时间未知'} · ${detail}`);
    }
    lines.push('> 这里只列采集到的变化，不代表完整盘中路径；改变的理由由你补充。');
  }
  lines.push('', END);
  return lines.join('\n');
}

function createTradeNote(record, account, autoBlock, options = {}) {
  const source = reviewAccount(account);
  reviewTrade(record);
  validateBlock(autoBlock);
  const config = reviewConfig(account, options);
  const metadata = {
    account_id: source.id, account_login: source.login, account_type: source.account_type,
    account_server: source.server, account_name: account.journalFolderName || `${accountLabel(source.account_type)}-${source.login}`,
    ticket: record.ticket, symbol: record.symbol, direction: record.type,
    open_date: recordDay(record.open_time, record, account, config), close_date: recordDay(record.close_time, record, account, config),
    review_status: '待复盘'
  };
  const yaml = Object.entries(metadata).map(([key, value]) => `${key}: ${value === null ? 'null' : JSON.stringify(String(value))}`).join('\n');
  return `---\n${yaml}\ntags:\n  - 领域/金融\n  - 类型/逐笔复盘\n---\n\n# #${record.ticket} · ${escape(record.symbol)} ${orderType(record.type)}\n\n所属账号：**${accountLabel(source.account_type)} ${escape(source.login)}**。\n\n记录时间：进场时 / 持仓中 / 离场后补记 / 事后回忆（待选择）。\n\n> 刚开始可以直接写“凭感觉”“没有提前计划”“没记住”。不需要为了填完模板，事后补出一套当时没有的逻辑。\n\n${autoBlock.trim()}\n\n## 我为什么进场\n\n当时看到了什么，让我决定买入或卖出？看的哪个时间周期？参考了谁，还是凭感觉？\n\n> 我的记录：\n\n## 进场前准备怎样退出\n\n什么情况说明判断错了？最初准备在哪里止损、在哪里或什么情况下退出？当时没有想好，可以写“没有提前计划”。\n\n> 我的记录：\n\n## 持仓中改变了什么\n\n有没有移动止损、改变目标、加减仓或想提前走？具体改了什么，为什么改？没有改变可以写“没改”，不据此假定事先有计划。\n\n> 我的记录：\n\n## 盘中速记\n\n<!-- 在这里写下当时的操作和理由。 -->\n\n## 为什么结束这笔交易\n\n是止损、止盈，还是手动平仓？如果手动，是什么促使我按下平仓？还没结束可以先留空。\n\n> 我的记录：\n\n## 执行与原计划的差别\n\n哪些符合当时计划，哪些是临时改变？情绪如果影响了决策，具体影响了哪个动作？没有原计划，就如实写“暂时无法对照”。\n\n> 我的记录：\n\n## 留下一个待验证的问题\n\n这一笔让我想继续检查什么？先留一个具体问题，用后续交易验证，不急着把一次结果写成规律。\n\n> 待验证的问题：\n\n## 截图\n\n### 进场时\n\n<!-- 当时没截图可以留空；后来补图请标“事后回看”，不能当作进场时已知的信息。 -->\n\n### 离场时\n\n<!-- 可贴离场截图；事后补图同样注明。 -->\n`;
}

function renderDailyIndex(day, account, options = {}) {
  validDay(day);
  const source = reviewAccount(account), config = reviewConfig(account, options), folders = reviewFolders(account, options);
  const records = [...new Map(Object.values(account.records || {}).map(record => [record.ticket, record])).values()];
  const days = record => ({ open: recordDay(record.open_time, record, account, config), close: recordDay(record.close_time, record, account, config) });
  const trades = records.filter(record => TRADES.has(record.type));
  const opened = trades.filter(record => days(record).open === day);
  const closed = trades.filter(record => record.close_time && days(record).close === day);
  const related = trades.filter(record => {
    const value = days(record);
    return value.open === day || value.close === day || (record.orderChanges || []).some(change => change.day === day)
      || (value.open < day && (!value.close || value.close >= day));
  }).sort((a, b) => a.open_time - b.open_time || a.ticket.localeCompare(b.ticket));
  const lines = [START, '', `## ${day} 逐笔复盘索引`, '',
    `所属账号：**${accountLabel(source.account_type)} ${escape(source.login)}**；服务器：${escape(source.server)}；币种：${escape(source.currency)}。`,
    `今日开仓 **${opened.length}** 笔；今日平仓 **${closed.length}** 笔。`,
    `今日已实现净盈亏：**${fixed(closed.reduce((sum, record) => sum + net(record), 0))} ${escape(source.currency)}**（仅计本日平仓的 profit + commission + swap，不含资金流水与未平仓盈亏）。`, '',
    '点击下面每笔交易，进入它自己的日志，填写当时想法、持仓变化与离场复盘。'];
  if (!related.length) lines.push('', '暂无本日相关交易，可以先记录今天的观察与计划。空账号也可以使用日记，不需要先发生交易。');
  else {
    lines.push('', '### 每笔交易');
    for (const record of related) {
      const value = days(record);
      let state;
      if (value.close === day) state = `已平仓 · 净额 **${fixed(net(record))} ${escape(source.currency)}**`;
      else if (value.close && value.close < day) state = `历史订单更新（${value.close} 已平仓；本日不重复计盈亏）`;
      else state = positionStatus(record, day, account, config);
      const clock = rawTime(record.open_time).slice(11);
      const label = `${clock} · #${record.ticket} ${escape(record.symbol)} ${orderType(record.type)}`;
      lines.push(`- [[${folders.trades}/${record.ticket}|${label}]] — ${state}。`);
    }
  }
  const flows = records.filter(record => ['balance', 'credit'].includes(record.type) && (days(record).close || days(record).open) === day);
  if (flows.length) {
    lines.push('', '### 资金流水 · 不计入交易盈亏');
    for (const record of flows.sort((a, b) => (a.close_time || a.open_time) - (b.close_time || b.open_time))) {
      lines.push(`- #${escape(record.ticket)} · ${orderType(record.type)} · ${rawTime(record.close_time || record.open_time)} · ${fixed(net(record))} ${escape(source.currency)}${record.comment ? ' · ' + escape(record.comment) : ''}。`);
    }
  }
  const pending = records.filter(record => PENDING.has(record.type) && days(record).open <= day && (!record.close_time || days(record).close > day));
  if (pending.length) {
    lines.push('', '### 尚未成交的挂单');
    for (const record of pending) lines.push(`- #${escape(record.ticket)} · ${escape(record.symbol)} ${orderType(record.type)} · ${positionStatus(record, day, account, config, true)}。`);
  }
  lines.push('', '> 数据以该账号最后收到的快照为准。账号切换后保留缓存，未确认的后续状态不能当作实时持仓。每笔日志以票号绑定，跨日仍链接到同一篇。', '', END);
  return lines.join('\n');
}

// The daily layout keeps facts in small, per-ticket managed blocks. Everything
// outside each block is the trader's editable text and screenshots.
function periodKey(source, record) { return [source.id, record.ticket, record.open_time].join('-'); }
// Only the trader's decision is stored. The outcome always follows the current net result.
const reviewLabels={
  follow:{win:'合格的盈利',loss:'合格的亏损',flat:'遵守 · 持平',open:'遵守交易系统'},
  break:{win:'危险的盈利',loss:'需要纠正的亏损',flat:'违反 · 持平',open:'违反交易系统'}
};
function tradeReview(source,record,settings={},choice=settings.tradeReviews?.[periodKey(source,record)]) {
  const verdict=choice==='follow'||choice==='break' ? choice:'';
  const amount=record.close_time ? Number(fixed(net(record))) : null;
  const outcome=amount===null?'open':amount>0?'win':amount<0?'loss':'flat';
  return {verdict,outcome,amount,label:verdict ? reviewLabels[verdict][outcome] : '',
    tone:verdict ? verdict+'-'+outcome : 'unmarked'};
}
function reviewSummary(source,records,settings) {
  const groups={unmarked:[],flat:[]};
  for(const verdict of ['follow','break'])for(const outcome of ['win','loss'])groups[verdict+'-'+outcome]=[];
  for(const r of records) {
    if (!TRADES.has(r.type)||!r.close_time) continue;
    const tag=tradeReview(source,r,settings);
    groups[tag.verdict && tag.outcome==='flat'?'flat':tag.tone].push(r);
  }
  return groups;
}
function tradeHeadline(record,source,options) {
  const outcome=record.close_time ? '已实现净盈亏：**'+fixed(net(record))+' '+escape(source.currency)+'**' : '尚未确认平仓，不计入已实现结果';
  const tag=tradeReview(source,record,options);
  return '**'+escape(record.symbol)+' · '+orderType(record.type)+' · '+record.lots+' 手**　·　'+outcome+
    (tag.label ? '　·　**'+tag.label+'**':'');
}

function tradePeriod(source, record, settings) {
  const manual = settings.replayPeriods?.[periodKey(source, record)];
  const observed = ({60:'H1',240:'H4',1440:'D1'})[record.observed_period];
  if (['H1','H4','D1'].includes(manual)) return { value:manual, label:'手动指定 ' + manual, manual:true };
  if (observed) return { value:observed, label:'首次发现持仓时为 ' + observed };
  return { value:'H1', label:'开仓周期未记录，默认显示 H1' };
}
function renderDailyTradeData(record, account, options = {}) {
  const source = reviewAccount(account);
  reviewTrade(record);
  const begin = `<!-- mt4-journal:trade:${record.ticket}:auto:start -->`;
  const end = `<!-- mt4-journal:trade:${record.ticket}:auto:end -->`;
  const closed = record.close_time > 0;
  // Plain Markdown remains usable in Source mode, exports and other editors.
  const facts = [
    tradeHeadline(record,source,options),
    `入场 **${record.open_price}**（${rawTime(record.open_time)}）` +
      (closed ? ` → 出场 **${record.close_price}**（${rawTime(record.close_time)}）` : ''),
    `最新采集止损：${record.stop_loss}　·　止盈：${record.take_profit}`,
  ];
  if (closed) facts.push(`成交盈亏 ${fixed(record.profit)}　·　佣金 ${fixed(record.commission)}　·　隔夜费 ${fixed(record.swap)}`);
  const plan=planning.book(options,account).find(p=>p.tickets.includes(record.ticket));
  if(plan)facts.push(planning.comparison(plan,account,reviewFolders(account,options).daily));
  return [begin, facts.join('  \n'),
    ...(closed ? [] : ['', '[选择周期](obsidian://mt4-replay?source=' + encodeURIComponent(source.id) +
      '&ticket=' + record.ticket + ') · ' + tradePeriod(source,record,options).label]),
    ...(closed ? ['', '```mt4-replay', JSON.stringify({
      source:source.id, ticket:record.ticket, close:record.close_time,
      period:options.mainFrame?.period || tradePeriod(source,record,options).value,
      at:options.mainFrame?.at || record.close_time, saved:!!options.mainFrame
    }), '```', ''] : []),
    end].join('\n');
}
function createDailyTradeSection(record, account, options = {}) {
  const block = renderDailyTradeData(record, account, options);
  return `## 订单 ${record.ticket}\n\n${block}\n\n**入场：**\n\n**出场：**\n\n**回看：**\n\n<!-- 可在这里粘贴入场/离场截图；事后补图请注明。 -->\n\n<!-- mt4-journal:trade:${record.ticket}:end -->\n`;
}
function renderDailyJournalSummary(day, account, options = {}) {
  validDay(day);
  const source = reviewAccount(account), config = reviewConfig(account, options);
  const folder = reviewFolders(account, options).daily;
  const records = [...new Map(Object.values(account.records || {}).map(record => [record.ticket, record])).values()];
  const days = record => ({ open: recordDay(record.open_time, record, account, config), close: recordDay(record.close_time, record, account, config) });
  const trades = records.filter(record => TRADES.has(record.type));
  const opened = trades.filter(record => days(record).open === day);
  const closed = trades.filter(record => record.close_time && days(record).close === day);
  const alias = (options.accountAliases || {})[source.id];
  const lines = [START, '', '## 当日概览', ''];
  if (alias) lines.push(`**${accountLabel(source.account_type)} ${escape(source.login)}**（${escape(alias)}）`, '');
  lines.push(`今日已实现净盈亏：**${fixed(closed.reduce((sum, record) => sum + net(record), 0))} ${escape(source.currency)}**　·　今日开仓 **${opened.length}** 笔；今日平仓 **${closed.length}** 笔`);
  if (config.dateBasis === 'local') lines.push('', '按本地日期归档，时差未知时沿用服务器日期。');
  const related = trades.filter(record => {
    const value = days(record);
    return value.open < day && (value.close === day || !value.close || value.close > day
      || (record.orderChanges || []).some(change => change.day === day));
  }).sort((a, b) => a.open_time - b.open_time || a.ticket.localeCompare(b.ticket));
  if (related.length) {
    lines.push('', '### 跨日交易');
    for (const record of related) {
      const value = days(record);
      const state = value.close === day
        ? `本日平仓 · 净额 **${fixed(net(record))} ${escape(source.currency)}**`
        : value.close && value.close < day ? '历史订单资料更新；本日不重复计盈亏' : positionStatus(record, day, account, config);
      lines.push(`- [[${folder}/${value.open}#订单 ${record.ticket}|#${record.ticket} ${escape(record.symbol)} ${orderType(record.type)}]] — ${state}。`);
    }
  }
  const flows = records.filter(record => ['balance', 'credit'].includes(record.type) && (days(record).close || days(record).open) === day);
  if (flows.length) {
    lines.push('', '### 资金流水 · 不计入交易盈亏');
    for (const record of flows.sort((a, b) => (a.close_time || a.open_time) - (b.close_time || b.open_time))) {
      lines.push(`- #${escape(record.ticket)} · ${orderType(record.type)} · ${fixed(net(record))} ${escape(source.currency)}${record.comment ? ' · ' + escape(record.comment) : ''}。`);
    }
  }
  const pending = records.filter(record => PENDING.has(record.type) && days(record).open <= day && (!record.close_time || days(record).close > day));
  if (pending.length) lines.push('', `尚未确认成交的挂单：${pending.length} 笔（不建立成交复盘，也不计入已实现盈亏）。`);
  const plans=planning.book(options,account).filter(p=>p.day===day);
  if(plans.length)lines.push('', '### 决策记录', ...plans.map(p=>planning.index(p,account,folder)));
  if (!opened.length && !related.length && !closed.length) lines.push('', '本日暂无相关成交记录，可以只写观察。');
  if (!records.length) lines.push('当前采集记录为空，不据此推断账户余额或是否入金。');
  lines.push('', END);
  return lines.join('\n');
}

module.exports = { reviewLabels, tradeReview, reviewSummary, tradeHeadline, periodKey, tradePeriod, renderDailyJournalSummary, renderDailyTradeData, createDailyTradeSection, parseSnapshot, mergeSnapshot, renderDailyData, createDailyNote, renderTradeData, createTradeNote, renderDailyIndex, replaceManagedBlock, dateKey, todayKey, START, END };
