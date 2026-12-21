'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const core = require('../src/core.cjs');
const { SyncCoordinator, writeDay, insertQuickNote, safeVaultPath, dailyPath, accountFolderName, assignAccountFolders } = require('../src/runtime.cjs');

const DAY = '2024-02-03';
const TARGET = `交易日志/模拟账户-12345/${DAY}.md`;
const LIVE_TARGET = `交易日志/实盘账户-98765/${DAY}.md`;
const stamp = time => Date.parse(`${DAY}T${time}Z`) / 1000;

function trade(overrides = {}) {
  return {
    ticket: '1001', type: 'buy', symbol: 'XAUUSD', lots: 0.1,
    open_time: stamp('10:00:00'), close_time: 0,
    open_price: 2600, close_price: 0, stop_loss: 2590, take_profit: 2620,
    profit: 0, commission: -2, swap: 0, comment: '', magic: 0,
    ...overrides
  };
}

function snapshot({ id = 'demo-account', accountType = 'demo', login = '12345',
  server = 'Demo-Server', capturedAt = stamp('12:00:00'), orders = [trade()] } = {}) {
  const historical = orders.filter(order => order.close_time > 0);
  return {
    schema_version: 1, complete: true,
    source: {
      id, terminal_id: 'mac-terminal', login, server, broker: 'Synthetic Broker',
      account_type: accountType, currency: 'USD'
    },
    captured_at_utc: capturedAt, server_time: capturedAt + 120 * 60,
    server_utc_offset_minutes: 120, connected: true,
    history: {
      lookback_days: 30, loaded_count: historical.length, exported_count: historical.length,
      earliest_close_time: historical.length ? Math.min(...historical.map(order => order.close_time)) : 0
    },
    orders, warnings: []
  };
}

// The mock follows the Vault boundary used by the runtime: process transforms the
// latest text and commits only a changed result. The source JSON is real on disk.
class MemoryVault {
  constructor() {
    this.files = new Map();
    this.folders = new Set();
    this.writes = 0;
    this.processCalls = 0;
    this.adapter = {
      exists: async name => this.files.has(name) || this.folders.has(name),
      read: async name => {
        if (!this.files.has(name)) throw new Error(`Missing file: ${name}`);
        return this.files.get(name);
      }
    };
  }

  getAbstractFileByPath(name) {
    return this.files.has(name) ? { path: name, extension: path.posix.extname(name).slice(1) } : null;
  }

  getMarkdownFiles() {
    return [...this.files.keys()].filter(name => name.endsWith('.md')).map(name => this.getAbstractFileByPath(name));
  }

  async read(file) {
    return this.adapter.read(file.path);
  }

  async createFolder(name) {
    if (this.folders.has(name)) throw new Error(`Folder already exists: ${name}`);
    this.folders.add(name);
  }

  async create(name, text) {
    if (this.files.has(name)) throw new Error(`File already exists: ${name}`);
    this.files.set(name, text);
    this.writes++;
    return this.getAbstractFileByPath(name);
  }

  async process(file, transform) {
    this.processCalls++;
    const previous = this.files.get(file.path);
    const next = transform(previous);
    if (next !== previous) {
      this.files.set(file.path, next);
      this.writes++;
    }
  }
}

async function fixture(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mt4-journal-runtime-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const vault = overrides.vault || new MemoryVault();
  const settings = {
    sourceDirs: [directory], journalFolder: '交易日志', autoCreateToday: false,
    startDate: DAY, dateBasis: 'server', timeZone: 'America/Chicago',
    accountAliases: { 'demo-account': '模拟练习', 'live-account': '实盘账户' },
    ...overrides.settings
  };
  const persisted = [];
  const persist = overrides.persist || (async accounts => persisted.push(JSON.parse(JSON.stringify(accounts))));
  const coordinator = new SyncCoordinator({
    vault, fs: overrides.fs || fs, path, core, settings,
    accounts: overrides.accounts || {}, persist, now: () => stamp('12:05:00') * 1000
  });
  return {
    directory, vault, settings, coordinator, persisted,
    writeSnapshot: async (data, basename = `mt4-journal-${data.source.id}.json`) => {
      const filename = path.join(directory, basename);
      await fs.writeFile(filename, JSON.stringify(data), 'utf8');
      return filename;
    }
  };
}

