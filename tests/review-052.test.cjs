const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore,similarFacts} = require('../core/memory');
const {Brain} = require('../core/brain');
const {reflect} = require('../core/reflect');
const {writeDiary} = require('../core/diary');
const {Workshop} = require('../core/workshop');
const {artworkIndex} = require('../core/artwork-index');
const {localOnlyRequest} = require('../core/fileaccess');
const {readHistoryPage,localMonth} = require('../core/historyview');
const {applyPack} = require('../core/pack');
const {formatRecord,archiveExportBlocks,archiveExportText} = require('../core/archive-text');
const C = require('../core/comfort');
const quiet = () => {};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'child-052-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const s = new MemoryStore(dir);
  s.settings.comfort = C.normalize({enabled:true,flags:Object.fromEntries(C.KEYS.map(k=>[k,true]))});
  return s;
}

test('只在本机看和否定上传优先，普通分析意图不受影响',()=>{
  for (const q of ['请勿将这份报告上传','不要把我的这份资料发给模型','请勿将本季度的工资统计表发给模型','只在我电脑上看','只在我的电脑上看']) {
    assert.equal(localOnlyRequest(q),true,q);
  }
  assert.equal(localOnlyRequest('把这份报告发送给模型分析'),false);
});

test('摘要被截断不替换旧记忆，也不移动近期消息',async t=>{
  const s=fixture(t);
  s.memory.summary='记忆原文'.repeat(350);
  s.history.messages=Array.from({length:81},(_,i)=>({role:'user',time:new Date().toISOString(),content:'第'+i+'条'}));
  s.saveMemory();s.saveHistory();
  let calls=0;
  await reflect(s,{chat:async(_messages,_suffix,opts)=>{
    if (++calls===1) return {reply:'{}'};
    opts.reportRequest?.({outputLimit:true});
    return {reply:'断掉的摘要'};
  }},quiet);
  assert.equal(calls,3);
  const after=new MemoryStore(s.dir);
  assert.equal(after.memory.summary,'记忆原文'.repeat(350));
  assert.equal(after.history.messages.length,81);
});

test('日记保留完整纯文本，损坏的 JSON 和截断的输出都不落盘',async t=>{
  const s=fixture(t);
  const write=(reply,outputLimit)=>writeDiary(s,{chat:async(_messages,_suffix,opts)=>{
    opts.reportRequest?.({outputLimit});return {reply};
  }},new Date(),quiet,{force:true});
  await write('今天在窗边看见一只喜鹊。',false);
  await assert.rejects(write('{"title":"无题","content":"没写完',false),/不完整/);
  await assert.rejects(write('半篇日记',true),/未完成/);
  assert.deepEqual(new MemoryStore(s.dir).diary.entries.map(e=>e.content),['今天在窗边看见一只喜鹊。']);
});

test('纠正偏好、时间和名字时不会当成重复记忆丢掉',t=>{
  const s=fixture(t);
  for (const [x,y] of [['我喜欢喝拿铁','我不喜欢喝拿铁'],['每天早上八点起床','每天早上九点起床'],
    ['我家的猫叫奶糖','我家的猫叫奶茶'],['我最喜欢的颜色是蓝色','我最喜欢的颜色是红色']]) {
    assert.equal(s.addFact(x),'added');
    assert.equal(s.addFact(y),'added');
    assert.equal(s.addFact(y),'duplicate');
  }
  assert.equal(new MemoryStore(s.dir).memory.facts.length,8);
  assert.ok(similarFacts('喜欢养猫','喜欢养猫咪'));
});

test('只有明确传入的附件可节选，内嵌的附件标题不能改变正文边界',()=>{
  const b=new Brain({}), cfg={contextTokens:1000};
  const prefix='上一个问题\n请润色\n\n';
  const text=prefix+'附件《说明》\n'+'甲'.repeat(1500)+'\n附件《另一份》\n说明';
  const messages=[{role:'user',content:text}];
  assert.throws(()=>b._trimToContext(cfg,messages),/超过/);
  const fitted=b._trimToContext(cfg,messages,null,prefix.length);
  assert.ok(fitted[0].content.startsWith(prefix+'附件《说明》（节选）\n甲'));
  assert.equal(messages[0].content,text);
});

test('年表与承诺不接受不存在的日期，保留闰日与时区',t=>{
  const s=fixture(t);
  s.addTimelineEvents([{text:'不存在',date:'2026-02-30'},{text:'闰日',date:'2028-02-29'}]);
  s.addPromises([{text:'不存在',dueAt:'2026-02-30T08:00:00+08:00'},{text:'准时',dueAt:'2028-02-29T08:00:00+08:00'}]);
  assert.deepEqual(s.memory.events.map(e=>e.date),['2028-02-29']);
  assert.deepEqual(s.promises.items.map(p=>p.dueAt),['2028-02-29T00:00:00.000Z']);
});

