// image.js - 画图与看图
// 画图：POST {baseUrl}/images/generations（OpenAI 兼容），返回 b64 或 url 都认
// 看图：把图片作为 image_url 片段塞进聊天消息（多模态），不是单独接口
// 这里只放规则与纯函数；网络与落盘由主进程调用
const fs = require('fs');
const path = require('path');
const { localDateKey } = require('./util');
const {fromFile}=require('./file-context');
const {withoutThanks,withdrawnAtEnd}=require('./dialogue');

// 128 用于继续编辑旧画，新画默认 256。
const EDITABLE_PIXEL_SIZES = Object.freeze([128, 256, 512]);
const DRAW_SIZES = ['1024x1024', '1024x768', '768x1024'];
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;   // 单张上限，防一次吃满内存
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const IMAGE_DIR_NAME = '图片';   // data 下的目录名，全项目只有这一处定义

const DEFAULT_IMAGE_CFG = {
  drawMode: 'pixel',
  pixelSize: 256,
  enabled: false,          // 允许它画图（默认关，花钱的东西不默认开）
  providerId: '',          // 用哪家的钥匙（空 = 第一家能用的）
  model: '',               // 画图模型名
  size: '1024x1024',
  autonomous: false,       // 它自己也能画（每天有上限）
  maxPerDay: 2,
  reviewDrafts: false,     // 私人草稿另行允许，普通画后检查不包含它
  vision: false,           // 允许它看图（默认关）
  visionProviderId: '',    // 看图用哪家（留空沿用图像服务商，再取首家可用服务商）
  visionModel: ''          // 空 = 用该服务商的默认模型
};

function cfgOf(raw) {
  const d = Object.assign({}, DEFAULT_IMAGE_CFG, raw && typeof raw === 'object' ? raw : {});
  const num = (v, lo, hi, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : def;
  };
  return {
    drawMode: d.drawMode === 'image' ? 'image' : 'pixel',
    pixelSize: d.pixelSize === 512 ? 512 : DEFAULT_IMAGE_CFG.pixelSize,
    enabled: d.enabled === true,
    providerId: String(d.providerId || '').trim().slice(0, 40),
    model: String(d.model || '').trim().slice(0, 80),
    size: DRAW_SIZES.includes(d.size) ? d.size : '1024x1024',
    autonomous: d.autonomous === true,
    maxPerDay: num(d.maxPerDay, 0, 10, 2),
    vision: d.vision === true,
    reviewDrafts: d.reviewDrafts === true,
    visionProviderId: String(d.visionProviderId || '').trim().slice(0, 40),
    visionModel: String(d.visionModel || '').trim().slice(0, 80)
  };
}

// 判断这句话是不是"要它画一张"：只是关键词先筛，跟"提醒/联网"同一套做法
const DRAW_WORDS = /(画|绘)(一|个|张|幅|下|只|条|幅)|给我画|帮我画|能不能画|可以画|画张|画幅/;
const DRAW_COMMAND = /^(?:(?:请你?|帮我|给我|麻烦你|我想让你|能不能)\s*)*(?:画图|绘图|生成(?:一[张幅个])?(?:图片|图像|插画|照片)|(?:画|绘制)(?:一[张幅个])?(?:图片|插画|图像))(?=$|[\s:：，,。！？!?]|(?:一|一个|一只|一朵|关于|内容|主题|描绘|上面|里面|给我|画面))/;
const GENERATE_SUBJECT = /^(?:(?:请你?|帮我|给我|麻烦你)\s*)*生成(?:一[张幅个])(.+?)(?:的)?(?:图片|图像|插画|照片)[。！!]?$/;
// 明确说“你画的”可以往前找；只说“这张图”时，以最近提到的图片为准。
function artworkQuestion(text) {
  const s = String(text || '').trim();
  if (!s || DRAW_COMMAND.test(s) || GENERATE_SUBJECT.test(s)) return '';
  if (/重(?:新)?画|再画|另画|再给我画|(?:照着|仿照|参照).{0,40}画/.test(s)) return '';
  if (/^(?:请你?|你能不能|你能|你可以|能不能|可以|麻烦你|我想让你|你)?\s*(?:(?:给我|帮我)画(?![的过了])|(?:画|绘制)(?:一[张幅个只]|个|张|幅|只))/.test(s)) return '';
  if (!/什么|啥|哪|怎|多少|几[个只种朵]|吗|么|[？?]|是不是|有没|记得|识别|认[得出]|看[懂清看]|看一下|介绍|描述|解释|说说|讲讲|画的内容/.test(s)) return '';
  if (/(?:你|自己)(?:自己|今天|昨天|前天|刚刚|刚才|刚|之前|上次|以前|给我|帮我|亲手|最近|都|到底|是|在){0,5}(?:画(?:的|了|过|完|出|什么|啥)|绘制的)/.test(s) ||
      /(?:你(?:自己)?的|刚才的|上(?:一)?[张幅]的?)作品|刚(?:刚|才)?(?:给我|帮我)?画的/.test(s)) return 'own';
  if (/(?:这|那|上(?:一)?)(?:一)?[张幅个](?:像素)?(?:图|画)|(?:图|画)(?:上|中|里面|里)(?:面)?(?:是|有|画|的)|^画的(?:是)?(?:什么|啥)/.test(s)) return 'shown';
  return '';
}

