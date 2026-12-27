// reflect.js - 反思循环：孩子定期回顾对话，自己书写自我认知、抽取记忆、调整情感

const {backgroundRows} = require('./file-context');
const { Brain } = require('./brain');
const { buildReflectPrompt, buildSummaryPrompt, backgroundPromptBudget, fitBackgroundHistory } = require('./prompt');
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

async function reflect(store, brain, log = console.log) {
  const canContinue = () => !store.locked;
  if (!canContinue()) return null;
  // 1) 让孩子自己写反思 JSON
  const nowForPrompt = new Date();
  const fitBackground = budget => buildReflectPrompt(store, nowForPrompt, budget);
  const prompt = fitBackground();
  const messageCount = store.emotion.totalMessages;
  const messages = [{ role: 'user', content: prompt }];
  let truncated = false;
  const { reply } = await brain.chat(messages, null, {
    task:'memory',
    canContinue, fitBackground, reportRequest: info => { if (info.outputLimit) truncated = true; }
  });
  if (truncated) { log('[反思] 输出被截断，本轮跳过'); return null; }
  if (!canContinue()) return null;
  // 模型偶尔会完全不给 JSON（实测"今天没什么特别的。"会让 extractJSON 直接抛错）。
  // 这里兜住：本轮跳过，不累计失败次数——否则两次跑偏就把整个反思关掉。
  let r = null;
  try {
    r = Brain.extractJSON(reply);
  } catch (e) {
    log('[反思] 模型没按格式回 JSON，本轮跳过：' + e.message.slice(0, 60));
    return null;
  }
  if (!r || typeof r !== 'object' || Array.isArray(r)) {
    log('[反思] 模型没给可用的 JSON，本轮跳过');
    return null;
  }

  store._withRollback(['persona','memory','profile','promises','emotion'], () => {
    // 2) 应用性格更新（增量合并，不覆盖历史）
    if (Array.isArray(r.traitsAdded)) {
      for (const t of r.traitsAdded) {
        const s = typeof t === 'string' ? t.trim().slice(0, 30) : ''; // 只收文字，最长 30 字
        if (s && !store.persona.traits.includes(s)) store.persona.traits.push(s);
      }
      store.persona.traits = store.persona.traits.slice(-8); // 特质收敛，防止无限膨胀
    }
    if (typeof r.speechStyle === 'string' && r.speechStyle.trim()) store.persona.speechStyle = r.speechStyle.trim().slice(0, 200);
    if (typeof r.selfNote === 'string' && r.selfNote.trim()) store.persona.selfNote = r.selfNote.trim().slice(0, 300);

    // 3) 抽取记忆。一次反思可能有 10 条：每条都全量重写 memory.json 是白写 9 次，
    // 所以批量期间只改内存，循环结束后统一保存一次。
    let factsChanged = false;
    if (Array.isArray(r.newMemories)) {
      for (const mem of r.newMemories) {
        if (!mem || typeof mem !== 'object') continue;
        const c = typeof mem.content === 'string' ? mem.content.trim().slice(0, 200) : ''; // 只收文字，最长 200 字
        if (!c) continue;
        const how = store.addFact(c, Math.max(1, Math.min(5, Number(mem.importance) || 2)), { deferSave:true,source:'reflected' });
        if (how === 'added' || how === 'updated') factsChanged = true;
      }
    }
    if (factsChanged) store.saveMemory();

    // 3.5) 关于他的档案、关键时刻、答应过的事
    if (Array.isArray(r.profileNotes)) store.addProfileNotes(r.profileNotes);
    if (Array.isArray(r.eventsAdded)) store.addTimelineEvents(r.eventsAdded);
    // fixPast：模型算错日期（到期日早于说出口）时纠正到 24 小时后，别让它一进来就"到期"
    if (Array.isArray(r.pendingPromises)) store.addPromises(r.pendingPromises, new Date(), { fixPast: true });

    // 4) 情感更新（钳制在合法区间）
    if (Number.isFinite(Number(r.intimacyDelta))) {
      const before = store.emotion.intimacy;
      const delta = Math.max(-5, Math.min(5, Number(r.intimacyDelta)));
      store.emotion.intimacy = Math.max(0, Math.min(100, before + delta));
    }
    if (typeof r.mood === 'string' && r.mood.trim()) store.emotion.mood = r.mood.trim().slice(0, 10);
    store.savePersona();
    store.addEvent('reflect', String(r.reason || '一次自我反思').slice(0, 100));
    store.markReflected(messageCount);
  });

  // 5) 原始历史过长时，把更早的压缩成摘要沉淀
  if (store.history.messages.length > RAW_TRIGGER) {
    const old = store.history.messages.slice(0, store.history.messages.length - RAW_KEEP);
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

  log(`[反思] 完成：亲密度 ${store.emotion.intimacy}，特质 ${store.persona.traits.length} 个，原因：${r.reason || '无'}`);
  return r;
}

module.exports = { reflect };
