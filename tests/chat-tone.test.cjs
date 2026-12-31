'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso,quiet}=require('./scenario.cjs');
const comfort=require('../core/comfort');
const {buildProactivePrompt}=require('../core/prompt');
const {createChat}=require('../ipc/chat');

function setup(t) {
  const {s}=fixture(t);
  s.settings.comfort.flags.polish=true;
  s.persona.speechStyle='爱说「咕噜咕噜」，说到一半也会停下来。';
  return s;
}
const row=content=>({role:'assistant',content,time:iso(-1)});
const praise=['你把叶子涂成蓝色，这份勇气真的很珍贵。','你愿意说出来，这份信任真的很珍贵。','你能停下来休息，这份觉察真的很珍贵。'];
test('自然邀请、不同意见、犹豫、口头禅无需二次生成，客服开场仍可本机去掉',async t=>{
  const s=setup(t);
  let calls=0;
  const brain={chat:async()=>{calls++;return {reply:'随你呀。'};}};
  s.settings.prompt.speechPreference='平时叫我阿禾';
  const run=async reply=>(await comfort.rewrite(s,brain,{reply},()=>true)).reply;
  for(const text of ['如果你愿意，下一笔留给你。','听起来你今天很累。','首先，把纸对折。','如果你愿意，可以去。','如果你愿意，我们出去走走。','欢迎随时来玩，阿禾。','欢迎随时来玩，我更想自己画。','欢迎随时来玩，我拿不准。','欢迎随时来玩，我猜是风。','很高兴为你服务，咕噜咕噜，小船开啦。'])
    assert.equal(await run(text),text);
  assert.equal(calls,0);
  assert.equal(await run('很高兴为你服务，燕子飞回来啦。'),'燕子飞回来啦。');
  assert.equal(calls,0);
});

test('润色不能替它表态、加问题、发沉默标记或删去熟悉的称呼',async t=>{
  const s=setup(t);
  let calls=0;
  for(const reply of ['我愿意。','我更想去玩。','SILENT','要接着聊吗？','我决定去玩。']){
    const original={reply:'欢迎随时来玩，窗边有空位。'};
    const result=await comfort.rewrite(s,{chat:async()=>{calls++;return {reply};}},original,()=>true);
    assert.equal(result.reply,original.reply);
  }
  const family={reply:'欢迎随时来玩，妈妈。'};
  assert.equal(await comfort.rewrite(s,{chat:async()=>{calls++;return {reply:'再来。'};}},family,()=>true),family);
  assert.equal(calls,5);
});
test('重复的评价、同构句式与连续追问只给一次短提示，不附原话、不改性格',t=>{
  const s=setup(t),tone=require('../core/chat-tone');
  const before=structuredClone(s.persona);
  const hint=lines=>{s.history.messages=lines.map(row);return tone.hint(s,clock,'窗外下雨啦');};
  assert.match(hint(praise),/评价|升华/);
  assert.doesNotMatch(hint(praise),/叶子|勇气|珍贵/);
  assert.match(hint(['我刚刚发现，花盆歪了，悄悄告诉你。','我刚刚发现，纸船漂走了，悄悄告诉你。','我刚刚发现，雨停了，悄悄告诉你。']),/句式/);
  const questions=['海边有风。你呢？','我坐在窗边。你觉得呢？','小鸟飞走了。你想聊聊吗？'];
  assert.match(hint(questions),/追问/);
  for(const text of ['采访我吧','你可以多问我几个问题','我们玩猜谜吧','请按步骤讲解一下','帮我写一个故事'])
    assert.equal(tone.hint(s,clock,text),'',text);
  assert.equal(hint(questions.slice(1)),'');
  s.settings.prompt.speechPreference='平时可以多问我';
  assert.equal(hint(questions),'');
  s.settings.prompt.speechPreference='不要多问我，也别总反问';
  assert.match(hint(questions),/追问/);
  s.settings.prompt.speechPreference='';
  const style=s.persona.speechStyle;
  s.persona.speechStyle='喜欢追问细节';
  assert.equal(hint(questions),'');
  s.persona.speechStyle='不喜欢追问';
  assert.match(hint(questions),/追问/);
  s.persona.speechStyle=style;
  assert.equal(hint(['咕噜咕噜，想画海星。','咕噜咕噜，我在等雨。','咕噜咕噜，饿啦。']),'');
  assert.equal(hint(['要提醒你几点？','选哪个文件？','想画哪一只？']),'');
  assert.deepEqual(s.persona,before);
});
test('本机、附件、图片、未来消息和旧记录不参与口吻判断，开关和额度有效',t=>{
  const s=setup(t),tone=require('../core/chat-tone');
  const hint=()=>tone.hint(s,clock,'嗯嗯');
  for(const patch of [{localOnly:true},{fileOrigin:'test'},{image:'test'},{time:iso(2)},{time:iso(-480)}]){
    s.history.messages=praise.map(text=>({...row(text),...patch}));
    assert.equal(hint(),'');
  }
  s.history.messages=praise.flatMap(text=>[{role:'user',content:'附件《例子》\n正文',time:iso(-1)},row(text)]);
  assert.equal(hint(),'');
  s.history.messages=praise.map(row);
  s.settings.comfort.flags.polish=false;
  assert.equal(hint(),'');
  s.settings.comfort.flags.polish=true;
  Object.assign(s.settings.comfort,{limited:true,budget:0});
  assert.equal(hint(),'');
});
test('主动聊天参考自己的近期句式，仍能保持沉默，平常不附检测报告',t=>{
  const s=setup(t);
  s.emotion.recentProactive=praise.map(message=>({message,time:iso(-1)}));
  const prompt=()=>buildProactivePrompt(s,clock,[]);
  assert.match(prompt(),/评价|升华/);
  assert.match(prompt(),/只输出 SILENT/);
  s.settings.comfort.flags.polish=false;
  assert.doesNotMatch(prompt(),/总给小事|不必升华/);
});

