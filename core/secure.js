// secure.js - API Key 加密与脱敏
// 在 Electron 主进程内用 safeStorage（Windows DPAPI）；在纯 Node（跑测试）下自动降级为原样存储
let safeStorage = null;
try {
  const electron = require('electron');
  if (electron && electron.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === 'function') {
    safeStorage = electron.safeStorage;
  }
} catch (e) {
  safeStorage = null;
}

const PREFIX = 'enc:';
const UNCHANGED = '__UNCHANGED__';

// 明文保存警告：后台日志＋界面灰字各提示一次（打包版看不到控制台，所以在聊天窗里也提醒）
// 提示一次就够：以前用模块级变量，重启后归零，于是每次启动都弹一遍。
// 现在把 store 绑进来（main 启动时调一次），标记落进 settings.json，跨启动有效。
let _warnedPlaintext = false;
let storeRef = null;
function bindStore(store) { storeRef = store || null; }

function warnPlaintext(detail) {
  const msg = '系统加密不可用，这把钥匙将以明文保存在 settings.json 里' + (detail ? '：' + detail : '');
  try {
    if (storeRef && storeRef.settings) {
      if (storeRef.settings.warnedPlaintext === true) { _warnedPlaintext = true; return; } // 以前提示过
      storeRef.settings.warnedPlaintext = true;
      if (!storeRef.stagingSettings) storeRef.saveSettings();
    }
  } catch (e) { /* 存不下就只按内存标记，下次启动再提示一次 */ }
  if (_warnedPlaintext) return;
  _warnedPlaintext = true;
  // 日志也只在"确实要提示"时写一次：以前放到最前面，等于每次保存钥匙都多一条同样的日志
  console.log('[安全] ' + msg);
  try {
    const { BrowserWindow } = require('electron');
    for (const w of BrowserWindow.getAllWindows()) {
      // 走专门的系统提示通道：以前借用"它主动说话"的 child-proactive，靠 ⚠ 前缀区分
      if (!w.isDestroyed()) w.webContents.send('child-note', msg);
    }
  } catch (e) { /* 纯 Node 测试环境没有窗口，日志已提示 */ }
}

function available() {
  try {
    return !!(safeStorage && safeStorage.isEncryptionAvailable());
  } catch (e) {
    return false;
  }
}

function encrypt(text) {
  if (!text) return '';
  if (available()) {
    try {
      return PREFIX + safeStorage.encryptString(text).toString('base64');
    } catch (e) {
      warnPlaintext(e.message);
      return text;
    }
  }
  warnPlaintext();
  return text;
}

function decrypt(text) {
  if (!text) return '';
  if (text.startsWith(PREFIX)) {
    if (!available()) return ''; // 密文但当前解不开（换机器/换用户），视为无 key
    try {
      return safeStorage.decryptString(Buffer.from(text.slice(PREFIX.length), 'base64'));
    } catch (e) {
      return '';
    }
  }
  return text; // 兼容早期明文 key
}

// 给界面看的脱敏形式（只露头尾各 2 位）
function mask(text) {
  if (!text) return '';
  if (text.length <= 6) return '已保存';
  return `已保存（${text.slice(0, 2)}…${text.slice(-2)}）`;
}

module.exports = { encrypt, decrypt, mask, available, bindStore, UNCHANGED };
