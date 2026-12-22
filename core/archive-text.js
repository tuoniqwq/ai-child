const { createHash } = require('crypto');

const archiveName = name => typeof name === 'string' && /^归档\/(?:\d{4}-(?:0[1-9]|1[0-2])|未知月份)\.md$/u.test(name);
const MARKER = /^<!-- ai-child:([a-f0-9]{64}):(\d+) -->$/;
const HEADER = /^- (.{0,100}?) ([他我])：(.*)$/s;
const META = /^<!-- ai-child-meta:([A-Za-z0-9_-]{1,2048}) -->$/;
const ESCAPED = /^<!-- ai-child-text:([A-Za-z0-9_-]+) -->$/;
const MAX_ARCHIVE_LINE_BYTES = 16 * 1024 * 1024;
const digest = m => createHash('sha256').update(JSON.stringify(m)).digest('hex');
const encode = value => Buffer.from(value, 'utf8').toString('base64url');
const decode = value => Buffer.from(value, 'base64url').toString('utf8');

function archiveMeta(line) {
  const match = META.exec(line);
  if (!match) return null;
  try {
    const meta = JSON.parse(decode(match[1]));
    if (meta && typeof meta.time === 'string' && typeof meta.image === 'string' && typeof meta.subject === 'string') return meta;
  } catch { /* 旧归档中的普通文字保留为正文。 */ }
  return null;
}

function escapeTextLine(line) {
  return MARKER.test(line) || line.startsWith('<!-- ai-child-text:') || line.includes('\r')
    ? '<!-- ai-child-text:' + encode(line) + ' -->' : line;
}

function archiveTextLine(line, limit) {
  const mark = ESCAPED.exec(line);
  if (limit === undefined) return mark ? decode(mark[1]) : line;
  // 每个 UTF-16 单元至多对应 3 个 UTF-8 字节。先识别完整标记，再只解码预览需要的部分。
  return (mark ? decode(mark[1].slice(0,limit*4)) : line).slice(0,limit);
}

function archiveFingerprint(st) { return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':'); }

// 有编号时只按身份和可见内容区分版本。取消状态、来源和对象字段顺序不影响正文。
function messageDigest(m, identity = m.archiveId) {
  if (typeof identity !== 'number' && (typeof identity !== 'string' || !identity)) return digest(m);
  return digest([identity,m.role,m.content,m.image || '',m.drawingSubject || '']);
}

function recordMarker(msg, occurrences) {
  const hash = messageDigest(msg);
  const sequence = (occurrences.get(hash) || 0) + 1;
  occurrences.set(hash, sequence);
  return '<!-- ai-child:' + hash + ':' + sequence + ' -->';
}

function recentMarkers(messages) {
  const occurrences = new Map();
  return new Set(messages.map(m => recordMarker(m, occurrences)));
}

function includeArchiveRecord(marker, seen) {
  if (!marker) return true;
  if (seen.has(marker)) return false;
  seen.add(marker);
  return true;
}

// 归档使用孩子自述的“他/我”，聊天导出统一按用户视角显示。
function chatHeader(when, role) {
  return '**' + (role === 'user' ? '我' : '它') + '**（' + when + '）：';
}

function chatImage(image, subject, newline = '\n') {
  if (!image) return '';
  return (subject ? '  画题：' + subject + newline : '') + '  图片：' + image + newline;
}

function exportLine(line, newline, modern) {
  const header = HEADER.exec(line);
  if (!header) return modern ? archiveTextLine(line) : line;
  const body = modern ? archiveTextLine(header[3]) : header[3];
  return chatHeader(header[1], header[2] === '他' ? 'user' : 'assistant') + newline + body;
}

function archiveExportText(text, seen) {
  const markers = text.matchAll(/^(<!-- ai-child:[a-f0-9]{64}:\d+ -->)\r?\n/gm);
  const chunks = [];
  let start = 0, include = true, marked = false;
  const append = end => {
    if (!include) return;
    const chunk = text.slice(start, end);
    const newline = chunk.match(/\r?\n/);
    const meta = marked && newline && archiveMeta(chunk.slice(0, newline.index));
    if (!meta) {
      chunks.push(chunk.replace(/^- .{0,100}? [他我]：[^\r\n]*/gm,line => exportLine(line, newline?.[0] || '\n', false)));
      return;
    }
    const content = chunk.slice(newline.index + newline[0].length);
    const lines = content.split(/\r?\n/);
    lines[0] = exportLine(lines[0],newline[0],true);
    for (let i = 1; i < lines.length; i++) lines[i] = archiveTextLine(lines[i]);
    if (meta.image && lines.at(-1) === '') {
      lines.pop();
      lines.push(chatImage(meta.image,meta.subject,newline[0]));
    }
    chunks.push(lines.join(newline[0]));
  };
  for (const match of markers) {
    append(match.index);
    include = includeArchiveRecord(match[1], seen);
    start = match.index + match[0].length;
    marked = true;
  }
  append(text.length);
  return chunks.join('');
}

