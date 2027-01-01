'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Brain}=require('../core/brain');
const {fixture,clock,iso}=require('./scenario.cjs');
const row=(role,content)=>({role,content,time:iso(-1)});

test('要求照抄或复述例句时不执行其中的提醒、读取或画图，真正的提醒仍正常',()=>{
  const {discussingWords,turnNotes}=require('../core/dialogue');
  for(const clean of ['请原样复述：十分钟后提醒我喝水','请逐字照抄「明天提醒我吃饭」','一字不改地重复一遍：画一只鸟','请只回复：读文件《作业》']){
    assert.ok(discussingWords(clean),clean);
    assert.match(turnNotes({clean,discussion:true},[]).join(''),/原样/);
  }
  assert.equal(discussingWords('明天提醒我原样复述这段话'),false);
  assert.equal(discussingWords('只回复我一个问题，明天是不是周末'),false);
});

test('短答也能表达选择，不能丢掉回答再把两个问题拼在一起',t=>{
  const {s}=fixture(t);
  for(const answer of ['不去','行','红色','嗯','好呀','🦆']){
    s.history.messages=[row('user','想不想去'),row('assistant',answer),row('user','为什么呀')];
    const rows=s._chatWindow('测试',clock).messages.slice(1);
    assert.deepEqual(rows.map(m=>m.content),['想不想去',answer,'为什么呀']);
  }
});

test('安静邀请后即使简短回应，也不会把上一句要求拼到下一轮',t=>{
  const {s}=fixture(t);
  s.history.messages=[row('user','不用回我啦'),row('assistant','嗯'),row('user','想吃什么')];
  assert.equal(s._chatWindow('',clock).messages.at(-1).content,'想吃什么');
  assert.equal(s.history.messages.length,3);
});

test('跳过只留本机或时间在未来的气泡后，上一轮安静请求不混入新问题',t=>{
  const {s}=fixture(t);
  for(const skipped of [{localOnly:true},{time:iso(1)}]){
    s.history.messages=[row('user','不用回我啦'),{...row('assistant','嗯'),...skipped},row('user','今天聊什么？')];
    assert.deepEqual(s._chatWindow('',clock).messages.slice(1),[{role:'user',content:'今天聊什么？'}]);
    assert.equal(s.history.messages.length,3);
  }
});

test('准备对话期间送达的提醒不挤掉本轮提问，也不改变原记录顺序',t=>{
  const {s}=fixture(t);
  const input=row('user','云为什么会散开'),notice=row('assistant','该去喝水啦');
  s.history.messages=[row('assistant','抬头看。'),input,notice];
  assert.equal(s._chatWindow('测试',clock,input).messages.at(-1).content,input.content);
  assert.equal(s.history.messages.at(-1),notice);
  s.history.messages.splice(1,1);
  assert.throws(()=>s._chatWindow('测试',clock,input),/本轮提问已离开/);
});

const event=choice=>'data: '+JSON.stringify({choices:[choice]})+'\n\n';
test('收到结束信号后，底层连接迟迟不关闭也能交付完整回复',async()=>{
  const cleanup=Promise.withResolvers();
  const resp=new Response(new ReadableStream({
    start(c){c.enqueue(new TextEncoder().encode(event({delta:{content:'说完啦。'}})+'data: [DONE]\n'));},
    cancel(){return cleanup.promise;}
  }));
  const job=new Brain({})._readStream(resp);
  try {
    const result=await Promise.race([job,new Promise(resolve=>setImmediate(()=>resolve(null)))]);
    assert.equal(result?.reply,'说完啦。');
  } finally {cleanup.resolve();await job;}
});

