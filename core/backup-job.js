// 独立的 Electron 工具进程，只接收备份所需的目录和配置。
const { runBackup } = require('./backup');
process.parentPort.once('message', ({ data }) => {
  const { dir, backup, date, rootSnapshot } = data;
  const notes = [];
  const result = runBackup({ dir, settings: { backup } }, date, msg => notes.push(msg),
    { overwrite: true, rootSnapshot });
  process.parentPort.postMessage({ result, notes });
});
