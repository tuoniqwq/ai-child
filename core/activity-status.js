'use strict';
// 只在本次运行保留少量状态。调用方使用固定说明，不带模型原文、路径、搜索词或异常正文。
const {inQuietHours,localMinute,localDateKey,proactiveInterval}=require('./util');
const sessions=new WeakMap();
function record(store,kind,result,now=new Date()) {
  const rows=sessions.get(store) || [];
  const last=rows.at(-1);
  if(last?.kind===kind && last.result===result){
    last.time=now.toISOString();
    last.count++;
  }else rows.push({kind,result,time:now.toISOString(),count:1});
  if(rows.length>24) rows.shift();
  sessions.set(store,rows);
}
function report(store,now=new Date(),brain) {
  const {settings:s,emotion:e}=store;
  const quiet=inQuietHours(s.quiet,now),day=localDateKey(now);
  const fmt=t=>Number.isFinite(Date.parse(t))?localMinute(new Date(t)):'暂无记录';
  const gate=require('./proactive').proactiveGate(store,now,[]);
  const blocked=!s.proactive?'设置已关闭':s.routes?.proactive?.length===0?'主动聊天服务已暂停':
    store.listeningWindow?'正在听你讲':quiet?'勿扰时段':Date.parse(e.contactPausedUntil)>+now?'暂停至 '+fmt(e.contactPausedUntil):
    !require('./provider-routing').taskAvailable(store,'proactive',brain)?'没有可用的对话服务':'';
  const last=e.recentProactive?.at?.(-1)?.time;
  const rows=[['主动联系',blocked || (gate.ask?'可以评估，也可以选择安静':gate.why)],
    ['上次主动评估',fmt(e.lastProactiveTry)],['上次主动发出',fmt(last)]];
  if(!blocked && !gate.ask){
    const gap=proactiveInterval(s);
    const wait=s.sulk?.enabled!==false && e.sulkSince?Math.max(120,gap):gap;
    const earliest=Math.max((Date.parse(e.lastInteraction)||0)+wait*60000,
      (Date.parse(e.lastProactiveTry)||0)+wait*60000,(Date.parse(last)||0)+gap*60000);
    if(earliest>+now) rows.push(['最短间隔结束',localMinute(new Date(earliest))+'，届时不一定发消息']);
  }
  const image=require('./image').cfgOf(s.image),web=require('./web').cfgOf(s.web);
  for(const [label,cfg,n,used] of [['自主绘画',image,image.maxPerDay,e.drawAutonomous],['自主联网',web,web.maxAutonomousPerDay,e.webAutonomous]]){
    const count=used?.date===day?Number(used.count)||0:0;
    const noPixel=cfg===image && cfg.enabled && cfg.autonomous && cfg.drawMode==='pixel' &&
      !require('./provider-routing').taskAvailable(store,'pixel',brain);
    rows.push([label,!cfg.enabled || !cfg.autonomous?'权限未开启':
      '今日已尝试 '+count+' / '+n+' 次'+(count>=n?'，今日次数用完':noPixel?'，像素画服务不可用':blocked?'，随主动联系暂停':'')]);
  }
  const pending=(store.reminders?.items || []).filter(x=>x?.dueAt && !x.done && !x.cancelledAt && !x.deliveredAt);
  const due=pending.filter(x=>Date.parse(x.dueAt)<=+now);
  rows.push(['定时提醒',pending.length+' 条待通知'+(due.length?'，'+due.length+' 条已到点，'+(quiet?'勿扰结束后补发':'等待显示确认'):'')]);
  return {rows,events:(sessions.get(store)||[]).slice().reverse().map(e=>({...e}))};
}
function lookup(text) {
  if(/^(?:功能自检|后台状态|查看后台状态|为什么没主动找我)[？?。！!]*$/u.test(text)) return 'health';
  if(/^(?:我们|咱们)(?:最近|以前)?一起(?:做过|做了|干过)(?:什么|啥)[呀呢吗？?。]*$/u.test(text)) return 'shared';
  if(/^(?:任务进度|查看任务进度|还有哪些事没做完)[？?。！!]*$/u.test(text)) return 'tasks';
}
module.exports={record,report,lookup};
