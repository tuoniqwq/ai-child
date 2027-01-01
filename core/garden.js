'use strict';
const {randomUUID}=require('node:crypto');
const {localDateKey,validCalendarDay}=require('./util');
const {enabled}=require('./comfort');
const kit=require('./house');
const climate=require('./plant-climate');
const {kinds,known,typeOf}=climate;
const birds=[
  {title:'白尾斑的小麻雀',color:'#b47b55',mark:'#fff9da'},
  {title:'胸口金黄的山雀',color:'#54738b',mark:'#ffce56'},
  {title:'翅尖浅蓝的灰雀',color:'#837687',mark:'#9cd9f2'}
];
const spots=['bed','desk','window'];
const empty=()=>({flowers:[],displays:{},visits:[],names:{},auto:false});
const nickname=s=>typeof s==='string' && /^[\p{Script=Han}]{1,6}$/u.test(s);
const index=i=>Number.isInteger(i)&&i>=0&&i<birds.length;
const count=n=>Number.isSafeInteger(n)&&n>=0;
function valid(g){
  if(g===undefined)return true;
  if(!g || !Array.isArray(g.flowers) || !Array.isArray(g.visits) || g.visits.length>60 ||
    typeof g.auto!=='boolean' || ![g.displays,g.names].every(o=>o && typeof o==='object' && !Array.isArray(o)))return false;
  const ids=new Set();
  for(const f of g.flowers){
    if(!f || typeof f.id!=='string' || !f.id || ids.has(f.id) || !known(f.kind) ||
      typeof f.name!=='string' || !validCalendarDay(f.planted) || !validCalendarDay(f.bloomed) ||
      ![f.byUser,f.byChild,f.generation,f.waters].every(count) || (f.mark && (typeof f.mark.uid!=='string' || !count(f.mark.page))))return false;
    ids.add(f.id);
  }
  return Object.entries(g.displays).every(([spot,id])=>spots.includes(spot)&&ids.has(id)) &&
    Object.entries(g.names).every(([k,v])=>index(+k)&&nickname(v)) &&
    g.visits.every(v=>v && index(v.bird)&&validCalendarDay(v.day)&&typeof v.time==='string' &&
      Number.isFinite(Date.parse(v.time))&&count(v.number) && (v.observed===undefined || typeof v.observed==='boolean'));
}
function marks(g,book){
  return book?.uid?(g?.flowers||[]).filter(f=>f.mark?.uid===book.uid && book.pages[f.mark.page])
    .map(f=>({page:f.mark.page,title:kinds[f.kind].title,color:kinds[f.kind].color})):[];
}
function seed(kind,now,pot='clay',parent,child=false,weather,site){
  if(!known(kind))throw Error('没有这种种子');
  return {name:kind==='pink'?'小苗':kinds[kind].title,kind,pot,planted:localDateKey(now),watered:null,waters:0,
    climate:climate.initial(now,weather,site),generation:(parent?.generation||0)+1,plantedBy:child?'child':'user',...(parent?{parent:parent.id}:{})};
}
// 留种只存一次母株快照，后续改名、浇水或移动书签不重置这一代。
function collect(g,p,today){
  if(g.flowers.some(f=>f.id===p.flowerId))return p;
  const id=randomUUID(),bloomed=validCalendarDay(p.bloomed)?p.bloomed:today;
  g.flowers.unshift({id,kind:typeOf(p),name:p.name,planted:p.planted,bloomed,generation:p.generation||1,
    byChild:p.byChild||0,byUser:p.byUser||0,waters:p.waters,plantedBy:p.plantedBy,parent:p.parent});
  return {...p,bloomed,flowerId:id};
}
function settle(state,now){
  if(!state.plant)return state;
  let plant=climate.advance(state.plant,now,state.story?.weather);
  let garden=state.garden;
  if(plant.faded && !garden?.flowers.some(f=>f.id===plant.flowerId)){
    garden=structuredClone(garden||empty());
    plant=collect(garden,plant,localDateKey(now));
  }
  return {...state,plant,garden};
}
function change(state,action,value,now,stage,child=false){
  const today=localDateKey(now),g=structuredClone(state.garden||empty());
  let {plant:p,story}=state;
  if(action==='autoGrow' && typeof value==='boolean')g.auto=value;
  else if(action==='collect'){
    if(!p || stage!==4)throw Error('等开花后再留种');
    p=collect(g,p,today);
  } else if(action==='sow'){
    if(p){
      if(stage!==4 || p.bloomed>today || p.watered>today)throw Error('这盆花还在生长，请核对日期');
      if(!child && (!p.flowerId || p.flowerId!==value?.current))throw Error('请先为这盆花留种');
      p=collect(g,p,today);
    }
    const parent=g.flowers.find(f=>f.id===value?.from);
    if(value?.from && (!parent || parent.used))throw Error('这颗种子已经用过了');
    if(parent)parent.used=true;
    p=seed(parent?.kind||value?.kind,now,p?.pot,parent,child,story?.weather,p?.climate?.site);
  } else if(action==='press'){
    const f=g.flowers.find(f=>f.id===value),book=story?.book;
    if(!f || !book?.pages[book.page])throw Error('先选一本共读的书，再夹入压花');
    if(!book.uid)story={...story,book:{...book,uid:randomUUID()}};
    f.mark={uid:story.book.uid,page:book.page};
  } else if(action==='display'){
    const {spot,id}=value||{};
    if(!spots.includes(spot) || !g.flowers.some(f=>f.id===id))throw Error('找不到这朵花或摆放位置');
    const remove=g.displays[spot]===id;
    for(const key of spots)if(g.displays[key]===id)delete g.displays[key];
    if(!remove)g.displays[spot]=id;
  } else throw Error('无法执行这项花盆操作');
  return {...state,garden:g,plant:p,story};
}
function view(state){
  const g=state.garden||empty(),book=state.story?.book;
  return {...g,kinds,bookPage:book?book.page+1:0,flowers:g.flowers.map(({mark,...f})=>({...f,
    page:mark && mark.uid===book?.uid?mark.page+1:0}))};
}

