'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {preview}=require('../core/skill-library');

async function readPreview(filename) {
  if(path.extname(filename).toLowerCase()!=='.md') throw Error('请选择一个 Markdown 文件');
  const max=64*1024;
  const info=await fs.lstat(filename);
  if(!info.isFile() || info.size>max) throw Error('请选择不超过 64 KB 的普通 .md 文件');
  const handle=await fs.open(filename,'r');
  try {
    const bytes=Buffer.alloc(max+1);
    let bytesRead=0;
    while(bytesRead<bytes.length) {
      const part=await handle.read(bytes,bytesRead,bytes.length-bytesRead,bytesRead);
      if(!part.bytesRead) break;
      bytesRead+=part.bytesRead;
    }
    if(bytesRead>max) throw Error('技能文件过大，请先精简');
    if(bytesRead!==info.size) throw Error('读取期间文件大小已变化，请重新选择');
    return preview(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead)));
  } finally { await handle.close(); }
}

module.exports=function register({handleIPC,store,showOpen,askBox}) {
  let busy=false;
  handleIPC('workshop-skills',async (_event,action,value)=>{
    const book=store.skills;
    if(action==='list') return book.view();
    if(busy || store.locked) throw Error('请先完成上一次操作');
    busy=true;
    try {
      if(action==='import') {
        const r=await showOpen({title:'预览技能说明',properties:['openFile'],filters:[{name:'技能说明',extensions:['md']}]});
        return r.canceled || !r.filePaths?.[0]?null:await readPreview(r.filePaths[0]);
      }
      const row=action==='save'?book.check(value):book.rows().find(s=>s.id===value);
      if(!row) throw Error('这项技能已变更，请刷新');
      // 确认期间仍可结束一轮聊天。旧确认不能清掉刚完成的连载，或启用不同版本。
      const id=action==='save'?row.id:value;
      const previous=id && book.data.custom.find(s=>s.id===id);
      const remove=action==='delete' || action==='forget';
      if(remove || action==='save' || (action==='on' && !row.fixed)) {
        const detail=remove?'此操作无法撤销，原聊天记录会保留。':
          '触发词：'+row.keys.join('、')+'\n做法：'+row.guide+
          '\n匹配后做法会发给已配置的聊天服务（含备用服务商）。请勿包含隐私或密钥。'+
          (row.serial?'\n在 20–23 点允许主动邀请一次。连载回复的开头和结尾会保存在技能本，下次续讲时发给聊天服务。':'');
        const result=await askBox({type:'question',buttons:['取消',remove?'确认清除':'确认启用'],defaultId:0,cancelId:0,
          message:(action==='forget'?'清除连载前情':remove?'删除技能':'启用技能')+'「'+row.name+'」？',detail});
        if(result.response!==1) return null;
        if(store.skills!==book || store.locked || (previous &&
            !isDeepStrictEqual(previous,book.data.custom.find(s=>s.id===id))))
          throw Error('技能或连载前情已变化，请刷新后重新确认');
      }
      if(action==='save') book.save(value);
      else book.update(action,value);
      return book.view();
    } finally { busy=false; }
  });
};
module.exports.readPreview=readPreview;
