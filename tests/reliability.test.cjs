'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory'), {Workshop}=require('../core/workshop');
const {Brain}=require('../core/brain');
const {reflect,createReflectLoop}=require('../core/reflect');
const {reflectLife,dueJobs}=require('../core/life');
const {localDateKey}=require('../core/util');
const {createChatCommands}=require('../core/chat-commands');
const {chatReminder}=require('../core/reminder-time');
const story=require('../core/story'), prompts=require('../core/prompt');
const clock=new Date(2026,11,30,14,0);
const at=h=>new Date(+clock+h*3600000);
const iso=h=>at(h).toISOString();
const quiet=()=>{};

function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now:+clock});
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-check-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-check-') && !fs.lstatSync(dir).isSymbolicLink());
    assert.equal(fs.realpathSync(dir),dir);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const s=new MemoryStore(dir);
  Object.assign(s.settings,{active:'fake',providers:[{id:'fake',baseUrl:'http://127.0.0.1:1/v1',model:'fixture'}],
    routes:{},reflectEvery:5,proactive:true,quiet:{enabled:false},web:{enabled:true,autonomous:true,maxAutonomousPerDay:5},
    comfort:{enabled:true,limited:false,flags:{room:true,growth:true,interest:true,mood:true,thought:true,outreach:true}}});
  Object.assign(s.emotion,{totalMessages:7,lastInteraction:iso(-3)});
  s.history.messages=[{role:'user',content:'想看看鸟儿怎么飞',time:iso(-3)}];
  const home=new Workshop(s);
  return {s,home,ask:q=>createChatCommands(s,()=>3000,home).localAnswer(q).localReply};
}
// 保留服务商选择、预算预留、降级、请求裁剪和响应解析，只替换网络边界。
function offline(t,s,reply,usage) {
  const calls=[];
  t.mock.method(global,'fetch',async(_url,opt)=>{
    calls.push(JSON.parse(opt.body));
    const value=typeof reply==='function'?reply(calls.at(-1)):reply;
    return Response.json({choices:[{message:{content:JSON.stringify(value)}}],usage});
  });
  return {brain:new Brain(s),calls};
}
function searchStub(t,s,brain) {
  const web=require('../core/web'),requests=[],file=require.resolve('../ipc/web'),cached=require.cache[file];
  t.mock.method(web,'searchWeb',async query=>{requests.push(query);return {ok:false,reason:'模拟'};});
  delete require.cache[file];
  t.after(()=>{delete require.cache[file];if(cached)require.cache[file]=cached;});
  return {requests,api:require(file).createWeb({store:s,brain,notifyNote:quiet})};
}
test('自主选题与搜索两端均过滤个人身份和医疗信息，普通公共问题可用',async t=>{
  const {s}=fixture(t);
  let query;
  const {brain,calls}=offline(t,s,()=>({need:true,query}));
  const {requests,api}=searchStub(t,s,brain);
  for(query of ['我妈妈叫王小样','张小样的病历','我的QQ是12345','我住在样例小区','鸟为什么迁徙']) {
    delete s.emotion.lastWebTry;
    s.emotion.life={interest:{text:query,time:iso(-1)},question:{text:query,time:iso(-1)}};
    await api.tryAutonomousWeb(clock);
  }
  assert.deepEqual(requests,['鸟为什么迁徙']);
  assert.doesNotMatch(JSON.stringify(calls),/王小样|张小样|12345|样例小区/);
});
test('计划支持中文标点，旧的不合格计划出队且不消耗次数，不阻塞下一条',async t=>{
  const {s,home}=fixture(t),{requests,api}=searchStub(t,s);
  story.change(home,'plan',{subject:'小鸟，站在窗台上',web:true});
  assert.throws(()=>story.change(home,'plan',{subject:'我的QQ是12345',web:true}),/公开|隐私/);
  const old={...s.story.plans[0],id:'legacy',subject:'我的QQ是12345'};
  s.story.plans.unshift(old);
  await api.tryAutonomousWeb(clock,story.research(home));
  assert.equal(s.story.plans[0].stage,'failed');
  assert.equal(s.emotion.webAutonomous?.count||0,0);
  assert.ok(!s.emotion.lastWebTry);
  await api.tryAutonomousWeb(clock,story.research(home));
  assert.equal(requests.length,1);assert.match(requests[0],/小鸟.*窗台/);
});
test('否定、假设和引文里的承诺不能复活，完整的新承诺仍可兑现',async t=>{
  const {s}=fixture(t),text='画一只小鸟',p={text,by:'child',dueAt:iso(2)};
  s.addPromises([p],at(-5));
  require('../core/proactive').stopDrawingWish(s,'不用画小鸟了',null,at(-4));
  let quote;
  const {brain}=offline(t,s,()=>({pendingPromises:[{...p,quote}]}));
  for(const content of ['我没有说过“我答应画一只小鸟”。','如果我会画一只小鸟就好了','你举的例子是「我保证画一只小鸟」','我没答应画一只小鸟']) {
    quote=content.match(/(?:我答应|我会|我保证|答应)画一只小鸟/)[0];
    s.history.messages.push({role:'assistant',time:iso(-1),content});
    await reflect(s,brain,quiet);
    assert.equal(s.promises.items.length,1,content);
    s.history.messages.pop();
  }
  quote='我重新答应画一只小鸟';
  s.history.messages.push({role:'assistant',time:iso(-1),content:quote});
  await reflect(s,brain,quiet);
  assert.equal(s.promises.items.length,2);
});
test('未钉住的约定可查询，正常分享后跨过 2000 条记录并重启也不再调度',async t=>{
  const {s,ask}=fixture(t);
  s.addPromises([{text:'画一只小鸟',by:'child',dueAt:iso(-1)}],at(-5));
  assert.match(ask('小鸟画好了吗'),/约定|答应/);
  assert.match(ask('你还有哪些画没画完'),/小鸟/);
  await s.addChatMessage('assistant','看，小鸟',{drawingSubject:'小鸟',image:'图片/画-小鸟.png'});
  assert.equal(s.promises.items[0].done,true);
  const rows=Array.from({length:2000},(_,i)=>({role:i%2?'user':'assistant',time:iso(0),content:'模拟聊天'+i}));
  s.history.messages.push(...rows);
  s.addMessage('assistant','后来又聊了一会');
  const saved=new MemoryStore(s.dir),home=new Workshop(saved);
  assert.ok(!saved.history.messages.some(m=>m.image));
  assert.equal(saved.duePromises(clock).length,0);
  assert.match(createChatCommands(saved,()=>100,home).localAnswer('小鸟画好了吗').localReply,/完成|画好|兑现|分享/);
  saved.settings=s.settings;saved.settings.image={enabled:true,autonomous:true,maxPerDay:3};
  saved.emotion.lastInteraction=iso(-3);
  const jobs=[];
  const loop=require('../core/proactive').startProactive(saved,offline(t,saved,{wantToSpeak:false}).brain,quiet,quiet,
    {tryDrawCue:async(_,subject)=>{jobs.push(subject);}});
  try {await loop.tickNow();} finally {loop.stop();}
  assert.ok(!jobs.includes('小鸟'));
});
test('成功落盘才结算画作与目标，不用旧画、重发或别人的约定冒领',t=>{
  const {s,home}=fixture(t);
  story.change(home,'goal',{op:'start',kind:'drawing',target:7},at(-1));
  const image={drawingSubject:'小鸟',image:'图片/画-测试.png'},p={text:'画一只小鸟',dueAt:iso(2)};
  s.addPromises([{...p,by:'user'},{...p,by:'child'}],at(-1));
  s.addMessage('assistant','重发',{...image,localOnly:true});
  assert.ok(s.promises.items.every(p=>!p.done));
  const save=t.mock.method(s,'saveHistory',()=>{throw Error('模拟写入失败');});
  assert.throws(()=>s.addMessage('assistant','画好了',image),/模拟写入失败/);
  assert.ok(s.promises.items.every(p=>!p.done));assert.deepEqual(s.story.goal.days,[]);
  save.mock.restore();
  s.addMessage('assistant','画好了',image);
  assert.deepEqual(s.story.goal.days,[localDateKey(clock)]);
  story.change(home,'goal',{op:'pause'},at(0.001));
  story.change(home,'goal',{op:'resume'},at(0.002));
  assert.deepEqual(s.story.goal.days,[localDateKey(clock)]);
  assert.deepEqual(s.promises.items.map(p=>p.done),[false,true]);
});
test('解决记忆冲突后重启，再次反思不会把已否认的说法写回两份档案',async t=>{
  const {s,home}=fixture(t);
  s.addFact('用户住在杭州');s.addFact('用户住在上海');s.addProfileNotes(['用户住在杭州']);
  story.change(home,'resolve',{...story.view(home).conflicts[0],keep:'b'});
  const saved=new MemoryStore(s.dir);saved.settings=s.settings;
  await reflect(saved,offline(t,saved,{newMemories:[{content:'用户住在杭州'}],profileNotes:['用户住在杭州。']}).brain,quiet);
  assert.deepEqual(saved.memory.facts.map(x=>x.content),['用户住在上海']);
  assert.deepEqual(saved.profile.notes,[]);
});
test('暂停记忆服务和连续网络错误都保留进度，恢复后再处理',async t=>{
  const {s}=fixture(t);
  let fail=true;
  const {brain,calls}=offline(t,s,()=>{if(fail)throw Error('模拟断网');return {};});
  const run=createReflectLoop(s,brain,quiet);
  s.settings.routes.memory=[];
  await run();await run();assert.equal(calls.length,0);
  delete s.settings.routes.memory;
  for(let i=1;i<=2;i++) {await run();t.mock.timers.setTime(+at(i));}
  assert.equal(calls.length,2);
  assert.equal(s.emotion.reflectedCount,0);
  fail=false;await run();
  assert.equal(s.emotion.reflectedCount,s.emotion.totalMessages);
});

