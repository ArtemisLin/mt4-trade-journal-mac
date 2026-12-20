/* global journalBridge, journalCore, journalRuntime, journalChart, journalReplay, journalEditor, journalLayout */
'use strict';

const { Plugin, PluginSettingTab, Setting, ItemView, Modal, MarkdownRenderChild, Notice, Platform } = require('obsidian');
const fs = require('node:fs/promises');
const isWindows = process.platform === 'win32';
const desktopName = isWindows ? 'Windows' : 'macOS';
const path = require('node:path');
const os = require('node:os');
const VIEW = 'metatrader-journal-mac-view';
const DEFAULTS = {
  sourceDirs: [], journalFolder: '交易日志', templatePath: '',
  tradeNotesEnabled: false, dailyReviewEnabled: true,
  pollSeconds: 2, autoCreateToday: false, dateBasis: 'server',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  startDate: '', accountAliases: {}, selectedAccountId: '', journalLayoutVersion: 4
};

function sourceName(account, settings) {
  const source = account.source || {};
  const alias = settings.accountAliases?.[source.id];
  const identity = `${journalRuntime.accountTypeName(source.account_type)} ${source.login || '待识别'}`;
  return alias ? `${alias} · ${identity}` : identity;
}

function typeLabel(type) {
  return ({ demo: '模拟', live: '实盘', contest: '竞赛', unknown: '待确认' })[type] || '待确认';
}

function accountStatus(account, accounts = []) {
  const newer = accounts.some(other => other.source?.terminal_id === account.source?.terminal_id
    && other.source?.id !== account.source?.id && other.captured_at_utc > account.captured_at_utc);
  if (newer) return '非当前采集／已切换账号';
  const age = Date.now() / 1000 - Number(account.captured_at_utc || 0);
  if (account.connected === false) return '终端已断线';
  if (!Number.isFinite(age) || age > 45) return '非当前采集／已停止';
  return '正在采集';
}

class JournalView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW; }
  getDisplayText() { return 'MT4 交易日记'; }
  getIcon() { return 'notebook-pen'; }
  async onOpen() { this.render(); }
  render() {
    const root = this.contentEl;
    root.empty(); root.addClass('mt4-journal');
    root.createEl('h2', { text: '交易日记' });
    root.createEl('p', { text: '成交数据自动整理，你的想法随手留下。', cls: 'mt4-journal-muted' });
    const accounts = Object.values(this.plugin.coordinator?.accounts || {});
    if (accounts.length) new Setting(root).setName('当前查看账号').addDropdown(dropdown => {
      for (const account of accounts) dropdown.addOption(account.source.id, sourceName(account, this.plugin.settings));
      dropdown.setValue(this.plugin.getAccount()?.source.id || '').onChange(async value => {
        this.plugin.settings.selectedAccountId = value; await this.plugin.persist(); this.render();
      });
    });
    const actions = root.createDiv({ cls: 'mt4-journal-actions' });
    const button = (text, handler, primary = false) => {
      const el = actions.createEl('button', { text, cls: primary ? 'mod-cta' : '' });
      el.addEventListener('click', () => Promise.resolve(handler()).catch(e => this.plugin.report(e)));
    };
    button('打开今天', () => this.plugin.openToday(), true);
    button('交易回放 / 查找交易', () => new TradeListModal(this.plugin).open());
    button('记一句', () => new QuickNoteModal(this.plugin).open());
    button('立即同步', () => this.plugin.syncNow(true));
    button('连接 MT4', () => this.plugin.openSetup());
    root.createEl('p', { text: `日记日期：${this.plugin.currentDay()} · 每个账号独立文件夹，有交易的日期每天一篇。`, cls: 'mt4-journal-muted' });
    root.createEl('h3', { text: `账号 · ${accounts.length}` });
    if (!accounts.length) root.createEl('p', { text: '尚未读到采集记录。先在 MT4 的图表上挂载 MT4JournalBridge 采集器。' });
    for (const account of accounts.sort((a, b) => sourceName(a, this.plugin.settings).localeCompare(sourceName(b, this.plugin.settings)))) {
      const card = root.createDiv({ cls: 'mt4-journal-account' });
      const type = typeLabel(account.source?.account_type);
      card.createEl('strong', { text: sourceName(account, this.plugin.settings) });
      card.createSpan({ text: type, cls: account.source?.account_type === 'live' ? 'mt4-journal-badge live' : 'mt4-journal-badge' });
      const connected = [...this.plugin.coordinator.sourceFiles.values()].includes(account.source.id);
      const state = connected ? accountStatus(account, accounts) : '已缓存 · 当前未连接';
      card.createEl('p', { text: `${state} · ${account.source?.currency || '币种未知'}` });
      if (state === '正在采集') {
        const status = account.source.review_h1;
        const text = status === 'off' ? '复盘已关闭，请在 MT4 启用 ExportReviewH1'
          : account.source.replay_version !== 2 ? '多周期回放等待采集器 1.04，请在原图重新挂载 MT4JournalBridge'
          : status === 'ready' ? 'H1 / H4 / D1 回放已就绪' : '等待 MT4 新报价';
        card.createEl('p', { text, cls: 'mt4-journal-muted' });
      }
      const stamp = account.captured_at_utc ? new Date(account.captured_at_utc * 1000).toLocaleString() : '尚无';
      card.createEl('small', { text: '最后采集：' + stamp });
      card.createEl('p', { text: '文件夹：' + journalRuntime.accountFolderName(account), cls: 'mt4-journal-muted' });
      const localActions = card.createDiv({ cls: 'mt4-journal-actions' });
      localActions.createEl('button', { text: '打开本账号日记' }).addEventListener('click', () => {
        void this.plugin.openToday(account.source.id).catch(error => this.plugin.report(error));
      });
      localActions.createEl('button', { text: '查找交易' }).addEventListener('click', () => new TradeListModal(this.plugin, account.source.id).open());
      localActions.createEl('button', { text: '记一句' }).addEventListener('click', () => new QuickNoteModal(this.plugin, account.source.id).open());
    }
    const coordinator = this.plugin.coordinator;
    if (coordinator?.lastSyncAt) root.createEl('p', { text: '最近检查：' + new Date(coordinator.lastSyncAt).toLocaleTimeString(), cls: 'mt4-journal-muted' });
    const problems = [...(coordinator?.errors || []), ...(this.plugin.lastError ? [this.plugin.lastError] : [])];
    if (problems.length) {
      const callout = root.createDiv({ cls: 'mt4-journal-error' });
      callout.createEl('strong', { text: '需要处理' });
      for (const message of problems.slice(0, 6)) callout.createEl('p', { text: message });
    }
    if (!(this.plugin.settings.sourceDirs || []).length) root.createEl('p', { text: '未设置采集目录。点“连接 MT4”下载采集器并选择终端。', cls: 'mt4-journal-error' });
    root.createEl('hr');
    root.createEl('p', { text: '同一 MT4 切换账号：先保留原账号记录，登录另一个账号后自动读取；未登录账号不会被当作实时数据。', cls: 'mt4-journal-muted' });
    root.createEl('p', { text: '交易日记保存在本地。分享前请检查账号、订单号和截图。', cls: 'mt4-journal-muted' });
  }
}

