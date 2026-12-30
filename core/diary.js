// diary.js - 日记：孩子每天写一篇，存成 JSON + 人能直接读的 Markdown
// 触发规则：到点（默认 22 点后）写当天第一篇；白天聊得够多（默认 70 句）就先写；
//          夜里已经有日记但后来又聊了 10 句以上，补记一次。
const fs = require('fs');
const path = require('path');
const { decision } = require('./model-decision');
const { buildDiaryPrompt } = require('./prompt');
const { localDateKey, validCalendarDay } = require('./util');
const { archiveActivityDays } = require('./historyview');

const DEFAULT_DIARY_CFG = { enabled: true, hour: 22, minMessages: 70 };
const MISSING_NOTE = '（这一天没有留下日记。）';

// 仅本机的消息仍记入互动总数，不用于触发自动日记。
function todayUserMessages(store, now = new Date()) {
  const daily = store.history.dailyUsers;
  if (daily && daily.date === localDateKey(now) && Number.isSafeInteger(daily.count) && daily.count >= 0) {
    const hidden=Number.isSafeInteger(daily.localOnly)?daily.localOnly:
      store.history.messages.filter(m=>m?.role==='user' && m.localOnly && localDateKey(new Date(m.time))===daily.date).length;
    // 计数包含已归档的聊天。只扣除能确认仍在未来的可见消息。
    const future=store.history.messages.filter(m=>m?.role==='user' && !m.localOnly &&
      Date.parse(m.time)>+now && localDateKey(new Date(m.time))===daily.date).length;
    return Math.max(0,daily.count-Math.max(0,hidden)-future);
  }
  const day = localDateKey(now);
  return store.history.messages.filter(m => m && m.role === 'user' && !m.localOnly && Date.parse(m.time)<=+now && localDateKey(new Date(m.time)) === day).length;
}

// 现在该不该写日记：{ write: 'first' | 'update' | null, reason }
function diaryPlan(store, now = new Date()) {
  const cfg = Object.assign({}, DEFAULT_DIARY_CFG, store.settings.diary || {});
  if (!cfg.enabled) return { write: null, reason: '日记功能已关闭' };
  const key = localDateKey(now);
  const count = todayUserMessages(store, now);
  const rest=store.emotion?.life?.diaryRest;
  if(rest?.date===key && count-rest.count<10) return {write:null,reason:'今天想留白'};
  if (count === 0) return { write: null, reason: '今天还没聊天' };
  const lateEnough = now.getHours() >= Number(cfg.hour);
  const entry = store.getDiary(key);
  if (!entry) {
    if (lateEnough) return { write: 'first', reason: '到点写今天的日记' };
    if (count >= Number(cfg.minMessages)) return { write: 'first', reason: '今天聊得够多，先记下来' };
    return { write: null, reason: '还没到点，也还没聊够' };
  }
  if (Date.parse(entry.time)>+now) return {write:null,reason:'已有稍后写下的日记，暂不补记'};
  const newSince = count - (entry.messageCount || 0);
  if (lateEnough && newSince >= 10) return { write: 'update', reason: `补记后来的 ${newSince} 句` };
  return { write: null, reason: '今天已经写过了' };
}

// 人也能直接读的那份：data\日记\2026-12-04.md
// 同一天可能有多篇（手动"再写一篇"会追加）：整份文件按当天全部篇目重写，不做"在末尾追加"——
// 否则定时补记把当天那篇替换掉之后，md 里会留着一段过时的旧内容。
function renderedDay(store,date) {
  const entries=(store.diary.entries || []).filter(e=>e?.date===date);
  const voices=(store.monologue?.items || []).filter(e=>e?.date===date);
  return entries.length ? diaryMarkdown(entries,voices) : '';
}

function writeMarkdown(store, entry, previous='', log=console.log) {
  if (store.locked) return;
  const dir = path.join(store.dir, '日记');
  fs.mkdirSync(dir, { recursive: true });
  const file=path.join(dir,entry.date+'.md'), text=renderedDay(store,entry.date) || diaryMarkdown([entry]);
  // 手工编辑不在 JSON 中。覆盖前与本次更新前的版本比较，留底失败时保留原文件。
  let current;
  try { current=fs.readFileSync(file,'utf8'); }
  catch(err) { if(err.code!=='ENOENT') throw err; }
  if(current===text) return;
  if(current!==undefined && current!==previous) {
    const name=entry.date+'-手动编辑-'+require('node:crypto').randomUUID()+'.md';
    fs.copyFileSync(file,path.join(dir,name),fs.constants.COPYFILE_EXCL);
    log('[日记] 检测到外部修改，已另存为 '+name);
  }
  fs.writeFileSync(file,text,'utf8');
}