test('已收到响应头但正文卡住时，取消能结束流式和普通请求，不自动补发',async t=>{
  const {s}=fixture(t),brain=new Brain(s);
  let calls=0;
  for(const method of ['chatStream','chat']){
    const ctrl=new AbortController(),ready=Promise.withResolvers();
    let controller;
    const mock=t.mock.method(global,'fetch',async()=>{
      calls++;
      return new Response(new ReadableStream({start(c){controller=c;},pull(){ready.resolve();}}));
    });
    const opts={task:'chat',signal:ctrl.signal},args=[[{role:'user',content:'你好'}],null];
    const job=(method==='chat'?brain.chat(...args,opts):brain.chatStream(...args,null,opts)).then(()=>false,()=>true);
    try {
      await ready.promise;
      await new Promise(resolve=>setImmediate(resolve));
      ctrl.abort();
      assert.equal(await Promise.race([job,new Promise(resolve=>setImmediate(()=>resolve(false)))]),true);
    } finally {
      mock.mock.restore();
      if(controller.desiredSize!==0) controller.close();
      await job;
    }
  }
  assert.equal(calls,2);
});
test('输出到上限时，未闭合的表情头不能变成聊天正文',async t=>{
  const {s}=fixture(t);
  const brain=new Brain(s),chunks=[];
  let calls=0;
  t.mock.method(global,'fetch',async()=>{
    calls++;
    return new Response(event({delta:{content:'[face:hap'},finish_reason:'length'}));
  });
  await assert.rejects(brain.chatStream([{role:'user',content:'小船呢'}],null,
    part=>chunks.push(part),{task:'chat',inlineExpression:true}),/表情|正文/);
  assert.deepEqual(chunks,[]);
  assert.equal(calls,1);
});
test('流式服务商结尾再发完整 message 时只补缺少的字，保留正文里的重复',async()=>{
  const brain=new Brain({});
  for(const ending of ['哈哈哈','哈哈哈，行呀。']){
    const chunks=[];
    const raw=event({delta:{content:'哈'}})+event({delta:{content:'哈哈'}})+
      event({message:{content:ending},finish_reason:'stop'})+'data: [DONE]\n';
    const result=await brain._readStream(new Response(raw),part=>chunks.push(part));
    assert.equal(result.reply,ending);
    assert.equal(chunks.join(''),ending);
  }
});

test('流式回复中不同候选不混入第一条回答，其他候选的结束也不代表第一条结束',async()=>{
  const brain=new Brain({});
  const raw=event({index:0,delta:{content:'我还想'}})+event({index:1,delta:{content:'另一个回答'},finish_reason:'stop'});
  const chunks=[];
  const result=await brain._readStream(new Response(raw),part=>chunks.push(part));
  assert.deepEqual(chunks,['我还想']);
  assert.equal(result.truncated,true);
});

test('发送排队和预处理期间主动聊天先让路，失败或完成后自动恢复',async t=>{
  const {s}=fixture(t);
  const queue=require('../core/chat-queue').createChatQueue(s,()=>[]);
  const sent=[];
  let calls=0;
  const brain={hasUsable:()=>true,chat:async()=>{calls++;return {reply:'木窗上的水珠好圆。'};}};
  const loop=require('../core/proactive').startProactive(s,brain,m=>sent.push(m),()=>{},{chatBusy:()=>queue.busy});
  t.after(()=>loop.stop());
  const first=assert.rejects(queue.enqueue(()=>{throw Error('模拟失败');}),/模拟失败/);
  const gate=Promise.withResolvers();
  const second=queue.enqueue(()=>gate.promise);
  try {
    assert.equal(queue.busy,true);
    await first;
    assert.match(await loop.tickNow(),/聊天/);
    assert.equal(calls,0);
    assert.equal(s.emotion.lastProactiveTry==null,true);
  } finally { gate.resolve();await second; }
  assert.equal(queue.busy,false);
  await loop.tickNow();
  assert.deepEqual(sent,['木窗上的水珠好圆。']);
});

test('主动消息在生成中遇到新提问，即使提问还未落盘也不抢话',async t=>{
  const {s}=fixture(t);
  let busy=false;
  const sent=[];
  const brain={hasUsable:()=>true,chat:async()=>{busy=true;return {reply:'刚才想到一件事。'};}};
  const loop=require('../core/proactive').startProactive(s,brain,m=>sent.push(m),()=>{},{chatBusy:()=>busy});
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.equal(busy,true);
  assert.deepEqual(sent,[]);
});

test('输出见底且无正文时，流式和整包都只请求一次，不换服务商',async t=>{
  const {s}=fixture(t),brain=new Brain(s),usage=[];
  s.settings.providers.push({...s.settings.providers[0],id:'other'});
  brain.onUsage=u=>usage.push(u);
  const messages=[{role:'system',content:'背景'},...Array.from({length:31},(_,i)=>({role:i%2?'assistant':'user',content:String(i)}))];
  for(const stream of [true,false]){
    let calls=0;
    const body={choices:[{finish_reason:'length',message:{content:''}}],usage:{total_tokens:72}};
    const mock=t.mock.method(global,'fetch',async()=>{
      calls++;
      return stream?new Response('data: '+JSON.stringify(body)+'\n\ndata: [DONE]\n'):Response.json(body);
    });
    await assert.rejects(brain.chatStream(messages,null,assert.fail,{task:'chat'}),/上限/);
    assert.equal(calls,1);
    mock.mock.restore();
  }
  assert.deepEqual(usage.map(u=>u.unclassified),[72,72]);
});

