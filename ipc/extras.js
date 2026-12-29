// ipc/extras.js - 待办 / 用量 / 时间轴 / 教它一件事 / 记忆包 / 引导
// 从 main.js 拆出来的第一片：通道名与参数一个不改，只把"主进程才知道的东西"从 ctx 注入
const { commitPack } = require('../core/pack');
const { runImportJob } = require('../core/import-review');
const { archiveName } = require('../core/archive-text');
const { writeExport } = require('../core/export-target');

function register(ctx) {
  const {
    // 运行环境
    ipcMain, store, app, dialog,
    // 窗口与文件对话框
    getWin, showSave, showOpen, askBox,
    // 纯函数（从 core 里来，测试可直接调，不必经主进程）
    listReminderItems, localDateKey, buildTimeline, dayLabel,
    exportInBackground, importJob = data => runImportJob(data,ctx), withImportGate = commit => commit()
  } = ctx;

  ipcMain.handle('todos-list', () => ({ ok: true, items: listReminderItems(store) }));
  ipcMain.handle('todo-done', (_e, id, dueAt) => {
    store.markReminderDone(String(id || ''), dueAt);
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

  ipcMain.handle('export-pack', async (_event,selection) => {
    const options={letters:selection?.letters===true,book:selection?.book===true,codes:selection?.codes===true};
    const selected=[options.letters && '全部信件（包括未拆信）',options.book && '读物和笔记',options.codes && '暗号和本机对话'].filter(Boolean);
    if(selected.length) {
      const choice=await askBox({type:'warning',buttons:['取消','确认导出'],defaultId:0,cancelId:0,
        message:'记忆包未加密，确认包含这些私人内容？',detail:selected.join('、')+'。请只保存到可信位置。'});
      if(choice.response!==1) return {ok:false,canceled:true};
    }
    const r = await showSave({
      title: '导出记忆包（可带到另一台电脑）',
      defaultPath: '记忆包-' + localDateKey(new Date()) + '.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    return writeExport(store,r.filePath,file=>exportInBackground(file,options));
  });

  ipcMain.handle('import-pack', async () => {
    const pick = await showOpen({ title: '选择记忆包', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { ok: false, canceled: true };
    const file = pick.filePaths[0];
    const v = await importJob({file});
    if (!v.ok) return v;
    const sus = v.warnings;
    if (sus.length) {
      const ask2 = {
        type: 'warning',
        buttons: ['仍然导入', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '这个包里有些话像"指令"',
        message: '里面有 ' + sus.length + ' 处像是在让它忽略设定或按别人说的做',
        detail: '前几条：\n' + sus.slice(0, 3).map(x => '· ' + x).join('\n') + '\n\n这些文字可能影响回复和主动选题。开启联网时还可能影响搜索内容。请只导入来源可信的记忆包。'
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
    if (v.files.includes('diary.json')) {
      ask.detail += '\n日记文本会按日期重新生成，同名文件的原件可从导入前备份找回。';
    }
    if (v.proactive) {
      ask.checkboxLabel = '恢复包里已开启的便签主动话题';
      ask.checkboxChecked = true;
    }
    const ans = await askBox(ask);
    if (ans.response !== 0) return { ok: false, canceled: true };
    const disableTopics = !!ask.checkboxLabel && ans.checkboxChecked === false;
    return withImportGate(async () => {
      if (store.locked) return { ok: false, reason: '正在重启以加载记忆' };
      // 聊天和待写任务已经结束。在后台做快照和合并期间，禁止旧内存继续落盘。
      store.locked = true;
      let applied;
      try {
        const prepared = await importJob({
          file, digest:v.digest, disableTopics,
          store:{dir:store.dir,settings:{backup:store.settings?.backup},usage:{extras:store.usage?.extras}}
        });
        applied = prepared.work ? commitPack(store,prepared) : prepared;
      } finally {
        // 出错后只有回滚未完成时继续保持只读，留给重启恢复。
        if (!applied?.ok && !applied?.partial) store.locked = false;
      }
      if (!applied.ok) return applied;
      if (applied.diaryCopies) await askBox({type:'info',title:'已保留手写日记',
        message:'已在「日记」文件夹另存 '+applied.diaryCopies+' 份手写原件，文件名含「手动编辑」。',
        buttons:['知道了，重新启动']}).catch(err=>console.log('[导入] 无法显示手写日记提示：'+err.message));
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

module.exports = { register };
