'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const bridge=require('../src/bridge.cjs');
const replay=require('../src/replay.cjs');
const win=path.win32;

test('Windows detects multiple MT4 profiles, excludes MT5, Common, empty and uninstalled profiles',async()=>{
  const env={APPDATA:'D:\\漫游 数据',ProgramFiles:'D:\\Apps','ProgramFiles(x86)':'d:\\apps'};
  const root=win.join(env.APPDATA,'MetaQuotes','Terminal');
  const dirs=['One','Two'].map(name=>win.join(root,name,'MQL4','Files','MT4JournalBridge'));
  const fake={
    async readdir(d){assert.equal(d,root);return ['One','Two','Other','Common','MT5'].map(name=>({name,isDirectory:()=>true}));},
    async lstat(d){return {isDirectory:()=>dirs.includes(d)};}
  };
  assert.deepEqual(await bridge.discover(fake,win,'C:\\Home',env),dirs);
});

test('Windows accepts Explorer copy-as-path, portable and data roots, quotes and case variants',()=>{
  const dest='D:\\交易 目录\\MQL4\\Files\\MT4JournalBridge';
  for (const raw of ['"D:\\交易 目录"','D:/交易 目录/','D:/交易 目录/MQL4/Experts','D:/交易 目录/MQL4','D:/交易 目录/MQL4/Files/',dest])
    assert.equal(bridge.resolveInput(win,raw),dest);
  assert.equal(bridge.resolveInput(win,'%APPDATA%\\交易 目录','D:\\'),dest);
  assert.equal(bridge.unique(win,[dest,dest.toLowerCase()+'\\',dest.replaceAll('\\','/')]).length,1);
  for (const name of ['C:relative','\\no-drive','\\\\host\\share','\\\\?\\C:\\other','/var/other','D:\\dir:stream','C:\\a\nb'])
    assert.throws(()=>bridge.resolveInput(win,name));
  assert.ok(bridge.isExport(win,dest.toLowerCase()+'\\'));
  assert.ok(!bridge.isExport(win,'D:\\wrong\\Files\\MT4JournalBridge'));
  assert.ok(!bridge.isExport(path.posix,'/tmp/mql4/files/mt4journalbridge'));
});

test('macOS discovery keeps Wine installs and excludes folders without the companion',async()=>{
  const expected='/DemoRoot/Library/Application Support/net.metaquotes.wine.metatrader4/drive_c/Program Files (x86)/MetaTrader 4/MQL4/Files/MT4JournalBridge';
  const fake={async readdir(){return [];},async lstat(d){return {isDirectory:()=>d===expected};}};
  assert.deepEqual(await bridge.discover(fake,path.posix,'/DemoRoot'),[expected]);
});

test('native desktop discovery resolves a real terminal tree without reading snapshots',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'journal-os-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const base=process.platform==='win32' ? path.join(home,'AppData','Roaming','MetaQuotes','Terminal','Demo') :
    path.join(home,'Library','Application Support','MetaTrader 4','drive_c','Program Files','MetaTrader 4');
  const dir=path.join(base,'MQL4','Files','MT4JournalBridge');
  await fs.mkdir(dir,{recursive:true});
  assert.deepEqual(await bridge.discover(fs,path,home,{}),[dir]);
  assert.equal(bridge.resolveInput(path,'"'+base+'"'),dir);
});

const source={login:'12345',id:'test',server:'Training-Server'};
const end=Date.UTC(2024,1,5,12)/1000;
const trade={open_time:end-900,close_time:end+120,symbol:'XAUUSD',ticket:'1001',type:'buy'};
function hst(period, times) {
  const data=Buffer.alloc(148+times.length*60);
  data.writeUInt32LE(401); data.write('XAUUSD',68,'ascii'); data.writeUInt32LE(period,80); data.writeUInt32LE(2,84);
  times.forEach((time,i)=>{
    const offset=148+60*i;
    data.writeBigInt64LE(BigInt(time),offset);
    [2500,2504,2499,2501].forEach((n,j)=>data.writeDoubleLE(n,offset+8+8*j));
  });
  return data;
}

test('native .hst replay reads H1, H4 and D1, excludes future bars and rejects a foreign folder',async t=>{
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'journal-history-'));
  t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
  const root=path.join(scratch,'演示 MT4');
  const dir=bridge.resolveInput(path,root);
  const hist=path.join(root,'history',source.server);
  await fs.mkdir(dir,{recursive:true}); await fs.mkdir(hist,{recursive:true});
  for (const [period,times] of [
    [1,[end,end+60,end+120]],[60,[end-7200,end-3600,end]],
    [240,[end-14400,end]],[1440,[end-129600,end-43200]]
  ]) await fs.writeFile(path.join(hist,'XAUUSD'+period+'.hst'),hst(period,times));
  const data=await replay.fromHistory(fs,path,dir,source,trade);
  assert.equal(data.m1.length,2);
  assert.equal(data.h1.at(-1)[0],end-3600);
  assert.deepEqual(data.h4.at(-1),[end]);
  assert.deepEqual(Object.keys(replay.compile(data,source,trade,true).series),['H1','H4','D1']);
  await assert.rejects(replay.fromHistory(fs,path,root,source,trade));
  await assert.rejects(replay.fromHistory(fs,path,dir,{...source,server:'../other'},trade));
  await assert.rejects(replay.fromHistory(fs,path,dir,source,{...trade,symbol:'../XAUUSD'}));
});

test('Windows history tolerates path casing but rejects redirected history before opening files',async()=>{
  const root='D:\\Test Terminal', dir=bridge.resolveInput(win,root);
  let opened='';
  const fake={async realpath(p){return p.toUpperCase();},async lstat(p){opened=p;throw new Error('Reached history');}};
  await assert.rejects(replay.fromHistory(fake,win,dir,source,trade), /Reached history/);
  assert.equal(opened.toLowerCase(),win.join(root,'history',source.server,'XAUUSD60.hst').toLowerCase());
  opened='';
  fake.realpath=async p=>p===root ? p:'D:\\Other';
  await assert.rejects(replay.fromHistory(fake,win,dir,source,trade));
  assert.equal(opened,'');
});
