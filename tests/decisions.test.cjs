'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {clock,at,iso,quiet,fixture,offline,searchStub}=require('./scenario.cjs');
const {MemoryStore}=require('../core/memory'),{Workshop}=require('../core/workshop');
const {reflect,createReflectLoop}=require('../core/reflect');
const {localDateKey}=require('../core/util');
const story=require('../core/story'),intent=require('../core/intent'),diary=require('../core/diary');
const pack=require('../core/pack'),{chatReminder}=require('../core/reminder-time');
const day=localDateKey(clock),image='图片/画-小鸟.png';
const parse=q=>chatReminder(q,null,clock);
test('家庭姓名、病情与就业信息不进入自主选题和搜索，普通知识仍可查',async t=>{
  const {s}=fixture(t);
  let query;
  const {brain,calls}=offline(t,s,()=>({need:true,query}));
  const {api,requests}=searchStub(t,s,brain);
  s.settings.web.maxAutonomousPerDay=12;
  for(query of ['我女儿叫林小样','爷爷叫王小样','我老公叫林小样','王小样得了哮喘','爸爸在样例厂工作','我跟林小样观察小鸟','鸟为什么迁徙']){
    delete s.emotion.lastWebTry;
    s.emotion.life={interest:{text:query,time:iso(-1)}};
    await api.tryAutonomousWeb(clock);
    if(query!=='鸟为什么迁徙')assert.ok(!JSON.stringify(calls.at(-1)).includes(query),query);
  }
  assert.deepEqual(requests,['小鸟','鸟为什么迁徙']);
});
test('尾句撤回整组提醒，保留正常事项',()=>{
  for(const tail of ['先别设了','暂时不设了','先不提醒了','撤销吧','撤回','作废','算啦','不需要了，谢谢'])
    assert.match(parse('明天九点提醒我浇花，'+tail)?.error||'',/没有保存/);
  assert.equal(parse('提醒我明早八点浇花').text,'浇花');
  assert.equal(parse('明天九点提醒我撤销申请').text,'撤销申请');
});
test('连续时间疑似跨午夜或时段倒退时先澄清，尊重明确的日期和24小时写法',()=>{
  for(const q of ['明晚十一点提醒我关灯，十二点提醒我睡觉','明晚11点和12点分别提醒我关灯和睡觉','明天下午3点提醒我开会，4:30提醒我出门'])
    assert.match(parse(q)?.error||'',/没有保存/,q);
  assert.deepEqual(parse('提醒我明天下午3点开会，04:30出门').items.map(r=>new Date(r.dueAt).getHours()),[15,4]);
});
for(const cancel of ['算了，不用提醒我浇花了','不需要再提醒我浇花了','请不要再提醒我浇花了','麻烦你别再提醒我浇花了，谢谢'])
test('后续撤回仅使相关的慢提醒失效，导入前等待所有结果 '+cancel,async t=>{
  const {s,home}=fixture(t),queue=require('../core/chat-queue').createChatQueue(s,()=>[]);
  const pending=[];
  const brain={hasUsable:()=>true,chat:()=>new Promise(resolve=>pending.push(text=>resolve({
    reply:JSON.stringify({isReminder:true,text,dueAt:iso(24)})}))),chatStream:async()=>({reply:'好',provider:'fake'})};
  const deps={store:s,brain,workshop:home,queue,recipients:require('../core/recipients').createRecipients(s),
    web:{cancelAutonomous:quiet},fileReadSettings:()=>({enabled:false}),attachmentCharCap:()=>1000,
    remindersChanged:quiet,sendVisible:quiet,notifyNote:quiet,drawing:{},collectWebSections:async()=>[],
    requests:{prepareVision:async()=>({context:{},scope:'',vision:{}}),prepareRequest:async()=>({messages:[],options:{},stats:{}})},
    broadcastExpression:quiet,maybeReflect:quiet};
  const input=require('../ipc/chat-input').createChatInput(deps);
  const chat=require('../ipc/chat').createChat({...deps,input});
  const say=q=>queue.enqueue(()=>chat.sendMessageFlow(q,{send:quiet,persisted:quiet}));
  await say('明天这个时候提醒我喝水');
  await say('明天这个时候提醒我浇花');
  await say(cancel);
  assert.equal(pending.length,2);
  pending[1]('浇花');pending[0]('喝水');
  await queue.withImportGate(quiet);
  assert.deepEqual(new MemoryStore(s.dir).reminders.items.map(r=>r.text),['喝水']);
});
test('等同意的画题不启动，否定背景不撤销主体',()=>{
  const {drawingSubject}=require('../core/proactive');
  for(const tail of ['如果你同意的话。','等你同意再开始。','你同意吗？','等你说开始。'])
    assert.equal(drawingSubject('我想画一只小鸟，'+tail),'');
  assert.equal(drawingSubject('我决定画一只小鸟，先不画背景。'),'小鸟');
});
test('明确说画吧可以接续待同意的画题，不能恢复已反悔的画题',t=>{
  const {s,home}=fixture(t);
  const {parseTurnInput}=require('../core/chat-commands').createChatCommands(s,()=>3000,home);
  for(const tail of ['等你同意再开始。','如果你同意的话。','你同意吗？']){
    s.addMessage('assistant','我想画一只小鸟，'+tail);
    assert.equal(parseTurnInput('那你画吧').clean,'画图：小鸟');
  }
  s.addMessage('assistant','我想画一只小鸟。算了，不画了。');
  assert.throws(()=>parseTurnInput('画吧'),/画什么/);
});
const promise=(quote,text='画一只小鸟')=>({by:'child',text,quote,dueAt:iso(1)});
for(const [content,quote] of [
  ['我会画一只小鸟。算了，我不画了。','我会画一只小鸟'],
  ['我会画一只小鸟，但我后来决定不画了。','我会画一只小鸟'],
  ['你答应画一只小鸟，我会等。','你答应画一只小鸟'],
  ['你答应画一只小鸟，我会等。','答应画一只小鸟'],
  ['我会画一只小鸟，等你同意再开始。','我会画一只小鸟']
]) test('不误记承诺 '+content,async t=>{
  const {s}=fixture(t);
  s.addMessage('assistant',content);
  await reflect(s,offline(t,s,{pendingPromises:[promise(quote)]}).brain,quiet);
  assert.equal(s.promises.items.length,0);
});
test('同一原话多次改写只存一条，保留不同的画题',async t=>{
  const {s}=fixture(t),quote='我会画一只小鸟给你看';
  s.addMessage('assistant',quote+'。我会画小猫。');
  const reports=[promise(quote),promise(quote,'画小鸟'),promise(quote,quote),promise('我会画小猫','画小猫')];
  const {brain}=offline(t,s,()=>({pendingPromises:[reports.shift()]}));
  while(reports.length)await reflect(s,brain,quiet);
  assert.deepEqual(s.promises.items.map(p=>p.text),['画一只小鸟','画小猫']);
});
test('暂停计划期间的同题画，恢复后和重启后均不抵交',t=>{
  const {s,home,ask}=fixture(t);
  story.change(home,'plan',{subject:'小鸟'},at(-5));
  const id=s.story.plans[0].id;
  story.change(home,'pause',{id},at(-4));
  s.addMessage('assistant','另外一张',{drawingSubject:'小鸟',image});
  home.recordDrawing('小鸟',image);
  t.mock.timers.tick(1000);
  story.change(home,'resume',{id},new Date());
  assert.doesNotMatch(ask('小鸟画好了吗'),/发过/);
  const fresh=new Workshop(new MemoryStore(s.dir));
  assert.equal(fresh.nextWish(new Date())?.subject,'小鸟');
});
test('画好待发送时，全部进度和单独询问一致',t=>{
  const {s,ask}=fixture(t);
  s.addPromises([{text:'画小鸟',dueAt:iso(2),by:'child'}],at(-1));
  s.emotion.undeliveredDrawing={rel:image,subject:'小鸟',started:iso(-0.5)};
  for(const q of ['小鸟画好了吗','你还有哪些画没画完'])assert.match(ask(q),/等着发送/);
});
test('提醒和画作的完整名称优先于部分匹配',t=>{
  const {s,ask}=fixture(t);
  for(const text of ['吃药','吃药前喝水'])s.addReminder({text,dueAt:iso(2)});
  assert.equal(intent.propose(s,{action:'cancel',text:'吃药'},'取消吃药','',clock).record?.text,'吃药');
  for(const name of ['小鸟','小鸟与花'])s.addMessage('assistant',name,{image:'图片/画-'+name+'.png',drawingSubject:name});
  assert.match(ask('小鸟画好了吗'),/发过/);
});
test('服务错误 JSON 不推进反思进度，正常空列表仍可完成',async t=>{
  const {s}=fixture(t);
  const replies=[{status:'error',message:'服务繁忙'},{newMemories:[]}];
  const {brain}=offline(t,s,()=>replies.shift());
  await reflect(s,brain,quiet);assert.equal(s.emotion.reflectedCount,0);
  await reflect(s,brain,quiet);assert.equal(s.emotion.reflectedCount,7);
});
test('暂停再恢复后，旧反思作废，新请求能立即开始',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,()=>{
    if(calls.length===1){
      s.settings={...s.settings,routes:{memory:[]}};
      s.settings={...s.settings,routes:{memory:['fake']}};
    }
    return {newMemories:[{content:'第'+calls.length+'轮'}]};
  });
  const tick=createReflectLoop(s,brain,quiet);
  await tick();assert.equal(s.memory.facts.length,0);
  await tick();assert.equal(s.memory.facts[0]?.content,'第2轮');
});
const bundle=files=>({app:'ai-child',version:2,files:Object.fromEntries(Object.entries(files).map(([k,v])=>[k+'.json',JSON.stringify(v)]))});
test('导入拒绝字符串完成标记，兼容缺少标记的旧提醒',()=>{
  const row={id:'demo',text:'喝水',dueAt:iso(1)};
  const valid=r=>pack.validatePack(bundle({reminders:{items:[r]}})).ok;
  assert.ok(valid(row)&&valid({...row,done:false}));
  assert.ok(!valid({...row,done:'false'}));
  for(const key of ['deliveredAt','cancelledAt','expiredAt']){
    assert.ok(valid({...row,[key]:null}) && valid({...row,[key]:iso(-1)}));
    assert.ok(!valid({...row,[key]:'false'}));
  }
});
test('旧记忆包不重置本机今日次数、冷却和暂停联系',t=>{
  const {s}=fixture(t);
  const local={webAutonomous:{date:day,count:3},drawAutonomous:{date:day,count:4},contactPausedUntil:iso(5),lastWebTry:iso(-1),lastDrawTry:iso(-1),lastDrawSubject:'小鸟',lastProactiveTry:iso(-2)};
  Object.assign(s.emotion,local);
  // 真实导入工作进程只拿到目录与最少设置，需要从导入前快照恢复本机限制。
  s.saveEmotion();
  const {runImportJob}=require('../core/import-review');
  const file=path.join(s.dir,'模拟记忆包.json');
  fs.writeFileSync(file,JSON.stringify(bundle({emotion:{totalMessages:1,intimacy:5,timeline:[],lastDrawSubject:'小花'}})));
  const {digest}=runImportJob({file});
  const prepared=runImportJob({file,digest,store:{dir:s.dir}});
  assert.ok(pack.commitPack(s,prepared).ok,prepared.reason);
  const restored=new MemoryStore(s.dir);
  for(const [k,v] of Object.entries(local))assert.deepEqual(restored.emotion[k],v,k);
});
test('只有本机对话不消耗反思与日记请求，普通聊天仍可触发',async t=>{
  const {s}=fixture(t);
  s.history.messages=[];s.emotion.totalMessages=0;s.settings.reflectEvery=2;s.settings.diary={enabled:true,hour:0};
  const {brain,calls}=offline(t,s,()=>calls.length===1?{newMemories:[]}:{content:'日记'});
  const tick=createReflectLoop(s,brain,quiet);
  for(const localOnly of [true,false]){
    for(let i=0;i<2;i++){s.addMessage('user','消息'+i,{localOnly});s.addMessage('assistant','回答',{localOnly});}
    await tick();await diary.writeDiary(s,brain,clock,quiet);
    assert.equal(calls.length,localOnly?0:2);
  }
});
test('导入同日日记时手写原件另存，第二次导入不重复留底',t=>{
  const {s}=fixture(t),dir=path.join(s.dir,'日记'),name=day+'.md';
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name),'个人手写');
  const data=bundle({diary:{entries:[{date:day,time:iso(-1),content:'新的日记'}]}});
  assert.equal(pack.applyPack(s,data).diaryCopies,1);
  assert.ok(pack.applyPack(new MemoryStore(s.dir),data).ok);
  const files=fs.readdirSync(dir).filter(n=>n!==name);
  assert.equal(files.length,1);assert.equal(fs.readFileSync(path.join(dir,files[0]),'utf8'),'个人手写');
});
