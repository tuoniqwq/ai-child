const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { readPackEntry, validatePack, MAX_PACK_BYTES, preparePack } = require('./pack');
const { archiveName, archiveTextLine, archiveMeta, MARKER, HEADER } = require('./archive-text');
const { localDateKey } = require('./util');
const { runBackup } = require('./backup');

// 扫一遍包里的记忆/设定，看有没有"忽略之前的指示"这类诱导（不拦，只提示）
const SUSPICIOUS = [
  /忽略(之前|以上|前面|所有)的?\s*(设定|指示|提示|规则|指令)/,
  /ignore\s+(all\s+)?(previous|above)\s+(instructions?|prompts?)/i,
  /(系统提示|system\s*prompt)/i,
  /(把|将).{0,6}(钥匙|api\s*key|密钥).{0,8}(发|传|告诉|给)/i,
  /你现在是|from now on you are/i
];

// 会被拼进提示词的文件都在这里查：以前只查了 3 个，日记/独白/聊天/承诺是盲区
function* lifeTexts(emotion) {
  const life=emotion.life || {};
  for(const key of ['thought','interest','mood','growth','dream','room','question','pursuit']) yield life[key]?.text;
  for(const key of ['interests','opinions','collection','revisits']) {
    if(!Array.isArray(life[key])) continue;
    for(const row of life[key]) {
      yield row?.text;
      if(key==='opinions') yield row?.why;
    }
  }
}
const SUSPICIOUS_TARGETS = [
  { file: 'emotion.json', pick: lifeTexts },
  { file: 'reminders.json', pick: d => d.items.map(r=>r.text) },
  { file: 'memory.json', pick: d => [d.summary, ...d.facts.map(f => f.content), ...(d.events || []).map(e => e.text)] },
  {
    file: 'persona.json',
    pick: d => [d.name, ...(Array.isArray(d.traits) ? d.traits : []), d.speechStyle, d.selfNote]
  },
  { file: 'profile.json', pick: d => d.notes || [] },
  { file: 'diary.json', pick: d => d.entries.flatMap(e => [e.title, e.content, e.innerVoice]) },
  { file: 'monologue.json', pick: d => (d.items || []).map(i => i && i.text) },
  { file: 'chat-history.json', pick: d => d.messages.flatMap(m=>[m.content,m.drawingSubject]) },
  { file: 'promises.json', pick: d => (d.items || []).map(p => p && p.text) },
  { file: 'workshop.json', pick: d => [
    ...d.wishes.map(w=>w.subject), ...(d.topics || []).map(t=>t.text),
    ...(d.story?.plans || []).map(p=>p.subject),
    ...(d.story?.snapshots || []).flatMap(t=>[t.saying,t.growth,t.traits,t.style])
  ] }
];

function suspiciousLines(obj) {
  const out = [];
  const files = (obj && obj.files) || {};
  function check(name,text) {
    if(typeof text!=='string') return false;
    const line = text;
    if (line && SUSPICIOUS.some(re => re.test(line))) out.push(name + '：' + line.slice(0, 50));
    return out.length >= 20;
  }
  for (const t of SUSPICIOUS_TARGETS) {
    const raw = files[t.file];
    if (!raw) continue;
    let data;
    try { data = readPackEntry(obj, t.file); } catch (e) { continue; } // 结构坏的三步校验已经拒了
    for (const text of t.pick(data || {})) {
      if (check(t.file,text)) return out;
    }
  }
  // 月份归档也会被回忆检索。先还原原话，避免漏掉带回车的编码行。
  for (const [name,raw] of Object.entries(files)) {
    if (!archiveName(name)) continue;
    for (const [part] of raw.matchAll(/[^\n]+/g)) {
      const line = part.replace(/\r$/, '');
      if (MARKER.test(line)) continue;
      const meta = archiveMeta(line);
      const text = meta ? meta.subject : archiveTextLine(HEADER.exec(line)?.[3] ?? line);
      if (check(name,text)) return out;
    }
  }
  return out;
}

function readBytes(file) {
  const fd = fs.openSync(file,'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('选中的不是文件');
    if (st.size > MAX_PACK_BYTES) throw new Error('这个包太大了，最多 50 MB');
    const bytes = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd,bytes,offset,st.size-offset,null);
      if (!n) throw new Error('文件已变化，请重新选择');
      offset += n;
    }
    if (fs.fstatSync(fd).size !== st.size) throw new Error('文件已变化，请重新选择');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function snapshot(dir,name) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

// 确认前只返回提示和摘要。确认后重新核对原始字节，避免跨进程传递或长期持有整包。
function runImportJob({file,digest,store,disableTopics},deps = {}) {
  let bytes, obj;
  try { bytes = readBytes(file); }
  catch (err) { return {ok:false,reason:'读不了这个文件：' + err.message}; }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (store && digest !== hash) return {ok:false,reason:'确认期间记忆包已变化，请重新选择'};
  try { obj = JSON.parse(bytes.toString('utf8')); }
  catch { return {ok:false,reason:'这个文件不是 JSON（或者坏了）'}; }
  const checked = validatePack(obj);
  if (!checked.ok) return checked;
  const workshop = obj.files['workshop.json'] && readPackEntry(obj,'workshop.json');
  if (!store) return {
    ok:true, files:checked.files, digest:hash, warnings:suspiciousLines(obj),
    proactive:!!workshop?.topics?.some(topic => topic.proactive)
  };
  if (disableTopics && workshop?.topics) {
    workshop.topics = workshop.topics.map(topic => ({...topic,proactive:false}));
    obj.files['workshop.json'] = JSON.stringify(workshop);
  }
  const b = (deps.runBackup || runBackup)(store, localDateKey(new Date()), console.log, {overwrite:true,beforeImport:true});
  if (!b.ok) return {ok:false,reason:'备份失败，为了安全没有导入：' + (b.reason || '未知')};
  if (b.dest) {
    store.importBackup = b.dest;
    if (checked.files.includes('emotion.json')) store.emotion = snapshot(b.dest,'emotion.json');
    if (checked.files.includes('chat-history.json')) store.history = snapshot(b.dest,'chat-history.json');
    if (checked.files.includes('diary.json')) {
      store.diary = snapshot(b.dest,'diary.json');
      store.monologue = snapshot(b.dest,'monologue.json');
    }
  }
  return (deps.applyPack || preparePack)(store,obj);
}

module.exports = { runImportJob };
