'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const core = require('../src/core.cjs');
const { dailyPath, tradePath } = require('../src/runtime.cjs');

function snapshot({ id = 'demo-account', type = 'demo', login = '12345', empty = false, capture = Math.floor(Date.now() / 1000) } = {}) {
  const server = capture + 120 * 60;
  return {
    schema_version: 1, complete: true,
    source: { id, terminal_id: 'test-mac', login, server: type === 'live' ? 'Live-Server' : 'Demo-Server', broker: 'Synthetic Broker', account_type: type, currency: 'USD' },
    captured_at_utc: capture, server_time: server, server_utc_offset_minutes: 120, connected: true,
    history: { lookback_days: 30, loaded_count: 0, exported_count: 0, earliest_close_time: 0 },
    orders: empty ? [] : [{ ticket: '1001', type: 'buy', symbol: 'XAUUSD', lots: 0.1,
      open_time: server, close_time: 0, open_price: 2600, close_price: 0,
      stop_loss: 2590, take_profit: 2620, profit: 0, commission: -2, swap: 0, comment: '', magic: 0 }],
    warnings: []
  };
}

async function loadBundle(t, accounts = {}, fresh = false, platform = process.platform === 'win32' ? 'win32' : 'darwin') {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'mt4-plugin-load-'));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const processors = new Map(), files = new Map(), folders = new Set(), commands = [], notices = [];
  let layoutReady, savedData, opened, openedSubpath, intervals = 0;
  const vault = {
    adapter: { exists: async name => files.has(name) || folders.has(name), read: async name => files.get(name) },
    getAbstractFileByPath: name => files.has(name) ? { path: name, extension: 'md' } : null,
    getMarkdownFiles: () => [...files.keys()].filter(name => name.endsWith('.md')).map(name => ({ path: name, extension: 'md' })),
    read: async file => files.get(file.path),
    createFolder: async name => folders.add(name),
    create: async (name, text) => { if (files.has(name)) throw new Error('File exists'); files.set(name, text); return { path: name, extension: 'md' }; },
    process: async (file, transform) => { files.set(file.path, transform(files.get(file.path))); }
  };
  const workspace = {
    onLayoutReady: callback => { layoutReady = callback; }, getLeavesOfType: () => [],
    getLeaf: () => ({ openFile: async file => { opened = file.path; openedSubpath = ''; } }),
    openLinkText: async link => { const index = link.indexOf('#'); opened = (index < 0 ? link : link.slice(0, index)) + '.md'; openedSubpath = index < 0 ? '' : link.slice(index); }
  };
  class Plugin {
    constructor() { this.app = { vault, workspace }; this.manifest = require('../manifest.json'); }
    async loadData() { if (fresh) return null; return { settings: { sourceDirs: [scratch], journalFolder: '日志', templatePath: '', autoCreateToday: true,
      journalLayoutVersion: 2, tradeNotesEnabled: true, tradeTemplatePath: '', dailyIndexTemplatePath: '', startDate: '', timeZone: 'UTC' }, accounts }; }
    async saveData(data) { savedData = data; }
    registerView() {}
    registerMarkdownCodeBlockProcessor(lang,fn) { processors.set(lang,fn); }
    addSettingTab() {}
    addRibbonIcon(icon,title,click) {
      const button={icon,title,click,setAttribute(k,v){this[k]=v}};
      (this.ribbon||=[]).push(button);
      return button;
    }
    addStatusBarItem() { return { addClass() {}, addEventListener() {}, setText() {} }; }
    addCommand(command) { commands.push(command); }
  }
  class Element {
    constructor(tag, opts = {}) {
      this.tag = tag; this.dataset = {}; this.textContent = opts.text || '';
      this.attrs = opts.attr || {}; this.children=[]; this.value='';
    }
    addClass() {}
    addEventListener(name, fn) { this[name] = fn; }
    createEl(tag, opts) { const el = new Element(tag, opts); this.children.push(el); return el; }
    createDiv(opts) { return this.createEl('div',opts); }
    createSpan(opts) { return this.createEl('span',opts); }
    setText(val) { this.textContent = val; }
    empty() { this.textContent = ''; this.children = []; }
    all() { return [this,...this.children.flatMap(child=>child.all())]; }
  }
  class Modal {
    constructor() { this.contentEl=new Element('div'); }
    open() { this.onOpen(); }
    close() { this.onClose(); }
  }
  const obsidian = { Plugin, PluginSettingTab: class {}, Setting: class {}, ItemView: class {}, Modal, MarkdownRenderChild: class { constructor(el) { this.containerEl=el; } },
    Notice: class { constructor(message) { notices.push(message); } }, Platform: { isDesktopApp: true } };
  const context = {
    module: { exports: {} }, require: name => {
      if (name === 'obsidian') return obsidian;
      if (fresh && name === 'node:os') return { homedir() { assert.fail('unexpected home folder scan'); } };
      return require(name);
    },
    process: { platform, env: {} }, console,
    window: { setInterval() { intervals++; return intervals; }, clearInterval() {} }, setTimeout
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../main.js'), 'utf8'), context);
  const plugin = new context.module.exports();
  plugin.testModal=obsidian.Modal;
  await plugin.onload();
  assert.equal(typeof layoutReady, 'function');
  layoutReady();
  await plugin.coordinator.running;
  t.after(() => plugin.onunload());
  return { plugin, files, commands, notices, scratch, processors,
    get savedData() { return savedData; }, get opened() { return opened; }, get openedSubpath() { return openedSubpath; } };
}

