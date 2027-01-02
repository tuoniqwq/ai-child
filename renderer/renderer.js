// renderer.js - 聊天界面逻辑（流式渲染 / 内联取名 / 服务商列表管理）
const $ = (id) => document.getElementById(id);
const messagesEl = $('messages');
const inputEl = $('input');
const sendBtn = $('btn-send');
const statusDot = $('status-dot');
const UNCHANGED = '__UNCHANGED__';

function setStatus(cls) { statusDot.className = 'dot ' + cls; }

// 把英文报错翻译成大白话
function friendlyError(e) {
  const full = String((e && e.message) || e);
  const drawing = full.match(/(?:像素画没画成|这张没画成|图已经画好，补发配文失败|请写下画面内容|画图已关闭)[^\n]*/);
  if (drawing) return drawing[0].slice(0, 210);
  // 多家服务商都失败时，报错是"[主家] 原因；[备用家] 原因"拼起来的。
  // 以前整串一起匹配，备用那家的一声 429 会把主家真正的原因盖掉——
  // 明明是主家没出声，界面上却显示"对方说太快了"，看不出该等还是该重发。
  const first = full.split('；')[0] || full;
  const rules = [
    [/HTTP 40[13]/, '钥匙（API Key）不对，去「设置」里重新粘贴'],
    [/HTTP 400/, '对方说请求写得不对，多半是模型名填错了，去「设置」里核对'],
    [/HTTP 404/, '接口地址或模型名不对（对方说找不到），去「设置」里核对'],
    [/HTTP 429/, '对方说太快了，等一分钟再发'],
    [/HTTP 5\d\d/, '对方服务器出毛病了，过会儿再试'],
    [/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed|aborted/i, '网络连不上，看看网是不是断了'],
    [/没有可用的服务商|没有配置/, '还没有能用的服务商，点右上角「设置」添加一家并填钥匙'],
    [/为空|没有 content|白纸/, '它没接上话——模型这次没出声（回了张白纸），已经自动重试过，再发一次通常就好']
  ];
  // 先只看主家那一段；主家认不出来才退回去看整串
  const pick = (s) => {
    for (const [re, text] of rules) if (re.test(s)) return text;
    return null;
  };
  const named = pick(first) || pick(full);
  if (named) return named;
  return '出了点问题：' + full.replace(/^(Error invoking remote method '[^']*': )?(Error: )?/, '').slice(0, 100);
}

const { scrollBottom, followLatest, dismissReminder } = createChatScroll(messagesEl, $('jump-latest'));

// 读旧消息时停在原处，新消息和流式分片只点亮一次按钮。
function createChatScroll(list, button) {
  let following = true;
  let pending = false;
  let lastTop = 0;
  const reminders = new Set();
  let newMessages = false;
  function updateNotice() {
    button.classList.toggle('has-update', newMessages || reminders.size > 0);
    button.textContent = reminders.size ? '↓ 有新提醒' : newMessages ? '↓ 有新消息' : '↓ 回到最新';
  }
  function dismissReminder(card) {
    if (reminders.delete(card)) updateNotice();
  }
  function followLatest() {
    following = true;
    button.classList.add('hidden');
    reminders.clear();
    newMessages = false;
    updateNotice();
    scheduleScroll();
  }
  function scheduleScroll() {
    if (pending || !following) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!following) return;
      list.scrollTop = list.scrollHeight;
      lastTop = list.scrollTop;
    });
  }
  function scrollBottom(card) {
    if (following) scheduleScroll();
    else if (card) {
      reminders.add(card);
      updateNotice();
    } else if (!newMessages) {
      newMessages = true;
      if (!reminders.size) updateNotice();
    }
  }
  list.addEventListener('scroll', () => {
    const top = list.scrollTop;
    const nearBottom = list.scrollHeight - list.clientHeight - top <= 24;
    // 上一帧的滚动事件可能比下一批文字晚到。内容变高本身不代表用户在回看。
    if (following && top < lastTop && !nearBottom) {
      following = false;
      button.classList.remove('hidden');
    } else if (!following && nearBottom) followLatest();
    lastTop = top;
  });
  button.addEventListener('click', () => {
    // 提醒下面可能已有一大段新回复，先把提醒本身带到眼前。
    const reminder = reminders.values().next().value;
    if (reminder) {
      reminder.scrollIntoView({block:'center'});
      dismissReminder(reminder);
    } else followLatest();
    list.focus({ preventScroll:true });
  });
  // 图片解码、展开附件栏或改变窗口大小时，仅在跟随状态下校准底部。
  list.addEventListener('load', scheduleScroll, true);
  new ResizeObserver(scheduleScroll).observe(list);
  return { scrollBottom, followLatest, dismissReminder };
}

// ===== 图片：预览、压缩、气泡、历史缩略图 =====

const thumbCache = new Map();
const pendingThumbs = new Map();
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const CACHE_BYTES = 32 * 1024 * 1024;
let thumbBytes = 0;

function thumbPut(key, value) {
  if (thumbCache.has(key)) thumbBytes -= thumbCache.get(key).length * 2;
  thumbCache.delete(key);
  thumbCache.set(key, value);
  thumbBytes += value.length * 2;
  while (thumbCache.size > 30 || thumbBytes > (settings?.lowMemory ? CACHE_BYTES / 4 : CACHE_BYTES)) {
    const oldest = thumbCache.keys().next().value;
    thumbBytes -= thumbCache.get(oldest).length * 2;
    thumbCache.delete(oldest);
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('这张图读不出来'));
    reader.readAsDataURL(file);
  });
}

// 隐藏窗口时 Chromium 可能一直等到下一次绘制才完成 decode()。
// 这里的图片已检查尺寸，等加载完成即可交给画布。
function loadImageElement(url) {
  return new Promise((resolve,reject)=>{
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('这张图片解码失败，请重新选择'));
    img.src = url;
  });
}

async function compressForModel(source) {
  const file = typeof source === 'string' ? null : source;
  const size = file ? file.size : Math.floor((source.length - source.indexOf(',') - 1) * 3 / 4) - (source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0);
  if (size > MAX_IMAGE_BYTES) throw new Error('图片超过 8MB，请先缩小后再发');
  const head = file ? new Uint8Array(await file.slice(0, 262144).arrayBuffer())
    : Uint8Array.from(atob(source.slice(source.indexOf(',') + 1, source.indexOf(',') + 1 + 349524)), c => c.charCodeAt(0));
  let dimensions = imageDimensions(head);
  if (!dimensions && head[0] === 255 && head[1] === 216 && size > head.length) {
    // JPEG 可能带很长的相机元数据；在解码前读到真正的尺寸标记。
    const bytes = file ? new Uint8Array(await file.arrayBuffer())
      : Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), c => c.charCodeAt(0));
    dimensions = imageDimensions(bytes);
    if (!dimensions) throw new Error('图片尺寸读不出来');
  }
  checkPixels(dimensions);
  const url = file ? await fileToDataUrl(file) : source;
  {
    const img = await loadImageElement(url);
    checkPixels([img.naturalWidth, img.naturalHeight]);
    const scale = Math.min(1, 1024 / Math.max(1, img.width, img.height));
    if (scale === 1 && size < 299970) return url;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  }
}

async function setPendingImage(dataUrl, name, artworkRef = '') {
  clearPendingFile();
  clearPendingImage();
  const revision = imageRevision;
  readingImage = true;
  $('image-name').textContent = '正在准备图片…';
  $('vision-once-label').classList.add('hidden');
  $('image-bar').classList.remove('hidden');
  try {
    const compressed = await compressForModel(dataUrl);
    if (revision !== imageRevision) return;
    let fingerprint = null;
    if (!artworkRef && compressed !== dataUrl && window.crypto?.subtle) {
      try {
        const bytes = typeof dataUrl === 'string'
          ? Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), c => c.charCodeAt(0))
          : new Uint8Array(await dataUrl.arrayBuffer());
        const hash = new Uint8Array(await window.crypto.subtle.digest('SHA-256', bytes));
        fingerprint = { size: bytes.length, hash: Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') };
      } catch { /* 仍可发送压缩后的图。 */ }
    }
    if (revision !== imageRevision) return;
    pendingImage = compressed;
    pendingImageFingerprint = fingerprint;
    pendingArtworkRef = artworkRef;
    pendingImageName = name || '图片';
    const bar = $('image-bar');
    $('image-preview').src = compressed;

    $('vision-once').checked = false;
    refreshImageNotice();
    bar.classList.remove('hidden');
  } catch (err) {
    if (revision !== imageRevision) return;
    clearPendingImage();
    addBubble('note', '没能准备图片——' + friendlyError(err));
  } finally {
    if (revision === imageRevision) readingImage = false;
  }
}

function clearPendingImage() {
  imageRevision++;
  readingImage = false;
  pendingArtworkRef = '';
  pendingImage = '';
  pendingImageFingerprint = null;
  pendingImageName = '';
  $('image-preview').src = '';
  $('image-bar').classList.add('hidden');
}

// rel 有值时点开会重新读原图（聊天里显示的可能是 320px 缩略图，直接放大是糊的）
function isPixelDrawing(rel) { return /(?:^|\/)像素画-/.test(rel || ''); }
function imageEl(dataUrl, alt, rel) {
  const img = document.createElement('img');
  img.className = 'chat-img';
  if (isPixelDrawing(rel)) img.classList.add('pixel-art');
  img.src = dataUrl;
  img.alt = alt || '图片';
  img.addEventListener('click', () => openImageModal(dataUrl, rel));
  return img;
}

async function openImageModal(dataUrl, rel) {
  const modal = $('image-modal');
  const request = ++imageOpenRequest;
  modal.dataset.rel = rel || '';
  $('image-ask').classList.toggle('hidden', !/(?:^|[\\/])(?:像素画|画)-/.test(rel || ''));
  $('image-workshop').classList.toggle('hidden', !isPixelDrawing(rel));
  $('image-full').classList.toggle('pixel-art', isPixelDrawing(rel));
  $('image-full').src = dataUrl; // 先把手上这张显示出来，避免空白
  modal.classList.remove('hidden');
  if (!rel) return;
  try {
    const full = await window.child.readImage(rel); // 不带 thumb：要原图
    if (request !== imageOpenRequest || modal.classList.contains('hidden')) return;
    if (full && full.ok && full.dataUrl) $('image-full').src = full.dataUrl;
    else if (full && !full.ok) addBubble('note', '原图没读到：' + (full.reason || '原因不明') + '（现在显示的是缩略图）');
  } catch (e) {
    if (request === imageOpenRequest && !modal.classList.contains('hidden')) {
      addBubble('note', '原图没读到：' + friendlyError(e) + '（现在显示的是缩略图）');
    }
  }
}

// 历史里的图不在内存里：先放占位，再按路径去主进程读缩略图（只允许 图片 目录）
async function loadThumbInto(holder, rel) {
  const alt = holder.dataset.alt || rel;
  if (thumbCache.has(rel)) {
    const hit = thumbCache.get(rel);
    thumbCache.delete(rel);
    thumbCache.set(rel, hit); // 命中后挪到队尾
    holder.replaceChildren(imageEl(hit, alt, rel));
    return;
  }
  try {
    // GIF 缩不出效果（nativeImage 取不到动图帧），直接读原图，别白跑一次
    let request = pendingThumbs.get(rel);
    if (!request) {
      request = window.child.readImage(rel, { thumb: !/\.gif$/i.test(rel) }).then(r => {
        if (!r?.ok) throw new Error('图片暂时无法读取');
        thumbPut(rel, r.dataUrl);
        return r.dataUrl;
      }).finally(() => pendingThumbs.delete(rel));
      pendingThumbs.set(rel, request);
    }
    const dataUrl = await request;
    if (holder.isConnected) holder.replaceChildren(imageEl(dataUrl, alt, rel));
  } catch (e) {
    if (holder.isConnected) holder.textContent = '（这张图读不出来了）';
  }
}

// 带图的历史消息：滚到可见才去读缩略图。
// 以前是渲染时逐条直接读——40 条带图历史就是 40 次 IPC + 40 份 base64，白忙
const thumbObserver = (typeof IntersectionObserver === 'function')
  ? new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting || !en.target.isConnected) continue;
      const rel = en.target.getAttribute('data-rel') || '';
      thumbObserver.unobserve(en.target);
      if (rel) loadThumbInto(en.target, rel);
    }
  }, { rootMargin: '200px' })
  : null;

// 带图的消息：先放占位，滚到跟前再补缩略图
function bubbleForMessage(m) {
  const el = makeBubble(m.role, m.content, m.timeLabel || fmtTime(m.time));
  if (m.archiveId) el.dataset.messageId = m.archiveId;
  if (m.time) el.dataset.messageTime = m.time;
  if (m.image) {
    const holder = document.createElement('div');
    holder.className = 'chat-img-holder';
    holder.textContent = '正在载入图片…';
    el.insertBefore(holder, el.firstChild);
    if (thumbObserver) {
      holder.setAttribute('data-rel', m.image);
      thumbObserver.observe(holder);
    } else {
      loadThumbInto(holder, m.image); // 老内核没有 IntersectionObserver 就退回直接读
    }
  }
  return el;
}

