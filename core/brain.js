// brain.js - 大脑：OpenAI 兼容调用（流式 + 非流式）+ 多服务商自动切换 + 模型列表拉取

const { expressionBody } = require('./avatar');
const { buildSystemPrompt } = require('./prompt');
const { isDeepStrictEqual } = require('node:util');
const { estimateContentTokens, estimateTokens, validCount } = require('./util');

const comfort = require('./comfort');
const {forRecipient} = require('./file-context');
const {Health,orderFor}=require('./provider-routing');
const MESSAGE_OVERHEAD = 4;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_STREAM_MS = 180000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

async function fetchModel(url, options, canContinue) {
  let current = url;
  let request = { ...options, redirect:'manual' };
  for (let hop = 0; hop <= 5; hop++) {
    // 首次发送已在预留额度前同步核验。重定向期间可能变更授权。
    if (hop>0 && canContinue && !canContinue()) throw new Error('本轮模型请求已取消');
    const response = await fetch(current, request);
    if (!REDIRECT_STATUS.has(response.status) || !response.headers.get('location')) return response;
    const next = new URL(response.headers.get('location'), current);
    void response.body?.cancel().catch(() => {});
    if (next.origin !== new URL(url).origin) throw new Error('服务商接口跳转到了另一个来源，请核对接口地址');
    if ([301,302,303].includes(response.status) && request.method === 'POST') {
      const headers = new Headers(request.headers);
      headers.delete('content-type');
      request = { ...request, method:'GET', body:undefined, headers };
    }
    current = next.href;
  }
  throw new Error('服务商接口跳转次数过多');
}

// 响应头到达后也要能中断正文读取。cancel 会立刻结束待处理的 read，
// 但它自己的 Promise 可能一直等底层连接回收，不能让这一步卡住聊天队列。
function watchReader(reader,signal) {
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  if(signal?.aborted) cancel();
  else signal?.addEventListener('abort',cancel,{once:true});
  return {cancel,release(){
    signal?.removeEventListener('abort',cancel);
    reader.releaseLock();
  }};
}

async function readResponseText(resp, maxBytes = MAX_RESPONSE_BYTES, allowPrefix = false, signal) {
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const {cancel,release}=watchReader(reader,signal);
  const decoder = new TextDecoder();
  const parts = [];
  let left = maxBytes;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) { parts.push(decoder.decode()); break; }
      if (value.byteLength > left) {
        cancel();
        if (!allowPrefix) throw new Error('服务商响应超过大小限制');
        parts.push(decoder.decode(value.subarray(0, left)));
        break;
      }
      left -= value.byteLength;
      parts.push(decoder.decode(value, { stream:true }));
    }
    return parts.join('');
  } finally {
    release();
  }
}

// 部分兼容接口不提供结束标志。明确报告未完成时不能把残文当成功回复或转给备用服务。
function checkFinish(choice) {
  const reason = choice?.finish_reason;
  if (!reason || ['stop','end_turn','completed','complete','success','length'].includes(reason)) return;
  if (reason === 'error') throw new Error('服务商报告回复失败，未收到完整内容');
  throw Object.assign(new Error('服务商未完整返回文字，本轮未完成'), {incomplete:true});
}

function briefServiceError(text, key, limit) {
  const safe = key ? text.split(key).join('[已隐藏]') : text;
  return safe.replace(/Bearer\s+[\w.-]+/gi, 'Bearer [已隐藏]').slice(0, limit);
}
function messageTokens(message) {
  return estimateContentTokens(message?.content) + MESSAGE_OVERHEAD;
}

function contextLimit(cfg) {
  const configured = Number(cfg?.contextTokens);
  return Number.isFinite(configured) && configured >= 1000 ? Math.floor(configured) : 0;
}

function prefixWithinTokens(text, room) {
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(text.slice(0,mid)) <= room) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0,lo).replace(/[\ud800-\udbff]$/u, '');
}

function trimAttachment(message, room, attachmentStart) {
  if (messageTokens(message) <= room) return message;
  const content = message.content;
  const textIndex = Array.isArray(content) ? content.findIndex(part => typeof part?.text === 'string') : -1;
  const text = textIndex >= 0 ? content[textIndex].text : content;
  if (typeof text !== 'string') return null;
  // 正文也能包含相同标题。只按本轮真实附件在合并消息中的起点裁剪。
  if (!Number.isSafeInteger(attachmentStart) || attachmentStart < 0) return null;
  const match = /^附件《[^\r\n]+?》(?:（节选）)?\r?\n/.exec(text.slice(attachmentStart));
  if (!match) return null;
  const prefix = text.slice(0,attachmentStart) + match[0].trimEnd().replace(/（节选）$/, '') + '（节选）\n';
  const other = messageTokens(message) - estimateTokens(text);
  const remaining = room - other - estimateTokens(prefix);
  if (remaining < 1) return null;
  const excerpt = prefixWithinTokens(text.slice(attachmentStart + match[0].length),remaining);
  if (!excerpt) return null;
  const nextText = prefix + excerpt;
  const next = textIndex < 0 ? nextText : content.map((part,index) => index === textIndex ? { ...part, text:nextText } : part);
  return { ...message, content:next };
}

