'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {fixture,offline,clock,iso}=require('./scenario.cjs');
const desk=require('../core/atelier');
const {reflectLife}=require('../core/life');
const {chatExtras,buildSystemPrompt}=require('../core/prompt');
const {createAtelier}=require('../ipc/atelier');
const write=(s,kind,fields={})=>desk.accept(s,desk.offer(s,clock,kind),
  {kind,choice:'分享',title:'小山',text:'山后的蓝风筝',...fields},clock);
const entries=(s,kind)=>desk.view(s,clock).rows.filter(r=>r.kind===kind);

test('普通聊天和预算回退窗口不附作品正文，增强窗口单独计入成长',t=>{
  const {s}=fixture(t);
  write(s,'world');
  assert.doesNotMatch(buildSystemPrompt(s,'说说你的小世界',{now:clock,basic:true}),/蓝风筝/);
  const keys=new Set();
  assert.match(chatExtras(s,'说说你的小世界',clock,keys).join(''),/蓝风筝/);
  assert.ok(keys.has('growth'));
  s.settings.comfort.flags.growth=false;
  assert.doesNotMatch(chatExtras(s,'说说你的小世界',clock).join(''),/蓝风筝/);
});
test('暂停真的隔离作品、成长和作息，但恢复后仍在',t=>{
  const {s}=fixture(t);
  s.emotion.life={changes:[{text:'最近喜欢画线',time:iso(-2)}],roomChoices:[-48,-24].map(h=>({time:iso(h),id:'walk'}))};
  write(s,'collection');
  for(const kind of ['collection','tree','rhythm'])desk.change(s,'pause',{kind,paused:true},clock);
  assert.doesNotMatch(JSON.stringify(desk.view(s,clock)),/蓝风筝|喜欢画线|散步/);
  desk.change(s,'pause',{kind:'collection',paused:false},clock);
  assert.equal(entries(s,'collection').length,1);
});
test('只想重拾小世界也可以，不能因此公开旧私藏或制造正文',t=>{
  const {s}=fixture(t);
  write(s,'world',{choice:'自己留着'});write(s,'world',{choice:'放下'});
  assert.ok(write(s,'world',{choice:'重拾',title:'',text:''}));
  assert.equal(desk.view(s,clock).resting,false);
  assert.deepEqual(entries(s,'world'),[]);
  assert.doesNotMatch(desk.offer(s,clock).prompt,/蓝风筝/);
});
test('拒绝句中的示例不是送礼授权，明确留白也不算报错',async t=>{
  const {s}=fixture(t),{brain}=offline(t,s,{});
  let reply='我不想送。示例 {"kind":"gift","choice":"送出","title":"例","text":"明信片"}';
  t.mock.method(brain,'chat',async()=>({reply}));
  const run=createAtelier({store:s,brain,confirm:async()=>true});
  await run('invite',{kind:'gift'});
  assert.equal(desk.unread(s,clock),false);
  reply='SILENT';await run('invite',{kind:'world'});
  assert.equal(desk.state(s).rev,0);
  reply='~~~json\n{"kind":"world","choice":"分享","title":"港口","text":"木船"}\n~~~'.replaceAll('~~~',String.fromCharCode(96).repeat(3));
  await run('invite',{kind:'world'});assert.equal(entries(s,'world').length,1);
});
test('模型一次只可改动当轮列出的收藏和疑问，不能凭旧标题修改未提供的历史',t=>{
  const {s}=fixture(t);
  for(const kind of ['collection','doubt']){
    for(let i=0;i<9;i++)write(s,kind,{title:'第'+i+'件'});
    const offer=desk.offer(s,clock,kind);
    assert.doesNotMatch(offer.prompt,/第0件/);
    assert.equal(write(s,kind,{title:'第0件',choice:kind==='doubt'?'想通了':'放下'}),false);
  }
});
test('时钟调回时保留私藏、拆封与后续想法的时间边界',t=>{
  const {s}=fixture(t),later=new Date(iso(2));
  write(s,'world',{choice:'自己留着'});
  write(s,'doubt',{title:'为什么',text:'等证据'});
  write(s,'gift',{choice:'送出'});
  desk.accept(s,desk.offer(s,later,'world'),{kind:'world',choice:'公开上一页'},later);
  desk.accept(s,desk.offer(s,later,'doubt'),{kind:'doubt',title:'为什么',choice:'想通了',text:'未来的答案'},later);
  desk.change(s,'open',{id:entries(s,'gift')[0].id},later);
  assert.doesNotMatch(JSON.stringify(desk.view(s,clock)),/未来的答案|蓝风筝/);
  assert.doesNotMatch(desk.offer(s,clock).prompt,/有新想法|蓝风筝/);
  assert.doesNotMatch(desk.hint(s,'疑惑和小世界',clock).join(''),/未来的答案|蓝风筝/);
  assert.match(JSON.stringify(desk.view(s,later)),/未来的答案/);
  assert.equal(desk.unread(s,clock),true);
  desk.change(s,'open',{id:entries(s,'gift')[0].id},clock);
  assert.equal(entries(s,'gift')[0].text,'山后的蓝风筝');
});
test('候选画先去掉已展出和本机已不存在的作品，之后再取十二幅',t=>{
  const {s}=fixture(t),dir=path.join(s.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  for(let i=0;i<14;i++){
    const image='图片/像素画-'+i+'.png';
    if(i!==13)fs.writeFileSync(path.join(s.dir,image),'fixture');
    s.history.messages.push({role:'assistant',time:iso(-1),image,drawingSubject:'第'+i+'幅'});
  }
  assert.equal(desk.offer(s,clock,'gallery').works[0].title,'第12幅');
  for(let i=0;i<12;i++)assert.ok(write(s,'gallery',{pick:1}));
  assert.equal(desk.view(s,clock).works,1);
  const offer=desk.offer(s,clock,'gallery');
  fs.unlinkSync(path.join(dir,'像素画-0.png'));
  assert.ok(!desk.accept(s,offer,{kind:'gallery',choice:'分享',pick:1,title:'画',text:'理由'},clock));
});
test('孩子续写的段落原样保留，超长书页不悄悄截成半页',t=>{
  const {s}=fixture(t);
  write(s,'book',{text:'第一段\n\n第二段'});
  assert.equal(entries(s,'book')[0].text,'第一段\n\n第二段');
  assert.throws(()=>write(s,'book',{text:'书'.repeat(801)}),/长|字/);
  assert.equal(entries(s,'book').length,1);
});
test('书册装满后先拦截，不先扣费再报错',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{kind:'book',choice:'分享',text:'新篇'});
  const base=desk.state(s);
  base.rows=Array.from({length:200},(_,i)=>({kind:'book',id:String(i),title:'题',text:'页',author:'user',time:iso(-1)}));
  const run=createAtelier({store:s,brain,confirm:async()=>true});
  await assert.rejects(run('invite',{kind:'book'}),/满/);
  assert.equal(calls.length,0);
});
test('确认期间同一服务商的地址或模型改变，原授权立即失效',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  for(const [key,value] of [['model','another'],['baseUrl','http://127.0.0.1:2/v1']]){
    const run=createAtelier({store:s,brain,confirm:async()=>{s.settings.providers[0][key]=value;return true;}});
    assert.ok((await run('invite',{kind:'book'})).cancelled);
    assert.equal(calls.length,0);
  }
});
test('开启创作不挤掉剩余额度足够的普通独处，降级只发一次且忽略多余的创作字段',async t=>{
  const {s}=fixture(t);
  const {brain,calls}=offline(t,s,{thought:'看看天空',creation:{kind:'music',choice:'分享',title:'窗边',text:'看天空'}});
  const prepare=require('../core/comfort').prepare;
  t.mock.method(require('../core/comfort'),'prepare',(store,opts,body,base)=>{
    if(body.messages[0].content.includes('creation'))throw Object.assign(Error('增强预算不足'),{extraUnavailable:true});
    return prepare(store,opts,body,base);
  });
  await reflectLife(s,brain,clock);
  assert.equal(calls.length,1);assert.doesNotMatch(JSON.stringify(calls),/creation/);
  assert.equal(s.emotion.life.thought.text,'看看天空');assert.deepEqual(entries(s,'music'),[]);
});
test('如果只暂停某一页，已发出的独处仍尊重安静选择，不再写入暂停页',async t=>{
  const {s}=fixture(t);
  const {brain}=offline(t,s,()=>{
    desk.change(s,'pause',{kind:'world',paused:true},clock);
    return {thought:'想安静一会儿',next:'quiet',creation:{kind:'world',choice:'分享',title:'落叶',text:'留白'}};
  });
  assert.equal(await reflectLife(s,brain,clock),'quiet');
  assert.equal(desk.state(s).rows.length,0);
});

