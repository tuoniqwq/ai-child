const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore, similarFacts} = require('../core/memory');
const {Brain} = require('../core/brain');
const {reflect} = require('../core/reflect');
const {writeDiary} = require('../core/diary');
const {origin} = require('../core/file-context');
const {localOnlyRequest} = require('../core/fileaccess');
const {stopDrawingWish} = require('../core/proactive');
const {Workshop} = require('../core/workshop');
const {applyPack,validatePack} = require('../core/pack');
const {archivedArtworks,readHistoryPage,listHistoryMonths,localMonth} = require('../core/historyview');
const {artworkIndex} = require('../core/artwork-index');
const prompts = require('../core/prompt');
const quiet = () => {};

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'child-053-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const s=new MemoryStore(dir);
  s.settings.providers=['first','second'].map(id=>({id,model:'fake',baseUrl:'http://127.0.0.1:9090/'+id}));
  s.settings.active='first';
  return s;
}
const pack = (name,data) => ({app:'ai-child',version:1,files:{[name]:JSON.stringify(data)}});

test('本地限制容忍标点、空格与零宽字符，不干扰正常文件分析',()=>{
  for (const text of ['只能在本地看','仅供本地查看','不可以上传','这份文件不可以发给模型','禁止将这份文件，上传到网上']) {
    for (const sep of ['','　','\u200b','\n']) assert.ok(localOnlyRequest([...text].join(sep)),text);
  }
  for (const text of ['请分析本地报告','把附件发给模型','直接上传','可以在本地查看吗']) assert.equal(localOnlyRequest(text),false,text);
});

test('附件回复重启后仍只给原接收方，备用服务、换址和后台任务看不到摘录',async t=>{
  const s=fixture(t), p=s.settings.providers[0];
  const text='读一下';
  s.addMessage('user',text+'\n\n附件《模拟.txt》\n原文代号',{textLength:text.length});
  s.addMessage('assistant','我想画一只摘录代号。',{fileOrigin:origin(JSON.stringify([p.id,p.baseUrl]))});
  s.addMessage('user','刚才说到哪了');
  s.emotion.recentProactive=[{cue:'file:测试',message:'摘录代号'}];s.saveEmotion();
  const reloaded=new MemoryStore(s.dir);
  reloaded.settings=s.settings;
  const brain=new Brain(reloaded), sent=[];
  t.mock.method(global,'fetch',async(_url,opts)=>{
    sent.push(opts.body);
    if (sent.length===1) return new Response('不可用',{status:503});
    return new Response(JSON.stringify({choices:[{message:{content:'收到'},finish_reason:'stop'}]}));
  });
  const window=reloaded.buildMessages('测试');
  assert.doesNotMatch(JSON.stringify(window),/原文代号|摘录代号/);
  assert.equal((await brain.chat(window)).provider,'second');
  assert.match(sent[0],/摘录代号/);
  assert.doesNotMatch(sent[0],/原文代号/);
  assert.doesNotMatch(sent[1],/原文代号|摘录代号/);
  p.baseUrl+='/other';
  await brain.chat(window);
  assert.doesNotMatch(sent.at(-1),/摘录代号/);
  for (const build of [prompts.buildReflectPrompt,prompts.buildDiaryPrompt,prompts.buildProactivePrompt,prompts.buildWebTopicPrompt]) {
    assert.doesNotMatch(build(reloaded),/原文代号|摘录代号/);
  }
  assert.equal(new Workshop(reloaded).getWishes().suggestions.length,0);
  delete reloaded.history.messages[1].fileOrigin;
  await brain.chat(reloaded.buildMessages('兼容旧版'));
  assert.doesNotMatch(sent.at(-1),/原文代号|摘录代号/);
  assert.match(reloaded.history.messages[1].content,/摘录代号/);
});