// 它画好的图：直接推一张气泡过来
window.child.onImage((p) => {
  if (!p || (!p.rel && !p.dataUrl)) return;
  const el = document.createElement('div');
  el.className = 'msg child';
  const holder = document.createElement('div');
  holder.className = 'chat-img-holder';
  if (p.dataUrl) holder.appendChild(imageEl(p.dataUrl, p.caption || '它画的', p.rel));
  else {
    holder.dataset.rel = p.rel;
    holder.dataset.alt = p.caption || '它画的';
    holder.textContent = '正在载入图片…';
  }
  el.appendChild(holder);
  if (p.caption) {
    const cap = document.createElement('div');
    cap.className = 'img-caption';
    cap.textContent = p.caption;
    el.appendChild(cap);
  }
  setMeta(el, fmtTime(new Date().toISOString()) + (p.kind==='replay'?' · 原画重发':' · 它画的'));
  if(liveBubble)liveBubble.turnImage=el;
  messagesEl.appendChild(el);
  if (!p.dataUrl) loadThumbInto(holder, p.rel);
  trimBubbles();
  scrollBottom();
});

function makeBubble(role, content, meta) {
  const div = document.createElement('div');
  if (role === 'note') {
    div.className = 'system-note';
    div.textContent = content;
  } else {
    div.className = 'msg ' + (role === 'user' ? 'me' : 'child');
    div.textContent = content;
    if (meta) setMeta(div, meta);
    if(role==='assistant')window.addSoundInvite?.(div,content);
  }
  return div;
}

// 气泡上限 300 条：超长的不关窗会话删掉最旧的气泡防卡顿（记录文件里仍保留，重启可见最近 100 条）
function trimBubbles() {
  while (messagesEl.children.length > 300) {
    const old = messagesEl.firstElementChild;
    forgetReminder(old);
    stopWatchingThumbs(old);
    old.remove();
  }
}

function stopWatchingThumbs(root) {
  for (const holder of root.querySelectorAll('[data-rel]')) thumbObserver?.unobserve(holder);
}

function addBubble(role, content, meta) {
  const div = makeBubble(role, content, meta);
  messagesEl.appendChild(div);
  trimBubbles();
  scrollBottom();
  return div;
}

function setMeta(msgEl, textNow) {
  let m = msgEl.querySelector('.meta');
  if (!m) {
    m = document.createElement('span');
    m.className = 'meta';
    msgEl.appendChild(m);
  }
  m.textContent = textNow;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return ''; // 时间值坏了就留白，不显示 NaN
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ============ 初始化 ============

let settings = null;   // 最近一次保存的设置（打开设置窗时用它恢复）
let presets = [];      // 常用服务商预设（来自主进程）
let autonomousDirs = [];
let allowedDirs = [];  // 设置窗里正在编辑的"允许读取的文件夹"
let pendingImage = '';  // 待发送的图片（dataURL，已压到 1024px）
let pendingImageFingerprint = null;  // 压缩前的本机指纹，用来核对是不是它保存的原画
let imageRevision = 0;
let readingImage = false;
let pendingImageName = '';
let pendingArtworkRef = '';
let imageOpenRequest = 0;
let webDomains = [];   // 设置窗里正在编辑的"已允许的网站"
let webDomainsCleared = false; // 是否按过"清除已允许的网站"（清空要真的清，不能和旧值并集）
let pendingFile = null; // 已读好、等你确认发送的文件
let attachmentRevision = 0;
let readingAttachment = false;
let avatarImgs = {};    // 形象素材（key → dataUrl）
let isFresh = false;    // 全新安装（没有任何聊天记录）：只有这种才弹"先做三件事"
let historyReady = false;
let earlyPaperNote = null;
const earlyProactive = [];
const earlyReminders = new Map();
const DRAFT_KEY = 'ai-child-draft'; // 输入框草稿（localStorage）

function updateChatBanner(ready) {
  const chat=settings?.routes?.chat;
  const message=ready || !chat ? '' : chat.length
    ? '日常聊天名单里没有可用的服务商，请在「设置 → 服务商优先级」检查勾选和配置。'
    : '日常聊天已暂停，请在「设置 → 服务商优先级」重新勾选或恢复默认。';
  $('banner-chat').textContent=message;
  $('banner-chat').classList.toggle('hidden',!message);
  $('banner-default').classList.toggle('hidden',!!message);
  $('banner').classList.toggle('hidden',ready);
  return message;
}

async function init() {
  try {
    const state = await window.child.getState();
    settings = state.settings;
    presets = state.presets || [];

    if (state.persona.name) {
      showChildName(state.persona.name);
    }
    updateChatBanner(state.ready);

    // 一次性拼好再插：逐条 addBubble 会让每个气泡都触发一次 scrollTop=messagesEl.scrollHeight
    // （强制重排），100 条历史 ≈ 100 次布局
    const frag = document.createDocumentFragment();
    for (const m of state.history) frag.appendChild(bubbleForMessage(m));
    messagesEl.appendChild(frag);
    historyReady = true;
    for (const pending of earlyReminders.values()) appendReminder(pending);
    earlyReminders.clear();
    for (const msg of [...state.pending, ...earlyProactive.splice(0)]) appendProactive(msg, false);
    trimBubbles();
    scrollBottom();
    const paperFocus = earlyPaperNote || state.paperFocus;
    earlyPaperNote = null;
    if (paperFocus) focusPaperNote(paperFocus);

    if (!messagesEl.childElementCount) {
      isFresh = true; // 只有全新安装才值得弹引导
      addBubble('note', '一切从零开始。它还不认识你，也不知道自己是谁——慢慢聊。');
    }
    try { inputEl.value = localStorage.getItem(DRAFT_KEY) || ''; } catch (e) { /* 读不了就算了 */ }
    fillPresetSelect();
    fillSettingsForm(settings);
    await refreshAvatar();
    fillUsage();
    maybeWelcome();
  } catch (e) {
    addBubble('note', '初始化失败（' + friendlyError(e) + '），重启应用试试。');
  }
}

// ============ 服务商列表 ============

let providers = [];   // 正在编辑的列表（保存时整体提交）
let activeId = null;  // 标为"默认"的那家
const priorityEditor=createPriorityEditor({
  providers:()=>providers,active:()=>activeId,
  choose:id=>{activeId=id;markDefaultCards();},
  sync:syncProvidersFromDOM,
  canUse:p=>!!(p?.baseUrl?.trim() && (p.hasKey || p.apiKey?.trim() || isLocal(p.baseUrl))),
  updateVision:()=>{refreshImageOptions();updateComfort();}
});

// 界面用本机地址判断是否提示填写钥匙。实际请求仍由主进程校验。
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'];

function isLocal(url) {
  try {
    return LOCAL_HOSTS.includes(new URL(String(url)).hostname.toLowerCase());
  } catch (e) {
    return false;
  }
}

function fillPresetSelect() {
  const sel = $('preset-select');
  sel.textContent = '';
  for (const p of presets) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  }
  const custom = document.createElement('option');
  custom.value = '';
  custom.textContent = '自定义（全部手动填写）';
  sel.appendChild(custom);
}

// 弹窗开合统一走这两个：以前 30 多处直接写 classList，改样式要全改一遍
function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
  if (id === 'timeline-modal') journal.closeAlbum();
  if (id === 'image-modal') {
    // 隐藏的原图也会一直持有解码后的位图。关闭时释放引用，并忽略迟到的读取结果。
    imageOpenRequest++;
    $('image-full').removeAttribute('src');
    delete el.dataset.rel;
  }
}

// 记住设置页每个分组的展开状态：否则每次打开只展开第一组，找"上网/数据"要手动点
const GROUPS_KEY = 'ai-child.groups';

function saveGroupState() {
  try {
    const state = {};
    document.querySelectorAll('#settings-modal details.group').forEach((d, i) => {
      const title = ((d.querySelector('summary') || {}).textContent || String(i)).trim();
      state[title] = d.open;
    });
    localStorage.setItem(GROUPS_KEY, JSON.stringify(state));
  } catch (e) { /* 存不了就算了 */ }
}

function restoreGroupState() {
  let state = {};
  try { state = JSON.parse(localStorage.getItem(GROUPS_KEY) || '{}') || {}; } catch (e) { state = {}; }
  document.querySelectorAll('#settings-modal details.group').forEach((d, i) => {
    const title = ((d.querySelector('summary') || {}).textContent || String(i)).trim();
    if (Object.prototype.hasOwnProperty.call(state, title)) d.open = !!state[title];
    else d.open = i === 0; // 第一次打开：只展开第一组
  });
}

// 设置窗按区块回填：一个函数管一块，加新设置项时不用在 60 行里找位置
function fillSettingsForm(s) {
  restoreGroupState();
  fillProviderForm(s);
  fillBehaviorForm(s);
  fillDiaryForm(s);
  fillFileForm(s);
  fillWebForm(s);
  fillAvatarForm(s);
  fillPetForm(s);
  fillQuietForm(s);
  fillImageForm(s);
  $('set-audio-mode').value=s.audio?.mode || 'chat';
  $('set-audio-port').value=s.audio?.port ?? 8080;
  updateAudioForm();
  fillComfortForm(s);
  priorityEditor.load(s);
  fillBackupInfo(s);
}

function updateAudioForm(){
  const input=$('set-audio-port');
  input.disabled=$('set-audio-mode').value!=='midasheng';
  input.closest('.field-row').classList.toggle('hidden',input.disabled);
}
$('set-audio-mode').onchange=updateAudioForm;

function fillProviderForm(s) {
  providers = s.providers.map(p => Object.assign({}, p));
  activeId = s.active;
  renderProviderList();
}

const comfortBoxes = [...document.querySelectorAll('#comfort-group [data-extra]')];
const intentBoxes = [...document.querySelectorAll('#intent-group [data-intent]')];
let presetsComfort;
function updateComfort() {
  const count=comfortBoxes.filter(el=>el.checked).length;
  $('intent-status').textContent=$('comfort-enabled').checked ? '（'+intentBoxes.filter(el=>el.checked).length+' / '+intentBoxes.length+'）' : '（已暂停）';
  $('comfort-status').textContent=$('comfort-enabled').checked ? '已选 '+count+' / '+comfortBoxes.length : '已暂停';
  $('comfort-budget').disabled=!$('comfort-limited').checked;
  const mode=presetsComfort[$('comfort-mode').value];
  $('comfort-mode-info').textContent='近期对话最多扩至 '+mode.history+' 字，精细画稿 '+mode.art+' token，独处想法间隔至少 '+mode.interval/60+' 小时。';
  const cfg={visionProviderId:$('set-image-vision-provider').value,providerId:$('set-image-provider').value};
  $('comfort-target').textContent=priorityEditor.value().vision?.length===0 ? '图片识别已暂停，请重新选择看图服务商。' : $('set-image-vision').checked ?
    '画后检查和共创看图共用看图服务「'+visionRecipient(providers,cfg)+'」。' : '看图已关闭，画后检查和共创看图暂不发送图片。';
}
function fillComfortForm(s) {
  presetsComfort=s.comfortModes;
  const c=s.comfort || {};
  $('comfort-enabled').checked=!!c.enabled;
  $('comfort-mode').value=c.mode || 'comfort';
  $('comfort-limited').checked=c.limited!==false;
  $('comfort-budget').value=c.budget || presetsComfort[$('comfort-mode').value].budget;
  for (const el of comfortBoxes) el.checked=!!c.flags?.[el.dataset.extra];
  for (const el of intentBoxes) el.checked=!!s.intent?.[el.dataset.intent];
  $('comfort-spent').textContent='今日增强用量约 '+(s.comfortSpent || 0).toLocaleString()+' token';
  updateComfort();
}
function comfortSettings() {
  return {mode:$('comfort-mode').value,enabled:$('comfort-enabled').checked,
    limited:$('comfort-limited').checked,budget:Number($('comfort-budget').value),
    flags:Object.fromEntries(comfortBoxes.map(el=>[el.dataset.extra,el.checked]))};
}
for (const id of ['intent-all','intent-none']) $(id).addEventListener('click',()=>{
  const on=id==='intent-all';
  if (on) $('comfort-enabled').checked=true;
  for (const el of intentBoxes) el.checked=on;
  updateComfort();
});
for (const id of ['comfort-all','comfort-none']) $(id).addEventListener('click',()=>{
  const on=id==='comfort-all';
  $('comfort-enabled').checked=on;
  for (const el of comfortBoxes) el.checked=on;
  updateComfort();
});
$('comfort-group').addEventListener('change',e=>{
  if(e.target.id==='comfort-mode') $('comfort-budget').value=presetsComfort[e.target.value].budget;
  if((e.target.dataset.extra || e.target.dataset.intent) && e.target.checked) $('comfort-enabled').checked=true;
  updateComfort();
});
for (const id of ['set-image-vision','set-image-vision-provider','set-image-provider'])
  $(id).addEventListener('change',updateComfort);

