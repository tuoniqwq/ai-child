'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso,offline,quiet}=require('./scenario.cjs');
const {chatReminder}=require('../core/reminder-time');
const parse=q=>chatReminder(q,null,clock);
const {drawingSubject}=require('../core/proactive');
const companion=require('../core/companion');
const story=require('../core/story');

test('点名读取被撤回或出现第二份文件时，不读正文、不交给意图模型',async t=>{
  const {s,home}=fixture(t),{brain,calls}=offline(t,s,{});
  const cfg={enabled:true,allowedDirs:[s.dir],autonomousDirs:[s.dir],maxKB:50};
  s.settings.fileAccess=cfg;s.settings.intent={file:true};
  require('node:fs').writeFileSync(require('node:path').join(s.dir,'春天.txt'),'模拟正文');
  const input=require('../ipc/chat-input').createChatInput({store:s,brain,workshop:home,
    recipients:require('../core/recipients').createRecipients(s),web:{cancelAutonomous:quiet},
    fileReadSettings:()=>cfg,attachmentCharCap:()=>1000,remindersChanged:quiet,sendVisible:quiet,notifyNote:quiet});
  for(const text of ['读一下春天.txt，不用读了','读一下春天.txt，不用读了，聊点别的。','读取春天.txt，算了','打开春天.txt 先别看了哈！谢谢',
    '读一下春天.txt，算了不读了','读一下《春天.txt》，还是算了别打开了','读一下春天.txt，先别读这份文件了',
    '打开《春天.txt》算了不用看了，谢谢。','读一下春天.txt，取消读取','读一下春天.txt，算了还是不阅读了','帮我读一下春天.txt，别看啦，谢谢',
    '请打开《春天.txt》，再打开《夏天.txt》','打开春天.txt和小花.vue','打开春天.txt。再读一下夏天.txt']){
    const turn=await input.openUserTurn(text);
    assert.equal(turn.hasAttachment,false,text);
    assert.match(turn.localReply||'',/没有读取|多份文件/,text);
  }
  assert.doesNotMatch(JSON.stringify(s.history),/模拟正文/);
  assert.equal(calls.length,0);
});
test('同句撤回接受空格、句末致谢和标点',()=>{
  for(const ending of [' 先别设了哈','，先别设了哈！谢谢','。暂时别提醒了哦，谢谢你！'])
    assert.match(parse('明早八点提醒我喝水'+ending)?.error||'',/没有保存/);
});
test('24 小时钟后接中文小钟点先问清，不影响明确下午',()=>{
  assert.match(parse('提醒我明天15:00开会，四点半出门')?.error||'',/上午还是下午/);
  assert.equal(new Date(parse('提醒我明天下午三点开会，四点半出门').items[1].dueAt).getHours(),16);
});
test('前往和前台是独立事项，三明治不吞掉数字',()=>{
  for(const what of ['前往机场','前台登记'])assert.equal(parse('提醒我明天九点开会，十点'+what)?.items?.[1].text,what);
  const r=parse('提醒我明天八点三明治要带上');
  assert.equal(r.text,'三明治要带上');assert.equal(new Date(r.dueAt).getMinutes(),0);
});
test('共用一个事项也要核实混用时制，事项里的数量和地名不能算分钟',()=>{
  assert.match(parse('提醒我明天15:00和四点半喝水')?.error||'',/上午还是下午/);
  for(const text of ['三公里慢跑','十字路口集合','一共三人到','半杯牛奶']){
    const r=parse('提醒我明天八点'+text);
    assert.equal(r.text,text);
    assert.equal(new Date(r.dueAt).getMinutes(),0);
  }
  assert.equal(parse('提醒我明天八点半个小时后吃饭').text,'吃饭');
  assert.equal(new Date(parse('提醒我明天八点三分出门').dueAt).getMinutes(),3);
});
test('暂时不动笔和有条件的愿望不会开画',()=>{
  for(const tail of ['今天先不动笔。','等我有空再画。','等我写完作业再动笔。','等你允许再画。','等我有空了再说吧。','今天先搁着吧。'])
    assert.equal(drawingSubject('我想画一只小鸟。'+tail),'',tail);
  assert.equal(drawingSubject('等我有空，我想画一只小鸟。'),'');
});
test('已取消的旧提醒不再通知、补时间或显示过期',t=>{
  const {s}=fixture(t),r={id:'test',text:'喝水',cancelledAt:iso(-1),dueAt:iso(-2),done:false};
  const {dueReminders,listItems}=require('../core/reminders');
  s.reminders.items=[r];assert.deepEqual(dueReminders(s,clock),[]);
  assert.equal(listItems(s)[0].overdue,false);
  s.markReminderDelivered(r.id,clock);assert.ok(!r.deliveredAt);
  assert.equal(chatReminder('明早八点',{...r,untimed:true,dueAt:''},clock),null);
});
test('满 200 条时可腾出已取消的旧待办，仍保留其他待办',t=>{
  const {s}=fixture(t);
  const active=Array.from({length:199},(_,i)=>({id:'a'+i,text:'任务'+i,untimed:true,dueAt:''}));
  s.reminders.items=[{id:'old',text:'旧任务',dueAt:iso(1),done:false,cancelledAt:iso(-1)},...active];
  const added=s.addReminder({text:'新待办',untimed:true,dueAt:''});
  assert.deepEqual(s.reminders.items,[...active,added]);
});
test('自查不会把异地钟点或举例当成本机报时，同一错误只提一次',t=>{
  const {s}=fixture(t);
  for(const [q,a,count] of [['东京现在几点？','东京现在是 15:00。',0],['举个例子','假如现在是 08:00。',0],['现在几点？','现在是 08:00。',1]]){
    s.history.messages=[{role:'user',content:q,time:iso(-0.1)},{role:'assistant',content:a,time:iso(0)}];
    assert.equal(story.promptLines(s,clock).join('').match(/不符/g)?.length||0,count,q);
  }
});
test('后台状态对话和面板只认主动聊天可用的服务',t=>{
  const {s,ask}=fixture(t);s.settings.providers.push({id:'b',disabled:true});
  s.settings.routes.proactive=['b'];
  assert.match(ask('后台状态'),/没有可用/);
  assert.match(require('../core/activity-status').report(s,clock,{hasUsable:()=>true}).rows[0][1],/没有可用/);
  s.settings.providers=[];s.settings.routes={};assert.match(ask('后台状态'),/没有可用/);
});
test('暂停像素服务不提议新稿，仍可交付此前已经画好的图',t=>{
  const {s}=fixture(t);
  s.settings.image={enabled:true,autonomous:true,drawMode:'pixel'};
  const choices=()=>require('../core/agency').tools(s,clock);
  s.settings.routes.pixel=[];
  assert.equal(choices().generate,false);
  assert.match(require('../core/activity-status').report(s,clock).rows.find(r=>r[0]==='自主绘画')[1],/像素画服务不可用/);
  s.emotion.undeliveredDrawing={subject:'小鸟'};
  assert.equal(choices().draw,true);
  s.settings.routes.pixel=['fake'];assert.equal(choices().generate,true);
});
test('计划卡区分排队、绘制和暂停',t=>{
  const {s}=fixture(t),w={id:'a',time:iso(-2),subject:'海边'};
  s.story={plans:[{...w,stage:'draw'}]};s.workshopWishes=[w];
  const status=()=>require('../core/plan-state').describe(s,clock)[0].label;
  assert.equal(status(),'排队等画');s.drawingNow={...w};assert.equal(status(),'正在尝试');
  s.story.plans[0].paused=true;assert.equal(status(),'已暂停');
});
test('换全半角标点不会清空原问题的进度或绕回上个问题',t=>{
  const {s}=fixture(t),q={text:'小鸟为什么会飞？',from:'小鸟怎么飞？',follow:true,steps:['观察']};
  for(const branch of [q.text,q.from]){
    const changes={};companion.branch(s,{branch:true,originalQuestion:q},{branch},changes,q,clock);
    assert.deepEqual(changes,{});
  }
});
test('日历保留普通文字里的附件书名，隐藏真实附件正文',async t=>{
  const {s}=fixture(t),content='提到附件《茶花》这个名字，不是附件';
  s.history.messages=[];
  s._archive([{role:'user',content,time:iso(-1),textLength:content.length},
    {role:'user',content:'看看\n\n附件《茶花.txt》\n模拟正文',textLength:2,time:iso(0)}]);
  const result=await require('../core/historyview').dayPreview(s,'2026-12-30');
  assert.deepEqual(result.lines.map(r=>r.text),[content,'看看']);
});
test('关闭成长时仍可在本机查共同经历，模型不再收到日期',t=>{
  const {s,ask}=fixture(t);s.lastSharedArt=iso(-25);
  const prompt=()=>require('../core/prompt').buildSystemPrompt(s,'还记得我们一起画过什么吗？');
  assert.equal(prompt().match(/保存过一起画/g)?.length,1);
  s.settings.comfort.flags.growth=false;
  assert.doesNotMatch(prompt(),/保存过一起画/);assert.match(ask('我们一起做过什么？'),/一起画/);
});
