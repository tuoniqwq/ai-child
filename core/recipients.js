// 每次投递或重试都查当前配置。签名仅用于比较接收方和授权，不缓存钥匙。
const { isLocalUrl } = require('./providers');
const { cfgOf: imageCfgOf } = require('./image');
const { hostOf } = require('./web');
const {orderFor}=require('./provider-routing');

function createRecipients(store) {
  function imageCfg() { return imageCfgOf(store.settings.image); }

  // 画图用哪家：优先配置里选的，没选就用第一家能用的；钥匙沿用服务商列表
  function imageProvider(cfg, forVision) {
    if (forVision && store.settings.routes?.vision?.length===0) return null;
    const wantId = forVision ? (cfg.visionProviderId || cfg.providerId) : cfg.providerId;
    const list = store.settings.providers || [];
    const pick = wantId ? list.find(p => p.id === wantId) : (list.find(p => store.isUsableProvider(p)) || list[0]);
    if (!pick || pick.disabled) return null;
    const key = store.getApiKey(pick.id);
    const local = isLocalUrl(pick.baseUrl);
    if (!key && !local) return null;
    // local 一起带出去：drawImage 直接用，不再对同一个地址判第二次
    return { id: pick.id, baseUrl: String(pick.baseUrl || '').replace(/\/+$/, ''), apiKey: key, model: pick.model || '', local };
  }

  function pixelProvider(vision) {
    const provider = vision ? store.getProvider(vision.target.providerId) :
      orderFor(store.settings,'pixel').map(id=>store.getProvider(id)).find(p=>store.isUsableProvider(p));
    return store.isUsableProvider(provider) ? provider : null;
  }

  // 看图这一轮该用哪家/哪个模型：配置里选了就按配置，没选则沿用图像服务商，再回退到第一家可用服务商
  function visionTarget(cfg) {
    const p = imageProvider(cfg, true);
    if (!p) return null;
    let model = cfg.visionModel || p.model || '';
    if (hostOf(p.baseUrl) === 'open.bigmodel.cn' && /^glm-4\.7-flash$/i.test(model)) model = 'glm-4.6v-flash';
    return { providerId: p.id, model };
  }

  function providerRoute(p) {
    return JSON.stringify([p?.id || '', p?.baseUrl || '']);
  }

  function fileRoute() {
    return providerRoute(store.getProvider(store.settings.active));
  }

  function currentVisionRoute(cfg, target = visionTarget(cfg)) {
    return providerRoute(target && store.getProvider(target.providerId));
  }

  function visionScope(cfg) {
    const target = visionTarget(cfg);
    return JSON.stringify([currentVisionRoute(cfg,target),target?.model,cfg.vision,cfg.enabled]);
  }

  function retryScope(turn) {
    const s = store.settings;
    const image = turn.decoded || turn.artwork?.image;
    const dirs = s.fileAccess;
    return JSON.stringify([
      image ? null : [s.active, s.providers.map(p => [p.id,p.baseUrl,p.model,!!p.disabled]),s.routes],
      image ? visionScope(imageCfg()) : null,
      turn.hasAttachment ? [dirs.enabled, dirs.allowedDirs, dirs.autonomousDirs, dirs.maxKB] : null
    ]);
  }

  return { imageCfg, imageProvider, pixelProvider, visionTarget, providerRoute, fileRoute, currentVisionRoute, visionScope, retryScope };
}

module.exports = { createRecipients };
