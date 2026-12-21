// util.js - 零碎小工具：本地日期键、月份键、数值钳制（纯函数，不依赖 Electron，可单测）
// 抽出来的原因：同一段"年月日补零"原先在 4 个文件里各写一遍，漏补零会让跨天判断悄悄出错

// 勿扰时段：支持跨零点（如 23 点到次日 8 点）
function inQuietHours(cfg, now = new Date()) {
  const c = Object.assign({ enabled: false, from: 23, to: 8 }, cfg || {});
  if (!c.enabled) return false;
  const h = now.getHours();
  const from = Number(c.from);
  const to = Number(c.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false;
  return from < to ? (h >= from && h < to) : (h >= from || h < to);
}

function proactiveInterval(settings) {
  return Math.max(5, Math.min(120, Number(settings.proactiveMinutes) || 15));
}

function localDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function validCalendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

// 模型偶尔省略月日的前导零或用斜杠。先校验日历再交给 Date，避免 2 月 29 日被顺延。
function parseDueDate(value) {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ]([01]?\d|2[0-3]):([0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?))?$/i.exec(value.trim());
  if (!parts) return null;
  const [,year,,month,day,hour,rest] = parts;
  const date = year + '-' + month.padStart(2,'0') + '-' + day.padStart(2,'0');
  if (!validCalendarDay(date)) return null;
  const due = new Date(hour ? date + 'T' + hour.padStart(2,'0') + ':' + rest : date);
  return Number.isFinite(due.getTime()) ? due : null;
}

// 聊天库写 ISO 时间。缺值、只有日期、越界日期和快于本机时钟的记录均不能作时间证据。
function recordedDate(value, now) {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(value);
  if (!parts) return null;
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date <= now ? date : null;
}

function localMinute(date) {
  return localDateKey(date) + ' ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
}

// 空 / 没传 / 非数字 → 回退默认值；其余钳到 [min, max]。
// 注意 0 是合法值：不能用 Number(v) || def（0 在 JS 里是"假值"，会把用户填的 0 点吞成默认值）
// 沿用历史导出名；此函数限制范围，保留区间内的小数。
function clampNumber(v, min, max, def) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
}

// 粗略估算 tokens：中日韩字符按 1 字 1 个算，其余按 4 字符 1 个算。
// 不是精确分词，但用来卡"别把 8k 的模型塞爆"足够了，也不会引依赖。
function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    // 用码点范围判断，不逐字符跑正则（8 千字的消息会跑 8 千次 RegExp.test）
    const c = ch.codePointAt(0);
    if ((c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff)
      || (c >= 0x3040 && c <= 0x30ff) || (c >= 0xac00 && c <= 0xd7af)) { cjk++; continue; }
    // 表情是代理对（一个字符两个码元），真实分词器通常占 2~4 个 token，按 2 算（8/4）
    if (c > 0xffff) { other += 8; continue; }
    other++;
  }
  return Math.ceil(cjk + other / 4);
}

// 多模态消息的 content 是数组（文本块 + 图片块）。直接 String() 会得到 "[object Object]"，
// 一张 1024px 的图在请求里实际要占上千 token，估成 0 会让"按上下文裁窗口"完全失效。
const IMAGE_TOKEN_COST = 800; // 单张图的粗略占用（各家视觉模型 500~1600 不等）

function estimateContentTokens(content) {
  if (Array.isArray(content)) {
    let n = 0;
    for (const part of content) {
      if (!part) continue;
      if (part.type === 'text') n += estimateTokens(part.text);
      else if (part.type === 'image_url' || part.image_url) {
        // 按图片体积分档：200px 的小图和 1024px 的图占的 token 差一倍以上
        const len = String((part.image_url && part.image_url.url) || '').length;
        n += len > 200000 ? 1200 : len > 60000 ? 800 : 400;
      }
      else n += estimateTokens(part.text || '');
    }
    return n;
  }
  return estimateTokens(content);
}

