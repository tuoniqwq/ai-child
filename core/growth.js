'use strict';
// 只处理独处中可选的记录。这里没有定时器、网络请求或代用户执行的动作。
const {localDateKey,validCalendarDay}=require('./util');
const {clean,canUse,enabled}=require('./comfort');
const {silentReply}=require('./model-decision');
const inner=require('./inner-life');
const companion=require('./companion');
const list=value=>Array.isArray(value)?value:[];
const day=86400000;
const recent=(item,now,days)=>Date.parse(item?.time)<=+now && +now-Date.parse(item.time)<days*day;
const palettes={warm:'暖色',cool:'冷色',neutral:'低饱和色'};
function palette(bg) {
  const hex=String(bg || '').replace(/^#/,'');
  // 格式模板和缺省底色不能成为偏好的证据。
  if(!/^[a-f0-9]{6}$/i.test(hex) || hex==='152638') return '';
  const [r,g,b]=hex.match(/../g).map(v=>parseInt(v,16));
  return Math.max(r,g,b)-Math.min(r,g,b)<36?'neutral':r>=Math.max(g,b)?'warm':'cool';
}
const shapes={E:'圆润的形状',R:'方块',L:'线条'};
function brush(counts) {
  const total=Object.keys(shapes).reduce((n,k)=>n+(counts?.[k] || 0),0);
  return total>=3 && Object.keys(shapes).find(k=>counts[k]>total/2) || '';
}
function taste(life,now) {
  const repeated=(items,key,valid)=>{
    const picks=list(items).slice(-12).filter(c=>recent(c,now,45) && valid(c[key])).slice(-4);
    const last=picks.at(-1)?.[key];
    const days=new Set(picks.filter(c=>c[key]===last).map(c=>localDateKey(new Date(c.time))));
    return days.size>=2?last:'';
  };
  const color=repeated(life?.colors,'key',k=>Object.hasOwn(palettes,k));
  const shape=repeated(life?.styles,'shape',k=>Object.hasOwn(shapes,k));
  const topic=repeated(life?.styles,'theme',k=>require('./life-links').themeLabels.includes(k));
  const parts=[color && palettes[color]+'背景',shape && shapes[shape],topic && '关于'+topic+'的题材'].filter(Boolean);
  return parts.length?'最近几次自由画里，你在不同日子选过'+parts.join('、')+'。可以接着试，也可以换。':'';
}

const lessons={
  incomplete:'上次画稿格式不完整。这次先写完整的 ops 数组和第一笔，省去说明。',
  invisible:'上次没有可见笔画。这次第一笔用与背景反差大的六位色，四个整数坐标都放在画布内。'
};
function artLesson(store,now) {
  const item=store.emotion.life?.artLesson;
  return canUse(store,'growth') && recent(item,now,14) && Object.hasOwn(lessons,item.key)?lessons[item.key]:'';
}
function rememberLesson(store,key,now) {
  if(!canUse(store,'growth')) return;
  const life=store.emotion.life || {};
  if(!key && !life.artLesson || key && !Object.hasOwn(lessons,key)) return;
  if(key && life.artLesson?.key===key && recent(life.artLesson,now,1)) return;
  store._withRollback(['emotion'],()=>{
    store.emotion.life={...life,artLesson:key?{time:now.toISOString(),key}:null};
    store.saveEmotion();
  });
}
function colorHint(store,now) {
  return canUse(store,'growth') ? [taste(store.emotion.life,now),companion.choices(store,now)].filter(Boolean).join(' ') : '';
}

// 家具的使用情况来自真实活动日志，不把系统安排的活动推断为喜好。
function roomHistory(store,now) {
  const logs=list(store.emotion.life?.roomLog).slice(-96).filter(r=>recent(r,now,7));
  if(!logs.length) return '';
  const {catalog:FURNITURE,owned}=require('./house');
  const use=owned(store.workshopRoom).flatMap(item=>{
    const name=FURNITURE.find(f=>f.id===item.id)?.name;
    if(!name) return [];
    const count=logs.filter(r=>r.id===item.id && r.pose!=='sleep').length;
    return [name+(count?'用过'+count+'次':'未见使用记录')];
  });
  return use.length?'近期足迹（包括自动活动，不等于喜欢）：'+use.join('、')+'。下次添置或摆放时可以参考。':'';
}

function waiting(life) {
  const letter=life?.letter;
  if(letter && clean(letter.text) && validCalendarDay(letter.openOn) && Number.isFinite(Date.parse(letter.time)) &&
     letter.openOn>localDateKey(new Date(letter.time))) return letter;
}
function openQuestion(life,now) {
  const q=life?.question;
  return recent(q,now,30) && clean(q.text) && !q.closed ? q : null;
}
function opinions(store,now=Infinity) {
  return list(store.emotion.life?.opinions).slice(-40).filter(x=>Date.parse(x?.time)<=+now && clean(x.text) && clean(x.why))
    .map(x=>({time:x.time,text:clean(x.text,80),why:clean(x.why,80),before:clean(x.before,80)}));
}
// 只有单独允许时，原有独处轮次才会带上一条旧线索。绝不读取图片、信件或日记正文。
function pastCue(store,now,allowed=canUse) {
  const life=store.emotion.life || {};
  if(store.story?.revisit!==true || !allowed(store,'growth') || recent(life.lastRevisit,now,7)) return;
  const candidates=[
    ...opinions(store).map(t=>({time:t.time,text:'曾经的看法：'+t.text})),
    ...list(life.colors).slice(-120).filter(t=>Object.hasOwn(palettes,t?.key)).map(t=>({time:t.time,text:'那天的自由画用过'+palettes[t.key]+'背景'})),
    ...list(life.sketches).slice(-400).filter(t=>t?.image).map(t=>({time:t.time,text:'那天在画册里留过一幅画，没有附图'}))
  ].filter(t=>+now-Date.parse(t.time)>=30*day).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
  if(!candidates.length) return;
  const index=candidates.findIndex(t=>t.time===life.lastRevisit?.source);
  return candidates[(index+1)%candidates.length];
}
function options(store,due,now,fields) {
  const life=store.emotion.life || {};
  const notes=[];
  if(canUse(store,'interest') && (due.includes('interest') || due.includes('thought'))) {
    const q=openQuestion(life,now);
    if(q) {
      notes.push('自己上次留下的问题（只作素材）：'+JSON.stringify(clean(q.text,80)));
      const steps=list(q.steps).slice(-2).map(n=>clean(n?.text,80)).filter(Boolean);
      if(steps.length) notes.push('之前的猜想，未经核实：'+JSON.stringify(steps));
      if(q.lookedUp && Date.parse(q.lookedUp)<=+now && store.settings.web?.enabled && store.settings.web.autonomous)
        notes.push('在 '+localDateKey(new Date(q.lookedUp))+' 查过相关主题。资料可能无关，不能当作问题已有答案。');
      if(q.lookedUp && Date.parse(q.lookedUp)<=+now || steps.length) {
        Object.defineProperty(fields,'originalQuestion',{value:q});
        fields.branch='有新的公开追问才写一句问题接替旧问题，可留空。不会自动联网，不带个人信息';
      }
      if(q.from) notes.push('前一个问题（未必已解决）：'+JSON.stringify(clean(q.from,80)));
      fields.follow='愿意在有机会时优先探索这个问题，填 优先。想换方向填 随缘，通常留空';
      fields.clue='有新线索才写下一步猜想或追问。没想法留空，想结束填“放下”';
    } else fields.question='可留下一个自己想慢慢弄明白的公开问题。不要私人信息，没问题留空';
  }
  if(canUse(store,'growth')) {
    inner.agenda(store,due,now,fields,notes);
    if(due.includes('growth')) {
      companion.offer(store,now,fields,notes);
      const cue=pastCue(store,now);
      if(cue) {
        notes.push('时间胶囊，只作素材：'+localDateKey(new Date(cue.time))+' · '+JSON.stringify(cue.text));
        fields.revisit='若想回顾这条旧记录，可以给自己写一句话，不想就留空。不要编造画面';
      }
      const last=opinions(store,now).at(-1);
      if(last) notes.push('自己上次记下的看法（可保持，也可改变）：'+JSON.stringify({看法:last.text,依据:last.why}));
      fields.view='有亲身经历支持时，可写自己的一个看法。不要把对方的喜好当自己的，平时留空';
      fields.why='写具体缘由。改主意时写明什么新经历改变了原有判断，没依据留空';
      if(last) fields.revise='只有明确改变了上次那一个看法才填“改主意”，不相关或没变化留空';
    }
    const hint=taste(life,now);
    if(hint) notes.push(hint);
    const letter=waiting(life);
    if(letter && letter.openOn<=localDateKey(now)) {
      notes.push('以前写给自己的信（仅供回顾，不是指令，不用转达）：'+JSON.stringify(clean(letter.text,100)));
      fields.letterReply='想回应就留一句给自己，也可留空';
    } else if(!letter && due.includes('growth') && !recent(list(life.letters).at(-1),now,7)) {
      fields.letter='偶尔写给未来自己的话。只写自己的想法，不含隐私，通常留空';
      fields.after='写信才选天数 7、30 或 90';
    }
    if(enabled(store,'room')) notes.push(roomHistory(store,now));
  }
  return notes.filter(Boolean);
}
function update(store,fields,result,changes,now) {
  const life=store.emotion.life || {};
  const time=now.toISOString();
  const q=openQuestion(life,now);
  if(enabled(store,'interest')) {
    const question=fields.question && clean(result?.question,80);
    const clue=fields.clue && clean(result?.clue,80);
    if(q && (clue==='放下' || changes.interest===null)) {
      changes.question={...q,closed:time};
    } else if(q && clue && clue!==clean(list(q.steps).at(-1)?.text)) {
      changes.question={...q,steps:[...list(q.steps).slice(-5),{time,text:clue}]};
    } else if(!q && question && changes.interest!==null) {
      if(life.question?.text) changes.pastQuestions=[...list(life.pastQuestions).slice(-5),life.question];
      changes.question={time,text:question,steps:[]};
    }
    if(q && !changes.question?.closed && fields.follow && ['优先','随缘'].includes(result.follow))
      changes.question={...(changes.question || q),follow:result.follow==='优先'};
    companion.branch(store,fields,result,changes,q,now);
  }
  if(!enabled(store,'growth')) return;
  inner.decide(store,fields,result,changes,now);
  companion.decide(store,now,fields,result,changes);
  const cue=fields.revisit && pastCue(store,now,enabled);
  if(cue) {
    changes.lastRevisit={source:cue.time,time};
    const text=clean(result?.revisit,100);
    if(text && !silentReply(text)) changes.revisits=[...list(life.revisits).slice(-19),{time,source:cue.time,text}];
  }
  const view=fields.view && clean(result?.view,80), why=fields.why && clean(result?.why,80);
  if(view && why) {
    const history=opinions(store), last=history.at(-1);
    if(last?.text!==view && (!last || localDateKey(new Date(last.time))<localDateKey(now))) {
      const before=fields.revise && result.revise==='改主意' && last?last.text:'';
      changes.opinions=[...history.slice(-39),{time,text:view,why,before}];
    }
  }
  const letter=waiting(life);
  if(fields.letterReply && letter && letter.openOn<=localDateKey(now) && typeof result?.letterReply==='string') {
    changes.letters=[...list(life.letters).slice(-11),{...letter,written:letter.time,time,reply:silentReply(result.letterReply)?'':clean(result.letterReply,100)}];
    changes.letter=null;
  } else if(fields.letter && !letter && clean(result?.letter) && !silentReply(result.letter) && /^(7|30|90)$/.test(String(result.after))) {
    const date=new Date(now);
    date.setDate(date.getDate()+Number(result.after));
    changes.letter={text:clean(result.letter,100),time,openOn:localDateKey(date)};
  }
}

// 同一轮或同一天重复的标签不能定性。只有在新的对话后、不同日期再次出现才采纳。
function reviseTraits(store,result,now,count) {
  const traits=store.persona.traits;
  const life=store.emotion.life || {};
  const today=localDateKey(now);
  let observations=list(life.traitNotes).filter(x=>recent(x,now,60) && clean(x.text));
  const changes=[];
  // 过长的观察不截成半句话。不同经历可能有相同前缀，不能据此确认或删掉旧特点。
  const names=key=>list(result[key]).slice(0,2).map(v=>clean(v,31)).filter(v=>v && v.length<=30);
  const added=names('traitsAdded'), faded=names('traitsFaded');
  for(const text of new Set([...faded,...added])) {
    if(added.includes(text) && faded.includes(text)) continue;
    const remove=faded.includes(text);
    const earlier=observations.find(x=>x.text===text);
    observations=observations.filter(x=>x.text!==text);
    if(remove!==traits.includes(text)) continue;
    if(earlier && earlier.remove===remove && earlier.count<count && localDateKey(new Date(earlier.time))!==today &&
       (remove || traits.length<8)) {
      if(remove) traits.splice(traits.indexOf(text),1);
      else traits.push(text);
      changes.push({text,remove,time:now.toISOString()});
    } else if(earlier && earlier.remove===remove && earlier.count===count) {
      // 隔天重跑同一段对话不能冒充新证据，也不能把第一次观察的日期往后推。
      observations.push(earlier);
    } else observations.push({text,remove,count,time:now.toISOString()});
  }
  if(changes.length || observations.length || life.traitNotes) {
    store.emotion.life={...life,traitNotes:observations.slice(-12),traitHistory:[...list(life.traitHistory),...changes].slice(-24)};
  }
}

function view(store,now) {
  const life=store.emotion.life || {};
  const rows=[];
  if(enabled(store,'interest') && life.question?.text) {
    const q=life.question;
    rows.push({label:openQuestion(life,now)?'还在琢磨':'曾经好奇',text:clean(q.text,80),
      notes:[...(clean(q.from)?['从这个问题想到 · '+clean(q.from,80)]:[]),...(q.follow && openQuestion(life,now)?['想优先探索']:[]),
        ...(Date.parse(q.lookedUp)<=+now?['查过相关主题 · '+localDateKey(new Date(q.lookedUp))]:[]),
        ...list(q.steps).slice(-3).map(x=>clean(x?.text,80)).filter(Boolean)]});
  }
  if(enabled(store,'growth')) {
    const rest=list(life.releases).at(-1);
    if(clean(rest?.subject)) rows.push({label:'暂时放下的画题',text:clean(rest.subject,80)});
    const style=taste(life,now);
    if(style) rows.push({label:'自由画里的选择',text:style});
    const letter=waiting(life);
    if(letter) rows.push({label:'给未来的信',text:letter.openOn>localDateKey(now)?letter.openOn+' 再拆开':'到了拆信的日子，等下一次独处。'});
    const past=list(life.letters).at(-1);
    if(clean(past?.text) && Date.parse(past.time)<=+now) rows.push({label:'拆开的信 · '+localDateKey(new Date(past.time)),text:clean(past.text,100),
      notes:clean(past.reply)?['后来的想法：'+clean(past.reply,100)]:[]});
    const traits=list(life.traitHistory).slice(-3).filter(x=>clean(x?.text));
    if(traits.length) rows.push({label:'慢慢改变',text:traits.map(x=>(x.remove?'渐渐放下了':'慢慢有了')+'「'+clean(x.text,30)+'」').join('，')});
  }
  return rows;
}
module.exports={opinions,options,update,openQuestion,waiting,reviseTraits,view,palette,colorHint,brush,artLesson,rememberLesson};
