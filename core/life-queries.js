// 对话和意图判断共用同一套只读查询。模型只选查询类型，不提供结果或文件路径。
const {localDateKey,localMinute}=require('./util');
const {subjectKey,generatedImagePath,drawingInquiry}=require('./image');
const {clean,enabled,currentRoomActivity}=require('./comfort');
const {receipts,recentInterests}=require('./keepsakes');
const {backgroundRows}=require('./file-context');

function stripAddress(text,name) {
  let q=text.trim();
  if(name && q.startsWith(name) && /^[，,\s]/.test(q.slice(name.length))) q=q.slice(name.length);
  return q.replace(/^[，,\s]+/,'').replace(/^(?:孩子|宝贝|请问|对了)[，,\s]*/,'');
}

function matchQuery(text,name) {
  if(!text || text.length>120) return null;
  const addressed=stripAddress(text,name);
  const q=addressed.replace(/[呀呢啊吗啦吧哦了？?。！!\s]+$/,'');
  if(/^(?:你)?今天(?:你)?(?:都)?(?:办到|完成|办成|干|做)了?(?:哪些事|点啥|什么事情|什么事|什么|啥)$/.test(q)) return {kind:'results'};
  if(/^(?:你)?(?:今天|昨天|刚才|刚刚|这会儿|现在)(?:你)?(?:都)?在(?:你的)?(?:小屋|房间)(?:里|中)?(?:都|在|又|正|忙着)?(?:做了?什么|做了?啥|干了?什么|干了?啥|干嘛|忙什么|忙啥|忙些什么|都干了些啥)$/.test(q))
    return {kind:'activity'};
  // 只接完整的问句，不能把“你在房间里做什么都行，先陪我聊聊”截成活动查询。
  if(/^(?:你自己|你|现在|刚才|这会儿|此刻|又|都|正|呀|呢|[，,\s]){0,10}在(?:你的)?(?:小屋|房间)(?:里|中|现在|正|在|又|都|\s){0,5}(?:干嘛|做什么|干什么|忙什么|做啥|干啥)$/.test(q))
    return {kind:'activity',current:!q.includes('刚才')};
  if(/^(?:你)?(?:最近|这阵子|这几天)?(?:都)?(?:对什么感兴趣|感兴趣的事有哪些|在研究什么|有什么兴趣|对啥感兴趣)$/.test(q)) return {kind:'interests'};
  if(/^(?:你)?(?:最近|现在|这几天)?(?:在琢磨什么|有什么好奇的事|有什么想弄明白的(?:事|问题)|在好奇什么)$/.test(q)) return {kind:'question'};
  if(/^(?:你)?(?:有没有|有)?给未来的自己写(?:过|了)?信$/.test(q)) return {kind:'letter'};
  if(/^(?:你)?(?:现在|还有|的)?(?:画画进度|画图进度|画画心愿|待画清单|哪些画还没画完|还有哪些画没画完|有哪些画没画完)(?:怎么样|如何|到哪了?)?$/.test(q)) return {kind:'progress'};
  // 明确指向模拟花盆的只读问题，网络慢时也能看到当前读数。不能吞掉同一句的操作。
  if(/^(?:帮我|请|能不能|你|看看|看下|查一下){0,4}(?:(?:小屋里?的?|你的|你种的|你养的)(?:这盆花|那盆花|小花盆|花盆)|小?花盆)(?:现在|今天|里面|里|的|盆土|土壤|土){0,5}(?:干不干|湿不湿|干了没|湿度多少|湿度是多少|缺水吗?|缺不缺水|长势如何|长得怎么样|温度多少|温度是多少|生长进度多少|进度是多少)(?:呀|呢|啊)?(?:[，,]?(?:你)?(?:能不能|可以|帮我)?(?:看看|看一下))?$/u.test(q))return {kind:'plant'};
  const inquiry=drawingInquiry(addressed);
  if(inquiry?.kind==='progress') return inquiry;
  if(/^(?:你)?(?:能不能|能|可以|帮我|给我|请|我想|带我|咱们|我们|一起){0,3}(?:打开|翻翻|翻一下|看一下|看看)(?:你的|我们的|一下)?(?:成长)?相册$/.test(q)) return {kind:'album',view:'album'};
  if(/^(?:请|帮我|给我|我想)?(?:打开|看看|翻翻)(?:你的)?生活手记$/.test(q)) return {kind:'activity',view:'living'};
  if(/^(?:咱们|我们|你)?(?:的)?(?:成长)?相册(?:里|里面)?(?:有些什么|有什么|有哪些回忆|有几张画)$/.test(q)) return {kind:'album'};
  if(/^(?:你)?(?:今天)?(?:你)?(?:给)?(?:小花盆|花盆|小花|花)?(?:今天)?(?:浇过水|浇了水|浇水)(?:了?没(?:有)?)?$/.test(q) && /[?？吗没]/.test(text)) return {kind:'plant'};
  return null;
}

