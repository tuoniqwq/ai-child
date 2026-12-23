// 目标只统计实际发生的活动。暂停期间、离线日期和重复活动不补记。
const {localDateKey,validCalendarDay}=require('./util');
const labels=new Map([['reading','一起读书'],['drawing','分享画作'],['interest','记录新兴趣']]);
const targets=[7,14,21,28];
function valid(g) {
  return labels.has(g.kind) && targets.includes(g.target) && typeof g.paused==='boolean' &&
    Number.isFinite(g.since) && Array.isArray(g.days) && g.days.length<=g.target &&
    g.days.every((d,i)=>typeof d==='string' && validCalendarDay(d) && (!i || d>g.days[i-1]));
}
function change(g,v,now) {
  if(v.op==='start' && !g && labels.has(v.kind) && targets.includes(v.target))
    return {kind:v.kind,target:v.target,since:+now,days:[],paused:false};
  if(g && v.op==='clear') return null;
  if(g && v.op==='target' && targets.includes(v.target) && g.days.length<=v.target)
    return {...g,target:v.target,since:+now};
  if(g && g.days.length<g.target && ['pause','resume'].includes(v.op))
    return {...g,paused:v.op==='pause',since:+now};
  throw Error('目标已变化，请重新查看进度');
}
function advance(s,kind,when,now=new Date()) {
  const g=s.goal;
  if(!g || g.kind!==kind || g.paused || g.days.length>=g.target ||
    !Number.isFinite(+when) || +when<g.since || +when>+now) return s;
  const day=localDateKey(when);
  if(g.days.at(-1)>=day) return s;
  return {...s,goal:{...g,days:[...g.days,day]}};
}
function describe(g) {
  if(!g) return '还没有长期目标。可以在「小屋 → 故事 → 计划」选一个。';
  const n=g.days.length;
  const phase=n===g.target?'已完成':g.paused?'已暂停':n<g.target/3?'起步':n<g.target*2/3?'坚持':'收尾';
  return labels.get(g.kind)+' · '+phase+' · 已完成 '+n+'/'+g.target+' 天';
}
module.exports={valid,change,advance,describe};
