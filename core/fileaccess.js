// 按路径读取需要授权目录。用户亲自在文件选择器或拖放中选中的附件只授权这一个文件。
// 全部规则都在这里，主进程只负责调用（可在纯 Node 里测试）
const fs = require('fs');
const path = require('path');
const { isDocument, extractDocument } = require('./documents');
const {withoutThanks,withdrawnAtEnd}=require('./dialogue');
const PICKED_MAX_KB = 16 * 1024;
const LEGACY_EXT = '.txt .md .markdown .json .csv .log .ini .cfg .yml .yaml .xml .html .htm .css .js .ts .py .bat .cmd .ps1 .java .c .h .cpp .go .rs .lua .toml .sql .conf .properties'.split(' ');
const binaryExt = /\.(?:exe|dll|msi|com|sys|lnk|pif|bin|iso|7z|rar|gz|zip|mp[34]|mkv|wav|avi|mov|flac|woff2?|ttf|jpe?g|png|gif|webp|bmp|tiff?|ico|heic|sqlite3?|db|class|pyc)$/i;
const sensitiveName = /密码|密钥|口令|凭据|password|secret|token|credential|api[-_ ]?key|\.(?:pem|pfx|p12|key|kdbx|env)$|(?:^|\.)env\./i;
const MAX_AUTONOMOUS_DIRS = 12;

// 程序自己的数据目录：模块级"死规矩"，任何人调用都必须拒绝，
// 不依赖调用方每次记得把 denyDirs 传进来（现在 main 会传，但这条不该靠记性）
let protectedDir = '';
function setProtectedDir(dir) { protectedDir = String(dir || ''); }

const DEFAULT_FILE_CFG = {
  enabled: true,
  allowedDirs: [],   // 用户授权的文件夹（绝对路径）；空 = 什么都读不了
  autonomousDirs: [], // 单独选择后，才可主动分享文字片段
  denyDirs: [],      // 即使是授权目录也要拒绝的路径（主进程会塞入程序自己的 data 目录）
  maxKB: 50,         // 单个文件最大 50KB
  allowedExt: []     // 自定义名单仍约束文件夹读取。默认按内容识别文本。
};

// 整理为去重的绝对路径。是否存在由实际读取时判断。
function normalizeDirs(list) {
  const out = new Set();
  for (const raw of (Array.isArray(list) ? list : [])) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let p;
    try { p = path.resolve(raw.trim()); } catch (e) { continue; }
    out.add(p);
  }
  return [...out];
}

// 把界面传进来的配置整理成合法值（开关 / 白名单 / 单文件大小上限）；
// 扩展名名单属技术白名单，只在 settings.json 里改，此处原样保留
function normalizeFileCfg(incoming, prev) {
  const p = Object.assign({}, DEFAULT_FILE_CFG, prev || {});
  const i = incoming || {};
  const kb = Number(i.maxKB);
  return {
    enabled: i.enabled !== false,
    allowedDirs: normalizeDirs(i.allowedDirs),
    autonomousDirs: normalizeDirs(i.autonomousDirs === undefined ? p.autonomousDirs : i.autonomousDirs)
      .filter(dir => dir !== path.parse(dir).root).slice(0, MAX_AUTONOMOUS_DIRS),
    maxKB: Number.isFinite(kb) && kb > 0 ? Math.max(1, Math.min(1024, Math.round(kb))) : (Number(p.maxKB) || 50),
    allowedExt: Array.isArray(p.allowedExt) ? p.allowedExt : DEFAULT_FILE_CFG.allowedExt
  };
}

// child 是否在 parent 里面（parent 自己也算）
// 用相对路径判断，避免 "C:\允许A" 和 "C:\允许AB" 这种前缀误判
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function realOrNull(p) {
  try { return fs.realpathSync(p); } catch (e) { return null; }
}

function deniedRoots(cfg) {
  return [protectedDir, ...(Array.isArray(cfg.denyDirs) ? cfg.denyDirs : [])].filter(Boolean)
    .map(dir => realOrNull(dir) || path.resolve(String(dir)));
}

