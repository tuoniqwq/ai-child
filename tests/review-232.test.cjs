'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso,at}=require('./scenario.cjs');
const story=require('../core/story'),register=require('../ipc/story');
const {Workshop}=require('../core/workshop');
const {reflectLife}=require('../core/life');
const {localDateKey}=require('../core/util');

test('孩子可以单独放下小屋打算，无需另编一条经历，也不会因此发起新活动',async t=>{
  const {s}=fixture(t);
  const choice={id:'shelf',time:iso(-2)};
  s.emotion.life={focus:choice,roomChoices:[choice]};
  const decide=focus=>reflectLife(s,{hasUsable:()=>true,chat:async()=>({reply:JSON.stringify({focus,next:'web'})})},new Date());
  assert.equal(await decide('lamp'),undefined);
  assert.deepEqual(s.emotion.life.focus,choice);
  t.mock.timers.tick(3600000);
  assert.equal(await decide('release'),undefined);
  assert.equal(s.emotion.life.focus,null);
  assert.deepEqual(s.emotion.life.roomChoices,[]);
  assert.equal(s.emotion.life.thought,undefined);
});

test('清空、暂停再继续手账，重启后不补入清空前和暂停期间的兴趣',t=>{
  const {s,home}=fixture(t);
  const think=(time,text)=>{s.emotion.life={interest:{time:iso(time),text}};};
  think(-1,'潮水');
  story.tick(home,clock);
  story.change(home,'journal',{reset:true},clock);
  story.change(home,'journal',{paused:false},at(1));
  const again=new Workshop(s);
  story.tick(again,at(1));
  assert.deepEqual(s.story.journal.pages,[]);
  story.change(again,'journal',{paused:true},at(2));
  think(3,'纸船');
  story.change(again,'journal',{paused:false},at(4));
  story.tick(again,at(4));
  assert.deepEqual(s.story.journal.pages,[]);
  think(5,'飞鱼');
  story.tick(again,at(5));
  assert.deepEqual(s.story.journal.pages,[{day:localDateKey(clock),text:'飞鱼'}]);
});

test('聊天认得界面中的好奇心手账，也认旧名。时钟回拨后手账只展示当时进度',t=>{
  const {s,home}=fixture(t);
  const pages=[0,24,48].map(h=>({day:localDateKey(at(h)),text:'想法'+h}));
  story.save(home,{...story.get(home),journal:{pages,paused:true}});
  for(const name of ['好奇心手账','好奇心小册']){
    const lines=story.promptLines(s,clock,name+'进度').join('');
    assert.match(lines,/1\/3/);
    assert.match(lines,/暂停/);
  }
  assert.equal(story.view(home,clock).journal.pages.length,1);
  assert.equal(story.view(home,at(48)).journal.pages.length,3);
  assert.doesNotMatch(story.promptLines(s,clock,'吃过了').join(''),/手账|小册/);
});

test('旧存档的附件配图不算孩子主动分享，真正分享的新画正常计入目标',t=>{
  const {s,home}=fixture(t);
  story.change(home,'goal',{op:'start',kind:'drawing',target:7},at(-3));
  s.history.messages=[{role:'user',content:'附件《测试》\n正文',time:iso(-2)},
    {role:'assistant',content:'附件里的图',image:'图片/画-示例.png',time:iso(-1)}];
  story.tick(home,clock);
  assert.deepEqual(s.story.goal.days,[]);
  s.history.messages.push({role:'assistant',content:'画好了',image:'图片/画-窗.png',time:iso(0)});
  story.tick(home,clock);
  assert.deepEqual(s.story.goal.days,[localDateKey(clock)]);
});

test('计划页尊重聊天中明确改口的爱好，不把用户改口当成孩子也放下了',t=>{
  const {s,home}=fixture(t);
  const say=content=>s.history.messages.push({role:'user',content,time:iso(-1)});
  const ideas=()=>story.view(home,clock).ideas.filter(x=>x.subject==='折纸');
  say('我喜欢折纸。');
  assert.equal(ideas().length,1);
  say('我现在不喜欢折纸了。');
  assert.deepEqual(ideas(),[]);
  s.emotion.life={interests:[{text:'折纸',countDays:2,time:iso(-2)}]};
  assert.match(ideas()[0].source,/兴趣/);
  s.emotion.life.interests[0].rested=true;
  assert.deepEqual(ideas(),[]);
  say('我又喜欢折纸了！');
  assert.match(ideas()[0].source,/聊天/);
});

function reading(t) {
  const {s,home}=fixture(t);
  let run,confirm=()=>{},calls=0;
  const book=(text,note)=>story.save(home,{...story.get(home),book:{name:'小书',pages:['开头',text],page:1,notes:{0:note}}});
  const brain={isUsable:()=>true,chat:async()=>{calls++;return {reply:'感想'};}};
  register({store:s,workshop:home,brain,handleIPC:(_,fn)=>{run=fn;},askBox:()=>{confirm();return {response:1};}});
  book('窗外','燕子');
  return {s,home,book,read:(v,cb=()=>{})=>{confirm=cb;return run(null,'read',v);},calls:()=>calls};
}
test('同页码换书或附带笔记变动时不发送，重新预览后仍可共读',async t=>{
  const {home,book,read,calls}=reading(t);
  const page=()=>{const b=story.view(home).book;return {page:b.page,carry:true,preview:{text:b.text,previous:b.previous}};};
  const old=page();
  book('另一页','燕子');
  await assert.rejects(read(old),/书页|书签|笔记/);
  const second=page();
  book('另一页','潮汐');
  await assert.rejects(read(second),/书页|书签|笔记/);
  assert.equal(calls(),0);
  assert.equal((await read(page())).book.note,'感想');
  assert.equal(calls(),1);
});
test('共读确认期间同名服务商换地址或用完预算，不再继续调用',async t=>{
  const {s,read,calls}=reading(t);
  await assert.rejects(read({page:1},()=>{s.settings.providers[0].baseUrl='http://127.0.0.1:2/v1';}),/变化|变更/);
  await assert.rejects(read({page:1},()=>{Object.assign(s.settings.comfort,{limited:true,budget:0});}),/额度/);
  assert.equal(calls(),0);
});

test('暂停的约定不会在聊天里催办，日历显示暂停，恢复后再核对',async t=>{
  const {s,home}=fixture(t);
  const p={text:'讲一个故事',saidAt:iso(-2),dueAt:iso(-1),pausedUntil:+at(1)};
  s.promises.items=[p];
  const calendar=()=>require('../core/continuity').calendar(home,localDateKey(clock));
  assert.doesNotMatch(story.audit(s,clock).join(''),/到期承诺/);
  assert.equal((await calendar()).plans[0].state,'已暂停');
  assert.match(story.audit(s,at(2)).join(''),/1 件到期承诺/);
  assert.doesNotMatch(story.audit(s,at(49)).join(''),/到期承诺/);
});

test('时钟回拨不会把未来的主动消息当作刚发过，过去一小时的真实联系照常计数',t=>{
  const {s}=fixture(t);
  s.emotion.recentProactive=[-.5,-.25,1].map(h=>({time:iso(h)}));
  assert.doesNotMatch(story.audit(s,clock).join(''),/多次主动/);
  s.emotion.recentProactive.push({time:iso(0)});
  assert.match(story.audit(s,clock).join(''),/多次主动/);
});
