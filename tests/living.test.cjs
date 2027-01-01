const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {Workshop,validWorkshop}=require('../core/workshop');
const {album,interests,livingView,receipts}=require('../core/keepsakes');
const {roomActivity,relatedInterest}=require('../core/life');
const {createChatCommands}=require('../core/chat-commands');
const {localDateKey}=require('../core/util');
const {packForExport}=require('../core/pack');
const {matchQuery,queryLife,albumSummary}=require('../core/life-queries');
const {inspiration,reminisce}=require('../core/life-links');
const {buildWebTopicPrompt,buildDrawTopicPrompt,buildProactivePrompt}=require('../core/prompt');
const {capabilityLines,isCapabilityQuestion}=require('../core/capabilities');
const intent=require('../core/intent');
const at=(day,hour=12)=>new Date(2026,4,day,hour);
function fixture(t) {
  const root=os.tmpdir(),dir=fs.mkdtempSync(path.join(root,'child-living-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-living-'));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const store=new MemoryStore(dir);
  store.settings.comfort={enabled:true,flags:{room:true,interest:true,recall:true}};
  return {store,home:new Workshop(store)};
}
test('浇水默认关闭，手动优先，重启不重复，跨日不补浇，时钟回拨不倒灌',t=>{
  const {store,home}=fixture(t);
  home.tendPlant('plant',null,at(1));
  assert.equal(home.careForPlant(at(1)),false);
  home.setAutoWater(true);
  home.tendPlant('water',null,at(1));
  assert.equal(home.careForPlant(at(1)),false);
  assert.equal(home.careForPlant(at(2,6)),false);
  assert.equal(home.careForPlant(at(2,7)),false,'昨天浇过，土还湿');
  assert.equal(home.careForPlant(at(6,7)),true);
  assert.equal(home.getPlant(at(6)).wateredBy,'child');
  const again=new Workshop(new MemoryStore(store.dir));
  assert.equal(again.careForPlant(at(6)),false);
  assert.equal(again.careForPlant(at(13,21)),false);
  assert.equal(again.careForPlant(at(14)),true);
  assert.equal(again.careForPlant(at(1)),false);
  assert.equal(again.getPlant(at(14)).waters,3);
  assert.equal(again.getPlant(at(14)).bloomed,undefined,'错过的干旱期不能用今天的水补长');
  assert.ok(validWorkshop(JSON.parse(packForExport(again.store).files['workshop.json'])));
  assert.throws(()=>again.setAutoWater('true'));
  again.store.locked=true;
  assert.equal(again.careForPlant(at(16)),false);
});
test('写入失败不假装浇过水，下一轮仍能成功',t=>{
  const {store,home}=fixture(t);
  home.tendPlant('plant',null,at(1));
  home.setAutoWater(true);
  const save=store._save;
  store._save=()=>{throw Error('模拟失败');};
  assert.throws(()=>home.careForPlant(at(2)),/模拟失败/);
  assert.equal(home.getPlant(at(2)).waters,0);
  store._save=save;
  assert.equal(home.careForPlant(at(2)),true);
});
test('小屋活动依据时钟和家具，停用后不生成，旧记录数量受限',t=>{
  const {store,home}=fixture(t);
  const {room}=home.furnishRoom('buy','shelf',at(1));
  const first=roomActivity(store,room,at(2));
  assert.equal(first.pose,'book');
  assert.equal(roomActivity(store,room,at(2)),first);
  assert.equal(roomActivity(store,room,at(2,23)).pose,'sleep');
  assert.equal(roomActivity(store,room,at(3,8),true).pose,'water');
  assert.equal(room.coins,7);
  for(let i=0;i<105;i++) roomActivity(store,room,new Date(+at(4)+3600000*i));
  assert.equal(store.emotion.life.roomLog.length,96);
  assert.equal(livingView(store,home.state,at(3,23)).recent.length,0);
  store.settings.comfort.flags.room=false;
  assert.equal(roomActivity(store,room,at(10)),null);
});
test('兴趣按不同本地日累计，关联相关记忆，停用或用尽预算后不再引用',t=>{
  const {store,home}=fixture(t);
  const interest=(d,h=10)=>({time:at(d,h).toISOString(),text:'候鸟迁徙'});
  const life={interests:[interest(1),interest(1,13),interest(2)],interest:{text:'星星',time:at(3).toISOString()}};
  assert.equal(interests(life,at(4))[0].countDays,2);
  store.emotion.life=life;
  store.memory.facts=[{content:'春天的候鸟会回来'},{content:'候鸟迁徙的私人材料',fileOrigin:'no'}];
  assert.equal(livingView(store,home.state,at(4)).interests[1].memory,'春天的候鸟会回来');
  assert.match(relatedInterest(store,'又见到候鸟啦',at(4)),/候鸟迁徙/);
  assert.equal(relatedInterest(store,'甜甜圈',at(4)),'');
  store.settings.comfort.budget=0;
  assert.equal(relatedInterest(store,'候鸟',at(4)),'');
  store.settings.comfort.flags.interest=false;
  assert.deepEqual(livingView(store,home.state).interests,[]);
});
test('画作已交付后重启只核对相同题目，取消、暂停、文件与更早的图不能充当新成果',t=>{
  const {store,home}=fixture(t);
  const wish={id:'one',status:'waiting',subject:'小鸟',time:at(2).toISOString(),quote:'我想画一只小鸟。'};
  const row={role:'assistant',content:'小鸟画好了。',image:'图片/像素画-20260501-120000.png',drawingSubject:'小鸟',time:at(3).toISOString()};
  home.commit({...home.state,wishes:[wish]});
  home.recordDrawing('小鸟');
  home.recordDrawing('小鸟');
  assert.equal(home.state.wishes[0].failures,2);
  store.history.messages=[{...row,time:at(1).toISOString()},{...row,fileOrigin:'one'},{...row,drawingSubject:'飞鸟'}];
  home.reconcileWishes();
  assert.equal(home.state.wishes[0].status,'failed');
  store.emotion.undeliveredDrawing={rel:row.image,subject:'小鸟',wishId:'one'};
  assert.match(createChatCommands(store,()=>80,home).localAnswer('画画进度？').localReply,/等待|等着发送/);
  store.history.messages=[row];
  store.saveHistory();
  for(const stop of [{cancelledAt:at(2).toISOString()},{pausedUntil:+at(5)}]){
    home.commit({...home.state,wishes:[{...wish,...stop}]});
    home.reconcileWishes();
    assert.equal(home.state.wishes[0].status,'waiting');
  }
  home.commit({...home.state,wishes:[wish]});
  const again=new Workshop(new MemoryStore(store.dir));
  assert.equal(again.state.wishes[0].status,'finished');
  assert.equal(again.state.wishes[0].finishedAt,row.time);
  assert.equal(again.nextWish(at(4)),null);
});
test('相册区分共创与原作，去重归档，忽略上传、占位日记和未来日期，不修改原始记录',t=>{
  const {store,home}=fixture(t);
  const time=at(2).toISOString(), image='图片/像素画-20260502-120000.png';
  const art={time,image,role:'assistant',drawingSubject:'燕子'};
  home.tendPlant('plant',null,at(1));
  home.furnishRoom('buy','table',at(2));
  home.state.editions=[{time,original:image,image:'图片/共创-20260502-130000.png',note:'补一朵云'}];
  store.history.messages=[art,{...art,image:'图片/像素画-上传.png',role:'user'},{...art,image:'图片/画-文件.png',fileOrigin:'private'}];
  store.diary.entries=[{time,content:'真的日记'},{time,content:'缺席',placeholder:true},{time:at(6).toISOString(),content:'以后'}];
  const before=JSON.stringify(home.state);
  const cards=album(store,home.state,[art,{...art,image:'图片/像素画-老作品.png'}],at(4));
  assert.equal(cards.filter(c=>c.kind==='art').length,2);
  assert.equal(cards.filter(c=>c.kind==='together').length,1);
  assert.equal(cards.filter(c=>c.kind==='diary').length,1);
  assert.equal(cards.filter(c=>c.kind==='moment').length,2);
  assert.equal(JSON.stringify(home.state),before);
});

