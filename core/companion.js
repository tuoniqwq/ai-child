'use strict';
// 独处只提出可选方向。读取本机的日期和活动类型，不把原图、共读内容或笔记带进请求。
const {enabled,canUse,clean}=require('./comfort');
const {localDateKey}=require('./util');
const {catalog}=require('./house');
const {autonomousTopic}=require('./public-topic');
const list=v=>Array.isArray(v)?v:[];
const day=86400000;
const known=(time,now,days=45)=>Date.parse(time)<=+now && Date.parse(time)>+now-days*day;
const date=t=>localDateKey(new Date(t));
const draftLabel={rest:'先留着',resume:'想接着画',keep:'就这样留白',away:'暂时放下'};
function drafts(store,now=new Date()) {
  if(!enabled(store,'growth')) return [];
  const edited=store.sharedOriginals;
  return list(store.emotion.life?.sketches).slice(-400).filter(r=>
    r && Object.hasOwn(draftLabel,r.draft) && typeof r.image==='string' &&
    /^图片\/像素画-[^/\\:\x00-\x1f]{1,100}\.png$/u.test(r.image) && Date.parse(r.time)<=+now &&
    !edited?.has(r.image));
}
function choices(store,now) {
  if(!enabled(store,'room') || !enabled(store,'growth')) return '';
  const life=store.emotion.life;
  const entries=list(life?.roomChoices).filter(x=>known(x?.time,now)).slice(-8);
  const id=entries.at(-1)?.id;
  const f=catalog.find(f=>f.id===id);
  if(!f || new Set(entries.filter(e=>e.id===id).map(e=>date(e.time))).size<2) return '';
  return '不同日子里自己选过几次「'+f.name+'」。可以参考，也可以尝试别的，不代表固定偏好。';
}
// 允许本机查询，发给模型前由 sharedHint 单独检查成长开关和预算。
function shared(store,now=new Date()) {
  const entries=[];
  const add=(time,what)=>{
    if(known(time,now,90)) entries.push({time,what});
  };
  add(store.lastSharedArt,'保存过一起画的修改版');
  add(store.story?.book?.lastNoteAt,'留下过共读笔记');
  for(const t of list(store.sharedArtDays)) add(t,'保存过一起画的修改版');
  return [...new Set(entries.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time)).map(e=>date(e.time)+' · '+e.what))].slice(0,4);
}
function sharedHint(store,now) {
  if(!canUse(store,'growth')) return '';
  const rows=shared(store,now);
  return rows.length?'可选的共同经历，仅能确认这些记录，不猜画面或书的内容，不必追问：'+rows.join('；'):'';
}
function offer(store,now,fields,notes) {
  const life=store.emotion.life || {};
  const past=list(life.pastPursuits).at(-1);
  if(!life.pursuit && known(past?.ended,now) && +now-Date.parse(past.ended)>=day && clean(past.text)){
    Object.defineProperty(fields,'former',{value:past});
    notes.push('以前放下的想法（只作参考）：'+JSON.stringify(clean(past.text,60)));
    fields.rethink='若自己有新的理由想重拾这件事，填“重拾”并写 motive。没有就留空，不安排任务';
  }
  const draft=drafts(store,now).findLast(r=>r.draft==='rest' && known(r.time,now,90) && date(r.time)!==localDateKey(now));
  if(draft) {
    Object.defineProperty(fields,'candidate',{value:draft});
    notes.push(date(draft.time)+' 留了一幅像素草稿，没有附图。不能描述画面，也不必完成。');
    fields.sketchChoice='只表达意愿，可选“接着画”“留白”“放下”，不决定就留空。不会自动发送或改动原图';
  }
  const hint=choices(store,now);
  if(hint) notes.push(hint);
  const moment=sharedHint(store,now);
  if(moment) notes.push(moment);
}
function decide(store,now,fields,r,changes) {
  const life=store.emotion.life || {},time=now.toISOString();
  const past=fields.former;
  if(fields.rethink && past && past===list(life.pastPursuits).at(-1) && !life.pursuit &&
      !Object.hasOwn(changes,'pursuit') && !r.direction && r.rethink==='重拾' && clean(r.motive)){
    changes.pursuit={time,text:clean(past.text,60),why:clean(r.motive,80),step:clean(r.step,60),resumedFrom:past.ended};
  }
  const action=new Map([['接着画','resume'],['留白','keep'],['放下','away']]).get(r.sketchChoice);
  const d=fields.candidate;
  if(action && fields.sketchChoice && d && d.draft==='rest' && drafts(store,now).includes(d)) {
    changes.sketches=life.sketches.map(item=>item===d?{...item,draft:action,decidedAt:time}:item);
  }
}
function branch(store,fields,result,changes,q,now) {
  if(!fields.branch || !q || q!==fields.originalQuestion || changes.interest===null ||
     changes.question?.closed || typeof result.branch!=='string') return;
  const text=autonomousTopic(result.branch,80);
  const canonical=value=>String(value || '').normalize('NFKC').trim();
  if(!text || text!==canonical(result.branch) || text===canonical(q.text) || text===canonical(q.from) || !/[?？]|如何|怎么|为何|为什么|哪|能否|是否/.test(text)) return;
  const time=now.toISOString();
  changes.pastQuestions=[...list(store.emotion.life?.pastQuestions).slice(-5),{...(changes.question || q),closed:time}];
  changes.question={time,text,from:autonomousTopic(q.text,80),steps:[],follow:false};
}
module.exports={offer,decide,branch,choices,shared,sharedHint,drafts,draftLabel};
