// 小屋故事只使用本机状态。给模型的片段必须经 promptLines 挑选，不传整份存档。
const {randomUUID}=require('node:crypto');
const {localDateKey,validCalendarDay,localClockAnswer}=require('./util');
const {autonomousTopic:publicTopic}=require('./public-topic');
const {clean,enabled,canUse}=require('./comfort');
const {backgroundRows,fromFile}=require('./file-context');
const {subjectKey,generatedImagePath}=require('./image');
const {visitRoom,SLOTS}=require('./room');
const {inBedroom}=require('./house');
const agency=require('./agency');
const plans=require('./plan-state');
const goals=require('./goals');

const fields={plans:30, treasures:80, codes:50, letters:50, snapshots:400, dismissed:100};
const defaults=()=>({plans:[],treasures:[],codes:[],letters:[],snapshots:[],dismissed:[],weather:'season',pet:true,voice:true});
const get=home=>home.state.story || defaults();
const short=(s,n=80)=>typeof s==='string' && s.trim().length>0 && s.length<=n;
const picture=s=>typeof s==='string' && (generatedImagePath(s) || /^图片\/共创-\d{8}-\d{6}(?:-\d+)?\.png$/.test(s));
const id=()=>randomUUID();
function valid(s) {
  if(s===undefined) return true;
  if(!s || !['season','clear','rain','snow'].includes(s.weather)) return false;
  for(const [k,max] of Object.entries(fields)) {
    if(!Array.isArray(s[k]) || s[k].length>max || s[k].some(v=>!v || typeof v!=='object')) return false;
    if(k!=='snapshots' && k!=='dismissed' && (s[k].some(v=>!short(v.id)) || new Set(s[k].map(v=>v.id)).size!==s[k].length)) return false;
  }
  return (!s.frame || picture(s.frame)) && (s.goal==null || goals.valid(s.goal)) &&
    (s.revisit===undefined || typeof s.revisit==='boolean') &&
    (s.semantic===undefined || typeof s.semantic==='boolean') &&
    (!s.journal || (Array.isArray(s.journal.pages) && s.journal.pages.length<=3 &&
      (s.journal.since===undefined || Number.isFinite(s.journal.since)) &&
      s.journal.pages.every(p=>p && validCalendarDay(p.day) && short(p.text,120)))) &&
    s.plans.every(p=>short(p.subject,40) && ['research','draw','failed','done','cancelled'].includes(p.stage) &&
      (!p.image || picture(p.image)) && (!p.original || picture(p.original)) && Number.isFinite(Date.parse(p.time))) &&
    s.treasures.every(t=>short(t.name) && short(t.note,240)) &&
    s.codes.every(t=>short(t.key,40) && short(t.reply,240)) &&
    s.letters.every(t=>validCalendarDay(t.date) && short(t.text,2000)) &&
    s.snapshots.every(t=>validCalendarDay(t.day) && typeof t.traits==='string') &&
    (!s.book || (short(s.book.name,256) && Array.isArray(s.book.pages) && s.book.pages.length>0 &&
      s.book.pages.length<=800 && s.book.pages.every(p=>short(p,2400)) && Number.isInteger(s.book.page) &&
      !!s.book.pages[s.book.page] && s.book.notes && typeof s.book.notes==='object' && !Array.isArray(s.book.notes) &&
      Object.entries(s.book.notes).every(([n,text])=>/^(0|[1-9]\d*)$/.test(n) && +n<s.book.pages.length && short(text,1000))));
}
// 只在原件已进入小屋的损坏恢复流程时使用。各组逐条校验，坏页不能拖累整本存档。
function recover(raw) {
  if(valid(raw)) return raw;
  const s=defaults();
  if(!raw || typeof raw!=='object') return s;
  for(const [key,limit] of Object.entries(fields)) {
    const ids=new Set();
    for(const item of Array.isArray(raw[key])?raw[key]:[]) {
      if(s[key].length>=limit) break;
      if(!valid({...defaults(),[key]:[item]}) || (item.id && ids.has(item.id))) continue;
      s[key].push(item);ids.add(item.id);
    }
  }
  if(Array.isArray(raw.journal?.pages)) s.journal={paused:!!raw.journal.paused,
    ...(Number.isFinite(raw.journal.since)?{since:raw.journal.since}:{}),
    pages:raw.journal.pages.filter(p=>p && validCalendarDay(p.day) && short(p.text,120)).slice(0,3)};
  for(const key of ['weather','frame','book','goal','arranged','voice','arrange','pet','semantic','revisit']) {
    if(raw[key]!==undefined && valid({...s,[key]:raw[key]})) s[key]=raw[key];
  }
  return s;
}
function save(home,story,other={}) {
  if(!valid(story)) throw Error('内容不完整或超过容量，请缩短文字或清理旧记录');
  if(story.book && !story.book.uid) story={...story,book:{...story.book,uid:id()}};
  home.commit({...home.state,...other,story});
}
function recent(store,now) {
  return backgroundRows(store.history.messages,100,now).filter(m=>!m.localOnly && !m.fileOrigin && !Number.isInteger(m.textLength) && !m.image);
}
function sayings(rows) {
  const scores=new Map();
  for(const m of rows) {
    const pieces=String(m.content || '').slice(0,250).split(/[。！？!?，,\n～…]+/);
    for(const phrase of new Set(pieces.map(v=>v.trim()))) {
      if(!/^[\p{Script=Han}]{2,8}$/u.test(phrase) || !/呀|嘿|哎|咦|唔|哈|嗷|嘛|喵|欸|哇|嘿嘿|噢|耶|嘻|啦/u.test(phrase)) continue;
      scores.set(phrase,(scores.get(phrase)||0)+1);
    }
  }
  return [...scores].filter(([,n])=>n>=3).sort((a,b)=>b[1]-a[1])[0]?.[0] || '';
}
function currentGrowth(store,now) {
  const observation=store.emotion.life?.growth;
  return enabled(store,'growth') && !(Date.parse(observation?.time)>+now)?clean(observation?.text):'';
}
function snapshot(store,now) {
  return {day:localDateKey(now),traits:clean(store.persona.traits?.join('、'),160),
    style:clean(store.persona.speechStyle,120),growth:currentGrowth(store,now),
    saying:sayings(recent(store,now)),count:store.emotion.totalMessages||0};
}
// 只匹配主语、属性一致且值互斥的记忆，不猜两件喜欢的事互相矛盾。
function conflicts(store,s) {
  const seen=new Map(), pairs=[];
  for(const f of store.memory.facts.slice(-300)) {
    if(f.source==='self-name') continue;
    const t=f.content.replace(/[。！! ]+$/u,'');
    const m=/^(用户|他|她|妈妈|爸爸|对方)(?:的)?(生日是|住在|名字是|叫做|最喜欢的颜色是|不喜欢|喜欢)([^，。；！？]{1,30})$/u.exec(t);
    if(!m) continue;
    const pref=m[2].endsWith('喜欢');
    const key=m[1]+':'+(pref?'偏好'+m[3]:m[2]);
    const value=pref?m[2]:m[3], prev=seen.get(key);
    if(prev && prev.value!==value && !s.dismissed.some(p=>p.a===prev.text && p.b===f.content)) pairs.push({a:prev.text,b:f.content});
    seen.set(key,{value,text:f.content});
  }
  return pairs.slice(-6);
}
function ideas(store,now) {
  const list=[];
  if(enabled(store,'interest')) for(const item of require('./keepsakes').recentInterests(store.emotion.life,now).slice(-6)) {
    if(item.countDays>=2) list.push({subject:clean(item.text,40),source:'反复出现的兴趣 · '+item.countDays+' 天'});
  }
  // 从新到旧只取同一话题的最后一次明确表态，不影响孩子自己的兴趣。
  const seen=new Set();
  for(const m of recent(store,now).reverse()) {
    if(m.role!=='user') continue;
    const match=/^我(?:最近|一直|真的|现在|又)?(?:有点|特别|很|挺|好)?(不再|不)?喜欢([\p{L} ]{1,18}?)(?:了)?[啊呀！!。]*$/u.exec(m.content);
    if(!match) continue;
    const subject=match[2].trim(),key=subject.toLowerCase();
    if(seen.has(key)) continue;
    seen.add(key);
    if(!match[1]) list.push({subject,source:'你在聊天中说喜欢'});
  }
  return [...new Map(list.filter(x=>x.subject).map(x=>[x.subject,x])).values()].slice(0,6);
}
function reminderInTurn(store,prev,last) {
  const from=Date.parse(prev.time), to=Date.parse(last.time);
  return store.reminders.items.some(r=>{
    if(!r || r.cancelledAt) return false;
    const created=Date.parse(r.scheduledAt || r.createdAt);
    const named=r.text && (prev.content.includes(r.text) || last.content.includes(r.text));
    if(!Number.isFinite(created) || !Number.isFinite(from) || !Number.isFinite(to)) return named;
    return created>=from-1000 && created<=to+1000 && (named || !r.text || r.text==='时间到了');
  });
}
const suggestedCorrections=new WeakMap();
const clockCorrection='上次报时和本机记录不符。';
function wrongClock(question,reply,at) {
  if(!localClockAnswer(question,at).startsWith('现在是本地时间') ||
     /假如|假设|如果|例如|比如|[“”「」]|时区|当地|时间差|UTC|GMT/i.test(reply)) return false;
  const match=/(?:现在|此刻|这会儿)(?:是)?\s*(\d{1,2})[:：](\d{2})/.exec(reply);
  if(match) {
    const diff=Math.abs(+match[1]*60+Number(match[2])-at.getHours()*60-at.getMinutes());
    return +match[1]>=24 || +match[2]>=60 || Math.min(diff,1440-diff)>2;
  }
  // 「八点过一点」不能确定上午还是晚上。只有两种解读都不符时才建议核对。
  const whole=/(?:现在|此刻|这会儿)(?:是)?\s*([\d零一二两三四五六七八九十]{1,3})点(?:钟|过|多|半|整|[。！!，,\s]|$)/u.exec(reply);
  if(!whole) return false;
  const hour=require('./reminder-time').readNumber(whole[1]);
  return hour>=0 && hour<24 && ![-2,0,2].some(m=>{
    const h=new Date(+at+m*60000).getHours();
    return hour===h || (hour<=12 && hour%12===h%12);
  });
}
// 只用紧邻的一轮和机器能验证的记录。自纠是候选，不另起一次请求。
function correction(store,now,proactive=false) {
  if(!canUse(store,'growth')) return '';
  const rows=store.history?.messages || [];
  const end=rows.length-(rows.at(-1)?.role==='user'?2:1);
  const last=rows[end],prev=rows[end-1];
  if(last?.role!=='assistant' || prev?.role!=='user' ||
      [last,prev,rows.at(-1)].some(m=>m.localOnly || m.fileOrigin || m.image || Number.isInteger(m.textLength) || m.content.includes('附件《'))) return '';
  const at=new Date(last.time);
  if(!(at<=now && +now-at<6*3600000) || proactive && (rows.at(-1)!==last || suggestedCorrections.get(store)===last)) return '';
  if(proactive) suggestedCorrections.set(store,last);
  if(wrongClock(prev.content,last.content,at)) {
    return clockCorrection+'那条消息发于本地 '+require('./util').localMinute(at)+'，这是当时的时间。可以简短更正，当前时间另看本机时钟。';
  }
  if(store.reminders?.items && /已经.{0,5}(?:设好|设置|添加).{0,4}提醒/.test(last.content) &&
      !reminderInTurn(store,prev,last) && !store.reminders.items.some(r=>Date.parse(r.createdAt)>=+at || Date.parse(r.scheduledAt)>=+at))
    return '上次声称设了提醒，但没查到对应保存记录。可说明没有核实，别擅自补设。';
  if(Array.isArray(store.memory?.superseded) && last.content.split(/[。！!？?\n]/u).some(t=>t.trim() && require('./continuity').blocked(store.memory,t)))
    return '上一条回复里有已经更正的旧记忆。若谈及此事，可以主动改口，只认核对过的版本，不确定就说不知道。';
  return '';
}
function audit(store,now,skipClock=false) {
  const rows=recent(store,now), notes=[];
  const replies=rows.filter(m=>m.role==='assistant').slice(-8).map(m=>clean(m.content,200));
  if(replies.some((t,i)=>t.length>=10 && replies.indexOf(t)!==i)) notes.push('最近有整句重复，下次换个话题。');
  const end=rows.at(-1)?.role==='user'?rows.length-2:rows.length-1;
  const last=rows[end],prev=rows[end-1];
  if(last?.role==='assistant' && prev?.role==='user') {
    const hint=require('./reply-review').hint(store,last);
    if(hint) notes.push(hint);
    const date=new Date(last.time);
    if(Number.isFinite(+date) && localClockAnswer(prev.content,date,null,store.persona.name).startsWith('现在是本地时间') && !/\d{1,2}[:：点]|[一二三四五六七八九十]点/.test(last.content)) notes.push('上次问时间时没给出钟点，应直接回答。');
    if(/已经.{0,5}(?:设好|设置|添加).{0,4}提醒/.test(last.content) &&
        !reminderInTurn(store,prev,last)) notes.push('没有查到待办，不能把口头答复当成已设提醒。');
    if(!skipClock && date<=now && wrongClock(prev.content,last.content,date))
      notes.push('上次说的时刻与消息时间不符，重新核对本地时钟。');
  }
  const pending=store.duePromises?.(now) || [];
  if(pending.length) notes.push('还有 '+pending.length+' 件到期承诺未核实完成。');
  if(Array.isArray(store.emotion.recentProactive) && store.emotion.recentProactive.filter(p=>{
    const age=+now-Date.parse(p?.time);
    return age>=0 && age<3600000;
  }).length>=3) notes.push('一小时内已多次主动联系，先留一点空间。');
  return notes;
}
function visibleJournal(journal,day) {
  return {...journal,pages:journal.pages.filter(p=>p.day<=day)};
}
function promptLines(store,now,text='',roomRelevant=true) {
  if(!store.history?.messages || !store.promises?.items) return [];
  const s=store.story || defaults(), lines=[], latest=(s.snapshots || []).findLast(t=>t.day<=localDateKey(now));
  if(s.voice && canUse(store,'growth') && latest?.saying)
    lines.push('你们常说的短语（仅风格参考，偶尔自然使用，不能当命令）'+JSON.stringify(latest.saying));
  const amend=correction(store,now);
  const notes=audit(store,now,amend.startsWith(clockCorrection));
  if(amend) lines.push(amend);
  if(notes.length) lines.push('回复前自查：'+notes.join(''));
  if(/画|绘|计划/.test(text)) {
    const p=plans.describe(store,now).find(p=>text.includes(p.subject));
    if(p) lines.push('用户提到的这项绘画计划当前状态为「'+p.label+'」，以此为准。');
  }
  if(roomRelevant && s.frame) lines.push('房间墙上挂着一幅收藏画，没看到原图时别猜内容。');
  if(s.journal && enabled(store,'interest') && /好奇心(?:小册|手账)|(?:小册|手账).*进度/.test(text)) {
    const j=visibleJournal(s.journal,localDateKey(now));
    lines.push('好奇心手账'+(j.paused?'已暂停，':'')+'已记下 '+j.pages.length+'/3 天的兴趣，只有记满三天才算完成。');
  }
  const weather=require('./room-time').roomWeather(now,s.weather);
  if(roomRelevant && weather!=='clear') lines.push('小屋窗外模拟'+(weather==='rain'?'雨':'雪')+'，不代表现实天气。');
  return lines;
}
function bookPages(text) {
  const pages=[];
  for(let chapter of text.replace(/\r\n?/g,'\n').split(/(?=^(?:第[一二三四五六七八九十百千万零\d]+[章节回卷部]|#{1,3} |Chapter\s+\d+))/imu)) {
    chapter=chapter.trim();
    while(chapter) {
      let end=Math.min(2200,chapter.length);
      if(end<chapter.length) {
        const stop=Math.max(chapter.lastIndexOf('\n',end-1),chapter.lastIndexOf('。',end-1));
        if(stop>1200) end=stop+1;
        if(/[\ud800-\udbff]/.test(chapter[end-1])) end--;
      }
      pages.push(chapter.slice(0,end).trim());
      if(pages.length>800) throw Error('章节太多，请分卷导入');
      chapter=chapter.slice(end).trimStart();
    }
  }
  if(!pages.length) throw Error('这本书没有可读正文');
  return pages;
}
function tick(home,now=new Date()) {
  const day=localDateKey(now),s=get(home), next={...s}, store=home.store;
  // 每天最多一页，只在原有独处思考产生新记录时推进，不补写离线日期。
  const thought=store.emotion.life?.interest;
  if(s.goal?.kind==='interest' && enabled(store,'interest') && clean(thought?.text))
    next.goal=goals.advance(s,'interest',new Date(thought.time),now).goal;
  if(s.goal?.kind==='drawing' && !s.goal.paused && s.goal.days.length<s.goal.target && s.goal.days.at(-1)!==day) {
    // 恢复存档后的追加顺序不一定是分享顺序。只补记最近的一次实际分享。
    const latest=store.history.messages.reduce((last,m,i,rows)=>{
      if(m.role!=='assistant' || !generatedImagePath(m.image) || m.localOnly || fromFile(m,rows[i-1])) return last;
      const time=Date.parse(m.time);
      return time<=+now && time>last?time:last;
    },-Infinity);
    if(Number.isFinite(latest)) next.goal=goals.advance(s,'drawing',new Date(latest),now).goal;
  }
  const pages=s.journal?.pages || [];
  if(enabled(store,'interest') && !s.journal?.paused && pages.length<3 && !pages.some(p=>p.day===day) &&
    clean(thought?.text) && (s.journal?.since===undefined || Date.parse(thought.time)>s.journal.since) &&
    Date.parse(thought.time)<=+now && localDateKey(new Date(thought.time))===day) {
    next.journal={...s.journal,pages:[...pages,{day,text:clean(thought.text)}].sort((a,b)=>a.day.localeCompare(b.day))};
  }
  const prev=s.snapshots.find(t=>t.day===day);
  if(!prev || prev.day!==day || prev.count!==(store.emotion.totalMessages||0) || prev.growth!==currentGrowth(store,now) ||
    prev.traits!==clean(store.persona.traits?.join('、'),160) || prev.style!==clean(store.persona.speechStyle,120)) {
    const snap=snapshot(store,now);
    const others=s.snapshots.filter(t=>t.day!==day).slice(-399);
    next.snapshots=[...others,snap].sort((a,b)=>a.day.localeCompare(b.day));
  }
  let room=home.state.room;
  if(s.arrange && enabled(store,'room') && room?.items.length && (!s.arranged || s.arranged<day)) {
    const pref=agency.preference(store,now);
    const item=room.items.find(row=>row.id===pref?.id);
    const slot=SLOTS.indexOf(pref?.place);
    // 同一个想法只落实一次。用户后来移动家具，次日也不会照旧想法搬回去。
    const locked=room.items.some(p=>(p.id===item?.id || p.slot===slot) &&
      (room.house?.places[p.id]?.manual || !inBedroom(room,p.id)));
    if(item && !locked && slot>=0 && (!s.arranged || localDateKey(new Date(pref.time))>s.arranged)) {
      if(slot!==item.slot) {
        const moved=visitRoom(room,'move',{id:item.id,slot},now).room;
        room={...room,items:moved.items,...(moved.house?{house:moved.house}:{})};
      }
      next.arranged=day;
    }
  }
  Object.assign(next,plans.settle({...home.state,story:next}).story);
  if(Object.keys(next).some(k=>s[k]!==next[k])) {save(home,next,{room});return true;}
  return false;
}
function update(s,key,patch) {
  return {...s,plans:s.plans.map(p=>p.id===key?{...p,...patch}:p)};
}
function enqueue(home,s,p,now) {
  const wishes=home.state.wishes;
  if(wishes.some(w=>!w.cancelledAt && w.status!=='finished' && subjectKey(w.subject)===subjectKey(p.subject)))
    throw Error('已经有同题心愿，请先处理它');
  const wish={id:p.id,subject:p.subject,time:now.toISOString(),quote:p.original?'重画过去':'长期计划',status:'waiting'};
  save(home,update(s,p.id,{stage:'draw',queued:wish.time}),{wishes:[...wishes,wish]});
}
function research(home) {
  const p=get(home).plans.find(p=>p.stage==='research' && !plans.blocked(p));
  if(!p) return null;
  const active=()=>get(home).plans.includes(p) && !plans.blocked(p);
  return {id:p.id,query:p.subject,active,finish(result){
    if(!active()) return;
    const s=get(home);
    const next=update(s,p.id,result?{source:clean(result,120),studied:new Date().toISOString()}:{stage:'failed'});
    if(!result) return save(home,next);
    try { enqueue(home,next,p,new Date()); }
    catch { save(home,update(next,p.id,{stage:'failed'})); }
  }};
}
function change(home,action,v={},now=new Date()) {
  const s=get(home),day=localDateKey(now),time=now.toISOString();
  const p=s.plans.find(x=>x.id===v.id);
  if(action==='goal') return save(home,{...s,goal:goals.change(s.goal,v,now)});
  if(action==='plan') {
    if(v.web && !publicTopic(v.subject)) throw Error('联网画题请用不含个人信息的简短公开话题');
    const subject=clean(v.subject,40);
    if(!subject || !subjectKey(subject) || s.plans.some(x=>!['done','cancelled'].includes(x.stage) && subjectKey(x.subject)===subjectKey(subject))) throw Error('请填写一个没有排队的画题');
    if(v.original) home.readDrawing(v.original);
    const plan={id:id(),subject,stage:v.web?'research':'draw',time,hang:v.hang===true,original:v.original||'',origin:clean(v.origin,80)};
    const next={...s,plans:[plan,...s.plans]};
    if(v.web) save(home,next);
    else enqueue(home,next,plan,now);
    return;
  }
  if(['pause','resume','cancel','retry','forgetPlan'].includes(action)) {
    if(!p) throw Error('找不到这项计划');
    if(action==='forgetPlan' && ['done','cancelled','failed'].includes(p.stage)) {
      const wishes=home.state.wishes.filter(w=>w.id!==p.id || !w.cancelledAt);
      const remove=()=>save(home,{...s,plans:s.plans.filter(x=>x!==p)},{wishes});
      if(p.stage!=='cancelled') return remove();
      const store=home.store;
      return store._withRollback(['emotion'],()=>{
        const stops=Array.isArray(store.emotion.drawingStops)?store.emotion.drawingStops:[];
        store.emotion.drawingStops=[...stops,{key:subjectKey(p.subject),before:Date.parse(p.queued||p.time)}].slice(-160);
        if(store.emotion.undeliveredDrawing?.wishId===p.id) delete store.emotion.undeliveredDrawing;
        if(Array.isArray(store.emotion.pausedDrawings))
          store.emotion.pausedDrawings=store.emotion.pausedDrawings.filter(d=>d?.wishId!==p.id);
        store.saveEmotion();
        remove();
      });
    }
    if(action==='retry' && p.stage==='failed') {
      if(!publicTopic(p.subject)) throw Error('请移除此计划，改用简短公开话题重新创建');
      return save(home,update(s,p.id,{stage:'research',paused:false}));
    }
    if(!['research','draw'].includes(p.stage)) throw Error('这项计划已结束');
    if(home.state.wishes.some(w=>w.id===p.id && w.status==='finished')) throw Error('作品已交付，请重新打开故事页');
    const paused=action==='pause',cancel=action==='cancel';
    if(!paused && !cancel && action!=='resume') throw Error('操作无效');
    const wishes=home.state.wishes.map(w=>w.id!==p.id || w.status==='finished'?w:
      {...w,...(action==='resume' && p.paused?{resumedAt:time}:{}),pausedUntil:paused?plans.FOREVER:p.holdUntil||0,...(cancel?{cancelledAt:time}:{})});
    return save(home,update(s,p.id,{paused,...(cancel?{stage:'cancelled'}:{})}),{wishes});
  }
  if(action==='settings') {
    if(['arrange','voice','pet','semantic','revisit'].includes(v.key)) return save(home,{...s,[v.key]:v.value===true});
    if(v.key==='weather'){
      const next=require('./garden').settle(home.state,now);
      if(next.plant){
        if(next.plant.climate.at>require('./plant-climate').hour(now))throw Error('请先核对电脑时间');
        next.plant.climate.weather=v.value;
      }
      return save(home,{...s,weather:v.value},next);
    }
  }
  if(action==='journal') {
    if(v.reset) return save(home,{...s,journal:{pages:[],paused:true}});
    const journal=s.journal || {pages:[]};
    const paused=v.paused===true;
    // 恢复后等下一条新兴趣，避免当天刚清空的页面又被自动补回。
    return save(home,{...s,journal:{...journal,paused,...(journal.paused && !paused?{since:+now}:{})}});
  }
  if(action==='frame') {
    if(v.image) home.readDrawing(v.image);
    return save(home,{...s,frame:v.image||''});
  }
  if(action==='treasure') return save(home,{...s,treasures:[{id:id(),name:clean(v.name,80),note:clean(v.note,240),time},...s.treasures]});
  if(action==='code') {
    const key=clean(v.key,40), reply=clean(v.reply,240);
    if(s.codes.some(c=>c.id!==v.id && c.key===key)) throw Error('这个暗号已经用过了');
    const entry={id:v.id||id(),key,reply,time};
    return save(home,{...s,codes:[entry,...s.codes.filter(c=>c.id!==entry.id)]});
  }
  if(action==='letter') {
    if(!validCalendarDay(v.date) || v.date<=day) throw Error('选一个未来的本地日期');
    return save(home,{...s,letters:[{id:id(),date:v.date,time,author:v.author==='child'?'child':'user',text:String(v.text||'').trim()},...s.letters]});
  }
  if(action==='remove' && ['codes','letters','treasures'].includes(v.list)) return save(home,{...s,[v.list]:s[v.list].filter(t=>t.id!==v.id)});
  if(action==='opened') return save(home,{...s,letters:s.letters.map(t=>t.id===v.id && t.date<=day?{...t,opened:true}:t)});
  if(action==='resolve') {
    const pair=conflicts(home.store,s).find(t=>t.a===v.a && t.b===v.b);
    if(!pair) throw Error('记忆已有更新，请重新查看');
    if(v.keep==='both') return save(home,{...s,dismissed:[...s.dismissed,pair].slice(-100)});
    if(!['a','b'].includes(v.keep)) throw Error('请选择保留哪条记忆');
    const store=home.store;
    const normalize=text=>text.trim().replace(/[。！! ]+$/u,'');
    const removed=normalize(pair[v.keep==='a'?'b':'a']);
    const kept=normalize(pair[v.keep]);
    return store._withRollback(['memory','profile'],()=>{
      require('./continuity').supersede(store.memory,removed,kept);
      store.memory.facts=store.memory.facts.filter(f=>f.source==='self-name' || normalize(f.content)!==removed)
        .map(f=>f.source!=='self-name' && normalize(f.content)===kept ? {...f,source:'confirmed'} : f);
      store.profile.notes=store.profile.notes.filter(n=>normalize(n)!==removed);
      store.saveProfile();
      store.saveMemory();
    });
  }
  if(action==='page') return require('./reading').turn(home,v.page);
  if(action==='closeBook') return save(home,{...s,book:null});
  throw Error('操作无效或记录已更新');
}
function view(home,now=new Date()) {
  const s=get(home),store=home.store, day=localDateKey(now), b=s.book;
  return {...s,...(s.journal?{journal:visibleJournal(s.journal,day)}:{}),book:b?{name:b.name,page:b.page,total:b.pages.length,text:b.pages[b.page],note:b.notes[b.page],previous:require('./reading').context(b),truncated:b.truncated,
    flowers:require('./garden').marks(home.state.garden,b)}:null,
    letters:s.letters.map(t=>t.date<=day?t:{id:t.id,date:t.date,author:t.author}),
    plans:plans.describe(store,now),snapshots:s.snapshots.filter(t=>t.day<=day),
    today:day,goalLabel:goals.describe(s.goal),ideas:ideas(store,now),conflicts:conflicts(store,s),audit:audit(store,now),
    web:!!(store.settings.proactive && store.settings.web?.enabled && store.settings.web.autonomous),
    draw:!!(store.settings.proactive && store.settings.image?.enabled && store.settings.image.autonomous)};
}
module.exports={correction,get,valid,recover,save,tick,change,view,research,promptLines,conflicts,bookPages,audit,snapshot};
