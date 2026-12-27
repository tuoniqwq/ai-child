'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chatReminder}=require('../core/reminder-time');
const {MemoryStore}=require('../core/memory');
const {SkillBook}=require('../core/skills');
const {starters}=require('../core/skill-library');
const {recallArchive,releaseHistoryCache,readHistoryPage,listHistoryMonths}=require('../core/historyview');
const now=new Date(2026,11,31,14,10);
const at=(day,h,m=0)=>new Date(2027,0,day,h,m).toISOString();
const remind=text=>chatReminder('提醒我'+text,null,now);

test('分清分钟和数量，保留分钟、整点、量词和到达地点',()=>{
  for(const text of ['三个人一起出发','3个人集合','一早出发','两辆车一起走','到机场','一到就出发','三分之一杯水']) {
    assert.deepEqual(remind('明天九点'+text),{text,dueAt:at(1,9)});
  }
  for(const [time,m] of [['九点十五',15],['九点三分',3],['九点零五',5],['九点三刻',45],['09:02',2]]) {
    assert.equal(remind('明天'+time+'出发').dueAt,at(1,9,m));
  }
});

test('跨年、跨天、相对间隔有正确参照，明确的24小时制不继承上午或下午',()=>{
  const times=text=>remind(text).items.map(r=>r.dueAt);
  assert.deepEqual(times('明晚十点睡觉，第二天早上七点起床'),[at(1,22),at(2,7)]);
  assert.deepEqual(times('明天下午三点去看电影，两小时后接孩子'),[at(1,15),at(1,17)]);
  assert.deepEqual(times('明晚十一点回家，再过两小时睡觉，次日八点上班'),[at(1,23),at(2,1),at(3,8)]);
  assert.deepEqual(times('明天上午九点开会，14:00交稿'),[at(1,9),at(1,14)]);
  assert.deepEqual(times('明早九点开会，十二点吃饭'),[at(1,9),at(1,12)]);
  assert.deepEqual(times('明天下午三点出发，08:00吃早饭'),[at(1,15),at(1,8)]);
  assert.ok(remind('明晚十点睡觉，第二天早上25点起床').error);
  assert.ok(remind('明晚十点睡觉，第二天早上起床').error);
  assert.ok(chatReminder('等我回来提醒我浇花',null,now).error);
});

test('讲述人、讨论和续讲分开，回应倾听请求不能改写连载',()=>{
  const book=new SkillBook({_load:(_f,v)=>v,_save(){},history:{messages:[]},emotion:{}});
  book.save(starters[0]);
  book.finish(book.select('你能给我讲个故事吗？'),'阿禾走过了那座旧桥。'.repeat(9));
  const chapter=book.rows()[0].chapter;
  assert.ok(chapter);
  for(const q of ['我想给你讲个故事','今天换妈妈给你讲个故事','今天我来讲睡前故事','你喜欢睡前故事吗',
    '你还记得睡前故事吗','睡前故事上一集讲了什么','睡前故事可以关掉吗','如果我说讲个故事你会怎样']) {
    const selected=book.select(q);
    assert.ok(!selected.some(s=>s.serial || s.id==='writing'),q);
    book.finish(selected,'好呀，我想听你讲故事。'.repeat(7));
    assert.equal(book.rows()[0].chapter,chapter);
  }
  assert.ok(book.select('我不想听故事但请给我写首诗').some(s=>s.id==='writing'));
  assert.ok(book.select('我想听你讲个故事').some(s=>s.serial));
  assert.ok(book.select('我想让你给妈妈讲个故事').some(s=>s.serial));
});

function temporary(t) {
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-142-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.equal(fs.realpathSync(dir),dir);
    assert.ok(!fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir,{recursive:true});
  });
  return new MemoryStore(dir);
}

