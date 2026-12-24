'use strict';
const planning = typeof journalPlanning === 'undefined' ? require('./planning.cjs') : journalPlanning;

const bridge = typeof journalBridge === 'undefined' ? require('./bridge.cjs') : journalBridge;
const chart = typeof journalChart === 'undefined' ? require('./chart.cjs') : journalChart;
const replay = typeof journalReplay === 'undefined' ? require('./replay.cjs') : journalReplay;
const { Buffer } = require('node:buffer');
const { O_RDONLY, O_NOFOLLOW } = require('node:fs').constants;

const START = '<!-- mt4-journal:auto:start -->';
const END = '<!-- mt4-journal:auto:end -->';
const REVIEW_NAME = /^h1-([0-9A-F]{16})-([1-9]\d{0,9})-([1-9]\d{0,10})\.json$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function safeVaultPath(value) {
  const name = String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/g, '');
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name)
      || name.split('/').some(part => !part || part === '.' || part === '..')
      || name.startsWith('.obsidian') || /[\u0000-\u001f]/.test(name)) {
    throw new Error('日记目录必须是库内的普通相对路径，不能包含 .. 或隐藏配置目录。');
  }
  return name;
}

async function ensureFolder(vault, folder) {
  let current = '';
  for (const part of folder.split('/')) {
    current = current ? current + '/' + part : part;
    const indexed = vault.getAbstractFileByPath?.(current);
    if (indexed?.extension != null) throw new Error('同名文件占用了目录路径：' + current);
    if (!(await vault.adapter.exists(current))) {
      try { await vault.createFolder(current); }
      catch (error) { if (!(await vault.adapter.exists(current))) throw error; }
    }
  }
}

function accountTypeName(type) {
  return ({ demo: '模拟账户', live: '实盘账户', contest: '竞赛账户', unknown: '待确认账户' })[type] || '待确认账户';
}
function listAccounts(accounts) { return Array.isArray(accounts) ? accounts : Object.values(accounts || {}); }
function accountFolderName(account) {
  const source = account?.source;
  if (!source || !/^\d+$/.test(String(source.login || ''))) throw new Error('日记必须关联有效账号。');
  const name = account.journalFolderName || `${accountTypeName(source.account_type)}-${source.login}`;
  if (name === '.' || name === '..' || /[\\/\u0000-\u001f]/.test(name)) throw new Error('账号文件夹名称不合法。');
  return name;
}
function assignAccountFolders(accounts) {
  const all = listAccounts(accounts);
  const occupied = new Map();
  let changed = false;
  for (const account of all.filter(item => item.journalFolderName)) {
    const name = accountFolderName(account);
    if (occupied.has(name) && occupied.get(name) !== account.source.id) throw new Error('已保存的账号文件夹存在冲突，已停止写入以保护记录。');
    occupied.set(name, account.source.id);
  }
  for (const account of all.filter(item => !item.journalFolderName).sort((a, b) => a.source.id.localeCompare(b.source.id))) {
    const base = accountFolderName(account);
    let name = base;
    if (occupied.has(name)) {
      const suffix = String(account.source.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'source';
      name = `${base}-${suffix}`;
      let counter = 2;
      while (occupied.has(name)) name = `${base}-${suffix}-${counter++}`;
    }
    account.journalFolderName = name;
    occupied.set(name, account.source.id);
    changed = true;
  }
  return changed;
}
function accountDirectory(settings, account) { return safeVaultPath(settings.journalFolder) + '/' + accountFolderName(account); }
function dailyPath(settings, day, account) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('无效日记日期。');
  return accountDirectory(settings, account) + '/' + day + '.md';
}
function isExecutedTrade(record) { return record && (record.type === 'buy' || record.type === 'sell'); }
function hasTradeActivity(day, account) {
  return Object.values(account.records || {}).some(record => isExecutedTrade(record)
    && (record.openDay === day || record.closeDay === day || (record.orderChanges || []).some(change => change.day === day)));
}
function tradePath(settings, account, recordOrTicket) {
  const ticket = String(typeof recordOrTicket === 'object' ? recordOrTicket.ticket : recordOrTicket);
  if (!/^\d+$/.test(ticket)) throw new Error('交易复盘需要有效的订单号。');
  const record = typeof recordOrTicket === 'object' ? recordOrTicket : account.records?.[ticket];
  if (!record || !record.openDay) throw new Error('找不到订单的开仓日期。');
  return dailyPath(settings, record.openDay, account);
}
function selectedAccount(accounts, sourceId, explicit) {
  if (explicit) return explicit;
  const all = listAccounts(accounts);
  if (sourceId) {
    const account = all.find(item => item.source.id === sourceId);
    if (!account) throw new Error('找不到所选账号。');
    return account;
  }
  if (all.length === 1) return all[0];
  throw new Error(all.length ? '请先选择要记录的账号。' : '尚未识别账号，请先连接 MT4。');
}