function autoBlock(text) {
  const start = text.indexOf(core.START);
  const end = text.indexOf(core.END, start);
  assert.ok(start >= 0 && end > start, 'the daily note has a complete managed data section');
  return text.slice(start, end + core.END.length);
}


function assertTradeSection(text, ticket = '1001', symbol = 'XAUUSD') {
  const heading = '## 订单 ' + ticket;
  assert.equal(text.split('\n').filter(line => line === heading).length, 1, 'one editable section per ticket');
  const start = '<!-- mt4-journal:trade:' + ticket + ':auto:start -->';
  const end = '<!-- mt4-journal:trade:' + ticket + ':auto:end -->';
  assert.equal(text.split(start).length - 1, 1);
  assert.equal(text.split(end).length - 1, 1);
  const facts = text.slice(text.indexOf(start), text.indexOf(end));
  assert.ok(facts.includes(symbol), 'execution facts belong to the ticket section');
  assert.ok(text.indexOf(start) > text.indexOf(core.END), 'editable trade sections follow the daily overview');
}

test('repeated complete snapshots, including a fresh capture, do not duplicate or rewrite daily notes', async t => {
  const f = await fixture(t);
  await f.writeSnapshot(snapshot());
  const first = await f.coordinator.sync();
  assert.equal(first.inserted, 1);
  assert.equal(first.writtenDays, 1);
  const note = f.vault.files.get(TARGET);
  assertTradeSection(note);

  const duplicate = await f.coordinator.sync({ forceRead: true });
  assert.equal(duplicate.inserted, 0);
  assert.equal(duplicate.writtenDays, 0);

  await f.writeSnapshot(snapshot({ capturedAt: stamp('12:00:10') }));
  const later = await f.coordinator.sync({ forceRead: true });
  assert.equal(later.inserted, 0);
  assert.equal(later.updated, 0);
  assert.equal(later.writtenDays, 0);
  assert.equal(f.vault.files.get(TARGET), note);
  assert.equal(f.vault.writes, 1);
  assert.deepEqual([...f.vault.files.keys()], [TARGET]);
  assert.equal(Object.keys(f.coordinator.accounts['demo-account'].records).length, 1);
});

test('demo and live accounts with the same ticket have independent account folders and notes', async t => {
  const f = await fixture(t);
  await f.writeSnapshot(snapshot({ orders: [trade({ close_time: stamp('11:00:00'), close_price: 2610, profit: 40, swap: -1 })] }));
  await f.writeSnapshot(snapshot({
    id: 'live-account', accountType: 'live', login: '98765', server: 'Live-Server',
    orders: [trade({ close_time: stamp('11:30:00'), close_price: 2598, profit: -10, swap: -1 })]
  }));
  const result = await f.coordinator.sync();
  assert.equal(result.inserted, 2);
  assert.equal(result.writtenDays, 2);
  assert.deepEqual([...f.vault.files.keys()].sort(), [TARGET, LIVE_TARGET].sort());
  const demo = f.vault.files.get(TARGET);
  const live = f.vault.files.get(LIVE_TARGET);
  assert.match(demo, /模拟账户 12345\*\*（模拟练习）/);
  assert.match(live, /实盘账户 98765\*\*（实盘账户）/);
  assert.doesNotMatch(demo, /实盘账户 98765\*\*（实盘账户）/);
  assert.doesNotMatch(live, /模拟账户 12345\*\*（模拟练习）/);
  assert.match(demo, /account_login: "12345"/);
  assert.match(live, /account_login: "98765"/);
  assert.match(demo, /净盈亏：\*\*37.00 USD/);
  assert.match(live, /净盈亏：\*\*-13.00 USD/);
  assertTradeSection(demo);
  assertTradeSection(live);
  assert.equal(f.persisted.at(-1)['demo-account'].records['1001'].profit, 40);
  assert.equal(f.persisted.at(-1)['live-account'].records['1001'].profit, -10);
});

test('overlapping sync requests share one in-flight operation and never run concurrent source scans', async t => {
  let scans = 0;
  let releaseScan;
  let enteredScan;
  const entered = new Promise(resolve => { enteredScan = resolve; });
  const gate = new Promise(resolve => { releaseScan = resolve; });
  const sourceFs = {
    ...fs,
    readdir: async (...args) => {
      scans++;
      enteredScan();
      await gate;
      return fs.readdir(...args);
    }
  };
  const f = await fixture(t, { fs: sourceFs });
  await f.writeSnapshot(snapshot());
  const first = f.coordinator.sync();
  await entered;
  const overlapping = Array.from({ length: 8 }, () => f.coordinator.sync({ forceRead: true }));
  for (const pending of overlapping) assert.equal(pending, first);
  releaseScan();
  const results = await Promise.all([first, ...overlapping]);
  assert.equal(scans, 1);
  assert.equal(f.persisted.length, 1);
  assert.equal(f.vault.writes, 1);
  for (const result of results) assert.equal(result.inserted, 1);
  assert.equal(f.coordinator.running, null);
});

