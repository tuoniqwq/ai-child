// 只接管时间和事情都明确的提醒，复杂句仍走原来的模型解析。
const { localDateKey } = require('./util');

function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = c => c.length===1 ? '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c) : -1;
  const parts = value.replace(/^零(?=.)/,'').split('十');
  if (parts.length === 1) return digit(parts[0]);
  if (parts.length !== 2 || parts.some(x=>x && digit(x)<0)) return NaN;
  return (parts[0] ? digit(parts[0]) : 1)*10 + (parts[1] ? digit(parts[1]) : 0);
}

const relative = /^(半|[\d零一二两三四五六七八九十]{1,5})(?:个)?(小时|分钟|分|秒钟|秒|天)(?:之|以)?后/;
const absolute = /^(今天|明天|后天|今晚|明晚|明早|今早)?(凌晨|早上|上午|中午|下午|傍晚|晚上)?([\d零一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|[点时](?:钟|(半|[一三]刻|[\d零一二两三四五六七八九十]{1,3}分?))?)/;
const order = /^(?:请|麻烦你)?(?:帮我)?(?:记得|到时候)?(?:提醒一下我|提醒我|叫我|喊我)(?:一下)?/;

function localReminder(text,now=new Date()) {
  let q=String(text).trim().replace(/[。！!，,]+$/,'');
  if (!q || q.length>160 || /[?？]|不要|不用|取消|(?<!分)别提醒|每天|每周|每隔|能不能|如果|还是|或者/.test(q)) return null;
  q=q.replace(/^(?:麻烦你|请你|请|你|帮我|记得)[，,、\s]*/,'')
    .replace(/(\d)\s+(?=分钟|秒|小时|点)/g,'$1').replace(/^(今天|明天|后天)\s+/,'$1');
  const prefix=order.exec(q);
  if (prefix) q=q.slice(prefix[0].length).trim().replace(/^在\s*/,'');
  const rel=relative.exec(q), abs=rel ? null : absolute.exec(q);
  if (!rel && !abs) return null;
  const times=[rel||abs];
  let what=q.slice(times[0][0].length).trimStart();
  // “明天下午三点和四点”共享日期和时段，明确写出的新日期不继承前一个时段。
  while (abs) {
    const link=/^(?:和|跟|以及|还有|、|，|,)\s*/.exec(what);
    if (!link) break;
    const next=absolute.exec(what.slice(link[0].length));
    if (!next) break;
    if (!next[1]) {
      const previous=times.at(-1);
      next[1]=previous[1];
      next[2] ||= previous[2];
    }
    times.push(next);
    what=what.slice(link[0].length+next[0].length).trimStart();
  }
  what=what.replace(/^[，,、\s]+/,'');
  if (times.length>1) what=what.replace(/^(?:都|分别|各)\s*/,'');
  if (!prefix) {
    const ask=order.exec(what);
    if(!ask) return null;
    what=what.slice(ask[0].length);
  }
  what=what.replace(/^(?:一下)?[，,、\s]*/,'');
  if (times.length>1) what=what.replace(/^(?:都|分别)\s*/,'');
  if (!what) what='时间到了';
  if (what.length>100 || /提醒我|再叫我|每[日月年]|^(?:半|过|后|之前|左右|钟|分|到|[:：\d])|(?:吗|么)$/.test(what)) return null;
  if (rel) return scheduleAt(rel,null,what,now);
  const items=times.map(time=>scheduleAt(null,time,what,now));
  const invalid=items.find(item=>item.error);
  if (invalid) return invalid;
  const unique=[...new Map(items.map(item=>[item.dueAt,item])).values()];
  return unique.length===1 ? unique[0] : {items:unique};
}

function scheduleAt(rel,abs,what,now) {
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
    if (period==='中午') {
      if (hour===1 || hour===2) hour+=12;
      if (hour<11 || hour>14) return invalid;
    } else if (/下午|晚上|傍晚/.test(period) && hour<12) hour+=12;
    if (period==='晚上' && hour===12) return invalid;
    if (period==='凌晨' && hour===12) hour=0;
    if (/凌晨|早上|上午/.test(period) && hour>11) return invalid;
    due.setDate(now.getDate()+(day?.startsWith('明')?1:day==='后天'?2:0));
    due.setHours(hour,minute,0,0);
    if (due.getHours()!==hour) return invalid;
    if (+due<=+now) {
      if(day) return {error:'这个时间今天已经过了，请再告诉我新的日期和时间。'};
      due.setDate(due.getDate()+1);
    }
  }
  return {text:what,dueAt:due.toISOString()};
}

function reminderReply(item) {
  if (item.items) return item.items.map(reminderReply).join('\n');
  const date=new Date(item.dueAt);
  const stamp=localDateKey(date)+' '+date.toTimeString().slice(0,8);
  return '记下了，'+stamp+' 提醒你'+(item.text==='时间到了'?'':'「'+item.text+'」')+'。';
}

module.exports={localReminder,reminderReply};
