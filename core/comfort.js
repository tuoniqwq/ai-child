// 增强功能独立计量。日常对话、原有的定时任务不依赖这份预算。
const {localDateKey, localMinute, sumTokens, withoutAttachment, validCount, usageCount} = require('./util');
const {roomSleeping}=require('./room-time');
const {backgroundRows} = require('./file-context');
const notebook = require('./first-notebook');
const tone=require('./chat-tone');
const KEYS = ['recall','thought','outreach','detail','review','mood','interest','room','dream','polish','growth','canvas'];
const MODES = {
  save:{budget:10000, history:4000, prompt:4400, art:900, strokes:24, interval:240},
  comfort:{budget:50000, history:8000, prompt:6000, art:1500, strokes:40, interval:120},
  free:{budget:150000, history:12000, prompt:8000, art:2000, strokes:50, interval:60}
};

function normalize(raw = {}) {
  const mode = Object.hasOwn(MODES,raw?.mode) ? raw.mode : 'comfort';
  const budget = Number(raw?.budget);
  const flags = Object.fromEntries(KEYS.map(k=>[k,raw?.flags?.[k] === true]));
  return {mode, flags, enabled:raw?.enabled === true, limited:raw?.limited !== false,
    budget:Number.isSafeInteger(budget) && budget>0 ? Math.min(budget,10000000) : MODES[mode].budget};
}
const config = store => normalize(store.settings?.comfort);
const profile = store => MODES[config(store).mode];
function spent(store) {
  const ledger = store.usage?.extras;
  return ledger?.date===localDateKey(new Date()) && Number.isSafeInteger(ledger.used) ? Math.max(0,ledger.used) : 0;
}
function enabled(store,key) {
  const settings = store.settings?.comfort;
  if (key==='intent') return settings?.enabled===true && Object.values(store.settings.intent || {}).some(v=>v===true);
  return settings?.enabled === true && settings.flags?.[key] === true;
}
function canUse(store,key,need=1) {
  if (!enabled(store,key) || store.locked) return false;
  const settings = store.settings.comfort;
  return settings.limited === false || spent(store)+need <= (settings.budget ?? config(store).budget);
}

// 总数不能当作输入或输出。缺少分项时单独记录未拆分的用量。
function usageParts(usage) {
  const prompt = usageCount(usage?.prompt_tokens);
  const completion = usageCount(usage?.completion_tokens);
  const total = Math.max(usageCount(usage?.total_tokens), prompt + completion);
  return {prompt, completion, total, unclassified:total-prompt-completion};
}

// 请求真正发出前持久化预留。已发出但用量未知时保留预估，跨日后不改新账。
function reserve(store,key,amount) {
  amount = Math.max(1,Math.ceil(amount));
  if (!Number.isSafeInteger(amount) || !canUse(store,key,amount)) return null;
  const before = store.usage.extras;
  const ledger = {date:localDateKey(new Date()),used:spent(store)+amount};
  store.usage.extras = ledger;
  try { store.saveUsage(); }
  catch { store.usage.extras = before; return null; }
  let settled = false;
  return actual => {
    if (settled || store.locked || store.usage.extras?.date !== ledger.date) return;
    if (!Number.isSafeInteger(actual) || actual<0) return;
    settled = true;
    store.usage.extras.used = Math.max(0,store.usage.extras.used-amount+actual);
    // Brain 随后调用 onUsage，和正常用量一起保存。
  };
}

function prepare(store,opts,body,baseline) {
  const extra = opts.extra;
  if (!extra) return null;
  if (extra.usedKeys?.some(key=>!enabled(store,key))) {
    throw Object.assign(Error('本轮使用的增强功能已关闭'),{extraUnavailable:true});
  }
  const detail = extra.key==='detail' && baseline;
  const incremental = baseline && (detail || extra.measureWindow);
  const input = messages => sumTokens(messages) + 4*messages.length;
  const added = incremental ? Math.max(extra.minimum || 0,input(body.messages)-input(baseline.messages)) : 0;
  const amount = incremental ? added + (detail ? Math.max(0,body.max_tokens-baseline.max_tokens) : 0)
    : extra.tokens ?? (sumTokens(body.messages) + 16*body.messages.length + (body.max_tokens || 512));
  if (incremental && amount===0 && canUse(store,extra.key,0)) return null;
  const finish = reserve(store,extra.key,amount);
  if (!finish) throw Object.assign(Error('增强功能已关闭或今日剩余预算不足'),{extraUnavailable:true});
  if (detail) return usage => {
    // 同一幅画没有再请求一次普通版，按超过普通输出上限的部分估算增量。
    const parts = usageParts(usage);
    if (parts.total && validCount(usage?.completion_tokens))
      finish(added + Math.max(0,parts.completion-baseline.max_tokens));
  };
  if (incremental || extra.tokens) return null;
  return usage => {
    const complete = validCount(usage?.total_tokens) && Number(usage.total_tokens)>0 ||
      validCount(usage?.prompt_tokens) && validCount(usage?.completion_tokens);
    const {total} = usageParts(usage);
    if (complete && total) finish(total);
  };
}

function fresh(item,now,hours) {
  const age = +now-Date.parse(item?.time);
  return age>=0 && age<hours*3600000 && !!clean(item?.text);
}

function currentRoomActivity(item,now) {
  return fresh(item,now,0.5) && roomSleeping(new Date(item.time))===roomSleeping(now);
}

