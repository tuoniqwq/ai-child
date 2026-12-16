const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { packForExport, applyPack } = require('../core/pack');
const { listHistoryMonths, readHistoryPage, archivedArtworks } = require('../core/historyview');
const { looksLikeDrawAsk, simpleDrawCancellation, recentArtwork } = require('../core/image');
const { localClockAnswer } = require('../core/util');
function stores(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'child-migrate-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return ['a','b'].map(name=>new MemoryStore(path.join(root,name)));
}
const entry = (content,time) => ({role:'user',content,time,archiveId:content});
test('导入、再次导入均保留同月两端归档和目标独有的近期原话', async t=>{
  const [a,b]=stores(t), date='2025-10-15T10:00:00Z';
  a._archive([entry('源老消息',date)]);b._archive([entry('目标老消息',date)]);
  a.history.messages=[entry('源近期',date)];a.saveHistory();
  b.history.messages=[entry('目标近期',date)];b.saveHistory();
  const pack=packForExport(a);assert.ok(pack.files['归档/2025-10.md']);
  for(let i=0;i<2;i++) {
    const dest=new MemoryStore(b.dir);
    assert.equal(applyPack(dest,pack).ok,true);
    const loaded=new MemoryStore(b.dir);
    const page=await readHistoryPage(loaded,'2025-10');
    assert.deepEqual(page.messages.map(m=>m.content).sort(),['源老消息','目标老消息','源近期','目标近期'].sort());
  }
});
test('归档发布失败可回滚，与旧格式包兼容',t=>{
  const [a,b]=stores(t);
  a._archive([entry('旧','2023-03-02T11:00:00Z')]);a.history.messages=[entry('新','2024-04-02T11:00:00Z')];a.saveHistory();
  b.addMessage('user','原对话');const f=path.join(b.dir,'chat-history.json'), bytes=fs.readFileSync(f);
  const pack=packForExport(a), rename=fs.renameSync;
  fs.renameSync=(from,to)=>{if(from.endsWith('2023-03.md.new'))throw Error('模拟文件占用');return rename(from,to);};
  try{assert.equal(applyPack(b,pack).ok,false);}finally{fs.renameSync=rename;}
  assert.deepEqual(fs.readFileSync(f),bytes);
  assert.ok(!fs.existsSync(path.join(b.dir,'归档','2023-03.md')));
  assert.equal(applyPack(b,{app:'ai-child',version:1,files:{'profile.json':'{"notes":["旧版"]}'}}).ok,true);
});
test('旧 UTC 文件中的次月消息按本地月份显示，旧文件原字节不变', async t=>{
  const [s]=stores(t);const dir=path.join(s.dir,'归档');fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'2026-11.md'), old='- 2026/11/30 23:59:00 他：上月\n- 2026/12/1 00:07:00 我：新月\n';
  fs.writeFileSync(file,old);
  const midnight=new Date(2026,11,1,0,8).toISOString();
  s.history.messages=[entry('近期',midnight)];
  assert.deepEqual(await listHistoryMonths(s),['2026-12','2026-11']);
  assert.deepEqual((await readHistoryPage(s,'2026-12')).messages.map(m=>m.content),['新月','近期']);
  assert.deepEqual((await readHistoryPage(s,'2026-11')).messages.map(m=>m.content),['上月']);
  assert.equal(fs.readFileSync(file,'utf8'),old);
  s._archive(s.history.messages);assert.ok(fs.existsSync(path.join(dir,'2026-12.md')));
});
test('绘图否定、查旧画与口语时钟',async t=>{
  for(const q of ['不要给我画一只猫','先别画一张图','请别再帮我画图','取消画图']) {
    assert.equal(looksLikeDrawAsk(q),false,q);assert.equal(simpleDrawCancellation(q),true,q);
  }
  assert.equal(looksLikeDrawAsk('画一只不戴帽子的猫'),true);
  const [s]=stores(t), now=new Date(2026,11,9,12);
  const bird={role:'assistant',content:'画好了',image:'图片/像素画-鸟.png',drawingSubject:'小鸟',time:new Date(2026,11,8,9).toISOString()};
  s._archive([bird]);
  const works=[...await archivedArtworks(s),{...bird,image:'图片/像素画-花.png',drawingSubject:'花',time:now.toISOString()}];
  assert.equal(recentArtwork('昨天你画的小鸟是什么颜色？',works,now).image,bird.image);
  assert.ok(recentArtwork('昨天你画的小鸟是什么颜色？',[...works,{...bird,image:'图片/画-第二张.png'}],now).reason);
  assert.ok(!recentArtwork('这张是你画的吗？',[...works,{role:'user',image:'图片/看-照片.png'}],now).image);
  for(const q of ['请问现在几点了？','现在的时间是多少？','麻烦你告诉我，现在几点钟？']) assert.match(localClockAnswer(q,now,null),/12:00/);
  assert.equal(localClockAnswer('请问现在几点出发比较好？',now,null),'');
});
