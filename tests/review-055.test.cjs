const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore} = require('../core/memory');
const {proactiveGate} = require('../core/proactive');
const {todayUserMessages} = require('../core/diary');

const ago = minutes => new Date(Date.now()-minutes*60000).toISOString();
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'child-055-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store = new MemoryStore(dir);
  Object.assign(store.emotion,{lastInteraction:ago(240),totalMessages:35,reflectedCount:34});
  store.saveEmotion();
  return store;
}

function blockEmotion(t, dir) {
  const rename = fs.renameSync;
  return t.mock.method(fs,'renameSync',(src,dst)=>{
    if (dst === path.join(dir,'emotion.json')) throw Error('模拟情绪文件被占用');
    return rename(src,dst);
  });
}

test('情绪文件连续保存失败，重启立即恢复冷却和累计数，多次重启不重复计数',async t=>{
  const s = fixture(t);
  const blocked = blockEmotion(t,s.dir);
  const item = await s.addChatMessage('user','刚才的消息');
  await s.addChatMessage('assistant','收到');
  for (let i=0;i<3;i++) {
    if (i===1) blocked.mock.restore();
    const next = new MemoryStore(s.dir);
    next.settings.proactiveMinutes=15;
    assert.equal(next.emotion.lastInteraction,item.time);
    assert.equal(next.emotion.totalMessages,36);
    assert.equal(next.userMessagesSinceReflect(),2);
    assert.equal(next.history.messages.length,2);
    assert.equal(proactiveGate(next,new Date(),[true]).ask,false);
    assert.equal(proactiveGate(next,new Date(Date.parse(item.time)+15*60000),[true]).ask,true);
  }
  const saved = JSON.parse(fs.readFileSync(path.join(s.dir,'emotion.json'),'utf8'));
  assert.equal(saved.lastInteraction,item.time);
  assert.equal(saved.totalMessages,36);
});

test('短暂写入失败后，下一条助手回复补存状态，不把助手算作用户',t=>{
  const s = fixture(t);
  const blocked = blockEmotion(t,s.dir);
  const item = s.addMessage('user','用户原话');
  blocked.mock.restore();
  s.addMessage('assistant','回复');
  const saved = JSON.parse(fs.readFileSync(path.join(s.dir,'emotion.json'),'utf8'));
  assert.equal(saved.lastInteraction,item.time);
  assert.equal(saved.totalMessages,36);
});

test('兼容旧记录，跳过助手、无效日期与未来时间，保留已有反思进度',t=>{
  const s = fixture(t), last=ago(1);
  Object.assign(s.emotion,{sulkSince:ago(180),mood:'有点别扭'});
  s.saveEmotion();
  s.history.messages=[['user',ago(245)],['user',last],['assistant',ago(0)],['user',ago(3)],
    ['user','2026-02-30T10:00:00Z'],['user',ago(-20)],['user','无时间']]
    .map(([role,time])=>({role,time,content:'模拟聊天'}));
  s.saveHistory();
  for(let i=0;i<2;i++){
    const next = new MemoryStore(s.dir);
    assert.equal(next.emotion.lastInteraction,last);
    assert.equal(next.emotion.totalMessages,37);
    assert.equal(next.emotion.reflectedCount,34);
    assert.equal(next.emotion.sulkSince,undefined);
    assert.equal(next.emotion.mood,'平静');
  }
});

test('同一毫秒内连续发言也能补回缺少的条数，历史归档不重置累计数',t=>{
  const s = fixture(t);
  t.mock.timers.enable({apis:['Date'], now:Date.now()});
  s.addMessage('user','第一句');
  const blocked = blockEmotion(t,s.dir);
  s.addMessage('user','第二句');
  const latest=s.addMessage('user','第三句');
  s._archive(s.history.messages.slice(0,2));
  s.history.messages=s.history.messages.slice(-1);
  s.saveHistory();
  blocked.mock.restore();
  const next = new MemoryStore(s.dir);
  assert.equal(next.emotion.totalMessages,38);
  assert.equal(next.emotion.lastInteraction,latest.time);
  assert.equal(todayUserMessages(next),3);
});

test('聊天写盘失败和发送撤回都恢复上一轮进度，重启不会复活失败消息',async t=>{
  const s=fixture(t);
  const first=s.addMessage('user','保留这条');
  const snapshot=structuredClone(s.history);
  const failure=t.mock.method(s,'_saveChatHistory',async()=>{throw Error('写盘失败');});
  await assert.rejects(s.addChatMessage('user','失败这条'),/写盘失败/);
  failure.mock.restore();
  assert.deepEqual(s.history,snapshot);
  const before=s._chatInteraction();
  const item=await s.addChatMessage('user','本轮未获得回复');
  s._undoChatAppend(item,before);
  s.saveHistory();s.saveEmotion();
  const next=new MemoryStore(s.dir);
  assert.deepEqual(next.history,snapshot);
  assert.equal(next.emotion.lastInteraction,first.time);
  assert.equal(next.emotion.totalMessages,36);
});

test('不让旧聊天包覆盖更新的互动时间，也不采信指向其他消息的计数',t=>{
  const s=fixture(t), stamp=s.emotion.lastInteraction;
  const row={archiveId:'a',role:'user',time:ago(300),content:'以前的消息'};
  s.history={messages:[row],userProgress:{id:'b',count:9000}};
  s.saveHistory();
  const earlier=new MemoryStore(s.dir);
  assert.equal(earlier.emotion.lastInteraction,stamp);
  assert.equal(earlier.emotion.totalMessages,35);
  row.time=ago(1);
  s.saveHistory();
  assert.equal(new MemoryStore(s.dir).emotion.totalMessages,36);
});
