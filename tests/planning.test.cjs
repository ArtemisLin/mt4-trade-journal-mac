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
 vm.runInNewContext(io.readFileSync(path.join(__dirname,'../main.js'),'utf8')+'\nmodule.exports=DecisionDesk;module.exports.edit={journalPlanOptions,commitPlanEdit,PlanEditor,journalTagOptions,TradeReviewModal,readingTicket};',env);
 const settings={journalFolder:'Journal',sourceDirs:[],dateBasis:'server',timeZone:'UTC'};
 const accounts={acct:account,...extra};
 const plugin={app:{vault:v},settings,currentDay:()=>new Date().toISOString().slice(0,10),coordinator:{accounts,markDay(){}},persist:async()=>{},refreshViews(){},getAccount:id=>accounts[id||settings.selectedAccountId||'acct']};
 const modal=new env.module.exports(plugin,'acct','form');modal.onOpen();return {modal,settings,notices,edit:env.module.exports.edit};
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

function scenarioFixture(){
 const ts=Math.floor(Date.now()/1000);
 const i={...input,side:'buy',entry:2000,sl:1962,tp:2088,short:0,spread:.2,lots:.05};
 const q={...i,ask:2010.2,bid:2010,tick:ts,tickValue:1,contract:100,balance:1000,used:0,free:1000,
   level:0,minDistance:0,atr:12,stopMode:0,stopOut:30,
   margin:[[.01,992,993],[.03,976,979],[.05,960,965],[.1,920,930],[.3,760,790],[.5,'insufficient',null]]};
 const a={...a0,connected:true,server_time:ts,captured_at_utc:ts,server_utc_offset_minutes:0,records:{},planning:q};
 return {i,q,a};
}
test('edited long entry, fixed percent threshold, SL ordering and costs counted once',()=>{
 const {i,q}=scenarioFixture(),s=P.stopScenario(i,.05,q);
 assert.equal(s.adjusted,true);assert.equal(s.automatic,true);assert.equal(s.basis,'Bid');
 assert.equal(s.state,'stopFirst');approx(s.margin,40);approx(s.trigger,12);
 approx(s.start,999);approx(s.price,1802.4);approx(s.atStop,810);approx(s.gap,159.6);
 approx(P.calculate(i).risk,190);approx(P.calculate(i).fraction,.19);
 const fee=P.stopScenario({...i,fee:10},.05,q);
 approx(fee.atStop,809.5);approx(fee.price,1802.5);
 assert.equal(P.stopScenario(i,.3,q).state,'outFirst');
 assert.equal(P.stopScenario({...i,sl:1802.4},.05,q).state,'near');
 assert.equal(P.stopScenario({...i,sl:null},.05,q).state,'price');
 approx(P.stopScenario(i,.05,{...q,stopOut:0}).price,1800);
});
test('short uses the sell check and Ask, absolute mode compares remaining free margin',()=>{
 const {i,q}=scenarioFixture();
 const s=P.stopScenario({...i,side:'sell',sl:2038},.05,{...q,stopMode:1,stopOut:25});
 assert.equal(s.basis,'Ask');approx(s.margin,35);approx(s.trigger,60);approx(s.price,2188);
 approx(s.atStop,810);assert.equal(s.state,'stopFirst');
 assert.equal(P.stopScenario(i,.05,{...q,stopMode:1,stopOut:960}).state,'immediate');
 assert.equal(P.stopScenario(i,.05,{...q,stopOut:2500}).state,'immediate');
});
test('old positions are marked once to the planned entry, equal and reverse hedges are distinct',()=>{
 const {i,q}=scenarioFixture();
 const old={...i,long:.02,marketEntry:q.ask},snapshot={...q,used:20,free:980};
 const s=P.stopScenario(old,.05,snapshot);
 approx(s.start,978.6);approx(s.slope,7);approx(s.atStop,714);
 approx(s.atStop,old.equity+P.calculate(old).impact);
 const flat=P.stopScenario({...i,short:.05},.05,snapshot);
 assert.equal(flat.state,'flat');assert.equal(flat.price,undefined);
 const rev=P.stopScenario({...i,short:.08},.05,snapshot);
 assert.equal(rev.state,'opposite');assert(rev.price>i.entry);assert.match(P.stopPrice(rev),/涨至/);
 assert.equal(P.stopScenario({...old,entry:1300},.05,snapshot).state,'prior');
});
test('no invented levels, inferred volumes, stale positions or other-symbol estimates',()=>{
 const {i,q}=scenarioFixture();
 for(const [s,state] of [
   [P.stopScenario(i,.015,q),'invalid'],[P.stopScenario(i,.04,q),'margin'],
   [P.stopScenario(i,.5,q),'insufficient'],[P.stopScenario(i,.05,{...q,margin:[[.05,0,1]]}),'insufficient'],
   [P.stopScenario(i,.05,q,{others:true}),'others'],[P.stopScenario(i,.05,q,{stale:true}),'stale'],
   [P.stopScenario(i,.05,{...q,free:850}),'nonstandard'],[P.stopScenario(i,.05,{...q,stopMode:2}),'rule'],
   [P.stopScenario(i,.05,{...q,stopOut:null}),'rule'],[P.stopScenario(i,.05),'rule'],
   [P.stopScenario({...i,stopMode:0,stopOut:30,postMargin:-1},.05),'margin'],
   [P.stopScenario({...i,entry:100},.01,q),'outside']
 ]){
   assert.equal(s.state,state);assert.equal(s.price,undefined);
 }
 approx(P.stopScenario({...i,postMargin:50},.04,q).price,1753.75);
});
function stopSection(root){
 return root.all().find(n=>n.tag==='section'&&n.attrs['aria-label']==='预计强平');
}
test('stop preview separates comparison from basis and hides irrelevant columns before SL',async()=>{
 const {a}=scenarioFixture(),{modal}=desk(a,vault()),root=modal.contentEl;
 root.input('计划入场价',2000);root.input('新增手数',.05);
 const panel=stopSection(root),compare=panel.find('手数对比'),basis=panel.find('计算依据');
 const box=btn=>panel.all().find(n=>n.id===btn.attrs['aria-controls']);
 assert(box(compare).hidden&&box(basis).hidden);
 assert.equal(compare.attrs['aria-expanded'],'false');
 await panel.find('填止损价比较').callbacks.click();
 assert(root.find('止损价').parentElement.children[1].focused);
 await compare.callbacks.click();
 assert(!box(compare).hidden&&box(basis).hidden);
 assert.equal(compare.attrs['aria-expanded'],'true');
 const headers=()=>box(compare).all().filter(n=>n.tag==='th').map(n=>n.textContent);
 assert.deepEqual(headers(),['新增手数','预计强平价 · Bid','涨 1 时净值变化 · USD']);
 assert(!box(compare).all().some(n=>n.textContent==='—'||n.textContent.includes('填止损')));
 const chosen=()=>box(compare).all().find(n=>n.attrs['data-selected']==='true');
 chosen().find('0.05');chosen().find('↓ 1802.40');chosen().find('+5.00');
 root.input('止损价',1962);modal.updateToday();
 assert(!box(compare).hidden&&panel.find('填止损价比较').hidden);
 assert.deepEqual(headers(),['新增手数','预计强平价 · Bid','触发顺序','止损估亏 · USD']);
 chosen().find('-190.00');chosen().find('19.00%');chosen().find('止损先到');
 await basis.callbacks.click();
 assert(box(compare).hidden&&!box(basis).hidden);
 box(basis).find('保证金水平 30%');box(basis).find('810.00 USD');
 await basis.callbacks.click();
 assert(box(compare).hidden&&box(basis).hidden);
 root.input('止损价','');assert(!panel.find('填止损价比较').hidden);
 assert.equal(headers().length,3);
});
test('near and insufficient states stay prominent even with the table closed',()=>{
 const {a}=scenarioFixture(),{modal}=desk(a,vault()),root=modal.contentEl;
 root.input('计划入场价',2000);root.input('新增手数',.05);root.input('止损价',1802.4);
 const panel=stopSection(root);
 assert.equal(panel.attrs['data-alert'],'true');panel.find('止损与强平接近或重合');
 root.input('新增手数',.5);panel.find('预计保证金不足，可能无法开仓');
 assert.equal(panel.attrs['data-alert'],'true');
 assert(!panel.all().some(n=>n.textContent==='1802.40'));
});
test('packaged calculator compares volumes, warns before SL and archives the frozen scenario',async()=>{
 const {a}=scenarioFixture(),v=vault(),{modal,settings,notices}=desk(a,v),root=modal.contentEl;
 root.input('计划入场价',2000);root.input('新增手数',.05);
 const panel=stopSection(root);
 panel.find('Bid 跌至');panel.find('1802.40');panel.find('填止损价比较');
 assert(root.find('保存开仓计划').disabled);
 root.input('止损价',1962);panel.find('预计先到止损');panel.find('与止损价相差 159.60');
 root.input('新增手数',.3);assert.equal(panel.attrs['data-alert'],'true');
 panel.find('可能先强平');root.input('新增手数',.05);assert.equal(panel.attrs['data-alert'],'false');
 root.input('止盈价',2088);
 assert.equal(v.texts.size,0);
 await root.find('保存开仓计划').callbacks.click();
 const p=settings.planBook?.[0];assert(p,notices.join(','));
 approx(p.calc.stop.price,1802.4);assert.equal(p.input.afterFree,null);
 assert.match([...v.texts.values()][0],/强平情景.*1802\.40.*预计先到止损/);
 assert.match([...v.texts.values()][0],/保证金水平 30%.*触发净值约 12\.00/);
});
test('manual margin is scoped to the selected volume and direction, no stale price after a sync',async()=>{
 const {a}=scenarioFixture(),{modal}=desk(a,vault()),root=modal.contentEl;
 root.input('计划入场价',2000);root.input('新增手数',.04);
 root.find('请补充开仓后总保证金');assert.equal(root.find('计算依据').attrs['aria-expanded'],'true');
 root.input('开仓后总占用保证金',50);
 root.find('Bid 跌至');root.find('1753.75');await root.find('做空').callbacks.click();
 root.find('请补充开仓后总保证金');root.input('开仓后总占用保证金',50);root.find('Ask 涨至');root.find('2246.25');
 root.input('新增手数',.06);root.find('请补充开仓后总保证金');
 root.input('新增手数',.05);root.find('Ask 涨至');root.find('2197.90');
 await root.find('手数对比').callbacks.click();
 root.find('预计强平价 · Ask');root.find('↑ 2197.90');
 a.captured_at_utc-=120;modal.updateToday();root.find('快照失效，请刷新报价');
 assert(!root.all().some(n=>n.textContent.includes('2197.90')));
});
test('manual free margin rule and budget re-sizing never reuse a manually supplied margin',()=>{
 const {modal}=desk({...a0,records:{},lastKnownServerOffsetMinutes:0},vault()),root=modal.contentEl;
 for(const [k,v] of Object.entries({'交易品种':'XAUUSD','账户净值':1000,'已有多单 / 手':0,'已有空单 / 手':0,'计划入场价':2000,'止损价':1990,'每手价格动 1 的盈亏':100,'买卖点差（价差）':.2,'最小手数':.01,'手数步长':.01,'仓位计算':'budget','预算 / 净值 %':5,'强平方式':1,'强平线':20,'开仓后总占用保证金':80}))root.input(k,v);
 root.find('Bid 跌至');root.find('1820.0000');root.input('预算 / 净值 %',4);
 root.find('请补充开仓后总保证金');
});