test('明确中止的 JSON、流式及兼容响应都不能算成功或交给下一家',async t=>{
  const s=fixture(t), b=new Brain(s);
  const messages=[{role:'user',content:'测试'}];
  let raw, calls=0;
  t.mock.method(global,'fetch',async()=>{calls++;return new Response(raw);});
  for (const reason of ['content_filter','cancelled','tool_calls']) {
    const json=JSON.stringify({choices:[{message:{content:'半句'},finish_reason:reason}]});
    raw=json;
    await assert.rejects(b.chat(messages),/未完整/);
    await assert.rejects(b.chatStream(messages,null,quiet),/未完整/);
    raw='data: '+json+'\n\ndata: [DONE]\n\n';
    await assert.rejects(b.chatStream(messages,null,quiet),/未完整/);
  }
  assert.equal(calls,9);
  raw=JSON.stringify({choices:[{message:{content:'完整'},finish_reason:'end_turn'}]});
  assert.equal((await b.chat(messages)).reply,'完整');
});

test('反思即使截断处恰巧是完整 JSON，也不更新进度或记忆',async t=>{
  const s=fixture(t);
  s.emotion.totalMessages=20;
  await reflect(s,{chat:async(_m,_s,opts)=>{
    opts.reportRequest({outputLimit:true});
    return {reply:'{"facts":["不完整的反思"]}'};
  }},quiet);
  assert.equal(s.emotion.reflectedCount,0);
  assert.equal(s.memory.facts.length,0);
});

test('改名只换系统姓名，改口、搬家和否定对象不能被模糊去重',t=>{
  const s=fixture(t), story='小时候外婆给我取名叫「小山」，这是家里的故事';
  s.setName('小雨');s.addFact(story,4);
  const longer='用户给我取名叫「小雨」，这是我的名字，也是姐姐最爱的天气';
  s.addFact(longer,4);
  s.setName('小云');s.setName('小星');
  const facts=new MemoryStore(s.dir).memory.facts.map(f=>f.content);
  assert.ok(facts.includes(story) && facts.includes(longer));
  assert.deepEqual(facts.filter(f=>f.endsWith('这是我的名字')),['用户给我取名叫「小星」，这是我的名字']);
  for (const [a,b] of [['我家住在北京市海淀区','我家住在北京市朝阳区'],['我不喜欢猫但喜欢狗','我喜欢猫但不喜欢狗'],
    ['我最喜欢蓝色的衣服','我最喜欢红色的衣服'],['我喜欢喝冰美式咖啡','我喜欢喝热美式咖啡']]) assert.equal(similarFacts(a,b),false);
  assert.equal(similarFacts('我喜欢养猫','我喜欢养猫咪'),true);
});

test('教学写盘失败时连同事件回滚，旧计数不会让反思一直停摆',t=>{
  const s=fixture(t);
  s.emotion.totalMessages=12;s.emotion.reflectedCount=6000;s.saveEmotion();
  const before=JSON.stringify(s.memory);
  t.mock.method(s,'saveEmotion',()=>{throw Error('模拟写入失败');});
  assert.throws(()=>s.teachFact('我喜欢红色的小花'),/模拟写入失败/);
  const after=new MemoryStore(s.dir);
  assert.equal(after.emotion.reflectedCount,12);
  assert.equal(JSON.stringify(after.memory),before);
  assert.equal(JSON.stringify(s.memory),before);
});

test('长消息节选保留开头和末尾的更正，任意截点都不会留下半个表情',()=>{
  const content='周五出发'+'🐦'.repeat(4400)+'改在周六';
  for (let room=40;room<220;room++) {
    const [row]=prompts.fitBackgroundHistory([{role:'user',content}],room);
    assert.match(row.content,/^周五出发.*中间省略.*改在周六$/);
    assert.ok(row.content.isWellFormed());
  }
});