async function* archiveExportBlocks(chunks, seen) {
  let partial = [];
  let include = true, expectingMeta = false, firstBody = false, meta = null, newline = '', lastEnded = false;
  function* emit(line, ending) {
    if (ending && MARKER.test(line)) {
      if (meta?.image && lastEnded) {
        yield chatImage(meta.image,meta.subject,newline);
      }
      include = includeArchiveRecord(line, seen);
      expectingMeta = include;
      meta = null;
      lastEnded = false;
      return;
    }
    if (!include) return;
    if (expectingMeta) {
      expectingMeta = false;
      meta = ending ? archiveMeta(line) : null;
      if (meta) {
        newline = ending;
        firstBody = true;
        lastEnded = true;
        return;
      }
    }
    lastEnded = !!ending;
    if (!meta) { yield exportLine(line,ending || '\n',false) + ending; return; }
    const content = firstBody ? exportLine(line,newline,true) : archiveTextLine(line);
    firstBody = false;
    yield content + (ending ? newline : '');
  }
  for await (const chunk of chunks) {
    let start = 0;
    for (let end; (end = chunk.indexOf('\n', start)) >= 0; start = end + 1) {
      const tail = chunk.slice(start,end);
      const line = partial.length ? [...partial,tail].join('') : tail;
      partial = [];
      if (line.endsWith('\r')) yield* emit(line.slice(0,-1), '\r\n');
      else yield* emit(line, '\n');
    }
    if (start < chunk.length) partial.push(chunk.slice(start));
  }
  if (partial.length) yield* emit(partial.join(''), '');
  if (meta?.image && lastEnded) {
    yield chatImage(meta.image,meta.subject,newline);
  }
}

function archiveLinesWithinLimit(text) {
  if (text.length * 3 <= MAX_ARCHIVE_LINE_BYTES) return true;
  let start = 0;
  for (let end; (end = text.indexOf('\n', start)) !== -1; start = end + 1) {
    if (end - start > MAX_ARCHIVE_LINE_BYTES / 3 &&
        Buffer.byteLength(text.slice(start, end)) > MAX_ARCHIVE_LINE_BYTES) return false;
  }
  return Buffer.byteLength(text.slice(start)) <= MAX_ARCHIVE_LINE_BYTES;
}

function formatRecord(msg, occurrences) {
  const marker = recordMarker(msg, occurrences);
  const stamp = Date.parse(msg.time);
  const when = Number.isFinite(stamp) ? new Date(stamp).toLocaleString('zh-CN') : String(msg.time || '').replace(/[\r\n]/g, ' ').slice(0, 100);
  const meta = {
    time: Number.isFinite(stamp) ? new Date(stamp).toISOString() : '',
    image: typeof msg.image === 'string' ? msg.image.slice(0, 200) : '',
    subject: typeof msg.drawingSubject === 'string' ? msg.drawingSubject.replace(/[\r\n]/g, ' ').slice(0, 100) : ''
  };
  if (Number.isSafeInteger(msg.textLength) && msg.textLength >= 0) meta.textLength = msg.textLength;
  if (msg.localOnly) meta.localOnly=true;
  if (msg.fileOrigin) meta.fromFile=true;
  if (typeof msg.archiveId === 'string' && msg.archiveId.length <= 100) meta.archiveId = msg.archiveId;
  const body = String(msg.content ?? '').split('\n').map(escapeTextLine).join('\n');
  return { marker, text: marker + '\n<!-- ai-child-meta:' + encode(JSON.stringify(meta)) + ' -->\n- '
    + when + ' ' + (msg.role === 'user' ? '他' : '我') + '：' + body + '\n' };
}

// 旧版按消息头分段，新版按标记分段。旧段须排在新版段之前才能被旧格式读取器正确识别。
function* splitRecords(text) {
  let record = [], modern = false, key = '';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    const marker = MARKER.test(line);
    if (marker || (!modern && HEADER.test(line))) {
      if (record.length) yield { key, text:record.join('\n') + '\n' };
      record = [];
      key = marker ? line : '';
      if (marker) modern = true;
    }
    record.push(line);
  }
  if (record.length) yield { key, text:record.join('\n') + '\n' };
}

function mergeArchives(existing, incoming) {
  if (!existing || !incoming || existing === incoming) return existing || incoming;
  const old = [], marked = [], present = new Map();
  for (const [index, source] of [existing, incoming].entries()) {
    const counts = new Map();
    for (const block of splitRecords(source)) {
      const key = block.key || block.text;
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      if (index && n <= (present.get(key) || 0)) continue;
      if (!index) present.set(key, n);
      (block.key ? marked : old).push(block.text);
    }
  }
  return old.join('') + marked.join('');
}

module.exports = { chatHeader, chatImage, archiveName, MARKER, HEADER, digest, messageDigest, formatRecord, mergeArchives, recentMarkers, includeArchiveRecord, archiveExportText,
  archiveMeta, archiveTextLine, archiveFingerprint, archiveExportBlocks, MAX_ARCHIVE_LINE_BYTES, archiveLinesWithinLimit };
