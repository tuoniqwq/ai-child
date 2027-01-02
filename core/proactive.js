// proactive.js - 主动冒泡：定时让孩子自己判断要不要找养育者说话（无上限，用户已确认）

const {backgroundRows} = require('./file-context');
const {withoutThanks}=require('./dialogue');
const {reminisce}=require('./life-links');
const {canUse}=require('./comfort');
const agency=require('./agency');
const { subjectKey, privateDrawing, drawingStopped, queuedDrawingReady, mayScheduleDrawing, generatedImagePath } = require('./image');
const { decision, silentReply } = require('./model-decision');
const { buildProactivePrompt, collectCues } = require('./prompt');
const { inQuietHours, proactiveInterval } = require('./util');

// 沿用旧开关。只响应本轮独处时的选择，离开时长本身不改变关系。
function driftPlan(store, now = new Date(), observation) {
  if(store.settings.moodDrift?.enabled===false || !observation?.text || !observation.feeling ||
      Date.parse(observation.time)!==+now) return null;
  return {mood:observation.feeling};
}

function sulkPlan(store, now = new Date(), next) {
  return next==='quiet' && store.settings.sulk?.enabled!==false ? {since:now.toISOString()} : null;
}

// 有话题时使用设置中的最短间隔。没有新内容时降低评估频率。
function isSulking(store) {
  return store.settings.sulk?.enabled !== false && !!store.emotion.sulkSince;
}

function proactiveGate(store, now, cues) {
  if (Date.parse(store.emotion.contactPausedUntil)>+now) return {ask:false,why:'你暂时不想被打扰'};
  const interval = proactiveInterval(store.settings);
  const minutes = (value) => value && Number.isFinite(Date.parse(value)) ? Math.max(0, (now - Date.parse(value)) / 60000) : Infinity;
  const hasCue = Array.isArray(cues) && cues.length > 0;
  const wait = isSulking(store) ? Math.max(120, interval) : interval;
  if (minutes(store.emotion.lastInteraction) < wait) return { ask: false, why: '距上次聊天还不到 ' + wait + ' 分钟' };
  if (minutes(store.emotion.lastProactiveTry) < wait) return { ask: false, why: '距上次主动评估还不到 ' + wait + ' 分钟' };
  const recent = store.emotion.recentProactive;
  const lastSent = Array.isArray(recent) && recent.at(-1)?.time;
  // 生成图片、查资料可能很慢，用户设置的间隔从真正发出消息起算。
  if (minutes(lastSent) < interval) return { ask:false, why:'距上次主动发消息还不到 ' + interval + ' 分钟' };
  const unanswered = lastSent && (!store.emotion.lastInteraction || Date.parse(lastSent) >= Date.parse(store.emotion.lastInteraction));
  if (!hasCue && unanswered && minutes(lastSent) < Math.max(45, wait * 2)) return { ask:false, why:'上一条主动消息还在等回复' };
  return { ask: true, why: hasCue ? '有新的话题' : '隔够了，可以试一次' };
}