test('涉及两个人的同一动作不拆成半句话，明确的两个任务可以配对',()=>{
  for(const q of ['明早八点和九点分别提醒我给小明和小红打电话','明早八点和九点分别提醒我给小明、小红打电话','提醒我明天上午八点和九点分别联系小红和小明'])
    assert.match(chatReminder(q,null,clock)?.error || '',/没有保存/);
  for(const task of ['去和平公园','跟进工作','和家人通话'])
    assert.deepEqual(chatReminder('明早八点和九点分别提醒我喝水、'+task,null,clock).items.map(x=>x.text),['喝水',task]);
});
test('夜间跨日含糊时整批不写，明确次日或后天时可跨年',()=>{
  for(const q of ['明晚十点和凌晨一点分别提醒我睡觉和起床','提醒我明晚十点出门，凌晨一点回家','明晚十点和01:00提醒我喝水','明晚十点和一点分别提醒我睡觉和起床'])
    assert.match(chatReminder(q,null,clock)?.error || '',/次日|第二天|日期/);
  for(const q of ['明晚十点和后天凌晨一点分别提醒我出门和回家','提醒我明晚十点出门，次日凌晨一点回家']) {
    const rows=chatReminder(q,null,clock).items;
    assert.deepEqual(rows.map(x=>x.dueAt),[iso(32),iso(35)]);
  }
});
test('非流式反思通过真实请求降级，响应夹带的增强字段不得写回',async t=>{
  const {s}=fixture(t);
  Object.assign(s.settings.comfort,{limited:true,budget:200});
  s.emotion.life={changes:[{text:'学会了画画',time:iso(-1)}]};
  const {brain,calls}=offline(t,s,{mood:'开心',alsoFeeling:'紧张',impact:'短暂'});
  await reflect(s,brain,quiet);
  assert.equal(calls.length,1);
  assert.doesNotMatch(calls[0].messages[0].content,/alsoFeeling|学会了画画/);
  assert.equal(require('../core/inner-life').current(s),'开心');
  assert.equal(require('../core/comfort').spent(s),0);
});
test('用完最后一笔预算仍能保存本轮自选方向和兴趣目标，之后停用增强',async t=>{
  const {s,home}=fixture(t);
  story.change(home,'goal',{op:'start',kind:'interest',target:7},at(-1));
  Object.assign(s.settings.comfort,{limited:true,budget:9000});
  const {brain,calls}=offline(t,s,{growth:'新想法',direction:'开始',aim:'画鸟',motive:'喜欢',interest:'纸飞机',question:'纸飞机怎么飞'},{total_tokens:9000});
  await reflectLife(s,brain,clock);
  assert.match(calls[0].messages[0].content,/direction/);
  assert.equal(s.emotion.life.pursuit?.text,'画鸟');
  assert.equal(s.emotion.life.question?.text,'纸飞机怎么飞');
  assert.deepEqual(s.story.goal.days,[localDateKey(clock)]);
  assert.deepEqual(dueJobs(s,clock),[]);
});
test('无聊天也能回顾真实留画，空结果不反复唤醒，有新活动仍遵守间隔',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  s.emotion.life={growth:{time:iso(-30),count:7,text:'学颜色'},pursuit:{time:iso(-40),text:'画小鸟',why:'喜欢'},
    sketches:[{image:'图片/画-模拟.png',time:iso(-20)}]};
  await reflectLife(s,brain,clock);
  assert.match(calls[0].messages[0].content,/"review"/);
  assert.ok(!dueJobs(s,at(13)).includes('growth'));
  s.lastSharedArt=iso(1);
  assert.ok(!dueJobs(s,at(2)).includes('growth'));
  assert.ok(dueJobs(s,at(13)).includes('growth'));
});
test('只截取“打算休息”也不能把用户的拒绝算作深度情绪证据',async t=>{
  const {s}=fixture(t);
  s.history.messages[0].content='我不想去画画，打算休息';
  await reflect(s,offline(t,s,{mood:'难过',impact:'较深',moodQuote:'打算休息'}).brain,quiet);
  assert.equal(s.emotion.life.feelings.at(-1).level,'普通');
});