class QuickNoteModal extends Modal {
  constructor(plugin, sourceId, ticket = '') { super(plugin.app); this.plugin = plugin; this.sourceId = sourceId; this.ticket = ticket; }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h2', { text: '记一句交易想法' });
    const accounts = Object.values(this.plugin.coordinator.accounts);
    let selected = this.plugin.getAccount(this.sourceId)?.source.id || '', ticket = this.ticket, day = this.plugin.currentDay(selected);
    if (accounts.length) new Setting(contentEl).setName('关联账号').addDropdown(dropdown => {
      for (const account of accounts) dropdown.addOption(account.source.id, `${sourceName(account, this.plugin.settings)}（${typeLabel(account.source.account_type)}）`);
      dropdown.setValue(selected);
      dropdown.onChange(value => { selected = value; });
    });
    new Setting(contentEl).setName('日记日期').setDesc('可记录前一天或 MT4 服务器日期对应的交易。').addText(input => {
      input.inputEl.type = 'date'; input.setValue(day).onChange(value => { day = value; });
    });
    new Setting(contentEl).setName('订单号（可留空）').setDesc('填写后记入该笔开仓日日记的对应段落；留空记入所选日期的整体观察。').addText(input => input.setValue(ticket).onChange(value => { ticket = value.trim(); }));
    const textarea = contentEl.createEl('textarea', { cls: 'mt4-journal-quick-text', attr: { placeholder: '为什么进场？刚才改变了什么？也可以用系统语音输入。', rows: '6' } });
    const save = async () => {
      if (!textarea.value.trim()) return new Notice('先写一句想法。');
      try {
        await this.plugin.addQuickNote(day, textarea.value, selected, ticket);
        this.close(); new Notice(ticket ? '已记入订单 #' + ticket + ' 所在的当日日记' : '已记入 ' + day + ' 的整体观察');
      } catch (error) { this.plugin.report(error); }
    };
    new Setting(contentEl).addButton(button => button.setButtonText(isWindows ? '保存 · Ctrl Enter' : '保存 · ⌘ Enter').setCta().onClick(save));
    textarea.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void save(); }
    });
    setTimeout(() => textarea.focus(), 50);
  }
  onClose() { this.contentEl.empty(); }
}

class ReplayModal extends Modal {
  constructor(plugin, sourceId, ticket, initial=null) {
    super(plugin.app);
    Object.assign(this,{plugin,sourceId,ticket,initial});
  }
  onOpen() {
    this.modalEl.addClass('mt4-replay-modal');
    this.panel=new ReplayPanel(this.plugin,this.sourceId,this.ticket,this.contentEl,this.initial,false);
    return this.panel.mount();
  }
  onClose() { this.panel?.dispose(); this.contentEl.empty(); }
}

