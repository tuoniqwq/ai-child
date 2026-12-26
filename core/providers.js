// providers.js - 服务商相关纯函数：预设库、本机地址判断、外链白名单、配置清洗与旧格式迁移
// 不依赖 Electron，可以单独测试

// 常用服务商预设。地址来自各家官方文档（2026-12 核实）。
// model 留空的表示变动频繁（各家常换代），请在设置里点"获取模型列表"再选。
const PRESETS = [
  // 2026-12-07：国际站 apihub.agnes-ai.com 在国内连不上（域名能解析、连接直接超时）。
  // 国内节点按官方文档用 api.agnes-ai.cn：实测原国际站钥匙直接可用（588ms）；
  // 另一个域名 apihub.agnes-ai.cn 会报 401 Invalid token，别用。
  { id: 'agnes',       name: 'Agnes AI（国内节点）', baseUrl: 'https://api.agnes-ai.cn/v1',                           model: 'agnes-2.5-flash', site: 'https://agnes-ai.cn' },
  { id: 'glm',         name: '智谱 GLM',             baseUrl: 'https://open.bigmodel.cn/api/paas/v4',                   model: 'glm-4.7-flash',   site: 'https://bigmodel.cn' },
  { id: 'deepseek',    name: 'DeepSeek',             baseUrl: 'https://api.deepseek.com',                               model: '',                 site: 'https://platform.deepseek.com' },
  { id: 'siliconflow', name: '硅基流动',             baseUrl: 'https://api.siliconflow.cn/v1',                           model: '',                 site: 'https://siliconflow.cn' },
  { id: 'moonshot',    name: 'Moonshot（Kimi）',     baseUrl: 'https://api.moonshot.cn/v1',                              model: '',                 site: 'https://platform.moonshot.cn' },
  { id: 'qwen',        name: '阿里通义千问',         baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',       model: '',                 site: 'https://bailian.console.aliyun.com' },
  { id: 'openrouter',  name: 'OpenRouter（国外聚合）', baseUrl: 'https://openrouter.ai/api/v1',                          model: '',                 site: 'https://openrouter.ai' },
  { id: 'gemini',      name: 'Gemini（兼容模式）',   baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: '',                site: 'https://aistudio.google.com' },
  { id: 'ollama',      name: 'Ollama（本机模型）',   baseUrl: 'http://127.0.0.1:11434/v1',                               model: '',                 site: 'https://ollama.com' },
  { id: 'lmstudio',    name: 'LM Studio（本机模型）', baseUrl: 'http://127.0.0.1:1234/v1',                               model: '',                 site: 'https://lmstudio.ai' }
];

const LEGACY_NAMES = { agnes: 'Agnes AI', glm: '智谱 GLM' }; // 旧版把服务商写成对象时的显示名

// 第一次运行时的默认列表：Agnes 为主，GLM 为备选
function defaultProviders() {
  return PRESETS
    .filter(p => p.id === 'agnes' || p.id === 'glm')
    .map(p => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: '', model: p.model }));
}

// 本机主机名清单：渲染层不能 require 主进程模块，那边是同一份字面量，
// 由 guards.test.js 断言两处一致，避免改一处忘另一处
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'];

// 是不是本机地址：本机跑的模型不需要钥匙
function isLocalUrl(url) {
  try {
    return LOCAL_HOSTS.includes(new URL(String(url)).hostname.toLowerCase());
  } catch (e) {
    return false;
  }
}

// 外链白名单：只放行预设里登记过的官网（https、域名完全一致）
let _allowedHostsCache = null; // 预设是常量，名单只算一次
function allowedHosts() {
  if (_allowedHostsCache) return _allowedHostsCache;
  const set = new Set();
  for (const p of PRESETS) {
    try { set.add(new URL(p.site).hostname.toLowerCase()); } catch (e) { /* 预设写错就不放行 */ }
  }
  _allowedHostsCache = set;
  return set;
}

function isAllowedExternal(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' && allowedHosts().has(u.hostname.toLowerCase());
  } catch (e) {
    return false;
  }
}

// 清洗一张服务商列表：只留认识的字段、去重 id、补名字、限长
// 数字字段的统一处理：空/非数字 → 保持空（表示不传）；数字 → 夹到区间内
function numOrBlank(v, min, max, int = false) {
  if (v === undefined || v === null || v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  const clamped = Math.max(min, Math.min(max, n));
  return int ? Math.round(clamped) : Math.round(clamped * 100) / 100;
}

function sanitizeProviders(list) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(list) ? list : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim().slice(0, 40);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      ...(raw.disabled===true?{disabled:true}:{}),
      name: String(raw.name || '').trim().slice(0, 40) || id,
      baseUrl: String(raw.baseUrl || '').trim().slice(0, 300),
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      model: String(raw.model || '').trim().slice(0, 100),
      // 模型参数：留空 = 不传（各家默认不同，不替它做主）
      // 填了非法值（比如 abc）就保持"不传"，不要 `Number(x) || 0` 静默变成 0——
      // 0 是合法温度（输出更确定），用户会以为填的东西生效了
      temperature: numOrBlank(raw.temperature, 0, 2),
      maxTokens: numOrBlank(raw.maxTokens, 0, 32000, true),
      // 这个模型能吃多长的上下文（tokens）：留空 = 按 8192 估，用来决定对话窗口能塞多少
      contextTokens: numOrBlank(raw.contextTokens, 1000, 2000000, true)
    });
  }
  return out;
}

// 把设置整理成标准形状：服务商统一成列表；"默认服务商"指向不存在的家时自动改正
function normalizeSettings(settings) {
  const s = Object.assign({}, settings);
  let list;
  if (Array.isArray(s.providers)) {
    list = s.providers;
  } else if (s.providers && typeof s.providers === 'object') {
    // 旧格式：{ agnes: {...}, glm: {...} } → 列表，钥匙原样保留
    list = Object.keys(s.providers).map(k => Object.assign({ id: k, name: LEGACY_NAMES[k] || k }, s.providers[k]));
  } else {
    list = defaultProviders();
  }
  s.providers = sanitizeProviders(list);
  if(s.routes) s.routes=require('./provider-routing').normalizeRoutes(s.routes,s.providers);
  if (!s.providers.some(p => p.id === s.active && !p.disabled)) {
    // 与 save-settings 的回退口径一致：密文解不开的钥匙不算能用（decrypt 延迟引入避免循环依赖）
    const { decrypt } = require('./secure');
    const first = s.providers.find(p => !p.disabled && (decrypt(p.apiKey || '') || isLocalUrl(p.baseUrl))) || s.providers.find(p=>!p.disabled);
    s.active = first ? first.id : 'agnes';
  }
  return s;
}

module.exports = { PRESETS, LOCAL_HOSTS, defaultProviders, isLocalUrl, allowedHosts, isAllowedExternal, sanitizeProviders, normalizeSettings };