test('复盘区分问时间与问建议，容忍午夜误差，提醒按当次实际记录判断',t=>{
  const {s}=fixture(t);
  function audit(q,a,time=clock) {
    s.history.messages=[{role:'user',time:new Date(+time-5000).toISOString(),content:q},
      {role:'assistant',time:time.toISOString(),content:a}];
    return story.audit(s,time).join('');
  }
  assert.doesNotMatch(audit('明天几点去合适？','先看看天气吧'),/钟点/);
  assert.match(audit('现在几点？','还早呢'),/钟点/);
  assert.doesNotMatch(audit('现在几点？','现在是23:59',at(10)),/不符/);
  assert.match(audit('现在几点？','现在是08:05'),/不符/);
  const check=()=>audit('一小时后提醒我喝水','已经设好提醒');
  s.reminders.items=[{text:'吃饭',createdAt:iso(-2),done:false}];
  assert.match(check(),/待办/);
  s.reminders.items=[{text:'喝水',createdAt:iso(0),done:true}];
  assert.doesNotMatch(check(),/待办/);
});
test('否定表情覆盖聊天、心情与单词判断，保留原有负面词义',()=>{
  const a=require('../core/avatar');
  assert.notEqual(a.expressionForText('我不喜欢下雨'),'happy');
  assert.notEqual(a.expressionForText('我一点也不想睡'),'sleepy');
  assert.notEqual(a.expressionForMood('我不再不开心了'),'sad');
  for(const token of ['not shy','not sleepy','不困','isn’t surprised']) assert.equal(a.expressionFromToken(token),null);
  assert.equal(a.expressionFromToken('not happy'),'sad');
  assert.equal(a.expressionFromToken('不开心'),'sad');
});
test('同日手写多篇之后自动补记，重启和 Markdown 中原文都在',async t=>{
  const {s}=fixture(t),diary=require('../core/diary'),day=localDateKey(clock);
  s.settings.diary={enabled:true,hour:0};s.history.dailyUsers={date:day,count:2};
  const titles=['早上的第一篇','自己写的第二篇','晚上的补记'];
  let i=0;
  const {brain}=offline(t,s,()=>({content:titles[i++]}));
  for(let n=0;n<2;n++) await diary.writeDiary(s,brain,clock,quiet,{force:true});
  s.history.dailyUsers.count=13;
  await diary.writeDiary(s,brain,clock,quiet);
  assert.deepEqual(new MemoryStore(s.dir).diary.entries.map(x=>x.content),titles);
  const md=fs.readFileSync(path.join(s.dir,'日记',day+'.md'),'utf8');
  for(const line of titles) assert.ok(md.includes(line));
  assert.equal(diary.diaryPlan(s,clock).write,null);
});
test('没有增强余额时各类后台提示都保留基本性格，不夹带额外心情或短语',t=>{
  const {s}=fixture(t),inner=require('../core/inner-life');
  inner.observe(s,'开心',clock,{alsoFeeling:'惆怅'});
  s.story={voice:true,plans:[],snapshots:[{day:localDateKey(clock),saying:'红豆小纸船'}]};
  assert.match(story.promptLines(s,clock).join(''),/红豆小纸船/);
  Object.assign(s.settings.comfort,{limited:true,budget:0});
  assert.match(inner.current(s),/惆怅/);
  for(const fn of [prompts.buildDrawTopicPrompt,prompts.buildDiaryPrompt,prompts.buildProactivePrompt]) {
    const text=fn(s,clock);
    assert.match(text,/开心/);assert.doesNotMatch(text,/惆怅/);
  }
  assert.doesNotMatch(story.promptLines(s,clock).join(''),/红豆小纸船/);
});