const generatedImagePath = value => typeof value === 'string' && /^(?:图片[\\/])?(?:像素画|画)-[^\\/:]+\.(?:png|jpe?g|webp|gif)$/i.test(value);
const stopDrawing = /(?:不要|不用|不需要|不必|不许|不准|别(?!忘)|停止|取消|暂停|不想(?:让你|要你)?|没(?:让|叫)你)\s*(?:再|继续|现在|给我|为我|帮我|替我|去|开始|让你|你|重复|自动|主动|自己|这次|马上|着急|急着|尝试|重新|任何|进行){0,8}\s*(?:画|绘|生成(?:一[张幅个])?[^，,。！？!?\n]{0,30}?(?:图片|图像|插画))/;
function cancelsDrawing(text) {
  const s=String(text || '');
  return stopDrawing.test(s) || /(?:先|暂时)?不画了|(?:画图|绘图)(?:任务)?(?:先)?(?:取消|暂停|停止)/.test(s) ||
    withdrawnAtEnd(s) || /[，,。；;！!]\s*(?:先|暂时)?(?:别|不要|不用)(?:再)?生成[了吧啦。！!]*$/u.test(withoutThanks(s));
}
// 私人画和草稿既不能当作待分享的心愿，也不能由旧约定重新带入主动聊天。
function privateDrawing(text) {
  return /留给(?:我)?自己|(?:只|就)(?:想)?(?:给|画给|让)?(?:我)?自己(?:看|欣赏)|(?<!你)自己留着/u.test(text) ||
    /(?:先|只)(?:当|做|留作|存为|存成)(?:个|一张)?草稿/u.test(text) ||
    /(?:别|不(?:想|打算|准备|要|愿意)?)(?:公开|分享|给(?:你|别人|其他人)看|发(?:出来|出去|给你|到聊天|[了啦吧。！？！，,；;]|$))/u.test(text);
}
function subjectKey(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/gu, '').replace(/^(?:[这那]一?|一)[只张幅朵个条棵](?=.)/u, '').replace(/[。！!\s]+$/u, '');
}

function drawingStopped(store, subject, time, now = new Date(), includePause = true) {
  const key = subjectKey(subject);
  const stops = store.emotion?.drawingStops;
  return Array.isArray(stops) && stops.some(stop => stop?.key && subjectKey(stop.key) === key &&
    (Date.parse(time) || 0) <= stop.before && (!stop.until || (includePause && now.getTime() < stop.until)));
}

// 私人画和草稿即使出现在旧版待发队列里，也不能因此变成要主动分享的画。
function isPrivateSketch(emotion,rel) {
  if(!generatedImagePath(rel) || !Array.isArray(emotion.life?.sketches)) return false;
  const name=s=>s.replace(/^图片[\\/]/,'').toLowerCase();
  const key=name(rel);
  return emotion.life.sketches.some(s=>generatedImagePath(s?.image) && name(s.image)===key);
}

function queuedDrawingReady(store,item,now) {
  if(!item || (item.started!=null && !(Date.parse(item.started)<=+now)) ||
     isPrivateSketch(store.emotion,item.rel) || drawingStopped(store,item.subject,item.started,now)) return false;
  if(!item.wishId) return true;
  const wish=store.workshopWishes?.find(w=>w.id===item.wishId);
  if(wish && (wish.cancelledAt || wish.status==='finished' || wish.pausedUntil>+now || Date.parse(wish.time)>+now)) return false;
  return !require('./plan-state').blocked(store.story?.plans?.find(p=>p.id===item.wishId),now);
}

