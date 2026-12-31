// avatar.js - 形象规则：情绪→表情映射、用户的图从哪找、摸头的每日上限（纯函数，可测试）
const fs = require('fs');
const path = require('path');
const { localDateKey } = require('./util');

// 统一脚底位置和画幅，切换表情时不会让聊天内容左右跳动。
function face(key,cn,cell,files=[cn,key],sheet='pixel-faces'){
  const col=cell%3,row=Math.floor(cell/3);
  const center=sheet==='pixel-child'?[235,627,1036][col]:[232,623,1017][col];
  const pixel={sheet,x:center-140,y:[0,415,837][row],width:280,height:414};
  return {key,cn,files,pixel};
}
const EXPRESSIONS = [
  face('idle','平静',0,['平静','idle','default','normal'],'pixel-child'),
  face('happy','开心',1,['开心','高兴','happy'],'pixel-child'),
  face('sad','难过',0,['难过','伤心','sad']),
  face('shy','害羞',1),
  face('sleepy','困',8,['困','sleepy','tired'],'pixel-child'),
  face('surprised','惊讶',2,['惊讶','吃惊','surprised']),
  face('curious','好奇',3),
  face('thinking','思考',4),
  face('proud','得意',5,['得意','自豪','proud']),
  face('angry','生气',6),
  face('worried','担心',7),
  face('love','捧心',8,['捧心','喜欢','love'])
];

// 对照 pixel-child 和 pixel-faces 两张图集。这里只描述程序里的造型，不定义性格或真实身体。
const PIXEL_LOOK = '蓬松的棕色卷发，头顶一缕翘发带绿芽，棕色大眼睛，黄色连帽衫，棕色斜挎包';
const PIXEL_DETAILS = '胸前有小熊图案，包上挂着蓝色小鸟，穿深色短裤、白袜和红棕色运动鞋';
const POSES = {
  idle:'微笑站着',happy:'眯眼笑着挥手',sad:'含泪揉眼睛',shy:'闭眼脸红，双手抓着背带',
  sleepy:'盘腿坐着打盹',surprised:'睁大眼，双手贴着脸',curious:'睁着大眼睛，手搭在额前张望',
  thinking:'托着下巴',proud:'闭眼叉腰',angry:'皱眉抱臂',worried:'双手攥在胸前',love:'笑着捧一颗红心'
};

function avatarLines(store, now, mood) {
  const settings=store.settings?.avatar || {};
  const base=expressionForMood(mood);
  const snapshot=store.avatarSnapshot?.(now,base) || {};
  const key=snapshot.expression || base;
  const face=EXPRESSIONS.find(item=>item.key===key);
  const chat=settings.enabled===true,pet=store.settings?.pet?.enabled===true;
  const pixel=settings.style==='pixel' || snapshot.fromUser===false;
  const lines=['你在小屋里的像素形象：'+PIXEL_LOOK+'。',PIXEL_DETAILS+'。造型资料不代表能看见屏幕。'];
  if(!chat && !pet) return [...lines,'聊天头像和桌面小人均已关闭。'];
  const where=[chat?'聊天头像':'',pet?'桌面小人':''].filter(Boolean).join('和');
  if(!pixel){
    lines.push(where+(snapshot.fromUser?'当前用自定义图片，':'当前图片未确认，')+'不知道图中长相，不要套用小屋造型。');
    return lines;
  }
  const views=[chat?'聊天半身':'',pet?'桌面全身':''].filter(Boolean).join('、');
  lines.push(views+'沿用这个造型。'+(face?'本轮开始时的表情图是'+face.cn+'（'+POSES[key]+'）。':''));
  return lines;
}

// 只给明确画孩子本人的画题补内置特征，不改原画题、承诺和配文。
function portraitSubject(subject) {
  if(!/^(?:一[幅张个]|个|张|幅)?(?:你自己(?:的(?:样子|模样|自画像|肖像))?|你本人|你的(?:样子|模样|自画像|肖像)|自画像)(?:$|[，,。！!\s])/.test(subject)) return subject;
  return subject+'（参考小屋里的像素形象：'+PIXEL_LOOK+'，'+PIXEL_DETAILS+'。）';
}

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
const EXTRA_RULES = [
  {key:'angry',re:/生气|气鼓鼓|气死我了|气呼呼|恼火|愤怒/},
  {key:'worried',re:/担心|紧张|忐忑|担忧|有点慌/},
  {key:'curious',re:/好奇|想知道为什么|想弄明白/},
  {key:'thinking',re:/思考|让我想想|我想一想|我在想|琢磨|沉思/},
  {key:'proud',re:/得意|自豪|我做到了|我成功了|我厉害吧/},
  {key:'love',re:/捧心|喜欢你|爱你|抱抱|好想你|比心|心里暖暖/}
];
const MOOD_RULES = [
  ...EXTRA_RULES,
  { key: 'surprised', re: /惊|意外|没想到|震/ },
  { key: 'shy', re: /害羞|脸红|羞|不好意思/ },
  { key: 'sad', re: /难过|失落|低落|委屈|伤心|沮丧|孤单|想他|不安/ },
  { key: 'sleepy', re: /困|睡|累|倦|哈欠/ },
  { key: 'happy', re: /开心|高兴|愉快|兴奋|满足|雀跃|甜|暖|欢喜/ }
];

