// 本机缓存只存画作路径、文件版本和摘要。缺失或损坏时可以从原图重建。
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {generatedImagePath, IMAGE_MAX_BYTES} = require('./image');
const {storedImagePath} = require('./imagefs');
const {archivedArtworks} = require('./historyview');
const {archiveFingerprint} = require('./archive-text');

const FILE = 'artwork-index.json';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function artworkIndex(store) {
  const dir = path.join(store.dir,'图片');
  const cache = new Map();
  let dirty = false, timer;
  try {
    const file = path.join(store.dir,FILE);
    if (fs.lstatSync(file).isFile()) {
      for (const [rel,entry] of Object.entries(JSON.parse(fs.readFileSync(file,'utf8')))) {
        if (generatedImagePath(rel) && /^[a-f0-9]{64}$/.test(entry?.hash)) cache.set(rel,entry);
      }
    }
  } catch { /* 缓存可重建。 */ }
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!dirty || store.locked) return;
    try { store._save(FILE,Object.fromEntries(cache),true); dirty=false; }
    catch (err) { console.log('[画作] 指纹稍后再保存：'+err.message); }
  }
  async function index(rel, bytes, targets) {
    if (!generatedImagePath(rel) || store.locked) return;
    try {
      const file = storedImagePath(dir,rel);
      const stat = await fs.promises.stat(file);
      if (stat.size > IMAGE_MAX_BYTES || (targets && !targets.has(stat.size))) return;
      const version = archiveFingerprint(stat);
      const hit = cache.get(rel);
      if (hit?.version === version && !bytes) return hit.hash;
      const data = bytes || await fs.promises.readFile(file);
      if (data.length !== stat.size || archiveFingerprint(await fs.promises.stat(file)) !== version) return;
      const hash = digest(data);
      cache.set(rel,{version,hash});
      dirty = true;
      timer ||= setTimeout(flush,3000);
      return hash;
    } catch { /* 文件移动或暂时忙碌时，保留旧指纹等下次检查。 */ }
  }
  async function match(buffer,original) {
    const targets = new Set([buffer.length]), hashes = new Set([digest(buffer)]);
    if (Number.isInteger(original?.size) && original.size > 0 && original.size <= IMAGE_MAX_BYTES &&
        typeof original.hash === 'string' && /^[a-f0-9]{64}$/.test(original.hash)) {
      targets.add(original.size);
      hashes.add(original.hash);
    }
    const seen = new Set();
    async function find(messages) {
      for (const item of messages.slice().reverse()) {
        const rel = item?.image;
        if (item?.role !== 'assistant' || !generatedImagePath(rel) || seen.has(rel)) continue;
        seen.add(rel);
        if (hashes.has(await index(rel,null,targets))) return item;
      }
    }
    return await find(store.history.messages) || await find(await archivedArtworks(store).catch(()=>[])) || null;
  }
  async function backfill() {
    if (store.locked) return;
    try {
      const entries = await fs.promises.opendir(dir);
      for await (const entry of entries) {
        if (store.locked) break;
        if (!entry.isFile() || !generatedImagePath(entry.name)) continue;
        await index('图片/'+entry.name);
        await new Promise(resolve => setTimeout(resolve,40));
      }
    } catch { /* 尚未生成图片或当前目录不可用。 */ }
    flush();
  }
  return {match, index, backfill, flush};
}
module.exports = {artworkIndex};
