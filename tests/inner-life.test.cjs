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