test('今天办到的事以保存记录为准，未投递提醒、失败的心愿和占位日记不能算完成',t=>{
  const {store,home}=fixture(t);
  store.reminders.items=[{dueAt:at(1).toISOString()},{deliveredAt:at(2).toISOString()}];
  home.state.wishes=[{status:'failed',time:at(2).toISOString()}];
  store.diary.entries=[{date:localDateKey(at(2)),placeholder:true,content:'空白'}];
  assert.deepEqual(receipts(store,home.state,at(2)),['已发出提醒 1 次']);
  assert.deepEqual(receipts(store,home.state,at(3)),[]);
});

test('手记识别昵称和口语，按本地日期回答，不拿未来的活动回答昨天',t=>{
  const {store,home}=fixture(t);
  const now=at(5);
  store.emotion.life={roomLog:[{time:at(4).toISOString(),text:'窗边观察'},{time:at(5,8).toISOString(),text:'在书架前翻书'},
    {time:at(5,23).toISOString(),text:'打盹'}]};
  const ask=text=>queryLife(store,home,matchQuery(text,'小满'),text,now);
  for(const q of ['孩子，今天在小屋里做了什么呀？','小满，今天在小屋里做了什么呀？','你刚才在房间里忙什么呢？']){
    assert.match(ask(q),/08:00 在书架前翻书/);
    assert.doesNotMatch(ask(q),/窗边|打盹/);
  }
  assert.match(ask('你昨天在小屋里做了什么？'),/昨天.*窗边观察/);
  assert.match(ask('今天干了点啥呀'),/手记/);
  store.settings.comfort.flags.room=false;
  assert.match(ask('今天在小屋里干嘛？'),/没开/);
  for(const text of ['我今天在小屋里做了什么','提醒我今天给花浇水','别打开成长相册','今天要画的小鸟，画好后发给我','我家的花浇水了吗？','你能画一只小鸟吗？'])
    assert.equal(matchQuery(text),null,text);
});

