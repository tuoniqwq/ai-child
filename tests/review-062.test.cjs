const test=require('node:test');
const assert=require('node:assert/strict');
const {localReminder,reminderReply}=require('../core/reminder-time');
const {MemoryStore}=require('../core/memory');
const {proactiveGate}=require('../core/proactive');
const {localClockAnswer}=require('../core/util');
const {looksLikeDrawAsk,recentArtwork}=require('../core/image');

const now=new Date(2026,11,31,16,50);
const tomorrow=(h,m=0)=>new Date(2027,0,1,h,m).toISOString();
test('中午十一点保留上午时刻，一点换算为十三点，矛盾时段不入库',()=>{
  for(const [q,h,m] of [['十一点半',11,30],['11:50',11,50],['十二点',12,0],['一点一刻',13,15]]) {
    assert.equal(localReminder('明天中午'+q+'提醒我吃饭',now).dueAt,tomorrow(h,m));
  }
  assert.ok(localReminder('明天中午七点提醒我出门',now).error);
});
test('多个时间共享日期、时段和事项，跨年和两种语序都能识别',()=>{
  for(const q of ['提醒我明天早上八点半和九点都喝水','明天八点半、九点分别提醒我喝水']) {
    const batch=localReminder(q,now);
    assert.deepEqual(batch.items,[{text:'喝水',dueAt:tomorrow(8,30)},{text:'喝水',dueAt:tomorrow(9)}]);
    assert.match(reminderReply(batch),/08:30:00.*喝水.*\n.*09:00:00.*喝水/);
  }
  assert.deepEqual(localReminder('明天下午三点和四点提醒我读书',now).items.map(i=>i.dueAt),[tomorrow(15),tomorrow(16)]);
  assert.equal(localReminder('明天八点和八点提醒我喝水',now).dueAt,tomorrow(8));
  assert.ok(localReminder('明天八点和25点提醒我喝水',now).error);
  assert.equal(localReminder('明天八点或九点提醒我喝水',now),null);
});
test('两条提醒一起写盘，容量不足或写入失败都不保留半批',()=>{
  const before=Array.from({length:199},()=>({done:false}));
  const store=Object.create(MemoryStore.prototype);
  store.reminders={items:before};
  const entries=localReminder('明天八点和九点提醒我喝水',now).items;
  let writes=0;
  store.saveReminders=()=>{writes++;throw Error('模拟写入失败')};
  assert.throws(()=>store._addReminders(entries),{code:'REMINDER_LIMIT'});
  assert.equal(writes,0);
  before[0].done=true;
  assert.throws(()=>store._addReminders(entries),/模拟写入失败/);
  assert.equal(store.reminders.items,before);
  store.saveReminders=()=>writes++;
  const saved=store._addReminders(entries);
  assert.equal(writes,2);
  assert.equal(store.reminders.items.length,200);
  assert.notEqual(saved[0].id,saved[1].id);
});
test('教画和回顾历史不出图，明确画图仍出图',()=>{
  for(const q of ['你能教我画一只猫吗？','教教我怎么画一张风景画','你还记得我让你画一只猫吗？']) {
    assert.equal(looksLikeDrawAsk(q),false,q);
  }
  for(const q of ['帮我画一只猫','画图：老师教我画一只猫','你能画一只猫吗']) assert.ok(looksLikeDrawAsk(q),q);
});
test('指定昨天的画优先于最近一张，调换语序不影响定位',()=>{
  const history=[30,31].map(day=>({role:'assistant',time:new Date(2026,11,day,12).toISOString(),image:'图片/画-'+day+'.png'}));
  for(const q of ['你昨天画的那张图是什么颜色？','昨天你画的那张图是什么颜色？','昨天画的那张图是什么颜色？']) {
    assert.equal(recentArtwork(q,history,now).image,history[0].image,q);
  }
  for(const q of ['你今天画了什么？','今天你画了什么？']) assert.equal(recentArtwork(q,history,now).image,history[1].image);
});
test('任务和异地问题留给完整对话处理，纯校时继续读本机',()=>{
  for(const q of ['帮我测试麦克风，现在几点了？','我在东京测试，现在几点了？','请把时间表改好，现在几点？']) {
    assert.equal(localClockAnswer(q,now),'',q);
  }
  assert.match(localClockAnswer('孩子，时间观念应该修好了，你看看现在几点',now),/16:50/);
});
test('主动间隔从实际发出算起，即使有新话题也不能提前',()=>{
  const ago=ms=>new Date(+now-ms).toISOString();
  const store={settings:{proactiveMinutes:15},emotion:{
    lastProactiveTry:ago(16*60000),recentProactive:[{time:ago(13.5*60000)}]
  }};
  assert.equal(proactiveGate(store,now,[true]).ask,false);
  assert.equal(proactiveGate(store,new Date(+now+89999),[true]).ask,false);
  assert.equal(proactiveGate(store,new Date(+now+90000),[true]).ask,true);
});
