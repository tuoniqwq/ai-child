// main.js - Electron 主进程：托盘常驻、窗口管理、流式消息路由
const {
  app, BrowserWindow, Tray, Menu, utilityProcess, ipcMain, nativeImage, shell, dialog, globalShortcut,
  screen
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const innerLife = require('./core/inner-life');
const fileContext = require('./core/file-context');
const { artworkIndex } = require('./core/artwork-index');
const { pathToFileURL } = require('url');
const { MemoryStore, contextTokensOf } = require('./core/memory');
const { Brain } = require('./core/brain');
const { taskAvailable } = require('./core/provider-routing');
const { createReflectLoop } = require('./core/reflect');
const { startProactive, inQuietHours } = require('./core/proactive');
const { decrypt, UNCHANGED } = require('./core/secure');
const { PRESETS, isAllowedExternal } = require('./core/providers');
const { startDiaryLoop, localDateKey, writeDiary, fillArchivedDiaryGaps } = require('./core/diary');
const { inspectFile, readAttachment, resetFileWalk, nextFileCue, setProtectedDir } = require('./core/fileaccess');
const { parseDueDate } = require('./core/util');
const { captureRootFiles, mirrorRoot, cfgOf: backupCfgOf, backupSchedule } = require('./core/backup');
const { checkHealth } = require('./core/health');
const secure = require('./core/secure');
const { storedImagePath, readImageAsDataUrl, MIME_BY_EXT } = require('./core/imagefs');
const { imageDimensions, checkPixels } = require('./core/image-size');
const {
  historyMarkers, listHistoryMonths, readHistoryPage, locateHistoryMessage, releaseHistoryCache
} = require('./core/historyview');
const { releaseChatCache } = require('./core/chat-bytes');
const { writeExport } = require('./core/export-target');
const { buildTimeline, dayLabel } = require('./core/timeline');
const { chatHeader, chatImage, archiveName, archiveExportBlocks } = require('./core/archive-text');
const { Workshop } = require('./core/workshop');
const story = require('./core/story');
const comfort = require('./core/comfort');
const life = require('./core/life');
const keepsakes = require('./core/keepsakes');
const log = require('./core/log');
const { listItems: listReminderItems, startReminderLoop } = require('./core/reminders');
const {
  EXPRESSIONS, PET_SIZES, ANIMATED_EXTS, petHeight, petSizeLabel, findUserImage, patPlan, patLine,
  expressionForMood, expressionForText, expressionFromToken
} = require('./core/avatar');
const { createRecipients } = require('./core/recipients');
const { createSettings, reusableProviderKey } = require('./core/settings');
const { createChatQueue } = require('./core/chat-queue');
const { createChatInput } = require('./ipc/chat-input');
const { createChatRequest } = require('./ipc/chat-request');
const { createChat } = require('./ipc/chat');
const { createWeb } = require('./ipc/web');
const { createDrawing } = require('./ipc/drawing');

let artworks, chatQueue;
let win = null;
let tray = null;
let store, brain, workshop;
let proactiveLoop = null; // startProactive 返回的句柄：托盘/脚本可以立刻触发一次评估
let pendingProactive = []; // 窗口关着时它说的话，攒着等下次打开
let reminderLoop = null;
const shownReminderBalloons = new WeakSet();

const gotLock = app.requestSingleInstanceLock();
app.isQuitting = false; // 自定义标记：区分"关窗只是藏起来"与"真的要退出"（close 处理里用它判断）
if (!gotLock) {
  app.quit();
} else {
  // Electron 要求在 ready 之前决定硬件加速，不提前初始化记忆库。
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dataDir(),'settings.json'),'utf8'));
    if (settings.hardwareAcceleration === false) app.disableHardwareAcceleration();
  } catch { /* 配置不可读时沿用默认值，由记忆库处理文件恢复。 */ }
  app.on('second-instance', () => showWindow());
}

// 记忆文件夹：程序旁边有 data 文件夹就用它（程序和记忆放一起，整个文件夹可以随意搬动、备份）
// 没有才退回用户目录下的 .ai-child
function dataDir() {
  const portable = path.join(path.dirname(app.getPath('exe')), 'data');
  if (fs.existsSync(portable)) return portable;
  return path.join(app.getPath('home'), '.ai-child');
}

function chatReady() {
  return taskAvailable(store,'chat',brain);
}

function hasUsable() {
  return brain.hasUsable(); // 有没有任何一家能用的服务商
}

function showWindow() {
  if (!store || app.isQuitting) return;
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // 窗口关着期间它说的话，打开时补送进聊天窗
  if (win.webContents.isLoadingMainFrame()) return;
  for (const msg of pendingProactive) win.webContents.send('child-proactive', msg);
  pendingProactive = [];
}

let petWin = null;
let petDrag = null;
let petSaveTimer = null;
let petNoteTimer = null;
let pendingPaperFocus = null;

const PET_SNOOZE_MS = 30 * 60000;

function visiblePetNote(now = Date.now()) {
  const note = store?.emotion.petNote;
  return note && note.id && typeof note.text === 'string' && !(Number(note.until) > now) &&
    !inQuietHours(store.settings.quiet, new Date(now)) ? { id:note.id, text:note.text, time:note.time } : null;
}

function syncPetNote() {
  clearTimeout(petNoteTimer);
  petNoteTimer = null;
  if (!petWin || petWin.isDestroyed()) return;
  const visible = visiblePetNote();
  if (!petWin.webContents.isLoadingMainFrame()) petWin.webContents.send('child-pet-note', visible);
  const note = store.emotion.petNote;
  if (!visible && note?.id) {
    const delay = Number(note.until) - Date.now();
    petNoteTimer = setTimeout(syncPetNote, delay > 0 ? Math.min(delay, PET_SNOOZE_MS) : 60000);
  }
}

function rememberPetNote(item) {
  try {
    const note = { id:item.archiveId, text:String(item.content || '').trim().slice(0,100), time:item.time, until:0 };
    if (Number(store.emotion.petNote?.until) > 0) store.emotion.petNoteNext = note;
    else store.emotion.petNote = note;
    syncPetNote();
    // 本轮主动消息收尾时会将 emotion 连同新纸条一起保存。
  } catch (err) { console.log('[纸条] 桌面更新失败：' + err.message); }
}

// 把窗口夹回它所在那块屏幕的可视区（多屏时按窗口位置找屏）
// 建窗、换尺寸、旧配置纠正三处都要用，抽出来免得三份口径各写一遍
function clampToWorkArea(x, y, w, h) {
  const area = screen.getDisplayNearestPoint({ x, y }).workArea;
  return {
    x: Math.min(Math.max(x, area.x), area.x + area.width - w),
    y: Math.min(Math.max(y, area.y), area.y + area.height - h)
  };
}

// 改尺寸时保持左上角不变，并把窗口夹回屏幕内（原来可能出现 y = -27 被切掉一截）
function resizePetWindow(size, persist = true) {
  if (!petWin || petWin.isDestroyed()) return;
  const w = Math.round(size);
  const h = petHeight(w);
  const b = persist ? petWin.getBounds() : store.settings.pet;
  const p = clampToWorkArea(b.x, b.y, w, h);
  if (persist) {
    const previous = store.settings.pet;
    store.settings.pet = { ...previous, size:w, x:p.x, y:p.y };
    try { store.saveSettings(); }
    catch (err) { store.settings.pet = previous; throw err; }
  }
  petWin.setBounds({ x: p.x, y: p.y, width: w, height: h });
}

