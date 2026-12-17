// reminders.js - 提醒：只有你说的话里出现"提醒/记得/叫我"这类词，才额外问模型解析时间
const { validCalendarDay } = require('./util');
const { Brain } = require('./brain');
const { inQuietHours } = require('./proactive');

const REMINDER_WORDS = /提醒|记得|叫我|别忘|到时候|后天|明天|一会儿|小时后/;

function looksLikeReminder(text) {
  return REMINDER_WORDS.test(String(text || ''));
}

function localNowText(now) {
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}（${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]}）`;
}

function buildParsePrompt(text, now) {
  return [
    '从下面这句话里，判断是不是在让"我"到时候提醒他某件事，并把时间算出来。',
    '',
    '【现在的时间】' + localNowText(now),
    '【他说的话】' + text,
    '',
    '输出严格 JSON（不要多余文字）：',
    '{"isReminder": true或false, "text": "要提醒的事，一句话，不超过40字", "dueAt": "提醒时间，ISO 格式，例如 2026-12-04T08:00:00+08:00（按上面的现在时间推算，相对时间要换算成具体时间）"}',
    '如果只是随口提到"记得"而不是要我提醒，isReminder 给 false。'
  ].join('\n');
}

// 解析一句话 → { text, dueAt } 或 null
async function parseReminder(brain, text, now = new Date()) {
  if (!looksLikeReminder(text)) return null;
  const { reply } = await brain.chat([{ role: 'user', content: buildParsePrompt(text, now) }]);
  let r;
  try { r = Brain.extractJSON(reply); } catch (e) { return null; }
  if (!r || r.isReminder !== true) return null;
  const what = String(r.text || '').trim().slice(0, 100);
  if (!what) return null;
  const stamp = String(r.dueAt || '').trim();
  const date = stamp.match(/^(\d{4}-\d{2}-\d{2})(?=[Tt ]|$)/);
  if (date && !validCalendarDay(date[1])) return null;
  const due = new Date(stamp);
  if (isNaN(due.getTime())) return null;
  if (due.getTime() < now.getTime() - 60000) return null; // 过去的时间不建
  return { text: what, dueAt: due.toISOString() };
}

function dueReminders(store, now = new Date()) {
  return (store.reminders.items || []).filter(r => r && !r.done && !r.deliveredAt && new Date(r.dueAt).getTime() <= now.getTime());
}

// 每分钟看一眼有没有到点的
function startReminderLoop(store, deliver, log = console.log) {
  let quietLogged = false; // 勿扰时段只记一次日志，别每分钟刷
  const tick = () => {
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
      if (list.length) log('[提醒] 有 ' + list.length + ' 条到点，开始提醒');
      for (const r of list) {
        if (deliver(r) === false) continue; // 桌面端在提醒卡渲染完成后回执，期间仍可补发。
        r.deliveredAt = now.toISOString();
        store.saveReminders();
      }
    } catch (e) {
      log('[提醒] 检查失败：' + e.message);
    }
  };
  // 不 unref：主进程本来就常驻，unref 只会让定时器在"没有别的句柄"时不触发——
  // 0.9.8 排查"它不主动说话"时就是这个原因（三次启动一次评估记录都没有）
  const timer = setInterval(tick, 60000);
  const kick = setTimeout(tick, 5000);
  log('[提醒] 循环已启动：每分钟检查一次');
  const stop = () => { clearInterval(timer); clearTimeout(kick); };
  stop.checkNow = tick;
  return stop;
}

// 待办列表（给界面用）：没做的在前、按时间排；已做的沉底。纯函数，可测。
function listItems(store, limit = 200) {
  const now = Date.now();
  const items = ((store.reminders && store.reminders.items) || []).map(r => ({
    id: r.id,
    text: r.text,
    dueAt: r.dueAt,
    done: !!r.done,
    deliveredAt: r.deliveredAt || null,
    overdue: !r.done && r.dueAt ? new Date(r.dueAt).getTime() <= now : false
  }));
  items.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return String(a.dueAt || '').localeCompare(String(b.dueAt || ''));
  });
  // 取前 limit 条：排序是"未完成在前、到期升序"，取尾部会丢掉最紧迫的那批
  return items.slice(0, Math.max(1, Number(limit) || 200));
}

module.exports = { looksLikeReminder, buildParsePrompt, parseReminder, dueReminders, listItems, startReminderLoop };
