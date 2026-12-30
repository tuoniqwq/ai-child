// pet.js - 桌面小人：显示表情、拖动（记住位置）、点一下摸头、右键出菜单
const pet = document.getElementById('pet');
const petFrame=document.getElementById('pet-frame');
const petMotion=createAvatarMotion(pet);
let petMotionMode='system';
const paper = document.getElementById('pet-note');
const paperText = document.getElementById('pet-note-text');
let paperId = '';
let paperRevision = 0;

function showPaper(note) {
  const text = note?.id ? note.text : '';
  if (paperId === (note?.id || '') && paperText.textContent === text && paper.hidden === !note?.id) return;
  paperRevision++;
  document.getElementById('pet-note-error').hidden=true;
  paperId = note?.id || '';
  paperText.textContent = text;
  paper.hidden = !paperId;
}

for (const action of ['open','later']) {
  document.getElementById('pet-note-' + action).addEventListener('click', async () => {
    if (!paperId) return;
    const revision = paperRevision;
    try {
      const note = await window.child.petNoteAction(action, paperId);
      if (revision === paperRevision) showPaper(note);
    } catch {
      if(revision===paperRevision) document.getElementById('pet-note-error').hidden=false;
    }
  });
}
window.child.onPetNote(showPaper);
let artTimer;
const art=document.getElementById('pet-art');
window.child.onPetArt(src=>{
  if(down || !src) return;
  clearTimeout(artTimer);
  art.src=src;
  art.hidden=false;
  petFrame.classList.add('art-arrival');
  artTimer=setTimeout(()=>{art.hidden=true;art.removeAttribute('src');petFrame.classList.remove('art-arrival');},8500);
});

let images = {};
let current = 'idle';
let down = null;
let moved = false;
let exprOverride = null; // 按回复内容临时切换的表情
let exprTimer = null;
let assetsSig = '';      // 素材签名：换了新图才重新拉

let assetRequest=0;
async function loadAssets() {
  const turn=++assetRequest;
  try {
    const r = await window.child.avatarAssets();
    const st = await window.child.avatarState();
    if(turn!==assetRequest)return;
    images = r.expressions || {};
    petMotionMode=st.gestures ? st.motion : 'off';
    assetsSig = r.sig || st.assetsSig || '';
    showPaper(st.petNote);
    show(exprOverride || st.expression);
  } catch (e) {
    // 拿不到素材就空着，不弹错误打扰人
  }
}

function show(expr) {
  delete petFrame.dataset.pose;
  current = expr || 'idle';
  const item = images[current] || images.idle;
  if(item)pet.alt=item.cn;
  if (item && pet.getAttribute('src') !== item.dataUrl) pet.setAttribute('src', item.dataUrl);
  // 拖动中只换图，不弹跳：此时弹一下会盖掉 .dragging 的 animation:none，看着像"在手里自己放大"
  petMotion.update(current,images,petMotionMode);
  if (petFrame.classList.contains('dragging') || petFrame.classList.contains('motion-off')) return;
  petFrame.classList.remove('pop');
  void petFrame.offsetWidth;
  petFrame.classList.add('pop');
}

// pop 是一次性反馈：播完就摘掉，否则 .pop 常驻会把 breathe（呼吸）一直压着不放
petFrame.addEventListener('animationend', (e) => {
  if (e.animationName === 'pet-pop') petFrame.classList.remove('pop');
});

pet.addEventListener('pointerdown', async (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY };
  moved = false;
  // 拖动开始先把弹跳摘掉：它被 dragging 打断后不会触发 animationend，
  // 若留着，松手瞬间 #pet.pop 规则重新生效，动画会从头补播一遍——看着就是"松手又放大一次"
  petFrame.classList.remove('pop');
  petFrame.classList.add('dragging');
  try { pet.setPointerCapture(e.pointerId); } catch (err) { /* 老内核不支持就算了 */ }
  await window.child.petDrag('start', e.screenX, e.screenY);
});

