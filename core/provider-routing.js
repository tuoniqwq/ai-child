// 排序只保存服务商 ID。地址、钥匙和模型参数始终由实际投递时的配置提供。
const tasks=['global','chat','proactive','diary','memory','pixel','vision'];
function normalizeRoutes(raw,providers) {
  const ids=new Set(providers.map(p=>p.id));
  const routes={};
  for(const key of tasks) {
    if(!Array.isArray(raw?.[key])) continue;
    const order=[...new Set(raw[key].filter(id=>ids.has(id)))];
    // 缺省才跟随全局。独立名单删空时保留 []，保存和重启都不能扩大接收范围。
    if(order.length || key!=='global') routes[key]=order;
  }
  return routes;
}

function orderFor(s,task) {
  const providers=s.providers||[];
  const routes=normalizeRoutes(s.routes,providers);
  const disabled=new Set(providers.filter(p=>p.disabled).map(p=>p.id));
  const custom=task!=='global' && routes[task];
  const order=custom || [s.active,...(routes.global||[]),...providers.map(p=>p.id)];
  return [...new Set(order)].filter(id=>id && !disabled.has(id));
}

function taskAvailable(store,task,brain) {
  const order=orderFor(store.settings,task);
  return order.some(id=>brain?.isUsable ? brain.isUsable(id) : store.isUsableProvider(store.getProvider(id)));
}

// 只保留本次运行的汇总。服务商的原始错误可能含密钥或请求正文，面板只显示分类。
function problem(error) {
  const message=String(error?.message||'');
  const status=Number(/^HTTP (\d{3})\b/.exec(message)?.[1]);
  if(status===401 || status===403) return ['认证或权限异常',300000];
  if(status===402 || /insufficient[_ ]quota|insufficient balance|余额不足/i.test(message)) return ['额度或余额不足',300000];
  if(status===429) return ['请求限流',120000];
  if(status===408 || /timeout|timed out|aborted|超时/i.test(message)) return ['请求超时',120000];
  if(status>=500) return ['服务异常 HTTP '+status,120000];
  if(status) return ['请求失败 HTTP '+status,0];
  if(/fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|网络|连接失败/i.test(message)) return ['连接失败',120000];
  return ['回复异常',0];
}
class Health {
  constructor(store) {this.store=store;this.rows=new Map();}
  entry(id,now=Date.now()) {
    const provider=this.store.settings?.providers?.find(p=>p.id===id);
    const old=this.rows.get(id);
    if(old && old.url===provider?.baseUrl && old.model===provider?.model) {
      // 系统时间调早时最多再等原来的一轮冷却，保留实际失败时间供设置页查看。
      if(old.until && old.failedAt>now) old.until=Math.min(old.until,now+old.cooldown);
      return old;
    }
    const row={url:provider?.baseUrl,model:provider?.model,count:0,success:0,ms:0,tokens:0,unknown:0,streak:0,until:0,reason:''};
    this.rows.set(id,row);
    return row;
  }
  available(order,usable,now=Date.now()) {
    const ready=order.filter(id=>this.entry(id,now).until<=now);
    // 默认路径按实际尝试逐家解密钥匙，不提前读取所有备用服务商。
    if(ready.length===order.length || ready.some(usable)) return ready;
    // 所有候选都在冷却时允许最早恢复的一家重试，单一服务商也不会被锁死。
    let first;
    for(const id of order) if(usable(id) && (!first || this.entry(id).until<this.entry(first).until)) first=id;
    return first?[first]:[];
  }
  record(row,started,error) {
    row.count++;
    row.ms+=Math.max(0,Date.now()-started);
    if(!error) {
      row.success++;row.streak=0;row.until=0;
      return;
    }
    const [reason,delay]=problem(error);
    row.reason=reason;
    row.failedAt=Date.now();
    row.streak=delay?row.streak+1:0;
    row.cooldown=row.streak>=2?delay:0;
    row.until=row.cooldown?row.failedAt+row.cooldown:0;
  }
  snapshot() {
    return (this.store.settings.providers||[]).map(p=>{
      const {count,success,ms,tokens,unknown,until,reason,failedAt}=this.entry(p.id);
      return {id:p.id,count,success,average:count?Math.round(ms/count):0,tokens,unknown,until,reason,failedAt};
    });
  }
  changed(previous) {
    for(const [id] of this.rows) {
      const current=this.store.settings.providers.find(p=>p.id===id);
      const old=previous.providers.find(p=>p.id===id);
      if(!current || !old || current.apiKey!==old.apiKey || current.disabled!==old.disabled) this.rows.delete(id);
    }
  }
}
module.exports={normalizeRoutes,orderFor,taskAvailable,Health};
