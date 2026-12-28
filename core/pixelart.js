// 模型只描述少量图形，位图在本机按原生分辨率绘制。
const { Brain } = require('./brain');
const littleEndian = require('os').endianness() === 'LE';
const { DEFAULT_IMAGE_CFG, EDITABLE_PIXEL_SIZES } = require('./image');
const SIZE = DEFAULT_IMAGE_CFG.pixelSize;
const OUTPUT_LIMIT = 480;
const DEFAULT_BACKGROUND = '152638';
const SHAPES = { R:'R', RECT:'R', RECTANGLE:'R', E:'E', ELLIPSE:'E', L:'L', LINE:'L' };

class PixelPlanError extends Error {}

function pixelPrompt(subject, mood, compact = false, size = SIZE, strokes = 12) {
  const example = [0.18,0.30,0.81,0.70].map(n => Math.round(n*(size-1))).join(' ');
  const task = subject ? '画面主题：' + String(subject).slice(0, 200)
    : '你现在' + String(mood || '平静').slice(0, 24) + '。自己想一个简单的画面；不想画就返回 {"draw":false}。';
  return [`画一幅${size}×${size}像素画，主体占画面大半，用对比色加细节。` + task,
    '直接输出画稿，不解释。配文不超过12个字。',
    `只回JSON：{"caption":"一句简短中文配文","bg":"152638","ops":["R FFE180 ${example}"]}。`,
    `逐笔写颜色，${compact ? '只画4至6笔，优先画清主体' : strokes > 12 ? '画20至'+strokes+'笔，先画完整主体，再分层补明暗、纹理和高光' : '画4至12笔'}。格式：类型 六位RGB色 x1 y1 x2 y2。坐标是0至${size - 1}的整数。R矩形，E椭圆，L直线。`].join('\n');
}

function color(value) {
  let hex = String(value || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map(ch => ch + ch).join('');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  return (0xff000000 + parseInt(hex, 16)) >>> 0;
}

// 截断的 JSON 只恢复已经写完的图形，半笔不参与绘制。
function decodePixelPlan(reply) {
  const text = String(reply || '').slice(0, 8192);
  try { return Brain.extractJSON(text); } catch { /* 短输出可能在末尾截断。 */ }
  const opsStart = /"ops"\s*:\s*\[/.exec(text);
  if (!opsStart) throw new PixelPlanError('没有完整的画稿');
  const ops = [];
  const item = /\s*("(?:[^"\\]|\\.)*"|\[[^\[\]\r\n]*\])\s*(,|(?=\]|$))/y;
  item.lastIndex = opsStart.index + opsStart[0].length;
  for (let match; ops.length < 64 && (match = item.exec(text)); ) {
    try { ops.push(JSON.parse(match[1])); } catch { break; }
    if (!match[2]) break;
  }
  // 有些服务商在最后一笔写完后立刻截断。已有的图形足以出图。
  if (!ops.length) throw new PixelPlanError('画稿在第一笔完成前就结束了');
  const metadata = text.slice(0, opsStart.index);
  const value = key => {
    const match = new RegExp('"' + key + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")').exec(metadata);
    try { return match ? JSON.parse(match[1]) : ''; } catch { return ''; }
  };
  return { caption:value('caption'), bg:value('bg'), ops, draw:!/"draw"\s*:\s*false\b/i.test(metadata) };
}

function coordinate(value, size) {
  const input = typeof value === 'number' ? value : (typeof value === 'string' && /^-?\d{1,3}(?:\.\d{1,3})?$/.test(value) ? Number(value) : NaN);
  // 接受边缘的取整误差。偏离画布太多的坐标没有足够信息可以恢复。
  if (!Number.isFinite(input) || input < -8 || input > size + 7) return null;
  return Math.max(0, Math.min(size - 1, Math.round(input)));
}

function renderBitmap(obj, { counts, transparent = false, size = SIZE, width = size, height = size } = {}) {
  if (!Array.isArray(obj?.ops) || !obj.ops.length) throw new PixelPlanError('画稿没有笔画');
  if (!EDITABLE_PIXEL_SIZES.includes(size) || ![width,height].every(n => Number.isInteger(n) && n >= 1 && n <= size)) throw new PixelPlanError('画布尺寸不支持');
  const pixels = Buffer.alloc(width * height * 4);
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  const put = (x,y,ink) => pixels.writeUInt32LE(ink, 4 * (y * width + x));
  const bg = transparent ? 0 : (color(obj.bg) ?? color(DEFAULT_BACKGROUND));
  if (!transparent) {
    const pattern = Buffer.alloc(4);
    pattern.writeUInt32LE(bg);
    pixels.fill(pattern);
  }
  let previousColor;
  for (const op of obj.ops.slice(0, 64)) {
    const fields = Array.isArray(op) && op.length <= 6 ? [...op] : typeof op === 'string' && op.length <= 96
      ? op.normalize('NFKC').trim().split(/[\s,]+/) : [];
    // 有些模型连续作画时只在第一笔写颜色，后续笔画沿用同一支笔。
    if (fields.length === 5 && previousColor !== undefined) fields.splice(1, 0, previousColor);
    if (fields.length !== 6) continue;
    const kind = typeof fields[0] === 'string' ? fields[0].toUpperCase() : '';
    const type = Object.hasOwn(SHAPES, kind) ? SHAPES[kind] : '';
    const ink = color(fields[1]);
    const coordinates = fields.slice(2).map(value => coordinate(value, size));
    if (!type || ink === null || coordinates.includes(null)) continue;
    const [x1,y1,x2,y2] = coordinates.map((value,i) => Math.round(value * ((i % 2 ? height : width) - 1) / (size - 1)));
    previousColor = fields[1];
    if(counts && ink!==bg) counts[type]=(counts[type] || 0)+1;
    if (type === 'L') {
      const steps = Math.max(Math.abs(x2-x1), Math.abs(y2-y1), 1);
      for (let i=0; i<=steps; i++) put(Math.round(x1+(x2-x1)*i/steps), Math.round(y1+(y2-y1)*i/steps), ink);
      continue;
    }
    const rx = (Math.abs(x2-x1)+1)/2, ry = (Math.abs(y2-y1)+1)/2;
    const left = Math.min(x1,x2), right = Math.max(x1,x2);
    const cx = (x1+x2)/2, cy = (y1+y2)/2;
    // 与逐点判断使用相同的椭圆边界。找到左端就能镜像得到右端，整行一次填完。
    const fill = littleEndian ? ink :
      (ink >>> 24) | ((ink >>> 8) & 0xff00) | ((ink & 0xff00) << 8) | (ink << 24);
    for (let y=Math.min(y1,y2); y<=Math.max(y1,y2); y++) {
      let x = left;
      if (type === 'E') {
        const dy2 = ((y-cy)/ry)**2;
        while (x <= cx && ((x-cx)/rx)**2 + dy2 > 1) x++;
        if (x > cx) continue;
      }
      words.fill(fill, y*width+x, y*width+right-(x-left)+1);
    }
  }
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels.readUInt32LE(i) !== bg) return pixels;
  }
  throw new PixelPlanError('画稿里没有可显示的笔画');
}

module.exports = { SIZE, OUTPUT_LIMIT, PixelPlanError, pixelPrompt, decodePixelPlan, renderBitmap };