test('an interrupted JSON write leaves saved account data and the existing diary untouched', async t => {
  const f = await fixture(t);
  const filename = await f.writeSnapshot(snapshot());
  await f.coordinator.sync();
  const previousAccounts = JSON.stringify(f.coordinator.accounts);
  const previousNote = f.vault.files.get(TARGET);
  const previousWrites = f.vault.writes;

  await fs.writeFile(filename, '{"schema_version":1,"complete":true,"orders":[', 'utf8');
  const result = await f.coordinator.sync({ forceRead: true });
  assert.equal(result.readFiles, 0);
  assert.equal(result.writtenDays, 0);
  assert.ok(f.coordinator.errors.some(error => error.includes('JSON')));
  assert.equal(JSON.stringify(f.coordinator.accounts), previousAccounts);
  assert.equal(f.vault.files.get(TARGET), previousNote);
  assert.equal(f.vault.writes, previousWrites);
});

test('an existing diary without managed markers is preserved and reported instead of overwritten', async t => {
  const f = await fixture(t);
  const original = '\uFEFF# 我自己的日记\r\n\r\n测试记录 B。  \r\n![[测试资源/黄金 原图.png]]\r\n';
  f.vault.files.set(TARGET, original);
  await f.writeSnapshot(snapshot());
  const result = await f.coordinator.sync();
  assert.equal(result.writtenDays, 0);
  assert.equal(f.vault.files.get(TARGET), original);
  assert.equal(f.vault.writes, 0);
  assert.ok(f.coordinator.errors.some(error => error.includes('保护人工')));
  assert.equal(f.persisted.at(-1)['demo-account'].records['1001'].ticket, '1001');
});

test('synchronising a managed note preserves manual text, whitespace and screenshot content byte for byte', async t => {
  const f = await fixture(t);
  const before = '---\r\naccount_id: "demo-account"\r\naccount_login: "12345"\r\naccount_type: "demo"\r\naccount_server: "Demo-Server"\r\naccount_name: "模拟账户-12345"\r\ntitle: 我的黄金日记\r\n---\r\n\r\n## 我的计划\r\n\r\n保留  两个空格。\r\n![[测试资源/黄金 原图.png|720]]\r\n\r\n';
  const after = '\r\n\r\n## 复盘原话\r\n\r\n> 先写当时的想法。  \r\n![截图说明](../测试资源/截图%20一.png)\r\n';
  const screenshot = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128, 42]);
  f.vault.files.set('测试资源/黄金 原图.png', screenshot);
  f.vault.files.set(TARGET, before + core.renderDailyData(DAY, []) + after);
  await f.writeSnapshot(snapshot());
  const result = await f.coordinator.sync();
  assert.equal(result.writtenDays, 1);
  const updated = f.vault.files.get(TARGET);
  assert.deepEqual(Buffer.from(updated.slice(0, before.length)), Buffer.from(before));
  assert.deepEqual(Buffer.from(updated.slice(-after.length)), Buffer.from(after));
  assert.deepEqual(f.vault.files.get('测试资源/黄金 原图.png'), screenshot);
  assert.match(autoBlock(updated), /今日开仓 \*\*1\*\* 笔/);
  assertTradeSection(updated);
});

test('failed persistence is retried before writing notes even when the source file has not changed', async t => {
  let attempts = 0;
  let saved;
  const f = await fixture(t, {
    persist: async accounts => {
      attempts++;
      if (attempts === 1) throw new Error('synthetic disk unavailable');
      saved = JSON.parse(JSON.stringify(accounts));
    }
  });
  await f.writeSnapshot(snapshot());
  await assert.rejects(f.coordinator.sync(), /synthetic disk unavailable/);
  assert.equal(f.vault.files.has(TARGET), false, 'a note must not claim success before data is saved');
  assert.equal(f.coordinator.running, null);

  const retry = await f.coordinator.sync();
  assert.equal(attempts, 2);
  assert.equal(retry.writtenDays, 1);
  assert.equal(saved['demo-account'].records['1001'].symbol, 'XAUUSD');
  assertTradeSection(f.vault.files.get(TARGET));
  assert.equal(f.vault.writes, 1);
});

