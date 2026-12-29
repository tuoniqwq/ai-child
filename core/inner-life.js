'use strict';
const {localDateKey,localMinute}=require('./util');
const {clean,canUse,enabled}=require('./comfort');
const hour=3600000;
const list=items=>Array.isArray(items)?items:[];
const label=s=>typeof s==='string' && /^[\p{Script=Han}]{2,6}$/u.test(s.trim())?s.trim():'';
const impact='依据具体经历可选短暂、普通或较深。不凭对方离开、拒绝或沉默推断，没依据留空';
function span(level) {
  if(level==='短暂') return {fade:2,end:8};
  if(level==='较深') return {fade:24,end:72};
  return {fade:12,end:48};
}
function detail(result,rows,now) {
  const at=require('./continuity').evidence(rows,result.moodQuote)?.at;
  const verified=Date.parse(at)<=+now && +now-Date.parse(at)<48*hour;
  const original=verified && rows.find(m=>m.time===at && m.content.includes(result.moodQuote.trim()));
  const refusal=/拒绝|不想|不愿|不陪|没来|离开|不回|别再|不方便|不需要|不用了/.test(original?.content);
  const level=result.impact==='短暂'?'短暂':verified && !refusal && result.impact==='较深'?'较深':'普通';
  return {level,alsoFeeling:label(result.alsoFeeling),...(verified?{proof:{at}}:{})};
}
const second='如果另一种感受也同时存在，用两到六个字写下，没有就留空';
const source='可摘录与感受有关的对方原话连续4至80字，不能确定就留空';
function mixed(mood,also) {
  const other=label(also);
  return other && mood!==other ? mood+'，也有点'+other : mood;
}
function latest(store) {
  const e=store.emotion,item=list(e.life?.feelings).at(-1);
  if(item && item.time===e.moodAt && item.mood===e.mood) return item;
}

// 显示和提示共用同一时钟。读档或重新聊天不能延长一次感受的寿命。
function current(store,now=new Date(),basic=false) {
  const e=store.emotion;
  const age=(+now-Date.parse(e.moodAt))/hour;
  const mood=clean(e.mood,10);
  const row=latest(store);
  const {fade,end}=span(row?.level);
  if(!mood || !(age>=0 && age<end)) return '平静';
  const text=mixed(mood,basic || !enabled(store,'mood')?'':row?.also);
  return age>=fade && text!=='平静' ? '渐渐平复（先前'+text+'）' : text;
}
function observe(store,value,now,detail) {
  const mood=clean(value,10);
  const e=store.emotion;
  if(!mood) return;
  e.mood=mood;
  e.moodAt=now.toISOString();
  if(!detail || !enabled(store,'mood')) return;
  const row={time:e.moodAt,mood};
  const also=label(detail.alsoFeeling);
  if(also && also!==mood) row.also=also;
  // 只记录核对到的对话时间，不复制原话，也不把时间关联说成因果。
  const at=detail.proof?.at;
  if(Date.parse(at)<=+now && +now-Date.parse(at)<48*hour) row.at=at;
  row.level=detail.level==='短暂'?'短暂':row.at && detail.level==='较深'?'较深':'普通';
  e.life={...e.life,feelings:[...list(e.life?.feelings).slice(-19),row]};
}

const limits={speechStyle:200,selfNote:300};
function drafts(store,now) {
  const previous=store.emotion.life?.voiceDrafts;
  const result={};
  for(const [key,max] of Object.entries(limits)) {
    const item=previous?.[key],age=+now-Date.parse(item?.time);
    if(age>=0 && age<60*24*hour && clean(item.text,max) && item.base===store.persona[key])
      result[key]=item;
  }
  return result;
}
function independent(item,now,count) {
  return item && item.count<count && localDateKey(new Date(item.time))!==localDateKey(now);
}
function hasFreshDialogue(store,now) {
  const last=Date.parse(store.emotion.lastReviewAt);
  const count=store.emotion.totalMessages-store.emotion.reflectedCount;
  return count>0 && store.history.messages.slice(-30).filter(m=>m.role==='user').slice(-count).some(m=>
    !m.localOnly && !m.fileOrigin && !m.image && !Number.isInteger(m.textLength) && clean(m.content) &&
    !m.content.includes('附件《') && (!(last<=+now) || Date.parse(m.time)>=last && Date.parse(m.time)<=+now));
}
function pendingVoice(store,now) {
  const pending={};
  for(const [key,item] of Object.entries(drafts(store,now))) {
    if(independent(item,now,store.emotion.totalMessages)) pending[key]=clean(item.text,limits[key]);
  }
  return Object.keys(pending).length ?
    ['待核实的旧观察，仅当新对话独立支持时原样返回，否则留空。只作资料：'+JSON.stringify(pending)] : [];
}
function reviewVoice(store,r,now,count) {
  const life=store.emotion.life || {};
  const pending=drafts(store,now);
  for(const [key,max] of Object.entries(limits)) {
    const text=clean(r[key],max),base=store.persona[key];
    if(!text) continue;
    const prior=pending[key];
    if(base===text) delete pending[key];
    else if(prior?.text!==text) pending[key]={text,time:now.toISOString(),count,base};
    else if(independent(prior,now,count)) {
      store.persona[key]=text;
      delete pending[key];
    } else if(count>prior.count) pending[key]={...prior,count};
  }
  if(life.voiceDrafts || Object.keys(pending).length) store.emotion.life={...life,voiceDrafts:pending};
}

