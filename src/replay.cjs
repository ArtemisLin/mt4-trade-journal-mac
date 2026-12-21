'use strict';

const bridge = typeof journalBridge === 'undefined' ? require('./bridge.cjs') : journalBridge;
const chart = typeof journalChart === 'undefined' ? require('./chart.cjs') : journalChart;
const { O_RDONLY, O_NOFOLLOW } = require('node:fs').constants;
const { Buffer } = require('node:buffer');
const seconds = Object.freeze({ H1:3600, H4:14400, D1:86400 });
const periods = Object.keys(seconds);
const hour = t => Math.floor(t/3600)*3600;
const stamp = t => new Date(t*1000).toISOString().slice(0,19).replace('T',' ');
const invalid = () => { throw new Error('回放行情的时间、顺序或价格异常。'); };

function candle(row) {
  if (!Array.isArray(row) || row.length !== 5 || !row.every(Number.isFinite)) invalid();
  const [time,o,h,l,c] = row;
  if (!Number.isSafeInteger(time) || time<=0 || l<=0 || l>Math.min(o,c) || h<Math.max(o,c)) invalid();
  return {time,o,h,l,c};
}
function compile(packet, source, trade, historical=false) {
  chart.prepare(packet, source, trade); // includes account, ticket, instrument and time checks
  const end = hour(trade.close_time);
  const earlier = packet.prior_m1 ?? [];
  if (!Array.isArray(earlier) || earlier.length>10080) invalid();
  const minutes = earlier.map((row,i) => {
    const b=candle(row);
    if (b.time%60 || b.time<Math.max(hour(trade.open_time),end-604800) ||
        b.time>=end || (i && b.time<=earlier[i-1][0])) invalid();
    return b;
  }).concat(packet.m1.map(candle));
  const hours = packet.h1.map(candle);
  const series = {H1:[...hours,{time:end}]};
  for (const period of ['H4','D1']) {
    const rows = packet[period.toLowerCase()] ?? [];
    if (!Array.isArray(rows) || rows.length>72) invalid();
    if (!rows.length) continue;
    const interval=seconds[period];
    series[period]=rows.map((row,i) => {
      if (!Array.isArray(row)) invalid();
      const time=row[0];
      if (!Number.isSafeInteger(time) || time<=0 || time%3600 || time>trade.close_time ||
          (i && time<=rows[i-1][0])) invalid();
      if (i!==rows.length-1) return candle(row);
      // A native candle which contains the close must never supply its final OHLC.
      if (row.length!==1 || trade.close_time-time>=interval) invalid();
      return {time};
    });
  }
  return {source:source.id,trade,series,hours,minutes,digits:packet.digits,historical};
}

function events(trade) {
  const result=[{time:trade.open_time,label:'入场'}];
  for (const change of trade.orderChanges || []) {
    const time=change.server_time;
    if (!Number.isSafeInteger(time) || time<trade.open_time || time>=trade.close_time ||
        change.kind==='opened' || change.kind==='closed') continue;
    const parts=[];
    for (const [key,name] of [['stop_loss','止损'],['take_profit','止盈']]) {
      const delta=change.changes?.[key];
      if (Number.isFinite(delta?.to) && delta.to>=0 && delta.to!==delta.from)
        parts.push(delta.to ? name+' '+delta.to : '撤销'+name);
    }
    if (parts.length) result.push({time,label:parts.join(' · ')});
  }
  return [...result.sort((a,b)=>a.time-b.time),{time:trade.close_time,label:'平仓'}];
}

