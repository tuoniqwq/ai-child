const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { MARKER, HEADER, archiveMeta, archiveTextLine, archiveFingerprint, messageDigest, recentMarkers, includeArchiveRecord, MAX_ARCHIVE_LINE_BYTES } = require('./archive-text');
const { localDateKey } = require('./util');

const PREVIEW_CHARS = 400;
const UNKNOWN = '未知月份';
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const sessions = new WeakMap();
const HISTORY_PAGE_CHARS = 512 * 1024;
const indexes = new WeakMap();
// 大索引释放后仅留文件版本和实际月份，不持有行、聊天预览或关键词。
const catalogs = new WeakMap();
const largeRecords = new WeakMap();
function releaseHistoryCache(store) {
  // 旧游标会引用整个月的行，即使清了索引也无法释放。省内存时只保留当前浏览的那一份。
  const state = sessions.get(store);
  if (store.settings?.lowMemory && state) {
    for (const id of state.requests.keys()) if (id !== state.active) state.requests.delete(id);
  }
  indexes.delete(store);
  artworkLists.delete(store);
  largeRecords.delete(store);
}
function localMonth(time, fallback = UNKNOWN) {
  const d = time ? new Date(time) : null;
  return d && Number.isFinite(d.getTime()) ? localDateKey(d).slice(0, 7) : fallback;
}

