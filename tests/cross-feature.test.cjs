'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {clock,at,iso,quiet,fixture,offline,searchStub}=require('./scenario.cjs');
const {MemoryStore}=require('../core/memory'),{Workshop}=require('../core/workshop');
const {reflect,createReflectLoop}=require('../core/reflect');
const {localDateKey}=require('../core/util');
const story=require('../core/story'),intent=require('../core/intent'),diary=require('../core/diary');
function chatInput(s,home,brain) {
  return require('../ipc/chat-input').createChatInput({store:s,brain,workshop:home,
    recipients:require('../core/recipients').createRecipients(s),web:{cancelAutonomous:quiet},
    fileReadSettings:()=>({enabled:false}),attachmentCharCap:()=>1000,
    remindersChanged:quiet,sendVisible:quiet,notifyNote:quiet});
}
test('自主选题和最终搜索均拦截家庭、生日、就读和确诊细节',async t=>{
  const {s}=fixture(t);
  s.settings.web.maxAutonomousPerDay=10;
  let query;
  const {brain,calls}=offline(t,s,()=>({need:true,query}));
  const {api,requests}=searchStub(t,s,brain);
  for(query of ['我的生日是五月六日','我爸爸名叫王小样','妈妈的真实名字是王小样','张小样确诊了哮喘','我在样例小学读书','我的学校是样例小学','去公园看小鸟']) {
    delete s.emotion.lastWebTry;
    s.emotion.life={interest:{text:query,time:iso(-1)}};
    await api.tryAutonomousWeb(clock);
    if(query!=='去公园看小鸟') assert.ok(!JSON.stringify(calls.at(-1)).includes(query),query);
  }
  assert.deepEqual(requests,['去公园看小鸟']);
});
test('只听多行输入和普通聊天对暗号空格的处理一致',async t=>{
  const {s,home}=fixture(t),{brain,calls}=offline(t,s,{});
  story.change(home,'code',{key:'雪夜 信号',reply:'测试回复'});
  const input=chatInput(s,home,brain);
  assert.equal((await input.openUserTurn('雪夜  信号')).localReply,'测试回复');
  const n=s.history.messages.length;
  for(const code of ['雪夜  信号','雪夜\t信号','雪夜　信号'])
    await assert.rejects(input.openUserTurn({text:'第一行\n'+code,listening:true}),/暗号/);
  assert.equal(s.history.messages.length,n);
  assert.equal(calls.length,0);
});
test('同句撤回或改口，不生成错误或部分提醒；两件独立事项照常保存',async t=>{
  const {s,home}=fixture(t),input=chatInput(s,home,offline(t,s,{}).brain);
  for(const q of ['明天九点提醒我浇花，改成十点','明天九点提醒我喝水，算了别设了','明早八点和九点分别提醒我吃饭和吃药，算了','提醒我明早八点起床，不对，是九点','明天九点提醒我浇花，改到下午三点','明天九点提醒我浇花改到十点','明早八点提醒我拿伞算了']) {
    const turn=await input.openUserTurn(q);
    assert.match(input.saveChatReminder(turn.timed,{}),/没有保存/,q);
    assert.equal(new MemoryStore(s.dir).reminders.items.length,0);
  }
  for(const pair of [['接孩子','送快递'],['接小朋友','遛狗'],['给小明打电话','洗衣服']]) {
    const turn=await input.openUserTurn('明早八点和九点分别提醒我'+pair.join('和'));
    assert.deepEqual(turn.timed.items?.map(i=>i.text),pair);
    input.saveChatReminder(turn.timed,{});
  }
  assert.equal(new MemoryStore(s.dir).reminders.items.length,6);
});

