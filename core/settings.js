// 保存成功后才让主进程更新窗口、托盘和联网权限。失败时恢复原设置对象。
const { normalizeSpeechPreference, PROMPT_LIMITS } = require('./prompt');
const { encrypt, decrypt, mask, UNCHANGED } = require('./secure');
const { sanitizeProviders, isLocalUrl } = require('./providers');
const { normalizeFileCfg } = require('./fileaccess');
const { clampInt } = require('./util');
const { mirrorRoot } = require('./backup');
const { cfgOf: imageCfgOf } = require('./image');
const comfort = require('./comfort');
const intent = require('./intent');
const {normalizeRoutes,orderFor}=require('./provider-routing');
const { AVATAR_SIZES, normalizePetSize, petHeight } = require('./avatar');
const { cfgOf: webCfgOf } = require('./web');

function paidSearchProvider(provider) {
  return provider === 'tavily' || provider === 'serper';
}

function savedSearchKey(web, provider = web?.provider) {
  if (!paidSearchProvider(provider)) return '';
  const saved = web?.searchKeys?.[provider];
  if (typeof saved === 'string') return saved;
  return web?.searchKeyProvider === provider || (!web?.searchKeyProvider && web?.provider === provider && !web?.searchKeys)
    ? web.searchKey || '' : '';
}

function reusableProviderKey(saved, baseUrl) {
  if (!saved?.apiKey) return '';
  if (sameProviderOrigin(saved.baseUrl, baseUrl)) return saved.apiKey;
  if (isLocalUrl(baseUrl)) return '';
  throw new Error('接口地址的来源已改变，请重新填写这家服务商的钥匙。');
}

function sameProviderOrigin(previous, current) {
  try {
    const old = new URL(previous);
    const next = new URL(current);
    return ['http:', 'https:'].includes(next.protocol) && old.origin === next.origin;
  } catch { return false; }
}