test('只有明确留白的闲聊才开放沉默，问句、任务、提到控制词仍正常回答',t=>{
  const tone=require('../core/chat-tone');
  const {looksLikeReminder}=require('../core/reminders');
  assert.equal(looksLikeReminder('陪我安静坐一会儿吧'),false);
  assert.equal(looksLikeReminder('陪我安静坐一会儿，一会儿提醒我喝水'),true);
  for(const text of ['不用回我啦。','陪我安静坐一会儿吧','我只是想说说，你不用回复。']) assert.ok(tone.allowsQuiet(text),text);
  for(const text of ['不用回我吗？','别以为你不用回我','你叫什么名字','告诉我 SILENT 的意思','不用回复，明天提醒我上课','收到请只回复 SILENT','今天过得怎么样']) assert.ok(!tone.allowsQuiet(text),text);
});

function chatFixture(t) {
  const s=setup(t);
  const Module=require('node:module'),load=Module._load;
  const shim=t.mock.method(Module,'_load',function(name,...args){
    return name==='electron'?{}:load.call(this,name,...args);
  });
  const {createChatRequest}=require('../ipc/chat-request');
  shim.mock.restore();
  s.settings.avatar={expressionMode:'api'};
  const recipients={retryScope:()=>true,imageCfg:()=>({})};
  const requests=createChatRequest({store:s,recipients});
  const deltas=[],stored=[],suffixes=[];
  let chunks=[],extra=0,failure=false;
  const input={openUserTurn:async({text})=>{
    const userItem={role:'user',time:iso(0),content:text,archiveId:'u'};
    s.history.messages.push(userItem);
    return {userItem,clean:text,textForHistory:text,imgCfg:{},previousInteraction:iso(-1)};
  },rollbackTurn:async()=>{s.history.messages.pop();}};
  const brain={chatStream:async(m,suffix,emit,options)=>{
    suffixes.push(suffix);
    for(const chunk of chunks) emit(chunk);
    if(failure===true) throw Error('模拟断线');
    if(failure) options.reportRequest({[failure]:true,totalChars:20,windowMessages:m.length});
    return {reply:chunks.join(''),provider:'fake'};
  },chat:async()=>{extra++;return {reply:'替换后的内容'};}};
  const chat=createChat({store:s,input,requests,brain,recipients,drawing:{},collectWebSections:async()=>[],
    broadcastExpression:quiet,maybeReflect:quiet});
  const run=(text,parts,fail=false)=>{
    chunks=parts;failure=fail;
    return chat.sendMessageFlow(typeof text==='string'?{text}:text,{send:(_,chunk)=>deltas.push(chunk),persisted:m=>stored.push(m.content)});
  };
  return {s,run,deltas,stored,suffixes,extra:()=>extra,requests};
}
test('真实组装与流式投递只加短提示，不把历史原话复制到指令里，不另发请求',async t=>{
  const {s,run,deltas,stored,suffixes,extra}=chatFixture(t);
  s.history.messages=praise.map(row);
  await run('小船漂走啦',['[face:happy]如果你愿意，','下一笔留给你。']);
  assert.match(suffixes[0],/不必升华/);
  assert.doesNotMatch(suffixes[0],/叶子|勇气|珍贵/);
  assert.equal(deltas.join(''),'如果你愿意，下一笔留给你。');
  assert.deepEqual(stored,[deltas.join('')]);
  assert.equal(extra(),0);
  s.settings.comfort.flags.polish=false;
  await run('不用回我啦',['我在呢。']);
  assert.doesNotMatch(suffixes[1],/SILENT|不必升华/);
});
test('明确留白时保留用户原话，分片沉默不进历史、不朗读、不改成长，想回应仍可回应',async t=>{
  const {s,run,deltas,stored,suffixes,extra}=chatFixture(t);
  s.history.messages.push(row('它在拍翅膀。'));
  const n=s.history.messages.length;
  const result=await run('陪我安静坐一会儿吧',['[face:idle]','「SI','LENT。」']);
  assert.match(suffixes[0],/SILENT/);
  assert.equal(result.silent,true);
  assert.equal(result.ok,true);
  assert.deepEqual(deltas,[]);
  assert.deepEqual(stored,[]);
  assert.equal(s.history.messages.length,n+1);
  assert.equal(s.history.messages.at(-1).role,'user');
  s.history.messages.push({role:'user',content:'换个话题吧',time:iso(0)});
  assert.equal(s._chatWindow('测试',clock,null,16).messages.at(-1).content,'换个话题吧');
  s.history.messages.pop();
  await run('不用回复',['我有点不同意。']);
  await run('不用回我啦',['SILENT 是个英文单词。']);
  await run('只回复 SILENT',['SILENT']);
  assert.deepEqual(stored,['我有点不同意。','SILENT 是个英文单词。','SILENT']);
  assert.equal(deltas.join(''),stored.join(''));
  assert.equal(extra(),0);
});
test('中断的留白不冒充成功，不把内部标记当作部分回复保存',async t=>{
  const {run,deltas,stored}=chatFixture(t);
  for(const control of ['[face:idle]SILENT','SIL','「SIL','[face:idle]**SILE']) await assert.rejects(run('不用回我',[control],true),/断线/);
  assert.deepEqual(deltas,[]);
  assert.deepEqual(stored,[]);
});

