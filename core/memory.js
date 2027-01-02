// memory.js - 数据层：全部 JSON 记录的读写
// persona.json      : 孩子的自我认知（由反思循环自己书写）
// emotion.json      : 情感状态（亲密度、心情、年表时间线、别扭标记）
// memory.json       : 事实记忆 + 更早对话的轮廓摘要
// chat-history.json : 最近原始对话
// diary.json        : 日记（人读版另存 日记/日期.md）
// profile.json      : 关于养育者的稳定信息
// reminders.json    : 待办 / 提醒
// promises.json     : 承诺（by=child 它答应养育者 / by=user 养育者答应它）
// monologue.json    : 内心独白
// usage.json        : 用量统计（每天次数与字数，留 30 天）
// settings.json     : 用户配置（供应商、key、开关）
//
// 【容量总表】改动任何一个数字前先看这里，关系是 1000 > 80 > 60 > 40 > 30：
//  1000 = 原始历史上限（本文件 addMessage：超过就把最旧的写进 归档/*.md 再裁）
//    80 = 反思时触发压缩的历史条数线（reflect.js RAW_LIMIT）
//    60 = 压缩后保留的最近条数（reflect.js）
//    40 = 每次发给模型的对话窗口条数（本文件 buildMessages）
//    30 = 反思时回看的对话条数（prompt.js buildReflectPrompt）
//  另有：记忆 300 条（本文件 addFact）、事件 300 条（addTimelineEvents）、情感事件 100 条（addEvent）、摘要 1200 字（reflect.js）、界面气泡 300 个（renderer.js）

const fs = require('fs');
const path = require('path');
const { decrypt } = require('./secure');
const { defaultProviders, normalizeSettings, isLocalUrl } = require('./providers');
const { DEFAULT_DIARY_CFG } = require('./diary');
const { DEFAULT_PROMPT_CFG, PROMPT_LIMITS } = require('./prompt');
const { DEFAULT_FILE_CFG } = require('./fileaccess');
const { localMonth } = require('./historyview');
const { chatBytes } = require('./chat-bytes');
const { formatRecord, archiveFingerprint, archiveLinesWithinLimit } = require('./archive-text');
const { DEFAULT_BACKUP_CFG } = require('./backup');
const { DEFAULT_WEB_CFG } = require('./web');
const { DEFAULT_IMAGE_CFG, IMAGE_DIR_NAME, generatedImagePath } = require('./image');
const { localDateKey, validCalendarDay, parseDueDate, recordedDate, localMinute, clampInt, estimateTokens, estimateContentTokens } = require('./util');

const DEFAULT_SETTINGS = {
  active: 'agnes',
  resident: true,        // 托盘常驻；false = 关窗即退出
  lowMemory: false,
  sleepWhenHidden: false,
  hardwareAcceleration: true,
  proactive: true,       // 主动冒泡开关（无上限，用户已确认）
  reflectEvery: 10,      // 每多少条用户消息触发一次反思
  providers: null,       // 服务商列表，在构造函数里生成（见 defaultProviders）
  diary: DEFAULT_DIARY_CFG,        // 日记：开关 / 几点写 / 聊多少句先写
  fileAccess: DEFAULT_FILE_CFG,    // 读本机文件：开关 / 授权文件夹 / 大小与类型限制
  prompt: DEFAULT_PROMPT_CFG,      // 每次发给模型的内容上限（系统提示词字数 + 对话窗口字数）
  avatar: { enabled: true, side: 'right', size: 160, expressionMode: 'keyword' }, // 聊天窗内的形象（expressionMode：keyword=关键词 / api=模型判断）
  pet: { enabled: false, size: 160 },                  // 桌面小人（尺寸 120/160/200/280，位置拖动后记住）
  quiet: { enabled: false, from: 23, to: 8 }, // 勿扰时段（不主动找你，不弹通知）
  moodDrift: { enabled: true },    // 独处时从实际经历更新心情
  sulk: { enabled: true },         // 沿用旧字段，允许主动选题时选择独处
  voice: { enabled: false, rate: 1.05 }, // 朗读：用系统自带语音，离线，不出网
  onboarded: false,                // 第一次打开的三步引导看过没有
  warnedPlaintext: false,          // 已经提示过"钥匙将以明文保存"（只在第一次提示）
  // 用副本而不是常量对象本身：常量在模块间共享，直接放进来等于把默认值暴露给别人改
  web: Object.assign({}, DEFAULT_WEB_CFG, { allowedDomains: [] }),
  image: Object.assign({}, DEFAULT_IMAGE_CFG),   // 画图 / 看图（默认全关）
  backup: Object.assign({}, DEFAULT_BACKUP_CFG)
};

const DEFAULT_PERSONA = {
  name: null,
  traits: [],           // 演化出的性格特质
  speechStyle: '',      // 演化出的说话风格
  selfNote: '',         // 写给自己的话
  namedAt: null
};

const DEFAULT_EMOTION = {
  intimacy: 5,          // 亲密度 0-100
  mood: '平静',
  lastInteraction: null,
  totalMessages: 0,     // 用户消息总数
  reflectedCount: 0,    // 已反思的用户消息数
  timeline: []          // [{time, type, note}] 情感事件
};

// persona / emotion 也要合并默认值：只判"是对象"不够——
// 实测 {"bar":2} 当 persona 会让 buildSystemPrompt 直接抛错（traits.length），
// {"foo":1} 当 emotion 则会把 totalMessages 写成 NaN 并落盘。跟 settings 用同一套做法。
function normalizePersona(raw) {
  const d = Object.assign({}, DEFAULT_PERSONA, raw && typeof raw === 'object' ? raw : {});
  if (!Array.isArray(d.traits)) d.traits = [];
  d.traits = d.traits.map(t => String(t || '').trim()).filter(Boolean).slice(0, 12);
  if (typeof d.name === 'string' && !d.name.trim()) d.name = null;
  if (typeof d.speechStyle !== 'string') d.speechStyle = '';
  if (typeof d.selfNote !== 'string') d.selfNote = '';
  return d;
}

function normalizeEmotion(raw) {
  const d = Object.assign({}, DEFAULT_EMOTION, raw && typeof raw === 'object' ? raw : {});
  // 数字字段一律兜底：undefined + 1 = NaN，而 NaN 会被原样写回文件
  d.intimacy = Number.isFinite(Number(d.intimacy)) ? Math.max(0, Math.min(100, Math.round(Number(d.intimacy)))) : DEFAULT_EMOTION.intimacy;
  d.totalMessages = Number.isFinite(Number(d.totalMessages)) ? Math.max(0, Math.round(Number(d.totalMessages))) : 0;
  d.reflectedCount = Number.isFinite(Number(d.reflectedCount)) ? Math.max(0, Math.round(Number(d.reflectedCount))) : 0;
  d.reflectedCount = Math.min(d.totalMessages, d.reflectedCount);
  if (typeof d.mood !== 'string' || !d.mood.trim()) d.mood = DEFAULT_EMOTION.mood;
  if (!Object.hasOwn(d,'moodAt')) {
    const old=d.life?.mood;
    d.moodAt=(old?.feeling===d.mood && old.time) || d.lastInteraction || null;
  }
  if (Array.isArray(d.recentProactive)) {
    d.recentProactive = d.recentProactive.map(e => String(e?.cue).startsWith('file:')
      ? {...e,message:'（已分享文件）'} : e);
  }
  if (!Array.isArray(d.timeline)) d.timeline = [];
  if (d.life?.room && typeof d.life.room.text !== 'string') delete d.life.room;
  d.timeline = d.timeline.slice(); // 同上：别让多处共享 DEFAULT_EMOTION.timeline
  return d;
}

