'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,clock}=require('./scenario.cjs');
const {buildSystemPrompt}=require('../core/prompt');
const kit=require('../core/house');
const web=require('../core/web');
const {readAudio}=require('../core/web-audio');
const {lastTurn,undoTurn}=require('../core/undo-turn');

test('听音拒绝把工具标记、无音频标记当成听到的内容，正常听不清仍如实显示',async t=>{
  const {s}=fixture(t);
  const {hearClip}=require('../core/system-sound');
  const samples=new Int16Array(128000);
  let reply;
  const listen=()=>hearClip(s,{isUsable:()=>true,chat:async()=>({reply})},samples,()=>true);
  for(reply of ['<｜DSML｜ calls>\n<｜DSML｜ invoke name="tool">','<tool_call>{}</tool_call>','NO_AUDIO',' NO_AUDIO。']){
    await assert.rejects(listen(),/音频输入/);
  }
  reply='有轻微杂音，没听清。';
  assert.equal((await listen()).reply,reply);
});

test('像素画只选了已停用的服务时，能力说明不能说可以继续画',t=>{
  const {s}=fixture(t);
  s.settings.providers.push({...s.settings.providers[0],id:'art',disabled:true});
  s.settings.routes.pixel=['art'];
  s.settings.image={enabled:true,drawMode:'pixel',vision:true,autonomous:true,maxPerDay:2};
  const status=()=>require('../core/capabilities').capabilityLines(s,clock,{question:true,text:'你会画图吗？'}).join('\n');
  assert.match(status(),/像素画暂停中/);
  assert.doesNotMatch(status(),/主动画图今日剩|共创看图已开/);
  s.settings.providers[1].disabled=false;
  assert.match(status(),/像素画256/);
});

test('家具用途在单问和本机房间判断中都能回答，现实物品不混进小屋',t=>{
  const {s}=fixture(t);
  const {localRoomAnswer}=require('../core/room');
  s.workshopRoom={coins:13,items:[],house:{extra:[{id:'scope'}],places:{scope:{space:'store'}},decor:{}}};
  assert.match(localRoomAnswer('望远镜有什么用？',s.workshopRoom),/收纳箱.*看天空/);
  const r=require('../core/intent').propose(s,{action:'room'},'你小屋的望远镜能干嘛？','',clock);
  assert.match(r.reply,/收纳箱.*看天空/);
  assert.doesNotMatch(r.reply,/家具价格/);
  assert.doesNotMatch(buildSystemPrompt(s,'我的沙发坏了，你觉得怎么修？',{now:clock,basic:true}),/软沙发|【小屋】/);
  assert.equal(localRoomAnswer('你喜欢望远镜吗？',s.workshopRoom),'');
});

test('画图指定一家就不改投，暂停后不借用聊天服务，图片仍按单独的授权',t=>{
  const {s}=fixture(t);
  const {pixelProvider}=require('../core/recipients').createRecipients(s);
  s.settings.providers.push({...s.settings.providers[0],id:'art'});
  s.settings.routes.pixel=['art'];
  assert.equal(pixelProvider().id,'art');
  assert.equal(pixelProvider({target:{providerId:'fake'}}).id,'fake');
  s.settings.providers[1].disabled=true;
  assert.equal(pixelProvider(),null);
  s.settings.routes.pixel=[];
  assert.equal(pixelProvider(),null);
  delete s.settings.routes.pixel;
  assert.equal(pixelProvider().id,'fake');
});

test('网页录音只跟随 audio 内的音源，每个新来源单独确认，拒绝后不请求',async t=>{
  const calls=[],asked=[];
  const wav=require('../core/system-sound').waveform(new Int16Array(128000));
  const page='<script>"<audio src=/false>"</script><video><source src="/wrong"></video>'+
    '<audio controls><source type="audio/ogg" src="/wrong.ogg"><source src="//cdn.example.org/talk.wav?a=1&amp;b=2"></audio>';
  t.mock.method(web,'fetchLimited',async (url,opts)=>{
    calls.push(url);
    assert.equal(opts.allowPrivate,undefined);
    assert.ok(opts.maxBytes<=1024*1024);
    const html=calls.length===1;
    return {finalUrl:url,buf:html?Buffer.from(page):wav,res:{headers:new Headers({'content-type':html?'text/html':'audio/wav'})}};
  });
  const ask=async origin=>{asked.push(origin);return true;};
  const url='https://example.org/episode';
  assert.deepEqual((await readAudio(url,ask)).bytes,wav);
  assert.deepEqual(calls,[url,'https://cdn.example.org/talk.wav?a=1&b=2']);
  assert.deepEqual(asked,['https://example.org','https://cdn.example.org']);
  calls.length=0;
  await assert.rejects(readAudio(url,origin=>origin==='https://example.org'),/取消/);
  await assert.rejects(readAudio('http://127.0.0.1/test.wav',ask),/内网/);
  assert.deepEqual(calls,[url]);
});