test('the shipped bundle waits for account identity, then creates and opens that account daily note via Vault APIs', async t => {
  const f = await loadBundle(t);
  assert.ok(!f.commands.some(command => command.id === 'quick-note'));
  for (const id of ['open-today', 'sync-now', 'open-panel']) assert.ok(f.commands.some(command => command.id === id));
  assert.equal(f.files.size, 0, 'an unconnected plugin must not create an ownerless daily note');
  await f.plugin.openToday();
  assert.equal(f.files.size, 0);
  assert.equal(f.opened, undefined);

  const received = snapshot();
  await fs.writeFile(path.join(f.scratch, 'mt4-journal-demo-account.json'), JSON.stringify(received));
  await f.plugin.syncNow();
  const account = f.plugin.coordinator.accounts['demo-account'];
  const day = f.plugin.currentDay('demo-account');
  const target = dailyPath(f.plugin.settings, day, account);
  assert.match(target, /^日志\/模拟账户-12345\/\d{4}-\d{2}-\d{2}\.md$/);
  assert.equal(f.files.size, 1, 'one daily file contains both automatic facts and the trade review');
  assert.match(f.files.get(target), /## 订单 1001/);
  assert.doesNotMatch(f.files.get(target), /逐笔日志\//);
  assert.equal(tradePath(f.plugin.settings, account, account.records['1001']), target);
  assert.match(f.files.get(target), /account_login: "12345"/);
  assert.match(f.files.get(target), /<!-- mt4-journal:auto:start -->/);
  await f.plugin.openToday('demo-account');
  assert.equal(f.opened, target);
  await f.plugin.persist();
  assert.equal(f.savedData.schema_version, 1);
  assert.equal(f.savedData.settings.journalFolder, '日志');
  assert.equal(f.savedData.settings.tradeNotesEnabled, false, 'upgrading disables separate trade files');
  assert.equal(f.savedData.settings.autoCreateToday, false, 'old daily precreation settings do not restore blank files');
  assert.equal(f.savedData.settings.dailyReviewEnabled, true);
  assert.equal(f.savedData.settings.journalLayoutVersion, 4);
});

test('an empty day stays fileless, existing diaries open untouched, and blind notes require an order', async t => {
  const options = { dateBasis: 'server', timeZone: 'UTC', startDate: '' };
  const demo = core.mergeSnapshot(null, snapshot(), options).account;
  const live = core.mergeSnapshot(null, snapshot({ id: 'live-account', type: 'live', login: '98765', empty: true }), options).account;
  const f = await loadBundle(t, { 'demo-account': demo, 'live-account': live });
  const demoDay = f.plugin.currentDay('demo-account'), liveDay = f.plugin.currentDay('live-account');
  const demoTarget = dailyPath(f.plugin.settings, demoDay, f.plugin.coordinator.accounts['demo-account']);
  const liveTarget = dailyPath(f.plugin.settings, liveDay, f.plugin.coordinator.accounts['live-account']);
  assert.equal(f.files.size, 1, 'only the demo account has trading activity and gets a daily file');
  assert.equal(f.files.has(liveTarget), false);
  const demoBefore = f.files.get(demoTarget);
  await f.plugin.openToday('live-account');
  assert.equal(f.opened, undefined);
  assert.equal(f.files.has(liveTarget), false, 'opening a zero-trade date must not create a blank diary');
  assert.ok(f.notices.some(message => message.includes('今天没有交易记录')));
  await assert.rejects(f.plugin.saveBlindDecision('x', 'live-account', ''), /交易/);
  assert.equal(f.files.has(liveTarget), false);
  f.files.set(liveTarget, '原有手记');
  await f.plugin.openToday('live-account');
  assert.equal(f.opened, liveTarget);
  assert.equal(f.files.get(liveTarget), '原有手记');
  assert.equal(f.files.get(demoTarget), demoBefore);
  const beforeInvalid = [...f.files.entries()];
  await assert.rejects(f.plugin.saveBlindDecision('x', 'missing-source', '1001'), /账号/);
  assert.deepEqual([...f.files.entries()], beforeInvalid);

  const demoAccount = f.plugin.coordinator.accounts['demo-account'];
  const demoTrade = tradePath(f.plugin.settings, demoAccount, demoAccount.records['1001']);
  await f.plugin.openTrade('1001', 'demo-account');
  assert.equal(f.opened, demoTrade);
  assert.equal(f.openedSubpath, '#订单 1001');
  const dailyBefore = f.files.get(demoTarget);
  await f.plugin.saveBlindDecision('测试订单 A。', 'demo-account', '1001');
  assert.match(f.files.get(demoTrade), /测试订单 A/);
  assert.notEqual(f.files.get(demoTarget), dailyBefore, 'ticket-specific quick notes belong in the daily file');
  assert.equal(demoTrade, demoTarget);
  const tradeSection = f.files.get(demoTarget).split('## 订单 1001')[1];
  assert.match(tradeSection, /测试订单 A/);
  assert.equal(f.files.get(liveTarget).includes('测试订单 A'), false);
  await f.plugin.syncNow(true);
  assert.match(f.files.get(demoTarget), /测试订单 A/);
  assert.equal(f.files.size, 2, 'subsequent sync does not recreate per-trade files');
  await assert.rejects(f.plugin.saveBlindDecision('缺少订单测试 D。', 'live-account', '1001'), /交易/);
});


test('opening or annotating a cross-day trade targets its original daily segment', async t => {
  const f = await loadBundle(t);
  const received = snapshot();
  received.orders[0] = { ...received.orders[0], open_time: received.server_time - 86400,
    close_time: received.server_time, close_price: 2610, profit: 10 };
  received.history = { ...received.history, loaded_count: 1, exported_count: 1, earliest_close_time: received.server_time };
  await fs.writeFile(path.join(f.scratch, 'mt4-journal-demo-account.json'), JSON.stringify(received));
  await f.plugin.syncNow(true);
  assert.deepEqual(Array.from(f.plugin.coordinator.errors), [], 'cross-day fixture must be accepted as a complete snapshot');
  const account = f.plugin.coordinator.accounts['demo-account'], record = account.records['1001'];
  assert.notEqual(record.openDay, record.closeDay);
  const entryDay = dailyPath(f.plugin.settings, record.openDay, account);
  const exitDay = dailyPath(f.plugin.settings, record.closeDay, account);
  await f.plugin.openTrade('1001', 'demo-account');
  assert.equal(f.opened, entryDay);
  assert.equal(f.openedSubpath, '#订单 1001');
  await f.plugin.saveBlindDecision('跨日测试 B。', 'demo-account', '1001');
  assert.match(f.files.get(entryDay).split('## 订单 1001')[1], /跨日测试 B/);
  assert.doesNotMatch(f.files.get(exitDay), /跨日测试 B/);
  assert.ok([...f.files.keys()].every(name => !name.includes('/逐笔日志/')));
});

test('the bundle mounts a replay in the matching note, without a click, and rejects foreign notes',async t=>{
  const snap=snapshot();
  const trade=snap.orders[0];
  trade.open_time-=120; trade.close_time=snap.server_time; trade.close_price=2601;
  Object.assign(snap.history,{loaded_count:1,exported_count:1,earliest_close_time:trade.close_time});
  const account=core.mergeSnapshot(null,snap).account;
  const f=await loadBundle(t,{'demo-account':account});
  const note=tradePath(f.plugin.settings,account,trade.ticket);
  const markdown=f.files.get(note);
  const src=markdown.split('\x60\x60\x60mt4-replay\n')[1].split('\n')[0];
  assert.deepEqual(JSON.parse(src),{source:'demo-account',ticket:trade.ticket,close:trade.close_time,period:'H1',at:trade.close_time,saved:false});
  assert.doesNotMatch(markdown,/\[交易回放\]\(/);
  let child,observed,reads=0,disconnected=0;
  const processor=f.processors.get('mt4-replay');
  const fakeDoc={defaultView:{IntersectionObserver:class {
    constructor(fn) {observed=fn;}
    observe() {} disconnect() {disconnected++;}
  }},createElement:()=>({setAttribute(){}})};
  const element=()=>({
    ownerDocument:fakeDoc,children:[],text:'',
    setText(t){this.text=t;},addClass(){},remove(){},setAttribute(){},addEventListener(){},
    empty(){this.children=[];},querySelector(){return null;},appendChild(node){this.children.push(node);},
    createDiv(opts){return this.createEl('div',opts);},createSpan(opts){return this.createEl('span',opts);},
    createEl(tag,opts){const node=element();node.text=opts?.text;node.tag=tag;this.children.push(node);return node;}
  });
  const el=element();
  for (const [path,raw] of [['其他账户.md',src],[note,'{}'],[note,src.replace('H1','M5')],[note,src.replace('"at":','"at":-')]]) {
    processor(raw,el,{sourcePath:path,addChild(c){child=c;}});
    assert.equal(child,undefined);assert.ok(el.text);
  }
  f.plugin.coordinator.loadReplay=async()=>{reads++;throw Error('本机缺少历史行情');};
  processor(src,el,{sourcePath:note,addChild(c){child=c; c.onload();}});
  assert.equal(reads,0);
  observed([{isIntersecting:false}]);assert.equal(reads,0);
  observed([{isIntersecting:true}]);observed([{isIntersecting:true}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,1);assert.equal(el.children[0].children[0].text,'本机缺少历史行情');
  child.onunload();assert.ok(disconnected>=1);
  assert.equal(f.files.get(note),markdown);
});


test('a new vault works without a custom template and never scans until connected', async t => {
  const f = await loadBundle(t, {}, true);
  const { plugin } = f;
  assert.equal(plugin.settings.templatePath, '');
  assert.equal(plugin.settings.sourceDirs.length, 0);
  const name = path.join(f.scratch, 'mt4-journal-demo-account.json');
  await fs.writeFile(name, JSON.stringify(snapshot()));
  await plugin.syncNow(true);
  assert.equal(f.files.size, 0);
  assert.equal(Object.keys(plugin.coordinator.accounts).length, 0);
  plugin.settings.sourceDirs = [f.scratch];
  await plugin.syncNow(true);
  await plugin.syncNow(true);
  assert.equal(f.files.size, 1);
  const [file, note] = [...f.files][0];
  assert.ok(file.startsWith('交易日志/模拟账户-12345/'));
  assert.equal(note.split('## 订单 1001').length, 2);
  assert.ok(note.includes('## 今天的整体观察'));
  assert.ok(!note.includes('[[交易日志]]'));
});

test('a five-minute adjustment group includes the boundary and preserves individual jump times', () => {
  const { groupedEvents } = require('../src/replay.cjs');
  const { groups } = groupedEvents({open_time: 100, close_time: 900, orderChanges:
    [125, 200, 425, 426].map((server_time,i) => ({
      server_time, kind: 'modified',
      changes: { [i % 2 ? 'stop_loss' : 'take_profit']: {from: 90+i, to: 91+i} }
    }))
  });
  assert.deepEqual(groups.map(group => group.items.map(item => item.time)), [[125,200,425],[426]]);
  assert.deepEqual(groups.map(group => group.label), ['第一次调整','第二次调整']);
});

test('bridge has no trading commands, DLL imports, order comments or remote calls', async () => {
  const source = await fs.readFile(path.join(__dirname, '../mt4/MT4JournalBridge.mq4'), 'utf8');
  assert.doesNotMatch(source, /#\s*import\b|\b(?:WebRequest|OrderSend|OrderModify|OrderClose|OrderCloseBy|OrderDelete|OrderComment|SendMail|SendNotification|SendFTP|AccountName)\s*\(/i);
  assert.match(source, /EXPORT_DIRECTORY = "MT4JournalBridge"/);
  const bundle = await fs.readFile(path.join(__dirname, '../main.js'), 'utf8');
  assert.doesNotMatch(bundle, /\b(?:fetch|requestUrl|XMLHttpRequest|WebSocket|eval)\s*\(|\bnode:(?:https?|net|child_process)\b/);
  assert.ok(bundle.includes('/MQL4/Files/MT4JournalBridge'));
});

for (const platform of ['win32', 'darwin']) test('fresh install offers an explicit companion link and connection guide on '+platform, async t => {
  const f = await loadBundle(t,{},true,platform);
  const modal=f.plugin.setupModal;
  const all=modal.contentEl.all();
  assert.ok(all.some(el=>el.textContent===(platform==='win32' ? 'Windows':'macOS')));
  const release='https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/download/'+require('../manifest.json').version+'/';
  const links=all.filter(el=>el.tag==='a');
  assert.equal(links[0].attrs.href,release+'MT4JournalBridge.ex4');
  assert.match(links[0].textContent,/下载 MT4JournalBridge\.ex4/);
  const optional=all.find(el=>el.tag==='details' && el.all().some(child=>child.attrs.href===release+'MT4JournalBridge.mq4'));
  assert.ok(optional && !('open' in optional.attrs));
  assert.deepEqual(optional.all().filter(el=>el.tag==='a').map(el=>el.attrs.href),
    ['MT4-Trade-Journal.zip','MT4JournalBridge.mq4','SHA256SUMS.txt'].map(name=>release+name));
  const visible=all.filter(el=>!optional.all().includes(el)).map(el=>el.textContent).join(' ');
  assert.match(visible,/免编译/);
  assert.match(visible,/MT4JournalBridge\.ex4 复制到 MQL4\/Experts/);
  assert.match(visible,/Expert Advisors.*Refresh/);
  assert.doesNotMatch(visible,/MetaEditor|Compile|\.mq4/);
  for (const link of links) {
    assert.equal(link.attrs.target,'_blank');
    assert.equal(link.attrs.rel,'noopener noreferrer');
  }
  assert.equal(modal.status.dataset.state,'idle');
  assert.equal(f.files.size,0);
  modal.close();
  f.commands.find(c=>c.id==='connect-mt4').callback();
  assert.ok(f.plugin.setupModal);
});

test('manual setup connects only after selection, imports once, and disconnect preserves the note', async t => {
  const f=await loadBundle(t,{},true);
  const wizard=f.plugin.setupModal;
  const dir=path.join(f.scratch,'模拟 终端','MQL4','Files','MT4JournalBridge');
  await fs.mkdir(dir,{recursive:true});
  const snap = snapshot();
  await fs.writeFile(path.join(dir,'mt4-journal-demo-account.json'),JSON.stringify(snap));
  wizard.found=[dir]; wizard.renderFolders();
  assert.equal(f.plugin.settings.sourceDirs.length,0);
  assert.equal(f.files.size,0);
  const pick=wizard.results.all().find(el=>el.tag==='button' && el.textContent==='连接');
  await pick.click();
  assert.equal(f.plugin.settings.sourceDirs[0],dir);
  assert.equal(wizard.status.dataset.state,'ready');
  assert.equal(f.files.size,1);
  const initial=[...f.files.entries()];
  await wizard.connect(dir);
  assert.equal(f.plugin.settings.sourceDirs.length,1);
  assert.deepEqual([...f.files.entries()],initial);
  await wizard.disconnect(dir);
  assert.equal(wizard.status.dataset.state,'idle');
  assert.equal(f.plugin.coordinator.sourceFiles.size,0);
  assert.deepEqual([...f.files.entries()],initial);
  assert.equal(f.savedData.settings.sourceDirs.length,0);
});

test('existing installs keep configured sources and do not see first-run UI',async t=>{
  const f=await loadBundle(t);
  assert.equal(f.plugin.setupModal,undefined);
  assert.equal(f.plugin.settings.sourceDirs[0],f.scratch);
});

test('the only ribbon button opens calculation directly and keeps the sidebar command available',async t=>{
  const {plugin,commands}=await loadBundle(t);
  assert.equal(plugin.ribbon.length,1);
  const [button]=plugin.ribbon;
  assert.equal(button.icon,'calculator');
  assert.match(button['aria-label'],/开仓计算/);
  assert.ok(commands.find(c=>c.id==='open-panel'));
  const selected={source:{id:'demo'}};
  plugin.getAccount=()=>selected;
  const modals=[];
  // Capture the real bundled modal instance without rendering the Obsidian DOM.
  const original=plugin.openView;
  plugin.openView=()=>assert.fail('unexpected sidebar');
  const capture=plugin.testModal.prototype.open;
  plugin.testModal.prototype.open=function(){modals.push(this)};
  button.click();
  assert.equal(modals.length,1);assert.equal(modals[0].tab,'form');assert.equal(modals[0].id,'demo');
  commands.find(c=>c.id==='decision-stats').callback();assert.equal(modals[1].tab,'stats');
  plugin.getAccount=()=>null;
  let setup=false;plugin.openSetup=()=>{setup=true};
  button.click();assert.equal(setup,true);assert.equal(modals.length,2);
  plugin.testModal.prototype.open=capture;plugin.openView=original;
});

const setupBridge=require('../src/bridge.cjs');
test('setup discovers a bare Windows profile without reading trades or requiring output',async()=>{
  const win=path.win32, root='D:\\Roaming\\MetaQuotes\\Terminal';
  const files={
    async readdir(d){assert.equal(d,root);return ['MT5','One','Common'].map(name=>({name,isDirectory:()=>true}));},
    async lstat(d){if (d===win.join(root,'One','MQL4')) return {isDirectory:()=>true};
      throw Object.assign(new Error(),{code:'ENOENT'});}
  };
  const results=await setupBridge.discover(files,win,'D:\\Home',{APPDATA:'D:\\Roaming'},true);
  assert.deepEqual(results,[win.join(root,'One','MQL4','Files','MT4JournalBridge')]);
  assert.equal(await setupBridge.inspect(files,win,results[0]),'install');
  assert.equal(setupBridge.resolveInput(win,'"D:\\One\\MQL4\\Experts\\MT4JournalBridge.ex4"'),win.join('D:\\One','MQL4','Files','MT4JournalBridge'));
});
test('clean install finds a bare terminal, detects source-only, waits for attachment, then needs explicit permission',async t=>{
  const f=await loadBundle(t,{},true),w=f.plugin.setupModal;
  const base=path.join(f.scratch,'Terminal A'),experts=path.join(base,'MQL4','Experts');
  const dir=setupBridge.resolveInput(path,base);
  assert.equal(w.step,0);
  assert.equal(w.pages[1].hidden,true);
  await fs.mkdir(experts,{recursive:true});
  await w.search(base);
  assert.equal(w.codes.get(dir),'install');
  await w.results.all().find(el=>el.textContent==='去安装').click();
  assert.equal(w.step,1);
  await fs.writeFile(path.join(experts,'MT4JournalBridge.mq4'),'');
  await w.checkInstall();
  assert.equal(w.installState,'compile');
  await fs.writeFile(path.join(experts,'MT4JournalBridge.ex4'),'');
  await w.checkInstall();
  assert.equal(w.installState,'attach');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'mt4-journal-demo-account.json'),JSON.stringify(snapshot({empty:true})));
  await w.checkInstall();
  assert.equal(w.installState,'export');
  assert.equal(f.plugin.settings.sourceDirs.length,0);
  assert.equal(Object.keys(f.plugin.coordinator.accounts).length,0);
  await w.installAction.all().find(el=>el.textContent==='连接').click();
  assert.equal(w.step,2);
  assert.equal(w.status.dataset.state,'ready');
  assert.match(w.rows[0].action.textContent,/无需下单/);
  assert.equal(f.files.size,0);
  w.close();
  f.plugin.openSetup();
  assert.equal(f.plugin.setupModal.step,2);
  await f.plugin.setupModal.disconnect(dir);
  assert.equal(f.plugin.setupModal.step,0);
  assert.equal(f.plugin.coordinator.sourceHealth.size,0);
  assert.equal(f.plugin.needsSetup,true);
});
test('preflight distinguishes nonexistent, MT5, permission and non-directory cases',async t=>{
  const f=await loadBundle(t,{},true), dir=setupBridge.resolveInput(path,f.scratch);
  assert.equal(await setupBridge.inspect(fs,path,dir),'missing');
  await fs.mkdir(path.join(f.scratch,'MQL5'));
  assert.equal(await setupBridge.inspect(fs,path,dir),'mt5');
  for(const code of ['EACCES','EPERM'])
    assert.equal(await setupBridge.inspect({lstat:async()=>{throw {code};}},path,dir),'denied');
  assert.equal(await setupBridge.inspect({lstat:async()=>({isDirectory:()=>false})},path,dir),'unreadable');
  await assert.rejects(f.plugin.setupModal.search('relative'));
  assert.equal(f.plugin.settings.sourceDirs.length,0);
});
test('a selected output recovers from empty, stale, offline, malformed data and directory removal without old online flags',async t=>{
  const f=await loadBundle(t), p=f.plugin,c=p.coordinator,dir=f.scratch;
  p.openSetup();
  const w=p.setupModal,fn=path.join(dir,'mt4-journal-demo-account.json');
  const diagnosis=()=>setupBridge.diagnose(c,dir);
  assert.equal(diagnosis().code,'empty');
  const now=Math.floor(Date.now()/1000);
  const write=async snap=>{await fs.writeFile(fn,typeof snap==='string'?snap:JSON.stringify(snap));await p.syncNow(false,true);};
  await write(snapshot({capture:now-100,empty:true}));
  assert.equal(diagnosis().code,'stale');
  await write({...snapshot({capture:now-3,empty:true}),connected:false});
  assert.equal(diagnosis().code,'offline');
  await write({...snapshot({capture:now-2,empty:true}),planning:null});
  assert.equal(diagnosis().code,'quote');
  assert.equal(w.status.dataset.state,'ready');
  assert.equal((await p.syncNow(false)).readFiles,0);
  assert.equal(diagnosis().code,'quote');
  await write('{"complete":');
  assert.equal(diagnosis().code,'damaged');
  assert.equal(c.sourceFiles.size,0);
  assert.equal(w.status.dataset.state,'error');
  assert.equal(p.needsSetup,true);
  await fs.writeFile(fn,JSON.stringify(snapshot({capture:now,empty:true})));
  await w.retry.click();
  assert.equal(diagnosis().code,'legacy');
  assert.equal(p.needsSetup,false);
  await fs.unlink(fn);
  await p.syncNow();
  assert.equal(diagnosis().code,'empty');
  assert.ok(c.accounts['demo-account']);
  assert.equal(p.needsSetup,true);
  await fs.rmdir(dir);
  await p.syncNow();
  assert.equal(diagnosis().code,'missing');
  assert.equal(w.status.dataset.state,'error');
  assert.equal(f.files.size,0);
});
test('diagnostics evaluate each terminal separately, prefer latest output and separate quote age from connection',()=>{
  const c={sourceHealth:new Map(),sourceIssues:new Map(),accounts:{}};
  function add(dir,id,at,connected){
    c.accounts[id]={captured_at_utc:at,source:{terminal_id:dir,id},planning:{tick:at-10},server_time:at,records:{}};
    c.sourceHealth.set(id,{directory:dir,id,at,connected,hasPlanning:true});
  }
  const state=(d,time=100)=>setupBridge.diagnose(c,d,time).code;
  add('A','old',97,true);add('A','new',99,false);add('B','current',100,true);
  assert.equal(state('A'),'offline');
  assert.equal(state('B'),'ready');
  assert.equal(state('B',126),'quote');
  assert.equal(state('B',146),'stale');
  assert.equal(state('B',97),'clock');
  c.accounts.current.captured_at_utc=110;
  assert.equal(state('B'),'cached');
  c.sourceIssues.set('C','denied');
  assert.equal(state('C'),'denied');
});
test('wizard rolls back a failed directory save and does not read unconfirmed snapshots',async t=>{
  const f=await loadBundle(t,{},true),p=f.plugin,w=p.setupModal;
  const dir=setupBridge.resolveInput(path,f.scratch);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'mt4-journal-demo-account.json'),JSON.stringify(snapshot()));
  p.persist=async()=>{throw new Error('read-only vault');};
  w.since.value='2025-01-01';
  await assert.rejects(w.connect(dir),/read-only vault/);
  assert.equal(p.settings.sourceDirs.length,0);
  assert.equal(p.settings.startDate,'');
  assert.equal(Object.keys(p.coordinator.accounts).length,0);
  assert.equal(f.files.size,0);
});