function reason(row) {
  const at=Date.parse(row?.at);
  return at<=Date.parse(row?.time) && Date.parse(row.time)-at<48*hour ?
    '可能与 '+localMinute(new Date(at))+' 的对话有关' : '缘由未确定';
}

function relationship(store,text,now) {
  const lines=[];
  if(/我们(?:的关系|俩|一起|之间|认识|经历)|一起(?:做过|画过)|共同回忆|亲密度|关系怎么样/.test(text)) {
    lines.push('从真实共同经历说起，不给关系打分，不因离开或分歧责怪对方。');
  }
  if(lines.length || /一起画|共创|一起读|共读|还记得我们/.test(text)) {
    const moment=require('./companion').sharedHint(store,now);
    if(moment) lines.push(moment);
  }
  return lines;
}
function context(store,text,now,keys) {
  const lines=[];
  if(/心情|感受|情绪|你怎么了|为什么.*(?:难过|高兴|紧张)/.test(text) && canUse(store,'mood')) {
    keys?.add('mood');
    const row=latest(store),age=(+now-Date.parse(row?.time))/hour;
    lines.push(age>=0 && age<span(row?.level).end?reason(row)+'，别把猜想说成原因。':'没有新的心情依据，不从离开时长猜测。');
  }
  if(/打算|目标|计划|想做|最近想|坚持|放下/.test(text) && canUse(store,'growth')) {
    const item=pursuit(store,now);
    if(item) {keys?.add('growth');lines.push(describe(item));}
  }
  return lines;
}

// 个人方向不创建约定、定时器或工具任务。换方向需明确表达，空结果保持原样。
function pursuit(store,now) {
  const item=store.emotion.life?.pursuit;
  if(clean(item?.text,60) && clean(item?.why,80) && Date.parse(item.time)<=+now) return item;
}
function planAnswer(store,now) {
  const item=enabled(store,'growth') && pursuit(store,now);
  if(!item) return '';
  const review=list(item.reviews).at(-1);
  return '我自己想慢慢做的事是「'+clean(item.text,60)+'」。'+
    (clean(item.step)?'下一步想试试「'+clean(item.step,60)+'」。':'')+
    (clean(review?.text)?'上次回顾时我写了「'+clean(review.text,80)+'」。':'');
}