function currentDay(settings, accounts, core, nowMs = Date.now()) {
  if (settings.dateBasis !== 'server') return core.dateKey(Math.floor(nowMs / 1000), settings.timeZone);
  const newest = listAccounts(accounts).filter(account => account.source && account.server_time)
    .sort((a, b) => b.captured_at_utc - a.captured_at_utc)[0];
  if (!newest) return core.dateKey(Math.floor(nowMs / 1000), settings.timeZone);
  const offset = newest.lastKnownServerOffsetMinutes ?? newest.server_utc_offset_minutes;
  if (typeof offset === 'number' && Number.isFinite(offset)) return new Date(nowMs + offset * 60 * 1000).toISOString().slice(0, 10);
  return new Date(newest.server_time * 1000).toISOString().slice(0, 10);
}
function assertManaged(text, core) { core.replaceManagedBlock(text, START + '\n' + END); }
function accountMetadata(account) {
  const source = account.source;
  return { account_id: String(source.id), account_login: String(source.login), account_type: source.account_type,
    account_server: source.server, account_name: accountFolderName(account) };
}
function withAccountMetadata(content, account) {
  const metadata = accountMetadata(account);
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return '---\n' + Object.entries(metadata).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n') + '\n---\n\n' + content;
  const additions = [];
  for (const [key, value] of Object.entries(metadata)) {
    const found = new RegExp('^' + key + ':\\s*(.*?)\\s*$', 'm').exec(match[1]);
    if (found && key === 'account_id') {
      let existing = found[1];
      try { existing = JSON.parse(existing); } catch (_) { existing = existing.replace(/^'|'$/g, ''); }
      if (String(existing) !== value) throw new Error('日记中记录的账号身份与目标账号不符，拒绝覆盖。');
    }
    if (!found) additions.push(`${key}: ${JSON.stringify(value)}`);
  }
  if (!additions.length) return content;
  return content.replace(/^---\r?\n/, '---\n' + additions.join('\n') + '\n');
}
function fillTemplate(template, day, account) {
  const source = account.source;
  const vars = { date: day, account_login: String(source.login), account_type: source.account_type,
    account_type_label: accountTypeName(source.account_type), account_server: source.server,
    account_name: accountFolderName(account), account_id: source.id };
  for (const [key, value] of Object.entries({ ...vars })) vars[key + '_json'] = JSON.stringify(value);
  return template.replace(/\{\{([a-z_]+)\}\}/g, (original, key) => Object.hasOwn(vars, key) ? vars[key] : original);
}