const layout=require('../src/layout.cjs'),editor=require('../src/editor.cjs');
function savedCard(){
 const p=plan('01234567-89ab-4def-a012-3456789abcde');
 p.input={...p.input,why:'a < b & c > d * _ [[link]]',mind:'观察',invalid:'条件失效',adjust:'调整',period:'H1',fee:3,used:10,free:990,atr:7};
 p.calc=P.calculate(p.input);
 p.image='Media/plan-'+p.id+'-H1.png';p.imagePeriod='H1';
 return p;
}
test('saved plans preserve recorded values and notes, including old plans without a stop-out estimate',()=>{
 const p=savedCard(),md=P.original(p),data=layout.planFromSource(md);
 assert.equal(data.entry,'2000');assert.equal(data.sl,'2008');assert.equal(data.tp,'1984');assert.equal(data.lots,'0.01');
 assert.equal(data.side,'空');assert.equal(data.loss,'8.03');assert.equal(data.liquidation,undefined);
 assert.equal(data.period,'H1');assert.equal(data.chart,'H1 · 计划时刻行情重绘（仅已完成的行情）');
 assert(data.notes.some(([k,v])=>k==='入场依据'&&v===p.input.why));assert.equal(data.notes.length,4);
 assert(data.details.some(([k,v])=>k==='H1 ATR(14)'&&v==='7'));
 assert.equal(layout.planFromSource(md.replace('> 入场 2000','> 个人备注')),null);
 assert.equal(layout.planFromSource(md.replace('> 判断周期','> 另加内容\n> 判断周期')),null);
 p.calc.stop={state:'outFirst',price:2005,slope:-2,digits:2,basis:'Ask',mode:0,level:30,margin:100,trigger:30};
 const card=layout.planFromSource(P.original(p));
 assert.match(card.liquidation,/Ask 涨至约 2005.00.*可能先强平/);
 assert(card.details.some(row=>row[0]==='强平依据'&&row[1].includes('30%')));
});
test('card buttons only copy the literal values, retain decimal precision and never appear on observations',async()=>{
 const data=layout.planFromSource(P.original(savedCard())),copies=[];
 data.entry='2000.00100';
 const doc={createElement:tag=>new MockNode(tag),defaultView:{navigator:{clipboard:{writeText:async v=>copies.push(v)}},setTimeout(){}}};
 const buttons=opts=>layout.renderPlan(doc,data,opts).all().filter(n=>n.tag==='button');
 const keys=buttons();
 assert.equal(keys.length,4);assert.match(keys[2].attrs['aria-label'],/复制止损 2008/);
 for(const b of keys)await b.callbacks.click({stopPropagation(){},preventDefault(){}});
 assert.deepEqual(copies,['0.01','2000.00100','2008','1984']);
 assert.equal(buttons({cancelled:true}).length,0);
 data.kind='仅观察';assert.equal(buttons().length,0);
 const p=savedCard();p.observe=true;p.calc={lots:0};
 const record=layout.planFromSource(P.original(p));assert(!record.lots);
 layout.renderPlan(doc,record).find('预算不足最小手数');
});
test('Live Preview shortens only a complete ID-matched generated plan outside code fences',()=>{
 const p=savedCard(),src=P.original(p);
 const render=body=>{
  const md='<!-- mt4-journal:auto:start -->\n<!-- mt4-journal:auto:end -->\n\n'+body;
  let off=0;
  const rows=md.split('\n').map((text,i)=>{const from=off;off+=text.length+1;return {text,number:i+1,from,to:off-1}});
  const doc={lines:rows.length,line:n=>rows[n-1],lineAt:pos=>rows.find(r=>r.from<=pos&&pos<=r.to)};
  const titles=[],regions=editor.presentation(doc,[],titles);
  return {titles,inline:regions.filter(r=>r.inline).map(r=>md.slice(r.from,r.to).trim())};
 };
 assert.deepEqual(render(src).inline,[p.id]);
 assert.equal(render(src).titles[0].cls,'mt4-p-heading');
 for(const body of [src.replace('mt4-plan-','different-'),'~~~\n'+src+'\n~~~',src.replace('> [!note]','> [!warning]')])
  assert.deepEqual(render(body).inline,[]);
});
test('rendering the journal keeps the original image embed alive and preserves unknown markup',()=>{
 const src=P.original(savedCard()),lines=src.split('\n').filter(x=>x.startsWith('> ')).map(x=>x.slice(2).trim());
 const title={textContent:lines.shift().slice(8)};
 const nodes=lines.slice(0,-1).flatMap(textContent=>[{nodeType:3,textContent},{nodeName:'BR'}]);
 const img={matches:()=>true},p={childNodes:[...nodes,img],before(node){this.card=node}};
 for(const n of nodes)n.remove=()=>{p.childNodes=p.childNodes.filter(el=>el!==n)};
 const box={ownerDocument:{createElement:t=>new MockNode(t)},querySelector:s=>s==='.callout-content'?{querySelector:()=>p}:s==='.callout-title-inner'?title:p.card,classList:{add(){}}};
 layout.stylePlan(box);assert(p.card);p.card.find('止损');p.card.find('2008');
 assert.deepEqual(p.childNodes,[img]);const card=p.card;layout.stylePlan(box);assert.equal(p.card,card);
 p.card=null;p.childNodes=[{matches:()=>false}];layout.stylePlan(box);assert.equal(p.card,null);
});
test('late callout rendering is scoped to marked live journals and stops on source mode or unload',()=>{
 const [,,Observer]=editor.makeEditorExtension({
   StateField:{define:spec=>spec},EditorState:{changeFilter:{of:fn=>fn}},ViewPlugin:{fromClass:c=>c}
 });
 let disconnected=0,observed=0,styled=0,frame=null,again;
 const win={
   MutationObserver:class{constructor(fn){again=fn}observe(){observed++}disconnect(){disconnected++}},
   requestAnimationFrame:fn=>{frame=fn;return 1},cancelAnimationFrame:()=>{frame=null}
 };
 const state=inline=>({field:()=>({regions:[{inline}]})});
 const view={state:state(false),dom:{ownerDocument:{defaultView:win}},contentDOM:{querySelectorAll:()=>[
   {closest:()=>null,querySelector:()=>++styled},{closest:()=>true,querySelector:()=>assert.fail('unrelated embed')}
 ]}};
 const listener=new Observer(view);
 assert.equal(observed,0);
 listener.update({state:state(true)});frame();assert.equal(styled,1);
 again();frame();assert.equal(styled,2);
 again();listener.update({state:state(false)});assert.equal(frame,null);assert.equal(disconnected,1);
 listener.update({state:state(true)});listener.destroy();assert.equal(disconnected,2);
});

