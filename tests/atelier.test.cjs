'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,offline,clock,iso}=require('./scenario.cjs');
const {MemoryStore}=require('../core/memory');
const desk=require('../core/atelier');
const {reflectLife}=require('../core/life');
const {createAtelier}=require('../ipc/atelier');
const write=(s,kind,props={})=>desk.accept(s,desk.offer(s,clock,kind),
  {kind,title:'风中的岛',text:'岛上的猫学会了划船',choice:'分享',...props},clock);
const rows=(s,k)=>desk.view(s,clock).rows.filter(r=>r.kind===k);
test('小世界允许留白、仅自己保留、暂停和重拾，不向聊天泄露私人页',t=>{
  const {s}=fixture(t);
  assert.ok(!write(s,'world',{choice:'跳过'}));
  write(s,'world',{choice:'自己留着',place:'月港',resident:'绿猫'});
  assert.deepEqual(rows(s,'world'),[]);assert.doesNotMatch(desk.hint(s,'你的小世界',clock).join(''),/月港|绿猫/);
  write(s,'world',{text:'第一场雨',place:'雨港',resident:'小船长'});
  write(s,'world',{choice:'放下'});assert.equal(desk.view(s,clock).resting,true);
  assert.ok(!write(s,'world',{text:'不能强行接着写'}));
  write(s,'world',{choice:'重拾',text:'我回港看船'});assert.equal(rows(s,'world').length,2);
  assert.equal(rows(new MemoryStore(s.dir),'world').length,2);
});
test('成长树只展示有记录的变化，作息按不同日子合并，相同时段只给建议',t=>{
  const {s}=fixture(t);
  s.emotion.life={interests:[{text:'海鸟',time:iso(-24),rested:true},{text:'未来',time:iso(1)}],
    roomChoices:[{id:'table',time:iso(-24)},{id:'table',time:iso(-24)}]};
  assert.equal(desk.view(s,clock).tree.length,1);
  assert.equal(desk.view(s,clock).rhythm.length,0);
  s.emotion.life.roomChoices.push({id:'table',time:iso(-48)});
  assert.equal(desk.view(s,clock).rhythm[0].days,2);
  s.settings.comfort.flags.room=false;
  assert.deepEqual(desk.view(s,clock).rhythm,[]);
});
test('独处复用单次调用，模型不能写书、替用户标记地图或打开关闭的功能',async t=>{
  const {s}=fixture(t);
  const {brain,calls}=offline(t,s,{thought:'构思中',creation:{kind:'world',choice:'分享',title:'风岛',text:'有一座灯塔'}});
  await reflectLife(s,brain,clock);
  assert.equal(calls.length,1);assert.equal(rows(s,'world').length,1);
  for(const kind of ['book','travel','movie','__proto__'])
    assert.ok(!desk.accept(s,desk.offer(s,clock),{kind,title:'假',choice:'分享',text:'假'},clock));
  const pending=desk.offer(s,clock);
  desk.change(s,'pause',{kind:'world',paused:true},clock);
  assert.ok(!desk.accept(s,pending,{kind:'world',title:'风岛',choice:'分享',text:'第二章'},clock));
  assert.doesNotMatch(desk.offer(s,clock).prompt,/风岛/);
});
test('选展只认当轮提供的已分享作品，音乐只保存本机生成的短曲',t=>{
  const {s}=fixture(t);
  const image='图片/像素画-a.png';
  const fs=require('node:fs'),path=require('node:path');
  fs.mkdirSync(path.join(s.dir,'图片'),{recursive:true});
  fs.writeFileSync(path.join(s.dir,image),'fixture');
  s.history.messages.push({role:'assistant',time:iso(-2),image,drawingSubject:'海鸥'},
    {role:'assistant',time:iso(-1),image:'图片/像素画-b.png',localOnly:true,drawingSubject:'私密'});
  const offer=desk.offer(s,clock,'gallery');
  assert.doesNotMatch(offer.prompt,/私密|\.png/);
  assert.ok(!write(s,'gallery',{pick:2}));write(s,'gallery',{pick:1});
  assert.equal(rows(s,'gallery')[0].image,image);
  assert.equal(desk.view(s,clock).works,0);
  assert.doesNotMatch(desk.offer(s,clock).prompt,/海鸥/);
  write(s,'music',{mood:'轻快',notes:[10000]});
  const tune=rows(s,'music')[0];
  assert.ok(tune.notes.length>=8 && tune.notes.every(n=>n>=0&&n<24));
  assert.deepEqual(rows(new MemoryStore(s.dir),'music')[0].notes,tune.notes);
});
test('本机地图与合写正文不进入独处，收藏能放下，疑问保留前后的变化',t=>{
  const {s}=fixture(t);
  desk.change(s,'pin',{title:'雪山',text:'私密游记',x:24,y:60},clock);
  assert.throws(()=>desk.change(s,'pin',{title:'海',x:-1,y:0},clock));
  desk.change(s,'page',{text:'私密手稿'},clock);
  assert.doesNotMatch(desk.offer(s,clock).prompt,/私密/);
  assert.match(desk.offer(s,clock,'book').prompt,/私密手稿/);
  write(s,'book',{text:'第二段'});assert.deepEqual(rows(s,'book').map(p=>p.author),['user','child']);
  write(s,'collection',{title:'雾蓝'});write(s,'collection',{title:'雾蓝',choice:'放下'});
  assert.ok(rows(s,'collection')[0].rested);
  write(s,'doubt',{title:'鸟为什么会飞？'});write(s,'doubt',{title:'鸟为什么会飞？',choice:'想通了',text:'我的新猜想'});
  assert.equal(rows(s,'doubt')[0].answer,'我的新猜想');
});
test('礼物须由孩子选择送出，拆开以前不把正文交给窗口，写盘失败保留原件',t=>{
  const {s}=fixture(t);
  write(s,'gift',{text:'装着星星',choice:'自己留着'});
  assert.doesNotMatch(JSON.stringify(desk.view(s,clock)),/装着星星/);
  desk.accept(s,desk.offer(s,clock),{kind:'gift',choice:'送出'},clock);const [gift]=rows(s,'gift');
  assert.ok(!gift.text && !gift.title);
  const mock=t.mock.method(s,'_save',()=>{throw Error('写盘失败')});
  assert.throws(()=>desk.change(s,'open',{id:gift.id},clock));
  assert.ok(!rows(s,'gift')[0].text);mock.mock.restore();
  desk.change(s,'open',{id:gift.id},clock);assert.equal(rows(s,'gift')[0].text,'装着星星');
});
test('单次邀请经确认且限定接收方，取消、退场和停用后不能落盘',async t=>{
  const {s}=fixture(t);
  let mode='cancel',active=true;
  const {brain,calls}=offline(t,s,()=>{
    if(mode==='late')active=false;
    return {kind:'world',title:'风岛',choice:'分享',text:'日出'};
  });
  const run=createAtelier({store:s,brain,confirm:async()=>mode!=='cancel'});
  await run('invite',{kind:'world'},()=>active);assert.equal(calls.length,0);
  mode='late';await run('invite',{kind:'world'},()=>active);assert.equal(rows(s,'world').length,0);
  active=true;mode='ok';await run('invite',{kind:'world'},()=>active);
  assert.equal(rows(s,'world').length,1);
  s.settings.comfort.flags.growth=false;
  await assert.rejects(run('invite',{kind:'world'},()=>true));assert.equal(calls.length,2);
});

