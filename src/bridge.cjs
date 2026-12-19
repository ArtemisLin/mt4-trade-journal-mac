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
  if (match(path, base, name)) return v;
  if (match(path, base, 'MQL4')) return path.join(v, 'Files', name);
  if (match(path, path.basename(path.dirname(v)), 'MQL4') &&
      ['Experts', 'Files'].some(part => match(path, base, part)))
    return path.join(path.dirname(v), 'Files', name);
  return path.join(v, ...tail);
}
async function directory(fs, dir) {
  try { return (await fs.lstat(dir)).isDirectory(); } catch (_) { return false; }
}
async function children(fs, dir) {
  try {
    return (await fs.readdir(dir, {withFileTypes:true})).filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch (_) { return []; }
}
async function discover(fs, path, home, env = {}) {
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
      for (const user of await children(fs, users))
        terminals.push(path.join(users, user, 'AppData', 'Roaming', 'MetaQuotes', 'Terminal'));
    }
  }
  for (const root of unique(path, terminals)) {
    for (const id of await children(fs, root)) {
      if (!/^(?:common|community|help)$/i.test(id)) candidates.push(path.join(root, id, ...tail));
    }
  }
  const found = [];
  for (const dir of unique(path, candidates)) {
    if (await directory(fs, dir)) found.push(dir);
  }
  return found;
}
module.exports = { localPath, clean, key, unique, isExport, resolveInput, directory, discover };