test('旧话只命中“今天”不足以召回，近期有四条完整匹配时不打开旧月份',async t=>{
  const s=temporary(t);
  const row=(month,content)=>({role:'user',content,time:new Date(2026,month-1,4,8).toISOString(),archiveId:month+content});
  const query=q=>recallArchive(s,q,new Set());
  s.history.messages=['今天充好电了','今天去楼下拿快递','今天还要换灯泡','今天钥匙放鞋柜了'].map(text=>row(3,text));
  assert.deepEqual(await query('今天想吃什么'),[]);
  s._archive([row(1,'蒲公英的种子'),...['小鸟','小熊','海浪','白云'].map(x=>row(2,'画了'+x))]);
  const open=fs.promises.open;
  const names=[];
  t.mock.method(fs.promises,'open',(file,...args)=>{names.push(path.basename(file));return open(file,...args);});
  assert.equal((await query('画了')).length,4);
  assert.deepEqual(names,['2026-02.md']);
  assert.match((await query('蒲公英')).join(''),/蒲公英的种子/);
  releaseHistoryCache(s);
  names.length=0;
  assert.deepEqual(await listHistoryMonths(s),['2026-03','2026-02','2026-01']);
  assert.deepEqual(names,[]);
  assert.equal((await readHistoryPage(s,'2026-01')).messages.length,1);
  assert.ok(names.every(name=>name==='2026-01.md'));
  s._archive([row(1,'新记下的风筝')]);
  assert.equal((await readHistoryPage(s,'2026-01')).messages.length,2);
});

test('反思不能扩写明确教过的原话，冲突核对和旧版来源在重启后保持',t=>{
  const s=temporary(t);
  const story=require('../core/story');
  const home=new (require('../core/workshop').Workshop)(s);
  s.addFact('妈妈住在杭州',3,{source:'reflected'});
  s.teachFact('妈妈住在杭州');
  assert.equal(s.memory.facts[0].source,'taught');
  assert.equal(s.addFact('妈妈住在杭州的西湖附近',3,{source:'reflected'}),'duplicate');
  s.addFact('妈妈住在上海',3,{source:'reflected'});
  s.addFact('旧版记录');
  const query=store=>require('../core/prompt').buildSystemPrompt(store,'妈妈住在哪里？');
  assert.match(query(s),/对方教的\] 妈妈住在杭州/);
  assert.match(query(s),/回顾归纳\] 妈妈住在上海/);
  story.change(home,'resolve',{...story.view(home,now).conflicts[0],keep:'a'},now);
  const loaded=new MemoryStore(s.dir);
  assert.match(query(loaded),/已核对\] 妈妈住在杭州/);
  assert.doesNotMatch(query(loaded),/妈妈住在上海/);
  assert.equal(loaded.memory.facts.find(f=>f.content==='旧版记录').source,undefined);
});

test('放下兴趣保留收藏，日后可以再选，主动选题知道消息日期并过滤私密原话',async t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const s=temporary(t);
  const {reflectLife,planContact}=require('../core/life');
  const {interests,recentInterests}=require('../core/keepsakes');
  const yesterday=new Date(+now-86400000).toISOString();
  s.settings.proactive=true;
  s.settings.quiet={enabled:false};
  s.settings.comfort={enabled:true,flags:{interest:true,outreach:true}};
  s.emotion.lastInteraction=yesterday;
  s.emotion.totalMessages=8;
  s.history.messages=[{role:'user',time:yesterday,content:'下次接着聊观星吧'},
    {role:'user',time:yesterday,content:'我的本机笔记',localOnly:true}];
  s.emotion.life={interest:{text:'观星',time:yesterday,count:7}};
  const reply=interest=>({hasUsable:()=>true,chat:async()=>({reply:JSON.stringify({interest})})});
  await reflectLife(s,reply('暂时放下'),now);
  assert.equal(s.emotion.life.interest,null);
  assert.equal(interests(s.emotion.life,now)[0].text,'观星');
  assert.equal(recentInterests(s.emotion.life,now).length,0);
  s.emotion.totalMessages++;
  t.mock.timers.tick(3600000);
  await reflectLife(s,reply('观星'),new Date());
  assert.equal(recentInterests(s.emotion.life)[0].countDays,2);
  assert.equal(recentInterests(s.emotion.life,new Date(+now+32*86400000)).length,0);
  let text;
  await planContact(s,{chat:async m=>{text=m[0].content;return {reply:'SILENT'};}},null,()=>true);
  assert.match(text,/2026-12-30 对方：下次接着聊观星吧/);
  assert.doesNotMatch(text,/我的本机笔记/);
});

test('慢聊合并月档，逐条重启仍能读取最新消息',async t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const s=temporary(t);
  s.history.messages=Array.from({length:1000},(_,i)=>({role:'assistant',content:'旧话'+i,time:now.toISOString(),archiveId:'old'+i}));
  const archive=t.mock.method(s,'_archive');
  for(let i=0;i<6;i++) {
    await s.addChatMessage('assistant','消息'+i);
    assert.equal(new MemoryStore(s.dir).history.messages.at(-1).content,'消息'+i);
    t.mock.timers.tick(60000);
  }
  assert.equal(archive.mock.callCount(),2);
  assert.equal(s.history.messages.length,1000);
});
