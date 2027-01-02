// 明确的一次性提醒和待办由本机处理，复杂句仍走模型解析。
const { localDateKey } = require('./util');
const {withdrawnAtEnd,withoutThanks}=require('./dialogue');

function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = c => c.length===1 ? '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c) : -1;
  const parts = value.replace(/^零(?=.)/,'').split('十');
  if (parts.length === 1) return digit(parts[0]);
  if (parts.length !== 2 || parts.some(x=>x && digit(x)<0)) return NaN;
  return (parts[0] ? digit(parts[0]) : 1)*10 + (parts[1] ? digit(parts[1]) : 0);
}

const interval = /^(半|[\d零一二两三四五六七八九十]{1,5})(?:个)?(小时|分钟|分|秒钟|秒|天)/;
const relative = new RegExp(interval.source+'(?:之|以)?后');
const classifier=/^(?:个|人|辆|张|只|件|份|次|趟|家|位|杯|瓶|本|组|名|天后|小时|公里|千米|千克|公斤|分之)/;
const absolute = /^(今天|明天|后天|今晚|明晚|明早|今早)?(凌晨|早上|上午|中午|下午|傍晚|晚上)?([\d零一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|[点时](?:钟|(半|[一三]刻|[\d零一二两三四五六七八九十]{1,3}分?))?)/;
// 先读完整数字，再看量词。避免正则回退，把“三十个人”只吃掉一个“三”。
// “8:30分开会”里的分是单位，“8:30分享照片”里的分属于事项。
const startsWithFen=/^分(?:享|析|类|配|手(?!术)|割|发|组|辨|装|拣|批|摊|散(?!步)|解|别|工(?!作)|段|期|开(?!会|车|始|门|窗|灯|机|庭|工|店|饭|学))/;
function readClock(q) {
  const m=absolute.exec(q);
  if(m?.[4]) {
    const rest=q.slice(m[0].length);
    if(/^分(?!之|钟)/.test(rest) && !startsWithFen.test(rest)) m[0]+='分';
  }
  if(!m || !m[5] || m[5].endsWith('刻')) return m;
  const tail=q.slice(m[0].length);
  // “八点半小时后”与“八点半”同一时刻，保留后面的完整事项。
  if(m[5]==='半') {
    const delay=/^个?小时(?:之|以)?后/.exec(tail);
    if(delay) m[0]+=delay[0];
    if(!/^(?:杯|瓶|份|张|碗)/.test(tail)) return m;
  }
  if(m[5].endsWith('分') && !tail.startsWith('之')) {
    // “八点三十分享照片”和“8:30分享照片”里的“分”都属于事项。
    if(startsWithFen.test('分'+tail)) {
      m[0]=m[0].slice(0,-1);
      m[5]=m[5].slice(0,-1);
    }
    return m;
  }
  if(classifier.test(tail) || m[5]==='半' || m[5].endsWith('分') ||
      m[5]==='十' && tail.startsWith('字路口') ||
      m[5]==='三' && tail.startsWith('明治') ||
      m[5]==='一' && /^(?:起|块|定|同|并|会儿|早|到|直|路|边|共)/.test(tail)) {
    m[0]=m[0].slice(0,-m[5].length);
    m[5]=undefined;
  }
  return m;
}
const order = /^(?:请|麻烦你)?(?:帮我)?(?:记得|到时候)?(?:提醒一下我|提醒我|叫我|喊我)(?:一下)?/;

// 拒绝新增不影响取消旧提醒。保留“别忘了提醒我”和“提醒我取消订阅”。
function declinesNewReminder(text) {
  const line=String(text).replace(/\s+/g,'').replace(/(?:别|不要)忘(?:了|记)?/g,'记得');
  const refusal=/(?:取消|撤销|撤回|不必|不要|不用|无需|不需要|不想|不许|不允许|禁止|请勿|(?<![分特])别)[^，,。；;！？]{0,24}(?:提醒|叫我|喊我)/;
  const withdrawal=/(?:提醒|待办)(?:我)?(?:就|也|先|都|请|帮我|可以)*(?:取消掉?了?|不用了|不要了)[吧啦。！!]*$/;
  return refusal.test(line) || withdrawal.test(line) || changedMind(line);
}

function localReminder(text,now=new Date()) {
  return parseTimedRequest(text,now);
}

// 先看整句，再拆多个时间。改口和撤回都不能作为最后一项的正文保存。
function plainEnding(q) {
  return String(q).replace(/\s+/g,'').replace(/[。！!，,～~]*$/u,'')
    .replace(/[，,]?(?:谢谢你?|麻烦了)[呀啊哦哈啦]*$/u,'').replace(/[。！!，,～~]*$/u,'').replace(/[哈哦呀啊呢啦～~]+$/u,'');
}
function changedMind(q) {
  if(!/(?:提醒(?:一下)?我|叫我|喊我)/.test(q)) return false;
  const line=plainEnding(q.replace(/\s+(?=(?:那就|还是)?(?:先|暂时|现在)?(?:别|不))/gu,'，'));
  // 只匹配独立的撤回尾句，保留“提醒我撤销申请”等正常事项。
  if(withdrawnAtEnd(q) || withdrawnAtEnd(line)) return true;
  if(/[，,。；;！!](?:先)?等我(?:确认|同意|允许|点头)(?:后|了)?(?:再设(?:置)?(?:提醒)?)?[吧哈呀啦哦啊]*$/u.test(withoutThanks(q).replace(/\s+/gu,''))) return true;
  if(/[，,。；;！!](?:那就|还是)?(?:先|暂时|现在)?(?:别|不|不用|不要)(?:再)?(?:设(?:置)?|提醒|加待办)(?:我)?(?:了|吧|啦)*$/u.test(line)) return true;
  const edit=/[，,。；;！!](?:(?:哦|噢|啊|哎)?不(?:是|对)?(?=[，,。；;！!]|$)|算了|不对|说错了|改(?:成|为|到)|换(?:成|到)|还是改|不用了|取消吧|别(?:再)?(?:设|提醒)|不(?:用|要)(?:再)?(?:设|提醒))|算了(?:别设了|不设了)?$|(?:改成|改到|改为)(?=(?:明天|后天|早上|晚上|上午|下午)?[\d零一二两三四五六七八九十]+[点时:：])/u.exec(line);
  if(!edit) return false;
  const head=line.slice(0,edit.index);
  return /提醒(?:一下)?我|叫我|喊我/.test(head) && /[点时]|[:：]\d{2}|分钟|秒后|天后/.test(head);
}

function parseTimedRequest(text,now,pending) {
  let q=withoutThanks(text).replace(/[。！!，,]+$/,'');
  if(changedMind(q)) return {error:'这句里有改口或撤回，提醒没有保存。需要的话，请把最终时间和事项再说一遍。'};
  if (declinesNewReminder(q)) return null;
  if (!q || q.length>160 || /[?？]|不要|不用|取消|(?<!分)别提醒|每天|每周|每隔|能不能|如果|还是|或者/.test(q)) return null;
  q=q.replace(/^(?:麻烦你|请你|请|你|帮我|记得)[，,、\s]*/,'')
    .replace(/(\d)\s+(?=分钟|秒|小时|点)/g,'$1').replace(/^(今天|明天|后天)\s+/,'$1');
  const prefix=order.exec(q);
  if (prefix) q=q.slice(prefix[0].length).trim().replace(/^在\s*/,'');
  const parsed=readTimes(q);
  if (!parsed) return null;
  const {times,rest}=parsed;
  let what=rest.replace(/^[，,、\s]+/,'');
  const pair=times.length>1 && (/^分别/.test(what) || /^(?:提醒我|叫我|喊我)分别/.test(what));
  if (times.length>1) what=what.replace(/^(?:都|分别|各)\s*/,'');
  if (!prefix) {
    const ask=order.exec(what);
    if(!ask) return null;
    what=what.slice(ask[0].length);
  }
  what=what.replace(/^(?:一下)?[，,、\s]*/,'');
  if (times.length>1) what=what.replace(/^(?:都|分别)\s*/,'');
  if (!what) what='时间到了';
  // 有明确标点时保留“和家人”“跟朋友”等开头，不再拆里面的连词。
  const separated=/[、，,；;]/u.test(what);
  const tasks=pair && what.split(separated?/[、，,；;]/u:/以及|(?<=.)和(?!平)|(?<=.)跟(?!进)/u).map(t=>t.trim());
  if(tasks && tasks.length>1) {
    const unclear={error:'没有保存，请按时间逐条说清事项，例如“明早八点喝水，九点吃饭”。'};
    if(times.some(t=>t.ambiguousDay || t.ambiguousPeriod)) return clarifyDay(times);
    const personAction=/^(?:给|帮|替|联系|通知|叫|找|问|接|邀请|向|让|跟|和)/;
    if(tasks.some((part,i)=>i>0 && personAction.test(tasks[i-1]) &&
       !personAction.test(part) && !/^(?:去|吃|喝|做|开|写|看|买|整理|送|遛|洗|取|背|复习|读|跑|打|还|交|收|上|下|睡|起床|散步|浇|喂|换|带|学|办|准备|检查|预约|出门|回家)/.test(part))) return unclear;
    if(tasks.length!==times.length || tasks.some(t=>!t || readTimes(t))) return unclear;
    const items=times.map((time,i)=>timedItem({times:[time]},tasks[i],now,null));
    if(items.some(item=>!item || item.error)) return unclear;
    return distinct(items);
  }
  // “提醒我明晚六点吃饭，七点散步”有两件事。只拆有明确时间的分句，整批校验后再写入。
  if(!/[，,；;。！!\r\n]/.test(what)) return timedItem(parsed,what,now,pending);
  return scheduleClauses(parsed,what,!!prefix,now,pending);
}

function distinct(items) {
  const unique=[...new Map(items.map(item=>[JSON.stringify([item.dueAt,item.text]),item])).values()];
  return unique.length===1 ? unique[0] : {items:unique};
}

function scheduleClauses(parsed,what,prefix,now,pending) {
  const parts=what.split(/([，,；;。！!\r\n]+\s*)/u);
  const groups=[{parsed,what:parts[0]}];
  for(let i=1;i<parts.length;i+=2) {
    const lead=/^(再|然后)?\s*/.exec(parts[i+1]);
    const tail=parts[i+1].slice(lead[0].length);
    const beforeTime=order.exec(tail);
    const clause=beforeTime ? tail.slice(beforeTime[0].length).trimStart().replace(/^在\s*/,'') : tail;
    const tomorrow=/^(?:第二天|翌日|次日)\s*/.exec(clause);
    const delay=/^再?过/.exec(clause);
    const next=readTimes(clause.slice((tomorrow || delay)?.[0].length || 0),!!delay);
    if(tomorrow && (!next || next.rel || next.times[0][1])) return {error:'提醒没有保存，请说清第二天的时间，比如“次日早上七点起床”。'};
    if(!next) { groups.at(-1).what+=parts[i]+parts[i+1]; continue; }
    const repeat=order.exec(next.rest);
    if(!repeat && !beforeTime && !tomorrow && !next.rel && /^(?:前(?!往|台|进|去|来)|以前|之前|为止)/u.test(next.rest)) {
      groups.at(-1).what+=parts[i]+parts[i+1];
      continue;
    }
    if(!prefix && !repeat && !beforeTime && !tomorrow && !next.rel) return null;
    const task=next.rest.slice(repeat?.[0].length || 0).trim();
    if(!task || /^的/.test(task)) return null;
    const prev=groups.at(-1).parsed;
    if(!tomorrow && !next.rel && !prev.rel) {
      let last=prev.times.at(-1);
      for(const time of next.times) { inheritTime(time,last); last=time; }
    }
    // 两个独立倒计时从现在算。“再过…”或明确钟点后的间隔从上一件事算。
    groups.push({parsed:next,what:task,tomorrow:!!tomorrow,
      afterPrevious:!!next.rel && (!prev.rel || !!delay || !!lead[1])});
  }
  const entries=[];
  let updateId;
  for(const group of groups) {
    const previous=entries.at(-1);
    const base=group.afterPrevious ? new Date(previous.dueAt) : now;
    let day;
    if(previous && !group.parsed.rel && !group.parsed.times[0][1]) {
      const date=new Date(previous.dueAt);
      if(group.tomorrow) date.setDate(date.getDate()+1);
      day=localDateKey(date);
    }
    const item=timedItem(group.parsed,group.what.trim(),base,previous?null:pending,day);
    if(!item || item.error || groups.length===1) return item;
    if(item.updateId) updateId=item.updateId;
    entries.push(...(item.items || [item]));
  }
  return {...distinct(entries),...(updateId?{updateId}:{})};
}

function timedItem(parsed,what,now,pending,targetDate) {
  if (!what || what.length>100 || /提醒我|再叫我|每[日月年]|^(?:半(?!杯|瓶|份|张|碗)|过|后|之前|左右|钟|到(?=[\d零一二两三四五六七八九十]|$)|[:：])|(?:吗|么)$/.test(what)) return null;
  if(what.startsWith('分') && !startsWithFen.test(what)) return null;
  if(/^\d/.test(what) && !classifier.test(what.replace(/^\d+/,''))) return null;
  const same=pending && what===pending.text;
  const scheduled=scheduleTimes(parsed,what,now,same ? pending.targetDate : targetDate);
  return same ? {...scheduled,updateId:pending.id} : scheduled;
}

function clarifyDay(times) {
  if(times.some(t=>t.ambiguousPeriod)) return {error:'提醒没有保存，请写清第二个时间是上午还是下午，例如“下午四点半”或“04:30”。'};
  return {error:'提醒没有保存，凌晨是哪一天？请写清日期，例如“明晚十点出门，次日凌晨一点回家”。'};
}
function inheritTime(time,previous,sameTask=false) {
  if(time[1]) return;
  const evening=/晚/.test(previous[2] || previous[1]) || number(previous[3])>=18;
  const early=time[2]==='凌晨' || (number(time[3])<=6 &&
    (/早上|上午/.test(time[2]) || (!time[2] && (time[4] || number(previous[3])>number(time[3])))));
  if(evening && (early || (!time[2] && number(time[3])===12))) time.ambiguousDay=true;
  // 跨事项的 4:30 可能沿用下午，也可能是清晨。带前导零的 04:30 保持独立。
  const hour=number(previous[3]);
  if(!time[2] && !time[3].startsWith('0') && number(time[3])<=6 &&
     ((!sameTask && time[4] && previous[2]==='下午') || (!previous[2] && hour>=13 && hour<=17)))
    time.ambiguousPeriod=true;
  time[1]=previous[1];
  // “下午3:00和4:00喝水”共享下午。04:00、跨事项的钟点和明确时段独立解释。
  const explicitClock=time[4] && (!sameTask || time[3].startsWith('0'));
  if(!time[2] && (explicitClock || number(time[3])>=12)) {
    if(time[1]) time[1]=time[1].replace(/[早晚]$/,'天');
  } else time[2] ||= previous[2];
}

function readTimes(q,after=false) {
  const rel=relative.exec(q) || (after ? interval.exec(q) : null), abs=rel || after ? null : readClock(q);
  if (!rel && !abs) return null;
  const times=[rel||abs];
  let what=q.slice(times[0][0].length).trimStart();
  // “明天下午三点和四点”共享日期和时段，明确写出的新日期不继承前一个时段。
  while (abs) {
    const link=/^(?:和|跟|以及|还有|、|，|,)\s*/.exec(what);
    if (!link) break;
    const next=readClock(what.slice(link[0].length));
    if (!next) break;
    inheritTime(next,times.at(-1),true);
    times.push(next);
    what=what.slice(link[0].length+next[0].length).trimStart();
  }
  return {rel,times,rest:what};
}

function scheduleTimes({rel,times},what,now,targetDate) {
  if (rel) return scheduleAt(rel,null,what,now);
  if(times.some(t=>t.ambiguousDay || t.ambiguousPeriod)) return clarifyDay(times);
  const items=times.map(time=>scheduleAt(null,time,what,now,targetDate));
  const invalid=items.find(item=>item.error);
  if (invalid) return invalid;
  return distinct(items);
}

function scheduleAt(rel,abs,what,now,targetDate) {
  const due=new Date(now);
  if (rel) {
    const n=rel[1]==='半' ? 0.5 : number(rel[1]);
    if (!(n>0) || (n===0.5 && rel[2]!=='小时')) return {error:'提醒没有保存，请说一个有效的间隔，比如“半小时后”。'};
    if (rel[2]==='天') due.setDate(now.getDate()+n);
    else due.setTime(+now+n*({小时:3600000,分钟:60000,分:60000,秒钟:1000,秒:1000})[rel[2]]);
  } else {
    const [,day,slot,h,mm,part]=abs;
    const period=slot || (day?.endsWith('晚')?'晚上':day?.endsWith('早')?'早上':'');
    let hour=number(h);
    const minute=({'半':30,'一刻':15,'三刻':45})[part] ?? number(mm||part?.replace(/分$/,'')||'0');
    const invalid={error:'提醒没有保存，请核对时段和时间，比如“明天上午九点”。'};
    if (!(hour>=0 && hour<24 && minute>=0 && minute<60)) return invalid;
    if (hour===0 && /下午|晚上|傍晚/.test(period)) return invalid;
    if (period==='中午') {
      if (hour===1 || hour===2) hour+=12;
      if (hour<11 || hour>14) return invalid;
    } else if (/下午|晚上|傍晚/.test(period) && hour<12) hour+=12;
    if (/晚上|傍晚/.test(period) && hour<16) return invalid;
    if (period==='凌晨' && hour===12) hour=0;
    if (/凌晨|早上|上午/.test(period) && hour>11) return invalid;
    if (!day && targetDate) {
      // 补时间时沿用提问当天算出的日期，跨午夜也不能把“明天”再顺延一天。
      const [year,month,date]=String(targetDate).split('-').map(Number);
      due.setFullYear(year,month-1,date);
      if (localDateKey(due)!==targetDate) return invalid;
    } else due.setDate(now.getDate()+(day?.startsWith('明')?1:day==='后天'?2:0));
    due.setHours(hour,minute,0,0);
    if (due.getHours()!==hour) return invalid;
    if (+due<=+now) {
      if(day || targetDate) return {error:'这个时间已经过了，请再告诉我新的日期和时间。'};
      due.setDate(due.getDate()+1);
    }
  }
  return {text:what,dueAt:due.toISOString()};
}

// 只接受单独的时间，避免把“九点出门合适吗”误当成上一条待办的答案。
function timeOnly(q,what,now,targetDate) {
  if (q.length>160) return null;
  const parsed=readTimes(q);
  if (!parsed || parsed.rest) return null;
  return scheduleTimes(parsed,what,now,targetDate);
}

function chatReminder(text,pending,now=new Date()) {
  const q=withoutThanks(text).replace(/[。！!，,]+$/,'').trim();
  const waiting=pending?.untimed && !pending.cancelledAt && !pending.done && !pending.dueAt;
  const timed=parseTimedRequest(q,now,waiting ? pending : null);
  if (timed) return timed;
  if (declinesNewReminder(q)) return null;
  if (waiting) {
    const result=timeOnly(q.replace(/吧$/,''),pending.text,now,pending.targetDate);
    if (result) return {...result,updateId:pending.id};
  }
  if (!q || q.length>160 || /[?？\n]|不要|不用|取消|别再|每天|每周|每隔|能不能|如果|还是|或者|[吗么呢]$/.test(q)) return null;
  const request=q.replace(/^(?:麻烦你|请你|请|你)?(?:帮我|给我)?(?:记得)?[，,、\s]*/,'');
  if(/^(?:等我(?:回来|到家|下班|睡醒)(?:了|后|的时候)?[，, ]*提醒我|提醒我等我(?:回来|到家|下班|睡醒))/.test(request))
    return {error:'我不知道你什么时候会回来或忙完，提醒还没保存。能告诉我具体几点、要提醒什么吗？'};
  const todo=/^(?:(?:加入|添加到|添加|新增|记到|加到)(?:我的)?待办(?:事项|列表)?|待办(?:事项)?[：:])\s*[：:，,]?\s*(.*)$/.exec(request)
    || /^把(.+?)(?:加入|添加到|记到|加到)(?:我的)?待办(?:事项|列表)?$/.exec(request);
  const ask=/^(今天|明天|后天)?[，,\s]*(?:提醒一下我|提醒我)(?:一下)?[：:，,\s]*(.*)$/.exec(request);
  if (!todo && !ask) return null;
  let what=(todo ? todo[1] : ask[2]).trim();
  let targetDate;
  if (ask) {
    const day=ask[1] || /^(今天|明天|后天)/.exec(what)?.[0];
    if (day) {
      if (!ask[1]) what=what.slice(day.length).replace(/^[，,\s]+/,'');
      const date=new Date(now);
      date.setDate(date.getDate()+['今天','明天','后天'].indexOf(day));
      targetDate=localDateKey(date);
    }
    const tail=/^(.{1,100}?)[，,\s]+(.+)$/.exec(what);
    const same=waiting && tail && tail[1]===pending.text;
    const result=tail && timeOnly(tail[2],tail[1],now,targetDate || (same && pending.targetDate));
    if (result) return same ? {...result,updateId:pending.id} : result;
    // 含时间线索的复杂指令交回原解析流程，不把定时要求悄悄降为待办。
    if (/提醒我|[\d零一二两三四五六七八九十]点|[:：]\d|分钟|小时|秒后|天后|今天|明天|后天|早上|上午|中午|下午|晚上|今晚|明晚|明早|周[一二三四五六日天]|一会|待会|过会|稍后|等下|届时|到时候|^(?:了|的|是|干嘛|什么|一下$)/.test(what)) return null;
  }
  if (!what || /^(?:这|那)(?:个|件事)?$/.test(what)) return {error:'要记哪件事？可以说“提醒我喝水”或“待办：买菜”。'};
  if (what.length>100) return {error:'待办还没保存，请把事情写在 100 个字以内。'};
  return {text:what,dueAt:'',untimed:true,askTime:!!ask,targetDate};
}

function reminderReply(item) {
  if (item.untimed) return '已加入待办「'+item.text+'」，还没设提醒时间。'+
    (item.targetDate ? item.targetDate+' 几点提醒你？' : item.askTime ? '几点提醒你？直接回复“十分钟后”或“明早九点”就行。' : '');
  if (item.items) return item.items.map(reminderReply).join('\n');
  const date=new Date(item.dueAt);
  const stamp=localDateKey(date)+' '+date.toTimeString().slice(0,8);
  return '记下了，'+stamp+' 提醒你'+(item.text==='时间到了'?'':'「'+item.text+'」')+'。';
}

module.exports={readNumber:number,plainEnding,localReminder,chatReminder,reminderReply,declinesNewReminder};