// 旧存档可能缺少摘要和事件，载入时补齐，避免反思读到无效内容。
function normalizeMemory(raw) {
  const d = Object.assign({}, DEFAULT_MEMORY, raw && typeof raw === 'object' ? raw : {});
  if (!Array.isArray(d.facts)) {
    console.log('[数据] memory.json 里的 facts 不是数组，已按空记忆处理');
    d.facts = [];
  }
  if (!Array.isArray(d.events)) d.events = [];
  // 必须复制：Object.assign 只是浅拷贝，缺字段时会直接指向 DEFAULT_MEMORY 里的那个数组，
  // 一处 push 就污染了模块级默认值，之后新建的 store 会莫名多出别人的记忆（测试就是这样抓到的）
  d.facts = d.facts.filter(validFact);
  d.events = d.events.filter(e => e && typeof e.date === 'string' && typeof e.text === 'string');
  if (typeof d.summary !== 'string') d.summary = '';
  return d;
}

function validFact(fact) {
  return fact && typeof fact.content === 'string' && !!fact.content.trim();
}

const PROMISE_GRACE_MS = 48 * 3600 * 1000; // 承诺到期后的宽限
const { randomUUID } = require('crypto');
const {chatRow} = require('./file-context');

const DEFAULT_MEMORY = {
  facts: [],            // [{content, importance, time}]
  summary: '',          // 更早对话的轮廓
  events: []            // [{date:'YYYY-MM-DD', text}] 关键时刻年表（用于纪念日）
};

const { normalizeUsageDay, usageCount, withoutAttachment } = require('./util');

class MemoryStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.unprotectedFiles = new Set();
    fs.mkdirSync(dataDir, { recursive: true });
    require('./pack').recoverImport(dataDir);
    this.persona = normalizePersona(this._load('persona.json', DEFAULT_PERSONA));
    this.emotion = normalizeEmotion(this._load('emotion.json', DEFAULT_EMOTION));
    const rawMemory = this._load('memory.json', DEFAULT_MEMORY);
    this.memory = normalizeMemory(rawMemory);
    if (['facts','events'].some(k => rawMemory[k] !== undefined &&
        (!Array.isArray(rawMemory[k]) || rawMemory[k].length !== this.memory[k].length))) {
      const file = path.join(dataDir,'memory.json');
      try { fs.copyFileSync(file, file + '.broken-' + randomUUID(), fs.constants.COPYFILE_EXCL); }
      catch (err) {
        this.memorySaveBlocked = true;
        console.log('[记忆] 部分条目无效，原件暂未留底：' + err.message);
      }
      if (!this.memorySaveBlocked) {
        try { this.saveMemory(); }
        catch (err) { console.log('[记忆] 修复结果暂未保存：' + err.message); }
      }
    }
    this.history = this._loadHistory();
    this._restoreChatInteraction();
    this.diary = this._load('diary.json', { entries: [] });
    this._cleanList('diary.json', this.diary, 'entries', ['date','content']);
    this.profile = this._load('profile.json', { notes: [], updatedAt: null }); // 关于养育者的稳定信息
    this._cleanList('profile.json', this.profile, 'notes', null);
    this.reminders = this._load('reminders.json', { items: [] });
    this._cleanList('reminders.json', this.reminders, 'items', ['id','text','dueAt']);
    this.monologue = this._load('monologue.json', { items: [] }); // 内心的独白
    this._cleanList('monologue.json', this.monologue, 'items', ['text']);
    this.promises = this._load('promises.json', { items: [] });   // 它答应过的事
    this._cleanList('promises.json', this.promises, 'items', ['text','dueAt']);
    this.usage = this._load('usage.json', { days: {} });           // 用量：每天几次请求、多少字
    if (!this.usage.days || typeof this.usage.days !== 'object' || Array.isArray(this.usage.days)) this.usage.days = {};
    for (const day of Object.keys(this.usage.days)) this.usage.days[day] = normalizeUsageDay(this.usage.days[day]);
    const loaded = this._load('settings.json', {});
    const legacyProviders = !!loaded.providers && !Array.isArray(loaded.providers); // 旧版把服务商写成对象
    this.settings = normalizeSettings(Object.assign({}, DEFAULT_SETTINGS, loaded));
    // 嵌套配置逐项合并默认值（老配置文件里没有这两块）
    this.settings.diary = Object.assign({}, DEFAULT_DIARY_CFG, this.settings.diary || {});
    this.settings.fileAccess = Object.assign({}, DEFAULT_FILE_CFG, this.settings.fileAccess || {});
    this.settings.fileAccess.allowedDirs = Array.isArray(this.settings.fileAccess.allowedDirs)
      ? this.settings.fileAccess.allowedDirs.filter(d => typeof d === 'string' && d.trim()) : [];
    this.settings.fileAccess.allowedExt = Array.isArray(this.settings.fileAccess.allowedExt)
      ? this.settings.fileAccess.allowedExt : DEFAULT_FILE_CFG.allowedExt;
    this.settings.backup = Object.assign({}, DEFAULT_BACKUP_CFG, this.settings.backup || {});
    this.settings.quiet = Object.assign({ enabled: false, from: 23, to: 8 }, this.settings.quiet || {});
    this.settings.moodDrift = Object.assign({ enabled: true }, this.settings.moodDrift || {});
    this.settings.sulk = Object.assign({ enabled: true }, this.settings.sulk || {});
    this.settings.voice = Object.assign({ enabled: false, rate: 1.05 }, this.settings.voice || {});
    this.settings.onboarded = this.settings.onboarded === true;
    this.settings.image = Object.assign({}, DEFAULT_IMAGE_CFG, this.settings.image || {});
    this.settings.audio = require('./system-sound').audioConfig(this.settings.audio);
    this.settings.prompt = Object.assign({}, DEFAULT_PROMPT_CFG, this.settings.prompt || {});
    this.settings.avatar = Object.assign({ enabled: true, side: 'right', size: 160, expressionMode: 'keyword' }, this.settings.avatar || {});
    this.settings.pet = Object.assign({ enabled: false, size: 160 }, this.settings.pet || {});
    // 上网：老配置没有这一块，补默认值（默认全关）；域名列表清洗成小写字符串
    this.settings.web = Object.assign({}, DEFAULT_WEB_CFG, this.settings.web || {});
    this.settings.web.allowedDomains = Array.isArray(this.settings.web.allowedDomains)
      ? this.settings.web.allowedDomains.map(d => String(d || '').toLowerCase().trim()).filter(Boolean) : [];
    if (legacyProviders) this.saveSettings(); // 旧格式整理成列表后立刻存回，下次不用再搬
  }

  _load(file, def, valid = () => true) {
    const p = path.join(this.dir, file);
    let raw;
    try {
      raw = fs.readFileSync(p, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`读不了 ${p}（可能被别的程序占用）：${e.message}`);
      return JSON.parse(JSON.stringify(def)); // 文件不存在 = 第一次运行，正常
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !valid(parsed)) throw new Error('内容形状不对');
      return parsed;
    } catch (e) {
      // 文件在、但内容坏了：先改名留底，绝不用空白盖掉它
      const backup = p + '.broken-' + Date.now();
      try {
        fs.renameSync(p, backup);
        console.log(`[数据] ${file} 内容损坏，已留底为 ${backup}`);
      } catch (e2) {
        this.unprotectedFiles.add(file);
        if (file === 'chat-history.json') {
          this.historySaveBlocked = true;
        }
        if (file === 'workshop.json') this.workshopSaveBlocked = true;
        console.log(`[数据] ${file} 内容损坏，改名留底失败：${e2.message}`);
      }
      return JSON.parse(JSON.stringify(def));
    }
  }

  _cleanList(file, data, key, fields) {
    const list = data[key];
    const clean = Array.isArray(list) ? list.filter(entry => fields
      ? entry && fields.every(field => typeof entry[field] === 'string')
      : typeof entry === 'string') : [];
    if (Array.isArray(list) && list.length === clean.length) return;
    data[key] = clean;
    if (list !== undefined) {
      this.unprotectedFiles.add(file);
      try {
        this._preserveOriginal(file);
        this._save(file, data);
      } catch (err) { console.log('[数据] ' + err.message); }
      console.log('[数据] 已跳过 ' + file + ' 中的异常记录');
    }
  }

  _preserveOriginal(file) {
    if (!this.unprotectedFiles.has(file)) return;
    const target = path.join(this.dir, file);
    try {
      fs.copyFileSync(target, target + '.broken-' + randomUUID(), fs.constants.COPYFILE_EXCL);
      this.unprotectedFiles.delete(file);
    } catch (err) {
      throw new Error(file + ' 原件无法留底，暂停写入：' + err.message);
    }
  }

  _loadHistory() {
    const file = 'chat-history.json';
    const history = this._load(file, { messages: [] }, data => Array.isArray(data.messages));
    const messages = history.messages.filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string');
    if (messages.length === history.messages.length) return history;
    const recovered = { ...history, messages };
    delete recovered.dailyUsers;
    const original = path.join(this.dir, file);
    const backup = original + '.broken-' + Date.now() + '-' + randomUUID();
    try {
      fs.copyFileSync(original, backup, fs.constants.COPYFILE_EXCL);
    } catch (err) {
      this.historySaveBlocked = true;
      console.log('[历史] 有损坏的记录且无法保留原件：' + err.message);
      return recovered;
    }
    console.log('[历史] 已保留原文件，跳过 ' + (history.messages.length - messages.length) + ' 条损坏记录');
    try { this._save(file, recovered, true); }
    catch (err) { console.log('[历史] 暂未写入修复后的记录：' + err.message); }
    return recovered;
  }

  _save(file, obj, compact) {
    // 导入从备份开始暂停写盘，失败并回滚后解锁，成功则等重启，防止旧内存覆盖新数据。
    if (this.locked) return;
    this._preserveOriginal(file);
    // compact：聊天记录这种“条数多、没人手看”的文件用紧凑格式（实测 1000 条约省 17% 体积）
    const text = compact ? JSON.stringify(obj) : JSON.stringify(obj, null, 2);
    const target = path.join(this.dir, file);
    // 先写临时文件再改名：断电/崩溃只可能丢这一次写入，不会留下半截 JSON
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, target);
    this._writtenFiles?.add(file);
  }

  // 同步批次只回滚已写入的文件。数组内的条目按替换方式更新。
  _withRollback(keys, update) {
    if (this.locked || this._writtenFiles) throw new Error('数据正忙，请稍后再试');
    const snapshots = new Map();
    for (const key of keys) {
      const snapshot = { ...this[key] };
      for (const field of Object.keys(snapshot)) {
        if (Array.isArray(snapshot[field])) snapshot[field] = snapshot[field].slice();
      }
      snapshots.set(key, snapshot);
    }
    const written = this._writtenFiles = new Set();
    try { return update(); }
    catch (err) {
      for (const [key, snapshot] of snapshots) {
        this[key] = snapshot;
        const file = key === 'history' ? 'chat-history.json' : key + '.json';
        if (!written.has(file)) continue;
        try { this._save(file, snapshot, key === 'history'); }
        catch (failure) { console.log('[数据] 恢复 ' + file + ' 失败：' + failure.message); }
      }
      err.saveFailed = true;
      throw err;
    } finally { this._writtenFiles = null; }
  }

  savePersona() { this._save('persona.json', this.persona); }
  saveEmotion() {
    this._save('emotion.json', this.emotion);
    this.chatEmotionPending = false;
  }
  saveMemory() {
    if (this.memorySaveBlocked) throw new Error('原记忆文件暂未能保全，已暂停保存记忆');
    this._save('memory.json', this.memory);
  }
  _requireWritableHistory() {
    if (this.historySaveBlocked) {
      throw new Error('聊天记录损坏且无法保留原件，已暂停保存。请检查文件是否被占用：' + path.join(this.dir, 'chat-history.json'));
    }
  }
  // 同步调用方仍在返回前落盘。聊天调用方异步写临时文件，只在提交时做一次原子改名。
  saveHistory() {
    this._requireWritableHistory();
    this._save('chat-history.json', this.history, true);
    this.historyCommitted = this.historyTicket = (this.historyTicket || 0) + 1;
  }

  async _saveChatHistory() {
    this._requireWritableHistory();
    if (this.locked) throw new Error('正在导入记忆，聊天暂停保存');
    const ticket = this.historyTicket = (this.historyTicket || 0) + 1;
    const target = path.join(this.dir, 'chat-history.json');
    const tmp = target + '.' + randomUUID() + '.tmp';
    try {
      await fs.promises.writeFile(tmp, chatBytes(this), 'utf8');
      if (this.locked) throw new Error('正在导入记忆，聊天暂停保存');
      if (ticket <= (this.historyCommitted || 0)) return;
      fs.renameSync(tmp, target);
      this.historyCommitted = ticket;
    } catch (err) {
      if (ticket > (this.historyCommitted || 0)) throw err;
    } finally {
      try { await fs.promises.unlink(tmp); } catch (err) { if (err.code !== 'ENOENT') console.log('[历史] 临时文件清理失败：' + err.message); }
    }
  }
  saveSettings() { this._save('settings.json', this.settings); }
  saveDiary() { this._save('diary.json', this.diary); }
  saveProfile() { this._save('profile.json', this.profile); }
  saveReminders() { this._save('reminders.json', this.reminders); }
  saveMonologue() { this._save('monologue.json', this.monologue); }
  savePromises() { this._save('promises.json', this.promises); }
  saveUsage() { this._save('usage.json', this.usage); }

  // ===== 用量统计（按天记，留最近 30 天）=====
  // 只记"花了多少"，不记内容；界面用它显示"今天几次、多少字"
  addUsage(entry) {
    const e = entry || {};
    const day = localDateKey(new Date(e.at || Date.now()));
    const b = normalizeUsageDay(this.usage.days[day]);
    b.calls += 1;
    for (const field of ['prompt','completion','chars']) b[field] += usageCount(e[field]);
    if (e.unclassified) b.unclassified = usageCount(b.unclassified)+usageCount(e.unclassified);
    if (e.unknown) b.unknown = usageCount(b.unknown)+1;
    if (e.provider) b.providers[e.provider] = (Number(b.providers[e.provider]) || 0) + 1;
    this.usage.days[day] = b;
    const keys = Object.keys(this.usage.days);
    if (keys.length > 30) keys.sort();
    while (keys.length > 30) delete this.usage.days[keys.shift()];
    this.saveUsage();
  }

  // 给界面用的汇总：今天 + 最近 7 天 + 每天明细
  usageSummary(now = new Date()) {
    const todayKey = localDateKey(now);
    const keys = [];
    for (let offset = 6; offset >= 0; offset--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const key = localDateKey(day);
      if (Object.hasOwn(this.usage.days, key)) keys.push(key);
    }
    const zero = () => ({ calls: 0, prompt: 0, completion: 0, chars: 0 });
    const week = zero();
    for (const k of keys) {
      const b = this.usage.days[k] || {};
      week.calls += Number(b.calls) || 0;
      week.prompt += Number(b.prompt) || 0;
      week.completion += Number(b.completion) || 0;
      week.chars += Number(b.chars) || 0;
    }
    const t = this.usage.days[todayKey] || zero();
    return {
      today: { calls: Number(t.calls) || 0, prompt: Number(t.prompt) || 0, completion: Number(t.completion) || 0, chars: Number(t.chars) || 0, providers: t.providers || {}, unclassified:usageCount(t.unclassified), unknown:usageCount(t.unknown) },
      week,
      days: keys.map(k => Object.assign({ date: k }, this.usage.days[k]))
    };
  }

  // ===== 关于养育者的档案（反思时自动长出来）=====
  addProfileNotes(notes) {
    let changed = false;
    for (const raw of (Array.isArray(notes) ? notes : [])) {
      const n = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
      if (!n || require("./continuity").blocked(this.memory,n)) continue;
      const dup = this.profile.notes.some(x => (x.includes(n) || n.includes(x)) && !factConflict(x,n));
      if (!dup) { this.profile.notes.push(n); changed = true; }
    }
    if (changed) {
      this.profile.notes = this.profile.notes.slice(-12);
      this.profile.updatedAt = new Date().toISOString();
      this.saveProfile();
    }
    return changed;
  }

  // ===== 关键时刻年表 =====
  addTimelineEvents(events, now = new Date()) {
    const today = localDateKey(now);
    let changed = false;
    for (const raw of (Array.isArray(events) ? events : [])) {
      if (!raw || typeof raw !== 'object') continue;
      const text = String(raw.text || '').trim().slice(0, 100);
      if (!text) continue;
      if (raw.date && !validCalendarDay(raw.date)) continue;
      const d = raw.date || today;
      if (this.memory.events.some(e => e.text === text)) continue;
      this.memory.events.push({ date: d, text });
      changed = true;
    }
    if (changed) {
      this.memory.events.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      this.memory.events = this.memory.events.slice(-300);
      this.saveMemory();
    }
    return changed;
  }

  // 今天（月日）在往年的同一天发生过什么
  anniversaries(now = new Date()) {
    const mmdd = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const year = now.getFullYear();
    return this.memory.events.filter(e => String(e.date).slice(5) === mmdd && Number(String(e.date).slice(0, 4)) < year);
  }

  // ===== 提醒 =====
  addReminder(item) {
    return this._addReminders([item])[0];
  }

  // 同一句话里的多个时间一起校验容量、一次写盘，避免只存下一部分。
  _addReminders(entries) {
    const previous = this.reminders.items;
    const remove = Math.max(0, previous.length + entries.length - 200);
    let discarded = 0;
    const items = previous.filter(r => {
      if ((!r?.done && !r?.cancelledAt) || discarded >= remove) return true;
      discarded++;
      return false;
    });
    if (discarded < remove) {
      const error = new Error('待办已达上限，请先完成几条待办再添加。原有提醒仍保留。');
      error.code = 'REMINDER_LIMIT';
      throw error;
    }
    const createdAt = new Date().toISOString();
    const added = entries.map(({text,dueAt,untimed,targetDate}) => ({
      id:'r' + randomUUID(), text:String(text).slice(0,100), dueAt, createdAt, done:false,
      ...(untimed && dueAt==='' ? {untimed:true,targetDate} : {})
    }));
    this.reminders.items = [...items, ...added];
    try { this.saveReminders(); }
    catch (err) { this.reminders.items = previous; throw err; }
    return added;
  }

  _scheduleTodo(id,dueAt,others=[]) {
    const item = this.reminders.items.find(r => r.id === id);
    if (!item?.untimed || item.done || item.cancelledAt || item.dueAt || !Number.isFinite(Date.parse(dueAt))) {
      throw new Error('待办或时间无效，请重新检查待办列表。');
    }
    const previous = {...item};
    item.dueAt = dueAt;
    item.scheduledAt=new Date().toISOString();
    delete item.untimed;
    delete item.targetDate;
    // 第一个时刻沿用原待办，其余时刻和这次修改一起落盘。容量和回滚沿用批量新增逻辑。
    try {
      if (others.length) this._addReminders(others);
      else this.saveReminders();
    } catch (err) { delete item.scheduledAt; Object.assign(item,previous); throw err; }
  }

  markReminderDelivered(id, now = new Date(), expectedDue) {
    const reminder = this.reminders.items.find(r => r?.id === id);
    if (expectedDue !== undefined && reminder?.dueAt !== expectedDue) return;
    if (!reminder || reminder.done || reminder.cancelledAt || reminder.deliveredAt || !(Date.parse(reminder.dueAt) <= now.getTime())) return;
    const previous = reminder.deliveredAt;
    reminder.deliveredAt = now.toISOString();
    try { this.saveReminders(); }
    catch (err) { reminder.deliveredAt = previous; throw err; }
  }

  markReminderDone(id, expectedDue) {
    const r = this.reminders.items.find(x => x.id === id);
    if (expectedDue !== undefined && (r?.dueAt !== expectedDue || r?.cancelledAt)) {
      throw new Error('提醒时间或状态已变更，请核对最新待办。');
    }
    if (!r || r.done) return;
    const previous = r.done;
    r.done = true;
    try { this.saveReminders(); }
    catch (err) { r.done = previous; throw err; }
  }

  // "教它一件事"：用户直接说一句要它记住的话，绕开反思抽取，命中率 100%
  teachFact(text) {
    const t = String(text || '').trim().slice(0, 200);
    if (!t) return { ok: false, reason: '没有内容' };
    // addFact 会告诉我们这条到底怎么处理的：新增 / 更新了更详细的说法 / 已有等价记忆。
    // 以前靠"条数变没变 + 有没有相似句"猜，结果是"已有更短的那句"时也说"记住了"，其实没存。
    return this._withRollback(['memory','emotion'], () => {
      const result = this.addFact(t, 4, {source:'taught'});
      const total = this.memory.facts.length;
      if (result === 'duplicate') return { ok:true, added:false, total };
      this.addEvent('teach', t.slice(0,60));
      return { ok:true, added:true, total };
    });
  }

  // ===== 内心独白 =====
  addMonologue(text, dateKey) {
    const t = String(text || '').trim().slice(0, 200);
    if (!t) return;
    this.monologue.items.push({ date: dateKey, time: new Date().toISOString(), text: t });
    this.monologue.items = this.monologue.items.slice(-400);
    this.saveMonologue();
  }

  // ===== 承诺：要分清"谁答应谁" =====
  // by = 'child'：它答应养育者的事（要它去兑现）
  // by = 'user' ：养育者答应它的事（它可以期待、可以问，但不是它的义务）
  addPromises(list, now = new Date(), opts = {}) {
    const previous=this.promises.items;
    const items=previous.slice();
    let receipt;
    let changed = false;
    for (const raw of (Array.isArray(list) ? list : [])) {
      if (!raw || typeof raw !== 'object') continue;
      const text = String(raw.text || '').trim().slice(0, 100);
      if (!text) continue;
      const by = raw.by === 'user' ? 'user' : 'child';
      let due = parseDueDate(raw.dueAt);
      if (!due) continue;
      // 模型算错日期时会给一个早于"说出口"的时间（实测出现过到期日比承诺日早一天）。
      // 只在"解析模型输出"这条路上纠正（opts.fixPast），改成 24 小时后；
      // 老数据/测试里本来就是过去时间的承诺保持原样，交给 expirePromises 收尾。
      if (opts.fixPast && due.getTime() < now.getTime() - 3600 * 1000) {
        due = new Date(now.getTime() + 24 * 3600 * 1000);
      }
      const sourceKey=opts.fixPast && raw.sourceKey;
      if (items.some(p => (p.by || 'child') === by && ((sourceKey && p.sourceKey===sourceKey) ||
          (p.text===text && !p.done && !p.expiredAt && !p.cancelledAt)))) continue;
      if (items.length>=100) {
        const closed=items.findIndex(p=>p.done || p.expiredAt || p.cancelledAt);
        if (closed<0) {
          // 后台反思仍可保存其他成长记录，主动添加则向用户说明原因。
          if (opts.fixPast) break;
          throw new Error('承诺已达上限，请先处理已有约定。原有承诺仍保留。');
        }
        items.splice(closed,1);
      }
      const saidAt=opts.fixPast && Date.parse(raw.sourceTime)<=+now?raw.sourceTime:now.toISOString();
      const item={ text, by, dueAt: due.toISOString(), saidAt, done: false };
      if(sourceKey) item.sourceKey=sourceKey;
      if(opts.fixPast && raw.sourceTime && by==='child') {
        receipt ||= require('./proactive').drawingReceipt(this,require('./file-context').backgroundRows(this.history.messages));
        const finishedAt=receipt(item);
        if(finishedAt) Object.assign(item,{done:true,finishedAt});
      }
      items.push(item);
      changed = true;
    }
    if (changed) {
      this.promises.items=items;
      try { this.savePromises(); }
      catch (err) { this.promises.items=previous; throw err; }
    }
    return changed;
  }

  // 到期后最多再保留 48 小时（给它一个提到这件事的机会），过期只标记 expiredAt，不算完成
  // 不加这一步的话，一条到期承诺会永远出现在主动冒泡的提示词里
  expirePromises(now = new Date()) {
    const expired = p => !p.done && !p.cancelledAt && !p.expiredAt && Date.parse(p.dueAt) + PROMISE_GRACE_MS <= +now;
    if (!this.promises.items.some(expired)) return false;
    return this._withRollback(['promises'], () => {
      this.promises.items = this.promises.items.map(p => expired(p) ? {...p, expiredAt:now.toISOString()} : p);
      this.savePromises();
      return true;
    });
  }

  // by 不传就只算"它答应养育者"的；要查养育者答应的传 'user'
  duePromises(now = new Date(), by = 'child') {
    return this.promises.items.filter(p => {
      if (p.done || p.expiredAt || p.cancelledAt || p.pausedUntil > now.getTime()) return false;
      if ((p.by || 'child') !== by) return false;
      const due = new Date(p.dueAt).getTime();
      return Number.isFinite(due) && due <= now.getTime() && due + PROMISE_GRACE_MS > now.getTime();
    });
  }

  // ===== 对话按月归档（聊天永久保留，只是老消息挪到文件里）=====
  _archive(list) {
    const dir = path.join(this.dir, '归档');
    if (this.locked) throw new Error('正在导入记忆，暂缓归档');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.realpathSync(dir) !== path.join(fs.realpathSync(this.dir), '归档')) throw new Error('归档目录不属于数据目录');
    // 旧聊天首次归档时固定标识，跨批次或异常重试也能区分同一毫秒的重复原文。
    if (list.some(m => !m.archiveId)) {
      for (const m of list) if (!m.archiveId) m.archiveId = randomUUID();
      this.saveHistory();
    }
    const byMonth = new Map();
    for (const m of list) {
      const k = localMonth(m.time);
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(m);
    }
    for (const [k, msgs] of byMonth) {
      const target = path.join(dir, k + '.md');
      if (path.dirname(target) !== dir) throw new Error('归档文件路径无效');
      // 批次标记随正文一起落盘。磁盘已写而历史尚未裁掉时，可安全重试。
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) throw new Error('归档目标不是普通文件');
      this.archiveMarkers ||= new Map();
      const key = existing && archiveFingerprint(existing);
      const cached = this.archiveMarkers.get(k);
      const markers = key && cached?.key === key ? cached.markers : new Set(existing
        ? fs.readFileSync(target, 'utf8').match(/^<!-- ai-child:[a-f0-9]{64}:\d+ -->(?=\r?$)/gm) || [] : []);
      const occurrences = new Map();
      const additions = [];
      for (const msg of msgs) {
        const { marker, text } = formatRecord(msg, occurrences);
        if (markers.has(marker)) continue;
        if (!archiveLinesWithinLimit(text)) throw new Error(k + ' 归档单行超过 16 MB');
        additions.push({ marker, text });
      }
      if (additions.length) {
        const tmp = target + '.' + randomUUID() + '.tmp';
        try {
          // 旧归档已在上面核过标记。把新段落添到临时副本，避免拼接一份完整月份的大字符串。
          if (existing) fs.copyFileSync(target, tmp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
          let separator = '';
          if (existing?.size) {
            const last = Buffer.alloc(1), fd = fs.openSync(target,'r');
            try { fs.readSync(fd,last,0,1,existing.size-1); } finally { fs.closeSync(fd); }
            if (last[0] !== 10) separator = '\n';
          }
          fs.writeFileSync(tmp, separator + additions.map(addition => addition.text).join(''), { encoding: 'utf8', flag: existing ? 'a' : 'wx' });
          fs.renameSync(tmp, target);
          for (const addition of additions) markers.add(addition.marker);
          this.archiveMarkers.set(k, { key: archiveFingerprint(fs.statSync(target)), markers });
        } finally { fs.rmSync(tmp, { force: true }); }
      } else if (key) this.archiveMarkers.set(k, { key, markers });
    }
  }

  // ===== 日记 =====
  // 同一天可能有多篇（手动"再写一篇"会追加）。取最后一篇作为"今天这一篇"，
  // 因为 entries 按日期稳定排序，同日期里后 push 的就在后面。
  getDiary(date) {
    let found = null;
    for (const e of this.diary.entries) if (e && e.date === date) found = e;
    return found;
  }

  // 定时补记只替换当天最后一篇，保留其他手动日记。当天还没有日记时追加。
  upsertDiaryEntry(entry) {
    this._saveDiaryEntries([entry], true);
  }

  appendDiaryEntry(entry) {
    this._saveDiaryEntries([entry], false);
  }

  _saveDiaryEntries(incoming, replaceLatest = false) {
    if (!incoming.length) return;
    const previous = this.diary.entries;
    const next = previous.slice();
    for (const entry of incoming) {
      const index = replaceLatest ? next.findLastIndex(e => e.date === entry.date) : -1;
      if (index >= 0) next[index] = entry;
      else next.push(entry);
    }
    if (next.length > previous.length) next.sort((a,b) => String(a.date).localeCompare(String(b.date)));
    this.diary.entries = next.slice(-400);
    try { this.saveDiary(); }
    catch (err) { this.diary.entries = previous; throw err; }
  }

  // 最近 n 篇（新的在前），给提示词用；"那天我不在"的占位不参与，白白浪费字数。
  // 手动"再写一篇"会让同一天有两篇：提示词里只取当天最新那篇（存储里两篇都留着）。
  recentDiaries(n = 3, now = new Date()) {
    const today=localDateKey(now);
    const seen = new Set();
    const out = [];
    for (let i = this.diary.entries.length - 1; i >= 0 && out.length < n; i--) {
      const e = this.diary.entries[i];
      if (!e || !e.date || e.placeholder || seen.has(e.date) || e.date>today || Date.parse(e.time)>+now) continue;
      seen.add(e.date);
      out.push(e);
    }
    return out;
  }

  // 按 id 找服务商配置
  getProvider(id) {
    return this.settings.providers.find(p => p.id === id) || null;
  }

  // 取某个服务商的明文 API Key（落盘的是密文，此处解出）
  getApiKey(id) {
    const p = this.getProvider(id);
    return p ? decrypt(p.apiKey || '') : '';
  }

  // 这家服务商能不能用：有地址，并且（有钥匙 或者 地址是本机）
  isUsableProvider(p) {
    if (!p || p.disabled || !String(p.baseUrl || '').trim()) return false;
    return !!this.getApiKey(p.id) || isLocalUrl(p.baseUrl);
  }

  // 追加一条对话消息 {role, content, time}
  addMessage(role, content, meta) {
    const before = this._chatInteraction();
    const item = this._appendMessage(role, content, meta, before);
    try { this.saveHistory(); }
    catch (err) {
      this._undoChatAppend(item, before);
      throw err;
    }
    this._afterChatCommit(item);
    return item;
  }

  addChatMessage(role, content, meta) {
    const append = () => this._commitChatMessage(role, content, meta);
    const work = this.chatWrites ? this.chatWrites.then(append) : append();
    const settled = this.chatWrites = work.catch(() => {}).finally(() => {
      if (this.chatWrites === settled) this.chatWrites = null;
    });
    return work;
  }

  async _commitChatMessage(role, content, meta) {
    const before = this._chatInteraction();
    const item = this._appendMessage(role, content, meta, before);
    if(role==='user') {
      item.chatTurn=true;
      if(meta?.noInputText)item.noInputText=true;
    }
    else if(meta?.replyTo) item.replyTo=meta.replyTo;
    try {
      await this._saveChatHistory();
    } catch (err) {
      this._undoChatAppend(item, before);
      throw err;
    }
    this._afterChatCommit(item);
    return item;
  }

  _chatInteraction() {
    const { lastInteraction, mood, sulkSince } = this.emotion;
    return { lastInteraction, mood, sulkSince, userProgress:this.history.userProgress,
      daily:this.history.dailyUsers && { ...this.history.dailyUsers } };
  }

  // 聊天先落盘，情绪文件可能仍是上一轮。启动时仅用有效的用户发言校准，不把主动消息当作回复。
  _restoreChatInteraction() {
    const now = new Date(), emotion = this.emotion;
    const saved = recordedDate(emotion.lastInteraction, now);
    let latest, latestTime, users = 0, missing = 0;
    for (const item of this.history.messages) {
      if (item.role !== 'user') continue;
      const time = recordedDate(item.time, now);
      if (!time) continue;
      users++;
      if (saved && time > saved) missing++;
      if (!latest || time >= latestTime) {
        latest = item;
        latestTime = time;
      }
    }
    if (!latest || (saved && saved > latestTime)) return;
    const progress = this.history.userProgress;
    const exact = latest.archiveId && progress?.id === latest.archiveId &&
      Number.isSafeInteger(progress.count) && progress.count >= users;
    // 旧版没有随原文保存累计数，只补上次互动后仍可验证的发言，不能用近期条数覆盖历史总数。
    const total = exact ? Math.max(emotion.totalMessages, progress.count) :
      Math.max(users, emotion.totalMessages + missing);
    if (saved && +saved === +latestTime && total === emotion.totalMessages) return;
    emotion.totalMessages = total;
    emotion.lastInteraction = latest.time;
    if (Date.parse(emotion.sulkSince) <= +latestTime) this._clearSulk();
    this._saveChatEmotion('user');
  }

  _clearSulk() {
    if (!this.emotion.sulkSince) return;
    delete this.emotion.sulkSince;
    if (this.emotion.mood === '有点别扭') this.emotion.mood = '平静';
  }

  _undoChatAppend(item, before) {
    const index = this.history.messages.indexOf(item);
    if (index < 0) return;
    this.history.messages.splice(index, 1);
    if (before.archived) {
      this.history.messages = before.archived.concat(this.history.messages);
      this.lastArchiveAt = 0;
    }
    if (item.role !== 'user') return;
    this.emotion.totalMessages = Math.max(0, this.emotion.totalMessages - 1);
    if (this.history.userProgress?.id === item.archiveId) {
      if (before.userProgress) this.history.userProgress = before.userProgress;
      else delete this.history.userProgress;
    }
    const daily = this.history.dailyUsers;
    if (daily?.date === localDateKey(new Date(item.time))) {
      if (before.daily) this.history.dailyUsers = before.daily;
      else delete this.history.dailyUsers;
    }
    if (this.emotion.lastInteraction === item.time && !this.history.messages.slice(index).some(m => m.role === 'user')) {
      this.emotion.lastInteraction = before.lastInteraction;
      this.emotion.mood = before.mood;
      if (before.sulkSince) this.emotion.sulkSince = before.sulkSince;
      else delete this.emotion.sulkSince;
    }
  }

  _afterChatCommit(item) {
    this._saveChatEmotion(item.role);
    if(item.role==='assistant' && !item.fileOrigin && !item.localOnly && generatedImagePath(item.image))
      this.onSharedDrawing?.(item);
  }

  _saveChatEmotion(role) {
    if ((role === 'user' || this.chatEmotionPending) && !this.locked) {
      try { this.saveEmotion(); }
      catch (err) {
        this.chatEmotionPending = true;
        console.log('[聊天] 已保存原文，互动时间和计数稍后再保存：' + err.message);
      }
    }
  }

  _appendMessage(role, content, meta, before) {
    this._requireWritableHistory();
    if (this.locked) throw new Error('正在导入记忆，聊天暂停保存');
    // 旧记录补标识必须在追加前落盘，避免提前提交尚未保存的新消息。
    const overflow = this.history.messages.length + 1 - 1000;
    // 近期原文每条落盘，月档至多积攒 15 条，减少慢聊时复制整月文件的次数。
    const batch = overflow > 0 && (overflow >= 16 || !this.lastArchiveAt ||
      Math.abs(Date.now() - this.lastArchiveAt) >= 5*60000);
    const drop = batch ? this.history.messages.slice(0, overflow) : [];
    if (drop.some(m => !m.archiveId)) {
      const missing = drop.filter(m => !m.archiveId);
      for (const m of missing) m.archiveId = randomUUID();
      try { this.saveHistory(); }
      catch (err) { for (const m of missing) delete m.archiveId; throw err; }
    }
    const item = { role, content, time: new Date().toISOString(), archiveId: randomUUID() };
    if (meta?.localOnly===true) item.localOnly=true;
    if (role==='assistant' && meta?.independent) item.independent=true;
    if (role === 'assistant' && meta?.fileOrigin) item.fileOrigin = meta.fileOrigin;
    if (role === 'assistant' && meta?.pendingTodoId) item.pendingTodoId = meta.pendingTodoId;
    if (role === 'user' && Number.isSafeInteger(meta?.textLength)) {
      item.textLength = meta.textLength;
    }
    if (role === 'user') {
      const date = localDateKey(new Date(item.time));
      let daily = this.history.dailyUsers;
      if (!daily || daily.date !== date || !Number.isSafeInteger(daily.count) || daily.count < 0) {
        const today=this.history.messages.filter(m=>m?.role==='user' && localDateKey(new Date(m.time))===date);
        daily=this.history.dailyUsers={date,count:today.length};
        daily.localOnly=today.filter(m=>m.localOnly).length;
      } else if(!Number.isSafeInteger(daily.localOnly)) {
        daily.localOnly=this.history.messages.filter(m=>m?.role==='user' && m.localOnly && localDateKey(new Date(m.time))===date).length;
      }
      daily.count++;
      if(item.localOnly) daily.localOnly++;
    }
    // 图片只存相对路径（'图片/xxx.png'），绝不把 base64 写进聊天记录
    if (meta && meta.image) {
      item.image = String(meta.image).slice(0, 200);
      if (meta.drawingSubject) item.drawingSubject = String(meta.drawingSubject).slice(0, 100);
    }
    this.history.messages.push(item);
    if (role === 'user') {
      this.emotion.totalMessages++;
      this.emotion.lastInteraction = item.time;
      this.history.userProgress = {id:item.archiveId, count:this.emotion.totalMessages};
      // 兼容旧存档中的别扭标记。
      this._clearSulk();
    }
    // 连续消息暂留在近期记录并随每条消息落盘，最多多留 15 条再合并归档。
    if (drop.length) {
      try {
        this._archive(drop);
        before.archived = drop;
        this.history.messages = this.history.messages.slice(drop.length);
        this.lastArchiveAt = Date.now();
      } catch (e) { console.log('[归档] 保留原文，下次重试：' + e.message); }
    }
    return item;
  }

  // 返回 'added' / 'updated' / 'duplicate' / 'empty'，让调用方能如实回报"到底记没记住"
  // opts.deferSave=true：先不改盘，由调用方在批量结束后统一保存一次（反思一次抽 10 条记忆用）
  addFact(content, importance = 2, opts = {}) {
    const key = String(content || '').trim();
    if (!key) return 'empty';
    if(opts.source==='reflected' && require('./continuity').blocked(this.memory,key)) return 'duplicate';
    const origin=opts.source?{source:opts.source,...(opts.evidence?{evidence:opts.evidence}:{})}:{};
    // 已经记过"差不多的话"就不再记（字面包含 + 2 字片段重叠），防止记忆名额被重复内容占满
    const candidate = normalizeFact(key);
    const grams = candidate.length >= 6 ? bigramSet(candidate) : null;
    const dup = this.memory.facts.find(f => f.source === 'self-name'
      ? f.content === key : matchesFact(normalizeFact(f.content), candidate, grams));
    const previous = this.memory.facts;
    const commit = facts => {
      this.memory.facts = facts;
      if (opts.deferSave) return;
      try { this.saveMemory(); }
      catch (err) { this.memory.facts = previous; throw err; }
    };
    if (dup) {
      // 反思不能用推测扩写已确认的原话。再次明确教给同一句时才提升来源。
      if(opts.source==='reflected' && ['taught','confirmed'].includes(dup.source)) return 'duplicate';
      if(opts.source==='taught' && dup.content===key && !['self-name','confirmed','taught'].includes(dup.source)) {
        commit(previous.map(f=>f===dup ? {...f,evidence:undefined,source:'taught',time:new Date().toISOString(),importance:Math.max(importance,Number(f.importance)||2)} : f));
        return 'updated';
      }
      // 新说法更详细就替换掉旧的那条（旧的一句话被旧短句吞掉才是真丢信息），重要度取高的
      if (key.length > String(dup.content || '').length + 2) {
        commit(previous.map(f => f === dup ? { ...dup, content:key, evidence:undefined, ...origin,
          importance:Math.max(Number(dup.importance) || 2, importance), time:new Date().toISOString() } : f));
        return 'updated';
      }
      return 'duplicate';
    }
    commit([...previous, { content:key, importance, time:new Date().toISOString(),...origin }].slice(-300));
    return 'added';
  }

  addEvent(type, note) {
    this.emotion.timeline.push({ time: new Date().toISOString(), type, note });
    if (this.emotion.timeline.length > 100) {
      this.emotion.timeline = this.emotion.timeline.slice(-100);
    }
    this.saveEmotion();
  }

  setName(name) {
    this._withRollback(['persona','memory','emotion'], () => {
      const previous = this.persona.name;
      this.persona.name = name;
      this.persona.namedAt = new Date().toISOString();
      const nameFact = value => `用户给我取名叫「${value}」，这是我的名字`;
      const facts = this.memory.facts.filter(f => !(previous && f.content === nameFact(previous)));
      facts.push({source:'self-name',content:nameFact(name),importance:5,time:this.persona.namedAt});
      this.memory.facts = facts.slice(-300);
      this.savePersona();
      this.saveMemory();
      this.addEvent('naming', `被取名为「${name}」`);
    });
  }

  userMessagesSinceReflect() {
    return this.emotion.totalMessages - this.emotion.reflectedCount;
  }

  // 需要反思吗
  needsReflect() {
    const count=this.userMessagesSinceReflect();
    if(count<this.settings.reflectEvery) return false;
    let checked=0;
    for(let i=this.history.messages.length-1;i>=0 && checked<count;i--) {
      const m=this.history.messages[i];
      if(m.role!=='user') continue;
      if(!m.localOnly) return true;
      checked++;
    }
    return checked===0;
  }

  markReflected(messageCount = this.emotion.totalMessages) {
    this.emotion.reflectedCount = Math.min(messageCount, this.emotion.totalMessages);
    this.saveEmotion();
  }

  // 组装给大脑的对话消息（系统提示词 + 最近窗口）
  // 发给模型的对话窗口：最多 40 条，且总字数不超上限
  // （防止发过一次长文件后，后面几十轮每轮都白白带上几万字）
  buildMessages(systemPrompt, now = new Date()) {
    return this._chatWindow(systemPrompt, now).messages;
  }

  _chatWindow(systemPrompt, now = new Date(), current = this.history.messages.at(-1), limit=40, providerId, options) {
    if(options) {
      // 换服务商只重取截至本轮的历史，不重跑工具和检索。取名等没有提问的事件不能带入后来的消息。
      const last=this.history.messages.at(-1);
      options.historyFor=id=>{
        if(id===providerId || (!current && last!==this.history.messages.at(-1))) return null;
        return this._chatWindow(systemPrompt,now,current,limit,id).messages;
      };
    }
    const cfg = this.settings.prompt || {};
    const [winMin, winMax] = PROMPT_LIMITS.windowChars;
    const maxChars = clampInt(cfg.windowChars, winMin, winMax, 8000);
    // 再按"这个模型能吃多长"卡一刀：留 15% 给回复，剩下的给系统提示词+对话
    const ctx = contextTokensOf(this.settings,providerId);
    const sysTokens = estimateTokens(systemPrompt);
    const tokenBudget = Math.max(200, Math.floor(ctx * WINDOW_SHARE) - sysTokens);
    const tail = [];
    const included = new Set();
    let total = 0;
    let tokens = 0;
    // 等待工具或检索期间可能有提醒插进来。请求以本轮用户发言为止，原记录不动。
    const end = current ? this.history.messages.lastIndexOf(current) : this.history.messages.length - 1;
    if(current && end<0) throw new Error('本轮提问已离开当前记录，请重新发送');
    for (let i = end; i >= 0 && tail.length < limit; i--) {
      const m = this.history.messages[i];
      if (m.localOnly || (m!==current && Date.parse(m.time)>+now)) continue;
      // 安静陪伴没有助手气泡。下一句开始新一轮，不把上一句“不用回”拼成新的要求。
      if(m.role==='user' && tail.at(-1)?.role==='user' && !m.image && m.textLength==null &&
         require('./chat-tone').allowsQuiet(m.content)) continue;
      // “不去”“红色”也可能是完整的回答。删掉它会让前后两轮问题被合并。
      if (m.role === 'assistant' && !m.image && !String(m.content || '').trim()) continue;
      const content = m.role === 'assistant' && generatedImagePath(m.image)
        ? '【我发出的画' + (m.drawingSubject ? '，画题：' + String(m.drawingSubject).slice(0, 100) : '') + '】' + (m.content || '')
        : m.role === 'user' && m !== current
          ? withoutAttachment(m.content,m) : m.content;
      const len = String(content || '').length;
      const tk = estimateContentTokens(content);
      // 至少带一条：否则它连你刚说的话都看不到
      if (tail.length && (total + len > maxChars || tokens + tk > tokenBudget)) break;
      included.add(m);
      tail.push({role:m.role, time:m.time, ...chatRow(m,this.history.messages[i-1],content)});
      total += len;
      tokens += tk;
    }
    // 空回复不落库时会留下"连续两条 user"，模型容易把两条当成两轮：
    // 这里把它们并成一条（只影响这次请求，不改历史）
    const merged = [];
    const startingTimes = [];
    for (const m of tail.reverse()) {
      const prev = merged[merged.length - 1];
      if (prev && prev.role === 'user' && m.role === 'user') {
        merged[merged.length - 1] = { role: 'user', content: prev.content + '\n' + m.content };
      } else {
        const {time, ...row} = m;
        merged.push(row);
        startingTimes.push(time);
      }
    }
    const clock = tail.length > 1 ? historyClock(startingTimes, now, tokenBudget - tokens) : '';
    return {messages:[{ role: 'system', content: systemPrompt + clock }, ...merged], included};
  }
}

