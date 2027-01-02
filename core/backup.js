const fs = require('fs');
const path = require('path');
const {validCalendarDay} = require('./util');

const DEFAULT_BACKUP_CFG = { enabled: true, keep: 14, everyHours: 6, mirror: true, extraDir: '' };
const SUBDIRS = ['日记', '归档', '形象', '图片'];
const { randomUUID } = require('crypto');
const IMPORT_NAME = /^\d{4}-\d{2}-\d{2}_[0-9a-f-]{36}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEMP_NAME = /^\.(?:snapshot|writing)-[a-zA-Z0-9]{6}$/;
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;
const cfgOf = store => Object.assign({}, DEFAULT_BACKUP_CFG, store?.settings?.backup);
const backupRoot = store => path.join(store.dir, '备份');
function mirrorRoot(store) {
  const cfg = cfgOf(store);
  return cfg.mirror === false ? '' : String(cfg.extraDir || '').trim();
}
function listIn(root, pattern = DATE) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && pattern.test(e.name) && (pattern!==DATE || validCalendarDay(e.name))).map(e => e.name).sort();
  } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
}
function listBackups(store) {
  const root=backupRoot(store);
  return listIn(root).filter(name=>ownsBackup(path.join(root,name)));
}
function statOrNull(file) {
  try { return fs.lstatSync(file); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
function sameContents(src, previous, size) {
  const chunkSize = Math.min(size, 64 * 1024);
  const left = Buffer.allocUnsafe(chunkSize), right = Buffer.allocUnsafe(chunkSize);
  const source = fs.openSync(src, 'r');
  try {
    const backup = fs.openSync(previous, 'r');
    try {
      for (let offset = 0; offset < size; offset += chunkSize) {
        const count = Math.min(chunkSize, size - offset);
        if (fs.readSync(source, left, 0, count, offset) !== count ||
            fs.readSync(backup, right, 0, count, offset) !== count ||
            left.compare(right, 0, count, 0, count) !== 0) return false;
      }
      return true;
    } finally { fs.closeSync(backup); }
  } finally { fs.closeSync(source); }
}
function copyChecked(src, dst, previous, reuse) {
  const before = fs.lstatSync(src);
  if (!before.isFile()) throw new Error('无法备份普通文件以外的项目：' + src);
  const last = reuse && previous && statOrNull(previous);
  let linked = false;
  if (last && last.isFile() && last.size === before.size && Math.abs(last.mtimeMs - before.mtimeMs) < 1
      && sameContents(src, previous, before.size)) {
    try { fs.linkSync(previous, dst); linked = true; } catch { /* 文件系统不支持硬链接时复制 */ }
  }
  // 跨天快照尝试写时复制。支持的卷共享数据块，修改某一天的备份仍不会影响其他日期。
  // 不支持写时复制或跨卷时，Node 会退回普通复制。
  if (!linked) fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  const after = fs.statSync(src);
  if (fs.statSync(dst).size !== before.size || before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
    throw new Error('文件在备份时发生变化：' + src);
  }
  if (!linked) fs.utimesSync(dst, before.atime, before.mtime);
}
function copyTree(src, dst, previous) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.endsWith('.tmp')) continue;
    const from = path.join(src, entry.name), to = path.join(dst, entry.name);
    const old = previous && path.join(previous, entry.name);
    if (entry.isDirectory()) copyTree(from, to, old);
    else copyChecked(from, to, old, true);
  }
}
// 主进程把本轮 JSON 定格在同一时刻。之后大量图片与镜像复制可在后台执行。
function captureRootFiles(dir, dst) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.name === '.running' || entry.name.endsWith('.tmp')) continue;
    copyChecked(path.join(dir, entry.name), path.join(dst, entry.name), null, false);
  }
}
function ownsBackup(dir) {
  if (!statOrNull(dir)?.isDirectory()) return false;
  const marker = path.join(dir, '.ai-child-backup');
  const mark = statOrNull(marker);
  if (mark) return mark.isFile() && mark.size === 1 && fs.readFileSync(marker, 'utf8') === '1';
  // 兼容旧版未写标记的快照，需能辨认其 AI 孩子设置。
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    return Array.isArray(settings.providers) && typeof settings.active === 'string' && !!settings.backup;
  } catch { return false; }
}
function ownsTemporaryBackup(dir) {
  const marker = path.join(dir, '.ai-child-work.tmp');
  const stat = statOrNull(marker);
  return stat?.isFile() && stat.size === 1 && fs.readFileSync(marker,'utf8') === '1';
}
function recoverBackups(root, shared, log) {
  const safeRoot = fs.realpathSync(root);
  for (const entry of fs.readdirSync(safeRoot, { withFileTypes:true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(safeRoot, entry.name);
    try {
      if (fs.realpathSync(dir) !== dir) continue;
      const name = entry.name.slice('.previous-'.length);
      if (entry.name.startsWith('.previous-') && (DATE.test(name) || IMPORT_NAME.test(name)) && ownsBackup(dir)) {
        const dest = path.join(safeRoot, name);
        if (!statOrNull(dest)) fs.renameSync(dir, dest);
        else if (ownsBackup(dest)) fs.rmSync(dir, { recursive:true });
      } else if (!shared && TEMP_NAME.test(entry.name) && Date.now() - fs.lstatSync(dir).mtimeMs >= STALE_TEMP_MS && ownsTemporaryBackup(dir)) {
        fs.rmSync(dir, { recursive:true });
      }
    } catch (err) { log('[备份] 暂时无法清理 ' + entry.name + '：' + err.message); }
  }
}

function publish(root, date, keep, fill, log, shared = false) {
  fs.mkdirSync(root, { recursive: true });
  recoverBackups(root, shared, log);
  const dest = path.join(root, date), prior = path.join(root, '.previous-' + date);
  if (statOrNull(prior) || (statOrNull(dest) && !ownsBackup(dest))) {
    throw new Error('备份位置已有同名目录，已保留原目录');
  }
  const stage = fs.mkdtempSync(path.join(root, '.writing-'));
  try {
    const marker = path.join(stage, '.ai-child-work.tmp');
    fs.writeFileSync(marker,'1',{flag:'wx'});
    fill(stage, dest);
    fs.unlinkSync(marker);
    fs.writeFileSync(path.join(stage, '.ai-child-backup'), '1');
    if (statOrNull(dest)) fs.renameSync(dest, prior);
    let published = false;
    try {
      fs.renameSync(stage, dest);
      published = true;
      if (!ownsBackup(dest) || fs.readFileSync(path.join(dest, '.ai-child-backup'), 'utf8') !== '1') {
        throw new Error('备份未能通过完整性检查');
      }
    } catch (err) {
      if (published && statOrNull(dest)) fs.renameSync(dest, stage);
      if (statOrNull(prior)) fs.renameSync(prior, dest);
      throw err;
    }
  } finally {
    try { fs.rmSync(stage, { recursive:true, force:true }); }
    catch (err) { log('[备份] 暂时无法清理写入目录：' + err.message); }
  }
  try {
    if (statOrNull(prior)) fs.rmSync(prior, { recursive: true });
    const names = listIn(root, IMPORT_NAME.test(date) ? IMPORT_NAME : DATE)
      .filter(name => ownsBackup(path.join(root, name)));
    const days = [...new Set(names.map(name => name.slice(0, 10)))];
    const current = date.slice(0, 10);
    const keepDays = new Set([current]);
    const limit = Math.max(1, Number(keep) || 14);
    for (let i = days.length - 1; i >= 0 && keepDays.size < limit; i--) keepDays.add(days[i]);
    for (const old of names.filter(name => !keepDays.has(name.slice(0, 10)))) {
      fs.rmSync(path.join(root, old), { recursive: true });
    }
  } catch (err) {
    log('[备份] 新备份已完成，暂时无法清理旧备份：' + err.message);
  }
  return dest;
}
function runBackup(store, date, log = console.log, opts = {}) {
  const cfg = cfgOf(store);
  if (!cfg.enabled && !opts.beforeImport) return { ok: false, reason: '备份已关闭' };
  if (!validCalendarDay(date)) return { ok: false, reason: '备份日期无效' };
  try {
    const root = opts.beforeImport ? path.join(backupRoot(store), '导入前') : backupRoot(store);
    const name = opts.beforeImport ? date + '_' + randomUUID() : date;
    if (!opts.beforeImport && !opts.overwrite && listBackups(store).includes(date)) return { ok: false, reason: '今天已经备份过' };
    const dest = publish(root, name, cfg.keep, (stage, previous) => {
      captureRootFiles(opts.rootSnapshot || store.dir, stage);
      for (const sub of SUBDIRS) {
        const from = path.join(store.dir, sub);
        const stat = statOrNull(from);
        if (!stat) continue;
        if (!stat.isDirectory()) throw new Error('备份目录不可读：' + sub);
        copyTree(from, path.join(stage, sub), path.join(previous, sub));
      }
    }, log);
    let mirrored = '';
    const mirror = mirrorRoot(store);
    if (mirror) {
      try {
        fs.mkdirSync(mirror, { recursive: true });
        const rel = path.relative(fs.realpathSync(store.dir), fs.realpathSync(mirror));
        if (!rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) throw new Error('镜像目录与数据目录重叠');
        // 顶层 JSON 必须来自刚完成的本地备份。
        const mirrorDir = opts.beforeImport ? path.join(mirror, '导入前') : mirror;
        mirrored = publish(mirrorDir, name, cfg.keep, (stage, previous) => {
          captureRootFiles(dest, stage);
          for (const sub of SUBDIRS) {
            const from = path.join(dest, sub);
            if (statOrNull(from)) copyTree(from, path.join(stage, sub), path.join(previous, sub));
          }
        }, log, true);
      } catch (err) { log('[备份] 本机备份已完成，镜像失败：' + err.message); }
    }
    log('[备份] 已备份到 ' + dest + (mirrored ? '，另存：' + mirrored : ''));
    return { ok: true, dest, mirrored };
  } catch (err) {
    log('[备份] 失败：' + err.message);
    return { ok: false, reason: err.message };
  }
}
// 启动和定时备份共用一次失败计数。短暂故障最多补两次，持续故障恢复正常间隔。
function backupSchedule(store,run,notify,log=console.log) {
  let running=false,last=null,failures=0,warnedMirror='';
  return async function tick(now=Date.now()) {
    const cfg=cfgOf(store);
    if(running || store.locked || !cfg.enabled) return;
    const hours=Math.max(1,Math.min(24,Number(cfg.everyHours)||6));
    const minutes=failures===1?5:failures===2?15:hours*60;
    if(last!==null && now<last) last=now;
    if(last!==null && now-last<minutes*60000) return;
    const mirror=mirrorRoot(store);
    running=true;
    try {
      let result;
      try { result=await run(); }
      catch(err) { result={ok:false,reason:err.message}; }
      if(store.locked || !cfgOf(store).enabled) return;
      last=now;
      if(!result.ok) {
        log('[备份] '+result.reason);
        if(++failures===1) notify('本机自动备份失败，请检查磁盘空间和写入权限。5 分钟后会自动重试。');
        return;
      }
      failures=0;
      const current=mirrorRoot(store);
      if(mirror!==current) {
        // 旧任务没有写入刚启用的另存位置，下次定时检查再补一份。
        if(current) last=null;
        warnedMirror='';
        return;
      }
      if(!mirror || result.mirrored) { warnedMirror=''; return; }
      if(warnedMirror!==mirror) notify('本机备份已完成，第二份备份失败，请检查另存目录。');
      warnedMirror=mirror;
    } finally { running=false; }
  };
}

module.exports = { DEFAULT_BACKUP_CFG, cfgOf, backupRoot, mirrorRoot, listBackups, runBackup, captureRootFiles, backupSchedule };
