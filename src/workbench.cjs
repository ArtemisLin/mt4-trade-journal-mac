// Appended to the desktop plugin bundle. Only the selected account may be read.
const P = journalPlanning;
function recentQuote(plugin,a){
  if (!a || (plugin.coordinator.sourceHealth && !liveAccount(plugin.coordinator,a))) return null;
  const age=Date.now()/1000-a.captured_at_utc;
  return journalBridge.freshQuote(a,age) && accountStatus(a,Object.values(plugin.coordinator.accounts))==='正在采集' ? a.planning:null;
}
function connectDesk(plugin){
  if(plugin.openSetup)return plugin.openSetup();
  new SetupModal(plugin).open();
}
function openDesk(plugin,tab='form'){
  const account=plugin.getAccount();
  if(!account)return connectDesk(plugin);
  new DecisionDesk(plugin,account.source.id,tab).open();
}
function ui(parent,tag,text,cls){
  return parent.createEl(tag,{...(text==null?{}:{text:String(text)}),...(cls?{cls}:{})});
}
const small=(p,t)=>ui(p,'div',t,'tj-muted');
function action(root,title,fn,primary=false){
  const b=ui(root,'button',title,primary?'mod-cta':'');
  b.type='button';
  b.addEventListener('click',async()=>{
    if(b.disabled)return;
    b.disabled=true;
    try{await fn()}catch(e){new Notice(e.message||String(e))}
    finally{b.disabled=false}
  });
  return b;
}
function icon(el,name){
  if(typeof setIcon!=='function')return;
  const span=ui(el,'span',null,'tj-icon');
  span.setAttribute('aria-hidden','true');
  setIcon(span,name);
}
function heading(parent,name,symbol){
  const title=ui(parent,'div',name,'tj-heading');
  icon(title,symbol);
  return title;
}
function todayEntry(plugin,id){
  const account=plugin.getAccount(id);
  if(!account)return {available:false};
  const day=plugin.currentDay(account.source.id);
  const target=journalRuntime.dailyPath(plugin.settings,day,account);
  const file=plugin.app.vault.getAbstractFileByPath(target);
  const available=!!file||journalRuntime.hasTradeActivity(day,account)||P.book(plugin.settings,account).some(p=>p.day===day);
  return {account,day,target,file,available};
}
function field(parent,label,value='',type='text',placeholder=''){
  const wrap=ui(parent,'label',null,'tj-field');
  ui(wrap,'span',label);
  const opts=Array.isArray(type);
  const el=ui(wrap,opts?'select':type==='area'?'textarea':'input');
  if(opts)for(const [key,name] of type){const option=ui(el,'option',name);option.value=key}
  else if(type==='area'){el.rows=2;el.maxLength=1500}
  else{el.type=type;if(type==='number')el.step='any';else el.maxLength=140}
  el.placeholder=placeholder;el.value=String(value??'');
  return el;
}
function grid(parent,n=3){return ui(parent,'div',null,'tj-grid tj-cols-'+n)}
function group(parent,title,open=false){
  const d=ui(parent,'details');ui(d,'summary',title);d.open=open;return d;
}
function metric(root,name,value,foot=''){
  const cell=ui(root,'div',null,'tj-metric');small(cell,name);ui(cell,'strong',value);if(foot)small(cell,foot);return cell;
}
function table(parent,head,rows,selected=null){
  const el=ui(ui(parent,'div',null,'tj-scroll'),'table');
  for(const list of [head,...rows]){
    const tr=ui(el,'tr');
    if(list===selected)tr.setAttribute('data-selected','true');
    for(const text of list)ui(tr,list===head?'th':'td',text);
  }
}
const readNumber=el=>el.validity?.badInput?NaN:el.value.trim()===''?null:Number(el.value);
const num=x=>Number.isFinite(x)?Number(x.toFixed(8)):'—';
const status=p=>p.observe?'仅观察':p.cancelled?'已放弃':p.tickets.length?'已关联':'待关联';
const signs=x=>x>0?'净多 '+num(x):x<0?'净空 '+num(-x):'净额为零';
const tabs={form:'开仓计算',stats:'统计与研究'};
function atServer(a){
  const offset=a.server_utc_offset_minutes??a.lastKnownServerOffsetMinutes;
  return Number.isFinite(offset)?Math.floor(Date.now()/1000)+offset*60:null;
}
async function planHistory(plugin,a,symbol,start,end,framePeriod){
  for(const dir of plugin.settings.sourceDirs||[]){
    try{
      if(!path.isAbsolute(dir)||!/^[a-zA-Z0-9_-]+$/.test(a.source.id))continue;
      const name=path.join(dir,'mt4-journal-'+a.source.id+'.json');
      const stat=await fs.lstat(name);if(!stat.isFile()||stat.size>32*1024*1024)continue;
      const source=journalCore.parseSnapshot(await fs.readFile(name,'utf8')).source;
      if(['login','id','terminal_id','server'].some(k=>source[k]!==a.source[k]))continue;
      if(framePeriod){
        const trade={symbol,type:'buy',ticket:'0',open_time:start-1,close_time:start,orderChanges:[]};
        const packet=await journalReplay.fromHistory(fs,path,dir,a.source,trade);
        const data=journalReplay.compile(packet,a.source,trade,true);
        const model=journalReplay.frame(data,framePeriod,start);
        if(model.bars.filter(b=>!b.empty).length<2)continue;
        return {...model,blind:true,beforeClose:true,shownTrade:{stop_loss:0,take_profit:0}};
      }
      return await journalReplay.minutesForPlan(fs,path,dir,a.source,symbol,start,end);
    }catch(_){/* Another configured terminal may have this account's history. */}
  }
  return [];
}
async function savePlanImage(plugin,a,p,root){
  const period=journalReplay.periods.includes(p.input.period)?p.input.period:'H1';
  const model=await planHistory(plugin,a,p.input.symbol,p.at,p.at,period);
  if(!model.bars)return false;
  const canvas=journalChart.drawReview(model,{},()=>root.ownerDocument.createElement('canvas'));
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)return false;
  const folder=journalRuntime.accountDirectory(plugin.settings,a)+'/截图';
  const file=folder+'/plan-'+p.id+'-'+period+'.png';
  const vault=plugin.app.vault;
  await journalRuntime.ensureFolder(vault,folder);
  await vault.createBinary(file,await blob.arrayBuffer());
  p.image=file;p.imagePeriod=period;
  return true;
}
function amount(n){
  return Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
}
const signed=n=>(n>0?'+':'')+amount(n);
const goldFilter='@gold-usd';
function drawCurve(panel,title,ys,unit,points,open){
  const head=ui(panel,'div',null,'tj-chart-title');
  ui(head,'h4',title);small(head,unit+' · 按'+(open?'平仓':'计划结束')+'顺序');
  const canvas=ui(panel,'canvas',null,'tj-curve'),ctx=canvas.getContext('2d');
  const axis=P.curveAxis(ys),last=ys.length-1;
  if(!ctx||!last)return;
  const readout=ui(panel,'div',null,'tj-readout'),label=small(readout,'');
  let selected=last;
  if(open)action(readout,'查看这笔日记',()=>open(points[selected-1]));
  canvas.tabIndex=0;
  canvas.setAttribute('aria-label',title+'（'+unit+'），左右键逐笔查看');
  canvas.setAttribute('role','slider');
  canvas.setAttribute('aria-valuemin','1');canvas.setAttribute('aria-valuemax',String(last));
  const width=Math.max(canvas.clientWidth||740,300),height=width<500?178:196;
  canvas.width=width*2;canvas.height=height*2;
  ctx.scale(2,2);
  const css=canvas.ownerDocument.defaultView?.getComputedStyle?.(panel);
  const color=(key,fallback)=>css?.getPropertyValue(key)?.trim()||fallback;
  const muted=color('--text-muted','#81818b'),accent=color('--interactive-accent','#9271d9');
  const gridColor=color('--background-modifier-border','#8a8a8a55');
  ctx.font='12px system-ui, sans-serif';
  const tick=v=>v.toLocaleString('en-US',{maximumFractionDigits:axis.digits});
  const left=Math.max(38,...axis.ticks.map(v=>(ctx.measureText(tick(v))?.width||36)+11));
  const right=width-14,top=14,bottom=height-28;
  const x=j=>left+(right-left)*j/last;
  const y=v=>top+(bottom-top)*(axis.high-v)/(axis.high-axis.low);
  const line=(x1,y1,x2,y2,c,w=1)=>{
    ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);
    ctx.strokeStyle=c;ctx.lineWidth=w;ctx.stroke();
  };
  const draw=()=>{
    ctx.clearRect(0,0,width,height);
    ctx.textBaseline='middle';ctx.textAlign='right';ctx.fillStyle=muted;
    for(const v of axis.ticks){
      line(left,y(v),right,y(v),v===0?muted:gridColor,v===0?1.2:1);
      ctx.fillText(tick(v),left-8,y(v));
    }
    const count=Math.min(width<480?3:5,last);
    ctx.textBaseline='bottom';
    for(let i=0;i<=count;i++){
      const j=Math.round(last*i/count);
      ctx.textAlign=i===count?'right':i?'center':'left';
      ctx.fillText(j?'第 '+j+(open?' 笔':' 份'):'起点',x(j),height-2);
    }
    ctx.beginPath();ctx.moveTo(x(0),y(ys[0]));
    for(let i=1;i<=last;i++)ctx.lineTo(x(i),y(ys[i]));
    ctx.strokeStyle=accent;ctx.lineWidth=2.4;ctx.lineJoin='round';ctx.stroke();
    const sx=x(selected),sy=y(ys[selected]);
    ctx.setLineDash([3,4]);line(sx,top,sx,bottom,muted);ctx.setLineDash([]);
    ctx.fillStyle=accent;ctx.beginPath();ctx.arc(sx,sy,4,0,Math.PI*2);ctx.fill();
    const point=points[selected-1];
    const summary='第 '+selected+(open?' 笔':' 份')+' · '+point.day+'　'+signed(ys[selected]-ys[selected-1])+'　累计 '+signed(ys[selected])+' '+unit;
    label.setText(summary);canvas.setAttribute('aria-valuenow',String(selected));canvas.setAttribute('aria-valuetext',summary);
  };
  const select=j=>{const k=Math.min(last,Math.max(1,j));if(k!==selected){selected=k;draw()}};
  const pick=e=>{
    const r=canvas.getBoundingClientRect();
    if(r.width)select(Math.round(((e.clientX-r.left)*width/r.width-left)/(right-left)*last));
  };
  canvas.addEventListener('pointermove',pick);canvas.addEventListener('click',pick);
  canvas.addEventListener('keydown',e=>{
    const k={ArrowLeft:selected-1,ArrowRight:selected+1,Home:1,End:last}[e.key];
    if(k==null)return;
    e.preventDefault();e.stopPropagation();select(k);
  });
  draw();
}
function fundingView(root,a,ledger){
  const f=ledger,currency=a.source.currency,last=f.stages.at(-1);
  if(!f.events.length){
    small(root,'未同步到资金流水，无法核对初始本金。');
    return;
  }
  const title='账户资金 · '+(last?'最近一次余额变动 '+signed(last.delta):'信用调整')+' '+currency;
  const box=group(root,title);
  small(box,'全账户 · 所有品种与已同步历史 · MT4 服务器时间。入金、出金和信用调整不计入交易结果。');
  const sums=grid(box,3);
  metric(sums,'余额流水净额',amount(f.incoming+f.outgoing),'增加 '+signed(f.incoming)+' / 减少 '+signed(f.outgoing));
  metric(sums,'全账户已实现盈亏',signed(f.pnl),f.count+' 笔平仓');
  metric(sums,'快照余额',amount(f.balance),f.balanceAt?P.stamp(f.balanceAt):'');
  if(f.priorCount)small(box,'含日记开始前的 '+f.priorCount+' 笔，合计 '+signed(f.priorPnl)+' '+currency+'。这些交易只用于账户核对。');
  if(!f.verified){
    small(box,f.tied?'同秒有多笔流水或成交，无法判定先后。':'余额未核平、缺少初始流水或存在其他调整，暂不推算各段本金和收益率。');
    table(box,['时间','类型','金额'],f.events.map(e=>[P.stamp(e.at),e.type==='credit'?'信用调整':'余额变动',signed(e.delta)]));
    return;
  }
  const recent=ui(box,'div',null,'tj-tip');
  small(recent,'最近变动前 '+amount(last.before)+'　变动后 '+amount(last.start)+' '+currency);
  small(recent,last.count?'此后 '+last.count+' 笔已平仓 · '+signed(last.pnl)+' '+currency:'此后尚无平仓');
  table(box,['资金变动时间','增减','变动后余额','之后平仓','已实现净额','阶段收益率'],f.stages.slice().reverse().map(s=>
    [P.stamp(s.at),signed(s.delta),amount(s.start),s.count+' 笔',signed(s.pnl),P.pct(s.rate)]));
  small(box,'每次余额变动开始新阶段，至下次变动为止。阶段收益率 = 阶段内平仓净盈亏 ÷ 变动后余额。不含浮动盈亏。跨资金变动持仓或尚无平仓时不显示比率。');
  small(box,'余额流水还可能包含经纪商调账，请与 MT4 对账单核对。');
}