// 新记录按画题和愿望时间标记格式重试。兼容旧存档里仅有的一张待重试画。
function formatRetry(emotion,subject,time) {
  const key=subjectKey(subject);
  const row=Array.isArray(emotion.drawingFailures) &&
    emotion.drawingFailures.findLast(f=>f?.key===key && f.time===time);
  if(row && typeof row.retryFormat==='boolean') return row.retryFormat && row.failures===1;
  return !!key && subjectKey(emotion.drawFormatRetry)===key && (!emotion.drawRetrySource || emotion.drawRetrySource===time);
}

// 近期聊天、到期承诺和钉住的心愿共用重试资格。新提出的同题请求独立计算。
function mayScheduleDrawing(store,subject,time,now) {
  const key=subjectKey(subject), start=Date.parse(time);
  if(!key || start>+now || drawingStopped(store,subject,time,now)) return false;
  if(store.story?.plans?.some(p=>subjectKey(p.subject)===key && Date.parse(p.queued||p.time)>=start &&
    (p.stage==='research' || require('./plan-state').blocked(p,now)))) return false;
  const e=store.emotion;
  const failed=Array.isArray(e.drawingFailures)?e.drawingFailures:[];
  const retry=formatRetry(e,subject,time);
  const eligible=w=>retry && !(w.failures>=2) && +now-Date.parse(w.failedAt)>=30*60000;
  for(const w of store.workshopWishes || []) {
    if(subjectKey(w.subject)!==key || Date.parse(w.time)<start) continue;
    if(w.cancelledAt || w.pausedUntil>+now || w.status==='finished' || (w.status==='failed' && !eligible(w))) return false;
  }
  const failure=failed.findLast(f=>f?.key===key && (f.time===time ||
    (f.retryFormat===undefined && Date.parse(f.time)>=start)));
  return !failure || eligible(failure);
}

function simpleDrawCancellation(text) {
  const s = withoutThanks(text).replace(/^麻烦你?[，,]?\s*/u,'').replace(/[。！!]+$/, '');
  return s.length <= 50 && !/[，,；;？?\n]|但|不过|而是|告诉|解释|回答|聊聊|讲个/.test(s) && /^(?:我(?:说了|说过)?|请你?|这次|现在|以后|今后|先|暂时|你){0,6}\s*(?:不要|不用|不需要|不必|不许|不准|别|停止|取消|暂停|不画了)/.test(s) && cancelsDrawing(s);
}

// 把对已有画作的追问放在“要画一张”的动词匹配之前。疑问句不能仅凭出现“画一只”就生成。
function drawingInquiry(text) {
  const raw=String(text || '').trim();
  if(!/画|绘/.test(raw) || /^(?:画图|绘图)\s*[:：]/.test(raw) || /提醒我|叫我|喊我/.test(raw)) return null;
  const q=raw.replace(/[呀呢啊吗啦吧哦？?。！!\s]+$/u,'');
  const evaluation=/(?:画得(?:怎么样|好不好|如何|好吗|好看|像不像)|画得好|画得像|画得漂亮|画得不错|画得好看)$/.exec(q);
  const done=/(?:进度(?:到哪(?:里|儿)?|怎么样|如何|怎样)?|画到哪(?:里|儿)?|画没画好|画完|画好|画出来|画完了没|画好了没|完成)(?:了?没(?:有)?|了)?$/.exec(q);
  const suffix=evaluation || done;
  if(!suffix) return null;
  if(evaluation ? !/[?？吗呢]|怎么样|如何|好不好|像不像/.test(raw) : !/[?？吗呢呀]|没|进度|到哪|如何|怎样/.test(raw)) return null;
  let topic=q.slice(0,suffix.index).replace(/(?:[，,、\s]|你|现在|已经|到底|有没有|还|都|的)+$/u,'');
  if(!topic && !/画/.test(suffix[0])) return null;
  topic=topic.replace(/^(?:(?:上次|之前|刚才|昨天|今天|前几天|那天|前天|我|你|曾经|说过|说好|说|想|要|答应|让你|叫你|请你|准备|打算|帮我|给我|替我|为我)\s*){0,12}(?:画(?:了|的)?|绘制的?)/u,'')
    .replace(/^(?:上次|之前|昨天|今天|那天|刚才)/u,'').replace(/^(?:你)?答应我的/u,'').replace(/^(?:那|这|一)一?[幅张只朵个条棵]/u,'').trim();
  if(!topic && /^(?:我|今天我|昨天我)画/.test(raw)) return null;
  if(!/^[\p{L}\d ·《》“”]{0,80}$/u.test(topic) || /提醒|假如|如果|别|不要|不需要|等你|什么时候|能不能|能否/.test(topic)) return {kind:'unclear'};
  return {kind:evaluation?'review':'progress',topic:subjectKey(topic)};
}

