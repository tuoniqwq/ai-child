'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,clock}=require('./scenario.cjs');
const populate=require('./chat-cost-fixture.cjs');
const {buildSystemPrompt}=require('../core/prompt');
const {estimateTokens}=require('../core/util');
const {assess}=require('../core/intent');
const {splitExpression,expressionStream}=require('../core/avatar');

test('闲聊保留性格和称呼，按需取回日记、旧事、兴趣和之前的话题',t=>{
  const {s}=fixture(t);populate(s,clock);
  const prompt=text=>buildSystemPrompt(s,text,{now:clock,basic:true});
  const daily=prompt('今天午饭是面条。');
  assert.match(daily,/小榛.*好奇.*有主见/);
  assert.match(daily,/叫对方阿禾/);
  assert.match(daily,/可以.*婉拒|可以拒绝/);
  assert.equal(daily.split('喜欢慢慢观察，不喜欢被催。').length,2);
  assert.doesNotMatch(daily,/你最近写的日记|更早的日子|每天.*零钱|房间有|模拟雪/);
  assert.ok(estimateTokens(daily)<1100);
  assert.match(prompt('那只纸船叫什么？'),/晚星/);
  assert.match(prompt('你以前的日记写了什么？'),/你最近写的日记/);
  assert.match(prompt('还记得我们最初聊过什么吗？'),/更早的日子/);
  assert.match(prompt('我提过明信片吗？'),/之前在旧笔记里记过明信片/);
  assert.equal(s.memory.facts.length,21);
  assert.equal(s.persona.selfNote.split('喜欢慢慢观察，不喜欢被催。').length,3);
});

test('仅明确的寒暄、日常短句跳过模型判断，模糊操作和情绪仍交给原判断流程',async t=>{
  const {s}=fixture(t);populate(s,clock);
  let calls=0;
  const brain={isUsable:()=>true,chat:async()=>{calls++;return {reply:'{"action":"chat"}'};}};
  for(const text of ['早安！','谢谢你','今天午饭是面条。']){
    const d=await assess(s,brain,text);
    assert.equal(d.action,'chat');assert.ok(d.keys.includes('web') && d.keys.includes('reminder'));
  }
  assert.equal(calls,0);
  for(const text of ['别忘了晚上叫我','早安，帮我查天气','今天午饭是面条，记住了哦','我一点也不好','那就推迟半小时','给我画一只鸟','你愿意陪我一会儿吗']){
    const n=calls;await assess(s,brain,text);assert.equal(calls,n+1,text);
  }
});

test('表情与正文分块到达，气泡和保存的正文始终相同，正文示例不被替换',()=>{
  for(const [input,expected,key] of [
    ['[face:curious]  真的吗？','真的吗？','curious'],
    [' [face:开心]\n来啦！','来啦！','happy'],
    [' '.repeat(56)+'[face:shy]  嗯。','嗯。','shy'],
    ['[face:idle]普通的一天。','普通的一天。','idle'],
    ['[face:other]今天。','今天。',undefined],
    ['[第一章] 远方','[第一章] 远方',undefined],
    ['例子是 [face:happy]','例子是 [face:happy]',undefined]
  ]){
    const parsed=splitExpression(input);
    assert.equal(parsed.expression,key);assert.equal(parsed.reply,expected);
    for(let i=1;i<input.length;i++){
      const parts=[],push=expressionStream(chunk=>parts.push(chunk));
      push(input.slice(0,i));push(input.slice(i));
      assert.equal(parts.join(''),expected);
    }
  }
});

