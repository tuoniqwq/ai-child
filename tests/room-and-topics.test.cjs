const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MemoryStore } = require('../core/memory');
const { Workshop, validWorkshop } = require('../core/workshop');
const { visitRoom, validRoom, localRoomAnswer } = require('../core/room');
const { buildSystemPrompt } = require('../core/prompt');
const { Brain } = require('../core/brain');
const { renderBitmap, SIZE } = require('../core/pixelart');
const { startProactive } = require('../core/proactive');
const { packForExport } = require('../core/pack');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-room-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const store = new MemoryStore(dir);
  return { store, workshop:new Workshop(store) };
}

test('房间零钱按本地日期增加，按实际价格扣款，不能重买或挪进已有家具的位置', () => {
  const first = new Date(2026,11,15,9), next = new Date(2026,11,16,9);
  const room = visitRoom(null,'visit',null,first).room;
  assert.equal(room.coins,35);
  const plant = visitRoom(room,'buy','plant',first).room;
  assert.equal(plant.coins,23);
  assert.throws(() => visitRoom(plant,'buy','plant',first), /已拥有/);
  const stool = visitRoom(plant,'buy','stool',first).room;
  assert.equal(stool.coins,7);
  const tomorrow = visitRoom(stool,'visit',null,next).room;
  assert.equal(tomorrow.coins,15);
  assert.equal(visitRoom(tomorrow,'visit',null,next).room.coins,15);
  assert.throws(() => visitRoom(tomorrow,'buy','shelf',next), /零钱不够/);
  const swapped = visitRoom(tomorrow,'move',{id:'plant',slot:1},next).room;
  assert.deepEqual(swapped.items.map(i=>i.slot),[1,0]);
  assert.deepEqual(tomorrow.items.map(i=>i.slot),[0,1]);
  assert.equal(swapped.coins,tomorrow.coins);
  assert.throws(() => visitRoom(tomorrow,'move',{id:'plant',slot:6},next), /位置放不了/);
  const moved = visitRoom(tomorrow,'move',{id:'plant',slot:3},next).room;
  assert.equal(moved.items[0].slot,3);
  assert.ok(validRoom(moved));
});

test('它自己挑家具每天只买一件，状态随小屋保存和导出', t => {
  const { store, workshop } = fixture(t);
  const now = new Date(2026,11,15,9);
  const setting = visitRoom(null,'auto',true,now,()=>0).room;
  assert.equal(setting.items.length,0);
  const room = visitRoom(setting,'visit',null,now,()=>0).room;
  assert.equal(room.items[0].id,'plant');
  assert.equal(visitRoom(room,'visit',null,now,()=>0).room.items.length,1);
  const tomorrow = visitRoom(room,'visit',null,new Date(2026,11,16,9),()=>0).room;
  assert.equal(tomorrow.items.length,2);
  workshop.furnishRoom('buy','plant',now);
  const [topic] = workshop.changeTopic('add',{text:'等照片回来再认燕子',proactive:true});
  const restarted = new Workshop(new MemoryStore(store.dir));
  assert.deepEqual(restarted.topics(), [topic]);
  assert.equal(restarted.furnishRoom('visit',null,now).room.items[0].id,'plant');
  const data = JSON.parse(packForExport(store).files['workshop.json']);
  assert.equal(data.topics[0].id,topic.id);
  assert.ok(validWorkshop({ plant:null, wishes:[], editions:[] }));
});

test('看小屋使用存档里的布置，无须开启看图，也不会触发每日进屋奖励', t => {
  const { store, workshop } = fixture(t);
  assert.match(localRoomAnswer('你能看看小屋吗？', store.workshopRoom), /还没添家具，首次打开有 35 零钱/);
  assert.equal(workshop.state.room, null);
  workshop.furnishRoom('buy','stool',new Date(2020,1,5));
  const state = JSON.stringify(workshop.state.room);
  for (const question of ['孩子,你这能看到你的小屋吗','对了,看看你能看见小屋子了吗','你的房间里放了什么？']) {
    assert.match(localRoomAnswer(question, store.workshopRoom), /19 零钱，小凳在窗边/);
  }
  assert.equal(JSON.stringify(workshop.state.room),state);
  for (const question of ['你能看到我的房间吗','我能看到你的房间吗','画一张小屋的图','小屋里摆什么比较好？']) {
    assert.equal(localRoomAnswer(question, store.workshopRoom),'');
  }
});

test('小上下文里的房间聊天仍优先保留实时布置', t => {
  const { store, workshop } = fixture(t);
  workshop.furnishRoom('buy','stool');
  store.persona.selfNote = '以前摸不清小屋是什么样的。'.repeat(30);
  store.persona.speechStyle = '喜欢慢慢说话。'.repeat(30);
  const user = { role:'user', content:'我想给你的小屋添点东西，怎样摆好看？' };
  const system = buildSystemPrompt(store,user.content);
  const [trimmed] = new Brain(store)._trimToContext({contextTokens:1000},[{role:'system',content:system},user]);
  assert.match(trimmed.content,/实时布置为准/);
  assert.match(trimmed.content,/小凳在窗边/);
  assert.doesNotMatch(system,/首次打开有 35 零钱/);
});

test('标成可主动提起的便签走现有主动轮次，而且聊完后不会继续提供给模型', async t => {
  const { store, workshop } = fixture(t);
  store.settings.proactive = true;
  store.emotion.lastInteraction = new Date(Date.now() - 60*60000).toISOString();
  workshop.changeTopic('add',{text:'只留在本机的话题',proactive:false});
  const topic = workshop.changeTopic('add',{text:'等燕子照片回来',proactive:true}).at(-1);
  let requests = 0;
  const brain = { hasUsable:()=>true,chat:async ([m])=>{
    requests++;
    assert.match(m.content,/等燕子照片回来/);
    assert.doesNotMatch(m.content,/只留在本机的话题/);
    return {reply:'燕子的照片回来了吗？'};
  }};
  const loop = startProactive(store,brain,(_msg,cue)=>workshop.changeTopic('offer',cue.id),()=>{},
    { topicCue:()=>workshop.topicCue(), topicStillAllowed:id=>workshop.topicStillAllowed(id) });
  t.after(()=>loop.stop());
  assert.equal(requests,0);
  await loop.tickNow();
  assert.equal(requests,1);
  assert.equal(workshop.topicCue(),null);
  workshop.changeTopic('done',topic.id);
  assert.equal(workshop.topics().at(-1).done,true);
});

test('共创笔画背景保持透明，原来的独立画作仍可填背景', () => {
  const plan = { bg:'FF0000', ops:['R 00FF00 20 20 45 50'] };
  const patch = renderBitmap(plan,{transparent:true});
  const full = renderBitmap(plan);
  assert.equal(patch[3],0);
  assert.equal(full[3],255);
  const point = (22*SIZE+22)*4;
  assert.deepEqual([...patch.subarray(point,point+4)],[0,255,0,255]);
});