function diaryMarkdown(entries, legacyVoices = []) {
  const list = entries.slice().sort((a,b) => String(a.time || '').localeCompare(String(b.time || '')));
  const blocks = list.map((e, index) => {
    // 老数据/手改过的文件可能没有 time：直接 new Date(undefined).toLocaleString() 会写 "Invalid Date"
    const t = new Date(e.time);
    const when = Number.isFinite(t.getTime()) ? t.toLocaleString('zh-CN') : '（时间不明）';
    let voice = e.innerVoice;
    if (voice === undefined) {
      // 旧独白没有关联篇目。同一天只有一条能落进这篇的时间范围时才配对。
      const next = list[index + 1];
      const until = next ? Date.parse(next.time) : Infinity;
      const candidates = legacyVoices.filter(note => {
        const recorded = Date.parse(note.time);
        return recorded >= t.getTime() && recorded < until;
      });
      if (candidates.length === 1) voice = candidates[0].text;
    }
    return [
      `# ${e.date}　${e.title || '无题'}`,
      '',
      String(e.content || ''),
      '',
      e.mood ? `心情：${e.mood}` : '',
      voice ? `心里话：${voice}` : '',
      `_写于 ${when}，那天说了 ${Number(e.messageCount) || 0} 句_`,
      ''
    ].filter(l => l !== '').join('\n');
  });
  return blocks.join('\n---\n\n') + '\n';
}

// 只有缺少日记且没有已知聊天或活动的一天，才补无正文占位。
// 规则：只在已经写过至少一篇日记之后才补；最多补最近 7 天，避免关了半年一次塞满
function missingDiaryDays(store, now, archivedDays) {
  if (store.settings?.diary?.enabled === false || store.locked) return [];
  const today = localDateKey(now);
  const entries = (store.diary.entries || []).filter(e => e?.date<=today && validCalendarDay(e.date));
  if (!entries.length) return [];
  const lastDate = entries.reduce((a, e) => (String(e.date) > a ? String(e.date) : a), '');
  const cursor = new Date(lastDate + 'T00:00:00');
  if (isNaN(cursor.getTime())) return [];
  const activeDays = new Set(archivedDays);
  for (const item of [...(store.history?.messages || []), ...(store.emotion?.timeline || [])]) {
    if (item?.time) activeDays.add(localDateKey(new Date(item.time)));
  }
  const first = new Date(now);
  first.setDate(first.getDate() - 7);
  cursor.setDate(cursor.getDate() + 1);
  if (localDateKey(cursor) < localDateKey(first)) cursor.setTime(first.getTime());
  const picked = [];
  while (localDateKey(cursor) < today) {
    const day = localDateKey(cursor);
    if (!activeDays.has(day) && !store.getDiary(day)) picked.push(day);
    cursor.setDate(cursor.getDate() + 1);
  }
  return picked;
}

async function fillArchivedDiaryGaps(store, now = new Date(), log = console.log) {
  if (store.locked) return { filled:[] };
  const days = missingDiaryDays(store, now);
  if (!days.length) return {filled:[]};
  const {diary,history}=store;
  const seen = await archiveActivityDays(store, days);
  if(store.diary!==diary || store.history!==history) return {filled:[]};
  return fillMissingDays(store, now, log, seen);
}

function fillMissingDays(store, now = new Date(), log = console.log, archivedDays) {
  if (store.locked) return { filled:[] };
  const picked = missingDiaryDays(store, now, archivedDays);
  const entries = picked.map(k => ({
    date:k, time:new Date(k + 'T21:00:00').toISOString(), title:'未写日记',
    content:MISSING_NOTE, mood:'', messageCount:0, placeholder:true
  }));
  if (entries.length) store._saveDiaryEntries(entries);
  for (const entry of entries) {
    try { writeMarkdown(store, entry, '', log); } catch (e) { log('[日记] Markdown 存档失败（不影响记录）：' + e.message); }
  }
  if (picked.length) log(`[日记] 补上了 ${picked.length} 天的日记空缺：${picked.join('、')}`);
  return { filled: picked };
}

// 真的写一次（会调用模型）；opts.force = 手动触发，不看时间条件
const activeWrites = new WeakMap();
function writeDiary(store, brain, now = new Date(), log = console.log, opts = {}) {
  const date = localDateKey(now);
  const previous = activeWrites.get(store);
  if (previous?.date === date) {
    if (opts.force) return Promise.resolve({ok:false, reason:'它正在写日记，写完后可以再写一篇。'});
    return previous.task;
  }
  const task = generateDiary(store, brain, now, log, opts).finally(() => {
    if (activeWrites.get(store)?.task === task) activeWrites.delete(store);
  });
  activeWrites.set(store, { date, task });
  return task;
}