test('先发画、后反思提取原话，画作仍能对上约定，旧作品不能抵扣新约定',async t=>{
  const {s}=fixture(t);
  const quote='我答应画一只小鸟';
  s.history.messages.push({role:'assistant',time:iso(-2),content:quote},
    {role:'assistant',time:iso(-1),content:'画好了',drawingSubject:'小鸟',image:'图片/画-第一张.png'});
  await reflect(s,offline(t,s,{pendingPromises:[{by:'child',quote,text:'画一只小鸟',dueAt:iso(2)}]}).brain,quiet);
  assert.equal(s.promises.items[0]?.finishedAt,iso(-1));
  s.addPromises([{text:'画一只小鸟',dueAt:iso(2)}]);
  const saved=new MemoryStore(s.dir);
  new Workshop(saved);
  assert.deepEqual(saved.promises.items.map(p=>p.done),[true,false]);
});
test('画作已发出但约定写盘失败，恢复后只补状态，不重复分享',t=>{
  const {s,home}=fixture(t);
  s.addPromises([{text:'画一只小鸟',dueAt:iso(1)}],at(-3));
  const failure=t.mock.method(s,'savePromises',()=>{throw Error('模拟磁盘忙');});
  const image={image:'图片/画-第一张.png',drawingSubject:'小鸟'};
  s.addMessage('assistant','分享',image);
  assert.equal(s.promises.items[0].done,false);
  failure.mock.restore();
  assert.equal(home.syncDelivery(),true);
  assert.equal(new MemoryStore(s.dir).promises.items[0].done,true);
  assert.equal(s.history.messages.filter(m=>m.image).length,1);
});
test('独处请求途中关掉成长开关，已经发出的内容也不采纳',async t=>{
  const {s}=fixture(t);
  await reflectLife(s,offline(t,s,()=>{
    s.settings.comfort.flags.growth=false;
    return {growth:'想养花',direction:'开始',aim:'种花',motive:'喜欢'};
  }).brain,clock);
  assert.equal(s.emotion.life.pursuit,undefined);
  assert.equal(s.emotion.life.growth,undefined);
});
