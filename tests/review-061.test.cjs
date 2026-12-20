const test = require('node:test');
const assert = require('node:assert/strict');
const {Brain} = require('../core/brain');
const {buildSystemPrompt,buildProactivePrompt} = require('../core/prompt');

const before=new Date(2026,11,31,23,59,30), after=new Date(2027,0,1,0,2);
const last=new Date(2026,11,31,23,58).toISOString();
function fixture() {
  const providers=['a','b'].map(id=>({id,model:'fake',baseUrl:'http://127.0.0.1:9010'}));
  return {
    persona:{traits:[],name:'小禾',selfNote:''},settings:{prompt:{maxChars:1200},providers,active:'a'},
    memory:{facts:[]},history:{messages:[]},emotion:{lastInteraction:last},
    getProvider:id=>providers.find(p=>p.id===id),isUsableProvider:()=>true,getApiKey:()=>''
  };
}
function checkClock(content) {
  assert.match(content,/【现在的本地时间】00:02（凌晨0点零2分） 2027年1月1日/);
  assert.match(content,/本机现在是 00:02（凌晨0点零2分）/);
  assert.match(content,/距离养育者上次发言：4 分钟（昨天 /);
}
test('闲聊跨年后刷新时钟、日期和发言间隔，不改历史时间和原话',()=>{
  const options={}, s=fixture();
  const prompt=buildSystemPrompt(s,'我回来了',{now:before,previousInteraction:last,requestOptions:options});
  const suffix='\n历史发言 23:59', user={role:'user',content:'我回来了'};
  const messages=[{role:'system',content:prompt+suffix},user];
  assert.equal(options.refreshClock(messages,before),messages);
  const updated=options.refreshClock(messages,after);
  checkClock(updated[0].content);
  assert.ok(updated[0].content.endsWith(suffix));
  assert.equal(updated[1],user);
  assert.equal(messages[0].content,prompt+suffix);
});
test('主动联系刷新当前时刻，保留静默指令',()=>{
  const options={}, p=buildProactivePrompt(fixture(),before,[],options);
  const [msg]=options.refreshClock([{role:'user',content:p}],after);
  checkClock(msg.content);
  assert.match(msg.content,/只输出 SILENT。$/);
});
for (const failure of ['切换备用模型','空回复重试']) {
  test(failure+'时重新读钟，原聊天不变',async t=>{
    t.mock.timers.enable({apis:['Date'],now:+before});
    const s=fixture(), options={}, sent=[];
    const prompt=buildSystemPrompt(s,'我回来了',{now:before,previousInteraction:last,requestOptions:options});
    const messages=[{role:'system',content:prompt},...Array.from({length:40},(_,i)=>({
      role:i%2?'assistant':'user',content:'旧消息'+i
    })),{role:'user',content:'我回来了'}];
    t.mock.method(global,'fetch',async (url,init)=>{
      sent.push(JSON.parse(init.body).messages);
      if (sent.length===1) {
        t.mock.timers.setTime(+after);
        return failure==='切换备用模型' ? new Response('busy',{status:503}) : new Response('data: [DONE]\n\n');
      }
      return new Response('data: {"choices":[{"delta":{"content":"好呀"}}]}\n\ndata: [DONE]\n\n');
    });
    const result=await new Brain(s).chatStream(messages,null,()=>{},options);
    assert.equal(result.provider,failure==='切换备用模型'?'b':'a');
    assert.equal(sent.length,2);
    assert.match(sent[0][0].content,/本机现在是 23:59/);
    checkClock(sent[1][0].content);
    assert.equal(sent[1].at(-1).content,'我回来了');
    if (failure==='空回复重试') assert.ok(sent[1].length<sent[0].length);
  });
}
test('输入接近上下文上限时保留整行时钟和用户原话',()=>{
  const s=fixture(), brain=new Brain(s);
  const content=buildSystemPrompt(s,'我回来了',{now:before});
  const user={role:'user',content:'甲'.repeat(890)};
  const result=brain._trimToContext({contextTokens:1000},[{role:'system',content},user],null);
  assert.equal(result[0].content,content.split('\n')[0]);
  assert.equal(result[1],user);
});