async function archiveDir(store) {
  const root = await fs.promises.realpath(store.dir);
  const dir = path.join(root, '归档');
  try {
    if (await fs.promises.realpath(dir) !== dir || !(await fs.promises.lstat(dir)).isDirectory()) {
      throw new Error('聊天归档目录不是数据目录里的普通文件夹');
    }
    return dir;
  } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

async function archiveNames(store, knownDir) {
  const dir = knownDir || await archiveDir(store);
  if (!dir) return [];
  return (await fs.promises.readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && e.name.endsWith('.md'))
    .map(e => e.name.slice(0,-3)).filter(m => m === UNKNOWN || MONTH.test(m)).sort();
}

async function openMonth(store, month, knownDir) {
  const dir = knownDir || await archiveDir(store);
  if (!dir) return null;
  const filename = path.join(dir, month + '.md');
  let handle;
  try {
    const stat = await fs.promises.lstat(filename);
    if (!stat.isFile()) throw new Error('这份聊天归档不是普通文件');
    handle = await fs.promises.open(filename, 'r');
    const opened = await handle.stat();
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || await fs.promises.realpath(filename) !== filename) {
      throw new Error('聊天归档位置已变动，请重新打开历史记录');
    }
    return { handle, stat: opened };
  } catch (err) {
    if (handle) await handle.close();
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Byte offsets survive UTF-8, LF/CRLF, and multibyte characters spanning disk reads.
async function* lines(handle, start, end) {
  let pieces = [], length = 0, pos = start, lineStart = start;
  while (pos < end) {
    const buf = Buffer.allocUnsafe(Math.min(65536, end - pos));
    const { bytesRead: n } = await handle.read(buf, 0, buf.length, pos);
    if (!n) throw new Error('归档已变动，请重新打开历史记录');
    let i = 0;
    while (i < n) {
      const lf = buf.subarray(0, n).indexOf(10, i);
      const stop = lf < 0 ? n : lf;
      const fragment = buf.subarray(i, stop);
      length += fragment.length;
      if (length > MAX_ARCHIVE_LINE_BYTES) {
        const err = new Error('归档中有一行超过 16 MB，请用文本编辑器打开该月归档');
        err.code = 'ARCHIVE_LINE_TOO_LONG';
        throw err;
      }
      pieces.push(fragment);
      if (lf < 0) break;
      yield { pos: lineStart, text: (pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, length)).toString('utf8').replace(/\r$/, '') };
      lineStart = pos + lf + 1;
      pieces = []; length = 0; i = lf + 1;
    }
    pos += n;
  }
  if (pieces.length) yield { pos: lineStart, text: Buffer.concat(pieces, length).toString('utf8').replace(/\r$/, '') };
}

// Old archives delimit by a localized header. Once a modern marker appears, header-like
// lines inside the message are ordinary content. Unrecognized preamble is kept as text.
async function* records(handle, start, end, modern, indexOnly, previews = false) {
  let current;
  for await (const line of lines(handle, start, end)) {
    const mark = MARKER.exec(line.text);
    const oldHeader = !modern && HEADER.test(line.text);
    if (mark || oldHeader || !current) {
      if (current) yield current;
      if (mark) modern = true;
      current = { pos: line.pos, modern, mark, body: [] };
      if (mark) continue;
    }
    if (current.mark && !current.body.length && !current.meta) {
      current.meta = archiveMeta(line.text);
      if (current.meta) continue;
    }
    if (indexOnly && /^(?:附件《[^\n]*》(?:（节选）)?\s*$)/u.test(line.text)) current.attachment=true;
    if (previews && !current.previewDone && !current.meta?.localOnly) {
      const head = !current.body.length ? HEADER.exec(line.text) : null;
      if (!current.body.length && head?.[2] !== '他') current.previewDone = true;
      else {
        const raw = head ? head[3] : line.text;
        const part = current.meta ? archiveTextLine(raw,PREVIEW_CHARS) : raw.slice(0,PREVIEW_CHARS);
        const preview = (current.preview === undefined ? '' : current.preview+'\n') + part;
        const boundary = current.meta?.textLength;
        const userText = Number.isSafeInteger(boundary) && boundary >= 0
          ? preview.slice(0,boundary) : preview.split('附件《',1)[0];
        current.preview = userText.slice(0,PREVIEW_CHARS);
        current.previewDone = current.preview.length >= PREVIEW_CHARS || userText.length < preview.length;
      }
    }
    if (!indexOnly || !current.body.length) current.body.push(indexOnly ? line.text.slice(0, 256) : line.text);
    else if (modern) { current.penultimate = current.last; current.last = line.text.slice(0,256); }
  }
  if (current) yield current;
}

function decodeRecord(record) {
  const header = HEADER.exec(record.body[0] || '');
  if (!header) {
    const raw = record.mark ? [record.mark[0], ...record.body] : record.body;
    return { role: 'note', content: raw.join('\n'), time: '' };
  }
  const body = record.body.slice(1);
  const item = { role: header[2] === '他' ? 'user' : 'assistant', time: '', content: '' };
  if (record.meta) {
    rememberTextLength(item,record.meta);
    if (record.meta.localOnly) item.localOnly=true;
    if (record.meta.fromFile) item.fileOrigin='unknown';
    if (typeof record.meta.archiveId === 'string' && record.meta.archiveId.length <= 100) item.archiveId = record.meta.archiveId;
    if (record.meta.time && Number.isFinite(Date.parse(record.meta.time))) item.time = record.meta.time;
    else if (header[1]) item.timeLabel = header[1];
    if (/^图片[/\\][^/\\:\x00-\x1f]+\.(?:png|jpe?g|webp|gif)$/i.test(record.meta.image) && !record.meta.image.includes('..')) {
      item.image = record.meta.image;
      if (item.role === 'assistant' && record.meta.subject) item.drawingSubject = record.meta.subject;
    }
    item.content = [header[3], ...body].map(line => archiveTextLine(line)).join('\n');
    return item;
  }
  if (header[1]) {
    const t = new Date(header[1]);
    if (Number.isFinite(t.getTime())) item.time = t.toISOString();
    else item.timeLabel = header[1];
  }
  const image = record.mark && /^  图片：(图片[/\\][^/\\:\x00-\x1f]+\.(?:png|jpe?g|webp|gif))$/i.exec(body.at(-1) || '');
  if (image && !image[1].includes('..')) {
    item.image = image[1]; body.pop();
    if (item.role === 'assistant' && body.at(-1)?.startsWith('  画题：')) item.drawingSubject = body.pop().slice(5);
  }
  item.content = [header[3], ...body].join('\n');
  return item;
}

const loading = new WeakMap();
const artworkLists = new WeakMap();

async function readIndexPage(store, name, dir, request) {
  const file = await openMonth(store, name, dir);
  if (!file) return;
  try {
    const key = archiveFingerprint(file.stat);
    request.started = true;
    const {previews} = request;
    const rows = [], byMonth = new Map(), artworks = [], users = previews ? [] : null;
    let afterAttachment=false;
    for await (const r of records(file.handle, 0, file.stat.size, false, true, previews)) {
      const header = HEADER.exec(r.body[0] || '');
      const time = r.meta ? r.meta.time : header?.[1] || '';
      if (rows.length) rows[rows.length-1].end = r.pos;
      const row = { name, key, start:r.pos, end:file.stat.size, modern:r.modern, marker:r.mark?.[0],
        month:localMonth(time, name), timestamp:Date.parse(time) };
      if (r.preview?.trim()) users.push({text:r.preview.trim(), timestamp:row.timestamp, id:r.meta?.archiveId});
      if (header && typeof r.meta?.archiveId === 'string') row.archiveId = r.meta.archiveId;
      if (header?.[2] === '我' && !row.archiveId) row.preview = archiveTextLine(header[3]).trim().slice(0, 100);
      if (header?.[2] === '我' && (r.meta?.image || r.last?.startsWith('  图片：'))) {
        const body = r.meta ? r.body : [...r.body, ...(r.penultimate?.startsWith('  画题：') ? [r.penultimate] : []), r.last];
        const art = decodeRecord({ ...r, body });
        if(afterAttachment) art.fileOrigin='unknown';
        if (art.image) artworks.push(art);
      }
      afterAttachment=header?.[2]==='他' && (r.attachment || /^附件《[^]*》(?:（节选）)?$/.test(header[3]));
      rows.push(row);
      // 旧月档可能跨本地月份，按消息时间分组一次，翻页时复用。
      if (!byMonth.has(row.month)) byMonth.set(row.month, []);
      byMonth.get(row.month).push(row);
    }
    return { key, rows, byMonth, artworks, users };
  } finally { await file.handle.close(); }
}

// 同一文件版本共用一次解析。带预览的结果也可满足普通翻页。
function loadIndexPage(store, name, dir, key, previews) {
  let tasks = loading.get(store);
  if (!tasks) { tasks = new Map(); loading.set(store,tasks); }
  const id = name + ':' + key;
  const active = tasks.get(id);
  if (active && (!previews || active.previews || !active.started)) {
    active.previews ||= previews;
    return active.task;
  }
  const request = {previews};
  const task = readIndexPage(store,name,dir,request).finally(() => {
    if (tasks.get(id)?.task === task) tasks.delete(id);
  });
  request.task = task;
  tasks.set(id,request);
  return task;
}

// 历史列表需要所有月份。回忆从新到旧逐月取，分数已满时不再打开更早的文件。
async function* archivePages(store, selectedMonths, errors = new Map(), previews = false, options = {}) {
  let cache = indexes.get(store);
  if (!cache) { cache = new Map(); indexes.set(store, cache); }
  let catalog=catalogs.get(store);
  if(!catalog) { catalog=new Map(); catalogs.set(store,catalog); }
  const dir = await archiveDir(store);
  const names = dir ? await archiveNames(store, dir) : [];
  const present = new Set(names);
  for (const name of cache.keys()) if (!present.has(name)) cache.delete(name);
  for(const name of catalog.keys()) if(!present.has(name)) catalog.delete(name);
  if(options.newestFirst) names.reverse();
  for (const name of names) {
    if (selectedMonths && !selectedMonths.has(name)) continue;
    let key;
    try {
      const stat = await fs.promises.lstat(path.join(dir, name + '.md'));
      key = archiveFingerprint(stat);
      const known=catalog.get(name);
      if(known?.key===key) {
        if(options.month && !known.months.has(options.month)) continue;
        if(options.list) { yield {byMonth:known.months}; continue; }
      }
      let page = cache.get(name);
      if (page?.key === key && (page.error || (previews ? page.users : options.artworks || page.rows))) {
        if (page.error) errors.set(name, page.error);
        else yield page;
        continue;
      }
      page = await loadIndexPage(store,name,dir,key,previews);
      if (page) {
        catalog.set(name,{key:page.key,months:new Set(page.byMonth.keys())});
        const current = cache.get(name);
        if (store.settings?.lowMemory) {
          // 月份、相册和回忆都不需要留住逐行偏移。翻页游标单独保存当前月，换月时按需重读。
          const prior=current?.key===page.key ? current : null;
          cache.set(name,{key:page.key,artworks:prior?.artworks || page.artworks,users:page.users || prior?.users});
        } else if (current?.key !== page.key || !current.rows || !current.users) cache.set(name,page);
        if (!options.month || page.byMonth.has(options.month)) yield page;
      }
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      const error = name + ' 的聊天归档暂时无法读取。' + err.message;
      if (key && err.code === 'ARCHIVE_LINE_TOO_LONG') cache.set(name, { key, error });
      errors.set(name, error);
    }
  }
}
async function archiveIndex(store, selectedMonths, errors, previews, options) {
  const result=[];
  for await(const page of archivePages(store,selectedMonths,errors,previews,options)) result.push(page);
  return result;
}

async function listHistoryMonths(store) {
  const months = new Set(store.history.messages.filter(Boolean).map(m => localMonth(m.time)));
  const errors = new Map();
  const previews = !store.settings?.lowMemory && require('./comfort').canUse(store,'recall');
  for await(const {byMonth} of archivePages(store,null,errors,previews,{list:true}))
    for(const month of byMonth.keys()) months.add(month);
  for (const month of errors.keys()) months.add(month);
  const unknown = months.delete(UNKNOWN);
  return [...months].sort().reverse().concat(unknown ? [UNKNOWN] : []);
}

// 日历需要正文边界，历史分页仍返回原有的可枚举字段。
function rememberTextLength(item,meta) {
  if(Number.isSafeInteger(meta.textLength) && meta.textLength>=0)
    Object.defineProperty(item,'textLength',{value:meta.textLength});
}

function recentMessage(m) {
  const item = { role: m.role === 'user' ? 'user' : 'assistant', time: m.time || '', content: String(m.content ?? '') };
  rememberTextLength(item,m);
  if (typeof m.image === 'string') item.image = m.image;
  if (typeof m.archiveId === 'string') item.archiveId = m.archiveId;
  return item;
}

async function readArchivedMessage(store, row, files) {
  let file = files.get(row.name);
  if (!file) {
    file = await openMonth(store, row.name);
    if (file) files.set(row.name, file);
    if (!file || archiveFingerprint(file.stat) !== row.key) throw new Error('聊天归档已更新，请重新选择月份');
  }
  const cached = largeRecords.get(store);
  if (cached?.row === row) return cached.item;
  for await (const record of records(file.handle, row.start, row.end, row.modern, false)) {
    const item = decodeRecord(record);
    if (item.content.length > HISTORY_PAGE_CHARS && item.content.length <= MAX_ARCHIVE_LINE_BYTES) {
      largeRecords.set(store, {row,item});
    }
    return item;
  }
  throw new Error('聊天归档已更新，请重新选择月份');
}

// 旧版标记包含取消时间等状态。只有编号相同且标记不同，才回读完整正文核对。
async function historyMarkers(store, recent, pages, month) {
  const seen = recentMarkers(recent);
  const ids = new Set(recent.map(m=>m.archiveId).filter(Boolean));
  const files = new Map();
  async function contentMarker(row) {
    if (!row.contentMarker) {
      const item = await readArchivedMessage(store,row,files);
      row.contentMarker = row.marker.replace(MARKER,(_all,_hash,n) =>
        '<!-- ai-child:' + messageDigest(item) + ':' + n + ' -->');
    }
    return row.contentMarker;
  }
  try {
    for (const page of pages || await archiveIndex(store)) {
      const first = new Map(), versions = new Set();
      const rows = month ? page.byMonth.get(month) || [] : page.rows;
      for (const row of rows) {
        if (!row.archiveId || !row.marker || seen.has(row.marker)) continue;
        const earlier = first.get(row.archiveId);
        if (!earlier) first.set(row.archiveId,row);
        if (!earlier && !ids.has(row.archiveId)) continue;
        if (earlier?.marker === row.marker) continue; // 相同标记由 includeArchiveRecord 按出现顺序处理
        if (earlier) versions.add(await contentMarker(earlier));
        const marker = await contentMarker(row);
        if (seen.has(marker) || versions.has(marker)) seen.add(row.marker);
        versions.add(marker);
      }
    }
  } finally { await Promise.all([...files.values()].map(file=>file.handle.close())); }
  return seen;
}

async function monthRows(store,month) {
  const errors = new Map();
  const archives = await archiveIndex(store,null,errors,false,{month});
  const recent = store.history.messages.filter(m => m && localMonth(m.time) === month);
  const seen = await historyMarkers(store,recent,archives,month);
  const rows = [];
  for (const {byMonth} of archives) for (const row of byMonth.get(month) || []) {
    if (includeArchiveRecord(row.marker, seen)) rows.push(row);
  }
  for (const m of recent) rows.push({ item:recentMessage(m), timestamp:Date.parse(m.time) });
  return {rows,errors};
}

// 只查对应月份的同一时间戳，最终由调用方再核对原文摘要。
async function archivedQuote(store,at,match) {
  const month=localMonth(at);
  if(month===UNKNOWN) return '';
  const files=new Map(), errors=new Map();
  try {
    for(const page of await archiveIndex(store,null,errors,false,{month})) {
      for(const row of page.byMonth.get(month)||[]) {
        if(row.timestamp!==Date.parse(at)) continue;
        const excerpt=match(await readArchivedMessage(store,row,files));
        if(excerpt) return excerpt;
      }
    }
    if(errors.has(month)) throw Error('旧记录暂时读不到');
    return '';
  } finally { await Promise.all([...files.values()].map(f=>f.handle.close())); }
}

// 按天翻看的预览独立于历史窗口的翻页游标，不把整月正文传给界面。
async function dayPreview(store,day) {
  if(!require('./util').validCalendarDay(day)) throw Error('请选择日期');
  const month=day.slice(0,7), {rows,errors}=await monthRows(store,month);
  const matches=rows.filter(r=>Number.isFinite(r.timestamp) && localDateKey(new Date(r.timestamp))===day)
    .sort((a,b)=>a.timestamp-b.timestamp);
  const files=new Map(), lines=[];
  try {
    for(const r of matches.slice(-12)) {
      const m=r.item || await readArchivedMessage(store,r,files);
      const text=(m.textLength>=0 ? m.content.slice(0,m.textLength) : m.content.split(/(?:^|\n)附件《/u,1)[0]).trimEnd().slice(0,140);
      lines.push({time:m.time,role:m.role,text:text || (m.image?'（图片）':'（附件）')});
    }
  } finally {await Promise.all([...files.values()].map(f=>f.handle.close()));}
  return {count:matches.length,lines,warning:errors.get(month)||''};
}

async function readHistoryPage(store, month, cursor = null, limit = 50, includeIds = false) {
  if (typeof month !== 'string' || !(month === UNKNOWN || MONTH.test(month))) throw new Error('历史月份无效');
  const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 50));
  let session;
  let state = sessions.get(store);
  if (!state) { state = {requests:new Map()}; sessions.set(store,state); }
  const {requests} = state;
  let before;
  let offset = null;
  if (cursor == null) {
    // 按打开顺序确定当前月份，避免较慢的旧请求挤掉刚切换到的新月份。
    const id = state.active = randomUUID();
    const {rows,errors}=await monthRows(store,month);
    if (errors.has(month) && !rows.length) throw new Error(errors.get(month));
    // 旧归档的时间只有秒。保留相同时间的原顺序；未知时间同样保留。
    const order = row => Number.isFinite(row.timestamp) ? row.timestamp : -Infinity;
    rows.sort((a,b) => order(a) - order(b));
    session = { id, month, rows, warning:errors.get(month) };
    if (!store.settings?.lowMemory || state.active === id) {
      if (store.settings?.lowMemory) requests.clear();
      requests.set(id,session);
      while (requests.size > 6) requests.delete(requests.keys().next().value);
    }
    before = rows.length;
  } else {
    const hit = typeof cursor === 'string' && /^([0-9a-f-]{36})\.(\d+)(?:\.(\d+))?$/.exec(cursor);
    session = hit && requests.get(hit[1]);
    if (!session || month !== session.month) throw new Error('历史列表已刷新，请重新选择月份');
    state.active = session.id;
    before = Number(hit[2]);
    offset = hit[3] !== undefined ? Number(hit[3]) : null;
    if (!Number.isSafeInteger(before) || before > session.rows.length) throw new Error('历史页码无效');
    if (offset !== null && (!before || !Number.isSafeInteger(offset))) throw new Error('历史页码无效');
  }
  const files = new Map(), messages = [];
  let chars = 0;
  try {
    while (before && messages.length < pageSize && chars < HISTORY_PAGE_CHARS) {
      const row = session.rows[before - 1];
      const item = row.item || await readArchivedMessage(store,row,files);
      const end = offset ?? item.content.length;
      if (end > item.content.length) throw new Error('历史页码无效');
      if (end + chars > HISTORY_PAGE_CHARS && chars) break;
      let start = Math.max(0, end - HISTORY_PAGE_CHARS);
      if (start && /[\udc00-\udfff]/u.test(item.content[start])) start++;
      const hideId = !includeIds && item.archiveId !== undefined;
      const piece = start || offset !== null || hideId ? { ...item, content:item.content.slice(start,end) } : item;
      if (offset !== null) delete piece.image;
      if (hideId) delete piece.archiveId;
      messages.push(piece);
      chars += piece.content.length;
      if (start) {
        offset = start;
        break;
      }
      before--;
      offset = null;
    }
    return { messages:messages.reverse(), nextCursor: before ? session.id + '.' + before + (offset === null ? '' : '.' + offset) : null,
      ...(session.warning ? { warning:session.warning } : {}) };
  } finally { await Promise.all([...files.values()].map(file => file.handle.close())); }
}