// Share controls and rendering between the note and the optional enlarged view.
class ReplayPanel {
  constructor(plugin,sourceId,ticket,root,initial,inline) {
    Object.assign(this,{plugin,sourceId,ticket,root,initial,inline});
  }
  dispose() {
    this.disposed=true;
    if (this.pending) this.root.ownerDocument.defaultView.cancelAnimationFrame(this.pending);
  }
  async mount() {
    const {root,inline,initial}=this;
    root.empty();
    root.addClass('mt4-replay-panel');
    const {plugin,sourceId,ticket}=this;
    const coordinator=plugin.coordinator;
    try {
      const {account,record}=coordinator.getTrade(sourceId,ticket);
      const selection=()=>journalCore.tradePeriod(account.source,record,plugin.settings);
      let period=initial?.period || selection().value, at=initial?.at ?? record.close_time;
      const row=()=>root.createDiv({cls:'mt4-replay-row'});
      if (!inline) {
        const heading=row();
        heading.createEl('strong',{text:record.symbol+'  /  #'+ticket+'  ·  '+(record.close_time?'交易回放':'选择周期')});
        heading.createSpan({text:sourceName(account,plugin.settings),cls:'mt4-journal-muted'});
      }
      const top=row(), buttons=new Map();
      function button(parent,text,action) {
        const btn=parent.createEl('button',{text,attr:{type:'button'}});
        btn.addEventListener('click',action);
        return btn;
      }
      let data, slider, precise, stage, info, save, append, busy=false, valid=false;
      const chips=[];
      const updateButtons=()=>{
        for (const [p,b] of buttons) b.setAttribute('aria-pressed',String(p===period));
        label.setText(selection().label);
        label.title='预览周期可随时切换，设为本单周期后会记住你的选择。';
        reset.hidden=!selection().manual;
        if (save) save.disabled=append.disabled=busy || !valid;
      };
      const render=()=>{
        if (this.disposed) return;
        updateButtons();
        if (!data) return;
        slider.value=String(at);
        precise.value=journalReplay.stamp(at).replace(' ','T');
        for (const [time,b] of chips) b.setAttribute('aria-pressed',String(time===at));
        slider.setAttribute('aria-valuetext',journalReplay.stamp(at));
        status.setText('');
        valid=false;
        try {
          const model=journalReplay.frame(data,period,at);
          const canvas=journalChart.drawReview(model,record,()=>root.ownerDocument.createElement('canvas'));
          canvas.setAttribute('role','img');
          canvas.setAttribute('aria-label',record.symbol+' '+period+' 回放至 '+journalReplay.stamp(at));
          stage.replaceChildren(canvas);
          info.setText((data.historical?'本机历史重绘 · ':'')+model.tip+(model.unknownRisk?' 该时刻的止损止盈未记录。':''));
          valid=true;
        } catch (error) {
          stage.empty(); info.setText(error.message);
        }
        updateButtons();
      };
      for (const p of journalReplay.periods) {
        buttons.set(p,button(top,p,()=>{period=p; render();}));
      }
      const label=top.createSpan({cls:'mt4-journal-muted'});
      if (inline) {
        const expand=button(top,'放大',()=>new ReplayModal(plugin,sourceId,ticket,{period,at}).open());
        expand.addClass('mt4-replay-expand');
      }
      const preferences=inline ? root.createDiv({cls:'mt4-replay-row mt4-replay-options'}) : top;
      const remember=button(preferences,'设为本单周期',()=>choose(period));
      const reset=button(preferences,'恢复自动',()=>choose(null));
      const choose=async value=>{
        if (busy) return;
        busy=remember.disabled=reset.disabled=true;
        try {
          await coordinator.choosePeriod(sourceId,ticket,value);
          period=selection().value;
          render();
          status.setText(value?'已记住本单周期。已保存的图片保持原样。':'已恢复按首次观察选择周期。');
        } catch (error) { status.setText(error.message); }
        finally { busy=remember.disabled=reset.disabled=false; updateButtons(); }
      };
      const status=root.createDiv({cls:'mt4-replay-status',attr:{role:'status'}});
      updateButtons();
      if (!record.close_time) {
        status.setText('还在持仓中。平仓后自动生成一张主图，也可以回来切换周期和时刻。');
        return;
      }
      status.setText('正在读取本机行情…');
      data=await coordinator.loadReplay(sourceId,ticket);
      if (this.disposed) return;
      for (const [p,b] of buttons) if (!data.series[p]) {
        b.disabled=true; b.title='缺少本机 '+p+' 行情';
      }
      const unavailable=!data.series[period];
      if (unavailable) period='H1';
      stage=root.createDiv({cls:'mt4-replay-stage'});
      if (inline) stage.addClass('mt4-replay-inline-stage');
      const controls=row();
      controls.addClass('mt4-replay-controls');
      controls.createEl('strong',{text:'回放至'});
      precise=controls.createEl('input',{attr:{type:'datetime-local',step:'1','aria-label':'回放时刻，MT4 服务器时间',
        min:journalReplay.stamp(record.open_time).replace(' ','T'),max:journalReplay.stamp(record.close_time).replace(' ','T')}});
      controls.createSpan({text:'MT4 服务器时间',cls:'mt4-journal-muted'});
      info=controls.createSpan({cls:'mt4-journal-muted'});
      precise.addEventListener('change',()=>{
        const value=Date.parse(precise.value+'Z')/1000;
        if (!Number.isSafeInteger(value) || value<record.open_time || value>record.close_time) {
          precise.value=journalReplay.stamp(at).replace(' ','T');
          status.setText('请选择入场至平仓之间的时刻。'); return;
        }
        at=value; render();
      });
      slider=root.createEl('input',{cls:'mt4-replay-slider',attr:{type:'range',min:String(record.open_time),
        max:String(record.close_time),step:'1','aria-label':'拖动回放时间轴'}});
      slider.addEventListener('input',()=>{
        at=Number(slider.value);
        valid=false; updateButtons();
        if (!this.pending) this.pending=root.ownerDocument.defaultView.requestAnimationFrame(()=>{this.pending=0; render();});
      });
      const {entry,groups,exit}=journalReplay.groupedEvents(record);
      const events=root.createDiv({cls:'mt4-replay-events'});
      const sameDay=journalReplay.stamp(entry.time).slice(0,10)===journalReplay.stamp(exit.time).slice(0,10);
      const chip=(parent,e)=>{
        const text=journalReplay.stamp(e.time);
        const when=sameDay?text.slice(11):text.slice(5);
        const b=button(parent,e.label,()=>{at=e.time; render();});
        b.createSpan({text:' '+when,cls:'mt4-replay-time'});
        b.title=e.label+' · '+text+'（MT4 服务器时间）';
        chips.push([e.time,b]);
      };
      const anchors=events.createDiv({cls:'mt4-replay-row mt4-replay-bookends'});
      chip(anchors,entry);
      anchors.createSpan({text:'→',cls:'mt4-journal-muted'});
      chip(anchors,exit);
      const count=anchors.createSpan({cls:'mt4-replay-count',
        text:groups.length?'止盈止损 · 共 '+groups.length+' 次调整':'未记录到止盈止损调整'});
      count.title='从每组首条变动起，5 分钟内的止盈、止损变动合计一次。仅统计已采集到的记录。';
      for (const group of groups) {
        const line=events.createDiv({cls:'mt4-replay-group',attr:{role:'group','aria-label':group.label}});
        line.createSpan({text:group.label,cls:'mt4-replay-ordinal'});
        const items=line.createDiv({cls:'mt4-replay-row mt4-replay-changes'});
        for (const event of group.items) chip(items,event);
      }
      const actions=row();
      actions.addClass('mt4-replay-foot');
      const store=async mode=>{
        if (busy || !valid) return;
        busy=true; updateButtons();
        const selected=period, instant=at;
        try {
          const changed=await coordinator.saveFrame(data,selected,instant,mode);
          status.setText(changed ? (mode==='main'?'已设为本单主图':'已追加到这笔交易下方')+' · '+selected+' '+journalReplay.stamp(instant) : '这张图已在日记里。');
        } catch (error) { status.setText(error.message); }
        finally { busy=false; updateButtons(); }
      };
      save=button(actions,'设为主图',()=>store('main'));
      save.addClass('mod-cta');
      append=button(actions,'追加这张图',()=>store('append'));
      if (inline) actions.appendChild(preferences);
      else actions.createSpan({text:'切换预览不会修改日记。',cls:'mt4-journal-muted'});
      actions.appendChild(status);
      render();
      if (unavailable) status.setText('缺少所选周期的行情，暂时显示 H1。');
    } catch (error) {
      if (this.disposed) return;
      root.querySelector('.mt4-replay-status')?.remove();
      if (inline) {
        root.empty();
        const {account,record}=coordinator.getTrade(sourceId,ticket);
        const asset=initial?.saved && plugin.app.vault.getAbstractFileByPath(
          journalRuntime.framePath(plugin.settings,account,record,initial.period,initial.at));
        if (asset?.extension==='png') {
          root.createEl('img',{cls:'mt4-replay-saved',attr:{src:plugin.app.vault.getResourcePath(asset),alt:'已保存的复盘图 #'+ticket}});
        }
        const line=root.createDiv({cls:'mt4-replay-row'});
        line.createSpan({text:asset?'已显示保存的主图，暂时无法读取回放行情。':error.message,cls:'mt4-journal-muted'});
        line.createEl('button',{text:'重新读取',attr:{type:'button'}}).addEventListener('click',()=>this.mount());
      } else root.createEl('p',{text:error.message,cls:'mt4-journal-error'});
    }
  }
}

