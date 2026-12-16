const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {Brain}=require('../core/brain');
const C=require('../core/comfort'),L=require('../core/life');
const {recallArchive}=require('../core/historyview');
const {localDateKey}=require('../core/util');
const {buildProactivePrompt,buildWebTopicPrompt}=require('../core/prompt');
const {decodePixelPlan,renderBitmap,pixelPrompt}=require('../core/pixelart');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'child-review-049-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const s=new MemoryStore(root);
  s.settings.comfort=C.normalize({enabled:true,flags:Object.fromEntries(C.KEYS.map(k=>[k,true]))});
  s.settings.quiet={enabled:false};s.settings.proactive=true;
  s.emotion.totalMessages=15;
  s.emotion.lastInteraction=new Date(Date.now()-7200000).toISOString();
  s.history.messages=[{role:'user',content:'山里的燕子真漂亮。\n附件《私密.txt》\n不要外传的原文',time:s.emotion.lastInteraction}];
  return s;
}

test('总开关、十二个独立开关、模式、保存和重启',t=>{
  const s=fixture(t);
  assert.equal(C.KEYS.length,12);
  assert.equal(C.normalize().enabled,false);
  for(const key of C.KEYS) {
    s.settings.comfort.flags[key]=false;
    assert.ok(!C.canUse(s,key));assert.ok(C.KEYS.filter(k=>C.canUse(s,k)).length===11);
    s.settings.comfort.flags[key]=true;
  }
  s.settings.comfort.enabled=false;
  assert.ok(C.KEYS.every(k=>!C.enabled(s,k)));
  s.saveSettings();assert.deepEqual(new MemoryStore(s.dir).settings.comfort,s.settings.comfort);
  assert.equal(C.normalize({mode:'free'}).budget,150000);
  assert.equal(C.normalize({mode:'save'}).budget,10000);
  assert.equal(C.normalize({mode:'invalid'}).mode,'comfort');
});
test('并发预算预留，实际结算只算一次，未返回用量保留预留值，跨日重置',t=>{
  const s=fixture(t);
  s.settings.comfort.budget=1000;
  const opts={extra:{key:'thought'}},body={messages:[],max_tokens:700};
  const settle=C.prepare(s,opts,body);
  assert.throws(()=>C.prepare(s,opts,body),{extraUnavailable:true});
  assert.equal(C.spent(new MemoryStore(s.dir)),700);
  settle({prompt_tokens:110,completion_tokens:50});settle({total_tokens:10});
  assert.equal(C.spent(s),160);
  C.prepare(s,opts,body)(null);
  assert.equal(C.spent(s),860);
  s.usage.extras.date='2020-01-01';assert.equal(C.spent(s),0);
  s.saveUsage=()=>{throw Error('磁盘繁忙');};
  assert.throws(()=>C.prepare(s,opts,body),{extraUnavailable:true});assert.equal(C.spent(s),0);
});
test('预算不够时只发送普通上下文，附加请求不发送',async t=>{
  const s=fixture(t);
  s.settings.comfort.budget=1;
  s.settings.providers=[{id:'test',baseUrl:'http://127.0.0.1:9090',model:'fake'}];s.settings.active='test';
  const b=new Brain(s),sent=[];
  t.mock.method(global,'fetch',async (url,opts)=>{
    sent.push(JSON.parse(opts.body).messages[0].content);
    return new Response(JSON.stringify({choices:[{message:{content:'收到'}}]}));
  });
  const expanded=[{role:'user',content:'额外的回忆'}];
  await b.chat(expanded,null,{extra:{key:'recall',tokens:20},basic:{messages:[{role:'user',content:'普通问题'}]}});
  await assert.rejects(b.chat(expanded,null,{extra:{key:'thought'}}),{extraUnavailable:true});
  assert.deepEqual(sent,['普通问题']);
});
test('旧聊天只摘相关用户首行，不召回附件正文和助手猜测',async t=>{
  const s=fixture(t),time=new Date('2026-09-01T09:00:00').toISOString();
  s._archive([{role:'user',time,archiveId:'u1',content:'我在桂林见过燕子。\n附件《照片.txt》\n私人内容'},
    {role:'assistant',time,archiveId:'a1',content:'燕子猜测'}]);
  const matches=await recallArchive(s,'你还记得桂林的燕子吗');
  assert.equal(matches.length,1);assert.match(matches[0],/桂林/);assert.doesNotMatch(matches[0],/私人内容|猜测/);
  assert.deepEqual(await recallArchive(s,'考拉'),[]);
});
test('独处请求合并，关闭的字段不写，夜间只记一次梦，情绪逐渐淡去',async t=>{
  const s=fixture(t),now=new Date('2026-12-15T22:30:00');
  s.emotion.lastInteraction=new Date(now-3600000).toISOString();
  const replies={thought:'想画新叶',interest:'水彩',dream:'我梦见一片叶子',mood:'很开心',growth:'逐渐喜欢画近处的小东西'};
  let calls=0;
  const brain={hasUsable:()=>true,chat:async m=>{
    calls++;
    assert.doesNotMatch(m[0].content,/不要外传的原文/);
    return {reply:JSON.stringify(replies)};
  }};
  s.settings.comfort.flags.interest=false;
  await L.reflectLife(s,brain,now);
  assert.equal(calls,1);
  const state=new MemoryStore(s.dir).emotion.life;
  assert.equal(state.interest,undefined);assert.equal(state.dream.night,'2026-12-15');
  assert.equal(state.changes[0].text,replies.growth);
  await L.reflectLife(s,brain,new Date(+now+900000));assert.equal(calls,1);
  assert.ok(!L.dueJobs(s,new Date('2026-12-16T07:00:00')).includes('dream'));
  assert.ok(L.dueJobs(s,new Date('2026-12-16T22:00:00')).includes('dream'));
  assert.match(C.lines(s,new Date(+now+13*3600000)).join(''),/已经淡了/);
  assert.doesNotMatch(C.lines(s,new Date(+now+49*3600000)).join(''),/很开心/);
  assert.match(buildProactivePrompt(s,now,[]),/梦境/);
});
test('主动联系关闭、勿扰时段、对话中途插入与设置变更不落入新的生活记录',async t=>{
  const s=fixture(t);let n=0;
  const b={hasUsable:()=>true,chat:async()=>{n++;s.settings.comfort.flags.thought=false;return {reply:'{"thought":"不应保存"}'};}};
  s.settings.proactive=false;await L.reflectLife(s,b);s.settings.proactive=true;
  const h=new Date().getHours();
  s.settings.quiet={enabled:true,from:h,to:(h+1)%24};await L.reflectLife(s,b);
  s.settings.quiet.enabled=false;await L.reflectLife(s,b,new Date(),()=>false);
  assert.equal(n,0);await L.reflectLife(s,b);
  assert.equal(n,1);assert.equal(s.emotion.life?.thought,undefined);
});
test('兴趣选题和收藏遵守授权、去重并持久化',t=>{
  const s=fixture(t),now=new Date();
  s.emotion.life={interest:{text:'迁徙的鸟',time:now.toISOString()}};
  assert.match(buildWebTopicPrompt(s,now),/迁徙的鸟/);
  const cue={text:'燕子',lines:['在暖和的地方过冬']};
  s.settings.web={enabled:true,autonomous:false};L.collect(s,cue,now);assert.ok(!s.emotion.life.collection);
  s.settings.web.autonomous=true;L.collect(s,cue,now);L.collect(s,cue,now);
  assert.equal(new MemoryStore(s.dir).emotion.life.collection.length,1);
  s.settings.comfort.flags.interest=false;
  assert.doesNotMatch(buildWebTopicPrompt(s,now),/迁徙的鸟/);
  assert.doesNotMatch(C.lines(s,now).join(''),/过冬/);
});
test('房间只使用真实拥有的家具，换位后刷新，记录不花虚拟零钱',t=>{
  const s=fixture(t),now=new Date(),room={items:[],coins:12};
  L.roomActivity(s,room,now);
  room.items=[{id:'plant',slot:4}];
  assert.equal(L.roomActivity(s,room,new Date(+now+31*60000)).slot,4);
  room.items[0].slot=2;
  assert.notEqual(L.roomActivity(s,room,new Date(+now+32*60000)).slot,4);
  assert.equal(room.coins,12);s.settings.comfort.flags.room=false;
  assert.equal(L.roomActivity(s,room),null);
});
test('只润色套话，保留正常回复、数字和失败前的原文',async t=>{
  const s=fixture(t);let count=0;
  const b={chat:async()=>{count++;return {reply:'开花啦。'};}};
  const run=reply=>C.rewrite(s,b,{reply,provider:'a'},()=>true);
  for(const text of ['今天真好。','很高兴为你服务，3 点见。','很高兴为你设置提醒。']) assert.equal((await run(text)).reply,text);
  assert.equal(count,0);assert.equal((await run('很高兴为你服务，花开啦。')).reply,'开花啦。');
  b.chat=async()=>{throw Error('离线');};assert.equal((await run('很高兴为你服务')).reply,'很高兴为你服务');
});
test('精细画稿能保留第 50 笔，紧凑重试仍有小画稿',()=>{
  const ops=Array.from({length:50},(_,i)=>'R 00FF00 '+i+' 1 '+i+' 1');
  const plan=decodePixelPlan(JSON.stringify({ops}).slice(0,-2));
  assert.equal(renderBitmap(plan).readUInt32LE((256+49)*4),0xff00ff00);
  assert.match(pixelPrompt('树','平静',false,512,50),/20至50笔/);
  assert.match(pixelPrompt('树','平静',true,512,50),/4至6笔/);
});
