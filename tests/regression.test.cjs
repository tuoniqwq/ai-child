const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runBackup } = require('../core/backup');
const { validatePack, applyPack, recoverImport } = require('../core/pack');
const { MemoryStore, similarFacts } = require('../core/memory');
const { Brain } = require('../core/brain');
const { reflect } = require('../core/reflect');
const { todayUserMessages } = require('../core/diary');
const { dueReminders, listItems } = require('../core/reminders');
const { saveImage } = require('../core/image');
const { isPrivateHost, normalizeUrl, ensurePublicHost } = require('../core/web');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-child-repair-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}
const quiet = () => {};
const sample = { app: 'ai-child', files: {
  'memory.json': '{"facts":[],"summary":"新摘要"}', 'profile.json': '{"notes":["新的记录"]}'
} };

test('替换失败时恢复之前的记忆以及尚不存在的文件', t => {
  const dir = fixture(t);
  const store = {dir};
  fs.writeFileSync(path.join(dir,'profile.json'), '{"notes":["原件"]}');
  const rename = fs.renameSync;
  fs.renameSync = (from,to) => {
    if (from.endsWith('profile.json.new')) throw Object.assign(new Error('模拟文件占用'), {code:'EBUSY'});
    rename(from,to);
  };
  try { assert.equal(applyPack(store,sample).ok,false); } finally { fs.renameSync=rename; }
  assert.deepEqual(fs.readdirSync(dir), ['profile.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'profile.json'))).notes[0],'原件');
  assert.equal(applyPack(store,sample).ok,true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'memory.json'))).summary,'新摘要');
});

test('重启后遇到未完成的导入先恢复原件，重复启动结果一致', t => {
  const dir = fixture(t);
  const work = fs.mkdtempSync(path.join(dir,'.import-work-'));
  fs.writeFileSync(path.join(work,'profile.json.old'),'{"notes":["旧"]}');
  fs.writeFileSync(path.join(dir,'profile.json'),'{"notes":["新"]}');
  fs.writeFileSync(path.join(dir,'.ai-child-import-journal.json'), JSON.stringify({folder:path.basename(work),files:[{name:'profile.json',existed:true}]}));
  assert.equal(new MemoryStore(dir).profile.notes[0],'旧');
  recoverImport(dir);
  assert.deepEqual(fs.readdirSync(dir),['profile.json']);
});

test('部分旧格式可以导入，无法读取的条目在写入前被拒绝', () => {
  assert.equal(validatePack({app:'ai-child',files:{'memory.json':'{"facts":[]}'}}).ok,true);
  for (const value of ['null','{"messages":[null]}','{"messages":[{}]}'])
    assert.equal(validatePack({app:'ai-child',files:{'chat-history.json':value}}).ok,false);
  assert.equal(validatePack({app:'ai-child',files:{'unknown.json':'{}'}}).ok,false);
});

test('备份失败保留最后一份完整备份且不给出成功', t => {
  const dir = fixture(t);
  const store={dir,settings:{backup:{mirror:false}}};
  for(const name of ['memory.json','profile.json']) fs.writeFileSync(path.join(dir,name),'旧内容');
  const b=runBackup(store,'2026-12-08',quiet,{overwrite:true});
  assert.equal(b.ok,true);
  fs.writeFileSync(path.join(dir,'memory.json'),'新内容');
  const copy=fs.copyFileSync;
  fs.copyFileSync=(source,...rest)=>{if(source===path.join(dir,'profile.json'))throw Error('模拟文件不可读'); return copy(source,...rest);};
  try {assert.equal(runBackup(store,'2026-12-08',quiet,{overwrite:true}).ok,false);} finally {fs.copyFileSync=copy;}
  assert.equal(fs.readFileSync(path.join(b.dest,'memory.json'),'utf8'),'旧内容');
});

test('85条对话压缩前先归档，重复归档保持原文份数和当天计数',async t=>{
  const store=new MemoryStore(fixture(t));
  for(let i=0;i<85;i++) store.addMessage(i%2?'assistant':'user','原文第 '+i+' 句');
  const old=store.history.messages.slice(0,25);
  let calls=0;
  const brain={chat:async()=>({reply:++calls===1?'{"mood":"平静"}':'短摘要'})};
  await reflect(store,brain,quiet);
  assert.equal(calls,2);
  assert.equal(store.history.messages.length,60);
  assert.equal(todayUserMessages(store),43);
  store._archive(old);
  const dir=path.join(store.dir,'归档');
  const raw=fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0]),'utf8');
  assert.equal((raw.match(/原文第 /g)||[]).length,25);
  const again=new MemoryStore(store.dir);
  assert.equal(todayUserMessages(again),43);
  assert.ok(!JSON.stringify(again.buildMessages('系统')).includes('原文第 0 句'));
});