test('旧礼物还在私藏时，给新礼物写的送出决定不能误拆或丢弃旧礼物',t=>{
  const {s}=fixture(t);
  write(s,'gift',{choice:'自己留着'});
  for(const choice of ['送出','放下']){
    assert.equal(write(s,'gift',{choice,title:'另一件礼物',text:'新卡片'}),false);
    assert.equal(desk.state(s).rows[0].private,true);
  }
  assert.ok(desk.accept(s,desk.offer(s,clock),{kind:'gift',choice:'送出'},clock));
  assert.ok(desk.unread(s,clock));
});
test('书稿限额以原文位置为准，不因合并空行多发后面的文字',t=>{
  const {s}=fixture(t);
  desk.change(s,'page',{text:'起点\n\n'+' '.repeat(320)+'不在本轮范围'},clock);
  const prompt=desk.offer(s,clock,'book').prompt;
  assert.match(prompt,/起点/);
  assert.doesNotMatch(prompt,/不在本轮范围/);
});
test('作息仅看含今天的四周，暂时放下的小世界不向下一轮重放剧情',t=>{
  const {s}=fixture(t);
  s.emotion.life={roomChoices:[-28*24,-24].map(h=>({time:iso(h),id:'bird'}))};
  assert.deepEqual(desk.view(s,clock).rhythm,[]);
  write(s,'world');write(s,'world',{choice:'放下'});
  assert.doesNotMatch(desk.offer(s,clock).prompt,/蓝风筝/);
});
test('不从看图回复里提取旅行地点，不用本机附件猜话题',t=>{
  const {s}=fixture(t);
  s.history.messages=[{time:iso(-2),role:'user',content:'这个呢',image:'图片/图.jpg'},
    {time:iso(-1),role:'assistant',content:'背景里有东京和月亮'}];
  assert.deepEqual(desk.view(s,clock).stops,[]);
});
test('在放映室等待确认时切换看图模型，不沿用旧授权',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  s.settings.image={vision:true,visionModel:'first'};
  const buf=Buffer.alloc(32);
  buf.set([255,216,255,192,0,11,8,0,5,0,5]);
  const frame='data:image/jpeg;base64,'+buf.toString('base64');
  const nativeImage={createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:5,height:5}),toJPEG:()=>buf})};
  const run=createAtelier({store:s,brain,nativeImage,confirm:async()=>{s.settings.image.visionModel='second';return true;}});
  assert.ok((await run('frame',{frame})).cancelled);
  assert.equal(calls.length,0);
});

