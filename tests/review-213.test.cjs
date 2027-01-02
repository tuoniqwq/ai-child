'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {fixture,clock,iso,quiet}=require('./scenario.cjs');
const {recallArchive,listHistoryMonths,readHistoryPage,releaseHistoryCache}=require('../core/historyview');
const {fillArchivedDiaryGaps}=require('../core/diary');
const {album,receipts,readAlbum}=require('../core/keepsakes');
const {localDateKey}=require('../core/util');
const {buildReflectPrompt,buildProactivePrompt}=require('../core/prompt');
const day=localDateKey(clock);
const row=(content,hours,archiveId)=>({role:'user',time:iso(hours),content,archiveId});

test('改钟后只召回发生过的聊天，翻历史仍能看到原文，时钟追上后免重建索引',async t=>{
  const {s}=fixture(t);
  s.history.messages=[row('风铃的来历',-3,'early'),row('风铃明年再装',1,'later')];
  s._archive([row('风铃在窗外',-26,'before'),row('风铃刚装上',2,'after')]);
  const search=()=>recallArchive(s,'风铃',new Set());
  assert.equal((await search()).length,2);
  assert.equal((await readHistoryPage(s,day.slice(0,7))).messages.length,4);
  t.mock.timers.tick(3*3600000);
  assert.equal((await search()).length,4);
});
test('已在模型窗口里的同编号消息换了对象，也不再次作为旧话发送',async t=>{
  const {s}=fixture(t),m=row('这个沙漏我修好了',-1,'sand');
  s.history.messages=[m];
  assert.deepEqual(await recallArchive(s,'沙漏',new Set([{...m}])),[]);
});
test('回拨后不把未来聊天送进普通对话、反思、主动消息、独处或当成原话证据',t=>{
  const {s}=fixture(t);
  s.history.messages=[row('已经发生的故事',-2,'old'),row('未来的故事',1,'later'),row('刚说的事情',0,'new')];
  const parts=[s.buildMessages('',clock),buildReflectPrompt(s,clock),buildProactivePrompt(s,clock),
    require('../core/comfort').recent(s,16,true),require('../core/continuity').evidenceRows(s)];
  for(const part of parts){
    assert.doesNotMatch(JSON.stringify(part),/未来的故事/);
    assert.match(JSON.stringify(part),/已经发生的故事/);
  }
  assert.equal(s.history.messages.length,3);
});
test('反思不能把改钟后的未来记录压进早期摘要或挪出历史',async t=>{
  const {s}=fixture(t);
  s.history.messages=[row('稍后才会出现的文字',2,'future'),
    ...Array.from({length:420},(_,i)=>row('以前的聊天'+i,-1,'past'+i))];
  const calls=[];
  await require('../core/reflect').reflect(s,{chat:async messages=>{
    calls.push(messages[0].content);
    return {reply:calls.length===1?'{}':'早期摘要'};
  }},quiet);
  assert.doesNotMatch(calls.join(''),/稍后才会出现的文字/);
  assert.equal(s.history.messages[0].archiveId,'future');
});
test('同一天晚些时候的画和日记暂不进相册、完成记录和统计，纯日期旧日记仍能显示',async t=>{
  const {s,home}=fixture(t);
  s.history.messages=[{role:'assistant',time:iso(1),image:'图片/画-风铃.png'}];
  s.diary.entries=[{date:day,time:iso(2),content:'还没写'}];
  const cards=()=>album(s,home.state,[],clock);
  assert.equal(cards().length,0);
  assert.deepEqual(receipts(s,home.state,clock),[]);
  assert.equal((await readAlbum(s,home,true)).counts.art,0);
  s.diary.entries.push({date:day,content:'旧版'});
  assert.equal(cards().length,1);
  assert.equal(receipts(s,home.state,clock).length,1);
  t.mock.timers.tick(3*3600000);
  assert.equal((await readAlbum(s,home)).cards.length,3);
});
test('旧档临时读不到时不写假空白，重试后只补确实没互动的日子',async t=>{
  const {s}=fixture(t);
  s.diary.entries=[{date:'2026-12-27',time:iso(-72),content:'日记'}];
  s._archive([row('那天聊了天',-24,'entry')]);
  const open=fs.promises.open;
  const mock=t.mock.method(fs.promises,'open',async(name,...rest)=>{
    if(path.basename(name)==='2026-12.md')throw Object.assign(Error('模拟文件被占用'),{code:'EBUSY'});
    return open(name,...rest);
  });
  await assert.rejects(fillArchivedDiaryGaps(s,clock,quiet),/归档/);
  assert.equal(s.diary.entries.length,1);
  mock.mock.restore();
  assert.deepEqual((await fillArchivedDiaryGaps(s,clock,quiet)).filled,['2026-12-28']);
});
test('等归档期间换了存档，不能把上一份的缺页结论写给下一份',async t=>{
  const {s}=fixture(t);
  s.diary.entries=[{date:'2026-12-27',time:iso(-72),content:'旧日记'}];
  const pending=fillArchivedDiaryGaps(s,clock,quiet);
  s.diary={entries:[{date:'2026-12-26',time:iso(-96),content:'另一份日记'}]};
  assert.deepEqual((await pending).filled,[]);
  assert.equal(s.diary.entries.length,1);
});
test('跨月检索的稀疏、密集和零命中与省内存模式一致，缓存释放后仍可翻旧页',async t=>{
  const {s}=fixture(t);
  s.history.messages=[];
  for(let i=0;i<5;i++) s._archive(Array.from({length:180},(_,j)=>
    row('纸船'+i+'月'+j+(i===4 && j===5?'柠檬灯塔':''),-31*24*i-1,'msg-'+i+'-'+j)));
  async function search(){
    const found=[];
    for(const term of ['纸船','柠檬灯塔','海底隧道','灯塔纸船','海底隧道'])found.push(await recallArchive(s,term,new Set()));
    return found;
  }
  const normal=await search();
  assert.deepEqual(normal.map(a=>a.length),[4,1,0,4,0]);
  assert.match(normal[3][0],/柠檬灯塔/);
  const months=await listHistoryMonths(s);
  assert.equal(months.length,5);
  s.settings.lowMemory=true;
  releaseHistoryCache(s);
  const first=await readHistoryPage(s,months[0],null,3);
  assert.deepEqual(await search(),normal);
  assert.deepEqual((await readHistoryPage(s,months[0],first.nextCursor,3)).messages.map(m=>m.content),['纸船0月174','纸船0月175','纸船0月176']);
});