// 一段消息（[{role,content}]）一共多少 token：统计与超限判断都走这里
function sumTokens(messages) {
  return (Array.isArray(messages) ? messages : []).reduce((n, m) => n + estimateContentTokens(m && m.content), 0);
}

function localClockReading(now) {
  const h = now.getHours(), m = now.getMinutes();
  const period = h < 5 ? '凌晨' : h < 9 ? '早上' : h < 12 ? '上午' : h < 13 ? '中午'
    : h < 17 ? '下午' : h < 18 ? '傍晚' : '晚上';
  return localMinute(now).slice(-5) + '（' + period + (h > 12 ? h-12 : h) + '点' +
    (m ? (m < 10 ? '零' : '') + m + '分' : '整') + '）';
}

function clockQuestion(text, name) {
  let q = text.trim();
  if (typeof name==='string' && name && q.startsWith(name)) q = q.slice(name.length).replace(/^[，,、\s]+/u, '');
  return q.replace(/^(?:孩子|小朋友|小伙伴|宝贝|宝宝|小家伙)[啊呀]?[，,、\s]*/u,'')
    .replace(/^(?:(?:你好|请问(?:一下)?|我想问(?:一下)?|我(?:说|问)的是|麻烦(?:你)?(?:告诉我|说一下)|(?:你)?能(?:不能|否)告诉我|告诉我|你(?:知不知道|知道|觉得|猜猜?)|(?:请|帮我|麻烦)?你?再?(?:看一?看|看一下|看|瞧瞧|说说?|查一下|确认一下))[，,、\s]*)+/u, '')
    .replace(/^你?(现在|此刻|这会儿|当前)(?:再?(?:看一?看|看一下|告诉我|说说))?/u,'$1')
    .replace(/[？?。！!\s]+$/u, '').replace(/(?:了|吗|呢|呀|啊|啦|来着|嘛|(?<!什)么|吧){1,3}$/u, '');
}

function asksClock(q) {
  q=q.replace(/\s+/gu,'');
  const time = q.replace(/^(?:你那边|你那里|你这边)?(?:现在|这会儿|当前|此刻)?(?:你那边|你那里|你这边)?(?:已经|都)?/u, '');
  const clock = /^(?:是?几(?:点(?:钟|几分)?|时)|是?什么时间|的?时间(?:是多少|是什么|是几点)?|报个时|报一下时间)$/u;
  const periods=time.replace(/^(?:是|算是?)/u,'').split(/[，,、]?还是/u);
  const asksPeriod=periods.every(part=>/^(?:凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜里|深夜|白天|黑夜|白昼|夜晚|半夜|什么时段|哪个时段)$/u.test(part));
  return (clock.test(time) && (time !== q || !/^(?:时间|几时|什么时间)$/.test(time))) ||
    (asksPeriod && (time !== q || periods.length>1));
}

