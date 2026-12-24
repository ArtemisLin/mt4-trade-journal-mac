'use strict';

// The note remains plain Markdown. Only the complete generated paragraph is
// typeset, with the same numeric strings in both Obsidian views. No cache lookups.
function parseFacts(lines) {
  const rows=lines.map(line=>line.replace(/\*\*/g,'').trim());
  const summary=/^今日已实现净盈亏：(-?\d+\.\d{2}) ([\w.-]+)　·　今日开仓 (\d+) 笔；今日平仓 (\d+) 笔$/.exec(rows[0]);
  if (summary && rows.length===1) {
    const [,amount,currency,opened,closed]=summary;
    return {kind:'day',amount,currency,opened,closed};
  }
  const label=/　·　(合格的盈利|合格的亏损|危险的盈利|需要纠正的亏损|(?:遵守|违反)(?: · 持平|交易系统))$/.exec(rows[0]);
  if (label) rows[0]=rows[0].slice(0,label.index);
  const trade=/^([\w.+#-]+) · (买入|卖出) · (\d+(?:\.\d+)?) 手　·　(?:已实现净盈亏：(-?\d+\.\d{2}) ([\w.-]+)|尚未确认平仓，不计入已实现结果)$/.exec(rows[0]);
  if (!trade) return null;
  const [,symbol,side,lots,amount,currency]=trade;
  if (rows.length!==(amount ? 4 : 3)) return null;
  const prices=/^入场 (\d+(?:\.\d+)?)（(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)）(?: → 出场 (\d+(?:\.\d+)?)（(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)）)?$/.exec(rows[1]);
  const risk=/^最新采集止损：(\d+(?:\.\d+)?)　·　止盈：(\d+(?:\.\d+)?)$/.exec(rows[2]);
  const fees=amount && /^成交盈亏 (-?\d+\.\d{2})　·　佣金 (-?\d+\.\d{2})　·　隔夜费 (-?\d+\.\d{2})$/.exec(rows[3]);
  if (!prices || !risk || !!prices[4]!==!!amount || (amount && !fees)) return null;
  const [,entry,opened,exit,closed]=prices;
  return {kind:'trade',symbol,side,lots,amount,currency,entry,opened,exit,closed,savedLabel:label?.[1],
    stop:risk[1],target:risk[2],gross:fees?.[1],commission:fees?.[2],swap:fees?.[3]};
}

function addTradeTag(doc,host,tag,saved) {
  if(!tag?.open){
    if(saved){
      const text=doc.createElement('strong');
      text.textContent=saved;
      host.appendChild(text);
    }
    return;
  }
  const chip=doc.createElement('button');
  chip.type='button';
  chip.className='mt4-review-chip';
  chip.setAttribute('data-tone',tag.tone);
  chip.setAttribute('aria-haspopup','dialog');
  chip.setAttribute('aria-label',tag.label?'更改交易标签，当前为'+tag.label:'给这笔交易打标签');
  chip.title=tag.label?'点击更改或清除标签':'按交易系统执行情况标记';
  const glyph=doc.createElement('span');
  glyph.setAttribute('aria-hidden','true');
  glyph.textContent=tag.verdict==='follow'?'✓':tag.verdict==='break'?'!':'+';
  chip.appendChild(glyph);
  const text=doc.createElement('span');
  text.textContent=tag.label||'打标签';
  chip.appendChild(text);
  if(tag.verdict){
    const arrow=doc.createElement('span');
    arrow.setAttribute('aria-hidden','true');
    arrow.textContent='▾';
    chip.appendChild(arrow);
  }
  chip.addEventListener('mousedown',e=>e.stopPropagation());
  chip.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();tag.open()});
  host.appendChild(chip);
}

