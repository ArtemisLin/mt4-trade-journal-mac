'use strict';

// All rendering is local. MT4 timestamps use the broker's raw clock throughout.
const ink = '#162b40', muted = '#586d80';
const colors = { entry: '#165bc4', sl: '#be3939', tp: '#00785c', exit: '#7939ae' };
const fontFamily = 'Arial, "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif';
function line(ctx, points, color, weight, dash = []) {
  ctx.beginPath(); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = weight;
  for (const [i, [x, y]] of points.entries()) i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  ctx.stroke(); ctx.setLineDash([]);
}
function text(ctx, s, x, y, size, color = ink, bold = false, align = 'left', maxWidth) {
  ctx.fillStyle = color; ctx.font = (bold ? 'bold ' : '') + size + 'px ' + fontFamily;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  if (maxWidth) ctx.fillText(s, x, y, maxWidth); else ctx.fillText(s, x, y);
}
const stamp = t => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
// Displace only the labels. Leaders still originate at the true prices,
// including when a fill and a target are the same or only a tick apart.
function labelRows(map, type, top, bottom, gap) {
  const labels = { entry: type === 'buy' ? '买入' : '卖出', exit: '实际平仓', sl: '止损 SL', tp: '止盈 TP' };
  const rows = Object.keys(labels).filter(key => key !== 'exit' || !map.beforeClose).map(key => {
    const { price, x, y } = map[key];
    const unset = (key === 'sl' || key === 'tp') && price === 0;
    const visible = !unset && y !== null && y >= 0 && y < map.main_height;
    const status = unset ? (map.unknownRisk ? '未记录' : '未设置') : y === null ? '无坐标' : y < 0 ? '图上方' : y >= map.main_height ? '图下方' : '';
    return { key, name: labels[key], x, y, visible, status, value: unset ? '' : price.toFixed(map.digits),
      color: unset ? muted : colors[key], ideal: unset || y === null ? Infinity : y };
  }).sort((a, b) => a.ideal - b.ideal);
  let prev = top - gap;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    r.labelY = Math.min(bottom - gap * (rows.length - i - 1), Math.max(prev + gap, r.ideal));
    prev = r.labelY;
  }
  return rows;
}
function drawMarker(ctx, key, type, x, y, size) {
  ctx.save(); ctx.translate(x, y); ctx.scale(size, size); ctx.beginPath();
  if (key === 'entry') {
    if (type === 'sell') ctx.scale(1, -1);
    ctx.moveTo(0, 0); ctx.lineTo(-11, 16); ctx.lineTo(-4, 16);
    ctx.lineTo(-4, 25); ctx.lineTo(4, 25); ctx.lineTo(4, 16); ctx.lineTo(11, 16);
  } else {
    ctx.moveTo(0, -10); ctx.lineTo(10, 0); ctx.lineTo(0, 10); ctx.lineTo(-10, 0);
  }
  ctx.closePath(); ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
  ctx.stroke(); ctx.fillStyle = colors[key]; ctx.fill(); ctx.restore();
}
function paint(canvas, image, map, trade, title, footer) {
  const w = map.width, h = map.height;
  const width = w, height = h;
  const top = 94, pad = 24;
  canvas.width = (width + 278 + pad)*2; canvas.height = (top + height + 57)*2;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(2, 2); const total = canvas.width / 2;
  const side = trade.type === 'buy' ? '买入' : '卖出';
  text(ctx, trade.symbol + '   /   ' + (map.period || 'H1'), pad, 34, 27, ink, true, 'left', 315);
  text(ctx, title + '    ·    #' + trade.ticket, total-pad, 34, 21, ink, true, 'right');
  const opened = stamp(trade.open_time), closed = stamp(map.at || trade.close_time);
  text(ctx, opened + '  ' + side + '     →     ' + (opened.slice(0,10) === closed.slice(0,10) ? closed.slice(11) : closed) + (map.beforeClose ? '  回放' : '  平仓') + '     ·     MT4 服务器时间',
    pad, 69, 17, muted, false, 'left', total-pad*2);
  if (map.ma) {
    line(ctx, [[total-pad-154,69],[total-pad-118,69]], '#cc5653', 2);
    text(ctx, 'MA14 · ' + (map.period || 'H1'), total-pad, 69, 17, muted, false, 'right');
  }
  ctx.save(); ctx.translate(pad, top); ctx.drawImage(image, 0, 0, w, h);
  const rail = width + 39;
  const rows = labelRows(map, trade.type, 26, height-26, 52);
  for (const r of rows) {
    const y = r.labelY;
    if (r.visible) {
      // An exit is a fill, not another horizontal target.
      const from = r.key === 'exit' ? r.x : map.left;
      const dash = r.key === 'entry' ? [] : r.key === 'exit' ? [3, 4] : [9, 6];
      line(ctx, [[from,r.y],[w,r.y]], '#ffffff99', 4, dash);
      line(ctx, [[from,r.y],[w,r.y]], r.color, 2, dash);
      line(ctx, [[w,r.y],[rail-8,y]], r.color, 1.65);
    }
    ctx.fillStyle = r.color + '10'; ctx.beginPath(); ctx.roundRect(rail-8, y-21, 221, 42, 6); ctx.fill();
    const title = r.status && r.value ? r.name + '·' + r.status : r.name;
    text(ctx, title, rail+3, y, (r.status && r.value ? 14 : 18), r.color, true, 'left', 106);
    text(ctx, r.value || r.status, rail+202, y, 21, r.color, true, 'right', 94);
  }
  for (const r of rows) {
    if (!['entry', 'exit'].includes(r.key) || !r.visible || r.x === null || r.x < 0 || r.x >= w) continue;
    drawMarker(ctx, r.key, trade.type, r.x, r.y, 1);
  }
  ctx.restore();
  text(ctx, footer, pad, top+height+29, 16, muted, false, 'left', total-pad*2);
  return canvas;
}
const hourOf = time => Math.floor(time / 3600) * 3600;
function prepare(packet, source, trade) {
  const bad = () => { throw new Error('H1 行情与订单不匹配、数据不完整或包含平仓后的行情。'); };
  if (!packet || packet.version !== 1 || packet.source !== source.id || packet.server !== source.server ||
      packet.login !== source.login || packet.ticket !== trade.ticket || packet.symbol !== trade.symbol ||
      packet.open_time !== trade.open_time || packet.close_time !== trade.close_time ||
      !['buy','sell'].includes(trade.type) || !trade.close_time || !Number.isInteger(packet.digits) ||
      packet.digits < 0 || packet.digits > 10 || !Array.isArray(packet.h1) || !Array.isArray(packet.m1) ||
      !packet.h1.length || packet.h1.length > 96 || packet.m1.length > 59) bad();
  const end = hourOf(trade.close_time), begin = hourOf(trade.open_time);
  function candles(list, unit, from, to) {
    return list.map((item, i) => {
      if (!Array.isArray(item) || item.length !== 5 || !item.every(Number.isFinite)) bad();
      const [time, o, h, l, c] = item;
      if (!Number.isSafeInteger(time) || time % unit !== 0 || time < from || time + unit > to ||
          (i && time <= list[i-1][0]) || l <= 0 || l > Math.min(o,c) || h < Math.max(o,c)) bad();
      return {time,o,h,l,c};
    });
  }
  const full = candles(packet.h1, 3600, 1, end), minutes = candles(packet.m1, 60, end, trade.close_time);
  const complete = minutes.length === Math.floor((trade.close_time - end)/60);
  const partial = complete && minutes.length > 0;
  const last = partial ? {time:end, o:minutes[0].o, h:Math.max(...minutes.map(r=>r.h)),
    l:Math.min(...minutes.map(r=>r.l)), c:minutes.at(-1).c} : {time:end, empty:true};
  const all = [...full, last];
  for (let i=13; i<all.length; i++) {
    if (!all[i].empty) all[i].ma = all.slice(i-13,i+1).reduce((sum,b) => sum+b.c, 0) / 14;
  }
  const at = all.findIndex(b => b.time === begin);
  const count = Math.max(22, at < 0 ? 22 : all.length - at + 4);
  const bars = all.slice(-count);
  const entryIndex = bars.findIndex(b => b.time === begin);
  const minuteEnd = end + minutes.length*60;
  const tip = partial ? '末根 H1 仅用 ' + stamp(minuteEnd).slice(11,16) + ' 前已收完的分钟线。'
    : complete ? '平仓所在小时还没有收完的分钟线，末根留空。' : '末小时分钟线不全，末根留空。';
  return {bars, entryIndex, digits:packet.digits, tip, partial};
}