// Obsidian owns the lifetime of each rendered code block, including in Live Preview.
class InlineReplay extends MarkdownRenderChild {
  constructor(containerEl,plugin,config) {
    super(containerEl);
    this.plugin=plugin;
    this.config=config;
  }
  onload() {
    const root=this.containerEl;
    const {source,ticket}=this.config;
    root.empty();
    root.addClass('mt4-replay-inline');
    const placeholder=root.createDiv({cls:'mt4-replay-loading',text:'正在准备交易回放…'});
    const show=()=>{
      if (this.unloaded || this.panel) return;
      this.observer?.disconnect();
      placeholder.remove();
      this.panel=new ReplayPanel(this.plugin,source,ticket,root,this.config,true);
      void this.panel.mount().catch(error=>{
        if (!this.unloaded) root.setText(error.message);
      });
    };
    const Observer=root.ownerDocument.defaultView?.IntersectionObserver;
    if (!Observer) { show(); return; }
    // Start just before the section scrolls into view. Do not allocate nine
    // full-size canvases at once when opening a busy trading day.
    this.observer=new Observer(entries=>{
      if (entries.some(entry=>entry.isIntersecting)) show();
    },{rootMargin:'650px 0px'});
    this.observer.observe(root);
  }
  onunload() {
    this.unloaded=true;
    this.observer?.disconnect();
    this.panel?.dispose();
  }
}

class TradeListModal extends Modal {
  constructor(plugin, sourceId) { super(plugin.app); this.plugin = plugin; this.sourceId = sourceId; }
  onOpen() {
    const account = this.plugin.getAccount(this.sourceId);
    this.contentEl.createEl('h2', { text: '交易回放与记录' });
    if (!account) { this.contentEl.createEl('p', { text: '先连接 MT4，识别账号和交易后会在这里出现。' }); return; }
    this.contentEl.createEl('p', { text: sourceName(account, this.plugin.settings) });
    const records = Object.values(account.records || {}).filter(record => record.type === 'buy' || record.type === 'sell')
      .sort((a, b) => b.open_time - a.open_time || b.ticket.localeCompare(a.ticket));
    if (!records.length) this.contentEl.createEl('p', { text: '这个账号还没有已执行交易，暂不生成日记；需要主动记录观察时可点“记一句”。' });
    for (const record of records) new Setting(this.contentEl)
      .setName(`#${record.ticket} · ${record.symbol} ${record.type === 'buy' ? '买入' : '卖出'}`)
      .setDesc(`${record.openDay || ''} · ${record.close_time ? '已平仓' : '尚未确认平仓'}`)
      .addButton(button => button.setButtonText(record.close_time ? '回放' : '选择周期').setCta().onClick(() => {
        this.close(); new ReplayModal(this.plugin,account.source.id,record.ticket).open();
      }))
      .addButton(button => button.setButtonText('定位这一笔').onClick(async () => {
        try { await this.plugin.openTrade(record.ticket, account.source.id); this.close(); }
        catch (error) { this.plugin.report(error); }
      }))
      .addButton(button => button.setButtonText('记一句').onClick(() => {
        this.close(); new QuickNoteModal(this.plugin, account.source.id, record.ticket).open();
      }));
  }
  onClose() { this.contentEl.empty(); }
}

