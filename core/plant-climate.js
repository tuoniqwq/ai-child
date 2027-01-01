'use strict';
const {localDateKey}=require('./util');
const {roomWeather}=require('./room-time');

// 小屋的加速模拟参数。days 是理想光温下的生长天数，bloom 是观花天数。
// oldBonus 只在接手旧花时换算一次，给水本身不增加进度。
const kinds={
  pink:{title:'小粉花',color:'#f293ae',days:10,oldBonus:4,bloom:6,min:7,ideal:21,hot:33,dry:36,light:.72,tip:'喜欢温暖、明亮，土壤微润'},
  sun:{title:'向日葵',color:'#ffbe48',days:14,oldBonus:6,bloom:5,min:11,ideal:25,hot:37,dry:42,light:.95,tip:'喜暖、喜足日照，怕积水'},
  blue:{title:'矢车菊',color:'#85afff',days:8,oldBonus:2,bloom:5,min:4,ideal:19,hot:32,dry:29,light:.9,tip:'喜阳光、较耐干，怕闷湿'},
  snow:{title:'白雏菊',color:'#fff5db',days:12,oldBonus:5,bloom:7,min:3,ideal:16,hot:29,dry:44,light:.61,tip:'喜凉爽湿润，盛夏适合半阴'}
};
const sites={study:'书房窗边',balcony:'有顶阳台',yard:'露天小院'};
const known=kind=>typeof kind==='string' && Object.hasOwn(kinds,kind);
const typeOf=p=>known(p?.kind)?p.kind:'pink';
const isSite=v=>typeof v==='string' && Object.hasOwn(sites,v);
const hour=now=>Math.floor(+now/3600000);
const dayCount=(today,start)=>Math.max(0,(Date.parse(today)-Date.parse(start))/86400000);
const clamp=(x,max=1)=>Math.max(0,Math.min(max,x));
function valid(c){
  return c===undefined || !!(c && isSite(c.site) && ['season','clear','rain','snow'].includes(c.weather) &&
    Number.isSafeInteger(c.at) && Math.abs(c.at)<100000000 && Number.isFinite(c.soil) && c.soil>=0 && c.soil<=100 &&
    Number.isFinite(c.growth) && c.growth>=0 && c.growth<=1 && Number.isInteger(c.flowerHours) && c.flowerHours>=0 && c.flowerHours<=168);
}
function initial(now,weather='season',site){
  const winter=[11,0,1].includes(now.getMonth());
  return {at:hour(now),site:site||(winter?'study':'balcony'),weather,soil:38,growth:0,flowerHours:0};
}
function migrate(plant,now,weather){
  const c=initial(now,weather),s=kinds[typeOf(plant)],today=localDateKey(now);
  const score=dayCount(today,plant.planted)+Math.min(plant.waters,s.oldBonus);
  // 原有花朵从更新时重新享有完整观赏期，保留真实的初次开花日期。
  if(plant.bloomed || plant.flowerId || score>=s.days)c.growth=1;
  else if(score>=6)c.growth=.72+.27*(score-6)/(s.days-6);
  else if(score>=3)c.growth=.34+(score-3)*.12;
  else if(score>=1)c.growth=score*.1;
  if(plant.watered===today)c.soil=72;
  return c;
}
function environment(c,now){
  const month=now.getMonth(),h=now.getHours(),sky=roomWeather(now,c.weather);
  const inside=c.site==='study',open=c.site==='yard';
  const season=-Math.cos(month*Math.PI/6);
  const daylight=h>=7-season && h<17+season;
  const sun=daylight?({clear:1,rain:.48,snow:.58})[sky]:0;
  const outside=sky==='snow'?-1:16+12*season+4*Math.cos((h-14)*Math.PI/12)-(sky==='rain'?3:0);
  const temp=inside?20+season+(daylight?1:0):outside+(open?0:2);
  const light=sun*(inside ? .85 : open ? 1 : .9);
  return {sky,temp:Math.round(temp),light,rain:open&&sky==='rain'};
}
function step(c,s,now){
  const {light,temp,rain}=environment(c,now);
  const loss=(.24+light*1.25)*clamp((temp+8)/29,1.65)*(c.site==='study' ? .8 : 1)*(c.growth<.25 ? .72 : 1);
  const drainage=Math.max(0,c.soil-75)*.12;
  c.soil=clamp(c.soil+(rain?1.55:0)-loss-drainage,100);
  if(c.growth>=1){c.flowerHours=Math.min(s.bloom*24,c.flowerHours+1);return;}
  if(!light || c.soil<=12 || temp<=s.min || temp>=s.hot)return;
  const warmth=clamp((temp-s.min)/(s.ideal-s.min-4))*clamp((s.hot-temp)/(s.hot-s.ideal-4));
  const water=clamp((c.soil-12)/(s.dry-12))*clamp((100-c.soil)/20);
  const sun=clamp(light/s.light);
  c.growth=clamp(c.growth+warmth*water*sun/(s.days*10));
}
// 用完整小时推进，读取时只投影，不写盘。移动、浇水、切天气前结清旧环境。
function advance(plant,now,weather='season'){
  if(!plant)return null;
  const c=plant.climate?{...plant.climate}:migrate(plant,now,weather);
  const s=kinds[typeOf(plant)],end=hour(now);
  const next={...plant,climate:c};
  if(plant.faded)return next;
  if(c.growth===1 && !next.bloomed)next.bloomed=localDateKey(now);
  // 异常远期时间也限制计算量。超过一年只模拟首年及最后七天的土壤变化。
  const limit=c.at+366*24;
  while(c.at<end){
    if(c.at+168<end && c.at>=limit)c.at=end-168;
    const date=new Date(c.at*3600000);
    step(c,s,date);
    c.at++;
    if(c.growth===1 && !next.bloomed)next.bloomed=localDateKey(new Date(c.at*3600000));
    if(c.flowerHours>=s.bloom*24){next.faded=localDateKey(new Date(c.at*3600000));c.at=end;break;}
    if(!c.soil && c.site!=='yard' && c.growth<1){c.at=end;break;}
  }
  return next;
}
function view(plant,now,weather){
  if(!plant)return null;
  const p=advance(plant,now,weather),c=p.climate,kind=typeOf(p),s=kinds[kind];
  const e=environment(c,now),today=localDateKey(now),stage=[.08,.32,.7,1].filter(limit=>c.growth>=limit).length;
  const faded=!!p.faded;
  const label=faded?'花期已过':['刚种下','发芽了','长出小叶','结花苞了','开花了'][stage];
  const needsWater=!faded && c.soil<=s.dry;
  const condition=faded?'已结籽':c.soil<=12?'缺水':c.soil>=80?'过湿':e.temp<=s.min?'低温':
    e.temp>=s.hot?'高温':needsWater?'偏干':!e.light?'休息中':e.temp<s.ideal-4?'偏凉':
    e.temp>s.ideal+4?'偏热':e.light<s.light*.65?'光照较弱':'舒适';
  const advice={
    已结籽:p.flowerId?'花期自然结束，种子和花朵留在收藏里。':'花期自然结束，等待留种。',缺水:'土已经干了，补水后可以恢复。',过湿:'土太湿了，先别浇水，放在避雨处慢慢排水。',
    低温:'外面太冷，搬到书房窗边暖一暖。',高温:'天气太热，挪到室内避开烈日。',偏干:e.rain?'小院正在下雨，等雨水浸润。':'土有点干，可以补水。',
    偏凉:'温度偏低，长得会慢些。',偏热:'有点热，留意盆土干得快不快。',
    休息中:'等日照充足再继续生长。',光照较弱:'光线偏弱，长得会慢些。',舒适:'现在的环境很合适。'
  }[condition];
  const clockBack=c.at>hour(now) || p.planted>today || p.watered>today;
  return {...p,kind,stage,label,days:dayCount(today,p.planted),wateredToday:p.watered===today,
    color:s.color,species:s.title,progress:Math.floor(c.growth*100),flowerDays:Math.ceil(s.bloom-c.flowerHours/24),
    site:c.site,place:sites[c.site],temperature:e.temp,light:!e.light?'微弱':e.light>=.85?'充足':e.light>=.55?'明亮':'较弱',
    sky:{clear:'晴',rain:'雨',snow:'雪'}[e.sky],moisture:Math.round(c.soil),condition,advice:clockBack?'电脑时间早于上次记录，请先核对时间。':advice,
    clockBack,wilted:!faded && c.soil<=12,needsWater,drinkingRain:!faded && e.rain,canWater:!clockBack && !faded && p.watered!==today && c.soil<80};
}
module.exports={kinds,sites,isSite,typeOf,known,initial,advance,view,valid,hour};
