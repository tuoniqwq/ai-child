const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {MemoryStore}=require('../core/memory');
const {Workshop}=require('../core/workshop');
const {Brain}=require('../core/brain');
const {buildSystemPrompt,buildProactivePrompt}=require('../core/prompt');
const {capabilityLines,isCapabilityQuestion}=require('../core/capabilities');
const {roomScene,localRoomAnswer}=require('../core/room');
const {localDateKey}=require('../core/util');

const now=new Date(2026,5,1,16,50);
function fixture(t) {
  const root=os.tmpdir();
  const dir=fs.mkdtempSync(path.join(root,'child-abilities-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-abilities-'));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const store=new MemoryStore(dir);
  return {store,workshop:new Workshop(store)};
}

test('只问能力不碰工具，保留具体任务、看画、查房间和后续指令',()=>{
  for (const text of [
    '孩子，你现在知道自己有哪些功能吗？','你知道自己的功能吗','你能用哪些工具？','你还会什么？',
    '现在你能做什么？','你都能干嘛呀','啾啾，你会给我画画吗？','你会不会上网搜索？',
    '你能帮我设置提醒吗？','你会画画吗','你能主动给我发消息吗？',
    '你能看懂你自己画的画吗','你会画画和写日记吗','你可以读PDF文档吗','你能看到我的屏幕吗',
    '你会帮我浇水吗','画图功能怎么用？','你可以画多大的图？'
  ]) assert.ok(isCapabilityQuestion(text,'啾啾'),text);
  for (const text of [
    '你会画一只小鸟吗？','你可以给我画一只鸟吗？','请帮我画画','画吧','你画的这张图是什么？',
    '你会不会上网搜索明天的天气？','你能帮我读计划.pdf吗','你知道现在几点吗',
    '你能明天提醒我喝水吗？','你能设置提醒吗，明天八点叫我','提醒我画画','你能看看小屋吗？',
    '你会画画吗？再帮我画张猫','你可以读《画画》吗','你能做什么好吃的？','我会画画'
  ]) assert.equal(isCapabilityQuestion(text,'啾啾'),false,text);
});

test('实际开关和授权进入本轮说明，密钥、文件名、目录及站点不进入',()=>{
  const settings={
    proactive:true,proactiveMinutes:23,image:{enabled:true,pixelSize:512,vision:true,autonomous:true,maxPerDay:2},
    web:{enabled:true,autonomous:true,maxAutonomousPerDay:3,searchKey:'secret-value',allowedDomains:['private.invalid']},
    fileAccess:{enabled:true,allowedDirs:['private-dir'],autonomousDirs:['private-dir']},
    comfort:{enabled:true,flags:{canvas:true}},intent:{room:true},pet:{enabled:true},voice:{enabled:false}
  };
  const store={settings,emotion:{
    drawAutonomous:{date:localDateKey(now),count:2},webAutonomous:{date:'2026-05-31',count:3}
  }};
  const describe=()=>capabilityLines(store,now,{question:true,text:'你有哪些功能？一起画、文件和上网搜索呢？'}).join('\n');
  const on=describe();
  for(const part of ['像素画512×512','看图已开','联网已开','主动联系已开','主动画图今日剩0次尝试',
    '主动联网今日剩3次尝试','最短间隔23分钟','桌面小人已开','系统朗读已关','共创看图已开','双重授权','需等对方确认','有域名限制']) assert.ok(on.includes(part),part);
  assert.doesNotMatch(on,/secret-value|private-dir|private.invalid/);
  settings.quiet={enabled:true,from:15,to:8};
  assert.match(describe(),/主动联系勿扰中[\s\S]*主动联网暂不触发/);
  store.emotion.contactPausedUntil=new Date(+now+1000).toISOString();
  assert.match(describe(),/主动联系暂停中/);
  settings.proactive=settings.web.enabled=settings.image.enabled=settings.image.vision=settings.comfort.enabled=false;
  settings.fileAccess.autonomousDirs=[];
  const off=describe();
  assert.match(off,/画图已关、看图已关、联网已关、主动联系已关/);
  assert.match(off,/未配置点名读取/);
  assert.doesNotMatch(off,/需等对方确认|共创看图已开|512×512/);
  assert.match(capabilityLines(store,now,{vision:true}).join(''),/仅本次看图/);
});

test('小窗口保留本机时钟和功能状态，日常话题不夹带操作教程',t=>{
  const {store}=fixture(t);
  store.settings.prompt.maxChars=1200;
  store.settings.image={enabled:true,pixelSize:512,vision:true};
  store.persona.selfNote='说话要简短。'.repeat(150);
  const user={role:'user',content:'你知道自己有哪些功能吗？'};
  const full=buildSystemPrompt(store,user.content,{now,question:true});
  assert.ok(full.length<=1200);
  const [trimmed]=new Brain(store)._trimToContext({contextTokens:1000},[{role:'system',content:full},user]);
  for(const part of ['16:50','像素画512×512','仅询问能力']) assert.ok(trimmed.content.includes(part),part);
  const ordinary=buildSystemPrompt(store,'去看看春天的花吧',{now});
  assert.match(ordinary,/当前能力/);
  assert.doesNotMatch(ordinary,/仅询问能力|轮到它|拖入可预览|试听确认/);
  assert.match(buildProactivePrompt(store,now,[]),/像素画512×512/);
});

test('房间按本地时段换景，种花、浇水和跨天同步到对话，不发送花名',t=>{
  const {store,workshop}=fixture(t);
  for(const [hour,minute,expected] of [[4,59,'星夜'],[5,0,'晨光'],[8,0,'白昼'],[17,0,'晚霞'],[19,0,'星夜']]) {
    const scene=roomScene(new Date(2026,5,1,hour,minute),null);
    assert.ok(scene.includes(expected));
    assert.ok(scene.includes(expected==='星夜'?'睡着了':'醒着'));
  }
  const read=time=>buildSystemPrompt(store,'窗台的小鸟在干嘛',{now:time});
  assert.match(read(now),/小花盆还没种/);
  workshop.tendPlant('plant',null,now);
  workshop.tendPlant('rename','保密的花名',now);
  assert.match(read(now),/今天还没浇水/);
  workshop.tendPlant('water',null,now);
  assert.match(read(now),/刚种下，今天浇过水/);
  assert.match(read(now),/盆土湿度/);
  assert.doesNotMatch(read(now),/保密的花名/);
  assert.match(buildProactivePrompt(store,now,[]),/今天浇过水/);
  assert.match(read(new Date(2026,5,2,0,1)),/小鸟睡着了。小花盆刚种下，今天还没浇水/);
  assert.match(localRoomAnswer('你能看看小屋吗？',store.workshopRoom,store.workshopPlant),/窗台的小鸟/);
});
