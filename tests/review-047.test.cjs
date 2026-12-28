const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { runBackup } = require('../core/backup');
const { Workshop } = require('../core/workshop');
const { startProactive, stopDrawingWish } = require('../core/proactive');
const { readMentionedAttachment } = require('../core/fileaccess');
const { looksLikeWebAsk } = require('../core/web');
const { buildReflectPrompt } = require('../core/prompt');
const { Brain } = require('../core/brain');
const { estimateTokens } = require('../core/util');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'child-review-047-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return new MemoryStore(dir);
}
const fail=()=>{throw Error('模拟写盘失败');};

const { reflect } = require('../core/reflect');
const { writeDiary, fillMissingDays } = require('../core/diary');
const { localDateKey } = require('../core/util');
const { listHistoryMonths, readHistoryPage } = require('../core/historyview');
const quiet=()=>{};
const fake=reply=>({chat:async()=>({reply:JSON.stringify(reply)})});

test('备份发布后校验失败，保留当天旧备份',t=>{
  const s=fixture(t), day='2026-12-16';
  s.settings.backup={enabled:true,keep:1,mirror:false};s.saveSettings();
  const old=runBackup(s,day,quiet);
  assert.ok(old.ok);
  const rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(a,b)=>{
    rename(a,b);
    if(b===old.dest && path.basename(a).startsWith('.writing-')) fs.writeFileSync(path.join(b,'.ai-child-backup'),'0');
  });
  const result=runBackup(s,day,quiet,{overwrite:true});
  assert.equal(result.ok,false);assert.match(result.reason,/检查/);
  assert.equal(fs.readFileSync(path.join(old.dest,'.ai-child-backup'),'utf8'),'1');
});

test('改名中途写盘失败，重新打开仍是旧名字',t=>{
  const s=fixture(t);s.setName('阿元');
  s.saveMemory=fail;
  assert.throws(()=>s.setName('阿明'),/写盘/);
  for(const item of [s,new MemoryStore(s.dir)]) {
    assert.equal(item.persona.name,'阿元');assert.ok(!JSON.stringify(item.memory).includes('阿明'));
  }
});

test('反思落盘失败不推进进度，重试后只算一次，不采纳模型返回的关系分',async t=>{
  const s=fixture(t),save=s.savePersona;
  s.emotion.intimacy=20;s.emotion.totalMessages=15;
  const b=fake({intimacyDelta:500,traitsAdded:['好奇'],newMemories:[{content:'喜欢春天',importance:3}]});
  s.savePersona=fail;
  await assert.rejects(reflect(s,b,quiet),{saveFailed:true});
  assert.equal(s.emotion.intimacy,20);assert.notEqual(s.emotion.reflectedCount,15);
  assert.ok(!JSON.stringify(new MemoryStore(s.dir).memory).includes('喜欢春天'));
  s.savePersona=save;await reflect(s,b,quiet);assert.equal(s.emotion.intimacy,20);
  assert.equal(s.emotion.reflectedCount,15);
  await reflect(s,fake({intimacyDelta:-45}),quiet);assert.equal(s.emotion.intimacy,20);
});

test('摘要写完后精简历史失败，原文保留且归档不重复显示',async t=>{
  const s=fixture(t),now=new Date();
  s.history.messages=Array.from({length:81},(_,i)=>({role:'user',time:now.toISOString(),content:'测试'+i,archiveId:'msg'+i}));
  s.saveHistory();s.saveHistory=fail;let count=0;
  await reflect(s,{chat:async()=>({reply:++count===1?'{}':'生成的摘要'})},quiet);
  assert.equal(count,2);
  const reloaded=new MemoryStore(s.dir);
  for (const item of [s,reloaded]) {
    assert.equal(item.history.messages.length,81);assert.ok(!item.memory.summary.includes('生成的摘要'));
    const page=await readHistoryPage(item,localDateKey(now).slice(0,7),null,100);
    assert.equal(page.messages.length,81);
  }
});

test('补七天日记只保存一次，保存失败可再补',t=>{
  const s=fixture(t),now=new Date('2026-12-16T10:00:00');
  s.settings.diary={enabled:true};s.diary.entries=[{date:'2026-12-01',content:'旧日记'}];
  const save=s.saveDiary; s.saveDiary=fail;
  assert.throws(()=>fillMissingDays(s,now,quiet),/写盘/);
  assert.equal(s.diary.entries.length,1);
  let writes=0;s.saveDiary=function(){writes++;save.call(this);};
  assert.equal(fillMissingDays(s,now,quiet).filled.length,7);assert.equal(writes,1);
});

