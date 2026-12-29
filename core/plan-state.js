// 手动暂停由计划持有，短暂停留在心愿和聊天停止记录里，两者独立解除。
const FOREVER=8640000000000000;
const open=p=>p && (p.stage==='draw' || p.stage==='research');
const paused=(p,now)=>!!p?.paused || p?.holdUntil>+now;
const blocked=(p,now=new Date())=>!!p && (!open(p) || paused(p,now));

// 按题目、创建时间及计划编号核验，完成或取消状态由调用方优先处理。
function drawingStatus(store,subject,time,id,now=new Date(),since=time) {
  if(!subject) return '';
  const {subjectKey,generatedImagePath}=require('./image'),e=store.emotion;
  const key=subjectKey(subject),same=t=>subjectKey(t)===key;
  const queued=[e.undeliveredDrawing,...(Array.isArray(e.pausedDrawings)?e.pausedDrawings:[])];
  if(queued.some(d=>{
    if(!d || !generatedImagePath(d.rel) || !same(d.subject) || (id && d.wishId && d.wishId!==id)) return false;
    // 旧版待发图可能只有心愿编号。无编号时不能仅凭同名认领。
    if(id && d.wishId===id) return d.started==null || (Date.parse(d.started)<=+now && Date.parse(d.started)>=Date.parse(time));
    return Date.parse(d.started)<=+now && Date.parse(d.started)>=Date.parse(since);
  })) return '已画好，待分享';
  if(store.drawingNow?.time===time && same(store.drawingNow?.subject)) return '正在尝试';
  if(Array.isArray(e.drawingFailures) && e.drawingFailures.some(f=>f?.time===time && f.key===key)) return '上次尝试未成功';
  return '';
}
function status(p,w,now,drawing) {
  if(p.stage==='cancelled' || w?.cancelledAt) return '已取消';
  if(p.stage==='done' || w?.status==='finished') return '已分享';
  if(paused(p,now) || w?.pausedUntil>+now) return p.paused?'已暂停':'临时暂停中';
  if(p.stage==='failed') return '查资料或加入队列失败';
  if(p.stage==='research') return '等着查资料';
  if(drawing==='正在尝试') return drawing;
  if(drawing==='已画好，待分享') return '画好了，等着分享';
  if(w?.status==='failed') return '上次绘画失败，去「想做的事」查看';
  return drawing || (w?'排队等画':'未找到心愿记录');
}
function describe(store,now=new Date()) {
  const wishes=new Map((store.workshopWishes||[]).map(w=>[w.id,w]));
  return (store.story?.plans||[]).map(p=>{
    const w=wishes.get(p.id);
    const drawing=drawingStatus(store,p.subject,w?.time || p.time,p.id,now,w?.resumedAt || w?.time || p.time);
    const waiting=drawing==='已画好，待分享';
    return {...p,wish:w?.status,waiting,label:status(p,w,now,w && drawing)};
  });
}
function settle(state) {
  const s=state.story;
  if(!s?.plans.length) return state;
  const byId=new Map(state.wishes.map(w=>[w.id,w]));
  let changed=false, frame=s.frame, stamp=-Infinity;
  const plans=s.plans.map(p=>{
    if(p.stage!=='draw') return p;
    const w=byId.get(p.id);
    if(w && !w.cancelledAt && w.status!=='finished') return p;
    changed=true;
    if(!w || w.cancelledAt) return {...p,stage:'cancelled',paused:false};
    if(p.hang && (Date.parse(w.finishedAt)||0)>stamp) {stamp=Date.parse(w.finishedAt)||0;frame=w.image;}
    return {...p,stage:'done',paused:false,image:w.image,finished:w.finishedAt};
  });
  return changed?{...state,story:{...s,plans,frame}}:state;
}
function stop(state,key,before,until) {
  const {subjectKey}=require('./image');
  const match=t=>subjectKey(t.subject)===key && Date.parse(t.time)<=before;
  let changed=false;
  const plans=state.story?.plans.map(p=>{
    if(!open(p) || !match(p)) return p;
    changed=true;
    return until?{...p,holdUntil:until}:{...p,stage:'cancelled',paused:false};
  });
  const wishes=state.wishes.map(w=>{
    if(w.status==='finished' || w.cancelledAt || !match(w)) return w;
    changed=true;
    return until?{...w,pausedUntil:Math.max(w.pausedUntil||0,until)}:{...w,cancelledAt:new Date(before).toISOString()};
  });
  return changed?{...state,wishes,...(plans?{story:{...state.story,plans}}:{})}:state;
}
module.exports={drawingStatus,open,paused,blocked,describe,settle,stop,FOREVER};
