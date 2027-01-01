const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MemoryStore } = require('../core/memory');
const { Workshop } = require('../core/workshop');
const { packForExport, applyPack } = require('../core/pack');
const { startProactive } = require('../core/proactive');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'child-workshop-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const memory = new MemoryStore(path.join(root,'one'));
  return { root,memory,room:new Workshop(memory) };
}

test('捡起近期愿望、保留失败状态、匹配实际生成作品，重开后仍然有效', t=>{
  const { memory,room } = fixture(t);
  memory.addMessage('user','我想画一只猫。');
  memory.addMessage('assistant','我想给你画一只小鸟。');
  const { suggestions } = room.getWishes();
  assert.equal(suggestions.length,1);
  const [wish] = suggestions;
  assert.equal(room.pin(wish.id).wishes[0].status,'waiting');
  assert.equal(room.pin(wish.id).wishes.length,1);
  room.recordDrawing('一只小鸟');
  assert.equal(new Workshop(new MemoryStore(memory.dir)).getWishes().wishes[0].status,'failed');
  room.recordDrawing('一只小猫','图片/像素画-20261215-131500.png');
  assert.equal(room.getWishes().wishes[0].status,'failed');
  room.recordDrawing('一只小鸟','图片/像素画-20261215-131501.png');
  const [saved] = new Workshop(new MemoryStore(memory.dir)).getWishes().wishes;
  assert.equal(saved.status,'finished');
  assert.equal(saved.image,'图片/像素画-20261215-131501.png');
});

test('钉住后，即使想法不在最近记录了也能在原有主动绘图轮处理', async t=>{
  const { memory,room } = fixture(t);
  memory.addMessage('assistant','我想画一只海鸥。');
  room.pin(room.getWishes().suggestions[0].id);
  memory.history.messages = [];
  memory.settings.proactive = true;
  memory.settings.image = {enabled:true,autonomous:true};
  memory.settings.quiet = {enabled:false};
  memory.emotion.lastInteraction = new Date(Date.now()-7*3600000).toISOString();
  let requested;
  const loop=startProactive(memory,{hasUsable:()=>true},(_message,cue)=>room.recordDrawing(cue.drawn.subject,cue.drawn.rel),()=>{},{
    nextDrawingWish:now=>room.nextWish(now),
    tryDrawCue:async (_now,subject)=>{
      requested = subject;
      return {type:'draw',text:'完成了',drawn:{subject,rel:'图片/像素画-20261215-141000.png'}};
    }
  });
  try { await loop.tickNow(); } finally { loop.stop(); }
  assert.equal(requested,'海鸥');
  assert.equal(room.getWishes().wishes[0].status,'finished');
});

test('花盆本地跨天成长，同一天浇水一次，名字和花盆随记忆包保存', t=>{
  const { root,memory,room } = fixture(t);
  const first = new Date(2026,11,31,23,50), next = new Date(2027,0,1,0,5);
  assert.equal(room.getPlant(first),null);
  assert.equal(room.tendPlant('plant',null,first).stage,0);
  assert.equal(room.getPlant(next).stage,0,'刚过午夜十五分钟，不能直接发芽');
  room.tendPlant('water',null,next);
  assert.equal(room.tendPlant('water',null,next).waters,1);
  room.tendPlant('rename','本地小苗',next);
  room.tendPlant('pot','blue',next);
  const other = new MemoryStore(path.join(root,'two'));
  assert.equal(applyPack(other,packForExport(memory)).ok,true);
  const fromPack=new Workshop(new MemoryStore(other.dir)).getPlant(next);
  assert.equal(fromPack.days,1);
  assert.equal(fromPack.name,'本地小苗');
  assert.equal(fromPack.pot,'blue');
  assert.equal(fromPack.wateredToday,true);
  assert.deepEqual(fromPack.climate,room.getPlant(next).climate);
});

test('修改版持久保存为独立图，拒绝越界文件路径、错误尺寸和导入锁期间的写入', async t=>{
  const { memory,room } = fixture(t);
  const hdr = Buffer.alloc(26);
  Buffer.from('89504e470d0a1a0a','hex').copy(hdr);
  hdr.write('IHDR',12);
  hdr.writeUInt32BE(128,16);
  hdr.writeUInt32BE(128,20);
  fs.mkdirSync(path.join(memory.dir,'图片'));
  const original='图片/像素画-20261215-131500.png';
  const pathOf=rel=>path.join(memory.dir,rel);
  fs.writeFileSync(pathOf(original),hdr);
  const png = 'data:image/png;base64,'+hdr.toString('base64');
  const bad = Buffer.from(hdr);
  bad.writeUInt32BE(127,20);
  await assert.rejects(room.saveEdition({original,dataUrl:'data:image/png;base64,'+bad.toString('base64')},{}),/128×128/);
  assert.throws(()=>room.readDrawing('图片/../settings.json'),/画册/);
  const native = {createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:128,height:128}),toPNG:()=>Buffer.concat([hdr,Buffer.from([9])])})};
  const made=await room.saveEdition({original,dataUrl:png,note:'一起画的这一天'},native);
  const gallery=await new Workshop(new MemoryStore(memory.dir)).getGallery();
  assert.deepEqual(gallery.editions,[made]);
  assert.deepEqual(fs.readFileSync(pathOf(original)),hdr);
  assert.notDeepEqual(fs.readFileSync(pathOf(made.image)),hdr);
  memory.locked=true;
  await assert.rejects(room.saveEdition({original,dataUrl:png,note:'不应留下'},native),/切换记忆/);
  assert.equal(fs.readdirSync(path.join(memory.dir,'图片')).length,2);
});
