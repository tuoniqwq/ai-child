'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {stagePack}=require('../core/pack');
const {formatRecord}=require('../core/archive-text');
const {localOnlyRequest}=require('../core/fileaccess');
const {chatReminder}=require('../core/reminder-time');
const {backupSchedule}=require('../core/backup');

function fixture(run) {
  const root=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(root,'child-162-'));
  try { run(new MemoryStore(dir)); }
  finally {
    assert.equal(path.dirname(fs.realpathSync(dir)),root);
    assert.equal(fs.realpathSync(dir),dir);
    fs.rmSync(dir,{recursive:true});
  }
}

test('本机处理和禁止外传分别生效，普通本地话题仍能聊天',()=>{
  for(const line of ['请在本地处理','禁止外传','请勿外传','别把这份文档外传','不外传','请在本机分析附件','不要把这张照片传出去'])
    assert.equal(localOnlyRequest(line),true,line);
  for(const line of ['介绍一下本地特色','讲讲武林外传','我在本地处理过这个文件']) assert.equal(localOnlyRequest(line),false,line);
});

test('取消信件同时排除成长中的未拆信和回信，原件不变',()=>fixture(s=>{
  s.emotion.life={letter:{text:'未来的纸鹤'},letters:[{text:'昨天的纸鹤',reply:'折好了'}],mood:{text:'安静'}};
  s.saveEmotion();
  for(const letters of [false,true]) {
    const out=path.join(s.dir,String(letters));
    stagePack(s.dir,out,{letters});
    const life=JSON.parse(JSON.parse(fs.readFileSync(out)).files['emotion.json']).life;
    assert.deepEqual(life,letters?s.emotion.life:{mood:{text:'安静'}});
  }
}));

test('本机归档超过50MB时按实际导出内容限额，跨块仍保留公开记录和换行',()=>fixture(s=>{
  const folder=path.join(s.dir,'归档'),file=path.join(folder,'2026-12.md');
  fs.mkdirSync(folder,{recursive:true});
  const record=(content,localOnly)=>formatRecord({role:'user',content,localOnly,time:'2026-12-27T11:00:00Z'},new Map()).text;
  const shared=record('月亮🌙',false).replace(/\n/g,'\r\n');
  const privateRow=record('纸鹤'.repeat(11000)+'\n第二行',true);
  fs.writeFileSync(file,shared);
  for(let i=0;i<800;i++) fs.appendFileSync(file,privateRow);
  fs.appendFileSync(file,shared);
  const out=path.join(s.dir,'out');
  assert.throws(()=>stagePack(s.dir,out,{codes:true}),/50/);
  stagePack(s.dir,out,{codes:false});
  assert.equal(JSON.parse(fs.readFileSync(out)).files['归档/2026-12.md'],shared+shared);
}));

test('先淘汰已结束承诺，全部履行中时不覆盖旧约定',()=>fixture(s=>{
  const make=i=>({text:'约定'+i,dueAt:'2032-10-02T09:00:00+08:00'});
  s.addPromises(Array.from({length:100},(_,i)=>make(i)));
  s.promises.items[1].done=true;
  s.promises.items[3].cancelledAt='2026-12-28';
  s.promises.items[5].expiredAt='2026-12-28';
  s.addPromises([make(100),make(101),make(102)]);
  assert.equal(s.promises.items.length,100);
  assert.equal(s.promises.items[0].text,'约定0');
  assert.throws(()=>s.addPromises([make(103)]),/上限/);
  assert.equal(s.addPromises([make(104)],new Date(),{fixPast:true}),false);
  assert.deepEqual(new MemoryStore(s.dir).promises.items,s.promises.items);
}));

test('同一件事的连续时间共享下午或晚上，明确的24小时写法和不同事项不变',()=>{
  const hours=q=>chatReminder('提醒我明天'+q,null,new Date(2026,11,28,16)).items.map(r=>new Date(r.dueAt).getHours());
  assert.deepEqual(hours('下午3:00和4:00喝水'),[15,16]);
  assert.deepEqual(hours('晚上八点和9:30喝水'),[20,21]);
  assert.deepEqual(hours('下午三点和04:00喝水'),[15,4]);
  assert.deepEqual(hours('下午三点和19:00喝水'),[15,19]);
  assert.deepEqual(hours('下午三点出发，8:00吃早饭'),[15,8]);
});

test('备份失败只提示一次，5和15分钟后重试，恢复后回归正常周期',async()=>{
  const s={settings:{backup:{enabled:true,everyHours:6}}};
  let calls=0,ok=false;
  const notes=[];
  const tick=backupSchedule(s,async()=>{calls++;return {ok,reason:'模拟故障'}},msg=>notes.push(msg),()=>{});
  const at=m=>tick(m*60000);
  await Promise.all([at(0),at(0)]);
  await at(4);assert.equal(calls,1);
  await at(5);await at(19);assert.equal(calls,2);
  await at(20);await at(35);assert.equal(calls,3);
  assert.equal(notes.length,1);
  ok=true;
  await at(380);await at(381);assert.equal(calls,4);
  ok=false;
  await at(740);assert.equal(notes.length,2);
  s.settings.backup.enabled=false;
  await at(745);assert.equal(calls,5);
});
