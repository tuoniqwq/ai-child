'use strict';
// 独立进程里构造 24 个月的虚构聊天。耗时和堆增量仅供同一环境对照，不作为通过门槛。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {MemoryStore}=require('../core/memory');
const {recallArchive,listHistoryMonths,releaseHistoryCache}=require('../core/historyview');

async function measure(dir) {
  const s=new MemoryStore(dir);
  for(let month=0;month<24;month++){
    const time=new Date(2023,month,6,12).toISOString();
    s._archive(Array.from({length:1000},(_,i)=>({
      role:'user',time,archiveId:'row-'+month+'-'+i,
      content:(month===23 && i>995?'翠鸟':month===0 && i===0?'蒲公英':'一只路过窗台的小猫')+month+'月第'+i+'页'
    })));
  }
  s.archiveMarkers?.clear();
  const original=fs.promises.open;
  let opens=0;
  const heap=async()=>{await new Promise(setImmediate);global.gc();return process.memoryUsage().heapUsed;};
  async function check(label,read,expected,repeat=1){
    const times=[];
    opens=0;
    for(let i=0;i<repeat;i++){
      const start=performance.now(),value=await read();
      times.push(performance.now()-start);
      assert.equal(value.length,expected);
      if(expected===1) assert.match(value[0],/蒲公英/);
      if(expected===4) assert.ok(value.every(t=>t.includes('翠鸟')));
    }
    times.sort((a,b)=>a-b);
    console.log(label,'命中',expected,'打开文件总次数',opens,'耗时中位数 ms',times[repeat>>1].toFixed(2));
  }
  const months=()=>listHistoryMonths(s);
  const find=q=>()=>recallArchive(s,q,new Set());
  try {
    fs.promises.open=function(...args){opens++;return original.apply(this,args);};
    s.settings.lowMemory=true;
    const base=await heap();
    const delta=async()=>(((await heap())-base)/1048576).toFixed(2);
    await check('省内存模式首次列出月份',months,24);
    console.log('列出月份后净堆增长 MiB',await delta());
    await check('省内存模式查最早月份',find('蒲公英'),1);
    console.log('查旧话后净堆增长 MiB',await delta());
    releaseHistoryCache(s);
    s.settings.lowMemory=false;
    await check('最近月份已有四条',find('翠鸟'),4);
    assert.equal(opens,1);
    await check('最早月份独有',find('蒲公英'),1);
    const miss=find('宇宙飞船星球银河航天探险热气球');
    await check('查无结果',miss,0);
    await check('重复查无结果',miss,0,31);
    await check('重复查最早月份',find('蒲公英'),1,31);
    releaseHistoryCache(s);
    await check('释放索引后列出月份',months,24);
    assert.equal(opens,0);
  } finally { fs.promises.open=original; }
}

async function main(){
  if(!global.gc) throw Error('请运行 node --expose-gc tools/check-history.cjs');
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-history-bench-'));
  try { await measure(dir); }
  finally {
    if(path.dirname(dir)!==root || !path.basename(dir).startsWith('child-history-bench-') ||
       fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir)!==dir ||
       fs.readdirSync(dir,{recursive:true,withFileTypes:true}).some(e=>e.isSymbolicLink()))
      throw Error('测试目录已变化，保留现场 '+dir);
    fs.rmSync(dir,{recursive:true,maxRetries:3});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