async function generateDiary(store, brain, now, log, opts) {
  const diary=store.diary;
  const canContinue = () => !store.locked && store.diary===diary;
  if (!canContinue()) return { ok: false, reason: '正在加载导入的记忆' };
  const plan = opts.force ? { write: 'first', reason: '手动写一篇' } : diaryPlan(store, now);
  if (!plan.write) return { ok: false, reason: plan.reason };

  const key = localDateKey(now);
  // 手动"再写一篇"：当天已经有日记时追加，不覆盖（定时写 / 夜里补记仍保持"当天一篇"）
  const manualAppend = !!(opts.force && store.getDiary(key));
  const messageCount = todayUserMessages(store, now);
  let truncated = false;
  const { reply } = await brain.chat([{ role: 'user', content: buildDiaryPrompt(store, now,!!opts.force) }], null, {
    task:'diary',
    canContinue, reportRequest: info => { if (info.outputLimit) truncated = true; }
  });
  if (truncated) throw new Error('日记输出未完成，原日记已保留');
  if (!canContinue()) return { ok: false, reason: '正在加载导入的记忆' };

  let raw = decision(reply);
  if (!raw) {
    // 允许纯文本，损坏的结构化输出不能作为正文覆盖原日记。
    if (/^\s*(?:```(?:json)?\s*)?(?:\{|\[\s*\{)/i.test(reply) || /"(?:skip|content)"\s*:/.test(reply)) throw new Error('日记格式不完整，原日记已保留');
    raw = {content:reply};
  }
  if(raw?.skip===true) {
    if(opts.force) return {ok:false,reason:'这次想留白'};
    store._withRollback(['emotion'],()=>{
      store.emotion.life={...store.emotion.life,diaryRest:{date:key,count:messageCount}};
      store.saveEmotion();
    });
    return {ok:false,reason:'今天想留白'};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.content !== 'string') {
    throw new Error('日记正文格式无效，原日记已保留');
  }
  const field = (key, limit) => typeof raw[key] === 'string' ? raw[key].trim().slice(0, limit) : '';
  const title = field('title',20), content = field('content',1200);
  const mood = field('mood',10), innerVoice = field('innerVoice',200);
  if (!content) throw new Error('日记内容为空');

  const entry = {
    date: key,
    time: now.toISOString(),
    title: title || (manualAppend ? '再记一篇' : plan.write === 'update' ? '补记' : '今天'),
    content,
    mood,
    messageCount,
    automatic:!opts.force,
    innerVoice
  };
  // 自动开关只控制下一次启动。已经发出的请求允许保存，手动请求仍可单独发起。
  const previous=renderedDay(store,key);
  store._withRollback(['diary','monologue'], () => {
    // 只更新明确标记为自动生成的篇目。旧版本无法区分来源，按手写保护。
    const latest=store.getDiary(key);
    if(entry.automatic && latest?.automatic===true && !(Date.parse(latest.time)>+now)) store.upsertDiaryEntry(entry);
    else store.appendDiaryEntry(entry);
    if (innerVoice) store.addMonologue(innerVoice, key);
  });
  try { writeMarkdown(store, entry, previous, log); } catch (e) { log('[日记] Markdown 存档失败（不影响记录）：' + e.message); }
  log(`[日记] 已写 ${key}：${entry.title}（${content.length} 字，${plan.reason}）`);
  return { ok: true, entry };
}

// 定时检查：每 10 分钟看一眼该不该写；启动 1 分钟后再看一次
function startDiaryLoop(store, brain, log = console.log) {
  let busy = false;
  let fails = 0;
  let attemptDate = '';

  const tick = async () => {
    const now = new Date();
    const key = localDateKey(now);
    if (busy || store.locked || store.settings.routes?.diary?.length===0) return;
    if (attemptDate !== key) { attemptDate = key; fails = 0; }
    if (fails >= 3) return;
    const available=brain.isUsable
      ? require('./provider-routing').orderFor(store.settings,'diary').some(id=>brain.isUsable(id))
      : brain.hasUsable();
    if(!available) return;
    if (!diaryPlan(store, now).write) return;

    busy = true;
    try {
      await writeDiary(store, brain, now, log);
      fails = 0;
    } catch (e) {
      if(store.locked || store.settings.routes?.diary?.length===0) return;
      fails++;
      log('[日记] 失败（下一轮再试）：' + e.message);
      if (fails >= 3) log('[日记] 今天不再重试了');
    } finally {
      busy = false;
    }
  };

  // 不用 unref：主进程常驻，unref 只会让语义变成“可以随时丢掉”。
  // （实测 Electron 里 unref 的定时器照样触发，所以这不是“不触发”的原因，只是写法该收干净）
  const timer = setInterval(tick, 10 * 60000);
  const kick = setTimeout(tick, 60000);
  log('[日记] 循环已启动：每 10 分钟检查一次，默认 22 点后写当天的日记');
  return () => { clearInterval(timer); clearTimeout(kick); };
}

module.exports = { DEFAULT_DIARY_CFG, localDateKey, todayUserMessages, diaryPlan, writeDiary, diaryMarkdown, startDiaryLoop, fillMissingDays, fillArchivedDiaryGaps };