test('日记与独白一起回滚，关闭自动日记允许进行中的任务写完，也可以手写',async t=>{
  const s=fixture(t),now=new Date(),save=s.saveMonologue;
  s.settings.diary={enabled:true,hour:0};
  s.history.messages=[{role:'user',time:now.toISOString(),content:'今天很好'}];
  const b=fake({content:'看见一朵花',innerVoice:'很好看'});
  s.saveMonologue=fail;
  await assert.rejects(writeDiary(s,b,now,quiet),/写盘/);
  assert.equal(s.diary.entries.length,0);assert.equal(new MemoryStore(s.dir).diary.entries.length,0);
  s.saveMonologue=save;
  const pending=writeDiary(s,b,now,quiet);s.settings.diary.enabled=false;
  assert.ok((await pending).ok);assert.equal((await writeDiary(s,b,now,quiet)).ok,false);
  assert.ok((await writeDiary(s,b,now,quiet,{force:true})).ok);
  assert.equal(s.diary.entries.length,2);
});

test('旧用量里的字符串按数字累加',t=>{
  const s=fixture(t),today=localDateKey(new Date());
  s.usage.days[today]={calls:'5',prompt:'40',completion:'8',providers:{测试:'5'}};s.saveUsage();
  const next=new MemoryStore(s.dir);next.addUsage({provider:'测试',prompt:'3',completion:2});
  const row=next.usage.days[today];
  assert.deepEqual([row.calls,row.prompt,row.completion,row.providers.测试],[6,43,10,6]);
});

test('小窗口反思保留名字、心情、性格和说话习惯',t=>{
  const s=fixture(t);
  Object.assign(s.persona,{name:'花卷',traits:['温和'],speechStyle:'喜欢短句',selfNote:'日记'.repeat(3000)});
  s.emotion.mood='高兴';s.emotion.moodAt=new Date().toISOString();
  const text=buildReflectPrompt(s,new Date(),1000);
  for(const word of ['花卷','温和','喜欢短句','高兴'])assert.ok(text.includes(word),word);
  assert.ok(estimateTokens(text)<=1000);
});

test('流中间损坏不能把前后两段当作成功的回复，普通 JSON 的错误结束同样拒绝',async t=>{
  const b=new Brain(fixture(t)),parts=[];
  const data='data: {"choices":[{"delta":{"content":"前文"}}]}\n\ndata: {broken\n\ndata: [DONE]\n\n';
  await assert.rejects(b._readStream(new Response(data),x=>parts.push(x),quiet),{damagedStream:true});
  assert.equal(parts.join(''),'前文');
  const error=JSON.stringify({choices:[{finish_reason:'error',message:{content:'错误内容'}}]});
  await assert.rejects(b._readStream(new Response(error),quiet,quiet));
  await assert.rejects(b._readJson(new Response(error)));
});

test('点名多份文件先提示，拒绝上传或联网时不启动读取和搜索',async t=>{
  const {dir}=fixture(t),cfg={enabled:true,allowedDirs:[dir],autonomousDirs:[dir]};
  fs.writeFileSync(path.join(dir,'甲.txt'),'仅在本地');
  for(const sep of ['，',',','\n'])assert.match((await readMentionedAttachment('读取甲.txt'+sep+'乙.md',cfg,300)).reason,/多份/);
  for(const text of ['读取甲.txt，不要发给模型','只在本机查看，读甲.txt','打开甲.txt，禁止上传']) {
    const result=await readMentionedAttachment(text,cfg,300);
    assert.match(result.reason,/没有把附件/);assert.ok(!result.content);
  }
  for(const text of ['请勿上网查天气','不允许自动搜索新闻','别再帮我搜一下了'])assert.ok(!looksLikeWebAsk(text));
});

test('文件投递失败未读，下一次投递成功才标记已读并清除冷却',async t=>{
  const s=fixture(t);
  Object.assign(s.settings,{quiet:{enabled:false},proactive:true,fileAccess:{enabled:true,autonomousDirs:['测试']}});
  let ok=false;
  const loop=startProactive(s,{...fake({wantToSpeak:true,message:'读到花香那一段了。'}),hasUsable:()=>true},
    ()=>ok,quiet,{fileStillAllowed:()=>true,tryFileCue:async()=>({type:'file',text:'花.txt',key:'花',lines:['花香']})});
  t.after(()=>loop.stop());
  s.emotion.lastInteraction=new Date(Date.now()-3600000).toISOString();
  await loop.tickNow();
  assert.ok(!s.emotion.readFileKeys?.length);assert.equal(s.emotion.fileTries[0].key,'花');
  ok=true;s.emotion.fileTries[0].until=Date.now()-1;s.emotion.lastProactiveTry=null;s.emotion.proactiveSource=0;
  await loop.tickNow();
  assert.deepEqual(new MemoryStore(s.dir).emotion.readFileKeys,['花']);assert.deepEqual(s.emotion.fileTries,[]);
});

