// 长附件反复进入近期记录。仅复用已核对过的 UTF-8 字节，每次仍写完整、独立的 JSON 快照。
const MAX_CACHE = 12 * 1024 * 1024;
const SHORT = 1024;
const caches = new WeakMap();

function chatBytes(store) {
  const {history} = store;
  let chars = 0;
  if (!store.settings?.lowMemory) {
    for (const row of history.messages) {
      if (row?.content?.length >= SHORT) chars += row.content.length;
      if (chars >= 256 * 1024) break;
    }
  }
  if (chars < 256 * 1024) {
    caches.delete(store);
    return JSON.stringify(history);
  }
  const previous = caches.get(store);
  const next = new WeakMap();
  let size = 0;
  const chunks = [];
  let pending = '';
  for (const key of Object.keys(history)) {
    if (key !== 'messages') {
      const value = JSON.stringify(history[key]);
      if (value !== undefined) pending += (pending || chunks.length ? ',' : '{') + JSON.stringify(key) + ':' + value;
      continue;
    }
    pending += (pending ? ',' : '{') + '"messages":[';
    for (let i=0; i<history.messages.length; i++) {
      const row = history.messages[i];
      if (i) pending += ',';
      if (!row || row.content?.length < SHORT || size >= MAX_CACHE) {
        pending += JSON.stringify(row) ?? 'null';
        continue;
      }
      const keys = Object.keys(row);
      const old = previous?.get(row);
      // 重试会原地改写正文或图片字段。含嵌套对象的旧记录每次重新编码。
      const same = old && keys.length === old.keys.length &&
        keys.every((k,j) => k === old.keys[j] && row[k] === old.values[j]);
      const bytes = same ? old.bytes : Buffer.from(JSON.stringify(row));
      if ((size += bytes.length) <= MAX_CACHE && keys.every(k => typeof row[k] !== 'object')) {
        next.set(row, same ? old : {keys,values:keys.map(k => row[k]),bytes});
      }
      chunks.push(Buffer.from(pending), bytes);
      pending = '';
    }
    pending += ']';
  }
  chunks.push(Buffer.from(pending + '}'));
  caches.set(store,next);
  return Buffer.concat(chunks);
}

module.exports = {chatBytes, releaseChatCache: store => caches.delete(store)};
