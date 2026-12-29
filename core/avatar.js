// avatar.js - 形象规则：情绪→表情映射、用户的图从哪找、摸头的每日上限（纯函数，可测试）
const fs = require('fs');
const path = require('path');
const { localDateKey } = require('./util');

const EXPRESSIONS = [
  { key: 'idle', cn: '平静', files: ['平静', 'idle', 'default', 'normal'] },
  { key: 'happy', cn: '开心', files: ['开心', '高兴', 'happy'] },
  { key: 'sad', cn: '难过', files: ['难过', '伤心', 'sad'] },
  { key: 'shy', cn: '害羞', files: ['害羞', 'shy'] },
  { key: 'sleepy', cn: '困', files: ['困', 'sleepy', 'tired'] },
  { key: 'surprised', cn: '惊讶', files: ['惊讶', '吃惊', 'surprised'] }
];

// 顺序即优先级：同名时优先用前面的格式（静图比动图轻，所以 gif 放最后）
const EXTS = ['.png', '.webp', '.jpg', '.jpeg', '.gif'];
// 这几个是动图格式：不能走 nativeImage 解码，否则只剩第一帧
const ANIMATED_EXTS = ['.gif'];

// 桌面小人的可选尺寸（宽；高 = 宽 × 1.32）
const PET_SIZES = [120, 160, 200, 280];
const PET_ASPECT = 1.32; // 窗口高 = 宽 × 1.32，主进程建窗/拖动/换尺寸都从这里算
const PET_SIZE_LABELS = { 120: '小（120）', 160: '中（160）', 200: '大（200）', 280: '特大（280）' };
// 聊天窗里形象的显示高度（和桌面小人不是一套档位，别混用）
const AVATAR_SIZES = [120, 160, 220];

function petHeight(width) {
  return Math.round(Number(width) * PET_ASPECT);
}

function petSizeLabel(size) {
  return PET_SIZE_LABELS[size] || `自定义（${size}）`;
}

function normalizePetSize(v, fallback = 160) {
  const n = Number(v);
  return PET_SIZES.includes(n) ? n : fallback;
}

// 心情是模型自由写的字，这里按关键词归到有限几种表情
const MOOD_RULES = [
  { key: 'surprised', re: /惊|意外|没想到|震/ },
  { key: 'shy', re: /害羞|脸红|羞|不好意思/ },
  { key: 'sad', re: /难过|失落|低落|委屈|伤心|沮丧|孤单|想他|不安/ },
  { key: 'sleepy', re: /困|睡|累|倦|哈欠/ },
  { key: 'happy', re: /开心|高兴|愉快|兴奋|满足|雀跃|甜|暖|欢喜/ }
];

function normalizeFeeling(value) {
  return String(value || '').replace(/(?:不再|没有|并非|不是)不(?:开心|高兴|愉快|满足)/g,'')
    .replace(/(?:不再|没有|没那么|并不|不太|不)(?:喜欢|想睡|想哭|疲惫|脸红|难过|伤心|失落|不安|困|累|疲倦|惊讶|害羞)/g,'')
    .replace(/(?:并不|不太|不)(?:开心|高兴|愉快|满足)/g,'失落');
}

function expressionForMood(mood) {
  const m=normalizeFeeling(mood);
  if(m.startsWith('渐渐平复')) return 'idle';
  for (const r of MOOD_RULES) if (r.re.test(m)) return r.key;
  return 'idle';
}

// 一句回复里的情绪 → 表情（让它"说到哪变到哪"）
// 返回 null 表示这句话没有明显情绪，保持当前表情不变
// 顺序即优先级：惊讶 > 害羞 > 难过 > 困 > 开心（一句话里同时出现时，取更强烈的）
const TEXT_RULES = [
  { key: 'surprised', re: /惊|居然|没想到|天哪|天啊|真的假的|欸\?|咦/ },
  { key: 'shy', re: /害羞|脸红|不好意思|别这样|羞/ },
  { key: 'sad', re: /难过|伤心|失落|委屈|想哭|呜呜|孤单|不开心/ },
  { key: 'sleepy', re: /好困|困了|困死|困啊|想睡|打哈欠|累了|晚安/ },
  { key: 'happy', re: /开心|高兴|哈哈|嘿嘿|笑死|太棒|好耶|喜欢|嘻嘻/ }
];