function renderFacts(doc, data, day, tag) {
  const add=(parent,cls,text,tip)=>{
    const el=doc.createElement('span');
    el.className='mt4-f-'+cls;
    if (text!==undefined) el.textContent=text;
    if (tip) el.title=tip;
    if (parent) parent.appendChild(el);
    return el;
  };
  const root=add(null,'block');
  root.classList.add('mt4-f-'+data.kind);
  const pnl=(parent,label,tip)=>{
    const wrap=add(parent,'pnl',undefined,tip);
    add(wrap,'label',label);
    const n=Number(data.amount);
    const tone=n>0?'gain':n<0?'loss':'flat';
    const display=n>0?'+'+data.amount:n<0?'−'+data.amount.slice(1):'0.00';
    add(wrap,'amount',display+' '+data.currency).classList.add('mt4-f-'+tone);
  };
  if (data.kind==='day') {
    // CodeMirror lays out block widget roots as display:block. Keep flex
    // inside that boundary so reading mode and Live Preview match.
    const row=add(root,'totals');
    pnl(row,'已实现净盈亏','汇总本日平仓的成交盈亏、佣金和隔夜费');
    for (const [label,count] of [['开仓',data.opened],['平仓',data.closed]]) {
      const col=add(row,'count');
      add(col,'label',label);
      add(col,'number',count+' 笔');
    }
    return root;
  }
  const cap=add(root,'cap');
  const asset=add(cap,'asset');
  add(asset,'symbol',data.symbol);
  add(asset,'side',data.side);
  add(asset,'lots',data.lots+' 手');
  const costs='成交盈亏 '+data.gross+'　·　佣金 '+data.commission+'　·　隔夜费 '+data.swap;
  const result=add(cap,'result');
  if (data.closed) pnl(result,'净盈亏',costs+' '+data.currency);
  else add(result,'pending','尚未确认平仓','按最后采集的状态显示，暂不计入已实现盈亏');
  addTradeTag(doc,result,tag,data.savedLabel);
  const path=add(root,'path');
  const cross=data.opened.slice(0,10)!==day || (data.closed && data.closed.slice(0,10)!==day);
  const leg=(label,price,stamp)=>{
    const part=add(path,'leg');
    add(part,'label',label);
    add(part,'price',price);
    const time=cross ? (stamp.slice(0,4)===day.slice(0,4) ? stamp.slice(5) : stamp) : stamp.slice(11);
    add(part,'time',time,'MT4 服务器时间 '+stamp);
  };
  leg('入场',data.entry,data.opened);
  if (data.closed) {
    add(path,'arrow','→');
    leg('出场',data.exit,data.closed);
  }
  const risk=add(root,'risk');
  const limit=(label,value)=>{
    const pair=add(risk,'limit');
    add(pair,'label',label);
    add(pair,'limit-value',Number(value)===0?'—':value,Number(value)===0?'最近采集值为 0':undefined);
  };
  limit('止损',data.stop);
  limit('止盈',data.target);
  add(risk,'asof','（最近采集）','不代表下单时的初始计划');
  if (data.closed && (Number(data.commission) || Number(data.swap) || data.amount!==data.gross)) add(root,'fees',costs);
  return root;
}

function headingClass(text) {
  if (/^订单 \d+$/.test(text)) return 'mt4-f-ticket';
  if (text==='当日概览') return 'mt4-f-overview';
  return '';
}