test('网页音频拒绝伪装文件，授权撤回后不交付',async t=>{
  const controller=new AbortController();
  t.mock.method(web,'fetchLimited',async url=>({finalUrl:url,buf:Buffer.from('not audio'),res:{headers:new Headers({'content-type':'audio/mpeg'})}}));
  await assert.rejects(readAudio('https://example.org/clip',()=>true),/MP3/);
  await assert.rejects(readAudio('https://example.org/clip',()=>{controller.abort();return true;},controller.signal),/abort|取消/i);
});
test('网页音频在联网关闭、站点取消、授权变更时不会发送',async t=>{
  const {s}=fixture(t),handlers={};
  let approved=false,reads=0,sent=0;
  const win=Object.assign(new (require('node:events').EventEmitter)(),{isVisible:()=>true,isMinimized:()=>false,isDestroyed:()=>false});
  const website=require('../ipc/web').createWeb({store:s,askBox:async()=>({response:approved?0:1})});
  require('../ipc/sound').registerSound({store:s,web:website,getWin:()=>win,session:{setDisplayMediaRequestHandler(){}},
    handleIPC:(k,fn)=>{handlers[k]=fn;},brain:{isUsable:()=>true,chat:async()=>{sent++;return {reply:'收到'};}},
    dialog:{showMessageBox:async()=>({response:0})}});
  const samples=new Int16Array(128000);
  t.mock.method(web,'fetchLimited',async url=>{
    reads++;
    return {finalUrl:url,buf:require('../core/system-sound').waveform(samples),res:{headers:new Headers()}};
  });
  const read=()=>handlers['web-sound']({},'https://example.org/voice');
  s.settings.web.enabled=false;
  await assert.rejects(read(),/上网/);
  s.settings.web.enabled=true;
  await assert.rejects(read(),/取消/);
  assert.equal(reads,0);
  approved=true;
  const {id}=await read();
  assert.equal(reads,1);
  website.settingsChanged(true);
  await assert.rejects(handlers['sound-clip']({},samples,id),/授权/);
  assert.equal(sent,0);
  assert.deepEqual(win.eventNames(),[]);
});

test('旧档只选紧随的回复，新版只有图片的发言不回填占位词',async t=>{
  const {s}=fixture(t);
  s.addMessage('user','旧问');
  s.addMessage('assistant','旧答');
  const independent=s.addMessage('assistant','今天看见一只鸟');
  assert.equal(lastTurn(s).preview,'旧答');
  undoTurn(s,lastTurn(s));
  assert.equal(s.history.messages.at(-1),independent);
  await s.addChatMessage('user','（给你看一张图）',{noInputText:true});
  s.addMessage('assistant','主动说话');
  assert.equal(lastTurn(s).text,'');
  assert.deepEqual(lastTurn(s).replies,[]);
});

test('升级前最后一句没有回复，升级后主动发来的消息不属于上一轮',t=>{
  const {s}=fixture(t);
  s.addMessage('user','先让我想想');
  const spontaneous=s.addMessage('assistant','我在看星星',{independent:true});
  const turn=lastTurn(s);
  assert.deepEqual(turn.replies,[]);
  undoTurn(s,turn);
  assert.equal(s.history.messages.at(-1),spontaneous);
});

test('撤回恢复输入、计数和历史，保留主动消息、提醒及附件隐私',async t=>{
  const {s}=fixture(t);
  s.history.messages=[];
  const first=s.addMessage('user','早上好');
  const user=await s.addChatMessage('user','读一下\n\n附件《样例》\n私密内容',{textLength:3,localOnly:true});
  await s.addChatMessage('assistant','读完了',{replyTo:user.archiveId});
  const own=s.addMessage('assistant','我自己想到一件事');
  const turn=lastTurn(s);
  assert.equal(turn.text,'读一下');
  const result=undoTurn(s,turn);
  assert.equal(result.ids.length,2);
  assert.deepEqual(s.history.messages,[first,own]);
  assert.equal(s.history.dailyUsers.count,1);
  assert.equal(s.history.dailyUsers.localOnly,0);
  assert.equal(s.history.userProgress.id,first.archiveId);
  assert.deepEqual(s._loadHistory().messages,[first,own]);
  assert.throws(()=>undoTurn(s,turn),/变化/);
});

test('确认期间来了新消息或保存失败，不能误删',async t=>{
  const {s}=fixture(t);
  const user=await s.addChatMessage('user','想安静一会');
  const old=lastTurn(s);
  await s.addChatMessage('assistant','好',{replyTo:user.archiveId});
  assert.throws(()=>undoTurn(s,old),/变化/);
  const before=structuredClone(s.history);
  t.mock.method(s,'saveEmotion',()=>{throw Error('只读')});
  assert.throws(()=>undoTurn(s,lastTurn(s)),/只读/);
  assert.deepEqual(s.history,before);
  assert.deepEqual(s._loadHistory(),before);
});

test('问家具时能找到第五件以后的物品、真实用途和收纳状态，闲聊不带目录',t=>{
  const {s}=fixture(t);
  s.workshopRoom={coins:13,items:kit.catalog.slice(0,5).map(({id},slot)=>({id,slot})),
    house:{extra:[{id:'scope'},{id:'chess'}],places:{scope:{space:'balcony',x:70,y:80},chess:{space:'store'}},decor:{}}};
  const ask=text=>buildSystemPrompt(s,text,{now:clock,basic:true});
  for(const f of kit.catalog)assert.ok(kit.labels[f.use],f.name);
  assert.match(ask('你的望远镜有什么用？'),/望远镜.*阳台.*看天空/);
  assert.match(ask('你有沙发吗？'),/软沙发.*坐一会儿/);
  s.workshopRoom.house.gifts=[{id:'chess',state:'pending'}];
  assert.match(ask('你的棋桌呢？'),/五子棋桌.*礼物还没拆/);
  assert.match(ask('你有哪些家具？'),/五子棋桌.*收纳箱.*五子棋/);
  assert.match(ask('你有地球仪吗？'),/地球仪.*未拥有.*23.*转转地球仪/);
  assert.doesNotMatch(ask('我家有个地球仪，你家乡在哪？'),/转转地球仪/);
  assert.doesNotMatch(ask('今天很好。'),/看天空|转转地球仪/);
});