test('按名字停掉待画任务，保留别的画和后来重新提出的愿望',t=>{
  for (const text of ['别画那只小鸟了','取消画小鸟的任务','别画那张小鸟了','别画那一只小鸟啦']) {
    const s=fixture(t),w=new Workshop(s);
    s.addMessage('assistant','我想画那只小鸟。');
    s.addMessage('assistant','我想画一朵小花。');
    const now=new Date();
    assert.equal(stopDrawingWish(s,text,null,now,w),true,text);
    assert.deepEqual(w.getWishes().suggestions.map(x=>x.subject),['小花']);
    assert.equal(stopDrawingWish(s,'别画月亮了',null,now,w),false);
    s.history.messages.push({role:'assistant',content:'我想画小鸟。',time:new Date(+now+1).toISOString()});
    assert.ok(w.getWishes().suggestions.some(x=>x.subject==='小鸟'));
  }
});

test('导入前检查年表、日记、提醒与承诺日期，提醒编号必须唯一',()=>{
  const bad='2026-02-29',r={id:'a',text:'看花',dueAt:'2028-02-29T11:00:00+08:00'};
  assert.ok(validatePack(pack('reminders.json',{items:[r]})).ok);
  for (const [name,data] of [
    ['memory.json',{facts:[],events:[{date:bad,text:'不成立'}]}],
    ['diary.json',{entries:[{date:bad,content:'不成立'}]}],
    ...['promises.json','reminders.json'].map(n=>[n,{items:[{...r,dueAt:bad+'T12:00:00Z'}]}]),
    ['reminders.json',{items:[r,r]}],['reminders.json',{items:[{...r,id:'  '}]}]
  ]) assert.equal(validatePack(pack(name,data)).ok,false,name);
});

test('相同秒内的重复原话按次数匹配，首次和再次导入都保留多出来的消息',async t=>{
  const time='2026-01-12T09:20:11.000Z',row={time,role:'user',content:'在吗'};
  let seed=53;
  const next=()=> (seed=seed*16807%2147483647)%5+1;
  for(let i=0;i<12;i++) {
    const s=fixture(t), n=next(),m=next();
    const rows=(count,modern)=>Array.from({length:count},(_,j)=>modern ? {...row,archiveId:'msg'+j} : {...row});
    s.history.messages=rows(n,i%3===0);
    s.saveHistory();
    const incoming=pack('chat-history.json',{messages:rows(m,i%3===1)});
    let current=s;
    for(let j=0;j<2;j++) {
      assert.ok(applyPack(current,incoming).ok);
      current=new MemoryStore(s.dir);
      const result=await readHistoryPage(current,localMonth(time));
      assert.equal(result.messages.length,Math.max(n,m),[i,n,m,j].join('/'));
    }
  }
});

test('相同原话有不同编号时不合并，同编号内容已改时保留两个版本',async t=>{
  const s=fixture(t), a=s.addMessage('user','在吗'), b=s.addMessage('user','你好');
  const incoming=[{...a,archiveId:'remote'},{...b,content:'更正后的话'}];
  assert.ok(applyPack(s,pack('chat-history.json',{messages:incoming})).ok);
  const page=await readHistoryPage(new MemoryStore(s.dir),localMonth(a.time));
  assert.deepEqual(page.messages.map(m=>m.content).sort(),['在吗','在吗','你好','更正后的话'].sort());
});

test('并发打开同一月档只解析一次，月档更新会刷新画作列表',async t=>{
  const s=fixture(t), time=new Date().toISOString();
  const row={role:'assistant',time,content:'一幅画',image:'图片/画-01.png'};
  s._archive([row]);
  let opened=0;
  const open=fs.promises.open;
  t.mock.method(fs.promises,'open',async(...args)=>{
    if (String(args[0]).endsWith('.md')) {opened++;await new Promise(resolve=>setImmediate(resolve));}
    return open(...args);
  });
  const [,list]=await Promise.all([listHistoryMonths(s),archivedArtworks(s),listHistoryMonths(s)]);
  assert.equal(opened,1);
  assert.equal(list.length,1);
  assert.deepEqual(await archivedArtworks(s),list);
  s._archive([{...row,image:'图片/画-02.png'}]);
  assert.equal((await archivedArtworks(s)).length,2);
  assert.equal(opened,2);
});