function fillBehaviorForm(s) {
  $('set-resident').checked = s.resident;
  $('set-low-memory').checked = !!s.lowMemory;
  $('set-sleep').checked = !!s.sleepWhenHidden;
  $('set-acceleration').checked = s.hardwareAcceleration !== false;
  $('set-proactive').checked = s.proactive;
  $('set-proactive-minutes').value = s.proactiveMinutes || 15;
  $('set-reflect').value = s.reflectEvery;
  $('set-prompt-max').value = (s.prompt && s.prompt.maxChars) || 3600;
  $('set-speech-preference').value = s.prompt?.speechPreference || '';
  $('set-prompt-window').value = (s.prompt && s.prompt.windowChars) || 8000;
}

function fillDiaryForm(s) {
  $('set-diary').checked = !!(s.diary && s.diary.enabled);
  $('set-diary-hour').value = s.diary?.hour ?? 22;
  $('set-diary-min').value = (s.diary && s.diary.minMessages) || 70;
}

function fillFileForm(s) {
  $('set-fileaccess').checked = !!(s.fileAccess && s.fileAccess.enabled);
  $('set-file-maxkb').value = (s.fileAccess && s.fileAccess.maxKB) || 50;
  autonomousDirs = Array.isArray(s.fileAccess?.autonomousDirs) ? s.fileAccess.autonomousDirs.slice() : [];
  allowedDirs = (s.fileAccess && Array.isArray(s.fileAccess.allowedDirs)) ? s.fileAccess.allowedDirs.slice() : [];
  renderDirs();
}

// 图片设置：服务商下拉来自当前服务商列表（钥匙复用，不用再填一遍）
function fillProviderOptions(sel, want, emptyLabel) {
  if (!sel) return;
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = emptyLabel;
  sel.appendChild(none);
  for (const p of providers) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  }
  // 空值表示自动选第一家。删除曾指定的大图服务商不能悄悄扩大接收范围。
  if(want && sel.id==='set-image-provider' && !providers.some(p=>p.id===want)){
    const removed=new Option('原服务商已移除，请重新选择',want);
    removed.disabled=true;
    sel.add(removed);
  }
  sel.value=want || '';
  if(sel.selectedIndex<0)sel.value='';
}

function visionRecipient(list, cfg) {
  if (Object.hasOwn(cfg, 'resolvedVisionId')) {
    const resolved = list.find(p => p.id === cfg.resolvedVisionId);
    return resolved ? resolved.name || resolved.id : '服务商不可用';
  }
  const id = cfg.visionProviderId || cfg.providerId;
  const usable = p => !p?.disabled && p?.baseUrl?.trim() && (p.hasKey || p.apiKey?.trim() || isLocal(p.baseUrl));
  const p = id ? list.find(item => item.id === id) : list.find(usable);
  return usable(p) ? (p.name || p.id) : '服务商不可用';
}

function visionAllowed() {
  return !!settings?.image?.vision || (!!pendingImage && $('vision-once').checked);
}

function refreshImageNotice() {
  if (!pendingImage) return;
  if (settings?.image?.vision) $('vision-once').checked = false;
  $('vision-once-label').classList.toggle('hidden', !!settings?.image?.vision);
  $('image-name').textContent = pendingImageName + (visionAllowed()
    ? '（看图服务：' + visionRecipient(settings.providers, settings.image || {}) + '）' : '（默认仅本机）');
}
$('vision-once').addEventListener('change', refreshImageNotice);

function refreshImageOptions() {
  const draw = $('set-image-provider'), vision = $('set-image-vision-provider');
  fillProviderOptions(draw, draw.value, '（用第一家能用的）');
  const paused=priorityEditor.value().vision?.length===0;
  fillProviderOptions(vision, vision.value, paused?'（已暂停，请在优先级中重新选择）':'（默认：' + visionRecipient(providers, { providerId:draw.value }) + '）');
}
$('set-image-provider').addEventListener('change', refreshImageOptions);
$('provider-list').addEventListener('change', e => {
  if (!e.target.matches('.p-name,.p-url,.p-key,.p-model')) return;
  syncProvidersFromDOM();
  priorityEditor.render();
});

function showDrawingOptions() {
  const pixel = $('set-draw-mode').value !== 'image';
  for (const id of ['set-image-provider','set-image-model','set-image-size']) $(id).closest('.field-row').classList.toggle('hidden', pixel);
  $('pixel-hint').classList.toggle('hidden', !pixel);
  $('set-pixel-provider').closest('.field-row').classList.toggle('hidden', !pixel);
}
$('set-draw-mode').addEventListener('change', showDrawingOptions);
function fillImageForm(s) {
  const i = (s && s.image) || {};
  $('set-draw-mode').value = i.drawMode === 'image' ? 'image' : i.pixelSize === 512 ? 'pixel512' : 'pixel';
  showDrawingOptions();
  $('set-image-enabled').checked = i.enabled === true;
  fillProviderOptions($('set-image-provider'), i.providerId, '（用第一家能用的）');
  $('set-image-model').value = i.model || '';
  $('set-image-size').value = i.size || '1024x1024';
  $('set-image-auto').checked = i.autonomous === true;
  $('set-image-daily').value = i.maxPerDay == null ? 2 : i.maxPerDay;
  $('set-image-vision').checked = i.vision === true;
  $('set-image-review-drafts').checked = i.reviewDrafts === true;
  fillProviderOptions($('set-image-vision-provider'), i.visionProviderId, '（默认：' + visionRecipient(providers, { providerId:i.providerId }) + '）');
  $('set-image-vision-model').value = i.visionModel || '';
}

function fillBackupInfo(s) {
  const b = (s && s.backup) || {};
  $('set-backup-keep').value = b.keep || 14;
  $('set-backup-every').value = b.everyHours || 6;
  $('set-backup-mirror').checked = b.mirror !== false;
  $('backup-info').textContent = '备份：启动时一份 + 每 ' + (b.everyHours || 6) + ' 小时一份，留 '
    + (b.keep || 14) + ' 天；另存一份到 ' + (b.mirrorPath || '（未配置）')
    + '。备份文件里包含 settings.json（钥匙也在里面，正常是加密的），别把备份文件夹直接发给别人。'
    + '托盘右键还有"现在备份一份"。';
}

function fillWebForm(s) {
  const w = s.web || {};
  $('set-web').checked = !!w.enabled;
  $('set-web-auto').checked = !!w.autonomous;
  $('set-web-provider').value = w.provider || 'bing';
  updateSearchKeyField(w);
  $('set-web-daily').value = w.maxAutonomousPerDay != null ? w.maxAutonomousPerDay : 3;
  webDomains = Array.isArray(w.allowedDomains) ? w.allowedDomains.slice() : [];
  webDomainsCleared = false; // 刚回填完，还没按过"清除"
  renderWebDomains();
  $('web-test-result').textContent = '';
}

function updateSearchKeyField(web) {
  const selected = $('set-web-provider').value;
  const field = $('set-web-key');
  field.value = '';
  field.disabled = selected === 'bing';
  field.placeholder = field.disabled ? 'Bing 不用填钥匙' :
    selected === web?.provider && web.hasKey ? (web.keyHint || '已保存') + '，留空沿用' : '可以填写这家的钥匙，留空沿用已保存的';
}

$('set-web-provider').addEventListener('change', () => updateSearchKeyField(settings?.web));

function fillAvatarForm(s) {
  $('set-avatar').checked = !!(s.avatar && s.avatar.enabled);
  $('set-avatar-motion').value = s.avatar?.motion || 'system';
  $('set-avatar-style').value = s.avatar?.style==='pixel'?'pixel':'auto';
  $('set-avatar-side').value = (s.avatar && s.avatar.side) || 'right';
  $('set-avatar-size').value = String((s.avatar && s.avatar.size) || 160);
  $('set-avatar-expr').value = (s.avatar && s.avatar.expressionMode) || 'keyword';
}

let petBaseline;
function fillPetForm(s) {
  $('set-pet').checked = !!(s.pet && s.pet.enabled);
  // 旧配置里可能是 240 这种已不在选项里的值，退回“中”，避免下拉空白
  const petSel = $('set-pet-size');
  const curPet = String((s.pet && s.pet.size) || 160);
  petSel.value = Array.from(petSel.options).some(o => o.value === curPet) ? curPet : '160';
  petBaseline = { enabled:$('set-pet').checked, size:petSel.value };
}

function fillQuietForm(s) {
  $('set-quiet').checked = !!(s.quiet && s.quiet.enabled);
  $('set-quiet-from').value = (s.quiet && s.quiet.from) != null ? s.quiet.from : 23;
  $('set-quiet-to').value = (s.quiet && s.quiet.to) != null ? s.quiet.to : 8;
  $('set-mooddrift').checked = !!(s.moodDrift && s.moodDrift.enabled);
  $('set-sulk').checked = !(s.sulk && s.sulk.enabled === false); // 默认开
  $('set-voice').checked = !!(s.voice && s.voice.enabled);
  $('set-voice-rate').value = (s.voice && s.voice.rate) || 1.05;
}

// 设置窗里的列表（允许的文件夹 / 已允许的网站）：样式与交互一样，只是数据源不同
function renderPathList(boxId, list, emptyText, redraw) {
  const box = $(boxId);
  box.textContent = '';
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = emptyText;
    box.appendChild(p);
    return;
  }
  list.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'dir-row';
    const span = document.createElement('span');
    span.textContent = item;
    span.title = item;
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = '移除';
    btn.addEventListener('click', () => { list.splice(i, 1); redraw(); });
    row.appendChild(span);
    row.appendChild(btn);
    box.appendChild(row);
  });
}

function renderDirs() {
  renderPathList('auto-dir-list', autonomousDirs, '尚未授权主动阅读', renderDirs);
  renderPathList('dir-list', allowedDirs, '还没有允许任何文件夹（现在它读不了你电脑上的任何文件）', renderDirs);
}

function renderWebDomains() {
  renderPathList('web-domain-list', webDomains, '还没有允许任何网站（它第一次要读某个站时会问你一次）', renderWebDomains);
}

// 把卡片里当前填写的内容收回到 providers（增删、保存之前都要先做这一步）
function syncProvidersFromDOM() {
  providers = Array.from(document.querySelectorAll('#provider-list .provider-card')).map(card => {
    const old = providers.find(x => x.id === card.dataset.id) || { id: card.dataset.id, hasKey: false };
    return Object.assign({}, old, {
      name: card.querySelector('.p-name').value,
      baseUrl: card.querySelector('.p-url').value,
      apiKey: card.querySelector('.p-key').value, // 界面上刚输入的钥匙；保存后会被清空
      model: card.querySelector('.p-model').value,
      temperature: card.querySelector('.p-temp').value === '' ? '' : Number(card.querySelector('.p-temp').value),
      maxTokens: card.querySelector('.p-maxtokens').value === '' ? '' : Number(card.querySelector('.p-maxtokens').value),
      contextTokens: card.querySelector('.p-ctx').value === '' ? '' : Number(card.querySelector('.p-ctx').value),
      modelList: Array.from(card.querySelectorAll('.p-model-pick option')).map(o => o.value).filter(Boolean) // 刚拉到的模型列表（只在界面上用，不保存）
    });
  });
}

function renderProviderList() {
  const list = $('provider-list');
  list.textContent = '';
  for (const p of providers) list.appendChild(buildProviderCard(p));
}

// 只刷新"哪张是默认"的标记，不碰任何一张卡片的内容。
// 增删、切换默认之后都用它，避免把别的卡片正在输入的光标和刚拉到的模型下拉重建掉。
function markDefaultCards() {
  for (const c of document.querySelectorAll('#provider-list .provider-card')) {
    const on = c.dataset.id === activeId;
    c.classList.toggle('is-default', on);
    const radio = c.querySelector('.radio input');
    if (radio) {
      radio.checked = on;
      radio.disabled=!!providers.find(p=>p.id===c.dataset.id)?.disabled;
    }
  }
}

