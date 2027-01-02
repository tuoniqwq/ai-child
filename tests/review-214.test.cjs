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
  const brain={hasUsable:()=>true,isUsable:()=>true,chat:()=>new Promise(resolve=>replies.push(text=>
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

test('明确禁止 AI 看附件时，正文不入聊天、不交给模型，正常授权仍可用',async t=>{
  const {say}=slowReminders(t);
  const file={name:'摘录.txt',content:'附件中的虚构私密文字'};
  for(const text of ['别让AI看到这份文件','请不要让人工智能读取附件','不允许给 AI 看','不要拿这份文件给大模型看','不给AI看','不让人工智能看']){
    const turn=await say({text,file});
    assert.ok(turn.userItem.localOnly,text);
    assert.equal(turn.hasAttachment,false);
    assert.ok(!turn.userItem.content.includes(file.content));
  }
  const {localOnlyRequest}=require('../core/fileaccess');
  for(const text of ['想让 AI 看一下这份文件','这篇文章讲的是人工智能','请分别给 AI 看'])
    assert.equal(localOnlyRequest(text),false,text);
});

test('再次阅读只匹配当前可见的附件和回复，调早时间不能回退到另一份旧文件',t=>{
  const {s}=fixture(t);
  const route=require('../core/recipients').createRecipients(s).fileRoute();
  const fileOrigin=require('../core/file-context').origin(route);
  const pair=(name,h)=>[{role:'user',time:iso(h),textLength:1,content:'读\n\n附件《'+name+'》\n模拟正文'},
    {role:'assistant',time:iso(h+1),fileOrigin,content:'收到'}];
  const recent=pair('乙.txt',1);
  s.history.messages=[...pair('甲.txt',-3),...recent];
  const reuse=()=>require('../core/intent').propose(s,{action:'file'},'上一份再看看',route,new Date()).attachment;
  assert.equal(reuse(),undefined);
  t.mock.timers.tick(3600000);assert.equal(reuse(),undefined);
  t.mock.timers.tick(3600000);assert.equal(reuse().name,'乙.txt');
  for(const row of recent){
    row.localOnly=true;assert.equal(reuse(),undefined);delete row.localOnly;
    const time=row.time;
    row.time='无效时间';assert.equal(reuse(),undefined);row.time=time;
  }
});

test('请翻译或复述带操作的例句时，不启动提醒解析、画图和联网',async t=>{
  const {say,replies}=slowReminders(t);
  for(const text of ['请你翻译一下：十分钟后提醒我喝水','请把这句话翻译成英文：画一只小鸟','请用英文复述：帮我搜索海鸥']){
    const turn=await say(text);
    assert.ok(turn.discussion,text);
    assert.ok(!turn.timed && !turn.drawRequested && !turn.reminder);
  }
  assert.equal(replies.length,0);
  assert.equal((await say('明天九点提醒我翻译这句话')).timed.text,'翻译这句话');
});

test('画图当句撤回无需发起新画，也不取消以前的心愿',async t=>{
  const {s,say}=slowReminders(t);
  s.addMessage('assistant','我想画月亮。');
  for(const tail of ['撤销吧','算了','不需要了，谢谢','先别生成了','还是取消吧']){
    const text='画一只小鸟，'+tail;
    const turn=await say(text);
    assert.ok(!turn.drawRequested,text);
    assert.ok(!require('../core/intent').propose(s,{action:'draw',text:'小鸟'},text).drawing);
  }
  assert.equal(require('../core/proactive').looseWish(s,clock).subject,'月亮');
  assert.equal((await say('画一只小鸟，背景是蓝天')).drawRequested,true);
});

test('礼貌撤画和暂时停笔都只针对指定画题',async t=>{
  const {s,say}=slowReminders(t);
  s.addMessage('assistant','我想画月亮。');
  s.addMessage('assistant','我想画小鸟。');
  await say('麻烦你先别画小鸟了，谢谢！');
  const pending=()=>require('../core/proactive').looseWish(s,new Date())?.subject;
  assert.equal(pending(),'月亮');
  t.mock.timers.tick(5*3600000);
  assert.equal(pending(),'小鸟');
  await say('别画小鸟了，谢谢');
  assert.equal(pending(),'月亮');
});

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
test('手选附件后明确撤回，不写入正文，也不把本轮发给模型',async t=>{
  const {say}=slowReminders(t),file={name:'报告.txt',content:'只用于本机测试的正文'};
  for(const text of ['总结这份文件，撤销吧，谢谢','等我确认再读','先别打开这份文件了','先等我确认','等我确认再发送','暂时别读附件']){
    const turn=await say({text,file});
    assert.ok(turn.userItem.localOnly,text);
    assert.ok(!turn.hasAttachment && !turn.userItem.content.includes(file.content));
    assert.match(turn.localReply,/没有发送/);
  }
  const normal=await say({text:'帮我总结取消订阅的方法',file});
  assert.equal(normal.hasAttachment,true);
  assert.equal((await say({text:'帮我总结文件里的确认流程',file})).hasAttachment,true);
});

test('点名撤销尚在解析的提醒，迟到的结果不再落盘，也不多解析一句撤销',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我喝水');
  await say('明天这个时候提醒我浇花');
  await say('请撤回喝水的提醒，谢谢');
  assert.equal(replies.length,2);
  replies[0]('喝水');replies[1]('浇花');
  assert.deepEqual(await saved(),['浇花']);
});

test('只有一件待解析任务时可以撤销刚才的提醒，不动已保存的记录',async t=>{
  const {s,say,saved,replies}=slowReminders(t);
  s.addReminder({text:'已保存的事',dueAt:iso(2)});
  await say('明天这个时候提醒我喝水吧');
  await say('取消刚才的提醒');
  replies[0]('喝水');
  assert.deepEqual(await saved(),['已保存的事']);
});

test('撤回刚才的提醒只定位上一条请求，后面已有新提醒时不能取消更早的解析',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我喝水');
  await say('明天早上九点提醒我开会');
  await say('撤销刚才的提醒');
  replies[0]('喝水');
  assert.deepEqual(await saved(),['喝水']);
});

test('点名撤销不能仅凭相同末尾误伤另一件事',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我给小狗喝水');
  await say('撤销喝水的提醒');
  await say('别提醒我喝水了');
  replies[0]('给小狗喝水');
  assert.deepEqual(await saved(),['给小狗喝水']);
});

test('两项仍在解析，撤销刚才那条只撤掉最后一条',async t=>{
  const {say,saved,replies}=slowReminders(t);
  await say('明天这个时候提醒我喝水');
  await say('明天这个时候提醒我浇花');
  await say('撤销刚才的提醒');
  replies[1]('浇花');replies[0]('喝水');
  assert.deepEqual(await saved(),['喝水']);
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