function trimSystem(message, room, minPrefix = 0) {
  if (!message || room <= MESSAGE_OVERHEAD + 8) return null;
  const text = String(message.content || '');
  const budget = room - MESSAGE_OVERHEAD;
  const rules = text.lastIndexOf('\n【怎么说话】');
  if (rules >= 0) {
    const tail = text.slice(rules);
    const rest = budget - estimateTokens(tail) - 1;
    if (rest > 0 && rest >= minPrefix) return { ...message, content:prefixWithinTokens(text.slice(0,rules),rest) + '\n' + tail };
  }
  return { ...message, content:prefixWithinTokens(text,budget) };
}

class Brain {
  constructor(store) {
    this.store = store;
    this.health=new Health(store);
  }

  // 某家服务商能不能用（有地址，且有钥匙或地址是本机）
  isUsable(id) {
    return this.store.isUsableProvider(this.store.getProvider(id));
  }

  // 有没有任何一家能用
  hasUsable() {
    return this.store.settings.providers.some(p => this.store.isUsableProvider(p));
  }

  _endpoint(id) {
    const cfg = this.store.getProvider(id);
    if (!cfg) return null;
    return {
      cfg,
      url: String(cfg.baseUrl || '').replace(/\/+$/, '') + '/chat/completions',
      key: this.store.getApiKey(id)
    };
  }

  _candidateOrder(task) {
    return orderFor(this.store.settings,task);
  }

  firstAvailable(task) {
    const usable=id=>this.isUsable(id);
    return this.health.available(this._candidateOrder(task),usable).find(usable);
  }

  // 请求头：有钥匙就带上，本机模型没钥匙就不带
  static _headers(key) {
    const h = { 'Content-Type': 'application/json' };
    if (key) h['Authorization'] = `Bearer ${key}`;
    return h;
  }

  // 报一次用量（界面上的"今天几次、多少字"靠它；缺少 usage 时只累计请求与字数，增强预留另计）
  _emitUsage(id, cfg, usage, promptChars, replyChars, row=this.health.entry(id)) {
    const u = comfort.usageParts(usage);
    row.tokens+=u.total;
    if(!u.total) row.unknown++;
    if (typeof this.onUsage !== 'function') return;
    try {
      this.onUsage({
        provider: id,
        model: (cfg && cfg.model) || '',
        prompt:u.prompt, completion:u.completion, unclassified:u.unclassified, unknown:!u.total,
        chars: (Number(promptChars) || 0) + (Number(replyChars) || 0),
        at: new Date().toISOString()
      });
      // 记一行可排查的用量：以后"说话变短"能直接看是模型只输出几 token，还是被截断
      console.log('[用量] ' + (cfg && cfg.model || id) + ' 输出 ' + u.completion + ' tokens / ' + (Number(replyChars) || 0) + ' 字');
    } catch (e) { /* 统计失败绝不影响对话 */ }
  }

  // 拼请求体：模型/温度/最大长度这些"没填就不传"的规则只在这里一处
  _bodyFor(cfg, id, messages, systemSuffix, stream, opts) {
    const suffixPosition = messages[0]?.role === 'system' ? 1 : 0;
    const body = {
      // opts.model 只对 opts.providerId 指定的那家生效：否则回退到别家会带着看图的模型名去请求，必然 400
      model: (opts && opts.providerId === id && opts.model) || cfg.model,
      messages: systemSuffix
        ? [...messages.slice(0, suffixPosition), { role: 'system', content: systemSuffix }, ...messages.slice(suffixPosition)]
        : messages,
      stream
    };
    if (cfg.temperature !== undefined && cfg.temperature !== '' && Number.isFinite(Number(cfg.temperature))) {
      body.temperature = Math.max(0, Math.min(2, Number(cfg.temperature)));
    }
    if (Number(cfg.maxTokens) > 0) body.max_tokens = Math.min(32000, Math.round(Number(cfg.maxTokens)));
    if (opts?.outputLimit > 0) body.max_tokens = Math.min(body.max_tokens || 32000, opts.outputLimit);
    // 智谱 GLM-4.7 系列默认开启思考。实测（2026-12-11，标准 API）：
    //   开思考：回 20 来个字却产生 662~814 个输出 token（其中上千字是内心推理），耗时 12~28 秒，
    //           免费档还更容易被 429 挡回来
    //   关思考：1.0~2.9 秒回话，输出 13~25 个 token，同一句话 3 次全通
    // 这个孩子聊的是短句日常，不需要先推演，所以默认关掉。
    // GLM-5.3 / 5.4 是强制思考（传 disabled 会 400，实测 low 也不收），按模型名排除。
    // 服务商设置暂未提供切换开关。
    if (/bigmodel\.cn/i.test(String(cfg.baseUrl || '')) && cfg.thinking !== 'on' && /^glm-4\.7/i.test(String(body.model || ''))) {
      body.thinking = { type: 'disabled' };
    }
    return body;
  }

