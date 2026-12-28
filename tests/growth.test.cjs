'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {Workshop}=require('../core/workshop');
const {reflect}=require('../core/reflect');
const {reflectLife,roomActivity}=require('../core/life');
const {looseWish,startProactive}=require('../core/proactive');
const {diaryPlan,writeDiary}=require('../core/diary');
const {inspiration}=require('../core/life-links');
const {buildSystemPrompt,buildWebTopicPrompt,buildDrawTopicPrompt,buildDiaryPrompt}=require('../core/prompt');
const {localDateKey}=require('../core/util');
const growth=require('../core/growth');
const {createChatCommands}=require('../core/chat-commands');
const now=new Date(2026,11,27,14,0);
const at=days=>new Date(2026,11,27+days,14,0);
const quiet=()=>{};
const fake=(reply,check=quiet)=>({hasUsable:()=>true,chat:async(rows,_stream,opts)=>{
  check(rows[0].content,opts);
  return {reply:JSON.stringify(reply)};
}});
function example(name,run) {
  test(name,async t=>{
    t.mock.timers.enable({apis:['Date'],now:+now});
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'child-growth-'));
    try {
      const store=new MemoryStore(tmp),home=new Workshop(store);
      const flags={room:true,thought:true,interest:true,growth:true,outreach:true};
      Object.assign(store.settings,{comfort:{enabled:true,budget:50000,flags},quiet:{enabled:false},proactive:true,
        diary:{enabled:true,hour:12},image:{enabled:true,autonomous:true,maxPerDay:2,drawMode:'pixel'}});
      store.emotion.lastInteraction=at(-1).toISOString();
      store.emotion.totalMessages=3;
      store.history.messages=[{role:'user',content:'看云',time:new Date(+now-60000).toISOString()}];
      const later=n=>{t.mock.timers.setTime(+at(n));return at(n);};
      await run({s:store,home,flags,later,tmp});
    } finally {
      if(path.dirname(tmp)!==os.tmpdir() || fs.realpathSync(tmp)!==tmp || fs.lstatSync(tmp).isSymbolicLink()) throw Error('保留异常目录 '+tmp);
      fs.rmSync(tmp,{recursive:true});
    }
  });
}

example('在书架前继续读书，回顾使用情况，不拿自动活动给自己贴标签',async({s,home})=>{
  const room=home.furnishRoom('buy','shelf').room;
  const old=new Date(+now-31*60000).toISOString();
  s.emotion.life={room:{id:'shelf',slot:0,time:old,pose:'book',text:'在书架前翻书'},focus:{id:'shelf',time:old}};
  assert.equal(roomActivity(s,room,now).pose,'book');
  await reflectLife(s,fake({thought:'想换件事做',focus:'release'},text=>assert.match(text,/书架用过1次/)),now);
  assert.equal(s.emotion.life.focus,null);
  assert.deepEqual(s.persona.traits,[]);
});

example('画题优先跟随新兴趣，未识别的兴趣不拿旧收藏顶替，原文不外传',({s})=>{
  s.settings.web={enabled:true,autonomous:true};
  const time=now.toISOString();
  s.emotion.life={interest:{text:'纸飞机和一段私人文字',time},interests:[{text:'候鸟',time,rested:true}],
    collection:[{text:'候鸟飞行的网页正文',time}]};
  assert.match(inspiration(s,now,true),/纸飞机/);
  assert.doesNotMatch(buildDrawTopicPrompt(s,now),/私人文字|候鸟|网页正文/);
  s.emotion.life.interest.text='风洞';
  assert.equal(inspiration(s,now,true),'');
  s.emotion.life.interest=null;
  assert.equal(inspiration(s,now,true),'');
});

