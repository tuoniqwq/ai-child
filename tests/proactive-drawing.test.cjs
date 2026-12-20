const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { startProactive } = require('../core/proactive');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-draw-wish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new MemoryStore(dir);
  store.settings.proactive = true;
  store.settings.quiet = { enabled: false };
  store.settings.image = { enabled: true, autonomous: true };
  store.saveSettings();
  store.emotion.lastInteraction = new Date(Date.now() - 4 * 3600000).toISOString();
  return store;
}

function start(t, store, draw) {
  const brain = {
    hasUsable: () => true,
    chat: async () => ({ reply: JSON.stringify({ wantToSpeak: true, message: '那棵树后来开花了吗？' }) })
  };
  const loop = startProactive(store, brain, (message, cue) => {
    const drawn = cue?.drawn;
    store.addMessage('assistant', message, drawn && { image: drawn.rel, drawingSubject: drawn.subject });
  }, () => {}, { tryDrawCue: draw });
  t.after(() => loop.stop());
  return loop;
}

test('自动定时器在设置的间隔后主动送出纯文字，无工具或新记忆也能开口', async t => {
  const store = fixture(t);
  store.settings.image.autonomous = false;
  store.emotion.lastInteraction = new Date(Date.now() - 16 * 60000).toISOString();
  const timers = t.mock.timers;
  timers.enable({apis:['setTimeout']});
  let requests = 0;
  const delivered = [];
  const brain = {hasUsable:()=>true, chat:async () => { requests++; return {reply:'上回你提到的竹笛，我好奇它的声音是什么样。'}; }};
  const loop = startProactive(store,brain,m=>delivered.push(m),()=>{});
  t.after(()=>loop.stop());
  timers.tick(60000);
  await new Promise(setImmediate);
  assert.equal(requests,1);
  assert.deepEqual(delivered,['上回你提到的竹笛，我好奇它的声音是什么样。']);
  timers.tick(5*60000);
  await new Promise(setImmediate);
  assert.equal(requests,1);
});

test('工具读取失败仍可说文字；用户刚开口时丢弃还在生成的主动消息', async t => {
  const store=fixture(t);
  store.settings.image.autonomous=false;
  store.settings.fileAccess={enabled:true,autonomousDirs:['测试']};
  const delivered=[]; let interrupt=false,requests=0;
  const loop=startProactive(store,{hasUsable:()=>true,chat:async()=>{
    requests++;
    if(interrupt) store.addMessage('user','我回来了');
    return {reply:interrupt?'刚才那幅画有什么颜色？':'我想试试给那支笛子起个名字。'};
  }},m=>delivered.push(m),()=>{},{tryFileCue:async()=>{throw Error('文件已移动');}});
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.equal(delivered.length,1);
  store.emotion.lastProactiveTry=null;
  store.emotion.recentProactive=[];
  interrupt=true;
  await loop.tickNow();
  assert.equal(requests,2);
  assert.equal(delivered.length,1);
});

test('旧聊天的画鸟愿望接续一次，下一轮独立聊文字，重启后不会再次按同一个愿望叫画', async t => {
  const store = fixture(t);
  store.addMessage('assistant', '我想给你画一只小鸟。');
  const subjects = [];
  const draw = async (_time, subject) => {
    subjects.push(subject);
    return { type: 'draw', text: '画好啦！', drawn: { rel: '图片/test.png', subject } };
  };
  const loop = start(t, store, draw);
  await loop.tickNow();
  assert.deepEqual(subjects, ['小鸟']);
  assert.equal(store.history.messages.at(-1).drawingSubject, '小鸟');
  store.emotion.lastProactiveTry = new Date(Date.now() - 16 * 60000).toISOString();
  await loop.tickNow();
  assert.deepEqual(subjects, ['小鸟']);
  store.emotion.lastProactiveTry = null;
  store.emotion.recentProactive.at(-1).time = new Date(Date.now() - 46 * 60000).toISOString();
  await loop.tickNow();
  assert.deepEqual(subjects, ['小鸟']);
  assert.equal(store.history.messages.at(-1).content, '那棵树后来开花了吗？');
  assert.equal(store.history.messages.at(-1).image, undefined);
  loop.stop();
  const reloaded = new MemoryStore(store.dir);
  reloaded.emotion.lastProactiveTry = null;
  reloaded.emotion.recentProactive.at(-1).time = new Date(Date.now() - 16 * 60000).toISOString();
  await start(t, reloaded, draw).tickNow();
  assert.deepEqual(subjects, ['小鸟', '']);
});

test('用户的愿望与尚未到期的约定不会被抢画；到期只在图片成功投递后兑现', async t => {
  const store = fixture(t);
  const old = new Date(Date.now() - 5 * 3600000);
  store.history.messages = [
    { role: 'user', content: '我想画一只小猫。', time: old.toISOString() },
    { role: 'assistant', content: '我想画一只海鸥给你看。', time: old.toISOString() }
  ];
  store.addPromises([{ by: 'child', text: '给你画一只海鸥', dueAt: new Date(Date.now() + 3600000).toISOString() }], old);
  const subjects = [];
  let succeed = false;
  const loop = start(t, store, async (_now, subject) => {
    subjects.push(subject);
    if (!succeed) return null;
    return { type: 'draw', text: '做好了', drawn: { rel: '图片/gull.png', subject } };
  });
  async function drawNow() {
    store.emotion.proactiveSource = 0;
    store.emotion.lastProactiveTry = null;
    const last=store.emotion.recentProactive?.at(-1);
    if (last) last.time=new Date(Date.now() - 16 * 60000).toISOString();
    await loop.tickNow();
  }
  await drawNow();
  assert.deepEqual(subjects, ['']);
  store.promises.items[0].dueAt = new Date(Date.now() - 1000).toISOString();
  await drawNow();
  assert.equal(store.promises.items[0].done, false);
  succeed = true;
  await drawNow();
  assert.deepEqual(subjects, ['', '海鸥', '海鸥']);
  assert.equal(store.promises.items[0].done, true);
});
