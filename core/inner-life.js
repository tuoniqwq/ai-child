'use strict';
const {localDateKey,localMinute}=require('./util');
const {clean,canUse,enabled}=require('./comfort');
const hour=3600000;
const list=items=>Array.isArray(items)?items:[];
const label=s=>typeof s==='string' && /^[\p{Script=Han}]{2,6}$/u.test(s.trim())?s.trim():'';
const second='如果另一种感受也同时存在，用两到六个字写下，没有就留空';
const source='可摘录与感受有关的对方原话连续4至80字，不能确定就留空';
function mixed(mood,also) {
  const other=label(also);
  return other && mood!==other ? mood+'，也有点'+other : mood;
}
function latest(store,now) {
  const e=store.emotion,item=list(e.life?.feelings).at(-1);
  if(item && enabled(store,'mood') && item.time===e.moodAt && item?.mood===e.mood &&
     Date.parse(item.time)<=+now && +now-Date.parse(item.time)<48*hour) return item;
}

// 显示和提示共用同一时钟。读档或重新聊天不能延长一次感受的寿命。
function current(store,now=new Date()) {
  const e=store.emotion;
  const age=(+now-Date.parse(e.moodAt))/hour;
  const mood=clean(e.mood,10);
  if(!mood || !(age>=0 && age<48)) return '平静';
  const text=mixed(mood,latest(store,now)?.also);
  return age>=12 && text!=='平静' ? '渐渐平复（先前'+text+'）' : text;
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

function context(store,text,now) {
  const lines=[];
  if(/心情|感受|情绪|你怎么了|为什么.*(?:难过|高兴|紧张)/.test(text) && canUse(store,'mood')) {
    const row=latest(store,now);
    lines.push(row?reason(row)+'，别把猜想说成原因。':'没有新的心情依据，不从离开时长猜测。');
  }
  if(/我们(?:的关系|俩|一起|之间|认识|经历)|一起(?:做过|画过)|共同回忆|亲密度|关系怎么样/.test(text)) {
    const drawing=Date.parse(store.lastSharedArt);
    lines.push('从真实共同经历说起，不给关系打分，不因离开或分歧责怪对方。');
    if(drawing<=+now) lines.push(localDateKey(new Date(drawing))+' 保存过一起画的作品。没有看到图片时不要猜内容。');
  }
  if(/打算|目标|计划|想做|最近想|坚持|放下/.test(text) && canUse(store,'growth')) {
    const item=pursuit(store,now);
    if(item) lines.push(describe(item));
  }
  return lines;
}

// 个人方向不创建约定、定时器或工具任务。换方向需明确表达，空结果保持原样。
function pursuit(store,now) {
  const item=store.emotion.life?.pursuit;
  if(clean(item?.text,60) && clean(item?.why,80) && Date.parse(item.time)<=+now) return item;
}
function describe(item) {
  return '自己的打算（仅作参考，未执行，也没向对方承诺）'+JSON.stringify({
    方向:clean(item.text,60),缘由:clean(item.why,80),下一步:clean(item.step,60)
  });
}
function agenda(store,due,now,fields,notes) {
  const item=pursuit(store,now);
  if(item) notes.push(describe(item));
  if(!due.includes('growth')) return;
  fields.direction=item?'可选 继续、改换、放下，没变化就留空':'真有愿意花些日子做的事才填 开始，也可以没有';
  fields.aim='开始或改换时写自己的小目标，不写个人资料，不替别人定目标';
  fields.motive='选择这个方向、调整或放下的具体理由，不确定留空';
  fields.step='可写一个下一步的小尝试，只是打算，不要声称完成';
}
function decide(store,fields,result,changes,now) {
  if(!fields.direction || !canUse(store,'growth')) return;
  const prev=pursuit(store,now),action=result.direction;
  const text=clean(result.aim,60),why=clean(result.motive,80),step=clean(result.step,60);
  if(!why || !(prev?['继续','改换','放下']:['开始']).includes(action)) return;
  const time=now.toISOString();
  if(action==='继续') {
    if(step && step!==prev.step) changes.pursuit={...prev,step,updated:time,adjustment:why};
    return;
  }
  if(action!=='放下' && (!text || text===prev?.text)) return;
  if(prev) changes.pastPursuits=[...list(store.emotion.life?.pastPursuits).slice(-11),
    {text:prev.text,time:prev.time,ended:time,why}];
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
    if(p) result.ideas.push('想慢慢做的事 · '+clean(p.text,60)+'\n缘由 · '+clean(p.why,80)+
      (clean(p.step)?'\n下一步想试试 · '+clean(p.step,60):'')+(clean(p.adjustment)?'\n调整的理由 · '+clean(p.adjustment,80):''));
    if(clean(past?.text) && Date.parse(past.ended)<=+now) result.ideas.push('已经放下 · '+clean(past.text,60)+'\n缘由 · '+clean(past.why,80));
  }
  return result;
}
module.exports={current,observe,reviewVoice,pendingVoice,second,source,context,agenda,decide,view,currentPlan:pursuit};