// 用本地日历决定来访时段，只在程序运行时记下实际出现的一次，关机期间不补故事。
function arrival(state,now){
  const day=localDateKey(now),n=Math.floor(Date.parse(day+'T00:00:00Z')/86400000);
  const g=state.garden||empty();
  if(!state.room || g.visits[0]?.day>=day || now.getHours()<7 || now.getHours()>=19)return;
  const start=7+(n*13%9);
  if(now.getHours()<start || now.getHours()>=start+4)return;
  const feeder=kit.layout(state.room).some(p=>p.id==='feeder' && p.space!=='store');
  const chance=3+Number(!!state.plant?.bloomed && !state.plant.faded)+Number(feeder)*2;
  if((n*17+Math.floor(n/7))%7>=chance)return;
  const bird=Math.abs(Math.floor(n/2))%birds.length;
  const number=(g.visits.find(v=>v.bird===bird)?.number||0)+1;
  const visit={day,time:now.toISOString(),bird,number};
  return {...g,visits:[visit,...g.visits.slice(0,59)]};
}
function current(g,now){
  const v=g?.visits[0],age=+now-Date.parse(v?.time);
  if(v && age>=0 && age<2*3600000 && v.day===localDateKey(now) && now.getHours()<19)return v;
}
function describe(g,v){
  const b=birds[v.bird],name=g.names[v.bird];
  return {...v,...b,title:b.title+(name?'「'+name+'」':'')};
}
function scene(state,now){
  const g=state.garden||empty(),v=current(g,now);
  const flowers=Object.fromEntries(Object.entries(g.displays).map(([spot,id])=>[spot,kinds[g.flowers.find(f=>f.id===id).kind].color]));
  return {flowers,visitor:v?describe(g,v):null,visits:g.visits.slice(0,8).map(item=>describe(g,item))};
}
function offer(store,now){
  const garden=store.workshopGarden,plant=store.workshopPlant,fields={};
  const visit=current(garden,now);
  if(enabled(store,'room') && now.getHours()>=7 && now.getHours()<19){
    if(visit && !visit.observed){
      fields.visitor='模拟小屋窗边来了'+describe(garden,visit).title+'，第'+visit.number+'次。想观察填 watch'+
        (garden.names[visit.bird]?'':'，想取名就填 name: 后接一至六个汉字')+'，没兴趣留空。';
    }
    if(garden?.auto && (!plant || (plant.faded && plant.faded<=localDateKey(now)))){
      const recent=[plant,...garden.flowers.filter(f=>f.id!==plant?.flowerId)].filter(f=>f?.plantedBy==='child').slice(0,4).map(f=>kinds[typeOf(f)].title);
      fields.seed='花盆允许自己播种，想种就填 pink 小粉花 / sun 向日葵 / blue 矢车菊 / snow 白雏菊 的英文键，想保留原样就留空。'+
        (recent.length?'你以前挑过：'+recent.join('、'):'');
    }
  }
  return {garden,plant,fields,visit};
}
function decide(store,state,offered,result,now){
  if(!offered || store.locked || offered.garden!==state.garden || offered.plant!==state.plant)return;
  const fresh=offer(store,now);
  let next=state;
  if(offered.fields.seed && fresh.fields.seed && known(result.seed)){
    const parent=state.garden.flowers.find(f=>!f.used && f.kind===result.seed);
    next=change(state,'sow',{kind:result.seed,from:parent?.id},now,4,true);
  }
  const name=typeof result.visitor==='string' && result.visitor.startsWith('name:')?result.visitor.slice(5).trim():'';
  if(offered.fields.visitor && fresh.fields.visitor && fresh.visit===offered.visit &&
    (result.visitor==='watch'||nickname(name) && !state.garden.names[fresh.visit.bird])){
    const g=structuredClone(next.garden),v=g.visits[0];
    v.observed=true;
    if(name)g.names[v.bird]=name;
    next={...next,garden:g};
  }
  if(next!==state)return next;
}
function hint(store,now=new Date(),inspiration=false,speaking=false){
  const g=store.workshopGarden;
  if(!g || !enabled(store,'room'))return '';
  const v=inspiration?g.visits.find(item=>item.observed):current(g,now)||g.visits[0];
  if(!v || +now<Date.parse(v.time) || (inspiration && +now-Date.parse(v.time)>86400000))return '';
  return '模拟小屋的窗边来客：'+v.day+' '+describe(g,v).title+'第'+v.number+'次来，'+
    (v.observed?(speaking?'我留意过':'你留意过'):'只有来访记录')+'，'+(current(g,now)===v?'还在窗边':'已飞走')+'。';
}
module.exports={kinds,typeOf,valid,marks,seed,settle,change,view,arrival,scene,offer,decide,hint};