// Read the saved numbers verbatim. A plan must keep its original prices even
// when a new quote arrives or the user opens another trading account.
const planHeading=/^开仓计划 ([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;
const planTitle=/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) · (.+?) · (多|空) · (开仓前|仅观察)( · 服务器时间估计)?$/;
function parsePlan(title,lines){
  const head=planTitle.exec(title.trim());
  const rows=lines.map(x=>x.trim()).filter(Boolean);
  if(!head||rows.length<3)return null;
  const prices=/^入场 (\d+(?:\.\d+)?)　止损 (\d+(?:\.\d+)?)　止盈 (\d+(?:\.\d+)?)　(?:(\d+(?:\.\d+)?) 手|预算不足最小手数)$/.exec(rows[0]);
  const account=/^净值 (\S+) (\S+)　原有多 (\S+) \/ 空 (\S+) 手　(未设预算|预算 \S+%)$/.exec(rows[1]);
  const contract=/^每手价格变动 1 的盈亏 (\S+)　点差 (\S+)　每手另计成本 (\S+)　最小 (\S+) \/ 步长 (\S+)$/.exec(rows[2]);
  if(!prices||!account||!contract||!prices.slice(1).filter(Boolean).every(n=>Number.isFinite(+n)&&+n>0))return null;
  const [,stamp,symbol,side,kind,approx]=head;
  const [,entry,sl,tp,lots]=prices;
  const [,equity,currency,long,short,budget]=account;
  const [,unit,spread,cost,min,step]=contract;
  const data={stamp,symbol,side,kind,approx:!!approx,entry,sl,tp,lots,currency,notes:[],details:[
    ['账户净值',equity+' '+currency],['风险预算',budget.replace(/^预算 /,'')],['原有仓位','多 '+long+' / 空 '+short+' 手'],
    ['每手价格变动 1 的盈亏',unit+' '+currency],['点差',spread],['每手另计成本',cost+' '+currency],['最小手数 / 步长',min+' / '+step]
  ]};
  let index=3;
  if(lots){
    const risk=/^预计亏 (\S+)（(\S+%)）　预计赚 (\S+)　盈亏比 (\S+)　保本胜率 (\S+%)$/.exec(rows[index++]);
    if(!risk)return null;
    const [,loss,fraction,win,ratio,breakEven]=risk;
    Object.assign(data,{loss,fraction,win,ratio,breakEven});
  }
  for(const line of rows.slice(index)){
    let m;
    if((m=/^开单后总量 (\S+) 手　净量 (\S+) 手　新单止损情景变化 (.+)$/.exec(line))){
      data.details.push(['开单后总量 / 净量',m[1]+' / '+m[2]+' 手'],['新单止损情景变化',m[3]]);
    }else if((m=/^当前已用保证金 (\S+)　可用 (\S+)　按现价试算开仓后可用 (\S+)$/.exec(line))){
      data.details.push(['已用 / 可用保证金',m[1]+' / '+m[2]],['按现价试算开仓后可用',m[3]]);
    }else if((m=/^H1 ATR\(14\) (\S+)　止损距离 (.+)$/.exec(line))){
      data.details.push(['H1 ATR(14)',m[1]],['止损距离',m[2]]);
    }else if(line.startsWith('强平情景　')){
      data.liquidation=line.slice(5);
    }else if(/^(保证金水平|可用保证金) .+　触发净值约 /.test(line)){
      data.details.push(['强平依据',line]);
    }else if((m=/^(判断周期|策略|入场依据|失效条件|当时的想法|预先设想的调整条件|自估净赚概率（%）|预计持有（分钟）|事件与隔夜安排)　(.+)$/.exec(line))){
      if(m[1]==='判断周期'&&!data.period)data.period=m[2];
      else data.notes.push([m[1],m[2]]);
    }else if(/^(?:H1|H4|D1) · 计划时刻行情重绘（仅已完成的行情）$/.test(line)){
      data.chart=line;
    }else return null; // Leave hand-edited nonstandard content entirely native.
  }
  return data;
}

// In the saved-records dialog there is no Markdown renderer. Reverse only the
// escapes introduced by planning.safe, and always insert user text as text.
function planFromSource(source){
  const rows=source.split('\n').filter(x=>x.startsWith('> ')&&!x.startsWith('> ![['))
    .map(x=>x.slice(2).replace(/\\([\\[\]*|_~\x60])/g,'$1').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));
  if(!rows[0]?.startsWith('[!note] '))return null;
  return parsePlan(rows[0].slice(8),rows.slice(1));
}