// Resolve the source account even when another account is selected in the desk.
// Duplicate timestamps are ambiguous; in that case use the ID-bound list instead.
const planFields=[['lots','手数'],['entry','入场价'],['sl','止损价'],['tp','止盈价']];
function sameValues(a,b){return planFields.every(([k])=>a[k]===b[k])}
function journalPlanOptions(plugin,path,data){
  const day=path.slice(-13,-3);
  const matches=(plugin.settings.planBook||[]).filter(p=>{
    if(p.day!==day||P.stamp(p.at)!==data.stamp||p.input.symbol!==data.symbol||
      P.direction(p.input.side)!==data.side||!!p.observe!==(data.kind==='仅观察'))return false;
    const a=plugin.getAccount(p.source);
    return a&&a.source.id===p.source&&journalRuntime.dailyPath(plugin.settings,day,a)===path;
  });
  if(matches.length!==1)return matches.length?{notice:'同一时间有多份计划，请从「已存记录」编辑。'}:{};
  const p=matches[0],options={cancelled:p.cancelled};
  const visible={entry:Number(data.entry),sl:Number(data.sl),tp:Number(data.tp),lots:data.lots?Number(data.lots):null};
  if(P.editable(p))options.edit=()=>openPlanEditor(plugin,p);
  if(!sameValues(visible,P.editValues(p))){
    // A source-mode edit may have changed only the first line of a saved
    // card. Never display the old risk next to a different order.
    try{
      const revised=P.revisePlan(p,visible);
      const preview=journalLayout.planFromSource(P.original({...p,...revised}));
      if(!preview)throw Error('无法核对试算。');
      for(const key of ['loss','fraction','win','ratio','breakEven','liquidation','details'])data[key]=preview[key];
      options.notice=options.edit?'已按日记中的参数重算，点「编辑计划」保存到已存记录。':'日记参数与存档不同，仅显示试算，未改动历史记录。';
    }catch(e){
      options.invalid=true;options.notice='日记参数与存档不同。'+e.message;
    }
  }
  if(!options.notice&&p.tickets.length)options.execution=P.execution(p,plugin.getAccount(p.source));
  return options;
}
function planTarget(plugin,p){
  const account=plugin.getAccount(p.source);
  if(!account||account.source.id!==p.source||!P.book(plugin.settings,account).includes(p))
    throw Error('找不到原账号的计划，请重新打开日记。');
  if(!P.editable(p))throw Error('计划已关联、已放弃或已验证，保留原始记录。');
  const path=journalRuntime.dailyPath(plugin.settings,p.day,account);
  const file=plugin.app.vault.getAbstractFileByPath(path);
  if(!file||file.extension!=='md')throw Error('找不到原日记，请先核对文件位置。');
  return file;
}
async function openPlanEditor(plugin,p){
  try{
    const file=planTarget(plugin,p);
    const block=P.editBlock(await plugin.app.vault.read(file),p);
    new PlanEditor(plugin,p,file.path,block).open();
  }catch(e){new Notice(e.message)}
}
async function commitPlanEdit(plugin,p,path,initial,version,values){
  await plugin.coordinator.running;
  const vault=plugin.app.vault;
  const check=()=>{
    const file=planTarget(plugin,p);
    if(file.path!==path||p.input!==version)throw Error('计划已变动，请重新打开编辑。');
    return file;
  };
  const file=check(),parts=P.revisePlan(p,values);
  const old={input:p.input,calc:p.calc,editedAt:p.editedAt,revisions:p.revisions};
  const revision={at:p.editedAt??p.created,input:p.input,calc:p.calc};
  const next={...p,...parts,editedAt:Math.floor(Date.now()/1000),revisions:[...(p.revisions||[]),revision]};
  let written;
  await vault.process(file,text=>{
    check();
    const block=P.editBlock(text,p);
    if(block.raw!==initial.raw)throw Error('日记中的计划已被修改，请重新打开编辑。');
    const updated=P.replacePlanNumbers(text,block,next);
    written=P.editBlock(updated,next);
    return updated;
  });
  try{
    check();
    Object.assign(p,parts,{editedAt:next.editedAt,revisions:next.revisions});
    await plugin.persist();
  }catch(error){
    Object.assign(p,old);
    // Restore only our own numeric change, preserving any other note edits.
    await vault.process(file,text=>{
      const block=P.editBlock(text,next);
      if(block.raw!==written.raw)throw Error('保存失败且日记有新修改，请核对日记与已存记录。');
      return text.slice(0,block.from)+initial.raw+text.slice(block.from+block.raw.length);
    });
    throw error;
  }
}
// Reading view can render a paragraph without its heading. Prefer the generated marker.
function readingTicket(ctx,p) {
  const info=ctx.getSectionInfo?.(p);
  if (!info?.text || !Number.isInteger(info.lineStart)) return '';
  const lines=info.text.split(/\r?\n/);
  for(let n=info.lineStart;n>=Math.max(0,info.lineStart-3);n--){
    const match=/^<!-- mt4-journal:trade:(\d+):auto:start -->$/.exec(lines[n]);
    if (match) return match[1];
  }
  return '';
}
function journalTagOptions(plugin,path,ticket,data) {
  if (data.kind!=='trade' || !/(?:^|\/)\d{4}-\d\d-\d\d\.md$/.test(path)) return;
  const settings=plugin.settings,day=path.slice(-13,-3);
  const matches=[];
  for(const a of Object.values(plugin.coordinator.accounts)){
    if(journalRuntime.dailyPath(settings,day,a)!==path)continue;
    const records=ticket?[a.records?.[ticket]]:Object.values(a.records||{});
    for(const r of records){
      if(!P.trade(r)||r.openDay!==day||r.symbol!==data.symbol||P.stamp(r.open_time)!==data.opened||
         (r.type==='buy'?'买入':'卖出')!==data.side||Number(data.lots)!==r.lots||
         Number(data.entry)!==r.open_price||!!r.close_time!==!!data.closed)continue;
      const tag=journalCore.tradeReview(a.source,r,settings);
      if(data.closed&&(P.stamp(r.close_time)!==data.closed||tag.amount!==Number(data.amount)||a.source.currency!==data.currency))continue;
      matches.push({a,r,tag});
    }
  }
  if(matches.length!==1)return;
  const {a,r,tag}=matches[0];
  const target={path,sourceId:a.source.id,ticket:r.ticket,key:journalCore.periodKey(a.source,r),
    previous:tag.verdict,headline:journalCore.tradeHeadline(r,a.source,settings)};
  return {...tag,open:()=>new TradeReviewModal(plugin,target,a,r).open()};
}