function buildProviderCard(p) {
  const isDefault = p.id === activeId;
  const card = document.createElement('div');
  card.className = 'provider-card' + (isDefault ? ' is-default' : '');
  card.dataset.id = p.id;
  // 骨架是写死的；名字、地址、钥匙等全部用 .value 填进去，不拼进 HTML
  card.innerHTML = [
    '<div class="provider-head">',
    '  <label class="radio"><input type="radio" name="default-provider"> 默认</label>',
    '  <input class="p-name" type="text" maxlength="40" placeholder="名字">',
    '  <button class="mini p-site">官网</button>',
    '  <button class="mini p-del">删除</button>',
    '</div>',
    '<label>接口地址</label>',
    '<input class="p-url" type="text" placeholder="服务商文档里的接口地址（base URL）">',
    '<label>钥匙（API Key）</label>',
    '<input class="p-key" type="password" autocomplete="off" placeholder="">',
    '<label>模型</label>',
    '<div class="model-row">',
    '  <input class="p-model" type="text" placeholder="手动填写，或点右边按钮获取">',
    '  <select class="p-model-pick hidden"></select>',
    '  <button class="mini p-fetch">获取模型列表</button>',
    '</div>',
    '<div class="param-row">',
    '  <label>温度 <input class="p-temp" type="number" min="0" max="2" step="0.1" placeholder="默认"></label>',
    '  <label>最大回复 <input class="p-maxtokens" type="number" min="0" max="32000" placeholder="默认"></label>',
    '  <label title="这个模型能吃多长的上下文，用来决定能塞多少聊天记录；留空按 8192 算">上下文 <input class="p-ctx" type="number" min="1000" max="2000000" step="1000" placeholder="8192"></label>',
    '  <button class="mini p-test">测试连接</button>',
    '</div>',
    '<span class="p-status"></span>'
  ].join('');

  // 官网链接：按预设 id 或相同接口地址对上号
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '');
  const preset = presets.find(x => x.id === p.id) || presets.find(x => norm(x.baseUrl) && norm(x.baseUrl) === norm(p.baseUrl));
  const siteBtn = card.querySelector('.p-site');
  if (preset && preset.site) card.dataset.site = preset.site; else siteBtn.classList.add('hidden');

  card.querySelector('.radio input').checked = isDefault;
  card.querySelector('.radio input').disabled=!!p.disabled;
  card.querySelector('.p-name').value = p.name || '';
  card.querySelector('.p-url').value = p.baseUrl || '';
  card.querySelector('.p-key').value = p.apiKey || '';
  card.querySelector('.p-key').placeholder = p.hasKey
    ? `${p.keyHint || '已保存'}，留空则不修改`
    : (isLocal(p.baseUrl) ? '本机模型，不用填' : '尚未填写');
  card.querySelector('.p-model').value = p.model || '';
  card.querySelector('.p-temp').value = (p.temperature === '' || p.temperature == null) ? '' : p.temperature;
  card.querySelector('.p-ctx').value = (p.contextTokens === '' || p.contextTokens == null) ? '' : p.contextTokens;
  card.querySelector('.p-maxtokens').value = (p.maxTokens === '' || p.maxTokens == null) ? '' : p.maxTokens;
  if (Array.isArray(p.modelList) && p.modelList.length) fillModelPick(card.querySelector('.p-model-pick'), p.modelList);
  return card;
}

// 把拉到的模型填进真正的下拉框（第一项是占位提示，不对应任何模型）
// 不用输入框自带的"下拉提示"：那种提示只显示包含输入框现有文字的选项，会漏掉大部分模型
function fillModelPick(select, models) {
  select.textContent = '';
  select.add(new Option('共 ' + models.length + ' 个，点这里选…', ''));
  for (const m of models) select.add(new Option(m, m));
  select.value = '';
  select.classList.remove('hidden');
}

function setCardStatus(card, text, isError) {
  const el = card.querySelector('.p-status');
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}

// 拉取某家可用的模型列表，填进模型下拉框
async function fetchModelsFor(card) {
  const btn = card.querySelector('.p-fetch');
  const baseUrl = card.querySelector('.p-url').value.trim();
  const typed = card.querySelector('.p-key').value.trim();
  const current=()=>card.isConnected && baseUrl===card.querySelector('.p-url').value.trim() &&
    typed===card.querySelector('.p-key').value.trim();
  if (!baseUrl) { setCardStatus(card, '请先填写接口地址', true); return; }
  btn.disabled = true;
  setCardStatus(card, '正在获取…');
  try {
    // 钥匙框留空 = 用这家已保存的钥匙（本机模型则不带钥匙）
    const r = await window.child.listModels({ id: card.dataset.id, baseUrl, apiKey: typed || UNCHANGED });
    if (!current()) return;
    if (!r.ok) throw new Error(r.error);
    if (!r.models.length) { setCardStatus(card, '对方没有返回任何模型，请手动填写模型名', true); return; }
    fillModelPick(card.querySelector('.p-model-pick'), r.models);
    const modelInput = card.querySelector('.p-model');
    if (!modelInput.value.trim()) modelInput.value = r.models[0];
    setCardStatus(card, `拉到 ${r.models.length} 个模型，在右边下拉框里选`);
    card.querySelector('.p-model-pick').focus();
  } catch (e) {
    if(current()) setCardStatus(card, '没拉到：' + friendlyError(e) + '。可以直接手动填写模型名', true);
  } finally {
    if(card.isConnected && !current()) setCardStatus(card,'接口或钥匙已变更，请重新获取模型。');
    btn.disabled = false;
  }
}

function newProviderId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

$('btn-add-provider').addEventListener('click', () => {
  syncProvidersFromDOM();
  const preset = presets.find(x => x.id === $('preset-select').value);
  const taken = new Set(providers.map(p => p.id));
  const id = preset && !taken.has(preset.id) ? preset.id : newProviderId();
  providers.push({
    id,
    name: preset ? preset.name : '',
    baseUrl: preset ? preset.baseUrl : '',
    model: preset ? (preset.model || '') : '',
    apiKey: '',
    hasKey: false
  });
  if (!activeId) activeId = id;
  // 只追加这一张：别的卡片（正在输入的光标、滚动位置、已拉到的模型下拉）全部原样留着
  const card = buildProviderCard(providers[providers.length - 1]);
  $('provider-list').appendChild(card);
  refreshImageOptions();
  priorityEditor.render();
  markDefaultCards(); // 第一家添加时它自动成为默认，标记要跟着走
  card.scrollIntoView({ block: 'nearest' });
  card.querySelector('.p-key').focus();
});

$('provider-list').addEventListener('click', async (e) => {
  const card = e.target.closest('.provider-card');
  if (!card) return;
  if (e.target.classList.contains('p-del')) {
    syncProvidersFromDOM();
    const id = card.dataset.id;
    if (($('set-image-vision-provider').value || settings?.image?.resolvedVisionId)===id)
      $('set-image-vision-model').value='';
    providers = providers.filter(p => p.id !== id);
    if (activeId === id) activeId = priorityEditor.value().global?.find(k=>providers.some(p=>!p.disabled && p.id===k)) || providers.find(p=>!p.disabled)?.id || null;
    // 只摘这一张卡片，别的卡片不重建；删掉默认那家后把新默认的标记刷一遍
    card.remove();
    refreshImageOptions();
    priorityEditor.remove(id);
    markDefaultCards(); // 只是从编辑列表里拿掉，点"保存"才真正生效
  } else if (e.target.classList.contains('p-site')) {
    window.child.openExternal(card.dataset.site);
  } else if (e.target.classList.contains('p-test')) {
    const btn = e.target;
    btn.disabled = true;
    setCardStatus(card, '正在测试（用已保存的设置）…');
    try {
      const r = await window.child.testProvider(card.dataset.id);
      if (r.ok) setCardStatus(card, `通了：${r.ms} 毫秒${r.reply ? '，它回了“' + r.reply + '”' : ''}`);
      else setCardStatus(card, '没通：' + friendlyError(new Error(r.error)), true);
    } catch (err) {
      setCardStatus(card, '测试出错：' + friendlyError(err), true);
    } finally {
      btn.disabled = false;
    }
  } else if (e.target.classList.contains('p-fetch')) {
    await fetchModelsFor(card);
  }
});

$('provider-list').addEventListener('change', (e) => {
  const card = e.target.closest('.provider-card');
  if (!card) return;
  if (e.target.classList.contains('p-model-pick')) {
    // 下拉框里选了哪个模型，就把左边的模型框填成哪个
    if (e.target.value) card.querySelector('.p-model').value = e.target.value;
    syncProvidersFromDOM();
    priorityEditor.render();
    return;
  }
  if (e.target.name !== 'default-provider') return;
  // 先把"刚点的这家"记为默认，再刷标记。以前漏了这一句：代码按旧 activeId
  // 把所有卡片重勾一遍，用户选第二家会被立刻弹回第一家，保存时也仍是旧值。
  const requested=card.dataset.id;
  activeId = requested;
  markDefaultCards();
  priorityEditor.render();
  // 立刻写盘生效。以前只改界面上的单选，必须再点一次"保存"才算数，
  // 直接关掉设置页就又回到原来那家，看起来就是"这个按钮没用"。
  (async () => {
    let saved=false;
    try {
      const r = await window.child.setActiveProvider(requested);
      if (r && r.ok) {
        saved=true;
        if (settings) settings.active = r.active;
        setCardStatus(card, '已设为默认，立刻生效（本页其他改动仍要点保存）', false);
      } else {
        setCardStatus(card, '没切成默认：' + ((r && r.error) || '未知原因'), true);
      }
    } catch (err) {
      setCardStatus(card, '没切成默认：' + friendlyError(err), true);
    } finally {
      if (!saved && card.isConnected && activeId===requested) {
        // 上一次点击也可能还没写盘，回到最后确认成功的默认项。
        activeId=providers.find(p=>p.id===settings.active && !p.disabled)?.id ||
          providers.find(p=>!p.disabled)?.id || null;
        markDefaultCards();
        priorityEditor.render();
      }
    }
  })();
});

// ============ 形象（2D 小人） ============

const chatMotion=createAvatarMotion($('avatar-img'));
let avatarStateCache = null; // 最近一次形象状态（临时表情结束后要回到它）
let avatarSig = '';          // 素材签名：没变就不重新拉那 8MB 的 dataUrl
let lastAvatarCount = null;  // 上次拉到的张数（"重新加载形象"的提示用）
let exprOverride = '';       // 当前临时表情（按回复内容切换）
let exprTimer = null;

function renderAvatar(st) {
  if (st) avatarStateCache = st;
  const panel = $('avatar-panel');
  const img = $('avatar-img');
  const state = avatarStateCache;
  if (!state || !state.enabled || !Object.keys(avatarImgs).length) { chatMotion.stop();panel.classList.add('hidden'); return; }
  const expression=exprOverride || state.expression;
  const item = avatarImgs[expression] || avatarImgs.idle;
  if (!item) { chatMotion.stop();panel.classList.add('hidden'); return; }
  // 同一个 dataUrl 不要重复赋值：重设 src 会触发"更新图像数据"，浏览器重新解码，
  // GIF 会从头播放。桌面小人（pet.js 的 show）一直有这道判等，两处口径要一致。
  if (img.getAttribute('src') !== item.dataUrl) img.src = item.dataUrl;
  img.alt='孩子的样子 · '+item.cn;
  img.classList.toggle('pixel-portrait',!item.fromUser);
  img.classList.toggle('seated',!item.fromUser && expression==='sleepy');
  const h = (state.size || 160) + 'px';
  if (img.style.height !== h) img.style.height = h;
  panel.classList.remove('hidden');
  panel.classList.toggle('left', state.side === 'left');
  panel.classList.toggle('right', state.side !== 'left');
  chatMotion.update(expression,avatarImgs,state.motion);
}

function showAvatarFaces(){
  const gallery=$('avatar-gallery'),grid=$('avatar-faces');
  grid.replaceChildren();
  if(!gallery.open)return;
  for(const [key,item] of Object.entries(avatarImgs)){
    const card=document.createElement('figure'),img=document.createElement('img'),caption=document.createElement('figcaption');
    img.alt='';img.src=item.dataUrl;caption.textContent=item.cn;
    card.title=key+(item.fromUser?' · 自定义':' · 内置');
    card.append(img,caption);grid.append(card);
  }
}
$('avatar-gallery').addEventListener('toggle',showAvatarFaces);
let avatarRequest=0;
async function refreshAvatar(force) {
  const turn=++avatarRequest;
  try {
    const st = await window.child.avatarState();
    if(turn!==avatarRequest)return;
    // 只在素材变动或主动刷新时传输整组图片。
    if (force || !Object.keys(avatarImgs).length || !st.assetsSig || st.assetsSig !== avatarSig) {
      const r = await window.child.avatarAssets();
      if(turn!==avatarRequest)return;
      avatarImgs = r.expressions || {};
      showAvatarFaces();
      avatarSig = r.sig || st.assetsSig || '';
      lastAvatarCount = { total: Object.keys(avatarImgs).length, user: r.userCount || 0 };
    }
    renderAvatar(st);
  } catch (e) {
    if(turn===avatarRequest){chatMotion.stop();$('avatar-panel').classList.add('hidden');}
  }
}

