// 手动搜索和主动联网共用站点授权。权限版本随本次程序运行保存，不随窗口重建。
const { decision } = require('../core/model-decision');
const { inQuietHours } = require('../core/proactive');
const { buildWebIntentPrompt, buildWebTopicPrompt } = require('../core/prompt');
const { decrypt } = require('../core/secure');
const { localDateKey } = require('../core/diary');
const intent = require('../core/intent');
const life = require('../core/life');
const {autonomousTopic}=require('../core/public-topic');
const {
  cfgOf: webCfgOf, WEB_CAPS, normalizeUrl, isDomainAllowed, hostOf, searchWeb, readPage, buildWebSection,
  capWebItems, looksLikeWebAsk, deniesWeb
} = require('../core/web');
const { savedSearchKey } = require('../core/settings');

// 英文逗号也可能属于查询参数。只在紧跟另一条网址或中文指令时分开。
function linkRequest(text) {
  const links=[];
  const instruction=text.replace(/https?:\/\/(?:(?!,(?:https?:\/\/|然后|接着|再|请|帮我|给我|告诉我|总结|看看|读一|打开|概括|解释|分析))[^\s，。；！？、（）【】《》“”‘’"'<>])+/gi,raw=>{
    let url=raw.replace(/[.,;!?]+$/,'');
    // 保留词条名中成对的括号，只剥掉包在链接外的右括号。
    for(const [open,close] of [['(',')'],['[',']']]) {
      let extra=url.split(close).length-url.split(open).length;
      while(extra>0 && url.endsWith(close)) { url=url.slice(0,-1);extra--; }
    }
    links.push(url);
    return '\uFFFC';
  }).trim();
  if(!links.length) return null;
  // 只把紧跟阅读动作的序号当作目标。“第二个段落”不能选中第二个网站。
  const action=/(?:^|请|帮我|给我|麻烦你|你能不能|你可以|能否|[，,。；;])\s*只?去?(?:读一下|读读|读取|打开|访问|浏览|看看|看一下|总结|概括|读一读|读|看)\s*[:：]?\s*/.exec(instruction);
  const object=action ? instruction.slice(action.index+action[0].length) : '';
  const ordinal=/^第\s*(\d+|[一二三四五六七八九十])\s*(?:个|条|篇)(?:链接|网页|网址|文章|页面)?(?=[\s，,。；;：:！!?？\uFFFC]|$)/.exec(object);
  const number=ordinal?.[1];
  const index=!number ? 0 : (/^\d+$/.test(number)?Number(number):'零一二三四五六七八九十'.indexOf(number))-1;
  const ambiguous=links.length>1 && (!ordinal || /第\s*(?:\d+|[一二三四五六七八九十])\s*(?:个|条|篇)/.test(object.slice(ordinal[0].length)));
  const explicit=!!ordinal || /^(?:\uFFFC|(?:这|那|上面|下面|以下|前面|后面)(?:个|条|篇)?的?(?:链接|网页|网址|文章|页面)(?=[\s，,。；;：:！!?？\uFFFC]|$))/.test(object);
  const textOnly=/语病|拼写|拼错|写错|格式对|格式正确|语法|错别字|只是出处|仅供参考|只看(?:网址|链接|地址|文字)/.test(instruction);
  return {links,index,ambiguous,explicit:explicit && !textOnly};
}

// 错误文本也可能回显完整地址，日志只使用主机名和固定类别。
function logPageFailure(host,reason) {
  const status=/\bHTTP\s+\d{3}\b/i.exec(reason)?.[0];
  const kind=status || (/超时|timeout/i.test(reason)?'超时':'未取得正文');
  console.log('[联网] 读不了 '+host+'：'+kind);
}

function createWeb({ store, brain, askBox, notifyNote }) {
  function webRuntimeCfg() {
    const w = Object.assign({}, store.settings.web || {});
    w.searchKey = decrypt(savedSearchKey(w));
    return webCfgOf(w);
  }

  // 主动搜索只读已授权站点。用户本轮发起的搜索允许本轮读取结果中的站点。
  function resolveReadableHosts(hosts, { userRequestedSearch = false } = {}) {
    const allowed = new Set();
    const unknown = [];
    for (const h of [...new Set((Array.isArray(hosts) ? hosts : []).filter(Boolean))]) {
      if (isDomainAllowed(h, store.settings.web.allowedDomains)) allowed.add(h);
      else unknown.push(h);
    }
    if (unknown.length && userRequestedSearch) unknown.forEach(h => allowed.add(h));
    return { allowed, unknown };
  }

  async function ensureDomain(host, interactive, canContinue = () => true) {
    if (!canContinue()) return false;
    if (resolveReadableHosts([host]).allowed.has(host)) return true;
    if (!interactive) return false;
    const full=(store.settings.web.allowedDomains?.length || 0)>=100;
    const opts = {
      type: 'question',
      buttons: full?['只这一次','不允许']:['允许，并记住', '只这一次', '不允许'],
      defaultId: full?1:0,
      cancelId: full?1:2,
      title: '它想去一个网站',
      message: '要允许它读 ' + host + ' 吗？',
      detail: full?'网站名单已满，这次可以单独允许，不会记住新网站。':'同意后这个网站会记在"已允许的网站"里，可以在设置里清掉。读到的内容只当资料，不写进你的记忆。'
    };
    const r = await askBox(opts);
    if (!canContinue()) return false;
    if (full) return r.response===0;
    if (r.response === 0) {
      const previous = store.settings.web.allowedDomains;
      const list = (previous || []).slice();
      if (!list.includes(host)) {
        if(list.length>=100) {
          notifyNote('网站名单已满，这次只允许读取一次，没有记住新网站。');
          return true;
        }
        list.push(host);
      }
      store.settings.web.allowedDomains = list;
      try { store.saveSettings(); }
      catch (err) { store.settings.web.allowedDomains = previous; throw err; }
      return true;
    }
    return r.response === 1;
  }

  const declined=Symbol('declined');
  // 读一篇正文；打不开就记日志跳过（门户站的 403 反爬很常见，不硬试、不重试）
  async function tryRead(url, cfg, interactive, canContinue, confirmedOnce=false) {
    const host = hostOf(url);
    if (!host) return null;
    if (!confirmedOnce && !(await ensureDomain(host, interactive, canContinue))) {
      return declined;
    }
    if (!canContinue()) return null;
    let denied=false;
    const p = await readPage(url, { ...cfg, allowRedirectHost: async next => {
      if(!canContinue()) return false;
      if(next===host || await ensureDomain(next,interactive,canContinue)) return true;
      denied=true;
      return false;
    } });
    if(denied) return declined;
    if (!p.ok) { logPageFailure(host,p.reason); return null; }
    return p;
  }

  // 读搜索结果的前几篇，跳过 PDF 和文档。直接打开指定链接时的授权由 ensureDomain 处理。
  async function readTopResults(items, cfg, userRequestedSearch, canContinue = () => true) {
    const pages = [];
    const picked = [];
    for (const it of (items || [])) {
      if (picked.length >= cfg.maxReads) break;
      if (it.file) continue; // PDF/文档只留标题摘要
      const h = hostOf(it.url);
      if (!h) continue;
      if (!userRequestedSearch && !isDomainAllowed(h, store.settings.web.allowedDomains)) continue;
      picked.push({ url: it.url, host: h });
    }
    if (!picked.length) return pages;

    const { allowed, unknown } = resolveReadableHosts(picked.map(p => p.host), { userRequestedSearch });
    if (unknown.length && userRequestedSearch) {
      // 用户明确要求"搜一下/查一下"时，读结果属于请求本身，不弹框（弹框会把整条消息挂住）
      console.log('[联网] 这次读了（未加进允许名单）：' + unknown.join('、'));
    }

    for (const p of picked) {
      if (!canContinue()) break;
      const canRead = host => canContinue() && (userRequestedSearch || isDomainAllowed(host, store.settings.web.allowedDomains));
      if (!allowed.has(p.host) || !canRead(p.host)) { console.log('[联网] 没同意读 ' + p.host + '，跳过'); continue; }
      const got = await readPage(p.url, { ...cfg, allowRedirectHost: canRead });
      if (!got.ok) { logPageFailure(p.host,got.reason); continue; }
      pages.push(got);
    }
    return pages;
  }

  // 只从用户原话取地址。贴网址不代表同意访问，已信任的站点也一样。
  async function webIntent(text, canContinue, signal) {
    if (deniesWeb(text)) return null;
    const link=linkRequest(text);
    if(link) {
      const {links,ambiguous,explicit}=link;
      let index=link.index;
      if(ambiguous) {
        if(!canContinue()) return null;
        if(links.length>4) { notifyNote('链接有点多，请单独发要读的那一个。');return null; }
        const answer=await askBox({type:'question',title:'确认读取网页',message:'这次要打开哪一个链接？',
          detail:links.map((url,i)=>(i+1)+' · '+url).join('\n')+'\n仅允许这一次，不会更改网站名单。',
          buttons:[...links.map((_,i)=>'读取第 '+(i+1)+' 个'),'不读取'],defaultId:links.length,cancelId:links.length});
        if(!canContinue() || !Number.isInteger(answer.response)) return null;
        index=answer.response;
      }
      if(!links[index]) { if(!ambiguous) notifyNote('没有找到指定的链接，请单独发要读的那一个。');return null; }
      const n=normalizeUrl(links[index]);
      if(!n.ok) { notifyNote('这个地址无法读取：'+n.reason); return null; }
      if(!ambiguous && !explicit) {
        if(!canContinue()) return null;
        const answer=await askBox({type:'question',title:'确认读取网页',message:'这次要打开 '+n.host+' 阅读网页吗？',
          detail:n.url+'\n仅允许这一次，不会更改网站名单。',buttons:['这次读取','不读取'],defaultId:1,cancelId:1});
        if(answer.response!==0 || !canContinue()) return null;
      }
      return {mode:'read',url:n.url,confirmedOnce:ambiguous || !explicit};
    }
    if(/https?:\/\//i.test(text)) return null;
    let intent = null;
    try {
      let truncated=false;
      const { reply } = await brain.chat([{ role: 'user', content: buildWebIntentPrompt(text) }], null,
        {task:'chat',canContinue,signal,reportRequest:info=>{if(info.outputLimit) truncated=true;}});
      if(truncated) return null;
      intent = decision(reply);
    } catch (e) {
      console.log('[联网] 判断要不要查失败：' + e.message);
    }
    if(intent?.need!==true || typeof intent.query!=='string' || !intent.query.trim() || intent.mode==='read') return null;
    return {mode:'search',query:intent.query};
  }

  // 按意图去搜/去读，返回 { query, items, pages }
  async function gatherWeb(intent, cfg, canContinue) {
    if (!canContinue()) return null;
    if (intent.mode === 'read' && intent.url) {
      const n = normalizeUrl(String(intent.url));
      if (!n.ok) { notifyNote('它想读那个地址，但读不了：' + n.reason); return null; }
      notifyNote('它去读网页了：' + n.host);
      const p = await tryRead(n.url, cfg, true, canContinue,intent.confirmedOnce);
      if (!canContinue()) return null;
      if (p===declined) { notifyNote('已取消读取网页。'); return declined; }
      if (!p) { notifyNote('那个网页没读成（对方不让抓，或打不开）'); return null; }
      return { query: '', items: [], pages: [p] };
    }
    const query = String(intent.query || '').trim().slice(0, 40) || '（没提炼出搜索词）';
    const s = await searchWeb(query, cfg, console.log);
    if (!canContinue()) return null;
    if (!s.ok) { notifyNote('它上网查「' + query + '」没查成：' + s.reason); return null; }
    const pages = await readTopResults(s.items, cfg, true, canContinue);
    if (!canContinue()) return null;
    // 一条说明就够：以前"查到了 N 条" + "顺便读了 N 篇"会连出两条灰条
    notifyNote('它上网查了「' + query + '」：' + s.items.length + ' 条结果'
      + (pages.length ? '，读了 ' + pages.length + ' 篇正文' : '（只看了摘要）')
      + (s.provider !== 'bing' ? '（' + s.provider + '）' : ''));
    return { query, items: s.items, pages };
  }

  // 聊天里"查一下/搜一下/给个网址"这一路
  const manualWebRequests = new Set();
  let webPermissionRevision = 0;
  async function withManualWebRequest(cfg, run, request = new AbortController()) {
    manualWebRequests.add(request);
    const canContinue = () => !request.signal.aborted && !store.locked && store.settings.web.enabled;
    try { return await run({ ...cfg, signal:request.signal }, canContinue); }
    finally { manualWebRequests.delete(request); }
  }

  async function runWebForText(text, request, suggested) {
    const cfg = webRuntimeCfg();
    if (!cfg.enabled || deniesWeb(text) || (!suggested && !looksLikeWebAsk(text))) return null;
    return withManualWebRequest(cfg, async (options, canContinue) => {
      const allowed = () => !deniesWeb(text) && canContinue();
      const intent = suggested || await webIntent(text, allowed, options.signal);
      if (!intent || !canContinue()) return null;
      const got = await gatherWeb(intent, options, allowed);
      if (!canContinue() || got===declined) return null;
      if (!got) { store.skills?.result('web',false); return null; }
      const sec = buildWebSection(got);
      store.skills?.result('web',!!sec);
      if (!sec) notifyNote('查到了结果，但没有能用的内容');
      return sec;
    }, request);
  }

  // 它自己上网：只在长时间没人理、且它有一件具体想知道的事时才出去
  // 每天的次数把"选题"也算进去——不然每小时空想一次，一天能白花十几次请求
  async function askWebTopic(now, canContinue, planned) {
    const today = localDateKey(now);
    const st = store.emotion.webAutonomous || { date: '', count: 0 };
    const used = st.date === today ? Number(st.count) || 0 : 0;
    const cfg = webRuntimeCfg();
    if (used >= cfg.maxAutonomousPerDay) return null;
    const lastTry = store.emotion.lastWebTry ? new Date(store.emotion.lastWebTry).getTime() : 0;
    if (lastTry && now.getTime() - lastTry < 3600000) return null;

    // 选题请求实际发出才扣一次。切换服务商和内部重试仍属于同一轮。
    let counted=false;
    function recordAttempt() {
      if(counted) return;
      if(!canContinue()) throw Error('本轮模型请求已取消');
      const e=store.emotion, previous={lastWebTry:e.lastWebTry,webAutonomous:e.webAutonomous};
      if(e.lastWebTry && +now-Date.parse(e.lastWebTry)<3600000) throw Error('本轮模型请求已取消');
      e.lastWebTry=now.toISOString();
      e.webAutonomous={date:today,count:used+1};
      try { store.saveEmotion(); }
      catch(err) { Object.assign(e,previous);throw err; }
      counted=true;
    }
    if(planned) return {query:autonomousTopic(planned.query),recordAttempt};

    let idea = null, truncated=false;
    try {
      const fitBackground = budget => buildWebTopicPrompt(store, now, budget);
      const { reply } = await brain.chat([{ role:'user', content:fitBackground() }], null, { task:'proactive',canContinue, beforeSend:recordAttempt, fitBackground, deadline:Date.now()+10000,reportRequest:info=>{if(info.outputLimit)truncated=true;} });
      idea = decision(reply);
    } catch (e) {
      console.log('[联网] 选题失败：' + e.message);
      return null;
    }
    return !truncated && idea?.need===true ? {query:autonomousTopic(idea.query),recordAttempt} : null;
  }

  let autonomousWebRequest = null;
  async function tryAutonomousWeb(now, planned) {
    if(autonomousWebRequest) return null;
    const cfg = webRuntimeCfg();
    const revision = webPermissionRevision;
    if (!cfg.enabled || !cfg.autonomous) { console.log('[联网] 自己上网跳过：没开或没允许自主联网'); return null; }
    if (inQuietHours(store.settings.quiet, now)) { console.log('[联网] 自己上网跳过：勿扰时段'); return null; } // 勿扰时段不出去
    const last = store.emotion.lastInteraction;
    const gapH = last ? (now.getTime() - new Date(last).getTime()) / 3600000 : 999;
    if (gapH < 0.25) { console.log('[联网] 自己上网跳过：刚聊过（' + gapH.toFixed(1) + ' 小时内）'); return null; } // 刚聊过就不折腾

    const request = autonomousWebRequest = new AbortController();
    let timedOut=false;
    const timeout = setTimeout(()=>{
      if(!request.signal.aborted) { timedOut=true;request.abort(); }
    },20000);
    const allowed = () => (!planned || !!planned.active()) && !store.locked && store.settings.proactive &&
      store.settings.web.enabled && store.settings.web.autonomous && !inQuietHours(store.settings.quiet) &&
      store.emotion.lastInteraction === last;
    const canContinue = () => !request.signal.aborted && allowed();
    const options = { ...cfg, signal: request.signal };
    let attempted=false;
    try {
      if(planned && !autonomousTopic(planned.query)) {
        if(canContinue()) {
          planned.finish(null);
          notifyNote?.('这个画题不适合自主联网，已跳过。请换个公开话题再试。');
        }
        return null;
      }
      const topic = await askWebTopic(now, canContinue,planned);
      const query=topic?.query;
      if (!canContinue()) return null;
      if (!query) { console.log('[联网] 自己上网跳过：今天次数用完，或模型这次没有想到要查什么'); return null; }
      topic.recordAttempt();
      attempted=true;
      const s = await searchWeb(query, options, console.log);
      if (!canContinue()) return null;
      if (!s.ok) { require('../core/activity-status').record(store,'自主联网','搜索失败，检查网络或搜索服务'); notifyNote('它想上网看看，但没查成：' + s.reason); return null; }
      const pages = await readTopResults(s.items, options, false, canContinue);
      if (!canContinue()) return null;
      require('../core/activity-status').record(store,'自主联网','已取回搜索结果');
      store.addEvent('web', '自己上网查了：' + query);
      notifyNote('它自己上网查了「' + query + '」' + (pages.length ? '，看了 ' + pages.length + ' 篇' : '，只看摘要'));
      const sec = buildWebSection({ query, items: s.items, pages });
      if (!sec) return null;
      const cue={ type:'web', text:query, revision, lines:capWebItems(sec.items, WEB_CAPS.autonomous).concat(sec.footer ? [sec.footer] : []) };
      if(planned) {
        planned.finish(s.items[0]?.title || query);
        attempted=false;
        cue.planId=planned.id;
      }
      try { life.collect(store,cue,now); } catch { /* 收藏失败不影响已查到的资料。 */ }
      return cue;
    } finally {
      clearTimeout(timeout);
      if (autonomousWebRequest === request) autonomousWebRequest = null;
      // 聊天打断、进入勿扰或撤回授权时保留计划，已用次数和冷却仍有效。
      if(attempted && planned && allowed() && (timedOut || !request.signal.aborted)) planned.finish(null);
    }
  }

  // 这句话是不是要它上网查：关键词先筛（跟"提醒"同一套），再由模型确认查什么
  async function collectWebSections(clean, request, suggested) {
    try {
      const sec = await runWebForText(clean, request, suggested);
      return sec ? [sec] : [];
    } catch (e) {
      if (request?.signal.aborted) return [];
      console.log('[联网] 出错（这轮当没联网）：' + e.message);
      notifyNote('上网时出了点问题：' + e.message);
      return [];
    }
  }

  // 上网：设置页那个"试一下搜索"用（只回标题和地址，不读正文、不弹域名确认）
  function registerWebIPC(handleIPC) {
    handleIPC('web-search', async (_e, query) => {
      const cfg = webRuntimeCfg();
      if (!cfg.enabled) return { ok: false, reason: '先把"允许它上网"打开' };
      const q = String(query || '').trim().slice(0, 40);
      if (!q) return { ok: false, reason: '没有搜索词' };
      return withManualWebRequest(cfg, async (options, canContinue) => {
        if (!canContinue()) return { ok: false, reason: '联网请求已取消' };
        const r = await searchWeb(q, options, console.log);
        if (!canContinue()) return { ok: false, reason: '联网请求已取消' };
        if (!r.ok) return { ok: false, reason: r.reason };
        return { ok: true, provider: r.provider, items: r.items.map(i => ({ title: i.title, url: i.url, file: !!i.file })) };
      });
    });
  }

  function cancelAutonomous() {
    autonomousWebRequest?.abort();
  }

  function settingsChanged(webAccessChanged) {
    if (webAccessChanged) for (const request of manualWebRequests) request.abort();
    if (webAccessChanged || !store.settings.proactive || !store.settings.web.autonomous ||
        inQuietHours(store.settings.quiet)) {
      webPermissionRevision++;
      cancelAutonomous();
    }
  }

  async function readAudio(url,request,visible) {
    const cfg=webRuntimeCfg();
    if(!cfg.enabled)throw Error('请先在设置里打开「允许它上网」。');
    return withManualWebRequest(cfg,async(options,current)=>{
      const ask=async origin=>{
        if(!current() || !visible())return false;
        const answer=await askBox({type:'question',title:'读取网站音频',message:'这次允许访问 '+origin+' 吗？',
          detail:'仅访问公开页面或录音，不带登录信息。每个资源最多读取开头 1 MB，不会自动发送给模型。请只使用有权分享的内容。',
          buttons:['仅读取这一次','取消'],defaultId:1,cancelId:1});
        return answer.response===0 && current() && visible();
      };
      const result=await require('../core/web-audio').readAudio(url,ask,options.signal);
      if(!current() || !visible())throw Error('读取已取消。');
      return {...result,revision:webPermissionRevision};
    },request);
  }

  return { registerWebIPC, collectWebSections, tryAutonomousWeb, settingsChanged, cancelAutonomous,readAudio,
    webStillAllowed: cue => cue.revision === webPermissionRevision };
}

module.exports = { createWeb };
