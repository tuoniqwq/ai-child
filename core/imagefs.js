// imagefs.js - 图片文件的路径解析与读取（从 main.js 搬出来的，纯逻辑 + 可注入的 nativeImage）
//
// 为什么要单独一个模块：
//  - 这两个函数只依赖 fs / path / core/image，跟 IPC、窗口、设置都无关，放在主进程里没法单测
//  - 路径守卫（只允许 data/图片 下的单层文件）是最该被测试守住的逻辑，搬出来后测试可以直接调
// nativeImage 是 Electron 的 API，测试环境里没有，所以按参数注入；不传就不缩略图、回原图。

const fs = require('fs');
const path = require('path');
const { IMAGE_MAX_BYTES, toDataUrl, isInsideDir, IMAGE_DIR_NAME, storedImageRoot } = require('./image');
const { imageDimensions, checkPixels } = require('./image-size');

// 把聊天记录里的相对路径（'图片/画-xxx.png'）解析成绝对路径；不合法返回 null
function imageAbs(imageDir, rel) {
  const r = String(rel || '').replace(/\\/g, '/');
  const prefix = IMAGE_DIR_NAME + '/';
  // 用 startsWith+slice，不把目录名拼进正则（目录名一旦含 ( ) 之类就会抛错或误配）
  const name = r.startsWith(prefix) ? r.slice(prefix.length) : r;
  if (!name || name.includes('/') || name.includes('..')) return null;
  return isInsideDir(imageDir, name) ? path.join(imageDir, name) : null;
}

function storedImagePath(imageDir, rel) {
  const abs = imageAbs(imageDir, rel);
  if (!abs) throw new Error('图片路径无效');
  const root = storedImageRoot(imageDir);
  if (!fs.lstatSync(abs).isFile() || path.relative(path.join(root, path.basename(abs)), fs.realpathSync(abs))) {
    throw new Error('这张图不是图片目录里的普通文件');
  }
  return abs;
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

// 读成 dataURL；thumb=true 时尽量压到 320px（GIF 缩不了，会自动回原图）
function readImageAsDataUrl(abs, opts = {}) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return { ok: false, reason: '不是文件' };
    if (st.size > IMAGE_MAX_BYTES) return { ok: false, reason: '图片太大（超过 8MB）' };
    const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()] || '';
    if (!mime) return { ok: false, reason: '只支持 png / jpg / webp / gif' };
    const buf = fs.readFileSync(abs);
    checkPixels(imageDimensions(buf));
    if (opts.thumb && opts.nativeImage) {
      try {
        const img = opts.nativeImage.createFromBuffer(buf);
        if (img.isEmpty() && (mime === 'image/png' || mime === 'image/jpeg')) {
          return { ok:false, reason:'这张图无法解码' };
        }
        const size = img.getSize();
        if (size.width > 320 || size.height > 320) {
          const small = img.resize(size.width >= size.height ? { width: 320 } : { height: 320 });
          return { ok: true, dataUrl: small.toDataURL(), name: path.basename(abs), thumb: true };
        }
      } catch (e) { /* 压不了就回原图 */ }
    }
    return { ok: true, dataUrl: toDataUrl(buf, mime), name: path.basename(abs) };
  } catch (e) {
    if (e?.message === '图片像素太多，请先缩小后再发') return { ok:false, reason:e.message };
    // 别把 Node 的原文（含绝对路径）丢到界面上
    if (e && e.code === 'ENOENT') return { ok: false, reason: '这张图不在了（可能被删了或没同步过来）' };
    if (e && e.code === 'EACCES') return { ok: false, reason: '没有权限读这张图' };
    return { ok: false, reason: '这张图读不出来' };
  }
}

module.exports = { imageAbs, storedImagePath, readImageAsDataUrl, MIME_BY_EXT };