// 点一下她的身体 = 摸头（每天最多加 5 点亲密度，反应句本地生成）
// pop 播完就摘掉：否则 .pop 常驻会把 .talking（说话抖动）和 breathe（呼吸）一直压着不放
$('avatar-frame').addEventListener('animationend', (e) => {
  if (e.animationName === 'avatar-pop') e.target.classList.remove('pop');
});

$('avatar-img').addEventListener('click', async () => {
  const img = $('avatar-frame');
  img.classList.remove('pop');
  void img.offsetWidth;
  if(!img.classList.contains('motion-off'))img.classList.add('pop');
  try {
    const r = await window.child.pat();
    if (r.line) addBubble('note', r.line);
    // pat 已经把当前表情算好返回了，不必再单独问一次主进程
    if (r.expression) renderAvatar(Object.assign({}, avatarStateCache || {}, { expression: r.expression }));
  } catch (e) { /* 点一下没反应也不用报错 */ }
});

// 它说到什么情绪，脸就换成什么，8 秒后回到当前心情
window.child.onExpression((p) => {
  if (!p || !avatarImgs[p.expression]) return;
  exprOverride = p.expression;
  renderAvatar();
  clearTimeout(exprTimer);
  const ms = Math.max(800, Math.min(20000, (p.until || 0) - Date.now()));
  exprTimer = setTimeout(() => { exprOverride = ''; renderAvatar(); }, ms);
});

// 每 30 秒跟着心情换表情；顺带看一眼素材签名（换了新图会自动跟上）
setInterval(() => { if (!document.hidden || !settings?.lowMemory) refreshAvatar(); }, 30000);
document.addEventListener('visibilitychange', () => {
  if (!settings?.lowMemory) return;
  if (document.hidden) { thumbCache.clear(); thumbBytes = 0; }
  else refreshAvatar();
});

// ============ 发消息（流式） ============

let liveBubble = null;
let lastFailedTurn = null; // 只保留最近一次失败的原始消息和附件授权
function canSleepChatWindow() {
  return !!(historyReady && settings?.sleepWhenHidden && !$("listen-text").value && !inputEl.value && !sendBtn.disabled &&
    !window.soundActive?.() && !pendingFile && !pendingImage && !pendingArtworkRef && !readingAttachment && !readingImage &&
    !liveBubble && !lastFailedTurn && !window.speechSynthesis?.speaking && !window.speechSynthesis?.pending &&
    !document.querySelector('.modal:not(.hidden), .reminder-card:not(.done), #rename-bar:not(.hidden), #teach-bar:not(.hidden)') &&
    window.workshopIdle?.());
}

// 流式分片先攒起来，每帧只写一次 DOM
// （实测：逐片写 textContent + 读 scrollHeight，240 片要 9.8ms；按帧合并只要 0.6ms）
let pendingDelta = '';
let flushScheduled = false;
let streamedText = ''; // 这一轮它已经说出来的全文（朗读要用，textContent 里还混着时间戳）

function flushDelta() {
  flushScheduled = false;
  if (!liveBubble || !pendingDelta) return;
  // 追加一个文本节点，而不是 textContent += （后者每次都要把整段文字重新拼一遍，
  // 越长的回复越慢；.meta 时间戳是之后才 append 的，顺序不受影响）
  streamedText += pendingDelta;
  liveBubble.appendChild(document.createTextNode(pendingDelta));
  pendingDelta = '';
  scrollBottom();
}

window.child.onDelta((chunk) => {
  if (!liveBubble) return;
  pendingDelta += chunk;
  if (flushScheduled) return;
  flushScheduled = true;
  requestAnimationFrame(flushDelta);
});

function providerRoute(id) {
  const p = settings?.providers?.find(provider => provider.id === id);
  return JSON.stringify([p?.id || '', p?.baseUrl || '']);
}

function imageRoute() {
  return providerRoute(settings?.image?.resolvedVisionId);
}

function visionGrantKey() {
  const image = settings?.image;
  const provider = settings?.providers?.find(p => p.id === image?.resolvedVisionId);
  return JSON.stringify([imageRoute(), image?.visionModel || provider?.model || '']);
}

function fileRoute() {
  return providerRoute(settings?.active);
}

function approveFileRecipient(turn) {
  if (turn.retryText || turn.retryDrawing || !turn.fileRoute || turn.fileRoute === fileRoute()) return true;
  const [id,url] = JSON.parse(fileRoute());
  if (!id || !url) { addBubble('note','请先选择文件接收方。'); return false; }
  let host;
  try { host = new URL(url).host; } catch { return false; }
  if (!window.confirm('对话服务商已变更。允许将本轮涉及的文件发送给 ' + host + ' 吗？')) return false;
  turn.fileRoute = fileRoute();
  return true;
}

function approveImageRetry(turn) {
  if (!turn.image || !turn.allowVision || turn.retryText || turn.retryDrawing) return true;
  const next = imageRoute();
  if (turn.visionRoute === next) return true;
  const [id, url] = JSON.parse(next);
  if (!id || !url) {
    addBubble('note','看图接收方不可用，请先检查图片设置。');
    return false;
  }
  const name = visionRecipient(settings.providers, settings.image);
  let host;
  try { host = new URL(url).host; } catch { return false; }
  if (!window.confirm('看图接收方已变更。允许把这张图片发给「' + name + '」（' + host + '）吗？')) return false;
  turn.visionRoute = next;
  turn.visionOnce = true;
  return true;
}

function messagePayload(turn) {
  if (turn.retryText) return { retryText:turn.retryText };
  if (turn.retryDrawing) return { retryDrawing:turn.retryDrawing };
  const { text, file, image, imageFingerprint, artworkRef, visionOnce, allowVision, visionRoute } = turn;
  const permission = {visionOnce, allowVision, visionRoute};
  if (artworkRef) return { text:text || '这张画里有什么？', artworkRef, ...permission };
  if (file) return { text, file, fileRoute:turn.fileRoute };
  return image ? { text, image, imageFingerprint, ...permission } : {text, ...permission, fileRoute:turn.fileRoute,...(turn.listening?{listening:true}:{})};
}

// 诊断只保留当前窗口最后一次的分类和计数，不存原文、目录、网址或模型返回内容。
let turnOpener;
function describeTurn(result) {
  const st=result?.stats;
  const detail=$('turn-detail');
  detail.replaceChildren();
  function line(label,value) {
    const row=document.createElement('p'),name=document.createElement('strong');
    name.textContent=label;
    row.append(name,document.createTextNode(value));
    detail.append(row);
  }
  if (st?.totalChars===undefined) {
    const local=['本机提醒','本机时钟','本机小屋','本机助手','本机文件','本机技能本','仅本机','本地画作记录','本机画册','本机自检','本机进度'];
    const kind=!result?.ok?'本轮未完成':local.includes(result.provider)?result.provider:
      result.imageOnly?'生成或展示图片':!result.provider?'仅保存图片':'未收到聊天统计';
    line('处理方式',kind);
    line('对话提示词','本轮没有可用的对话请求统计。');
    const button=$('prompt-size');
    button.textContent='本轮说明';
    delete button.dataset.compact;
    button.title='查看本轮说明';
    return;
  }
  line('处理方式',[st.kind,st.judgment,st.enhanced?'增强上下文':'基础上下文'].filter(Boolean).join(' · '));
  line('话题线索',st.topics?.join('、') || '日常聊天');
  line('发送范围','对话 '+st.windowMessages+' 条，系统提示 '+st.systemChars+' 字。'+
    (st.skillsUsed?'带入了技能本的参考内容。':'')+'输入'+(st.estimatedTokens?'约 ':' ')+st.tokens+' token。');
  const cuts=st.trimmed?.length?'按字数调整了'+st.trimmed.join('、')+'。':'提示词未因字数上限裁剪。';
  line('长度限制',cuts+(st.systemCut?'模型上下文较小，又缩短了系统提示。':'')+
    (st.outputLimit?'回复达到输出上限。':st.unmarkedEnd?'回复缺少结束标记。':''));
}
for(const id of ['prompt-size','turn-open']) $(id).addEventListener('click',()=>{
  turnOpener=$(id);
  if(!$('turn-detail').childElementCount) $('turn-detail').textContent='这个窗口还没有处理过聊天消息。';
  openModal('turn-modal');
  $('turn-close').focus();
});
function closeTurnDetail() {
  closeModal('turn-modal');
  turnOpener?.focus();
}
$('turn-close').addEventListener('click',closeTurnDetail);

function handleRetryResult(turn, result) {
  if (result?.retryText) {
    if (turn.retryText) liveBubble.remove();
    else turn.partialBubble = liveBubble;
    turn.retryText = result.retryText;
    turn.saveOnly = !!result.saveOnly;
    throw new Error(result.reason);
  }
  if (result?.retryDrawing) {
    if (turn.retryDrawing) liveBubble.remove();
    else turn.partialBubble = liveBubble;
    turn.retryDrawing = result.retryDrawing;
    turn.saveOnly = !!result.saveOnly;
    throw new Error(result.reason);
  }
  if (turn.retryText || turn.retryDrawing) turn.partialBubble?.remove();
}

function finishSend(avatarImg) {
  pendingDelta = '';
  flushScheduled = false;
  liveBubble = null;
  sendBtn.disabled = false;
  $('attach-send').disabled = false;
  avatarImg?.classList.remove('talking');
  if (!document.querySelector('.modal:not(.hidden)') &&
      [document.body, inputEl, sendBtn, $('attach-send')].includes(document.activeElement)) inputEl.focus();
}