class SetupModal extends Modal {
  constructor(plugin, done) { super(plugin.app); this.plugin = plugin; this.done = done; }
  onOpen() {
    const plugin = this.plugin, root = this.contentEl;
    plugin.setupModal = this;
    this.active = true;
    root.addClass('mt4-setup');
    const intro = root.createDiv({cls:'mt4-setup-header'});
    intro.createEl('h2', {text:'连接 MT4'});
    intro.createSpan({text:desktopName, cls:'mt4-setup-os'});
    root.createEl('p', {text:'采集器把交易记录保存在这台电脑上，Obsidian 将它们整理成日记。已挂载采集器 1.04？直接去第 3 步。', cls:'mt4-journal-muted'});
    const step = (num, title) => {
      const area = root.createDiv({cls:'mt4-setup-step'});
      const h = area.createEl('h3');
      h.createSpan({text:num}); h.createSpan({text:title});
      return area;
    };
    const action = (area, text, fn, primary=false) => {
      const btn = area.createEl('button', {text, cls:primary ? 'mod-cta' : ''});
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await fn(); } catch (err) { new Notice(err.message || String(err)); }
        finally { btn.disabled = false; }
      });
    };
    const get = step('1','下载 MT4 只读采集器');
    const repo = 'https://github.com/ArtemisLin/mt4-trade-journal-mac';
    const release = repo+'/releases/download/'+plugin.manifest.version+'/';
    const link = (parent, text, href, cls='external-link') => parent.createEl('a',{text,cls,attr:{href,target:'_blank',rel:'noopener noreferrer'}});
    const row = get.createDiv({cls:'mt4-setup-links'});
    link(row,'下载 MT4JournalBridge.ex4',release+'MT4JournalBridge.ex4','mt4-setup-download');
    link(row,'安装说明',repo+'#安装');
    get.createEl('p',{cls:'mt4-journal-muted',text:'Windows 和 macOS 通用，免编译。点击后从 GitHub 下载，保存文件即可，无需双击打开。'});
    const fallback = get.createEl('details');
    fallback.createEl('summary',{text:'下载有困难？完整安装包、源码与校验值'});
    const options = fallback.createDiv({cls:'mt4-setup-links'});
    link(options,'完整安装包',release+'MT4-Trade-Journal.zip');
    link(options,'采集器源码 .mq4',release+'MT4JournalBridge.mq4');
    link(options,'SHA-256 校验值',release+'SHA256SUMS.txt');
    fallback.createEl('p',{text:'完整包解压后，取 mt4 文件夹里的 .ex4。只在需要自行编译时下载 .mq4，将其放入 MQL4/Experts，用 MetaEditor 打开并点击 Compile。确认 0 errors 后刷新导航器。'});
    const mt = step('2','把采集器放到一张 MT4 图表上');
    const ol = mt.createEl('ol');
    for (const text of [
      '在 MT4 点 File → Open Data Folder（打开数据文件夹），把下载的 MT4JournalBridge.ex4 复制到 MQL4/Experts。',
      '点 View → Navigator（导航器），右键 Expert Advisors，选 Refresh（刷新）。',
      '把 MT4JournalBridge 拖到一张没有其他 EA 的图表上，点确定。保持这张图表打开。'
    ]) ol.createEl('li',{text});
    mt.createEl('p',{cls:'mt4-journal-muted',text:'无需开启自动交易、DLL 或 WebRequest。切换账号后请确认采集器仍在运行。'});
    const connect = step('3','选择本机终端');
    connect.createEl('p', {text:'查找只列出目录。点“连接”后会导入该目录的全部账号，账号和交易信息会明文保存在库中，请留意云同步。'});
    if (!plugin.settings.startDate) {
      const date = connect.createEl('label',{text:'首次导入起始日（可选）',cls:'mt4-setup-date'});
      this.since = date.createEl('input',{attr:{type:'date','aria-label':'首次导入起始日'}});
      connect.createEl('p',{cls:'mt4-journal-muted',text:'留空从首次快照当天开始。补录前请在 MT4 加载账户历史，采集器默认回看 30 天。'});
    }
    const search = connect.createDiv({cls:'mt4-setup-links'});
    action(search,'查找 MT4 终端',async () => {
      this.results.setText('正在查找…');
      const found = await journalBridge.discover(fs,path,os.homedir(),process.env);
      if (!this.active) return;
      this.found = found; this.renderFolders();
    },true);
    this.results = connect.createDiv({cls:'mt4-setup-results',attr:{'aria-live':'polite'}});
    const manual = connect.createEl('details');
    manual.createEl('summary',{text:'没有找到？粘贴 MT4 数据文件夹路径'});
    manual.createEl('p',{cls:'mt4-journal-muted',text:isWindows ?
      '在 MT4 点 File → Open Data Folder，选中资源管理器地址栏，按 Ctrl+C。便携安装也可用。' :
      '在 Finder 选中 MT4 数据文件夹，按 Option+Command+C。请粘贴 Mac 路径。'});
    const controls = manual.createDiv({cls:'mt4-setup-links'});
    const box=controls.createEl('input',{attr:{type:'text','aria-label':'数据文件夹路径',placeholder:isWindows ? 'D:\\MT4' : '/…/MQL4/Files/MT4JournalBridge'}});
    action(controls,'连接',async () => {
      await this.connect(journalBridge.resolveInput(path,box.value,process.env?.APPDATA));
      if (this.active) box.value='';
    });
    this.connected=connect.createDiv({cls:'mt4-setup-results'});
    this.listRow=(area,dir,connected)=>{
      const item=area.createDiv({cls:'mt4-setup-folder'});
      item.createEl('code',{text:dir});
      action(item,connected ? '停止同步' : '连接',()=>connected ? this.disconnect(dir) : this.connect(dir));
    };
    this.renderFolders();
    this.status=root.createDiv({cls:'mt4-setup-status',attr:{role:'status'}});
    this.updateStatus();
    const actions=root.createDiv({cls:'mt4-setup-bottom'});
    action(actions,'检查连接',()=>plugin.syncNow(true));
    action(actions,'打开交易侧栏',async()=>{ await plugin.openView(); this.close(); },true);
  }
  renderFolders() {
    this.results.empty(); this.connected.empty();
    const current=this.plugin.settings.sourceDirs;
    if (this.found) {
      const rest=this.found.filter(dir=>!current.some(d=>journalBridge.localPath(path,d) && journalBridge.key(path,d)===journalBridge.key(path,dir)));
      if (!rest.length) this.results.setText(this.found.length ? '找到的目录均已添加。' : '没有找到采集目录。请检查采集器是否已启动，或手动填写路径。');
      for (const dir of rest) this.listRow(this.results,dir,false);
    }
    if (current.length) this.connected.createEl('small',{text:'已选目录 · 停止同步会保留已有日记和缓存'});
    for (const dir of current) this.listRow(this.connected,dir,true);
  }
  async apply(dirs, start) {
    if (this.busy) return;
    this.busy=true;
    const p=this.plugin, prev=p.settings.sourceDirs, prevStart=p.settings.startDate;
    try {
      if (p.coordinator.running) await p.coordinator.running;
      if (!this.active) return;
      p.settings.sourceDirs=dirs;
      if (start && !p.settings.startDate) p.settings.startDate=start;
      try { await p.persist(); }
      catch (error) { p.settings.sourceDirs=prev; p.settings.startDate=prevStart; throw error; }
      p.coordinator.fileVersions.clear();
      if (this.active) this.renderFolders();
      await p.syncNow(false);
    } finally { this.busy=false; }
  }
  async connect(dir) {
    if (!await journalBridge.directory(fs,dir)) throw new Error('未找到 MT4JournalBridge 目录。请先挂载采集器，再确认 MT4 实际使用的数据文件夹。');
    if (!this.active) return;
    const dirs = this.plugin.settings.sourceDirs;
    const exists = dirs.some(d=>journalBridge.localPath(path,d) && journalBridge.key(path,d)===journalBridge.key(path,dir));
    await this.apply(exists ? dirs : [...dirs,dir],this.since?.value);
  }
  async disconnect(dir) {
    await this.apply(this.plugin.settings.sourceDirs.filter(d=>d!==dir));
  }
  updateStatus() {
    if (!this.active || !this.status) return;
    const p=this.plugin, c=p.coordinator;
    const records=[...new Set(c.sourceFiles.values())].map(id=>c.accounts[id]).filter(Boolean);
    const active=records.filter(a=>accountStatus(a,records)==='正在采集').length;
    const error=p.lastError || c.errors[0];
    const text=error ? '需要检查 · '+error :
      !p.settings.sourceDirs.length ? '尚未连接 · 选择目录后才会读取记录' :
      active ? '已连接 · 正在采集 '+active+' 个账号，已识别 '+records.length+' 个账号' :
      records.length ? '已读到历史记录 · 暂无实时采集，请检查 MT4 连接' :
      '等待采集 · 请检查目录、账号登录和图表上的采集器';
    if (this.since && p.settings.startDate) { this.since.value=p.settings.startDate; this.since.disabled=true; }
    this.status.dataset.state=error ? 'error' : active ? 'ready' : 'idle';
    if (this.status.textContent!==text) this.status.setText(text);
  }
  onClose() {
    this.active=false;
    if (this.plugin.setupModal===this) this.plugin.setupModal=null;
    this.contentEl.empty(); this.done?.();
  }
}

class JournalSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const root = this.containerEl; root.empty();
    const plugin = this.plugin;
    root.createEl('h2', { text: 'MT4 Trade Journal · '+desktopName });
    new Setting(root).setName('MT4 采集目录')
      .setDesc('已选 '+plugin.settings.sourceDirs.length+' 个目录。查找不会导入，连接后读取目录中的全部账号和本地历史行情。请留意云同步。')
      .addButton(button=>button.setButtonText('连接 MT4').setCta().onClick(()=>plugin.openSetup(()=>this.display())));
    new Setting(root).setName('交易日志根文件夹').setDesc('库内相对路径。各账号自动建立“模拟账户-账号”或“实盘账户-账号”子文件夹。').addText(input => input.setValue(plugin.settings.journalFolder).onChange(async value => {
      try { plugin.settings.journalFolder = journalRuntime.safeVaultPath(value); await plugin.persist(); }
      catch (_) { /* Keep the last valid value while typing. */ }
    }));
    new Setting(root).setName('日记模板').setDesc('库内 .md 路径，可使用 {{date}}；必须保留自动区域的两行边界标记。留空使用内置模板。').addText(input => input.setValue(plugin.settings.templatePath).onChange(async value => {
      plugin.settings.templatePath = value.trim(); await plugin.persist();
    }));
    new Setting(root).setName('首次导入起始日').setDesc('留空时按首次有效快照的服务器日期开始。调早可补录可用历史；已有日记不会被删除。').addText(input => {
      input.inputEl.type = 'date'; input.setValue(plugin.settings.startDate).onChange(async value => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
        plugin.settings.startDate = value; plugin.coordinator.fileVersions.clear(); await plugin.persist();
      });
    });
    root.createEl('p', { text: '仅在有开仓、平仓或订单修改记录的日期自动创建日记；没有交易的日期不预建文件。主动使用“记一句”时可以另外留下观察。', cls: 'mt4-journal-muted' });
    new Setting(root).setName('检查间隔').setDesc('2–60 秒；仅检测文件变化，不会反复写入相同订单。').addDropdown(input => {
      for (const seconds of [2, 5, 10, 30, 60]) input.addOption(String(seconds), seconds + ' 秒');
      input.setValue(String(plugin.settings.pollSeconds)).onChange(async value => {
        plugin.settings.pollSeconds = Number(value); await plugin.persist(); plugin.startPolling();
      });
    });
    root.createEl('p', { text: `交易归档、“打开今天”和速记日期以 MT4 服务器日期为准；未连接过 MT4 时回退 ${plugin.settings.timeZone} 的日期。速记时刻使用本机时区。历史跨夏令时不做未经证实的 UTC 换算。`, cls: 'mt4-journal-muted' });
    root.createEl('h3', { text: '账号别名' });
    for (const account of Object.values(plugin.coordinator.accounts)) {
      const source = account.source;
      new Setting(root).setName(`${journalRuntime.accountTypeName(source.account_type)} ${source.login} · ${source.server}`).setDesc('别名只用于展示，文件夹保留完整账号；去重始终按服务器、账号和订单号。').addText(input => input
        .setPlaceholder('例如：黄金模拟 / 黄金实盘')
        .setValue(plugin.settings.accountAliases[source.id] || '')
        .onChange(async value => {
          plugin.settings.accountAliases[source.id] = value.trim();
          for (const record of Object.values(account.records || {})) {
            if (record.openDay) plugin.coordinator.markDay(record.openDay, source.id);
            if (record.closeDay) plugin.coordinator.markDay(record.closeDay, source.id);
          }
          await plugin.persist(); plugin.refreshViews();
        }));
    }
    new Setting(root).setName('补录与重建').setDesc('重新读取快照并刷新已有缓存涉及的日期；仅替换自动区域。').addButton(button => button.setButtonText('核对并重建日记').onClick(async () => {
      for (const account of Object.values(plugin.coordinator.accounts)) for (const record of Object.values(account.records || {})) {
        if (['buy', 'sell'].includes(record.type)) plugin.coordinator.markTrade(account.source.id, record.ticket);
        if (record.openDay) plugin.coordinator.markDay(record.openDay, account.source.id);
        if (record.closeDay) plugin.coordinator.markDay(record.closeDay, account.source.id);
      }
      await plugin.syncNow(true);
    }));
  }
}