test('系统时间回拨会校准未来的互动、主动发送时间，不立即打扰',async t=>{
  const s=fixture(t),future=new Date(Date.now()+86400000).toISOString();
  Object.assign(s.settings,{quiet:{enabled:false},proactive:true});
  Object.assign(s.emotion,{lastInteraction:future,lastProactiveTry:future,recentProactive:[{time:future,message:'你好'}]});
  let ran=false;
  const loop=startProactive(s,{hasUsable:()=>true,chat:()=>{ran=true;}},quiet,quiet);
  t.after(()=>loop.stop());await loop.tickNow();
  assert.equal(ran,false);
  for(const stamp of [s.emotion.lastInteraction,s.emotion.lastProactiveTry,s.emotion.recentProactive[0].time])assert.ok(Date.parse(stamp)<=Date.now());
});

test('暂停后能收藏，四小时后恢复，永久取消的愿望在记录轮换后仍然有效',t=>{
  const s=fixture(t),w=new Workshop(s),now=new Date();
  s.history.messages=[{role:'assistant',content:'我想画一只小鸟',archiveId:'bird',time:new Date(now-2000).toISOString()}];
  s.saveHistory();stopDrawingWish(s,'先别画了',null,now,w);
  w.pin('bird');assert.ok(w.getWishes().wishes[0].pausedUntil);
  assert.equal(w.nextWish(now),null);assert.ok(w.nextWish(new Date(+now+4*3600000+1)));
  stopDrawingWish(s,'以后不要再画这个了',null,now,w);
  s.emotion.drawingStops=[];s.saveEmotion();
  const restored=new MemoryStore(s.dir),again=new Workshop(restored);
  assert.equal(again.nextWish(now),null);assert.equal(again.getWishes().suggestions.length,0);
  restored.history.messages.push({...s.history.messages[0],drawingCancelledAt:null,archiveId:'new',time:new Date(+now+1).toISOString()});
  again.pin('new');assert.equal(again.nextWish(new Date(+now+2)).id,'new');
});

test('取消画题略过已完成作品，写入收藏失败会恢复聊天和情绪',t=>{
  const s=fixture(t),now=new Date(),w=new Workshop(s);
  s.history.messages=['我想画一只小鸟','我想画一只小猫','画完了'].map((content,i)=>({role:'assistant',content,time:new Date(+now-3000+i).toISOString(),archiveId:'w'+i}));
  Object.assign(s.history.messages[2],{image:'图片/像素画-猫.png',drawingSubject:'小猫'});
  s.saveHistory();w.pin('w0');const save=w.commit;w.commit=fail;
  assert.throws(()=>stopDrawingWish(s,'以后别画了',null,now,w),/写盘/);
  assert.ok(!new MemoryStore(s.dir).history.messages[0].drawingCancelledAt);
  assert.ok(!s.emotion.drawingStops?.length);
  w.commit=save;stopDrawingWish(s,'以后别画了',null,now,w);
  assert.ok(s.history.messages[0].drawingCancelledAt);assert.ok(!s.history.messages[1].drawingCancelledAt);
});

test('房间摆满也能换位，不扣零钱，原布局保持不变',t=>{
  const {visitRoom,validRoom}=require('../core/room');
  const {room,catalog}=visitRoom(null,'visit');
  room.items=catalog.map(({id},slot)=>({id,slot}));
  const moved=visitRoom(room,'move',{id:room.items[0].id,slot:5}).room;
  assert.ok(validRoom(moved));assert.equal(moved.coins,room.coins);
  assert.deepEqual(moved.items.map(item=>item.slot),[5,1,2,3,4,0]);
  assert.deepEqual(room.items.map(item=>item.slot),[0,1,2,3,4,5]);
});

test('月档按实际日期分组，图库找回归档中的旧画题，改动后索引更新',async t=>{
  const s=fixture(t),w=new Workshop(s),image='图片/像素画-旧.png';
  fs.mkdirSync(path.join(s.dir,'图片'),{recursive:true});fs.writeFileSync(path.join(s.dir,image),'fixture');
  const base={role:'assistant',content:'成画',time:new Date('2026-11-30T23:45:00').toISOString(),archiveId:'a'};
  s._archive([{...base,image,drawingSubject:'燕子'}]);
  const dir=path.join(s.dir,'归档');
  fs.renameSync(path.join(dir,'2026-11.md'),path.join(dir,'2026-12.md'));
  assert.deepEqual(await listHistoryMonths(s),['2026-11']);
  assert.equal((await w.getGallery()).originals[0].title,'燕子');
  s._archive([{...base,archiveId:'b',time:new Date('2026-12-01T00:15:00').toISOString()}]);
  assert.deepEqual(await listHistoryMonths(s),['2026-12','2026-11']);
  for(const month of ['2026-11','2026-12']) assert.equal((await readHistoryPage(s,month)).messages.length,1);
});