// 时间来自本地记录，模型用倒数位置对应原文。即使服务商再裁掉较早的几条，位置仍然成立。
// 优先保留不同日期的代表消息；最多六个时间点，最新输入和附件都保留原样。
function historyClock(times, now, budget) {
  if (budget <= 0) return '';
  const limit = 6;
  const labels = [], sameDay = [], days = new Set();
  for (let i = times.length - 1; i >= 0; i--) {
    const date = recordedDate(times[i], now);
    if (!date) continue;
    const day = localDateKey(date);
    // 新日期优先，重复日期只需留够候补，最终最多取六条。
    const duplicate = days.has(day);
    if (duplicate && labels.length + sameDay.length >= limit) continue;
    const label = '倒数' + (times.length - i) + ' ' + localMinute(date);
    if (duplicate) sameDay.push(label);
    else {
      labels.push(label);
      days.add(day);
      if (labels.length === limit) break;
    }
  }
  let line = '\n【对话本地起始时间，连续发言合并时取第一句】';
  let count = 0;
  for (const label of labels.concat(sameDay).slice(0, limit)) {
    const next = line + (count ? '；' : '') + label;
    if (estimateTokens(next) > budget) break;
    line = next;
    count++;
  }
  return count ? line : '';
}

// 两条记忆是不是"同一件事的两种说法"：去标点空格后比 2 字片段的重叠率。
// 真实数据里「养育者承诺…连接传感器让我感受风」和「养育者承诺…连接传感器，让"我"感受风」
// 这种改写，光靠"谁包含谁"判不出来，于是同一件事被记了两遍。
function normalizeFact(s) {
  return String(s || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
}

function bigramSet(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function similarFacts(a, b) {
  const y = normalizeFact(b);
  return matchesFact(normalizeFact(a), y, y.length >= 6 ? bigramSet(y) : null);
}

// 相似度无法区分改口和复述。冲突时保留新旧两条，避免直接吞掉更正。
function factConflict(x, y) {
  const negatives = /不|没|无|非|讨厌|拒绝/;
  if (negatives.test(x) !== negatives.test(y)) return true;
  const numbers = text => text.match(/\d+|[零〇一二两三四五六七八九十百千万]+(?=[年月日号点时分秒岁个次])/g)?.join(',') || '';
  const a = numbers(x), b = numbers(y);
  if (a && b && a !== b) return true;
  const scope = text => text.match(/(?:不|没|讨厌|拒绝).{0,5}/g)?.join('|');
  if (negatives.test(x) && scope(x) !== scope(y)) return true;
  if (x.includes(y) || y.includes(x)) return false;
  // 长度相同但字不同往往是改口，替换地名或偏好也不能只按重合率去重。
  if (x.length === y.length) return true;
  const detail = text => text.match(/(?:住在|搬到|地址是|喜欢|偏爱|爱喝|爱吃|讨厌)(.+)$/)?.[1];
  const dx = detail(x), dy = detail(y);
  if (dx && dy && !dx.includes(dy) && !dy.includes(dx)) return true;
  const value = text => text.match(/(?:叫做?|名为|名字是|颜色是|喜欢的.{0,8}?是)(.+)$/)?.[1];
  const left = value(x), right = value(y);
  return !!(left && right && left !== right);
}

function matchesFact(x, y, by) {
  if (!x || !y) return false;
  if (x === y) return true;
  if (factConflict(x, y)) return false;
  if (x.length < 6 || y.length < 6) return x.includes(y) || y.includes(x);
  const bx = bigramSet(x);
  let inter = 0;
  for (const g of bx) if (by.has(g)) inter++;
  const overlap = inter / Math.min(bx.size, by.size);
  const ratio = Math.min(x.length, y.length) / Math.max(x.length, y.length);
  // 0.65 / 0.4：能认出"同一句加细节"（如「他玩 Minecraft」vs「他玩 Minecraft 已经三年了…」），
  // 又不会把"他玩 Minecraft"和"他养了一只猫"这种拼在一起
  return overlap >= 0.65 && ratio >= 0.4;
}

// 这个模型能吃多长：服务商里填了就用，没填按 8192 估（现在主流模型都 ≥ 8k）
const DEFAULT_CONTEXT_TOKENS = 8192;
// 两层预留，作用不同，不是重复：
//  - WINDOW_SHARE：建对话窗口时按这个比例装（剩下留给回复）
//  - core/brain.js 的 _trimToContext（0.9）是发请求前按"这一家自己的上下文"再裁一刀的最后保险
// 改这里之前先看 brain.js 那一处注释，两处比例刻意不同。
const WINDOW_SHARE = 0.85;
function contextTokensOf(settings,providerId=settings?.active) {
  const list = (settings && settings.providers) || [];
  const active = list.find(p => p && p.id === providerId);
  const n = Number(active && active.contextTokens);
  return Number.isFinite(n) && n >= 1000 ? Math.min(2000000, Math.round(n)) : DEFAULT_CONTEXT_TOKENS;
}

module.exports = { MemoryStore, similarFacts, normalizePersona, normalizeEmotion, normalizeMemory, contextTokensOf, DEFAULT_CONTEXT_TOKENS, WINDOW_SHARE };