async function send(textOverride, previousTurn, draw = false, listening = false) {
  if (sendBtn.disabled || readingAttachment || readingImage) return;
  if (typeof textOverride !== 'string' && document.querySelector('.modal:not(.hidden)')) return;
  const fromInput = typeof textOverride !== 'string' && !previousTurn;
  const turn = previousTurn || {
    listening,
    text: (draw ? '画图：' : '') + String(fromInput ? inputEl.value : textOverride).trim(),
    image: fromInput ? pendingImage : '',
    imageFingerprint: fromInput ? pendingImageFingerprint : null,
    imageName: fromInput ? pendingImageName : '',
    artworkRef: fromInput ? pendingArtworkRef : '',
    file: fromInput ? pendingFile : null,
    fileRoute: (fromInput && pendingFile?.route) || fileRoute(),
    visionOnce: fromInput && !!pendingImage && $('vision-once').checked,
    allowVision: visionAllowed(), visionRoute:imageRoute(),
    draft: fromInput ? inputEl.value : null
  };
  const { text, image: imageToSend } = turn;
  if(fromInput && !draw && !turn.file && !imageToSend && !turn.artworkRef &&
     (window.offerWebSound?.(text) || window.offerLocalSound?.(text)))return;
  if (!text && !imageToSend && !turn.file) return;
  if (text.length > 9000) {
    addBubble('note','消息超过 9000 个字符，请分段发送。文字和附件已留在输入区。');
    return;
  }
  if ((turn.file || turn.needsFileApproval) && !approveFileRecipient(turn)) return;
  if (previousTurn && !approveImageRetry(turn)) return;
  followLatest();
  if (fromInput) inputEl.value = '';
  if(listening) { $('listen-text').value=''; setListening(false); }
  if (!previousTurn) {
    const shown = turn.file ? (text ? text + '\n\n' : '') + '附件《' + turn.file.name + '》' : text;
    const userBubble = turn.userBubble = addBubble('user', shown, fmtTime(new Date().toISOString()));
    if (turn.file) clearPendingFile();
    if (imageToSend) {
      const holder = document.createElement('div');
      holder.className = 'chat-img-holder';
      holder.appendChild(imageEl(imageToSend, turn.imageName || '你发的图'));
      userBubble.insertBefore(holder, userBubble.firstChild);
      clearPendingImage();
    }
  }
  lastFailedTurn = null;
  $('retry-bar').classList.add('hidden');
  sendBtn.disabled = true;
  $('attach-send').disabled = true;
  setStatus('busy');
  const avatarImg = $('avatar-frame');
  if (avatarImg) avatarImg.classList.add('talking');

  pendingDelta = '';
  streamedText = '';
  liveBubble = addBubble('assistant', '');
  const startedAt = Date.now();
  try {
    const r = await window.child.sendMessage(messagePayload(turn));
    if(r?.turnId)for(const node of [turn.userBubble,liveBubble,liveBubble.turnImage]) {
      if(node)node.dataset.turnId=r.turnId;
    }
    handleRetryResult(turn, r);
    if (r?.ok && r.view && !document.querySelector('.modal:not(.hidden)')) {
      if(r.view==='album') {
        openTimeline();
        $('growth-album').click();
      } else if(r.view==='living') document.querySelector('[data-room="living"]').click();
    }
    // 回复可能等了很久，用户在此期间输入的下一条草稿要保留。
    try {
      if (turn.draft !== null && !inputEl.value && localStorage.getItem(DRAFT_KEY) === turn.draft) localStorage.removeItem(DRAFT_KEY);
    } catch { /* 当前窗口可能禁用了本地存储 */ }
    flushDelta(); // 把最后几个还没画的字补上
    const provider = r && r.provider;
    describeTurn(r);
    if(r?.ok && ['对话','倾听'].includes(r.stats?.kind) && !turn.file && !imageToSend && !turn.artworkRef) {
      const later=document.createElement('button');
      later.type='button';later.className='mini';later.textContent='留到下次聊';
      later.onclick=()=>{closeTurnDetail();prepareThread(text);};
      $('turn-detail').append(later);
    }
    if (r?.stats?.totalChars !== undefined) {
      const st = r.stats;
      const usage = st.contextTokens ? `（${st.contextPct}% 上下文）` : '';
      const tokenText = st.tokens ? ` · ${st.estimatedTokens ? '约 ' : ''}${st.tokens} tokens${usage}` : '';
      const stats = $('prompt-size');
      stats.textContent = `本次 ${st.totalChars} 字${tokenText}`;
      stats.dataset.compact = st.tokens ? `${st.estimatedTokens ? '≈' : ''}${st.tokens} tokens` : `${st.totalChars} 字`;
      stats.title = '点击查看本轮说明\n' + stats.textContent + '\n' + `${st.model || provider} · 发出的对话 ${st.windowMessages} 条`
        + (st.estimatedTokens ? ' · 输入 token 为估算值' : ' · 输入 token 由服务商返回');
    }
    if(r?.ok && r.silent) {
      liveBubble.remove();
      addBubble('note','它选择安静陪你一会儿。').dataset.turnId=r.turnId;
      setStatus('idle');
      $('retry-bar').classList.add('hidden');
      return;
    }
    if (r?.imageOnly || (r?.ok && !provider && imageToSend && !text)) {
      liveBubble.remove();
      setStatus('idle');
      $('retry-bar').classList.add('hidden');
      return;
    }
    if (!liveBubble.textContent.trim()) liveBubble.textContent = '……';
    if (streamedText.trim()) speak(streamedText);
    window.addSoundInvite?.(liveBubble,liveBubble.textContent);
    setMeta(liveBubble, `${fmtTime(new Date().toISOString())} · ${provider} · ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
      + (r?.stats?.outputLimit ? ' · 达到输出上限，回复可能没说完' : r?.stats?.unmarkedEnd ? ' · 未收到明确结束标记' : ''));
    scrollBottom();
    setStatus('idle');
    $('retry-bar').classList.add('hidden');
  } catch (e) {
    flushDelta();
    describeTurn(null);
    if (liveBubble && !liveBubble.textContent.trim()) liveBubble.remove();
    addBubble('note', '它刚才没接上话——' + friendlyError(e) + '。');
    // 点名读取由主进程解析。只有确实找到附件并且接收方变化才要求重新授权。
    if (String(e?.message || e).includes('文件接收方已变更')) turn.needsFileApproval = true;
    lastFailedTurn = turn;
    const label = turn.saveOnly ? '只保存已生成的回复，不重新请求模型' :
      turn.retryText ? '只重试回复，不重复创建提醒' : turn.retryDrawing ? '只重试配文' :
      text.slice(0, 40) || turn.file?.name || turn.imageName || '图片';
    $('retry-info').textContent = '上一条没发成功：' + label;
    $('retry-bar').classList.remove('hidden');
    setStatus('error');
    setTimeout(() => { if (!sendBtn.disabled && lastFailedTurn === turn) setStatus('idle'); }, 800);
  } finally {
    finishSend(avatarImg);
  }
}

$('btn-undo-chat').onclick=async()=>{
  const btn=$('btn-undo-chat');
  if(!historyReady || sendBtn.disabled || readingImage || readingAttachment)return;
  const listen=$('listen-text');
  if(inputEl.value || listen.value || pendingFile || pendingImage || pendingArtworkRef || lastFailedTurn) {
    addBubble('note','请先处理输入框中的草稿、附件或失败的消息，再撤销上一轮。');
    return;
  }
  btn.disabled=sendBtn.disabled=inputEl.readOnly=listen.readOnly=true;
  try {
    const result=await window.child.undoChat();
    if(!result)return;
    for(const el of Array.from(messagesEl.children)) {
      if(result.ids.includes(el.dataset.messageId) || result.ids.includes(el.dataset.turnId)) {
        stopWatchingThumbs(el);
        el.remove();
      }
    }
    // 单行 input 会静默删掉换行，整段讲述应回到倾听框。
    const multiline=/[\r\n]/.test(result.text);
    const target=multiline?listen:inputEl;
    target.value=result.text;
    target.dispatchEvent(new Event('input'));
    if(multiline===$('listen-panel').classList.contains('hidden'))setListening(multiline);
    $('turn-detail').replaceChildren();
    $('prompt-size').textContent='本轮说明';
    $('prompt-size').title='最近一轮已撤销';
    delete $('prompt-size').dataset.compact;
    addBubble('note','已撤销最近一轮聊天。');
  } catch(err) {addBubble('note',err.message.split('Error: ').at(-1));}
  finally {
    btn.disabled=sendBtn.disabled=inputEl.readOnly=listen.readOnly=false;
    ($('listen-panel').classList.contains('hidden')?inputEl:listen).focus();
  }
};
// 直接挂 send 会把 click 事件当成要发的内容。
$('btn-draw').addEventListener('click', () => {
  if (sendBtn.disabled) return;
  if (!settings?.image?.enabled) { addBubble('note', '请在设置 → 图片中打开画图。'); return; }
  if (pendingImage || pendingFile || readingAttachment || readingImage) { addBubble('note', '画图使用文字描述，请先发送或撤掉当前附件。'); return; }
  if (!inputEl.value.trim()) { addBubble('note', '在输入框写下想画的内容，再点「画图」。'); inputEl.focus(); return; }
  send(undefined, undefined, true);
});
function setListening(on) {
  window.child.workshop.story('listening',{active:on}).catch(()=>addBubble('note','主动聊天状态暂时未同步。'));
  $('listen-panel').classList.toggle('hidden',!on);
  $('btn-listen').setAttribute('aria-pressed',String(on));
  document.querySelector('footer .composer').classList.toggle('hidden',on);
  const area=$('listen-text');
  $('listen-count').textContent=area.value.length+' / 9000 · 暂存本窗口';
  (on?area:inputEl).focus();
}
$('btn-listen').onclick=()=>setListening($('listen-panel').classList.contains('hidden'));
$('listen-exit').onclick=()=>setListening(false);
$('listen-text').oninput=()=>{$('listen-count').textContent=$('listen-text').value.length+' / 9000 · 暂存本窗口';};
$('listen-clear').onclick=()=>{
  if(!$('listen-text').value || confirm('清空还没送出的讲述？')) { $('listen-text').value=''; setListening(true); }
};
$('listen-finish').onclick=()=>{
  const text=$('listen-text').value.trim();
  if(!text || sendBtn.disabled) return;
  if(pendingImage || pendingFile || pendingArtworkRef) return addBubble('note','倾听只收文字，请先处理附件。');
  send(text,undefined,false,true);
};
$('listen-later').onclick=()=>prepareThread($('listen-text').value);
function prepareThread(text) {
  if($('topic-text').value.trim() && !confirm('替换续聊便签里尚未保存的草稿？')) return;
  $('topic-text').value=text.trim().split(/\n/).at(-1).slice(0,240);
  $('topic-thread').checked=true;
  $('topic-proactive').checked=false;
  document.querySelector('[data-room="topics"]').click();
}
sendBtn.addEventListener('click', () => send());
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) send();
});

// 草稿保留：没发出去的话不会因为关窗/重启而丢
$('retry-send').addEventListener('click', async () => {
  if (lastFailedTurn) await send(undefined, lastFailedTurn);
});
$('retry-dismiss').addEventListener('click', () => {
  lastFailedTurn = null;
  $('retry-bar').classList.add('hidden');
});
inputEl.addEventListener('input', () => {
  try { localStorage.setItem(DRAFT_KEY, inputEl.value); } catch (e) { /* 存不了就算了 */ }
});

// 手选与拖入复用同一个本地预览。点“送出”或按回车才会进入聊天。

function clearPendingFile() {
  attachmentRevision++;
  readingAttachment = false;
  pendingFile = null;
  $('attach-info').textContent = '';
  $('attach-preview').textContent = '';
  $('attach-details').open = false;
  $('attach-bar').classList.add('hidden');
}

function showPendingFile(){
  const f=pendingFile;
  const recipient=settings.providers.find(p=>p.id===settings.active)?.name || '当前对话服务商';
  $('attach-info').textContent='《'+f.name+'》 · '+(f.truncated?'节选 ':'')+f.content.length+' 字 · 送出后交给 '+recipient;
  $('attach-preview').textContent=f.content;
  $('attach-details').classList.remove('hidden');
  $('attach-bar').classList.remove('hidden');
}

function stageSoundDescription(content){
  if(sendBtn.disabled || readingAttachment || readingImage || pendingFile || pendingImage || pendingArtworkRef ||
     !$('listen-panel').classList.contains('hidden')){
    window.alert('请先处理正在发送的消息、附件或倾听草稿，再分享声音。');
    return false;
  }
  pendingFile={name:'声音识别结果（仅文字）',content,route:fileRoute(),soundResult:true};
  showPendingFile();
  $('attach-details').open=true;
  return true;
}

async function previewAttachment(load) {
  if (readingImage) clearPendingImage();
  const revision = ++attachmentRevision;
  readingAttachment = true;
  $('attach-info').textContent = '正在本机读取文件…';
  $('attach-details').classList.add('hidden');
  $('attach-bar').classList.remove('hidden');
  try {
    const r = await load();
    if (revision !== attachmentRevision) return;
    if (!r || r.canceled) return;
    if (!r.ok) { addBubble('note', '没读成——' + (r.reason || '未知原因')); return; }
    if (r.dataUrl) { await setPendingImage(r.dataUrl, r.name); return; }
    if (!r.content?.trim()) { addBubble('note', '文件里没有可发送的文字。'); return; }
    clearPendingImage();
    pendingFile = { route:fileRoute(), name: r.name, content: r.content, truncated: !!r.truncated };
  } catch (e) {
    if (revision === attachmentRevision) addBubble('note', '读文件出错——' + friendlyError(e));
  } finally {
    if (revision === attachmentRevision) {
      readingAttachment = false;
      if (pendingFile) showPendingFile();
      else clearPendingFile();
    }
  }
}

$('btn-read-file').addEventListener('click', () => previewAttachment(() => window.child.pickFile()));
window.child.onFileDrop(load => {
  if (!document.querySelector('.modal:not(.hidden)')) return previewAttachment(load);
});
$('attach-send').addEventListener('click', () => send());
$('attach-cancel').addEventListener('click', clearPendingFile);

// ============ 主动冒泡 ============

// 系统提示（钥匙将明文保存之类）：不算它说的话，直接一条灰条
window.child.onNote((msg) => { addBubble('note', '⚠ ' + msg); });

function appendProactive(msg, aloud) {
  if (msg && typeof msg === 'object') {
    const existing = msg.archiveId && Array.from(messagesEl.children).find(el => el.dataset.messageId === msg.archiveId);
    if (existing && !msg.restoredTurn) return;
    const bubble = bubbleForMessage(msg);
    if (existing) {
      stopWatchingThumbs(existing);
      existing.replaceWith(bubble);
    } else messagesEl.insertBefore(bubble, msg.restoredTurn && liveBubble?.parentNode === messagesEl ? liveBubble : null);
    trimBubbles();
    scrollBottom();
    if (aloud && !msg.restoredTurn) speak(msg.content);
    return;
  }
  if (typeof msg === 'string' && msg.startsWith('⚠ ')) { addBubble('note', msg); return; } // 系统提醒（如钥匙将明文保存）不算它说的话
  if (sendBtn.disabled && liveBubble) {
    // 正在流式回复中，插一条系统提示避免和输入混排
    addBubble('note', '它刚刚还在自己嘀咕了一句：' + msg);
  } else {
    addBubble('assistant', msg, '它自己找你说的');
    if (aloud) speak(msg);
  }
}

window.child.onProactive((msg) => {
  if (!historyReady) earlyProactive.push(msg);
  else appendProactive(msg, true);
});

// ============ 取名（内联输入，替代 Electron 不支持的 prompt） ============

function showChildName(name) {
  $('child-name').textContent = name;
  $('child-name').title = name;
  $('btn-rename').querySelector('span').textContent = '改名';
  $('btn-rename').title = '修改名字';
}

function openRenameBar() {
  const bar = $('rename-bar');
  const cur = $('child-name').textContent;
  const input = $('rename-input');
  input.value = $('child-name').title ? cur : '';
  bar.classList.remove('hidden');
  input.focus();
  input.select();
}

function closeRenameBar() {
  $('rename-bar').classList.add('hidden');
  $('rename-input').value = '';
}

let renameVersion=0;
async function submitRename() {
  const name = $('rename-input').value.trim().slice(0, 20);
  if (!name) { closeRenameBar(); return; }
  closeRenameBar();
  const version=++renameVersion;
  setStatus('busy');
  try {
    const r = await window.child.setName(name);
    if (version===renameVersion && r.ok) {
      showChildName(name);
      if (r.reaction) addBubble('assistant', r.reaction, '它记住了自己的名字');
    }
  } catch (e) {
    if(version===renameVersion) addBubble('note', '取名没成功——' + friendlyError(e));
  } finally {
    if(version===renameVersion) setStatus('idle');
  }
}

$('btn-rename').addEventListener('click', openRenameBar);
$('rename-ok').addEventListener('click', submitRename);
$('rename-cancel').addEventListener('click', closeRenameBar);
$('rename-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) submitRename();
  if (e.key === 'Escape') closeRenameBar();
});

// ============ 设置弹窗 ============

$('btn-settings').addEventListener('click', () => {
  if (settings) fillSettingsForm(settings); // 每次打开都回到上次保存的样子
  openModal('settings-modal');
  $('comfort-notes').textContent='暂无记录';
  window.child.getState('comfort').then(data=>{
    $('comfort-spent').textContent='今日增强用量约 '+data.spent.toLocaleString()+' token';
    $('comfort-notes').textContent=data.notes.join('\n') || '暂无记录';
  }).catch(()=>{ $('comfort-notes').textContent='暂时无法刷新'; });
  const baseline = petBaseline;
  window.child.getState('pet').then(({settings:latest}) => {
    if (baseline !== petBaseline || $('settings-modal').classList.contains('hidden')) return;
    if ($('set-pet').checked === baseline.enabled && $('set-pet-size').value === baseline.size) {
      settings.pet = latest.pet;
      fillPetForm(latest);
    }
  }).catch(e => console.warn('无法刷新小人设置', e.message));
});
$('btn-close-settings').addEventListener('click', () => { saveGroupState(); closeModal('settings-modal'); });
$('banner-link').addEventListener('click', (e) => {
  e.preventDefault();
  window.child.openExternal('https://agnes-ai.cn'); // 国内节点；外链白名单只放行预设里登记过的域名
});

$('btn-refresh-avatar').addEventListener('click', async () => {
  await refreshAvatar(true);
  const c = lastAvatarCount || { total: 0, user: 0 };
  addBubble('note', c.total ? `形象已重新加载：共 ${c.total} 张，其中你自己的图 ${c.user} 张` : '没读到形象图，请检查安装文件');
});

async function addReadDir(autonomous) {
  try {
    const r = await window.child.pickDir();
    if (!r || !r.ok) return;
    const list = autonomous ? autonomousDirs : allowedDirs;
    if (autonomous && (/^[a-z]:[\\/]?$/i.test(r.dir) || /^\\\\[^\\]+\\[^\\]+[\\]?$/.test(r.dir))) {
      addBubble('note', '请选择专门分享的子文件夹。'); return;
    }
    if (autonomous && list.length >= 12) { addBubble('note', '最多可添加 12 个主动阅读文件夹。'); return; }
    if (!list.includes(r.dir)) list.push(r.dir);
    renderDirs();
  } catch (e) {
    addBubble('note', '添加文件夹失败——' + friendlyError(e));
  }
}
$('btn-add-dir').addEventListener('click', () => addReadDir(false));
$('btn-add-auto-dir').addEventListener('click', () => addReadDir(true));

// 上网：试一下搜索（用已保存的设置，所以要先点保存）
$('btn-test-web').addEventListener('click', async () => {
  const el = $('web-test-result');
  const q = String($('set-web-test-q').value || '').trim();
  if (!q) { el.textContent = '先填个搜索词'; return; }
  el.textContent = '正在搜…';
  try {
    const r = await window.child.webSearch(q);
    if (!r || !r.ok) { el.textContent = '没搜成：' + ((r && r.reason) || '未知原因'); return; }
    el.textContent = `通了：${r.provider} 返回 ${r.items.length} 条 —— ` + r.items.map(i => i.title).join(' / ').slice(0, 90);
  } catch (e) {
    el.textContent = '出错：' + friendlyError(e);
  }
});
$('btn-clear-web-domains').addEventListener('click', () => {
  webDomains = [];
  webDomainsCleared = true;
  renderWebDomains();
  $('web-test-result').textContent = '已清空，点"保存"后才生效';
});

// 手动写一篇日记 / 导出
$('btn-write-diary').addEventListener('click', async () => {
  try {
    const r = await window.child.writeDiaryNow();
    addBubble('note', r.ok ? `日记写好了：${r.date}《${r.title}》` : (r.reason || '日记没写成，请稍后再试。'));
  } catch (e) {
    addBubble('note', '写日记出错——' + friendlyError(e));
  }
});

async function doExport(kind) {
  try {
    const r = await window.child.exportData(kind);
    if (!r || (r.ok !== true)) {
      if (r && r.canceled) return;
      addBubble('note', '导出失败——' + ((r && (r.reason || r.error)) || '未知原因'));
      return;
    }
    addBubble('note', '已导出到：' + r.path);
  } catch (e) {
    addBubble('note', '导出出错——' + friendlyError(e));
  }
}
$('btn-export-chat').addEventListener('click', () => doExport('chat'));
$('btn-export-diary').addEventListener('click', () => doExport('diary'));

// 输入框清空 = 没填（回退默认），不能当成 0 传给后台：0 现在是合法值（0 点、0 张），
// 传 0 会被钳成最小值而不是默认值——"把格子擦干净想用回默认"反而被钉在最小。
// 只用在字数上限两格；别的数字框仍按各自的默认值处理，行为不变。
function numOrUndef(v) {
  const t = String(v == null ? '' : v).trim();
  return t === '' ? undefined : Number(t);
}

// 设置页当前值 → 要提交的对象。加设置项只改这里（和 index.html），保存回调只管提交与刷新。
function collectSettings() {
  return {
    active: activeId,
    routes: priorityEditor.value(),
    audio: {mode:$('set-audio-mode').value,port:Number($('set-audio-port').value)},
    comfort: comfortSettings(),
    intent: Object.fromEntries(intentBoxes.map(el=>[el.dataset.intent,el.checked])),
    resident: $('set-resident').checked,
    lowMemory: $('set-low-memory').checked,
    sleepWhenHidden: $('set-sleep').checked,
    hardwareAcceleration: $('set-acceleration').checked,
    proactive: $('set-proactive').checked,
    proactiveMinutes: Number($('set-proactive-minutes').value),
    reflectEvery: Number($('set-reflect').value),
    prompt: {
      maxChars: numOrUndef($('set-prompt-max').value),
      windowChars: numOrUndef($('set-prompt-window').value),
      speechPreference: $('set-speech-preference').value
    },
    diary: { enabled: $('set-diary').checked, hour: Number($('set-diary-hour').value), minMessages: Number($('set-diary-min').value) },
    quiet: { enabled: $('set-quiet').checked, from: Number($('set-quiet-from').value), to: Number($('set-quiet-to').value) },
    moodDrift: { enabled: $('set-mooddrift').checked },
    sulk: { enabled: $('set-sulk').checked },
    image: {
      drawMode: $('set-draw-mode').value === 'image' ? 'image' : 'pixel',
      pixelSize: $('set-draw-mode').value === 'pixel512' ? 512 : 256,
      enabled: $('set-image-enabled').checked,
      providerId: $('set-image-provider').value,
      model: $('set-image-model').value,
      size: $('set-image-size').value,
      autonomous: $('set-image-auto').checked,
      maxPerDay: Number($('set-image-daily').value),
      vision: $('set-image-vision').checked,
      reviewDrafts: $('set-image-review-drafts').checked,
      visionProviderId: $('set-image-vision-provider').value,
      visionModel: $('set-image-vision-model').value
    },
    backup: {
      enabled: true,
      keep: Number($('set-backup-keep').value) || 14,
      everyHours: Number($('set-backup-every').value) || 6,
      mirror: $('set-backup-mirror').checked
    },
    voice: { enabled: $('set-voice').checked, rate: Number($('set-voice-rate').value) || 1.05 },
    avatar: { enabled: $('set-avatar').checked, style: $('set-avatar-style').value, motion: $('set-avatar-motion').value, side: $('set-avatar-side').value, size: Number($('set-avatar-size').value), expressionMode: $('set-avatar-expr').value },
    pet: {
      ...($('set-pet').checked !== petBaseline.enabled ? { enabled:$('set-pet').checked } : {}),
      ...($('set-pet-size').value !== petBaseline.size ? { size:Number($('set-pet-size').value) } : {})
    },
    fileAccess: { enabled: $('set-fileaccess').checked, allowedDirs, autonomousDirs, maxKB: Number($('set-file-maxkb').value) },
    web: {
      enabled: $('set-web').checked,
      autonomous: $('set-web-auto').checked,
      provider: $('set-web-provider').value,
      searchKey: ($('set-web-key').value.trim()) ? $('set-web-key').value.trim() : UNCHANGED,
      maxAutonomousPerDay: Number($('set-web-daily').value),
      allowedDomains: webDomains,
      removedDomains: (settings?.web?.allowedDomains || []).filter(host => !webDomains.includes(host)),
      domainsReset: webDomainsCleared // true = 你按了清除，真的整个换掉；false = 与现有值并集
    },
    // 整个对象透传：字段白名单只在后台 sanitizeProviders 一处维护。
    // 以前这里是手工列的清单，加一个字段忘了加就"界面能填、保存不上"（contextTokens 就踩过）
    providers: providers.map(p => Object.assign({}, p, {
      temperature: p.temperature === '' || p.temperature == null ? '' : p.temperature,
      maxTokens: p.maxTokens === '' || p.maxTokens == null ? '' : p.maxTokens,
      contextTokens: p.contextTokens === '' || p.contextTokens == null ? '' : p.contextTokens,
      apiKey: (p.apiKey && p.apiKey.trim()) ? p.apiKey.trim() : UNCHANGED // 留空 = 沿用这家已保存的钥匙
    }))
  };
}

$('btn-save-settings').addEventListener('click', async () => {
  syncProvidersFromDOM();
  const s = collectSettings();
  const port=$('set-audio-port');
  if(!port.checkValidity()){
    port.closest('details').open=true;
    port.reportValidity();
    return;
  }
  if(s.comfort.limited && !$('comfort-budget').reportValidity()) return;
  if(s.comfort.limited && !s.comfort.budget) {
    $('comfort-group').open=true;
    $('comfort-budget').focus();
    return;
  }
  let r;
  try {
    // 只有"保存本身失败"才叫没保存上
    const nextVision=s.image.visionProviderId || s.image.providerId || providers.find(p=>
      !p.disabled && p.baseUrl && (p.hasKey || p.apiKey || isLocal(p.baseUrl)))?.id;
    const oldVision=settings.image?.resolvedVisionId;
    const address=list=>list.find(p=>p.id===nextVision)?.baseUrl?.trim();
    if(s.routes.vision?.length!==0 && s.image.vision && settings.image?.vision && oldVision &&
        nextVision && (nextVision!==oldVision || address(providers)!==address(settings.providers))) {
      const name=visionRecipient(providers,s.image);
      if(!confirm(name==='服务商不可用'?'看图服务商不可用。重新选择前，看图、画后检查和共创看图都将暂停。确认保存？':
        '看图服务将改为「'+name+'」。已开启的画后检查和共创看图也会使用它，确认保存？'))return;
    }
    r = await window.child.saveSettings(s);
  } catch (e) {
    addBubble('note', '设置没保存上——' + friendlyError(e));
    return;
  }
  // 到这里磁盘上已经存好了：后面只是刷新界面，失败不能再提示"没保存上"
  try {
    const state = await window.child.getState('settings');
    const previousVision = visionGrantKey();
    settings = state.settings;
    if(!settings.voice?.enabled) {
      speechVersion++;
      window.speechSynthesis?.cancel();
    }
    // 这一次的授权只给勾选时显示的看图服务。改名等无关设置不影响它。
    if (previousVision !== visionGrantKey()) $('vision-once').checked = false;
    if (settings.lowMemory) { thumbCache.clear(); thumbBytes = 0; }
    fillSettingsForm(settings);
    refreshImageNotice();
    closeModal('settings-modal');
    await refreshAvatar(); // 设置变了：素材签名没变就不会重复拉图片
  } catch (e) {
    addBubble('note', '设置已经保存了，只是界面没刷新成功（' + friendlyError(e) + '），重开设置页看看。');
    return;
  }
  const issue=updateChatBanner(r.ready);
  addBubble('note',r.ready?'配置已保存。跟它打个招呼吧。':'配置已保存。'+(issue || '还没有能用的服务商，请填写钥匙或使用本机模型。'));
});

// ============ 朗读（系统自带语音，离线） ============

let speechVersion=0;
function localVoice(synth) {
  const voices=synth.getVoices().filter(v=>v.localService===true && /^(zh|cmn)(?:[-_]|$)/i.test(v.lang));
  return voices.find(v=>/^zh[-_]CN$/i.test(v.lang)) || voices[0];
}

// Electron 首次枚举可能先返回空列表，甚至在真正加载前先发一次空通知。
function waitForVoice(synth) {
  return new Promise(resolve=>{
    const finish=voice=>{
      clearTimeout(timer);
      synth.removeEventListener('voiceschanged',changed);
      resolve(voice);
    };
    const changed=()=>{
      const voice=localVoice(synth);
      if(voice) finish(voice);
    };
    const timer=setTimeout(()=>finish(localVoice(synth)),1800);
    synth.addEventListener('voiceschanged',changed);
    changed();
  });
}

async function speak(text) {
  const cfg = settings && settings.voice;
  if (!cfg || !cfg.enabled) return;
  if (!('speechSynthesis' in window)) return;
  const clean = String(text || '')
    .replace(/https?:\/\/\S+/g, '')      // 网址不念
    .replace(/[*_`#>【】\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return;
  try {
    const synth = window.speechSynthesis;
    // 不让系统默认语音代选在线服务。优先普通话，其次其他本地中文语音。
    const version=++speechVersion;
    const voice=localVoice(synth) || await waitForVoice(synth);
    if(version!==speechVersion || !settings?.voice?.enabled) return;
    if (!voice) {
      if (!speak.warned) {
        speak.warned = true;
        addBubble('note', '没有可用的本地中文语音，已跳过朗读。可在 Windows 设置 → 时间和语言 → 语音中安装中文语音包。');
      }
      return;
    }
    speak.warned=false;
    synth.cancel();
    // 按字符而非句数限制长度，优先在标点处停顿，不截断短句密集的回复。
    const chars=Array.from(clean.slice(0,1200)).slice(0,600);
    for(let start=0;start<chars.length;) {
      let end=Math.min(chars.length,start+120);
      if(end<chars.length) {
        for(let i=end-1;i>=start+99;i--) {
          if(/[。！？!?…，,；;]/.test(chars[i])) { end=i+1;break; }
        }
      }
      const u=new SpeechSynthesisUtterance(chars.slice(start,end).join(''));
      u.voice=voice;
      u.lang=voice.lang;
      u.rate=Math.min(2,Math.max(0.5,Number(cfg.rate)||1.05));
      synth.speak(u);
      start=end;
    }
  } catch (e) { /* 系统没装中文语音就静默 */ }
}

// ============ 待办 / 提醒 ============

const { openTodos, refreshTodos, todoRow, appendReminder, forgetReminder } = createTodoView({
  $, messagesEl, addBubble, fmtTime, friendlyError, openModal, closeModal, trimBubbles, scrollBottom, dismissReminder, earlyReminders
});

window.child.onReminder(r => {
  if (!r?.id) return;
  if (historyReady) appendReminder(r);
  else earlyReminders.set(r.id, r);
});

// ============ 成长时间轴 ============

let timelineRevision = 0;
async function openTimeline() {
  journal.closeAlbum();
  const revision = ++timelineRevision;
  const stale = () => revision !== timelineRevision || $('timeline-modal').classList.contains('hidden');
  const box = $('timeline-list');
  box.textContent = '';
  openModal('timeline-modal');
  try {
    const items = await window.child.timelineData();
    if (stale()) return;
    if (!items.length) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = '还没有可看的事。聊几天、它写几篇日记，这条线就会长出来。';
      box.appendChild(p);
      return;
    }
    const list = document.createElement('div');
    list.className = 'timeline-list';
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'timeline-item ' + (it.kind || '');
      const day = document.createElement('div');
      day.className = 'tl-day';
      day.textContent = it.day || '';
      const text = document.createElement('div');
      text.className = 'tl-text';
      text.textContent = it.text;
      row.appendChild(day);
      row.appendChild(text);
      list.appendChild(row);
    }
    box.appendChild(list);
  } catch (e) {
    if (stale()) return;
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = '时间轴读不出来：' + friendlyError(e);
    box.appendChild(p);
  }
}