class TradeReviewModal extends Modal {
  constructor(plugin,target,account,record) {
    super(plugin.app);
    Object.assign(this,{plugin,target,account,record});
  }
  onOpen() {
    const {plugin,target,account,record}=this,root=this.contentEl;
    this.modalEl?.addClass('mt4-tag-modal');
    root.addClass('mt4-review-picker');
    const result=journalCore.tradeReview(account.source,record,plugin.settings);
    small(root,record.symbol+' · #'+record.ticket+' · '+(result.amount===null?'尚未平仓':'净盈亏 '+signed(result.amount)+' '+account.source.currency));
    ui(root,'h2','这笔交易遵守系统了吗？');
    const cards=ui(root,'div',null,'mt4-review-choices');
    const buttons=[];
    const save=async verdict=>{
      if(plugin.planWrite||this.saving)return;
      if(verdict===target.previous){this.close();return}
      this.saving=true;
      for(const b of buttons)b.disabled=true;
      try {
        // Serialize with plan edits and MT4 imports that share this note.
        plugin.planWrite=journalRuntime.saveTradeReview({vault:plugin.app.vault,core:journalCore,
          settings:plugin.settings,coordinator:plugin.coordinator,persist:()=>plugin.persist()},target,verdict);
        await plugin.planWrite;
        this.close();
        for(const desk of plugin.openDesks||[])if(desk.id===target.sourceId&&desk.tab==='stats')desk.show('stats',true);
      }catch(error){
        new Notice('标签未保存。'+error.message);
        for(const b of buttons)b.disabled=false;
      }finally{this.saving=false;plugin.planWrite=null}
    };
    for(const verdict of ['follow','break']){
      const tag=journalCore.tradeReview(account.source,record,plugin.settings,verdict);
      const button=action(cards,'',()=>save(verdict));
      button.addClass('mt4-review-choice');
      button.setAttribute('data-tone',tag.tone);
      button.setAttribute('aria-pressed',String(verdict===target.previous));
      const title=ui(button,'span',verdict==='follow'?'遵守交易系统':'违反交易系统');
      icon(title,verdict==='follow'?'check-circle':'alert-triangle');
      if(result.outcome!=='open')ui(button,'strong',tag.label);
      buttons.push(button);
    }
    if(result.outcome==='open')small(root,'平仓后按实际净盈亏更新标签。');
    const actions=ui(root,'div',null,'mt4-review-actions');
    if(target.previous)buttons.push(action(actions,'清除标签',()=>save('')));
    buttons.push(action(actions,'取消',()=>this.close()));
  }
  onClose(){this.contentEl.empty()}
}

function reviewMatrix(panel,settings,account,rows,open) {
  const groups=journalCore.reviewSummary(account.source,rows,settings);
  const marked=rows.length-groups.unmarked.length;
  const box=group(panel,'交易标签 · 已标记 '+marked+' / '+rows.length+' 笔',marked>0);
  const matrix=ui(box,'div',null,'mt4-review-matrix');
  const controls=ui(box,'div',null,'mt4-review-actions');
  const list=ui(box,'div',null,'mt4-review-list');
  const buttons=[];
  let active;
  const show=(button,items)=>{
    list.empty();
    active=active===button?null:button;
    for(const b of buttons)b.setAttribute('aria-expanded',String(b===active));
    if(!active)return;
    for(const r of items.slice().reverse()){
      const row=action(list,'',()=>open(r));
      ui(row,'span',r.closeDay+' · #'+r.ticket+' · '+r.symbol);
      ui(row,'strong',signed(P.net(r)));
    }
  };
  const make=(host,label,items)=>{
    const b=action(host,label,()=>show(b,items));
    b.setAttribute('aria-expanded','false');
    b.disabled=!items.length;
    buttons.push(b);
    return b;
  };
  for(const verdict of ['follow','break'])for(const outcome of ['win','loss']){
    const tone=verdict+'-'+outcome,items=groups[tone];
    const b=make(matrix,'',items);
    b.setAttribute('data-tone',tone);
    b.addClass('mt4-review-choice');
    ui(b,'span',journalCore.reviewLabels[verdict][outcome]+' · '+items.length+' 笔');
    ui(b,'strong',items.length?signed(P.sum(items.map(P.net)))+' '+account.source.currency:'—');
  }
  if(groups.unmarked.length)make(controls,'未标记 '+groups.unmarked.length+' 笔',groups.unmarked);
  if(groups.flat.length)make(controls,'已标记持平 '+groups.flat.length+' 笔',groups.flat);
  small(box,'按平仓净额区分盈亏。点分类查看订单，再点订单回到日记。');
}

class PlanEditor extends Modal {
  constructor(plugin,p,path,initial){
    super(plugin.app);this.plugin=plugin;this.p=p;this.path=path;this.initial=initial;
    this.version=p.input;
  }
  onOpen(){
    const root=this.contentEl,{p,plugin,initial}=this,i=p.input;
    this.modalEl.addClass('tj-edit-modal');this.modalEl.setAttribute('aria-label','编辑开仓计划');
    root.addClass('tj-desk');root.addClass('tj-edit');
    heading(root,'编辑开仓计划','pencil-line');
    small(root,i.symbol+' · 做'+P.direction(i.side)+' · '+P.stamp(p.at)+' · 原净值 '+amount(i.equity)+' '+i.currency);
    const original=P.editValues(p);
    if(!sameValues(original,initial.values))
      ui(root,'div','日记里的参数与已存记录不同。已带入日记中的数值，保存后同步两处。','tj-tip');
    const form=grid(root,2),fields={};
    for(const [k,name] of planFields){
      const el=field(form,name,initial.values[k],'number','必填');
      if(k==='sl'||k==='tp')el.parentElement.addClass(k==='sl'?'tj-stop':'tj-target');
      fields[k]=el;
    }
    const output=ui(root,'div',null,'tj-results');
    const message=ui(root,'div',null,'tj-hint');
    message.setAttribute('aria-live','polite');
    const previous=p.revisions?.at(-1);
    if(previous){
      const groupBox=group(root,'上次保存前的参数');
      const v=P.editValues(previous);
      small(groupBox,'手数 '+(v.lots??'—')+' · 入场 '+v.entry+' · 止损 '+v.sl+' · 止盈 '+v.tp);
    }
    small(root,'按原净值、合约与费用计算。只更新日记和计划，不修改 MT4 订单。');
    const bar=ui(root,'div',null,'tj-edit-actions');
    const cancel=action(bar,'取消',()=>this.close());
    let saving=false;
    const save=ui(bar,'button','保存修改','mod-cta');save.type='button';
    const read=()=>Object.fromEntries(planFields.map(([k])=>[k,readNumber(fields[k])]));
    const render=()=>{
      output.empty();message.setText('');save.disabled=true;
      const values=read();
      try{
        const {calc}=P.revisePlan(p,values);
        metric(output,'止损估亏 · '+i.currency,signed(-calc.risk),'占净值 '+P.pct(calc.fraction));
        metric(output,'止盈估赚 · '+i.currency,signed(calc.win),'盈亏比 '+P.fmt(calc.ratio)+' 倍');
        metric(output,'保本胜率',P.pct(calc.breakEven));
        const warnings=[];
        if(calc.money!=null&&calc.risk>calc.money+1e-8)warnings.push('超过原风险预算 '+amount(calc.money)+' '+i.currency);
        if(calc.stop)warnings.push((calc.stop.price!=null?P.stopPrice(calc.stop)+' · ':'')+P.stopLabels[calc.stop.state]);
        message.setText(warnings.join(' · '));
        save.disabled=saving||sameValues(values,original)&&sameValues(values,initial.values);
      }catch(e){message.setText(e.message)}
    };
    for(const el of Object.values(fields))el.addEventListener('input',render);
    save.addEventListener('click',async()=>{
      if(saving||save.disabled||plugin.planWrite)return;
      saving=save.disabled=cancel.disabled=true;
      for(const el of Object.values(fields))el.disabled=true;
      try{
        plugin.planWrite=commitPlanEdit(plugin,p,this.path,initial,this.version,read());
        await plugin.planWrite;
        this.close();
        for(const desk of plugin.openDesks||[])if(desk.id===p.source&&desk.tab==='plans')desk.show('plans',true);
        new Notice('已更新开仓计划和日记。');
      }catch(e){
        saving=cancel.disabled=false;
        for(const el of Object.values(fields))el.disabled=false;
        render();message.setText(e.message);
      }finally{plugin.planWrite=null}
    });
    render();fields.lots.focus();
  }
  onClose(){this.contentEl.empty()}
}

class DecisionDesk extends Modal {
  constructor(plugin,id,tab){
    super(plugin.app);
    this.plugin=plugin;this.id=id;this.tab=tab;
    this.sessions=new Map();
  }
  onOpen(){
    this.modalEl.addClass('tj-modal');
    this.modalEl.setAttribute('aria-label','MT4 交易工作台');
    const root=this.contentEl,plugin=this.plugin;
    root.addClass('tj-desk');
    const head=ui(root,'div',null,'tj-head');
    const accounts=Object.values(plugin.coordinator.accounts);
    const name=a=>sourceName(a,plugin.settings)+' · '+a.source.currency;
    if(accounts.length>1){
      const select=ui(head,'select',null,'tj-account dropdown');
      select.setAttribute('aria-label','当前查看账号');
      for(const a of accounts)ui(select,'option',name(a)).value=a.source.id;
      select.value=this.id;
      select.addEventListener('change',async()=>{
        const id=select.value;
        if(!plugin.getAccount(id)){select.value=this.id;new Notice('账号已变化，请重新打开。');return}
        this.id=id;
        plugin.settings.selectedAccountId=id;
        this.show(this.tab);
        plugin.refreshViews();
        try{await plugin.persist()}catch(e){plugin.report(e)}
      });
    }else ui(head,'strong',name(plugin.getAccount(this.id)),'tj-account');
    const tools=ui(head,'div',null,'tj-tools');
    this.today=action(tools,'今日日记',async()=>{if(await plugin.openToday(this.id))this.close()});
    const more=action(tools,'更多',()=>{
      const menu=new Menu();
      const item=(title,fn)=>menu.addItem(entry=>entry.setTitle(title).onClick(async()=>{
        try{await fn()}catch(error){plugin.report(error)}
      }));
      item('已存记录',()=>this.show('plans'));
      item('盲回看 · 隐藏结果练习',()=>this.show('blind'));
      item('交易回放 / 查找交易',()=>new TradeListModal(plugin,this.id).open());
      item('立即同步',async()=>{
        await plugin.syncNow(true);
        if(this.tab==='plans'||this.tab==='stats')this.show(this.tab,true);
      });
      item('连接与诊断',()=>connectDesk(plugin));
      item('打开交易侧栏',async()=>{await plugin.openView();this.close()});
      const rect=more.getBoundingClientRect();
      menu.showAtPosition({x:rect.left,y:rect.bottom});
    });
    icon(more,'ellipsis');
    more.setAttribute('aria-haspopup','menu');
    (plugin.openDesks??=new Set()).add(this);
    const nav=ui(root,'div',null,'tj-nav');
    nav.setAttribute('role','tablist');nav.setAttribute('aria-label','交易工作台');
    this.body=ui(root,'div',null,'tj-panel');
    this.body.id='tj-panel-'+require('node:crypto').randomUUID();
    this.body.setAttribute('role','tabpanel');
    this.buttons={};
    const keys=Object.keys(tabs);
    for(const [i,key] of keys.entries()){
      const b=this.buttons[key]=ui(nav,'button',tabs[key]);
      icon(b,key==='form'?'calculator':'chart-column');
      b.type='button';b.id=this.body.id+'-'+key;
      b.setAttribute('role','tab');b.setAttribute('aria-controls',this.body.id);
      b.addEventListener('click',()=>{if(this.tab!==key)this.show(key)});
      b.addEventListener('keydown',e=>{
        const next={ArrowRight:(i+1)%keys.length,ArrowLeft:(i+keys.length-1)%keys.length,Home:0,End:keys.length-1}[e.key];
        if(next==null)return;
        e.preventDefault();e.stopPropagation();
        const target=keys[next];
        if(target!==this.tab)this.show(target);
        this.buttons[target].focus();
      });
    }
    this.show(this.tab);
  }
  updateToday(){
    // The plugin calls this after a sync. Recheck the frozen form, without
    // replacing the user's prices or rebuilding the editable controls.
    if(this.tab==='form'&&this.plugin.getAccount(this.id))this.sessions.get(this.id)?.recheck?.();
    const {available,day}=todayEntry(this.plugin,this.id);
    const state=String(day)+':'+available;
    if(this.todayState===state)return;
    this.todayState=state;
    this.today.disabled=!available;
    this.today.setText(available?'今日日记':'今日暂无日记');
    icon(this.today,'calendar-days');
    this.today.setAttribute('title',available?'打开 '+day+' 的交易日记':'有交易活动或保存计划、观察后才会生成日记');
  }
  onClose(){this.plugin.openDesks?.delete(this);this.sessions.clear();this.contentEl.empty()}
  show(tab,force=false){
    this.updateToday();
    this.tab=tab;
    const main=tab==='stats'?'stats':'form';
    for(const [k,b] of Object.entries(this.buttons)){
      b.setAttribute('aria-selected',String(main===k));b.tabIndex=main===k?0:-1;
    }
    this.body.setAttribute('aria-labelledby',this.buttons[main].id);
    if(!this.sessions.has(this.id))this.sessions.set(this.id,new DeskPages(this,this.id));
    this.sessions.get(this.id).render(tab,this.body,force);
    this.body.scrollTop=0;
  }
}

