const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { MemoryStore } = require('../core/memory');
const { buildSystemPrompt, buildDrawTopicPrompt, buildProactivePrompt } = require('../core/prompt');
const { proactiveGate, startProactive } = require('../core/proactive');
const { nextFileCue } = require('../core/fileaccess');
const { buildGenBody, extractImage, looksLikeDrawAsk, drawSubject } = require('../core/image');
const { fetchLimited } = require('../core/web');
const { Brain } = require('../core/brain');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-feature-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  return {root, store:new MemoryStore(path.join(root, 'data'))};
}
test('授权之外的文件和子目录跳过，只选取一次分享材料',async t=>{
  const {root,store} = fixture(t);
  const share = path.join(root, 'share');
  fs.mkdirSync(path.join(share,'nested'),{recursive:true});
  fs.writeFileSync(path.join(share,'nested','private.md'),'nested');
  fs.writeFileSync(path.join(share,'我的密码.txt'),'secret');
  fs.writeFileSync(path.join(share,'笔记.md'),'月亮'.repeat(550));
  fs.writeFileSync(path.join(store.dir,'private.md'),'private');
  const cfg={enabled:true,allowedDirs:[share],autonomousDirs:[],denyDirs:[store.dir]};
  assert.equal(await nextFileCue(cfg),null);
  cfg.autonomousDirs=[store.dir,share];
  const cue=await nextFileCue(cfg);
  assert.equal(cue.text,'笔记.md');
  assert.equal(JSON.parse(cue.lines[0]).摘录.length,600);
  assert.equal(await nextFileCue(cfg,[cue.key]),null);
  assert.equal(await nextFileCue({...cfg,enabled:false}),null);
});
test('识图只发给选定服务商，文本回退独立',async()=>{
  const brain=new Brain({settings:{active:'a',providers:[{id:'a'},{id:'b'}]}});
  brain.isUsable=()=>true;
  brain._label=id=>id;
  const calls=[];
  brain._request=async id=>{calls.push(id);throw Error('fixture');};
  await assert.rejects(brain.chatStream([],null,()=>{},{providerId:'b',onlyPreferred:true}));
  assert.deepEqual(calls,['b']);
});
test('Agnes 绘图参数匹配协议且保留原提示词内部的画字',()=>{
  assert.deepEqual(buildGenBody({model:'agnes-image-2.5-flash',prompt:'漫画',size:'768x1024'}),
    {model:'agnes-image-2.5-flash',prompt:'漫画',size:'1K',ratio:'3:4',return_base64:true});
  assert.ok(looksLikeDrawAsk('画图：一个画家'));
  assert.equal(drawSubject('画图：一个画家'),'一个画家');
  assert.deepEqual(extractImage({url:'https://example.com/a.png'}),{url:'https://example.com/a.png'});
  assert.equal(typeof buildDrawTopicPrompt,'function');
});
test('图片响应刚好到上限可读，超过一个字节会报错',async t=>{
  const cap=16384;
  const server=http.createServer((req,res)=>res.end(Buffer.alloc(req.url==='/exact'?cap:cap+1)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const url='http://127.0.0.1:'+server.address().port;
  const opts={allowPrivate:true,requireComplete:true,maxBytes:cap};
  assert.equal((await fetchLimited(url+'/exact',opts)).buf.length,cap);
  await assert.rejects(fetchLimited(url+'/over',opts),/超过/);
});
test('跨零点仍能知道日期、星期和用户离开多久',t=>{
  const {store}=fixture(t);
  const now=new Date(2026,11,8,0,5),previous=new Date(2026,11,7,22,30).toISOString();
  store.emotion.lastInteraction=now.toISOString();
  const system=buildSystemPrompt(store,'hi',{now,previousInteraction:previous});
  assert.match(system,/12月8日/);assert.match(system,/星期二/);assert.match(system,/1 小时 35 分钟/);
  store.emotion.lastInteraction=previous;
  assert.match(buildProactivePrompt(store,now,[]),/1 小时 35 分钟/);
  assert.match(buildSystemPrompt(store,'',{now,previousInteraction:null}),/第一次/);
});
test('有本地话题也能主动上网和阅读，拒绝近似重复，冷却期间零调用',async t=>{
  const {store}=fixture(t);store.settings.proactive=true;store.settings.quiet={enabled:false};
  store.settings.web={enabled:true,autonomous:true};
  store.settings.fileAccess={enabled:true,autonomousDirs:['fixture']};
  const now=new Date();
  store.emotion.lastInteraction=new Date(now-16*60000).toISOString();
  store.memory.facts=[{content:'已有话题',time:now.toISOString()}];
  assert.equal(proactiveGate(store,now,[true]).ask,true);
  assert.equal(proactiveGate(store,now,[]).ask,true);
  const calls=[],delivered=[];
  const brain={hasUsable:()=>true,chat:async messages=>{
    calls.push(messages[0].content);
    return {reply:JSON.stringify({wantToSpeak:true,message:calls.length===1?'月亮背面的那个坑像不像小碗？':'月亮背面的那个坑像不像小碗！'})};
  }};
  const loop=startProactive(store,brain,m=>delivered.push(m),()=>{},{
    tryWebCue:async()=>({type:'web',text:'公开网页',lines:['公开的月球资料']}),
    tryFileCue:async()=>({type:'file',text:'fixture.md',key:'file1',lines:['获准分享的文件资料']}),
    fileStillAllowed:()=>true
  });t.after(()=>loop.stop());
  await loop.tickNow();await loop.tickNow();
  assert.equal(calls.length,1);assert.match(calls[0],/公开的月球资料/);
  store.emotion.lastProactiveTry=new Date(now-16*60000).toISOString();
  store.emotion.recentProactive.at(-1).time=store.emotion.lastProactiveTry;
  await loop.tickNow();assert.equal(calls.length,2);assert.match(calls[1],/获准分享的文件资料/);
  assert.equal(delivered.length,1);assert.deepEqual(store.emotion.readFileKeys || [],[]);
  assert.equal(store.emotion.fileTries[0].key,'file1');
  assert.ok(store.emotion.fileTries[0].until >= now.getTime()+45*60000);
  store.settings.quiet={enabled:true,from:now.getHours(),to:(now.getHours()+1)%24};
  store.emotion.lastProactiveTry=null;await loop.tickNow();assert.equal(calls.length,2);
});

test('承诺到期后单独记录过期，可再次约定，重复检查不写盘', t => {
  const {store} = fixture(t);
  const now = new Date(), dueAt = new Date(now - 72 * 3600000).toISOString();
  const promise = {text:'一起读书',by:'user',dueAt};
  store.addPromises([promise],new Date(dueAt));
  assert.equal(store.expirePromises(now),true);
  assert.equal(store.promises.items[0].done,false);
  assert.equal(store.promises.items[0].expiredAt,now.toISOString());
  assert.equal(store.expirePromises(now),false);
  assert.deepEqual(store.duePromises(now,'user'),[]);
  assert.ok(store.addPromises([{...promise,dueAt:new Date(now.getTime()+3600000).toISOString()}],now));
});

test('256×256 原生像素画可画到边缘和相邻单像素，接受连续笔画省略颜色',()=>{
  const {SIZE,pixelPrompt,renderBitmap}=require('../core/pixelart');
  assert.equal(SIZE,256);
  for(const subject of ['小花','']) {
    assert.match(pixelPrompt(subject),/256×256像素画/);
    assert.match(pixelPrompt(subject),/0至255/);
  }
  const bg='102030';
  const buf=renderBitmap({bg,ops:['R ABCDEF 0 0 255 0','L 0 1 255 1','E FF0000 253 255 253 255','R 00FF00 254 255 254 255']});
  assert.equal(buf.length,SIZE*SIZE*4);
  const at=(x,y)=>buf.readUInt32LE((y*SIZE+x)*4);
  assert.equal(at(255,1),0xffabcdef);assert.equal(at(253,255),0xffff0000);
  assert.equal(at(254,255),0xff00ff00);assert.equal(at(255,255),0xff102030);
  for(const op of ['L FF0000 1 1 999 1','L FF0000 -50 0 1 1','L 0 1 2 3','X FF0000 0 0 1 1']) assert.throws(()=>renderBitmap({bg,ops:[op]}));
});

test('512 像素画支持独立单像素和非正方形选区，拒绝不支持的尺寸',()=>{
  const {pixelPrompt,renderBitmap,OUTPUT_LIMIT}=require('../core/pixelart');
  const {cfgOf}=require('../core/image');
  assert.equal(cfgOf({}).pixelSize,256);
  assert.equal(cfgOf({pixelSize:512}).pixelSize,512);
  assert.equal(cfgOf({pixelSize:8192}).pixelSize,256);
  assert.equal(OUTPUT_LIMIT,480);
  for(const compact of [true,false]){
    const prompt=pixelPrompt('小鸟','开心',compact,512);
    assert.match(prompt,/512×512像素画/);assert.match(prompt,/0至511/);
  }
  const bitmap=renderBitmap({ops:['R FF0000 510 511 510 511','R 00FF00 511 511 511 511']},{size:512});
  assert.equal(bitmap.length,512*512*4);
  assert.equal(bitmap.readUInt32LE(bitmap.length-8),0xffff0000);
  assert.equal(bitmap.readUInt32LE(bitmap.length-4),0xff00ff00);
  const line={ops:['L 00f 0 511 511 511']};
  const stamp=renderBitmap(line,{size:512,width:149,height:61,transparent:true});
  assert.equal(stamp.readUInt32LE(0),0);assert.equal(stamp.readUInt32LE(stamp.length-4),0xff0000ff);
  assert.throws(()=>renderBitmap(line,{size:4096}));
  assert.throws(()=>renderBitmap(line,{size:512,width:513}));
});

test('像素画在本机修正边沿坐标、保留有效笔画、恢复被截断的画稿',()=>{
  const { decodePixelPlan, renderBitmap, PixelPlanError, SIZE } = require('../core/pixelart');
  const partial = '{"caption":"小花","ops":["R FFF 10 10 20 20",["line","#00f",-1,0,256,0],"X FF0000 0 40 1 41","E 77';
  const plan = decodePixelPlan(partial);
  assert.equal(plan.caption,'小花');
  assert.equal(plan.ops.length,3);
  const bitmap = renderBitmap(plan);
  const at = (x,y) => bitmap.readUInt32LE((y*SIZE+x)*4);
  assert.equal(at(255,0),0xff0000ff);
  assert.equal(at(10,10),0xffffffff);
  assert.equal(at(0,40),0xff152638);
  assert.throws(()=>decodePixelPlan('{"ops":["R FF'), PixelPlanError);
  assert.throws(()=>renderBitmap({bg:'FFFFFF',ops:['R FFFFFF 0 0 20 20']}), PixelPlanError);
  assert.equal(decodePixelPlan('{"draw":false}').draw,false);
});

test('普通聊天和主动消息都采用说话偏好，反思保留有依据的口语习惯', t=>{
  const { buildReflectPrompt, normalizeSpeechPreference } = require('../core/prompt');
  const {store} = fixture(t);
  store.persona.name = '小鹿';
  store.persona.speechStyle = '喜欢说直白的短句';
  store.settings.prompt.speechPreference = ' 用日常口语，别固定结尾发问\n叫我阿川 ';
  const normal = buildSystemPrompt(store, '今天坐错地铁了');
  const proactive = buildProactivePrompt(store, new Date(), []);
  for (const prompt of [normal,proactive]) {
    assert.match(prompt,/小鹿/);
    assert.match(prompt,/喜欢说直白的短句/);
    assert.match(prompt,/用日常口语，别固定结尾发问 叫我阿川/);
    assert.match(prompt,/讲完可以停/);
  }
  assert.match(normal,/明确来问办法、步骤或长解释时，按本轮要求说完整/);
  assert.match(proactive,/只输出 SILENT/);
  assert.match(buildReflectPrompt(store),/没观察到稳定变化就用空字符串/);
  assert.equal(Array.from(normalizeSpeechPreference('🌱'.repeat(130))).length,120);
  store.settings.prompt.speechPreference = '';
  assert.doesNotMatch(buildSystemPrompt(store,'你好'),/对方的说话偏好/);
});
