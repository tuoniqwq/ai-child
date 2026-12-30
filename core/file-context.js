// 附件回复留在本地历史中。只有实际投递到原接收方的聊天请求可以还原正文。
const {createHash} = require('node:crypto');
const restricted = Symbol('file reply');
const omitted = '（已省略与文件有关的回复）';

function origin(route) {
  return createHash('sha256').update(route).digest('hex');
}

function fromFile(message, previous) {
  if (message?.role !== 'assistant') return false;
  if (message.fileOrigin) return true;
  // 老记录没有服务商信息。只把紧跟真实附件的回复视为来源未知。
  if (previous?.role !== 'user' || typeof previous.content !== 'string') return false;
  const end = previous.textLength;
  return Number.isSafeInteger(end) ? previous.content.startsWith('\n\n附件《',end) :
    /(?:^|\n)附件《[^\n]*》(?:（节选）)?\r?\n/.test(previous.content);
}

function backgroundRows(rows, count = rows.length, now) {
  const start = Math.max(0,rows.length-count);
  const result=rows.slice(start).map((m,i) => {
    // 保留行数和时间，避免摘要归档时错位。私密记录不提供正文、画题或图片。
    if (m.localOnly) return {role:m.role,time:m.time,content:'（本机对话已省略）',localOnly:true};
    if (fromFile(m,rows[start+i-1])) return {...m,content:omitted,fileOrigin:m.fileOrigin || 'unknown',drawingSubject:undefined};
    return m;
  });
  // 先按原位置识别附件回复，再筛时间。摘要归档未传时钟时仍与原数组逐行对应。
  return now===undefined ? result : result.filter(m=>!(Date.parse(m.time)>+now));
}

function chatRow(message, previous, content) {
  if (!fromFile(message,previous)) return {content};
  // Symbol 不进入 JSON，复制图文请求时仍会保留。旧记录无法确定原接收方。
  const row = {content:omitted};
  if (message.fileOrigin) row[restricted] = {origin:message.fileOrigin,content};
  return row;
}

function forRecipient(messages, id, url) {
  if (!messages.some(m=>m[restricted])) return messages;
  const key = origin(JSON.stringify([id || '',url || '']));
  return messages.map(m => {
    const record = m[restricted];
    return record ? {role:m.role,content:record.origin === key ? record.content : omitted} : m;
  });
}

// 导入旧包时保留本机已知的接收方。两边来源冲突或老附件无法溯源时只保留本地可见性。
function restoredOrigin(local, previous, incoming) {
  if (!fromFile(local,previous)) return incoming.fileOrigin;
  if (!local.fileOrigin || (incoming.fileOrigin && incoming.fileOrigin !== local.fileOrigin)) return 'unknown';
  return local.fileOrigin;
}

module.exports = {restoredOrigin, origin, fromFile, backgroundRows, chatRow, forRecipient};
