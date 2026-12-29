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
const editionPath = rel => /^图片\/共创-\d{8}-\d{6}(?:-\d+)?\.png$/u.test(rel);
const indexable = rel => generatedImagePath(rel) || editionPath(rel);

function artworkIndex(store, editions = () => []) {
  const dir = path.join(store.dir,'图片');
  const cache = new Map();
  const byHash = new Map();
  let dirty = false, timer, filling = false;
  // 只跳过本次运行中核验过、且仍被监听的非候选文件。漏掉变动时最多缓存一分钟。
  const checked = new Map();
  let watcher;
  function watchFiles() {
    if (watcher !== undefined) return;
    try {
      watcher = fs.watch(dir,{persistent:false},(event,name) => {
        // Windows 删除整个目录时会持续发出绝对路径的 rename 事件，必须关闭旧句柄。
        if (!name || path.isAbsolute(name) || (event === 'rename' && name === path.basename(dir))) {
          checked.clear();
          watcher?.close();
          return;
        }
        checked.delete(String(name).toLowerCase());
      });
      watcher.on('error', () => { checked.clear(); watcher?.close(); watcher = null; });
      watcher.on('close', () => { checked.clear(); watcher = null; });
    } catch { watcher = null; }
  }
  const fileKey = rel => path.win32.basename(rel).toLowerCase();
  function recentMismatch(rel, hashes) {
    const age = Date.now() - checked.get(fileKey(rel));
    const hit = cache.get(rel);
    return watcher && age >= 0 && age < 60000 && hit && !hashes.has(hit.hash);
  }
  function forget(rel) {
    checked.delete(fileKey(rel));
    const hash = cache.get(rel)?.hash;
    const paths = byHash.get(hash);
    paths?.delete(rel);
    if (paths?.size === 0) byHash.delete(hash);
    cache.delete(rel);
  }
  function remember(rel, entry) {
    forget(rel);
    cache.set(rel,entry);
    if (!byHash.has(entry.hash)) byHash.set(entry.hash,new Set());
    byHash.get(entry.hash).add(rel);
  }
  try {
    const file = path.join(store.dir,FILE);
    if (fs.lstatSync(file).isFile()) {
      for (const [rel,entry] of Object.entries(JSON.parse(fs.readFileSync(file,'utf8')))) {
        if (indexable(rel) && /^[a-f0-9]{64}$/.test(entry?.hash)) remember(rel,entry);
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
    if (!indexable(rel) || store.locked) return;
    try {
      watchFiles();
      const file = storedImagePath(dir,rel);
      const stat = await fs.promises.stat(file);
      if (stat.size > IMAGE_MAX_BYTES) return;
      const version = archiveFingerprint(stat);
      const hit = cache.get(rel);
      if (hit?.version === version && !bytes) {
        if (watcher) checked.set(fileKey(rel),Date.now());
        return hit.hash;
      }
      if (targets && !targets.has(stat.size)) return;
      const data = bytes || await fs.promises.readFile(file);
      if (data.length !== stat.size || archiveFingerprint(await fs.promises.stat(file)) !== version) return;
      const hash = digest(data);
      remember(rel,{version,hash});
      if (watcher) checked.set(fileKey(rel),Date.now());
      dirty = true;
      if (!filling) timer ||= setTimeout(flush,3000);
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
    // 缓存只用于缩小范围。命中后仍要检查本地记录、文件路径和版本。
    const candidates = new Set();
    for (const hash of hashes) for (const rel of byHash.get(hash) || []) candidates.add(rel);
    const shared = editions();
    if (watcher) await new Promise(resolve => setImmediate(resolve));
    const seen = new Set();
    async function find(messages, cachedOnly, isEdition = false) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const item = messages[i], rel = item?.image;
        if (seen.has(rel) || (cachedOnly && !candidates.has(rel))) continue;
        if (isEdition ? !editionPath(rel) : item?.role !== 'assistant' || item.localOnly || !generatedImagePath(rel)) continue;
        seen.add(rel);
        if (recentMismatch(rel,hashes)) continue;
        const hash = await index(rel,null,targets);
        if (!hashes.has(hash)) continue;
        if (!isEdition) return item;
        const sameOriginal = generatedImagePath(item.original) && hash === await index(item.original,null,targets);
        return {role:'assistant',image:rel,time:item.time,shared:true,sameOriginal};
      }
    }
    // 修改版与原画完全相同时，归属不能依赖后台索引建立的先后顺序。
    const edition = await find(shared,true,true) || await find(shared,false,true);
    if (edition) return edition;
    let archived;
    for (const cachedOnly of [true,false]) {
      if (cachedOnly && !candidates.size) continue;
      const found = await find(store.history.messages,cachedOnly);
      if (found) return found;
      archived ||= await archivedArtworks(store).catch(()=>[]);
      const old = await find(archived,cachedOnly);
      if (old) return old;
    }
    return null;
  }
  async function backfill() {
    if (store.locked || filling) return;
    filling = true;
    const previous = new Set(cache.keys());
    const shared = new Set(editions().map(e=>e.image));
    try {
      const entries = await fs.promises.opendir(dir);
      for await (const entry of entries) {
        if (store.locked) return;
        const rel = '图片/' + entry.name;
        previous.delete(rel);
        previous.delete(entry.name);
        if (!entry.isFile() || !(generatedImagePath(rel) || shared.has(rel))) continue;
        await index(rel);
        await new Promise(resolve => setTimeout(resolve,40));
      }
      // 只有完整遍历后才清理，并再次排除扫描期间新增或暂时不可读的文件。
      for (const rel of previous) {
        if (store.locked) return;
        try { await fs.promises.lstat(path.join(dir,path.win32.basename(rel))); }
        catch (err) {
          if (err.code === 'ENOENT') { forget(rel); dirty = true; }
        }
      }
    } catch { /* 尚未生成图片或当前目录不可用。 */ }
    finally { filling = false; flush(); }
  }
  return {match, index, backfill, flush};
}
module.exports = {artworkIndex};