function tradeMarkers(ticket) {
  if (!/^\d+$/.test(String(ticket))) throw new Error('无效订单号。');
  const prefix = '<!-- mt4-journal:trade:' + ticket;
  return { start: prefix + ':auto:start -->', end: prefix + ':auto:end -->', sectionEnd: prefix + ':end -->' };
}
// Live Preview used to copy hidden closing comments with the review text.
// Build a same-length index only for an otherwise broken note. Never write this
// index back. The original review (including the stray comments) stays intact.
function sectionBounds(content, ticket) {
  try { return strictSectionBounds(content,ticket); }
  catch (error) {
    const ignored=[];
    let owner=null;
    const index=content.replace(/^<!-- mt4-journal:trade:(\d+):(auto:start|auto:end|end) -->(?=\r?$)|^## 订单 \d+[ \t]*(?=\r?$)/gm,
      (line,id,kind,at)=>{
        if (kind!=='auto:end') { owner=null; return line; }
        if (!owner) { owner={id,end:at+line.length}; return line; }
        // An adjacent duplicate is still ambiguous. Only accept a standalone
        // comment in the editable area beyond a complete facts paragraph.
        if (!/^\r?\n[ \t]*\r?\n/.test(content.slice(owner.end,at))) return line;
        ignored.push({owner,id,at});
        return ' '.repeat(line.length);
      });
    if (!ignored.length) throw error;
    const checked=new Map();
    const bounds=id=>{
      if (!checked.has(id)) checked.set(id,strictSectionBounds(index,id));
      return checked.get(id);
    };
    for (const {owner,id,at} of ignored) {
      const section=bounds(owner.id);
      if (!section || section.end!==owner.end || at>=section.sectionEnd) throw error;
      // A foreign ticket can be absent (copied across days) or have its own
      // complete section. A misplaced real end must never complete a section.
      if (!bounds(id) && new RegExp('^## 订单 '+id+'[ \\t]*\\r?$','m').test(index)) throw error;
    }
    return bounds(String(ticket));
  }
}
function strictSectionBounds(content, ticket) {
  const markers = tradeMarkers(ticket);
  const counts = Object.fromEntries(Object.entries(markers).map(([key, value]) => [key, content.split(value).length - 1]));
  if (Object.values(counts).every(count => count === 0)) return null;
  if (Object.values(counts).some(count => count !== 1)) throw new Error('订单 ' + ticket + ' 的段落标记缺失或重复，已停止更新以保护人工记录。');
  const start = content.indexOf(markers.start), end = content.indexOf(markers.end), sectionEnd = content.indexOf(markers.sectionEnd);
  if (end <= start || sectionEnd <= end) throw new Error('订单段落标记顺序不正确，已保留原文。');
  const heading = new RegExp('^## 订单 ' + ticket + '[ \\t]*\\r?$', 'm');
  const found = heading.exec(content);
  if (!found || found.index > start || heading.test(content.slice(found.index + found[0].length))) throw new Error('订单标题缺失或重复，已保留原文。');
  const nested = [...content.slice(found.index, sectionEnd).matchAll(/<!-- mt4-journal:trade:(\d+):/g)].some(match => match[1] !== String(ticket));
  if (nested) throw new Error('订单段落互相交叉，已停止更新以保护人工记录。');
  return { ...markers, headingStart: found.index, start, end: end + markers.end.length, sectionEnd, sectionAfter: sectionEnd + markers.sectionEnd.length };
}
// Recognize only our unedited main picture. User embeds and added frames stay visible.
function mainMarker(account,record) {
  return '<!-- mt4-journal:h1-review:'+account.source.id+':'+record.ticket+':'+record.close_time+' -->';
}
function framePath(settings,account,record,period,at) {
  return accountDirectory(settings,account)+'/截图/'+record.openDay+'-'+record.ticket+'-'+at+'-'+period+'-复盘.png';
}
function generatedImage(notes,tag,settings,account,record) {
  const start=notes.indexOf(tag);
  if (start<0) return null;
  const tail=notes.slice(start+tag.length);
  const match=/^\r?\n\r?\n(> \[!example\]- )?(\*\*(H1|H4|D1) (?:平仓复盘图|(?:入场|持仓)回放 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d) · MT4 行情重绘\*\*)(?:\r?\n\r?\n|\r?\n> )(!\[\[([^\r\n\[\]]+)\]\])(?=\r?\n|$)/.exec(tail);
  if (!match || tail.includes(tag)) return null;
  const [,folded,caption,period,embed,path]=match;
  const at=Number(/-(\d+)-(?:H1|H4|D1)-复盘\.png$/.exec(path)?.[1]);
  if (!Number.isSafeInteger(at) || at<record.open_time || at>record.close_time ||
      path!==framePath(settings,account,record,period,at)) return null;
  return {start,end:start+tag.length+match[0].length,folded,caption,embed,at,period};
}
function savedImageBlock(tag,caption,embed) {
  return tag+'\n\n> [!example]- '+caption+'\n> '+embed;
}
function updateDailySections(content, records, account, core, settings) {
  for (const [index, record] of records.entries()) {
    const bounds = sectionBounds(content, record.ticket);
    if (!bounds) {
      if (new RegExp('^## 订单 ' + record.ticket + '[ \\t]*\\r?$', 'm').test(content)) throw new Error('已有订单标题缺少自动标记，拒绝重复创建复盘段落。');
      const section = core.createDailyTradeSection(record, account, settings);
      const following = records.slice(index + 1).map(item => sectionBounds(content, item.ticket)).find(Boolean);
      const preceding = records.slice(0, index).reverse().map(item => sectionBounds(content, item.ticket)).find(Boolean);
      const insert = following ? following.headingStart : preceding ? preceding.sectionAfter : content.indexOf(END) + END.length;
      // Reuse the template's existing separator instead of accumulating two
      // extra empty lines at the foot of the page with every new ticket.
      const tail=content.slice(insert);
      const gap=/^\r?\n\r?\n/.test(tail) ? '' : '\n\n';
      content = content.slice(0, insert) + (following ? '' : '\n\n') + section.trimEnd() + gap + tail;
    } else {
      let notes=content.slice(bounds.end,bounds.sectionEnd);
      const tag=mainMarker(account,record);
      const mainFrame=record.close_time ? generatedImage(notes,tag,settings,account,record) : null;
      if (mainFrame && !mainFrame.folded) {
        notes=notes.slice(0,mainFrame.start)+savedImageBlock(tag,mainFrame.caption,mainFrame.embed)+notes.slice(mainFrame.end);
      }
      const block = core.renderDailyTradeData(record, account, {...settings,mainFrame});
      content = content.slice(0, bounds.start) + block + notes + content.slice(bounds.sectionEnd);
    }
  }
  return content;
}
async function writeDay({ vault, core, settings, accounts, account: explicit, sourceId, day, allowEmpty = false }) {
  const account = selectedAccount(accounts, sourceId, explicit);
  const target = dailyPath(settings, day, account);
  if (!allowEmpty && !planning.book(settings,account).some(p=>p.day===day) && !hasTradeActivity(day, account) && !(await vault.adapter.exists(target))) {
    return { path: target, created: false, changed: false, skipped: true };
  }
  const options = { ...settings, dailyFolder: accountDirectory(settings, account) };
  const block = core.renderDailyJournalSummary(day, account, options);
  const records = Object.values(account.records || {}).filter(record => isExecutedTrade(record) && record.openDay === day)
    .sort((a, b) => a.open_time - b.open_time || a.ticket.localeCompare(b.ticket));
  const update = text => {
    const next=withAccountMetadata(core.replaceManagedBlock(text, block), account);
    return planning.originals(updateDailySections(next, records, account, core, options),planning.book(settings,account),day);
  };
  let file = vault.getAbstractFileByPath(target);
  if (!file && await vault.adapter.exists(target)) throw new Error('文件已存在但 Obsidian 尚未完成索引，稍后重试：' + target);
  if (!file) {
    await ensureFolder(vault, accountDirectory(settings, account));
    let content;
    if (settings.templatePath) {
      const templatePath = safeVaultPath(settings.templatePath);
      if (!(await vault.adapter.exists(templatePath))) throw new Error('找不到日记模板：' + templatePath);
      content = fillTemplate(await vault.adapter.read(templatePath), day, account);
      assertManaged(content, core);
    } else content = core.createDailyNote(day, block, { ...settings, account });
    content = update(content);
    if (await vault.adapter.exists(target)) throw new Error('创建时发现同名日记，保留现有文件，稍后重试：' + target);
    try { file = await vault.create(target, content); }
    catch (error) { throw new Error('无法创建日记（不会覆盖现有文件）：' + error.message); }
    return { path: target, created: true, changed: true };
  }
  if (file.extension !== 'md') throw new Error('日记路径不是 Markdown 文件：' + target);
  let changed = false;
  await vault.process(file, text => { const next = update(text); changed = next !== text; return next; });
  return { path: target, created: false, changed };
}
// A label edit owns only the first generated line. Leave reviews, charts and adjacent orders intact.
async function saveTradeReview({vault,settings,core,coordinator,persist},target,verdict) {
  if (!['follow','break',''].includes(verdict)) throw Error('无效的交易标签。');
  if (coordinator.running) await coordinator.running;
  const {sourceId,ticket,key,path,previous,headline}=target;
  const {account,record}=coordinator.getTrade(sourceId,ticket);
  const file=vault.getAbstractFileByPath(path);
  if (!file || file.extension!=='md' || file.path!==tradePath(settings,account,record) ||
      key!==core.periodKey(account.source,record) || core.tradeHeadline(record,account.source,settings)!==headline ||
      core.tradeReview(account.source,record,settings).verdict!==previous)
    throw Error('订单或标签已更新，请重新打开这笔交易。');
  if (verdict===previous) return;
  const before=settings.tradeReviews;
  const next={...before};
  if (verdict) next[key]=verdict;
  else delete next[key];
  const updated=core.tradeHeadline(record,account.source,{tradeReviews:next});
  const replace=(from,to)=>vault.process(file,text=>{
    if (file.path!==path) throw Error('日记已移动，请重新打开。');
    withAccountMetadata(text,account);
    const bounds=sectionBounds(text,ticket);
    if (!bounds) throw Error('找不到这笔交易的原始记录。');
    const start=text.indexOf('\n',bounds.start)+1;
    const line=text.slice(start,text.indexOf('\n',start));
    const opened=new Date(record.open_time*1000).toISOString().slice(0,19).replace('T',' ');
    if (!start || line.trimEnd()!==from || !text.slice(start,bounds.end).includes('（'+opened+'）'))
      throw Error('日记中的成交信息已变化，请核对后再标记。');
    return text.slice(0,start)+to+text.slice(start+from.length);
  });
  let written=false;
  try {
    // Vault.process can cause a live-preview redraw before the promise resolves.
    settings.tradeReviews=next;
    await replace(headline,updated);
    written=true;
    await persist();
  } catch (error) {
    settings.tradeReviews=before;
    if (written) await replace(updated,headline);
    throw error;
  }
}