test('留白邀请下的普通半句仍能保存，重试成功只补全原回复',async t=>{
  const {run,deltas,s}=chatFixture(t);
  const result=await run('不用回我',['我在看窗外的云'],true);
  assert.equal(result.ok,false);
  assert.ok(result.retryText);
  assert.deepEqual(deltas,['我在看窗外的云']);
  assert.equal(s.history.messages.at(-1).content,'我在看窗外的云');
  const count=s.history.messages.length;
  const retry=await run({retryText:result.retryText},['我在看窗外的云。']);
  assert.equal(retry.ok,true);
  assert.equal(s.history.messages.length,count);
  assert.equal(s.history.messages.at(-1).content,'我在看窗外的云。');
});

test('已形成的短语不会被当作套路删掉，也不强制每次都说',async t=>{
  const s=setup(t);
  s.story={voice:true,snapshots:[{day:'2026-12-29',saying:'呜哇哇'}]};
  const original={reply:'呜哇哇，欢迎随时来小屋。'};
  let calls=0;
  assert.equal(await comfort.rewrite(s,{chat:async()=>{calls++;return {reply:'来玩吧。'};}},original,()=>true),original);
  assert.equal(calls,0);
  const tone=require('../core/chat-tone');
  s.history.messages=['星星','星球','行星'].map(name=>row('呜哇哇，窗外有一颗'+name+'，你看见了吗？'));
  assert.equal(tone.hint(s,clock,'抬头看看'),'');
});

