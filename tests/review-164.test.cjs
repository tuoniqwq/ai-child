'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatCommands}=require('../core/chat-commands');
const {chatReminder}=require('../core/reminder-time');
const {parseReminder}=require('../core/reminders');
const {normalizeRoutes,orderFor}=require('../core/provider-routing');
const {createRecipients}=require('../core/recipients');
const {Brain}=require('../core/brain');
const web=require('../core/web');
const {buildSystemPrompt}=require('../core/prompt');
const now=new Date(2026,11,28,10);

test('聊天分句保留再、然后，两个独立倒计时仍各自从现在算',t=>{
  t.mock.timers.enable({apis:['Date'],now:+now});
  const commands=createChatCommands({emotion:{},persona:{}});
  for(const [link,minutes] of [['再',15],['然后',15],['',5]]) {
    const {timed}=commands.pairedTasks('十分钟后提醒我喝水，'+link+'五分钟后提醒我散步');
    assert.deepEqual(timed.items.map(i=>(Date.parse(i.dueAt)-now)/60000),[10,minutes]);
  }
});

test('跨句提醒继承日期，普通后文与小数不拆成新待办',()=>{
  for(const mark of ['。','！','!','\r\n','。\n','；']) {
    const r=chatReminder('提醒我明天九点出门'+mark+'十点开会',null,now);
    assert.deepEqual(r.items?.map(i=>[i.text,i.dueAt]),['出门','开会'].map((v,i)=>[v,new Date(2026,11,29,9+i).toISOString()]));
  }
  assert.equal(chatReminder('提醒我明天九点出门。带上1.5升水',null,now).text,'出门。带上1.5升水');
  assert.ok(chatReminder('提醒我明天九点出门。25点开会',null,now).error);
});

test('旧解析不能把拒绝或被截断的判断写成提醒',async()=>{
  const reply=JSON.stringify({isReminder:true,text:'浇花',dueAt:new Date(+now+600000).toISOString()});
  let calls=0;
  const brain={chat:async()=>{calls++;return {reply};}};
  for(const q of ['明天这个时间不要提醒我浇花','不用再提醒我了','请别在明天八点叫我','不需要你提醒我','取消明天的提醒']) {
    assert.equal(await parseReminder(brain,q,now),null,q);
  }
  assert.equal(calls,0);
  assert.equal(chatReminder('提醒我明天九点浇花，不需要提醒了',null,now),null);
  const proposal=require('../core/intent').propose({reminders:{items:[]},promises:{items:[]}},
    {action:'remind',text:'浇花'},'明天这个时间不要提醒我浇花','',now);
  assert.ok(proposal.reply && !proposal.timed);
  assert.ok(await parseReminder(brain,'别忘了明天提醒我浇花',now));
  assert.ok(await parseReminder(brain,'明天提醒我取消订阅',now));
  assert.ok(await parseReminder(brain,'提醒我明天不要忘记浇花',now));
  assert.equal(await parseReminder({chat:async(_m,_s,o)=>{o.reportRequest?.({outputLimit:true});return {reply};}},'明天提醒我浇花',now),null);
});

test('删除独立名单的最后一家后保持暂停，主动恢复默认才允许回退',async()=>{
  const providers=[{id:'a',baseUrl:'http://localhost',model:'fake'}];
  const settings={active:'a',providers,routes:normalizeRoutes({chat:['b'],vision:['b'],pixel:['b'],diary:['b','a']},providers)};
  const store={settings,getProvider:()=>providers[0],isUsableProvider:p=>!!p,getApiKey:()=>''};
  assert.deepEqual(orderFor(settings,'chat'),[]);
  assert.deepEqual(orderFor(settings,'diary'),['a']);
  assert.deepEqual(orderFor(settings,'memory'),['a']);
  const recipients=createRecipients(store);
  assert.equal(recipients.visionTarget({}),null);
  assert.equal(recipients.pixelProvider(),null);
  const brain=new Brain(store);
  let calls=0;
  brain._request=async()=>{calls++;return 'ok';};
  await assert.rejects(brain.chat([],null,{task:'chat'}),/暂停/);
  assert.equal(calls,0);
  delete settings.routes.chat;
  assert.equal((await brain.chat([],null,{task:'chat'})).provider,'a');
});