async function writeTrade({ vault, core, settings, accounts, account: explicit, sourceId, record: supplied, ticket }) {
  const account = selectedAccount(accounts, sourceId, explicit);
  const record = supplied || account.records?.[String(ticket)];
  if (!isExecutedTrade(record)) throw new Error('这条记录不是已执行的买卖交易，不能生成复盘。');
  if (!account.records?.[record.ticket] || account.records[record.ticket].type !== record.type) throw new Error('订单来源与账号缓存不一致。');
  const result = await writeDay({ vault, core, settings, accounts, account, day: record.openDay });
  return { ...result, subpath: '#订单 ' + record.ticket };
}

function completePng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  let hasImageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const next = offset + length + 12;
    if (next > bytes.length) return false;
    if (offset === 8 && (type !== 'IHDR' || length !== 13 || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20))) return false;
    if (type === 'IDAT' && length > 0) hasImageData = true;
    if (type === 'IEND') return hasImageData && length === 0 && next === bytes.length;
    offset = next;
  }
  return false;
}

function screenshotVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

async function readReviewPacket(fs, filename, previous) {
  if (!(await fs.lstat(filename)).isFile()) throw new Error('请选择普通行情文件。');
  const file = await fs.open(filename, O_RDONLY | (O_NOFOLLOW || 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > 2 * 1024 * 1024) throw new Error('回放行情文件大小异常。');
    if (screenshotVersion(stat) === previous) return null;
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const version = screenshotVersion(stat);
    if (bytesRead !== bytes.length || screenshotVersion(await fs.lstat(filename)) !== version)
      throw new Error('回放行情文件正在更新。');
    return { filename, version, data: JSON.parse(bytes.toString('utf8')) };
  } finally { await file.close(); }
}

