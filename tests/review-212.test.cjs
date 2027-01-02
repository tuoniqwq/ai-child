'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {fixture,clock,iso,quiet,searchStub}=require('./scenario.cjs');
const {localDateKey}=require('../core/util');
const {parseReminder}=require('../core/reminders');
const {chatReminder}=require('../core/reminder-time');
const {todayUserMessages,writeDiary,fillMissingDays}=require('../core/diary');
const {localOnlyRequest}=require('../core/fileaccess');
const {startProactive}=require('../core/proactive');
const {runBackup,listBackups}=require('../core/backup');
const {hearClip}=require('../core/system-sound');
const {replayArtwork}=require('../core/artwork-replay');
const {deniesWeb}=require('../core/web');
const date=localDateKey(clock),fake=reply=>({chat:async()=>({reply}),hasUsable:()=>true});

test('改口不能拆成两件事，下午零点不能当成正午',()=>{
  for(const q of ['提醒我今天晚上8点，哦不，9点开会','明天早上八点提醒我吃饭，不是，九点出门','提醒我明天下午0点出门']){
    const r=chatReminder(q,null,clock);
    assert.ok(r?.error && !r.items && !r.dueAt,q);
  }
  assert.equal(chatReminder('明天上午8点提醒我带伞',null,clock)?.text,'带伞');
  assert.equal(chatReminder('提醒我明天下午三点开会，四点回家',null,clock).items.length,2);
});
test('常见的数字钟点后带分字，不把分记进事项',()=>{
  for(const q of ['明天上午8:30分提醒我开会','提醒我明天上午8：30分开会']){
    const r=chatReminder(q,null,clock);
    assert.equal(r?.text,'开会');
    assert.equal(r.dueAt,new Date(2026,11,31,8,30).toISOString());
  }
});
test('分别提醒时，独立的客套尾句不是第二件事，单独补时间也能带谢谢',()=>{
  for(const ending of ['，谢谢','，多谢！','，麻烦了']){
    const result=chatReminder('明早八点和九点分别提醒我喝水和吃饭'+ending,null,clock);
    assert.deepEqual(result.items?.map(item=>item.text),['喝水','吃饭']);
    assert.equal(chatReminder('明早八点'+ending,{id:'a',untimed:true,text:'喝水',dueAt:''},clock)?.updateId,'a');
  }
  assert.equal(chatReminder('明早八点提醒我说谢谢',null,clock).text,'说谢谢');
});

test('分钟单位后面是散步、工作或手术时不能把分字算进事项',()=>{
  for(const time of ['八点三十分','8:30分'])for(const task of ['散步','工作','手术复查']){
    assert.equal(chatReminder('提醒我明天'+time+task,null,clock)?.text,task);
  }
  for(const task of ['分散注意力','分工','分手','分发材料'])
    assert.equal(chatReminder('提醒我明天八点三十'+task,null,clock)?.text,task);
});

test('明确要求等确认后再设提醒，本地和模型建议都不能提前写入',t=>{
  const {s}=fixture(t);
  for(const end of ['先等我确认','等我同意再设','等我确认后再设置，谢谢']){
    const q='明天九点提醒我喝水，'+end;
    assert.ok(!chatReminder(q,null,clock)?.dueAt);
    assert.ok(!require('../core/intent').propose(s,{action:'remind',text:'喝水',when:'5分钟后'},q).timed);
  }
  assert.equal(chatReminder('明天九点提醒我确认行程',null,clock).text,'确认行程');
});