function normalizeFeeling(value) {
  return String(value || '')
    .replace(/没什么好得意|不想抱抱|不想你担心|别让你担心/g,'')
    .replace(/(?:不再|没有|没那么|并不|不太|不必|不用|不要|别|没|不|你是不是|你)(?:再|太|很|那么|有点|为我)?(?:生气|恼火|担心|紧张|担忧|好奇|得意|自豪|爱你|抱抱|思考|琢磨)/g,'')
    .replace(/(?:不再|没有|并非|不是)不(?:开心|高兴|愉快|满足)/g,'')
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
// 优先匹配具体情绪，再看泛用语气词（例如“嘿嘿，我做到了”）。
const TEXT_RULES = [
  ...EXTRA_RULES,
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
  ...Object.fromEntries(EXPRESSIONS.filter(e=>EXTRA_RULES.some(r=>r.key===e.key)).flatMap(e=>e.files.map(name=>[name,e.key]))),
  neutral: null, calm: null, 平静: null, 中性: null
};

// 长词优先匹配：按对象键序扫，"unhappy" 会先命中 "happy" → 判成开心（老 bug）
const TOKEN_RULES = Object.entries(TOKEN_MAP).sort((a, b) => b[0].length - a[0].length)
  .map(([word,key])=>[new RegExp(/^[a-z]/.test(word)?'\\b'+word+'\\b':word),key]);

function expressionFromToken(text) {
  // 先把空白归一、弯引号变直引号：模型常回 "is  not happy" / "isn’t happy"，
  // 不归一的话前者匹配不到 "not happy"，后者匹配不到 "isn't happy"，都会判成开心
  const raw = normalizeFeeling(text).replace(/失落/g,'sad').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ')
    .replace(/\b(?:not|isn't|wasn't) (?:shy|sleepy|tired|surprised|surprise|shocked|embarrassed|sad|unhappy|angry|worried|love|curious|thinking|proud)\b/g,'').trim();
  if (!raw) return null;
  // 模型可能多回一点（"happy." 或 "情绪是 happy"），按词扫描而不是全等
  for (const [pattern, key] of TOKEN_RULES) {
    if (pattern.test(raw)) return key;
  }
  return null;
}

// 只识别回复起始处的协议标记，正文里的示例、Markdown 和代码原样保留。
const FACE_HINT='回复开头用[face:表情]标注自己的神情，紧接正文。表情只选 '+EXPRESSIONS.map(e=>e.key).join('/')+'。';
function splitExpression(text) {
  const match=/^\s*\[face:\s*([^\]\r\n]{1,18})\]\s*/i.exec(text);
  if(!match) return {reply:text};
  const key=match[1].trim().toLowerCase();
  const face=EXPRESSIONS.find(e=>e.key===key || e.cn===key);
  return {reply:text.slice(match[0].length),expression:face?.key};
}

// 与断流重试共用。未收齐的协议头没有可展示的正文。
function expressionBody(text,complete=false) {
  const head=text.trimStart();
  if(!complete && ((head.length<=6 && '[face:'.startsWith(head.toLowerCase())) ||
      /^\[face:\s*[^\]\r\n]{0,18}$/i.test(head))) return '';
  return splitExpression(head).reply;
}

function expressionStream(emit) {
  let first=true,buffer='';
  return chunk=>{
    if(first){
      buffer=(buffer+chunk).trimStart();
      chunk=expressionBody(buffer);
      if(!chunk) return;
      first=false;
      buffer='';
    }
    if(chunk) emit(chunk);
  };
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

module.exports = { EXPRESSIONS, FACE_HINT, splitExpression, expressionBody, expressionStream, PIXEL_LOOK, PIXEL_DETAILS, avatarLines, portraitSubject, PET_SIZES, PET_ASPECT, PET_SIZE_LABELS, AVATAR_SIZES, ANIMATED_EXTS, normalizePetSize, petHeight, petSizeLabel, expressionForMood, expressionForText, expressionFromToken, findUserImage, patPlan, patLine };
