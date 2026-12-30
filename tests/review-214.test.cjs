'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso,quiet}=require('./scenario.cjs');
const {createChatCommands}=require('../core/chat-commands');
const {createChatInput}=require('../ipc/chat-input');
const {createChatQueue}=require('../core/chat-queue');
const {startProactive}=require('../core/proactive');
const {reflectLife}=require('../core/life');
const {MemoryStore}=require('../core/memory');

function slowReminders(t) {
  const {s,home}=fixture(t),queue=createChatQueue(s,()=>[]);
  const replies=[],notes=[];
  const brain={hasUsable:()=>true,chat:()=>new Promise(resolve=>replies.push(text=>
    resolve({reply:JSON.stringify({isReminder:true,text,dueAt:iso(1)})})))};
  const input=createChatInput({store:s,brain,workshop:home,queue,
    recipients:require('../core/recipients').createRecipients(s),web:{cancelAutonomous:quiet},
    fileReadSettings:()=>({enabled:false}),attachmentCharCap:()=>1000,
    remindersChanged:quiet,sendVisible:quiet,notifyNote:note=>notes.push(note)});
  async function say(text){
    const turn=await input.openUserTurn(text);
    turn.reminder?.();
    return turn;
  }
  async function saved(){
    await queue.withImportGate(quiet);
    return new MemoryStore(s.dir).reminders.items.map(r=>r.text);
  }
  return {s,say,saved,replies,notes};
}

test('慢提醒里有语气词和感谢，撤回时只撤回指定的那件事',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我喝水吧，谢谢！');
  await say('明天这个时候提醒我浇花');
  await say('算了，别提醒我喝水了');
  assert.equal(replies.length,2);
  replies[1]('浇花');replies[0]('喝水');
  assert.deepEqual(await saved(),['浇花']);
});
test('对已经发出但未返回的提醒说“这两个都不用提醒了”，迟到的结果全部作废',async t=>{
  const {s,say,saved,replies}=slowReminders(t);
  s.addReminder({text:'另一个已保存的待办',dueAt:iso(2)});
  await say('明天这个时候提醒我喝水');
  await say('明天这个时候提醒我浇花');
  await say('这两个都不用提醒了');
  assert.equal(replies.length,2);
  replies[0]('喝水');replies[1]('浇花');
  assert.deepEqual(await saved(),['另一个已保存的待办']);
});
test('慢提醒的解析结果不能写入另一份存档',async t=>{
  const {s,say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我浇花');
  s.reminders={items:[]};
  replies[0]('浇花');
  assert.deepEqual(await saved(),[]);
});
test('当前回复在解析期间过期，不能无声保存一条已经到期的旧提醒',async t=>{
  const {say,saved,replies,notes}=slowReminders(t);
  await say('今天傍晚的时候提醒我浇花');
  assert.equal(replies.length,1);
  t.mock.timers.tick(2*3600000);
  replies[0]('浇花');
  assert.deepEqual(await saved(),[]);
  assert.match(notes.join(''),/已过|过去|过了/);
});
test('撤回提醒的示例和倾听内容不会真的撤回，保留一次有效保存',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我喝水');
  await say({text:'不用提醒我喝水了',listening:true});
  replies[0]('喝水');
  assert.deepEqual(await saved(),['喝水']);
});
test('调早时钟后短答“画吧”不接受未来的提议，时间追上时仍可同意',t=>{
  const {s,home}=fixture(t);
  const commands=createChatCommands(s,()=>3000,home);
  s.history.messages.push({role:'assistant',time:iso(1),content:'我想画一只小鸟，你同意吗？'});
  assert.throws(()=>commands.parseTurnInput('画吧'),/画什么/);
  t.mock.timers.tick(3600000);
  assert.equal(commands.parseTurnInput('画吧').clean,'画图：小鸟');
});
test('改钟后“十分钟后”不能给未来的追问绑定待办',t=>{
  const {s,home}=fixture(t);
  const item=s.addReminder({text:'浇花',untimed:true,dueAt:''});
  s.history.messages.push({role:'assistant',time:iso(1),pendingTodoId:item.id,content:'几点提醒你？'});
  const parse=()=>createChatCommands(s,()=>3000,home).localAnswer('十分钟后');
  assert.ok(!parse().timed?.updateId);
  t.mock.timers.tick(3600000);
  assert.equal(parse().timed.updateId,item.id);
});
for(const choice of ['draft','sketch']) test('只想私下画画但缺少依据，关闭独处也不能改成公开发消息 '+choice,async t=>{
  const {s}=fixture(t),calls=[];
  s.settings.sulk={enabled:false};
  s.settings.image={enabled:true,autonomous:true,maxPerDay:4,drawMode:'pixel'};
  s.settings.routes={};
  s.emotion.lastInteraction=iso(-5);
  const brain={hasUsable:()=>true,chat:async(messages,_suffix,options)=>{
    calls.push(options.task);
    if(options.task==='diary') {
      assert.ok(messages[0].content.includes(choice));
      return {reply:JSON.stringify({thought:'',next:choice})};
    }
    return {reply:'普通聊天'};
  }};
  const loop=startProactive(s,brain,()=>calls.push('送达'),quiet,{
    live:(at,idle)=>reflectLife(s,brain,at,idle),
    tryDrawCue:async()=>{calls.push('发起绘画');return {type:'draw',text:'画好了'};}
  });
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.deepEqual(calls,['diary']);
  assert.equal(s.emotion.lastProactiveTry,clock.toISOString());
});

test('指明两条时有三条尚未解析，不能猜测并清空全部',async t=>{
  const {say,saved,replies}=slowReminders(t);
  for(const task of ['喝水','浇花','买菜']) await say('明天这个时候提醒我'+task);
  await say('这两条都别提醒了');
  assert.equal(replies.length,3);
  replies.forEach((resolve,i)=>resolve(['喝水','浇花','买菜'][i]));
  assert.deepEqual(await saved(),['喝水','浇花','买菜']);
});
test('撤回事项末尾的“吧”是名字的一部分时，优先匹配完整事项',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我去书吧');
  await say('明天这个时候提醒我去取快递');
  await say('别提醒我去书吧了');
  assert.equal(replies.length,2);
  replies[0]('去书吧');replies[1]('去取快递');
  assert.deepEqual(await saved(),['去取快递']);
});
test('无依据的私下画画不会公开，但有依据时按原约定只留本机',async t=>{
  const {s}=fixture(t),calls=[];
  s.settings.sulk={enabled:false};
  s.settings.image={enabled:true,autonomous:true,maxPerDay:4,drawMode:'pixel'};
  s.emotion.lastInteraction=iso(-5);
  const brain={hasUsable:()=>true,chat:async()=>({reply:'{"thought":"试试蓝色的海","next":"draft"}'})};
  const loop=startProactive(s,brain,()=>calls.push('送达'),quiet,{
    live:(at,idle)=>reflectLife(s,brain,at,idle),
    tryDrawCue:async(_now,_topic,_time,_promise,keep)=>{calls.push(keep);return {type:'kept'};}
  });
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.deepEqual(calls,['draft']);
});

test('单条撤回“先别提醒我了吧”保留原有语气词兼容',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我浇花');
  await say('先别提醒我了吧');
  replies[0]('浇花');
  assert.deepEqual(await saved(),[]);
});