test('核对问到的画题，旧图、文件和同名多条不能误报已交付',t=>{
  const {store,home}=fixture(t),now=at(7);
  const wish={id:'one',status:'waiting',subject:'小鸟',time:at(3).toISOString(),quote:'我想画小鸟'};
  const work={role:'assistant',image:'图片/像素画-20260501-120000.png',time:at(4).toISOString(),content:'画好了',drawingSubject:'一只小鸟'};
  const ask=(s='上次说要画的小鸟，画好了吗？')=>queryLife(store,home,matchQuery(s),s,now);
  home.commit({...home.state,wishes:[wish]});
  store.history.messages=[{...work,time:at(2).toISOString()},{...work,fileOrigin:'restricted'}];
  assert.match(ask(),/等着画/);
  home.commit({...home.state,wishes:[wish,{...wish,id:'two'}]});
  assert.match(ask(),/同名/);
  home.commit({...home.state,wishes:[{...wish,subject:'树上的小鸟'},{...wish,id:'two',subject:'窗边的小鸟'}]});
  assert.match(ask(),/相近/);
  store.history.messages.push(work);
  assert.match(ask(),/相近/);
  home.commit({...home.state,wishes:[wish]});
  assert.match(ask('之前那只小鸟画好了没有？'),/发过了.*05-04/);
  assert.match(ask('小猫画好了没？'),/没对上/);
});

