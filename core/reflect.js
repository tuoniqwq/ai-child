// reflect.js - 反思循环：孩子定期回顾对话，自己书写自我认知、抽取记忆、调整情感

const {backgroundRows} = require('./file-context');
const { decision } = require('./model-decision');
const { reflectionExtras, buildReflectPrompt, buildSummaryPrompt, backgroundPromptBudget, fitBackgroundHistory } = require('./prompt');
const { estimateTokens } = require('./util');

// 四个数字放一起，省得再出现"判断用 1200、落盘用 600 却没人说得清"：
//  - RAW_TRIGGER / RAW_KEEP：原始对话超过 80 条时，把更早的沉淀掉，只留最近 60 条
//  - SUMMARY_TRIGGER / SUMMARY_KEEP：摘要超过 1200 字触发二次压缩，压完保留 600 字
// 触发线比落盘线宽，是为了避免"刚压完就又触发"的抖动
const RAW_TRIGGER = 80;
const RAW_KEEP = 60;
const SUMMARY_TRIGGER = 1200;
const SUMMARY_KEEP = 600;

async function completeSummary(brain, content, canContinue) {
  let truncated = false;
  const { reply } = await brain.chat([{ role:'user', content }], null, {
    task:'memory',
    canContinue, reportRequest: info => { if (info.outputLimit) truncated = true; }
  });
  if (truncated) throw new Error('摘要输出不完整，保留原记忆');
  return reply;
}

