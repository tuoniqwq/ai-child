// health.js - 启动自检：能自己查的都查一遍，出问题给人话，不拦着启动
// 依赖从外面传进来（hasUsable / statfs），这样纯逻辑可以单测
const fs = require('fs');
const os = require('os');
const path = require('path');
const {randomUUID} = require('node:crypto');
const { storedImageRoot } = require('./image');

function checkHealth(store, deps = {}) {
  const problems = [];
  // 1) 系统临时目录能不能写（在上面写一个探针再删掉；不放 data 里，
  //    否则会撞上备份被带进快照）—— 2) 才是 data 目录本身的写权限
  try {
    const probe = path.join(os.tmpdir(), '.ai-child-health-' + randomUUID());
    fs.writeFileSync(probe, '1', {flag:'wx'});
    // 删除单独兜住：删不掉不等于"写不进去"，把这两件事分开报，提示才准
    try { fs.unlinkSync(probe); } catch (e2) { /* 删不掉只留一个探针文件，不影响任何功能 */ }
  } catch (e) {
    problems.push('临时目录写不进去（磁盘满了或没有权限）');
  }
  // 只用 access 判断，不往 data 里写探针文件（进程崩在中间会留残留，备份还会带上它）
  try {
    fs.accessSync(store.dir, fs.constants.W_OK);
  } catch (e) {
    problems.push('记忆文件夹写不进去（磁盘满了或没有权限），这次的聊天可能存不下');
  }

  // 1.5) 图片目录能写吗——只在图片功能开着时检查，免得没开画图的人也凭空多个空文件夹
  const imgCfg = (store.settings && store.settings.image) || {};
  if (imgCfg.enabled || imgCfg.vision) {
    try {
      const dir = path.join(store.dir, '图片');
      // 目录尚未创建时，画图会自动创建。已有路径必须与实际保存时的要求一致。
      if (fs.lstatSync(dir, {throwIfNoEntry:false})) {
        storedImageRoot(dir);
        fs.accessSync(dir, fs.constants.W_OK);
      }
    } catch (e) {
      problems.push('图片文件夹不可用，画图可能无法保存。请检查是否有同名文件、目录链接或写入权限问题。');
    }
  }

  // 2) 有没有能用的服务商
  if (typeof deps.hasUsable === 'function' && !deps.hasUsable()) {
    problems.push('还没有能用的服务商，它暂时说不了话');
  }

  // 3) 钥匙还能不能解开（换了电脑或 Windows 账户就会解不开）
  const providers = (store.settings && store.settings.providers) || [];
  // 不只看 enc: 前缀：旧版本可能存的是明文，换了电脑后同样可能读不出来
  const broken = providers.filter(p => String(p.apiKey || '') && !(deps.getApiKey ? deps.getApiKey(p.id) : null));
  if (broken.length) problems.push(broken.length + ' 家的钥匙解不开了（换了电脑或 Windows 账户？重新粘一次就好）');

  // 4) 磁盘余量
  try {
    const statfs = deps.statfs || fs.statfsSync;
    if (statfs) {
      const st = statfs(store.dir);
      const freeMB = (Number(st.bavail) * Number(st.bsize)) / 1048576;
      if (freeMB < 200) problems.push('磁盘只剩 ' + Math.round(freeMB) + 'MB，自动备份可能会失败');
    }
  } catch (e) { /* 老系统没有 statfs 就跳过 */ }

  return problems;
}

module.exports = { checkHealth };