test('画题要看完整意思，条件、征询和反悔都不进入自动绘画',async t=>{
  const {s,home}=fixture(t),pro=require('../core/proactive');
  s.settings.image={enabled:true,autonomous:true,maxPerDay:3};
  const jobs=[],loop=pro.startProactive(s,offline(t,s,{wantToSpeak:false}).brain,quiet,quiet,
    {tryDrawCue:async(_,subject)=>{jobs.push(subject);return null;}});
  try {
    for(const content of ['我想画一只小鸟，但我决定不画了。','我想画一只小鸟，你觉得好不好？','如果我有空，我会画一只小鸟。','我想画一只小鸟。算了，我更想休息。']) {
      s.history.messages.push({role:'assistant',time:iso(-2),content});
      assert.equal(home.getWishes().suggestions.length,0,content);
    }
    await loop.tickNow();
    // 空画题只检查是否有已保存的待发图，不代表选中了新画题。
    assert.deepEqual(jobs.filter(Boolean),[]);
    assert.equal(pro.drawingSubject('我想画一只小鸟，给你看看。'),'小鸟');
    assert.equal(pro.drawingSubject('我想画一只小鸟。算了。我决定画一只海鸥。'),'海鸥');
  } finally {loop.stop();}
});
for(const type of ['心愿','约定','计划']) test(type+'手动画完后清掉旧待发图，保留其他画和新任务，重启一致',t=>{
  const {s,home}=fixture(t);
  if(type==='心愿') {
    s.history.messages.push({role:'assistant',time:iso(-4),content:'我想画一只小鸟'});
    home.pin(home.getWishes().suggestions[0].id);
  } else if(type==='计划') story.change(home,'plan',{subject:'小鸟'},at(-4));
  else s.addPromises([{text:'画一只小鸟',by:'child',dueAt:iso(-3)}],at(-4));
  const old={rel:'图片/画-待发.png',subject:'小鸟',wishId:home.state.wishes[0]?.id,started:iso(-2),pixel:true};
  const other={rel:'图片/画-小猫.png',subject:'小猫',started:iso(-2)};
  s.emotion.undeliveredDrawing=old;s.emotion.pausedDrawings=[other];s.saveEmotion();
  const manual='图片/画-新鸟.png';
  s.addMessage('assistant','再发一次',{drawingSubject:'小鸟',image:manual,localOnly:true});
  assert.equal(s.emotion.undeliveredDrawing.rel,old.rel);
  s.addMessage('assistant','画好了',{drawingSubject:'小鸟',image:manual});
  home.recordDrawing('小鸟',manual);
  if(type==='计划') story.change(home,'forgetPlan',{id:old.wishId});
  assert.equal(s.emotion.undeliveredDrawing?.rel,other.rel);
  s.emotion.pausedDrawings=[old,{...old,wishId:undefined,started:iso(1)}];s.saveEmotion();
  const saved=new MemoryStore(s.dir);
  new Workshop(saved);
  assert.deepEqual(saved.emotion.pausedDrawings.map(d=>d.started),[iso(1)]);
});
for(const end of ['没问题！','这次不会忘了']) test('明确重新答应不被误判为否定 · '+end,async t=>{
  const {s}=fixture(t),p={text:'画一只小鸟',by:'child',dueAt:iso(2)};
  s.addPromises([p],at(-4));
  require('../core/proactive').stopDrawingWish(s,'不用画小鸟了',null,at(-3));
  const quote='我答应画一只小鸟，'+end;
  s.history.messages.push({role:'assistant',time:iso(-1),content:quote});
  await reflect(s,offline(t,s,{pendingPromises:[{...p,quote}]}).brain,quiet);
  assert.equal(s.promises.items.length,2);
});
test('首次记约定也必须有唯一、同人、同题的肯定原话',async t=>{
  const {s}=fixture(t),p={text:'画一只小鸟',by:'child',dueAt:iso(2)};
  const quote='我答应画一只小鸟';
  s.history.messages.push({role:'assistant',time:iso(-1),content:quote+'。我没答应画小猫。'});
  const pendingPromises=[p,{...p,quote,by:'user'},{...p,quote,by:null},{...p,quote,text:'画小狗'},
    {...p,quote:'我会画一只小鸟'},{...p,quote:'答应画小猫',text:'画小猫'}];
  await reflect(s,offline(t,s,{pendingPromises}).brain,quiet);
  assert.equal(s.promises.items.length,0);
});
test('停用日记三轮后当天仍能恢复',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{content:'每日一记'});
  s.settings.routes.diary=[];s.settings.diary={enabled:true,hour:0};
  s.history.dailyUsers={date:localDateKey(clock),count:4};
  let tick;
  t.mock.method(global,'setInterval',fn=>{tick=fn;return 0;});
  const stop=diary.startDiaryLoop(s,brain,quiet);
  try {
    for(let i=0;i<3;i++) await tick();
    assert.equal(calls.length,0);
    s.settings.routes.diary=['fake'];await tick();
    assert.equal(s.diary.entries[0]?.content,'每日一记');
  } finally {stop();}
});

