'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso}=require('./scenario.cjs');
const {localDateKey}=require('../core/util');
const story=require('../core/story'),register=require('../ipc/story');
const {SkillBook}=require('../core/skills');
const {starters}=require('../core/skill-library');
const today=localDateKey(clock);

test('每天睡前由养育者讲故事时不建连载草稿，明确邀请孩子讲仍可选择启用',t=>{
  const {s}=fixture(t),book=new SkillBook(s);
  for(const line of ['以后每天睡前我给你讲一个故事','每天晚上睡前，换我给你讲个故事','每天睡前妈妈来讲故事','每天睡前我们轮流讲故事'])
    assert.equal(book.command(line),'',line);
  assert.match(book.command('以后每天睡前，我想听你讲个故事'),/草稿/);
  assert.ok(!book.select('讲个故事').some(row=>row.serial));
  book.save(book.rows().find(row=>row.serial));
  assert.ok(book.select('讲个故事').some(row=>row.serial));
  assert.ok(!book.select('今天我讲给你听一个故事').some(row=>row.serial));
});

test('清除前情的确认框等候期间新写了一集，旧确认不能擦掉新章节',async t=>{
  const {s}=fixture(t),book=s.skills=new SkillBook(s);
  book.save(starters[0]);
  const chapter=title=>book.finish(book.select('讲个故事'),title.repeat(20));
  chapter('星星河');
  const id=book.rows().find(r=>r.serial).id;
  let run;
  require('../ipc/skills')({store:s,handleIPC:(_,fn)=>{run=fn;},askBox:async()=>{
    chapter('纸船湾');return {response:1};
  }});
  await assert.rejects(run(null,'forget',id),/变化|变更|刷新/);
  assert.match(new SkillBook(s).select('接着讲')[0].chapter,/纸船湾/);
});

test('共读和通信可以留白，不抹掉已有笔记与回信，不计为学习或阅读天数',async t=>{
  const {s,home}=fixture(t);
  story.change(home,'goal',{op:'start',kind:'reading',target:7},clock);
  story.save(home,{...s.story,book:{name:'小河',pages:['这是一条河。'],page:0,notes:{0:'之前的感想'}},
    letters:[{id:'demo',author:'user',text:'你好',answer:'早先的回信',date:today,time:iso(-1)}]});
  const before=structuredClone(s.story);
  let run,reply='“SILENT”',practice=0;
  s.skills={result(){practice++;},hint:()=>''};
  const brain={isUsable:()=>true,chat:async()=>({reply})};
  register({store:s,workshop:home,handleIPC:(_,fn)=>{run=fn;},brain,askBox:async()=>({response:1})});
  for(const [action,v] of [['read',{page:0}],['write',{date:'2099-01-01'}],['answer',{id:'demo'}]]){
    assert.ok((await run(null,action,v)).declined);
    assert.deepEqual(s.story,before);
  }
  assert.equal(practice,0);
  reply='“SILENT”这个词在书里出现过。';
  await run(null,'read',{page:0});
  assert.equal(s.story.book.notes[0],reply);
  assert.deepEqual(s.story.goal.days,[today]);
  assert.equal(practice,1);
});

test('放映室仅有沉默标记时不显示，普通短评保留原文',async t=>{
  const {s}=fixture(t);s.settings.image={vision:true};
  const buf=Buffer.alloc(40);buf.set([255,216,255,192,0,17,8,0,20,0,30]);
  const frame='data:image/jpeg;base64,'+buf.toString('base64');
  const nativeImage={createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:30,height:20}),toJPEG:()=>buf})};
  let reply='**SILENT**';
  const run=require('../ipc/atelier').createAtelier({store:s,nativeImage,confirm:async()=>true,
    brain:{isUsable:()=>true,chat:async()=>({reply})}});
  assert.equal((await run('frame',{frame})).reaction,'');
  reply='这个镜头很安静。';
  assert.equal((await run('frame',{frame})).reaction,reply);
});

test('回拨后未来画作不遮住今天的分享，未来聊天不生成口头禅和画题',t=>{
  const {s,home}=fixture(t);
  story.change(home,'goal',{op:'start',kind:'drawing',target:7},new Date(iso(-2)));
  s.history.messages=[
    {role:'assistant',image:'图片/画-1.png',time:iso(-1)},
    {role:'assistant',image:'图片/画-2.png',time:iso(1)},
    ...Array.from({length:3},()=>({role:'user',content:'好耶！',time:iso(2)})),
    {role:'user',content:'我喜欢枫叶',time:iso(3)}];
  s.emotion.life={growth:{text:'以后再看',time:iso(2)}};
  story.tick(home,clock);
  assert.equal(s.story.snapshots[0].growth,'');
  assert.deepEqual(s.story.goal.days,[today]);
  assert.equal(s.story.snapshots[0].saying,'');
  assert.deepEqual(story.view(home,clock).ideas,[]);
  assert.equal(story.view(home,new Date(iso(4))).ideas[0].subject,'枫叶');
});

test('月册和时间胶囊不会提前展示未来的收藏、成长记录和回望',async t=>{
  const {s,home}=fixture(t),tomorrow=localDateKey(new Date(iso(24)));
  story.save(home,{...story.get(home),treasures:[{id:'t',name:'没到钟',note:'稍后再看',time:iso(1)}],
    snapshots:[{day:tomorrow,traits:'活泼',growth:'明天的想法'}],journal:{pages:[{day:tomorrow,text:'明天的观察'}]}});
  s.emotion.life={revisits:[{time:iso(1),source:iso(-24),text:'将来的感想'}]};
  const month=()=>register.monthData(s,home,today.slice(0,7));
  const past=()=>require('../core/continuity').capsules(home);
  assert.doesNotMatch(JSON.stringify(await month()),/没到钟|明天的/);
  assert.deepEqual((await past()).revisits,[]);
  t.mock.timers.tick(86400000);
  assert.match(JSON.stringify(await month()),/明天的观察/);
  assert.equal((await past()).revisits.length,1);
});

test('未来的看法暂不带进独处，到点恢复，给自己的信也可以不回应',t=>{
  const {s}=fixture(t),growth=require('../core/growth');
  s.emotion.life={opinions:[{time:iso(1),text:'喜欢河岸',why:'能看到鸟'}],
    letter:{text:'还在画吗',time:iso(-24*7),openOn:today}};
  const fields={},changes={};
  assert.doesNotMatch(growth.options(s,['growth'],clock,fields).join(' '),/喜欢河岸/);
  assert.ok(fields.letterReply);
  growth.update(s,fields,{letterReply:'「SILENT」'},changes,clock);
  assert.equal(changes.letters[0].reply,'');
  assert.equal(changes.letters[0].text,'还在画吗');
  assert.match(growth.options(s,['growth'],new Date(iso(2)),{}).join(' '),/喜欢河岸/);
});

test('导入技能说明分段读到中文字符中间时也能读完整',async t=>{
  const {s}=fixture(t),fs=require('node:fs/promises'),file=require('node:path').join(s.dir,'SKILL.md');
  await fs.writeFile(file,'# 睡前故事\n只讲一个小故事。');
  const open=fs.open;
  t.mock.method(fs,'open',async (...args)=>{
    const handle=await open(...args),read=handle.read.bind(handle);
    handle.read=(buffer,offset,length,position)=>read(buffer,offset,Math.min(length,6),position);
    return handle;
  });
  const doc=await require('../ipc/skills').readPreview(file);
  assert.equal(doc.name,'睡前故事');
  assert.match(doc.guide,/只讲一个小故事/);
});
