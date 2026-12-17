const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore} = require('../core/memory');
const {chatBytes} = require('../core/chat-bytes');
const {renderBitmap} = require('../core/pixelart');
const {listHistoryMonths,readHistoryPage,recallArchive,releaseHistoryCache} = require('../core/historyview');
const {stagePack,validatePack} = require('../core/pack');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'child-056-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return new MemoryStore(dir);
}

test('长记录字节缓存保留字段、转义和顺序，能识别原地改动与嵌套对象',async t=>{
  const s=fixture(t);
  const text='换行\n"引号" 🐦\\'.repeat(1400);
  const rows=Array.from({length:32},(_,i)=>({role:'user',content:text+i,time:new Date().toISOString()}));
  s.history={dailyUsers:{date:'旧值',count:32},messages:rows,extra:{tag:'旧版'}};
  const check=()=>assert.equal(chatBytes(s).toString(),JSON.stringify(s.history));
  assert.ok(Buffer.isBuffer(chatBytes(s)));
  check();
  rows[1].content+='修改';
  rows[0].image='图片/旧.png';
  rows[3].extra={caption:'新'};
  rows.splice(4,1,{role:'assistant',content:'短消息'});
  check();
  delete rows[0].image;
  rows[3].extra.caption='改过';
  rows.reverse();
  check();
  const file=path.join(s.dir,'chat-history.json');
  await s.addChatMessage('assistant','新回复');
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(s.history));
  const before=structuredClone(s.history);
  const fail=t.mock.method(fs.promises,'writeFile',async()=>{throw Error('模拟空间不足');});
  await assert.rejects(s.addChatMessage('user','没写入'),/空间不足/);
  fail.mock.restore();
  assert.deepEqual(s.history,before);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),before);
  s.settings.lowMemory=true;
  assert.equal(chatBytes(s),JSON.stringify(before));
});

test('历史列表和回忆复用解析，关键词索引不泄露附件，更新和清缓存后仍保持翻页',async t=>{
  const s=fixture(t);
  s.settings.comfort={enabled:true,flags:{recall:true}};
  const time='2026-06-03T10:30:00.000Z';
  const row=i=>({role:'user',time,archiveId:'u'+i,content:'雨后的小鸟'+i});
  const rows=Array.from({length:180},(_,i)=>row(i));
  rows.push({...row(180),content:'提问\n附件《测试》\n隐藏文字',textLength:2});
  s._archive(rows);
  const open=fs.promises.open;
  let reads=0;
  t.mock.method(fs.promises,'open',(...args)=>{reads++;return open(...args);});
  assert.deepEqual(await listHistoryMonths(s),['2026-06']);
  const count=reads;
  const search=()=>recallArchive(s,'雨后的小鸟',new Set([rows[179]]));
  const first=await search();
  assert.equal(first.length,4);
  assert.match(first[0],/小鸟178/);
  assert.deepEqual(await recallArchive(s,'隐藏文字'),[]);
  assert.equal(reads,count);
  for(let i=0;i<40;i++) await recallArchive(s,'testword'+i);
  assert.deepEqual(await search(),first);
  const page=await readHistoryPage(s,'2026-06',null,10,true);
  releaseHistoryCache(s);
  assert.equal((await readHistoryPage(s,'2026-06',page.nextCursor,10,true)).messages.length,10);
  assert.deepEqual(await search(),first);
  s._archive([row(181)]);
  assert.match((await search())[0],/小鸟181/);
  s.settings.lowMemory=true;
  releaseHistoryCache(s);
  assert.match((await search())[0],/小鸟181/);
  assert.deepEqual(await recallArchive(s,'隐藏文字'),[]);
});

test('整行填色与逐点椭圆公式一致，涵盖倒序、窄选区和透明背景',()=>{
  for(const size of [128,256,512]) {
    for(const [width,height] of [[size,size],[61,17],[1,9],[10,1]]) {
      const ops=[['R','123456',size-1,0,size-1,size-1],['E','987654',size-3,size-4,0,1],['E','ff00cc',11,11,12,33]];
      const pixels=renderBitmap({ops},{size,width,height,transparent:true});
      const expected=Buffer.alloc(width*height*4);
      for(const [type,hex,...points] of ops){
        const [x1,y1,x2,y2]=points.map((v,i)=>Math.round(v*((i%2?height:width)-1)/(size-1)));
        const rx=(Math.abs(x2-x1)+1)/2,ry=(Math.abs(y2-y1)+1)/2;
        for(let y=Math.min(y1,y2);y<=Math.max(y1,y2);y++) for(let x=Math.min(x1,x2);x<=Math.max(x1,x2);x++){
          if(type==='R'||((x-(x1+x2)/2)/rx)**2+((y-(y1+y2)/2)/ry)**2<=1)
            expected.writeUInt32LE(0xff000000+parseInt(hex,16),4*(y*width+x));
        }
      }
      assert.ok(pixels.equals(expected));
    }
  }
});

test('后台导出遇到并发替换会重取快照，持续变化时不交付残缺包',t=>{
  const s=fixture(t);
  s.addMessage('user','初始');
  s.saveSettings();
  const file=path.join(s.dir,'chat-history.json'), out=path.join(s.dir,'导出.json');
  const read=fs.readFileSync;
  let changes=1;
  t.mock.method(fs,'readFileSync',(name,...args)=>{
    const value=read(name,...args);
    if(name===file && changes>0){changes--;s.addMessage('user','追加');}
    return value;
  });
  const result=stagePack(s.dir,out);
  assert.ok(result.count>=2);
  const pack=JSON.parse(read(out));
  assert.ok(validatePack(pack).ok);
  assert.ok(!Object.hasOwn(pack.files,'settings.json'));
  assert.equal(JSON.parse(pack.files['chat-history.json']).messages.length,2);
  changes=2;
  assert.throws(()=>stagePack(s.dir,out+'.new'),/记忆正在更新/);
  assert.ok(!fs.existsSync(out+'.new'));
  assert.deepEqual(JSON.parse(read(out)),pack);
});