// 桌面小人：透明无边框、置顶、不占任务栏
function createPetWindow() {
  if (petWin && !petWin.isDestroyed()) { petWin.show(); petWin.focus(); return; }
  const cfg = Object.assign({ size: 160 }, store.settings.pet || {});
  petWin = new BrowserWindow({
    width: cfg.size,
    height: petHeight(cfg.size),
    x: Number.isFinite(cfg.x) ? cfg.x : undefined,
    y: Number.isFinite(cfg.y) ? cfg.y : undefined,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  petWin.setAlwaysOnTop(true, 'screen-saver');
  // 旧配置里可能存着屏幕外的坐标（之前出现过 y = -27 被切掉一截），启动时夹回可视区
  if (Number.isFinite(cfg.x) && Number.isFinite(cfg.y)) {
    const w = Math.round(cfg.size);
    const h = petHeight(w);
    const p = clampToWorkArea(cfg.x, cfg.y, w, h);
    petWin.setBounds({ x: p.x, y: p.y, width: w, height: h });
  }
  restrictWindow(petWin);
  petWin.loadFile(path.join(__dirname, 'renderer', 'pet.html'));
  petWin.webContents.on('did-finish-load', syncPetNote);
  petWin.on('closed', () => { petWin = null; });
}

function closePet(persist = true) {
  if (persist && store.settings.pet.enabled) {
    const previous = store.settings.pet;
    store.settings.pet = { ...previous, enabled:false };
    try { store.saveSettings(); }
    catch (err) { store.settings.pet = previous; throw err; }
  }
  clearTimeout(petNoteTimer);
  if (petWin && !petWin.isDestroyed()) petWin.close();
  petWin = null;
}

let sleepingBounds;
function trimChatCaches() {
  releaseHistoryCache(store);
  releaseChatCache(store);
  store.archiveMarkers?.clear();
}

function watchHiddenWindow(window) {
  let timer;
  function cancel() { clearTimeout(timer); timer = null; }
  window.on('show',cancel);
  window.once('closed',cancel);
  window.on('hide', () => {
    cancel();
    if (store.settings.lowMemory) trimChatCaches();
    if (!store.settings.sleepWhenHidden) return;
    async function checkIdle() {
      const current = timer;
      const hidden = () => current === timer && win === window && !window.isDestroyed() &&
        !window.isVisible() && !window.isMinimized() && !app.isQuitting && tray && !tray.isDestroyed() &&
        store.settings.resident && store.settings.sleepWhenHidden && !store.locked;
      if (!hidden()) return;
      try {
        if (chatQueue.importing || window.webContents.isLoadingMainFrame()) return;
        // 只问是否空闲。草稿、附件和画布不离开渲染进程。
        const idle = await window.webContents.executeJavaScript('canSleepChatWindow()');
        if (idle !== true || !hidden() || chatQueue.importing || store.chatWrites || exportTask) return;
        sleepingBounds = window.getNormalBounds();
        window.destroy();
      } catch (err) { console.log('[休眠] 保留聊天窗口：' + err.message); }
      finally {
        // 窗口重新显示、已销毁或发生新一轮隐藏时，旧检查不得再挂定时器。
        if (hidden()) timer = setTimeout(checkIdle,60000);
      }
    }
    timer = setTimeout(checkIdle,5 * 60000);
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 480,
    height: 720,
    ...sleepingBounds,
    minWidth: 360,
    minHeight: 520,
    autoHideMenuBar: true,
    backgroundColor: '#1a1b26',
    icon: path.join(__dirname, 'assets', 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  restrictWindow(win);
  sleepingBounds = undefined;
  watchHiddenWindow(win);
  const checkReminders = () => reminderLoop?.checkNow();
  win.on('show', checkReminders);
  win.on('restore', checkReminders);
  win.webContents.on('did-finish-load', checkReminders);
  win.webContents.on('did-start-loading',()=>{store.listeningWindow=null;});
  const window = win;
  window.webContents.on('render-process-gone',()=>{ if (win===window) store.soundLevel=null; });
  window.on('closed', () => { if (win === window) { store.soundLevel=null; win = null; } });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.on('close', (e) => {
    // 托盘常驻模式：关窗只是藏起来，它还在后台活着
    if (store && store.settings.resident && !app.isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

// 交给界面：窗口开着就直接推，关着就攒着 + 弹托盘气泡（系统提示与它主动说话共用）
// 攒下的上限：窗口长期关着时每次冒泡一条，不封顶会一直涨，开窗时又一次性灌进界面
// 主动聊天保留历史标识和原时间；提醒与系统提示继续传文字。
const PENDING_MAX = 50;
function pushTextOrQueue(text, title) {
  // text 可能是字符串（提醒/系统提示）或消息对象（archiveId 等），
  // 不能直接读 text.role：字符串读出来是 undefined，以前那句判断恒为真，
  // 导致窗口最小化时直接 return，托盘气泡永远不弹，用户就"看不到它主动说的话"。
  const shown = !!(win && !win.isDestroyed() && !win.webContents.isLoadingMainFrame() && (win.isVisible() || win.isMinimized()));
  if (shown) {
    win.webContents.send('child-proactive', text);
    // 窗口就在眼前（可见、没最小化、还有焦点）：界面上已经显示了，不用再弹系统气泡
    if (win.isVisible() && !win.isMinimized() && win.isFocused()) return;
  } else {
    pendingProactive.push(text);
    if (pendingProactive.length > PENDING_MAX) {
      const dropped = pendingProactive.length - PENDING_MAX;
      pendingProactive.splice(0, dropped);
      console.log('[离线消息] 攒得太多，挤掉了最旧的 ' + dropped + ' 条（上限 ' + PENDING_MAX + '）');
    }
  }
  if (tray) {
    const body = typeof text === 'string' ? text : String((text && text.content) || '');
    try {
      tray.displayBalloon({ title: title || 'AI 孩子', content: body.replace(/^⚠ /, '').slice(0, 120) });
    } catch (e) { /* 气泡失败不影响主流程 */ }
  }
}

function windowOpen() {
  return !!(win && !win.isDestroyed() && win.isVisible());
}

function deliverReminder(r) {
  if (windowOpen() && !win.isMinimized()) {
    if (!win.webContents.isLoadingMainFrame()) win.webContents.send('child-reminder', { id:r.id, text:r.text, dueAt:r.dueAt });
  }
  if (tray && (!windowOpen() || win.isMinimized() || !win.isFocused()) && !shownReminderBalloons.has(r)) {
    try {
      tray.displayBalloon({ title:'AI 孩子', content:('该提醒你了：' + r.text).slice(0,120) });
      shownReminderBalloons.add(r);
    } catch { /* 聊天窗打开时仍会补发提醒卡片。 */ }
  }
  return false; // 只有聊天窗确认显示后才记为已提醒。
}

// 系统提示（不是它说的话）：带 ⚠ 前缀，界面上显示为灰色系统条
function notifyNote(text) { pushTextOrQueue('⚠ ' + text, 'AI 孩子'); }

// 让模型只回一个词，方便解析
const EXPR_PROMPT = '读下面这句话，判断说话者的情绪。只回一个英文单词（不要标点、不要解释）：happy / sad / shy / surprised / sleepy / curious / thinking / proud / angry / worried / love / neutral\n\n句子：';

let exprSeq = 0; // 连发多条时，丢弃过期的判断结果
let lastExpression = null;

function emitExpression(key, duration=8000) {
  if (!key) return;
  const payload = { expression: key, until: Date.now() + duration };
  lastExpression = payload;
  for (const w of [win, petWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('child-expression', payload);
  }
}

// API 模式：一次很短的非流式请求（不占用聊天流，避免干扰回复）
async function apiExpression(text,{expressionTask:task='chat',providerId,canContinue}={}) {
  // 已生成的文字只交回原服务商。设置变化时沿用本地表情。
  const { reply } = await brain.chat([{ role: 'user', content: EXPR_PROMPT + String(text).slice(0, 300) }],null,
    {task,providerId,onlyPreferred:!!providerId,canContinue});
  return expressionFromToken(reply);
}

// 普通聊天在同一回复中带表情。缺标记时先看本地关键词，都没有才单独判断。
function broadcastExpression(text, context) {
  const mode = (store.settings.avatar && store.settings.avatar.expressionMode) === 'api' ? 'api' : 'keyword';
  const seq = ++exprSeq;
  if(mode==='api' && context?.expression){
    emitExpression(context.expression);
    return;
  }
  const quick = expressionForText(text);
  if (quick) emitExpression(quick);
  // 表情沿用原任务的服务商名单。含文件或图片的对话只在本地判断表情。
  if (quick || context?.hasAttachment || context?.decoded || context?.artwork || mode !== 'api') return;
  if (context?.canContinue && !context.canContinue()) return;
  apiExpression(text,context).then((key) => {
    if (seq !== exprSeq) return; // 期间又来了更新的回复，旧结果作废
    if (key && key !== quick) emitExpression(key);
  }).catch((e) => console.log('[表情] 模型判断失败，沿用关键词结果：' + e.message));
}

// 对话框：有主窗口就带上（模态更规矩），没有就单独弹——两个函数只差调哪个 dialog 方法
function showDialog(fn, opts) {
  const parent = win && !win.isDestroyed() ? win : null;
  return parent ? fn(parent, opts) : fn(opts);
}
function showOpen(opts) { return showDialog(dialog.showOpenDialog.bind(dialog), opts); }
function showSave(opts) { return showDialog(dialog.showSaveDialog.bind(dialog), opts); }
// 提示/确认框：以前每处都手写一遍"有主窗口就带上"，现在同一条路
function askBox(opts) { return showDialog(dialog.showMessageBox.bind(dialog), opts); }

// 导出：聊天记录 / 日记
async function writeChatExport(out) {
  const recent = store.history.messages.filter(Boolean).map(m => ({...m}));
  const seen = await historyMarkers(store,recent);
  await out.writeFile(`# 聊天记录（导出 ${new Date().toLocaleString('zh-CN')}）\n`);
  const archiveDir = path.join(await fs.promises.realpath(store.dir), '归档');
  const files = await fs.promises.readdir(archiveDir).catch(err => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  for (const name of files.filter(name => archiveName('归档/' + name)).sort()) {
    const file = path.join(archiveDir, name);
    if (!(await fs.promises.lstat(file)).isFile() || await fs.promises.realpath(file) !== file) throw new Error('归档路径无效');
    let wrote = false;
    let pending = '';
    for await (const text of archiveExportBlocks(fs.createReadStream(file, { encoding:'utf8' }), seen)) {
      if (!text) continue;
      pending += (wrote ? '' : '\n') + text;
      wrote = true;
      if (pending.length >= 64 * 1024) { await out.writeFile(pending); pending = ''; }
    }
    if (wrote) await out.writeFile(pending + '\n');
    else if (!(await fs.promises.stat(file)).size) await out.writeFile('\n\n');
  }
  for (const m of recent) {
    const when = m.time ? new Date(m.time).toLocaleString('zh-CN') : '';
    await out.writeFile(`\n${chatHeader(when,m.role)}\n${m.content ?? ''}\n${chatImage(m.image,m.drawingSubject)}`);
  }
}

function buildDiaryExport() {
  const entries = [...store.diary.entries].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const lines = [`# 日记（共 ${entries.length} 篇，导出 ${new Date().toLocaleString('zh-CN')}）`, ''];
  for (const e of entries) {
    lines.push(`## ${e.date}　${e.title}`, '', e.content, '', e.mood ? `心情：${e.mood}` : '', '');
  }
  return lines.join('\n');
}

function createTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  tray = new Tray(icon);
  tray.setToolTip('AI 孩子');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开', click: () => showWindow() },
    {
      label: '写今天的日记',
      click: async () => {
        if (!hasUsable()) { notifyNote('还没有可用的服务商，写不了日记'); return; }
        try {
          const r = await writeDiary(store, brain, new Date(), console.log, { force: true });
          notifyNote(r.ok ? '日记写好了：' + r.entry.title : r.reason);
        } catch (e) { notifyNote('日记没写成：' + e.message); }
      }
    },
    {
      label: '桌面小人',
      type: 'checkbox',
      checked: !!(store.settings.pet && store.settings.pet.enabled),
      click: (item) => {
        store.settings.pet = Object.assign({}, store.settings.pet, { enabled: !!item.checked });
        store.saveSettings();
        if (item.checked) createPetWindow(); else closePet();
      }
    },
    {
      label: '现在备份一份',
      click: async () => {
        const r = await backgroundBackup();
        notifyNote(r.ok ? '已备份到 ' + r.dest + (mirrorMissing(r) ? '。第二份备份失败，请检查另存目录。' : '') : '备份失败：' + (r.reason || '未知原因'));
      }
    },
    { label: '打开数据文件夹', click: () => { try { shell.openPath(store.dir); } catch (e) { /* 打不开就算了 */ } } },
    { type: 'separator' },
    menuQuit()
  ]));
  tray.on('click', () => {
    if (win && !win.isDestroyed() && win.isVisible()) win.hide(); else showWindow();
  });
}

function destroyTray() {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}

function backgroundFileJob(script, label, payload) {
  return new Promise((resolve,reject) => {
    const child = utilityProcess.fork(path.join(__dirname,'core',script),[],{serviceName:'AI 孩子'+label});
    let result;
    child.once('spawn', () => child.postMessage(payload));
    child.once('message', data => { result = data; child.kill(); });
    child.once('exit', code => result ? resolve(result) : reject(new Error(label+'进程退出：'+code)));
  });
}

let backupTask = null;
function backgroundBackup() {
  if (backupTask) return backupTask;
  if (store.locked) return Promise.resolve({ ok: false, reason: '记忆正在导入' });
  const backup = backupCfgOf(store);
  if (!backup.enabled) return Promise.resolve({ ok: false, reason: '备份已关闭' });
  const root = path.join(store.dir, '备份');
  let snapshot;
  try {
    fs.mkdirSync(root, { recursive: true });
    snapshot = fs.mkdtempSync(path.join(root, '.snapshot-'));
    fs.writeFileSync(path.join(snapshot,'.ai-child-work.tmp'),'1',{flag:'wx'});
    captureRootFiles(store.dir, snapshot);
  } catch (err) {
    if (snapshot) fs.rmSync(snapshot, { recursive: true, force: true });
    return Promise.resolve({ ok: false, reason: err.message });
  }
  const date = localDateKey(new Date());
  backupTask = backgroundFileJob('backup-job.js','备份',{dir:store.dir,backup,date,rootSnapshot:snapshot}).then(data => {
    for (const note of data.notes) console.log(note);
    return data.result;
  }).catch(err => ({ ok: false, reason: err.message })).finally(() => {
    backupTask = null;
    try { fs.rmSync(snapshot, { recursive: true, force: true }); }
    catch (err) { console.log('[备份] 快照临时目录未清理：' + err.message); }
  });
  return backupTask;
}
function mirrorMissing(result) {
  return result.ok && !result.mirrored && !!mirrorRoot(store);
}
function startBackupLoop(store) {
  const tick=backupSchedule(store,backgroundBackup,notifyNote);
  const check=()=>tick().catch(e=>console.log('[备份] 定时检查出错：'+e.message));
  // 首屏显示后再准备快照。每分钟重新检查一次，改间隔或开关无需重启。
  const startup=setTimeout(check,3000);
  const timer=setInterval(check,60000);
  app.once('will-quit',()=>{clearTimeout(startup);clearInterval(timer);});
}

// ============ 形象素材（模块级：构建 + 缓存 + 签名） ============

const AVATAR_MAX_BYTES = 8 * 1024 * 1024; // 用户单张图超过 8MB 就不解码，回退内置图（防一次性吃几十 MB 内存）
const BUILTIN_AVATARS = path.join(__dirname, 'assets');
const sheetFor = expr => path.join(BUILTIN_AVATARS, expr.pixel.sheet + '.png');
let avatarCache = { sig: '', result: null };

// 选择像素形象时完全跳过用户图片。旧设置沿用自定义图优先。
function avatarPicks() {
  return EXPRESSIONS.map(expr => {
    const userFile = store.settings.avatar?.style==='pixel' ? null : findUserImage(store.dir, expr);
    return { expr, file:userFile || sheetFor(expr), fromUser:!!userFile };
  });
}

function avatarAsset(file, expr, fromUser, sheets) {
  const {cn,pixel}=expr;
  let bytes;
  if (fromUser) {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      if (!size || size > AVATAR_MAX_BYTES) throw new Error('形象文件超过大小限制或为空');
      bytes = Buffer.allocUnsafe(size);
      if (fs.readSync(fd, bytes, 0, size, 0) !== size) throw new Error('形象文件已变动');
    } finally { fs.closeSync(fd); }
    const dimensions = imageDimensions(bytes);
    if (!dimensions || dimensions.some(value => value < 1)) throw new Error('读不到形象图片的宽高');
    checkPixels(dimensions);
  }
  const ext = path.extname(file).toLowerCase();
  if (bytes && ANIMATED_EXTS.includes(ext)) {
    return { dataUrl:'data:image/gif;base64,' + bytes.toString('base64'), cn, fromUser, animated:true };
  }
  let img;
  if(fromUser) img=nativeImage.createFromBuffer(bytes);
  else {
    // 一次构建只解码两张图集。只缓存取出的表情，不长期持有整张图集。
    if(!sheets.has(file))sheets.set(file,nativeImage.createFromPath(file));
    const sheet=sheets.get(file);
    const {x,y,width,height}=pixel;
    if(sheet.isEmpty() || sheet.getSize().width<x+width || sheet.getSize().height<y+height)throw Error('像素图集尺寸不符');
    img=sheet.crop({x,y,width,height});
  }
  if (img.isEmpty()) throw new Error('形象图片解码失败');
  if (img.getSize().height > 480) img = img.resize({ height:480, quality:'best' });
  return { dataUrl:'data:image/png;base64,' + img.toPNG().toString('base64'), cn, fromUser };
}

// 缓存签名：任何一个文件变了就重建
function avatarSig(picks) {
  return [...new Set(picks.map(p=>p.file))].map(file => {
    try { const st = fs.statSync(file); return file + ':' + st.mtimeMs + ':' + st.size; } catch (e) { return file + ':missing'; }
  }).join('|');
}

// 形象素材的实际构建：找文件 → 解码 → 缩到 480 高 → base64
// 返回值里的 sig 给界面用：素材没变时界面不必再要一次这 8MB 的 dataUrl
function buildAvatarAssets() {
  const picks = avatarPicks();
  const sig = avatarSig(picks);
  if (avatarCache.sig === sig && avatarCache.result) {
    avatarCache.style=store.settings.avatar?.style;
    return avatarCache.result;
  }

  const out = {};
  const sheets=new Map();
  let fromUser = 0;
  for (const { expr, file, fromUser: fromUserFlag } of picks) {
    try {
      out[expr.key] = avatarAsset(file, expr, fromUserFlag, sheets);
      if (fromUserFlag) fromUser++;
    } catch (err) {
      if (!fromUserFlag) continue;
      console.log('[形象] ' + path.basename(file) + ' 暂用内置图：' + err.message);
      try { out[expr.key] = avatarAsset(sheetFor(expr), expr, false, sheets); }
      catch { /* 当前表情缺少可用素材。 */ }
    }
  }
  const result = { expressions: out, userCount: fromUser, sig };
  store.avatarHistory.record(out);
  avatarCache = { sig, result, style:store.settings.avatar?.style };
  return result;
}

// 复用窗口实际解码后的结果（包括自定义图片损坏时的回退）。聊天不重新读图，也不传路径或图片。
function avatarSnapshot(now, baseExpression) {
  const expression=lastExpression?.until > +now ? lastExpression.expression : baseExpression;
  const images=avatarCache.style===store.settings.avatar?.style ? avatarCache.result?.expressions : null;
  const key=images && !images[expression] ? 'idle' : expression;
  return {expression:key,fromUser:images?.[key]?.fromUser};
}

// ============ IPC ============

// 一次能读进来多少字：按这家模型的上下文算，不能固定 8000。
// 中文约 1 字 1 token，8192 上下文的模型若塞 8000 字附件，加上系统提示词与最近对话必然溢出，
// 模型只能看到被裁剩的开头——表现就是"文件太长，看不懂"。
// 留出系统提示词 + 最近对话的空间，附件最多占上下文 40%，并夹在 1200~8000 字之间。
function attachmentCharCap() {
  const ctx = contextTokensOf(store.settings);
  return Math.max(1200, Math.min(8000, Math.floor(ctx * 0.4)));
}

// 读一个文件：走 fileaccess 的统一校验（授权文件夹 / 大小 / 类型 / 二进制）
function fileReadSettings() {
  return { ...store.settings.fileAccess, denyDirs:[store.dir, String(backupCfgOf(store).extraDir || '').trim()].filter(Boolean) };
}

async function readChecked(filePath, picked = false) {
  const cfg = fileReadSettings();
  if (picked && Object.hasOwn(MIME_BY_EXT, path.extname(filePath).toLowerCase())) {
    const file = inspectFile(filePath, cfg, true);
    if (!file.ok) return file;
    return readImageAsDataUrl(file.real, { nativeImage });
  }
  const limit = picked ? attachmentCharCap() : (Number(cfg.maxKB) || 50) * 1024;
  const res = await readAttachment(filePath, cfg, { picked, limit });
  if (!res.ok) return res;
  return { ok: true, name: res.name, size: res.size, content: res.content, truncated: res.truncated };
}

function handleIPC(channel, run) {
  ipcMain.handle(channel, (event, ...args) => {
    const petChannel = ['avatar-state', 'avatar-assets', 'pat', 'pet-drag', 'pet-menu', 'pet-note-action'].includes(channel);
    const sender = event.sender;
    const isPet = petWin && !petWin.isDestroyed() && sender === petWin.webContents;
    const isChat = win && !win.isDestroyed() && sender === win.webContents;
    const expected = pathToFileURL(path.join(__dirname, 'renderer', isPet ? 'pet.html' : 'index.html')).href;
    if (!(isChat || (isPet && petChannel)) || !event.senderFrame
        || event.senderFrame !== sender.mainFrame || event.senderFrame.url !== expected) {
      throw new Error('窗口无权执行这项操作');
    }
    if (store?.locked) throw new Error('导入完成前后正在切换数据，请重新打开应用');
    return run(event, ...args);
  });
}

function restrictWindow(window) {
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function sendWindow(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel,...args);
}

function sendVisible(channel, ...args) {
  if (windowOpen()) win.webContents.send(channel,...args);
}

function petPosition(width,height) {
  if (!petWin || petWin.isDestroyed()) return null;
  const { x, y } = petWin.getBounds();
  return clampToWorkArea(x, y, width, height);
}

// 服务跟随记忆库而非窗口。隐藏、重开聊天窗都复用同一个队列、授权状态和重试任务。
function setupIPC() {
  chatQueue = createChatQueue(store, () => [backupTask, exportTask]);
  const recipients = createRecipients(store);
  const settings = createSettings(store, recipients, petPosition);
  const web = createWeb({ store, brain, askBox, notifyNote });
  const drawing = createDrawing({ store, brain, workshop, artworks, recipients, notifyNote, sendWindow });
  const input = createChatInput({
    store, brain, workshop, artworks, recipients, web, queue:chatQueue, sendVisible, nativeImage,
    attachmentCharCap, fileReadSettings, notifyNote, askBox, remindersChanged
  });
  const requests = createChatRequest({ store, brain, recipients, notifyNote, getWin:() => win });
  const chat = createChat({
    store, brain, input, requests, recipients, drawing, collectWebSections:web.collectWebSections,
    broadcastExpression, emitExpression, notifyNote, maybeReflect:createReflectLoop(store,brain)
  });
  registerChatIPC(chat.sendMessageFlow, settings.publicSettings);
  registerProviderIPC();
  registerFileIPC();
  registerDiaryIPC();
  registerAvatarIPC();
  registerPetIPC();
  web.registerWebIPC(handleIPC);
  registerImageIPC();
  registerWorkshopIPC(drawing.paintTogether);
  require('./ipc/atelier').registerAtelier({getWin:()=>win,handleIPC,store,brain,workshop,drawing,nativeImage,askBox});
  registerProactiveIPC();
  registerExtrasIPC();
  registerSettingsIPC(settings, web);
  return { web, drawing, fileRoute:recipients.fileRoute };
}

function remindersChanged(id) {
  if (win && !win.isDestroyed()) {
    // 改期和取消沿用原编号。即使待办窗口关闭，聊天里的旧卡片也要立刻失效。
    const item = id && store.reminders.items.find(r => r.id === id);
    win.webContents.send('child-todos-changed', item && {
      id:item.id, dueAt:item.dueAt, cancelled:!!item.cancelledAt
    });
  }
  reminderLoop?.checkNow();
}

function chatDelivery(sender) {
  const connected = () => sender && !sender.isDestroyed() && win && !win.isDestroyed() && sender === win.webContents;
  return {
    send(channel, payload) { if (!store.locked && connected()) sender.send(channel, payload); },
    persisted(item) { if (item && !connected()) pushTextOrQueue({ ...item, restoredTurn:true }); }
  };
}

// 聊天、取名、外链
function registerChatIPC(sendMessageFlow, publicSettings) {
  handleIPC('history-months', () => listHistoryMonths(store));
  handleIPC('history-page', (_event, month, cursor) => readHistoryPage(store, month, cursor, 50, true));
  handleIPC('paper-history-location', (_event, note) => locateHistoryMessage(store, note));
  handleIPC('get-state', (_event, consumePending) => {
    if (consumePending === 'settings') return {settings:publicSettings()};
    if (consumePending === 'health') return {health:brain.health.snapshot()};
    if (consumePending === 'comfort') return {spent:comfort.spent(store),notes:comfort.lines(store)};
    if (consumePending === 'pet') return {settings:{pet:{...store.settings.pet}}};
    const mood=innerLife.current(store);
    const pending = consumePending === false ? [] : pendingProactive;
    const paperFocus = consumePending === false ? null : pendingPaperFocus;
    if (consumePending !== false) { pendingProactive = []; pendingPaperFocus = null; }
    return {
      persona: { name: store.persona.name, traits: store.persona.traits },
      settings: publicSettings(),
      history: store.history.messages.slice(-100),
      ready: chatReady(),
      presets: PRESETS, // 常用服务商预设，供设置页的"添加服务商"下拉使用
      emotion: { intimacy: store.emotion.intimacy, mood },
      avatarExpression: expressionForMood(mood),
      pending, paperFocus
    };
  });

  handleIPC('send-message', (event, payload) => {
    const sender = event.sender;
    return chatQueue.enqueue(async () => {
      const result=await sendMessageFlow(payload,chatDelivery(sender));
      const turnId=store.history.messages.findLast(m=>m.role==='user')?.archiveId;
      return {...result,turnId};
    });
  });
  handleIPC('undo-chat',async event=>{
    const {lastTurn,undoTurn}=require('./core/undo-turn');
    if(chatQueue.busy || chatQueue.importing || store.locked)throw Error('聊天或导入还没结束，请稍后再试。');
    const turn=lastTurn(store);
    if(!turn)throw Error('没有可安全撤销的近期对话。');
    const answer=await askBox({type:'question',title:'撤销最近一轮聊天',message:'从本机聊天记录中撤销这一轮？',
      detail:'你：'+(turn.text.slice(0,90)||'（附件）')+(turn.preview?(turn.user.chatTurn?'\n回复：':'\n旧记录中紧接的一条，请核对：')+turn.preview.slice(0,90):'')+
        '\n\n文字放回输入框，附件不自动恢复。已发出的请求、已保存的提醒、画作和长期记忆会保留。',
      buttons:['撤销这一轮','取消'],defaultId:1,cancelId:1});
    if(answer.response!==0 || event.sender!==win?.webContents || event.sender.isDestroyed())return null;
    return chatQueue.enqueue(async()=>{
      if(store.chatWrites)await store.chatWrites;
      const result=undoTurn(store,turn);
      pendingProactive=pendingProactive.filter(m=>!result.ids.includes(m?.archiveId));
      return result;
    });
  });
  handleIPC('reminder-rendered', (_e, id, dueAt) => {
    if (windowOpen() && !win.isMinimized()) store.markReminderDelivered(String(id || ''),new Date(),dueAt);
  });
  // 取名
  let renameVersion=0;
  handleIPC('set-name', async (_e, name) => {
    const trimmed = String(name || '').trim().slice(0, 20);
    if (!trimmed) return { ok: false };
    store.setName(trimmed);
    const version=++renameVersion;
    let reaction = null;
    try {
      const original=store.settings,active=original.active;
      const { reply,provider } = await brain.talk(`[系统事件：养育者刚刚给你取名叫「${trimmed}」。用你自己的方式回应这件事，一两句话]`);
      if(version!==renameVersion || store.locked) return {ok:false};
      store.addMessage('assistant', reply,{independent:true});
      broadcastExpression(reply,{providerId:provider,canContinue:()=>!store.locked && store.settings===original && store.settings.active===active});
      reaction = reply;
    } catch (e) {
      console.log('[取名] 回应失败：' + e.message);
    }
    return { ok: version===renameVersion, reaction };
  });

  // 外链用系统浏览器打开（白名单）
  handleIPC('open-external', (_e, url) => {
    // 被拦下时要如实返回：以前不管拦没拦都回 ok:true，调用方会以为"已经打开了"
    if (!isAllowedExternal(url)) return { ok: false, reason: '这个地址不在允许打开的网站里（只放行 https 的官网链接）' };
    shell.openExternal(url);
    return { ok: true };
  });
}

// 服务商：拉模型列表 / 测试连通
function registerProviderIPC() {
  // 拉取模型列表：钥匙框留空时，用这家服务商已保存的钥匙
  handleIPC('list-models', async (_e, req) => {
    const r = req || {};
    const saved = r.id ? store.getProvider(String(r.id)) : null;
    const baseUrl = (typeof r.baseUrl === 'string' ? r.baseUrl.trim() : '') || saved?.baseUrl || '';
    if (!baseUrl) return { ok: false, error: '还没填接口地址（在设置里填好这家服务商的地址，或点预设自动带上）' };
    try {
      const typed = typeof r.apiKey === 'string' ? r.apiKey.trim() : '';
      const key = typed && typed !== UNCHANGED ? typed : decrypt(reusableProviderKey(saved, baseUrl));
      return { ok: true, models: await brain.listModels(baseUrl, key) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // 测试某家能不能连通（不计入对话）
  handleIPC('test-provider', async (_e, id) => {
    try { return Object.assign({ ok: true }, await brain.testConnection(String(id || ''))); }
    catch (e) { return { ok: false, error: e.message }; }
  });
}

// 读本机文件与导出
function registerFileIPC() {
  // 选一个文件给它看（选完才做权限校验，不合法直接拒）
  handleIPC('pick-file', async () => {
    const opts = { title: '选一个要给它看的文件', properties: ['openFile'] };
    const r = await showOpen(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    return readChecked(r.filePaths[0], true);
  });
  // 此通道只由隔离的 preload 在系统文件拖放事件中调用。普通按路径读取仍走目录授权。
  handleIPC('preview-dropped-file', (_e, filePath) => readChecked(String(filePath), true));

  // 按路径读（也走同一套校验；点名读取和主动阅读共用受保护目录配置）
  handleIPC('read-file', (_e, p) => readChecked(String(p || '')));

  // 选一个允许读取的文件夹（只返回路径，是否加入白名单由界面决定并随设置保存）
  handleIPC('pick-dir', async () => {
    const opts = { title: '选一个允许它读取的文件夹', properties: ['openDirectory'] };
    const r = await showOpen(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    return { ok: true, dir: r.filePaths[0] };
  });

  // 导出聊天或日记为 Markdown 文件
  handleIPC('export-data', async (_e, kind) => {
    const isDiary = kind === 'diary';
    const opts = {
      title: isDiary ? '导出日记' : '导出聊天记录',
      defaultPath: (isDiary ? '日记-' : '聊天记录-') + localDateKey(new Date()) + '.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    };
    const r = await showSave(opts);
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    return writeExport(store,r.filePath,async temp => {
      const out = await fs.promises.open(temp, 'wx');
      try {
        if (isDiary) await out.writeFile(buildDiaryExport());
        else await writeChatExport(out);
      } finally { await out.close(); }
      return {ok:true};
    });
  });
}

// 手动写日记
function registerDiaryIPC() {
  // 手动写今天的日记（不看时间条件）
  handleIPC('write-diary-now', async () => {
    if (!hasUsable()) return { ok: false, reason: '还没有可用的服务商' };
    try {
      const r = await writeDiary(store, brain, new Date(), console.log, { force: true });
      return r.ok ? { ok: true, title: r.entry.title, date: r.entry.date } : { ok: false, reason: r.reason };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  });
}

// 形象：素材、状态、摸头
function registerAvatarIPC() {
  // 自定义素材不可用时，回退到同表情的内置像素图。
  // 结果按“文件路径 + 修改时间 + 大小”缓存：图没变就不重复找文件、不重复编码
  handleIPC('avatar-assets', () => buildAvatarAssets());

  // 形象状态（不消费 pending，供形象轮询）
  // assetsSig：素材签名。界面每 30 秒本来就会问一次，签名没变就不必再拉那 8MB 的 dataUrl
  handleIPC('avatar-state', () => {
    const mood=innerLife.current(store);
    return {
      gestures:store.story?.pet!==false,
      motion:store.settings.avatar?.motion || 'system',
      expression: expressionForMood(mood),
      mood,
      intimacy: store.emotion.intimacy,
      enabled: !!(store.settings.avatar && store.settings.avatar.enabled),
      side: (store.settings.avatar && store.settings.avatar.side) || 'right',
      size: (store.settings.avatar && store.settings.avatar.size) || 160,
      assetsSig: avatarSig(avatarPicks()),
      petNote: visiblePetNote()
    };
  });

  // 摸头：每天最多 +5 点亲密度，反应句在本地随机（不花请求）
  handleIPC('pat', () => {
    const plan = patPlan(store, new Date());
    if (plan.allowed) {
      store._withRollback(['emotion'], () => {
        store.emotion.intimacy = Math.min(100, Number(store.emotion.intimacy) + plan.add);
        store.emotion.pat = { date: plan.date, count: plan.count };
        store.addEvent('pat', '摸了摸头');
      });
    }
    const line=patLine();
    emitExpression(/困/.test(line)?'sleepy':/别、|眯起/.test(line)?'shy':'love',2500);
    return { ok: true, allowed: plan.allowed, add: plan.add, intimacy: store.emotion.intimacy, line, expression: expressionForMood(innerLife.current(store)) };
  });
}

// 桌面小人：拖动（start/move/end）与右键菜单
// 托盘与桌面小人菜单共用的两项：改文案只改这里
function menuTryTalk() {
  return { label: '现在试着说一句（立刻评估一次主动说话）', click: () => runProactiveNow() };
}
function menuQuit() {
  return { label: '退出', click: () => { app.isQuitting = true; app.quit(); } };
}

// 桌面小人右键菜单：模板单独一份，别埋在 IPC 注册里
function buildPetMenu(curSize) {
  return [
    { label: '打开聊天窗', click: () => showWindow() },
    {
      label: '大小',
      submenu: PET_SIZES.map(sz => ({
        label: petSizeLabel(sz),
        type: 'radio',
        checked: Math.abs(Number(curSize) - sz) < 1,
        click: () => resizePetWindow(sz)
      }))
    },
    { type: 'separator' },
    menuTryTalk(),
    { type: 'separator' },
    { label: '隐藏桌面小人', click: () => closePet() },
    menuQuit()
  ];
}

function registerPetIPC() {
  handleIPC('pet-note-action', (_e, action, id) => {
    const note = visiblePetNote();
    if (!note || note.id !== id) return note;
    if(action!=='later' && action!=='open') return note;
    store._withRollback(['emotion'],()=>{
      const e=store.emotion;
      if(action==='later') e.petNote={...e.petNote,until:Date.now()+PET_SNOOZE_MS};
      else {
        if(e.petNoteNext) e.petNote=e.petNoteNext;
        else delete e.petNote;
        delete e.petNoteNext;
      }
      store.saveEmotion();
    });
    if (action === 'open') {
      pendingPaperFocus = note;
      showWindow();
      if (win && !win.isDestroyed() && !win.webContents.isLoadingMainFrame()) {
        win.webContents.send('child-paper-focus', note);
        pendingPaperFocus = null;
      }
    }
    syncPetNote();
    return visiblePetNote();
  });
  handleIPC('pet-drag', (_e, req) => {
    if (!petWin || petWin.isDestroyed()) return { ok: false };
    const r = req || {};
    if (r.phase === 'start') {
      // 位置用当前实际值，但尺寸必须用「设置里的标称值」算，绝不能读窗口当前的宽高。
      // 原因：Windows 在非整数 DPI 缩放下，每次设置窗口尺寸都会向上取整 +1，
      // 若拿读到的（已漂移的）尺寸回设，就会 121→123→125 越拖越大。
      // 固定用同一个标称尺寸，每次设出来的结果一致，才不会累积。
      const size = Math.round(Number((store.settings.pet || {}).size) || 160);
      const b = petWin.getBounds();
      petDrag = { start:b, dx: b.x - Number(r.screenX || 0), dy: b.y - Number(r.screenY || 0), w: size, h: petHeight(size) };
    } else if (r.phase === 'move' && petDrag) {
      // 必须用 setBounds 连尺寸一起设。只调 setPosition 时，Windows 的非整数 DPI 缩放
      // 会在每次移动后把窗口尺寸向上取整：实测拖动中 121x159 → 122x161 → 123x162 一路变大，
      // 看起来就是"拖一下小人自己放大一点"。
      const x = Math.round(Number(r.screenX || 0) + petDrag.dx);
      const y = Math.round(Number(r.screenY || 0) + petDrag.dy);
      petWin.setBounds({ x, y, width: petDrag.w, height: petDrag.h });
    } else if (r.phase === 'end') {
      if (!petDrag) return {ok:true};
      const drag = petDrag;
      petDrag = null;
      // 收尾再把尺寸设回标称值（用同一个数，不读当前值），确保不漂移
      const b = petWin.getBounds();
      petWin.setBounds({ x: b.x, y: b.y, width: drag.w, height: drag.h });
      const [x, y] = petWin.getPosition();
      if (x === drag.start.x && y === drag.start.y) return {ok:true};
      const owner = petWin;
      clearTimeout(petSaveTimer);
      petSaveTimer = setTimeout(() => {
        if (store.locked || owner !== petWin || owner.isDestroyed() || Number(store.settings.pet?.size || 160) !== drag.w) return;
        const previous = store.settings.pet;
        store.settings.pet = { ...previous, x, y };
        try { store.saveSettings(); }
        catch (err) {
          store.settings.pet = previous;
          // 只恢复本轮拖动的位置，不能打断下一次拖动或覆盖刚调整的大小。
          try {
            const pos = owner.getBounds();
            if (!petDrag && pos.x === x && pos.y === y) {
              const origin = Number.isFinite(previous.x) && Number.isFinite(previous.y) ? previous : drag.start;
              const point = clampToWorkArea(origin.x, origin.y, drag.w, drag.h);
              owner.setBounds({...point,width:drag.w,height:drag.h});
            }
          } catch { /* 窗口已关闭时仍需保留原配置 */ }
          console.log('[桌面小人] 位置未能保存：' + err.message);
        }
      }, 800);
    }
    return { ok: true };
  });

  handleIPC('pet-menu', () => {
    if (!petWin || petWin.isDestroyed()) return { ok: false };
    const curSize = (store.settings.pet && store.settings.pet.size) || 160;
    Menu.buildFromTemplate(buildPetMenu(curSize)).popup({ window: petWin });
    return { ok: true };
  });
}

// 立刻评估一次主动说话：托盘菜单与脚本触发都走这里，别写两遍
async function runProactiveNow() {
  if (!proactiveLoop || !proactiveLoop.tickNow) return { ok: false, reason: '循环还没起来' };
  notifyNote('正在让它自己评估一次要不要开口…');
  const reason = await proactiveLoop.tickNow();
  if (reason) notifyNote('这次没有主动发消息：' + reason);
  return { ok: true };
}

function registerProactiveIPC() {
  handleIPC('proactive-now', () => runProactiveNow());
}

// 图片：选图（返回 dataURL）与历史缩略图读取（只允许 图片 目录）
function registerImageIPC() {
  handleIPC('pick-image', async () => {
    const r = await showOpen({
      title: '给它看一张图',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    return readImageAsDataUrl(r.filePaths[0], { nativeImage });
  });
  handleIPC('read-image', (_e, rel, opts) => {
    try {
      const file = storedImagePath(path.join(store.dir, '图片'), rel);
      return readImageAsDataUrl(file, { nativeImage, thumb: opts?.thumb === true });
    } catch (err) {
      return { ok: false, reason: err.code === 'ENOENT' ? '这张图不在了（可能被删了或没同步过来）' : '这张图读不出来' };
    }
  });
}

function registerWorkshopIPC(paintTogether) {
  require('./ipc/skills')({handleIPC,store,showOpen,askBox});
  require('./ipc/story')({handleIPC,workshop,store,brain,showOpen,showSave,askBox,fileReadSettings,nativeImage});
  handleIPC('workshop-wishes', () => workshop.getWishes());
  handleIPC('workshop-pin', (_event, id) => workshop.pin(id));
  handleIPC('workshop-unpin', (_event, id) => workshop.unpin(id));
  handleIPC('workshop-plant', (_event,details) => details===true ?
    {plant:workshop.getPlant(),garden:require('./core/garden').view(workshop.state),enabled:comfort.enabled(store,'room')} : workshop.getPlant());
  handleIPC('workshop-living', () => keepsakes.livingView(store,workshop.state));
  handleIPC('workshop-auto-water', (_event,value) => workshop.setAutoWater(value));
  handleIPC('growth-album', () => keepsakes.readAlbum(store,workshop));
  handleIPC('workshop-tend', (_event, action, value) => workshop.tendPlant(action,value));
  handleIPC('workshop-gallery', () => workshop.getGallery());
  handleIPC('workshop-picture', (_event, rel) => workshop.readDrawing(rel));
  handleIPC('workshop-save-picture', async (_event, edit) => {
    const edition = await workshop.saveEdition(edit || {},nativeImage);
    await artworks.index(edition.image);
    return edition;
  });
  handleIPC('workshop-topics', () => workshop.topics());
  handleIPC('workshop-topic-change', (_event, action, value) => {
    if (!['add','done','reopen','remove'].includes(action)) throw new Error('不认识这项便签操作');
    return workshop.changeTopic(action, value);
  });
  handleIPC('workshop-room', (_event, action, value) => {
    if(action==='album')return workshop.state.room?.house?.album||[];
    if(action==='game')return require('./core/room-games').change(store,value);
    const result=workshop.furnishRoom(action,value);
    result.frame=store.story?.frame||result.room.house?.art;
    result.focus=require('./core/agency').focus(store,new Date());
    result.bookPage=store.story?.book ? store.story.book.page+1 : 0;
    result.newLetters=store.story?.letters?.filter(l=>!l.opened && l.date<=localDateKey(new Date())).length||0;
    result.pendingArt=workshop.state.wishes.filter(w=>w.status==='waiting' && !w.cancelledAt).length;
    result.recentArt=require('./core/house-state').latestCanvas(workshop.state);
    result.roomEnabled=comfort.enabled(store,'room');
    const plant=workshop.getPlant();
    result.plantStage=plant?.stage;
    result.flowerColor=plant?.color;
    result.watered=plant?.wateredToday;
    result.botany=plant && {site:plant.site,wilted:plant.wilted,faded:!!plant.faded,canWater:plant.canWater,condition:plant.condition};
    result.garden=require('./core/garden').scene(workshop.state,new Date());
    result.weather=store.story?.weather || 'season';
    try { result.activity=life.roomActivity(store,result.room); } catch { /* 房间本身仍可使用。 */ }
    return require('./core/house-state').displayRoom(result);
  });
  handleIPC('workshop-paint-together', (_event, edit) => paintTogether(edit));
}

let exportTask;
function exportInBackground(staged,options) {
  if (store.locked || chatQueue.importing) return Promise.resolve({ok:false,reason:'正在切换记忆'});
  if (exportTask) return Promise.resolve({ok:false,reason:'已在导出记忆包'});
  exportTask = backgroundFileJob('export-job.js','导出',{dir:store.dir,staged,options})
    .finally(() => { exportTask = null; });
  return exportTask;
}

// 待办、用量、时间轴、教它一件事、记忆包、引导：实现在 ipc/extras.js，这里只注入依赖
function registerExtrasIPC() {
  handleIPC('todo-schedule', (_e,id,value) => {
    const due=typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) && parseDueDate(value);
    if (!due || +due<=Date.now()) throw new Error('请选择将来的日期和时间。');
    store._scheduleTodo(id,due.toISOString());
    remindersChanged();
  });
  require('./ipc/extras').register({
    ipcMain: { handle: handleIPC },
    store,
    dialog,
    app,
    getWin: () => win,
    showSave,
    showOpen,
    askBox,
    listReminderItems,
    localDateKey,
    buildTimeline,
    dayLabel,
    exportInBackground,
    importJob: data => backgroundFileJob('import-job.js','导入',data),
    withImportGate:chatQueue.withImportGate
  });
}

// 启动自检：实现挪到 core/health.js（可单测），这里只注入主进程才知道的东西
function healthCheck(store) {
  return checkHealth(store, { hasUsable, getApiKey: (id) => store.getApiKey(id) });
}

// 保存设置
function registerSettingsIPC(settings, web) {
  handleIPC('save-settings', (_e, incoming) => applySettings(incoming || {}, settings, web));
  // 点"默认"立即生效：以前只改界面上的单选，必须再点一次"保存"才写盘，
  // 直接关掉设置页就回弹了，看起来就是"这个按钮没用"。
  // 这里只动 active 一项，别的不保存，避免把用户没打算提交的改动一起写进去。
  handleIPC('set-active-provider', (_e, id) => {
    const want = String(id || '');
    const p = store.settings.providers.find(x => x.id === want);
    if (!p) return { ok: false, error: '没有这家服务商' };
    if (!store.isUsableProvider(p)) return { ok: false, error: '这家还没填好地址或钥匙' };
    const previous = store.settings.active;
    store.settings.active = want;
    try { store.saveSettings(); }
    catch (err) { store.settings.active = previous; throw err; }
    return { ok: true, active: want, name: p.name || want };
  });
}

// 持久化完成后再切换联网权限、桌面小人和托盘。先前的状态由设置模块保留。
function applySettings(incoming, settings, web) {
  const { previous, petState, webAccessChanged } = settings.commitSettings(incoming);
  brain.health.changed(previous);
  if (!store.settings.proactive || !store.settings.fileAccess.enabled ||
      JSON.stringify(previous.fileAccess.autonomousDirs) !== JSON.stringify(store.settings.fileAccess.autonomousDirs)) resetFileWalk();
  web.settingsChanged(webAccessChanged);

  // 桌面小人跟着开关走
  if (store.settings.pet.enabled && !petState.prevPet) createPetWindow();
  if (!store.settings.pet.enabled && petState.prevPet) closePet(false);
  if (store.settings.pet.enabled && petState.prevPet && petState.petSizeChanged) resizePetWindow(petState.wantedPetSize, false);
  if (store.settings.pet.enabled) syncPetNote();
  const avatarChanged=['style','motion'].some(key=>previous.avatar?.[key]!==store.settings.avatar[key]);
  if(avatarChanged && petWin && !petWin.isDestroyed()){
    petWin.webContents.send('child-avatar-changed');
  }

  // 常驻开关热切换：动态创建/销毁托盘
  if (store.settings.lowMemory && !previous.lowMemory) trimChatCaches();
  if (previous.resident !== store.settings.resident) {
    if (store.settings.resident) createTray(); else destroyTray();
  }
  return { ok: true, ready: chatReady() };
}

// ============ 生命周期 ============

app.whenReady().then(() => {
  // app.quit() 异步退出，第二个进程仍可能收到 ready，不能初始化主进程数据。
  if (!gotLock) return;
  const dir = dataDir();
  store = new MemoryStore(dir);
  store.avatarSnapshot=avatarSnapshot;
  store.avatarHistory=new (require('./core/avatar-history').AvatarHistory)(store);
  workshop = new Workshop(store);
  store.skills = new (require('./core/skills').SkillBook)(store);
  workshop.onPlansChanged=()=>sendVisible('child-living-changed');
  workshop.onGardenChanged=()=>sendVisible('child-workshop-changed');
  artworks = artworkIndex(store, () => workshop.state.editions);
  const backfill = setTimeout(() => artworks.backfill(),15000);
  app.once('will-quit',()=>{ clearTimeout(backfill); artworks.flush(); });
  log.install(dir);   // 日志落文件（打包版看不到控制台）
  log.wrapConsole();
  console.log('[data] dir = ' + dir); // 启动时打印实际使用的记忆文件夹，方便核对
  brain = new Brain(store);
  brain.onUsage = (u) => store.addUsage(u); // 每次请求完了记一笔：今天几次、多少字

  // 备份再另存一份到另一个盘：记忆在 H:，这里放 %LOCALAPPDATA%（C:），不再是同一块盘。
  // 只在真实运行时决定默认值（测试用临时目录，不会往用户目录里写东西）。
  if (!String((store.settings.backup || {}).extraDir || '').trim()) {
    store.settings.backup = Object.assign({}, store.settings.backup, {
      extraDir: path.join(process.env.LOCALAPPDATA || os.homedir(), 'AI孩子备份'),
      mirror: true
    });
    store.saveSettings();
    console.log('[备份] 另存位置默认设为 ' + store.settings.backup.extraDir);
  }
  // 老配置里的 keep=7 是旧默认值（不是用户选的），一次性抬到 14；抬过就记住，不再干预
  if (!store.settings.backup.keepMigrated && Number(store.settings.backup.keep) === 7) {
    store.settings.backup.keep = 14;
    store.settings.backup.keepMigrated = true;
    store.saveSettings();
    console.log('[备份] 保留份数从旧默认 7 抬到 14 天');
  }
  const { web, drawing, fileRoute } = setupIPC();
  require('./ipc/sound').registerSound({session:require('electron').session.defaultSession,handleIPC,getWin:()=>win,store,brain,dialog,web});
  createWindow();
  if (store.settings.resident) createTray();
  fillArchivedDiaryGaps(store).catch(e => console.log('[日记] 暂未补空缺：' + e.message));
  startDiaryLoop(store, brain, console.log);
  reminderLoop = startReminderLoop(store, deliverReminder, console.log);
  require('electron').powerMonitor.on('resume',reminderLoop.checkNow);

  startBackupLoop(store);

  // 启动自检：能自己查的都查一遍，有问题一条人话提示，不拦着启动
  setProtectedDir(store.dir); // 读本机文件时永远不许读程序自己的 data（钥匙密文在那）
  secure.bindStore(store);    // 让"明文钥匙"提示能记住"已经提示过"（跨启动）
  const health = healthCheck(store);
  if (health.length) setTimeout(() => notifyNote('自检：' + health.join('；')), 5000);
  else console.log('[自检] 数据目录、服务商、钥匙、磁盘都正常');

  // 上次没正常关：留过标记就提示一句，然后重新留标记
  const marker = path.join(store.dir, '.running');
  const crashed = fs.existsSync(marker);
  if (crashed) setTimeout(() => notifyNote('上次没有正常关闭（关机或强退），聊天记录都还在。'), 3000);
  try { fs.writeFileSync(marker, String(process.pid), 'utf8'); } catch (e) { /* 标记写不了不影响 */ }
  app.on('will-quit', () => {
    resetFileWalk();
    try { fs.unlinkSync(marker); } catch (e) { /* 已不在就算了 */ }
    globalShortcut.unregisterAll();
    log.close();
  });

  // 全局快捷键：随时唤出/收起
  try {
    globalShortcut.register('CommandOrControl+Shift+Space', () => {
      if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) win.hide(); else showWindow();
    });
  } catch (e) { console.log('[快捷键] 注册失败：' + e.message); }

  // 上次开着桌面小人就恢复
  if (store.settings.pet && store.settings.pet.enabled) createPetWindow();

  // 小屋在本地运行。关闭主动联系、勿扰或离线不影响活动，也不会因此调用模型。
  function updateRoom() {
    if (store.locked || chatQueue.importing) return;
    try {
      const now = new Date();
      if(story.tick(workshop,now) && windowOpen()) win.webContents.send('child-living-changed');
      if(!comfort.enabled(store,'room')){
        if(workshop.growPlant(now) && windowOpen())win.webContents.send('child-workshop-changed');
        return;
      }
      const old = store.emotion.life?.room;
      const room = workshop.state.room || {items:[],lastVisit:localDateKey(now)};
      const home = room.autoBuy && room.lastVisit<localDateKey(now) ? workshop.furnishRoom('visit',undefined,now).room :
        room.house ? workshop.furnishRoom('tick',undefined,now).room : room;
      const previousPlant=workshop.state.plant;
      const watered=workshop.careForPlant(now);
      const arrived=workshop.visitWindow(now);
      if ((life.roomActivity(store,home,now,watered)!==old || arrived || previousPlant!==workshop.state.plant || room!==workshop.state.room && room.house) && windowOpen()) win.webContents.send('child-workshop-changed');
    } catch (err) { console.log('[小屋] 活动未更新：'+err.message); }
  }
  updateRoom();
  const roomTimer=setInterval(updateRoom,60000);
  app.once('will-quit',()=>clearInterval(roomTimer));

  proactiveLoop = startProactive(store, brain, (msg, cue, providerId) => {
    const drawn = cue?.drawn;
    const meta=drawn ? {image:drawn.rel,drawingSubject:drawn.subject} : cue?.type==='file' ? {fileOrigin:fileContext.origin(cue.route)} : {};
    const item=store.addMessage('assistant',msg,{...meta,independent:true});
    if (drawn) drawing.recordWishDrawing(drawn.subject, drawn.rel, drawn.wishId);
    if (drawn && store.emotion.undeliveredDrawing?.rel === drawn.rel) {
      const paused=store.emotion.pausedDrawings;
      store.emotion.undeliveredDrawing=Array.isArray(paused) ? paused.shift() : undefined;
      try { store.saveEmotion(); }
      catch (err) { console.log('[画图] 聊天已保存，待发队列稍后同步：' + err.message); }
    }
    if (drawn?.pixel) emitExpression(expressionForText(msg));
    else broadcastExpression(msg, {hasAttachment:cue?.type === 'file',expressionTask:'proactive',providerId});
    pushTextOrQueue(item, store.persona.name || '你的孩子');
    rememberPetNote(item);
    if(drawn && store.story?.pet!==false && petWin && !petWin.isDestroyed()) {
      try {
        const thumb=readImageAsDataUrl(storedImagePath(path.join(store.dir,'图片'),drawn.rel),{nativeImage,thumb:true});
        if(thumb.ok) petWin.webContents.send('child-pet-art',thumb.dataUrl);
      } catch { /* 聊天里的交付已完成，桌面预览失败不重发 */ }
    }
    if (cue?.type === 'topic') {
      try {
        workshop.changeTopic('offer', cue.id);
        if (win && !win.isDestroyed()) win.webContents.send('child-workshop-changed');
      } catch (err) { console.log('[续聊便签] 更新失败：' + err.message); }
    }
  }, console.log, {
    chatBusy:()=>chatQueue.busy,
    listening:()=>windowOpen() && win.isVisible() && !win.isMinimized() && store.listeningWindow===win.webContents.id,
    passTopic:id=>{workshop.changeTopic('pass',id);sendVisible('child-workshop-changed');},
    live:async(now,allowed) => {
      const previous=store.emotion.life;
      const next=await life.reflectLife(store,brain,now,allowed);
      if(['interest','question','letter','releases'].some(k=>previous?.[k]!==store.emotion.life?.[k]) && windowOpen())
        win.webContents.send('child-living-changed');
      return next;
    },
    planContact:life.planContact,
    tryDrawCue: drawing.tryAutonomousDraw, tryWebCue: now=>web.tryAutonomousWeb(now,story.research(workshop)),
    nextDrawingWish: now => workshop.nextWish(now),
    topicCues: () => workshop.topicCues(), topicStillAllowed: id => workshop.topicStillAllowed(id),
    webStillAllowed: web.webStillAllowed,
    tryFileCue: async now => {
      const route = fileRoute();
      const e = store.emotion;
      const cooling = (Array.isArray(e.fileTries) ? e.fileTries : [])
        .filter(item => item?.until > now.getTime() && item.until <= now.getTime() + 45 * 60000).map(item => item.key);
      const cue = await nextFileCue(fileReadSettings(), [...(Array.isArray(e.readFileKeys) ? e.readFileKeys : []), ...cooling]);
      return cue && {...cue,route};
    },
    fileStillAllowed: cue => cue.route === fileRoute() && !!store.settings.fileAccess.enabled && store.settings.fileAccess.autonomousDirs?.some(dir => {
      try { return fs.realpathSync(dir) === cue.dir; } catch { return false; }
    })
  });
}).catch(e => {
  // 启动任何一步出错：弹窗说明，而不是在后台悄悄停掉
  dialog.showErrorBox('AI 孩子 没能启动', '程序启动时出错，你的聊天记录没有被删除。\n\n' + e.message);
  app.exit(1);
});

app.on('before-quit', () => { app.isQuitting = true; });
app.on('window-all-closed', () => {
  // 常驻模式下关窗不退出（由 close 事件 hide 处理）；非常驻模式退出
  if (!store || !store.settings.resident) app.quit();
});