function editableFixture(){
 const p=savedCard(),a=structuredClone(a0),v=vault();
 p.input={...p.input,side:'buy',short:0,entry:2000,sl:1955,tp:2074,fee:0,lots:.02,mode:'lots',budget:30};
 p.calc=P.calculate(p.input);
 const {modal,settings,edit,notices}=desk(a,v);
 settings.planBook=[p];
 const path=R.dailyPath(settings,p.day,a),plugin=modal.plugin;
 const text='intro\n'+P.original(p).replace('0.02 手  \n> 净值','0.01 手  \n> 净值')+'\n\npersonal text';
 v.texts.set(path,text);v.read=async f=>v.texts.get(f.path);
 const initial=P.editBlock(text,p);
 return {p,a,v,plugin,path,text,modal,edit,notices,initial};
}
test('source edit previews recalculated loss, gain and net exposure without automatically rewriting a note',()=>{
 const {p,plugin,path,text,v,edit}=editableFixture();
 const data=layout.planFromSource(text),opt=edit.journalPlanOptions(plugin,path,data);
 assert.equal(data.loss,'45.00');assert.equal(data.win,'74.00');assert.equal(data.fraction,'4.50%');
 assert.equal(data.ratio,'1.64');assert.equal(data.breakEven,'37.82%');
 assert.equal(typeof opt.edit,'function');assert.match(opt.notice,/重算/);
 assert.equal(p.calc.lots,.02);assert.equal(v.texts.get(path),text);
 assert.equal(edit.journalPlanOptions(plugin,'other/'+path,data).edit,undefined);
 assert.equal(edit.journalPlanOptions(plugin,path,{...data,sl:'2010'}).invalid,true);
});
test('editing four values validates before save, updates the same ID, keeps history, notes and embeds through sync',async()=>{
 const {p,a,v,plugin,path,text,edit,initial,notices}=editableFixture();
 const dlg=new edit.PlanEditor(plugin,p,path,initial);dlg.close=()=>{};
 dlg.onOpen();const root=dlg.contentEl,save=root.find('保存修改');
 root.find('-45.00');root.find('+74.00');root.find('占净值 4.50%');
 root.input('手数',.015);assert(save.disabled);root.input('手数',.03);
 root.input('止损价',2010);assert(save.disabled);
 root.input('入场价',2020);root.input('止盈价',2050);
 root.find('-30.00');root.find('+90.00');
 root.input('入场价',2000);root.input('止损价',1955);root.input('止盈价',2074);root.input('手数',.01);
 assert(!save.disabled);assert.equal(v.texts.get(path),text);
 v.texts.set(path,'extra\n'+text.replace('观察','用户原文'));
 await save.callbacks.click();assert.equal(p.calc.lots,.01,notices.join(' '));
 assert.equal(p.input.lots,.01);assert.equal(p.calc.impact,-45);assert.equal(p.calc.gross,.01);assert.equal(p.calc.after,.01);
 assert.equal(p.revisions.length,1);assert.equal(p.revisions[0].calc.lots,.02);
 assert.equal(plugin.settings.planBook.length,1);
 const written=v.texts.get(path);
 assert(written.startsWith('extra\nintro'));assert(written.endsWith('personal text'));
 assert(written.includes(p.image));assert(written.includes('用户原文'));
 assert(written.includes('预计亏 45.00（4.50%）　预计赚 74.00'));
 assert.equal(P.originals(written,[p],p.day),written);
 assert.equal(a.records&&Object.keys(a.records).length,0);
 const again=new edit.PlanEditor(plugin,p,path,P.editBlock(written,p));again.onOpen();
 again.contentEl.find('上次保存前的参数');assert(again.contentEl.find('保存修改').disabled);
});
test('a failed save, conflicting manual edit or late match cannot overwrite an original',async()=>{
 for(const mode of ['persist','manual','linked','duplicate','cancelled','moved','verification']){
  const {p,plugin,path,text,v,edit,initial}=editableFixture();
  if(mode==='persist')plugin.persist=async()=>{throw Error('storage')};
  if(mode==='manual')v.texts.set(path,text.replace('0.01 手','0.05 手'));
  if(mode==='linked')p.tickets.push('777');
  if(mode==='duplicate')v.texts.set(path,text+text);
  if(mode==='cancelled')p.cancelled=true;
  if(mode==='moved')plugin.settings.journalFolder='Elsewhere';
  if(mode==='verification')p.verification='old';
  const before=v.texts.get(path);
  await assert.rejects(edit.commitPlanEdit(plugin,p,path,initial,p.input,initial.values));
  assert.equal(p.calc.lots,.02);assert.equal(v.texts.get(path),before);assert.equal(p.revisions,undefined);
 }
});
test('explicit edits use original fee and lot grid, drop unsupported margin and preserve unchanged stop-out price',()=>{
 const {i,q}=scenarioFixture();
 const p={...savedCard(),input:{...i,fee:10,mode:'budget',budget:20,afterFree:960,postMargin:40}};
 p.calc=P.calculate(p.input);p.calc.stop=P.stopScenario(p.input,p.calc.lots,q);
 const v=P.editValues(p),a=P.revisePlan(p,{...v,lots:.01});
 approx(a.calc.risk,38.1);assert.equal(a.input.afterFree,null);assert.equal(a.input.postMargin,null);
 assert.equal(a.calc.stop.state,'recheck');assert.equal(a.input.mode,'lots');
 const b=P.revisePlan(p,{...v,sl:1700});assert.equal(b.calc.stop.price,p.calc.stop.price);assert.equal(b.calc.stop.state,'outFirst');
 const s=savedCard(),short=P.revisePlan(s,{...P.editValues(s),lots:.02});
 approx(short.calc.risk,16.06);approx(short.calc.win,31.94);
 const crlf=P.original(s).replace(/\n/g,'\r\n'),block=P.editBlock(crlf,s);
 const result=P.replacePlanNumbers(crlf,block,{...s,...short});
 assert.equal(result,P.original({...s,...short}).replace(/\n/g,'\r\n'));
});