const adjustmentWindow=5*60;
function adjustmentLabel(n) {
  const digits='零一二三四五六七八九';
  const ordinal=n<10 ? digits[n] : n<100
    ? (n<20?'':digits[Math.floor(n/10)])+'十'+(n%10?digits[n%10]:'')
    : String(n);
  return '第'+ordinal+'次调整';
}
// Use the first recorded change in each group, not a wall-clock bucket or
// a rolling timeout. Keep every timestamp as a distinct replay destination.
function groupedEvents(trade) {
  const list=events(trade);
  const groups=[];
  for (const event of list.slice(1,-1)) {
    let group=groups.at(-1);
    if (!group || event.time-group.start>adjustmentWindow) {
      group={label:adjustmentLabel(groups.length+1),start:event.time,items:[]};
      groups.push(group);
    }
    group.items.push(event);
  }
  return {entry:list[0],groups,exit:list.at(-1)};
}
function riskAt(trade, at) {
  if (at===trade.close_time) return {shownTrade:trade,unknownRisk:false};
  const changes=trade.orderChanges || [];
  const first=changes.find(e=>e.kind==='opened')?.server_time || trade.first_seen_server_time;
  let unknown=!trade.detected_open_at || !first || first>at;
  const shownTrade={...trade,close_price:0,close_time:0,profit:null};
  for (const change of [...changes].reverse()) {
    if (change.server_time && change.server_time<=at && change.kind!=='closed') continue;
    for (const key of ['stop_loss','take_profit']) {
      const delta=change.changes?.[key];
      if (!delta) continue;
      if (!change.server_time || !Number.isFinite(delta.from)) unknown=true;
      else shownTrade[key]=delta.from;
    }
  }
  if (unknown) shownTrade.stop_loss=shownTrade.take_profit=0;
  return {shownTrade,unknownRisk:unknown};
}
function frame(data, period, at) {
  const {trade,series,hours,minutes,digits,historical}=data;
  if (!periods.includes(period) || !series[period]) throw new Error('本机缺少该周期的行情。');
  if (!Number.isSafeInteger(at) || at<trade.open_time || at>trade.close_time) throw new Error('回放时间需在入场和平仓之间。');
  const native=series[period].filter(row=>row.time<=at);
  const start=native.pop()?.time;
  if (!start || at-start>=seconds[period]) throw new Error('本机没有这一时刻的 '+period+' 行情，请换一个时刻。');
  const boundary=hour(at);
  const completed=hours.filter(b=>b.time>=start && b.time+3600<=at);
  const available=minutes.filter(b=>b.time>=boundary && b.time+60<=at);
  const parts=completed.concat(available);
  const partial=parts.length>0;
  const tail=partial ? {time:start,o:parts[0].o,h:Math.max(...parts.map(b=>b.h)),
    l:Math.min(...parts.map(b=>b.l)),c:parts.at(-1).c} : {time:start,empty:true};
  // Exclude the complete native candle even for old trades whose later ticks are now known.
  const all=native.map(b=>({...b})).concat(tail);
  for (let i=13;i<all.length;i++) {
    if (!all[i].empty) all[i].ma=all.slice(i-13,i+1).reduce((n,b)=>n+b.c,0)/14;
  }
  const entry=all.findLastIndex(b=>b.time<=trade.open_time && trade.open_time-b.time<seconds[period]);
  const bars=all.slice(-Math.max(22,entry<0?0:all.length-entry+4));
  const entryIndex=entry<0?-1:entry-(all.length-bars.length);
  const minutesMissing=available.length<Math.floor((at-boundary)/60);
  const hoursMissing=completed.length<(boundary-start)/3600;
  const tip=!partial ? '末根暂无已收完的行情，留空。' : (minutesMissing || hoursMissing)
    ? '末根仅合成已有行情，含休市或数据缺口。'
    : '末根仅用 '+stamp(at).slice(11,16)+' 前已收完的行情。';
  return {bars,entryIndex,digits,tip,partial,period,at,historical,beforeClose:at<trade.close_time,...riskAt(trade,at)};
}