function originalArtwork(messages,image) {
  return messages.findLast(m=>m?.role==='assistant' && !m.localOnly && m.image===image) || {image};
}

function recentArtwork(text, messages, now = new Date()) {
  const inquiry=drawingInquiry(text);
  if(inquiry?.kind==='review') {
    const topic=inquiry.topic;
    const matches=new Map();
    for(let i=0;i<messages.length;i++) {
      const m=messages[i];
      if(m.role!=='assistant' || !generatedImagePath(m.image) || m.localOnly || fromFile(m,messages[i-1])) continue;
      if(!topic || /^(?:画|图|作品|它)$/.test(topic) || subjectKey(m.drawingSubject).includes(topic)) matches.set(m.image,m);
    }
    if(matches.size===1) return matches.values().next().value;
    return {reason:'我还不能确定你想评价哪张画。点开原画选「就这张画提问」，我再看具体细节。'};
  }
  let kind = artworkQuestion(text);
  if (!kind && /(?:昨天|前天|今天|上次|之前).{0,6}画(?:的|过的)/.test(text) && /[？?]|什么|哪|颜色|描述|说说/.test(text)) kind = 'own';
  if (!kind && messages.at(-1)?.role === 'assistant' && generatedImagePath(messages.at(-1)?.image) &&
      /^(?:这是什么|这是啥|(?:这|它|背景|那只|这只|这朵).{0,14}(?:什么颜色|有几个|有几只))[呢吗呀？?。]*$/.test(String(text).trim())) kind = 'shown';
  if (!kind) return null;
  const lastImage = messages.findLast(m => m?.image);
  const pointsAtPicture = /(?:这|那)(?:一)?(?:张|幅)(?:图|画|图片)?(?:是你|是不是你)/.test(text);
  const datedWork=/(?:今天|昨天|前天).{0,8}画(?:的|过的|了)/.test(text);
  if (!datedWork && (kind === 'shown' || pointsAtPicture)) {
    if (generatedImagePath(lastImage?.image)) return originalArtwork(messages,lastImage.image);
    return pointsAtPicture ? { reason:'这张图没有和我的作画记录对上，暂时不能确定作者。' } : null;
  }
  let works = messages.filter(m => m?.role === 'assistant' && !m.localOnly && generatedImagePath(m.image));
  const day = String(text).match(/前天|昨天|今天/);
  if (day) {
    const date = new Date(now);
    date.setDate(date.getDate() - ({前天:2, 昨天:1, 今天:0})[day[0]]);
    works = works.filter(m => m.time && localDateKey(new Date(m.time)) === localDateKey(date));
  }
  const requested = String(text).match(/画(?:过的|的)\s*(?:(?:那|这|一)[幅张只个朵])?([\p{L}\d]{1,45}?)(?=是|有几|有多|上面|里面|画面|什么|颜色|[的，,。？?]|$)/u);
  const subject = requested?.[1]?.replace(/^(?:一[只朵个张幅]|那[只朵个张幅])/, '').replace(/[呢吗啊呀吧]+$/, '');
  const named = subject && !/^(?:什么|啥|是|有|怎么|哪|吗|么|图|画|作品|图片|那张|这张)/.test(subject);
  if (named) works = works.filter(m => String(m.drawingSubject || m.content || '').includes(subject));
  if (day || named) {
    works = [...new Map(works.map(m => [m.image, m])).values()];
    if (!works.length) return {reason:'最近的作画记录里没有对上这个画题或日期。可以从聊天记录点开那张画，再选「就这张画提问」。'};
    if (works.length > 1 && !/最近一[幅张]|最后一[幅张]/.test(text)) return {reason:'有好几张画符合。请点开想问的那张，再选「就这张画提问」。'};
  }
  return works.at(-1) || {};
}

