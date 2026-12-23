'use strict';

// All paths here are native filesystem paths. Obsidian note paths always use '/'.
const name = 'MT4JournalBridge';
const tail = ['MQL4', 'Files', name];
const win = path => path.sep === '\\';
function localPath(path, value) {
  if (typeof value !== 'string' || /[\0\r\n]/.test(value)) return false;
  if (!win(path)) return value.startsWith('/') && !value.startsWith('//');
  // Never turn an imported setting into a connection to a UNC share.
  return /^[a-z]:[\\/]/i.test(value) && !/[<>:"|?*]/.test(value.slice(2));
}
function clean(path, value, appData = '') {
  let v = String(value || '').trim().replace(/^"([^"]+)"$/, '$1');
  if (win(path) && appData) v = v.replace(/^%APPDATA%(?=[\\/]|$)/i, () => appData);
  if (!localPath(path, v)) throw new Error(win(path) ? '请粘贴含盘符的本机路径，如 D:\\MT4。' : '请粘贴以 / 开头的本机路径。');
  const result = path.normalize(v);
  return result === path.parse(result).root ? result : result.replace(/[\\/]+$/, '');
}
function key(path, value) {
  const v = clean(path, value);
  return win(path) ? v.toLowerCase() : v;
}
function unique(path, values) {
  const seen = new Map();
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const v = clean(path, value);
    if (!seen.has(key(path, v))) seen.set(key(path, v), v);
  }
  return [...seen.values()];
}
function match(path, a, b) {
  return win(path) ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function isExport(path, dir) {
  if (!localPath(path, dir)) return false;
  const parts = clean(path, dir).split(path.sep).slice(-3);
  return parts.length === 3 && tail.every((part, i) => match(path, part, parts[i]));
}
// Accept the folder shown by File > Open Data Folder, its common subfolders,
// or the actual companion directory. Do not scan unrelated subdirectories.
function resolveInput(path, value, appData) {
  const v = clean(path, value, appData);
  const base = path.basename(v);
  if (['.mq4','.ex4'].some(ext=>match(path,base,name+ext)) && match(path,path.basename(path.dirname(v)),'Experts'))
    return resolveInput(path,path.dirname(v));
  if (match(path, base, name)) return v;
  if (match(path, base, 'MQL4')) return path.join(v, 'Files', name);
  if (match(path, path.basename(path.dirname(v)), 'MQL4') &&
      ['Experts', 'Files'].some(part => match(path, base, part)))
    return path.join(path.dirname(v), 'Files', name);
  return path.join(v, ...tail);
}
async function directory(fs, dir, onError) {
  try { return (await fs.lstat(dir)).isDirectory(); } catch (error) { onError?.(error); return false; }
}
async function children(fs, dir, onError) {
  try {
    return (await fs.readdir(dir, {withFileTypes:true})).filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch (error) { onError?.(error); return []; }
}
async function discover(fs, path, home, env = {}, includeTerminals = false, onError) {
  const candidates = [], terminals = [];
  if (win(path)) {
    const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    if (localPath(path, roaming)) terminals.push(path.join(roaming, 'MetaQuotes', 'Terminal'));
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432]) {
      if (localPath(path, base)) candidates.push(path.join(base, 'MetaTrader 4', ...tail));
    }
  } else {
    const support = path.join(home, 'Library', 'Application Support');
    for (const prefix of ['net.metaquotes.wine.metatrader4', 'MetaTrader 4']) {
      const drive = path.join(support, prefix, 'drive_c');
      for (const program of ['Program Files (x86)', 'Program Files'])
        candidates.push(path.join(drive, program, 'MetaTrader 4', ...tail));
      const users = path.join(drive, 'users');
      for (const user of await children(fs, users, onError))
        terminals.push(path.join(users, user, 'AppData', 'Roaming', 'MetaQuotes', 'Terminal'));
    }
  }
  for (const root of unique(path, terminals)) {
    for (const id of await children(fs, root, onError)) {
      if (!/^(?:common|community|help)$/i.test(id)) candidates.push(path.join(root, id, ...tail));
    }
  }
  const found = [];
  for (const dir of unique(path, candidates)) {
    if (await directory(fs, dir, onError) ||
        (includeTerminals && isExport(path,dir) && await directory(fs,path.dirname(path.dirname(dir)),onError))) found.push(dir);
  }
  return found;
}
// Preflight only checks file types. Reading account snapshots requires opt-in.
function fileIssue(error) {
  if (['EACCES','EPERM'].includes(error?.code)) return 'denied';
  if (['ENOENT','ENOTDIR'].includes(error?.code)) return 'missing';
  return 'unreadable';
}
async function inspect(fs, path, dir) {
  const mql = path.dirname(path.dirname(dir));
  const exists = async (file, kind) => {
    try {
      const stat = await fs.lstat(file);
      if (!stat[kind]()) throw new Error('文件类型不符');
      return true;
    } catch (error) {
      if (fileIssue(error)==='missing') return false;
      throw error;
    }
  };
  try {
    if (await exists(dir,'isDirectory')) return 'export';
    if (!isExport(path,dir)) return 'missing';
    if (!await exists(mql,'isDirectory')) {
      const root = path.dirname(mql);
      if (match(path,path.basename(root),'MQL5') || await exists(path.join(root,'MQL5'),'isDirectory')) return 'mt5';
      return 'missing';
    }
    const expert = path.join(mql,'Experts',name);
    if (await exists(expert+'.ex4','isFile')) return 'attach';
    if (await exists(expert+'.mq4','isFile')) return 'compile';
    return 'install';
  } catch (error) { return fileIssue(error); }
}
const hints = {
  missing:['找不到数据目录','在 MT4 点「文件 → 打开数据文件夹」，重新选择该目录。'],
  invalid:['路径不适用','请重新选择本机的 MT4 数据文件夹。'],
  mt5:['这里是 MT5 目录','请从 MetaTrader 4 的「文件」菜单打开数据文件夹。'],
  denied:['没有读取权限','请允许 Obsidian 读取此文件夹，再重新检查。'],
  unreadable:['无法读取文件','检查目录能否打开，确认它是本机的实际文件夹。'],
  damaged:['快照无法解析','确认采集器仍在运行，等它写出下一份完整快照。'],
  large:['快照超过 32 MB','请缩短采集器的历史回看范围，等待重新导出。'],
  merge:['快照未能入库','检查下方错误详情，核对采集器版本和账号来源。'],
  install:['尚未找到采集器','把 '+name+'.ex4 放入这个终端的 MQL4/Experts。'],
  compile:['目前只有源码','请放入已编译的 .ex4，或用 MetaEditor 编译后刷新导航器。'],
  attach:['已找到采集器文件','在 MT4 刷新导航器，把 '+name+' 拖到一张图表上。'],
  export:['已找到采集目录','连接后检查数据是否持续更新。'],
  empty:['等待第一份快照','确认 MT4 已登录，采集器已挂到当前终端的图表。无需开单。'],
  stale:['快照已停止更新','请打开 MT4，保持挂载采集器的图表运行。检查「专家」日志。'],
  clock:['快照时间超前','请核对电脑的系统时间和时区，再等待下一份快照。'],
  offline:['终端与服务器断开','采集器正在运行。检查网络并重新登录 MT4。'],
  unknown:['未收到登录状态','请检查 MT4 的登录状态和采集器版本。'],
  cached:['当前输出早于缓存','检查终端和系统时间，等待新的快照。'],
  legacy:['日记已连接 · 缺少试算数据','如需自动带入报价，请确认已挂载 1.05 采集器。'],
  quote:['日记已连接 · 等待报价','检查图表品种与最新报价。休市期间可以继续查看日记。'],
  ready:['连接正常','账号和报价均已更新。']
};
function explain(code) {
  const [title,action] = hints[code] || hints.unreadable;
  return {code,title,action};
}
function freshQuote(account, age) {
  const q=account?.planning;
  return !!q && age>=-2 && age<=30 && age+account.server_time-q.tick<=35;
}
// The newest file wins on an account switch. Never take freshness from cached accounts.
function diagnose(coordinator, dir, now=Date.now()/1000) {
  let newest;
  for (const row of coordinator.sourceHealth.values()) {
    if (row.directory===dir && (!newest || row.at>newest.at)) newest=row;
  }
  const issue=coordinator.sourceIssues.get(dir);
  if (!newest) return {...explain(issue || 'empty'),live:false};
  const account=coordinator.accounts[newest.id], age=now-newest.at;
  const replaced=account && Object.values(coordinator.accounts).some(other=>
    other.source?.terminal_id===account.source?.terminal_id && other.captured_at_utc>newest.at);
  const code=age< -2 ? 'clock' : age>45 ? 'stale' :
    newest.connected===false ? 'offline' : newest.connected!==true ? 'unknown' :
    replaced || account?.captured_at_utc!==newest.at ? 'cached' :
    !newest.hasPlanning ? 'legacy' : freshQuote(account,age) ? 'ready' : 'quote';
  const live=['legacy','quote','ready'].includes(code);
  const result=explain(code);
  if (live && !Object.keys(account.records || {}).length) result.action+=' 暂无交易记录，无需下单测试。';
  return {...result,live,at:newest.at,id:newest.id,issue:issue && explain(issue)};
}
module.exports = { localPath, clean, key, unique, isExport, resolveInput, directory, discover,
  fileIssue, inspect, explain, diagnose, freshQuote };
