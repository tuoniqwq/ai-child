const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MemoryStore } = require('../core/memory');
const { Workshop } = require('../core/workshop');
const { Brain } = require('../core/brain');
const { startProactive, driftPlan, sulkPlan } = require('../core/proactive');
const { buildSystemPrompt, buildProactivePrompt } = require('../core/prompt');
const { renderBitmap } = require('../core/pixelart');
const { readHistoryPage } = require('../core/historyview');
const { archiveExportBlocks, archiveExportText, formatRecord } = require('../core/archive-text');

function storeFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'review-child-043-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return new MemoryStore(dir);
}

test('模型获知房间的实际家具、位置和余额，不触发额外请求', t => {
  const store = storeFor(t);
  const house = new Workshop(store);
  assert.match(buildSystemPrompt(store,'房间'),/首次打开有 35 零钱/);
  house.furnishRoom('buy','plant');
  house.furnishRoom('move',{id:'plant',slot:3});
  for (const text of [buildSystemPrompt(store,'说说你的房间'),buildProactivePrompt(store)]) {
    assert.match(text,/23 零钱，绿植在门左/);
    assert.match(text,/让它挑一件/);
  }
});

test('坏的小屋部分保留原件，有效便签和家具仍能打开', t => {
  const store = storeFor(t);
  const file = path.join(store.dir,'workshop.json');
  const data = new Workshop(store);
  data.furnishRoom('buy','plant');
  data.changeTopic('add',{text:'昨天的燕子',proactive:true});
  const shape = JSON.parse(fs.readFileSync(file));
  shape.plant = { name:'坏日期', pot:'clay', planted:'2026-02-30', watered:null, waters:0 };
  shape.topics.push({ ...shape.topics[0], text:'重复编号' });
  const original = JSON.stringify(shape);
  fs.writeFileSync(file,original);
  const restored = new Workshop(store);
  assert.equal(restored.getPlant(),null);
  assert.equal(restored.topics()[0].text,'昨天的燕子');
  assert.equal(restored.topics().length,1);
  assert.deepEqual(restored.state.room.items,shape.room.items);
  const backup = fs.readdirSync(store.dir).find(name => name.startsWith('workshop.json.broken-'));
  assert.equal(fs.readFileSync(path.join(store.dir,backup),'utf8'),original);
});

test('主动轮次尊重导入锁，首张便签沉默后其他便签仍有机会', async t => {
  const store = storeFor(t);
  const house = new Workshop(store);
  for (const text of ['话题一','话题二']) house.changeTopic('add',{text,proactive:true});
  store.settings.proactive = true;
  store.settings.quiet.enabled = false;
  store.emotion.lastInteraction = new Date(Date.now()-3600000).toISOString();
  const models = [];
  const loop = startProactive(store,{hasUsable:()=>true,chat:async ([m])=>{
    models.push(m.content);
    return {reply:models.length === 1 ? 'SILENT' : '这件事我们可以接着说。'};
  }},()=>{},()=>{},{ topicCues:()=>house.topicCues(), topicStillAllowed:id=>house.topicStillAllowed(id) });
  t.after(()=>loop.stop());
  store.locked = true;
  assert.equal(await loop.tickNow(),'正在切换记忆');
  assert.equal(models.length,0);
  store.locked = false;
  await loop.tickNow();
  store.emotion.lastProactiveTry = '';
  await loop.tickNow();
  assert.match(models[0],/话题一/);
  assert.match(models[1],/话题二/);
  store.emotion.lastInteraction = '失效的旧时间';
  assert.equal(driftPlan(store),null);
  assert.equal(sulkPlan(store),null);
});

test('归档独立分页，超长记录按页读完且保留原文', async t => {
  const store = storeFor(t);
  const large = '字'.repeat(512*1024-1)+'😀'+'文'.repeat(172*1024);
  store.history.messages = [
    {role:'user',time:'2020-01-15T08:00:00Z',content:large},
    {role:'user',time:'2020-02-15T08:00:00Z',content:'二月'}
  ];
  const earlier = await readHistoryPage(store,'2020-01');
  const other = await readHistoryPage(store,'2020-02');
  const tail = await readHistoryPage(store,'2020-01',earlier.nextCursor);
  assert.equal(other.messages[0].content,'二月');
  assert.ok(earlier.messages[0].content.length <= 512*1024);
  assert.equal(tail.messages[0].content+earlier.messages[0].content,large);
  assert.equal(tail.nextCursor,null);
});

test('分段归档导出兼容旧格式、新元数据、分块和去重', async () => {
  const row={role:'assistant',time:'2020-02-15T08:00:00Z',content:'一段话\r\n换行',image:'图片/画-原图.png'};
  const block=formatRecord(row,new Map()).text;
  const original='旧归档的开头\r\n'+block+block;
  const chunks=(async function*(){ for(let i=0;i<original.length;i+=7) yield original.slice(i,i+7); })();
  let result='';
  for await(const part of archiveExportBlocks(chunks,new Set())) result+=part;
  assert.equal(result,archiveExportText(original,new Set()));
});

test('细线在 32 像素选区仍能看见', () => {
  const rgba=renderBitmap({ops:['L FF8800 0 13 255 13']},{width:32,height:32,transparent:true});
  assert.equal(rgba.length,32*32*4);
  let colored=0;
  for(let i=3;i<rgba.length;i+=4) if(rgba[i]) colored++;
  assert.equal(colored,32);
});

test('模型请求只跟随配置来源内的跳转', async t => {
  const cfg={baseUrl:'https://models.example.test',model:'fixture'};
  const brain=new Brain({settings:{active:'fixture',providers:[{id:'fixture'}]},getProvider:()=>cfg,
    getApiKey:()=>'',isUsableProvider:()=>true});
  let redirects=[];
  const mock=t.mock.method(global,'fetch',async (url,options)=>{
    redirects.push([url,options.redirect]);
    if(redirects.length===1) return new Response('',{status:307,headers:{Location:'/canonical'}});
    return new Response(JSON.stringify({choices:[{message:{content:'好'}}]}));
  });
  const messages=[{role:'user',content:'测试'}];
  assert.equal((await brain.chat(messages)).reply,'好');
  assert.deepEqual(redirects,[['https://models.example.test/chat/completions','manual'],['https://models.example.test/canonical','manual']]);
  mock.mock.mockImplementation(async () => new Response('',{status:302,headers:{Location:'https://other.example.test/canonical'}}));
  await assert.rejects(brain.chat(messages),/跳转到了另一个来源/);
  assert.equal(mock.mock.callCount(),3);
});
