const fs = require('fs');
const path = require('path');
const { isInside } = require('./fileaccess');

async function exportTarget(store, file) {
  const dir = path.dirname(file);
  const real = await fs.promises.realpath(dir);
  const data = await fs.promises.realpath(store.dir);
  if (isInside(dir,store.dir) || isInside(real,data)) {
    throw new Error('这里存放着程序数据，请换到数据文件夹以外的位置导出。');
  }
  // 第二份备份可能放在用户日常使用的目录，只保护实际的备份子目录。
  const mirror = store.settings?.backup?.extraDir;
  if (typeof mirror === 'string' && mirror.trim()) {
    const root = await fs.promises.realpath(mirror.trim()).catch(() => path.resolve(mirror.trim()));
    if (isInside(real,root) && /^(?:\d{4}-\d{2}-\d{2}|导入前)$/.test(path.relative(root,real).split(path.sep)[0])) {
      throw new Error('这里存放着程序备份，请换一个位置导出。');
    }
  }
  const target = path.join(real,path.basename(file));
  const existing = await fs.promises.lstat(target).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (existing && !existing.isFile()) throw new Error('请选择普通文件作为导出目标。');
  return target;
}

// 三种导出都先校验，写到同目录的临时文件，完成后再检查一次才替换目标。
async function writeExport(store, file, stage) {
  let work;
  try {
    if (store.locked) throw new Error('正在切换记忆');
    const target = await exportTarget(store,file);
    work = await fs.promises.mkdtemp(path.join(path.dirname(target), '.ai-child-export-'));
    const staged = path.join(work,'export' + path.extname(target));
    const result = await stage(staged);
    if (!result.ok) return result;
    if (await exportTarget(store,file) !== target) throw new Error('导出位置已改变，请重新选择。');
    if (store.locked) throw new Error('正在切换记忆');
    await fs.promises.rename(staged,target);
    return {...result,path:file};
  } catch (err) { return {ok:false,reason:err.message}; }
  finally {
    if (work) await fs.promises.rm(work,{recursive:true,force:true})
      .catch(err => console.log('[导出] 临时目录未清理：' + err.message));
  }
}

module.exports = { writeExport };