test('窗口隐藏后立即重开不能沿用旧确认，结束后不积累监听器',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  const win=Object.assign(new (require('node:events').EventEmitter)(),{
    isVisible:()=>true,isDestroyed:()=>false,isMinimized:()=>false
  });
  const e={sender:win};
  let invoke;
  require('../ipc/atelier').registerAtelier({
    store:s,brain,getWin:()=>win,handleIPC:(_,fn)=>{invoke=fn;},
    askBox:async()=>{win.emit('hide');return {response:1};}
  });
  await invoke(e,'enter',{},'here');
  assert.ok((await invoke(e,'invite',{kind:'world'},'here')).cancelled);
  assert.equal(calls.length,0);
  assert.equal(win.listenerCount('hide')+win.listenerCount('minimize'),0);
});
test('旧记录失去可见性标记时不默认公开，保留未损坏的其他作品',t=>{
  const {s}=fixture(t);
  write(s,'world',{choice:'自己留着'});
  write(s,'music',{title:'琴声',text:'留在岛上'});
  const state=desk.state(s);
  delete state.rows[0].private;
  s._save('atelier.json',state,true);
  const loaded=new (require('../core/memory').MemoryStore)(s.dir);
  assert.equal(entries(loaded,'music').length,1);
  assert.deepEqual(entries(loaded,'world'),[]);
  assert.doesNotMatch(desk.offer(loaded,clock,'world').prompt,/蓝风筝/);
});

test('已授权的作品遇到服务商结算超出预估仍能保存，下一次邀请才拦截',async t=>{
  const {s}=fixture(t);
  Object.assign(s.settings.comfort,{limited:true,budget:4000});
  const {brain,calls}=offline(t,s,{kind:'world',choice:'分享',title:'西港',text:'岛上有猫'},{total_tokens:4100});
  const run=createAtelier({store:s,brain,confirm:async()=>true});
  await run('invite',{kind:'world'});
  assert.equal(calls.length,1);assert.equal(entries(s,'world').length,1);
  await assert.rejects(run('invite',{kind:'world'}),/额度/);
  assert.equal(calls.length,1);
});
