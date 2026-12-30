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
    const userItem={role:'user',content:text,time:clock.toISOString()};
    s.history.messages.push(userItem);
    try {
      return await api.prepareRequest({clean:text,textForHistory:text,userItem,imgCfg:s.settings.image,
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
  const attachment=await prepare('读这份材料',{hasAttachment:true,userItem:{textLength:6}});
  assert.ok(!attachment.inlineExpression);
  assert.doesNotMatch(attachment.suffix,/face:/);
  assert.ok(!attachment.options.basic);
  s.settings.avatar.expressionMode='keyword';
  assert.ok(!(await prepare('今天午饭是面条。')).inlineExpression);
  assert.equal(s.history.messages.length,40);
});
