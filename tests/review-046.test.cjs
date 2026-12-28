const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { runBackup } = require('../core/backup');
const { validatePack } = require('../core/pack');
const { Workshop } = require('../core/workshop');
const { startProactive, stopDrawingWish } = require('../core/proactive');
const { drawingStopped, simpleDrawCancellation, subjectKey } = require('../core/image');
const { readMentionedAttachment } = require('../core/fileaccess');
const { looksLikeWebAsk } = require('../core/web');
const { buildReflectPrompt, buildWebTopicPrompt, recallFacts } = require('../core/prompt');
const { localRoomAnswer, isRoomTopic, asksFurniturePrice } = require('../core/room');
const { Brain } = require('../core/brain');
const { estimateTokens } = require('../core/util');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'child-review-046-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return new MemoryStore(dir);
}
const fail=()=>{throw Error('模拟写盘失败');};

test('日期回退时，保留本次导入前快照',t=>{
  const store=fixture(t);
  store.settings.backup={enabled:true,keep:1,mirror:false};
  store.saveSettings();
  for(const date of ['2026-12-18','2026-12-16']) {
    const b=runBackup(store,date,()=>{},{beforeImport:true});
    assert.ok(b.ok,b.reason);
    assert.equal(fs.readFileSync(path.join(b.dest,'.ai-child-backup'),'utf8'),'1');
    assert.ok(fs.existsSync(path.join(b.dest,'settings.json')));
  }
});

test('旧记录补标识后保存失败，近期历史、计数和重启结果一致',async t=>{
  const s=fixture(t);
  s.history.messages=Array.from({length:1000},(_,i)=>({role:'user',content:'旧记录'+i,time:'2026-12-01T12:00:00Z'}));
  s.history.dailyUsers={date:'2026-12-01',count:1000};
  s.saveHistory();
  s._saveChatHistory=fail;
  await assert.rejects(s.addChatMessage('user','不会偷偷保存'),/模拟/);
  const reload=new MemoryStore(s.dir);
  assert.equal(s.history.messages.length,1000);
  assert.equal(s.history.dailyUsers.count,1000);
  assert.deepEqual(s.history,reload.history);
  assert.equal(reload.history.messages.at(-1).content,'旧记录999');
});

test('高频写入只合并月档，近期原文每条保存',async t=>{
  const s=fixture(t);
  s.history.messages=Array.from({length:1000},(_,i)=>({archiveId:String(i),role:'assistant',content:String(i),time:'2026-12-01T12:00:00Z'}));
  const archive=s._archive.bind(s);let runs=0;
  s._archive=items=>{runs++;archive(items);};
  for(let i=0;i<17;i++)await s.addChatMessage('assistant','消息'+i);
  assert.equal(runs,2);
  assert.equal(new MemoryStore(s.dir).history.messages.at(-1).content,'消息16');
  assert.equal(s.history.messages.length,1000);
});

test('损坏文件没有留底之前禁止覆盖，恢复后再试',t=>{
  const s=fixture(t), file=path.join(s.dir,'memory.json');
  fs.writeFileSync(file,'{broken');
  const rename=fs.renameSync, copy=fs.copyFileSync;
  let restored;
  try {
    fs.renameSync=fail;fs.copyFileSync=fail;
    restored=new MemoryStore(s.dir);
    assert.throws(()=>restored.addFact('新内容'),/留底/);
    assert.equal(fs.readFileSync(file,'utf8'),'{broken');
  } finally {fs.renameSync=rename;fs.copyFileSync=copy;}
  assert.equal(restored.addFact('新内容'),'added');
  const original=fs.readdirSync(s.dir).find(n=>n.startsWith('memory.json.broken-'));
  assert.equal(fs.readFileSync(path.join(s.dir,original),'utf8'),'{broken');
});

test('保存失败后新增、更新记忆和完成提醒均可重试',t=>{
  const s=fixture(t);
  s.addFact('喜欢桂花');
  s.saveMemory=fail;
  assert.throws(()=>s.teachFact('每天早上跑步'),/模拟/);
  assert.throws(()=>s.addFact('喜欢桂花和茉莉花'),/模拟/);
  assert.equal(s.memory.facts[0].content,'喜欢桂花');
  delete s.saveMemory;
  assert.equal(s.teachFact('每天早上跑步').added,true);
  const r=s.addReminder({text:'喝水',dueAt:new Date().toISOString()});
  s.saveReminders=fail;
  assert.throws(()=>s.markReminderDone(r.id),/模拟/);
  assert.ok(!r.done);
  delete s.saveReminders;s.markReminderDone(r.id);
  assert.ok(new MemoryStore(s.dir).reminders.items[0].done);
});

test('跳过损坏的单条记录，保留正常记录和文件原件',t=>{
  const s=fixture(t);
  const data={'promises.json':{items:[null,{text:'喝水',dueAt:'2026-01-01'}]},
    'reminders.json':{items:[null]},'diary.json':{entries:[null]},'memory.json':{facts:[],events:[null]}};
  for(const [file,x] of Object.entries(data))fs.writeFileSync(path.join(s.dir,file),JSON.stringify(x));
  const saved=new MemoryStore(s.dir);
  assert.doesNotThrow(()=>saved.expirePromises());
  assert.equal(saved.promises.items.length,1);
  assert.equal(saved.reminders.items.length+saved.diary.entries.length+saved.memory.events.length,0);
  assert.equal(fs.readdirSync(s.dir).filter(n=>n.includes('.broken-')).length,4);
});

test('导入近期消息前检查月档最终行长度',()=>{
  const pack={app:'ai-child',version:2,files:{'chat-history.json':JSON.stringify({messages:[
    {role:'user',time:'2026-01-01',content:'a'.repeat(16*1024*1024)}
  ]})}};
  assert.match(validatePack(pack).reason,/16 MB/);
});

