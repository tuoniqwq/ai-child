// timeline.js - 成长时间轴：把年表、日记、情绪事件拼成一条倒序的线（纯函数，可测试）
// 只读现有数据，不新增任何文件；日记的"那天我不在"占位不参与

const MOMENT_LABELS = {
  naming: '有了名字',
  reflect: '想了想自己的事',
  proactive: '主动说了句话',
  pat: '被摸了摸头',
  drift: '有点失落',
  sulk: '有点别扭',
  web: '自己上网查了',
  teach: '被教了一件事',
  draw: '画了一张画'
};

function buildTimeline(store, limit = 80) {
  const items = [];

  for (const e of (store.memory && store.memory.events) || []) {
    if (!e || !e.date || !e.text) continue;
    // 年表只精确到某一天，故意用当天中午当代表时刻（同一时区内不会排错位置）
    items.push({ time: String(e.date) + 'T12:00:00', kind: 'event', text: String(e.text).slice(0, 80) });
  }

  for (const d of (store.diary && store.diary.entries) || []) {
    if (!d || !d.date || d.placeholder) continue; // 占位不算"发生过的事"
    items.push({
      time: String(d.time || d.date + 'T21:00:00'),
      kind: 'diary',
      date: String(d.date),
      text: `《${d.title || '无题'}》${String(d.content || '').slice(0, 40)}`
    });
  }

  for (const t of (store.emotion && store.emotion.timeline) || []) {
    if (!t || !t.time || !t.type) continue;
    const label = MOMENT_LABELS[t.type] || String(t.type);
    items.push({ time: String(t.time), kind: 'moment', text: label + (t.note ? '：' + String(t.note).slice(0, 60) : '') });
  }

  // 按真实时刻排，不能按字符串排：年表补的是本地 T12:00:00，小心情是带 Z 的 UTC，
  // 直接比字符串会把"晚上 18:00 的事"排到"下午 12:00 的事"后面。
  const n = Math.max(1, Math.min(500, Number(limit) || 80));
  return items.map(item => ({ item, time: Date.parse(item.time) || 0 }))
    .sort((a, b) => b.time - a.time).slice(0, n).map(row => row.item);
}

// 界面上的日期：2026-12-05 → 12 月 5 日；ISO 时间就取到天
function dayLabel(time) {
  const s = String(time || '');
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const date = new Date(s);
    if (Number.isFinite(date.getTime())) return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日';
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s.slice(0, 10);
  return `${Number(m[2])} 月 ${Number(m[3])} 日`;
}

module.exports = { buildTimeline, dayLabel, MOMENT_LABELS };
