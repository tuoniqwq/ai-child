// 不复制聊天原文。近期与归档的引文都需核对消息时间、内容摘要和隐私标记。
const {backgroundRows}=require('./file-context');
const {localDateKey}=require('./util');
const {createHash}=require('node:crypto');
const digest=text=>createHash('sha256').update(text).digest('hex');
const key=text=>text.trim().replace(/[。！! ]+$/u,'');
const blocked=(memory,text)=>Array.isArray(memory?.superseded) && memory.superseded.includes(digest(key(text)));
function evidenceRows(store,count=30,now=new Date()) {
  return backgroundRows(store.history.messages,count,now).filter(m=>m.role==='user' && typeof m.content==='string' && !m.localOnly && !m.image &&
    !m.fileOrigin && !m.content.includes('附件《') && Number.isFinite(Date.parse(m.time)));
}
function evidence(rows,quote) {
  if(typeof quote!=='string' || quote.trim().length<4 || quote.length>100) return;
  const matches=rows.filter(m=>m.content.includes(quote.trim()));
  if(matches.length!==1) return;
  const m=matches[0];
  return {at:m.time,hash:digest(m.content),offset:m.content.indexOf(quote.trim()),length:quote.trim().length};
}
function quote(m,proof) {
  if(!proof || m?.role!=='user' || m.time!==proof.at || typeof m.content!=='string' || m.localOnly ||
    m.fileOrigin || m.image || m.content.includes('附件《') || !Number.isInteger(proof.offset) || proof.offset<0 ||
    !Number.isInteger(proof.length) || proof.length<4 || proof.length>100 || digest(m.content)!==proof.hash) return '';
  return m.content.slice(proof.offset,proof.offset+proof.length);
}
async function originalQuote(store,v) {
  const fact=store.memory.facts[v.index];
  if(!fact?.evidence || fact.content!==v.text || fact.evidence.at!==v.at) return '';
  const result=await require('./historyview').archivedQuote(store,v.at,m=>quote(m,fact.evidence));
  return !store.locked && store.memory.facts[v.index]===fact ? result:'';
}
function facts(store) {
  // 导入或连续收发时可能共用时间戳。只在同一组里按原文摘要核对。
  const recent=new Map();
  for(const m of store.history.messages) {
    if(m.role!=='user') continue;
    if(!recent.has(m.time)) recent.set(m.time,[]);
    recent.get(m.time).push(m);
  }
  return store.memory.facts.flatMap((f,index)=>{
    if(f.source==='self-name') return [];
    const proof=f.evidence;
    let excerpt='';
    for(const m of recent.get(proof?.at) || []) {
      excerpt=quote(m,proof);
      if(excerpt) break;
    }
    return [{index,text:f.content,time:f.time,source:f.source,at:proof?.at,excerpt,correctedAt:f.correctedAt}];
  }).reverse();
}
function supersede(memory,removed,kept) {
  const hashes=Array.isArray(memory.superseded)?memory.superseded:[];
  const keep=digest(key(kept));
  memory.superseded=[...new Set([...hashes,digest(key(removed))])].filter(h=>h!==keep).slice(-300);
}
function correct(store,v) {
  const f=store.memory.facts[v.index], text=typeof v.text==='string'?v.text.trim():'';
  if(!Number.isInteger(v.index) || !f || f.source==='self-name' || f.content!==v.old || f.time!==v.time)
    throw Error('记忆已经变动，请重新打开');
  if(!text || text.length>200) throw Error('请写下 1 到 200 字的更正');
  if(store.memory.facts.some(t=>t!==f && key(t.content)===key(text))) throw Error('已有同样的记录，请核对后再改');
  store._withRollback(['memory','profile'],()=>{
    const memory=store.memory, old=key(f.content);
    supersede(memory,f.content,text);
    memory.facts=memory.facts.map(t=>t===f?{content:text,time:f.time,correctedAt:new Date().toISOString(),
      importance:Math.max(Number(f.importance)||2,4),source:'confirmed'}:t);
    store.profile.notes=store.profile.notes.filter(n=>key(n)!==old);
    store.saveProfile();
    store.saveMemory();
  });
}