  // 非流式：解析 JSON
  async _readJson(resp,signal,reportUsage) {
    const text = await readResponseText(resp,MAX_RESPONSE_BYTES,false,signal);
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('对方回的不是 JSON（可能不是 OpenAI 兼容接口）');
    }
    reportUsage?.(data?.usage);
    checkFinish(data?.choices?.[0]);
    if (data?.error) throw new Error('服务商报告回复失败，未收到完整内容');
    const content = data?.choices?.[0]?.message?.content;
    return { content: typeof content === 'string' ? content.trim() : '', usage: data?.usage || null, ...(data?.choices?.[0]?.finish_reason === 'length' && {outputLimit:true}) };
  }

  // 流式：边读边拼，返回 { reply, usage }；不认流式的服务商会把整段 JSON 塞回来，这里也兜住
  async _readStream(resp, onDelta, renewTimeout, key, inlineExpression=false, signal, reportUsage) {
    const reader = resp.body.getReader();
    const {cancel,release}=watchReader(reader,signal);
    const decoder = new TextDecoder();
    let tail = [];
    const replyParts = [];
    const rawParts = []; // 兼容直接返回一段 JSON 的服务商
    let sawSSE = false;  // 是否出现过 data: 行
    let outputLimit = false;
    let finishTimer;
    let sawFinish = false; // 是否收到 finish_reason（有的服务商不发 [DONE]）
    let selectedIndex;
    let usage = null;    // 有些服务商把 usage 放在最后一个 data 里
    let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        signal?.throwIfAborted();
        received += value?.byteLength || 0;
        if (received > MAX_RESPONSE_BYTES) {
          cancel();
          throw new Error('服务商响应超过大小限制');
        }
        if (!done && typeof renewTimeout === 'function') renewTimeout();
        // 最后一条完整事件有时没有换行。刷新解码器并处理尾行后再结束。
        const text = done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
        if (!sawSSE) rawParts.push(text);
        let start = 0;
        for (let end; (end = text.indexOf('\n', start)) >= 0; start = end + 1) {
          const part = text.slice(start, end);
          const line = tail.length ? tail.concat(part).join('') : part;
          tail = [];
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          if (!sawSSE) rawParts.length = 0;
          sawSSE = true;
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') {
            cancel();
            return { reply: replyParts.join('').trim(), usage, truncated: false, ...(outputLimit && { outputLimit }) };
          }
          if (!payload) continue;
          let j;
          try { j = JSON.parse(payload); } catch { j = null; }
          if (!j || typeof j !== 'object' || Array.isArray(j)) {
            cancel();
            throw Object.assign(new Error('回复中有一段数据损坏，已保留损坏前的文字'), { damagedStream:true });
          }
          // 有的服务商把多个候选拆成独立事件，不能把其他候选的文字或结束信号拼进主回复。
          const choices = Array.isArray(j.choices) ? j.choices : [];
          if (selectedIndex===undefined && choices.length) selectedIndex=choices[0]?.index ?? 0;
          const choice = choices.find(c=>c && (c.index==null || String(c.index)===String(selectedIndex)));
          // 同一请求的用量是累计值。尾包可能只补一个分项，不能重复相加或清空其他分项。
          if (j.usage) {
            usage ??= {};
            for(const key of ['prompt_tokens','completion_tokens','total_tokens']){
              const count=j.usage[key];
              if(validCount(count)) usage[key]=Math.max(usage[key]||0,Number(count));
            }
            reportUsage?.(usage);
          }
          if (j.error || choice?.finish_reason === 'error') {
            cancel();
            throw new Error('服务商中断了回复：' + briefServiceError(String(j.error?.message || j.error?.code || '流式请求失败'), key, 180));
          }
          try { checkFinish(choice); }
          catch (err) { cancel(); throw err; }
          if (choice?.finish_reason === 'length') outputLimit = true;
          if (choice?.finish_reason && !sawFinish) {
            sawFinish=true;
            // 有些接口只给结束原因，随后补用量，连接却一直不关。
            finishTimer=setTimeout(cancel,1500);
          }
          let delta = choice?.delta?.content || choice?.message?.content;
          // 兼容先传增量、结束事件再附完整正文的接口。普通增量里的叠词原样保留。
          if (choice?.finish_reason && !choice.delta?.content && typeof delta==='string' && replyParts.length) {
            const sent=replyParts.join('');
            if (delta.startsWith(sent)) delta=delta.slice(sent.length);
          }
          if (typeof delta === 'string' && delta) {
            replyParts.push(delta);
            if (onDelta) onDelta(delta);
          }
        }
        if (start < text.length) tail.push(text.slice(start));
        if (done) break;
      }
    } finally { clearTimeout(finishTimer); release(); }
    const reply = replyParts.join('').trim();
    if (!reply) {
      const raw = sawSSE ? '' : rawParts.join('').trim();
      if (raw.startsWith('{')) {
        const j = JSON.parse(raw);
        reportUsage?.(j.usage);
        if (j.error || j.choices?.[0]?.finish_reason === 'error') {
          throw new Error('服务商报告回复失败，未收到完整内容');
        }
        checkFinish(j.choices?.[0]);
        const c = j?.choices?.[0]?.message?.content;
        usage = j?.usage || usage;
        outputLimit = j.choices?.[0]?.finish_reason === 'length';
        if (typeof c === 'string' && c.trim()) {
          const reply = c.trim();
          if (onDelta) onDelta(reply);
          return { reply, usage, truncated:false, ...(j.choices[0].finish_reason === 'length' && {outputLimit:true}) };
        }
      }
      return { reply: '', usage, truncated: false, ...(outputLimit && {outputLimit}) };
    }
    // 流自己结束了（不是 [DONE]）：短回复又没有结束标记，多半是连接中途断了——
    // 以前会把"好，"这种半句当完整回复存下来，看起来就是"它说话越来越短"。
    const truncated = !sawFinish && (inlineExpression ? expressionBody(reply) : reply).length < 200;
    return { reply, usage, truncated, ...(outputLimit && {outputLimit}), ...(!sawFinish && !truncated ? { unmarkedEnd:true } : {}) };
  }

  // 空回复时的重试阶梯：依次把“喂过去的对话”缩到最近 N 条再试。
  // 实测（2026-12-11）：agnes-3.0-flash 在 41 条历史（约 5200 tokens）时对
  // “妈妈今天好累”这类需要接话的消息，会输出 0 字、completion_tokens=1、finish=stop；
  // 同样的话把历史裁到 20 条以内，14 次全部正常回。所以空回复不是网络问题，是长上下文退化。
  static _tailFor(messages, keep) {
    if (!Array.isArray(messages) || messages.length <= 2) return messages;
    const sys = messages[0];
    let rest = messages.slice(1).slice(-Math.max(1, keep));
    // 裁完必须从用户那句开始：以 assistant 开头会让模型把"它自己说过的话"当成待接的内容
    while (rest.length > 1 && rest[0].role !== 'user') rest.shift();
    return [sys, ...rest];
  }

  // 每一跳按“这家自己的上下文”再裁一刀：
  // 窗口是按默认那家算的，回退（或看图指定别家）时对方上下文可能小得多（32k → 8k），
  // 不重裁就会把 8000+ tokens 塞给 8k 的模型，直接被拒。
  _trimToContext(cfg, messages, systemSuffix, attachmentStart) {
    const ctx = contextLimit(cfg);
    if (!ctx || !Array.isArray(messages) || !messages.length) return messages;
    const suffixCost = systemSuffix ? messageTokens({content:systemSuffix}) : 0;
    const limit = Math.floor(ctx * 0.9) - suffixCost - MESSAGE_OVERHEAD;
    const first = messages[0]?.role === 'system' && messages.length > 1 ? 1 : 0;
    let sys = first ? messages[0] : null;
    let latest = messages.at(-1);
    let latestCost = messageTokens(latest);
    let sysCost = sys ? messageTokens(sys) : 0;
    if (latestCost + sysCost > limit) {
      // 优先保留用户问题和图像；从附件正文或较早的历史中腾空间。
      const keepSystem = Math.min(sysCost, Math.max(0, Math.floor(limit / 3)));
      const reduced = trimAttachment(latest,limit - keepSystem,attachmentStart) || trimAttachment(latest,limit,attachmentStart);
      if (reduced) {
        latest = reduced;
        latestCost = messageTokens(latest);
      }
      if (latestCost > limit) throw new Error('本次消息超过这家模型的上下文。请缩短问题、改用更短的附件，或选上下文更大的模型。');
      if (sys && latestCost + sysCost > limit) {
        // 输入接近 90% 上限时，允许完整的一行本地时间占用少量回复预留空间。
        // 不截短用户原话，也不扩大历史窗口。
        const clock = typeof sys.content==='string' && sys.content.startsWith('【现在的本地时间】')
          ? sys.content.split('\n',1)[0] : '';
        const minimum = clock ? messageTokens({content:clock}) : 0;
        if (minimum && minimum > limit-latestCost && minimum <= ctx-MESSAGE_OVERHEAD-suffixCost-latestCost-1) {
          sys = {...sys,content:clock};
        } else {
          sys = trimSystem(sys,limit - latestCost,Math.max(0,minimum-MESSAGE_OVERHEAD));
        }
        sysCost = sys ? messageTokens(sys) : 0;
      }
    }
    const kept = [latest];
    let remaining = limit - sysCost - latestCost;
    for (let i = messages.length - 2; i >= first; i--) {
      const cost = messageTokens(messages[i]);
      if (cost > remaining) break;
      kept.push(messages[i]);
      remaining -= cost;
    }
    if (sys) kept.push(sys);
    return kept.reverse();
  }

  _shorterWindow(cfg,messages,systemSuffix,fitted,emptyRetry,attachmentStart,id) {
    for (let nextTry=emptyRetry; nextTry<Brain.EMPTY_RETRY_KEEP.length; nextTry++) {
      const keep = Brain.EMPTY_RETRY_KEEP[nextTry];
      const shortened = Brain._tailFor(messages,keep);
      if (!isDeepStrictEqual(this._trimToContext(cfg,forRecipient(shortened,id,cfg.baseUrl),systemSuffix,attachmentStart),fitted)) {
        return {keep,shortened,nextTry};
      }
    }
    throw new Error('流式响应为空');
  }

  _fitRequest(cfg, id, input, suffix, stream, options) {
    const fitted = this._trimToContext(cfg,forRecipient(input,id,cfg.baseUrl),suffix,options?.attachmentStart);
    const body = this._bodyFor(cfg,id,fitted,suffix,stream,options);
    const ctx = contextLimit(cfg);
    if (ctx && body.max_tokens) {
      const cost = body.messages.reduce((total,message) => total + messageTokens(message),MESSAGE_OVERHEAD);
      body.max_tokens = Math.max(1, Math.min(body.max_tokens, ctx - cost));
    }
    return {body,fitted};
  }

  _prepareRequest(cfg, id, messages, systemSuffix, stream, opts) {
    // 每次实际发送（包括切换服务商与重试）重新读钟。增强窗口和计费用的普通窗口用同一时刻。
    const now=new Date();
    const timed=opts.refreshClock ? opts.refreshClock(messages,now) : messages;
    const {body,fitted} = this._fitRequest(cfg,id,timed,systemSuffix,stream,opts);
    const basicOptions=opts.basic?.options || opts;
    const baseline = opts.basic && (opts.extra?.measureWindow || opts.extra?.key==='detail')
      ? this._fitRequest(cfg,id,basicOptions.refreshClock?.(opts.basic.messages,now) || opts.basic.messages,
          systemSuffix,stream,basicOptions).body : null;
    if (opts.canContinue && !opts.canContinue()) throw new Error('本轮模型请求已取消');
    if (opts.deadline && Date.now() >= opts.deadline) throw new Error('本次后台任务已超时');
    return {body,fitted,timed,settle:comfort.prepare(this.store,opts,body,baseline)};
  }

  async _request(id, messages, systemSuffix, stream, onDelta, opts = {}, retried = false, emptyRetry = 0) {
    const ep = this._endpoint(id);
    if (!ep) throw new Error('没有这家服务商');
    const { cfg, url, key } = ep;
    const ctx = contextLimit(cfg);
    // 服务商回退到小窗口时重新分配后台任务的正文预算，不能从历史附件处截掉任务规则。
    if (ctx && opts.fitBackground && messages.length === 1 && messageTokens(messages[0]) > ctx * 0.85) {
      messages = [{role:'user', content:opts.fitBackground(Math.floor(ctx * 0.8))}];
    }
    let prepared;
    try { prepared = this._prepareRequest(cfg,id,messages,systemSuffix,stream,opts); }
    catch (err) {
      if (!err.extraUnavailable || !opts.basic) throw err;
      const {messages:base,options} = opts.basic;
      return this._request(id,base,systemSuffix,stream,onDelta,{...opts,...options,extra:null,basic:null},retried,emptyRetry);
    }
    const {body,fitted,timed,settle} = prepared;
    const ctrl = new AbortController();
    const timeout = stream ? 120000 : opts.extra && !opts.basic ? 30000 : 60000;
    // 读到分段只重置空闲计时，不能推迟整轮截止时间。
    const remaining=opts.deadline ? Math.max(1,opts.deadline-Date.now()) : Infinity;
    let timer = setTimeout(() => ctrl.abort(), Math.min(timeout,remaining));
    const deadline = stream ? setTimeout(() => ctrl.abort(), Math.min(MAX_STREAM_MS,remaining)) : null;
    try {
      const usageRow=this.health.entry(id);
      opts.beforeSend?.();
      const signal=opts.signal ? AbortSignal.any([ctrl.signal,opts.signal]) : ctrl.signal;
      const resp = await fetchModel(url, {
        method: 'POST',
        headers: Brain._headers(key),
        body: JSON.stringify(body),
        signal
      }, opts.canContinue);
      if (!resp.ok) {
        const text = await readResponseText(resp, 4096, true,signal).catch(() => '');
        throw new Error(`HTTP ${resp.status} ${briefServiceError(text, key, 300)}`);
      }

      const promptChars = body.messages.reduce((n, m) => n + (Array.isArray(m.content)
        ? m.content.reduce((sum, part) => sum + (part.text?.length || 0), 0) : String(m.content || '').length), 0);
      const recordUsage = (usage, replyLength) => {
        settle?.(usage);
        this._emitUsage(id, { model:body.model }, usage, promptChars, replyLength, usageRow);
      };

      // HTTP 已成功，尾包损坏或断流也结算一次。用量可能在最后一个有效分段里。
      let receivedUsage;
      const rememberUsage=usage=>{receivedUsage=usage;};
      const readFailed=err=>{recordUsage(receivedUsage,0);throw err;};
      if (!stream) {
        const { content, usage, outputLimit } = await this._readJson(resp,signal,rememberUsage).catch(readFailed);
        if (outputLimit) opts.reportRequest?.({ outputLimit:true });
        recordUsage(usage, content.length);
        if (!content && outputLimit) throw Object.assign(Error('回复达到输出上限，没有收到正文'),{incomplete:true});
        if (!content) throw new Error('响应中没有可用的 content 字段');
        opts.onFitted?.(fitted);
        return content;
      }

      // 前 12 个字先攒着不往界面推：万一流在中途断了，这半句还能安全丢掉重试。
      // 界面是纯追加（没有"替换"能力），推出去的字收不回来，所以必须先确认完整再显示。
      let pre = '';
      let flushing = false;
      const push = chunk => {
        if (flushing) { if (onDelta) onDelta(chunk); return; }
        pre += chunk;
        if (pre.length >= 12 && (!opts.inlineExpression || expressionBody(pre).length >= 12)) {
          flushing=true;
          onDelta?.(pre);
          pre='';
        }
      };

      const { reply, usage, truncated, unmarkedEnd, outputLimit } = await this._readStream(resp, push, () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), timeout);
      }, key, opts.inlineExpression,signal,rememberUsage).catch(err => {
        if (err.damagedStream && !flushing && pre) onDelta?.(pre);
        return readFailed(err);
      });
      recordUsage(usage, reply.length);
      if (!reply) {
        if(outputLimit) throw Object.assign(Error('回复达到输出上限，没有收到正文'),{incomplete:true});
        if (flushing) throw new Error('流式响应为空');
        const {keep,nextTry} = this._shorterWindow(cfg,timed,systemSuffix,fitted,emptyRetry,opts.attachmentStart,id);
        console.log('[空回复] ' + this._label(id) + ' 没出声，改用最近 ' + keep + ' 条上下文再试');
        clearTimeout(timer);
        const waitStarted=Date.now();
        await new Promise(resolve => setTimeout(resolve, 400));
        const retryOpts = opts.extra?.measureWindow && opts.basic
          ? {...opts,basic:{...opts.basic,messages:Brain._tailFor(opts.basic.messages,keep)}} : opts;
        opts.onInternalRetry?.('流式响应为空',Date.now()-waitStarted);
        return this._request(id, Brain._tailFor(messages,keep), systemSuffix, stream, onDelta, retryOpts, retried, nextTry + 1);
      }

      // 断了、又很短、而且还没往界面推任何东西 → 直接重试同一次请求（不切换服务商）
      const visible=opts.inlineExpression ? expressionBody(reply,!truncated && !outputLimit) : reply;
      if(outputLimit && !visible)
        throw Object.assign(new Error('回复达到上限，只收到了表情，没有收到回复正文'),{incomplete:true});
      if ((truncated || !visible) && !retried && visible.length < 15 && !flushing) {
        clearTimeout(timer);
        console.log('[流] ' + this._label(id) + ' 的回复不完整（正文 ' + visible.length + ' 字），自动重试一次');
        opts.onInternalRetry?.('短回复中断');
        return this._request(id, messages, systemSuffix, stream, onDelta, opts, true, emptyRetry);
      }
      if (!visible) throw new Error('只收到了表情，没有收到回复正文，请重试');
      if (truncated) throw new Error('这条回复没有收到结束标记，可能只收到了一部分');

      // 正常收尾：把还留在缓冲里的短内容推给界面
      if (stream && !flushing && pre) { if (onDelta) onDelta(pre); }

      opts.onFitted?.(fitted);
      opts.reportRequest?.({
        ...(opts.promptStats && {
          ...opts.promptStats,
          enhanced:!!opts.extra?.measureWindow,
          systemCut:fitted[0]?.role!=='system' || fitted[0].content!==timed[0]?.content,
          systemChars:fitted[0]?.role==='system'?fitted[0].content.length:0
        }),
        totalChars:promptChars, windowMessages:body.messages.filter(message => message.role !== 'system').length,
        contextTokens:ctx, model:body.model,
        tokens: Number(usage?.prompt_tokens) > 0 ? Number(usage.prompt_tokens) :
          body.messages.reduce((sum,message) => sum + messageTokens(message), MESSAGE_OVERHEAD),
        estimatedTokens: !(Number(usage?.prompt_tokens) > 0),
        unmarkedEnd: !!unmarkedEnd, outputLimit:!!outputLimit
      });
      return reply;
    } finally {
      clearTimeout(timer);
      clearTimeout(deadline);
    }
  }


  async _withFallback(messages, suffix, stream, onDelta, opts = {}) {
    const settings=this.store.settings;
    const base = this._candidateOrder(opts.task);
    if (settings?.routes?.[opts.task]?.length===0) {
      throw new Error('这项功能已暂停，请在设置 → 服务商优先级重新勾选服务商');
    }
    const preferred = opts.providerId;
    const candidates = opts.onlyPreferred ? [preferred] : preferred && this.isUsable(preferred)
      ? [preferred, ...base.filter(id => id !== preferred)] : base;
    const order=opts.onlyPreferred?candidates:this.health.available(candidates,id=>this.isUsable(id));
    const fails = [];
    for (const id of order) {
      if(settings!==this.store.settings) throw new Error('服务商设置已改变，请重新发送');
      if (opts.signal?.aborted || opts.canContinue && !opts.canContinue()) throw new Error('本轮模型请求已取消');
      if(opts.deadline && Date.now()>=opts.deadline) throw new Error('本次后台任务已超时');
      if (!this.isUsable(id)) continue;
      if(fails.length) opts.beforeFallback?.();
      let emitted = false;
      const push = chunk => {
        if (!chunk) return;
        emitted = true;
        if (onDelta) onDelta(chunk);
      };
      const row=this.health.entry(id);
      let started=Date.now();
      // 同一家内部的重试不经过服务商切换。结清上一轮，外层只统计最后一次。
      const onInternalRetry=(reason,backoff=0)=>{
        this.health.record(row,started+backoff,Error(reason));
        started=Date.now();
      };
      try {
        const attempt={...opts,onInternalRetry};
        // 普通窗口也按同一家重算，增强预算不足时才能正确回退。专属附件和图片保持原请求。
        const history=!opts.onlyPreferred && opts.historyFor?.(id);
        if(history && opts.basic) attempt.basic={...opts.basic,messages:opts.basic.options.historyFor(id)};
        const reply = await this._request(id, history || messages, suffix, stream, stream ? push : null, attempt);
        this.health.record(row,started);
        return { reply, provider: id };
      } catch (e) {
        if (e.extraUnavailable) throw e;
        if(opts.signal?.aborted || opts.canContinue && !opts.canContinue()) throw e;
        if(!/上下文|已取消|本次后台任务已超时|不允许发送/.test(e.message)) this.health.record(row,started,e);
        fails.push('[' + this._label(id) + '] ' + e.message);
        if (emitted || e.damagedStream || e.incomplete) break;
      }
    }
    throw new Error(fails.length ? fails.join('；') : '没有可用的服务商：请在设置里添加一家并填写钥匙');
  }

  // 本机听音没有聊天上下文、授权头、重定向或备用服务。先核对端口上实际加载的模型。
  async hearLocal(port,model,content,valid) {
    if(!Number.isInteger(port) || port<1 || port>65535)throw Error('本机端口无效。');
    const url='http://127.0.0.1:'+port+'/v1/';
    const signal=AbortSignal.timeout(120000);
    const request=async(path,options)=>{
      let resp;
      try { resp=await fetch(url+path,{...options,redirect:'error',signal}); }
      catch { throw Error(signal.aborted?'本机听音超时。':'无法连接本机听音服务，请运行 start-server.bat 并检查端口。'); }
      if(!resp.ok){
        void resp.body?.cancel().catch(()=>{});
        throw Error('本机听音服务返回 HTTP '+resp.status+'，请检查模型是否已加载。');
      }
      return resp;
    };
    const list=await request('models');
    let models;
    try { models=JSON.parse(await readResponseText(list,128*1024,false,signal)).data; }
    catch { throw Error('无法核对本机模型，未发送音频。'); }
    if(!Array.isArray(models) || !models.some(item=>item?.id===model))throw Error('该端口未找到 MiDashengLM 模型，未发送音频。');
    if(!valid())throw Error('接收方已变更，请重新确认。');
    const resp=await request('chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,messages:[{role:'user',content}],temperature:0,max_tokens:80,stream:false})});
    const result=await this._readJson(resp,signal);
    return {reply:result.content,outputLimit:result.outputLimit};
  }

  async chat(messages, systemSuffix, opts = {}) {
    return this._withFallback(messages, systemSuffix, false, null, opts);
  }

  async chatStream(messages, systemSuffix, onDelta, opts = {}) {
    return this._withFallback(messages, systemSuffix, true, onDelta, opts);
  }

  // 报错里显示的名字：优先用这家服务商自己的名字
  _label(id) {
    const p = this.store.getProvider(id);
    return (p && p.name) || id;
  }

  // 拉取某家可用的模型列表：GET {接口地址}/models（绝大多数 OpenAI 兼容服务都支持）
  async listModels(baseUrl, key) {
    const url = String(baseUrl || '').trim().replace(/\/+$/, '') + '/models';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const resp = await fetchModel(url, { method: 'GET', headers: Brain._headers(key), signal: ctrl.signal });
      if (!resp.ok) {
        const text = await readResponseText(resp, 4096, true,ctrl.signal).catch(() => '');
        throw new Error(`HTTP ${resp.status} ${briefServiceError(text, key, 200)}`);
      }
      const data = JSON.parse(await readResponseText(resp,MAX_RESPONSE_BYTES,false,ctrl.signal));
      const items = [data?.data,data?.models,data].find(Array.isArray) || [];
      const ids = new Set();
      for (const item of items) {
        const value = typeof item==='string' ? item : item?.id || item?.name;
        const id = typeof value==='string' && value.trim();
        // 保存时模型名最多 100 字符，不能把截断后的名字当成另一个模型调用。
        if (id && id.length<=100 && !/[\r\n\0]/.test(id)) ids.add(id);
      }
      return [...ids].sort();
    } finally {
      clearTimeout(timer);
    }
  }

  // 便捷方法：带完整系统提示词的一轮
  async talk(systemSuffix) {
    const now=new Date(), requestOptions={task:'chat'};
    const system=buildSystemPrompt(this.store,'',{now,requestOptions,basic:true});
    const {messages} = this.store._chatWindow(system,now,null,40,this.firstAvailable('chat'),requestOptions);
    return this.chat(messages, systemSuffix, requestOptions);
  }

  // 连通测试：用这家发一句最短的话，看能不能通（不计入对话）
  async testConnection(id) {
    const t0 = Date.now();
    const {reply} = await this.chat([{ role: 'user', content: '只回一个字：好' }],null,{providerId:id,onlyPreferred:true});
    return { ok: true, ms: Date.now() - t0, reply: String(reply || '').slice(0, 40) };
  }

  // 从模型回复里提取 JSON（容忍 ```json 包裹）
  static extractJSON(text) {
    let t = text.trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) t = fence[1].trim();
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) t = t.slice(start, end + 1);
    return JSON.parse(t);
  }
}

// 空回复重试阶梯（见 _request 里的说明）：先缩到 20 条，再不济 8 条、2 条
Brain.EMPTY_RETRY_KEEP = [20, 8, 2];

module.exports = { Brain };