const urgentStop=state=>['outFirst','immediate','insufficient','prior','near'].includes(state);
function compareStops(root,i,lots,s,q,flags,applyLots){
  const samples=[i.min,lots/2,lots,lots*2].map(n=>num(i.min+Math.max(0,Math.round((n-i.min)/i.step))*i.step));
  const hasSL=i.sl>0,buy=i.side==='buy';
  const el=ui(ui(root,'div',null,'tj-scroll'),'table');
  const head=ui(el,'tr');
  const cols=['新增手数','预计强平价 · '+(buy?'Bid':'Ask'),...(hasSL?['触发顺序','止损估亏 · '+i.currency]:['涨 1 时净值变化 · '+i.currency])];
  for(const label of cols)ui(head,'th',label).setAttribute('scope','col');
  let missing=false;
  for(const n of [...new Set(samples)].sort((a,b)=>a-b)){
    const current=Math.abs(n-lots)<1e-8;
    // A manual margin cannot be reused for another volume.
    const row=current?s:P.stopScenario({...i,postMargin:null},n,q,flags);
    if(row.state==='invalid')continue;
    const tr=ui(el,'tr');
    if(current)tr.setAttribute('data-selected','true');
    if(urgentStop(row.state))tr.setAttribute('data-alert','true');
    const size=ui(tr,'td',current?n:null);
    if(current)ui(size,'span','本次','tj-stop-current');
    else{
      const use=action(size,'试算 '+n+' 手',()=>applyLots(n));
      use.setAttribute('aria-label','按 '+n+' 手重新试算'+(i.mode==='budget'?'，改用手数算风险':''));
      icon(use,'arrow-up-left');
      tr.setAttribute('data-pick','true');
      tr.addEventListener('click',e=>{
        if(!use.contains(e.target))use.click();
      });
    }
    if(row.price==null){
      const tag=({margin:'缺少保证金数据',rule:'待填强平规则',insufficient:'保证金不足',flat:'净仓为零',nonstandard:'无法核实保证金'})[row.state];
      ui(tr,'td',tag||P.stopLabels[row.state],'tj-stop-result').setAttribute('colspan','2');
      if(row.state==='margin')missing=true;
    }else{
      ui(tr,'td',(row.slope>0?'↓ ':'↑ ')+P.fmt(row.price,row.digits),'tj-stop-result');
      const order=({stopFirst:'止损先到',outFirst:'可能先强平',near:'两者接近',opposite:'方向相反'})[row.state];
      ui(tr,'td',hasSL?order||P.stopLabels[row.state]:signed(row.slope));
    }
    if(hasSL){
      const loss=n*(Math.abs(i.entry-i.sl)*i.value+i.fee);
      const risk=ui(tr,'td',signed(-loss));
      ui(risk,'span',P.pct(loss/i.equity),'tj-stop-percent');
    }
  }
  if(i.mode==='budget')small(root,'点选其他手数会切换到「手数算风险」，保留原预算作对照。');
  if(missing)small(root,'缺少保证金数据时，选中该手数后可单独补填。');
}

// Keep the trigger and ordering visible. Details and comparison share one disclosure area.
function stopPanel(root,q,onChange,slField,applyLots){
  const panel=ui(root,'section',null,'tj-liquidation');
  panel.setAttribute('aria-label','预计强平');
  const line=ui(panel,'div',null,'tj-liquidation-line');
  const quote=ui(line,'div',null,'tj-stop-quote');
  const title=ui(quote,'div',null,'tj-liquidation-title');
  icon(title,'shield-alert');
  ui(title,'span','预计强平');
  const direction=ui(title,'span'),price=ui(quote,'strong'),source=small(quote,'');
  const verdict=ui(line,'div',null,'tj-stop-verdict');
  const status=ui(verdict,'strong'),hint=small(verdict,'');
  status.setAttribute('aria-live','polite');
  const fill=action(verdict,'填止损价比较',()=>slField.focus());
  icon(fill,'arrow-up-right');
  const controls=ui(line,'div',null,'tj-stop-controls');
  const compare=ui(panel,'div',null,'tj-stop-more'),basis=ui(panel,'div',null,'tj-stop-more');
  const panes=[[compare,'手数对比','compare'],[basis,'计算依据','basis']].map(([box,label,key])=>{
    box.id=root.parentElement.id+'-stop-'+key;
    const btn=action(controls,label,()=>expand(box.hidden?box:null));
    btn.setAttribute('aria-controls',box.id);
    icon(btn,'chevron-down');
    return {box,btn};
  });
  function expand(active){
    for(const {box,btn} of panes){
      box.hidden=box!==active;
      btn.setAttribute('aria-expanded',String(!box.hidden));
    }
  }
  expand(null);
  const inputs=grid(basis,q?2:3);
  const mode=q?null:field(inputs,'强平方式','',[['','选择方式'],['0','保证金水平 %'],['1','可用保证金金额']]);
  const level=q?null:field(inputs,'强平线',null,'number','按经纪商规则');
  const margin=field(inputs,'开仓后总占用保证金',null,'number','含已有持仓');
  for(const el of [mode,level,margin])el?.addEventListener('input',onChange);
  const facts=ui(basis,'div',null,'tj-stop-facts'),notes=ui(basis,'div');
  small(basis,'仅估算首次触发。假设止损未执行，持仓、保证金、每跳价值和点差不变，已预扣所填费用。跳空、滑点或保证金变化会影响结果。');
  if(!q)small(basis,'手动试算使用计划入场时的净值。更改手数或方向后需重新填写总保证金。');
  let marginKey,visible,wasMissing=false,tableKey;
  return {
    reset(i){
      visible=false;
      const key=JSON.stringify([i.symbol,i.side,i.entry,i.long,i.short,i.equity,i.mode,i.mode==='budget'?[i.budget,i.sl,i.fee,i.value,i.min,i.step,i.max]:i.lots]);
      if(marginKey!==key){margin.value='';marginKey=key}
    },
    finish(){panel.hidden=!visible},
    show(i,lots,flags){
      if(!q){
        i.stopMode=mode.value===''?null:Number(mode.value);
        i.stopOut=readNumber(level);
        level.placeholder=i.stopMode===0?'填百分数，如 30':i.stopMode===1?'金额 / '+i.currency:'按经纪商规则';
      }
      i.postMargin=readNumber(margin);
      const s=P.stopScenario(i,lots,q,flags);
      if(s.state==='invalid')return;
      visible=true;
      const missing=s.state==='margin'||s.state==='rule';
      const blocked=['stale','others','prior','nonstandard'].includes(s.state);
      panel.setAttribute('data-alert',String(urgentStop(s.state)));
      panel.setAttribute('data-state',s.state);
      direction.setText(s.price==null?'':s.basis+(s.slope>0?' 跌至':' 涨至'));
      price.setText(s.price==null?'':P.fmt(s.price,s.digits));
      source.setText(s.margin==null?'':!s.automatic?'手填保证金':s.adjusted?'计划价不同，沿用快照保证金':'');
      fill.hidden=s.state!=='price';
      status.setText(fill.hidden?P.stopLabels[s.state]:'触发顺序');
      const tips={
        near:'可能在同一跳触发',opposite:'止损与强平方向相反',flat:'点差或费用变化仍有影响',
        others:'需要合并全部持仓估算',nonstandard:'请核对可用保证金算法'
      };
      hint.setText(['stopFirst','outFirst'].includes(s.state)?'与止损价相差 '+P.fmt(Math.abs(s.gap),s.digits):tips[s.state]||'');
      facts.empty();notes.empty();
      controls.hidden=blocked;
      if(blocked){compare.empty();tableKey=null;expand(null);wasMissing=false;return s}
      inputs.hidden=!!q&&!missing&&s.automatic!==false&&margin.value==='';
      if(missing&&!wasMissing)expand(basis);
      wasMissing=missing;
      if(s.margin!=null){
        const item=(label,value)=>{const cell=ui(facts,'div');small(cell,label);ui(cell,'b',value)};
        const money=n=>amount(n)+' '+i.currency;
        item('强平线',P.stopRule(s,i.currency));
        item('开仓后总保证金',money(s.margin));
        item('触发净值',money(s.trigger));
        item('开仓后仓位',s.netLots?signs(s.netLots)+' 手':'净仓为零');
        item('价格涨 1 时净值变化',signed(s.slope)+' '+i.currency);
        if(s.state==='stopFirst')item('止损时预计净值',money(s.atStop));
        if(s.automatic)small(notes,'保证金取自 MT4 快照 · '+P.stamp(q.tick).slice(11));
        if(s.mode===1)small(notes,'金额模式按净值减去占用保证金估算可用保证金，浮盈浮亏全额计入。');
      }
      // Background sync and typing notes should not interrupt a keyboard selection.
      const key=JSON.stringify([marginKey,lots,i.sl,i.spread,i.min,i.step,i.max,i.value,i.fee,i.postMargin,i.stopMode,i.stopOut]);
      if(key!==tableKey){
        compare.empty();
        compareStops(compare,i,lots,s,q,flags,applyLots);
        tableKey=key;
      }
      return s;
    }
  };
}