function renderPlan(doc,data,{cancelled=false,compact=false,edit,notice,invalid=false,execution}={}){
  const add=(parent,tag,cls,text)=>{
    const node=doc.createElement(tag);
    node.className='mt4-p-'+cls;
    if(text!=null)node.textContent=text;
    if(parent)parent.appendChild(node);
    return node;
  };
  const root=add(null,'div','card');
  const canCopy=!!data.lots&&data.kind==='开仓前'&&!cancelled&&!invalid;
  const buy=data.side==='多';
  root.setAttribute('data-side',buy?'buy':'sell');
  root.setAttribute('data-kind',canCopy?'plan':'record');
  const header=add(root,'div','top');
  add(header,'strong','instrument',data.symbol);
  add(header,'span','direction',buy?'↗ 做多  BUY':'↘ 做空  SELL');
  if(!canCopy)add(header,'span','record',cancelled?'已放弃':data.kind);
  if(data.period)add(header,'span','period',data.period);
  add(header,'span','time',data.stamp+(data.approx?' · 服务器时间估计':''));
  if(edit){
    const button=add(header,'button','edit','编辑计划');
    button.type='button';button.title='修改手数、入场价、止损和止盈';
    button.addEventListener('mousedown',e=>e.stopPropagation());
    button.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();edit(root)});
  }
  if(notice)add(root,'div',invalid?'notice':'liquidation',notice);
  if(!data.lots)add(root,'div','notice','预算不足最小手数');
  const strip=add(root,'div','values');
  if([data.entry,data.sl,data.tp,data.lots].some(v=>v?.length>7))strip.className+=' mt4-p-long';
  const fields=[['lots','手数','Lots',data.lots],['entry','入场价','Entry',data.entry],
    ['sl','止损','SL',data.sl],['tp','止盈','TP',data.tp]];
  const keys=[];
  let copySequence=0;
  for(const [key,label,hint,value] of fields){
    const cell=add(strip,canCopy?'button':'div','cell');
    cell.setAttribute('data-field',key);
    const title=add(cell,'span','name',label);
    add(title,'span','code',hint);
    add(cell,'strong','value',value||'—');
    if(!canCopy)continue;
    cell.type='button';
    cell.title='复制'+label+' '+value;
    cell.setAttribute('aria-label',cell.title);
    const feedback=add(cell,'span','feedback');
    feedback.setAttribute('aria-live','polite');
    keys.push(feedback);
    cell.addEventListener('mousedown',e=>e.stopPropagation());
    cell.addEventListener('click',async e=>{
      e.preventDefault();e.stopPropagation();
      const seq=++copySequence;
      for(const el of keys)el.textContent='';
      const win=doc.defaultView;
      let message;
      try{await win.navigator.clipboard.writeText(value);message='已复制'}
      catch{message='复制失败'}
      if(seq!==copySequence)return;
      feedback.textContent=message;
      win?.setTimeout(()=>{if(seq===copySequence)feedback.textContent=''},1600);
    });
  }
  if(data.lots&&!invalid){
    const risk=add(root,'div','risk');
    const metric=(key,label,value)=>{
      const item=add(risk,'div',key);
      add(item,'span','caption',label);
      add(item,'strong','number',value);
    };
    metric('loss','止损估亏 · '+data.currency,'−'+data.loss+' ('+data.fraction+')');
    metric('gain','止盈估赚 · '+data.currency,'+'+data.win);
    metric('ratio','盈亏比',data.ratio);
    metric('breakeven','保本胜率',data.breakEven);
  }
  if(data.liquidation&&!invalid){
    const text=data.liquidation;
    const warning=/先强平|即可能|不足|入场前|接近或重合/.test(text);
    add(root,'div',warning?'notice':'liquidation','强平情景　'+text);
  }
  if(execution&&!invalid&&!cancelled&&data.kind==='开仓前'){
    const block=add(root,'div','execution');
    const head=add(block,'div','exec-head');
    add(head,'strong','exec-title','计划与实际');
    add(head,'span','exec-result',execution.result);
    const table=add(add(block,'div','exec-scroll'),'table','exec-table');
    const header=add(table,'tr','exec-headings');
    for(const label of ['项目','计划','实际','差值'])add(header,'th','exec-label',label).setAttribute('scope','col');
    for(const [name,planned,actual,delta] of execution.table){
      const row=add(table,'tr','exec-row');
      add(row,'th','exec-name',name).setAttribute('scope','row');
      add(row,'td','exec-plan',planned);
      add(row,'td','exec-value',actual);
      const cell=add(row,'td','exec-delta',delta);
      if(delta!=='一致'&&delta!=='—')cell.setAttribute('data-changed','true');
    }
    add(block,'div','caption',execution.notes+(execution.changesSL?' 记录到止损调整 '+execution.changesSL+' 次。':''));
  }
  if(data.notes.length){
    const block=add(root,'div','notes');
    for(const [name,body] of data.notes){
      const row=add(block,'div','note');
      const label=name==='预先设想的调整条件'?'调整条件':name;
      add(row,'span','key',label).title=name;
      add(row,'div','body',body);
    }
  }
  const details=add(root,'details','details');
  const toggle=add(details,'summary','toggle','账户、仓位与测算依据');
  toggle.addEventListener('mousedown',e=>e.stopPropagation());
  toggle.addEventListener('click',e=>e.stopPropagation());
  const spec=add(details,'div','spec');
  for(const [label,text] of data.details){
    const item=add(spec,'div','pair');
    if(text.length>32)item.setAttribute('data-wide','');
    add(item,'span','caption',label);
    add(item,'span','datum',text);
  }
  if(data.chart&&!compact)add(root,'div','chart',data.chart);
  return root;
}