function artworkMemoryReply(item, reason) {
  if (item?.sameOriginal) return '这张是我之前画的，我们后来还一起打开过它。' + reason + '，这次没能看图核对细节。';
  if (item?.shared) return '这是我们一起画的。' + reason + '，这次没能看图核对细节。';
  if (item.reason) return item.reason;
  if (!item.image) return '这段聊天里还没找到我以前画的图。';
  const subject = String(item.drawingSubject || '').trim().slice(0, 200);
  const caption = String(item.content || '').trim().slice(0, 180);
  const record = subject ? '我当时要画的是“' + subject + '”。' :
    caption ? '我当时的配文是“' + caption + '”。' : '记录里只留下了这张画的文件名。';
  return record + reason + '，这次没能看图核对细节。';
}
function looksLikeDrawAsk(text) {
  const s = String(text || '');
  if (!s) return false;
  if (cancelsDrawing(s)) return false;
  if (drawingInquiry(s)) return false;
  if (/^(?:请)?画[\p{Script=Han}][！!。]?$/u.test(s.trim()) && !/画[家质展册板布廊室法风笔作面图了过完好画吧呢的得师]/u.test(s)) return true;
  if (DRAW_COMMAND.test(s.trim()) || GENERATE_SUBJECT.test(s.trim())) return true;
  // 咨询画法和回忆以前的请求都不应启动生成。
  if (/(?:教教?我|教一下我|教我一下|我想学|如何|怎样|怎么|步骤|教程)[^，。！？!?]{0,32}画|(?:记得|还记不记得|记不记得).*让你画/u.test(s)) return false;
  if (/^(?:谢谢|多谢|感谢).{0,40}(?:画的|画了|画过)|^(?:(?:昨天|前天|今天|刚才|刚刚|上次|之前)你|你(?:昨天|前天|今天|刚才|刚刚|上次|之前)?)(?:(?:给|帮|为)我)?(?:画了|画过|已经画|画的)/u.test(s.trim())) return false;
  if (artworkQuestion(s)) return false;
  if (!DRAW_WORDS.test(s)) return false;
  // 叙述、转述或混合请求交给意图判断，只有明确的新绘图要求才走直达路径。
  if (!/^(?:(?:麻烦你?|请你?|能不能|可以|可不可以|能|你|现在|那就|那|就|再|重新|给我|帮我|替我|为我|我想让你|我想请你|来|继续|快|先)\s*){0,10}(?:画|绘)/u.test(s.trim())) return false;
  // 排除"画风怎么样""这句话怎么画"这类不是要图的问法
  if (/画风|画法|怎么画|画得|画家|动画|漫画|画画课/.test(s) && !/(一张|一幅|画只|画个|画张|给我画|帮我画)/.test(s)) return false;
  // "画个圈/画条线/画个表格"通常是要文字示意，不该去调按张计费的接口
  if (/画(一?[个条张幅])?\s*(圈|线|表格|流程图|示意图|结构图|框图|脑图|思维导图|折线|时间线|坐标)/.test(s)) return false;
  return true;
}

// 从"给我画一只在雨里的猫"里抠出画什么：去掉请求动词与语气词
function drawSubject(text) {
  let s = String(text || '').trim();
  const generated = s.match(GENERATE_SUBJECT);
  if (generated) return generated[1].trim().slice(0, 200);
  if (DRAW_COMMAND.test(s)) return s.replace(DRAW_COMMAND, '').replace(/^[\s：:，,]+|[\s。！？!?]+$/g, '').slice(0, 200);
  s = s.replace(/^(?:(?:请你?|帮我|给我|能不能|可以|能|麻烦你?)\s*)+/, '');
  s = s.replace(/^(?:画图|生成(?:一张)?图片|绘图)\s*[：:]\s*|^(?:画一张|画一幅|画一个|画一只|画条|画张|画幅|画个|画一画|画一下|画下|画吧|画)/, '');
  s = s.replace(/[。！？!?，,、\s]+$/g, '').trim();
  return s.slice(0, 200);
}

function buildGenBody({ prompt, model, size }) {
  if (/^agnes-image-2\.[15]-flash$/i.test(model)) {
    const ratio = { '1024x768': '4:3', '768x1024': '3:4' }[size] || '1:1';
    return { model, prompt: String(prompt || '').slice(0, 1000), size: '1K', ratio, return_base64: true };
  }
  return {
    model: String(model || ''),
    prompt: String(prompt || '').slice(0, 1000),
    n: 1,
    size: DRAW_SIZES.includes(size) ? size : '1024x1024',
    response_format: 'b64_json'
  };
}

