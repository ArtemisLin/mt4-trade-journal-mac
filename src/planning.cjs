'use strict';
// All amounts are in the deposit currency. value = P&L for a price move of
// 1.0 per lot. This is distinct from contract size and from initial margin.
const trade = r => r && ['buy','sell'].includes(r.type);
const net = r => r.profit + r.commission + r.swap;
const sum = a => a.reduce((x,y)=>x+y,0);
const ratio = (a,b) => b ? a/b : null;
const positive = x => Number.isFinite(x) && x>0;
const close = (a,b) => Math.abs(a-b)<1e-8;
const onGrid = (x,step) => close(x/step,Math.round(x/step));
const fmt = (x,d=2) => Number.isFinite(x)? x.toFixed(d) : '—';
const pct = x => Number.isFinite(x)?fmt(100*x)+'%':'—';
const direction = side=>side==='buy'?'多':'空';
const asLots = x=>Number(x.toFixed(8));
function snapshot(s) {
  const p=s.planning;
  if(!s.connected || !p || !Number.isInteger(p.tick) || s.server_time<p.tick || s.server_time-p.tick>30 ||
    !p.symbol || typeof p.symbol!=='string' || p.symbol.length>80 ||
    !['equity','balance','used','free','level','stopMode','stopOut','minDistance','atr'].every(k=>Number.isFinite(p[k])) ||
    !['bid','ask','contract','tickValue','tickSize','min','max','step'].every(k=>positive(p[k])) ||
    p.ask<p.bid || p.max<p.min || !Array.isArray(p.margin) || p.margin.length>40 ||
    !p.margin.every(r=>Array.isArray(r)&&r.length===3&&positive(r[0])&&r.slice(1).every(x=>x===null||x==='insufficient'||Number.isFinite(x)))) return null;
  return JSON.parse(JSON.stringify(p));
}
function holdings(account,symbol){
  const active=Object.values(account.records||{}).filter(r=>trade(r)&&!r.close_time&&r.last_seen_at===account.captured_at_utc);
  const lots=side=>asLots(sum(active.filter(r=>r.symbol===symbol&&r.type===side).map(r=>r.lots)));
  return {long:lots('buy'),short:lots('sell'),others:active.some(r=>r.symbol!==symbol)};
}
function calculate(i,{preview=false}={}) {
  const {side,entry,sl,tp,equity,value,spread,fee,min,step,max,long,short,budget,tickSize,minDistance}=i;
  if(!['buy','sell'].includes(side)||!String(i.symbol||'').trim())throw Error('请选择品种和方向。');
  const partial=preview&&tp==null;
  const labels=[[entry,'入场价'],[sl,'止损价'],[equity,'净值'],[value,'每手变动金额'],[min,'最小手数'],[step,'手数步长']];
  if(!partial)labels.push([tp,'止盈价']);
  const invalid=labels.find(([n])=>!positive(n));
  if(invalid)throw Error('请填写有效的'+invalid[1]+'。');
  if(![long,short,spread,fee].every(x=>Number.isFinite(x)&&x>=0))throw Error('请确认多空持仓、点差和额外成本，没有时填 0。');
  if(budget!=null&&(!positive(budget)||budget>100))throw Error('风险预算应大于 0 且不超过 100%。');
  if(max!=null&&(!positive(max)||max<min))throw Error('请核对最大手数。');
  const sign=side==='buy'?1:-1;
  const distance=sign*(entry-sl),target=partial?null:sign*(tp-entry);
  if(distance-spread<1e-10||(!partial&&target<1e-10)||entry-sign*spread<=0)
    throw Error(sign>0?'做多时止损应低于入场 Bid，止盈应高于入场 Ask。':'做空时止损应高于入场 Ask，止盈应低于入场 Bid。');
  if(positive(tickSize)&&!(partial?[entry,sl]:[entry,sl,tp]).every(x=>onGrid(x,tickSize)))throw Error('价格需符合最小价格变动 '+tickSize+'。');
  if(positive(minDistance)&&Math.min(distance-spread,partial?Infinity:target+spread)+1e-8<minDistance)throw Error('止损或止盈未满足采集到的最小距离。');
  const perLoss=distance*value+fee,perWin=partial?null:target*value-fee;
  if(!partial&&perWin<=0)throw Error('到止盈价也不足以覆盖另计的交易成本。');
  const money=budget==null?null:equity*budget/100;
  let cap=null;
  if(money!==null){
    const raw=Math.min(money/perLoss,max??Infinity);
    cap=raw<min-1e-10?0:asLots(min+Math.floor((raw-min)/step+1e-9)*step);
    if(cap*perLoss>money+1e-8)cap=cap>min?asLots(cap-step):0;
  }
  const lots=i.mode==='budget'?cap:i.lots;
  if(i.mode==='budget'&&money===null)throw Error('请填写本笔风险预算占净值的百分比。');
  if(i.mode==='budget'&&cap===0)return {lots:0,cap,money,minimum:perLoss*min};
  if(!positive(lots)||lots<min-1e-8||lots>(max??Infinity)+1e-8||!onGrid(lots-min,step))throw Error('手数不符合规格。最小 '+min+'，步长 '+step+'。');
  const risk=lots*perLoss,win=partial?null:lots*perWin,old=long-short,after=old+sign*lots;
  const oldChange=old*value*(sl-entry+sign*spread),impact=oldChange-risk;
  const gross=long+short+lots;
  const result={lots,cap,money,risk,win,ratio:partial?null:win/risk,breakEven:partial?null:risk/(risk+win),fraction:risk/equity,
    gross:asLots(gross),old:asLots(old),after:asLots(after),sensitivity:after*value,oldChange,impact,
    leverage:entry*value*gross/equity,atrRatio:positive(i.atr)?distance/i.atr:null,
    stress:[-50,-20,-10,-5,5,10,20,50].filter(delta=>entry+delta>0).map(delta=>{
      const change=delta*after*value-(spread*value+fee)*lots;
      return {delta,change,fraction:change/equity};
    })};
  if(Object.values(result).some(x=>typeof x==='number'&&!Number.isFinite(x))||risk<=0)throw Error('输入超出计算范围。');
  return result;
}
function stats(records) {
  const rows=records.filter(r=>trade(r)&&r.close_time).sort((a,b)=>a.close_time-b.close_time||a.ticket.localeCompare(b.ticket));
  const pnl=rows.map(net),wins=pnl.filter(n=>n>1e-8),losses=pnl.filter(n=>n< -1e-8).map(n=>-n);
  let peak=0,total=0,dd=0,streak=0,maxStreak=0;
  const curve=[0];
  for(const v of pnl){
    total+=v;peak=Math.max(peak,total);dd=Math.max(dd,peak-total);curve.push(total);
    streak=v< -1e-8?streak+1:0;maxStreak=Math.max(maxStreak,streak);
  }
  const avgWin=ratio(sum(wins),wins.length),avgLoss=ratio(sum(losses),losses.length);
  return {rows,count:rows.length,wins:wins.length,losses:losses.length,flat:rows.length-wins.length-losses.length,
    winRate:ratio(wins.length,rows.length),avgWin,avgLoss,payoff:avgWin===null?null:ratio(avgWin,avgLoss),
    profitFactor:ratio(sum(wins),sum(losses)),expectancy:ratio(total,rows.length),total,dd,maxStreak,curve,
    worst:losses.length?-losses.reduce((x,y)=>Math.max(x,y)):null,best:wins.length?wins.reduce((x,y)=>Math.max(x,y)):null};
}
function candidates(plan,account,plans,manual=false){
  if(plan.source!==account.source.id||plan.observe||plan.cancelled)return [];
  const taken=new Set(plans.filter(p=>p.source===plan.source).flatMap(p=>p.tickets));
  return Object.values(account.records||{}).filter(r=>trade(r)&&!taken.has(r.ticket)&&r.symbol===plan.input.symbol&&
    r.type===plan.input.side&&r.open_time>=plan.at&&r.open_time<=plan.at+plan.input.validFor*60&&
    (manual || (close(r.lots,plan.calc.lots)&&Math.abs(r.open_price-plan.input.entry)<=Math.max(plan.input.spread,plan.input.tickSize||0,1e-8))))
    .sort((a,b)=>a.open_time-b.open_time);
}
// Auto-link only a fresh unambiguous one-to-one match. Split orders require a choice.
function matches(account,plans){
  const pending=plans.filter(p=>!p.tickets.length&&!p.observe&&!p.cancelled&&p.source===account.source.id);
  const result=[];
  for(const plan of pending){
    const all=candidates(plan,account,plans,true),r=all[0];
    if(all.length!==1||!plan.auto||!candidates(plan,account,plans).length||!r.detected_open_at||
       r.detected_open_at<plan.created||r.first_seen_at<plan.created||r.open_time<=plan.at||
       pending.some(p=>p!==plan&&candidates(p,account,plans,true).some(x=>x.ticket===r.ticket)))continue;
    result.push([plan.id,r.ticket]);
  }
  return result;
}
function outcome(p,account){
  if(p.source!==account.source.id||!p.tickets.length)return null;
  const rows=p.tickets.map(t=>account.records[t]);
  if(rows.some(r=>!trade(r)||r.type!==p.input.side||r.symbol!==p.input.symbol))return null;
  const closed=rows.every(r=>r.close_time),lots=sum(rows.map(r=>r.lots));
  const average=key=>sum(rows.map(r=>r[key]*r.lots))/lots;
  const total=closed?sum(rows.map(net)):null;
  return {closed,lots:asLots(lots),entry:average('open_price'),exit:closed?average('close_price'):null,
    total,r:closed&&p.calc.risk?total/p.calc.risk:null,adjustments:sum(rows.map(r=>(r.orderChanges||[]).filter(e=>e.kind!=='opened'&&e.kind!=='closed'&&(e.changes?.stop_loss||e.changes?.take_profit)).length))};
}
// Exclude both boundary minutes; HST bars are Bid. Shorts need an estimated Ask.
function excursions(series,r,spread){
  const from=Math.ceil(r.open_time/60)*60,end=Math.floor(r.close_time/60)*60;
  if(!r.close_time||end<=from||(r.type==='sell'&&!Number.isFinite(spread)))return null;
  const rows=series.filter(b=>b.time>=from&&b.time<end);
  if(!rows.length||rows.length!==(end-from)/60||rows.some((b,i)=>b.time!==from+i*60))return null;
  const side=r.type==='buy'?1:-1;
  const values=rows.flatMap(b=>[b.h,b.l]).map(x=>side*(x+(side<0?spread:0)-r.open_price));
  return {mae:-Math.min(0,...values),mfe:Math.max(0,...values)};
}
function verify(rows,i,at,end){
  if(!rows.length||end<=at||at%60!==0)return '未知（需从完整分钟开始）';
  let time=at;
  for(const b of rows){
    if(b.time<at)continue;
    if(b.time+60>end)break;
    if(b.time!==time)return '未知（行情有缺口）';
    time+=60;
    const buy=i.side==='buy',sl=buy?b.l<=i.sl:b.h+i.spread>=i.sl,tp=buy?b.h>=i.tp:b.l+i.spread<=i.tp;
    if(sl&&tp)return '未知（同分钟触及两价）';
    if(sl||tp)return (sl?'先到止损':'先到止盈')+' · '+new Date(b.time*1000).toISOString().slice(0,16).replace('T',' ');
  }
  return time===end?'到期未触及':'未知（行情不足或尚未到期）';
}
module.exports={trade,net,sum,fmt,pct,direction,snapshot,holdings,calculate,stats,candidates,matches,outcome,excursions,verify};

