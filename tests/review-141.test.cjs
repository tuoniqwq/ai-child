'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chatReminder}=require('../core/reminder-time');
const {createChatCommands}=require('../core/chat-commands');
const {SkillBook,valid}=require('../core/skills');
const {starters}=require('../core/skill-library');
const agency=require('../core/agency');
const {localDateKey}=require('../core/util');

const now=new Date(2026,11,31,14);
const tomorrow=(hour,minute=0)=>new Date(2027,0,1,hour,minute).toISOString();

test('点钟后面的“一起、一块、一定”保留为正文，仍然支持一分和一刻',()=>{
  for(const text of ['一起吃饭','一块去看海','一定要出发']) {
    assert.deepEqual(chatReminder('提醒我明天下午三点'+text,null,now),{text,dueAt:tomorrow(15)});
  }
  assert.equal(chatReminder('提醒我明天下午三点一分出发',null,now).dueAt,tomorrow(15,1));
  assert.equal(chatReminder('提醒我明天下午三点一刻出发',null,now).dueAt,tomorrow(15,15));
});

test('同一句的不同事项分别排期，跨年沿用明确日期和时段，失败时不只保留前半句',t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const pair=createChatCommands({emotion:{}},()=>1000).pairedTasks;
  const expected=[{text:'一起吃饭',dueAt:tomorrow(15)},{text:'散步',dueAt:tomorrow(16)}];
  assert.deepEqual(chatReminder('提醒我明天下午三点一起吃饭，四点散步',null,now).items,expected);
  assert.deepEqual(pair('明天下午三点提醒我一起吃饭，四点提醒我散步').timed.items,expected);
  assert.deepEqual(pair('提醒我明天下午三点一起吃饭，然后提醒我四点散步').timed.items,expected);
  assert.equal(chatReminder('提醒我明天上午八点出发，九点的车',null,now),null);
  assert.deepEqual(chatReminder('提醒我十分钟后喝水，二十分钟后出发',null,now).items,
    [{text:'喝水',dueAt:new Date(+now+600000).toISOString()},{text:'出发',dueAt:new Date(+now+1200000).toISOString()}]);
  assert.ok(chatReminder('提醒我明天上午九点出发，25点回家',null,now).error);
  assert.equal(chatReminder('提醒我明早九点带水，带雨伞',null,now).text,'带水，带雨伞');
  assert.equal(chatReminder('提醒我明天上午九点喝水，下午四点吃药吗',null,now),null);
  const pending={id:'r',untimed:true,text:'喝水',targetDate:'2027-01-01'};
  const result=chatReminder('提醒我上午九点喝水，下午三点吃药',pending,now);
  assert.equal(result.updateId,'r');
  assert.deepEqual(result.items.map(t=>t.dueAt),[tomorrow(9),tomorrow(15)]);
});

function fixture() {
  const store={_load:(_file,value)=>value,_save(){},history:{messages:[]},emotion:{}};
  const book=new SkillBook(store);
  book.save(starters[0]);
  return {book,store};
}

test('拒绝听故事、问设置或回顾上一集不会附带连载做法或覆盖前情',()=>{
  const {book,store}=fixture();
  const reply='小兔子沿着弯弯的小路去找月亮，绕过石桥才发现月亮掉进河里了。'.repeat(20);
  book.finish(book.select('讲个故事'),reply);
  const chapter=book.rows()[0].chapter;
  for(const q of ['今晚不听睡前故事了','不用再讲睡前故事','我不想讲个故事','睡前故事的开关在哪','睡前故事昨天讲了什么？']) {
    const selected=book.select(q);
    assert.ok(!selected.some(s=>s.serial),q);
    book.finish(selected,'已经切换到了别的事情。'.repeat(8));
    assert.equal(book.rows()[0].chapter,chapter);
  }
  assert.ok(book.select('讲个故事，不要悲伤的结局').some(s=>s.serial));
  store.history.messages=[{role:'assistant',content:reply},{role:'user',content:'继续讲'}];
  assert.equal(book.select('继续讲')[0].chapter,chapter);
  store.history.messages[0].content='我们刚才聊的天文学。';
  assert.ok(!book.select('继续讲').some(s=>s.serial));
});

test('错误的触发词类型无法进入匹配器，触发词改变后旧请求失效',()=>{
  const {book}=fixture();
  const invalid=structuredClone(book.data);
  invalid.custom[0].keys=[33];
  assert.equal(valid(invalid),false);
  const selected=book.select('讲个故事');
  book.save({...book.rows()[0],keys:'星星连载'});
  assert.equal(book.current(selected),false);
  assert.equal(valid(book.data),true);
});

test('暂停的画作和已完成的阅读目标不再引导购置家具',()=>{
  const store={settings:{comfort:{enabled:true,flags:{room:true}}},emotion:{},story:{plans:[],book:{},goal:{
    kind:'reading',paused:false,days:Array(7).fill('2026-12-25'),target:7
  }}};
  assert.equal(agency.focus(store,now),'');
  store.story.goal.days.pop();
  assert.equal(agency.focus(store,now),'shelf');
  store.workshopWishes=[{status:'waiting',time:new Date(+now-3600000).toISOString(),subject:'小鸟'}];
  assert.equal(agency.focus(store,now),'table');
  store.emotion.drawingStops=[{key:'小鸟',before:+now,until:+now+60000}];
  assert.equal(agency.focus(store,now),'shelf');
  assert.equal(agency.focus(store,new Date(+now+60001)),'table');
});

test('独处选题排除已耗尽的工具，成稿仍能交付，额度按本地日恢复',()=>{
  const used={date:localDateKey(now),count:2};
  const store={settings:{image:{enabled:true,autonomous:true,maxPerDay:2},web:{enabled:true,autonomous:true,maxAutonomousPerDay:2},
    comfort:{enabled:true,flags:{outreach:true}}},emotion:{drawAutonomous:used,webAutonomous:used}};
  assert.deepEqual(agency.questions(store,['thought'],now).choices,['chat','quiet']);
  store.emotion.undeliveredDrawing={subject:'海鸥'};
  assert.equal(agency.tools(store,now).generate,false);
  assert.equal(agency.tools(store,now).draw,true);
  const next=agency.tools(store,new Date(tomorrow(9)));
  assert.ok(next.generate && next.web);
  store.settings.image.autonomous=false;
  assert.equal(agency.tools(store,now).draw,false);
});