example('问题可以追问或放下，未来信到期才拆、只拆一次，重启保留书信',async({s,home,later,tmp})=>{
  const text='纸飞机还留在窗边吗';
  await reflectLife(s,fake({question:'纸飞机如何转弯？',letter:text,after:'7'}),now);
  assert.equal(s.emotion.life.letter.openOn,'2027-01-03');
  const ask=createChatCommands(s,()=>80,home).localAnswer;
  assert.match(ask('你最近在琢磨什么？').localReply,/纸飞机如何转弯/);
  assert.match(ask('你给未来的自己写过信吗？').localReply,/2027-01-03/);
  assert.doesNotMatch(ask('你给未来的自己写过信吗？').localReply,new RegExp(text));
  assert.doesNotMatch(JSON.stringify(growth.view(s,now)),new RegExp(text));
  assert.match(buildWebTopicPrompt(s,now),/纸飞机如何转弯/);
  assert.doesNotMatch(buildSystemPrompt(s,'想聊聊'),new RegExp(text));
  await reflectLife(s,fake({clue:'也许与机翼角度有关',letterReply:'太早了'},prompt=>{
    assert.doesNotMatch(prompt,new RegExp(text));
  }),later(1));
  assert.equal(s.emotion.life.question.steps.length,1);
  assert.ok(s.emotion.life.letter);
  await reflectLife(s,fake({clue:'放下'}),later(2));
  assert.equal(growth.openQuestion(s.emotion.life,at(2)),null);
  assert.ok(s.emotion.life.question.closed);
  const restart=new MemoryStore(tmp);
  restart.settings=s.settings;
  restart.history.messages=s.history.messages;
  await reflectLife(restart,fake({letterReply:'现在想试试风筝'},prompt=>assert.match(prompt,new RegExp(text))),later(7));
  assert.equal(restart.emotion.life.letter,null);
  assert.equal(restart.emotion.life.letters.length,1);
  assert.match(JSON.stringify(growth.view(restart,at(7))),/风筝/);
  await reflectLife(restart,fake({},prompt=>assert.doesNotMatch(prompt,new RegExp(text))),later(8));
  assert.equal(new MemoryStore(tmp).emotion.life.letters.length,1);
  assert.equal(home.state.room,null);
});

example('隐去未拆信，关闭成长、截断回复或用户中途插话时不推进书信',async({s,flags,later})=>{
  s.emotion.life={letter:{time:at(-9).toISOString(),openOn:localDateKey(at(-2)),text:'信件正文'}};
  flags.growth=false;
  await reflectLife(s,fake({letterReply:'无效'},prompt=>assert.doesNotMatch(prompt,/信件正文/)),now);
  assert.ok(s.emotion.life.letter);
  flags.growth=true;
  await reflectLife(s,fake({letterReply:'截断'},(_p,o)=>o.reportRequest({outputLimit:true})),later(1));
  assert.ok(s.emotion.life.letter);
  await reflectLife(s,fake({letterReply:'迟到'},()=>{s.emotion.lastInteraction=new Date().toISOString();}),later(2));
  assert.ok(s.emotion.life.letter);
});

example('多次自主配色才提供偏好，模板颜色、一天内重复和过期记录不算',({s,flags})=>{
  assert.equal(growth.palette('152638'),'');
  assert.equal(growth.palette('#ee9055'),'warm');
  const color=d=>({time:at(d).toISOString(),key:'warm'});
  s.emotion.life={colors:[color(0),color(0)]};
  assert.equal(growth.colorHint(s,now),'');
  s.emotion.life.colors.unshift(color(-1));
  assert.match(buildDrawTopicPrompt(s,now),/暖色/);
  assert.equal(growth.colorHint(s,at(46)),'');
  flags.growth=false;
  assert.equal(growth.colorHint(s,now),'');
});