// Keep the native callout, its source-edit button and the actual image embed.
// Replace only the recognized text run. Extra markup is left to Obsidian.
function stylePlan(box,planOptions){
  if(box.querySelector('.mt4-p-card'))return;
  const title=box.querySelector('.callout-title-inner')?.textContent?.trim();
  if(!title||!planTitle.test(title))return;
  const content=box.querySelector('.callout-content');
  const p=content?.querySelector('p');
  if(!p)return;
  const lines=[''],nodes=[];
  for(const node of p.childNodes){
    if(node.nodeName==='BR')lines.push('');
    else if(node.nodeType===3)lines[lines.length-1]+=node.textContent;
    else if(node.matches?.('img,.image-embed,.internal-embed')||node.querySelector?.('img,.image-embed'))break;
    else return;
    nodes.push(node);
  }
  const data=parsePlan(title,lines);
  if(!data)return;
  const options=planOptions?.(data);
  const card=renderPlan(box.ownerDocument,data,options);
  p.before(card);
  for(const node of nodes)node.remove();
  if(!p.childNodes.length)p.remove();
  box.classList.add('mt4-p-callout');
}

function styleReading(el,day,planOptions,tagOptions) {
  for(const h of el.querySelectorAll('h3')){
    const title=h.getAttribute('data-heading')||h.textContent.trim();
    if(!planHeading.test(title.trim()))continue;
    h.classList.add('mt4-p-heading');
    h.setAttribute('aria-label','开仓计划');
    // Preserve heading text for internal links and hide only the machine ID
    // from screen readers as well as the visual presentation.
    for(const child of [...h.childNodes]){
      if(child.nodeType!==3||!planHeading.test(child.textContent.trim()))continue;
      const hidden=h.ownerDocument.createElement('span');
      hidden.setAttribute('aria-hidden','true');
      child.replaceWith(hidden);
      hidden.appendChild(child);
    }
  }
  const selector='.callout[data-callout="note"]';
  const outer=el.closest?.(selector);
  if(outer)stylePlan(outer,planOptions);
  for(const box of el.querySelectorAll(selector))stylePlan(box,planOptions);

  for (const h of el.querySelectorAll('h2')) {
    const cls=headingClass(h.getAttribute('data-heading') || h.textContent.trim());
    if (cls) h.classList.add(cls);
  }
  for (const p of el.querySelectorAll('p')) {
    if (p.closest('blockquote,li,pre,table,.internal-embed') || !p.querySelector('strong')) continue;
    if (p.querySelector(':not(strong,br)')) continue;
    const rows=[''];
    for (const node of p.childNodes) {
      if (node.nodeName==='BR') rows.push('');
      else rows[rows.length-1]+=node.textContent;
    }
    const facts=parseFacts(rows);
    if (facts) p.replaceChildren(renderFacts(p.ownerDocument,facts,day,tagOptions?.(facts,p)));
  }
}
module.exports={planHeading,planTitle,parsePlan,planFromSource,renderPlan,stylePlan,parseFacts,renderFacts,headingClass,styleReading};