test('a restarted coordinator recovers a historical diary whose account cache was saved before note creation failed', async t => {
  const historicalDay = '2024-02-02';
  const historicalTarget = `交易日志/模拟账户-12345/${historicalDay}.md`;
  const f = await fixture(t, { settings: { startDate: historicalDay } });
  const create = f.vault.create.bind(f.vault);
  let failCreation = true;
  f.vault.create = async (name, content) => {
    if (name === historicalTarget && failCreation) {
      failCreation = false;
      throw new Error('synthetic diary creation interrupted');
    }
    return create(name, content);
  };
  await f.writeSnapshot(snapshot({ orders: [trade({
    open_time: Date.parse(`${historicalDay}T10:00:00Z`) / 1000,
    close_time: Date.parse(`${historicalDay}T11:00:00Z`) / 1000,
    close_price: 2610, profit: 20
  })] }));

  const interrupted = await f.coordinator.sync();
  assert.equal(interrupted.inserted, 1);
  assert.equal(interrupted.writtenDays, 0);
  assert.ok(f.coordinator.errors.some(message => message.includes('creation interrupted')));
  assert.equal(f.persisted.length, 1, 'account recovery data was saved before the note failed');
  assert.equal(f.vault.files.has(historicalTarget), false);

  // Simulate a new process. No source directory is available and no pending-day
  // state survives: only the persisted account cache and the vault are restored.
  const restarted = new SyncCoordinator({
    vault: f.vault, fs, path, core,
    settings: { ...f.settings, sourceDirs: [] },
    accounts: JSON.parse(JSON.stringify(f.persisted.at(-1))),
    now: () => stamp('12:06:00') * 1000
  });
  const recovered = await restarted.sync();
  assert.equal(recovered.readFiles, 0);
  assert.equal(recovered.inserted, 0);
  assert.equal(recovered.writtenDays, 1);
  assert.match(f.vault.files.get(historicalTarget), /今日平仓 \*\*1\*\* 笔/);
  assertTradeSection(f.vault.files.get(historicalTarget));
  assert.deepEqual([...f.vault.files.keys()], [historicalTarget]);
  assert.equal(f.vault.writes, 1);
});

test('journal and template paths cannot escape the vault through parent-directory segments', async t => {
  const f = await fixture(t);
  const account = core.mergeSnapshot(null, snapshot(), f.settings).account;
  for (const invalid of ['../别的库', '交易日志/../私人', '交易日志\\..\\私人', '/tmp/交易日志', 'C:\\交易日志']) {
    assert.throws(() => safeVaultPath(invalid), /目录/);
    await assert.rejects(writeDay({
      vault: f.vault, core, settings: { ...f.settings, journalFolder: invalid }, accounts: { 'demo-account': account }, day: DAY
    }), /目录/);
  }
  await assert.rejects(writeDay({
    vault: f.vault, core, settings: { ...f.settings, templatePath: '../私人模板.md' }, accounts: { 'demo-account': account }, day: DAY
  }), /目录/);
  assert.equal(f.vault.files.size, 0);
  assert.equal(f.vault.writes, 0);
});