function webFixture(t) {
  const read=[],asked=[],logs=[];
  const store={settings:{web:{enabled:true,allowedDomains:['example.org']}}};
  t.mock.method(console,'log',line=>logs.push(line));
  t.mock.method(web,'readPage',async url=>{read.push(url);return {ok:false,reason:'HTTP 404 '+url};});
  const name=require.resolve('../ipc/web'),cached=require.cache[name];
  delete require.cache[name];
  t.after(()=>{if(cached) require.cache[name]=cached;else delete require.cache[name];});
  const run=require(name).createWeb({store,notifyNote(){},askBox:async opts=>{asked.push(opts);return {response:opts.cancelId};}}).collectWebSections;
  return {run,read,asked,logs};
}
test('看句子、检查拼写或等待确认都不等于授权打开网页',async t=>{
  const {run,read,asked}=webFixture(t);
  const url='https://example.org/a';
  await run('看看这段话有没有语病，链接只是出处 '+url);
  await run('请看看这个网址有没有拼错 '+url);
  await run('打开 '+url+'，别急着访问，等我确认');
  assert.deepEqual(read,[]);
  await run(url);
  assert.equal(asked.at(-1).defaultId,1);
});
test('明确选择第二个网址时只读取它，多个目标不明确时先询问',async t=>{
  const {run,read,asked}=webFixture(t);
  const a='https://example.org/one',b='https://example.org/two';
  for(const n of ['二','2']) await run('请看看第'+n+'个链接 '+a+' 和 '+b);
  assert.deepEqual(read,[b,b]);
  await run('打开 '+a+' 和 '+b);
  assert.ok(asked.length);
  await run('只打开第三个链接 '+a+' '+b);
  await run('打开第0个链接 '+a+' '+b);
  await run('请看看第二个段落 '+a+' '+b);
  assert.deepEqual(read,[b,b]);
});
test('英文逗号隔开指令，保留网址中合法逗号，日志不保存路径或参数',async t=>{
  const {run,read,logs}=webFixture(t);
  const url='https://example.org/private?q=a,b&code=demo123';
  await run('请读一下 '+url+',然后告诉我重点');
  assert.deepEqual(read,[url]);
  assert.match(logs.join(' '),/example\.org/);
  assert.doesNotMatch(logs.join(' '),/private|demo123|然后/);
});

test('小窗口保留网页正文、资料边界、画题和本机时钟，不拿搜索词充结果',()=>{
  const s={persona:{traits:[],name:'小禾',selfNote:'背景'.repeat(300)},memory:{facts:[]},emotion:{},history:{messages:[]},
    settings:{web:{enabled:true},image:{enabled:true},prompt:{}}};
  assert.equal(web.buildWebSection({query:'海鸥',items:[],pages:[]}),null);
  const section=web.buildWebSection({pages:[{title:'海鸥',text:'正文样例'.repeat(600)}]});
  for(const size of [1200,1500,1800,3600]) {
    s.settings.prompt.maxChars=size;
    const options={};
    const p=buildSystemPrompt(s,'请读一下 https://example.org',{now,requestOptions:options,web:[section]});
    assert.ok(p.length<=size);
    for(const part of ['正文样例','外部资料','用自己的话','10:00']) assert.ok(p.includes(part),part);
    const updated=options.refreshClock([{role:'system',content:p}],new Date(+now+60000));
    assert.match(updated[0].content,/10:01/);
    assert.match(updated[0].content,/正文样例/);
    const [sent]=new Brain(s)._trimToContext({contextTokens:1000},[...updated,{role:'user',content:'请读一下 https://example.org/'}]);
    for(const part of ['10:01','外部资料','正文样例']) assert.ok(sent.content.includes(part),part);
    const drawing=buildSystemPrompt(s,'画一只小鸟',{now,draw:'海鸥飞过灯塔'});
    assert.match(drawing,/海鸥飞过灯塔/);
    assert.ok(drawing.length<=size);
  }
});

test('独立名单清空后，模型收到的功能说明与暂停状态一致',()=>{
  const s={settings:{proactive:true,image:{enabled:true,vision:true,drawMode:'pixel',autonomous:true},diary:{enabled:true},
    routes:{pixel:[],vision:[],diary:[],proactive:[]},comfort:{enabled:true,budget:50000,flags:{canvas:true}}},emotion:{}};
  const lines=require('../core/capabilities').capabilityLines(s,now,{question:true,text:'你能看图和画画吗'}).join('\n');
  for(const part of ['像素画暂停中','看图暂停中','主动联系暂停中','日记暂停中']) assert.ok(lines.includes(part),part);
  assert.doesNotMatch(lines,/主动画图今日剩|共创看图已开|看图已开/);
});
