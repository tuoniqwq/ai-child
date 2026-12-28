'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {startReminderLoop,listItems}=require('../core/reminders');
const {createChatCommands}=require('../core/chat-commands');
const {visitRoom,localRoomAnswer}=require('../core/room');
const {propose}=require('../core/intent');
const {lines}=require('../core/comfort');

function sample(t) {
  const now=new Date(2026,11,26,14,30);
  t.mock.timers.enable({apis:['Date'],now:+now});
  const store={settings:{comfort:{enabled:true,flags:{room:true}}},persona:{name:'小满'},
    history:{messages:[]},reminders:{items:[]},promises:{items:[]},emotion:{life:{}},saveReminders(){}};
  return {now,store,ask:createChatCommands(store,()=>80,{state:{}}).localAnswer};
}

test('同一批提醒逐条确认，第一条出错不妨碍第二条，下轮只重试失败项',t=>{
  const {store,now}=sample(t);
  const dueAt=now.toISOString();
  store.reminders.items=[{id:'one',dueAt},{id:'two',dueAt}];
  const calls=[];
  const stop=startReminderLoop(store,item=>{
    calls.push(item.id);
    if(calls.length===1) throw Error('窗口刚关闭');
  },()=>{});
  try {
    stop.checkNow();
    assert.deepEqual(calls,['one','two']);
    assert.ok(!store.reminders.items[0].deliveredAt);
    assert.equal(store.reminders.items[1].deliveredAt,dueAt);
    stop.checkNow();
    assert.deepEqual(calls,['one','two','one']);
  } finally { stop(); }
});

test('待办按真实到期顺序截取，兼容不同时区的旧存档',t=>{
  const {store}=sample(t);
  store.reminders.items=[{id:'late',dueAt:'2026-12-26T02:00:00Z'},
    {id:'early',dueAt:'2026-12-26T09:00:00+08:00'},{id:'none',dueAt:''}];
  assert.equal(listItems(store,1)[0].id,'early');
  assert.deepEqual(listItems(store).map(r=>r.id),['early','late','none']);
});

test('房间活动只接完整问句，不能截走后半句的请求',t=>{
  const {store,ask,now}=sample(t);
  store.emotion.life.room={text:'在窗边看小鸟',time:now.toISOString()};
  assert.equal(ask('你在房间里做什么呀？').localReply,'我在窗边看小鸟。');
  assert.equal(ask('小满，你在房间里做什么呢？').localReply,'我在窗边看小鸟。');
  for(const q of ['你在房间里做什么？我刚才发的文件讲了什么？','你在房间里做什么都行，先陪我聊聊吧','我在房间里做什么？'])
    assert.deepEqual(ask(q),{},q);
});

test('旧活动只作带时间的回顾，不能说成正在做的事',t=>{
  const {store,ask,now}=sample(t);
  const old={text:'在窗边看小鸟',time:new Date(+now-36*60000).toISOString()};
  store.emotion.life={room:old,roomLog:[old]};
  for(const q of ['你现在在房间里做什么？','你在小屋里干嘛呢？'])
    assert.match(ask(q).localReply,/13:54.*窗边看小鸟/);
  assert.match(lines(store,now).join(''),/13:54.*窗边看小鸟/);
});

test('纪念册跟随书架位置，找书和看布置不代表已经读过',t=>{
  const {store,ask}=sample(t);
  assert.match(ask('《最初的搭档》在哪儿？').localReply,/门上方.*搁板/);
  assert.match(localRoomAnswer('看看你的小屋',null),/最初的搭档/);
  const room=visitRoom(null,'buy','shelf').room;
  store.workshopRoom=visitRoom(room,'move',{id:'shelf',slot:5}).room;
  for(const reply of [ask('绿皮笔记本在哪里？').localReply,ask('你的房间里有什么？').localReply,
    propose(store,{action:'room'},'看看你的小屋').reply]) {
    assert.match(reply,/最初的搭档.*书角.*书架/);
    assert.doesNotMatch(reply,/搁板|读过|翻开了|Codex/);
  }
  assert.equal(store.workshopRoom.coins,7);
  assert.deepEqual(ask('我的绿皮笔记本在哪里？'),{});
  assert.deepEqual(ask('你读过《最初的搭档》吗？'),{});
});

test('刚过起床时间，五分钟前的小屋打盹只能当作回顾',t=>{
  const {store,ask}=sample(t);
  const wake=new Date(2026,11,26,6,2);
  t.mock.timers.setTime(+wake);
  const sleep={pose:'sleep',time:new Date(+wake-300000).toISOString(),text:'在打盹'};
  store.emotion.life={room:sleep,roomLog:[sleep]};
  assert.match(ask('你现在在房间里干嘛？').localReply,/05:57.*打盹/);
  assert.match(lines(store,wake).join(''),/05:57.*打盹/);
});

test('投递第一条时第二条刚好到点，不会漏排到下一分钟',t=>{
  const start=Date.parse('2026-12-26T06:30:00Z');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start});
  const store={settings:{quiet:{enabled:false}},reminders:{items:[0,5].map(id=>({id,dueAt:new Date(start+id).toISOString()}))},saveReminders(){}};
  const calls=[];
  const stop=startReminderLoop(store,item=>{
    calls.push(item.id);
    if(item.id===0) t.mock.timers.setTime(start+10);
  },()=>{});
  try {
    stop.checkNow();
    t.mock.timers.tick(2);
    assert.deepEqual(calls,[0,5]);
  } finally { stop(); }
});
