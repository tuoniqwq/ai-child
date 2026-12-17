const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {MemoryStore} = require('../core/memory');
const {applyPack} = require('../core/pack');
const {runBackup} = require('../core/backup');
const {localOnlyRequest} = require('../core/fileaccess');
const {looksLikeWebAsk} = require('../core/web');
const {parseReminder} = require('../core/reminders');
const {startProactive} = require('../core/proactive');
const {artworkIndex} = require('../core/artwork-index');
const {localMonth,readHistoryPage,listHistoryMonths,recallArchive} = require('../core/historyview');
const {buildSystemPrompt} = require('../core/prompt');
const C = require('../core/comfort'), life = require('../core/life');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'child-review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const s = new MemoryStore(dir);
  s.settings.comfort = C.normalize({enabled:true,flags:Object.fromEntries(C.KEYS.map(k=>[k,true]))});
  s.settings.proactive = true;
  s.settings.quiet = {enabled:false};
  s.settings.backup = {enabled:true,mirror:false,extraDir:''};
  return s;
}

test('口头拒绝发送附件、图片和访问网页优先于自动识别',()=>{
  for (const q of ['不要把附件发给模型','不要把这份文档上传','这份文件不需要上传','别把这张图片上传']) {
    assert.ok(localOnlyRequest(q),q);
  }
  for (const q of ['请不要真的打开这个链接','不要在网上搜索','不需要联网']) {
    assert.equal(looksLikeWebAsk(q+' https://example.invalid'),false);
  }
  assert.equal(looksLikeWebAsk('请读 https://example.invalid'),true);
  assert.equal(localOnlyRequest('请分析附件'),false);
});

test('同一条回复在重试后更完整，导入旧包保留两版且不重复其他消息',async t=>{
  const s=fixture(t);
  const first=s.addMessage('user','试试');
  const last=s.addMessage('assistant','这次回复已经完整了');
  const pack={app:'ai-child',version:2,files:{
    'chat-history.json':JSON.stringify({messages:[first,{...last,content:'这次'}]})
  }};
  assert.ok(applyPack(s,pack).ok);
  const next=new MemoryStore(s.dir);
  const page=await readHistoryPage(next,localMonth(first.time));
  assert.deepEqual(page.messages.map(m=>m.content).sort(),['这次','试试',last.content].sort());
});

test('备份只清理已过期且有程序标记的临时目录',t=>{
  const s=fixture(t), old=new Date(Date.now()-48*3600000);
  for (const name of ['.snapshot-abc123','.writing-xyz789']) {
    const dir=path.join(s.dir,'备份',name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,name.includes('writing')?'.ai-child-work.tmp':'other.txt'),'1');
    fs.utimesSync(dir,old,old);
  }
  assert.ok(runBackup(s,'2026-01-01',()=>{}).ok);
  assert.ok(fs.existsSync(path.join(s.dir,'备份','.snapshot-abc123','other.txt')));
  assert.ok(!fs.existsSync(path.join(s.dir,'备份','.writing-xyz789')));
});

test('缺一项用量保留增强预估，完整用量按实际结算',t=>{
  const s=fixture(t);
  const reserve=()=>C.prepare(s,{extra:{key:'thought'}},{messages:[],max_tokens:700});
  reserve()({prompt_tokens:1});
  reserve()({completion_tokens:20});
  assert.equal(C.spent(s),1400);
  reserve()({total_tokens:51});
  reserve()({prompt_tokens:80,completion_tokens:0});
  assert.equal(C.spent(s),1531);
});

test('去套话不改偏好，纪念日不额外询问是否沉默',async t=>{
  const s=fixture(t);
  let calls=0;
  const brain={chat:async()=>{calls++;return {reply:'我最喜欢桃花。'};}};
  const result=await C.rewrite(s,brain,{reply:'很高兴为你解答，我最喜欢的花是桂花。'},()=>true);
  assert.match(result.reply,/桂花/);
  assert.equal(await life.planContact(s,brain,{type:'anniversary'},()=>true),'');
  assert.equal(calls,0);
});

test('解析提醒时不顺延不存在的日期',async()=>{
  const parse=dueAt=>parseReminder({chat:async()=>({reply:JSON.stringify({isReminder:true,text:'喝水',dueAt})})},
    '提醒喝水',new Date('2026-02-01T00:00:00Z'));
  assert.equal(await parse('2026-02-30T12:00:00+08:00'),null);
  assert.equal((await parse('2028-02-29T12:00:00+08:00')).dueAt,'2028-02-29T04:00:00.000Z');
});

