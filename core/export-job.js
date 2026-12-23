// 导出大归档时，只把结果条数传回主进程，不跨进程复制整个记忆包。
const { stagePack } = require('./pack');
process.parentPort.once('message', ({data}) => {
  try {
    const result = stagePack(data.dir, data.staged,data.options);
    process.parentPort.postMessage({ok:true, ...result});
  } catch (err) {
    process.parentPort.postMessage({ok:false, reason:err.message});
  }
});