function proactiveText(reply) {
  const text = String(reply || '').trim();
  if (!text || silentReply(text)) return '';
  if (/^[{`\[]/.test(text) || /"wantToSpeak"\s*:/.test(text)) {
    const result = decision(text);
    return result?.wantToSpeak === true && typeof result.message === 'string' ? result.message.trim() : '';
  }
  return text;
}

function messageFeatures(text) {
  const raw = String(text || '').trim();
  const clean = raw.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
  const pairs = new Set();
  if (clean.length >= 6) {
    for (let i = 1; i < clean.length; i++) pairs.add(clean.slice(i-1, i+1));
  }
  return {raw, clean, pairs};
}

function repeatedMessage(message, recent) {
  const current = messageFeatures(message);
  return recent.some(item => {
    const other = messageFeatures(item.message);
    if (current.raw === other.raw) return true;
    if (!current.clean || !other.clean) return false;
    if (current.clean === other.clean) return true;
    if (!current.pairs.size || !other.pairs.size) return false;
    let overlap = 0;
    for (const pair of current.pairs) if (other.pairs.has(pair)) overlap++;
    return 2 * overlap / (current.pairs.size + other.pairs.size) >= 0.76;
  });
}

function recentMessages(store) {
  if (Array.isArray(store.emotion.recentProactive)) return store.emotion.recentProactive.filter(e => e && typeof e.message === 'string');
  // 旧版只保存事件时间；在同一秒附近找回对应消息，让升级后的第一轮也能避开旧话。
  const events = (store.emotion.timeline || []).filter(e => e?.type === 'proactive').slice(-8);
  const messages = backgroundRows(store.history.messages,100).filter(m => m.role === 'assistant');
  return events.flatMap(e => {
    const m = messages.find(m => Math.abs(Date.parse(m.time) - Date.parse(e.time)) < 1500);
    return m ? [{ time: e.time, message: String(m.content || '').slice(0, 240) }] : [];
  });
}

// 旧版本只把「我想画一只鸟」存作普通消息。只追认孩子自己的明确想法，
// 避开引述、向用户提问和已经画好的配文，不再用模型猜一遍主题。
// 约定和自发心愿都要尊重后续的条件与撤回。只否定背景或配色时保留主体。
const awaitsConsent=/[，,。！!；;]\s*(?:等你(?:同意|允许|确认|点头|答应|说(?:可以|开始))(?:了)?(?:我)?(?:再(?:开始|画|动笔))?(?:[，,]\s*好不好)?|如果你同意(?:的话)?|你要是喜欢我就画|你(?:同意|愿意|答应)吗|可以吗|好不好)[。！？!?]*$/u;
function acceptedDrawing(text) {
  return drawingSubject(String(text || '').replace(awaitsConsent,''));
}
function drawingDeferred(tail,lead='') {
  if(privateDrawing(lead) || privateDrawing(tail)) return true;
  const decision=tail.replace(/(?:先)?不(?:想)?画(?:背景|底色|边框|阴影)/gu,'');
  if(/先(?:放一放|搁着|搁置)|等我有空了?再说|不(?:想|再|打算|准备)?动笔|(?:等我?|等到|等有空|改天|晚点|以后)[^。！？!?；;\n]{0,24}再(?:开始)?(?:画|动笔)/u.test(decision)) return true;
  if(awaitsConsent.test(decision) || /算了|反悔|不(?:想|再|打算|准备)?画|没答应|取消画|改天再画|先不急|等你(?:说|同意|答应|确认|允许|点头)|你(?:同意|愿意|答应|允许|觉得).{0,12}[？?吗呢]|好不好|行不行|可以吗|怎么样[？?]/u.test(decision)) return true;
  const [first,...later]=decision.split(/[。！？!?；;\n]/u);
  return /如果|要是|假如/u.test(first) || later.some(s=>/(?:如果|要是|假如).{0,30}(?:画|动笔|同意|允许|点头)/u.test(s));
}
function drawingSubject(text, promise = false) {
  const full=String(text || '').slice(0,2400);
  const clauses=full.split(/[。！；，,;!\n]/u);
  let offset=0;
  for (const clause of clauses) {
    const start=offset;
    offset+=clause.length+1;
    const line = clause.trim();
    if (!line || /[？?「」『』“”"]/.test(line)) continue;
    const wish = line.match(/^(?:(?:下次|等会儿?|回头|待会儿?|这次|接下来)\s*)?(?:我(?:还|也|突然|有点|一直|刚好|好)?(?:想要?|打算|准备|要|会|答应|决定|来)|(?:想要?|打算|准备))\s*(?:(?:给|为|帮)(?:你|您|他|她|养育者|主人))?画(.+)$/u);
    const named = wish || (promise && line.match(/^(?:答应)?(?:(?:给|为|帮)(?:你|您|他|她|养育者|主人))?画(.+)$/u));
    if (!named) continue;
    // 旧约定也可能带有私藏说明。另起一句的新选择仍然有效。
    const lead=full.slice(0,start).split(/[。！？!?；;\n]/u).at(-1);
    const tail=full.slice(start);
    if(promise ? privateDrawing(lead) || privateDrawing(tail) :
       /如果|要是|假如|也许|或许|可能|有空的话|等(?:我|你)?有空/u.test(lead) || drawingDeferred(tail,lead)) continue;
    const subject = named[1].replace(/^(?:一?[张幅只个条朵棵]|一下)/u, '')
      .replace(/(?:给你看|送给你|给你|给他看)?[啦吧呀呢啊哦～~]*$/u, '').trim().slice(0, 100);
    if (subject && !/^(?:画|图|一?幅画|一?张图|些什么|什么|了|过|完|好)/u.test(subject)) return subject;
  }
  return '';
}

// 只认确实分享的同题新图。发图、迟到的反思和启动补记都走同一套判断。
function sharedDrawings(rows) {
  const latest=new Map(),sent=new Set();
  const now=Date.now();
  for(const m of rows) {
    if(m?.role!=='assistant' || m.fileOrigin || m.localOnly || !generatedImagePath(m.image) || !(Date.parse(m.time)<=now)) continue;
    sent.add(m.image);
    if(!m.drawingSubject) continue;
    const key=subjectKey(m.drawingSubject);
    if(!latest.has(key) || Date.parse(latest.get(key))<Date.parse(m.time)) latest.set(key,m.time);
  }
  // 暂停期间交付的同题新画属于另一个选择。判断以实际发图时间为准，重启后也一样。
  function delivered(store,item) {
    if(sent.has(item.rel)) return true;
    const time=latest.get(subjectKey(item.subject));
    if(!time || !(Date.parse(time)>=Date.parse(item.started))) return false;
    const wish=item.wishId && store.workshopWishes?.find(w=>w.id===item.wishId);
    return !(wish?.pausedUntil>Date.parse(time)) && !drawingStopped(store,item.subject,item.started,new Date(time));
  }
  return {latest,delivered};
}

function drawingReceipt(store,rows) {
  const {latest}=sharedDrawings(rows);
  return p=>{
    if(!latest.size || !p || p.by==='user' || p.done || p.cancelledAt || p.expiredAt) return;
    const subject=drawingSubject(p.text,true);
    const time=subject && latest.get(subjectKey(subject));
    if(time && Date.parse(time)>=Date.parse(p.saidAt) && !(p.pausedUntil>Date.parse(time)) &&
       !drawingStopped(store,subject,p.saidAt,new Date(time))) return time;
  };
}

function released(store,subject,time) {
  const rows=store.emotion.life?.releases;
  return Array.isArray(rows) && rows.some(r=>r?.key===subjectKey(subject) && Date.parse(time)<=Date.parse(r.source));
}

function pendingDrawing(store, now, includePaused = false, wantedKey) {
  const history = backgroundRows(store.history.messages,100,now);
  const completed = new Map(), legacy = [], commitments = new Map();
  for (const [index, m] of history.entries()) {
    if (m?.role !== 'assistant' || m.fileOrigin || !m.image) continue;
    const key = subjectKey(m.drawingSubject);
    // 旧版有带明确画题、没有“画-”前缀的作品。共创图不抵扣独立作画的愿望。
    if (!generatedImagePath(m.image) && !(key && /^图片[\\/](?!共创-)[^\\/:]+\.(?:png|jpe?g|webp|gif)$/i.test(m.image))) continue;
    const time = Date.parse(m.time);
    if (!key) legacy.push({index, time, text:String(m.content || '')});
    else if (!(completed.get(key)?.time > time)) completed.set(key,{index,time});
  }
  const promises = store.promises?.items || [];
  const due = new Set(store.duePromises?.(now) || []);
  for (const p of promises) {
    if (!p || p.by === 'user' || p.cancelledAt) continue;
    const subject = drawingSubject(p.text, true);
    if (!subject) continue;
    const key = subjectKey(subject), time = Date.parse(p.saidAt) || 0;
    if ((!wantedKey || key === wantedKey) && due.has(p) &&
        (includePaused ? !drawingStopped(store,subject,p.saidAt,now,false) : mayScheduleDrawing(store,subject,p.saidAt,now)) &&
        !(completed.get(key)?.time >= time) && !legacy.some(pic => pic.time >= time && pic.text.includes(subject))) {
      return {subject, time:p.saidAt, promise:p};
    }
    commitments.set(key, Math.max(commitments.get(key) || 0, time || Infinity));
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role !== 'assistant' || m.image || m.drawingCancelledAt) continue;
    const subject = drawingSubject(m.content);
    if (released(store,subject,m.time)) continue;
    if (!subject || (includePaused ? drawingStopped(store,subject,m.time,now,false) : !mayScheduleDrawing(store,subject,m.time,now))) continue;
    const key = subjectKey(subject);
    if (wantedKey && key !== wantedKey) continue;
    // 恢复或调钟后，发图可能排在想法前。同一时刻或旧记录缺时间才按原顺序。
    const time=Date.parse(m.time);
    const after=pic=>pic && (pic.time-time || pic.index-i)>0;
    if (after(completed.get(key)) || legacy.some(pic => after(pic) && pic.text.includes(subject))) continue;
    if (commitments.get(key) >= (time || 0)) continue;
    return { subject, time:m.time };
  }
  return null;
}

// 只允许放下来自自己闲聊、还未成稿的愿望。钉住的画、计划和约定由原流程管理。
function looseWish(store,now) {
  const item=pendingDrawing(store,now);
  if(!item || item.promise || !(Date.parse(item.time)<=+now)) return;
  const key=subjectKey(item.subject);
  // 承诺可能还没等到下一轮反思入账。仅开放明确表达个人意愿的原话。
  const source=store.history.messages.findLast(m=>m?.role==='assistant' && m.time===item.time && subjectKey(drawingSubject(m.content))===key);
  if(!source || !/想(?:要)?(?:给你|为你)?画|打算画|准备画/.test(source.content) ||
    /答应|保证|承诺|说好了|一定会|我会|交给我/.test(source.content)) return;
  const same=w=>w && subjectKey(w.subject)===key;
  if(store.workshopWishes?.some(same) || store.story?.plans?.some(same) ||
    same(store.emotion.undeliveredDrawing) || store.emotion.pausedDrawings?.some?.(same) ||
    store.promises?.items.some(p=>p && !p.done && !p.cancelledAt && !p.expiredAt && subjectKey(drawingSubject(p.text,true))===key)) return;
  return {key,source:item.time,subject:item.subject};
}

function proactiveChoices(store, hooks, now) {
  const recent = recentMessages(store);
  store.emotion.recentProactive = recent;
  const keyOf = c => c.type + ':' + (c.type === 'topic' ? c.id : c.text);
  const seen = new Set(recent.filter(e => now - Date.parse(e.time) < 86400000).map(e => e.cue));
  const priorTries = (Array.isArray(store.emotion.topicTries) ? store.emotion.topicTries : [])
    .filter(item => item?.id && now - Date.parse(item.time) < 45 * 60000);
  const tried = new Set(priorTries.map(item => item.id));
  const topics = hooks.topicCues?.() || [hooks.topicCue?.()].filter(Boolean);
  const candidates = collectCues(store, now);
  candidates.push(...topics.filter(topic => !tried.has(topic.id) && !seen.has('topic:' + topic.text)));
  const cues = candidates.filter(c => !seen.has(keyOf(c)));
  const sources = [];
  const available=agency.tools(store,now);
  if (hooks.tryWebCue && available.web) sources.push(hooks.tryWebCue);
  if (hooks.tryFileCue && available.file) sources.push(hooks.tryFileCue);
  if (hooks.tryDrawCue && available.draw) sources.push(hooks.tryDrawCue);
  return { recent, keyOf, priorTries, cues, sources, generate:available.generate };
}

// 只停止这次指令以前的画题，之后新提的同名愿望仍可执行。
function stopDrawingWish(store, text, pinned, now = new Date(), workshop) {
  text=withoutThanks(text);
  // 只取指令开头的动词，保留“漫画”“油画”等题目本身的“画”字。
  const command = String(text).match(/(生成|绘制|绘图|画图|画|绘)\s*(.*)$/u);
  const prefix = command ? text.slice(0,command.index) : text;
  const pause = /先|暂时|现在|暂停/.test(prefix) && !/以后|今后/.test(prefix);
  const topic = command?.[2]?.trim() || '';
  const named = (command?.[1] === '生成' ? topic.replace(/(?:的)?(?:图片|图像|插画)[了啦吧啊。！!\s]*$/u,'') : topic)
    .replace(/[了啦吧啊。！!\s]+$/u,'')
    .replace(/(?:的)?(?:绘制任务|任务|计划|愿望)$/u,'');
  const specific = !!command && !/^(?:[这那](?:一)?[个张幅](?:图|画)?|它|一张图|图|画|一幅画|一下)?$/.test(named);
  const before=now.getTime();
  const existed=time=>time==null || Date.parse(time)<=before;
  const waiting=existed(store.emotion.undeliveredDrawing?.started) ? store.emotion.undeliveredDrawing : null;
  const openPlan=p=>require('./plan-state').open(p) && existed(p.time);
  const subject = specific ? named : waiting?.subject || pendingDrawing(store, now, true)?.subject ||
    pinned?.subject || store.story?.plans.find(openPlan)?.subject || [...(store.promises?.items || [])].reverse()
      .map(p => !p.done && !p.expiredAt && !p.cancelledAt && p.by !== 'user' && existed(p.saidAt) && drawingSubject(p.text, true)).find(Boolean);
  if (!subject) return false;
  const key = subjectKey(subject);
  if (!key) return false;
  const matches = value => !!value && subjectKey(value) === key;
  const matchesQueue=item=>matches(item?.subject) && existed(item.started);
  let found = matches(waiting?.subject) || matches(pinned?.subject) ||
    !!store.story?.plans.some(p=>openPlan(p) && matches(p.subject)) ||
    (Array.isArray(store.emotion.pausedDrawings) && store.emotion.pausedDrawings.some(matchesQueue)) ||
    !!workshop?.state?.wishes?.some(w=>!w.cancelledAt && w.status !== 'finished' && existed(w.time) && matches(w.subject)) ||
    !!pendingDrawing(store,now,true,key);
  const stamp = now.toISOString(), until = before + 4 * 3600000;
  store._withRollback(['emotion','promises','history'], () => {
    const previous = store.emotion.drawingStops;
    const stops = Array.isArray(previous) ? previous.filter(s => s?.key && (!s.until || s.until > before) &&
      (s.key !== key || (pause && !s.until))) : [];
    stops.push(pause ? {key,before,until} : {key,before});
    store.emotion.drawingStops = stops.slice(-160);
    if (!pause && waiting && subjectKey(waiting.subject) === key) delete store.emotion.undeliveredDrawing;
    if (!pause && Array.isArray(store.emotion.pausedDrawings)) {
      store.emotion.pausedDrawings=store.emotion.pausedDrawings.filter(item=>item && !matchesQueue(item));
    }
    let changed = false;
    store.promises.items = store.promises.items.map(p => {
      if (p.done || p.expiredAt || p.cancelledAt || p.by === 'user' || Date.parse(p.saidAt) > before ||
          subjectKey(drawingSubject(p.text,true)) !== key) return p;
      found = changed = true;
      return pause ? {...p,pausedUntil:until} : {...p,cancelledAt:stamp};
    });
    if (changed) store.savePromises();
    if (!pause) {
      let marked = false;
      store.history.messages = store.history.messages.map(m => {
        if (m.role !== 'assistant' || m.image || m.drawingCancelledAt || Date.parse(m.time) > before ||
            subjectKey(drawingSubject(m.content)) !== key) return m;
        marked = true;
        return {...m,drawingCancelledAt:stamp};
      });
      if (marked) store.saveHistory();
    }
    store.saveEmotion();
    workshop?.stopWish(key, before, pause ? until : 0);
  });
  return found;
}

function repairClock(store, now) {
  let changed = false;
  const emotion = store.emotion;
  if (Date.parse(emotion.lastRecollection?.time)>+now) {
    emotion.lastRecollection={...emotion.lastRecollection,time:now.toISOString()};
    changed=true;
  }
  for (const field of ['lastInteraction','lastProactiveTry','lastWebTry','lastDrawTry']) {
    if (Date.parse(emotion[field]) > now.getTime() + 60000) {
      emotion[field] = now.toISOString();
      changed = true;
    }
  }
  if (Array.isArray(emotion.recentProactive)) {
    for (const item of emotion.recentProactive) {
      if (Date.parse(item?.time) > now.getTime() + 60000) {
        item.time = now.toISOString();
        changed = true;
      }
    }
  }
  if (changed) store.saveEmotion();
}

function scheduledDrawing(store,hooks,sources,generate,now) {
  if(!sources.includes(hooks.tryDrawCue)) return null;
  const pending=pendingDrawing(store,now);
  if(!pending?.promise || generate) return pending;
  const paused=Array.isArray(store.emotion.pausedDrawings)?store.emotion.pausedDrawings:[];
  const queued=[store.emotion.undeliveredDrawing,...paused];
  return queued.some(d=>d && subjectKey(d.subject)===subjectKey(pending.subject) &&
    queuedDrawingReady(store,d,now)) ? pending : null;
}

function chooseSource(store, sources, hooks, now, next, pending) {
  // 只允许在已经通过设置检查的来源中选择。没有新意向时保留轮换，避免某项长期独占。
  sources.push(null);
  const preferred={chat:null,web:hooks.tryWebCue,file:hooks.tryFileCue,draw:hooks.tryDrawCue};
  const which=sources.indexOf(preferred[next]);
  const index=which>=0 ? which : Math.max(0, Math.trunc(Number(store.emotion.proactiveSource) || 0)) % sources.length;
  const selected = sources[index];
  const wish = selected && selected === hooks.tryDrawCue
    ? pending || hooks.nextDrawingWish?.(now) : null;
  return {index, selected, wish};
}

function markSharedFile(store, key) {
  const e = store.emotion;
  e.readFileKeys = [...(Array.isArray(e.readFileKeys) ? e.readFileKeys : []), key].slice(-64);
  e.fileTries = (e.fileTries || []).filter(item => item.key !== key);
  store.saveEmotion();
}

function blockedCueReason(store,hooks,cue) {
  if(cue?.record) {
    const r=cue.record;
    const current=cue.type==='todo'?store.reminders.items:store.duePromises(new Date(),r.by || 'child');
    if(!current.includes(r) || r.done || r.deliveredAt || r.cancelledAt || r.dueAt!==cue.dueAt)
      return '待办或约定已变动';
  }
  if(cue?.type==='draw' && cue.drawn && !queuedDrawingReady(store,cue.drawn,new Date())) return '这幅画暂不分享';
  const planId=cue?.planId || cue?.drawn?.wishId;
  if(planId && (store.story?.plans.some(p=>p.id===planId && require('./plan-state').blocked(p)) ||
    store.workshopWishes?.some(w=>w.id===planId && w.cancelledAt))) return '这项计划已暂停或取消';
  if (cue?.type==='recollection' && (!canUse(store,'recall') || !canUse(store,'outreach'))) return '回忆或主动选题已关闭';
  if (cue?.type === 'file' && !hooks.fileStillAllowed?.(cue)) return '文件授权已变动';
  if (cue?.type === 'web' && (!(store.settings.web?.enabled && store.settings.web.autonomous) ||
      hooks.webStillAllowed?.(cue) === false)) return '联网授权已变动';
  if (cue?.type === 'topic' && !hooks.topicStillAllowed?.(cue.id)) return '那张便签已经收起来了';
  return '';
}

// 投递已经完成。只补写本地状态，写盘失败不能重发同一条消息。
function rememberDelivery(store, cue, wish, recent, keyOf, message, reason, save) {
  store.emotion.recentProactive = [...recent, {
    time:new Date().toISOString(), message:cue?.type === 'file' ? '（已分享文件）' : message.slice(0,240), cue:cue ? keyOf(cue) : ''
  }].slice(-8);
  if (cue?.type === 'file') save('saveEmotion', () => markSharedFile(store, cue.key));
  if (cue?.type === 'draw' && wish?.promise && !wish.promise.done && subjectKey(cue.drawn?.subject) === subjectKey(wish.subject)) {
    wish.promise.done = true;
    wish.promise.finishedAt=new Date().toISOString();
    save('savePromises');
  }
  save('saveEmotion', () => store.addEvent('proactive', reason || '主动说了一句'));
}

function recordAttempt(store, now, cue, priorTries) {
  store.emotion.lastProactiveTry = now.toISOString();
  if (cue?.type==='recollection') store.emotion.lastRecollection={time:now.toISOString(),text:cue.text};
  if (cue?.type === 'file') {
    const attempts = Array.isArray(store.emotion.fileTries) ? store.emotion.fileTries : [];
    store.emotion.fileTries = [...attempts.filter(item => item?.until > now.getTime() && item.key !== cue.key),
      {key:cue.key,until:now.getTime() + 45 * 60000}].slice(-64);
  }
  if (cue?.type === 'topic') store.emotion.topicTries = [...priorTries, { id:cue.id, time:now.toISOString() }].slice(-50);
  store.saveEmotion();
}

// 返回 { stop, tickNow }：tickNow 给托盘里的"现在试着说一句"和排查用
function startProactive(store, brain, deliver, log = console.log, hooks = {}) {
  let running = false; // 互斥：托盘手动触发撞上定时那一次时，别同时问两遍模型
  let stopped = false;
  const pendingSaves = new Set();
  function saveDeliveryState(method, action = () => store[method]()) {
    try {
      action();
      pendingSaves.delete(method);
    } catch (err) {
      pendingSaves.add(method);
      log('[冒泡] 消息已发送，状态暂未保存：' + err.message);
    }
  }
  const evaluate = async () => {
    if (stopped) return '主动消息循环已停止';
    if (store.locked) return '正在切换记忆';
    if (running) return '已经在评估了';
    running = true;
    try {
      let now = new Date();
      for (const method of [...pendingSaves]) saveDeliveryState(method);
      repairClock(store, now);
      if (typeof store.expirePromises === 'function') store.expirePromises(now);
      if (!store.settings.proactive) return '设置里的主动联系已关闭';
      if (store.settings.routes?.proactive?.length===0) return '主动聊天已暂停，请先重新选择服务商';
      const lastTalk = store.emotion.lastInteraction;
      const settings=store.settings;
      const unavailable = () => {
        if (hooks.listening?.()) return '正在听你讲，等讲完再聊';
        if (hooks.chatBusy?.()) return '正在处理你的聊天消息';
        if (store.locked) return '正在切换记忆';
        if (stopped || !store.settings.proactive) return '主动联系已关闭';
        if (store.settings!==settings) return '设置已改变，等下一轮再试';
        if (Date.parse(store.emotion.contactPausedUntil)>Date.now()) return '你暂时不想被打扰';
        if (inQuietHours(store.settings.quiet)) return '目前是勿扰时段';
        if (store.emotion.lastInteraction !== lastTalk) return '刚收到你的消息';
        if (brain.isUsable ? !require('./provider-routing').taskAvailable(store,'proactive',brain) : !brain.hasUsable()) return '还没有可用的服务商';
        return '';
      };
      const blocked = unavailable();
      if (blocked) return blocked;
      const minimumGap = proactiveGate(store, now, [true]);
      if (!minimumGap.ask) return minimumGap.why;
      let next;
      if (hooks.live) {
        try { next=await hooks.live(now,()=>!unavailable()); }
        catch (err) { require('./activity-status').record(store,'独处','未能记录，等待下一次机会'); log('[生活] 本轮未记录：'+err.message); }
        const after=unavailable();
        if(after) return after;
        now=new Date();
      }
      const { recent, keyOf, priorTries, cues, sources, generate } = proactiveChoices(store, hooks, now);
      const drawing=sources.includes(hooks.tryDrawCue);
      const pending=scheduledDrawing(store,hooks,sources,generate,now);
      const privateArt=next==='sketch' || next==='draft';
      const wantsQuiet=privateArt || next==='skip' || sulkPlan(store,now,next);
      // 暂停或被占用的旧图由绘画轮次重试，不能一直抢走下一次说话机会。
      if(pending?.promise) next='draw';
      else if(privateArt) {
        // 画给自己时，就算没有画成也不改为发送一条闲聊。
        recordAttempt(store,now,null,priorTries);
        if(!drawing || !generate) return '这次留给自己';
        const saved=await hooks.tryDrawCue(now,'',undefined,false,next==='draft'?'draft':true);
        return saved?.type==='kept'?'画留在成长相册了':'这次留给自己';
      }
      else if(wantsQuiet) {
        recordAttempt(store,now,null,priorTries);
        return '这次想安静一会儿';
      }
      let source=(!next || next==='bedtime') ? store.skills?.invitation(now) : null;
      let wish = null;
      if (!source && sources.length) {
        const choice = chooseSource(store,sources,hooks,now,next,pending);
        const {index, selected} = choice;
        wish = choice.wish;
        if (selected) {
          try { source = await selected(now, wish?.subject || '',wish?.time,!!wish?.promise); }
          catch { log('[冒泡] 本轮工具不可用'); }
        }
        const blockedAfterTool = unavailable();
        if (blockedAfterTool) return blockedAfterTool;
        if(wantsQuiet && !source) {
          recordAttempt(store,now,null,priorTries);
          return '这次想安静一会儿';
        }
        if (source?.type === 'draw' && !(store.settings.image?.enabled && store.settings.image.autonomous)) return '自主画图已关闭';
        store.emotion.proactiveSource = (index + 1) % sources.length;
        const plainGap = proactiveGate(store, now, []);
        if (!selected && !cues.length && !plainGap.ask) {
          // 短冷却先到时仍保留这轮普通对话，避免下一次醒来又被工具抢走。
          if (!isSulking(store)) store.emotion.proactiveSource = index;
          return plainGap.why;
        }
      }
      const cursor = Number(store.emotion.proactiveTopic) || 0;
      const ordinary = source || cues[cursor % Math.max(1, cues.length)];
      const cue = ordinary || (proactiveGate(store,now,[]).ask ? reminisce(store,now) : null);
      const cueBlocked = () => blockedCueReason(store,hooks,cue);
      const list = cue ? [cue] : [];
      const gap = proactiveGate(store, now, list);
      if (!gap.ask) return gap.why;
      const blockedCue = cueBlocked();
      if (blockedCue) return blockedCue;
      if (!source && cues.length) store.emotion.proactiveTopic = (cursor + 1) % cues.length;
      recordAttempt(store, now, cue, priorTries);
      let message,providerId;
      let reason;
      if (cue?.type === 'bedtime') {
        message=cue.text;
        reason='睡前故事邀请';
      } else if (cue?.type === 'draw') {
        message = cue.text;
        reason = '自己画了一张';
      } else {
        const canContinue = () => !unavailable() && !cueBlocked();
        const plan=await hooks.planContact?.(store,brain,cue,canContinue);
        if(!canContinue()) return unavailable() || cueBlocked();
        if(silentReply(plan)) return '这次没有合适的新话题';
        if(plan) list.push({type:'plan',text:plan});
        let truncated=false;
        const options = {canContinue,task:'proactive',reportRequest:info=>{if(info.outputLimit) truncated=true;}};
        if (cue?.type === 'file') Object.assign(options,{providerId:store.settings.active,onlyPreferred:true});
        // 选题、查资料期间可能已经跨过整点或午夜，发请求时重新读取本机时间。
        if(!source) options.companyHint=store.skills?.hint('company');
        const prompt=buildProactivePrompt(store,new Date(),list,options);
        const { reply,provider } = await brain.chat([{ role:'user',content:prompt }],null,options);
        providerId=provider;
        const blockedAfterReply = unavailable() || cueBlocked();
        if (blockedAfterReply) return blockedAfterReply;
        if (truncated) return '主动消息未完成，这次没有发送';
        message = proactiveText(reply);
        if (!message || silentReply(message) || repeatedMessage(message, recent)) {
          if(cue?.thread && silentReply(reply)) hooks.passTopic?.(cue.id);
          log('[冒泡] 跳过空白或重复消息');
          return '这次没有新的合适内容';
        }
      }
      if (await deliver(message, cue, providerId) === false) return '本轮还没有投递成功';
      if(cue?.type==='bedtime') store.skills?.invited(now);
      else if(!source) store.skills?.result('company');
      rememberDelivery(store,cue,wish,recent,keyOf,message,reason,saveDeliveryState);
      log('[冒泡] 已发送' + (cue?.type === 'draw' ? '图片' : '文字'));
    } catch (e) {
      log('[冒泡] 评估失败（静默，下轮再试）：' + e.message);
      return '这次评估失败，稍后会再试';
    } finally {
      running = false;
    }
  };

  async function tick() {
    const result=await evaluate();
    if(!stopped && !store.locked) require('./activity-status').record(store,'主动联系',result || '已发送');
    return result;
  }

  const fixedMs = Number(process.env.AI_CHILD_PROACTIVE_MS) || 0;
  let timer;
  const schedule = () => {
    if (stopped) return;
    const delay = fixedMs > 0 ? fixedMs : 60000;
    timer = setTimeout(async () => { await tick(); schedule(); }, delay);
  };
  schedule();
  return {
    stop: () => { stopped = true; clearTimeout(timer); },
    tickNow: tick
  };
}

module.exports = { acceptedDrawing, drawingDeferred, stopDrawingWish, startProactive, proactiveGate, inQuietHours, driftPlan, sulkPlan, sharedDrawings, drawingReceipt, drawingSubject, looseWish, released };