test('主动消息过滤带标点的沉默和重复表情，投递成功后写盘异常不触发重发',async t=>{
  const s=fixture(t), sent=[];
  let reply='SILENT。';
  const loop=startProactive(s,{hasUsable:()=>true,chat:async()=>({reply})},text=>{sent.push(text);},()=>{});
  t.after(()=>loop.stop());
  const ago=mins=>new Date(Date.now()-mins*60000).toISOString();
  s.emotion.lastInteraction=ago(60);
  await loop.tickNow();
  s.emotion.lastProactiveTry=null;
  reply='🌻';s.emotion.recentProactive=[{time:ago(90),message:reply}];
  await loop.tickNow();
  assert.deepEqual(sent,[]);
  s.emotion.lastProactiveTry=null;
  s.addEvent=()=>{throw Error('模拟事件保存失败');};
  reply='窗边那盆薄荷又长了片叶子';
  assert.doesNotMatch(String(await loop.tickNow()),/失败/);
  await loop.tickNow();
  assert.deepEqual(sent,[reply]);
});

test('新消息保留字面附件行，真实附件仅本轮可见，月份索引按需补建回忆',async t=>{
  const s=fixture(t);
  const literal='请修改\n附件《说明》\n桂花树在窗外';
  const item=s.addMessage('user',literal,{textLength:literal.length});
  const doc=s.addMessage('user','看这个\n\n附件《说明》\n绝密蜜蜂',{textLength:3});
  assert.match(s._chatWindow('',new Date(),null).messages.at(-1).content,/桂花树/);
  assert.doesNotMatch(C.recent(s),/绝密蜜蜂/);
  assert.match(s._chatWindow('',new Date(),doc).messages.at(-1).content,/绝密蜜蜂/);
  s._archive([item,doc]);s.history.messages=[];
  await listHistoryMonths(s);
  assert.match((await recallArchive(s,'桂花树')).join(''),/桂花树/);
  assert.deepEqual(await recallArchive(s,'绝密蜜蜂'),[]);
});

test('同轮提示词复用不会把小窗口裁剪带到大窗口',t=>{
  const s=fixture(t), turnCache={}, now=new Date();
  s.memory.facts=Array.from({length:24},(_,i)=>({content:'花园'+i+'花'.repeat(180),importance:5}));
  s.settings.prompt.maxChars=1200;
  buildSystemPrompt(s,'花园',{turnCache,now});
  s.settings.prompt.maxChars=8000;
  assert.equal(buildSystemPrompt(s,'花园',{turnCache,now}),buildSystemPrompt(s,'花园',{now}));
});

test('异常房间活动在导入时清理，其他成长数据保留',t=>{
  const s=fixture(t);
  const raw={intimacy:50,timeline:[],life:{room:{text:123,time:new Date().toISOString()},mood:{text:'开心'}}};
  assert.ok(applyPack(s,{app:'ai-child',files:{'emotion.json':JSON.stringify(raw)}}).ok);
  const next=new MemoryStore(s.dir);
  assert.equal(next.emotion.life.room,undefined);
  assert.equal(next.emotion.life.mood.text,'开心');
});

test('第 25 张旧画可被识别，重启复用指纹，原图变化后不再误认',async t=>{
  const s=fixture(t),dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const bytes=Buffer.from('old-1'), rel='图片/像素画-1.png', file=path.join(s.dir,rel);
  fs.writeFileSync(file,bytes);
  s.history.messages=Array.from({length:25},(_,i)=>({role:'assistant',image:'图片/像素画-'+(i+1)+'.png'}));
  const idx=artworkIndex(s);
  await idx.backfill();
  const next=artworkIndex(s);
  const original=fs.promises.readFile;
  let reads=0;
  t.mock.method(fs.promises,'readFile',async (...args)=>{if(args[0]===file) reads++;return original(...args);});
  assert.equal((await next.match(bytes)).image,rel);
  assert.equal(reads,0);
  fs.writeFileSync(file,'new-1');
  const stamp=new Date(Date.now()-60000);
  fs.utimesSync(file,stamp,stamp);
  assert.equal(await next.match(bytes),null);
  next.flush();
});