// 拖动中的坐标按帧合并：pointermove 每秒能来 100 多次，每次都等一次 IPC 会让主进程排队、
// 也可能乱序；每帧只发最后一组坐标，位置一样准，IPC 量降一个数量级。
const pendingMove = { x: 0, y: 0, has: false };
let moveScheduled = false;

function flushMove() {
  moveScheduled = false;
  if (!pendingMove.has) return;
  pendingMove.has = false;
  window.child.petDrag('move', pendingMove.x, pendingMove.y).catch(() => { /* 丢一帧无所谓 */ });
}

pet.addEventListener('pointermove', (e) => {
  if (!down) return;
  if (Math.abs(e.screenX - down.x) > 3 || Math.abs(e.screenY - down.y) > 3) moved = true;
  if (!moved) return;
  pendingMove.x = e.screenX;
  pendingMove.y = e.screenY;
  pendingMove.has = true;
  if (moveScheduled) return;
  moveScheduled = true;
  requestAnimationFrame(flushMove);
});

pet.addEventListener('pointerup', async (e) => {
  if (!down) return;
  down = null;
  petFrame.classList.remove('dragging');
  petFrame.classList.remove('pop'); // 保险：被打断的弹跳不会有 animationend，松手时一并清掉，避免补播
  // 松手前把还没发出去的最后一帧坐标补上，否则窗口会停在倒数第二帧的位置上
  if (pendingMove.has) {
    pendingMove.has = false;
    await window.child.petDrag('move', pendingMove.x, pendingMove.y).catch(() => {});
  }
  await window.child.petDrag('end', e.screenX, e.screenY);
  if (moved) return; // 拖过就不算点
  try {
    const r = await window.child.pat();
    if(!exprOverride)show(r.expression || current);
    if (r.line) pet.title = r.line;
  } catch (err) { /* 摸头失败不打扰 */ }
});

// 拖动被系统取消（触摸、切窗口、指针被别的东西抢走）时不会来 pointerup：
// 不收拾干净的话 down / dragging 会残留，下次点一下会先"补一次拖动"
pet.addEventListener('pointercancel', async (e) => {
  if (!down) return;
  down = null;
  pendingMove.has = false;
  petFrame.classList.remove('dragging');
  petFrame.classList.remove('pop');
  await window.child.petDrag('end', e.screenX, e.screenY).catch(() => {});
});

pet.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.child.petMenu();
});

// 它说到什么情绪，脸就换成什么，8 秒后回到当前心情
window.child.onExpression((p) => {
  if (!p || !images[p.expression]) return;
  exprOverride = p.expression;
  show(p.expression);
  clearTimeout(exprTimer);
  const ms = Math.max(800, Math.min(20000, (p.until || 0) - Date.now()));
  exprTimer = setTimeout(() => {
    exprOverride = null;
    window.child.avatarState().then(st => { if (!exprOverride && st.expression) show(st.expression); }).catch(() => {});
  }, ms);
});

// 每 30 秒同步一次表情（反思、冒泡改了心情时跟上）；临时表情期间不覆盖。
// 顺带比对素材签名：换了新图就重新拉一次
setInterval(async () => {
  try {
    const st = await window.child.avatarState();
    showPaper(st.petNote);
    if (assetsSig && st.assetsSig && st.assetsSig !== assetsSig) { await loadAssets(); return; }
    petMotionMode=st.gestures ? st.motion : 'off';
    petMotion.update(current,images,petMotionMode);
    if (exprOverride) return;
    if (st.expression && st.expression !== current) show(st.expression);
    else if(st.gestures && !petFrame.classList.contains('motion-off') && !down && !paperId && !document.hidden && !petFrame.classList.contains('dragging')) {
      const hour=new Date().getHours();
      petFrame.dataset.pose=hour>=22 || hour<7?'nap':Math.random()<.5?'peek':'stretch';
    }
  } catch (e) { /* 忽略 */ }
}, 30000);

petFrame.addEventListener('animationend',()=>{delete petFrame.dataset.pose;});
pet.addEventListener('pointerdown',()=>{delete petFrame.dataset.pose;});
window.child.onAvatarChanged(loadAssets);
loadAssets();