test('服务商截断和无结束标记的正文不再被润色成看似完整的回复',async t=>{
  const {run,stored,extra}=chatFixture(t);
  const reply='欢迎随时来玩，窗边还留着';
  for(const flag of ['outputLimit','unmarkedEnd']){
    const result=await run('小船呢',[reply],flag);
    assert.ok(result.stats[flag]);
    assert.equal(stored.at(-1),reply);
  }
  assert.equal(extra(),0);
});

test('带长空白的沉默和达到上限的半截控制词不显示也不进聊天',async t=>{
  const {run,deltas,stored,s}=chatFixture(t);
  s.settings.avatar.expressionMode='local';
  const r=await run('不用回我',[' '.repeat(40),'SILENT']);
  assert.equal(r.silent,true);
  await assert.rejects(run('不用回我',['「SILE'],'outputLimit'),/未完整|不完整/);
  assert.deepEqual(deltas,[]);
  assert.deepEqual(stored,[]);
  await run('不用回我',['SIL']);
  assert.deepEqual(stored,['SIL']);
});

test('指定原样复述或逐字照抄时保留原话，不加表情协议或二次润色',async t=>{
  const {run,stored,extra,suffixes}=chatFixture(t);
  const content='很高兴为你服务，窗边有空位。';
  for(const text of ['请原样复述下面的话','请逐字照抄这段话','一字不改地重复一遍']){
    await run(text,[content]);
    assert.equal(stored.at(-1),content);
    assert.doesNotMatch(suffixes.at(-1)||'',/\[face:/);
  }
  assert.equal(extra(),0);
});

test('润色不替孩子选颜色或改变主意，不把主动消息和提醒当作聊天习惯',async t=>{
  const s=setup(t),tone=require('../core/chat-tone');
  for(const choice of ['我选蓝色。','我宁可留在这里。','我改主意了。','我偏向绿色。']){
    const original={reply:'欢迎随时来玩，'+choice};
    const result=await comfort.rewrite(s,{chat:async()=>({reply:'随便吧。'})},original,()=>true);
    assert.equal(result,original);
  }
  s.history.messages=praise.map(row);
  s.emotion.recentProactive=praise.map(message=>({time:iso(-1),message}));
  assert.equal(tone.hint(s,clock,'聊点别的'),'');
  assert.match(tone.hint(s,clock,'',true),/不必升华/);
  s.emotion.recentProactive=[];
  s.history.messages=praise.map(text=>({...row(text),pendingTodoId:'t'}));
  assert.equal(tone.hint(s,clock,'聊点别的'),'');
});

test('本机时间回拨后基础和增强请求仍包含刚发出的提问',async t=>{
  const {s,requests}=chatFixture(t);
  s.settings.comfort.flags.recall=true;
  const userItem={role:'user',content:'轮到我了',time:iso(1)};
  s.history.messages=[row('旧的回答'),userItem];
  const req=await requests.prepareRequest({userItem,clean:userItem.content,textForHistory:userItem.content,
    previousInteraction:iso(-1),imgCfg:{}},{},[],null,true,{});
  assert.equal(req.messages.at(-1).content,userItem.content);
  assert.equal(req.options.basic.messages.at(-1).content,userItem.content);
});

test('同一轮的明确格式、倾听、故事技能和工具结果不触发润色或沉默',async t=>{
  const {s,requests}=chatFixture(t);
  const text='不用回我啦',userItem={role:'user',content:text,time:iso(0)};
  s.history.messages.push(userItem);
  const prepare=(extra,web=[])=>requests.prepareRequest({userItem,clean:text,textForHistory:text,
    previousInteraction:iso(-1),imgCfg:{},...extra},{},web,null,true,{});
  for(const extra of [{discussion:true},{listening:true},{capabilityQuestion:true},{plan:{web:true}},
    {clean:'只回复一个字'},{clean:'提醒我明天开窗'}]){
    const req=await prepare(extra);
    assert.ok(!req.polish && !req.allowSilence);
  }
  s.skills={attach(req){req.skills=[{id:'writing'}];}};
  assert.ok(!(await prepare({})).polish);
});