test('risk preview reveals only computable amounts, clears removed inputs and never saves a preview',()=>{
 const {a}=scenarioFixture(),v=vault(),{modal}=desk(a,v),root=modal.contentEl;
 const has=t=>root.all().some(n=>n.textContent===t);
 root.input('计划入场价',2000);root.input('新增手数',.05);
 root.find('±5.00 USD');assert(!has('止损估亏 · USD')&&!has('止盈估赚')&&!has('保本胜率 —'));
 root.input('止损价',1962);root.find('-190.00');root.find('占净值 19.00%');
 assert(!has('止盈估赚')&&!has('±5.00 USD'));assert(root.find('保存开仓计划').disabled);
 root.input('止盈价',2088);root.find('+440.00');root.find('保本胜率 30.16%');
 root.input('止盈价','');assert(!has('+440.00')&&!has('止盈估赚'));
 root.input('止损价','');assert(!has('止损估亏 · USD'));
 root.input('新增手数','');assert(!has('±5.00 USD'));assert.equal(v.texts.size,0);
});
test('selecting a comparison row recalculates lots, budget, stop and the stored draft without placing or saving',async()=>{
 const {a}=scenarioFixture(),v=vault(),{modal,settings}=desk(a,v),root=modal.contentEl;
 root.input('计划入场价',2000);root.input('止损价',1962);root.input('止盈价',2088);
 root.input('入场依据','test');root.input('仓位计算','budget');root.input('预算 / 净值 %',19);
 const panel=stopSection(root);
 await panel.find('手数对比').callbacks.click();
 const pick=panel.find('试算 0.1 手');
 assert.match(pick.attrs['aria-label'],/改用手数/);
 modal.updateToday();assert.equal(panel.find('试算 0.1 手'),pick);
 await pick.callbacks.click();
 const draft=modal.sessions.get('acct').draft;
 assert.equal(draft.lots,'0.1');assert.equal(draft.mode,'lots');assert.equal(draft.budget,'19');assert.equal(draft.why,'test');
 root.find('预算 190.00 · 最多 0.05 手 · 已超预算');root.find('占净值 38.00%');root.find('+880.00');panel.find('1902.40');
 assert.equal(panel.find('手数对比').attrs['aria-expanded'],'true');
 assert(!settings.planBook);assert.equal(v.texts.size,0);
 await panel.find('试算 0.05 手').callbacks.click();root.find('占净值 19.00%');
 root.input('新增手数',.04);root.input('开仓后总占用保证金',50);
 await panel.find('试算 0.08 手').callbacks.click();
 panel.find('请补充开仓后总保证金');
 assert.equal(panel.find('开仓后总占用保证金').parentElement.children[1].value,'');
});
test('execution uses original observed protection and per-lot costs, not final stop or realized result',()=>{
 const p=savedCard(),r={...order(),lots:.05,open_price:1998,stop_loss:1999,take_profit:1984,
   initial_stop_observed:{value:2010,observed_at_utc:at+50},close_time:at+90,profit:11,commission:-2,
   orderChanges:[{kind:'risk',changes:{stop_loss:{from:2010,to:1999}}}]};
 p.tickets=['101'];const a={...a0,records:{101:r}},x=P.execution(p,a);
 assert.equal(x.changesSL,1);assert.equal(x.entry,1998);approx(x.risk,60.15);approx(x.lotDelta,.04);
 assert.deepEqual(x.table[2],['止损价','2008','2010','+2']);
 assert.deepEqual(x.table[4],['风险估算 · USD','8.03','60.15','+52.12']);
 assert.match(x.result,/净盈亏 9.00 USD/);assert.match(P.comparison(p,a,'Daily'),/\| 手数 \| 0.01 \| 0.05 \| \+0.04 \|/);
 for(const patch of [{cancelled:true},{observe:true},{source:'other'},{tickets:['101','101']},{tickets:['404']}]){
   assert.equal(P.execution({...p,...patch},a),null);
 }
 r.detected_open_at=null;const history=P.execution(p,a);
 assert.equal(history.risk,null);assert.equal(history.table[2][2],'未采集');assert.equal(history.stopKnown,false);
});
test('pending conversions, split orders, absent SL and changing volumes never reuse a pending or final stop',()=>{
 const p=plan(),r={...order(),lots:.005,stop_loss:1998,take_profit:1980,detected_open_at:at+60,
   initial_stop_observed:{value:2020,observed_at_utc:at+50},orderChanges:[
     {kind:'risk',changes:{stop_loss:{from:2020,to:2012}}},
     {kind:'opened',changes:{stop_loss:{from:2012,to:2010}}},
     {kind:'risk',changes:{stop_loss:{from:2010,to:1998},lots:{from:.01,to:.005}}}]};
 const a={...a0,records:{101:r,102:{...order('102'),lots:.03,open_price:2004,stop_loss:2012,take_profit:1980}}};
 p.tickets=['101','102'];const x=P.execution(p,a);
 approx(x.lots,.04);approx(x.entry,2003);approx(x.risk,34);assert.equal(x.table[2][2],'多档');assert.equal(x.changesSL,1);
 assert.match(x.result,/尚未全部平仓/);
 a.records[102].stop_loss=0;assert.equal(P.execution(p,a).risk,null);assert.equal(P.execution(p,a).table[2][2],'部分未设');
 p.tickets=['102'];assert.equal(P.execution(p,a).table[2][2],'未设');
});
test('linked comparison appears in saved records, journal card and closed-plan stats; mismatched source stays separate',()=>{
 const {p,a,modal,edit,plugin,path,text}=editableFixture();
 p.tickets=['101'];a.records['101']={...order(),type:'buy',lots:.05,open_price:2002,stop_loss:1930,take_profit:2074,
   close_time:at+90,closeDay:p.day,openDay:p.day,profit:30};
 const data=layout.planFromSource(P.original(p)),opt=edit.journalPlanOptions(plugin,path,data);
 assert(!opt.edit);approx(opt.execution.risk,360);
 assert.equal(edit.journalPlanOptions(plugin,path,layout.planFromSource(text)).execution,undefined);
 const card=layout.renderPlan({createElement:t=>new MockNode(t)},data,opt);
 card.find('计划与实际');card.find('360.00');card.find('+270.00');card.find('+0.03');
 modal.show('plans');modal.contentEl.find('计划与实际');modal.contentEl.find('+270.00');
 modal.show('stats');modal.contentEl.find('计划与实际 · 手数一致率 0.00%');modal.contentEl.find('手数增加');
});

