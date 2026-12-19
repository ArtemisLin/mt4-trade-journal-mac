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
  const trade=/^([\w.+#-]+) · (买入|卖出) · (\d+(?:\.\d+)?) 手　·　(?:已实现净盈亏：(-?\d+\.\d{2}) ([\w.-]+)|尚未确认平仓，不计入已实现结果)$/.exec(rows[0]);
  if (!trade) return null;
  const [,symbol,side,lots,amount,currency]=trade;
  if (rows.length!==(amount ? 4 : 3)) return null;
  const prices=/^入场 (\d+(?:\.\d+)?)（(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)）(?: → 出场 (\d+(?:\.\d+)?)（(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)）)?$/.exec(rows[1]);
  const risk=/^最新采集止损：(\d+(?:\.\d+)?)　·　止盈：(\d+(?:\.\d+)?)$/.exec(rows[2]);
  const fees=amount && /^成交盈亏 (-?\d+\.\d{2})　·　佣金 (-?\d+\.\d{2})　·　隔夜费 (-?\d+\.\d{2})$/.exec(rows[3]);
  if (!prices || !risk || !!prices[4]!==!!amount || (amount && !fees)) return null;
  const [,entry,opened,exit,closed]=prices;
  return {kind:'trade',symbol,side,lots,amount,currency,entry,opened,exit,closed,
    stop:risk[1],target:risk[2],gross:fees?.[1],commission:fees?.[2],swap:fees?.[3]};
}

function renderFacts(doc, data, day) {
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
  if (data.closed) pnl(cap,'净盈亏',costs+' '+data.currency);
  else add(cap,'pending','尚未确认平仓','按最后采集的状态显示，暂不计入已实现盈亏');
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

function styleReading(el,day) {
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
    if (facts) p.replaceChildren(renderFacts(p.ownerDocument,facts,day));
  }
}
module.exports={parseFacts,renderFacts,headingClass,styleReading};