class MT4JournalPlugin extends Plugin {
  async onload() {
    if (!Platform.isDesktopApp || (!isWindows && process.platform !== 'darwin')) {
      new Notice('MT4 交易日记支持 Windows 和 macOS 桌面版。'); return;
    }
    this.lastError = '';
    this.persistQueue = Promise.resolve();
    let saved;
    try { saved = await this.loadData(); }
    catch (error) { new Notice('交易日记缓存读取失败，已停止同步以保护原文件。'); throw error; }
    if (saved && (!saved.settings || typeof saved.accounts !== 'object' || saved.accounts === null)) {
      throw new Error('交易日记缓存格式不正确，已停止同步；不会清空已有记录。');
    }
    this.settings = { ...DEFAULTS, ...(saved?.settings || {}), accountAliases: { ...(saved?.settings?.accountAliases || {}) } };
    this.settings.replayVersion = 3;
    this.settings.tradeNotesEnabled = false;
    this.settings.autoCreateToday = false;
    this.settings.dailyReviewEnabled = true;
    this.settings.journalLayoutVersion = 4;
    this.settings.sourceDirs = Array.isArray(this.settings.sourceDirs) ? this.settings.sourceDirs : [];
    this.settings.pollSeconds = Math.max(2, Math.min(60, Number(this.settings.pollSeconds) || 2));
    this.coordinator = new journalRuntime.SyncCoordinator({
      vault: this.app.vault, fs, path, core: journalCore, settings: this.settings,
      accounts: saved?.accounts || {}, persist: () => this.persist()
    });
    const isJournal = file => {
      const day=/(?:^|\/)(\d{4}-\d{2}-\d{2})\.md$/.exec(file)?.[1];
      if (!day) return false;
      try {
        return Object.values(this.coordinator.accounts).some(account =>
          journalRuntime.dailyPath(this.settings,day,account)===file);
      } catch (_) { return false; }
    };
    this.registerMarkdownPostProcessor?.((el,ctx)=>{
      if (isJournal(ctx.sourcePath)) journalLayout.styleReading(el,ctx.sourcePath.slice(-13,-3));
    });
    // Use Obsidian's CodeMirror instance. No decorations in Source mode.
    if (this.registerEditorExtension) {
      const { StateField, EditorState } = require('@codemirror/state');
      const { EditorView, Decoration, WidgetType } = require('@codemirror/view');
      const { editorInfoField, editorLivePreviewField } = require('obsidian');
      this.registerEditorExtension(journalEditor.makeEditorExtension({
        StateField,EditorState,EditorView,Decoration,WidgetType,editorInfoField,editorLivePreviewField,isJournal
      }));
    }
    this.registerMarkdownCodeBlockProcessor('mt4-replay',(source,el,ctx)=>{
      try {
        if (source.length>512) throw new Error('交易回放标记异常。');
        const config=JSON.parse(source);
        if (typeof config?.source!=='string' || typeof config.ticket!=='string' ||
            !journalReplay.periods.includes(config.period) || !Number.isSafeInteger(config.at) ||
            typeof config.saved!=='boolean') throw new Error('交易回放参数不完整。');
        const {account,record}=this.coordinator.getTrade(config.source,config.ticket);
        if (!record.close_time || config.close!==record.close_time ||
            config.at<record.open_time || config.at>record.close_time ||
            ctx.sourcePath!==journalRuntime.tradePath(this.settings,account,record))
          throw new Error('回放与当前日记不匹配，请到原订单查看。');
        ctx.addChild(new InlineReplay(el,this,config));
      } catch (error) { el.setText(error.message); }
    });
    this.registerView(VIEW, leaf => new JournalView(leaf, this));
    this.addSettingTab(new JournalSettings(this.app, this));
    this.addRibbonIcon('notebook-pen', 'MT4 交易日记', () => this.openView());
    this.statusBar = this.addStatusBarItem(); this.statusBar.addClass('mt4-journal-status');
    this.statusBar.addEventListener('click', () => this.openView());
    this.addCommand({ id: 'connect-mt4', name: '连接 MT4 / 安装采集器', callback: () => this.openSetup() });
    this.addCommand({ id: 'open-today', name: '打开今天的交易日记', callback: () => this.openToday().catch(error => this.report(error)) });
    this.addCommand({ id: 'quick-note', name: '记一句交易想法', callback: () => new QuickNoteModal(this).open() });
    this.addCommand({ id: 'sync-now', name: '立即同步 MT4', callback: () => this.syncNow(true) });
    this.addCommand({ id: 'open-panel', name: '打开交易侧栏', callback: () => this.openView() });
    this.addCommand({ id: 'review-trade', name: '在每日日记中定位交易', callback: () => new TradeListModal(this).open() });
    this.addCommand({ id: 'replay-trade', name: '交易回放', callback: () => new TradeListModal(this).open() });
    this.registerObsidianProtocolHandler?.('mt4-replay', args => {
      if (!/^[a-zA-Z0-9_-]+$/.test(args.source) || !/^[0-9]+$/.test(args.ticket)) return;
      try {
        this.coordinator.getTrade(args.source,args.ticket);
        new ReplayModal(this,args.source,args.ticket).open();
      } catch (error) { this.report(error); }
    });
    this.app.workspace.onLayoutReady(() => {
      if (this.stopped) return;
      this.startPolling(); void this.syncNow(false);
      if (!saved && !this.settings.sourceDirs.length) {
        this.openSetup();
        void this.persist().catch(error=>this.report(error));
      }
    });
  }
  openSetup(done) {
    if (this.setupModal) return;
    new SetupModal(this,done).open();
  }
  persist() {
    const run = () => this.saveData({ schema_version: 1, settings: this.settings, accounts: this.coordinator?.accounts || {} });
    this.persistQueue = (this.persistQueue || Promise.resolve()).catch(() => {}).then(run);
    return this.persistQueue;
  }
  startPolling() {
    if (this.pollId) window.clearInterval(this.pollId);
    this.pollId = window.setInterval(() => { void this.syncNow(false); }, this.settings.pollSeconds * 1000);
  }
  async syncNow(manual = false) {
    if (!this.coordinator) return;
    try {
      const result = await this.coordinator.sync({ forceRead: manual });
      this.lastError = '';
      if (manual) {
        const images = result.writtenScreenshots ? `，添加复盘图 ${result.writtenScreenshots} 张` : '';
        const issues = this.coordinator.errors.length ? '，有待处理项，见侧栏' : '';
        new Notice(`核对完成，新增 ${result.inserted}，更新 ${result.updated}，更新日记 ${result.writtenDays} 篇${images}${issues}`);
      }
      this.refreshViews(); return result;
    } catch (error) { this.lastError = error.message; this.refreshViews(); if (manual) this.report(error); }
  }
  refreshViews() {
    const accounts = Object.values(this.coordinator?.accounts || {});
    this.setupModal?.updateStatus();
    const linked = new Set(this.coordinator.sourceFiles.values());
    const active = accounts.filter(account => linked.has(account.source.id) && accountStatus(account, accounts) === '正在采集').length;
    const errors = (this.coordinator?.errors.length || 0) + (this.lastError ? 1 : 0);
    this.statusBar?.setText(`MT4 ${errors ? '待处理' : active ? '已连接' : '等待采集'} · ${accounts.length} 账号`);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.render();
  }
  report(error) { this.lastError = error.message || String(error); new Notice(this.lastError); this.refreshViews(); }
  async openView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) { leaf = this.app.workspace.getRightLeaf(false); if (!leaf) return; await leaf.setViewState({ type: VIEW, active: true }); }
    this.app.workspace.revealLeaf(leaf);
  }
  getAccount(sourceId) {
    const accounts = Object.values(this.coordinator?.accounts || {});
    if (sourceId) return accounts.find(account => account.source.id === sourceId) || null;
    const selected = sourceId || this.settings.selectedAccountId;
    return accounts.find(account => account.source.id === selected)
      || accounts.sort((a, b) => b.captured_at_utc - a.captured_at_utc)[0] || null;
  }
  async openToday(sourceId) {
    const account = this.getAccount(sourceId);
    if (!account) { new Notice('先连接 MT4，识别账号后再创建该账号的日记。'); return; }
    const day = this.currentDay(account.source.id);
    const result = await journalRuntime.writeDay({ vault: this.app.vault, core: journalCore, settings: this.settings, accounts: this.coordinator.accounts, account, day });
    if (result.skipped) { new Notice('这个账号今天没有交易记录，暂不生成日记。发生交易后会自动创建；也可以用“记一句”主动记录观察。'); return; }
    const target = journalRuntime.dailyPath(this.settings, day, account);
    const file = this.app.vault.getAbstractFileByPath(target);
    if (file) await this.app.workspace.getLeaf(false).openFile(file);
  }
  currentDay(sourceId) {
    const account = this.getAccount(sourceId);
    return journalRuntime.currentDay(this.settings, account ? [account] : [], journalCore);
  }
  async openTrade(ticket, sourceId) {
    const account = this.getAccount(sourceId);
    if (!account) throw new Error('请先选择交易所属账号。');
    const record = account.records?.[String(ticket)];
    if (!record || !['buy', 'sell'].includes(record.type)) throw new Error('找不到这个账号下的已执行交易。');
    const result = await journalRuntime.writeTrade({ vault: this.app.vault, core: journalCore, settings: this.settings, accounts: this.coordinator.accounts, account, record });
    await this.app.workspace.openLinkText(result.path.replace(/\.md$/, '') + (result.subpath || '#订单 ' + record.ticket), '', false);
  }
  async addQuickNote(day, text, sourceId, ticket) {
    if (!String(text || '').trim()) throw new Error('请先写一句记录。');
    const account = this.getAccount(sourceId);
    if (!account) throw new Error('请先选择记录所属账号。');
    let target;
    if (ticket) {
      const result = await journalRuntime.writeTrade({ vault: this.app.vault, core: journalCore, settings: this.settings, accounts: this.coordinator.accounts, account, ticket });
      target = result.path;
    } else {
      await journalRuntime.writeDay({ vault: this.app.vault, core: journalCore, settings: this.settings, accounts: this.coordinator.accounts, account, day, allowEmpty: true });
      target = journalRuntime.dailyPath(this.settings, day, account);
    }
    const file = this.app.vault.getAbstractFileByPath(target);
    const context = [account ? sourceName(account, this.settings) : '', ticket ? '订单 #' + ticket.replace(/[\r\n]/g, '') : ''].filter(Boolean).join(' · ');
    const stamp = new Intl.DateTimeFormat('zh-CN', { timeZone: this.settings.timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date());
    await this.app.vault.process(file, content => journalRuntime.insertQuickNote(content, text, stamp, context, ticket));
  }
  onunload() { this.stopped=true; this.setupModal?.close(); if (this.pollId) window.clearInterval(this.pollId); }
}

module.exports = MT4JournalPlugin;