async function saveCloseScreenshot(vault, folder, target, bytes) {
  await ensureFolder(vault, folder);
  if (!(await vault.adapter.exists(target))) {
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    try { await vault.createBinary(target, data); }
    catch (error) { if (!(await vault.adapter.exists(target))) throw error; }
  }
  if (!Buffer.from(await vault.adapter.readBinary(target)).equals(bytes)) {
    throw new Error('同名截图内容不同，原图和待导入图均已保留。');
  }
}

function tradeFingerprint(record) {
  if (!record) return '';
  const fields = ['ticket', 'observed_period', 'type', 'symbol', 'lots', 'open_time', 'close_time', 'open_price', 'stop_loss', 'take_profit', 'commission', 'swap', 'comment', 'magic'];
  if (record.close_time) fields.push('profit', 'close_price');
  return JSON.stringify(fields.map(key => record[key]));
}

function insertQuickNote(content, text, stamp, context = '', ticket = '') {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('请先写一句记录。');
  const entry = `- **${stamp}**${context ? ' · ' + context : ''}：` + clean.replace(/\r\n/g, '\n').replace(/\n/g, '\n  ') + '\n';
  if (ticket) {
    const bounds = sectionBounds(content, ticket);
    if (!bounds) throw new Error('找不到这笔交易的复盘段落，请先同步。');
    return content.slice(0, bounds.sectionEnd).replace(/\s*$/, '\n\n') + entry + '\n' + content.slice(bounds.sectionEnd);
  }
  const heading = /^## (?:盘中速记|盘中\s*·\s*即时记录)[ \t]*$/m.exec(content);
  if (!heading) return content.replace(/\s*$/, '\n\n') + '## 盘中速记\n\n' + entry;
  const start = heading.index + heading[0].length;
  const next = /^## /m.exec(content.slice(start));
  const end = next ? start + next.index : content.length;
  return content.slice(0, end).replace(/\s*$/, '\n\n') + entry + '\n' + content.slice(end);
}