function createSettings(store, recipients, petPosition) {
  const { imageCfg, visionTarget } = recipients;

  // 给渲染进程的安全视图：不暴露明文 key
  // 只逐层复制需要的几块，不做整棵 JSON 深拷贝（省掉一次几十 KB 的序列化/解析）
  function publicSettings() {
    const s = store.settings;
    const clone = Object.assign({}, s);
    clone.prompt = Object.assign({}, s.prompt);
    clone.comfort = comfort.config(store);
    clone.intent = intent.normalize(s.intent);
    clone.comfortModes = comfort.MODES;
    clone.comfortSpent = comfort.spent(store);
    clone.diary = Object.assign({}, s.diary);
    clone.quiet = Object.assign({}, s.quiet);
    clone.avatar = Object.assign({}, s.avatar);
    clone.pet = Object.assign({}, s.pet);
    clone.image = Object.assign({}, s.image);
    const vision = visionTarget(imageCfg());
    clone.image.resolvedVisionId = vision?.providerId || '';
    if (vision && vision.model && clone.image.visionModel) clone.image.visionModel = vision.model;
    clone.backup = Object.assign({}, s.backup);
    clone.fileAccess = Object.assign({}, s.fileAccess, {
      allowedDirs: (s.fileAccess && Array.isArray(s.fileAccess.allowedDirs)) ? s.fileAccess.allowedDirs.slice() : []
    });
    clone.web = Object.assign({}, s.web, {
      allowedDomains: (s.web && Array.isArray(s.web.allowedDomains)) ? s.web.allowedDomains.slice() : []
    });
    clone.providers = s.providers.map(p => {
      const plain = store.getApiKey(p.id);
      return Object.assign({}, p, { apiKey: '', hasKey: !!plain, keyHint: plain ? mask(plain) : '' });
    });
    // 搜索 API 只显示当前服务商的钥匙掩码。
    const webKey = decrypt(savedSearchKey(s.web));
    delete clone.web.searchKeys;
    delete clone.web.searchKeyProvider;
    Object.assign(clone.web, { searchKey: '', hasKey: !!webKey, keyHint: webKey ? mask(webKey) : '' });
    // 备份另存的位置（界面上要显示真实路径，不能写死）
    clone.backup = Object.assign({}, clone.backup, { mirrorPath: mirrorRoot(store) || '（未配置）' });
    return clone;
  }

  function mergeProviderKeys(incomingList) {
    return (Array.isArray(incomingList) ? incomingList : []).map(p => {
      if (!p || typeof p !== 'object') return null;
      const id = String(p.id || '').trim().slice(0, 40);
      const baseUrl = String(p.baseUrl || '').trim().slice(0, 300);
      let apiKey;
      if (typeof p.apiKey !== 'string' || p.apiKey === UNCHANGED) {
        apiKey = reusableProviderKey(store.getProvider(id), baseUrl);
      } else {
        const v = p.apiKey.trim();
        apiKey = v ? encrypt(v) : '';
      }
      return { ...p, id, baseUrl, apiKey };
    });
  }

  // 把界面传来的设置整理进 store，并处理随开关联动的东西（托盘 / 桌面小人）
  // 设置按域拆开改：每加一个设置项只动对应那一段，不用再读一个 100 行的函数
  function applyProviderSettings(inc) {
    store.settings.providers = sanitizeProviders(mergeProviderKeys(inc.providers));
    store.settings.routes=normalizeRoutes(inc.routes??store.settings.routes,store.settings.providers);
    // 默认服务商：界面选的那家还在列表里就用它；不然退到第一家能用的
    const chosen = String(inc.active || '');
    const fallback = orderFor(store.settings,'global').map(id=>store.getProvider(id)).find(p=>store.isUsableProvider(p)) ||
      store.settings.providers.find(p=>!p.disabled);
    store.settings.active = store.settings.providers.some(p => p.id === chosen && !p.disabled)
      ? chosen : (fallback ? fallback.id : 'agnes');
    store.settings.resident = !!inc.resident;
    for (const key of ['lowMemory','sleepWhenHidden','hardwareAcceleration']) {
      if (typeof inc[key] === 'boolean') store.settings[key] = inc[key];
    }
    store.settings.proactive = !!inc.proactive;
    store.settings.proactiveMinutes = clampInt(inc.proactiveMinutes ?? store.settings.proactiveMinutes, 5, 120, 15);
    store.settings.reflectEvery = clampInt(inc.reflectEvery, 3, 50, 10);
  }

  function applyDiarySettings(inc) {
    const d = inc.diary || {};
    store.settings.diary = {
      enabled: d.enabled !== false,
      hour: clampInt(d.hour, 0, 23, 22),
      minMessages: clampInt(d.minMessages, 3, 200, 70)
    };
  }

  // 情绪 / 朗读 / 勿扰：都是纯开关 + 一两个数字
  function applyMoodSettings(inc) {
    store.settings.moodDrift = { enabled: (inc.moodDrift || {}).enabled !== false };
    store.settings.sulk = { enabled: (inc.sulk || {}).enabled !== false };
    const v = inc.voice || {};
    store.settings.voice = {
      enabled: v.enabled === true,
      rate: clampInt(Math.round(Number(v.rate) * 100), 50, 200, 105) / 100
    };
    const q = inc.quiet || {};
    store.settings.quiet = {
      enabled: q.enabled === true,
      from: clampInt(q.from, 0, 23, 23),
      to: clampInt(q.to, 0, 23, 8)
    };
  }

  function applyPromptSettings(inc) {
    const p = inc.prompt || {};
    store.settings.prompt = {
      maxChars: clampInt(p.maxChars, PROMPT_LIMITS.maxChars[0], PROMPT_LIMITS.maxChars[1], 3600),
      // 对话窗口字数：以前这里读的是旧值（界面上没有输入框，只能手改 json）；现在界面上能改，就用传进来的
      windowChars: clampInt(p.windowChars, PROMPT_LIMITS.windowChars[0], PROMPT_LIMITS.windowChars[1], 8000),
      speechPreference: normalizeSpeechPreference(p.speechPreference ?? store.settings.prompt.speechPreference)
    };
  }

  // 形象 / 桌面小人：返回"小人开关/尺寸有没有变"，调用方据此建窗、改尺寸
  function applyAvatarSettings(inc) {
    const prevPet = !!store.settings.pet.enabled;
    const a = inc.avatar || {};
    const motion = a.motion ?? store.settings.avatar?.motion;
    store.settings.avatar = {
      enabled: a.enabled !== false,
      motion: ['on','off'].includes(motion) ? motion : 'system',
      style: (a.style ?? store.settings.avatar?.style)==='pixel'?'pixel':'auto',
      side: a.side === 'left' ? 'left' : 'right',
      size: AVATAR_SIZES.includes(Number(a.size)) ? Number(a.size) : 160,
      expressionMode: a.expressionMode === 'api' ? 'api' : 'keyword'
    };
    const p = inc.pet || {};
    const wantedPetSize = normalizePetSize(p.size, store.settings.pet.size || 160);
    const petSizeChanged = Number(store.settings.pet.size) !== wantedPetSize;
    store.settings.pet = Object.assign({}, store.settings.pet, { enabled: p.enabled === undefined ? prevPet : p.enabled === true, size: wantedPetSize });
    if (store.settings.pet.enabled && petSizeChanged) {
      const position = petPosition(wantedPetSize, petHeight(wantedPetSize));
      if (position) Object.assign(store.settings.pet, position);
    }
    return { prevPet, petSizeChanged, wantedPetSize };
  }

  // 上网：开关 / 搜索源 / 钥匙（哨兵=沿用旧钥匙）/ 已允许的网站；条数与超时沿用已有值
  function applyWebSettings(inc) {
    const w = inc.web || {};
    const previous = store.settings.web;
    const searchKeys = {};
    for (const provider of ['tavily', 'serper']) {
      const key = savedSearchKey(previous, provider);
      if (key) searchKeys[provider] = key;
    }
    const prevDomains = Array.isArray(store.settings.web.allowedDomains) ? store.settings.web.allowedDomains : [];
    const incDomains = Array.isArray(w.allowedDomains)
      ? w.allowedDomains.map(d => String(d || '').toLowerCase().trim()).filter(Boolean)
      : [];
    // 只撤回用户在本次编辑中移除的域名，保留设置窗口打开后新授予的权限。
    const removed = new Set((Array.isArray(w.removedDomains) ? w.removedDomains : []).map(d => String(d).toLowerCase().trim()));
    const domains = w.domainsReset === true ? incDomains :
      [...new Set([...prevDomains, ...incDomains])].filter(d => !removed.has(d)).slice(0, 100);
    const merged = Object.assign({}, store.settings.web, {
      enabled: w.enabled === true,
      autonomous: w.autonomous === true,
      provider: w.provider,
      allowedDomains: domains,
      // 界面没传就沿用现值，别把用户设过的次数改回 3
      maxAutonomousPerDay: w.maxAutonomousPerDay == null
        ? store.settings.web.maxAutonomousPerDay
        : w.maxAutonomousPerDay
    });
    const clean = webCfgOf(merged);
    if (paidSearchProvider(clean.provider) && typeof w.searchKey === 'string' && w.searchKey !== UNCHANGED) {
      const entered = w.searchKey.trim();
      searchKeys[clean.provider] = entered ? encrypt(entered) : '';
    }
    const key = searchKeys[clean.provider] || '';
    const webAccessChanged = !clean.enabled || previous.provider !== clean.provider || savedSearchKey(previous) !== key ||
      previous.allowedDomains?.some(host => !clean.allowedDomains.includes(host));
    // 只写回"用户能在界面改的"那几个键：早期版本把 maxResults/maxReads… 全写进配置文件，
    // 文件里塞一堆默认值，改默认值时会让人分不清哪个是用户选的
    store.settings.web = Object.assign({}, store.settings.web, {
      enabled: clean.enabled,
      autonomous: clean.autonomous,
      provider: clean.provider,
      allowedDomains: clean.allowedDomains,
      maxAutonomousPerDay: clean.maxAutonomousPerDay,
      searchKey: key,
      searchKeyProvider: paidSearchProvider(clean.provider) ? clean.provider : '',
      searchKeys
    });
    return webAccessChanged;
  }

  // 图片：钳制规则只有 core/image.cfgOf 一份，这里只处理"界面没传就沿用现值"
  function applyImageSettings(inc) {
    const i = inc.image || {};
    const cur = store.settings.image || {};
    store.settings.image = imageCfgOf(Object.assign({}, cur, i, {
      maxPerDay: i.maxPerDay == null ? cur.maxPerDay : i.maxPerDay,
      // 开关类界面传的就是最终值，不做"没传就继承"的处理
      enabled: i.enabled === true,
      autonomous: i.autonomous === true,
      vision: i.vision === true
    }));
  }

  // 备份：保留天数 / 每几小时 / 是否另存（界面上能改，默认值在 core/backup.js）
  function applyBackupSettings(inc) {
    const b = inc.backup || {};
    const cur = store.settings.backup || {};
    store.settings.backup = Object.assign({}, cur, {
      enabled: b.enabled !== false,
      everyHours: clampInt(b.everyHours == null ? cur.everyHours : b.everyHours, 1, 24, 6),
      keep: clampInt(b.keep == null ? cur.keep : b.keep, 1, 90, 14),
      keepMigrated: b.keep != null || cur.keepMigrated === true,
      mirror: b.mirror === undefined ? cur.mirror !== false : b.mirror === true
    });
  }

  function commitSettings(incoming) {
    const inc = incoming || {};
    const previous = store.settings;
    let petState, webAccessChanged;
    store.settings = { ...previous };
    store.stagingSettings = true;
    try {
      applyProviderSettings(inc);
      applyDiarySettings(inc);
      applyMoodSettings(inc);
      applyPromptSettings(inc);
      store.settings.fileAccess = normalizeFileCfg(inc.fileAccess, previous.fileAccess);
      petState = applyAvatarSettings(inc);
      webAccessChanged = applyWebSettings(inc);
      applyImageSettings(inc);
      if(inc.audio) {
        const audio=require('./system-sound').audioConfig(inc.audio);
        if(!audio.port)throw Error('本机听音端口应为 1 到 65535 的整数。');
        store.settings.audio=audio;
      }
      // 图片接收方只在保存时选定。后续请求和重试不能因冷却而把图转给别人。
      const visionOrder=store.settings.routes.vision;
      if(visionOrder) {
        const id=visionOrder.find(id=>store.isUsableProvider(store.getProvider(id)));
        // 全部停用时仍绑定原列表，避免空值触发跨服务商的默认选择。
        const target=id||visionOrder[0]||'';
        if(store.settings.image.visionProviderId!==target) store.settings.image.visionModel='';
        store.settings.image.visionProviderId=target;
      }
      if (inc.comfort) store.settings.comfort = comfort.normalize(inc.comfort);
      if (inc.intent) store.settings.intent = intent.normalize(inc.intent);
      applyBackupSettings(inc);
      store.saveSettings();
    } catch (err) {
      store.settings = previous;
      throw err;
    } finally { store.stagingSettings = false; }
    return { previous, petState, webAccessChanged };
  }

  return { publicSettings, commitSettings };
}

module.exports = { createSettings, savedSearchKey, reusableProviderKey };