function activity(store,text,now,current) {
  if(!enabled(store,'room')) return '房间自主生活还没开。可以去「设置 → 陪伴增强」打开。';
  const life=store.emotion.life || {};
  const present=current || /现在|此刻|这会儿/.test(text);
  if(present && currentRoomActivity(life.room,now)) return '我'+clean(life.room.text,64)+'。';
  const day=new Date(now), yesterday=text.includes('昨天');
  if(yesterday) day.setDate(day.getDate()-1);
  const log=Array.isArray(life.roomLog)?life.roomLog.slice(-96):[];
  const steps=log.filter(a=>a && Date.parse(a.time)<=+now && localDateKey(new Date(a.time))===localDateKey(day) && clean(a.text))
    .sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)).slice(present || /刚才|刚刚/.test(text)?-1:-4)
    .map(a=>localMinute(new Date(a.time)).slice(-5)+' '+clean(a.text,64));
  return (yesterday?'昨天':'今天')+(steps.length?'在小屋里，'+steps.join('，')+'。':'的小屋手记还没记下活动。');
}

function progress(store,workshop,topic,now) {
  const {wishes:pinned,suggestions=[]}=workshop.getWishes(160);
  const latest=new Map();
  const {drawingSubject}=require('./proactive');
  for(const p of store.promises?.items || []) {
    if(!p || p.by==='user' || !(Date.parse(p.saidAt)<=+now)) continue;
    const subject=drawingSubject(p.text,true);
    if(!subject) continue;
    const k=subjectKey(subject);
    if(Date.parse(latest.get(k)?.time)>Date.parse(p.saidAt)) continue;
    latest.set(k,{subject,time:p.saidAt,pausedUntil:p.pausedUntil,promise:true,
      status:p.cancelledAt?'cancelled':p.expiredAt?'expired':p.done?'finished':'waiting'});
  }
  const wishes=[...pinned];
  const ids=new Set(pinned.map(w=>w.id));
  for(const plan of require('./plan-state').describe(store,now)) {
    if(ids.has(plan.id)) continue;
    const status=plan.stage==='done'?'finished':plan.stage==='research'?'waiting':plan.stage;
    wishes.push({...plan,status,planLabel:plan.label});
  }
  for(const row of latest.values()) {
    if(!wishes.some(w=>subjectKey(w.subject)===subjectKey(row.subject) &&
       (!['cancelled','failed'].includes(w.status) || Date.parse(w.time)>=Date.parse(row.time)) &&
       (w.status!=='finished' || Date.parse(w.finishedAt || w.time)>=Date.parse(row.time)))) wishes.push(row);
  }
  const {drawingStatus}=require('./plan-state');
  function status(w) {
    if(w.status==='cancelled') return '已取消';
    if(w.status==='expired') return '已过期';
    if(w.status==='finished') return '已画好';
    if(w.pausedUntil>+now) return '暂停中';
    const stage=drawingStatus(store,w.subject,w.time,w.id,now,w.resumedAt || w.time);
    if(w.awaitingDelivery || stage==='已画好，待分享') return '已画好，等着发送';
    if(stage) return stage;
    if(w.status==='failed') return '上次没画成，可以在「想做的事」点「画这张」';
    return w.status==='waiting'?'等着画':'只是想过，还没查到后来画好的记录';
  }
  const describe=w=>(w.promise?'约定的':'')+'「'+clean(w.subject,100)+'」'+(w.planLabel || status(w));
  const key=subjectKey(topic);
  if(!key || /^(?:画|那张画|那幅画|你|它|这张画)$/.test(key)) {
    const unfinished=wishes.filter(w=>!['finished','cancelled','expired'].includes(w.status));
    const rows=(unfinished.length?unfinished:wishes.slice(-3)).slice(0,6);
    return rows.length?(rows.some(w=>w.promise || w.planLabel)?'画画进度里，':'钉住的画里，')+rows.map(describe).join('，')+'。':'小屋里还没钉住画画心愿。';
  }
  const candidates=[...wishes,...suggestions].filter(w=>Date.parse(w.time)<=+now);
  const works=backgroundRows(store.history.messages,160).filter(m=>m.role==='assistant' && !m.fileOrigin &&
    m.drawingSubject && generatedImagePath(m.image) && Date.parse(m.time)<=+now);
  const keys=[...new Set([...candidates.map(w=>subjectKey(w.subject)),...works.map(m=>subjectKey(m.drawingSubject))])];
  // 一张旧画的短标题可能与几条新心愿重合，不能只凭旧画就回答已完成。
  const matches=keys.filter(k=>k.includes(key));
  const exact=candidates.some(w=>subjectKey(w.subject)===key) ||
    (keys.includes(key) && !candidates.some(w=>subjectKey(w.subject).includes(key)));
  const hits=exact?[key]:matches;
  if(hits.length>1) return '有好几个相近的画题，能告诉我完整的名字吗？';
  if(!hits.length) return '在画画心愿和近期作品里没对上这个画题。旧画可以到「成长 → 成长相册」找。';
  const matching=candidates.filter(w=>subjectKey(w.subject)===hits[0]).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
  const wish=matching[0];
  if((wish?.promise || wish?.planLabel) && ['cancelled','expired'].includes(wish.status)) return describe(wish)+'。';
  if(matching.filter(w=>w.status && !['finished','cancelled','expired','failed'].includes(w.status)).length>1) return '有好几条同名心愿，在「小屋 → 想做的事」里可以分别看进度。';
  const work=works.findLast(m=>subjectKey(m.drawingSubject)===hits[0] && (!wish || Date.parse(m.time)>=Date.parse(wish.resumedAt || wish.time)));
  if(wish?.stage==='research') return describe(wish)+'。';
  if(work && !(wish?.pausedUntil>Date.parse(work.time))) return '「'+clean(work.drawingSubject,100)+'」已经画好发过了，记录是 '+localMinute(new Date(work.time))+'。';
  if(!wish) return '这幅画的进度暂时没核对上。';
  return describe(wish)+'。';
}