example('性格需要跨日的新对话支持，允许淡化，不能挤掉既有特质',async({s,later,tmp})=>{
  const old=Array.from({length:8},(_,i)=>'旧特点'+i);
  s.persona.traits=old.slice();
  const change=fake({traitsAdded:['细心'],traitsFaded:['旧特点3']});
  await reflect(s,change,quiet);
  s.emotion.totalMessages++;
  await reflect(s,change,quiet);
  assert.deepEqual(s.persona.traits,old);
  later(1);
  await reflect(s,change,quiet);
  assert.deepEqual(s.persona.traits,old);
  s.emotion.totalMessages++;
  s.history.messages.push({role:'user',content:'今天又观察到了一个细节',time:new Date().toISOString()});
  await reflect(s,change,quiet);
  assert.deepEqual(new MemoryStore(tmp).persona.traits,[...old.filter(t=>t!=='旧特点3'),'细心']);
  assert.equal(s.emotion.life.traitHistory.length,2);
});

example('只能放下自己的随口愿望，不能撤销钉住的心愿或阻止新愿望',async({s,home,later})=>{
  const wish={role:'assistant',content:'我想画一只海鸥。',time:at(-1).toISOString()};
  s.history.messages.push(wish);
  assert.equal(looseWish(s,now).subject,'海鸥');
  await reflectLife(s,fake({wish:'放下'}),now);
  assert.equal(looseWish(s,now),undefined);
  assert.equal(home.getWishes().suggestions.length,0);
  s.history.messages.push({...wish,time:now.toISOString()});
  assert.equal(looseWish(s,now).subject,'海鸥');
  const {id}=home.getWishes().suggestions[0];
  home.pin(id);
  s.emotion.totalMessages++;
  await reflectLife(s,fake({wish:'放下'},prompt=>assert.doesNotMatch(prompt,/以前随口想画/)),later(1));
  assert.equal(home.getWishes().wishes[0].status,'waiting');
  assert.equal(s.emotion.life.releases.length,1);
});

example('约定优先于独自画画，即使选择不分享也照常履约',async({s})=>{
  s.history.messages.push({role:'assistant',content:'我答应给你画一只海鸥。',time:at(-1).toISOString()});
  assert.equal(looseWish(s,now),undefined);
  s.addPromises([{by:'child',text:'给你画一只海鸥',dueAt:at(1).toISOString()}],at(-1));
  s.promises.items[0].dueAt=new Date(+now-1000).toISOString();
  assert.equal(looseWish(s,now),undefined);
  const sent=[];
  const loop=startProactive(s,fake({}),msg=>sent.push(msg),quiet,{live:async()=>'sketch',
    tryDrawCue:async(_now,subject,_time,promised,keep)=>{
      assert.ok(promised && !keep);
      return {type:'draw',text:subject,drawn:{subject,rel:'图片/画-测试.png'}};
    }});
  try {await loop.tickNow();} finally {loop.stop();}
  assert.deepEqual(sent,['海鸥']);
  assert.equal(s.promises.items[0].done,true);
});

example('自动日记可留白且不会反复请求，手动写作仍可直接保存一句话',async({s,tmp})=>{
  let calls=0;
  const brain=fake({skip:true},()=>calls++);
  await writeDiary(s,brain,now,quiet);
  await writeDiary(s,brain,now,quiet);
  assert.equal(calls,1);
  assert.equal(diaryPlan(s,now).write,null);
  assert.equal(s.diary.entries.length,0);
  assert.ok(new MemoryStore(tmp).emotion.life.diaryRest);
  const response=await writeDiary(s,fake({content:'今天风很轻。'}),now,quiet,{force:true});
  assert.equal(response.entry.content,'今天风很轻。');
});

example('知道来历不需要强行读纪念册，普通聊天、绘画、日记和选题不注入亲密度分数',({s})=>{
  const where=buildSystemPrompt(s,'谁创造了你？');
  assert.match(where,/tuoniqwq.*Codex/);
  assert.doesNotMatch(where,/一只迟到的鸟/);
  for(const prompt of [where,buildDrawTopicPrompt(s),buildDiaryPrompt(s),buildWebTopicPrompt(s)])
    assert.doesNotMatch(prompt,/亲密度|熟悉程度|\/100/);
});
