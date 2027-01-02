'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Workshop,validWorkshop}=require('../core/workshop');
const garden=require('../core/garden');
const {visitRoom}=require('../core/room');
const day=(d,h=12)=>new Date(2026,4,d,h);
function fixture(previous={}) {
  let disk=structuredClone(previous);
  const store={dir:'',settings:{comfort:{enabled:true,flags:{room:true}}},emotion:{},history:{messages:[]},
    _load:()=>structuredClone(disk),_save:(name,data)=>{disk=structuredClone(data);}};
  const home=new Workshop(store);
  return {home,store,reopen:()=>new Workshop(store)};
}
test('旧花盆继承花苞进度，留种去重，下一代独立计时，重开后仍能找到母株',()=>{
  const old={name:'一朵花',planted:'2026-05-01',waters:0,watered:null,pot:'blue'};
  const {home,reopen}=fixture({plant:old});
  assert.deepEqual(home.state.plant,old);
  assert.equal(home.getPlant(day(10)).stage,3);
  assert.throws(()=>home.tendPlant('collect',null,day(10)),/开花/);
  assert.equal(home.tendPlant('water',null,day(10)).stage,3);
  home.tendPlant('collect',null,day(12));
  home.tendPlant('collect',null,day(12));
  const {flowers}=home.state.garden;
  assert.equal(flowers.length,1);
  assert.equal(flowers[0].byUser,1);
  home.tendPlant('sow',{from:flowers[0].id,current:flowers[0].id},day(13));
  const next=reopen();
  assert.equal(next.getPlant(day(13)).stage,0);
  assert.equal(next.state.plant.generation,2);
  assert.equal(next.state.plant.pot,'blue');
  assert.equal(next.state.garden.flowers[0].name,old.name);
  assert.equal(next.state.garden.flowers[0].used,true);
  assert.throws(()=>next.tendPlant('sow',{kind:'sun'},day(13)));
  assert.ok(validWorkshop(next.state));
});
test('共读压花绑定书和页，摆花独立于家具，失败不写内存',()=>{
  const {home,store}=fixture();
  home.tendPlant('plant','pink',day(1));
  home.setAutoWater(true);
  for(let d=1;d<=16;d++)home.careForPlant(day(d));
  home.tendPlant('collect',null,day(16));
  const {id}=home.state.garden.flowers[0];
  home.state.story={book:{name:'同名书',pages:['正文','续页'],page:1,notes:{}}};
  home.tendPlant('press',id,day(16));
  const book=home.state.story.book;
  assert.ok(book.uid);
  assert.equal(garden.marks(home.state.garden,book)[0].page,1);
  assert.deepEqual(garden.marks(home.state.garden,{...book,uid:'other'}),[]);
  home.tendPlant('display',{id,spot:'desk'},day(16));
  assert.equal(home.state.garden.displays.desk,id);
  assert.throws(()=>home.tendPlant('display',{id,spot:'__proto__'},day(16)));
  const saved=structuredClone(home.state);
  store._save=()=>{throw Error('写盘失败');};
  assert.throws(()=>home.tendPlant('display',{id,spot:'bed'},day(16)),/写盘失败/);
  assert.deepEqual(home.state,saved);
});
test('自主种植默认关闭，可以不选，关闭后不接受迟到的决定',()=>{
  const {home,store}=fixture();
  assert.equal(garden.offer(store,day(2)).fields.seed,undefined);
  home.tendPlant('autoGrow',true,day(2));
  const offered=garden.offer(store,day(2));
  assert.ok(offered.fields.seed);
  home.acceptGarden(offered,{},day(2));
  assert.equal(home.state.plant,null);
  home.tendPlant('autoGrow',false,day(2));
  home.acceptGarden(offered,{seed:'sun'},day(2));
  assert.equal(home.state.plant,null);
  home.tendPlant('autoGrow',true,day(2));
  home.acceptGarden(garden.offer(store,day(2)),{seed:'sun'},day(2));
  assert.equal(home.state.plant.kind,'sun');
  assert.equal(home.state.plant.plantedBy,'child');
  assert.equal(garden.offer(store,day(3)).fields.seed,undefined);
});