test('写入进度失败后，重试只同步已交付作品，格式重试不绕过暂停',t=>{
  const {store,home}=fixture(t);
  const wish={id:'one',status:'waiting',subject:'小鸟',time:at(1).toISOString(),quote:'我想画小鸟'};
  home.commit({...home.state,wishes:[wish]});
  const image='图片/像素画-20260501-120000.png';
  store.history.messages.push({role:'assistant',image,drawingSubject:'小鸟',time:at(2).toISOString()});
  store.workshopSaveBlocked=true;
  assert.throws(()=>home.recordDrawing('小鸟',image),/暂停保存/);
  assert.equal(home.nextWish(at(3)),null);
  store.workshopSaveBlocked=false;
  assert.equal(home.nextWish(at(3)),null);
  assert.equal(home.state.wishes[0].status,'finished');
  const failed={...wish,status:'failed',failedAt:at(4).toISOString()};
  home.commit({...home.state,wishes:[failed]});
  store.emotion.lastDrawTry=failed.failedAt;
  store.emotion.drawFormatRetry='小鸟';
  assert.equal(home.nextWish(at(4)),null);
  assert.equal(home.nextWish(at(4,13)).id,'one');
  home.commit({...home.state,wishes:[{...failed,pausedUntil:+at(6)}]});
  assert.equal(home.nextWish(at(5)),null);
  delete store.emotion.drawFormatRetry;
  assert.equal(home.nextWish(at(7)),null);
});

test('模型查询按开关隔离，浇水须明确授权，跨日和确认时花盆改变都不执行',t=>{
  const {store,home}=fixture(t);
  const now=at(3), action={action:'water'};
  for(const a of ['plant','album','water','interests','results','activity']){
    const raw=JSON.stringify({action:a});
    assert.equal(intent.decode(raw,['drawing']),null);
    assert.equal(intent.decode(raw,['room']).action,a);
  }
  assert.equal(intent.decode('{"action":"progress"}',['room']),null);
  home.tendPlant('plant',null,now);
  const propose=text=>intent.propose(store,action,text,null,now);
  for(const text of ['不要浇水','以后每天帮我浇水','十五分钟后浇水','提醒我浇花','帮我给现实里的花浇水','有空吗？'])
    assert.ok(!propose(text).confirm,text);
  const plan=propose('帮我浇点水');
  assert.ok(plan.confirm);
  assert.match(intent.apply(store,home,action,plan,at(4)),/没有浇水/);
  home.tendPlant('rename','新芽',now);
  assert.match(intent.apply(store,home,action,plan,now),/没有浇水/);
  assert.equal(home.state.plant.waters,0);
  assert.match(intent.apply(store,home,action,propose('浇水'),now),/浇好/);
  assert.equal(home.state.plant.waters,1);
  assert.match(propose('浇水').reply,/浇过/);
});

test('小屋活动、公开选题和画画只通过固定主题相连，原文、停用项及重复作品不进入画稿',t=>{
  const {store}=fixture(t),now=at(7);
  store.settings.web={enabled:true,autonomous:true};
  store.emotion.life={room:{pose:'bird',time:now.toISOString(),text:'窗边的内部文字'}};
  assert.match(buildWebTopicPrompt(store,now),/候鸟怎样辨认方向/);
  store.emotion.life.collection=[{time:now.toISOString(),text:'幼苗如何发芽 · 网页中的内部文字'}];
  const draw=buildDrawTopicPrompt(store,now);
  assert.match(draw,/嫩叶/);
  assert.doesNotMatch(draw,/内部文字/);
  store.settings.web.autonomous=false;
  assert.match(inspiration(store,now,true),/小鸟/);
  store.history.messages=[{role:'assistant',content:'小鸟',image:'图片/像素画-1.png'}];
  assert.equal(inspiration(store,now,true),'');
  store.settings.comfort.flags.interest=false;
  assert.equal(inspiration(store,now),'');
});