// 各家回包不一样：OpenAI/智谱是 data[]，硅基流动是 images[]，都可能给 url 而不是 base64
function extractImage(data) {
  if (!data || typeof data !== 'object') return null;
  const first = (Array.isArray(data.data) && data.data[0]) || (Array.isArray(data.images) && data.images[0]) || data;
  // 极小的图（1x1 PNG 的 base64 只有 92 字符）也要认，所以门槛放到 40
  if (typeof first.b64_json === 'string' && first.b64_json.length >= 40) return { b64: first.b64_json };
  if (typeof first.url === 'string' && /^https?:\/\//i.test(first.url)) return { url: first.url };
  return null;
}

// data:image/png;base64,xxxx → {mime, buf}
function decodeDataUrl(dataUrl) {
  const s = String(dataUrl || '');
  if (s.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 4096) return null;
  const m = s.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (!buf.length || buf.length > IMAGE_MAX_BYTES) return null;
  return { mime: m[1].toLowerCase(), buf };
}

function extForMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  return '.jpg';
}

function toDataUrl(buf, mime) {
  return 'data:' + (mime || 'image/jpeg') + ';base64,' + (Buffer.isBuffer(buf) ? buf : Buffer.from(buf)).toString('base64');
}

function storedImageRoot(imageDir) {
  const expected = path.join(fs.realpathSync(path.dirname(imageDir)), path.basename(imageDir));
  if (!fs.lstatSync(imageDir).isDirectory() || path.relative(expected, fs.realpathSync(imageDir))) {
    throw new Error('图片目录位置已改变');
  }
  return expected;
}

// 存进 data/图片/：画-20261206-161500.png；同名就加 -2、-3
// 异步写：单张最大 8MB，同步写会把主进程卡 10~30ms
async function saveImage(imageDir, buf, ext, now = new Date(), prefix = '画') {
  fs.mkdirSync(imageDir, { recursive: true });
  storedImageRoot(imageDir);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
  const safeExt = IMAGE_EXTS.has(String(ext || '').toLowerCase()) ? String(ext).toLowerCase() : '.png';
  const stem = String(prefix || '画') + '-' + stamp;
  for (let index = 1; ; index++) {
    const name = stem + (index === 1 ? '' : '-' + index) + safeExt;
    const abs = path.join(imageDir, name);
    let file;
    try {
      file = await fs.promises.open(abs, 'wx');
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    try {
      try { await file.writeFile(buf); } finally { await file.close(); }
    } catch (e) {
      try {
        storedImageRoot(imageDir);
        await fs.promises.unlink(abs);
      } catch { /* 保留原写入错误。 */ }
      throw e;
    }
    return { abs, rel: relFor(name) };
  }
}

// 读图只允许在 图片 目录里（防这条通道被当成任意文件读取）
// 文件名 → 存进聊天记录里的相对路径（统一用正斜杠）
function relFor(name) {
  return IMAGE_DIR_NAME + '/' + String(name).replace(/\\/g, '/');
}

function isInsideDir(dir, target) {
  try {
    const base = path.resolve(dir);
    const full = path.resolve(dir, target);
    return full === base || full.startsWith(base + path.sep);
  } catch (e) {
    return false;
  }
}

// 把图片塞进最后一条用户消息，变成多模态消息（不动历史里的纯文本）
function attachImage(messages, dataUrl) {
  const out = (Array.isArray(messages) ? messages : []).map(m => Object.assign({}, m));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role !== 'user') continue;
    out[i] = {
      role: 'user',
      content: [
        { type: 'text', text: String(out[i].content || '（看看这张图）') },
        { type: 'image_url', image_url: { url: dataUrl } }
      ]
    };
    break;
  }
  return out;
}

module.exports = {
  DEFAULT_IMAGE_CFG, EDITABLE_PIXEL_SIZES, DRAW_SIZES, IMAGE_MAX_BYTES, cfgOf, privateDrawing,
  subjectKey, drawingStopped, isPrivateSketch, queuedDrawingReady, mayScheduleDrawing, formatRetry, drawingInquiry, looksLikeDrawAsk, cancelsDrawing, simpleDrawCancellation, drawSubject, recentArtwork, originalArtwork, artworkMemoryReply, generatedImagePath, artworkQuestion, buildGenBody, extractImage,
  decodeDataUrl, extForMime, toDataUrl, saveImage, isInsideDir, attachImage,
  IMAGE_DIR_NAME, relFor, storedImageRoot
};