// ============ 教它一件事 ============

function openTeachBar() {
  $('teach-bar').classList.remove('hidden');
  $('teach-input').value = '';
  $('teach-input').focus();
}

function closeTeachBar() {
  $('teach-bar').classList.add('hidden');
  $('teach-input').value = '';
}

async function submitTeach() {
  const t = $('teach-input').value.trim();
  if (!t) { closeTeachBar(); return; }
  closeTeachBar();
  try {
    const r = await window.child.teachFact(t);
    if (r && r.ok && r.added === false) addBubble('note', `这条它已经记过了：${t}（还是 ${r.total} 件事）`);
    else if (r && r.ok) addBubble('note', `记住了：${t}（它现在记着 ${r.total} 件事）`);
    else addBubble('note', '没记住——' + ((r && r.reason) || '未知原因'));
  } catch (e) {
    addBubble('note', '没记住——' + friendlyError(e));
  }
}

// ============ 用量 ============

async function fillUsage() {
  const box = $('usage-box');
  if (!box) return;
  const put = (label, value) => {
    const div = document.createElement('div');
    div.textContent = label + '：';
    const b = document.createElement('b');
    b.textContent = value;
    div.appendChild(b);
    box.appendChild(div);
  };
  box.textContent = '正在读用量…';
  try {
    const u = await window.child.usageSummary();
    const t = u.today || {};
    const w = u.week || {};
    box.textContent = '';
    put('今天', `${t.calls || 0} 次请求，约 ${t.chars || 0} 字`);
    put('token（服务商有返回时）', `输入 ${t.prompt || 0} / 输出 ${t.completion || 0}`);
    if(t.unclassified) put('仅返回总数的 token',String(t.unclassified));
    if(t.unknown) put('未返回 token 数',t.unknown+' 次请求');
    put('最近 7 天', `${w.calls || 0} 次请求，约 ${w.chars || 0} 字`);
    const provs = Object.keys(t.providers || {});
    put('今天用过的服务商', provs.length ? provs.map(k => `${k}×${t.providers[k]}`).join('、') : '还没有请求');
  } catch (e) {
    box.textContent = '用量读不出来：' + friendlyError(e);
  }
}

