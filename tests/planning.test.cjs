'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../src/planning.cjs'),R=require('../src/runtime.cjs'),C=require('../src/core.cjs');
const io=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const input={symbol:'XAUUSD',currency:'USD',side:'sell',value:100,lots:0.01,entry:2000,sl:2008,tp:1984,equity:1000,long:0,short:0.01,spread:.3,fee:0,min:.01,step:.01,max:20,tickSize:.01,validFor:30};
const a0={source:{id:'acct',server:'Demo',login:'12345',currency:'USD',account_type:'demo',terminal_id:'local'},records:{}};
const at=Date.parse('2024-04-05T23:59:30Z')/1000;
function plan(id='fixture'){return {source:'acct',day:'2024-04-05',id,input:{...input},calc:P.calculate(input),created:at,at,tickets:[],auto:true}}
function order(ticket='101'){return {ticket,symbol:input.symbol,type:'sell',lots:.01,open_price:2000,first_seen_at:at+50,detected_open_at:at+50,open_time:at+50,openDay:'2024-04-06',close_time:0,close_price:0,stop_loss:2008,take_profit:1984,profit:0,commission:0,swap:0}}
const approx=(x,y)=>assert(Math.abs(x-y)<1e-7,x+' != '+y);
test('additional short, hedged and reversed exposure use spread once, without double counting floating P&L',()=>{
 const c=P.calculate(input);approx(c.risk,8);approx(c.win,16);approx(c.breakEven,1/3);approx(c.impact,-15.7);
 approx(c.sensitivity,-2);approx(c.stress.find(x=>x.delta===5).change,-10.3);
 const h={...input,side:'buy',sl:1992,tp:2016};
 approx(P.calculate(h).impact,-.3);approx(P.calculate(h).after,0);
 approx(P.calculate({...h,lots:.02}).impact,-8.3);
 approx(P.calculate({...h,short:0,fee:50}).risk,8.5);
});
test('budget rounding respects min, nonzero origin, lot step, fees and cap',()=>{
 const f=(budget,extra={})=>P.calculate({...input,mode:'budget',budget,...extra});
 assert.equal(f(.79).lots,0);assert.equal(f(.8).lots,.01);assert.equal(f(1.59).lots,.01);
 assert.equal(f(1.6).lots,.02);assert.equal(f(1.6,{fee:1}).lots,.01);
 assert.equal(f(10,{max:.04}).lots,.04);assert.equal(f(4,{min:.015,step:.01}).lots,.045);
 for(let b=1;b<=99;b++)assert(f(b).lots*800<=b*10+1e-7);
});
test('invalid prices, missing fields, wrong lots and impossible net target fail closed',()=>{
 for(const change of [{side:'buy'},{sl:2000.2},{sl:2000.333},{tp:2100},{equity:0},{value:null},{spread:-3},{fee:1800},{lots:.001},{short:null},{budget:102},{minDistance:10}])assert.throws(()=>P.calculate({...input,...change}));
});
test('quote validation drops stale and unsupported data without losing legacy orders',()=>{
 const q={...input,bid:2000,ask:2000.3,tick:at,tickValue:1,contract:100,used:10,free:990,balance:1000,level:10000,stopMode:0,stopOut:30,minDistance:0,atr:12,margin:[[.01,900,'insufficient']]};
 const s={connected:true,planning:q,server_time:at};
 assert.deepEqual(P.snapshot(s),q);
 for(const patch of [{server_time:at+35},{connected:false},{planning:null},{planning:{...q,tickValue:0}},{planning:{...q,ask:1999}}])assert.equal(P.snapshot({...s,...patch}),null);
});
test('only unique live matches bind, never historical, ambiguous, late, abandoned or cross-account',()=>{
 const p=plan(),r=order(),a={...a0,records:{101:r}};
 assert.deepEqual(P.matches(a,[p]),[['fixture','101']]);
 for(const mod of [{observe:true},{cancelled:true},{source:'other'},{auto:false},{at:at+100},{at:at-2000}])assert.deepEqual(P.matches(a,[{...p,...mod}]),[]);
 assert.deepEqual(P.matches(a,[p,plan('other')]),[]);
 for(const mod of [{detected_open_at:null},{lots:.02},{type:'buy'},{open_price:2200},{symbol:'ABC'}])assert.deepEqual(P.matches({...a,records:{101:{...r,...mod}}},[p]),[]);
 a.records['102']=order('102');assert.deepEqual(P.matches(a,[p]),[]);
 p.tickets.push('101');assert.equal(P.candidates(p,a,[p],true).length,1);
});
test('split decisions use exactly one initial risk and require all tickets to close',()=>{
 const p=plan(),a={...a0,records:{101:{...order(),close_time:at+100,profit:5},102:order('102')}};
 p.tickets=['101','102'];assert.equal(P.outcome(p,a).r,null);
 Object.assign(a.records['102'],{close_time:at+200,profit:5,commission:-1,swap:-1});
 assert.equal(P.outcome(p,a).r,1);assert.equal(P.outcome(p,{...a,source:{id:'other'}}),null);
});
test('stats ignore transfers, pending orders and floating trades, include break-even and net costs',()=>{
 const rows=[10,-8,0,5,-12].map((v,j)=>({...order(String(j+1)),profit:v+1,commission:-1,close_time:at+j+1}));
 const s=P.stats([...rows.reverse(),order(),{...rows[0],type:'balance'},{...rows[0],type:'buy_limit'}]);
 assert.equal(s.count,5);assert.equal(s.flat,1);assert.equal(s.winRate,.4);assert.equal(s.dd,15);assert.equal(s.total,-5);assert.equal(s.expectancy,-1);
 assert.equal(P.stats([]).payoff,null);assert.equal(P.stats([rows[0]]).profitFactor,0);
});
test('minute estimates label partial, conflicting and missing prices as unknown',()=>{
 const rows=[{time:60,h:2001,l:1999},{time:120,h:2009,l:1980}];
 assert.match(P.verify(rows,input,60,180),/同分钟/);assert.match(P.verify(rows.slice(1),input,60,180),/缺口/);
 assert.match(P.verify(rows,input,61,180),/未知/);assert.match(P.verify(rows,input,60,120),/未触及/);
 const r={...order(),open_time:30,close_time:190};
 assert.equal(P.excursions(rows,r,null),null);approx(P.excursions(rows,r,.3).mae,9.3);approx(P.excursions(rows,r,.3).mfe,19.7);
 assert.equal(P.excursions(rows.slice(1),r,.3),null);
});
function vault(){
 const texts=new Map(),folders=new Set();
 return {texts,getAbstractFileByPath:p=>texts.has(p)?{path:p,extension:'md'}:null,
  adapter:{exists:async p=>texts.has(p)||folders.has(p)},createFolder:async p=>folders.add(p),
  create:async(p,t)=>{texts.set(p,t);return{path:p,extension:'md'}},process:async(f,fn)=>texts.set(f.path,fn(texts.get(f.path)))};
}
test('plans survive resync and cross-day fills, preserve original text, screenshots and notes after unlink',async()=>{
 const p=plan();p.input.why='理由 <!-- mt4-journal:auto:end --> [[unsafe]]';
 const account=structuredClone(a0),v=vault(),settings={planBook:[p],journalFolder:'Journal',timeZone:'UTC'};
 const write=day=>R.writeDay({account,settings,vault:v,core:C,day});
 const {path:first}=await write(p.day);assert.match(v.texts.get(first),/开仓计划 fixture/);assert.doesNotMatch(v.texts.get(first),/\[\[unsafe\]\]/);
 const original=v.texts.get(first).split('### 开仓计划')[1];
 const r=order();account.records['101']=r;
 const co={settings,dirtyDays:new Set(),markDay(day,id){this.dirtyDays.add(JSON.stringify([id,day]))},markTrade(){}};
 P.reconcile(co,account);assert.deepEqual(p.tickets,['101']);
 const {path:next}=await write(r.openDay);await write(p.day);
 assert.match(v.texts.get(first),/2024-04-06#订单 101/);assert.equal(v.texts.get(first).split('### 开仓计划')[1],original);
 v.texts.set(next,R.insertQuickNote(v.texts.get(next),'持仓记录 ![[local.png]]','12:00:00','','101'));
 Object.assign(r,{close_time:at+600,closeDay:r.openDay,close_price:1984,profit:16,stop_loss:2100});
 await write(r.openDay);await write(r.openDay);
 assert.match(v.texts.get(next),/2.00R/);assert.match(v.texts.get(next),/持仓记录 !\[\[local.png\]\]/);
 assert.equal(v.texts.get(next).split('查看开仓前原文').length,2);
 p.tickets=[];await write(r.openDay);assert.doesNotMatch(v.texts.get(next),/查看开仓前原文/);
 assert.match(v.texts.get(next),/持仓记录/);await write(p.day);assert.equal(v.texts.get(first).split('### 开仓计划').length,2);
});
test('blind drawing never exposes entry, order size, exit, stop or later candle',()=>{
 const chart=require('../src/chart.cjs'),replay=require('../src/replay.cjs');
 const r={...order(),open_time:14430,close_time:18010,open_price:12345,stop_loss:23456,take_profit:34567};
 const full=[3600,7200,10800,14400].map(t=>({time:t,o:10,h:t===14400?45678:12,l:9,c:11}));
 const model=replay.frame({trade:r,series:{H1:full},hours:full,minutes:[],digits:2},'H1',r.open_time);
 assert.equal(model.bars.at(-1).empty,true);
 const text=[],ctx=new Proxy({fillText(s){text.push(String(s))}},{get:(o,k)=>o[k]||(()=>{})});
 chart.drawReview({...model,blind:true,beforeClose:true,shownTrade:{stop_loss:0,take_profit:0}}, {},()=>({getContext:()=>ctx}));
 assert.doesNotMatch(text.join(' '),/12345|23456|34567|45678|订单|做空|做多|入场|平仓/);
});
class MockNode {
 constructor(tag='div',opts={}){this.tag=tag;this.children=[];this.textContent=opts.text||'';this.callbacks={};this.value='';this.attrs={};this.ownerDocument={createElement:t=>new MockNode(t)}}
 addClass(){}
 appendChild(child){if(child.parentElement)child.parentElement.children=child.parentElement.children.filter(n=>n!==child);child.parentElement=this;this.children.push(child);return child}
 replaceChildren(...nodes){this.children=nodes}
 focus(){this.focused=true}
 empty(){this.children=[]}
 createEl(tag,opts){const el=new MockNode(tag,opts);return this.appendChild(el)}
 setText(x){this.textContent=x}
 setAttribute(k,v){this.attrs[k]=v}
 addEventListener(k,f){this.callbacks[k]=f}
 getContext(){return new Proxy({},{get:()=>()=>{}})}
 all(){return [this,...this.children.flatMap(n=>n.all())]}
 find(t){const n=this.all().find(n=>n.textContent===t);assert(n,'Missing '+t);return n}
 input(label,value){
  const row=this.all().find(n=>n.tag==='label'&&n.children[0]?.textContent===label);assert(row,label);
  const el=row.children[1];el.value=String(value);el.callbacks.input?.();el.callbacks.change?.();
 }
}
function desk(account,v,extra={}){
 const notices=[];
 const o={Plugin:class{},PluginSettingTab:class{},ItemView:class{},MarkdownRenderChild:class{},Modal:class{constructor(){this.modalEl=new MockNode();this.contentEl=new MockNode()}},Notice:class{constructor(t){notices.push(t)}}};
 const env={module:{exports:{}},process:{platform:'darwin'},require:name=>name==='obsidian'?o:require(name),console};
 vm.runInNewContext(io.readFileSync(path.join(__dirname,'../main.js'),'utf8')+'\nmodule.exports=DecisionDesk;',env);
 const settings={journalFolder:'Journal',sourceDirs:[],dateBasis:'server',timeZone:'UTC'};
 const accounts={acct:account,...extra};
 const plugin={app:{vault:v},settings,currentDay:()=>new Date().toISOString().slice(0,10),coordinator:{accounts,markDay(){}},persist:async()=>{},refreshViews(){},getAccount:id=>accounts[id||settings.selectedAccountId||'acct']};
 const modal=new env.module.exports(plugin,'acct','form');modal.onOpen();return {modal,settings,notices};
}
test('actual packaged decision dialog calculates, saves, reopens and shows stats without a live feed',async()=>{
 const v=vault(),account={...a0,records:{},lastKnownServerOffsetMinutes:0};
 const {modal,settings,notices}=desk(account,v),root=modal.contentEl;
 for(const [k,v] of Object.entries({'交易品种':'XAUUSD','账户净值':1000,'已有多单 / 手':0,'已有空单 / 手':.01,'新增手数':.01,'计划入场价':2000,'止损价':1992,'止盈价':2016,'每手价格动 1 的盈亏':100,'买卖点差（价差）':.3,'最小手数':.01,'手数步长':.01,'入场依据':'独立判断','此刻的想法':'犹豫','策略 / 版本':'practice'}))root.input(k,v);
 const save=root.find('保存开仓计划');assert(!save.disabled);await save.callbacks.click();
 assert.equal(settings.planBook?.length,1,notices.join(','));const p=settings.planBook[0];assert.equal(p.auto,false);assert.equal(p.calc.risk,8);
 assert.match([...v.texts.values()][0],/独立判断/);assert.match([...v.texts.values()][0],/犹豫/);
 modal.show('plans');assert.equal(v.texts.size,1);
 account.records['101']={...order(),open_time:p.at+5,close_time:p.at+30,openDay:p.day,closeDay:p.day,type:'buy',profit:5,close_price:2005};
 modal.show('plans');root.input('同一账户、品种、方向与时间范围内的未关联成交','101');await root.find('确认关联').callbacks.click();
 assert.equal(p.tickets.join(','),'101');assert.match([...v.texts.values()][0],/0.63R/);
 modal.show('stats');root.find('5.00');root.find('累计 R · 同一计划的拆单合并');
 modal.show('plans');await root.find('解除 #101 的关联').callbacks.click();assert.equal(p.tickets.length,0);
});
test('an observation creates a meaningful diary, never auto-links and leaves account stats alone',async()=>{
 const ts=Math.floor(Date.now()/1000);
 const account={...a0,connected:true,server_time:ts,captured_at_utc:ts,server_utc_offset_minutes:0,records:{},
 planning:{...input,ask:2000.30,bid:2000,tick:ts,tickValue:1,tickSize:.01,used:0,free:1000,margin:[],atr:12,contract:100,stopOut:20,stopMode:0}};
 const v=vault(),{modal,settings,notices}=desk(account,v),root=modal.contentEl;
 assert(root.find('今日暂无日记').disabled);assert(!root.all().some(n=>n.textContent==='记一句'));
 assert.equal(root.find('账户、持仓与合约').parentElement.open,false);
 assert.equal(root.find('做多').attrs['aria-pressed'],'true');
 await root.find('做空').callbacks.click();assert.equal(root.find('做空').attrs['aria-pressed'],'true');
 assert.equal(modal.sessions.get('acct').draft.entry,'2000');
 root.input('计划入场价',2001);await root.find('做多').callbacks.click();
 assert.equal(Number(modal.sessions.get('acct').draft.entry),2001);
 root.input('止损价',1992);root.input('止盈价',2016);root.input('此刻的想法','等下一次确认');
 assert.equal(v.texts.size,0);
 await root.find('存为观察').callbacks.click();
 const p=settings.planBook?.[0];assert(p,notices.join(','));
 assert.equal(p.observe,true);assert.equal(p.auto,false);assert.equal(p.tickets.length,0);
 assert.equal(v.texts.size,1);assert.match([...v.texts.values()][0],/等下一次确认/);
 assert.equal(P.stats(Object.values(account.records)).count,0);
 assert(!root.find('今日日记').disabled);modal.onClose();assert.equal(modal.plugin.openDesks.size,0);
});
test('cash movements stay fileless and manual setup is folded with a live count of missing fields',async()=>{
 const v=vault(),a={...a0,lastKnownServerOffsetMinutes:0,records:{1:{type:'balance',profit:10000,openDay:new Date().toISOString().slice(0,10)}}};
 const {modal}=desk(a,v),root=modal.contentEl;
 const empty=root.find('今日暂无日记');assert(empty.disabled);await empty.callbacks.click();assert.equal(v.texts.size,0);
 const spec=root.find('账户、持仓与合约').parentElement;
 assert(!spec.open);assert(!root.find('费用、保证金与限额（选填）').parentElement.open);
 root.find('待填 8 项');root.input('交易品种','XAUUSD');root.find('待填 7 项');
 root.input('计划入场价',2000);root.input('止损价',1995);root.input('新增手数',.01);
 root.find('展开下方「账户、持仓与合约」补全参数。');
 assert(root.find('存为观察').disabled&&root.find('保存开仓计划').disabled);
 a.records[2]={...order(),openDay:'2020-01-01',orderChanges:[{day:modal.plugin.currentDay()}]};
 modal.updateToday();assert(!root.find('今日日记').disabled);
 delete a.records[2];modal.updateToday();assert(root.find('今日暂无日记').disabled);
});
test('current quote auto-fills lots and stops using the margin estimate after a price edit',()=>{
 const ts=Math.floor(Date.now()/1000);
 const a={...a0,connected:true,server_time:ts,captured_at_utc:ts,server_utc_offset_minutes:0,records:{101:{...order(),last_seen_at:ts}},
 planning:{...input,ask:2000.30,bid:2000,tick:ts,tickValue:1,tickSize:.01,used:100,free:900,margin:[[.01,890,888]],atr:12,contract:100,stopOut:20,stopMode:0}};
 const {modal}=desk(a,vault()),root=modal.contentEl;
 root.input('止损价',1995);root.input('止盈价',2010);
 assert(root.all().some(el=>el.textContent.includes('890.00（现价试算）')));
 root.input('计划入场价',2002);
 assert(root.all().some(el=>el.textContent.includes('开单后可用 未取得')));
 root.input('仓位计算','budget');root.input('预算 / 净值 %',.1);
 assert(root.find('保存开仓计划').disabled);assert(!root.find('存为观察').disabled);
});

test('one workbench keeps two main tabs, keyboard navigation, drafts and filters without writing a note',async()=>{
 const v=vault(),{modal,settings}=desk({...a0},v),root=modal.contentEl;
 const tabs=root.all().filter(n=>n.attrs.role==='tab');
 assert.deepEqual(tabs.map(b=>b.textContent),['开仓计算','统计与研究']);
 const active=k=>{
  assert.equal(tabs.filter(b=>b.attrs['aria-selected']==='true').length,1);
  assert.equal(tabs[k].tabIndex,0);assert.equal(tabs[k].id,modal.body.attrs['aria-labelledby']);
  assert(tabs.every(b=>b.attrs['aria-controls']===modal.body.id));
 };
 const key=(i,key)=>tabs[i].callbacks.keydown({key,preventDefault(){},stopPropagation(){}});
 active(0);root.input('新增手数',0.07);root.input('入场依据','check later');
 const capture=root.all().find(n=>n.type==='checkbox');capture.checked=true;
 key(0,'ArrowLeft');active(1);assert(tabs[1].focused);
 key(1,'ArrowRight');active(0);key(0,'End');active(1);key(1,'Home');active(0);
 await root.find('已存记录').callbacks.click();root.find('新建第一份计划');
 await root.find('‹ 返回计算').callbacks.click();active(0);modal.show('blind');root.find('暂无可练习的平仓记录。');
 tabs[1].callbacks.click();active(1);root.input('起始平仓日','2025-03-02');
 tabs[0].callbacks.click();active(0);assert(root.all().some(n=>n.value==='0.07'));
 assert(root.all().some(n=>n.value==='check later'));assert(root.all().includes(capture)&&capture.checked);
 tabs[1].callbacks.click();assert(root.all().some(n=>n.value==='2025-03-02'));
 assert.equal(v.texts.size,0);assert.equal(settings.planBook?.length||0,0);
 modal.onClose();assert.equal(modal.sessions.size,0);
});
test('account selection keeps independent drafts and routes the journal to the visible account',async()=>{
 const v=vault(),extra={other:{...a0,source:{...a0.source,id:'other',login:'23456',account_type:'live'}}};
 const {modal,settings}=desk({...a0},v,extra),root=modal.contentEl;
 const select=root.all().find(n=>n.attrs['aria-label']==='当前查看账号');
 const change=async id=>{select.value=id;await select.callbacks.change();assert.equal(settings.selectedAccountId,id)};
 root.input('入场依据','first');await change('other');assert(!root.all().some(n=>n.value==='first'));
 root.input('入场依据','second');await change('acct');assert(root.all().some(n=>n.value==='first'));
 assert(!root.all().some(n=>n.value==='second'));await change('other');assert(root.all().some(n=>n.value==='second'));
 assert(root.find('今日暂无日记').disabled);
 extra.other.records={101:{...order(),openDay:modal.plugin.currentDay()}};
 modal.updateToday();assert(!root.find('今日日记').disabled);
 let id;modal.plugin.openToday=async key=>{id=key;return false};await root.find('今日日记').callbacks.click();
 assert.equal(id,'other');assert.equal(v.texts.size,0);
});

test('a later top-up does not repair realized losses or change prior returns, and future profits use residual capital too',()=>{
 const flow=(at,delta)=>({type:'balance',open_time:at,close_time:at,profit:delta,swap:0,commission:0});
 const a={beforeJournal:{1:flow(1,500),2:{...order(),open_time:10,close_time:12,profit:-5}},
  records:{3:{...order(),open_time:30,close_time:34,profit:-395},4:flow(40,2000)},planning:{balance:2100}};
 const f=P.funding(a);
 assert(f.verified);assert.equal(f.pnl,-400);assert.equal(f.priorPnl,-5);assert.equal(f.count,2);
 assert.equal(f.stages[0].rate,-.8);assert.equal(f.stages[1].before,100);assert.equal(f.stages[1].start,2100);
 assert.equal(f.stages[1].rate,null);assert.equal(f.stages[1].count,0);
 a.records[5]={...order('5'),open_time:41,close_time:50,profit:23,swap:-1,commission:-1};a.planning.balance+=21;
 const next=P.funding(a);assert(next.verified);approx(next.stages[1].rate,.01);assert.equal(next.stages[0].rate,-.8);
 assert.equal(next.pnl,-379);assert.equal(P.stats(Object.values(a.records)).total,-374);
 a.records[6]=flow(55,-100);a.planning.balance-=100;
 const out=P.funding(a);assert(out.verified);assert.equal(out.stages.at(-1).start,2021);assert.equal(out.pnl,-379);
 a.records[7]={...flow(59,100),type:'credit'};
 assert.equal(P.funding(a).verified,false);
});
test('missing history, concurrent cash flows and positions across a funding event never supply an invented return',()=>{
 const cash=t=>({...order(),type:'balance',open_time:t,close_time:t,profit:500});
 const a={records:{1:cash(1),2:{...order(),open_time:10,close_time:50,profit:10},3:cash(30)},planning:{balance:1010}};
 const f=P.funding(a);assert(f.verified);assert.equal(f.stages[1].pnl,10);assert.equal(f.stages[1].rate,null);
 a.records[3]=cash(50);assert(P.funding(a).tied);assert.equal(P.funding(a).verified,false);
 a.records[3]=cash(60);a.planning.balance=35;
 assert(!P.funding(a).verified);assert(P.funding(a).stages.every(s=>s.rate==null&&s.start==null));
 a.planning=null;assert(!P.funding(a).verified);
});
test('pre-journal cash is retained separately, survives a rolling window, and is counted once when history expands',()=>{
 const closed=(ticket,type,time,profit)=>({...order(ticket),type,open_time:time-5,close_time:time,profit,magic:0,comment:'private note'});
 const historic=[closed('1','balance',at-400,200),closed('2','sell',at-100,-3)];
 const make=(orders,t)=>({schema_version:1,source:{...a0.source,broker:'Test'},complete:true,connected:true,orders,warnings:[],
  captured_at_utc:t,server_time:t,server_utc_offset_minutes:0,history:{lookback_days:30,loaded_count:orders.length,exported_count:orders.length,earliest_close_time:at-400}});
 const opts={startDate:'2024-04-06',dateBasis:'server',timeZone:'UTC'};
 const one=C.mergeSnapshot(null,make(historic,at),opts);assert.equal(Object.keys(one.account.records).length,0);
 assert.equal(one.changedDays.length,0);assert.equal(P.funding(one.account).priorPnl,-3);assert(!JSON.stringify(one.account.beforeJournal).includes('private note'));
 const two=C.mergeSnapshot(one.account,make([],at+5),opts);assert.equal(P.funding(two.account).incoming,200);
 const three=C.mergeSnapshot(two.account,make(historic,at+10),{...opts,startDate:'2024-04-01'});
 assert.equal(P.funding(three.account).incoming,200);assert.equal(P.funding(three.account).priorCount,0);assert.equal(P.funding(three.account).count,1);
});
test('gold default understands broker suffixes, transfers stay separate, and the curve can locate a journal entry',async()=>{
 for(const s of ['xauusd','XAUUSD.m','GOLD','GOLDmicro','XAU/USD','XAUUSD#','XAUUSDpro'])assert(P.gold(s));
 for(const s of ['XAGUSD','XAUEUR','GOLDMAN','US30','EURUSD'])assert(!P.gold(s));
 const close=(ticket,symbol,profit,t)=>({...order(ticket),symbol,profit,open_time:t-2,close_time:t,closeDay:'2024-04-06'});
 const acc={...a0,records:{1:close('1','XAUUSD.m',-45,at+60),2:close('2','EURUSD',48,at+70),3:close('3','GOLD',10,at+110),
  4:{...close('4','',500,at),type:'balance'},5:{...close('5','',1500,at+100),type:'balance'}}};
 const {modal}=desk(acc,vault()),root=modal.contentEl;modal.show('stats');
 root.find('-35.00');root.find('黄金 · 2 个代码');
 let graph=root.all().find(n=>n.tag==='canvas');assert.equal(graph.attrs['aria-valuemax'],'2');
 graph.callbacks.keydown({key:'Home',preventDefault(){},stopPropagation(){}});
 assert.match(graph.attrs['aria-valuetext'],/第 1 笔/);
 let located;modal.plugin.openTrade=async t=>{located=t};modal.close=()=>{};
 await root.find('查看这笔日记').callbacks.click();assert.equal(located,'1');
 await root.find('最近资金变动后').callbacks.click();root.find('10.00');
 await root.find('日记区间').callbacks.click();root.input('品种','');root.find('13.00');
 modal.show('form');modal.show('stats');root.find('13.00');
 root.input('起始平仓日','2024-05-01');root.input('结束平仓日','2024-04-01');root.find('起始日期不能晚于结束日期。');
});
test('tick labels preserve zero on flat and mixed series, including small R values',()=>{
 for(const curve of [[0,0],[0,10,-700],[0,-8],[0,0.005],[0,100000]]) {
  const axis=P.curveAxis(curve);
  assert(axis.ticks.includes(0));assert(axis.ticks.length>=3&&axis.ticks.length<=8);
  assert(axis.high>axis.low);assert.equal(new Set(axis.ticks.map(t=>t.toFixed(axis.digits))).size,axis.ticks.length);
 }
});
test('risk preview needs no target but cannot be saved as a full plan',()=>{
 const partial={...input,tp:null};
 assert.throws(()=>P.calculate(partial));
 const c=P.calculate(partial,{preview:true});
 assert.equal(c.win,null);assert.equal(c.ratio,null);assert.equal(c.breakEven,null);approx(c.risk,8);
 assert.throws(()=>P.calculate({...partial,sl:1990},{preview:true}));
 const account={...a0,records:Object.fromEntries(Array.from({length:6},(_,j)=>[j,{...order(String(j)),close_time:at+60+j,lots:j===4?.2:.01,closeDay:'2024-04-06'}]))};
 const {modal}=desk(account,vault()),root=modal.contentEl;
 root.input('新增手数',1);
 assert(root.all().some(r=>r.textContent.includes('100 倍')));
 root.input('新增手数',.01);
 assert(!root.all().some(r=>r.textContent.includes('100 倍')));
 for(const [k,val] of Object.entries({'账户净值':1000,'已有多单 / 手':0,'已有空单 / 手':0,'计划入场价':2000,'止损价':1992,'每手价格动 1 的盈亏':100,'买卖点差（价差）':.3,'最小手数':.01,'手数步长':.01}))root.input(k,val);
 root.find('-8.00');assert(root.find('保存开仓计划').disabled);root.input('止盈价',2016);
 root.find('请在账户信息中补全 MT4 服务器时间。');assert(root.find('保存开仓计划').disabled);
 root.input('当前 MT4 服务器时间（缺少时差，需手动核对）',new Date().toISOString().slice(0,16));
 assert(!root.find('保存开仓计划').disabled);
});