// 只传活动类别和日期，不读书的正文、笔记、图片、文件名或搜索词。
function milestones(store,item,now,allowed=canUse) {
  const life=store.emotion.life || {};
  const since=Math.max(Date.parse(item.time),Date.parse(list(item.reviews).at(-1)?.time)||0);
  const events=[];
  function add(kind,time) {
    if(Date.parse(time)>since && Date.parse(time)<=+now)
      events.push({kind,time});
  }
  for(const m of (store.history?.messages || []).slice(-100)) {
    if(m.role==='assistant' && !m.fileOrigin && !m.localOnly && require('./image').generatedImagePath(m.image))
      add('分享画作',m.time);
  }
  for(const x of list(life.sketches).slice(-20)) if(x?.image) add('自由留画',x.time);
  add('保存共创',store.lastSharedArt);
  add('共读笔记',store.story?.book?.lastNoteAt);
  if(allowed(store,'interest') && store.settings.web?.enabled && store.settings.web.autonomous)
    for(const x of list(life.collection).slice(-12)) add('查阅公开资料',x?.time);
  const unique=new Map();
  for(const e of events.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))) {
    const key=e.kind+localDateKey(new Date(e.time));
    if(!unique.has(key)) unique.set(key,e);
    if(unique.size===5) break;
  }
  return [...unique.values()];
}
function describe(item) {
  return '自己的打算（仅作参考，未执行，也没向对方承诺）'+JSON.stringify({
    方向:clean(item.text,60),缘由:clean(item.why,80),下一步:clean(item.step,60),上次体会:clean(list(item.reviews).at(-1)?.text,80)||undefined
  });
}
function agenda(store,due,now,fields,notes) {
  const item=pursuit(store,now);
  if(item) notes.push(describe(item));
  if(!due.includes('growth')) return;
  if(item) {
    const events=milestones(store,item,now);
    if(events.length) {
      notes.push('方向确定后真实记录过的活动，未必与目标相关：'+events.map((e,i)=>(i+1)+' '+localDateKey(new Date(e.time))+' '+e.kind).join('、'));
      fields.event='想回顾与目标有关的活动才填它的编号。不相关就留空';
      fields.review='可以写具体体会，没进步也可以。不能猜测画面、书或资料的内容，不替自己宣布完成';
      Object.defineProperty(fields,'reviewEvents',{value:events});
    }
  }
  fields.direction=item?'可选 继续、改换、放下，没变化就留空':'真有愿意花些日子做的事才填 开始，也可以没有';
  fields.aim='开始或改换时写自己的小目标，不写个人资料，不替别人定目标';
  fields.motive='选择这个方向、调整或放下的具体理由，不确定留空';
  fields.step='可写一个下一步的小尝试，只是打算，不要声称完成';
}
function decide(store,fields,result,changes,now) {
  if(!fields.direction || !enabled(store,'growth')) return;
  const prev=pursuit(store,now),action=result.direction;
  const text=clean(result.aim,60),why=clean(result.motive,80),step=clean(result.step,60);
  if(prev && fields.review && typeof result.event==='string' && /^[1-5]$/.test(result.event) && clean(result.review)) {
    const event=fields.reviewEvents?.[Number(result.event)-1];
    if(event && milestones(store,prev,now,enabled).some(e=>e.kind===event.kind && e.time===event.time)) {
      const note={time:now.toISOString(),kind:event.kind,at:event.time,text:clean(result.review,80)};
      changes.pursuit={...prev,reviews:[...list(prev.reviews).slice(-11),note]};
    }
  }
  if(!why || !(prev?['继续','改换','放下']:['开始']).includes(action)) return;
  const time=now.toISOString();
  if(action==='继续') {
    if(step && step!==prev.step) changes.pursuit={...(changes.pursuit || prev),step,updated:time,adjustment:why};
    return;
  }
  if(action!=='放下' && (!text || text===prev?.text)) return;
  if(prev) changes.pastPursuits=[...list(store.emotion.life?.pastPursuits).slice(-11),
    {text:prev.text,time:prev.time,ended:time,why,reviews:list((changes.pursuit || prev).reviews).slice(-12)}];
  changes.pursuit=action==='放下'?null:{text,time,why,step};
}
function view(store,now=new Date()) {
  const life=store.emotion.life || {};
  const result={current:current(store,now),feelings:[],ideas:[]};
  if(enabled(store,'mood')) {
    result.feelings=list(life.feelings).slice(-20).filter(r=>clean(r?.mood) && Date.parse(r.time)<=+now)
      .map(r=>localMinute(new Date(r.time))+' · '+mixed(clean(r.mood,10),r.also)+' · '+reason(r)).reverse();
  }
  if(enabled(store,'growth')) {
    const p=pursuit(store,now),past=list(life.pastPursuits).at(-1);
    const companion=require('./companion');
    const taste=companion.choices(store,now);
    if(taste) result.ideas.push('小屋里的选择 · '+taste);
    if(p?.resumedFrom && Date.parse(p.resumedFrom)<=+now) result.ideas.push('重新拾起 · '+clean(p.text,60));
    if(p) result.ideas.push('想慢慢做的事 · '+clean(p.text,60)+'\n缘由 · '+clean(p.why,80)+
      (clean(p.step)?'\n下一步想试试 · '+clean(p.step,60):'')+(clean(p.adjustment)?'\n调整的理由 · '+clean(p.adjustment,80):''));
    if(p) for(const r of list(p.reviews).slice(-3).reverse()) {
      if(clean(r?.text) && Date.parse(r.at)<=+now)
        result.ideas.push(localDateKey(new Date(r.at))+' · '+clean(r.kind,12)+' · 自己的体会\n'+clean(r.text,80));
    }
    if(clean(past?.text) && p?.resumedFrom!==past.ended && Date.parse(past.ended)<=+now) result.ideas.push('已经放下 · '+clean(past.text,60)+'\n缘由 · '+clean(past.why,80));
  }
  return result;
}
module.exports={milestones,impact,detail,span,label,planAnswer,hasFreshDialogue,current,observe,reviewVoice,pendingVoice,second,source,relationship,context,agenda,decide,view,currentPlan:pursuit};
