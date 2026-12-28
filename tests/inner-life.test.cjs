'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {reflect}=require('../core/reflect');
const {buildSystemPrompt}=require('../core/prompt');
const hour=3600000;
function fixture(t) {
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-life-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.equal(fs.realpathSync(dir),dir);
    assert.ok(path.basename(dir).startsWith('child-life-') && !fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const s=new MemoryStore(dir);
  Object.assign(s.persona,{name:'阿栗',speechStyle:'说话简短',selfNote:'喜欢看星星'});
  Object.assign(s.emotion,{mood:'轻松',intimacy:48,totalMessages:10});
  s.history.messages=[{role:'user',time:new Date().toISOString(),content:'今天不想画画，我想早点睡。'}];
  return s;
}
const review=(s,value)=>reflect(s,{chat:async()=>({reply:JSON.stringify(value)})},()=>{});
test('拒绝或分歧不会被反思模型扣分',async t=>{
  const s=fixture(t);
  await review(s,{intimacyDelta:-5,reason:'今天不陪我画了'});
  assert.equal(new MemoryStore(s.dir).emotion.intimacy,48);
});
test('单轮反思不能覆盖口吻、自我认知，重启也一样',async t=>{
  const s=fixture(t);
  await review(s,{speechStyle:'每句都要说呀',selfNote:'改成只喜欢打游戏'});
  const p=new MemoryStore(s.dir).persona;
  assert.equal(p.speechStyle,'说话简短');assert.equal(p.selfNote,'喜欢看星星');
});
test('陈旧的难过不再被当成此刻心情，原记录仍保留',async t=>{
  const s=fixture(t);
  await review(s,{mood:'难过'});
  const saved=new MemoryStore(s.dir);
  const prompt=h=>buildSystemPrompt(saved,'今天怎么样',{now:new Date(Date.now()+h*hour)});
  assert.match(prompt(0),/当前心情：难过/);
  assert.doesNotMatch(prompt(72),/当前心情：难过/);
  assert.equal(saved.emotion.mood,'难过');
});

const inner=require('../core/inner-life');
const growth=require('../core/growth');
const {reflectLife,collect}=require('../core/life');
const {inspiration}=require('../core/life-links');
const {decode}=require('../core/intent');
const {turnNotes}=require('../core/dialogue');
const fixed=new Date(2026,11,28,15,30);
const after=h=>new Date(+fixed+h*hour);
function enabled(t) {
  t.mock.timers.enable({apis:['Date'],now:+fixed});
  const s=fixture(t);
  Object.assign(s.settings,{proactive:true,quiet:{enabled:false},comfort:{enabled:true,limited:false,
    flags:{growth:true,mood:true,thought:true,room:true,outreach:true,interest:true}}});
  s.emotion.lastInteraction=after(-2).toISOString();
  s.history.messages[0].time=s.emotion.lastInteraction;
  return s;
}
test('新口吻需要隔日和新对话，手工修订、超期或重放旧轮次均不覆盖',async t=>{
  const s=enabled(t),proposal={speechStyle:'遇到星星就说亮晶晶',selfNote:'爱观察星星'};
  await review(s,proposal);
  const saved=new MemoryStore(s.dir);
  assert.deepEqual(inner.pendingVoice(saved,after(24)),[]);
  inner.reviewVoice(saved,proposal,after(24),10);
  assert.equal(saved.persona.selfNote,'喜欢看星星');
  saved.emotion.totalMessages++;
  assert.match(inner.pendingVoice(saved,after(25)).join(''),/亮晶晶/);
  saved.persona.selfNote='我改过的';
  inner.reviewVoice(saved,proposal,after(25),11);
  assert.equal(saved.persona.speechStyle,proposal.speechStyle);
  assert.equal(saved.persona.selfNote,'我改过的');
  inner.reviewVoice(saved,proposal,after(1600),12);
  assert.equal(saved.persona.selfNote,'我改过的');
});
test('复合心情按时淡去，原文只用来核对时间，换心情后不再引用旧判断',async t=>{
  const s=enabled(t);
  await review(s,{mood:'期待',alsoFeeling:'紧张',moodQuote:'今天不想画画'});
  assert.equal(inner.current(s),'期待，也有点紧张');
  assert.match(inner.view(s).feelings[0],/可能与.*对话有关/);
  assert.doesNotMatch(JSON.stringify(s.emotion.life.feelings),/不想画/);
  assert.match(inner.current(s,after(12)),/渐渐平复/);
  assert.equal(inner.current(s,after(48)),'平静');
  s.emotion.totalMessages++;
  await review(s,{mood:'安心',alsoFeeling:'安心',moodQuote:'这段话没出现'});
  assert.equal(inner.current(s),'安心');
  assert.match(inner.view(s).feelings[0],/缘由未确定/);
  assert.equal(inner.view(s).feelings.length,2);
  s.settings.comfort.flags.mood=false;
  assert.deepEqual(inner.view(s).feelings,[]);
});
test('本机原话、重复原话不作来源，旧反思不能压过较新心情',async t=>{
  const s=enabled(t),proposal={mood:'高兴',moodQuote:'今天不想画画'};
  s.history.messages[0].localOnly=true;
  await review(s,proposal);
  assert.equal(s.emotion.life.feelings[0].at,undefined);
  s.history.messages[0].localOnly=false;
  s.history.messages.push({...s.history.messages[0]});
  s.emotion.totalMessages++;
  await review(s,proposal);
  assert.equal(s.emotion.life.feelings[1].at,undefined);
  s.emotion.totalMessages++;
  await reflect(s,{chat:async()=>{
    inner.observe(s,'好奇',after(1));
    return {reply:JSON.stringify(proposal)};
  }},()=>{});
  assert.equal(s.emotion.mood,'好奇');
});
test('一次独处就能留下打算、散步和两种感受，不把打算升级为承诺',async t=>{
  const s=enabled(t);
  let calls=0;
  const next=await reflectLife(s,{hasUsable:()=>true,chat:async rows=>{
    calls++;
    assert.match(rows[0].content,/调整或放下/);
    return {reply:JSON.stringify({mood:'想走走',feeling:'兴奋',alsoFeeling:'紧张',moodQuote:'我想早点睡',
      next:'quiet',focus:'walk',direction:'开始',aim:'慢慢学画小鸟',motive:'想看清翅膀',step:'观察羽毛'})};
  }},fixed);
  assert.equal(calls,1);assert.equal(next,'quiet');
  assert.equal(s.emotion.life.focus.id,'walk');
  assert.equal(inner.current(s),'兴奋，也有点紧张');
  assert.match(inner.view(s).feelings[0],/可能与/);
  assert.match(inner.view(s).ideas[0],/观察羽毛/);
  assert.equal(s.promises.items.length,0);
  assert.match(buildSystemPrompt(s,'有什么目标'),/慢慢学画小鸟/);
  assert.match(inspiration(s,fixed,true),/小鸟/);
  assert.doesNotMatch(inspiration(s,fixed,true),/慢慢学|羽毛/);
});
test('小目标可继续、改换和放下，关开关或没理由就不改',t=>{
  const s=enabled(t);
  function choose(result,h) {
    const fields={},changes={};
    growth.options(s,['growth'],after(h),fields);
    growth.update(s,fields,result,changes,after(h));
    s.emotion.life={...s.emotion.life,...changes};
  }
  choose({direction:'开始',aim:'看月亮',motive:'好奇'},0);
  choose({direction:'继续',step:'看月相',motive:'发现形状变了'},24);
  choose({direction:'放下'},48);
  assert.equal(s.emotion.life.pursuit.step,'看月相');
  choose({direction:'改换',aim:'观察发芽',motive:'想看看叶片'},72);
  assert.equal(s.emotion.life.pastPursuits[0].text,'看月亮');
  s.settings.comfort.flags.growth=false;
  choose({direction:'放下',motive:'暂时不想'},96);
  assert.equal(s.emotion.life.pursuit.text,'观察发芽');
  assert.deepEqual(inner.view(s,after(96)).ideas,[]);
  s.settings.comfort.flags.growth=true;
  choose({direction:'放下',motive:'暂时不想'},120);
  assert.equal(s.emotion.life.pursuit,null);
  assert.match(inner.view(s,after(120)).ideas[0],/已经放下/);
});
test('优先探索要自己选择，只有匹配的自主查询才能留下查阅时间',t=>{
  const s=enabled(t),fields={},changes={};
  const time=after(-2).toISOString();
  s.emotion.life={question:{text:'候鸟怎么飞 私人信息',time},interest:{text:'植物',time}};
  growth.options(s,['thought'],fixed,fields);
  growth.update(s,fields,{follow:'优先'},changes,fixed);
  Object.assign(s.emotion.life,changes);
  assert.match(inspiration(s,fixed,true),/小鸟/);
  assert.doesNotMatch(inspiration(s,fixed,true),/私人信息/);
  const cue={text:'候鸟迁徙',lines:['摘要']};
  collect(s,cue,fixed);
  assert.equal(s.emotion.life.question.lookedUp,undefined);
  s.settings.web={enabled:true,autonomous:true};
  collect(s,{...cue,text:'月相'},fixed);
  assert.equal(s.emotion.life.question.lookedUp,undefined);
  collect(s,cue,fixed);
  assert.equal(s.emotion.life.question.lookedUp,fixed.toISOString());
  assert.equal(s.emotion.life.question.closed,undefined);
});
test('共同经历只给共创日期，倾诉、陪伴、求建议不触发操作',t=>{
  const s=enabled(t);
  assert.doesNotMatch(buildSystemPrompt(s,'我们一起画过吗'),/保存过一起画/);
  s.lastSharedArt=after(-24).toISOString();
  assert.match(buildSystemPrompt(s,'我们一起画过吗'),/2026-12-27 保存过一起画/);
  for(const [tone,pattern] of [['vent',/倾诉/],['company',/陪一会儿/],['advice',/小办法/]]) {
    const reply=JSON.stringify({action:'chat',tone});
    const decision=decode(reply,['emotion']);
    assert.equal(decision.action,'chat');
    assert.match(turnNotes({clean:'我今天很累',decision},[]).join(''),pattern);
    assert.equal(decode(reply,['time']).tone,'');
    assert.doesNotMatch(turnNotes({clean:'我说完了',listening:true,decision},[]).join(''),pattern);
  }
});
test('画法需要不同日期的自由选择，坏画稿只记固定经验，成功后清除',t=>{
  const s=enabled(t);
  const counts={};
  require('../core/pixelart').renderBitmap({ops:['E FF0000 1 1 20 20','E 123456 0 0 4 4','R 001122 0 0 7 7','L badop']},{counts});
  assert.equal(growth.brush(counts),'E');
  const sample={time:fixed.toISOString(),shape:'E',theme:'星空'};
  s.emotion.life={styles:[sample,sample]};
  assert.equal(growth.colorHint(s,fixed),'');
  s.emotion.life.styles.push({...sample,time:after(24).toISOString()});
  assert.match(growth.colorHint(s,after(25)),/圆润.*星空/);
  growth.rememberLesson(s,'invisible',fixed);
  assert.match(growth.artLesson(s,after(1)),/反差/);
  assert.equal(growth.artLesson(s,after(337)),'');
  growth.rememberLesson(s,'',after(1));
  assert.equal(growth.artLesson(s,after(1)),'');
  assert.equal(new MemoryStore(s.dir).emotion.life.artLesson,null);
});

test('旧存档只在首次读取时推算时间，新聊天不会复活旧心情',t=>{
  const s=enabled(t);
  delete s.emotion.moodAt;
  s.emotion.mood='难过';
  s.emotion.life={mood:{time:after(-80).toISOString(),text:'有些难过',feeling:'难过'}};
  s.saveEmotion();
  const saved=new MemoryStore(s.dir);
  assert.equal(inner.current(saved),'平静');
  saved.emotion.lastInteraction=fixed.toISOString();
  saved.saveEmotion();
  assert.equal(inner.current(new MemoryStore(s.dir)),'平静');
  saved.emotion.moodAt=after(2).toISOString();
  assert.equal(inner.current(saved),'平静');
  inner.observe(saved,'放松',fixed);
  assert.equal(inner.current(saved),'放松');
});
test('预算用完不再提出增强问题，也不改动已有打算',async t=>{
  const s=enabled(t);
  s.settings.comfort.limited=true;
  s.settings.comfort.budget=0;
  s.emotion.life={pursuit:{time:fixed.toISOString(),text:'想画星空',why:'好奇'}};
  let calls=0;
  await reflectLife(s,{hasUsable:()=>true,chat:async()=>{calls++;return {reply:'{}'};}},fixed);
  assert.equal(calls,0);
  assert.doesNotMatch(buildSystemPrompt(s,'你有什么目标'),/想画星空/);
  assert.equal(s.emotion.life.pursuit.text,'想画星空');
});
test('独处等待中来了新反思，旧感受让位，其他记录照常保留',async t=>{
  const s=enabled(t);
  await reflectLife(s,{hasUsable:()=>true,chat:async()=>{
    inner.observe(s,'放松',after(1));
    return {reply:JSON.stringify({mood:'有些难过',feeling:'难过',thought:'想试试水彩'})};
  }},fixed);
  assert.equal(s.emotion.mood,'放松');
  assert.equal(s.emotion.life.mood,undefined);
  assert.equal(s.emotion.life.thought.text,'想试试水彩');
});

test('用户更正时旧反思整体作废，不推进计数、不保存旧档案',async t=>{
  const s=enabled(t);
  const count=s.emotion.reflectedCount;
  await reflect(s,{chat:async()=>{
    s.emotion.totalMessages++;
    s.history.messages.push({role:'user',content:'刚刚打错了',time:fixed.toISOString()});
    return {reply:JSON.stringify({newMemories:[{content:'旧说法'}],profileNotes:['旧档案'],traitsAdded:['固执'],mood:'开心'})};
  }},()=>{});
  assert.equal(s.memory.facts.length,0);
  assert.deepEqual(s.profile.notes,[]);
  assert.equal(s.emotion.reflectedCount,count);
  assert.equal(s.emotion.life?.traitNotes,undefined);
});
test('反思不能重建取消的画，后来明确重新答应且有新原话才行',async t=>{
  const s=enabled(t),{stopDrawingWish}=require('../core/proactive');
  const p={text:'画一只小鸟',by:'child',dueAt:after(5).toISOString(),quote:'我答应画一只小鸟'};
  s.history.messages=[{role:'assistant',content:p.quote,time:after(-3).toISOString()},
    {role:'user',content:'不用画小鸟了',time:after(-2).toISOString()}];
  s.addPromises([p],after(-3));
  assert.ok(stopDrawingWish(s,'不用画小鸟了',null,after(-2)));
  await review(s,{pendingPromises:[p,{...p,quote:''}]});
  assert.equal(s.promises.items.length,1);
  s.history.messages.push({role:'assistant',content:'这次我重新答应画一只小鸟',time:after(-1).toISOString()});
  s.emotion.totalMessages++;
  await review(s,{pendingPromises:[{...p,quote:'这次我重新答应画一只小鸟'}]});
  assert.equal(s.promises.items.length,2);
  assert.equal(s.promises.items.at(-1).saidAt,after(-1).toISOString());
});
test('主动消息生成期间完成待办，不再发出旧提醒',async t=>{
  const s=enabled(t),sent=[];
  s.emotion.lastInteraction=after(-12).toISOString();
  const item=s.addReminder({text:'浇花',dueAt:after(-1).toISOString()});
  let asked=0;
  const loop=require('../core/proactive').startProactive(s,{hasUsable:()=>true,chat:async()=>{
    asked++;s.markReminderDone(item.id);return {reply:'记得浇花呀'};
  }},message=>sent.push(message),()=>{});
  try {await loop.tickNow();} finally {loop.stop();}
  assert.equal(asked,1);assert.deepEqual(sent,[]);
});
test('主动选题不能把个人资料、路径、密钥或截断的回复交给搜索引擎',async t=>{
  const s=enabled(t),requests=[];
  s.settings.web={enabled:true,autonomous:true,maxAutonomousPerDay:5};
  s.memory.facts=[{content:'地址 test@example.invalid'}];
  const web=require('../core/web');
  t.mock.method(web,'searchWeb',async query=>{requests.push(query);return {ok:false,reason:'模拟'};});
  const modulePath=require.resolve('../ipc/web');
  const cached=require.cache[modulePath];
  delete require.cache[modulePath];
  t.after(()=>{delete require.cache[modulePath];if(cached)require.cache[modulePath]=cached;});
  const {createWeb}=require('../ipc/web');
  for(const query of ['test@example.invalid','13912345678','C:\\Users\\test','sk-abcdefghijklmnopqrst','候鸟迁徙','燕子怎样筑巢']) {
    delete s.emotion.lastWebTry;delete s.emotion.webAutonomous;
    const api=createWeb({store:s,notifyNote:()=>{},brain:{chat:async(rows,_,opts)=>{
      assert.doesNotMatch(rows[0].content,/test@example/);
      if(query==='候鸟迁徙')opts.reportRequest?.({outputLimit:true});
      return {reply:JSON.stringify({need:true,query})};
    }}});
    await api.tryAutonomousWeb(fixed);
  }
  assert.deepEqual(requests,['燕子怎样筑巢']);
});
test('仅本机或旧原话不能确认口吻，普通反思只保存一次情绪',async t=>{
  const s=enabled(t);
  await review(s,{speechStyle:'句尾带呀'});
  t.mock.timers.setTime(+after(25));
  s.history.messages.push({role:'user',content:'只在本机查询',time:after(24).toISOString(),localOnly:true});
  s.emotion.totalMessages++;
  const save=t.mock.method(s,'saveEmotion');
  await review(s,{speechStyle:'句尾带呀'});
  assert.equal(s.persona.speechStyle,'说话简短');
  assert.equal(save.mock.callCount(),1);
  s.history.messages.push({role:'user',content:'我们再聊聊',time:after(25).toISOString()});
  s.emotion.totalMessages++;
  await review(s,{speechStyle:'句尾带呀'});
  assert.equal(s.persona.speechStyle,'句尾带呀');
});

test('分别提醒按顺序一一配对，同一件事能提醒两次，完全重复的分句只留一次',t=>{
  const s=enabled(t);
  const {localReminder}=require('../core/reminder-time');
  const {pairedTasks}=require('../core/chat-commands').createChatCommands(s);
  for(const q of ['提醒我明天八点和九点分别喝水和吃饭','明天早上八点和九点分别提醒我喝水和吃饭'])
    assert.deepEqual(localReminder(q,fixed).items.map(i=>[i.text,new Date(i.dueAt).getHours()]),[['喝水',8],['吃饭',9]]);
  assert.deepEqual(localReminder('明早八点和九点分别提醒我喝水',fixed).items.map(i=>i.text),['喝水','喝水']);
  assert.match(localReminder('明早八点和九点分别提醒我喝水、吃饭、吃药',fixed).error,/没有保存/);
  for(const activity of ['去和平公园','跟进工作','和家人通话'])
    assert.deepEqual(localReminder('明早八点和九点分别提醒我'+activity,fixed).items.map(i=>i.text),[activity,activity]);
  const item=pairedTasks('明早八点提醒我浇花，明早八点提醒我浇花').timed;
  assert.equal(item.text,'浇花');assert.equal(item.items,undefined);
});
test('情绪淡去后不复活，拒绝或找不到依据不让感受升级，表情识别否定',async t=>{
  const s=enabled(t),avatar=require('../core/avatar');
  await review(s,{mood:'惊讶',impact:'短暂'});
  assert.equal(avatar.expressionForMood(inner.current(s,after(2))),'idle');
  for(const h of [8,9,20,48]) assert.equal(inner.current(s,after(h)),'平静');
  s.settings.comfort.flags.mood=false;
  assert.equal(inner.current(s,after(9)),'平静');
  s.settings.comfort.flags.mood=true;
  const row=s.history.messages[0];
  for(const moodQuote of ['今天不想画画','找不到的原话'])
    assert.equal(inner.detail({impact:'较深',moodQuote},[row],fixed).level,'普通');
  const detail=inner.detail({impact:'较深',moodQuote:'终于做成了'},[{...row,content:'我们终于做成了'}],fixed);
  inner.observe(s,'高兴',fixed,detail);
  assert.match(inner.current(s,after(60)),/渐渐平复/);
  assert.equal(inner.current(s,after(72)),'平静');
  assert.equal(avatar.expressionForText('我现在不困了'),null);
  assert.equal(avatar.expressionForMood('不开心'),'sad');
  assert.equal(avatar.expressionForText('我不高兴'),'sad');
});
test('小窗口仍有原话与感受字段，增强不足退回基础反思，不采纳额外感受',async t=>{
  const s=enabled(t),{buildReflectPrompt}=require('../core/prompt');
  const compact=buildReflectPrompt(s,fixed,850);
  assert.equal(compact.match(/"quote"/g).length,2);
  for(const field of ['alsoFeeling','moodQuote','impact']) assert.ok(compact.includes(field));
  await reflect(s,{chat:async(rows,_,opts)=>{
    assert.ok(opts.extra.tokens>0);
    assert.doesNotMatch(opts.basic.messages[0].content,/alsoFeeling|moodQuote|impact/);
    opts.basic.options.onFitted();
    return {reply:JSON.stringify({mood:'高兴',alsoFeeling:'紧张'})};
  }},()=>{});
  assert.equal(inner.current(s),'高兴');
  Object.assign(s.settings.comfort,{limited:true,budget:1});
  assert.doesNotMatch(buildReflectPrompt(s,fixed,850),/alsoFeeling|moodQuote|impact/);
});
test('基础聊天不含额外感受与打算，增强裁剪后等长也检查预算',t=>{
  const s=enabled(t),comfort=require('../core/comfort'),{chatExtras}=require('../core/prompt');
  inner.observe(s,'高兴',fixed,{alsoFeeling:'期待'});
  s.emotion.life.pursuit={text:'想慢慢学画星星',why:'想看星星',time:fixed.toISOString()};
  const text='你的心情和打算呢',keys=new Set();
  assert.doesNotMatch(buildSystemPrompt(s,text,{basic:true}),/期待|慢慢学画/);
  assert.match(chatExtras(s,text,fixed,keys).join(''),/慢慢学画/);
  assert.deepEqual([...keys].sort(),['growth','mood']);
  Object.assign(s.settings.comfort,{limited:true,budget:1});
  const opts={extra:{key:'growth',usedKeys:[...keys],minimum:25,measureWindow:true}},body={messages:[]};
  assert.throws(()=>comfort.prepare(s,opts,body,body),{extraUnavailable:true});
  s.settings.comfort.budget=100;
  comfort.prepare(s,opts,body,body);
  assert.equal(comfort.spent(s),25);
});
test('回顾只使用确实出现的活动编号，不传书名正文，不复用旧活动，允许暂时放下',t=>{
  const s=enabled(t),fields={},notes=[],changes={};
  s.emotion.life={pursuit:{text:'读故事',why:'想看看结尾',time:after(-4).toISOString()}};
  s.story={book:{name:'私人书名',notes:{0:'私人笔记'},lastNoteAt:after(-1).toISOString()}};
  inner.agenda(s,['growth'],fixed,fields,notes);
  assert.match(notes.join(''),/共读笔记/);
  assert.doesNotMatch(JSON.stringify([notes,fields]),/私人|reviewEvents/);
  for(const event of ['2',['1'],null]) inner.decide(s,fields,{event,review:'无效'},changes,fixed);
  assert.deepEqual(changes,{});
  const result={event:'1',review:'想试着改写结尾',direction:'继续',step:'写个开头',motive:'好奇'};
  delete s.story.book.lastNoteAt;
  inner.decide(s,fields,{event:'1',review:'失效'},changes,fixed);
  assert.deepEqual(changes,{});
  s.story.book.lastNoteAt=after(-1).toISOString();
  inner.decide(s,fields,result,changes,fixed);
  Object.assign(s.emotion.life,changes);
  assert.match(inner.view(s).ideas.join(''),/想试着改写结尾/);
  const again={};
  inner.agenda(s,['growth'],after(2),again,[]);
  assert.equal(again.event,undefined);
  const local=require('../core/chat-commands').createChatCommands(s);
  assert.match(local.localAnswer('你的长期目标是什么').localReply,/想试着改写结尾/);
  s.story.goal={kind:'reading',target:7,days:[]};
  assert.match(local.localAnswer('长期目标').localReply,/读故事[\s\S]*一起读书/);
  inner.decide(s,again,{direction:'放下',motive:'想停一下'},changes,after(2));
  assert.equal(changes.pursuit,null);
  assert.equal(changes.pastPursuits[0].reviews.length,1);
  const agency=require('../core/agency'),options=agency.questions(s,['growth'],after(2));
  assert.equal(agency.interpret(s,options,{focus:'walk',next:'web'},changes,after(2)),undefined);
  assert.equal(changes.focus.id,'walk');
});
test('留给孩子几个可选择的方向，剔除最近已分享的画，不把原文传给画图服务',t=>{
  const s=enabled(t),time=after(-2).toISOString();
  s.emotion.life={interest:{time,text:'植物 私人资料'},question:{time,text:'候鸟 私人问题',follow:true},
    pursuit:{time,text:'星空 私人方向',why:'私人原因'}};
  const choices=inspiration(s,fixed,true);
  assert.match(choices,/小鸟.*嫩叶.*星星/);
  assert.doesNotMatch(choices,/私人/);
  s.history.messages.push({time,role:'assistant',image:'图片/画-模拟.png',drawingSubject:'小鸟'});
  assert.doesNotMatch(inspiration(s,fixed,true),/小鸟/);
  assert.match(inspiration(s,fixed,true),/嫩叶/);
});
