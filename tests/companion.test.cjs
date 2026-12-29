'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,quiet,clock,at,iso,offline}=require('./scenario.cjs');
const {chatReminder,declinesNewReminder}=require('../core/reminder-time');
const {drawingSubject}=require('../core/proactive');
const {createChatCommands}=require('../core/chat-commands');
const parse=q=>chatReminder(q,null,clock);
test('尾句加语气词或致谢也能撤回，不能把取消订阅当作撤回',()=>{
  for(const tail of ['先别设了哈','先别设置了哦','先不设了谢谢','不用提醒我啦，谢谢你！']){
    const text='明天九点提醒我浇花，'+tail;
    assert.match(parse(text)?.error||'',/没有保存/,tail);
    assert.ok(declinesNewReminder(text));
  }
  assert.equal(declinesNewReminder('明天九点提醒我取消订阅，谢谢'),false);
});
test('15:00 和下午三点都能识别后一句 4:30 的歧义',()=>{
  for(const first of ['15:00','15点','下午三点'])
    assert.match(parse('提醒我明天'+first+'开会，4:30出门')?.error||'',/上午还是下午/);
  assert.equal(parse('提醒我明天15:00开会，04:30出门').items.length,2);
});
test('截止说明不会生成“前到就行”这样的第二条提醒',()=>{
  const r=parse('提醒我明天九点开会。十点前到就行');
  assert.equal(r.text,'开会。十点前到就行');
  assert.equal(parse('提醒我明天九点开会，十点出门').items.length,2);
});
const offers=['等你允许再画。','等你同意我再画，好不好？','你愿意吗？','等你同意了再画。','等你点头我再动笔。','等你答应我再画。','等你说可以再开始。','你要是喜欢我就画。'];
test('征求意见时不会自行开画',()=>{
  for(const t of offers)assert.equal(drawingSubject('我想画一只小鸟，'+t),'',t);
});
test('同意接画只解除上一条的同意条件',t=>{
  const {s,home}=fixture(t),{parseTurnInput}=createChatCommands(s,()=>3000,home);
  for(const tail of offers){
    s.addMessage('assistant','我想画一只小鸟，'+tail);
    assert.equal(parseTurnInput('那你画吧').clean,'画图：小鸟');
  }
  s.addMessage('assistant','我想画一只小鸟，但我决定不画了，你愿意吗？');
  assert.throws(()=>parseTurnInput('画吧'));
});
test('另一句的关心不取消愿望，后续反悔仍有效',()=>{
  assert.equal(drawingSubject('我想画一只小鸟。你今天要是累了就早点休息。'),'小鸟');
  assert.equal(drawingSubject('我想画一只小鸟。算了，不画了。'),'');
});
const health=require('../core/activity-status');
const {createChatInput}=require('../ipc/chat-input');
function inputFor(s,home,brain){
  return createChatInput({store:s,brain,workshop:home,recipients:require('../core/recipients').createRecipients(s),
    web:{cancelAutonomous:quiet},fileReadSettings:()=>({enabled:false}),attachmentCharCap:()=>1000,
    remindersChanged:quiet,sendVisible:quiet,notifyNote:quiet});
}
test('复杂提醒允许模型建议追问，本机负责措辞，不写入模糊事项',async t=>{
  const {s,home}=fixture(t);s.settings.intent={reminder:true};
  const {brain,calls}=offline(t,s,{action:'clarifyTasks',text:'不该执行的建议'});
  const input=inputFor(s,home,brain);
  const turn=await input.openUserTurn('提醒我明早八点出发，九点的车');
  assert.match(turn.localReply,/一条还是几条/);
  assert.equal(s.reminders.items.length,0);assert.equal(calls.length,1);
  assert.ok(!require('../core/intent').decode('{"action":"clarifyTime"}',['drawing']));
});
test('连续 30 轮本机回放，查询任务、撤回和自检不出网，已提醒不等于完成',async t=>{
  const {s,home}=fixture(t),{brain,calls}=offline(t,s,{});
  const input=inputFor(s,home,brain);
  s.addReminder({text:'浇花',dueAt:iso(1)});
  for(let i=0;i<30;i++){
    const text=['任务进度','后台状态','明早八点提醒我出门，先别设了哈'][i%3];
    const turn=await input.openUserTurn(text);
    if(i%3===2)assert.match(turn.timed?.error||'',/没有保存/);
    else {
      assert.ok(s.history.messages.at(-1).localOnly);
      assert.match(turn.localReply,i%3? /主动联系/:i>=15?/已提醒，待完成/:/等待提醒/);
    }
    if(i===14){t.mock.timers.tick(3600000);s.markReminderDelivered(s.reminders.items[0].id,new Date());}
    s.addMessage('assistant',turn.localReply||turn.timed.error,{localOnly:true});
  }
  assert.equal(calls.length,0);assert.equal(s.reminders.items.length,1);
});
test('后台记录限制数量，合并重复状态，安静和失败分别显示',async t=>{
  const {s}=fixture(t);
  for(let i=0;i<30;i++)health.record(s,'测试',String(i));
  const loop=require('../core/proactive').startProactive(s,{hasUsable:()=>true},quiet,quiet,{live:async()=>'quiet'});
  try{await loop.tickNow();}finally{loop.stop();}
  const v=health.report(s);
  assert.equal(v.events.length,24);assert.match(v.events[0].result,/安静/);
  assert.ok(v.rows.some(r=>r[0]==='最短间隔结束'));
  assert.ok(!JSON.stringify(v).includes('想看看鸟儿怎么飞'));
  health.record(s,'提醒','失败');health.record(s,'提醒','失败');
  assert.equal(health.report(s).events[0].count,2);
});
test('自主查询中的同行者只留下公开类别，普通短主题不受影响',()=>{
  const {autonomousTopic}=require('../core/public-topic');
  assert.equal(autonomousTopic('邻居林小样带小鸟散步'),'小鸟');
  assert.equal(autonomousTopic('昨天和林小样一起去吃饭'),'');
  assert.equal(autonomousTopic('燕子如何迁徙'),'燕子如何迁徙');
});
const companion=require('../core/companion'),growth=require('../core/growth'),agency=require('../core/agency');
const story=require('../core/story'),life=require('../core/life');
const {MemoryStore}=require('../core/memory');
const image='图片/像素画-独处.png';
function think(s,reply,change=quiet){
  const fields={},changes={};
  const notes=growth.options(s,['growth','interest'],clock,fields);
  change();
  growth.update(s,fields,reply,changes,clock);
  return {notes,fields,changes};
}
test('重新拾起打算需要本人选择、理由和仍然相同的来源，不自动许诺',t=>{
  const {s}=fixture(t);
  const past={text:'学折纸',ended:iso(-72),time:iso(-96)};
  s.emotion.life={pastPursuits:[past]};
  for(const r of [{},{rethink:'重拾'},{motive:'想试试看'}])assert.equal(think(s,r).changes.pursuit,undefined);
  const r={rethink:'重拾',motive:'发现新的折法'};
  assert.equal(think(s,r).changes.pursuit.text,'学折纸');
  assert.equal(think(s,r,()=>s.emotion.life.pastPursuits=[]).changes.pursuit,undefined);
  assert.equal(s.promises.items.length,0);
});
test('追问有前因，不继承优先联网，不复活已放下的问题，不带私人信息',t=>{
  const {s}=fixture(t);
  const old={text:'鸟为什么会飞',follow:true,time:iso(-8),steps:[{text:'翅膀会扇动',time:iso(-6)}]};
  s.emotion.life={question:old};
  const r={branch:'燕子如何悬停？'};
  const {changes}=think(s,r);
  assert.equal(changes.question.from,old.text);assert.equal(changes.question.follow,false);
  assert.equal(changes.pastQuestions[0].closed,iso(0));
  assert.equal(think(s,{...r,clue:'放下'}).changes.question.closed,iso(0));
  assert.equal(think(s,{branch:'我女儿叫林小样，为什么喜欢鸟？'}).changes.question,undefined);
  assert.equal(think(s,r,()=>s.emotion.life.question={...old,text:'另一件事'}).changes.question,undefined);
});
test('家具审美要跨天主动选择，随机活动和用户买家具不能充数，关闭开关后停止使用',t=>{
  const {s}=fixture(t);
  s.emotion.life={roomLog:[{id:'lamp',time:iso(-32)},{id:'lamp',time:iso(-1)}]};
  assert.equal(companion.choices(s,clock),'');
  const choose=h=>{
    const change={thought:{text:'想看看灯光'}};
    agency.interpret(s,agency.questions(s,['thought'],at(h)),{focus:'lamp'},change,at(h));
    Object.assign(s.emotion.life,change);
  };
  choose(-25);choose(-24);assert.equal(companion.choices(s,clock),'');
  choose(0);assert.match(growth.colorHint(s,clock),/落地灯/);
  const release={thought:{text:'换个角落'}};
  agency.interpret(s,agency.questions(s,['thought'],clock),{focus:'release'},release,clock);
  assert.deepEqual(release.roomChoices,[]);
  s.settings.comfort.flags.room=false;
  assert.equal(companion.choices(s,clock),'');
});
test('报时自纠有明确的消息时间，只建议一次，私密对话和过期线索不触发',t=>{
  const {s}=fixture(t);
  s.history.messages=[{role:'user',content:'几点了',time:iso(-1)},{role:'assistant',content:'现在是 08:00',time:iso(-1)}];
  assert.match(story.correction(s,clock,true),/13:00/);
  assert.equal(story.correction(s,clock,true),'');
  assert.equal(story.correction(s,at(6)),'');
  s.history.messages[1].content='这会儿八点过一点。';
  assert.match(story.correction(s,clock),/13:00/);
  s.history.messages[0].content='东京现在几点？';
  assert.equal(story.correction(s,clock),'');
  s.history.messages[0].content='现在几点？';
  s.history.messages[1].content='现在一点。';
  assert.equal(story.correction(s,clock),'');
  s.history.messages[1].content='现在是 08:00';
  s.history.messages[0].localOnly=true;
  assert.equal(story.correction(s,clock),'');
});
test('纠正过的记忆可以提醒改口，潜在误报只提示核实不会改写存档',t=>{
  const {s}=fixture(t);
  require('../core/continuity').supersede(s.memory,'喜欢红色','喜欢蓝色');
  s.history.messages.push({role:'assistant',time:iso(-1),content:'喜欢红色。'});
  assert.match(story.correction(s,clock),/旧记忆/);
  s.history.messages.at(-1).content='已经设好提醒了。';
  assert.match(story.correction(s,clock),/没有核实/);
  assert.equal(s.reminders.items.length,0);
});
test('共同经历只给日期和类型，隐藏正文、路径、未来记录，开关关闭后保持安静',t=>{
  const {s,ask}=fixture(t);
  s.lastSharedArt=iso(-26);
  s.story={book:{name:'秘密标题',notes:['私人内容'],lastNoteAt:iso(-48)}};
  const text=ask('我们一起做过什么？');
  assert.match(text,/一起画/);assert.match(text,/共读/);
  assert.doesNotMatch(companion.sharedHint(s,clock),/秘密|私人/);
  s.lastSharedArt=iso(1);assert.doesNotMatch(companion.sharedHint(s,clock),/一起画/);
  s.settings.comfort.flags.growth=false;
  assert.equal(companion.sharedHint(s,clock),'');
});
test('草稿隔天可以留白、继续、放下或不选，原图路径从不交给反思模型',t=>{
  const {s}=fixture(t);
  const r={time:iso(-30),image,draft:'rest'};
  s.emotion.life={sketches:[r]};
  for(const [choice,stage] of [['留白','keep'],['接着画','resume'],['放下','away'],['','rest'],['发布','rest']]){
    const {fields,notes,changes}=think(s,{sketchChoice:choice});
    assert.doesNotMatch(JSON.stringify([fields,notes]),/独处.png/);
    assert.equal((changes.sketches || [r])[0].draft,stage);
    assert.equal(s.emotion.undeliveredDrawing,undefined);
  }
  const late=think(s,{sketchChoice:'接着画'},()=>s.sharedOriginals.add(image));
  assert.ok(!late.changes.sketches);assert.equal(companion.drafts(s).length,0);
});
test('独处选择写盘后可重启，空结果不改旧画、不补发消息，成长关闭后忽略模型越权字段',async t=>{
  const {s}=fixture(t);
  s.emotion.life={sketches:[{time:iso(-27),image,draft:'rest'}]};
  const {brain,calls}=offline(t,s,{sketchChoice:'接着画',thought:'我想试另一种颜色',next:'quiet'});
  assert.equal(await life.reflectLife(s,brain,clock),'quiet');
  assert.equal(new MemoryStore(s.dir).emotion.life.sketches[0].draft,'resume');
  assert.equal(calls.length,1);assert.ok(!JSON.stringify(calls).includes(image));
  assert.equal(s.history.messages.length,1);
  s.settings.comfort.flags.growth=false;
  assert.equal(companion.drafts(s).length,0);
  assert.ok(!think(s,{sketchChoice:'留白'}).changes.sketches);
});
test('旧版待发图缺少时间时只认相同心愿编号，同题的另一份和未来成稿不能顶替',t=>{
  const {s}=fixture(t),{drawingStatus}=require('../core/plan-state');
  const pending={subject:'海鸥',rel:image,wishId:'one'};
  s.emotion.undeliveredDrawing=pending;
  const read=id=>drawingStatus(s,'海鸥',iso(-4),id,clock,iso(-1));
  assert.equal(read('one'),'已画好，待分享');
  assert.equal(read('two'),'');
  assert.equal(read(null),'');
  pending.started=iso(1);
  assert.equal(read('one'),'');
  delete pending.wishId;
  pending.started=iso(-2);
  assert.equal(read('one'),'');
});
test('共同经历走本机查询，后续模型对话也不带走查询原文',async t=>{
  const {s,home}=fixture(t),{brain,calls}=offline(t,s,{});
  s.lastSharedArt=iso(-24);
  const turn=await inputFor(s,home,brain).openUserTurn('我们一起做过什么？');
  assert.match(turn.localReply,/一起画/);
  assert.ok(s.history.messages.at(-1).localOnly);
  assert.equal(calls.length,0);
});
