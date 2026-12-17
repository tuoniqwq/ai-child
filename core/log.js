// log.js - 日志落文件：打包版看不到控制台，出问题要能回看
// 只记程序自己写的话（不会记钥匙，也不做网络抓包）；按日写入，日文件与轮转文件合计保留最近 14 份
const fs = require('fs');
const path = require('path');
const { localDateKey } = require('./util');

const MAX_LOG_FILES = 14;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LOG_NAME = /^\d{4}-\d{2}-\d{2}(?:-\d{2}(?:-\d+)?)?\.log$/;
let logDir = null;
let curDay = '';
let currentFile = '';
let lastSizeCheck = 0; // 大小检查节流（毫秒时间戳）

function prune(dir) {
  try {
    // 轮转出来的 日期-HH.log 也算在内，否则它们永远删不掉（实测：日文件清到 14 个，轮转文件原样留着）
    const names = fs.readdirSync(dir).filter(n => LOG_NAME.test(n));
    const oldFiles = names.filter(n => n !== path.basename(currentFile))
      .sort((a,b) => a.slice(0,-4).localeCompare(b.slice(0,-4), undefined, { numeric:true }));
    for (const old of oldFiles.slice(0, Math.max(0, names.length - MAX_LOG_FILES))) {
      try { fs.unlinkSync(path.join(dir, old)); } catch (e) { /* 删不掉就算了 */ }
    }
  } catch (e) { /* 目录读不了就不裁 */ }
}

function install(dirPath) {
  logDir = path.join(dirPath, '日志');
  curDay = ''; // 换目录/重新安装后，第一次写就要做一次保留清理
  currentFile = '';
  lastSizeCheck = 0;
  try { fs.mkdirSync(logDir, { recursive: true }); } catch (e) { logDir = null; }
  return !!logDir;
}

function write(text) {
  if (!logDir) return;
  const now = new Date();
  const day = localDateKey(now);
  // 直接用 appendFileSync：日志量很小（启动十几行 + 每次对话一两行），
  // 换成同步追加后就不存在"跨天切流、末行还没落盘"的问题
  try {
    const newDay = curDay !== day;
    if (newDay) {
      curDay = day;
      currentFile = path.join(logDir, day + '.log');
    }
    const previous = currentFile;
    if (newDay || now.getTime() - lastSizeCheck >= 60000) {
      lastSizeCheck = now.getTime();
      if (isFull(currentFile)) {
        const prefix = path.join(logDir, day + '-' + String(now.getHours()).padStart(2, '0'));
        let seq = 0;
        do {
          currentFile = prefix + (seq ? '-' + seq : '') + '.log';
          seq++;
        } while (isFull(currentFile));
      }
    }
    fs.appendFileSync(currentFile, `[${now.toTimeString().slice(0, 8)}] ${text}\n`);
    if (newDay || previous !== currentFile) prune(logDir);
  } catch (e) { /* 写不进去不影响主流程 */ }
}

function isFull(file) {
  try { return fs.statSync(file).size >= MAX_LOG_BYTES; }
  catch { return false; }
}

// 把 console.log 接到文件上（保留原来的控制台输出，方便开发时看）
function wrapConsole() {
  const orig = console.log;
  console.log = function (...args) {
    write(args.map(a => (typeof a === 'string' ? a : String(a))).join(' '));
    return orig.apply(console, args);
  };
  const origErr = console.error;
  console.error = function (...args) {
    write('[错误] ' + args.map(a => (typeof a === 'string' ? a : String(a))).join(' '));
    return origErr.apply(console, args);
  };
}

function close() { /* 同步追加，无需收尾 */ }

// 兼容旧调用方的 KEEP_DAYS 名称，实际限制的是日志文件数。
module.exports = { install, write, wrapConsole, close, KEEP_DAYS: MAX_LOG_FILES };
