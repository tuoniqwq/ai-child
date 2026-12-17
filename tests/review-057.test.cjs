const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {writeExport} = require('../core/export-target');
const {readHistoryPage, releaseHistoryCache} = require('../core/historyview');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'child-057-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'data'), mirror=path.join(root,'mirror');
  fs.mkdirSync(dir);
  const store={dir,settings:{backup:{extraDir:mirror}},history:{messages:[]}};
  return {root,dir,mirror,store};
}

test('导出拦截数据、目录别名及备份快照，允许普通目录中同名文件',async t=>{
  const {root,dir,mirror,store}=fixture(t);
  const alias=path.join(root,'alias'),normal=path.join(root,'data-personal');
  fs.symlinkSync(dir,alias,'junction');
  let calls=0;
  const save=async name=>{calls++;fs.writeFileSync(name,'新内容');return {ok:true,count:1};};
  for(const folder of [dir,alias,path.join(dir,'归档'),path.join(dir,'备份','当天'),
    path.join(mirror,'2026-12-18','归档'),path.join(mirror,'导入前','旧快照')]){
    fs.mkdirSync(folder,{recursive:true});
    const file=path.join(folder,'chat-history.json');
    fs.writeFileSync(file,'原件');
    const r=await writeExport(store,file,save);
    assert.equal(r.ok,false);
    assert.match(r.reason,/数据文件夹|程序备份/);
    assert.equal(fs.readFileSync(file,'utf8'),'原件');
    assert.deepEqual(fs.readdirSync(folder).filter(n=>n.startsWith('.ai-child-export-')),[]);
  }
  assert.equal(calls,0);
  fs.mkdirSync(normal);
  const file=path.join(normal,'chat-history.json');
  fs.writeFileSync(file,'旧内容');
  assert.deepEqual(await writeExport(store,file,save),{ok:true,count:1,path:file});
  assert.equal(fs.readFileSync(file,'utf8'),'新内容');
});

test('导出进行中保存目录被重新指定时，数据和原有导出都不改变',async t=>{
  const {root,dir,store}=fixture(t);
  const alias=path.join(root,'current'), normal=path.join(root,'normal');
  fs.mkdirSync(normal);
  fs.symlinkSync(normal,alias,'junction');
  for(const folder of [dir,normal]) fs.writeFileSync(path.join(folder,'记录.md'),'原文');
  const result=await writeExport(store,path.join(alias,'记录.md'),async tmp=>{
    fs.writeFileSync(tmp,'导出内容');
    fs.unlinkSync(alias);
    fs.symlinkSync(dir,alias,'junction');
    return {ok:true};
  });
  assert.equal(result.ok,false);
  for(const folder of [dir,normal]) {
    assert.deepEqual(fs.readdirSync(folder),['记录.md']);
    assert.equal(fs.readFileSync(path.join(folder,'记录.md'),'utf8'),'原文');
  }
});

test('省内存模式只保留当前翻页记录，切换模式后清缓存可接着翻',async t=>{
  const {store}=fixture(t);
  store.history.messages=Array.from({length:18},(_,i)=>({role:'user',content:String(i),time:'2026-11-15T12:00:00Z'}));
  const page=(cursor=null)=>readHistoryPage(store,'2026-11',cursor,4);
  const a=await page(), b=await page();
  const c=await page(a.nextCursor);
  store.settings.lowMemory=true;
  releaseHistoryCache(store);
  await assert.rejects(page(b.nextCursor),/历史列表已刷新/);
  assert.deepEqual((await page(c.nextCursor)).messages.map(m=>m.content),['6','7','8','9']);
  const fresh=await page();
  await assert.rejects(page(a.nextCursor),/历史列表已刷新/);
  releaseHistoryCache(store);
  assert.equal((await page(fresh.nextCursor)).messages.length,4);
});

test('快速切换月份，较慢的旧请求不能挤掉当前月份的游标',async t=>{
  const {store}=fixture(t);
  store.settings.lowMemory=true;
  store.history.messages=['07','08'].flatMap(month=>[1,2,3].map(n=>({
    role:'assistant',content:month+'-'+n,time:'2026-'+month+'-12T12:00:00Z'
  })));
  let unblock;
  const real=fs.promises.realpath;
  const hold=t.mock.method(fs.promises,'realpath',async (...args)=>{
    await new Promise(resolve=>{unblock=resolve;});
    return real(...args);
  },{times:1});
  const slow=readHistoryPage(store,'2026-07',null,1);
  const fast=await readHistoryPage(store,'2026-08',null,1);
  unblock();await slow;hold.mock.restore();
  releaseHistoryCache(store);
  const next=await readHistoryPage(store,'2026-08',fast.nextCursor,1);
  assert.equal(next.messages[0].content,'08-2');
});