// Render private originals outside all sync-owned blocks. Reconciliation may
// change the index and the comparisons, but never rewrites an existing original.
const safe = x=>String(x??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/[\r\n]+/g,' ').replace(/([\\[\]*|_~\x60])/g,'\\$1');
function book(settings,account){
  return (settings.planBook||[]).filter(p=>p.source===account.source.id&&/^[a-z0-9-]+$/.test(p.id));
}
function stamp(t){return new Date(t*1000).toISOString().slice(0,19).replace('T',' ')}
function original(p){
  const i=p.input,c=p.calc;
  const lines=['### 开仓计划 '+p.id,'','> [!note] '+stamp(p.at)+' · '+safe(i.symbol)+' · '+direction(i.side)+' · '+(p.observe?'仅观察':'开仓前')+(p.approx?' · 服务器时间估计':''),
  '> 入场 '+i.entry+'　止损 '+i.sl+'　止盈 '+i.tp+'　'+(c.lots?c.lots+' 手':'预算不足最小手数'),
  '> 净值 '+fmt(i.equity)+' '+safe(i.currency)+'　原有多 '+i.long+' / 空 '+i.short+' 手　'+(i.budget==null?'未设预算':'预算 '+i.budget+'%'),
  '> 每手价格变动 1 的盈亏 '+i.value+'　点差 '+i.spread+'　每手另计成本 '+i.fee+'　最小 '+i.min+' / 步长 '+i.step];
  if(c.lots)lines.push('> 预计亏 '+fmt(c.risk)+'（'+pct(c.fraction)+'）　预计赚 '+fmt(c.win)+'　盈亏比 '+fmt(c.ratio)+'　保本胜率 '+pct(c.breakEven),
    '> 开单后总量 '+c.gross+' 手　净量 '+c.after+' 手　新单止损情景变化 '+fmt(c.impact)+'（旧仓不动）');
  if(i.used!=null||i.free!=null)lines.push('> 当前已用保证金 '+fmt(i.used)+'　可用 '+fmt(i.free)+'　按现价试算开仓后可用 '+(i.afterFree==='insufficient'?'不足':fmt(i.afterFree)));
  if(i.atr)lines.push('> H1 ATR(14) '+i.atr+'　止损距离 '+fmt(c.atrRatio)+' ATR');
  for(const [k,label] of Object.entries({period:'判断周期',strategy:'策略',why:'入场依据',invalid:'失效条件',mind:'当时的想法',adjust:'预先设想的调整条件',hold:'预计持有（分钟）',belief:'自估净赚概率（%）',event:'事件与隔夜安排'})){
    if(i[k]!=null&&i[k]!=='')lines.push('> '+label+'　'+safe(i[k]));
  }
  if(p.image&&p.image.endsWith('/plan-'+p.id+'-'+p.imagePeriod+'.png')&&!/[\[\]\r\n|]/.test(p.image))lines.push('> '+p.imagePeriod+' · 计划时刻行情重绘（仅已完成的行情）','> ![['+p.image+']]');
  return lines.join('  \n')+'\n\n<!-- mt4-plan-'+p.id+' -->';
}
function originals(text,plans,day){
  for(const p of plans.filter(p=>p.day===day)){
    const marker='<!-- mt4-plan-'+p.id+' -->';
    if(text.includes(marker))continue;
    if(text.includes('### 开仓计划 '+p.id))throw Error('计划标记缺失，已保留原文。');
    const offset=text.search(/^## (?:盘中速记|今天的整体观察)/m);
    const pos=offset<0?text.length:offset;
    text=text.slice(0,pos)+'\n\n'+original(p)+'\n\n'+text.slice(pos);
  }
  return text;
}
function comparison(p,account,folder){
  const o=outcome(p,account);if(!o)return '';
  const i=p.input;
  return '[['+folder+'/'+p.day+'#开仓计划 '+p.id+'|查看开仓前原文]]'+
    ' · 原计划 '+i.entry+' / 止损 '+i.sl+' / 止盈 '+i.tp+' · '+p.calc.lots+' 手 · 初始风险 '+fmt(p.calc.risk)+
    '  \n计划合计 '+p.tickets.length+' 张订单 · 成交均价 '+Number(o.entry.toFixed(8))+' · '+o.lots+' 手 · 已记录调整 '+o.adjustments+' 次'+
    (o.closed?' · 实际净额 '+fmt(o.total)+' · '+fmt(o.r)+'R':' · 尚未全部平仓')+
    '  \n开仓前想法　'+safe(i.mind||'未填写')+' · 依据　'+safe(i.why||'未填写');
}
function index(p,account,folder){
  const links=p.tickets.map(t=>account.records[t]?'[['+folder+'/'+account.records[t].openDay+'#订单 '+t+'|#'+t+']]':'#'+t).join('、');
  return '- [[#开仓计划 '+p.id+'|'+stamp(p.at).slice(11)+' '+safe(p.input.symbol)+' '+direction(p.input.side)+']] · '+
    (p.observe?'仅观察':p.cancelled?'已放弃':links||'未关联')+(p.verification?' · '+safe(p.verification):'');
}
function reconcile(coordinator,account){
  const plans=book(coordinator.settings,account);
  if(!plans.length)return;
  for(const [id,t] of matches(account,plans)){
    const plan=plans.find(p=>p.id===id);
    plan.tickets.push(t);plan.matched='auto';
    coordinator.markDay(plan.day,plan.source);coordinator.markTrade(plan.source,t);
  }
  for(const plan of plans.filter(p=>p.tickets.length>1)){
    if(plan.tickets.some(t=>coordinator.dirtyDays.has(JSON.stringify([plan.source,account.records[t]?.openDay])))){
      for(const t of plan.tickets)coordinator.markTrade(plan.source,t);
    }
  }
}
Object.assign(module.exports,{book,originals,comparison,index,reconcile,stamp});

// Recognize USD spot gold and common broker variants without matching gold stocks.
function gold(symbol){
  const s=String(symbol||'').trim().toUpperCase();
  return /^(?:[A-Z]{1,3}[._:-])?(?:XAU[ /_-]?USD|GOLD(?:[ /_-]?USD)?)(?:[._:#-].*|M|C|I|S|X|PRO|MICRO|MINI|STD|RAW|ECN|CENT)?$/.test(s);
}
// Integer tick indices avoid accumulated rounding errors and preserve a true zero.
function curveAxis(values){
  let min=0,max=0;
  for(const v of values){if(!Number.isFinite(v))throw Error('无效曲线数值。');min=Math.min(min,v);max=Math.max(max,v)}
  if(min===max)return {min,max,low:-1,high:1,ticks:[-1,-.5,0,.5,1],digits:1};
  const rough=(max-min)/4,base=10**Math.floor(Math.log10(rough));
  const scale=[1,2,2.5,5,10].find(x=>x*base>=rough-rough*1e-12)||10;
  const step=scale*base,first=Math.ceil(min/step-1e-10),last=Math.floor(max/step+1e-10);
  const digits=Math.max(0,Math.min(12,-Math.floor(Math.log10(step))+(scale===2.5?1:0)));
  const ticks=[];
  for(let n=first;n<=last&&ticks.length<9;n++)ticks.push(n===0?0:n*step);
  return {min,max,low:min,high:max,ticks,digits};
}
Object.assign(module.exports,{gold,curveAxis});

// Account-wide cash events, independent of journal dates, symbol and plan filters.
// Cash is never passed into trade statistics. Missing history must not silently
// turn an unexplained balance difference into a deposit or a return.
function funding(account){
  const earlier=Object.entries(account.beforeJournal||{}).filter(([key])=>!Object.hasOwn(account.records||{},key)).map(([,r])=>r);
  const rows=[...earlier,...Object.values(account.records||{})];
  const trades=rows.filter(r=>trade(r)&&r.close_time),live=rows.filter(r=>trade(r)&&!r.close_time);
  const events=rows.filter(r=>['balance','credit'].includes(r.type)).map(r=>({at:r.close_time||r.open_time,type:r.type,delta:net(r)})).sort((a,b)=>a.at-b.at);
  const flows=events.filter(r=>r.type==='balance'&&r.delta!==0),credits=events.filter(r=>r.type==='credit');
  const incoming=sum(flows.filter(e=>e.delta>0).map(e=>e.delta)),outgoing=sum(flows.filter(e=>e.delta<0).map(e=>e.delta));
  const pnl=sum(trades.map(net)),prior=earlier.filter(r=>trade(r)&&r.close_time);
  const balanceAt=account.planning?account.server_time:account.lastBalanceCheck?.at;
  const balance=account.planning?.balance??account.lastBalanceCheck?.value;
  const matched=(!balanceAt||!rows.some(r=>(r.close_time||r.open_time)>balanceAt))&&Number.isFinite(balance)&&Math.abs(incoming+outgoing+pnl-balance)<.005001;
  const supported=!rows.some(r=>r.type==='unknown')&&!credits.length;
  const sorted=trades.slice().sort((a,b)=>a.close_time-b.close_time);
  const anchored=!!flows.length&&flows[0].delta>0&&(!sorted.length||flows[0].at<sorted[0].close_time);
  const stages=[];
  let running=0,idx=0,tied=false;
  for(const flow of flows){
    while(idx<sorted.length&&sorted[idx].close_time<flow.at){
      const closed=sorted[idx++],profit=net(closed);
      running+=profit;
      const last=stages.at(-1);
      if(last){last.pnl+=profit;last.count++;if(closed.open_time<=last.at)last.crossed=true}
    }
    if(sorted[idx]?.close_time===flow.at||stages.at(-1)?.at===flow.at)tied=true;
    const item={...flow,before:running,start:running+flow.delta,pnl:0,count:0,crossed:false};
    stages.push(item);running=item.start;
  }
  const last=stages.at(-1);
  if(last){
    for(;idx<sorted.length;idx++){
      const r=sorted[idx];last.pnl+=net(r);last.count++;
      if(r.open_time<=last.at)last.crossed=true;
    }
    if(live.some(r=>r.open_time<=last.at))last.crossed=true;
  }
  // A position opened before a later flow also crosses each intervening boundary.
  const positions=[...trades,...live].sort((a,b)=>a.open_time-b.open_time);
  let p=0,furthest=0;
  for(const stage of stages){
    while(p<positions.length&&positions[p].open_time<=stage.at){
      furthest=Math.max(furthest,positions[p++].close_time||Infinity);
    }
    if(furthest>=stage.at)stage.crossed=true;
  }
  const verified=matched&&supported&&anchored&&!tied;
  for(let i=0;i<stages.length;i++){
    const stage=stages[i];
    stage.rate=verified&&stage.start>0&&stage.count>0&&!stage.crossed&&!stages[i+1]?.crossed?stage.pnl/stage.start:null;
    if(!verified){stage.before=null;stage.start=null}
  }
  return {events,stages,verified,tied,matched,balance,balanceAt,credits:sum(credits.map(c=>c.delta)),incoming,outgoing,pnl,count:trades.length,
    priorCount:prior.length,priorPnl:sum(prior.map(net)),open:live.length};
}
module.exports.funding=funding;
function lotReference(account,symbol){
  const lots=Object.values(account.records||{}).filter(r=>trade(r)&&r.close_time&&r.symbol===symbol&&positive(r.lots))
    .sort((a,b)=>b.close_time-a.close_time).slice(0,20).map(r=>r.lots).sort((a,b)=>a-b);
  const n=lots.length;
  if(n<5)return null;
  return {count:n,median:(lots[Math.floor((n-1)/2)]+lots[Math.floor(n/2)])/2};
}
module.exports.lotReference=lotReference;