// 仅临时续聊遵守这个窗口。旧便签继续使用原有的单次授权。
function topicOpen(t,now=new Date()) {
  if(!t.proactive || t.done || t.offered || Date.parse(t.created)>+now) return false;
  if(!t.thread) return true;
  if(t.passed) return false;
  const created=new Date(t.created);
  return Number.isFinite(+created) && localDateKey(created)<localDateKey(now) && +now- +created<7*86400000;
}
function progress(home,now=new Date()) {
  const store=home.store;
  const {drawingSubject}=require('./proactive');
  const {drawingStatus}=require('./plan-state');
  const rows=(store.promises?.items||[]).map(p=>({text:p.text,time:p.saidAt,due:p.dueAt,
    closed:!!(p.cancelledAt || p.done || p.expiredAt),
    type:p.by==='user'?'你的约定':'孩子的约定',status:p.cancelledAt?'已取消':p.done?'已完成':p.expiredAt?'已过期':
      (p.pausedUntil>+now?'已暂停':p.by!=='user' && drawingStatus(store,drawingSubject(p.text,true),p.saidAt,null,now)) || (+now>Date.parse(p.dueAt)?'到期未确认':'已约定')}));
  for(const r of store.reminders?.items || []) {
    if(r.cancelledAt || r.done) continue;
    rows.push({type:r.dueAt?'提醒':'待办',time:r.createdAt || r.dueAt,due:r.dueAt,text:r.text,
      status:r.deliveredAt?'已提醒，待完成':!r.dueAt?'未设时间':Date.parse(r.dueAt)<=+now?'已到点，等待通知':'等待提醒'});
  }
  const {wishes,suggestions}=home.getWishes(160);
  for(const w of [...wishes,...suggestions]) {
    const plan=store.story?.plans?.find(p=>p.id===w.id);
    rows.push({type:plan?'画画计划':wishes.includes(w)?'钉住的心愿':'曾经想过',text:w.subject,time:w.time,
      closed:w.status==='finished' || !!w.cancelledAt,status:w.status==='finished'?'已分享':plan?.paused || w.pausedUntil>+now?'已暂停':
        drawingStatus(store,w.subject,w.time,w.id,now,w.resumedAt || w.time) || (w.status==='failed'?'上次尝试未成功':wishes.includes(w)?'等待尝试':'尚未约定')});
  }
  const shown=new Set(wishes.map(w=>w.id));
  for(const p of require('./plan-state').describe(store,now)) if(!shown.has(p.id))
    rows.push({type:'画画计划',text:p.subject,time:p.time,status:p.label,closed:['cancelled','done'].includes(p.stage)});
  return rows.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
}
const list=v=>Array.isArray(v)?v:[];
const dateOf=t=>Number.isFinite(Date.parse(t))?localDateKey(new Date(t)):'';
async function calendar(home,day) {
  if(!require('./util').validCalendarDay(day)) throw Error('日期无效');
  const store=home.store;
  const [history,album]=await Promise.all([require('./historyview').dayPreview(store,day),
    require('./keepsakes').readAlbum(store,home)]);
  if(store.locked) throw Error('正在切换记忆');
  const plans=store.promises.items.filter(p=>[p.saidAt,p.dueAt].some(t=>dateOf(t)===day))
    .map(p=>({text:p.text,by:p.by,when:dateOf(p.saidAt)===day?'约定':'到期',state:p.cancelledAt?'取消':p.done?'完成':p.expiredAt?'过期':p.pausedUntil>Date.now()?'已暂停':'未确认完成'}));
  const cards=album.cards.filter(t=>t.date===day);
  const room=home.state.room?.house?.album?.find(s=>s.day===day);
  return {history,room,plans,cards,warning:album.warning,
    opinions:require('./growth').opinions(store,new Date()).filter(t=>dateOf(t.time)===day)};
}

// 时间胶囊只从可展示的过去取材，不自动揭开信件，不采集聊天或附件。
async function capsules(home) {
  const {cards,warning}=await require('./keepsakes').readAlbum(home.store,home);
  const now=new Date(),today=localDateKey(now), days=new Map();
  function entry(day) {
    if(!day || day>=today) return;
    if(!days.has(day)) days.set(day,{day,notes:[]});
    return days.get(day);
  }
  for(const t of cards) {
    const item=entry(t.date);
    if(!item) continue;
    if(t.image && !item.image) {item.image=t.image;item.title=t.title;}
    if(t.kind==='diary' && item.notes.length<2) item.notes.push('日记节选 · '+t.detail);
  }
  const store=home.store, life=store.emotion.life;
  for(const t of require('./growth').opinions(store)) entry(dateOf(t.time))?.notes.push('当时的看法 · '+t.text+'，'+t.why);
  for(const t of list(life?.colors).slice(-30)) {
    const tone={warm:'暖色',cool:'冷色',neutral:'低饱和色'}[t?.key];
    if(typeof tone==='string') entry(dateOf(t.time))?.notes.push('那天的自由画用过'+tone+'背景');
  }
  for(const t of home.state.story?.snapshots||[]) {
    if(t.growth) entry(t.day)?.notes.push('那时的我 · '+require('./comfort').clean(t.growth,80));
  }
  for(const w of home.state.wishes) if(w.subject)
    entry(dateOf(w.time))?.notes.push('当时的画画心愿 · '+w.subject.slice(0,40));
  const items=[...days.values()].filter(t=>t.notes.length || t.image).sort((a,b)=>a.day.localeCompare(b.day));
  for(const item of items) item.notes=[...new Set(item.notes)].slice(0,5);
  const revisits=list(life?.revisits).slice(-20).filter(r=>r?.text && Date.parse(r.time)<=+now && Date.parse(r.source)<=Date.parse(r.time))
    .map(r=>({day:dateOf(r.time),past:dateOf(r.source),text:require('./comfort').clean(r.text,100)}));
  return {items,warning,revisits};
}
module.exports={originalQuote,calendar,capsules,evidenceRows,evidence,facts,correct,blocked,supersede,topicOpen,progress};
