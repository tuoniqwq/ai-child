// 只从已保存的事件生成相册。没有时间的旧记录不猜日期，图片沿用聊天里的相对路径。
const {localDateKey,validCalendarDay}=require('./util');
const {generatedImagePath}=require('./image');
const {catalog:FURNITURE,owned}=require('./house');
const {clean,enabled}=require('./comfort');
const {fromFile}=require('./file-context');

const list=value=>Array.isArray(value)?value:[];
function dayOf(time) {
  if(typeof time!=='string') return '';
  if(validCalendarDay(time)) return time;
  const date=new Date(time);
  return Number.isFinite(+date)?localDateKey(date):'';
}

function interests(life,now=new Date()) {
  const items=[];
  for(const entry of [...list(life?.interests).slice(-32),life?.interest]) {
    const text=clean(entry?.text,120);
    if (!text || typeof entry.time!=='string' || !(Date.parse(entry.time)<=+now)) continue;
    const key=text.toLowerCase().replace(/[\s。？！.?!]+/gu,'');
    if(!key) continue;
    const index=items.findIndex(i=>i.key===key);
    const previous=index<0?null:items.splice(index,1)[0];
    const first=Date.parse(entry.first)<=Date.parse(entry.time)?entry.first:entry.time;
    const count=Number.isSafeInteger(entry.countDays) && entry.countDays>0 ? entry.countDays : 1;
    items.push({key,text,time:entry.time,first:previous?.first || first,...(entry.rested===true?{rested:true}:{}),
      countDays:previous ? previous.countDays + Number(dayOf(previous.time)!==dayOf(entry.time)) : count});
  }
  return items.slice(-32);
}

// 收藏页展示完整经历。聊近况、提议活动时只选近期仍有兴趣的主题。
function recentInterests(life,now=new Date()) {
  return interests(life,now).filter(item=>!item.rested && +now-Date.parse(item.time)<30*86400000);
}

function scanAlbum(store,state,archive,now,summary) {
  const cards=[],images=new Set();
  const counts={art:0,together:0,diary:0,moment:0};
  let latest='';
  const today=localDateKey(now);
  function add(time,kind,title,detail='',image='') {
    const date=dayOf(time);
    if(!date || date>today || (date===today && time!==date && Date.parse(time)>+now) ||
        (image && images.has(image))) return;
    if(image) images.add(image);
    if(summary) {
      counts[kind]++;
      if(date>latest) latest=date;
      return;
    }
    cards.push({date,kind,title,detail:clean(detail,100),image,stamp:Date.parse(time)});
  }
  const named=list(store.emotion.timeline).filter(t=>t?.type==='naming');
  for(const event of named) add(event.time,'moment','有了名字',event.note);
  if (store.persona.name && !named.some(t=>Math.abs(Date.parse(t.time)-Date.parse(store.persona.namedAt))<10000))
    add(store.persona.namedAt,'moment','有了名字',store.persona.name);
  const plant=state.plant;
  if(plant) {
    add(plant.planted,'moment','种下小苗');
    if (validCalendarDay(plant.bloomed)) add(plant.bloomed,'moment','第一次记录到花开');
  }
  for(const item of owned(state.room)) {
    const furniture=FURNITURE.find(f=>f.id===item.id);
    if(furniture) add(item.acquired,'moment','添了'+furniture.name);
  }
  for(const d of list(store.diary?.entries)) {
    if(d && !d.placeholder && d.content) add(d.time || d.date,'diary',summary?'':clean(d.title,48)||'那天的日记',d.content);
  }
  for(const edition of state.editions) add(edition.time,'together','一起画',edition.note,edition.image);
  for(const work of list(store.emotion.life?.sketches).slice(-400)) {
    if(generatedImagePath(work?.image) && Date.parse(work.time)<=+now)
      add(work.time,'art','留在画册里的画','自由创作 · 没有自动发到聊天',work.image);
  }
  for(const rows of [store.history.messages,archive]) {
    for(let i=0;i<rows.length;i++) {
      const m=rows[i];
      if(m?.role!=='assistant' || m.localOnly || !generatedImagePath(m.image) || fromFile(m,rows[i-1])) continue;
      add(m.time,'art',summary?'':clean(m.drawingSubject,48)||'一幅画','',m.image);
    }
  }
  if(summary) return {counts,latest};
  cards.sort((a,b)=>b.date.localeCompare(a.date) || b.stamp-a.stamp);
  return cards;
}

function album(store,state,archive=[],now=new Date()) {
  return scanAlbum(store,state,archive,now,false);
}

async function readAlbum(store,workshop,summary=false) {
  const errors=new Map();
  let archive=[];
  try { archive=await require('./historyview').archivedArtworks(store,errors,!summary); }
  catch { errors.set('all',true); }
  const warning=errors.size?'部分旧作品暂时读不到，以下只统计能读到的记录。':'';
  if(store.locked) throw new Error('正在切换记忆，请重新打开相册');
  if(summary) return {...scanAlbum(store,workshop.state,archive,new Date(),true),warning};
  return {cards:album(store,workshop.state,archive),warning};
}

function activityChanges(life,activity) {
  return {room:activity,roomLog:[...list(life?.roomLog).slice(-95),activity]};
}

// 只认本地实际落盘的结果，不把聊天里的承诺、图片草稿和已过期的提醒算作完成。
function receipts(store,state,now=new Date()) {
  const day=localDateKey(now);
  const today=value=>typeof value==='string' && Date.parse(value)<=+now && dayOf(value)===day;
  const rows=[];
  if(state.plant?.watered===day) rows.push(state.plant.wateredBy==='child'?'它给小花盆浇了水':'小花盆已浇水');
  for(const item of owned(state.room)) {
    if(today(item.acquired)) rows.push('小屋添了'+FURNITURE.find(f=>f.id===item.id).name);
  }
  const count=(items,label)=>{ if(items.length) rows.push(label+items.length+' 次'); };
  count(list(store.reminders?.items).filter(r=>today(r?.deliveredAt)),'已发出提醒 ');
  count(state.editions.filter(d=>today(d.time)),'已保存共创作品 ');
  count(state.wishes.filter(w=>w.status==='finished' && today(w.finishedAt)),'已完成画画心愿 ');
  if(list(store.diary?.entries).some(d=>d?.date===day && !d.placeholder && d.content && (!d.time || d.time===day || today(d.time)))) rows.push('写下了今天的日记');
  return rows;
}

function livingView(store,state,now=new Date()) {
  const life=store.emotion.life || {};
  const roomOn=enabled(store,'room'), interestOn=enabled(store,'interest');
  const recent=list(life.roomLog).slice(-96).filter(a=>a && typeof a.time==='string' &&
    Date.parse(a.time)<=+now && clean(a.text)).reverse().map(a=>({time:a.time,text:clean(a.text,64)}));
  const topics=interestOn?interests(life,now).reverse():[];
  // 关联仅在这份本地视图里生成，不把记忆另存到兴趣记录，也不发送给网络搜索。
  if(topics.length && enabled(store,'recall')) {
    const {recallFacts}=require('./prompt');
    const facts=list(store.memory?.facts).filter(f=>f?.content && !f.fileOrigin && f.source!=='self-name');
    for(const topic of topics) {
      const [related]=recallFacts(facts,topic.text,1);
      if(related && related.content!==topic.text) topic.memory=clean(related.content,80);
    }
  }
  return {roomOn,interestOn,autoWater:state.autoWater===true,now:+now,recent,interests:topics,
    growth:require('./growth').view(store,now),results:receipts(store,state,now)};
}

module.exports={album,readAlbum,interests,recentInterests,livingView,activityChanges,receipts};