function clean(text,n=120) {
  return typeof text==='string' ? text.replace(/[\s\x00-\x1f]+/g,' ').trim().slice(0,n) : '';
}
function recent(s,count=12,dated=false,now=new Date()) {
  return backgroundRows(s.history.messages,count,now).map(m=>{
    const day=dated && Number.isFinite(Date.parse(m.time)) ? localDateKey(new Date(m.time))+' ' : '';
    return day+(m.role==='user'?'对方':'我')+'：'+clean(withoutAttachment(m.content,m),120);
  }).join('\n');
}
function lines(s,now=new Date(),usedKeys,readNotebook=false) {
  const life = s.emotion.life || {};
  const parts=[];
  for(const [k,label,hours] of [['thought','最近想到',24],['interest','最近感兴趣',720],['mood','心情余波',48],
    ['dream','梦境，不能当成真实经历',24],['growth','近来的变化',2160],['room','在小屋里',8]]) {
    const item = life[k], age = (+now-Date.parse(item?.time))/3600000;
    const span=k==='mood'?require('./inner-life').span(item?.level):null;
    if (!enabled(s,k) || !fresh(item,now,span?.end ?? hours)) continue;
    if(span && Date.parse(s.emotion.moodAt)>Date.parse(item.time)) continue;
    usedKeys?.add(k);
    const faded = k==='room' && !currentRoomActivity(item,now) ? '（之前的活动，'+localMinute(new Date(item.time))+'）' :
      span && age>=span.fade ? '（已经淡了，以当前心情为准）' :
      k==='interest' && age>=168 ? '（一周前的兴趣，可以改变）' : '';
    parts.push(label+faded+'：'+clean(item.text,160));
  }
  const page=readNotebook && canUse(s,'room') && notebook.opened(life.notebook,now,24);
  if(page) {
    usedKeys?.add('room');
    parts.push('自己翻到的《'+notebook.title+'》 · '+page.heading+'（项目往事，非亲历，无需主动提起）：'+page.lines.join(''));
  }
  if (enabled(s,'interest') && s.settings.web?.enabled && s.settings.web.autonomous && fresh(life.collection?.at?.(-1),now,168)) {
    usedKeys?.add('interest');
    parts.push('最近收藏的公开资料摘要（仅供参考）：'+clean(life.collection.at(-1).text,120));
  }
  return parts;
}

function needsRewrite(text) {
  return /作为.{0,6}(?:AI|助手|模型)|很高兴为|感谢你的|随时告诉我|希望以上|有什么可以(?:帮忙|为你)|欢迎随时|总而言之/i.test(text);
}

// 遇到否定、时间、数字和承诺时直接保留原话，生成后也用同一组规则复核。
function protectedText(text) {
  if (/凌晨|早上|早安|上午|中午|下午|傍晚|晚上|晚安|半夜/.test(text)) return true;
  return /[0-9]|https?:|[{}<>]|附[图片件]|提醒|答应|承诺|保证|一定会|已经|帮你|不|没|别|拒绝|禁止|并非|从未|未必|或许|可能|也许|好像|[今明昨后前]天|今晚|明晚|周[一二三四五六日天]|[一二两三四五六七八九十]+[点时分日月年次]/.test(text);
}

async function rewrite(s,brain,result,canContinue) {
  const text = result.reply;
  if (!canUse(s,'polish') || !canContinue() || text.length>400 || protectedText(text) || !needsRewrite(text)) return result;
  // 只删明确的开场套话。包含具体偏好、称呼或事实时避免让模型改写。
  const serviceQuestion=/^(?:很高兴为你(?:服务|解答)[，,。！! ]*)?有什么可以(?:帮忙|为你做)的[？?]$/;
  if(!serviceQuestion.test(text) && tone.personal(s,text)) return result;
  const factual = /喜欢|讨厌|偏爱|最爱|名字|姓名|称呼|小名|昵称|外号|叫|喊我|喊你|称我|称你|住在|来自|出生|记得|见过|去了|是[\p{L}]|[「『《“"]/u;
  const plain = text.replace(/^(?:作为(?:一个)?(?:AI|助手|模型)|很高兴为你(?:服务|解答)|感谢你的(?:提问|分享))[，,。！!\s]+/i,'');
  if (plain !== text && plain.length >= 5 && !needsRewrite(plain)) return {...result,reply:plain};
  if (factual.test(text)) return result;
  const allowed=()=>canContinue() && enabled(s,'polish');
  try {
    const prompt='只润色以下闲聊，去掉客服腔和套话。保留原意、称呼、事实、语气，不新增问题、动作或承诺。只回改后的正文。说话习惯：'+
      clean(s.persona.speechStyle,80)+'。对方偏好：'+clean(s.settings.prompt?.speechPreference)+'。\n'+JSON.stringify(text);
    let truncated=false;
    const {reply}=await brain.chat([{role:'user',content:prompt}],null,
      {extra:{key:'polish'},providerId:result.provider,onlyPreferred:true,canContinue:allowed,reportRequest:report=>{truncated=!!report.outputLimit;},outputLimit:500});
    const next=reply.trim();
    if (allowed() && !truncated && next && next.length<=text.length+30 && !protectedText(next) && !factual.test(next) && !tone.personal(s,next) && !needsRewrite(next))
      return {...result, reply:next};
  } catch { /* 润色失败仍展示原话。 */ }
  return result;
}

module.exports={protectedText,fresh,currentRoomActivity,usageParts,KEYS,MODES,normalize,config,profile,spent,enabled,canUse,prepare,clean,recent,lines,rewrite,needsRewrite};