test('并发手写日记给出忙碌提示，正文类型错误时不落盘并可重试',async t=>{
  const s=fixture(t),now=new Date();
  let done,calls=0;
  const first=writeDiary(s,{chat:()=>new Promise(resolve=>{calls++;done=resolve;})},now,quiet,{force:true});
  const busy=await writeDiary(s,{},now,quiet,{force:true});
  assert.equal(busy.ok,false);assert.match(busy.reason,/正在写/);
  done({reply:'{"content":{"错误":1}}'});
  await assert.rejects(first,/正文格式/);
  assert.equal(calls,1);assert.equal(s.diary.entries.length,0);
  const retry=await writeDiary(s,{chat:async()=>({reply:'{"content":"今晚看了月亮","title":42}'})},now,quiet,{force:true});
  assert.ok(retry.ok);
  assert.equal(s.diary.entries[0].content,'今晚看了月亮');
});

test('同一张图另存共创后同时保留两种身份，命中缓存后仍复核实际文件',async t=>{
  const s=fixture(t),dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const original='图片/画-1.png',image='图片/共创-20261217-133000.png',bytes=Buffer.from('same');
  s.history.messages.push({role:'assistant',image:original});
  for(const name of [original,image]) fs.writeFileSync(path.join(s.dir,name),bytes);
  for(let i=0;i<2;i++){
    const idx=artworkIndex(s,()=>[{image,original}]);
    const hit=await idx.match(bytes);
    assert.ok(hit.shared && hit.sameOriginal);
    idx.flush();
  }
  fs.writeFileSync(path.join(s.dir,original),'different');
  const index=artworkIndex(s,()=>[{image,original}]);
  assert.equal((await index.match(bytes)).sameOriginal,false);
  index.flush();
});

test('监听可用时连续找陌生图片，不会每次重新检查全部原画',async t=>{
  const s=fixture(t),dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const idx=artworkIndex(s);
  for(let i=0;i<80;i++){
    const image='图片/画-'+i+'.png';
    s.history.messages.push({role:'assistant',image});
    fs.writeFileSync(path.join(s.dir,image),String(i).padStart(4,'0'));
  }
  assert.equal(await idx.match(Buffer.from('aaaa')),null);
  const stat=fs.promises.stat;
  let checks=0;
  t.mock.method(fs.promises,'stat',async(...args)=>{checks++;return stat(...args);});
  assert.equal(await idx.match(Buffer.from('bbbb')),null);
  assert.ok(checks<5,'检查次数 '+checks);
  idx.flush();
});

test('图片被替换时丢弃旧的未命中结果，监听不可用时仍能识别',async t=>{
  const s=fixture(t),dir=path.join(s.dir,'图片'),image='图片/画-2.png';
  fs.mkdirSync(dir,{recursive:true});
  s.history.messages.push({role:'assistant',image});
  const file=path.join(s.dir,image);
  fs.writeFileSync(file,'before');
  const idx=artworkIndex(s);
  await idx.index(image);
  fs.writeFileSync(file,'after');
  const after=Buffer.from('after');
  let hit;
  for(let i=0;i<20 && !hit;i++) {
    await new Promise(resolve=>setTimeout(resolve,10));
    hit=await idx.match(after);
  }
  assert.equal(hit?.image,image);
  idx.flush();
  t.mock.method(fs,'watch',()=>{throw Error('模拟不支持目录监听');});
  const fallback=artworkIndex(s);
  await fallback.index(image);
  fs.writeFileSync(file,'changed again');
  assert.equal((await fallback.match(Buffer.from('changed again')))?.image,image);
  fallback.flush();
});