function activeReadDirs(cfg, denied = deniedRoots(cfg)) {
  return [...new Set(normalizeDirs(cfg.autonomousDirs).slice(0, MAX_AUTONOMOUS_DIRS).map(realOrNull))]
    .filter(dir => dir && dir !== path.parse(dir).root && !denied.some(root => isInside(dir, root)));
}

// 检查一个路径能不能读。返回 { ok, real?, name?, size?, content? , reason? }
function inspectFile(filePath, cfg, picked = false) {
  const c = Object.assign({}, DEFAULT_FILE_CFG, cfg || {});
  if (!picked && !c.enabled) return { ok: false, reason: '读取本机文件的功能没有打开（设置 → 读本机文件）' };

  const dirs = normalizeDirs(c.allowedDirs);
  if (!picked && !dirs.length) return { ok: false, reason: '还没有添加任何允许读取的文件夹（设置 → 读本机文件 → 添加）' };

  const abs = path.resolve(String(filePath || '').trim());
  const real = realOrNull(abs);
  if (!real) return { ok: false, reason: '这个文件不存在或读不到：' + abs };

  // 真实路径必须落在某个授权文件夹的真实路径里面（防止用 .. 或快捷方式绕过）
  const inside = dirs.some(d => {
    const rd = realOrNull(d) || path.resolve(d);
    return isInside(real, rd);
  });
  if (!picked && !inside) return { ok: false, reason: '这个文件不在你允许的文件夹里，已拦下' };

  // 程序自己的数据目录一律不读：里面有 settings.json（钥匙密文），不该外发
  const denied = deniedRoots(c).some(dir => isInside(real, dir));
  if (denied) return { ok: false, reason: '这是程序自己的数据目录，不读（里面有你的设置和钥匙）' };

  let st;
  try { st = fs.statSync(real); } catch (e) { return { ok: false, reason: '读不到文件信息：' + e.message }; }
  if (!st.isFile()) return { ok: false, reason: '这不是一个文件（可能是文件夹）' };

  if (!picked && st.nlink > 1) return { ok:false, reason:'文件有多个硬链接，无法确认授权范围，请手动选择。' };

  const maxKB = picked ? PICKED_MAX_KB : Math.max(1, Math.min(1024, Number(c.maxKB) || 50));
  const maxBytes = maxKB * 1024;
  if (st.size > maxBytes) {
    return { ok: false, reason: `文件太大（${Math.round(st.size / 1024)}KB），上限 ${maxKB}KB` };
  }

  const exts = (Array.isArray(c.allowedExt) ? c.allowedExt : []).map(e => String(e).toLowerCase());
  const legacyDefault = exts.length === LEGACY_EXT.length && LEGACY_EXT.every(ext => exts.includes(ext));
  if (!picked && exts.length && !legacyDefault) {
    const ext = path.extname(real).toLowerCase();
    if (!exts.includes(ext)) return { ok: false, reason: `不读这种文件（${ext || '没有扩展名'}），可能不是文字文件` };
  }

  return { ok: true, real, name: path.basename(real), size: st.size };
}