function drawReview(model, trade, create, historical=false) {
  const {bars,entryIndex,digits,tip} = model;
  trade = model.shownTrade || trade;
  const w=1120, h=530, bottom=485, left=88;
  const base=create(); base.width=w*2; base.height=h*2;
  const ctx=base.getContext('2d'); ctx.scale(2,2);
  const prices = bars.filter(b => !b.empty).flatMap(b => [b.h, b.l, b.ma]).filter(Number.isFinite);
  if(!model.blind) prices.push(trade.open_price);
  if (!model.beforeClose) prices.push(trade.close_price);
  for (const p of [trade.stop_loss,trade.take_profit]) if (p > 0) prices.push(p);
  const lo=Math.min(...prices), hi=Math.max(...prices);
  const raw = Math.max(10**(-digits), (hi-lo)/8);
  const power = 10**Math.floor(Math.log10(raw));
  const step = [1,2,2.5,5,10].find(n=>n*power>=raw)*power;
  const min = Math.floor(lo/step)*step, max = Math.max(min+step, Math.ceil(hi/step)*step);
  const scale=(w-left-20)/bars.length, x=i=>Math.round(left+scale*(i+.5));
  const y=p=>Math.round(30+(max-p)/(max-min)*(bottom-60));
  let gridDigits = 0;
  while (gridDigits < digits && Math.abs(Number(step.toFixed(gridDigits)) - step) > step * 1e-8) gridDigits++;
  ctx.fillStyle='#f7f9fb'; ctx.fillRect(0,0,w,bottom);
  ctx.fillStyle='#fff'; ctx.fillRect(0,bottom,w,h-bottom);
  for(let i=0; i<=Math.round((max-min)/step); i++) {
    const p=min+i*step;
    line(ctx, [[left,y(p)],[w,y(p)]], '#dde5ec', 1);
    text(ctx,p.toFixed(gridDigits), left-11, y(p), 15, muted, false, 'right', left-14);
  }
  const spacing=Math.ceil(128/scale);
  const ticks=[];
  for(let i=0;i<bars.length;i++) {
    if (x(i)>w-60) continue;
    const newDay = i>0 && stamp(bars[i].time).slice(0,10)!==stamp(bars[i-1].time).slice(0,10);
    if (model.period!=='D1' && newDay && ticks.length>1 && i-ticks.at(-1)<spacing) ticks.pop();
    if (!ticks.length || i-ticks.at(-1)>=spacing) ticks.push(i);
  }
  let labelDay='';
  for(let i=0; i<bars.length; i++){
    const b=bars[i],xc=x(i);
    if (ticks.includes(i)) {
      const day=stamp(b.time).slice(5,10), hour=model.period==='D1'?'':stamp(b.time).slice(11,16);
      line(ctx, [[xc,12],[xc,bottom]], '#d3dee7', 1, [4,5]);
      text(ctx, (day!==labelDay?day.replace('-','/')+' ':'')+hour,xc,bottom+23,15,muted,false,'center');
      labelDay=day;
    }
    if (b.empty) continue;
    const half=Math.max(1.5, Math.min(11, scale*.28)), high=y(b.h), low=y(b.l);
    const top=Math.min(y(b.o),y(b.c)), body=Math.max(1.25,Math.abs(y(b.o)-y(b.c)));
    line(ctx,[[xc,high],[xc,low]],'#000000',1.7);
    ctx.fillStyle=b.c>=b.o ? '#c0c0c0' : '#000000';
    ctx.fillRect(xc-half,top,half*2,body);
    ctx.strokeStyle='#000000'; ctx.lineWidth=1.5; ctx.strokeRect(xc-half,top,half*2,body);
  }
  const average=bars.map((b,i)=>b.ma ? [x(i),y(b.ma)] : null).filter(Boolean);
  if(average.length>1) line(ctx, average, '#cc5653', 1.8);
  if(model.blind)return base;
  const point=(price,idx)=>({price,x:idx>=0?x(idx):null,y:price?y(price):null});
  const map={ period:model.period,at:model.at,beforeClose:model.beforeClose,unknownRisk:model.unknownRisk,width:w,height:h,left,main_height:bottom,digits,ma:average.length>1,
    entry:point(trade.open_price,entryIndex),exit:point(trade.close_price,bars.length-1),
    sl:point(trade.stop_loss,-1),tp:point(trade.take_profit,-1) };
  // Same candle: separate the two shapes horizontally only. The tips
  // remain on the two actual prices even when the fills have equal prices.
  if (!model.beforeClose && entryIndex === bars.length-1) {
    map.entry.x -= 13;
    map.exit.x += 13;
  }
  const hint = entryIndex < 0 ? '入场时段不在图内，仅标入场价。' :
    model.beforeClose ? '箭头为入场。' : '箭头为入场，菱形为实际平仓。';
  const risk = model.unknownRisk ? '当时的止损止盈未记录。' : model.beforeClose ? '止损止盈取当时已采集的值。' : '止损和止盈取平仓记录。';
  const title = model.beforeClose ? (model.at===trade.open_time?'入场回放':'持仓回放') : '平仓复盘图';
  return paint(create(),base,map,trade,(historical || model.historical ? '历史重绘 · ' : '') + title,
    'MT4 行情重绘。'+tip+hint+risk);
}
async function render(model, trade) {
  const canvas = drawReview(model, trade, () => document.createElement('canvas'));
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('生成复盘图失败。')), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
module.exports = { prepare, drawReview, render, labelRows };