const layoutTags=require('../src/layout.cjs');
const editorTags=require('../src/editor.cjs');
function tagTarget(a,r,settings){
  return {sourceId:a.source.id,ticket:r.ticket,path:R.tradePath(settings,a,r),key:C.periodKey(a.source,r),
    previous:C.tradeReview(a.source,r,settings).verdict,headline:C.tradeHeadline(r,a.source,settings)};
}
function tagTrade(profit,ticket='101'){
  const r=order(ticket);
  return {...r,profit,close_time:at+900,closeDay:r.openDay,close_price:1999};
}
test('review labels combine explicit adherence with net results including charges and separate flat, open and untagged trades',()=>{
  const s=a0.source;
  const follow={tradeReviews:{}},mark=(r,v)=>{follow.tradeReviews[C.periodKey(s,r)]=v;return r};
  assert.equal(C.tradeReview(s,order(),{},'follow').label,'遵守交易系统');
  assert.equal(C.tradeReview(s,tagTrade(0),{},'break').label,'违反 · 持平');
  assert.equal(C.tradeReview(s,tagTrade(4),{},'other').label,'');
  const rows=[mark(tagTrade(12),'follow'),mark({...tagTrade(1,'102'),commission:-1,swap:-2},'follow'),
    mark(tagTrade(10,'103'),'break'),mark(tagTrade(-1,'104'),'break'),tagTrade(6,'105'),
    mark(tagTrade(.001,'106'),'follow'),order('107'),{...tagTrade(99,'108'),type:'balance'}];
  assert.deepEqual(rows.slice(0,5).map(r=>C.tradeReview(s,r,follow).label),
    ['合格的盈利','合格的亏损','危险的盈利','需要纠正的亏损','']);
  assert.equal(C.tradeReview(s,rows[1],follow).amount,-2);
  assert.equal(C.tradeReview({...s,id:'other'},rows[0],follow).label,'');
  assert.equal(C.tradeReview(s,{...rows[0],open_time:at+8},follow).label,'');
  const groups=C.reviewSummary(s,rows,follow);
  assert.equal(Object.values(groups).flat().length,6);
  assert.equal(groups['break-win'][0].ticket,'103');
  assert.equal(groups.flat[0].ticket,'106');
  assert.equal(groups.unmarked[0].ticket,'105');
});
test('mark, change and clear are scoped to one trade line and survive restart, resync and late profit correction',async()=>{
  const a=structuredClone(a0),v=vault(),settings={journalFolder:'Journal',timeZone:'UTC',dateBasis:'server'};
  const r=tagTrade(-8),s=tagTrade(4,'102');a.records={101:r,102:s};
  const coordinator=new R.SyncCoordinator({settings,vault:v,accounts:{acct:a},core:C});
  const write=()=>R.writeDay({vault:v,account:a,core:C,settings,day:r.openDay});
  const {path}=await write();
  let disk;
  const ctx={settings,vault:v,core:C,coordinator,persist:async()=>{disk=JSON.stringify(settings)}};
  const initial=R.insertQuickNote(v.texts.get(path),'保留我的复盘 ![[chart.png]]','10:00:00','','101');
  v.texts.set(path,initial);
  const stale=tagTarget(a,r,settings);
  await R.saveTradeReview(ctx,stale,'follow');
  assert.equal(v.texts.get(path).replace('　·　**合格的亏损**',''),initial);
  await assert.rejects(R.saveTradeReview(ctx,stale,'break'),/已更新/);
  await R.saveTradeReview(ctx,tagTarget(a,r,settings),'break');
  assert.equal(v.texts.get(path).replace('　·　**需要纠正的亏损**',''),initial);
  Object.assign(settings,JSON.parse(disk));await write();await write();
  assert.equal(v.texts.get(path).split('需要纠正的亏损').length,2);
  r.profit=10;
  await write();
  assert.match(v.texts.get(path),/危险的盈利/);
  assert.doesNotMatch(v.texts.get(path),/需要纠正的亏损/);
  assert.match(v.texts.get(path),/保留我的复盘 !\[\[chart.png\]\]/);
  await R.saveTradeReview(ctx,tagTarget(a,r,settings),'');
  assert.doesNotMatch(v.texts.get(path),/危险的盈利/);
  assert.deepEqual(settings.tradeReviews,{});
  assert.equal(C.tradeReview(a.source,s,settings).label,'');
});
test('journal protection and rollback cover a failed save, wrong owner, duplicated boundaries and stale manual edits',async()=>{
  const r=tagTrade(10),a={...a0,records:{101:r}},v=vault(),settings={journalFolder:'Journal'};
  const coordinator=new R.SyncCoordinator({settings,vault:v,accounts:{acct:a},core:C});
  const ctx={settings,coordinator,core:C,vault:v,persist:async()=>{throw Error('read only')}};
  const {path}=await R.writeDay({vault:v,core:C,account:a,settings,day:r.openDay});
  const original=v.texts.get(path).replace(/\n/g,'\r\n');
  const save=()=>R.saveTradeReview(ctx,tagTarget(a,r,settings),'break');
  v.texts.set(path,original);
  await assert.rejects(save(),/read only/);
  assert.equal(v.texts.get(path),original);assert.equal(settings.tradeReviews,undefined);
  ctx.persist=async()=>{};
  for(const invalid of [original.replace(/account_id: .*/,'account_id: "other"'),original+'\n'+original,original.replace('手**　·　已实现','手**　·　批注已实现')]){
    v.texts.set(path,invalid);
    await assert.rejects(save());
    assert.equal(v.texts.get(path),invalid);
    assert.equal(settings.tradeReviews,undefined);
  }
});
test('live preview and reading mode show the same clickable outcome beside the amount',()=>{
  const r=tagTrade(9),a={...a0,records:{101:r}};
  const settings={tradeReviews:{[C.periodKey(a.source,r)]:'break'}};
  const md=C.renderDailyJournalSummary(r.openDay,a,settings)+'\n'+C.createDailyTradeSection(r,a,settings);
  const lines=md.split('\n');let pos=0;
  const docLines=lines.map((text,i)=>{const from=pos;pos+=text.length+1;return {from,to:pos-1,number:i+1,text}});
  const doc={lines:lines.length,line:i=>docLines[i-1],lineAt:p=>docLines.find(l=>p>=l.from&&p<=l.to)};
  const widgets=[];
  editorTags.presentation(doc,widgets,[]);
  const w=widgets.find(w=>w.ticket==='101');
  assert.equal(w.data.savedLabel,'危险的盈利');
  let clicks=0;
  const options={...C.tradeReview(a.source,r,settings),open:()=>clicks++};
  const ownerDocument={createElement(tag){const node=new MockNode(tag);node.classList={add(){}};return node;}};
  const live=layoutTags.renderFacts(ownerDocument,w.data,r.openDay,options);
  const p={ownerDocument,closest:()=>false,querySelector:s=>s==='strong',replaceChildren(node){this.node=node;}};
  p.childNodes=md.slice(w.from,w.to).replace(/\*\*/g,'').split('\n').flatMap((textContent,i)=>[...(i?[{nodeName:'BR'}]:[]),{nodeName:'#text',textContent}]);
  layoutTags.styleReading({querySelectorAll:s=>s==='p'?[p]:[]},r.openDay,null,()=>options);
  for(const root of [live,p.node]){
    const button=root.find('危险的盈利').parentElement;
    assert.equal(button.attrs['data-tone'],'break-win');
    assert.ok(button.parentElement.find('+9.00 USD'));
    button.callbacks.click({preventDefault(){},stopPropagation(){}});
  }
  assert.equal(clicks,2);
});
test('the packaged picker is scoped to the journal account even when the desk is viewing a different one',async()=>{
  const r=tagTrade(-3),a={...a0,records:{101:r}},v=vault();
  const {modal,settings,edit}=desk(a,v);
  const plugin=modal.plugin;
  const {path}=await R.writeDay({vault:v,core:C,account:a,settings,day:r.openDay});
  const data=layoutTags.parseFacts(C.renderDailyTradeData(r,a,settings).split('\n').slice(1,5));
  settings.selectedAccountId='different';
  assert.equal(edit.journalTagOptions(plugin,'other.md','101',data),undefined);
  assert.equal(edit.journalTagOptions(plugin,path,'222',data),undefined);
  assert.equal(edit.journalTagOptions(plugin,path,'101',data).verdict,'');
  assert.equal(edit.readingTicket({getSectionInfo:()=>({lineStart:1,text:C.renderDailyTradeData(r,a,settings)})},{}),'101');
  plugin.coordinator.getTrade=()=>({account:a,record:r});
  const choice=new edit.TradeReviewModal(plugin,tagTarget(a,r,settings),a,r);
  choice.close=()=>{choice.closed=true};choice.onOpen();
  choice.contentEl.find('合格的亏损');
  await choice.contentEl.find('需要纠正的亏损').parentElement.callbacks.click();
  assert.equal(choice.closed,true);
  assert.match(v.texts.get(path),/需要纠正的亏损/);
  modal.show('stats');const root=modal.contentEl;
  root.find('交易标签 · 已标记 1 / 1 笔');
  const cell=root.find('需要纠正的亏损 · 1 笔').parentElement;
  await cell.callbacks.click();
  root.find(r.closeDay+' · #101 · XAUUSD');
  const reopen=new edit.TradeReviewModal(plugin,tagTarget(a,r,settings),a,r);
  reopen.close=()=>{};reopen.onOpen();
  await reopen.contentEl.find('清除标签').callbacks.click();
  assert.equal(C.tradeReview(a.source,r,settings).label,'');
});

