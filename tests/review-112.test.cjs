const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {Workshop}=require('../core/workshop');
const {readAlbum}=require('../core/keepsakes');
const {albumSummary,matchQuery,queryLife}=require('../core/life-queries');
const {drawingInquiry,recentArtwork,looksLikeDrawAsk,mayScheduleDrawing}=require('../core/image');
const {backgroundRows}=require('../core/file-context');
const {localOnlyRequest}=require('../core/fileaccess');
const {recallArchive}=require('../core/historyview');
const {reminisce}=require('../core/life-links');
const {startProactive}=require('../core/proactive');
const {localRoomAnswer,roomScene}=require('../core/room');
const {localDateKey}=require('../core/util');
const before=minutes=>new Date(Date.now()-minutes*60000).toISOString();
function fixture(t) {
  const root=os.tmpdir(), dir=fs.mkdtempSync(path.join(root,'child-review-112-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-review-112-'));
    assert.ok(!fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const store=new MemoryStore(dir);
  store.settings.proactive=true;
  store.settings.quiet={enabled:false};
  store.settings.image={enabled:true,autonomous:true};
  store.settings.comfort={enabled:true,flags:{room:true,interest:true,recall:true,outreach:true}};
  store.emotion.lastInteraction=before(300);
  return {store,home:new Workshop(store)};
}
const bird=()=>({role:'assistant',image:'图片/像素画-20260501-120000.png',time:before(10080),drawingSubject:'小鸟',content:'一只小鸟。'});
const idea=()=>({role:'assistant',content:'我想画一只小鸟。',time:before(300)});

test('仅本机内容可在本机查看，后续对话、后台选题、归档召回不带原文',async t=>{
  const {store}=fixture(t);
  for(const s of ['只在本机查一下','不要发给模型','仅限本地','别调用API','不需要联网','不要使用云端模型'])
    assert.ok(localOnlyRequest(s),s);
  store.addMessage('user','只在本机，暮雨隐私样本',{localOnly:true});
  store.addMessage('assistant','暮雨私密答复',{localOnly:true});
  store.addMessage('user','看看窗外');
  assert.match(store.history.messages[0].content,/暮雨/);
  assert.doesNotMatch(JSON.stringify(store._chatWindow('').messages),/暮雨/);
  assert.doesNotMatch(JSON.stringify(backgroundRows(store.history.messages)),/暮雨/);
  assert.deepEqual(await recallArchive(store,'暮雨'),[]);
  store._archive(store.history.messages);
  store.history.messages=[];
  assert.deepEqual(await recallArchive(store,'暮雨'),[]);
});
test('画作进度、评价和创作的用词重叠时，只有明确创作要求才直达绘图',()=>{
  for(const s of ['我让你画一只小鸟，画完了吗？','之前让你给我画一只小鸟，进度怎么样了？','上次说要画的小鸟，画好了吗？','昨天让你画一只小鸟，画好了吗？','那只小鸟画好了没？']){
    assert.deepEqual(matchQuery(s),{kind:'progress',topic:'小鸟'},s);
    assert.equal(looksLikeDrawAsk(s),false,s);
  }
  const review='那幅小鸟画得怎么样？';
  assert.deepEqual(matchQuery('小满，之前让你画一只小鸟，画完了吗？','小满'),{kind:'progress',topic:'小鸟'});
  assert.equal(drawingInquiry('那幅小鸟画得不错！'),null);
  assert.equal(matchQuery(review),null);
  assert.equal(drawingInquiry(review).kind,'review');
  assert.equal(recentArtwork(review,[bird(),{...bird(),drawingSubject:'小猫',image:'图片/画-2.png'}]).drawingSubject,'小鸟');
  for(const s of [review,'他说想让你画一只小鸟','我让你画一只小鸟，后来呢？']) assert.equal(looksLikeDrawAsk(s),false,s);
  for(const s of ['帮我画一只小鸟','你能画一只猫吗','画图：昨天的月亮']) assert.ok(looksLikeDrawAsk(s),s);
});
test('展示仍限 12 条，查询可找到第 13 条新心愿，不能拿旧画充数',t=>{
  const {store,home}=fixture(t);
  store.history.messages=[bird(),idea(),...Array.from({length:12},(_,i)=>({...idea(),content:'我想画一朵花'+i+'。'}))];
  assert.equal(home.getWishes().suggestions.length,12);
  const text='我让你画一只小鸟，画完了吗？';
  assert.match(queryLife(store,home,matchQuery(text),text),/小鸟.*还没查到/);
});
test('同题近期聊天不能绕过已失败的心愿、暂停、尝试上限和半小时冷却',async t=>{
  const {store,home}=fixture(t),row=idea(),now=new Date();
  store.history.messages=[row];
  const wish={id:'one',status:'failed',subject:'小鸟',quote:row.content,time:row.time,failedAt:before(40),failures:2};
  home.commit({...home.state,wishes:[wish]});
  store.emotion.lastDrawTry=before(42);
  store.emotion.drawFormatRetry='小鸟';
  const subjects=[];
  const loop=startProactive(store,{hasUsable:()=>true,chat:async()=>({reply:'SILENT'})},()=>{},()=>{},
    {tryDrawCue:async(_,subject)=>{subjects.push(subject);return null},nextDrawingWish:n=>home.nextWish(n)});
  try {await loop.tickNow()} finally {loop.stop()}
  assert.ok(!subjects.includes('小鸟'));
  assert.equal(home.nextWish(now),null);
  const commit=changes=>home.commit({...home.state,wishes:[{...wish,failures:1,...changes}]});
  commit({failedAt:before(29)});
  assert.equal(home.nextWish(now),null);
  commit({pausedUntil:+now+60000});
  assert.equal(home.nextWish(now),null);
  commit({});
  assert.equal(home.nextWish(now).subject,'小鸟');
  store.emotion.drawingFailures=[{time:row.time,failedAt:before(40),key:'小鸟',failures:2}];
  assert.equal(mayScheduleDrawing(store,'小鸟',row.time,now),false);
  assert.equal(mayScheduleDrawing(store,'小鸟',before(2),now),true);
});
test('一个月份读失败不能当空相册，读取恢复后摘要与列表一致',async t=>{
  const {store,home}=fixture(t);
  store._archive([bird()]);
  const open=fs.promises.open;
  const target=path.join(store.dir,'归档');
  try {
    fs.promises.open=async (p,...args)=>{
      if(path.dirname(p)===target) throw Object.assign(Error('模拟拒绝读取'),{code:'EACCES'});
      return open(p,...args);
    };
    assert.match((await readAlbum(store,home)).warning,/读不到/);
    assert.match(await albumSummary(store,home),/无法确认/);
    store.diary.entries=[{date:localDateKey(new Date()),content:'模拟日记'}];
    assert.match(await albumSummary(store,home),/读不到.*1 篇日记/);
  } finally {fs.promises.open=open}
  const summary=await readAlbum(store,home,true), full=await readAlbum(store,home);
  assert.equal(summary.warning,'');
  assert.equal(summary.cards,undefined);
  assert.equal(summary.counts.art,1);
  assert.equal(summary.latest,full.cards[0].date);
  assert.equal(Object.values(summary.counts).reduce((a,b)=>a+b),full.cards.length);
});
test('旧版附件后的画不进入回忆、相册和画作进度，归档后也一样',async t=>{
  const {store,home}=fixture(t);
  store.history.messages=[{role:'user',time:before(12000),content:'附件《旧文件.txt》\n旧资料'},bird()];
  assert.equal(reminisce(store,new Date()),null);
  assert.equal((await readAlbum(store,home)).cards.length,0);
  assert.match(queryLife(store,home,{kind:'progress',topic:'小鸟'},''),/没对上/);
  assert.equal(backgroundRows(store.history.messages,1)[0].drawingSubject,undefined);
  store._archive(store.history.messages);
  store.history.messages=[];
  assert.equal((await readAlbum(store,home)).cards.length,0);
});
test('孩子浇的水，用第一人称告诉用户，模型提示用第二人称',t=>{
  const {home}=fixture(t),now=new Date();
  home.tendPlant('plant',null,now);
  home.tendPlant('water',null,now,true);
  assert.match(localRoomAnswer('看看你的小屋',null,home.state.plant),/是我浇的/);
  assert.match(roomScene(now,home.state.plant),/是你在小屋浇的/);
});
test('时钟回拨后回忆仍受冷却限制，修正时间后 72 小时再开放',async t=>{
  const {store}=fixture(t);
  store.history.messages=[bird()];
  store.emotion.lastRecollection={text:'其他记录',time:before(-360)};
  assert.equal(reminisce(store,new Date()),null);
  store.settings.proactive=false;
  const loop=startProactive(store,{},()=>{},()=>{});
  try {await loop.tickNow()} finally {loop.stop()}
  const corrected=Date.parse(store.emotion.lastRecollection.time);
  assert.ok(corrected<=Date.now());
  assert.equal(reminisce(store,new Date(corrected+72*3600000-1)),null);
  assert.ok(reminisce(store,new Date(corrected+72*3600000)));
});