test('导入第 1 版或没有版本号的记忆包，保留本机消息且不重复相同内容',async t=>{
  for (const version of [1,undefined]) {
    const s=fixture(t);
    const local=s.addMessage('user','本机原话'),same=s.addMessage('user','共同原话');
    const incoming={...same,archiveId:'remote',content:'旧包原话'};
    const data={app:'ai-child',version,files:{'chat-history.json':JSON.stringify({messages:[same,incoming]})}};
    assert.ok(applyPack(s,data).ok);
    const page=await readHistoryPage(new MemoryStore(s.dir),localMonth(local.time));
    assert.deepEqual(page.messages.map(m=>m.content).sort(),['本机原话','共同原话','旧包原话'].sort());
  }
});

test('导出统一用用户视角，画题和相对路径只出现一次，保留多行正文',async()=>{
  const msg={time:new Date().toISOString(),role:'assistant',content:'画完了\n- 这行 我：这是正文',drawingSubject:'知更鸟',image:'图片/画-1.png'};
  const raw='- 2020/2/1 12:00:00 他：试试\n'+formatRecord(msg,new Map()).text;
  let text='';
  for await (const block of archiveExportBlocks([raw.slice(0,10),raw.slice(10)],new Set())) text+=block;
  assert.equal(text,archiveExportText(raw,new Set()));
  assert.match(text,/\*\*我\*\*.*\n试试\n\*\*它\*\*/);
  assert.ok(text.includes(msg.content));
  assert.ok(text.endsWith('  画题：知更鸟\n  图片：图片/画-1.png\n'));
});

test('同题新画只完成指定卡片，暂停和失败状态分别保留',t=>{
  const s=fixture(t), w=new Workshop(s), now=Date.now();
  const wish={subject:'小鸟',time:new Date(now-60000).toISOString(),quote:'我想画一只小鸟',status:'waiting'};
  w.state.wishes=[{...wish,id:'old',pausedUntil:now+60000},{...wish,id:'another',status:'failed'},{...wish,id:'new'}];
  const image='图片/像素画-20261217-123456.png';
  assert.equal(w.recordDrawing('小鸟',image,'old'),false);
  assert.ok(w.recordDrawing('小鸟',image,'new'));
  const saved=new Workshop(s).state.wishes;
  assert.deepEqual(saved.map(c=>c.status),['waiting','failed','finished']);
  assert.equal(saved[2].image,image);
});

test('称呼在润色前后都受保护，异常用量不退回增强预算',async t=>{
  const s=fixture(t);
  let calls=0;
  const brain={chat:async()=>{calls++;return {reply:'叫我小桃吧。'};}};
  for (const reply of ['欢迎随时来聊，叫我小满吧。','欢迎随时来聊，我们出去走走。']) {
    assert.equal((await C.rewrite(s,brain,{reply},()=>true)).reply,reply);
  }
  assert.equal(calls,1);
  const hold=()=>C.prepare(s,{extra:{key:'detail'}},{messages:[],max_tokens:1500},{messages:[],max_tokens:480});
  for(const value of ['',false,'   ',{},-1,1.5]) hold()({prompt_tokens:5,completion_tokens:value});
  assert.equal(C.spent(s),6*1020);
  hold()({prompt_tokens:2,completion_tokens:'500'});
  assert.equal(C.spent(s),6*1020+20);
});

test('500 张画命中已有指纹时只检查候选文件，文件变化后重新核对',async t=>{
  const s=fixture(t), dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const idx=artworkIndex(s);
  for(let i=0;i<500;i++){
    const image='图片/画-'+i+'.png', bytes=Buffer.from(String(i).padStart(4,'0'));
    fs.writeFileSync(path.join(s.dir,image),bytes);
    s.history.messages.push({role:'assistant',image});
    await idx.index(image,bytes);
  }
  idx.flush();
  const next=artworkIndex(s), stat=fs.promises.stat;
  let checked=0;
  t.mock.method(fs.promises,'stat',async(...args)=>{checked++;return stat(...args);});
  assert.equal((await next.match(Buffer.from('0000'))).image,'图片/画-0.png');
  assert.equal(checked,1);
  fs.writeFileSync(path.join(dir,'画-0.png'),'改动过');
  assert.equal(await next.match(Buffer.from('0000')),null);
  next.flush();
});

test('共创识别需要真实作品记录，已删除的画作在完整扫描后移除缓存',async t=>{
  const s=fixture(t),dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const image='图片/共创-20261217-123456.png', file=path.join(s.dir,image), bytes=Buffer.from('edition');
  fs.writeFileSync(file,bytes);
  const idx=artworkIndex(s,()=>[{image}]);
  await idx.backfill();
  assert.ok((await idx.match(bytes)).shared);
  assert.equal(await artworkIndex(s).match(bytes),null);
  fs.unlinkSync(file);
  await idx.backfill();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir,'artwork-index.json'),'utf8')),{});
});