test('窗边只记实际来访，没观察不进入灵感，重启、回拨与过期都不重复记',()=>{
  const {home,store,reopen}=fixture({room:visitRoom(null,'visit',null,day(1)).room});
  let now;
  outer:for(let d=1;d<=20;d++)for(let h=7;h<19;h++)if(home.visitWindow(day(d,h))){now=day(d,h);break outer;}
  assert.ok(now);
  assert.equal(home.visitWindow(now),false);
  const offered=garden.offer(store,now);
  home.acceptGarden(offered,{},now);
  assert.equal(garden.hint(store,now,true),'');
  assert.match(garden.hint(store,now),/只有来访记录/);
  home.acceptGarden(offered,{visitor:'不想'},now);
  assert.equal(home.state.garden.visits[0].observed,undefined);
  home.acceptGarden(offered,{visitor:'name:小灰'},new Date(+now+7200000));
  assert.deepEqual(home.state.garden.names,{});
  home.acceptGarden(offered,{visitor:'name:小灰'},now);
  assert.match(garden.hint(store,now,true),/小灰.*你留意过/);
  assert.match(garden.hint(store,new Date(+now+7200000)),/已飞走/);
  const next=reopen();
  assert.equal(next.visitWindow(now),false);
  assert.equal(next.visitWindow(new Date(+now-86400000)),false);
  assert.equal(next.visitWindow(day(24,22)),false);
  assert.equal(next.state.garden.visits.length,1);
  for(let d=now.getDate()+1;d<65;d++)for(let h=7;h<19;h++)next.visitWindow(day(d,h));
  assert.ok(garden.scene(next.state,day(65)).visits.some(v=>v.title.includes('小灰') && v.number>1));
  assert.ok(validWorkshop(next.state));
  store.settings.comfort.enabled=false;
  assert.equal(garden.hint(store,day(65)),'');
  assert.equal(next.visitWindow(day(66)),false);
});
test('花开和摆出喂鸟台增加来访，收纳后不再加成，无隐藏补记',()=>{
  function days(plant,space){
    const room={items:[],house:{extra:[{id:'feeder'}],places:{feeder:{space}}}};
    let count=0;
    for(let d=1;d<=60;d++)for(let h=7;h<19;h++){
      if(garden.arrival({room,plant},day(d,h))){count++;break;}
    }
    return count;
  }
  const base=days(null,'store'),flower=days({bloomed:'2026-04-22'},'store');
  assert.ok(flower>base && days({bloomed:'2026-04-22'},'yard')>flower);
});
test('换种前先留母株，手动抢先种下、过早的选择或未授权的种子均无效',()=>{
  const {home,store}=fixture();
  home.tendPlant('autoGrow',true,day(1));
  const choice=garden.offer(store,day(1));
  home.tendPlant('plant','blue',day(1));
  home.acceptGarden(choice,{seed:'sun'},day(1));
  home.setAutoWater(true);
  for(let d=1;d<=28;d++){
    home.careForPlant(day(d));
    if(!home.state.plant.faded)assert.equal(garden.offer(store,day(d)).fields.seed,undefined);
  }
  assert.ok(home.state.plant.faded);
  const allowed=garden.offer(store,day(29));
  home.acceptGarden(allowed,{seed:'__proto__'},day(29));
  home.acceptGarden(allowed,{seed:'sun'},day(29,21));
  assert.equal(home.state.plant.kind,'blue');
  home.acceptGarden(allowed,{seed:'snow'},day(29));
  assert.equal(home.state.plant.kind,'snow');
  assert.equal(home.state.garden.flowers[0].kind,'blue');
  assert.ok(validWorkshop(home.state));
});
test('花谢当天调早时钟，手动与自主播种都要等到记录时刻，空选择保留原花',()=>{
  const {home,store}=fixture();
  const plant=garden.seed('blue',day(1));
  plant.climate.growth=1;
  plant.bloomed='2026-05-01';
  home.commit(garden.settle({...home.state,plant},day(20,15)));
  home.tendPlant('autoGrow',true,day(20,15));
  const choice=garden.offer(store,day(20,15));
  assert.ok(choice.fields.seed);
  const before=day(20,12);
  assert.ok(home.getPlant(before).clockBack);
  assert.throws(()=>home.tendPlant('sow',{kind:'sun'},before),/时间/);
  assert.equal(garden.offer(store,before).fields.seed,undefined);
  home.acceptGarden(choice,{seed:'sun'},before);
  home.acceptGarden(choice,{},day(20,15));
  assert.equal(home.state.plant.kind,'blue');
  home.acceptGarden(choice,{seed:'sun'},day(20,15));
  assert.equal(home.state.plant.kind,'sun');
});

test('异常存档中的伪造来访、未知种子和失效的摆花引用均被拦下',()=>{
  const {home}=fixture();
  home.tendPlant('autoGrow',true,day(1));
  for(const bad of [{visits:[{bird:9}]},{names:{0:'不是一句能执行的命令'}},{flowers:[null]},{displays:{desk:'missing'}}]){
    assert.equal(validWorkshop({...home.state,garden:{...home.state.garden,...bad}}),false);
  }
  assert.throws(()=>home.tendPlant('plant',['sun'],day(1)));
  assert.equal(home.state.plant,null);
});