test('流式分段不能延长硬截止时间，已收到的用量即使断线也只结算一次',async t=>{
  const {s}=fixture(t),brain=new Brain(s),usage=[];
  brain.onUsage=u=>usage.push(u);
  const first='data: '+JSON.stringify({choices:[{delta:{content:'等'}}],usage:{total_tokens:42}})+'\n\n';
  const ctrl=new AbortController(),timeout=setTimeout(()=>ctrl.abort(),1000);
  t.mock.method(global,'fetch',async()=>new Response(new ReadableStream({
    start(c){c.enqueue(new TextEncoder().encode(first));}
  })));
  try{
    await assert.rejects(brain.chatStream([row('user','试试')],null,()=>{},{task:'chat',deadline:Date.now()+80,signal:ctrl.signal}));
    assert.equal(ctrl.signal.aborted,false);
    assert.deepEqual(usage.map(u=>u.unclassified),[42]);
  }finally{clearTimeout(timeout);}
});

test('损坏的尾包不丢已知用量，未回报时只记一次未知',async t=>{
  const {s}=fixture(t),brain=new Brain(s),usage=[];
  brain.onUsage=u=>usage.push(u);
  for(const stats of [{prompt_tokens:20,completion_tokens:30},undefined]){
    const first={choices:[{delta:{content:'前文'}}],usage:stats};
    const mock=t.mock.method(global,'fetch',async()=>new Response('data: '+JSON.stringify(first)+'\n\ndata: {broken\n'));
    await assert.rejects(brain.chatStream([row('user','试试')],null,()=>{},{task:'chat'}),/损坏/);
    mock.mock.restore();
  }
  assert.deepEqual(usage.map(u=>[u.prompt,u.completion,u.unknown]),[[20,30,false],[0,0,true]]);
  const [health]=brain.health.snapshot();
  assert.deepEqual([health.count,health.tokens,health.unknown],[2,50,1]);
});

test('流式用量按分项保留，空包、重复、部分回报或损坏尾包不抹掉已知数字',async t=>{
  const {s}=fixture(t),brain=new Brain(s),usage=[];
  brain.onUsage=u=>usage.push(u);
  const chunk=u=>'data: '+JSON.stringify({choices:[],usage:u})+'\n\n';
  let tail;
  t.mock.method(global,'fetch',async()=>new Response(event({delta:{content:'好'}})+
    chunk({prompt_tokens:20,completion_tokens:30,total_tokens:50})+tail));
  for(const end of [{},{completion_tokens:30},{total_tokens:50},{prompt_tokens:-2,completion_tokens:null},{prompt_tokens:0,completion_tokens:0}]){
    tail=chunk(end)+'data: [DONE]\n\n';
    await brain.chatStream([row('user','你好')],null,()=>{},{task:'chat'});
  }
  tail=chunk({})+'data: {bad}\n\n';
  await assert.rejects(brain.chatStream([row('user','你好')],null,()=>{},{task:'chat'}));
  assert.equal(usage.length,6);
  for(const u of usage) assert.deepEqual([u.prompt,u.completion,u.unclassified,u.unknown],[20,30,0,false]);
});

test('有结束原因但没有 DONE 的长连接仍交付正文，并接收尾部用量',async t=>{
  const {s}=fixture(t),brain=new Brain(s),usage=[];
  brain.onUsage=u=>usage.push(u);
  const timer=new AbortController(),timeout=setTimeout(()=>timer.abort(),4000);
  t.mock.method(global,'fetch',async()=>new Response(new ReadableStream({
    start(c){
      c.enqueue(new TextEncoder().encode(event({delta:{content:'收到啦'},finish_reason:'stop'})));
      c.enqueue(new TextEncoder().encode('data: {"choices":[],"usage":{"total_tokens":35}}\n\n'));
    }
  })));
  try{
    const result=await brain.chatStream([row('user','试试')],null,()=>{},{task:'chat',signal:timer.signal});
    assert.equal(result.reply,'收到啦');
    assert.deepEqual(usage.map(u=>u.unclassified),[35]);
  }finally{clearTimeout(timeout);}
});