// 只取独立的末尾问句。前面还有别的任务、引文或指定地点时，保留整轮给正常对话处理。
function endsWithClockQuestion(text, name) {
  const parts=text.split(/[，,。！？?!；;…\n]+|(?=你再?(?:看一?看|看一下|说说|告诉我)(?:现在|此刻|这会儿))/u)
    .map(s=>s.trim()).filter(Boolean);
  if (parts.length<2) return false;
  if (/^(?:别(?:再)?(?:算|说|报|看|弄)错了?|说准一点|认真点|仔细看看|你知道吗|你说呢|谢谢)$/u.test(parts.at(-1))) parts.pop();
  const question=clockQuestion(parts.pop(),name);
  if (!/^(?:现在|此刻|这会儿|当前|你那边|你那里|你这边)/u.test(question) || !asksClock(question)) return false;
  // 限定为寒暄和对时的铺垫，避免把“我在东京，现在几点”或另一项请求吞掉。
  return parts.every(part=>{
    if (!clockQuestion(part,name)) return true;
    if (/[「」“”"'《》]|翻译|改写|复述|引用|造句|解释|举例|怎么说|不要|提醒|闹钟|当地|时区|换算|出发|开会|写个|帮我写|画个|帮我画/u.test(part)) return false;
    return /^(?:好(?:的|了)?|嗯+|嘿|嗨|来|那|那么|再试(?:试|一下)|我(?:刚刚?|又|才)?(?:回来|到家|睡醒|下班|醒|起床)了?)$/u.test(part)
      || /^(?:你的?|我的?|电脑的?|系统的?|现在的?|这个|刚才的?){0,3}(?:时间(?:观念)?|时钟|报时|钟表|钟点)(?:应该|已经|刚刚?|终于|又|还是|还|都|算|不|没|有|是不是|也|太){0,4}(?:对|准|修好|改好|调好|校准好?|错|好|正常|测试|更新|恢复|问题|乱|清楚)(?:了|啦|吗|吧|没){0,2}$/u.test(part)
      || /^(?:你|我)?(?:刚才?|已经|再)?(?:修好|调好|校准|改好|更新完?|测一测|测试|试试|再试|刚才说错|看错|报错)(?:了|一下|一次|看看|完毕)?$/u.test(part);
  });
}

function localClockAnswer(text, now, previous, name = '') {
  const raw=String(text).trim();
  if (raw.length>500) return '';
  const q=clockQuestion(raw,name);
  if (asksClock(q) || endsWithClockQuestion(raw,name) ||
      (q==='时间' && /(?:看看|看一下|告诉我|报一下)时间/u.test(raw))) {
    return '现在是本地时间 ' + localClockReading(now) + '。';
  }
  if (/^今天(?:是)?(?:几月几[号日]|几号|星期几|周几)$/.test(q)) {
    return '今天是' + now.toLocaleDateString('zh-CN', {year:'numeric', month:'long', day:'numeric', weekday:'long'}) + '。';
  }
  if (!/^(?:(?:我们|咱们)(?:已经|有)?多久没(?:聊(?:天)?|说话)|(?:离|距(?:离)?)?(?:我们)?上次(?:聊天|说话)(?:(?:过了|过去|已经)?多久|是(?:在)?什么时候))$/.test(q)) return '';
  const last = recordedDate(previous, now);
  if (!last) return '我这里没有可靠的上次发言时间。';
  const minutes = Math.floor((now - last) / 60000);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  const gap = [days && days + ' 天', hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟'].filter(Boolean).join(' ') || '不到 1 分钟';
  return '你上次发消息是本地时间 ' + localMinute(last) + '，到现在' + gap + '。';
}

function validCount(value) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isSafeInteger(Number(value)) && Number(value) >= 0;
}

function usageCount(value) {
  return validCount(value) ? Number(value) : 0;
}

function normalizeUsageDay(record) {
  const day = record && typeof record === 'object' && !Array.isArray(record) ? { ...record } : {};
  for (const field of ['calls','prompt','completion','chars']) day[field] = usageCount(day[field]);
  const providers = day.providers;
  day.providers = providers && typeof providers === 'object' && !Array.isArray(providers)
    ? Object.fromEntries(Object.entries(providers).map(([id,n]) => [id, usageCount(n)])) : {};
  return day;
}

// 只过滤模型上下文，历史和导出仍保留原文。兼容旧版生成的附件分隔行。
function withoutAttachment(content, message) {
  const end = message?.textLength;
  if (Number.isSafeInteger(end) && end >= 0 && typeof content === 'string') {
    if (end === content.length) return content;
    if (content.startsWith('\n\n附件《',end)) return content.slice(0,end) + '\n\n（过去的附件正文已省略）';
  }
  return String(content ?? '').replace(/(^|\n)附件《[^\n]*》(?:（节选）)?(?:\r?\n|$)[\s\S]*$/, '$1（过去的附件正文已省略）');
}

module.exports = { inQuietHours, proactiveInterval, withoutAttachment, normalizeUsageDay, usageCount, localDateKey, validCalendarDay, parseDueDate, recordedDate, localMinute, localClockReading, localClockAnswer, clampInt:clampNumber, validCount, estimateTokens, estimateContentTokens, IMAGE_TOKEN_COST, sumTokens };