// 要检查引用所在的原句，否则截取“我没答应”里的“答应”也会通过。
function uncertain(content,quote,drawing) {
  const start=content.indexOf(quote);
  if(start!==content.lastIndexOf(quote)) return true;
  const before=content.slice(0,start).split(/[。！？!?；;\n]/u).at(-1);
  if(drawing && (!/画/.test(quote) || require('./proactive').drawingDeferred(content.slice(start),before))) return true;
  const after=content.slice(start+quote.length).match(/^[^。！？!?；;\n]*[？?]?/u)[0];
  const sentence=(before+quote+after)
    .replace(/(?:没问题|不会忘(?:记|了)?)(?=[，,。！!？?\s]|$)/gu,'')
    .replace(/还没选好(?:颜色|配色|背景)/gu,'');
  if(/(?:你|他|她|您)(?:自己|已经|曾经|也)?(?:答应|承诺|保证|说好|约好)/u.test(before+quote)) return true;
  return /没(?:有)?|并非|不是|不(?:再|想|会|能|答应|保证|承诺|一定|算)|取消|算了|假如|假设|如果|要是|比如|例如|例子|转述|[吗么](?:$|[，。！!])|[“”「」『』"？?]|(?:他说|她说|你说|说过)/u.test(sentence);
}

// 关闭过的约定不能凭旧摘要复活。再次约定时要能定位到关闭之后的新原话。
function reflectedPromises(store,items,rows,now) {
  const {subjectKey}=require('./image');
  const {drawingSubject}=require('./proactive');
  const stops=Array.isArray(store.emotion.drawingStops)?store.emotion.drawingStops:[];
  return items.flatMap(item=>{
    if(typeof item?.text!=='string' || !['child','user'].includes(item.by)) return [];
    const text=item.text.trim().slice(0,100);
    if(!text) return [];
    const role=item.by==='user'?'user':'assistant';
    const key=role==='assistant'?subjectKey(drawingSubject(text,true)):'';
    const closed=store.promises.items.filter(p=>(p.done || p.cancelledAt || p.expiredAt) &&
      (p.by==='user')===(role==='user') && (p.text===text || (key && subjectKey(drawingSubject(p.text,true))===key)));
    const stop=key && stops.findLast(s=>s?.key===key && !s.until);
    const quote=typeof item.quote==='string'?item.quote.trim():'';
    const matches=quote.length>=4 && quote.length<=100 ? rows.filter(m=>m.role===role && !m.localOnly &&
      typeof m.content==='string' && !m.fileOrigin && !m.image && !Number.isInteger(m.textLength) && !m.content.includes('附件《') &&
      m.content.includes(quote) && Date.parse(m.time)<=+now) : [];
    const source=matches.length===1?matches[0]:null;
    if(!source || uncertain(source.content,quote,role==='assistant' && /画/.test(text)) ||
       /^(?:[。！!，,；;\s]*(?:不过|但是|但|我|后来|现在|又|已经|决定|还是)*)?(?:算了|反悔|不做了|改主意了)/u.test(source.content.slice(source.content.indexOf(quote)+quote.length)) ||
       !/答应|约好|说好|我会|我一定|保证|承诺/.test(quote) ||
       !(key?subjectKey(quote).includes(key):quote.includes(text))) return [];
    if(stop || closed.length) {
      const cutoff=Math.max(Number(stop?.before)||0,...closed.map(p=>Date.parse(p.cancelledAt || p.expiredAt || p.finishedAt || p.saidAt)||0));
      if(Date.parse(source.time)<=cutoff || !store.emotion.totalMessages) return [];
    }
    return [{text,by:item.by,dueAt:item.dueAt,sourceTime:source.time,
      sourceKey:JSON.stringify([source.archiveId || source.time,key?'画'+key:text])}];
  });
}

const paused=store=>store.locked || store.settings.routes?.memory?.length===0;

async function reflect(store, brain, log = console.log) {
  const settings=store.settings;
  const canContinue = () => settings===store.settings && !paused(store);
  if (!canContinue()) return null;
  // 1) 让孩子自己写反思 JSON
  const nowForPrompt = new Date();
  const extras=reflectionExtras(store);
  const fitBackground = budget => buildReflectPrompt(store, nowForPrompt, budget,extras);
  const basicFit = budget => buildReflectPrompt(store, nowForPrompt, budget,[]);
  const continuity=require("./continuity");
  const evidence=continuity.evidenceRows(store,30,nowForPrompt);
  const rows=backgroundRows(store.history.messages,30,nowForPrompt);
  const lastInteraction=store.emotion.lastInteraction;
  const lastUser=store.history.messages.findLast(m=>m.role==='user');
  const reviewed=store.emotion.reflectedCount;
  const facts=store.memory.facts;
  const persona=store.persona;
  const name=persona.name;
  const previousMoodAt=store.emotion.moodAt;
  const {speechStyle,selfNote}=store.persona;
  let withFeelings=extras.includes('mood');
  const prompt = fitBackground();
  const messageCount = store.emotion.totalMessages;
  const messages = [{ role: 'user', content: prompt }];
  let truncated = false;
  // 只预留增强字段的估算增量，预算不足时仍可整理基础记忆。
  const optional=extras.length ? {
    extra:{key:extras[0],usedKeys:extras,tokens:160*extras.length},
    basic:{messages:[{role:'user',content:basicFit()}],options:{fitBackground:basicFit,onFitted:()=>{withFeelings=false;}}}
  } : {};
  const { reply } = await brain.chat(messages, null, {
    task:'memory',...optional,
    canContinue, fitBackground, reportRequest: info => { if (info.outputLimit) truncated = true; }
  });
  if (truncated) { log('[反思] 输出被截断，本轮跳过'); return null; }
  if (!canContinue()) return null;
  if(messageCount!==store.emotion.totalMessages || lastInteraction!==store.emotion.lastInteraction ||
     lastUser!==store.history.messages.findLast(m=>m.role==='user') || reviewed!==store.emotion.reflectedCount ||
     facts!==store.memory.facts || persona!==store.persona || name!==store.persona.name) {
    log('[反思] 对话或档案已更新，旧结果作废，保留反思进度');
    return null;
  }
  const r = decision(reply);
  // 旧版允许 {} 表示没有新观察，关系分字段只用于识别旧格式，不参与打分。
  if (!r || typeof r !== 'object' || Array.isArray(r) || r.error || r.ok===false ||
      /^(error|fail|failed)$/i.test(r.status) || !(Object.keys(r).length===0 || Number.isFinite(r.intimacyDelta) ||
        ['newMemories','eventsAdded','profileNotes','pendingPromises','traitsAdded','traitsFaded'].some(k=>Array.isArray(r[k])) ||
        ['mood','speechStyle','selfNote'].some(k=>typeof r[k]==='string'))) {
    log('[反思] 模型没给可用的 JSON，本轮跳过');
    return null;
  }

  store._withRollback(['persona','memory','profile','promises','emotion'], () => {
    // 2) 新观察先留待验证，不按先后顺序淘汰旧特质。
    const inner=require('./inner-life');
    if(messageCount>store.emotion.reflectedCount && inner.hasFreshDialogue(store,nowForPrompt)) {
      require('./growth').reviseTraits(store,r,nowForPrompt,messageCount);
      if(speechStyle===store.persona.speechStyle && selfNote===store.persona.selfNote)
        inner.reviewVoice(store,r,nowForPrompt,messageCount);
    }

    // 3) 抽取记忆。一次反思可能有 10 条：每条都全量重写 memory.json 是白写 9 次，
    // 所以批量期间只改内存，循环结束后统一保存一次。
    let factsChanged = false;
    if (Array.isArray(r.newMemories)) {
      for (const mem of r.newMemories) {
        if (!mem || typeof mem !== 'object') continue;
        const c = typeof mem.content === 'string' ? mem.content.trim().slice(0, 200) : ''; // 只收文字，最长 200 字
        if (!c) continue;
        const how = store.addFact(c, Math.max(1, Math.min(5, Number(mem.importance) || 2)), { deferSave:true,source:'reflected',evidence:continuity.evidence(evidence,mem.quote) });
        if (how === 'added' || how === 'updated') factsChanged = true;
      }
    }
    if (factsChanged) store.saveMemory();

    // 3.5) 关于他的档案、关键时刻、答应过的事
    if (Array.isArray(r.profileNotes)) store.addProfileNotes(r.profileNotes);
    if (Array.isArray(r.eventsAdded)) store.addTimelineEvents(r.eventsAdded);
    // fixPast：模型算错日期（到期日早于说出口）时纠正到 24 小时后，别让它一进来就"到期"
    if (Array.isArray(r.pendingPromises))
      store.addPromises(reflectedPromises(store,r.pendingPromises,rows,nowForPrompt), new Date(), { fixPast: true });

    // 4) 旧模型返回的关系分不再采用。迟到或重复的反思不能刷新当前心情。
    if(messageCount===store.emotion.totalMessages && messageCount>store.emotion.reflectedCount && previousMoodAt===store.emotion.moodAt)
      inner.observe(store,r.mood,nowForPrompt,withFeelings && inner.detail(r,evidence,nowForPrompt));
    store.savePersona();
    store.emotion.lastReviewAt=nowForPrompt.toISOString();
    store.emotion.reflectedCount=messageCount;
    store.addEvent('reflect', String(r.reason || '一次自我反思').slice(0, 100));
  });

  // 5) 原始历史过长时，把更早的压缩成摘要沉淀
  if (store.history.messages.length > RAW_TRIGGER) {
    const old = store.history.messages.slice(0, store.history.messages.length - RAW_KEEP);
    // 只压缩连续前缀。跳过中间某行会让摘要与实际移出历史的记录错位。
    const future=old.findIndex(m=>Date.parse(m.time)>+nowForPrompt);
    if (future===0) return r;
    if (future>0) old.length=future;
    const room = backgroundPromptBudget(store) - estimateTokens(buildSummaryPrompt(store, [])) - 20;
    const batch = fitBackgroundHistory(backgroundRows(old), room);
    const oldSet = new Set(old.slice(0, batch.length));
    try {
      if (!batch.length) throw new Error('服务商上下文不足以整理早期聊天');
      const sPrompt = buildSummaryPrompt(store, batch);
      const summary = await completeSummary(brain, sPrompt, canContinue);
      if (!canContinue()) return null;
      if (store.chatWrites) await store.chatWrites;
      if (!canContinue()) return null;
      const remainingOld = store.history.messages.filter(m => oldSet.has(m));
      if (!remainingOld.length || !summary.trim()) return r;
      store._archive(remainingOld);
      store._withRollback(['memory','history'], () => {
        store.memory.summary = (store.memory.summary ? store.memory.summary + '\n\n' : '') + summary.slice(0, 500);
        store.saveMemory();
        store.history.messages = store.history.messages.filter(m => !oldSet.has(m));
        store.saveHistory();
      });
      log('[反思] 早期对话已沉淀为轮廓摘要');
    } catch (e) {
      log('[反思] 摘要失败（不影响本轮）：' + e.message);
    }
  }

  // 6) 摘要总长设上限：超过 SUMMARY_TRIGGER 再压缩一轮，防止提示词预算无限膨胀
  if (canContinue() && store.memory.summary.length > SUMMARY_TRIGGER) {
    try {
      const compressed = await completeSummary(brain,
        '把下面这段回忆压缩成 400 字以内的"日子轮廓"，保留关键事件、对方告诉过你的重要事实、关系变化节点，用第一人称回忆口吻：\n\n' + store.memory.summary, canContinue);
      if (!canContinue()) return null;
      if (!compressed.trim()) return r;
      store._withRollback(['memory'], () => {
        store.memory.summary = compressed.slice(0, SUMMARY_KEEP);
        store.saveMemory();
      });
      log('[反思] 摘要已二次压缩到 ' + store.memory.summary.length + ' 字');
    } catch (e) {
      log('[反思] 摘要压缩失败：' + e.message);
    }
  }

  log('[反思] 完成，特质 '+store.persona.traits.length+' 个');
  return r;
}

// 失败只影响下一次尝试的时间，反思成功落盘才推进进度。
function createReflectLoop(store,brain,log=console.log) {
  let busy=false, retryAt=0, failures=0;
  return async function maybeReflect() {
    if(busy || paused(store) ||
       Date.now()<retryAt || !store.needsReflect()) return;
    const settings=store.settings;
    busy=true;
    try {
      const result=await reflect(store,brain,log);
      if(paused(store) || settings!==store.settings) return;
      require('./activity-status').record(store,'反思',result?'已整理':'结果未采用，至少 5 分钟后再试');
      failures=0;
      retryAt=result?0:Date.now()+5*60000;
    } catch(e) {
      if(paused(store) || settings!==store.settings) return;
      retryAt=Date.now()+Math.min(60,5*2**Math.min(failures++,4))*60000;
      require('./activity-status').record(store,'反思','失败，最早 '+require('./util').localMinute(new Date(retryAt))+' 再试');
      log('[反思] 本轮进度保留，稍后重试：'+e.message);
    } finally {
      busy=false;
    }
  };
}
module.exports = { reflect,createReflectLoop };