test('实际请求按话题扩大窗口，增强与普通请求保持同一范围，附件不附带表情协议',async t=>{
  const {s}=fixture(t);populate(s,clock);
  // 仅替换图像解码模块。这里走真实的聊天组装、基础窗口和增强窗口。
  const Module=require('node:module'),load=Module._load;
  const shim=t.mock.method(Module,'_load',function(name,...rest){
    return name==='electron'?{}:load.call(this,name,...rest);
  });
  const {createChatRequest}=require('../ipc/chat-request');
  shim.mock.restore();
  const api=createChatRequest({store:s,recipients:{retryScope:()=>true}});
  async function prepare(text,extra={}){
    const content=extra.hasAttachment?text+'\n\n附件《样例.txt》\n山顶有风。':text;
    const userItem={role:'user',content,time:clock.toISOString(),...(extra.hasAttachment?{textLength:text.length}:{})};
    s.history.messages.push(userItem);
    try {
      return await api.prepareRequest({clean:text,textForHistory:content,userItem,imgCfg:s.settings.image,
        previousInteraction:s.emotion.lastInteraction,...extra},{},[],null,true,{});
    }finally{s.history.messages.pop();}
  }
  const daily=await prepare('今天午饭是面条。');
  for(const req of [daily,daily.options.basic]){
    assert.equal(req.messages.length,17);
    assert.equal(req.messages.at(-1).content,'今天午饭是面条。');
    assert.ok(req.messages.reduce((n,m)=>n+estimateTokens(m.content)+4,0)<1800);
  }
  assert.ok(daily.inlineExpression);
  const memory=await prepare('还记得那只纸船叫什么吗？');
  assert.equal(memory.messages.length,41);
  assert.match(memory.messages[0].content,/晚星/);
  assert.equal((await prepare('第二个呢？')).messages.length,41);
  s.history.messages.at(-2).content='你最近的日记写了什么？';
  const next=await prepare('那第二篇呢？');
  for(const req of [next,next.options.basic]) assert.match(req.messages[0].content,/你最近写的日记/);
  assert.ok(!(await prepare('请只回复一个字')).inlineExpression);
  const attachment=await prepare('读这份材料',{hasAttachment:true});
  assert.match(attachment.messages.at(-1).content,/山顶有风/);
  assert.ok(attachment.messages.at(-1).content.startsWith('附件《',attachment.options.attachmentStart));
  assert.ok(!attachment.inlineExpression);
  assert.doesNotMatch(attachment.suffix,/face:/);
  assert.ok(!attachment.options.basic);
  s.settings.avatar.expressionMode='keyword';
  assert.ok(!(await prepare('今天午饭是面条。')).inlineExpression);
  assert.equal(s.history.messages.length,40);
});

test('单问家具价格、日记状态也能看到事实，普通闲聊不多带资料',t=>{
  const {s}=fixture(t);populate(s,clock);
  s.settings.diary={enabled:false};
  s.story={frame:'本机收藏'};
  const prompt=text=>buildSystemPrompt(s,text,{now:clock,basic:true});
  assert.match(prompt('墙上挂着什么？'),/挂着一幅收藏画/);
  assert.match(prompt('落地灯多少钱？'),/落地灯 20/);
  assert.match(prompt('你今天写日记了吗？'),/日记已关/);
  assert.doesNotMatch(prompt('我到家了'),/家具价格|日记已关|挂着一幅收藏画/);
  assert.doesNotMatch(prompt('我家房间的落地灯多少钱？'),/家具价格/);
});

test('称呼和个人边界不被普通家庭琐事盖掉，问喜好时找回旧资料',t=>{
  const {s}=fixture(t);populate(s,clock);
  s.memory.facts[12].content='最爱吃蓝莓派。';
  s.profile.notes[3]='最喜欢的颜色是湖蓝色。';
  s.memory.facts.unshift(...Array.from({length:5},(_,i)=>({content:'妈妈摘了'+i+'个桃子。',importance:5})));
  s.memory.facts.push({content:'对花生过敏。',importance:3,source:'confirmed'});
  const prompt=text=>buildSystemPrompt(s,text,{now:clock,basic:true});
  assert.match(prompt('我吃饱了。'),/花生过敏/);
  assert.match(prompt('早安'),/习惯被叫阿禾/);
  assert.doesNotMatch(prompt('你喜欢什么？'),/蓝莓派|湖蓝色/);
  assert.match(prompt('我爱吃什么？'),/蓝莓派/);
  assert.match(prompt('你记得我喜欢什么吗？'),/湖蓝色/);
});