function readText(info, limit) {
  const legacyOffice = { '.doc': 'DOCX', '.xls': 'XLSX', '.ppt': 'PPTX', '.xlsb': 'XLSX' };
  const modern = legacyOffice[path.extname(info.name).toLowerCase()];
  if (modern) return { ok: false, reason: '这是旧式二进制文档，请在办公软件中另存为 ' + modern + ' 再发送。' };
  if (binaryExt.test(info.name)) return { ok: false, reason: '这种文件没有可直接读取的正文。图片可以用看图发送。' };
  let fd;
  try {
    fd = fs.openSync(info.real, 'r');
    // 四个字节足以编码一个 Unicode 字符。预览只取一小段，避免大量分配。
    const buf = Buffer.alloc(Math.min(info.size, limit * 4 + 4));
    let read = 0;
    while (read < buf.length) {
      const count = fs.readSync(fd, buf, read, buf.length - read, null);
      if (!count) break;
      read += count;
    }
    const bytes = buf.subarray(0, read);
    const partial = info.size > read;
    const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
    const encodings = bom === 0xfffe ? ['utf-16le'] : bom === 0xfeff ? ['utf-16be'] : ['utf-8', 'gb18030'];
    for (const encoding of encodings) {
      let text;
      try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: partial }); } catch { continue; }
      if (/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text)) break;
      let content = text.slice(0, limit);
      if (/[\ud800-\udbff]$/.test(content)) content = content.slice(0, -1);
      return { ...info, content, truncated: partial || text.length > limit };
    }
    return { ok: false, reason: '没有识别出可读文字，文件可能是二进制或使用了其他编码。' };
  } catch (err) { return { ok: false, reason: '读文件失败：' + err.message }; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function checkPath(filePath, cfg) {
  const info = inspectFile(filePath, cfg);
  return info.ok ? readText(info, info.size) : info;
}

async function readAttachment(filePath, cfg, { picked = false, limit = 8000 } = {}) {
  const info = inspectFile(filePath, cfg, picked);
  if (!info.ok) return info;
  if (!isDocument(info.name)) return readText(info, limit);
  try { return { ...info, ...await extractDocument(info.real, picked ? limit : Math.min(limit, 65536)) }; }
  catch (err) { return { ok: false, reason: err.message }; }
}

function localOnlyRequest(text) {
  const line = String(text || '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]+/gu, '')
    .replace(/能不能(?=(?:帮我|给我|替我|去|再|直接)*(?:上网|联网|查|搜|访问|打开|浏览))/gu,'能否');
  if (/(?:^|[，,。；;！!：:]|请|麻烦你?|帮我|务必)(?:你)?在(?:我的?|这台)?(?:本地|本机|电脑上)(?:处理|分析|查看|阅读|读取|打开|识别|总结)(?!过|了)/u.test(line)) return true;
  if (/(?:仅限|仅|只在|仅在|只用|只走)(?:本地|本机|离线)|(?:别|不|禁止|不要|请勿)(?:再)?(?:调用|请求|使用|用)(?:任何)?(?:外部|在线|云端)?(?:大(?:语言)?模型|模型|AI|API)|(?:不要|别|禁止|不许|请勿)(?:联网|上网)/iu.test(line)) return true;
  // 将“限定范围”和“禁止动作”分开判断，修饰语不能吞掉明确的本地限制。
  if (/(?:只|仅)(?:想要?|希望|能|供|可|限于|允许|在|限|留在|给我|用){0,5}(?:我的?|这台)?(?:本地|本机|离线|电脑上)/u.test(line)) return true;
  // 附件是否会外发的询问本身不表示授权。
  if (/(?:是否|会不会|要不要|能否|能不能)[^。；;！？!?]{0,60}?(?:上传|发送|发给|传给|外发|交给|发往|传到)/u.test(line)) return true;
  if (/(?:会|必须|需要|可以|允许|同意)(?:把|将)?[^。；;！？!?]{0,60}?(?:上传|发送|发给|传给|外发|交给|发往|传到)[^。；;！？!?]{0,30}(?:吗|么|[?])/u.test(line)) return true;
  // 限制在同一分句，兼容“我不同意将这份报告发往云端”等带文件名的拒绝。
  const refused = /(?:(?:还没|尚未|没有|没)(?:同意|授权)|不(?:可以|得|允许|同意|授权|接受|愿意|准|要|能|许|想|希望|用|需要|可)|拒绝|禁止|严禁|请勿|勿|无需|(?<![分特区识性类个级])别)[^。；;！？!?\n]{0,80}?(?:上传|外发|外传|转发|发送|[发传](?:给|出|往|到|至|上|去)|交给|分享|提交|泄露|透露|联网|上网|(?:调用|给|让)(?:(?:大(?:语言)?)?模型|AI(?![a-z])|人工智能))/iu;
  if (refused.test(line)) return true;
  // “不上传”“这份文件不发给模型”等简短写法。
  return /不(?:再|把|将|给|向|让|这个|这份|这张|该|我的|报告|资料|材料|数据|表格|文件|文档|附件|照片|图片|内容|正文|它|任何|直接|自动|主动|帮我|往|交给|交由|把它|为我){0,10}(?:上传|外发|外传|发送|[发传](?:出|给|到|往|至)|分享|提交|联网|上网|交给|(?:给|让|调用)(?:(?:大(?:语言)?)?模型|AI(?![a-z])|人工智能)|转发)/iu.test(line);
}
const LOCAL_ONLY_NOTICE = '按你的要求，没有把附件正文交给模型，也没有写入聊天记录。可以点「文件」在本机预览，分析正文需要允许发送。';

function requestedFileNames(text) {
  const names = new Set();
  const requested = new Set();
  const request = /^(?:(?:你|请|能否|能不能|可以|可不可以|能|麻烦|帮我|给我|替我|我想让你)\s*)*(?:看看|看一下|看下|瞧瞧|查看|读取|读一下|读下|读读|读|打开|看)\s*/u;
  const locator = /^(?:桌面上的|桌面的|桌面上|文件夹里的)\s*/u;
  // 先把成对引号内的全名作为一个整体，避免把逗号、空格或中途的 .txt 当作结尾。
  const quoted = [];
  const input = String(text || '').replace(/\0/g, ' ')
    .replace(/《([^》\n]+)》|「([^」\n]+)」|『([^』\n]+)』|“([^”\n]+)”|"([^"\n]+)"|'([^'\n]+)'|\[([^\]\n]+)\]/gu, whole => {
      const name = whole.slice(1,-1).trim();
      if (!/\.[a-z\d]{1,16}$/iu.test(name)) return whole;
      return '\0' + (quoted.push(name) - 1) + '\0';
    })
    .replace(/(\.[a-z\d]{1,16}|\0)[，,\n]+\s*(?=[^，,。！？?!；;\n]{0,255}(?:\.[a-z\d]{1,16}|\0))/giu, '$1、');
  for (const raw of input.split(/[，,。！？?!；;\n]/u)) {
    const clause = requested.size ? raw.trim().replace(/^(?:然后|再)\s*/u,'') : raw.trim();
    const prefix = request.exec(clause);
    if (!prefix) continue;
    const candidates = clause.slice(prefix[0].length).replace(/\s+[和与及]\s+/gu, '、')
      .replace(/^(?:桌面上的|桌面的|桌面上|文件夹里的)\s*(?=\0)/u, '')
      .replace(/([、和与及])\s*(?:然后|再)?(?:请)?(?:打开|读取|读一下|查看|看看|读|看)\s*(?=\0)/gu, '$1');
    const matches = candidates.matchAll(/(?:^|[、和与及\s])\s*(?:\0(\d+)\0|([^\0《》「」『』“”"'\[\]<>|]{1,254}?\.[a-z\d]{1,16})(?=$|[、和与及\s]|(?:这个|的|这几个字|吧|吗|呢|呀|啊|里|并|然后|帮我)(?!.*\.[a-z\d])))/giu);
    for (const match of matches) {
      const after = candidates.slice(match.index + match[0].length);
      if (/^\s*(?:这个(?:名字|文件名)|的(?:名字|文件名)|这几个字)/u.test(after)) continue;
      const literal = match[1] !== undefined;
      const name = literal ? quoted[Number(match[1])] : match[2].trim();
      const shortName = literal ? name : name.replace(locator, '');
      // 未支持的扩展名也参与计数，不能因此扩大可读取的类型。
      if (name) requested.add(shortName.toLowerCase());
      if (name && !sensitiveName.test(name) && (LEGACY_EXT.includes(path.extname(name).toLowerCase()) || isDocument(name))) {
        names.add(name.toLowerCase());
        names.add(shortName.toLowerCase());
      }
    }
  }
  return { names:[...names], requested:[...requested] };
}

// 点名、手选和模型建议共用撤回规则。只认独立分句，保留“取消订阅”等正文。
function declinesReading(text) {
  const line=withoutThanks(text);
  if(withdrawnAtEnd(line)) return true;
  const last=line.replace(/[吧呀啦哦啊～~。！!\s]+$/u,'').split(/[，,。；;！!\n]/u).at(-1).replace(/\s+/gu,'');
  if(/^(?:先)?等我(?:说可以|确认|允许|同意|点头)(?:后|了)?(?:再(?:打开|读取|读|看|分析|发送|发|上传))?$/u.test(last)) return true;
  if(/^(?:(?:取消|撤回|撤销)(?:这次|本次)?(?:打开|读取|阅读|查看|分析)?|不需要了|不用了|我?(?:还没|没|没有)同意(?:发|发送|上传|读取))$/u.test(last)) return true;
  if(/^(?:暂时|先)?(?:别|不要|不用|不必)(?:再)?(?:读|读取|打开|看|发|发送)(?:这[份个张]?|该)?(?:文件|附件|图片|照片)了?$/u.test(last)) return true;
  return /(?:^|[，,。；;！!\s》」』”"'\]])(?:我)?(?:那就|还是|又)?(?:先|暂时)?(?:算了|取消(?:了|吧|读取|阅读|打开|查看)?|(?:算了)?(?:还是|先|暂时)?(?:别|不必|不用|不要|不需要|不想|不)(?:再)?(?:打开|读取|阅读|读|看|查看)(?:它|这(?:个|份)文件|这份|这个)?了?)[吧哈呀啦哦啊～~]*(?=[，,。；;！!\s]|谢谢|$)/u.test(line);
}

async function readMentionedAttachment(text, cfg, limit) {
  const { names, requested } = requestedFileNames(text);
  if (!names.length && !requested.length) return null;
  if (localOnlyRequest(text)) return {reason:LOCAL_ONLY_NOTICE};
  if (declinesReading(text)) return {reason:'已撤回，这次没有读取文件。'};
  if (requested.some(name => /[\\/:]/.test(name))) return {reason:'点名读取只按文件全名查找。指定路径时，请点「文件」手动选择，避免读错同名文件。'};
  if (!names.length) return null;
  if (requested.length > 1) return {reason:'检测到多份文件，这次没有读取。请一次点名一份，或点「文件」单独选择。'};
  if (!cfg.enabled) return { reason:'读取本机文件的功能没有打开。' };
  const denied = deniedRoots(cfg);
  const allowed = normalizeDirs(cfg.allowedDirs).map(realOrNull).filter(Boolean);
  const dirs = activeReadDirs(cfg, denied);
  const permitted = dir => !denied.some(root => isInside(dir, root)) && allowed.some(root => isInside(dir, root));
  const noAccess = { reason:'点名读文件需要把所在目录同时加到「允许读取」和「主动阅读」，也可以点「文件」手动选择。' };
  if (!dirs.length || !allowed.length) return noAccess;
  const exact = new Set(names), matches = new Set();
  const partial = new Set();
  const terms = names.map(name => ({ ext:path.extname(name), stem:path.basename(name, path.extname(name)) }));
  let unreadable = 0, incomplete = false, searched = false;
  async function scan(dir, collectSubdirs) {
    const subdirs = [];
    searched = true;
    try {
      const entries = await fs.promises.opendir(dir);
      for await (const e of entries) {
        if (collectSubdirs && e.isDirectory() && !/^[.~]/.test(e.name)) {
          if (!permitted(path.join(dir,e.name))) continue;
          if (subdirs.length < 12) subdirs.push(e.name);
          else incomplete = true;
        }
        if (!e.isFile() || sensitiveName.test(e.name)) continue;
        const name = e.name.toLowerCase();
        if (exact.has(name)) {
          matches.add(path.join(dir, e.name));
          if (matches.size > 1) break;
        }
        else if (partial.size < 5 && terms.some(t => t.stem && name.endsWith(t.ext) && name.includes(t.stem))) partial.add(e.name);
      }
    } catch {
      unreadable++;
    }
    return subdirs;
  }
  directories: for (const dir of dirs) {
    // 主动目录本身未获点名授权时，只查已单独授权的直接子目录，不列出其余内容。
    if (!permitted(dir)) {
      const children = allowed.filter(child => path.dirname(child) === dir && !/^[.~]/.test(path.basename(child)) && permitted(child));
      if (children.length > 12) { incomplete = true; break; }
      for (const child of children) {
        await scan(child, false);
        if (matches.size > 1) break directories;
      }
      continue;
    }
    const subdirs = await scan(dir, true);
    if (matches.size > 1) break;
    for (const sub of subdirs) {
      await scan(path.join(dir, sub), false);
      if (matches.size > 1) break directories;
    }
  }
  if (incomplete) return {reason:'子目录超过 12 个，没能全部检查，无法确认文件名是否唯一。请点「文件」手动选文件。'};
  if (!searched) return noAccess;
  if (matches.size > 1) return {reason:'发现至少 2 份同名文件「' + path.basename(matches.values().next().value) + '」。请点「文件」选择要读的那份。'};
  if (matches.size === 1) {
    if (unreadable) return {reason:'找到了同名文件，但部分目录读不到，无法确认是否唯一。请点「文件」手动选文件。'};
    const file = matches.values().next().value;
    const result = await readAttachment(file, cfg, { limit });
    if (!result.ok) return { ...result, reason:'找到了「' + path.basename(file) + '」，但没能读取。' + result.reason };
    if (!result.content.trim()) return {reason:'找到了「' + result.name + '」，但文件里没有可发送的正文。'};
    return result;
  }
  return {
    reason: partial.size
      ? '没有找到全名匹配。近似文件有「' + [...partial].join('」「') + '」。请说出全名，或点「文件」选文件。'
      : (unreadable ? '部分主动阅读目录没能打开，已读目录里找不到「' : '在主动阅读目录里找不到「') +
        names[0] + '」。可以点「文件」手动选文件。'
  };
}

// 只保留一个目录迭代器。每轮检查的条目数和读取次数有上限，下轮从停下的地方继续。
let fileWalk = null;
let walkScope = '';
function resetFileWalk() {
  const previous = fileWalk;
  fileWalk = null;
  walkScope = '';
  if (previous) previous.return().catch(() => {});
}

async function* walkSharedDirs(dirs) {
  for (const dir of dirs) {
    try {
      const entries = await fs.promises.opendir(dir);
      for await (const entry of entries) yield { dir, entry };
    } catch { /* 目录可能已经移动或被移除 */ }
  }
}

async function nextFileCue(cfg, seen = []) {
  if (!cfg?.enabled) { resetFileWalk(); return null; }
  const dirs = activeReadDirs(cfg);
  if (!dirs.length) { resetFileWalk(); return null; }
  const scope = JSON.stringify(dirs);
  if (!fileWalk || walkScope !== scope) {
    resetFileWalk();
    fileWalk = walkSharedDirs(dirs);
    walkScope = scope;
  }
  const walk = fileWalk;
  const previous = new Set(Array.isArray(seen) ? seen : []);
  let checked = 0;
  for (let scanned = 0; scanned < 96 && checked < 4; scanned++) {
    const step = await walk.next();
    if (walk !== fileWalk) return null;
    if (step.done) { resetFileWalk(); break; }
    const { dir, entry } = step.value;
    if (!entry.isFile() || /^[.~]/.test(entry.name) || binaryExt.test(entry.name)) continue;
    if (sensitiveName.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    try {
      const st = await fs.promises.lstat(file);
      if (walk !== fileWalk) return null;
      if (!st.isFile() || st.nlink > 1) continue;
      const key = require('crypto').createHash('sha256').update(JSON.stringify([file, st.size, st.mtimeMs])).digest('hex');
      if (previous.has(key)) continue;
      checked++;
      const r = await readAttachment(file, { ...cfg, allowedDirs: [dir] }, { limit: 600 });
      if (walk !== fileWalk) return null;
      if (r.ok && r.content.trim()) {
        return { type: 'file', key, dir, text: r.name, lines: [JSON.stringify({ 文件名: r.name, 摘录: r.content.trim().slice(0, 600) })] };
      }
    } catch { /* 单个文件不可读时继续检查本轮的下一个 */ }
  }
  return null;
}

module.exports = { localOnlyRequest, declinesReading, LOCAL_ONLY_NOTICE, resetFileWalk, nextFileCue, DEFAULT_FILE_CFG, normalizeDirs, normalizeFileCfg, isInside, checkPath, inspectFile, readAttachment, setProtectedDir, readMentionedAttachment };
