// 手动搜索和主动联网共用站点授权。权限版本随本次程序运行保存，不随窗口重建。
const { Brain } = require('../core/brain');
const { inQuietHours } = require('../core/proactive');
const { buildWebIntentPrompt, buildWebTopicPrompt } = require('../core/prompt');
const { decrypt } = require('../core/secure');
const { localDateKey } = require('../core/diary');
const intent = require('../core/intent');
const life = require('../core/life');
const {
  cfgOf: webCfgOf, WEB_CAPS, normalizeUrl, isDomainAllowed, hostOf, searchWeb, readPage, buildWebSection,
  capWebItems, looksLikeWebAsk, deniesWeb
} = require('../core/web');
const { savedSearchKey } = require('../core/settings');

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
    const opts = {
      type: 'question',
      buttons: ['允许，并记住', '只这一次', '不允许'],
      defaultId: 0,
      cancelId: 2,
      title: '它想去一个网站',
      message: '要允许它读 ' + host + ' 吗？',
      detail: '同意后这个网站会记在"已允许的网站"里，可以在设置里清掉。读到的内容只当资料，不写进你的记忆。'
    };
    const r = await askBox(opts);
    if (!canContinue()) return false;
    if (r.response === 0) {
      const previous = store.settings.web.allowedDomains;
      const list = (previous || []).slice();
      if (!list.includes(host) && list.length < 100) list.push(host);
      store.settings.web.allowedDomains = list;
      try { store.saveSettings(); }
      catch (err) { store.settings.web.allowedDomains = previous; throw err; }
      return true;
    }
    return r.response === 1;
  }

  // 读一篇正文；打不开就记日志跳过（门户站的 403 反爬很常见，不硬试、不重试）
  async function tryRead(url, cfg, interactive, canContinue, confirmedOnce=false) {
    const host = hostOf(url);
    if (!host) return null;
    if (!confirmedOnce && !(await ensureDomain(host, interactive, canContinue))) {
      console.log('[联网] 你不同意读 ' + host + '，跳过');
      return null;
    }
    if (!canContinue()) return null;
    const p = await readPage(url, { ...cfg, allowRedirectHost: next => canContinue() && (next === host || ensureDomain(next, interactive, canContinue)) });
    if (!p.ok) { console.log('[联网] 读不了 ' + url + '：' + p.reason); return null; }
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
      if (!got.ok) { console.log('[联网] 读不了 ' + p.url + '：' + got.reason); continue; }
      pages.push(got);
    }
    return pages;
  }

  // 只从用户原话取地址。贴网址不代表同意访问，已信任的站点也一样。
  async function webIntent(text, canContinue, signal) {
    if (deniesWeb(text)) return null;
    const link=/https?:\/\/[^\s，。；！？、（）【】《》“”‘’"'<>]+/i.exec(text);
    if(link) {
      let url=link[0].replace(/[.,;!?]+$/,'');
      // 英文括号也可能属于链接本身，例如词条名，只去掉外侧多余的右括号。
      for(const [open,close] of [['(',')'],['[',']']]) {
        let extra=url.split(close).length-url.split(open).length;
        while(extra>0 && url.endsWith(close)) { url=url.slice(0,-1);extra--; }
      }
      const n=normalizeUrl(url);
      if(!n.ok) { notifyNote('这个地址无法读取：'+n.reason); return null; }
      const instruction=text.replace(link[0],'').trim();
      const explicit=/(?:^|请|帮我|给我|麻烦你|你能不能|你可以|能否|，|,)\s*(?:去)?(?:读一下|读读|读取|打开|访问|浏览|看看|看一下|总结|概括|读一读)/.test(instruction);
      if(!explicit) {
        if(!canContinue()) return null;
        const answer=await askBox({type:'question',title:'确认读取网页',message:'这次要打开 '+n.host+' 阅读网页吗？',
          detail:n.url+'\n仅允许这一次，不会更改网站名单。',buttons:['这次读取','不读取'],defaultId:1,cancelId:1});
        if(answer.response!==0 || !canContinue()) return null;
      }
      return {mode:'read',url:n.url,confirmedOnce:!explicit};
    }
    if(/https?:\/\//i.test(text)) return null;
    let intent = null;
    try {
      const { reply } = await brain.chat([{ role: 'user', content: buildWebIntentPrompt(text) }], null, { task:'chat',canContinue, signal });
      intent = Brain.extractJSON(reply);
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
      if (!canContinue()) return null;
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

    store.emotion.lastWebTry = now.toISOString();
    store.emotion.webAutonomous = { date: today, count: used + 1 };
    store.saveEmotion();
    if(planned) return planned.query;

    let idea = null;
    try {
      const fitBackground = budget => buildWebTopicPrompt(store, now, budget);
      const { reply } = await brain.chat([{ role:'user', content:fitBackground() }], null, { task:'proactive',canContinue, fitBackground, deadline:Date.now()+10000 });
      idea = Brain.extractJSON(reply);
    } catch (e) {
      console.log('[联网] 选题失败：' + e.message);
      return null;
    }
    if (!idea || idea.need !== true || !String(idea.query || '').trim()) return null;
    return String(idea.query).trim().slice(0, 40);
  }

  let autonomousWebRequest = null;
  async function tryAutonomousWeb(now, planned) {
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
      const query = await askWebTopic(now, canContinue,planned);
      if (!canContinue()) return null;
      if (!query) { console.log('[联网] 自己上网跳过：今天次数用完，或模型这次没有想到要查什么'); return null; }
      attempted=true;
      const s = await searchWeb(query, options, console.log);
      if (!canContinue()) return null;
      if (!s.ok) { notifyNote('它想上网看看，但没查成：' + s.reason); return null; }
      const pages = await readTopResults(s.items, options, false, canContinue);
      if (!canContinue()) return null;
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

  return { registerWebIPC, collectWebSections, tryAutonomousWeb, settingsChanged, cancelAutonomous,
    webStillAllowed: cue => cue.revision === webPermissionRevision };
}

module.exports = { createWeb };
