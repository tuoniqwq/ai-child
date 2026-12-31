const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore} = require('../core/memory');
const {Brain} = require('../core/brain');
const C = require('../core/comfort'), life = require('../core/life');
const {runBackup} = require('../core/backup');
const {packForExport,applyPack} = require('../core/pack');
const {localDateKey} = require('../core/util');
const {recallArchive} = require('../core/historyview');
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'child-review-050-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=new MemoryStore(dir);
  store.settings.comfort=C.normalize({enabled:true,flags:Object.fromEntries(C.KEYS.map(k=>[k,true]))});
  store.settings.backup={enabled:true,keep:1,mirror:false};
  store.settings.providers=[{id:'test',model:'fake',baseUrl:'http://127.0.0.1:9090'}];
  store.settings.active='test';
  return store;
}
test('轮换与同名覆盖保留非程序备份，正常历史备份仍会清理',t=>{
  const store=fixture(t), root=path.join(store.dir,'备份'), other=path.join(root,'2024-01-01');
  fs.mkdirSync(other,{recursive:true});fs.writeFileSync(path.join(other,'demo.txt'),'Keep');
  const run=date=>runBackup(store,date,()=>{},{overwrite:true});
  assert.equal(run('2024-01-01').ok,false);
  assert.ok(run('2024-01-02').ok && run('2024-01-03').ok);
  assert.equal(fs.readFileSync(path.join(other,'demo.txt'),'utf8'),'Keep');
  assert.ok(!fs.existsSync(path.join(root,'2024-01-02')));
});
test('合并相邻用户消息前移除过去的附件，保留当前附件和磁盘原文',t=>{
  const store=fixture(t),time=new Date().toISOString();
  store.history.messages=['之前\n\n附件《a.txt》（节选）\n旧秘密','现在\n\n附件《b.txt》\n新内容'].map(content=>({role:'user',time,content}));
  const turn=store.buildMessages('系统').at(-1).content;
  assert.doesNotMatch(turn,/旧秘密/);assert.match(turn,/之前[\s\S]*现在[\s\S]*新内容/);
  assert.match(store.history.messages[0].content,/旧秘密/);
});
test('深度记忆找回被近期窗口挤出的原话，跨行搜索归档且不读取附件',async t=>{
  const store=fixture(t), time=new Date().toISOString();
  store.history.messages=Array.from({length:37},(_,i)=>({role:'user',time,content:(i===0?'灯笼':'')+'青'.repeat(500)}));
  store.history.messages.at(-1).content='你记得灯笼吗';
  const window=store._chatWindow('系统');
  assert.ok(window.included.size<37);
  assert.equal((await recallArchive(store,'灯笼',window.included)).length,1);
  store._archive([{role:'user',time,content:'一'.repeat(180)+'\n桂花树\n附件《a.txt》\n绝密蜜蜂'}]);
  const matches=await recallArchive(store,'桂花树',window.included);
  assert.equal(matches.length,1);assert.doesNotMatch(matches[0],/蜜蜂/);
  assert.deepEqual(await recallArchive(store,'蜜蜂',window.included),[]);
});
test('导入前后保留本机当天预算，忽略记忆包内的增强用量',t=>{
  const store=fixture(t);store.saveUsage();
  const pack=packForExport(store);
  store.usage.extras={date:localDateKey(new Date()),used:44000};store.saveUsage();
  assert.ok(applyPack(store,pack).ok);
  assert.equal(C.spent(new MemoryStore(store.dir)),44000);
});
test('取消发生在发出之前，不记用量也不访问网络',async t=>{
  const store=fixture(t), brain=new Brain(store);
  let sent=0, checks=0;
  t.mock.method(global,'fetch',async()=>{sent++;throw Error('禁止发送');});
  await assert.rejects(brain.chat([{role:'user',content:'早'}],null,{canContinue:()=>++checks===1,extra:{key:'thought'}}),/取消/);
  assert.equal(sent,0);assert.equal(C.spent(store),0);
});
test('精细画稿只估算超出普通画稿的部分，未知用量保留预留值',t=>{
  const store=fixture(t), basic={messages:[],max_tokens:480}, body={messages:[],max_tokens:1500};
  const finish=C.prepare(store,{extra:{key:'detail'}},body,basic);
  assert.equal(C.spent(store),1020);
  finish({prompt_tokens:200,completion_tokens:530});assert.equal(C.spent(store),50);
  C.prepare(store,{extra:{key:'detail'}},body,basic)(null);assert.equal(C.spent(store),1070);
});
test('空流重试按新的上下文计量，不反复收取已被裁掉的旧消息',async t=>{
  const store=fixture(t), brain=new Brain(store);
  const basic=[{role:'system',content:'系统'},{role:'user',content:'今天'}];
  const messages=[basic[0],...Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'聊天'.repeat(30)})),basic[1]];
  const spent=[];
  t.mock.method(global,'fetch',async()=>{
    spent.push(C.spent(store));
    const delta=spent.length===1?'':'data: {"choices":[{"delta":{"content":"好呀"}}]}\n\n';
    return new Response(delta+'data: [DONE]\n\n');
  });
  await brain.chatStream(messages,null,()=>{},{extra:{key:'recall',measureWindow:true},basic:{messages:basic}});
  assert.equal(spent.length,2);assert.ok(spent[0]>0 && spent[1]<spent[0]*2);
});
test('总量、未知用量分别累计，不能把总量算作输入或输出',t=>{
  const store=fixture(t),brain=new Brain(store);brain.onUsage=info=>store.addUsage(info);
  brain._emitUsage('test',{}, {total_tokens:77},1,2);brain._emitUsage('test',{},null,1,1);
  const today=store.usageSummary().today;
  assert.equal(today.unclassified,77);assert.equal(today.unknown,1);
  assert.equal(today.prompt+today.completion,0);
});
test('无成长证据的空结果等待新对话，不反复分析相同消息',async t=>{
  const store=fixture(t);
  store.settings.comfort=C.normalize({enabled:true,flags:{growth:true}});
  store.settings.proactive=true;store.settings.quiet={enabled:false};
  const now=new Date();store.emotion.lastInteraction=new Date(+now-3600000).toISOString();
  store.history.messages=[{role:'user',content:'你好'}];
  let count=0;
  const brain={hasUsable:()=>true,chat:async()=>{count++;return {reply:'{"growth":""}'};}};
  await life.reflectLife(store,brain,now);
  await life.reflectLife(store,brain,new Date(+now+31*60000));
  assert.equal(count,1);store.emotion.totalMessages++;
  await life.reflectLife(store,brain,new Date(+now+62*60000));assert.equal(count,2);
});
test('未来活动无效，拒绝润色时删除否定、加入时间或截断原意',async t=>{
  const store=fixture(t);
  assert.ok(!C.fresh({time:new Date(Date.now()+60000).toISOString(),text:'看书'},new Date(),8));
  let calls=0;const brain={chat:async()=>{calls++;return {reply:'明天可以去。'};}};
  for(const reply of ['欢迎随时来聊，你可以不去。','欢迎随时来聊，可以去。']){
    assert.equal((await C.rewrite(store,brain,{reply},()=>true)).reply,reply);
  }
  assert.equal(calls,1);
  brain.chat=async(m,s,opts)=>{opts.reportRequest({outputLimit:true});return {reply:'去'};};
  const original={reply:'欢迎随时来聊，可以去。'};
  assert.equal(await C.rewrite(store,brain,original,()=>true),original);
});
test('承诺过期保存失败可重试，不会在内存里提前过期',t=>{
  const store=fixture(t);store.promises.items=[{text:'约好看花',dueAt:'2020-01-01T00:00:00Z'}];
  store.savePromises=()=>{throw Error('写入失败');};
  assert.throws(()=>store.expirePromises(),/写入失败/);
  assert.equal(store.promises.items[0].expiredAt,undefined);
  delete store.savePromises;assert.ok(store.expirePromises());
  assert.ok(new MemoryStore(store.dir).promises.items[0].expiredAt);
});