test('只在紧接的明确追问中接续上个话题，不借用仅本机消息、附件和未来记录',t=>{
  const {s}=fixture(t);populate(s,clock);
  const prior=s.history.messages.at(-2);
  prior.content='你最近的日记写了什么？';
  const prompt=text=>buildSystemPrompt(s,text,{now:clock,basic:true});
  assert.match(prompt('第二篇呢？'),/你最近写的日记/);
  assert.doesNotMatch(prompt('我回来了'),/你最近写的日记/);
  for(const patch of [{localOnly:true},{textLength:0},{time:new Date(+clock+60000).toISOString()},{time:new Date(+clock-31*60000).toISOString()},{image:'x'}]){
    s.history.messages[s.history.messages.length-2]={...prior,...patch};
    assert.doesNotMatch(prompt('第二篇呢？'),/你最近写的日记/);
  }
});

test('自述保留语气、分段和犹豫，只合并重复的完整陈述',t=>{
  const {s}=fixture(t);populate(s,clock);
  const note='不！不！我还在想。\n\n也许吧……我明天再决定。';
  s.persona.selfNote=note;
  assert.ok(buildSystemPrompt(s,'早安',{now:clock,basic:true}).includes(note));
  assert.equal(s.persona.selfNote,note);
});

test('问孩子的喜好时，旧观点只是参考，关掉性格成长后不再附上',t=>{
  const {s}=fixture(t);populate(s,clock);
  const opinion={time:clock.toISOString(),text:'我更喜欢听雨',why:'能听出雨点落在哪里'};
  s.emotion.life={opinions:[{...opinion}]};
  const prompt=()=>buildSystemPrompt(s,'你喜欢什么？',{now:clock});
  assert.match(prompt(),/可以再次改变.*我更喜欢听雨.*能听出雨点落在哪里/);
  s.settings.comfort.flags.growth=false;
  assert.doesNotMatch(prompt(),/我更喜欢听雨/);
  assert.deepEqual(s.emotion.life.opinions,[opinion]);
});

test('历史按聊天首选和冷却状态取舍，文件仍遵守专属接收方，增强窗口一致',async t=>{
  const {s}=fixture(t);populate(s,clock);
  const Module=require('node:module'),load=Module._load;
  const shim=t.mock.method(Module,'_load',function(name,...rest){return name==='electron'?{}:load.call(this,name,...rest);});
  const {createChatRequest}=require('../ipc/chat-request');
  shim.mock.restore();
  s.settings.providers[0].contextTokens=1000;
  s.settings.providers.push({...s.settings.providers[0],id:'large',contextTokens:32000});
  s.settings.routes.chat=['large','fake'];
  const brain=new (require('../core/brain').Brain)(s);
  const api=createChatRequest({store:s,brain,recipients:{retryScope:()=>true}});
  for(const item of s.history.messages)item.content='今天一起聊聊天。'.repeat(16);
  const userItem={role:'user',content:'今晚吃面。',time:clock.toISOString()};
  s.history.messages.push(userItem);
  const prepare=(extra={})=>api.prepareRequest({clean:userItem.content,textForHistory:userItem.content,userItem,
    imgCfg:s.settings.image,previousInteraction:s.emotion.lastInteraction,...extra},{},[],null,true,{});
  const daily=await prepare();
  assert.equal(daily.messages.length,17);
  assert.equal(daily.options.basic.messages.length,17);
  assert.ok((await prepare({hasAttachment:true})).messages.length<17);
  brain.health.entry('large').until=Date.now()+60000;
  assert.ok((await prepare()).messages.length<17);
});
