const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {replayRequest,replayArtwork}=require('../core/artwork-replay');
const {localOnlyRequest}=require('../core/fileaccess');
const {formatRecord}=require('../core/archive-text');
const {recentArtwork}=require('../core/image');
const now=new Date(2026,9,12,16,30);
const bird={role:'assistant',image:'图片/像素画-鸟.png',drawingSubject:'小鸟',content:'小鸟',time:new Date(+now-86400000).toISOString()};
const flower={role:'assistant',image:'图片/画-花.png',drawingSubject:'花朵',content:'花',time:now.toISOString()};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
function fixture(t) {
  const root=os.tmpdir(),dir=fs.mkdtempSync(path.join(root,'child-replay-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-replay-') && !fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir,{recursive:true,force:true});
  });
  fs.mkdirSync(path.join(dir,'图片'));fs.mkdirSync(path.join(dir,'归档'));
  for(const item of [bird,flower]) fs.writeFileSync(path.join(dir,item.image),png);
  const store={dir,history:{messages:[]}};
  const ask=text=>replayArtwork(store,replayRequest(text),null,now);
  return {store,ask};
}

test('画作重发能理解口语和粘贴的消息时间，保留拒发和附件保护',()=>{
  for(const q of ['孩子，我这边看不到你的画，能不能发出来','我这边看不到你的画呢,你看看能不能发出来 10/12 11:30',
    '重发最近一幅画','请重发一下那张图','麻烦再发一次那张图','孩子，我想看看最近那幅画','我想看看你之前那幅画','把你的画发给我看看','重发上一张图','你画的能不能发出来','你能不能把画发出来？'])
    assert.deepEqual(replayRequest(q),{topic:'',day:'',ref:''},q);
  assert.equal(replayRequest('把小鸟那幅画发给我').topic,'小鸟');
  for(const q of ['不要把你的画发出来','你的画不能发出来','别重发那幅画','把你的画发给他','能不能把附件发给模型',
    '画一只小鸟给我看看','你画的那张图是什么颜色','重画你的画给我看看','提醒我把你的画发给我','把画发到群里','我想看看你画的画为什么发不出来'])
    assert.equal(replayRequest(q),null,q);
  for(const q of ['不能发出来','能不能把附件发给模型','附件能不能发出来','别上传']) assert.equal(localOnlyRequest(q),true);
});

test('重发从归档取回真实原画并保留日期，无作品时不猜，不把重发当新作',async t=>{
  const {store,ask}=fixture(t);
  fs.writeFileSync(path.join(store.dir,'归档','2026-10.md'),formatRecord(bird,new Map()).text);
  const archived=await ask('重发最近一幅画');
  assert.equal(archived.image,bird.image);assert.match(archived.reply,/2026-10-11/);
  assert.match(archived.dataUrl,/^data:image\/png;base64,/);
  store.history.messages=[flower,{...bird,time:now.toISOString(),localOnly:true}];
  for(const line of ['请重发小鸟那张画','帮我重发一下小鸟那幅画','麻烦再发一次小鸟那张图'])
    assert.equal((await ask(line)).image,bird.image,line);
  assert.equal((await ask('把你昨天画的小鸟再发一次')).image,bird.image);
  assert.equal((await ask('把你今天画的小鸟再发一次')).image,undefined);
  assert.equal((await ask('重发最近一幅画')).image,flower.image);
  assert.equal((await ask('把你画的海鸥发给我')).image,undefined);
  assert.equal(recentArtwork('今天画的是什么？',store.history.messages,now)?.image,flower.image);
});
test('重发不碰上传图、附件衍生图、本机私密消息、指定范围外图片和损坏文件',async t=>{
  const {store,ask}=fixture(t);
  store.history.messages=[{...bird,role:'user'},{...bird,fileOrigin:'unknown'},{...bird,localOnly:true},
    {...flower,image:'图片/看-花.png'},{...flower,image:'../图片/画-花.png'}];
  assert.equal((await ask('重发最近一幅画')).image,undefined);
  store.history.messages=[bird,flower];
  fs.writeFileSync(path.join(store.dir,flower.image),'bad');
  assert.match((await ask('重发最近一幅画')).reply,/读不到原图/);
  fs.unlinkSync(path.join(store.dir,flower.image));
  assert.equal((await ask('重发最近一幅画')).image,undefined);
  assert.equal((await ask('把刚才那幅画发给我')).image,undefined);
  assert.equal((await replayArtwork(store,{ref:bird.image},null,now)).image,bird.image);
});

test('重发前撤回或要求等确认，即使已经选中画也不读图',async t=>{
  const {store}=fixture(t);
  store.history.messages=[bird,flower];
  for(const line of ['把你的画发给我，还是算了','重发最近一幅画，等我确认','把你的画发出来，先等等','重发那张图前先问我',
    '取消重发那张图','暂停重发那幅画','先等一下再发那张画','把你画的云再发一次，取消']){
    const request=replayRequest(line,flower.image);
    const result=await replayArtwork(store,request,null,now);
    assert.equal(result.image,undefined,line);
    assert.match(result.reply,/没有重发|没发/);
  }
});