test('归档失败继续保留原文',async t=>{
  const store=new MemoryStore(fixture(t));
  store.history.messages=Array.from({length:81},(_,i)=>({role:'user',content:'记录'+i,time:new Date().toISOString()}));
  store._archive=()=>{throw Error('模拟磁盘写满');};
  let calls=0;
  await reflect(store,{chat:async()=>({reply:++calls===1?'{}':'摘要'})},quiet);
  assert.equal(store.history.messages.length,81);
  assert.equal(store.memory.summary,'');
});

test('已通知的待办不会重复提醒，也不会自动完成', t=>{
  const store=new MemoryStore(fixture(t));
  const r=store.addReminder({text:'喝水',dueAt:new Date(0).toISOString()});
  assert.equal(dueReminders(store).length,1);
  r.deliveredAt=new Date().toISOString();store.saveReminders();
  const again=new MemoryStore(store.dir);
  assert.equal(dueReminders(again).length,0);
  assert.equal(listItems(again)[0].done,false);
  again.markReminderDone(r.id);
  assert.equal(listItems(again)[0].done,true);
});

test('整段 JSON、正常流式、结束标志及服务商回退', async()=>{
  const brain=new Brain({});
  const chunks=[];
  const data={choices:[{message:{content:'完整回答'}}],usage:{completion_tokens:3}};
  const result=await brain._readStream(new Response(JSON.stringify(data)),s=>chunks.push(s));
  assert.deepEqual(chunks,['完整回答']);
  assert.deepEqual(result,{reply:'完整回答',usage:data.usage,truncated:false});
  let cancelled=false;
  const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n'));},cancel(){cancelled=true;}});
  assert.equal((await brain._readStream(new Response(stream),quiet)).reply,'完整回答');
  assert.equal(cancelled,true);
  brain._candidateOrder=()=>['a','b'];brain.isUsable=()=>true;brain._label=id=>id;
  brain._request=async id=>{if(id==='a')throw Error('离线');return '回复';};
  assert.deepEqual(await brain.chat([]),{reply:'回复',provider:'b'});
  let attempts=0;
  brain._request=async (id,m,s,stream,push)=>{attempts++;push('半句');throw Error('断开');};
  await assert.rejects(brain.chatStream([],null,quiet));assert.equal(attempts,1);
});

test('同时存两张同名图会保留两份',async t=>{
  const dir=fixture(t), now=new Date();
  const results=await Promise.all([1,2].map(v=>saveImage(dir,Buffer.from([v]),'.png',now)));
  assert.notEqual(results[0].abs,results[1].abs);
  assert.deepEqual(results.map(r=>fs.readFileSync(r.abs)[0]),[1,2]);
});

test('地址检查与记忆去重保持预期语义',()=>{
  assert.equal(typeof ensurePublicHost,'function');
  assert.equal(normalizeUrl('https://example.org/').ok,true);
  assert.equal(isPrivateHost('127.0.0.1'),true);
  assert.equal(similarFacts('喜欢养猫','喜欢养猫咪'),true);
});

test('聊天保存与同步裁剪交错，以较新的磁盘版本为准', async t => {
  const store = new MemoryStore(fixture(t));
  const write = fs.promises.writeFile;
  let resume;
  const held = new Promise(resolve => { resume = resolve; });
  fs.promises.writeFile = async (...args) => { await held; return write.apply(fs.promises, args); };
  let first;
  try {
    first = store.addChatMessage('user','第一句');
    store.addMessage('assistant','第二句');
    resume();
    await first;
  } finally { resume(); fs.promises.writeFile = write; }
  assert.deepEqual(new MemoryStore(store.dir).history.messages.map(m => m.content),['第一句','第二句']);
});
test('异步聊天写盘失败后历史、每日计数和总数同步撤回', async t => {
  const store = new MemoryStore(fixture(t));
  const write = fs.promises.writeFile;
  fs.promises.writeFile = async () => { throw Error('模拟磁盘空间不足'); };
  try { await assert.rejects(store.addChatMessage('user','不应留下')); }
  finally { fs.promises.writeFile = write; }
  assert.equal(store.history.messages.length,0);
  assert.equal(store.emotion.totalMessages,0);
  assert.equal(todayUserMessages(store),0);
});
test('同日镜像包含最新内容，镜像路径中的无关日期目录保持原样', t=>{
  const root=fixture(t), dir=path.join(root,'data'), mirror=path.join(root,'mirror');
  fs.mkdirSync(dir);fs.mkdirSync(path.join(mirror,'2024-01-01'),{recursive:true});
  const store={dir,settings:{backup:{mirror:true,extraDir:mirror,keep:1}}};
  fs.writeFileSync(path.join(dir,'profile.json'),'旧');
  assert.ok(runBackup(store,'2026-12-08',quiet,{overwrite:true}).mirrored);
  fs.writeFileSync(path.join(dir,'profile.json'),'新');
  assert.ok(runBackup(store,'2026-12-08',quiet,{overwrite:true}).mirrored);
  assert.equal(fs.readFileSync(path.join(mirror,'2026-12-08','profile.json'),'utf8'),'新');
  assert.ok(fs.existsSync(path.join(mirror,'2024-01-01')));
});