test('多文件请求与未扫完的子目录都不会误读第一份',async t=>{
  const s=fixture(t),cfg={enabled:true,allowedDirs:[s.dir],autonomousDirs:[s.dir],maxKB:50};
  for(const name of ['笔记.txt','记录.txt'])fs.writeFileSync(path.join(s.dir,name),'样本');
  assert.match((await readMentionedAttachment('读取笔记.txt和记录.txt',cfg,40)).reason,/多份/);
  assert.equal((await readMentionedAttachment('读桌面上的笔记.txt',cfg,40)).content,'样本');
  for(let i=0;i<13;i++)fs.mkdirSync(path.join(s.dir,'dir'+i));
  assert.match((await readMentionedAttachment('读取笔记.txt',cfg,40)).reason,/没能全部检查/);
});

test('明确拒绝访问网址时不进入网址兜底',()=>{
  for(const text of ['不要再去打开这个网址','不要点这个链接','别帮我去访问','别再自动联网']) {
    assert.equal(looksLikeWebAsk(text+' https://example.test'),false);
  }
  assert.ok(looksLikeWebAsk('打开这个网址 https://example.test'));
});

test('小窗口的反思和主动联网保留输出规则',t=>{
  const s=fixture(t);
  s.settings.providers=[{id:'a',contextTokens:1000}];s.settings.active='a';
  s.history.messages=Array.from({length:30},()=>({role:'user',time:new Date().toISOString(),content:'附件《样本.txt》\n'+'长'.repeat(1500)}));
  s.history.messages.push({role:'user',time:new Date().toISOString(),content:'窗台上有只麻雀'});
  s.memory.facts=Array.from({length:8},()=>({content:'私密档案'+'长'.repeat(140)}));
  for(const [fn,field] of [[buildReflectPrompt,'pendingPromises'],[buildWebTopicPrompt,'query']]) {
    const prompt=fn(s);
    assert.ok(estimateTokens(prompt)<850);
    const result=new Brain(s)._trimToContext({contextTokens:1000},[{role:'user',content:prompt}]);
    assert.ok(result[0].content.includes(field));
    if(fn===buildWebTopicPrompt) assert.doesNotMatch(result[0].content,/私密档案|窗台上有只麻雀|长{3}/);
    else assert.match(result[0].content,/窗台上有只麻雀/);
  }
  const facts=Array.from({length:20},(_,i)=>({content:'桂花'+i}));
  assert.deepEqual(recallFacts(facts,'桂花',5),facts.slice(0,5));
});

test('输出上限和无结束标记断流分别处理',async t=>{
  const brain=new Brain(fixture(t));
  for(const body of [JSON.stringify({choices:[{message:{content:'文字'},finish_reason:'length'}]}),
    'data: {"choices":[{"delta":{"content":"文字"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n']){
    const result=await brain._readStream(new Response(body),()=>{},()=>{});
    assert.equal(result.outputLimit,true);
    assert.equal(result.truncated,false);assert.equal(result.reply,'文字');
  }
});

test('本地小屋口语、零钱、家具和现实房屋区分',()=>{
  const room={coins:8,items:[{id:'plant',slot:0}]};
  for(const q of ['小屋里有啥？','能去看看你的房间吗？','绿植放在哪里？'])assert.match(localRoomAnswer(q,room),/绿植在窗边/);
  assert.match(localRoomAnswer('你有多少零钱？',room),/8 零钱/);
  for(const q of ['我家小屋窗户怎么修？','你能看到我的小屋吗？'])assert.equal(isRoomTopic(q),false);
  for(const name of ['绿植','小凳','软沙发'])assert.ok(asksFurniturePrice('你觉得'+name+'多少钱？'));
  assert.equal(localRoomAnswer('你喜欢现在的房间吗？',room),'');
});

test('临时推迟后可恢复，明确取消的旧愿望重启不会再被选中，新愿望仍有效',t=>{
  const s=fixture(t), w=new Workshop(s);
  const now=new Date();
  s.history.messages=[{role:'assistant',content:'我想画一只小鸟',time:new Date(now-1000).toISOString(),archiveId:'bird'}];
  s.saveHistory();w.pin('bird');
  stopDrawingWish(s,'先别画了',w.nextWish(now),now);
  assert.equal(w.nextWish(now),null);
  assert.ok(w.nextWish(new Date(+now+5*3600000)));
  assert.ok(simpleDrawCancellation('以后不要再画这个了'));
  stopDrawingWish(s,'以后不要再画这个了',null,now);
  const reloaded=new MemoryStore(s.dir);
  assert.equal(new Workshop(reloaded).nextWish(now),null);
  assert.ok(!drawingStopped(reloaded,'小鸟',new Date(+now+1).toISOString()));
});

test('画题统一去量词，已完成的鸟不会再次当成未完成',async t=>{
  const s=fixture(t);
  s.settings.proactive=true;s.settings.quiet={enabled:false};
  s.settings.image={enabled:true,autonomous:true};
  s.emotion.lastInteraction=new Date(Date.now()-4*3600000).toISOString();
  s.history.messages=[{role:'assistant',content:'我想画一只小鸟',time:s.emotion.lastInteraction},
    {role:'assistant',content:'完成了',image:'图片/画-1.png',drawingSubject:'一只小鸟',time:new Date().toISOString()}];
  assert.equal(subjectKey(' 一只 小鸟。'),'小鸟');
  let subject;
  const loop=startProactive(s,{hasUsable:()=>true,chat:async()=>({reply:'{}'})},()=>{},()=>{},
    {tryDrawCue:async(_,topic)=>{subject=topic;return null;}});
  t.after(()=>loop.stop());await loop.tickNow();
  assert.equal(subject,'');
});