async function archivedArtworks(store,errors,ordered=true) {
  const pages = [];
  // 排序缓存只引用画作数组，避免相册间接保留整份聊天索引。
  for await (const page of archivePages(store,null,errors,false,{artworks:true})) pages.push(page.artworks);
  const previous = artworkLists.get(store);
  if (previous && pages.length === previous.pages.length && pages.every((p,i)=>p === previous.pages[i])) {
    return previous.list;
  }
  const list = pages.flat();
  if(!ordered) return list;
  list.sort((a,b) => Date.parse(a.time) - Date.parse(b.time));
  artworkLists.set(store,{pages,list});
  return list;
}

async function locateHistoryMessage(store, note) {
  if (typeof note?.id !== 'string' || note.id.length > 100) return null;
  const exact = store.history.messages.find(item => item?.archiveId === note.id);
  if (exact) return { month:localMonth(exact.time), time:exact.time };
  const stamp = Date.parse(note.time);
  const text = typeof note.text === 'string' ? note.text.trim().slice(0,100) : '';
  let match;
  for await (const {rows} of archivePages(store)) for (const row of rows) {
    if (row.archiveId === note.id) return { month:row.month, time:note.time };
    if (text && row.preview && (row.preview.startsWith(text) || text.startsWith(row.preview + '\n')) &&
        (!Number.isFinite(stamp) || row.timestamp === stamp) && (!match || row.timestamp >= match.timestamp)) match = row;
  }
  if (match) return { month:match.month, time:Number.isFinite(match.timestamp) ? new Date(match.timestamp).toISOString() : '' };
  return null;
}