// API 模式下模型只回一个词，把词映射回表情键；neutral/看不懂 → null（不改表情）
// 否定式单独列出来：靠长词优先才能压过 "happy"
const TOKEN_MAP = {
  happy: 'happy', glad: 'happy', joy: 'happy', 开心: 'happy', 高兴: 'happy',
  sad: 'sad', unhappy: 'sad', 难过: 'sad', 伤心: 'sad',
  'not happy': 'sad', "isn't happy": 'sad', 'not glad': 'sad', 不开心: 'sad', 不高兴: 'sad',
  shy: 'shy', embarrassed: 'shy', 害羞: 'shy',
  surprised: 'surprised', surprise: 'surprised', shocked: 'surprised', 惊讶: 'surprised',
  sleepy: 'sleepy', tired: 'sleepy', 困: 'sleepy', 疲惫: 'sleepy',
  neutral: null, calm: null, 平静: null, 中性: null
};

// 长词优先匹配：按对象键序扫，"unhappy" 会先命中 "happy" → 判成开心（老 bug）
const TOKEN_RULES = Object.entries(TOKEN_MAP).sort((a, b) => b[0].length - a[0].length);

function expressionFromToken(text) {
  // 先把空白归一、弯引号变直引号：模型常回 "is  not happy" / "isn’t happy"，
  // 不归一的话前者匹配不到 "not happy"，后者匹配不到 "isn't happy"，都会判成开心
  const raw = normalizeFeeling(text).replace(/失落/g,'sad').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ')
    .replace(/\b(?:not|isn't|wasn't) (?:shy|sleepy|tired|surprised|surprise|shocked|embarrassed|sad|unhappy)\b/g,'').trim();
  if (!raw) return null;
  // 模型可能多回一点（"happy." 或 "情绪是 happy"），按词扫描而不是全等
  for (const [word, key] of TOKEN_RULES) {
    if (raw.includes(word)) return key;
  }
  return null;
}

function expressionForText(text) {
  const t = normalizeFeeling(text);
  if (!t) return null;
  for (const r of TEXT_RULES) if (r.re.test(t)) return r.key;
  return null;
}

// 目录内容的小缓存：按目录 mtime 失效。
// 以前每个表情做 40 次 existsSync（5 名称 × 4 扩展 × 2 目录），六个表情一轮 240 次系统调用；
// 现在每次只 readdir 一次并建"小写名 → 真实名"的表，文件名大小写敏感的问题也一并解决
const dirCache = new Map();
// 索引只是“先在心里有个数”：命中就直接返回；没命中仍按候选文件名直接探测，
// 保证用户刚拷进去的图立刻生效（试过加 2 秒的“完全信任窗口”，确实更快，但会让
// “刚放进去的图 2 秒内看不到”，测试也是因此拦回来的——正确性优先于这点耗时）。

function dirEntry(dir) {
  try {
    const st = fs.statSync(dir);
    const hit = dirCache.get(dir);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit;
    const names = new Map();
    for (const n of fs.readdirSync(dir)) names.set(n.toLowerCase(), n);
    const entry = { mtimeMs: st.mtimeMs, names };
    dirCache.set(dir, entry);
    return entry;
  } catch (e) {
    return null;
  }
}

// 用户的图放这两处都认；文件名用中文或英文表情名（大小写不限）
function findUserImage(dataDir, expr) {
  const dirs = [path.join(dataDir, '形象'), path.join(dataDir, 'avatar')];
  for (const dir of dirs) {
    const entry = dirEntry(dir);
    if (!entry) continue;
    for (const name of expr.files) {
      for (const ext of EXTS) {
        const real = entry.names.get((name + ext).toLowerCase());
        if (real) return path.join(dir, real);
        const abs = path.join(dir, name + ext);
        if (fs.existsSync(abs)) { dirCache.delete(dir); return abs; }
      }
    }
  }
  return null;
}

// 摸头：每天最多涨 5 点亲密度；超了照样有反应，但不加数值
function patPlan(store, now = new Date()) {
  const today = localDateKey(now);
  const st = store.emotion.pat || { date: '', count: 0 };
  const count = st.date === today ? Number(st.count) || 0 : 0;
  if (count >= 5) return { allowed: false, add: 0, date: today, count };
  return { allowed: true, add: 1, date: today, count: count + 1 };
}

// 摸头的反应（本地随机一句，不花请求）
const PAT_LINES = ['嗯？', '嘿嘿…', '（眯起眼睛）', '别、别一直摸啦…', '被你摸得有点困了…', '再摸一下也可以。'];

// rnd 可注入：测试里能固定成 0 / 0.99 断言具体句子，不用"是这几句之一"
function patLine(rnd = Math.random) {
  return PAT_LINES[Math.floor(rnd() * PAT_LINES.length) % PAT_LINES.length];
}

module.exports = { EXPRESSIONS, PET_SIZES, PET_ASPECT, PET_SIZE_LABELS, AVATAR_SIZES, ANIMATED_EXTS, normalizePetSize, petHeight, petSizeLabel, expressionForMood, expressionForText, expressionFromToken, findUserImage, patPlan, patLine };
