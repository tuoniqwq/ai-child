const { runImportJob } = require('./import-review');

process.parentPort.once('message', ({data}) => {
  try { process.parentPort.postMessage(runImportJob(data)); }
  catch (err) { process.parentPort.postMessage({ok:false,reason:'导入准备失败：' + err.message}); }
});
