// pack.js - 换机迁移：把"记忆"打包成一个 JSON（不含钥匙），导入前先校验
// 只带成长数据，不带 settings.json —— 钥匙是这台机器加密的，换个机器解不开，
// 带过去只会带来"钥匙明明填了却用不了"的困惑。
const fs = require('fs');
const path = require('path');
const { archiveName, archiveFingerprint, mergeArchives, formatRecord, digest, messageDigest, archiveLinesWithinLimit } = require('./archive-text');
const { restoredOrigin } = require('./file-context');
const { normalizeUsageDay, localDateKey, validCalendarDay, parseDueDate } = require('./util');
const { localMonth } = require('./historyview');
const { WORKSHOP_FILE, validWorkshop } = require('./workshop');
const reading=require('./reading');
const {MARKER,archiveMeta,MAX_ARCHIVE_LINE_BYTES}=require('./archive-text');

const PACK_FILES = [
  'persona.json', 'emotion.json', 'memory.json', 'diary.json', 'profile.json',
  'reminders.json', 'monologue.json', 'promises.json', 'chat-history.json', 'usage.json', WORKSHOP_FILE
];
const PACK_APP = 'ai-child';
const PACK_VERSION = 2;
const MAX_PACK_BYTES = 50 * 1024 * 1024;
const supported = n => PACK_FILES.includes(n) || archiveName(n);
// 日记文本只由已校验的条目生成，不接受记忆包直接指定写入路径。
const diaryName = n => typeof n === 'string' && /^日记\/\d{4}-\d{2}-\d{2}(?:-手动编辑-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?\.md$/.test(n) && validCalendarDay(n.slice(3,13));

function dataFolder(dir, subdir, create) {
  const folder = path.join(dir, subdir);
  const st = fs.lstatSync(folder, { throwIfNoEntry:false });
  if (!st && !create) return null;
  if (!st) fs.mkdirSync(folder);
  if (!fs.lstatSync(folder).isDirectory() || fs.realpathSync(folder) !== path.join(fs.realpathSync(dir),subdir)) throw new Error(subdir + '路径无效');
  return folder;
}

function targetPath(dir, name) {
  const subdir = archiveName(name) ? '归档' : diaryName(name) ? '日记' : null;
  const target = subdir ? path.join(dataFolder(dir,subdir,true),path.basename(name)) : path.join(dir,name);
  const stat = fs.lstatSync(target, { throwIfNoEntry:false });
  if (stat && !stat.isFile()) throw new Error(name + ' 不是普通文件');
  return target;
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => Array.isArray(value) && value.every(x => typeof x === 'string');
const entries = (items, valid) => Array.isArray(items) && items.every(x => record(x) && valid(x));
const txt = (item, key) => typeof item[key] === 'string';
const SHAPES = {
  'chat-history.json': d => entries(d.messages, m => ['user', 'assistant'].includes(m.role) && txt(m, 'content')),
  'memory.json': d => entries(d.facts, f => txt(f, 'content'))
    && (d.summary === undefined || txt(d, 'summary'))
    && (d.events === undefined || entries(d.events, e => txt(e, 'date') && txt(e, 'text'))),
  'diary.json': d => entries(d.entries, e => txt(e, 'date') && txt(e, 'content')),
  'reminders.json': d => entries(d.items, r => txt(r, 'id') && txt(r, 'text') && txt(r, 'dueAt')),
  'promises.json': d => entries(d.items, p => txt(p, 'text') && txt(p, 'dueAt')),
  'monologue.json': d => entries(d.items, i => txt(i, 'text')),
  'profile.json': d => strings(d.notes),
  'persona.json': d => strings(d.traits) && txt(d, 'speechStyle'),
  'emotion.json': d => Number.isFinite(Number(d.intimacy)) && entries(d.timeline, () => true),
  'usage.json': d => record(d.days) && Object.values(d.days).every(record),
  [WORKSHOP_FILE]: validWorkshop
};
const decoded = new WeakMap();
function readPackEntry(pack, name) {
  let cache = decoded.get(pack);
  if (!cache) { cache = new Map(); decoded.set(pack, cache); }
  const raw = pack.files[name], hit = cache.get(name);
  if (hit && hit.raw === raw) return hit.value;
  const value = JSON.parse(raw);
  cache.set(name, { raw, value });
  return value;
}

function exportNames(dir) {
  const folder = dataFolder(dir, '归档', false);
  const archives = folder ? fs.readdirSync(folder).map(n => '归档/' + n).filter(archiveName).sort() : [];
  return [...PACK_FILES, ...archives];
}

function exportVersion(dir) {
  return JSON.stringify([...exportNames(dir),reading.FILE].map(name => {
    const st = fs.lstatSync(targetPath(dir,name),{throwIfNoEntry:false});
    return [name,st && archiveFingerprint(st)];
  }));
}

function stagePack(dir, staged, options) {
  // 主程序仍可聊天。读取期间如果有文件替换，只重取一次完整快照。
  for (let attempt=0; attempt<2; attempt++) {
    const version = exportVersion(dir);
    const pack = packForExport({dir},options);
    if (version !== exportVersion(dir)) continue;
    const json = JSON.stringify(pack,null,2);
    if (Buffer.byteLength(json) > MAX_PACK_BYTES) throw new Error('记忆包超过可导入的 50MB 上限');
    fs.writeFileSync(staged,json,{flag:'wx'});
    const names = Object.keys(pack.files);
    return {count:names.length, archiveMonths:names.filter(archiveName).length};
  }
  throw new Error('记忆正在更新，请稍后再试');
}

const tooLarge=()=>new Error('记忆包超过可导入的 50 MB 上限');

// 归档可能远大于导出包。逐行识别标记和紧随的元数据，保留原始换行和旧版正文。
function sharedArchive(file,remaining) {
  const buffer=Buffer.allocUnsafe(64*1024),chunks=[],tail=[];
  let pending='',skip=false,length=0,block='';
  function append(text) {
    remaining-=Buffer.byteLength(text);
    if(remaining<0) throw tooLarge();
    block+=text;
    if(block.length>=65536) { chunks.push(block); block=''; }
  }
  function line(bytes,ended) {
    length+=bytes.length;
    if(length>MAX_ARCHIVE_LINE_BYTES+1) throw Error('归档单行超过 16 MB');
    if(!ended) { tail.push(Buffer.from(bytes)); return; }
    const raw=tail.length?Buffer.concat([...tail,bytes],length).toString():bytes.toString();
    tail.length=0;
    length=0;
    if(pending) {
      skip=!!archiveMeta(raw.trimEnd())?.localOnly;
      if(!skip) append(pending);
      pending='';
    }
    if(raw.startsWith('<!-- ai-child:') && MARKER.test(raw.replace(/\r?\n$/,''))) pending=raw;
    else if(!skip) append(raw);
  }
  const fd=fs.openSync(file,'r');
  try {
    for(let n;(n=fs.readSync(fd,buffer,0,buffer.length,null));) {
      const bytes=buffer.subarray(0,n);
      let start=0;
      for(let end;(end=bytes.indexOf(10,start))>=0;start=end+1) line(bytes.subarray(start,end+1),true);
      if(start<n) line(bytes.subarray(start),false);
    }
    if(length) line(Buffer.alloc(0),true);
    if(pending) append(pending);
    return chunks.join('')+block;
  } finally { fs.closeSync(fd); }
}

function filterExport(name,raw,dir,options) {
  if(name===WORKSHOP_FILE) {
    const home=JSON.parse(raw),s=home.story;
    if(s && typeof s==='object') {
      if(options.letters===false) s.letters=[];
      if(options.book===false) s.book=null;
      else reading.restore(dir,s.book);
      if(options.codes===false) s.codes=[];
      return JSON.stringify(home);
    }
  } else if(name==='emotion.json' && options.letters===false) {
    const emotion=JSON.parse(raw);
    if(emotion.life) {
      delete emotion.life.letter;
      delete emotion.life.letters;
    }
    return JSON.stringify(emotion);
  } else if(name==='chat-history.json' && options.codes===false) {
    const h=JSON.parse(raw);
    h.messages=h.messages.filter(m=>!m.localOnly);
    return JSON.stringify(h);
  }
  return raw;
}
function packForExport(store,options={}) {
  const files = {};
  let size = 0;
  for (const name of exportNames(store.dir)) {
    try {
      const file = targetPath(store.dir, name);
      if(archiveName(name) && options.codes===false) {
        files[name]=sharedArchive(file,MAX_PACK_BYTES-size);
      } else {
        // 需解析的单份 JSON 另设读入保护。最终限制按过滤后的 UTF-8 字节数执行。
        const filtered=name===WORKSHOP_FILE || (name==='emotion.json' && options.letters===false) ||
          (name==='chat-history.json' && options.codes===false);
        if(fs.statSync(file).size>(filtered?2*MAX_PACK_BYTES:MAX_PACK_BYTES-size)) throw tooLarge();
        files[name]=filterExport(name,fs.readFileSync(file,'utf8'),store.dir,options);
      }
      size+=Buffer.byteLength(files[name]);
      if(size>MAX_PACK_BYTES) throw tooLarge();
    } catch (err) {
      if (archiveName(name) || err.code !== 'ENOENT') throw new Error('无法读取 ' + name + '：' + err.message);
    }
  }
  const pack = {
    app: PACK_APP,
    version: PACK_VERSION,
    exportedAt: new Date().toISOString(),
    note: 'AI 孩子的记忆包。含故事时请用 0.12.1 或更新版本导入。可能含未拆信件、暗号和读物，请妥善保管。图片文件需要另行复制，服务商钥匙需要重新填写。',
    files
  };
  const checked = validatePack(pack);
  if (!checked.ok) throw new Error('无法导出：' + checked.reason);
  return pack;
}

function entryError(name, data) {
  const dates = name === 'memory.json' ? data.events : name === 'diary.json' ? data.entries : null;
  if (dates?.some(e => !validCalendarDay(e.date))) return '含有无效日期';
  if (name !== 'reminders.json' && name !== 'promises.json') return;
  const ids = new Set();
  for (const item of data.items) {
    if (item.done!==undefined && typeof item.done!=='boolean') return '完成标记无效';
    for(const key of ['cancelledAt','deliveredAt','expiredAt','finishedAt','scheduledAt']) {
      if (item[key]!=null && !parseDueDate(item[key])) return '含有无效的状态时间';
    }
    if (item.untimed!==undefined && typeof item.untimed!=='boolean') return '待办标记无效';
    const due = item.dueAt.trim();
    const untimed = name === 'reminders.json' && item.untimed === true && item.dueAt === '';
    if (untimed && item.targetDate !== undefined && !validCalendarDay(item.targetDate)) return '含有无效日期';
    if (!untimed && (!validCalendarDay(due.slice(0,10)) || !parseDueDate(due))) return '含有无效的到期时间';
    if (name === 'reminders.json') {
      if (!item.id.trim() || ids.has(item.id)) return '含有空白或重复的提醒编号';
      ids.add(item.id);
    }
  }
}

function validatePack(obj) {
  if (!obj || typeof obj !== 'object') return { ok: false, reason: '这不是一个记忆包' };
  if (obj.app !== PACK_APP) return { ok: false, reason: '这不是 AI 孩子的记忆包' };
  if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) return { ok: false, reason: '包里没有数据' };
  const names = Object.keys(obj.files);
  if (!names.length) return { ok: false, reason: '包里没有数据' };
  if (names.some(n => /^归档[\\/]/.test(n) && !archiveName(n))) return { ok:false, reason:'包内归档文件名无效' };
  const known = names.filter(supported);
  if (!known.length) return { ok: false, reason: '包里没有支持的数据文件' };
  for (const n of known) {
    const raw = obj.files[n];
    if (typeof raw !== 'string') return { ok: false, reason: n + ' 不是文本' };
    if (archiveName(n)) {
      if (!archiveLinesWithinLimit(raw)) return { ok:false, reason:n + ' 有一行超过 16 MB，请在文本编辑器里拆行后再导入' };
      continue;
    }
    let parsed;
    try { parsed = readPackEntry(obj, n); } catch (e) { return { ok: false, reason: n + ' 内容坏了（不是合法 JSON）' }; }
    const shape = SHAPES[n];
    if (!record(parsed) || !shape(parsed)) return { ok: false, reason: n + ' 结构不对（可能不是这个程序导出的包）' };
    const error = entryError(n, parsed);
    if (error) return {ok:false, reason:n + ' ' + error + '，请核对后再导入'};
    if (n === 'chat-history.json') {
      for (const m of parsed.messages) {
        // 短消息即使逐字转义也不会越界，避免给整份历史重复编码。
        if (m.content.length < 1024 * 1024) continue;
        if (!archiveLinesWithinLimit(formatRecord(m, new Map()).text)) {
          return { ok:false, reason:localMonth(m.time) + ' 近期消息归档后单行超过 16 MB' };
        }
      }
    }
  }
  return { ok: true, count: known.length, files: known };
}

const JOURNAL = '.ai-child-import-journal.json';

function cleanWorkDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); }
  catch (err) { console.log('[导入] 临时目录暂未清理：' + err.message); }
}
function recoverImport(dir) {
  const journal = path.join(dir, JOURNAL);
  let raw;
  try { raw = fs.readFileSync(journal, 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return; throw err; }
  const { folder, files } = JSON.parse(raw);
  if (!/^\.import-work-[a-zA-Z0-9]{6}$/.test(folder) || !Array.isArray(files)
      || !files.every(f => record(f) && (supported(f.name) || diaryName(f.name)) && typeof f.existed === 'boolean')) {
    throw new Error('导入恢复记录无效，已保留原件');
  }
  const work = path.join(dir, folder);
  if (!fs.lstatSync(work).isDirectory()) throw new Error('导入恢复目录无效');
  for (const { name, existed } of files) {
    const base = path.join(work, path.basename(name));
    if (fs.existsSync(base + '.new')) continue;
    const target = targetPath(dir, name);
    if (existed) {
      const restore = base + '.restore';
      fs.copyFileSync(base + '.old', restore);
      fs.renameSync(restore, target);
    } else {
      fs.rmSync(target, { force: true });
    }
  }
  fs.unlinkSync(journal);
  cleanWorkDir(work);
}
// 优先按标识与正文逐条抵消。只有一侧缺标识时才用时间和正文兜底，保留真正重复的发言。
function matchedMessages(local, incoming) {
  const id = m => typeof m.archiveId === 'string' && m.archiveId;
  const exact = new Map(), matched = new Map(), used = new Set();
  const add = (map,k,i) => {
    if (!map.has(k)) map.set(k,[]);
    map.get(k).push(i);
  };
  incoming.forEach((m,i) => { if (id(m)) add(exact,messageDigest(m),i); });
  local.forEach((m,i) => {
    if (!id(m)) return;
    const index = exact.get(messageDigest(m))?.pop();
    if (index !== undefined) { used.add(index); matched.set(i,index); }
  });
  if (matched.size === local.length || used.size === incoming.length) return matched;
  const legacy = new Map(), modern = new Map();
  const timeKey = m => Number.isFinite(Date.parse(m.time)) ? messageDigest(m,Date.parse(m.time)) : digest(m);
  incoming.forEach((m,i) => {
    if (!used.has(i)) add(id(m) ? modern : legacy,timeKey(m),i);
  });
  local.forEach((m,i) => {
    if (matched.has(i)) return;
    const k = timeKey(m);
    const hit = id(m) ? legacy.get(k)?.pop() : modern.get(k)?.pop() ?? legacy.get(k)?.pop();
    if (hit !== undefined) matched.set(i,hit);
  });
  return matched;
}

function diaryFiles(diary, monologue) {
  const {diaryMarkdown} = require('./diary');
  function byDay(items) {
    const groups = new Map();
    for (const item of items || []) {
      if (!validCalendarDay(item?.date)) continue;
      if (!groups.has(item.date)) groups.set(item.date,[]);
      groups.get(item.date).push(item);
    }
    return groups;
  }
  const voices = byDay(monologue?.items);
  const files = new Map();
  for (const [day,entries] of byDay(diary?.entries)) {
    files.set('日记/'+day+'.md',diaryMarkdown(entries,voices.get(day)));
  }
  return files;
}

// 记忆包不含图片。旧包中的文件名和配文不能重新授权本机已经移出队列的作品。
function restoreDrawingQueue(emotion,local,now) {
  const {isPrivateSketch,subjectKey}=require('./image');
  const queue=e=>[e.undeliveredDrawing,...(Array.isArray(e.pausedDrawings)?e.pausedDrawings:[])]
    .filter(d=>typeof d?.rel==='string');
  const key=d=>JSON.stringify([d.rel,d.subject,d.started,d.wishId]);
  const imported=new Set(queue(emotion).map(key));
  const keep=queue(local).filter(d=>imported.has(key(d)) && !isPrivateSketch(local,d.rel) && !isPrivateSketch(emotion,d.rel));
  delete emotion.undeliveredDrawing;
  delete emotion.pausedDrawings;
  if(keep.length) {
    emotion.undeliveredDrawing=keep[0];
    emotion.pausedDrawings=keep.slice(1);
    // 旧快照可能早于本机的暂停指令。只保留这些队列项仍在生效的限制。
    const stops=Array.isArray(emotion.drawingStops)?emotion.drawingStops.slice():[];
    for(const stop of Array.isArray(local.drawingStops)?local.drawingStops:[]) {
      if(!stop?.key || (stop.until && stop.until<=+now)) continue;
      if(!keep.some(d=>subjectKey(d.subject)===subjectKey(stop.key) && (Date.parse(d.started)||0)<=stop.before)) continue;
      if(!stops.some(r=>r?.key===stop.key && r.before===stop.before && r.until===stop.until)) stops.push(stop);
    }
    if(stops.length) emotion.drawingStops=stops;
  }
}

function preparePack(store, obj) {
  const checked = validatePack(obj);
  if (!checked.ok) return checked;
  const journal = path.join(store.dir, JOURNAL);
  let work;
  try {
    if (fs.existsSync(journal)) throw new Error('已有一次导入等待重启恢复');
    work = fs.mkdtempSync(path.join(store.dir, '.import-work-'));
    const files = [];
    let diaryCopies=0;
    const writes = new Map(checked.files.map(n => [n, obj.files[n]]));
    if(writes.has(WORKSHOP_FILE)) {
      // 只改写待落盘副本，保留预览和校验共用的原始解码结果。
      const home=structuredClone(readPackEntry(obj,WORKSHOP_FILE));
      if(home.topics?.some(t=>t.thread)) {
        for(const t of home.topics) if(t.thread) t.proactive=false;
        writes.set(WORKSHOP_FILE,JSON.stringify(home));
      }
      if(home.story) {
        home.story.semantic=false;
        delete home.story.revisit;
        const book=home.story.book;
        if(book) {
          // 隔离本机独立书签，同时保留随这本书迁移的压花。
          const old=book.uid;
          book.uid=require('node:crypto').randomUUID();
          for(const {mark} of home.garden?.flowers || []) {
            if(old && mark?.uid===old && book.pages[mark.page]) mark.uid=book.uid;
          }
        }
        const ids=new Set();
        for(const p of home.story.plans) if(['research','draw'].includes(p.stage)) {p.paused=true;ids.add(p.id);}
        for(const w of home.wishes) if(ids.has(w.id)) w.pausedUntil=8640000000000000;
        writes.set(WORKSHOP_FILE,JSON.stringify(home));
      }
    }
    if (writes.has('diary.json')) {
      const voices = writes.has('monologue.json') ? readPackEntry(obj,'monologue.json') : store.monologue;
      const previous=diaryFiles(store.diary || {},store.monologue);
      for (const [name,text] of diaryFiles(readPackEntry(obj,'diary.json'),voices)) {
        const target=targetPath(store.dir,name);
        if(fs.existsSync(target)) {
          const bytes=fs.readFileSync(target);
          const current=bytes.toString('utf8');
          if(current!==previous.get(name) && current!==text) {
            // 先提交同目录副本。恢复日志会随原文件一起回滚它。
            const copy=name.slice(0,-3)+'-手动编辑-'+require('node:crypto').randomUUID()+'.md';
            if(fs.existsSync(targetPath(store.dir,copy))) throw Error('日记副本已存在');
            writes.set(copy,bytes);
            diaryCopies++;
          }
        }
        writes.set(name,text);
      }
      // 只清理已备份且与旧日记完全一致的自动生成文件，保留用户手改或另建的文件。
      if (store.importBackup) for (const [name,text] of previous) {
        if (writes.has(name)) continue;
        const old = path.join(store.importBackup,name);
        if (fs.existsSync(old) && fs.readFileSync(old,'utf8') === text &&
            fs.readFileSync(targetPath(store.dir,name),'utf8') === text) writes.set(name,null);
      }
    }
    if (writes.has('emotion.json')) {
      const emotion = {...readPackEntry(obj,'emotion.json')};
      if (emotion.life?.room && typeof emotion.life.room.text !== 'string') {
        const life = {...emotion.life};
        delete life.room;
        emotion.life=life;
      }
      // 本机的尝试次数、冷却和仍生效的免打扰不能被旧快照倒退。
      const local=store.emotion || {}, now=new Date(),today=localDateKey(now);
      for(const k of ['webAutonomous','drawAutonomous']) {
        if(local[k]?.date===today) emotion[k]=local[k];
        else delete emotion[k];
      }
      for(const k of ['lastWebTry','lastDrawTry','lastProactiveTry']) {
        if(Number.isFinite(Date.parse(local[k]))) emotion[k]=local[k];
        else delete emotion[k];
      }
      if(emotion.lastDrawTry && typeof local.lastDrawSubject==='string') emotion.lastDrawSubject=local.lastDrawSubject;
      else delete emotion.lastDrawSubject;
      restoreDrawingQueue(emotion,local,now);
      const pause=Date.parse(local.contactPausedUntil);
      if(pause>+now && !(Date.parse(emotion.contactPausedUntil)>=pause))
        emotion.contactPausedUntil=local.contactPausedUntil;
      writes.set('emotion.json',JSON.stringify(emotion));
    }
    if (writes.has('usage.json')) {
      const usage = readPackEntry(obj, 'usage.json');
      const days = Object.fromEntries(Object.entries(usage.days).map(([date,day]) => [date, normalizeUsageDay(day)]));
      // 用量历史随包迁移。当天的增强额度仅属于本机，不能被旧包清零或抬高。
      const today = localDateKey(new Date());
      const local = store.usage?.extras;
      const extras = local?.date === today ? {date:today, used:local.used} : undefined;
      writes.set('usage.json', JSON.stringify({ ...usage, days, extras }));
    }
    // 包括旧版记忆包。替换近期对话前，先把接收端独有的原话放入同一笔事务的月份归档。
    if (writes.has('chat-history.json')) {
      const history = readPackEntry(obj, 'chat-history.json');
      const incoming = history.messages.slice();
      let changed = false;
      const local = store.history?.messages || [];
      const matched = matchedMessages(local,incoming);
      const occurrences = new Map(), groups = new Map();
      for (const [i,m] of local.entries()) {
        if (matched.has(i)) {
          const j = matched.get(i);
          if(m.localOnly && !incoming[j].localOnly) {
            incoming[j]={...incoming[j],localOnly:true};
            changed=true;
          }
          const fileOrigin = restoredOrigin(m,local[i-1],incoming[j]);
          if (fileOrigin !== incoming[j].fileOrigin) {
            incoming[j] = {...incoming[j],fileOrigin};
            changed = true;
          }
          // 完全相同的旧消息可能出现多次，跳过时仍要保留原有的序号。
          if (!m.archiveId) {
            const hash = digest(m);
            occurrences.set(hash,(occurrences.get(hash)||0)+1);
          }
          continue;
        }
        const block = formatRecord(m, occurrences);
        const name = '归档/' + localMonth(m.time) + '.md';
        if (!archiveLinesWithinLimit(block.text)) throw new Error(name + ' 单行超过 16 MB，已停止导入');
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(block.text);
      }
      if (changed) writes.set('chat-history.json',JSON.stringify({...history,messages:incoming}));
      for (const [name, blocks] of groups) writes.set(name, mergeArchives(writes.get(name) || '', blocks.join('')));
    }
    for (const [name, raw] of writes) {
      const target = targetPath(store.dir, name);
      const base = path.join(work, path.basename(name));
      let existed = true;
      try { fs.copyFileSync(target, base + '.old'); }
      catch (err) { if (err.code !== 'ENOENT') throw err; existed = false; }
      const value = archiveName(name) && existed ? mergeArchives(fs.readFileSync(base + '.old','utf8'), raw) : raw;
      if (value !== null) fs.writeFileSync(base + '.new', value, 'utf8');
      files.push({ name, existed, remove:value === null });
    }
    const recordPath = path.join(work, 'journal.tmp');
    fs.writeFileSync(recordPath, JSON.stringify({ folder: path.basename(work), files }), 'utf8');
    return {ok:true, work, files, written:checked.files,diaryCopies};
  } catch (err) {
    if (work) cleanWorkDir(work);
    return {ok:false,reason:'导入未完成，原数据已保留：' + err.message};
  }
}

function commitPack(store, prepared) {
  if (!prepared.ok) return prepared;
  const {work,files,written} = prepared;
  const journal = path.join(store.dir,JOURNAL);
  let started = false;
  try {
    fs.renameSync(path.join(work,'journal.tmp'), journal);
    started = true;
    for (const {name,remove} of files) {
      const target = targetPath(store.dir,name);
      if (remove) fs.unlinkSync(target);
      else fs.renameSync(path.join(work,path.basename(name)+'.new'),target);
    }
    fs.unlinkSync(journal); // 所有文件均已替换，从这一刻起使用新数据。
  } catch (err) {
    try {
      if (started) recoverImport(store.dir);
      else if (work) cleanWorkDir(work);
    } catch (restoreError) {
      store.locked = true;
      return { ok: false, partial: true, reason: '导入中断，已暂停保存。重启时将恢复原件：' + restoreError.message };
    }
    return { ok: false, reason: '导入未完成，原数据已保留：' + err.message };
  }
  cleanWorkDir(work);
  return { ok: true, written, ...(prepared.diaryCopies?{diaryCopies:prepared.diaryCopies}:{}) };
}

function applyPack(store, obj) {
  return commitPack(store,preparePack(store,obj));
}

module.exports = { PACK_FILES, MAX_PACK_BYTES, packForExport, stagePack, validatePack, applyPack, preparePack, commitPack, recoverImport, readPackEntry };