test('live journal clipboard excludes hidden order boundaries but preserves code, user comments and other modes',()=>{
 const facet={of:f=>f};
 const [field,,output,input,guard]=editorTags.makeEditorExtension({
   StateField:{define:s=>s},EditorState:{changeFilter:facet,transactionFilter:facet},
   EditorView:{clipboardOutputFilter:facet,clipboardInputFilter:facet},
   Decoration:{set:r=>r,replace:()=>({range:(from,to)=>({from,to})})},
   editorInfoField:'file',editorLivePreviewField:'live',isJournal:path=>path==='day.md'
 });
 const end=R.tradeMarkers(101).end;
 const data=[C.START,'',C.END,'',end,'','手写复盘 ![[图.png]]','',R.tradeMarkers(101).sectionEnd].join('\n');
 let pos=0;
 const rows=data.split('\n').map((text,i)=>{const from=pos;pos+=text.length+1;return {from,to:pos-1,number:i+1,text}});
 const doc={length:data.length,sliceString:(a,b)=>data.slice(a,b),lines:rows.length,line:n=>rows[n-1],lineAt:i=>rows.find(r=>r.from<=i&&r.to>=i)};
 function state(path='day.md',live=true) {
   const s={doc,selection:{ranges:[{}],main:{empty:false,from:data.indexOf(end)}},field:k=>k==='file'?{file:{path}}:k==='live'?live:current};
   const current=field.create(s);
   return s;
 }
 const keep=['手写复盘 ![[图.png]]','<!-- 复盘 -->',end+' 保留这句','~~~markdown',end,'~~~'].join('\r\n');
 for(const filter of [input,output]){
   const raw=end+'\r\n'+keep;
   assert.equal(filter(raw,state()),keep);
   assert.equal(filter(raw,state('day.md',false)),raw);
   assert.equal(filter(raw,state('ideas.md')),raw);
 }
 const replace=(from,to,insert='')=>guard({docChanged:true,isUserEvent:x=>x==='input'||x==='input.paste',startState:state(),
   changes:{iterChanges:f=>f(from,to,from,from+insert.length,insert)}});
 const first=data.indexOf(end),review=data.indexOf('手写复盘');
 for(const str of ['','新的复盘']){
   const result=replace(first-1,review+3,str);
   assert.deepEqual(result.changes,{from:review,to:review+3,insert:str});
   assert.equal(result.selection.anchor,review+str.length);
 }
 assert.deepEqual(replace(first-5,review+3,'跨越边界'),[]);
 assert.equal(replace(review,review+3).docChanged,true);
});

