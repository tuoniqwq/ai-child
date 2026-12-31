// 按发送顺序处理聊天。导入先挡住新消息，再等已有回复、提醒和写盘完成。

function createChatQueue(store, pendingIO) {
  const pendingReminders = new Set();
  let activeChatTurn = Promise.resolve();
  let queued = 0;
  let importing = false;

  function enqueue(run) {
    if (importing) throw new Error('正在导入记忆，暂时不能发送新消息');
    // 按下发送就算在聊天，查文件、判断意图时 lastInteraction 尚未更新。
    queued++;
    const turn = activeChatTurn.then(() => {
      if (store.locked) throw new Error('记忆正在切换，请重新打开程序');
      return run();
    }).finally(()=>{queued--;});
    activeChatTurn = turn.catch(() => {});
    return turn;
  }

  function trackReminder(task) {
    pendingReminders.add(task);
    const done = () => pendingReminders.delete(task);
    task.then(done, done);
  }

  async function withImportGate(commit) {
    if (importing || store.locked) return {ok:false,reason:'已有记忆正在导入'};
    importing = true;
    try {
      await activeChatTurn;
      if (pendingReminders.size) {
        let timer;
        try {
          const ready = await Promise.race([
            Promise.all([...pendingReminders]).then(() => true),
            new Promise(resolve => { timer = setTimeout(() => resolve(false),15000); })
          ]);
          if (!ready) return {ok:false,reason:'提醒尚未保存，已暂缓导入，请稍后重试'};
        } finally { clearTimeout(timer); }
      }
      for (;;) {
        const pending = [store.chatWrites, ...pendingIO()].filter(Boolean);
        if (!pending.length) break;
        await Promise.all(pending);
      }
      return await commit();
    } finally { importing = false; }
  }

  return { enqueue, trackReminder, withImportGate, get importing() { return importing; }, get busy() { return queued>0; } };
}

module.exports = { createChatQueue };