class SyncCoordinator {
  constructor({ vault, fs, path, core, settings, accounts = {}, persist = async () => {}, now = () => Date.now(), renderReview = chart.render }) {
    Object.assign(this, { vault, fs, path, core, settings, accounts, persist, now, renderReview });
    this.sourceHealth = new Map(); this.sourceIssues = new Map();
    this.sourceFiles = new Map(); this.fileVersions = new Map(); this.dirtyDays = new Set(); this.dirtyTrades = new Set();
    this.pendingFolders = new Set();
    this.stateDirty = assignAccountFolders(accounts);
    for (const account of listAccounts(accounts)) for (const record of Object.values(account.records || {})) {
      if (isExecutedTrade(record) && (!settings.startDate || !record.close_time || record.openDay >= settings.startDate || record.closeDay >= settings.startDate)) this.markTrade(account.source.id, record.ticket);
      for (const day of [record.openDay, record.closeDay, ...(record.orderChanges || []).map(change => change.day)]) {
        if (day && (!settings.startDate || day >= settings.startDate)) this.markDay(day, account.source.id);
      }
    }
    this.errors = []; this.warnings = []; this.lastSyncAt = null; this.running = null;
  }
  markDay(day, sourceId) {
    if (sourceId) this.dirtyDays.add(JSON.stringify([sourceId, day]));
    else for (const account of listAccounts(this.accounts)) this.markDay(day, account.source.id);
  }
  markTrade(sourceId, ticket) { const record = this.accounts[sourceId]?.records?.[String(ticket)]; if (record?.openDay) this.markDay(record.openDay, sourceId); }
  sync(options = {}) {
    if (this.running) return this.running;
    this.running = this._sync(options).finally(() => { this.running = null; });
    return this.running;
  }
  getTrade(sourceId, ticket) {
    const account=this.accounts[sourceId], record=account?.records?.[ticket];
    if (account?.source?.id!==sourceId || !/^[\w-]+$/.test(sourceId) || !/^\d+$/.test(ticket) ||
        !isExecutedTrade(record) || record.ticket!==ticket || !record.openDay) throw new Error('未找到这个账户的成交订单。');
    return {account,record};
  }
  async choosePeriod(sourceId, ticket, period) {
    const {account,record}=this.getTrade(sourceId,ticket);
    if (period!==null && !replay.periods.includes(period)) throw new Error('不支持的周期。');
    const key=this.core.periodKey(account.source,record);
    const selections=this.settings.replayPeriods ||= {};
    if (period) selections[key]=period;
    else delete selections[key];
    this.markTrade(sourceId,ticket);
    await this.persist(this.accounts);
    await writeTrade({ vault:this.vault, core:this.core, settings:this.settings, account:this.accounts[sourceId], ticket });
  }
  async loadReplay(sourceId,ticket) {
    const {account,record}=this.getTrade(sourceId,ticket),source=account.source;
    if (!record.close_time) throw new Error('这笔订单尚未确认平仓。');
    let fallback=null,problem=null;
    for (const dir of new Set(this.settings.sourceDirs || [])) {
      if (!bridge.localPath(this.path, dir)) continue;
      let packet=null;
      try {
        const filename=this.path.join(dir,'h1-'+sourceId+'-'+ticket+'-'+record.close_time+'.json');
        packet=(await readReviewPacket(this.fs,filename)).data;
        const original=replay.compile(packet,source,record);
        if (packet.h4?.length && packet.d1?.length && packet.prior_m1!==undefined) return original;
        fallback=original;
      } catch (error) {
        if (error.code!=='ENOENT') { problem=error; continue; }
      }
      try {
        const file=this.path.join(dir,'mt4-journal-'+sourceId+'.json');
        const stat=await this.fs.lstat(file);
        if (!stat.isFile() || stat.size>32*1024*1024) continue;
        const snap=this.core.parseSnapshot(await this.fs.readFile(file,'utf8'));
        if (['id','login','server','terminal_id'].some(k=>snap.source[k]!==source[k])) continue;
        const local=await replay.fromHistory(this.fs,this.path,dir,source,record);
        if (packet) {
          if (local.digits!==packet.digits) continue;
          for (const field of ['h4','d1','prior_m1']) if (!packet[field]?.length) packet[field]=local[field];
        }
        return replay.compile(packet || local,source,record,true);
      } catch (error) { if (error.code!=='ENOENT') problem=error; }
    }
    if (fallback) return fallback;
    throw problem || new Error('未找到该账号的本地历史行情。请确认 MT4 已载入这个品种的历史数据。');
  }
  async importReview({ filename, sourceId, ticket, closeTime }, forceRead) {
    const account=this.accounts[sourceId], record=account?.records?.[ticket];
    if (account?.source?.id!==sourceId || !isExecutedTrade(record) || record.ticket!==ticket ||
        record.close_time!==closeTime || !record.openDay) return false;
    const packet=await readReviewPacket(this.fs,filename,forceRead ? undefined : this.fileVersions.get(filename));
    if (!packet) return false;
    const data=replay.compile(packet.data,account.source,record);
    const preferred=this.core.tradePeriod(account.source,record,this.settings).value;
    const period=data.series[preferred] ? preferred : 'H1';
    if (period!==preferred) this.warnings.push('订单 '+ticket+' 缺少 '+preferred+' 行情，主图暂用 H1。');
    const attached=await this.saveFrame(data,period,closeTime,'auto');
    this.fileVersions.set(filename,packet.version);
    return attached;
  }
  async saveFrame(data,period,at,mode) {
    const sourceId=data.source,ticket=data.trade.ticket;
    const {account,record}=this.getTrade(sourceId,ticket);
    if (!['auto','main','append'].includes(mode) || !record.close_time ||
        tradeFingerprint(record)!==tradeFingerprint(data.trade) || record.open_time!==data.trade.open_time)
      throw new Error('订单已变更，请重新打开回放。');
    const model=replay.frame(data,period,at);
    const folder=accountDirectory(this.settings,account)+'/截图';
    const target=framePath(this.settings,account,record,period,at);
    if (/[\[\]|#]/.test(target)) throw new Error('复盘图目录包含无法嵌入日记的符号。');
    const main=mainMarker(account,record);
    const extra='<!-- mt4-journal:frame:'+sourceId+':'+ticket+':'+period+':'+at+' -->';
    const marker=mode==='append'?extra:main;
    const embed='![['+target+']]';
    const label=at===record.close_time?'平仓复盘图':(at===record.open_time?'入场':'持仓')+'回放 '+replay.stamp(at);
    const caption='**'+period+' '+label+' · MT4 行情重绘**';
    const block=mode==='append' ? marker+'\n\n'+caption+'\n\n'+embed : savedImageBlock(marker,caption,embed);
    const notePath=tradePath(this.settings,account,record);
    let file=this.vault.getAbstractFileByPath(notePath);
    if (!file) {
      await writeTrade({vault:this.vault,core:this.core,settings:this.settings,account,record});
      file=this.vault.getAbstractFileByPath(notePath);
    }
    if (!file || file.extension!=='md') throw new Error('未找到这笔交易的日记。');
    const transform=content=>{
      withAccountMetadata(content,account);
      const bounds=sectionBounds(content,ticket);
      if (!bounds) throw new Error('找不到订单段落，保留行情待重试。');
      let notes=content.slice(bounds.end,bounds.sectionEnd);
      if ((mode==='auto' && notes.includes(main)) || (mode==='append' && (notes.includes(extra) || notes.includes(embed)))) return content;
      // Only replace an intact machine-generated caption and its one embed.
      // Anything written between or inside those lines is left untouched.
      const replaceGenerated=(tag,next)=>{
        if (!notes.includes(tag)) return false;
        const old=generatedImage(notes,tag,this.settings,account,record);
        if (!old) throw new Error('原复盘图区已手动编辑，保留原文。可以改用追加。');
        notes=notes.slice(0,old.start)+next+notes.slice(old.end);
        return true;
      };
      if (mode==='main' && notes.includes(extra)) replaceGenerated(extra,'');
      if (notes.includes(embed) && !notes.includes(main)) return content;
      if (!replaceGenerated(marker,block)) notes+='\n'+block+'\n\n';
      const result=content.slice(0,bounds.end)+notes+content.slice(bounds.sectionEnd);
      return mode==='append' ? result : updateDailySections(result,[record],account,this.core,this.settings);
    };
    const content=await this.vault.read(file);
    const next=transform(content);
    if (next===content && (!content.includes(embed) || await this.vault.adapter.exists(target))) return false;
    const bytes=Buffer.from(await this.renderReview(model,record));
    if (!completePng(bytes)) throw new Error('复盘图生成失败，已保留行情。');
    await saveCloseScreenshot(this.vault,folder,target,bytes);
    let attached=false;
    await this.vault.process(file,current=>{
      const after=transform(current);
      attached=after!==current;
      return after;
    });
    return attached;
  }
  async prepareAccountFolders() {
    if (!this.pendingFolders.size) return;
    // MT4 leaves the previous login's snapshot on disk after a switch.
    const latest = new Map();
    for (const a of listAccounts(this.accounts)) {
      const terminal = a.source.terminal_id;
      latest.set(terminal, Math.max(latest.get(terminal) || 0, a.captured_at_utc));
    }
    for (const id of this.pendingFolders) {
      const a = this.accounts[id];
      try {
        if (a?.connected === true && a.captured_at_utc === latest.get(a.source.terminal_id)) {
          const folder = accountDirectory(this.settings, a);
          if (!this.vault.getFolderByPath?.(folder)) await ensureFolder(this.vault, folder);
        }
        this.pendingFolders.delete(id);
      } catch (error) {
        // Retry when the vault is writable, even if the source file is unchanged.
        this.errors.push('账号目录：' + error.message);
      }
    }
  }
  async _sync({ forceRead = false } = {}) {
    this.errors = []; this.warnings = [];
    const result = { inserted: 0, updated: 0, unchanged: 0, readFiles: 0, writtenDays: 0, writtenTrades: 0, writtenScreenshots: 0, missingDirs: 0 };
    // Replace the live index together. Cached accounts must not mask a rejected file.
    const health=new Map(), issues=new Map();
    const snapshots = [];
    const reviews = [];
    for (const directory of [...new Set(this.settings.sourceDirs || [])]) {
      if (!bridge.localPath(this.path, directory)) { issues.set(directory,'invalid'); this.errors.push('采集目录必须是绝对路径：' + directory); continue; }
      let names;
      try { names = await this.fs.readdir(directory, { withFileTypes: true }); }
      catch (error) { issues.set(directory,bridge.fileIssue(error)); if (error.code === 'ENOENT') result.missingDirs++; else this.errors.push('无法读取采集目录：' + error.message); continue; }
      for (const entry of names) {
        if (!entry.isFile()) continue;
        const filename = this.path.join(directory, entry.name);
        const review = REVIEW_NAME.exec(entry.name);
        if (review) {
          if (!forceRead && this.fileVersions.has(filename)) continue;
          const [, sourceId, ticket, closeTime] = review;
          reviews.push({ filename, sourceId, ticket, closeTime:Number(closeTime) });
          continue;
        }
        if (!/^mt4-journal-[a-zA-Z0-9_-]+\.json$/.test(entry.name)) continue;
        try {
          const stat = await this.fs.lstat(filename);
          if (!stat.isFile()) continue;
          if (stat.size > 32 * 1024 * 1024) {
            issues.set(directory,'large');
            this.errors.push(entry.name + '：快照超过 32 MB，已跳过。');
            continue;
          }
          const version = stat.mtimeMs + ':' + stat.size;
          if (!forceRead && this.sourceHealth.has(filename) && this.fileVersions.get(filename) === version) {
            health.set(filename, this.sourceHealth.get(filename));
            continue;
          }
          const raw=await this.fs.readFile(filename, 'utf8');
          try {
            snapshots.push({ filename, directory, version, snapshot: this.core.parseSnapshot(raw) });
            result.readFiles++;
          } catch (error) {
            issues.set(directory,'damaged');
            this.errors.push(entry.name + '：' + error.message);
          }
        } catch (error) {
          issues.set(directory,bridge.fileIssue(error));
          this.errors.push(entry.name + '：' + error.message);
        }
      }
    }
    snapshots.sort((a, b) => a.snapshot.captured_at_utc - b.snapshot.captured_at_utc);
    if (!this.settings.startDate && snapshots.length) this.settings.startDate = new Date(snapshots[snapshots.length - 1].snapshot.server_time * 1000).toISOString().slice(0, 10);
    for (const { filename, directory, version, snapshot } of snapshots) {
      try {
        const previous = this.accounts[snapshot.source.id] || null;
        const merged = this.core.mergeSnapshot(previous, snapshot, this.settings);
        if (typeof merged.account.server_utc_offset_minutes === 'number') merged.account.lastKnownServerOffsetMinutes = merged.account.server_utc_offset_minutes;
        this.accounts[snapshot.source.id] = merged.account; this.stateDirty = true;
        for (const record of Object.values(merged.account.records || {})) {
          if (isExecutedTrade(record) && tradeFingerprint(record) !== tradeFingerprint(previous?.records?.[record.ticket])) this.markTrade(snapshot.source.id, record.ticket);
        }
        planning.reconcile(this,merged.account);
        if (snapshot.connected === true && snapshot.captured_at_utc === merged.account.captured_at_utc) {
          this.pendingFolders.add(snapshot.source.id);
        }
        for (const key of ['inserted', 'updated', 'unchanged']) result[key] += merged[key] || 0;
        for (const day of merged.changedDays || []) if (!this.settings.startDate || day >= this.settings.startDate) this.markDay(day, snapshot.source.id);
        this.warnings.push(...(merged.warnings || [])); this.fileVersions.set(filename, version);
        health.set(filename,{directory, id:snapshot.source.id, at:snapshot.captured_at_utc,
          connected:snapshot.connected, hasPlanning:Object.prototype.hasOwnProperty.call(snapshot,'planning')});
      } catch (error) { issues.set(directory,'merge'); this.errors.push('快照没有入库：' + error.message); }
    }
    this.sourceHealth=health;
    this.sourceIssues=issues;
    this.sourceFiles=new Map(Array.from(health,([file,row])=>[file,row.id]));
    if (assignAccountFolders(this.accounts)) this.stateDirty = true;
    if (this.stateDirty) { await this.persist(this.accounts); this.stateDirty = false; }
    await this.prepareAccountFolders();
    for (const key of [...this.dirtyDays].sort()) {
      try {
        const [sourceId, day] = JSON.parse(key);
        const account = this.accounts[sourceId];
        if (!account) throw new Error('待写入日记缺少来源账号。');
        const write = await writeDay({ vault: this.vault, core: this.core, settings: this.settings, accounts: this.accounts, account, day });
        if (write.changed) result.writtenDays++;
        this.dirtyDays.delete(key);
      } catch (error) { this.errors.push('账号日记：' + error.message); }
    }
    for (const review of reviews) {
      try {
        if (await this.importReview(review, forceRead)) result.writtenScreenshots++;
      } catch (error) {
        if (error.code !== 'ENOENT') this.errors.push(`订单 ${review.ticket} 复盘图未生成：${error.message}`);
      }
    }
    this.lastSyncAt = this.now(); this.warnings = [...new Set(this.warnings)]; return result;
  }
}

module.exports = { saveTradeReview, framePath, safeVaultPath, ensureFolder, accountTypeName, accountFolderName, assignAccountFolders, accountDirectory,
  dailyPath, tradePath, hasTradeActivity, currentDay, writeDay, writeTrade, insertQuickNote, SyncCoordinator, tradeMarkers, sectionBounds };