test('旧提醒解析器拒绝举例、非文字事项、未给钟点及已经过去的时间',async()=>{
  const ask=reply=>parseReminder(fake(reply),'请提醒我喝水',clock);
  const valid={isReminder:true,text:'喝水',dueAt:iso(1)};
  assert.equal(await ask('没有要求新增，例如 '+JSON.stringify(valid)),null);
  for(const patch of [{text:{subject:'喝水'}},{dueAt:'2026-12-31'},{dueAt:iso(0)},{dueAt:new Date(+clock-30000).toISOString()}])
    assert.equal(await ask(JSON.stringify({...valid,...patch})),null);
  assert.equal((await ask('\x60\x60\x60json\n'+JSON.stringify(valid)+'\n\x60\x60\x60')).text,'喝水');
});
test('明确禁用大模型或云端识别时只在本机处理，保留正常提问',()=>{
  for(const q of ['这份文件请不要使用大模型','别用大语言模型读这份文件','请勿调用任何大模型','禁止用云端大模型分析附件'])
    assert.ok(localOnlyRequest(q),q);
  assert.equal(localOnlyRequest('大模型能不能帮我看看文档'),false);
});
test('读链接和搜索后当句撤回，不继续访问；没有撤回的明确要求正常识别',()=>{
  for(const q of ['读一下 https://example.org ，算了，不看了','搜一下月亮，还是别搜了','请打开这个网页 https://example.org ，取消访问','帮我查天气，算了不查了'])
    assert.ok(deniesWeb(q),q);
  assert.equal(deniesWeb('帮我搜一下如何取消订阅'),false);
});
test('联网判断中引用的 JSON 示例不触发外部检索',async t=>{
  const {s}=fixture(t);
  const {api,requests}=searchStub(t,s,fake('不需要查。示例 {"need":true,"query":"月亮"}'));
  await api.collectWebSections('帮我搜一下月亮');
  assert.equal(requests.length,0);
});
test('主动消息说不想发时，引用的示例不会被投递',async t=>{
  const {s}=fixture(t),sent=[];
  const loop=startProactive(s,fake('我不想发。示例 {"wantToSpeak":true,"message":"例句"}'),m=>sent.push(m),quiet);
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.deepEqual(sent,[]);
});
test('独处和反思不把解释里的示例写进记忆',async t=>{
  const {s}=fixture(t);
  await require('../core/life').reflectLife(s,fake('不是我的打算。示例 {"thought":"凭空多出的想法"}'),clock);
  assert.ok(!s.emotion.life?.thought);
  const result=await require('../core/reflect').reflect(s,fake('没有新内容，比如 {"selfNote":"凭空多出的记录"}'),quiet);
  assert.equal(result,null);
  assert.notEqual(s.persona.selfNote,'凭空多出的记录');
});
test('自动日记明确选择跳过时，不采纳同时返回的模板正文',async t=>{
  const {s}=fixture(t);
  s.settings.diary={enabled:true,hour:0};
  const result=await writeDiary(s,fake('{"skip":true,"content":"示例文本"}'),clock,quiet);
  assert.equal(result.ok,false);assert.equal(s.getDiary(date),null);
  assert.equal(s.emotion.life.diaryRest.date,date);
});
test('未来对话不触发日记，历史计数仍保留已归档的正常聊天',t=>{
  const {s}=fixture(t);
  s.history.messages.push({role:'user',content:'还没发生',time:iso(1)});
  assert.equal(todayUserMessages(s,clock),1);
  s.history.dailyUsers={date,count:9,localOnly:1};
  assert.equal(todayUserMessages(s,clock),7);
});
test('改钟后未来日记不混进当前提示，也不挡住此前真正的缺页',t=>{
  const {s}=fixture(t);
  s.diary.entries=[{date:'2026-12-28',time:iso(-48),content:'旧日记'},
    {date:'2026-12-31',time:iso(24),content:'未来日记'}];
  const prompt=require('../core/prompt').buildDiaryPrompt(s,clock);
  assert.doesNotMatch(prompt,/未来日记/);assert.match(prompt,/旧日记/);
  assert.deepEqual(fillMissingDays(s,clock,quiet).filled,['2026-12-29']);
});
test('不存在的备份日期不会触发轮换，不把无关同名目录报告成备份',t=>{
  const {s}=fixture(t);
  s.settings.backup={enabled:true,keep:1,mirror:false};
  assert.ok(runBackup(s,'2026-02-27',quiet).ok);
  assert.equal(runBackup(s,'2026-02-30',quiet).ok,false);
  fs.mkdirSync(path.join(s.dir,'备份','2026-02-28'));
  assert.deepEqual(listBackups(s),['2026-02-27']);
  assert.equal(runBackup(s,'2026-02-28',quiet,{overwrite:true}).ok,false);
});
test('画册重发不把改钟后的未来记录当作最新原画',async t=>{
  const {s}=fixture(t);
  s.history.messages=[{role:'assistant',content:'以后才画',time:iso(2),image:'图片/画-未来.png'}];
  const got=await replayArtwork(s,{topic:'',ref:'',day:''},null,clock);
  assert.match(got.reply,/没找到/);
});
test('声音发送确认期间暂停服务商，即使界面已确认也不能外发',async t=>{
  const {s}=fixture(t);
  let sent=0;
  const brain={isUsable:()=>!s.settings.providers[0].disabled,chat:async()=>{sent++;return {reply:'结果'};}};
  await assert.rejects(hearClip(s,brain,new Int16Array(128000),async()=>{s.settings.providers[0].disabled=true;return true;}));
  assert.equal(sent,0);
});
test('声音识别返回半截内容时不能冒充完整结果',async t=>{
  const {s}=fixture(t);
  const brain={isUsable:()=>true,chat:async(_m,_s,o)=>{o.reportRequest?.({outputLimit:true});return {reply:'还有半句'};}};
  await assert.rejects(hearClip(s,brain,new Int16Array(128000),async()=>true),/完整|截断/);
});
test('声音确认时隐藏或最小化再回来，旧授权失效且撤下监听',async t=>{
  const {s}=fixture(t),handlers={};
  const win=new (require('node:events').EventEmitter)();
  Object.assign(win,{isVisible:()=>true,isMinimized:()=>false,isDestroyed:()=>false});
  let event,sent=0;
  require('../ipc/sound').registerSound({store:s,getWin:()=>win,session:{setDisplayMediaRequestHandler(){}},
    handleIPC:(name,fn)=>{handlers[name]=fn;},brain:{isUsable:()=>true,chat:async()=>{sent++;return {reply:'听到了'};}},
    dialog:{showMessageBox:async()=>{if(event)win.emit(event);return {response:0};}}});
  for(event of ['hide','minimize',null]){
    const result=await handlers['sound-clip']({},new Int16Array(128000));
    if(event)assert.equal(result.canceled,true);
    else assert.equal(result.reply,'听到了');
    assert.deepEqual(win.eventNames(),[]);
  }
  assert.equal(sent,1);
});
test('刚才的画只隔几分钟，即使跨午夜也能找到原记录',async t=>{
  const {s}=fixture(t);
  const now=new Date(2026,11,30,0,4);
  s.history.messages=[{role:'assistant',content:'小鸟',time:new Date(+now-8*60000).toISOString(),image:'图片/画-小鸟.png'}];
  const got=await replayArtwork(s,{day:'刚才'},null,now);
  assert.match(got.reply,/找到了2026-12-29/);
  assert.match((await replayArtwork(s,{day:'今天'},null,now)).reply,/没找到/);
});