// Local MT4 v401 history. Only the configured terminal and matching broker
// server are eligible. Read a bounded slice around the trade, not the whole file.
async function readSeries(fs,filename,symbol,period,close,count) {
  const entry=await fs.lstat(filename);
  if (!entry.isFile()) invalid();
  const file=await fs.open(filename,O_RDONLY|(O_NOFOLLOW || 0));
  try {
    const stat=await file.stat();
    if (!stat.isFile() || stat.dev!==entry.dev || stat.ino!==entry.ino || stat.size<208 || stat.size>1024*1024*1024 || (stat.size-148)%60) invalid();
    async function read(position,n) {
      const buf=Buffer.alloc(n);
      if ((await file.read(buf,0,n,position)).bytesRead!==n) invalid();
      return buf;
    }
    const header=await read(0,148);
    const digits=header.readUInt32LE(84);
    if (header.readUInt32LE(0)!==401 || header.toString('ascii',68,80).split('\0')[0]!==symbol ||
        header.readUInt32LE(80)!==period || digits>10) invalid();
    let first=0,stop=(stat.size-148)/60;
    while (first<stop) {
      const mid=Math.floor((first+stop)/2);
      if (Number((await read(148+60*mid,8)).readBigInt64LE(0))<=close) first=mid+1;
      else stop=mid;
    }
    const n=Math.min(first,count);
    const buf=await read(148+60*(first-n),60*n);
    const rows=[];
    for (let i=0;i<buf.length;i+=60) {
      const time=Number(buf.readBigInt64LE(i));
      if (!Number.isSafeInteger(time) || time<=0 || time>close || (rows.length && time<=rows.at(-1)[0])) invalid();
      rows.push([time,...[8,16,24,32].map(delta=>buf.readDoubleLE(i+delta))]);
    }
    return {digits,rows};
  } finally { await file.close(); }
}
async function historyReader(fs,path,directory,source,trade) {
  if (!/^[a-zA-Z0-9_.#-]+$/.test(trade.symbol) || !/^[a-zA-Z0-9_. -]+$/.test(source.server) ||
      /^\.+$/.test(source.server) || !bridge.isExport(path,directory) ||
      (path.sep==='\\' && /[. ]$/.test(source.server))) invalid();
  const root=await fs.realpath(path.resolve(directory,'../../..'));
  const history=path.join(root,'history',source.server);
  if (bridge.key(path,await fs.realpath(history))!==bridge.key(path,history)) invalid();
  return (period,until,count)=>readSeries(fs,path.join(history,trade.symbol+period+'.hst'),trade.symbol,period,until,count);
}
async function minutesForPlan(fs,path,dir,source,symbol,start,end) {
  const read=await historyReader(fs,path,dir,source,{symbol});
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start||end-start>604800)invalid();
  const {rows}=await read(1,end-60,Math.ceil((end-start)/60)+1);
  return rows.filter(row=>row[0]>=start).map(candle);
}
async function fromHistory(fs,path,directory,source,trade) {
  const read=await historyReader(fs,path,directory,source,trade);
  const close=trade.close_time,end=hour(close),start=Math.max(hour(trade.open_time),end-604800);
  const {digits,rows:h1}=await read(60,end-1,96);
  async function optional(period,until,count) {
    try {
      const result=await read(period,until,count);
      if (result.digits!==digits) return [];
      return result.rows;
    } catch (_) { return []; }
  }
  const minutes=(await optional(1,close-60,10140)).filter(row=>row[0]>=start);
  async function higher(period) {
    const rows=await optional(period,close,72);
    if (!rows.length || close-rows.at(-1)[0]>=period*60) return [];
    rows[rows.length-1]=[rows.at(-1)[0]];
    return rows;
  }
  return {version:1,source:source.id,server:source.server,login:source.login,ticket:trade.ticket,
    open_time:trade.open_time,close_time:close,symbol:trade.symbol,digits,h1,
    m1:minutes.filter(row=>row[0]>=end),prior_m1:minutes.filter(row=>row[0]<end),
    h4:await higher(240),d1:await higher(1440)};
}

module.exports={compile,frame,events,groupedEvents,fromHistory,minutesForPlan,periods,stamp};
