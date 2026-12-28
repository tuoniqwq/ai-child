const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runBackup } = require('../core/backup');
const { packForExport, validatePack } = require('../core/pack');
const { Brain } = require('../core/brain');
const { MemoryStore } = require('../core/memory');
const { reflect } = require('../core/reflect');
const { writeDiary } = require('../core/diary');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new MemoryStore(path.join(root, 'data'));
}
test('备份同长、保留修改时间的修订文件', t => {
  const store = fixture(t);
  const target = path.join(store.dir,'日记','测试.md');
  fs.mkdirSync(path.dirname(target), {recursive:true});
  const when = new Date(2026,1,1,12);
  const backup = () => runBackup(store, '2026-12-09', () => {}, {overwrite:true});
  for (const text of ['记甲','记乙']) {
    fs.writeFileSync(target,text);
    fs.utimesSync(target,when,when);
    const out = backup();
    assert.equal(out.ok,true);
    assert.equal(fs.readFileSync(path.join(out.dest,'日记','测试.md'),'utf8'),text);
  }
});
test('坏的聊天文件和空数据会在导出前报错，正常记忆包可导入', t => {
  const store=fixture(t);
  assert.throws(()=>packForExport(store),/没有数据/);
  fs.writeFileSync(path.join(store.dir,'chat-history.json'),'{');
  assert.throws(()=>packForExport(store),/chat-history/);
  fs.writeFileSync(path.join(store.dir,'chat-history.json'),'{"messages":[]}');
  assert.ok(validatePack(packForExport(store)).ok);
});
test('流式回复保留无换行的尾行，服务商中途报错保留错误信号',async()=>{
  const brain = new Brain({});
  const event = text => 'data: '+JSON.stringify({choices:[{delta:{content:text}}]});
  const first = event('一')+'\n';
  const chunks=[];
  assert.equal((await brain._readStream(new Response(first+event('二')), s=>chunks.push(s))).reply,'一二');
  assert.deepEqual(chunks,['一','二']);
  await assert.rejects(brain._readStream(new Response(first+'data: {"error":{"message":"模拟中断"}}\n')),/模拟中断/);
});
test('对话更新后保留反思进度，下一次重新处理；写日记重复点击只收一次且保留正确时间',async t=>{
  const store=fixture(t);
  const now=new Date(2026,11,9,8,15);
  store.emotion.totalMessages=10;
  await reflect(store,{chat:async()=>{store.emotion.totalMessages++; return {reply:'{}'};}},()=>{});
  assert.equal(store.emotion.reflectedCount,0);
  await reflect(store,{chat:async()=>({reply:'{}'})},()=>{});
  assert.equal(store.emotion.reflectedCount,11);
  const date='2026-12-09';store.history.dailyUsers={date,count:2};
  let calls=0, release;
  const brain={chat:async messages=>{
    calls++;
    assert.match(messages[0].content,/8点15分/);
    await new Promise(r=>{release=r;});
    return {reply:'{"content":"早上看见了鸟"}'};
  }};
  const one=writeDiary(store,brain,now,()=>{},{force:true});
  const two=writeDiary(store,brain,now,()=>{},{force:true});
  store.history.dailyUsers.count++;
  release();
  const result=await Promise.all([one,two]);
  assert.equal(calls,1);assert.equal(store.diary.entries.length,1);
  assert.equal(result[0].entry.messageCount,2);
});
test('过去七天按本地日历取值', t=>{
  const store=fixture(t);
  store.usage.days={'2026-10-01':{calls:8},'2026-12-03':{calls:3},'2026-12-09':{calls:1}};
  assert.equal(store.usageSummary(new Date(2026,11,9,8)).week.calls,4);
});