test('copied auto-end paragraphs in manual notes survive label changes, rollback and resync without moving the true end',async()=>{
 const r=tagTrade(-8),s=tagTrade(3,'102'),a={...a0,records:{101:r,102:s}};
 const v=vault(),settings={journalFolder:'Journal'};
 const coordinator=new R.SyncCoordinator({settings,vault:v,accounts:{acct:a},core:C});
 const write=()=>R.writeDay({vault:v,core:C,account:a,settings,day:r.openDay});
 const {path}=await write(),m=R.tradeMarkers(101),original=v.texts.get(path);
 const ctx={settings,coordinator,core:C,vault:v,persist:async()=>{}};
 const tag=x=>R.saveTradeReview(ctx,tagTarget(a,r,settings),x);
 const other=R.tradeMarkers(999).end,local=R.tradeMarkers(102).end;
 for(const fragments of [[other],[other,m.end],[local],[m.end]]) {
   const manual=fragments.join('\n\n')+'\n\n我的复盘 ![[image.png]]';
   const text=original.replace(m.end,m.end+'\n\n'+manual);
   for(const nl of ['\n','\r\n']){
     const body=text.replace(/\n/g,nl);
     v.texts.set(path,body);
     assert.equal(R.sectionBounds(body,'101').end,body.indexOf(m.end)+m.end.length);
     await tag('follow');await tag('break');
     assert.equal(v.texts.get(path).replace('　·　**需要纠正的亏损**',''),body);
     ctx.persist=async()=>{throw Error('no write')};
     await assert.rejects(tag(''),/no write/);
     assert.equal(v.texts.get(path).replace('　·　**需要纠正的亏损**',''),body);
     ctx.persist=async()=>{};await tag('');
     assert.equal(v.texts.get(path),body);
     await write();await write();
     assert.ok(v.texts.get(path).includes(manual.replace(/\n/g,nl)));
     assert.equal(v.texts.get(path).split('## 订单 ').length,3);
   }
 }
});
test('real overlap, missing ends, nested orders and ambiguous duplicates still block tags and daily rewrites',async()=>{
 const r=tagTrade(-8),s=tagTrade(3,'102'),a={...a0,records:{101:r,102:s}};
 const v=vault(),settings={journalFolder:'Journal'};
 const coordinator=new R.SyncCoordinator({settings,vault:v,accounts:{acct:a},core:C});
 const write=()=>R.writeDay({vault:v,core:C,account:a,settings,day:r.openDay});
 const {path}=await write(),m=R.tradeMarkers(101),b=R.tradeMarkers(102),original=v.texts.get(path);
 const ctx={settings,coordinator,core:C,vault:v,persist:async()=>assert.fail('unsafe save')};
 for(const body of [
   original.replace(m.end,''),
   original.replace(m.end,m.end+'\n'+m.end),
   original.replace(m.end,b.end+'\n\n'+m.end),
   original.replace(b.end,'').replace(m.end,m.end+'\n\n'+b.end),
   original.replace(m.end,m.end+'\n\n'+b.start),
   original.replace(m.end,m.end+'\n\n'+b.sectionEnd),
   original.replace(m.end,m.end+'\n\n## 订单 999\n\n'+R.tradeMarkers(999).end),
   original.replace(m.sectionEnd,''),
   original.replace(m.end,m.end+'\n\n'+m.end)+ '\n## 订单 101\n',
 ]){
   v.texts.set(path,body);
   await assert.rejects(R.saveTradeReview(ctx,tagTarget(a,r,settings),'break'),/标记|交叉|标题/);
   await assert.rejects(write(),/标记|交叉|标题/);
   assert.equal(v.texts.get(path),body);assert.equal(settings.tradeReviews,undefined);
 }
});