test('quick notes enter the default manual intraday section without changing the automatic block', () => {
  const original = core.createDailyNote(DAY, core.renderDailyData(DAY, []));
  const next = insertQuickNote(original, '样例记录 A。\n![[测试资源/下单截图.png]]', '10:15:00', '模拟练习 · #1001');
  const start = next.indexOf('## 盘中速记');
  const nextHeading = next.indexOf('\n## ', start + 1);
  const end = nextHeading < 0 ? next.length : nextHeading;
  const entry = next.indexOf('样例记录 A。');
  assert.ok(entry > start && entry < end, 'a quick note belongs in the existing manual intraday section');
  assert.match(next.slice(start, end), /模拟练习 · #1001/);
  assert.match(next.slice(start, end), /!\[\[测试资源\/下单截图.png\]\]/);
  assert.equal(autoBlock(next), autoBlock(original));
});

test('today follows the observed server calendar across a local midnight boundary', () => {
  const { currentDay } = require('../src/runtime.cjs');
  const instant = Date.parse('2024-02-04T00:30:00Z');
  const settings = { dateBasis: 'server', timeZone: 'America/Chicago' };
  const accounts = { a: { source: { id: 'a' }, server_time: instant / 1000 + 7200,
    captured_at_utc: instant / 1000, server_utc_offset_minutes: 120 } };
  assert.equal(currentDay(settings, accounts, core, instant), '2024-02-04');
  assert.equal(currentDay(settings, {}, core, instant), '2024-02-03');
  accounts.a.server_utc_offset_minutes = null;
  accounts.a.lastKnownServerOffsetMinutes = 120;
  assert.equal(currentDay(settings, accounts, core, instant), '2024-02-04');
});

test('a stale snapshot cannot roll back the server offset used by open-today and quick-note dates', async t => {
  const { currentDay } = require('../src/runtime.cjs');
  const f = await fixture(t);
  const accepted = snapshot();
  accepted.server_utc_offset_minutes = 180;
  accepted.server_time = accepted.captured_at_utc + 180 * 60;
  await f.writeSnapshot(accepted);
  await f.coordinator.sync();

  // An older export can arrive from another terminal or restored directory.
  // Its capture is ignored, so its historic clock offset must be ignored too.
  const stale = snapshot({ capturedAt: accepted.captured_at_utc - 60 });
  await f.writeSnapshot(stale);
  const result = await f.coordinator.sync({ forceRead: true });
  const account = f.coordinator.accounts['demo-account'];
  assert.equal(result.updated, 0);
  assert.equal(account.captured_at_utc, accepted.captured_at_utc);
  assert.equal(account.server_utc_offset_minutes, 180);
  assert.equal(account.lastKnownServerOffsetMinutes, 180);
  assert.ok(f.coordinator.warnings.some(message => message.includes('过期')));
  const midnightBoundary = Date.parse(`${DAY}T21:30:00Z`);
  assert.equal(currentDay(f.settings, f.coordinator.accounts, core, midnightBoundary), '2024-02-04');
});

test('first import keeps server-today closed trades when the local calendar is already on the next day', async t => {
  const f = await fixture(t, { settings: { startDate: '', timeZone: 'Asia/Shanghai' } });
  const first = snapshot({
    capturedAt: stamp('21:30:00'),
    orders: [trade({
      open_time: stamp('20:00:00'), close_time: stamp('23:00:00'),
      close_price: 2605, profit: 10
    })]
  });
  assert.equal(core.dateKey(first.captured_at_utc, 'Asia/Shanghai'), '2024-02-04');
  assert.equal(new Date(first.server_time * 1000).toISOString().slice(0, 10), DAY);
  await f.writeSnapshot(first);
  const result = await f.coordinator.sync();
  assert.equal(f.coordinator.settings.startDate, DAY, 'initial filtering follows the received server date');
  assert.equal(result.inserted, 1);
  assert.equal(result.writtenDays, 1);
  assert.match(f.vault.files.get(TARGET), /今日平仓 \*\*1\*\* 笔/);
  assert.match(f.vault.files.get(TARGET), /净盈亏：\*\*8.00 USD/);
  assert.deepEqual([...f.vault.files.keys()], [TARGET]);
});

test('switching accounts creates an empty folder before the first trade and keeps prior notes intact', async t => {
  const f = await fixture(t);
  await f.writeSnapshot(snapshot());
  await f.coordinator.sync();
  const original = f.vault.files.get(TARGET);
  const next = { id:'next-demo', login:'54321', capturedAt:stamp('12:01:00'), orders:[] };
  await f.writeSnapshot(snapshot(next));
  const result = await f.coordinator.sync();
  const folder = '交易日志/模拟账户-54321';
  assert.ok(f.vault.folders.has(folder));
  assert.equal(result.writtenDays, 0);
  assert.deepEqual([...f.vault.files.keys()], [TARGET]);
  await f.writeSnapshot(snapshot({ ...next, capturedAt:stamp('12:02:00'), orders:[trade({
    type:'balance', symbol:'', lots:0, open_price:0, close_time:stamp('10:00:00'), profit:10000
  })] }));
  await f.coordinator.sync();
  assert.deepEqual([...f.vault.files.keys()], [TARGET]);
  await f.writeSnapshot(snapshot({ ...next, capturedAt:stamp('12:03:00'), orders:[trade({ticket:'1002'})] }));
  await f.coordinator.sync();
  assert.ok(f.vault.files.has(folder + '/' + DAY + '.md'));
  assert.equal(f.vault.files.get(TARGET), original);
  await f.writeSnapshot(snapshot({ capturedAt:stamp('12:04:00') }));
  await f.coordinator.sync();
  assert.equal(f.vault.files.size, 2);
  assert.equal(f.vault.folders.size, 3);
  assert.deepEqual(f.coordinator.errors, []);
});

test('first sync prepares only the latest connected login on each terminal, even without trades', async t => {
  const f = await fixture(t, {settings:{journalFolder:'交易/记录'}});
  await f.writeSnapshot(snapshot({orders:[]}));
  await f.writeSnapshot(snapshot({id:'new-demo',login:'54321',orders:[],capturedAt:stamp('12:02:00')}));
  const independent=snapshot({id:'separate',accountType:'live',login:'88888',orders:[]});
  independent.source.terminal_id='other-terminal';
  await f.writeSnapshot(independent);
  const offline=snapshot({id:'offline',login:'76543',orders:[]});
  offline.source.terminal_id='offline-terminal';offline.connected=false;
  await f.writeSnapshot(offline);
  await f.coordinator.sync();
  assert.deepEqual([...f.vault.folders].sort(), ['交易','交易/记录','交易/记录/模拟账户-54321','交易/记录/实盘账户-88888'].sort());
  assert.equal(f.vault.files.size,0);
  assert.deepEqual(f.coordinator.errors,[]);
  const attempts=[];
  f.vault.createFolder=async name=>{attempts.push(name)};
  await f.coordinator.sync({forceRead:true});
  assert.deepEqual(attempts,[]);
});

test('existing account with only a balance entry gets its missing folder on upgrade, without a diary', async t => {
  const first=snapshot({orders:[trade({type:'balance',symbol:'',lots:0,open_price:0,close_time:stamp('10:00:00'),profit:10000})]});
  const cached=core.mergeSnapshot(null,first,{dateBasis:'server',startDate:DAY}).account;
  const f=await fixture(t,{accounts:{'demo-account':cached}});
  await f.writeSnapshot(first);
  await f.coordinator.sync();
  assert.ok(f.vault.folders.has('交易日志/模拟账户-12345'));
  assert.equal(f.vault.files.size,0);
});

test('a folder conflict is reported without overwriting a file and retried without re-reading the snapshot', async t => {
  const f = await fixture(t);
  const folder = '交易日志/模拟账户-12345';
  f.vault.files.set(folder,'existing content');
  await f.writeSnapshot(snapshot({ orders:[] }));
  await f.coordinator.sync();
  assert.equal(f.vault.files.get(folder),'existing content');
  assert.match(f.coordinator.errors.join(' '),/账号目录/);
  f.vault.files.delete(folder);
  const retry = await f.coordinator.sync();
  assert.equal(retry.readFiles,0);
  assert.deepEqual(f.coordinator.errors,[]);
  assert.ok(f.vault.folders.has(folder));
  assert.equal(f.vault.files.size,0);
});

test('a connected empty live account is cached without creating a daily note, even with the old automatic flag', async t => {
  const f = await fixture(t, { settings: { autoCreateToday: true } });
  await f.writeSnapshot(snapshot({
    id: 'live-account', accountType: 'live', login: '98765', server: 'Live-Server', orders: []
  }));
  const first = await f.coordinator.sync();
  assert.equal(first.inserted, 0);
  assert.equal(first.writtenDays, 0);
  assert.deepEqual([...f.vault.files.keys()], []);
  assert.ok(f.vault.folders.has('交易日志/实盘账户-98765'));
  assert.equal(f.coordinator.accounts['live-account'].source.login, '98765');
  assert.equal(Object.keys(f.coordinator.accounts['live-account'].records).length, 0);
  const repeated = await f.coordinator.sync({ forceRead: true });
  assert.equal(repeated.writtenDays, 0);
  assert.equal(f.vault.writes, 0);
});

test('no source account means no ownerless daily note, even when automatic creation is enabled', async t => {
  const f = await fixture(t, { settings: { autoCreateToday: true } });
  const result = await f.coordinator.sync();
  assert.equal(result.writtenDays, 0);
  assert.equal(f.vault.files.size, 0);
  await assert.rejects(writeDay({ vault: f.vault, core, settings: f.settings, accounts: {}, day: DAY }), /账号/);
});

test('writeDay requires a selected source with multiple accounts and never mixes another account into the note', async t => {
  const f = await fixture(t);
  const demo = core.mergeSnapshot(null, snapshot(), f.settings).account;
  const live = core.mergeSnapshot(null, snapshot({
    id: 'live-account', accountType: 'live', login: '98765', server: 'Live-Server', orders: []
  }), f.settings).account;
  const accounts = { 'demo-account': demo, 'live-account': live };
  await assert.rejects(writeDay({ vault: f.vault, core, settings: f.settings, accounts, day: DAY }), /选择/);
  assert.equal(f.vault.files.size, 0);
  const skipped = await writeDay({ vault: f.vault, core, settings: f.settings, accounts, sourceId: 'live-account', day: DAY });
  assert.equal(skipped.skipped, true);
  assert.deepEqual([...f.vault.files.keys()], []);
  await writeDay({ vault: f.vault, core, settings: f.settings, accounts, sourceId: 'live-account', day: DAY, allowEmpty: true });
  assert.deepEqual([...f.vault.files.keys()], [LIVE_TARGET]);
  const note = f.vault.files.get(LIVE_TARGET);
  assert.match(note, /account_login: \"98765\"/);
  assert.doesNotMatch(note, /account_login: \"12345\"/);
  assert.doesNotMatch(note, /^## 订单 1001$/m);
});

test('account directories retain full login, distinguish account types and reject path separators', () => {
  for (const [type, label] of [['demo', '模拟账户'], ['live', '实盘账户'], ['contest', '竞赛账户'], ['unknown', '待确认账户']]) {
    const account = { source: { id: type, account_type: type, login: '123456789' } };
    assert.equal(accountFolderName(account), `${label}-123456789`);
    assert.equal(dailyPath({ journalFolder: '交易日志' }, DAY, account), `交易日志/${label}-123456789/${DAY}.md`);
  }
  assert.throws(() => accountFolderName({ source: { login: '12345' }, journalFolderName: '../其他账号' }), /不合法/);
  assert.throws(() => accountFolderName({ source: { login: '12345' }, journalFolderName: '模拟账户/12345' }), /不合法/);
});

test('same login on different servers gets distinct stable folders without renaming the existing account', async t => {
  const f = await fixture(t);
  await f.writeSnapshot(snapshot());
  await f.coordinator.sync();
  const originalFolder = f.coordinator.accounts['demo-account'].journalFolderName;
  const demoBefore = f.vault.files.get(TARGET);
  await f.writeSnapshot(snapshot({ id: 'other-server-account', server: 'Other-Demo-Server' }));
  const second = await f.coordinator.sync();
  assert.equal(second.inserted, 1);
  const original = f.coordinator.accounts['demo-account'];
  const other = f.coordinator.accounts['other-server-account'];
  assert.equal(original.journalFolderName, originalFolder);
  assert.notEqual(other.journalFolderName, originalFolder);
  assert.equal(f.vault.files.get(TARGET), demoBefore);
  const secondTarget = dailyPath(f.settings, DAY, other);
  assert.match(f.vault.files.get(secondTarget), /Other-Demo-Server/);
  assert.deepEqual([...f.vault.files.keys()].sort(), [TARGET, secondTarget].sort());
  const restored = JSON.parse(JSON.stringify(f.persisted.at(-1)));
  assert.equal(assignAccountFolders(restored), false);
  const restarted = new SyncCoordinator({ vault: f.vault, fs, path, core, settings: { ...f.settings, sourceDirs: [] }, accounts: restored });
  await restarted.sync();
  assert.equal(restarted.accounts['demo-account'].journalFolderName, originalFolder);
  assert.equal(restarted.accounts['other-server-account'].journalFolderName, other.journalFolderName);
  assert.deepEqual([...f.vault.files.keys()].sort(), [TARGET, secondTarget].sort());
});

test('a diary declaring a different account ID is not overwritten even when its path matches', async t => {
  const f = await fixture(t);
  const account = core.mergeSnapshot(null, snapshot(), f.settings).account;
  const original = '---\naccount_id: "unrelated-account"\n---\n\n' + core.renderDailyData(DAY, [account]) + '\n\n我的原话。\n![[截图.png]]';
  f.vault.files.set(TARGET, original);
  await assert.rejects(writeDay({ vault: f.vault, core, settings: f.settings, accounts: { 'demo-account': account }, day: DAY }), /账号身份/);
  assert.equal(f.vault.files.get(TARGET), original);
  assert.equal(f.vault.writes, 0);
});
