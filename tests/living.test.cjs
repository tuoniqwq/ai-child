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
  assert.equal(home.careForPlant(at(2,7)),true);
  assert.equal(home.getPlant(at(2)).wateredBy,'child');
  const again=new Workshop(new MemoryStore(store.dir));
  assert.equal(again.careForPlant(at(2)),false);
  assert.equal(again.careForPlant(at(3,21)),false);
  assert.equal(again.careForPlant(at(14)),true);
  assert.equal(again.careForPlant(at(1)),false);
  assert.equal(again.getPlant(at(14)).waters,3);
  assert.equal(again.getPlant(at(14)).bloomed,localDateKey(at(14)));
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