test('意图判断与主聊天都避开冷却服务商，原文仅发一次',async t=>{
  const {s}=fixture(t);
  s.settings.providers.push({...s.settings.providers[0],id:'next',model:'next'});
  s.settings.routes.chat=['fake','next'];s.settings.intent={reminder:true};s.settings.comfort.flags.intent=true;
  const {brain,calls}=offline(t,s,{action:'chat'});
  for(let i=0;i<2;i++)brain.health.record(brain.health.entry('fake'),+clock,Error('HTTP 429'));
  await brain.chat([{role:'user',content:'嗨'}],null,{task:'chat'});
  await intent.assess(s,brain,'晚上提醒我把花盆搬回来');
  assert.deepEqual(calls.map(c=>c.model),['next','next']);
});
test('画画进度包含尚未转成心愿的查资料计划，暂停取消及时可见',t=>{
  const {home,ask,s}=fixture(t);
  story.change(home,'plan',{subject:'小鸟',web:true},at(-5));
  const id=s.story.plans[0].id;
  for(const [action,expected] of [['',/查资料/],['pause',/暂停/],['cancel',/取消/]]) {
    if(action) story.change(home,action,{id},at(-1));
    assert.match(ask('小鸟画好了吗'),expected);
    if(action!=='cancel')assert.match(ask('你还有哪些画没画完'),expected);
  }
});
test('从备份恢复的第 201 个待办仍能访问，显式限制依然有效',t=>{
  const {s}=fixture(t);
  const items=Array.from({length:201},(_,i)=>({id:'id'+i,text:'提醒'+i,done:false,dueAt:iso(i+1)}));
  require('../core/pack').applyPack(s,{app:'ai-child',version:2,files:{'reminders.json':JSON.stringify({items})}});
  const saved=new MemoryStore(s.dir),{listItems}=require('../core/reminders');
  assert.equal(listItems(saved,10).length,10);
  assert.equal(listItems(saved).length,201);
});
test('收走书架后立刻更新位置和聊天描述',t=>{
  const {s,home,ask}=fixture(t);
  home.furnishRoom('visit',null,clock);home.furnishRoom('buy','shelf',clock);
  const go={action:'walk',text:'书架'};
  intent.apply(s,home,go,intent.propose(s,go,'走到书架旁边','',clock),clock);
  assert.equal(s.emotion.life.room.id,'shelf');
  home.furnishRoom('house',{op:'place',space:'store',id:'shelf'},clock);
  assert.notEqual(s.emotion.life.room.id,'shelf');
  assert.doesNotMatch(ask('你现在在小屋里干嘛'),/书架/);
});
test('重发图片继续指向原始画题，且不把重发时间当作创作时间',t=>{
  const {s}=fixture(t),image='图片/画-蓝鸟.png';
  s.history.messages.push({role:'assistant',image,drawingSubject:'蓝鸟',time:iso(-1),content:'先给你看这张蓝鸟'});
  s.addMessage('assistant','我再发一次',{image,localOnly:true});
  const item=require('../core/image').recentArtwork('这张图是你画的吗',s.history.messages);
  assert.equal(item?.drawingSubject,'蓝鸟');assert.equal(item.time,iso(-1));
});
test('养多只宠物不互相冲突，真正的生日冲突仍保留',t=>{
  const {home,s}=fixture(t);
  s.teachFact('用户养了一只猫');s.teachFact('用户养了一只狗');
  assert.equal(story.view(home).conflicts.length,0);
  s.teachFact('用户生日是五月六日');s.teachFact('用户生日是六月六日');
  assert.equal(story.view(home).conflicts.length,1);
});
test('同 ID 服务换模型后，延迟用量只记旧请求',async t=>{
  const {s}=fixture(t),{brain}=offline(t,s,()=>{
    const old=s.settings;
    s.settings={...old,providers:[{...old.providers[0],model:'replacement'}]};
    brain.health.changed(old);
    return {content:'旧回复'};
  },{total_tokens:17});
  const old=brain.health.entry('fake');
  await brain.chat([{role:'user',content:'请回答'}],null,{task:'chat'});
  assert.equal(brain.health.entry('fake').tokens,0);assert.equal(old.tokens,17);
});
test('自主选题未发请求不占次数或冷却，实际发出但未选题计一次',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{need:false}),{api}=searchStub(t,s,brain);
  s.settings.routes.proactive=[];
  await api.tryAutonomousWeb(clock);
  assert.equal(s.emotion.webAutonomous?.count||0,0);assert.ok(!s.emotion.lastWebTry);
  s.settings.routes.proactive=['fake'];await api.tryAutonomousWeb(clock);
  assert.equal(calls.length,1);assert.equal(s.emotion.webAutonomous.count,1);
});
test('反思途中暂停不落盘，恢复后不被重试计时挡住',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,()=>{
    if(calls.length===1) s.settings={...s.settings,routes:{memory:[]}};
    return {newMemories:[{content:'第'+calls.length+'轮观察'}]};
  });
  const tick=createReflectLoop(s,brain,quiet);
  await tick();
  assert.equal(new MemoryStore(s.dir).memory.facts.length,0);
  assert.ok(!s.emotion.reflectedCount);
  s.settings.routes.memory=['fake'];await tick();
  assert.equal(calls.length,2);assert.equal(s.memory.facts[0]?.content,'第2轮观察');
});
test('自动补记前为外部编辑的日记单独留底，程序原样生成的文件不重复备份',async t=>{
  const {s}=fixture(t),{brain}=offline(t,s,{content:'今日记录'});
  const day=localDateKey(clock),dir=path.join(s.dir,'日记'),file=path.join(dir,day+'.md');
  s.settings.diary={enabled:true,hour:0};s.history.dailyUsers={date:day,count:2};
  const add=async()=>{s.history.dailyUsers.count+=11;assert.ok((await diary.writeDiary(s,brain,clock,quiet)).ok);};
  await add();await add();
  assert.equal(fs.readdirSync(dir).length,1);
  for(const note of ['手动补上的第一句','第二次修改']) {
    fs.writeFileSync(file,note);await add();
    assert.match(fs.readFileSync(file,'utf8'),/今日记录/);
  }
  const copies=fs.readdirSync(dir).filter(f=>!f.endsWith(day+'.md')).map(f=>fs.readFileSync(path.join(dir,f),'utf8'));
  assert.deepEqual(copies.sort(),['手动补上的第一句','第二次修改'].sort());
});

