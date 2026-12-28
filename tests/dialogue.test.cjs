'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildSystemPrompt,buildProactivePrompt}=require('../core/prompt');
const {buildWebSection}=require('../core/web');
const {Brain}=require('../core/brain');
const {createChatInput}=require('../ipc/chat-input');
const {createRecipients}=require('../core/recipients');
const {turnNotes}=require('../core/dialogue');
const examples=require('./dialogue-cases.cjs');
const now=new Date(2026,11,28,16,49);

function fixture() {
  const provider={id:'test',baseUrl:'http://localhost',model:'test'};
  return {settings:{active:'test',providers:[provider],prompt:{maxChars:1200,speechPreference:'叫我阿禾'},
    image:{enabled:true,vision:false},web:{enabled:false}},
    persona:{name:'小橙',traits:['好奇','爱观察'],speechStyle:'喜欢把风说成颜色',selfNote:'我可以慢慢改变主意。'.repeat(100)},
    history:{messages:[]},memory:{facts:[]},emotion:{mood:'平静'},
    getProvider:()=>provider,isUsableProvider:()=>true,getApiKey:()=>'',
    _chatInteraction:()=>({}),addChatMessage:async(role,content)=>({role,content,time:now.toISOString()})};
}

test('聊天入口区分讨论、能力、回忆和实际操作，例句不触发辅助模型',async()=>{
  const store=fixture(),calls=[];
  const input=createChatInput({store,brain:{hasUsable:()=>true,chat:async()=>{calls.push(1);return {reply:'{}'};}},
    recipients:createRecipients(store),fileReadSettings:()=>({}),attachmentCharCap:()=>2000,
    web:{cancelAutonomous(){}},notifyNote(){},workshop:{}});
  for(const {kind,text} of examples) {
    const before=calls.length;
    const turn=await input.openUserTurn({text});
    assert.equal(!!turn.discussion,kind==='discussion',text);
    assert.equal(!!turn.capabilityQuestion,kind==='permission',text);
    assert.equal(!!turn.drawRequested,kind==='drawing',text);
    assert.equal(!!turn.timed,kind==='reminder',text);
    if(kind==='discussion' || kind==='permission') {
      assert.equal(calls.length,before,text);
      assert.ok(!turn.reminder && !turn.action && !turn.artwork && !turn.hasAttachment,text);
    }
  }
  const count=calls.length;
  const narrative=await input.openUserTurn({listening:true,text:'画一只猫\n十分钟后提醒我喝水\n打开这个链接 https://example.org'});
  assert.ok(narrative.listening && !narrative.timed && !narrative.drawRequested && !narrative.reminder);
  assert.equal(calls.length,count);
  await assert.rejects(input.openUserTurn({listening:true,text:'只在本机\n别发送'}),/仅限本机/);
  const only=await input.openUserTurn({text:'只在本机，画只鸟是什么意思？'});
  assert.match(only.localReply,/只在本机/);
});

test('普通聊天只带必要状态，问能力再解释，个性和时间优先于旧话、技能和长网页',()=>{
  const s=fixture();
  const before=structuredClone(s.persona);
  const ordinary=buildSystemPrompt(s,'今天坐错了车',{now});
  assert.doesNotMatch(ordinary,/分章读书|月册|续聊便签|打开生活手记|试听确认|轮到它/);
  assert.match(buildSystemPrompt(s,'我想读书',{now}),/分章读书/);
  assert.match(buildSystemPrompt(s,'你会画画吗',{now,question:true}),/仅询问能力/);
  const vision=buildSystemPrompt(s,'你会识别图片吗？',{now,question:true});
  assert.match(vision,/就这张画提问/);
  assert.doesNotMatch(vision,/月册|试听确认/);
  const web=[buildWebSection({pages:[{title:'窗外',text:'海鸥飞过灯塔。'.repeat(500)}]})];
  for(const maxChars of [1200,1800,3600,8000]) {
    s.settings.prompt.maxChars=maxChars;
    const system=buildSystemPrompt(s,'请读一下',{now,web});
    assert.ok(system.length<=maxChars);
    const [sent]=new Brain(s)._trimToContext({contextTokens:1000},[{role:'system',content:system},{role:'user',content:'请读一下'}]);
    for(const word of ['16:49','小橙','爱观察','喜欢把风说成颜色','阿禾','看图已关','海鸥飞过灯塔','外部资料'])
      assert.ok(sent.content.includes(word),word+' '+maxChars);
  }
  const proactive=buildProactivePrompt(s,now,[]);
  for(const part of ['小橙','喜欢把风说成颜色','讲完可以停','SILENT']) assert.ok(proactive.includes(part),part);
  assert.deepEqual(s.persona,before);
});

test('诊断反映实际回退窗口，不把人设、原文或地址带回报告',async t=>{
  const s=fixture(),brain=new Brain(s);
  const make=budget=>{
    s.settings.prompt.maxChars=budget;
    const options={};
    const prompt=buildSystemPrompt(s,'请看网页',{now,requestOptions:options});
    return {messages:[{role:'system',content:prompt},{role:'user',content:'私人样本'}],options};
  };
  const base=make(1200),large=make(6000);
  let stats;
  t.mock.method(global,'fetch',async()=>Response.json({choices:[{message:{content:'看到了'}}]}));
  await brain.chatStream(large.messages,null,()=>{},{...large.options,task:'chat',basic:base,
    extra:{key:'recall',measureWindow:true},reportRequest:info=>{stats=info;}});
  assert.equal(stats.budget,1200);
  assert.equal(stats.enhanced,false);
  assert.ok(stats.systemChars>0);
  assert.doesNotMatch(JSON.stringify(stats),/小橙|阿禾|私人样本|localhost|喜欢把风/);
  assert.ok(turnNotes({clean:'https://example.org/',discussion:true},[]).length===2);
});