test('还没到记录时间的画题不进入建议或自动排期，时间追上后可正常选择',t=>{
  const {s,home}=fixture(t);
  const idea={role:'assistant',time:iso(1),content:'我想画一只小鸟。',archiveId:'bird'};
  s.history.messages.push(idea);
  const {mayScheduleDrawing}=require('../core/image');
  assert.equal(home.getWishes().suggestions.length,0);
  assert.equal(mayScheduleDrawing(s,'小鸟',idea.time,clock),false);
  t.mock.timers.tick(3600000);
  assert.equal(home.getWishes().suggestions[0].subject,'小鸟');
  assert.equal(mayScheduleDrawing(s,'小鸟',idea.time,new Date()),true);
});
test('历史顺序和实际时间不同，不能让同题旧画盖住真正交付的画',t=>{
  const {s,home}=fixture(t);
  const idea={role:'assistant',time:iso(-3),content:'我想画一只小鸟。',archiveId:'bird'};
  s.history.messages=[idea];
  home.pin('bird');
  const pic={role:'assistant',drawingSubject:'小鸟',time:iso(-1),image:'图片/画-本次.png'};
  s.history.messages.push(pic,{...pic,time:iso(-4),image:'图片/画-过去.png'});
  home.reconcileWishes();
  assert.equal(home.state.wishes[0].image,pic.image);
  assert.equal(s.history.messages.at(-1).image,'图片/画-过去.png');
});