async function archiveActivityDays(store, days) {
  const wanted = new Set(days);
  const months = new Set();
  for (const day of wanted) {
    // 兼容旧版按 UTC 写入的月档。月初、月末的本地活动可能在相邻文件。
    for (const offset of [-1,0,1]) {
      const date = new Date(day + 'T12:00:00');
      date.setDate(date.getDate() + offset);
      months.add(localMonth(date));
    }
  }
  const found = new Set(), errors = new Map();
  for await (const {rows} of archivePages(store, months, errors)) {
    for (const row of rows) {
      if (!Number.isFinite(row.timestamp)) continue;
      const day = localDateKey(new Date(row.timestamp));
      if (wanted.has(day)) found.add(day);
    }
  }
  // 读不到归档不等于那几天没有互动。留到下次启动再补，避免永久写入错误占位。
  if (errors.size) throw Error('部分聊天归档暂时读不到，已暂缓补日记');
  return found;
}
// 每个月按需记住最近 32 个关键词的命中位置。文件版本变化时随当月索引一起失效。
function keywordScores(page, words) {
  const {users} = page;
  const index = page.keywords ||= new Map();
  let scores = null;
  for (const word of words) {
    let hits = index.get(word);
    if (hits===undefined) {
      // 大部分关键词在整个月里都没出现，缓存空结果即可。
      hits = null;
      for (let i=0; i<users.length; i++) {
        const item = users[i];
        if ((item.lower ??= item.text.toLowerCase()).includes(word)) {
          hits ??= new Uint8Array(users.length);
          hits[i] = 1;
        }
      }
      if (index.size >= 32) index.delete(index.keys().next().value);
    } else index.delete(word);
    index.set(word,hits);
    if (!hits) continue;
    scores ??= new Uint8Array(users.length);
    for (let i=0; i<hits.length; i++) scores[i] += hits[i];
  }
  return scores;
}

