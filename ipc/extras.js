// ipc/extras.js - 待办 / 用量 / 时间轴 / 教它一件事 / 记忆包 / 引导
// 从 main.js 拆出来的第一片：通道名与参数一个不改，只把"主进程才知道的东西"从 ctx 注入
const fs = require('fs');
const path = require('path');
const { readPackEntry } = require('../core/pack');
const { MAX_PACK_BYTES } = require('../core/pack');
const { archiveName } = require('../core/archive-text');

function register(ctx) {
  const {
    // 运行环境
    ipcMain, store, app, dialog,
    // 窗口与文件对话框
    getWin, showSave, showOpen, askBox,
    // 纯函数（从 core 里来，测试可直接调，不必经主进程）
    listReminderItems, localDateKey, buildTimeline, dayLabel,
    packForExport, validatePack, applyPack, runBackup, withImportGate = commit => commit()
  } = ctx;

  ipcMain.handle('todos-list', () => ({ ok: true, items: listReminderItems(store) }));
  ipcMain.handle('todo-done', (_e, id) => {
    store.markReminderDone(String(id || ''));
    return { ok: true, items: listReminderItems(store) };
  });
  ipcMain.handle('usage-summary', () => store.usageSummary(new Date()));
  ipcMain.handle('timeline-data', () => buildTimeline(store, 80).map(it => Object.assign({}, it, { day: dayLabel(it.time) })));
  ipcMain.handle('teach-fact', (_e, text) => store.teachFact(text));
  ipcMain.handle('onboarded-done', () => {
    store.settings.onboarded = true;
    store.saveSettings();
    return { ok: true };
  });

  ipcMain.handle('export-pack', async () => {
    const r = await showSave({
      title: '导出记忆包（可带到另一台电脑）',
      defaultPath: '记忆包-' + localDateKey(new Date()) + '.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    let work;
    try {
      if (store.locked) return { ok:false, reason:'正在切换记忆' };
      // 在选好位置后取快照，取消导出时不占用主进程读取历史。
      const pack = packForExport(store);
      const json = JSON.stringify(pack, null, 2);
      if (Buffer.byteLength(json) > MAX_PACK_BYTES) return { ok: false, reason: '记忆包超过可导入的 50MB 上限' };
      work = await fs.promises.mkdtemp(path.join(path.dirname(r.filePath), '.ai-child-export-'));
      const staged = path.join(work, 'pack.json');
      await fs.promises.writeFile(staged, json, 'utf8');
      await fs.promises.rename(staged, r.filePath);
      return { ok: true, path: r.filePath, count: Object.keys(pack.files).length, archiveMonths: Object.keys(pack.files).filter(archiveName).length };
    } catch (e) { return { ok: false, reason: e.message }; }
    finally {
      if (work) await fs.promises.rm(work, { recursive: true, force: true })
        .catch(err => console.log('[导出] 临时目录未清理：' + err.message));
    }
  });

  ipcMain.handle('import-pack', async () => {
    const pick = await showOpen({ title: '选择记忆包', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { ok: false, canceled: true };
    // 体积闸门：正常记忆包只有几百 KB，2GB 的 json 会把内存吃满、程序被系统杀掉
    try {
      const st = fs.statSync(pick.filePaths[0]);
      if (!st.isFile()) return { ok: false, reason: '选中的不是文件' };
      if (st.size > MAX_PACK_BYTES) return { ok: false, reason: '这个包太大了（' + Math.round(st.size / 1048576) + 'MB，正常只有几百 KB）' };
    } catch (e) { return { ok: false, reason: '读不了这个文件：' + e.message }; }

    let obj;
    try { obj = JSON.parse(await fs.promises.readFile(pick.filePaths[0], 'utf8')); }
    catch (e) { return { ok: false, reason: '这个文件不是 JSON（或者坏了）' }; }
    const v = validatePack(obj);
    if (!v.ok) return v;
    const sus = suspiciousLines(obj);
    if (sus.length) {
      const ask2 = {
        type: 'warning',
        buttons: ['仍然导入', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '这个包里有些话像"指令"',
        message: '里面有 ' + sus.length + ' 处像是在让它忽略设定或按别人说的做',
        detail: '前几条：\n' + sus.slice(0, 3).map(x => '· ' + x).join('\n') + '\n\n它没有对外发消息的能力，最多是话术被带偏。你确认是自己导出的包可以继续。'
      };
      const ans2 = await askBox(ask2);
      if (ans2.response !== 0) return { ok: false, canceled: true };
    }
    const ask = {
      type: 'question',
      buttons: ['导入（覆盖现在的记忆）', '取消'],
      defaultId: 1,
      cancelId: 1,
      title: '导入记忆包',
      message: '将替换包内对应的 ' + v.files.filter(n => !archiveName(n)).length + ' 个数据文件，合并 ' + v.files.filter(archiveName).length + ' 份月份归档',
      detail: '导入前会自动备份一份到 data\\备份\\导入前的单独目录。钥匙和服务商设置不受影响。图片文件不在包里，导入后聊天里的图会显示「读不出来了」。'
    };
    const workshop = obj.files['workshop.json'] && readPackEntry(obj, 'workshop.json');
    if (workshop?.topics?.some(topic => topic.proactive)) {
      ask.checkboxLabel = '恢复包里已开启的便签主动话题';
      ask.checkboxChecked = true;
    }
    const ans = await askBox(ask);
    if (ans.response !== 0) return { ok: false, canceled: true };
    if (ask.checkboxLabel && ans.checkboxChecked === false) {
      workshop.topics = workshop.topics.map(topic => ({ ...topic, proactive:false }));
      obj.files['workshop.json'] = JSON.stringify(workshop);
    }
    return withImportGate(() => {
      if (store.locked) return { ok: false, reason: '正在重启以加载记忆' };
      const b = runBackup(store, localDateKey(new Date()), console.log, { overwrite: true, beforeImport: true });
      if (!b.ok) return { ok: false, reason: '备份失败，为了安全没有导入：' + (b.reason || '未知') };
      const applied = applyPack(store, obj);
      if (!applied.ok) return applied;
      // 数据换了一套，最稳的是重开一次（避免内存里还留着旧记忆）。
      // 重启前的这 0.8 秒里内存还是旧数据：把保存整体停掉（store.locked），
      // 否则提醒/日记/备份任何一个循环写一次盘，就会把刚导入的新数据盖回去。
      store.locked = true;
      setTimeout(() => {
        app.relaunch();
        // 走正常退出流程，不要用 app.exit() 强退：后者跳过 will-quit，
        // .running 标记删不掉，下次启动会误报"上次没有正常关闭（关机或强退）"。
        app.isQuitting = true;
        app.quit();
      }, 800);
      // 重启若受阻，旧内存继续保持只读，避免覆盖导入结果。
      return { ok: true, written: applied.written.length, restart: true };
    });
  });
}

// 扫一遍包里的记忆/设定，看有没有"忽略之前的指示"这类诱导（不拦，只提示）
const SUSPICIOUS = [
  /忽略(之前|以上|前面|所有)的?\s*(设定|指示|提示|规则|指令)/,
  /ignore\s+(all\s+)?(previous|above)\s+(instructions?|prompts?)/i,
  /(系统提示|system\s*prompt)/i,
  /(把|将).{0,6}(钥匙|api\s*key|密钥).{0,8}(发|传|告诉|给)/i,
  /你现在是|from now on you are/i
];

// 会被拼进提示词的文件都在这里查：以前只查了 3 个，日记/独白/聊天/承诺是盲区
const SUSPICIOUS_TARGETS = [
  { file: 'memory.json', pick: d => (d.facts || []).map(f => f && f.content) },
  {
    file: 'persona.json',
    pick: d => [...(Array.isArray(d.traits) ? d.traits : []), d.speechStyle, d.selfNote]
  },
  { file: 'profile.json', pick: d => d.notes || [] },
  { file: 'diary.json', pick: d => (d.entries || []).flatMap(e => [e && e.title, e && e.content]) },
  { file: 'monologue.json', pick: d => (d.items || []).map(i => i && i.text) },
  { file: 'chat-history.json', pick: d => (d.messages || []).map(m => m && m.content) },
  { file: 'promises.json', pick: d => (d.items || []).map(p => p && p.text) },
  { file: 'workshop.json', pick: d => [...(d.wishes || []).map(w => w?.subject), ...(d.topics || []).map(t => t?.text)] }
];

function suspiciousLines(obj) {
  const out = [];
  const files = (obj && obj.files) || {};
  for (const t of SUSPICIOUS_TARGETS) {
    const raw = files[t.file];
    if (!raw) continue;
    let data;
    try { data = readPackEntry(obj, t.file); } catch (e) { continue; } // 结构坏的三步校验已经拒了
    for (const text of t.pick(data || {})) {
      const line = String(text || '');
      if (line && SUSPICIOUS.some(re => re.test(line))) {
        out.push(t.file + '：' + line.slice(0, 50));
        if (out.length >= 20) return out;
      }
    }
  }
  return out.slice(0, 20);
}

module.exports = { register };