test('私藏的一页只在本机，之后明确选择公开才进入故事，礼物只通知有无',t=>{
  const {s}=fixture(t);
  write(s,'world',{choice:'自己留着',text:'山背面的秘密'});
  assert.doesNotMatch(desk.offer(s,clock).prompt,/山背面/);
  write(s,'world',{choice:'公开上一页'});
  assert.equal(rows(s,'world')[0].text,'山背面的秘密');
  write(s,'gift',{choice:'自己留着'});assert.equal(desk.unread(s,clock),false);
  write(s,'gift',{choice:'送出'});assert.equal(desk.unread(s,clock),true);
  desk.change(s,'open',{id:rows(s,'gift')[0].id},clock);assert.equal(desk.unread(s,clock),false);
});
test('旅行地图只推荐普通聊天里的主题，不直接复制对话、不自动插旗',t=>{
  const {s}=fixture(t);
  s.history.messages=[{role:'user',time:iso(-4),content:'想聊聊杭州的月亮'},
    {role:'user',time:iso(-3),content:'东京',localOnly:true},
    {role:'assistant',time:iso(-1),content:'北京的花盆',fileOrigin:'local'}];
  const v=desk.view(s,clock);
  assert.ok(v.stops.includes('杭州')&&v.stops.includes('星空'));
  assert.doesNotMatch(JSON.stringify(v.stops),/东京|北京|花盆|想聊聊/);
  assert.deepEqual(rows(s,'travel'),[]);
  desk.change(s,'pause',{kind:'travel',paused:true},clock);
  assert.deepEqual(desk.view(s,clock).stops,[]);
});
test('模型不能主动读取书稿或选出历史里不存在的图，过期页面不能改写新稿',t=>{
  const {s}=fixture(t),v=desk.view(s,clock);
  desk.change(s,'page',{rev:v.rev,text:'第一页'},clock);
  assert.throws(()=>desk.change(s,'page',{rev:v.rev,text:'乱序到达'},clock));
  assert.deepEqual(rows(s,'book').map(r=>r.text),['第一页']);
  assert.doesNotMatch(desk.offer(s,clock).prompt,/第一页/);
  assert.ok(!write(s,'gallery',{pick:1}));
});
test('设置切换或确认框期间暂停，不发送之前准备的内容',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  const run=createAtelier({store:s,brain,confirm:async()=>{s.settings={...s.settings};return true;}});
  assert.ok((await run('invite',{kind:'world'})).cancelled);
  assert.equal(calls.length,0);
});
test('暂停全部创作时独处照常进行，不能偷填一份礼物',async t=>{
  const {s}=fixture(t);
  for(const kind of desk.kinds)desk.change(s,'pause',{kind,paused:true},clock);
  const {brain,calls}=offline(t,s,{thought:'想看看窗外',creation:{kind:'gift',title:'花',text:'一朵花',choice:'送出'}});
  await reflectLife(s,brain,clock);
  assert.equal(calls.length,1);
  assert.doesNotMatch(JSON.stringify(calls),/creation|送礼必须/);
  assert.equal(s.emotion.life.thought.text,'想看看窗外');
  assert.equal(desk.state(s).rows.length,0);
});
test('手稿保留分段，超长时不截断保存，重启后能从原位置继续',t=>{
  const {s}=fixture(t);
  desk.change(s,'page',{text:'第一页\n\n再往前走'},clock);
  assert.throws(()=>desk.change(s,'page',{text:'字'.repeat(801)},clock),/800/);
  assert.deepEqual(rows(new MemoryStore(s.dir),'book').map(x=>x.text),['第一页\n\n再往前走']);
});
test('没有增强额度或服务商暂停，邀请不发出请求',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  const run=createAtelier({store:s,brain,confirm:async()=>true});
  Object.assign(s.settings.comfort,{limited:true,budget:0});
  await assert.rejects(run('invite',{kind:'world'}),/额度/);
  s.settings.comfort.limited=false;s.settings.routes.chat=[];
  await assert.rejects(run('invite',{kind:'book'}),/服务/);
  assert.equal(calls.length,0);
});
test('放映室拒绝未知格式和超限帧，关闭看图不会退到文字服务',async t=>{
  const {s}=fixture(t),{brain,calls}=offline(t,s,{});
  const run=createAtelier({store:s,brain,confirm:async()=>true});
  await assert.rejects(run('frame',{frame:'bad'}),/看图/);
  s.settings.image={vision:true};
  for(const frame of ['data:image/jpeg;base64,AA==','x'.repeat(1600001)])
    await assert.rejects(run('frame',{frame}),/一帧/);
  assert.equal(calls.length,0);
});
