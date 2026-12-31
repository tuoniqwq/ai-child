// reminders.js - 提醒：只有你说的话里出现"提醒/记得/叫我"这类词，才额外问模型解析时间
const { parseDueDate, localClockReading } = require('./util');
const { decision } = require('./model-decision');
const { inQuietHours } = require('./proactive');
const { declinesNewReminder } = require('./reminder-time');

const REMINDER_WORDS = /提醒|记得|叫我|喊我|别忘|到时候|后天|明天|一会儿|小时后/;

function looksLikeReminder(text) {
  // “陪我安静坐一会儿”没有将来要做的事，不能仅凭“一会儿”触发解析。
  const line=String(text || '');
  return REMINDER_WORDS.test(line) && !require('./chat-tone').allowsQuiet(line);
}

function localNowText(now) {
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}（${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]}）`;
}

function buildParsePrompt(text, now) {
  return [
    '从下面这句话里，判断是不是在让"我"到时候提醒他某件事，并把时间算出来。',
    '',
    '【现在的时间】' + localNowText(now) + '，' + localClockReading(now) + '，本机相对 UTC 偏移 ' + (-now.getTimezoneOffset()) + ' 分钟。',
    '【他说的话】' + text,
    '',
    '输出严格 JSON（不要多余文字）：',
    '只在明确要求新增一条提醒，且事项和未来时间都能确定时返回 {"isReminder":true,"text":"事项","dueAt":"YYYY-MM-DDTHH:mm:ss±HH:mm"}。',
    '事项不超过40字。按上面的本机时间和时区推算实际日期和时刻。',
    '拒绝、取消、改期、引用、询问功能、随口提起或拿不准时，只返回 {"isReminder":false}。'
  ].join('\n');
}

// 解析一句话 → { text, dueAt } 或 null
async function parseReminder(brain, text, now = new Date()) {
  if (!looksLikeReminder(text) || declinesNewReminder(text)) return null;
  let truncated=false;
  const { reply } = await brain.chat([{ role: 'user', content: buildParsePrompt(text, now) }],null,{
    task:'chat',reportRequest:info=>{if(info.outputLimit) truncated=true;}
  });
  if (truncated) return null;
  const r = decision(reply);
  if (r?.isReminder !== true || typeof r.text !== 'string' || typeof r.dueAt !== 'string' ||
      !/[T ]\d{1,2}:\d{2}/i.test(r.dueAt)) return null;
  const what = r.text.trim().slice(0, 100);
  if (!what) return null;
  const due = parseDueDate(r.dueAt);
  if (!due) return null;
  if (due.getTime() <= now.getTime()) return null; // 过去的时间不建
  return { text: what, dueAt: due.toISOString() };
}

function dueReminders(store, now = new Date()) {
  return (store.reminders.items || []).filter(r => r?.dueAt && !r.done && !r.cancelledAt && !r.deliveredAt && Date.parse(r.dueAt) <= now.getTime());
}

// 按下一条到期时间唤醒。最长一分钟重新核对一次，应对改钟、勿扰和等待显示回执。
function startReminderLoop(store, deliver, log = console.log) {
  let timer, stopped = false;
  function schedule(maxDelay=60000,checkedAt) {
    clearTimeout(timer);
    if (stopped) return;
    const now=Date.now();
    let delay=maxDelay;
    for (const item of store.reminders.items || []) {
      if (!item?.dueAt || item.done || item.cancelledAt || item.deliveredAt) continue;
      const due=Date.parse(item.dueAt);
      // 投递与写盘期间刚到点的要马上补查，已检查过、等待回执的仍按原间隔重试。
      if (due>(checkedAt ?? now)) delay=Math.min(delay,due-now);
    }
    timer=setTimeout(tick,Math.max(1,delay));
  }
  let quietLogged = false; // 勿扰时段只记一次日志，别每分钟刷
  const tick = () => {
    if (stopped) return;
    let checkedAt;
    try {
      if (store.locked) return;
      const now = new Date();
      // 勿扰时段不打扰（与主动说话一致）：不标记完成，等时段过去再提醒
      if (inQuietHours(store.settings.quiet, now)) {
        const waiting = dueReminders(store, now).length;
        if (waiting && !quietLogged) { quietLogged = true; log('[提醒] 勿扰时段，暂缓 ' + waiting + ' 条，结束后再提醒'); }
        return;
      }
      quietLogged = false;
      const list = dueReminders(store, now);
      checkedAt=+now;
      if (list.length) log('[提醒] 有 ' + list.length + ' 条到点，开始提醒');
      for (const r of list) {
        try {
          if (deliver(r) === false) continue; // 桌面端在提醒卡渲染完成后回执，期间仍可补发。
          if (store.markReminderDelivered) store.markReminderDelivered(r.id,now);
          else {
            r.deliveredAt = now.toISOString();
            try { store.saveReminders(); } catch (err) { delete r.deliveredAt; throw err; }
          }
        } catch (err) {
          require('./activity-status').record(store,'提醒','投递或保存失败，保留待重试');
          log('[提醒] 单条投递或确认失败，保留待重试：' + err.message);
        }
      }
    } catch (e) {
      log('[提醒] 检查失败：' + e.message);
    } finally { schedule(60000,checkedAt); }
  };
  schedule(5000);
  log('[提醒] 循环已启动：按到期时间检查');
  const stop = () => { stopped=true; clearTimeout(timer); };
  stop.checkNow = tick;
  return stop;
}

// 待办列表（给界面用）：没做的在前、按时间排；已做的沉底。纯函数，可测。
function listItems(store, limit = Infinity) {
  const now = Date.now();
  const items = ((store.reminders && store.reminders.items) || []).map(r => ({
    id: r.id,
    text: r.text,
    dueAt: r.dueAt,
    ...(r.untimed && r.targetDate ? {targetDate:r.targetDate} : {}),
    done: !!(r.done || r.cancelledAt),
    ...(r.cancelledAt ? {cancelled:true} : {}),
    deliveredAt: r.deliveredAt || null,
    overdue: !r.done && !r.cancelledAt && r.dueAt ? new Date(r.dueAt).getTime() <= now : false
  }));
  items.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!!a.dueAt !== !!b.dueAt) return a.dueAt ? -1 : 1;
    if (!a.dueAt) return 0;
    const left=Date.parse(a.dueAt), right=Date.parse(b.dueAt);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return Number.isFinite(right)-Number.isFinite(left);
    return left-right;
  });
  // 取前 limit 条：排序是"未完成在前、到期升序"，取尾部会丢掉最紧迫的那批
  if(limit===Infinity) return items;
  return items.slice(0, Math.max(1, Number(limit) || 200));
}

module.exports = { looksLikeReminder, buildParsePrompt, parseReminder, dueReminders, listItems, startReminderLoop };