async function recallArchive(store, query, included = store._chatWindow?.('')?.included || new Set()) {
  const {recallWords}=require('./prompt');
  const words=recallWords(String(query).slice(0,120)).slice(0,24);
  if (!words.length) return [];
  const best=[], now=Date.now();
  const seen = new Set();
  function consider(text,time,score) {
    if (!text || !Number.isFinite(time) || time>now || seen.has(text)) return;
    if (score === undefined) {
      const lower=text.toLowerCase();
      score=words.reduce((n,w)=>n+Number(lower.includes(w)),0);
    }
    if (!score || best.length===4 && score<=best[3].score) return;
    seen.add(text);
    best.push({score,text,date:localDateKey(new Date(time))});
    best.sort((a,b)=>b.score-a.score);
    if(best.length>4) best.pop();
  }
  const includedIds = new Set([...included].map(item=>item.archiveId).filter(Boolean));
  const full = () => best.length === 4 && best[3].score === words.length;
  for (let i=store.history.messages.length-1; i>=0 && !full(); i--) {
    const item = store.history.messages[i];
    if (item.role==='user' && !item.localOnly && !included.has(item) && !includedIds.has(item.archiveId)) {
      const text = String(item.content || '').slice(0,PREVIEW_CHARS);
      const preview = Number.isSafeInteger(item.textLength) && item.textLength >= 0
        ? text.slice(0,item.textLength) : text.split('附件《',1)[0];
      consider(preview.trim(),Date.parse(item.time));
    }
  }
  if (!full()) for await (const page of archivePages(store,null,undefined,true,{newestFirst:true})) {
    const {users} = page;
    const indexed = !store.settings?.lowMemory && users.length >= 128;
    const scores = indexed ? keywordScores(page,words) : null;
    if (indexed && !scores) continue;
    for (let i=users.length-1; i>=0 && !full(); i--) {
      if (scores && !scores[i]) continue;
      const item = users[i];
      if (!includedIds.has(item.id)) consider(item.text,item.timestamp,scores?.[i]);
    }
    if (full()) break;
  }
  return best.map(item=>item.date+' '+JSON.stringify(item.text));
}
module.exports = { archivedQuote, dayPreview, historyMarkers, recallArchive, listHistoryMonths, readHistoryPage, localMonth, archivedArtworks, archiveActivityDays, locateHistoryMessage, releaseHistoryCache };