// Each account owns its in-memory form and blind exercise. Even after switching
// accounts, a pending save keeps the original account and its journal path.
class DeskPages {
  constructor(desk,id){this.desk=desk;this.plugin=desk.plugin;this.id=id;this.draft=null}
  get account(){
    const a=this.plugin.getAccount(this.id);if(!a)throw Error('找不到原账户，请关闭后重开。');return a;
  }
  get plans(){return P.book(this.plugin.settings,this.account)}
  close(){if(this.desk.id===this.id)this.desk.close()}
  show(tab){
    if(tab==='form'||!this.draft){this.formHost=null;this.recheck=null}
    if(this.desk.sessions.get(this.desk.id)===this)this.desk.show(tab,true);
  }
  render(tab,body,force){
    if(tab==='form'&&this.formHost&&this.draft){
      body.replaceChildren(this.formHost);
      this.recheck();
      return;
    }
    if(tab==='blind'&&!force&&this.blindHost){body.replaceChildren(this.blindHost);return}
    body.empty();
    const host=ui(body,'div');
    if(tab==='plans'||tab==='blind'){
      const back=ui(host,'div',null,'tj-subpage');
      action(back,'‹ 返回计算',()=>this.desk.show('form'));
      ui(back,'strong',tab==='plans'?'已存记录':'盲回看');
      small(back,tab==='plans'?'对照原始判断与实际成交。':'先写下判断，再揭晓交易结果。');
    }
    if(tab==='form'){this.formHost=host;this.form(host)}
    else if(tab==='plans')this.list(host);
    else if(tab==='blind'){
      if(Object.values(this.account.records||{}).some(r=>P.trade(r)&&r.close_time>r.open_time))this.blindHost=host;
      this.blind(host).catch(e=>{if(this.blindHost===host)this.blindHost=null;small(host,e.message)});
    }else this.stats(host);
  }
  async syncPages(p,extra=[]){
    const plugin=this.plugin,co=plugin.coordinator,a=this.account;
    const days=new Set([p.day,...p.tickets.concat(extra).map(t=>a.records[t]?.openDay).filter(Boolean)]);
    for(const day of days)co.markDay(day,this.id);
    await plugin.persist();
    for(const day of days)await journalRuntime.writeDay({vault:plugin.app.vault,core:journalCore,settings:plugin.settings,account:this.account,day,allowEmpty:day===p.day});
  }
  form(root){
    const a=this.account,q=recentQuote(this.plugin,a),base=q?.symbol||a.planning?.symbol||
      Object.values(a.records||{}).filter(P.trade).sort((l,r)=>r.open_time-l.open_time)[0]?.symbol||'';
    const held=P.holdings(a,base),d=this.draft,fields={};
    const add=(box,k,title,val,type='number',hint='')=>fields[k]=field(box,title,d?.[k]??val,type,hint);
    const current=q&&(!d||this.quoteTime===a.captured_at_utc);
    if(!d)this.quoteTime=a.captured_at_utc;
    const manual=!current;
    const info=ui(root,'div',null,'tj-summary');
    const badge=ui(info,'span',current?'MT4 快照':'手动试算','tj-source');
    badge.setAttribute('data-live',String(!!current));
    const instrument=ui(info,'strong',base);
    const positions=held.long||held.short?'多 '+num(held.long)+' / 空 '+num(held.short)+' 手':'空仓';
    small(info,current?'净值 '+amount(q.equity)+' · '+positions+' · '+P.stamp(q.tick).slice(11):'暂无新报价');
    const refresh=action(info,'刷新报价',async()=>{
      await this.plugin.syncNow(true);
      const fresh=recentQuote(this.plugin,this.account);
      if(!fresh)throw Error('暂无有效报价，已保留填写内容。');
      const saved=this.draft||{};
      if(saved.symbol&&saved.symbol!==fresh.symbol)throw Error('当前 MT4 品种已变，保留原试算。请核对后重新打开。');
      const keep=['side','sl','tp','why','invalid','strategy','mind','adjust','hold','belief','event','period','validFor','budget','mode','fee','lots','capture'];
      if(saved.entryEdited&&saved.entry)keep.push('entry','entryEdited');
      this.draft=Object.fromEntries(keep.filter(k=>saved[k]!=null).map(k=>[k,saved[k]]));
      this.quoteTime=this.account.captured_at_utc;this.show('form');
    });
    icon(refresh,'refresh-cw');
    const stale=ui(root,'div',null,'tj-warn');
    if(current&&held.others)small(root,'还有其他品种的仓位，本页仅测算 '+base+'。');
    const layout=ui(root,'div',null,'tj-calc'),inputs=grid(layout,2);
    heading(inputs,'交易参数','sliders-horizontal');
    fields.side=ui(inputs,'input');fields.side.type='hidden';fields.side.hidden=true;
    fields.side.value=d?.side||'buy';
    const direction=ui(inputs,'div',null,'tj-direction');
    ui(direction,'span','本次方向');
    const sides=ui(direction,'div',null,'tj-sides');
    sides.setAttribute('role','group');sides.setAttribute('aria-label','本次方向');
    const choices=['buy','sell'].map(side=>{
      const b=action(sides,side==='buy'?'做多':'做空',()=>{
        fields.side.value=side;changeSide();
      });
      icon(b,side==='buy'?'trending-up':'trending-down');
      return b;
    });
    add(inputs,'entry','计划入场价',current?(fields.side.value==='buy'?q.ask:q.bid):null,'number','输入入场价');
    add(inputs,'sl','止损价',null,'number','必填');add(inputs,'tp','止盈价',null,'number','填后显示盈亏比');
    fields.sl.parentElement.addClass('tj-stop');
    fields.tp.parentElement.addClass('tj-target');
    add(inputs,'mode','仓位计算','lots',[['lots','手数算风险'],['budget','预算算手数']]);
    const lotsSlot=ui(inputs,'div'),budgetSlot=ui(inputs,'div');
    add(lotsSlot,'lots','新增手数',current?q.min:null,'number','输入手数');
    const output=ui(layout,'div',null,'tj-output');
    heading(output,'风险试算','shield-check');
    const cards=ui(output,'div',null,'tj-results'),message=ui(output,'div',null,'tj-hint');
    message.setAttribute('aria-live','polite');
    const alerts=ui(root,'div');
    const liquidation=stopPanel(root,current?q:null,()=>render(),fields.sl,n=>{
      if(saving)return;
      fields.mode.value='lots';
      fields.lots.value=String(n);
      render();
      fields.lots.focus({preventScroll:true});
    });
    let observedSymbol,reference;
    const spec=group(root,'账户、持仓与合约');
    spec.addClass('tj-contract');
    const pending=ui(spec.children[0],'span','','tj-pending');
    if(current)small(spec,'Bid '+q.bid+' / Ask '+q.ask+' · 余额 '+amount(q.balance)+' · '+P.stamp(q.tick));
    const row=grid(spec,4);
    add(row,'symbol','交易品种',base,'text','按 MT4 名称');add(row,'equity','账户净值',q?.equity);
    add(row,'long','已有多单 / 手',current?held.long:null,'number','空仓填 0');add(row,'short','已有空单 / 手',current?held.short:null,'number','空仓填 0');
    if(current)for(const k of ['symbol','long','short','equity'])fields[k].readOnly=true;
    if(atServer(a)==null)add(spec,'serverStamp','当前 MT4 服务器时间（缺少时差，需手动核对）','','datetime-local');
    const specs=grid(spec,4);
    add(specs,'value','每手价格动 1 的盈亏',q?num(q.tickValue/q.tickSize):null);
    add(specs,'spread','买卖点差（价差）',q?num(q.ask-q.bid):null);
    add(specs,'min','最小手数',q?.min);add(specs,'step','手数步长',q?.step);
    const extras=group(spec,'费用、保证金与限额（选填）');
    const costs=grid(extras,3);
    add(costs,'max','最大手数',q?.max,'number','选填');add(costs,'atr','H1 ATR(14)',q?.atr||null,'number','选填');
    add(costs,'used','已用保证金',q?.used);add(costs,'free','可用保证金',q?.free);
    add(costs,'fee','每手额外成本',0);
    const budgetControl=ui(costs,'div');
    add(budgetControl,'budget','预算 / 净值 %',null,'number','选填');
    if(current){
      for(const k of ['value','spread','min','step','max','atr','used','free'])fields[k].readOnly=true;
      small(spec,'合约大小 '+q.contract+'　最小跳动 '+q.tickSize+'　每跳 '+q.tickValue+'　强平条件 '+q.stopOut+(q.stopMode===0?'%（保证金水平）':'（可用保证金）'));
    }
    small(extras,'按可成交价填写，点差已含在进出价中。另计每手往返佣金、隔夜费和滑点预留。');
    const impact=group(root,'仓位变化与压力测试'),detail=ui(impact,'div');
    const journal=ui(root,'div',null,'tj-notes');
    const section=heading(journal,'开仓前记录','notebook-pen');
    ui(section,'span','选填','tj-optional');
    const note=grid(journal,2);
    add(note,'why','入场依据',null,'area','我看到了什么信号？');
    add(note,'mind','此刻的想法',null,'area','我在犹豫什么？');
    const advanced=group(journal,'计划条件与附图');
    const rules=grid(advanced,2);
    add(rules,'invalid','判断失效的条件',null,'area','什么情况说明判断错了？');
    add(rules,'adjust','什么情况会改变计划？',null,'area','提前退出、调整止盈的条件');
    const meta=grid(advanced,3);
    add(meta,'strategy','策略 / 版本','','text','自定义标签');add(meta,'period','判断周期','H1',['M1','M5','M15','M30','H1','H4','D1','W1'].map(x=>[x,x]));
    add(meta,'belief','自估净赚概率 %',null);add(meta,'hold','预计持有 / 分钟',null);add(meta,'validFor','入场有效期 / 分钟',30);
    add(meta,'event','事件 / 隔夜安排','','text','选填');
    const capture=ui(advanced,'label',null,'tj-capture');
    const checkbox=ui(capture,'input');checkbox.type='checkbox';checkbox.checked=d?.capture??!!current;
    ui(capture,'span','保存计划时附本地行情图（H1 / H4 / D1，其他周期按 H1）');
    small(advanced,'报价有效且成交唯一匹配时自动关联，否则到「已存记录」核对。观察不关联成交，不计入胜率。');
    const actions=ui(root,'div',null,'tj-footer');
    const savedPlans=action(actions,'已存记录',()=>this.desk.show('plans'));
    icon(savedPlans,'history');
    savedPlans.setAttribute('title','核对原计划与实际成交，关联或拆分订单');
    let latest,saving=false,entryEdited=d?.entryEdited||false;
    const save=async observe=>{
      if(saving)return;render();
      if(!latest||(!observe&&!latest.calc.lots))throw Error('请先核对试算。');
      const {input,calc}=latest,account=this.account,at=input.serverStamp?Date.parse(input.serverStamp+'Z')/1000:atServer(account);
      if(!at||Math.abs(at-Date.now()/1000)>15*3600)throw Error('请核对当前的 MT4 服务器时间。');
      const latestHold=P.holdings(account,input.symbol);
      if(!observe&&current&&recentQuote(this.plugin,account)&&(latestHold.long!==input.long||latestHold.short!==input.short||account.planning.symbol!==input.symbol))
        throw Error('持仓或品种已变化。请刷新后重新核对本单风险。');
      const auto=Boolean(!observe&&current&&recentQuote(this.plugin,account)&&account.server_utc_offset_minutes!=null&&account.planning.symbol===input.symbol);
      const p={source:this.id,id:require('node:crypto').randomUUID(),day:this.plugin.settings.dateBasis==='local'?this.plugin.currentDay(this.id):P.stamp(at).slice(0,10),at,created:Math.floor(Date.now()/1000),
        input,calc,auto,approx:!auto,observe,tickets:[]};
      saving=true;
      const settings=this.plugin.settings;
      if(checkbox.checked){
        const saved=await savePlanImage(this.plugin,account,p,root).catch(()=>false);
        if(!saved)new Notice('未得到可用的本地行情图，继续保存文字与测算。');
      }
      (settings.planBook||=[]).push(p);
      try{await this.syncPages(p)}
      catch(e){this.draft=null;this.show('plans');throw Error('计划待核对，请在计划列表重试写入，勿重复新建。'+e.message)}
      this.draft=null;this.show('plans');new Notice(observe?'已保存观察。':'计划已保存。请在 MT4 自行决定是否开单。');
    };
    const saveOption=(name,caption,symbol,observe,help)=>{
      const box=ui(actions,'div',null,'tj-choice');
      const b=action(box,name,()=>save(observe),!observe);
      icon(b,symbol);b.setAttribute('title',help);
      const desc=ui(box,'span',caption);
      desc.id=this.desk.body.id+(observe?'-watch':'-plan');
      b.setAttribute('aria-describedby',desc.id);
      return b;
    };
    const watch=saveOption('存为观察','不关联成交','eye',true,'只把试算和想法写进日记，不计入胜率');
    const submit=saveOption('保存开仓计划','可关联实际成交','clipboard-check',false,'保存开仓前的判断，方便成交后对照。不会下单');
    const render=()=>{
      latest=null;cards.empty();detail.empty();alerts.empty();message.setText('');impact.hidden=true;
      const i={currency:a.source.currency};
      this.draft=Object.fromEntries(Object.entries(fields).map(([k,el])=>[k,el.value]));
      Object.assign(this.draft,{capture:checkbox.checked,entryEdited});
      for(const [k,el] of Object.entries(fields))i[k]=el.type==='number'?readNumber(el):el.value.trim();
      liquidation.reset(i);
      const byBudget=i.mode==='budget';
      lotsSlot.hidden=byBudget;budgetSlot.hidden=!byBudget;
      choices.forEach((b,k)=>b.setAttribute('aria-pressed',String(i.side===(k?'sell':'buy'))));
      instrument.setText(i.symbol);
      const required=['symbol','equity','long','short','value','spread','min','step','fee','serverStamp'].filter(k=>fields[k]);
      const remaining=required.filter(k=>i[k]==null||i[k]===''||Number.isNaN(i[k]));
      for(const k of required)fields[k].setAttribute('data-missing',String(remaining.includes(k)));
      pending.setText(remaining.length?'待填 '+remaining.length+' 项':manual?'已填写':'已带入');
      pending.setAttribute('data-needed',String(!!remaining.length));
      const budgetHome=byBudget?budgetSlot:costs;
      if(budgetControl.parentElement!==budgetHome)budgetHome.appendChild(budgetControl);
      fields.budget.placeholder=byBudget?'占净值的百分比':'选填';
      if(observedSymbol!==i.symbol){observedSymbol=i.symbol;reference=P.lotReference(a,i.symbol)}
      const checkLots=lots=>{
        if(reference&&Number.isFinite(lots)&&lots>=reference.median*10-1e-10)
          ui(alerts,'div','核对手数 · 本次 '+num(lots)+' 手，是最近 '+reference.count+' 笔中位数 '+num(reference.median)+' 手的 '+num(lots/reference.median)+' 倍。','tj-warn');
      };
      if(!byBudget)checkLots(i.lots);
      const showCards=c=>{
        metric(cards,'止损估亏 · '+i.currency,signed(-c.risk),'占净值 '+P.pct(c.fraction));
        if(c.win!=null)metric(cards,'止盈估赚',signed(c.win),'盈亏比 '+P.fmt(c.ratio)+' 倍');
        metric(cards,'本次手数',num(c.lots)+' 手',c.breakEven==null?'':'保本胜率 '+P.pct(c.breakEven));
      };
      const fresh=current&&recentQuote(this.plugin,this.account),nowHeld=current&&P.holdings(this.account,base);
      const holdingsChanged=current&&fresh&&(fresh.symbol!==base||nowHeld.long!==held.long||nowHeld.short!==held.short||nowHeld.others!==held.others);
      const stopFlags={others:current&&held.others,stale:current&&(!fresh||holdingsChanged||q.stopMode!==fresh.stopMode||q.stopOut!==fresh.stopOut)};
      const quoteChanged=current&&fresh&&(fresh.bid!==q.bid||fresh.ask!==q.ask||fresh.equity!==q.equity);
      stale.hidden=!current||!!fresh&&!holdingsChanged&&!quoteChanged;
      stale.setText(stale.hidden?'':holdingsChanged?'持仓或品种已变化，请先刷新。':!fresh?'快照已过期，请核对报价。':'报价已变化，保留原试算。');
      try{
        if(current){
          i.tickSize=q.tickSize;i.minDistance=q.minDistance;i.quoteAt=q.tick;
          i.marketEntry=i.side==='buy'?q.ask:q.bid;
        }
        if(!byBudget&&i.sl==null)liquidation.show(i,i.lots,stopFlags);
        if(!Number.isInteger(i.validFor)||i.validFor<1||i.validFor>10080)throw Error('入场有效期需为 1 至 10080 分钟。');
        if(i.hold!=null&&(!Number.isInteger(i.hold)||i.hold<=0))throw Error('预计持有时间请填正整数分钟。');
        if(i.belief!=null&&!(i.belief>=0&&i.belief<=100))throw Error('自估概率应在 0 到 100 之间。');
        if([i.atr,i.used,i.free,i.max].some(Number.isNaN)||i.used<0||i.atr<0)throw Error('请检查保证金和波幅。');
        const missing=Object.entries({entry:'入场价',sl:'止损价',...(byBudget?{budget:'预算比例'}:{lots:'手数'})}).filter(([key])=>i[key]==null).map(([,v])=>v);
        if(missing.length){
          if(!byBudget&&i.sl==null&&P.validLots(i,i.lots)&&i.value>0&&Number.isFinite(i.value*i.lots)){
            const unit=ui(cards,'div',null,'tj-exposure');
            small(unit,'本单价格每变动 1');
            ui(unit,'strong','±'+amount(i.value*i.lots)+' '+i.currency);
          }
          message.setText(missing.length===1&&i.sl==null?'填止损价，查看预计亏损和净值占比。':'请填写'+missing.join('、')+'。');return;
        }
        if(remaining.some(k=>k!=='serverStamp')){
          message.setText('展开下方「账户、持仓与合约」补全参数。');return;
        }
        const c=P.calculate(i,{preview:true});
        if(!c.lots){
          message.setText('最小手数预计亏 '+P.fmt(c.minimum)+'，超出预算 '+P.fmt(c.money)+'。');
          if(i.tp!=null)latest={input:i,calc:c};
          return;
        }
        if(byBudget)checkLots(c.lots);
        showCards(c);impact.hidden=false;
        c.stop=liquidation.show(i,c.lots,stopFlags);
        if(i.tp==null)message.setText('填写止盈价后可保存。');
        else if(remaining.length)message.setText('请在账户信息中补全 MT4 服务器时间。');
        else if(!holdingsChanged)latest={input:i,calc:c};
        if(c.cap!=null){
          const exceeded=c.risk>c.money+1e-8;
          ui(alerts,'div','预算 '+P.fmt(c.money)+' · 最多 '+num(c.cap)+' 手'+(exceeded?' · 已超预算':''),exceeded?'tj-warn':'tj-muted');
        }
        const before=i.long+i.short;
        if(before)ui(alerts,'div','新单止损时，原仓不动 · 旧仓变化 '+signed(c.oldChange)+' · 合计变化 '+signed(c.impact)+' '+i.currency,'tj-tip');
        table(detail,['本品种','开单前','开单后'],[['多空合计',num(before)+' 手',c.gross+' 手'],['净仓位',before?signs(c.old):'空仓',signs(c.after)],['价格涨 1',P.fmt(c.old*i.value),P.fmt(c.sensitivity)],['名义总杠杆（估）',P.fmt(before*i.entry*i.value/i.equity)+' ×',P.fmt(c.leverage)+' ×']]);
        const quote=fresh&&fresh.symbol===q.symbol&&Math.abs(i.entry-(i.side==='buy'?fresh.ask:fresh.bid))<1e-8&&Math.abs(fresh.equity-i.equity)<1e-8&&Math.abs(fresh.used-i.used)<1e-8;
        i.afterFree=quote?fresh.margin.find(r=>Math.abs(r[0]-c.lots)<1e-8)?.[i.side==='buy'?1:2]??null:null;
        if(i.afterFree==='insufficient'&&c.stop?.state!=='insufficient')ui(alerts,'div','MT4 提示可用保证金不足。','tj-warn');
        small(detail,'已用保证金 '+P.fmt(i.used)+'　可用 '+P.fmt(i.free)+'　开单后可用 '+(Number.isFinite(i.afterFree)?P.fmt(i.afterFree)+'（现价试算）':'未取得')+(c.atrRatio?'　止损距离 '+P.fmt(c.atrRatio)+' ATR':''));
        const level=i.used>0?P.pct(i.equity/i.used):'—';
        small(detail,'保证金水平 '+level+'。假设持仓不平、点差不变，含新单入场点差与预留成本。');
        table(detail,['价格变动','合计变化','占净值'],c.stress.map(r=>[r.delta,P.fmt(r.change),P.pct(r.fraction)]));
        small(detail,'保本胜率只考虑止盈和止损。其他品种不计，滑点可能使实际损失更大。');
      }catch(e){latest=null;message.setText(e.message)}
      finally{liquidation.finish();watch.disabled=saving||!latest;submit.disabled=saving||!latest?.calc.lots}
    };
    fields.entry.addEventListener('change',()=>{entryEdited=true;render()});
    for(const [key,el] of Object.entries(fields))el.addEventListener('input',()=>{
      if(key==='entry')entryEdited=true;
      render();
    });
    checkbox.addEventListener('change',render);
    const changeSide=()=>{
      if(current&&!entryEdited)fields.entry.value=String(fields.side.value==='buy'?q.ask:q.bid);
      render();
    };
    this.recheck=render;
    render();
  }
  list(root){
    const a=this.account,plans=this.plans.slice().reverse();
    if(!plans.length){small(root,'保存观察或计划后，可在这里查看测算和成交情况。');action(root,'新建第一份计划',()=>this.desk.show('form'),true);return}
    const filter=field(root,'筛选',this.filter||'all',[['all','全部记录'],['待关联','待关联'],['已关联','已关联'],['仅观察','仅观察'],['已放弃','已放弃']]);
    const entries=ui(root,'div');
    const paint=()=>{
      this.filter=filter.value;
      entries.empty();
      for(const p of plans.filter(p=>filter.value==='all'||status(p)===filter.value)){
        const i=p.input,c=p.calc,o=P.outcome(p,a),execution=P.execution(p,a);
        const d=group(entries,P.stamp(p.at)+' · '+i.symbol+' '+P.direction(i.side)+' '+c.lots+' 手 · '+status(p)+(o?.closed?' · '+P.fmt(o.r)+'R':''),plans.length===1||p===plans[0]);
        const card=journalLayout.planFromSource(P.original(p));
        if(card){
          card.details.push(['入场有效期',i.validFor+' 分钟']);
          d.appendChild(journalLayout.renderPlan(d.ownerDocument,card,{cancelled:p.cancelled,compact:true,execution,edit:P.editable(p)?()=>openPlanEditor(this.plugin,p):null}));
        }else{
          small(d,'计划入场 '+i.entry+'　止损 '+i.sl+'　止盈 '+i.tp+'　风险 '+P.fmt(c.risk)+' '+i.currency+'　有效 '+i.validFor+' 分钟');
          ui(d,'p',i.why||'没有填写入场依据');small(d,'当时的想法　'+(i.mind||'未填')+'　失效条件　'+(i.invalid||'未填'));
          if(i.adjust)small(d,'原定调整条件　'+i.adjust);
        }
        if(o){
          if(!card&&execution){
            heading(d,'计划与实际','list-checks');
            table(d,['项目','计划','实际','差值'],execution.table);
            small(d,execution.result+' · '+execution.notes);
          }
          small(d,(p.matched==='auto'?'自动关联 · 请核对':'手动关联')+(o.closed?' · 退出均价 '+num(o.exit):'')+' · 止损止盈调整 '+o.adjustments+' 次');
        }else if(p.tickets.length){
          small(d,'关联订单不完整或不匹配，请核对后再比较。');
        }
        const actions=ui(d,'div',null,'tj-actions');
        action(actions,'查看日记',async()=>{
          const file=journalRuntime.dailyPath(this.plugin.settings,p.day,this.account).replace(/\.md$/,'');
          await this.plugin.app.workspace.openLinkText(file+'#开仓计划 '+p.id,'',false);this.close();
        });
        for(const t of p.tickets){
          action(actions,'订单 #'+t,async()=>{await this.plugin.openTrade(t,this.id);this.close()});
        }
        if(!p.observe&&!p.cancelled){
          const candidates=P.candidates(p,a,plans,true);
          if(candidates.length){
            const select=field(d,'同一账户、品种、方向与时间范围内的未关联成交','',[['','选择订单'],...candidates.map(r=>[r.ticket,'#'+r.ticket+' · '+P.stamp(r.open_time)+' · '+r.lots+' 手 @ '+r.open_price])]);
            action(d,p.tickets.length?'追加同一决策的拆单':'确认关联',async()=>{
              if(!P.candidates(p,this.account,this.plans,true).some(r=>r.ticket===select.value))throw Error('请选择仍可关联的成交。');
              p.tickets.push(select.value);p.matched='manual';p.auto=false;
              await this.syncPages(p);this.show('plans');
            });
          }else if(!p.tickets.length)small(d,'暂未发现同品种、同方向且在计划有效期内的成交。'+(p.auto?'等待唯一匹配。':'同步后可手动关联。'));
          for(const t of p.tickets)action(d,'解除 #'+t+' 的关联',async()=>{
            p.tickets=p.tickets.filter(tk=>tk!==t);p.auto=false;
            await this.syncPages(p,[t]);this.show('plans');
          });
        }
        if(!p.tickets.length&&!p.observe)action(actions,p.cancelled?'恢复待关联':'标为放弃',async()=>{
          if(p.tickets.length)throw Error('已有成交，请先核对关联。');
          p.cancelled=!p.cancelled;p.auto=false;await this.syncPages(p);this.show('plans');
        });
        if(i.hold&&i.hold<=10080&&o?.closed&&p.tickets.length===1){
          action(actions,'验证原计划',async()=>{
            const r=this.account.records[p.tickets[0]];
            const end=r.open_time+60*i.hold;
            const rows=await planHistory(this.plugin,a,i.symbol,Math.floor(r.open_time/60)*60,Math.floor(end/60)*60);
            const start=Math.ceil(r.open_time/60)*60;
            let result=P.verify(rows,i,start,Math.floor(end/60)*60);
            if(start!==r.open_time)result='首尾分钟不完整，实际顺序未知。中间区间 · '+result;
            p.verification='原计划完整分钟估算 · '+result+'，不含首尾残缺分钟，空单用计划点差';
            await this.syncPages(p);this.show('plans');new Notice(p.verification);
          });
        }
        if(p.verification)small(d,p.verification);
        if(p.observe||p.cancelled){
          const obs=group(d,'纸上验证 · 不计入成交');
          small(obs,'只适用于当时计划按市价入场的情形。由你核对是否实际出现入场条件，挂单不能直接套用。');
          const start=field(obs,'假设入场服务器时间（整分钟）',P.stamp(Math.ceil(p.at/60)*60).slice(0,16).replace(' ','T'),'datetime-local');
          const h=field(obs,'观察分钟数',i.hold??'','number');
          action(obs,'按指定区间验算',async()=>{
            const from=Date.parse(start.value+'Z')/1000,mins=readNumber(h),end=from+60*mins;
            if(!Number.isSafeInteger(from)||from<p.at||from>p.at+60*i.validFor||!Number.isInteger(mins)||mins<1||mins>10080)throw Error('请填写有效期内的起点和 1 至 10080 分钟的观察长度。');
            const rows=await planHistory(this.plugin,a,i.symbol,from,end);
            p.verification='假设按计划价入场 · '+P.stamp(from)+' 起 '+mins+' 分钟 · '+P.verify(rows,i,from,end)+'（空单按固定点差）';
            await this.syncPages(p);this.show('plans');new Notice(p.verification);
          });
        }
        action(d,'重新写入对照',async()=>{await this.syncPages(p);new Notice('已核对日记。')});
      }
    };
    filter.addEventListener('change',paint);paint();
  }
  stats(root){
    const a=this.account,book=this.plans,records=Object.values(a.records||{}),currency=a.source.currency;
    const all=records.filter(r=>P.trade(r)&&r.close_time);
    const ledger=P.funding(a);
    const controls=grid(root,3),filters=this.filters||{};
    const symbols=Array.from(new Set(all.map(r=>r.symbol))).sort(),gold=symbols.filter(P.gold);
    const names=gold.length===1?'黄金 · '+gold[0]:gold.length?'黄金 · '+gold.length+' 个代码':'黄金 · XAUUSD / GOLD';
    const choices=[[goldFilter,names],['','全部品种'],...symbols.filter(s=>gold.length!==1||s!==gold[0]).map(s=>[s,s])];
    const sym=field(controls,'品种',filters.symbol??goldFilter,choices);
    const from=field(controls,'起始平仓日',filters.from||'','date'),until=field(controls,'结束平仓日',filters.until||'','date');
    const recent=ledger.stages.at(-1);
    const period=recent&&!ledger.tied&&ledger.stages.length>1?ui(root,'div',null,'tj-period'):null;
    let latest=!!period&&!!filters.latest;
    const allButton=period&&action(period,'日记区间',()=>{latest=false;from.value='';until.value='';paint()});
    const recentButton=period&&action(period,'最近资金变动后',()=>{latest=true;from.value='';until.value='';paint()});
    const panel=ui(root,'div');
    const paint=()=>{
      this.filters={symbol:sym.value,from:from.value,until:until.value,latest};
      if(period){
        allButton.setAttribute('aria-pressed',String(!latest&&!from.value&&!until.value));
        recentButton.setAttribute('aria-pressed',String(latest));
      }
      panel.empty();
      if(from.value&&until.value&&from.value>until.value){ui(panel,'div','起始日期不能晚于结束日期。','tj-warn');return}
      const s=P.stats(all.filter(r=>(!latest||r.close_time>recent.at)&&(sym.value===goldFilter?P.gold(r.symbol):!sym.value||r.symbol===sym.value)&&(!from.value||r.closeDay>=from.value)&&(!until.value||r.closeDay<=until.value)));
      if(!s.count){
        small(panel,latest?'从 '+P.stamp(recent.at)+'（MT4）之后，所选品种尚无平仓。':sym.value===goldFilter?'所选时段没有已平仓的美元黄金交易。':'此范围内还没有已平仓订单。');
        if(sym.value&&all.length)action(panel,'查看全部品种',()=>{sym.value='';paint()});
        fundingView(panel,a,ledger);return;
      }
      const included=new Set(s.rows.map(r=>r.ticket));
      const plans=book.map(p=>({p,o:P.outcome(p,a)})).filter(({p,o})=>o?.closed&&p.tickets.every(t=>included.has(t)));
      small(panel,(latest?'自 '+P.stamp(recent.at)+'（MT4）':s.rows[0].closeDay)+' 至 '+s.rows.at(-1).closeDay+' · '+currency+' · '+(sym.value===goldFilter?gold.join(' / '):sym.value||'全部品种'));
      const metrics=grid(panel,3);metrics.addClass('tj-stats');
      metrics.setAttribute('data-net',String(Math.sign(s.total)));
      metric(metrics,'累计净盈亏',P.fmt(s.total),s.count+' 笔 · 平均每笔 '+P.fmt(s.expectancy));
      metric(metrics,'胜率',P.pct(s.winRate),s.wins+' 盈 / '+s.losses+' 亏 / '+s.flat+' 平');
      metric(metrics,'实际盈亏比',P.fmt(s.payoff),'利润因子 '+P.fmt(s.profitFactor));
      metric(metrics,'平均盈利 / 亏损',P.fmt(s.avgWin)+' / '+P.fmt(s.avgLoss));
      metric(metrics,'已实现最大回撤',P.fmt(s.dd),'最长连亏 '+s.maxStreak+' 笔');
      metric(metrics,'最大盈利 / 亏损',P.fmt(s.best)+' / '+P.fmt(s.worst));
      const open=async row=>{await this.plugin.openTrade(row.ticket,this.id);this.close()};
      drawCurve(panel,'累计已实现净盈亏',s.curve,currency,s.rows.map(r=>({ticket:r.ticket,day:r.closeDay})),open);
      if(s.worst!=null&&s.losses>1){
        const worst=s.rows.find(r=>P.net(r)===s.worst);
        const share=-s.worst/P.sum(s.rows.map(r=>Math.max(0,-P.net(r))));
        if(worst&&share>=.5){
          const note=ui(panel,'div',null,'tj-tip');
          small(note,'最大一笔亏损 '+signed(s.worst)+'，占全部亏损金额的 '+P.pct(share)+'。');
          action(note,'复盘这笔',()=>open(worst));
        }
      }
      reviewMatrix(panel,this.plugin.settings,a,s.rows,open);
      fundingView(panel,a,ledger);
      const definition=group(panel,'统计口径与样本');
      small(definition,'曲线从区间起点 0 开始，按平仓顺序累计交易净额，已含佣金和隔夜费。平手计入总笔数。回撤不含浮亏。');
      small(definition,'仅统计同步到本地的已平仓买卖。黄金包括 XAUUSD、GOLD 及常见经纪商后缀。少量或相关交易无法预测未来表现。');
      const ordered=plans.slice().sort((x,y)=>Math.max(...x.p.tickets.map(t=>a.records[t].close_time))-Math.max(...y.p.tickets.map(t=>a.records[t].close_time)));
      const covered=P.sum(plans.map(x=>x.p.tickets.length));
      if(plans.length){
        ui(panel,'h4','按交易决策统计');
        small(panel,plans.length+' 份已完整平仓的计划覆盖 '+covered+' / '+s.count+' 张订单。未关联及跨筛选区间的计划不参与 R 和策略研究。');
        let totalR=0;
        const rCurve=[0,...ordered.map(x=>totalR+=x.o.r)];
        drawCurve(panel,'累计 R · 同一计划的拆单合并',rCurve,'R',ordered.map(x=>({day:x.p.tickets.map(t=>a.records[t].closeDay).sort().at(-1)})));
        const meanR=P.sum(plans.map(x=>x.o.r))/plans.length;
        small(panel,'计划胜率 '+P.pct(plans.filter(x=>x.o.total>0).length/plans.length)+'　平均 '+P.fmt(meanR)+'R · 初始风险始终按开单前保存的金额。');
        const compared=plans.map(({p,o})=>({x:P.execution(p,a),o})).filter(r=>r.x);
        if(compared.length){
          const count=compared.length;
          const rows=compared.filter(r=>r.x.stopKnown);
          const equal=compared.filter(r=>r.x.lotDelta===0).length;
          const box=group(panel,'计划与实际 · 手数一致率 '+P.pct(equal/count));
          const distribution=(label,list)=>[label,list.length,list.length?P.fmt(P.sum(list.map(r=>r.o.total))):'—'];
          table(box,['执行情况','计划数','净盈亏 · '+currency],[
            distribution('手数一致',compared.filter(r=>r.x.lotDelta===0)),
            distribution('手数增加',compared.filter(r=>r.x.lotDelta>0)),
            distribution('手数减少',compared.filter(r=>r.x.lotDelta<0))
          ]);
          small(box,'按已关联、全部平仓的计划合并手数。'+equal+' / '+count+' 份手数一致。');
          if(rows.length)small(box,'有持仓记录的 '+rows.length+' 份中，'+rows.filter(r=>r.x.changesSL).length+' 份记录到止损调整，共 '+P.sum(rows.map(r=>r.x.changesSL))+' 次。');
          if(rows.length<count)small(box,(count-rows.length)+' 份缺少持仓时的止损记录，未纳入调整统计。');
        }
        const groups=(key,label)=>{
          const map=new Map();
          for(const pair of plans){const k=key(pair);if(k==null)continue;if(!map.has(k))map.set(k,[]);map.get(k).push(pair)}
          if(map.size)table(group(panel,label),['分组','份数','胜率','平均 R'],Array.from(map,([k,v])=>[k,v.length,P.pct(v.filter(x=>x.o.total>0).length/v.length),P.fmt(P.sum(v.map(x=>x.o.r))/v.length)]));
        };
        groups(x=>x.p.input.strategy||'未填写','策略与版本');
        groups(x=>x.p.input.period,'判断周期');
        groups(x=>x.p.input.side==='buy'?'做多':'做空','方向');
        groups(x=>x.o.adjustments?'有调整记录':'未记录到调整','止损止盈调整');
        groups(x=>x.p.input.belief==null?null:x.p.input.belief+'%','自估概率与实际结果');
      }
      const daily=new Map();
      for(const r of s.rows)daily.set(r.closeDay,(daily.get(r.closeDay)||0)+P.net(r));
      table(group(panel,'按平仓日查看'),['日期','净盈亏'],Array.from(daily,([k,v])=>[k,P.fmt(v)]).reverse());
      const order=group(panel,'逐笔查看 · 最大不利 / 有利变动');
      for(const r of s.rows.slice().reverse()){
        const row=ui(order,'div',null,'tj-trade');
        action(row,P.stamp(r.open_time)+' · '+r.symbol+' '+P.direction(r.type)+'　'+P.fmt(P.net(r)),()=>open(r));
        const info=small(row,'');
        action(row,'计算 MAE / MFE',async()=>{
          const plan=book.find(p=>p.tickets.includes(r.ticket));
          if(r.type==='sell'&&!plan){info.setText('缺少事前点差，无法从 Bid 还原空单。');return}
          const data=await this.plugin.coordinator.loadReplay(this.id,r.ticket);
          const out=P.excursions(data.minutes,r,plan?.input.spread);
          info.setText(out?'完整分钟内 MAE '+num(out.mae)+' / MFE '+num(out.mfe)+'（价格单位，未含残缺分钟和费用，空单按固定点差估算）':'没有连续完整的分钟行情，结果未知。');
        });
      }
    };
    sym.addEventListener('change',paint);
    for(const el of [from,until])el.addEventListener('change',()=>{latest=false;paint()});
    paint();
  }
  async blind(root){
    const a=this.account,rows=Object.values(a.records||{}).filter(r=>P.trade(r)&&r.close_time>r.open_time);
    if(!rows.length){small(root,'暂无可练习的平仓记录。');return}
    const r=rows[Math.floor(Math.random()*rows.length)];
    const host=ui(root,'div');
    action(root,'换一笔',()=>this.show('blind'));
    small(host,'只看当时已经收完的行情。方向、止盈止损和结果在提交判断后显示。');
    const data=await this.plugin.coordinator.loadReplay(this.id,r.ticket);
    const options=journalReplay.periods.filter(k=>data.series[k]).map(k=>[k,k]);
    const period=field(host,'周期','H1',options),chart=ui(host,'div');
    let available=false;
    const draw=()=>{
      chart.empty();available=false;
      try{
        const model=journalReplay.frame(data,period.value,r.open_time);
        if(!model.bars.some(b=>!b.empty))throw Error('没有入场前行情。');
        const clean={...model,blind:true,beforeClose:true,shownTrade:{stop_loss:0,take_profit:0}};
        chart.appendChild(journalChart.drawReview(clean,{},()=>root.ownerDocument.createElement('canvas')));
        small(chart,model.tip);available=true;
      }catch(e){small(chart,e.message)}
    };
    period.addEventListener('change',draw);draw();
    const choice=field(host,'重新判断','',[['','请选择'],['buy','做多'],['sell','做空'],['skip','观察']]);
    const why=field(host,'此刻的依据','','area');
    const reveal=action(host,'记录判断并揭晓',async()=>{
      if(!available||!choice.value)throw Error('请先选择有行情的周期并做出判断。');
      const pick=choice.value==='skip'?'观察':P.direction(choice.value);
      const decision='盲回看 · '+period.value+' · '+pick+' · '+(why.value.trim()||'未填依据');
      await this.plugin.saveBlindDecision(decision,this.id,r.ticket);
      reveal.remove();period.disabled=choice.disabled=why.disabled=true;
      const p=this.plans.find(p=>p.tickets.includes(r.ticket));
      ui(host,'h3','当时做'+P.direction(r.type)+' · 净盈亏 '+P.fmt(P.net(r))+' '+a.source.currency);
      small(host,p?'当时的依据　'+(p.input.why||'未填')+'　当时的想法　'+(p.input.mind||'未填'):'这笔没有关联事前计划。');
      action(host,'查看完整回放',()=>new ReplayModal(this.plugin,this.id,r.ticket).open());
      action(host,'打开原始日记',async()=>{await this.plugin.openTrade(r.ticket,this.id);this.close()});
    },true);
  }
}