test('相册概况和自主回忆不带日记正文或原图，检查权限及冷却',async t=>{
  const {store,home}=fixture(t),now=at(7);
  store.diary.entries=[{date:localDateKey(at(1)),time:at(1).toISOString(),content:'私有正文',title:'私有标题'}];
  assert.equal(reminisce(store,now),null);
  store.settings.comfort.flags.outreach=true;
  const cue=reminisce(store,now);
  assert.match(cue.text,/日记/);
  const prompt=buildProactivePrompt(store,now,[cue]);
  assert.match(prompt,/翻到的旧记录/);
  assert.doesNotMatch(prompt,/私有/);
  const summary=await albumSummary(store,home);
  assert.match(summary,/1 篇日记/);
  assert.doesNotMatch(summary,/私有/);
  store.emotion.lastRecollection={text:cue.text,time:now.toISOString()};
  store.history.messages=[{role:'assistant',image:'图片/像素画-秘密.png',drawingSubject:'小鸟私人备注',time:at(1).toISOString()}];
  assert.equal(reminisce(store,at(8)),null);
  assert.match(reminisce(store,at(11)).text,/小鸟/);
  assert.doesNotMatch(reminisce(store,at(11)).text,/私人|秘密/);
  store.settings.comfort.flags.recall=false;
  assert.equal(reminisce(store,at(11)),null);
});

test('旧事只替换闲聊选题，勿扰和未回复保护仍有效，不会另起一次模型请求',async t=>{
  const {store}=fixture(t);
  store.settings.proactive=true;
  store.settings.proactiveMinutes=10;
  store.settings.comfort.flags.outreach=true;
  store.emotion.lastInteraction=new Date(Date.now()-6*3600000).toISOString();
  const old=new Date(Date.now()-10*86400000);
  store.diary.entries=[{date:localDateKey(old),time:old.toISOString(),title:'内部标题',content:'内部正文'}];
  const h=new Date().getHours();
  store.settings.quiet={enabled:true,from:h,to:(h+1)%24};
  let count=0;
  const received=[];
  const loop=require('../core/proactive').startProactive(store,{hasUsable:()=>true,chat:async input=>{
    count++;
    assert.match(input[0].content,/翻到的旧记录/);
    assert.doesNotMatch(input[0].content,/内部正文|内部标题/);
    return {reply:'翻到以前写过的日记了。'};
  }},(text,cue)=>received.push(cue.type),()=>{},{planContact:require('../core/life').planContact});
  t.after(()=>loop.stop());
  await loop.tickNow();
  assert.equal(count,0);
  store.settings.quiet.enabled=false;
  store.emotion.recentProactive=[{time:new Date(Date.now()-20*60000).toISOString(),message:'在吗'}];
  await loop.tickNow();
  assert.equal(count,0);
  store.emotion.recentProactive=[];
  await loop.tickNow();
  assert.equal(count,1);
  assert.deepEqual(received,['recollection']);
  assert.equal(reminisce(store,new Date()),null);
});

test('每轮都能看到实际开关，查询能力和执行操作分开',t=>{
  const {store,home}=fixture(t);
  const describe=()=>capabilityLines(store,at(3),{text:'你好'}).join('');
  assert.match(describe(),/小屋作息开，自动浇水关/);
  home.setAutoWater(true);
  assert.match(describe(),/自动浇水开/);
  store.settings.comfort.flags.room=false;
  assert.match(describe(),/自动浇水待开启作息/);
  assert.equal(isCapabilityQuestion('你能打开成长相册吗？'),true);
  assert.equal(isCapabilityQuestion('打开成长相册'),false);
});

test('连续一年重复出现的兴趣按自然日累计，长期记录保留最近 32 个主题',()=>{
  let life={};
  for(let i=0;i<365;i++) {
    const now=new Date(2025,0,1+i,12);
    const interest={time:now.toISOString(),text:'追踪候鸟'};
    const history=interests({...life,interest},now);
    life={interests:history,interest};
  }
  assert.equal(life.interests[0].countDays,365);
  for(let i=0;i<50;i++) {
    const now=new Date(2026,0,1+i,12);
    life={interests:interests({...life,interest:{text:'主题'+i,time:now.toISOString()}},now)};
  }
  assert.equal(life.interests.length,32);
  assert.equal(life.interests[0].text,'主题18');
});