test('调早时间撤画只处理当时已有的队列，不移除后来同题的画',t=>{
  const {s,home}=fixture(t);
  const {stopDrawingWish}=require('../core/proactive');
  const future={subject:'小鸟',started:iso(1),rel:'图片/画-明天.png'};
  s.emotion.undeliveredDrawing=future;
  s.emotion.pausedDrawings=[{...future,started:iso(-2),rel:'图片/画-昨天.png'},{...future,rel:'图片/画-后来.png'}];
  assert.equal(stopDrawingWish(s,'别画小鸟了',null,clock,home),true);
  assert.deepEqual(s.emotion.undeliveredDrawing,future);
  assert.deepEqual(s.emotion.pausedDrawings.map(x=>x.rel),['图片/画-后来.png']);
});

test('同题的未来图片不能提前把心愿勾成完成，也不影响后来的实际交付',t=>{
  const {s,home}=fixture(t);
  const idea={role:'assistant',time:iso(-3),content:'我想画一只小鸟。',archiveId:'bird'};
  const picture={role:'assistant',image:'图片/画-风铃.png',drawingSubject:'小鸟',time:iso(2)};
  s.history.messages=[idea,picture];
  home.pin(idea.archiveId);
  assert.equal(home.state.wishes[0].status,'waiting');
  home.reconcileWishes();
  assert.equal(home.state.wishes[0].status,'waiting');
  s.history.messages.unshift({...picture,time:iso(-1),image:'图片/画-鸟.png'});
  home.reconcileWishes();
  assert.equal(home.state.wishes[0].image,'图片/画-鸟.png');
});
test('省内存模式切换月份、相册、定位和回忆能共用缓存，追加归档后全部按新版本读取',async t=>{
  const {s,home}=fixture(t);
  const {locateHistoryMessage}=require('../core/historyview');
  s.history.messages=[];
  s.settings.lowMemory=true;
  const art=n=>({role:'assistant',image:'图片/画-'+n+'.png',drawingSubject:'海星',content:'海星',time:iso(-n),archiveId:'a'+n});
  s._archive([row('海风吹过',-3,'wind'),art(2)]);
  const original=fs.promises.open;
  let opens=0;
  t.mock.method(fs.promises,'open',(...args)=>{opens++;return original(...args);});
  const [month]=await listHistoryMonths(s);
  const count=opens;
  assert.equal((await readAlbum(s,home)).cards.length,1);
  assert.equal(opens,count);
  assert.equal((await recallArchive(s,'海风',new Set())).length,1);
  assert.equal((await locateHistoryMessage(s,{id:'a2',time:iso(-2)})).month,month);
  const before=opens;
  assert.equal((await recallArchive(s,'海风',new Set())).length,1);
  assert.equal(opens,before);
  s._archive([art(1),row('海风吹过树梢',-1,'wind2')]);
  assert.equal((await readAlbum(s,home,true)).counts.art,2);
  assert.equal((await recallArchive(s,'海风',new Set())).length,2);
  assert.equal((await readHistoryPage(s,month)).messages.length,4);
});
test('仅本机聊天不会触发反思，倒序扫描只检查尚未反思的用户轮次',t=>{
  const {s}=fixture(t);
  s.settings.reflectEvery=2;
  Object.assign(s.emotion,{totalMessages:5,reflectedCount:3});
  s.history.messages=[row('已有记录',-3,'old'),{...row('私密',-2,'private'),localOnly:true},
    {role:'assistant',content:'答复',time:iso(-2)},{...row('仅本机',-1,'local'),localOnly:true}];
  assert.equal(s.needsReflect(),false);
  s.history.messages[1].localOnly=false;
  assert.equal(s.needsReflect(),true);
});

test('时钟追上已经分享的画，不用重启也能补记，避免重复尝试',t=>{
  const {s,home}=fixture(t);
  s.history.messages=[
    {role:'assistant',time:iso(-3),content:'我想画一只小鸟。',archiveId:'bird'},
    {role:'assistant',image:'图片/画-小鸟.png',drawingSubject:'小鸟',time:iso(1)}];
  assert.equal(home.pin('bird').wishes[0].status,'waiting');
  t.mock.timers.tick(3600000);
  assert.equal(home.nextWish(new Date()),null);
  assert.equal(home.getWishes().wishes[0].status,'finished');
});