function queryLife(store,workshop,query,text,now=new Date()) {
  if(!workshop?.state || !query) return '';
  switch(query.kind) {
    case 'question': {
      if(!enabled(store,'interest')) return '「兴趣与收藏」还没开。';
      const q=require('./growth').openQuestion(store.emotion.life,now);
      return q?'我还在琢磨，'+clean(q.text,80):'最近没留下想继续琢磨的问题。';
    }
    case 'letter': {
      if(!enabled(store,'growth')) return '「性格成长」还没开。';
      const letter=require('./growth').waiting(store.emotion.life);
      if(letter) return letter.openOn>localDateKey(now)?'我留了一封，打算 '+letter.openOn+' 再拆开。':'我留了一封，还没拆开。';
      return store.emotion.life?.letters?.length?'写过，后来也拆开看了。':'还没写过。';
    }
    case 'activity': return activity(store,text,now,query.current);
    case 'progress': return progress(store,workshop,query.topic,now);
    case 'results': {
      const rows=receipts(store,workshop.state,now);
      return rows.length?'今天记下来的有这些。'+rows.join('，')+'。':'今天的手记还没有记下办成的事。';
    }
    case 'interests': {
      if(!enabled(store,'interest')) return '「兴趣与收藏」还没开。';
      const topics=recentInterests(store.emotion.life,now).slice(-3).reverse();
      return topics.length?'最近我一直在想这些事：'+topics.map(t=>t.text).join('、')+'。':'最近还没有记下新的兴趣。';
    }
    case 'plant': {
      const p=workshop.getPlant(now);
      return require('./garden').report(p,now,store.story?.weather);
    }
    case 'album': return '「成长 → 成长相册」里可以按月份找旧画、共创和日记。点开一张画，还能接着一起画。';
    default: return '';
  }
}

async function albumSummary(store,workshop) {
  const {counts,latest,warning}=await require('./keepsakes').readAlbum(store,workshop,true);
  if(!latest) return warning?'部分旧作品暂时读不到，现在无法确认相册里有多少记录。':'成长相册里还没有记录。';
  return warning+'相册里有 '+counts.art+' 张我的画、'+counts.together+' 张共创、'+counts.diary+
    ' 篇日记和 '+counts.moment+' 个纪念日。最近一条是 '+latest+'。';
}

module.exports={matchQuery,queryLife,albumSummary};