// ============ 记忆包（换电脑） ============

async function exportPack() {
  try {
    const r = await window.child.exportPack({letters:$('pack-letters').checked,codes:$('pack-codes').checked,book:$('pack-book').checked});
    if (!r || r.canceled) return;
    if (!r.ok) { addBubble('note', '导出失败——' + (r.reason || '未知原因')); return; }
    addBubble('note', `记忆包已导出（${r.count} 个文件，含 ${r.archiveMonths} 份月份归档）：${r.path}`);
  } catch (e) { addBubble('note', '导出出错——' + friendlyError(e)); }
}

async function importPack() {
  const button = $('btn-import-pack');
  if (button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '正在处理记忆包…';
  try {
    const r = await window.child.importPack();
    if (!r || r.canceled) return;
    if (!r.ok) { addBubble('note', '导入失败——' + (r.reason || '未知原因')); return; }
    addBubble('note', `已导入 ${r.written} 个文件，程序马上重启一次。`);
  } catch (e) { addBubble('note', '导入出错——' + friendlyError(e)); }
  finally {
    button.disabled = false;
    button.textContent = label;
  }
}

// ============ 第一次打开的引导 ============

function maybeWelcome() {
  if (settings && settings.onboarded) return;
  if (!isFresh) return; // 已经有聊天记录的老用户不用看引导
  openModal('welcome-modal');
}

async function closeWelcome(goSettings) {
  closeModal('welcome-modal');
  try {
    await window.child.onboardedDone();
    if (settings) settings.onboarded = true;
  } catch (e) { /* 记不住就下次再显示 */ }
  if (goSettings) {
    if (settings) fillSettingsForm(settings);
    openModal('settings-modal');
  }
}

// ============ 这些新按钮的接线 ============

$('btn-timeline').addEventListener('click', openTimeline);
$('timeline-close').addEventListener('click', () => closeModal('timeline-modal'));
$('btn-pick-image').addEventListener('click', async () => {
  try {
    const r = await window.child.pickImage();
    if (!r || r.canceled) return;
    if (!r.ok) { addBubble('note', '这张图用不了：' + (r.reason || '未知原因')); return; }
    await setPendingImage(r.dataUrl, r.name);
  } catch (e) { addBubble('note', '选图失败——' + friendlyError(e)); }
});
$('image-cancel').addEventListener('click', clearPendingImage);
$('image-modal').addEventListener('click', () => closeModal('image-modal'));
$('image-close').addEventListener('click', () => closeModal('image-modal'));
$('image-ask').addEventListener('click', async e => {
  e.stopPropagation();
  const rel = $('image-modal').dataset.rel;
  const request = imageOpenRequest;
  try {
    await setPendingImage($('image-full').src, '它画的图', rel);
    if (request !== imageOpenRequest || !pendingImage || pendingArtworkRef !== rel) return;
    closeModal('image-modal');
    if (!$('timeline-modal').classList.contains('hidden')) closeModal('timeline-modal');
    if (!$('history-modal').classList.contains('hidden')) closeHistory();
    inputEl.focus();
  } catch (err) { addBubble('note', friendlyError(err)); }
});

// 粘贴截图：不拦文字粘贴，只挑剪贴板里的图片
document.addEventListener('paste', async (e) => {
  const focused = document.activeElement;
  // 其他表单的文本框也可能是 type=text，不能把粘贴内容悄悄变成聊天附件。
  if (document.querySelector('.modal:not(.hidden)')) return;
  if (focused && focused !== inputEl && (focused.isContentEditable || focused.matches('input,textarea,select'))) return;
  const items = (e.clipboardData && e.clipboardData.items) || [];
  const img = Array.from(items).find(i => i.type && i.type.startsWith('image/'));
  if (!img) return;
  e.preventDefault();
  try {
    const file = img.getAsFile();
    if (!file) return;
    await setPendingImage(file, '粘贴的截图');
  } catch (err) { addBubble('note', '粘贴的图读不出来——' + friendlyError(err)); }
});

// 拖拽图片进来
// 拖拽遮罩：不用计数器（子元素进出会不对称），看"离开后指针还在不在窗口里"
document.addEventListener('dragenter', (e) => {
  if (document.querySelector('.modal:not(.hidden)')) return;
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
  if (!document.getElementById('drop-hint')) document.body.appendChild(dropHint());
});
document.addEventListener('dragover', (e) => { if (e.dataTransfer) e.preventDefault(); });
document.addEventListener('dragleave', (e) => {
  const to = e.relatedTarget;
  if (to && document.documentElement.contains(to)) return; // 还在窗口里移动
  removeDropHint();
});
document.addEventListener('dragend', () => removeDropHint());
document.addEventListener('drop', async (e) => {
  removeDropHint();
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  e.preventDefault();
  // 文件选择及读取由隔离的 preload 处理，此处只关闭遮罩并拦住页面导航。
});

function dropHint() {
  const d = document.createElement('div');
  d.id = 'drop-hint';
  d.className = 'drop-hint';
  d.textContent = '松手，预览文件或图片';
  return d;
}

function removeDropHint() {
  const d = document.getElementById('drop-hint'); // 动态创建的，不走 $()
  if (d) d.remove();
}

$('btn-teach').addEventListener('click', openTeachBar);
$('teach-ok').addEventListener('click', submitTeach);
$('teach-cancel').addEventListener('click', closeTeachBar);
$('teach-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) submitTeach();
  if (e.key === 'Escape') closeTeachBar();
});
$('btn-export-pack').addEventListener('click', exportPack);
$('btn-import-pack').addEventListener('click', importPack);
$('welcome-ok').addEventListener('click', () => closeWelcome(false));
$('welcome-settings').addEventListener('click', () => closeWelcome(true));

const { openHistory, closeHistory, focusPaperNote, historyTrail } = createHistoryView({
  $, messagesEl, addBubble, friendlyError, openModal, closeModal, bubbleForMessage, stopWatchingThumbs
});

window.child.onPaperFocus(note => {
  if (historyReady) focusPaperNote(note);
  else earlyPaperNote = note;
});

// Esc 优先关闭最上层的原图。
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('turn-modal').classList.contains('hidden')) { closeTurnDetail(); return; }
  if (!$('image-modal').classList.contains('hidden')) { closeModal('image-modal'); return; }
  if (!$('history-modal').classList.contains('hidden')) { closeHistory(); return; }
  for (const id of ['settings-modal', 'todos-modal', 'timeline-modal', 'welcome-modal']) {
    const el = $(id);
    if (el && !el.classList.contains('hidden')) { closeModal(id); break; }
  }
});

init();