test('调回早些时候，不拿自动补记覆盖同一天晚些时候的日记',async t=>{
  const {s}=fixture(t);
  s.settings.diary={enabled:true,hour:0};
  s.history.dailyUsers={date,count:20,localOnly:0};
  s.diary.entries=[{date,time:iso(-1),content:'早些的记录'},
    {date,time:iso(1),content:'晚些的记录',automatic:true,messageCount:1}];
  const prompt=require('../core/prompt').buildDiaryPrompt(s,clock);
  assert.match(prompt,/早些的记录/);assert.doesNotMatch(prompt,/晚些的记录/);
  let called=0;
  const result=await writeDiary(s,{chat:async()=>{called++;return {reply:'新内容'};}},clock,quiet);
  assert.equal(s.getDiary(date).content,'晚些的记录');
  assert.equal(called,0);assert.equal(result.ok,false);
});
test('日记里的结构化示例不覆盖已有内容，手动明确留白也不写入',async t=>{
  const {s}=fixture(t);
  const manual=reply=>writeDiary(s,fake(reply),clock,quiet,{force:true});
  assert.ok((await manual('今天风很轻。')).ok);
  await assert.rejects(manual('这只是格式示例 {"content":"样本"}'),/格式/);
  assert.equal((await manual('{"skip":true,"content":"模板"}')).ok,false);
  assert.equal(s.diary.entries.length,1);
  assert.equal(s.getDiary(date).content,'今天风很轻。');
});
test('提醒里的分字可能属于分钟，也可能属于事项；夜里两点不能排到下午',()=>{
  for(const [q,task] of [['8:30分享照片','分享照片'],['8:30分析报表','分析报表'],['8:30分开车','开车'],['8:30分开始上课','开始上课']]){
    const r=chatReminder('提醒我明天'+q,null,clock);
    assert.equal(r?.text,task,q);
  }
  for(const q of ['明天晚上两点','明晚三点','明天傍晚一点','明天晚上14:30']){
    assert.ok(chatReminder(q+'提醒我接人',null,clock)?.error,q);
  }
  assert.equal(new Date(chatReminder('明晚七点提醒我接人',null,clock).dueAt).getHours(),19);
});
