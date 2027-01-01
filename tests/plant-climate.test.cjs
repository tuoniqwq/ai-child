'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Workshop,validWorkshop}=require('../core/workshop');
const story=require('../core/story');
const at=(d,h=12,m=5)=>new Date(2027,m-1,d,h);
function fixture(initial={}) {
  let disk=structuredClone(initial);
  const store={dir:'',settings:{comfort:{enabled:true,flags:{room:true}}},emotion:{},history:{messages:[]},
    _load:()=>structuredClone(disk),_save:(_,value)=>{disk=structuredClone(value);}};
  return {home:new Workshop(store),store,reopen:()=>new Workshop(store)};
}
function start(kind='pink',site='balcony',weather='clear',now=at(1)){
  const fx=fixture();
  story.change(fx.home,'settings',{key:'weather',value:weather},now);
  fx.home.tendPlant('plant',kind,now);
  fx.home.tendPlant('site',site,now);
  return fx;
}
test('浇水不催芽，缺水停长，照顾后才恢复，重开不补浇',()=>{
  const {home,reopen}=start();
  const seed=home.tendPlant('water',null,at(1));
  assert.equal(seed.stage,0);
  assert.equal(seed.progress,0);
  assert.equal(home.getPlant(at(16)).condition,'缺水');
  assert.equal(home.getPlant(at(16)).progress,home.getPlant(at(12)).progress);
  const again=reopen();
  const hydrated=again.tendPlant('water',null,at(16));
  assert.equal(hydrated.waters,2);
  assert.equal(hydrated.wilted,false);
  assert.ok(again.getPlant(at(17)).progress>hydrated.progress);
});
test('雨落在小院，室内不淋雨，移盆和改天气都不会更改过去',()=>{
  const {home}=start('blue','yard','rain');
  const indoor=start('blue','study','rain').home;
  const rain=home.getPlant(at(3));
  assert.ok(rain.moisture>indoor.getPlant(at(3)).moisture);
  assert.equal(rain.wateredToday,false);
  assert.equal(rain.waters,0);
  const moved=home.tendPlant('site','study',at(3));
  assert.equal(moved.progress,rain.progress);
  assert.equal(moved.moisture,rain.moisture);
  const before=home.getPlant(at(4));
  story.change(home,'settings',{key:'weather',value:'clear'},at(4));
  assert.equal(home.getPlant(at(4)).progress,before.progress);
  assert.equal(home.getPlant(at(4)).moisture,before.moisture);
  assert.ok(home.getPlant(at(5)).moisture<rain.moisture);
});
test('寒冬雪天室外向日葵停长，移到明亮的室内能继续生长',()=>{
  const {home}=start('sun','yard','snow',at(1,9,1));
  const cold=home.getPlant(at(3,9,1));
  assert.equal(cold.progress,0);
  assert.equal(cold.condition,'低温');
  home.tendPlant('site','study',at(3,9,1));
  home.tendPlant('water',null,at(3,9,1));
  assert.ok(home.getPlant(at(5,9,1)).progress>0);
  const cool=start('pink','yard','clear',at(1,14,1)).home.getPlant(at(1,14,1));
  assert.equal(cool.temperature,8);
  assert.equal(cool.condition,'偏凉');
});
test('读取没有副作用，拒绝倒拨时间重复生长，保存失败不丢原土壤状态',()=>{
  const {home,store}=start();
  home.tendPlant('water',null,at(3));
  const before=structuredClone(home.state);
  home.getPlant(at(7));
  assert.deepEqual(home.state,before);
  assert.throws(()=>home.tendPlant('site','yard',at(2)),/时间/);
  assert.throws(()=>home.tendPlant('site','未知',at(4)));
  store._save=()=>{throw Error('写盘失败');};
  assert.throws(()=>home.tendPlant('site','yard',at(4)),/写盘失败/);
  assert.deepEqual(home.state,before);
  assert.ok(validWorkshop(home.state));
});

test('适温下四种花一到三周开放，花期各不相同，花谢自动留种且只能用一次',()=>{
  for(const kind of ['pink','sun','blue','snow']){
    const {home,reopen}=start(kind,'study');
    home.setAutoWater(true);
    let opened,finished;
    for(let d=1;d<=32;d++)for(const h of [8,12,18]){
      if(d===1 && h<12)continue;
      const now=at(d,h);
      home.careForPlant(now);
      const p=home.getPlant(now);
      if(p.bloomed && !opened)opened=now;
      if(p.faded && !finished)finished=now;
    }
    assert.ok(opened && finished,kind);
    const days=(opened-at(1))/86400000;
    assert.ok(days>=7 && days<=21,kind+' '+days);
    assert.equal((finished-opened)/86400000,require('../core/garden').kinds[kind].bloom);
    const again=reopen(),id=again.state.plant.flowerId;
    assert.equal(again.getPlant(at(34)).canWater,false);
    assert.equal(again.growPlant(at(34)),false);
    assert.equal(again.state.garden.flowers.length,1);
    assert.equal(again.state.garden.flowers[0].id,id);
    assert.ok(validWorkshop(again.state));
    const child=again.tendPlant('sow',{from:id,current:id},at(34));
    assert.equal(child.generation,2);
    assert.equal(child.progress,0);
    assert.equal(child.site,'study');
    assert.equal(again.state.garden.flowers[0].used,true);
  }
});
test('老花不追溯凋谢，保留原花名和初花日，关机跨过整个花期也只收藏一次',()=>{
  const plant={name:'老朋友',planted:'2025-02-01',bloomed:'2025-02-10',pot:'green',watered:null,waters:7};
  const {home,reopen}=fixture({plant});
  home.growPlant(at(1));
  assert.equal(home.getPlant(at(1)).flowerDays,6);
  assert.equal(home.getPlant(at(1)).bloomed,plant.bloomed);
  const again=reopen();
  again.growPlant(at(25));
  assert.equal(again.state.plant.faded,'2027-05-07');
  assert.equal(again.state.garden.flowers[0].name,plant.name);
  assert.equal(again.state.garden.flowers[0].waters,7);
  assert.equal(again.state.garden.flowers.length,1);
  assert.equal(again.state.plant.watered,null);
});
test('雨水不记成孩子浇水，过湿时阻止重复补水，夜间不会光合作用',()=>{
  const {home}=start('snow','yard','rain');
  home.setAutoWater(true);
  assert.equal(home.careForPlant(at(1)),false);
  assert.equal(home.careForPlant(at(6)),false);
  assert.equal(home.getPlant(at(6)).waters,0);
  assert.equal(home.getPlant(at(6)).condition,'过湿');
  assert.throws(()=>home.tendPlant('water',null,at(6)),/湿/);
  const warm=start('pink','study','clear',at(1,20)).home;
  assert.equal(warm.getPlant(at(2,5)).progress,0);
  assert.ok(warm.getPlant(at(2,16)).progress>0);
});
test('离线计算与逐日结算一致，换天气后重启仍沿用正确时间线',()=>{
  const a=start('sun','yard','rain'),b=start('sun','yard','rain');
  for(let d=2;d<=6;d++)a.home.growPlant(at(d));
  for(const x of [a,b])story.change(x.home,'settings',{key:'weather',value:'clear'},at(6));
  const split=a.reopen();
  for(let d=7;d<=10;d++)split.growPlant(at(d));
  assert.deepEqual(split.getPlant(at(10)),b.home.getPlant(at(10)));
  assert.equal(validWorkshop({...split.state,plant:{...split.state.plant,climate:{soil:-1}}}),false);
});