test('同题不同动作、重复证据和反问都不算承诺，用户原话只能归给用户',async t=>{
  const {s}=fixture(t);
  const text='画一只小鸟',p={text,by:'child',dueAt:iso(2)};
  for(const content of ['我会看一只小鸟','我答应画一只小鸟','我答应画一只小鸟','我保证画一只小鸟，没问题吗？'])
    s.history.messages.push({role:'assistant',content,time:iso(-1)});
  const quote='我答应带你看海';
  s.history.messages.push({role:'user',content:quote,time:iso(-1)});
  await reflect(s,offline(t,s,{pendingPromises:[...['我会看一只小鸟','我答应画一只小鸟','我保证画一只小鸟'].map(q=>({...p,quote:q})),
    {...p,text:'带你看海',quote,by:'user'}]}).brain,quiet);
  assert.deepEqual(s.promises.items.map(p=>[p.by,p.text]),[['user','带你看海']]);
});
test('选题服务回退只算一轮，存档失败时不请求、不留下假冷却',async t=>{
  const {s}=fixture(t);
  s.settings.providers.push({...s.settings.providers[0],id:'next',model:'next'});
  let round=0;
  const {brain,calls}=offline(t,s,()=>{
    if(++round===1) throw Error('模拟服务不可用');
    return {need:true,query:'候鸟如何迁徙'};
  });
  const {api,requests}=searchStub(t,s,brain);
  const save=t.mock.method(s,'saveEmotion',()=>{throw Error('模拟磁盘忙');});
  await api.tryAutonomousWeb(clock);
  assert.equal(calls.length,0);assert.ok(!s.emotion.lastWebTry && !s.emotion.webAutonomous);
  save.mock.restore();
  await api.tryAutonomousWeb(clock);
  assert.deepEqual(calls.map(c=>c.model),['fixture','next']);
  assert.deepEqual(requests,['候鸟如何迁徙']);
  assert.equal(new MemoryStore(s.dir).emotion.webAutonomous.count,1);
});
test('日记留底失败时保留手改文件，应用内的日记仍可打开',async t=>{
  const {s}=fixture(t),{brain}=offline(t,s,{content:'今天的原文'});
  const file=path.join(s.dir,'日记',localDateKey(clock)+'.md');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'我的补充');
  t.mock.method(fs,'copyFileSync',()=>{throw Error('无法留底');});
  const logs=[];
  assert.ok((await diary.writeDiary(s,brain,clock,m=>logs.push(m),{force:true})).ok);
  assert.equal(fs.readFileSync(file,'utf8'),'我的补充');
  assert.equal(new MemoryStore(s.dir).diary.entries[0].content,'今天的原文');
  assert.ok(logs.some(m=>m.includes('无法留底')));
});

test('暂停旧画时另外分享同题新画，暂停结束后重启仍保留原稿',t=>{
  const {s}=fixture(t);
  const rel='图片/画-旧鸟.png';
  s.emotion.undeliveredDrawing={rel,subject:'小鸟',started:iso(-3)};
  s.emotion.drawingStops=[{key:'小鸟',before:+at(-2),until:+at(1)}];
  s.saveEmotion();
  s.addMessage('assistant','另外画的一只',{image:'图片/画-新鸟.png',drawingSubject:'小鸟'});
  assert.equal(s.emotion.undeliveredDrawing?.rel,rel);
  t.mock.timers.setTime(+at(2));
  const restored=new MemoryStore(s.dir);
  new Workshop(restored);
  assert.equal(restored.emotion.undeliveredDrawing?.rel,rel);
  restored.addMessage('assistant','原来那只也发出来了',{image:rel,drawingSubject:'小鸟'});
  assert.ok(!restored.emotion.undeliveredDrawing);
});
