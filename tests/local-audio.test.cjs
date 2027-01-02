'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./scenario.cjs');
const {Brain}=require('../core/brain');
const {hearClip,describeLevels,waveform}=require('../core/system-sound');
const samples=new Int16Array(128000).fill(100);
const model='backbone-bf16.gguf';

function sound(seconds,...ranges){
  const pcm=new Int16Array(Math.round(16000*seconds));
  for(const [start,end,volume] of ranges){
    for(let i=Math.round(start*16000);i<Math.round(end*16000);i++)pcm[i]=i%2?volume:-volume;
  }
  return pcm;
}

test('短响声和间隔按原始采样测量，不推断有几只动物或叫了几声',()=>{
  const one=sound(5,[2.25,2.45,9000]);
  const original=one.slice();
  assert.match(describeLevels(one),/5 秒.*2\.25 秒.*0\.2 秒.*前后/);
  assert.deepEqual(one,original);
  const two=describeLevels(sound(3,[0.1,0.6,3000],[1.6,2.1,6000]));
  assert.match(two,/2 段.*间隔约 1 秒/);
  assert.doesNotMatch(two,/只|叫声|两次/);
  assert.doesNotMatch(describeLevels(sound(2,[0,0.95,1000],[1,2,1000])),/2 段/);
});

test('辨别平稳、变响、减弱和中间突出，极短及安静片段不猜节奏',()=>{
  assert.match(describeLevels(sound(5,[0,5,8000])),/5 秒.*平稳/);
  assert.match(describeLevels(sound(3,[0,1,1000],[1,2,3000],[2,3,7000])),/后段.*响/);
  assert.match(describeLevels(sound(3,[0,1,7000],[1,2,3000],[2,3,1000])),/后段.*轻/);
  assert.match(describeLevels(sound(4,[0,1.5,1600],[1.5,2.5,10000],[2.5,4,1200])),/中间.*响/);
  assert.match(describeLevels(sound(2)),/很轻|安静/);
  assert.match(describeLevels(sound(0.03,[0,0.03,10000])),/太短/);
});

test('背景有声时也能测到重复的强音，不把不规则间隔当作稳定节拍',()=>{
  const pattern=starts=>describeLevels(sound(5,[0,5,1000],...starts.map(t=>[t,t+0.15,10000])));
  assert.match(pattern([0.5,1.5,2.5,3.5,4.5]),/5 段.*每 1 秒.*均匀/);
  assert.doesNotMatch(pattern([0.5,1.5,2.5]),/均匀/);
  assert.doesNotMatch(pattern([0.5,1.5,3.2,4.5]),/均匀/);
});

test('短片只给本机模型补零，测量保留真实时长，所有来源都不能超过八秒',async t=>{
  const {s,brain}=setup(t);
  const pcm=sound(5,[2.25,2.45,8000]);
  const uploads=[];
  t.mock.method(brain,'hearLocal',async(port,model,content)=>{
    uploads.push(Buffer.from(content[1].input_audio.data,'base64'));
    return {reply:'狗叫声'};
  });
  for(const web of [true,false]){
    const result=await hearClip(s,brain,pcm,()=>true,()=>true,web,!web);
    assert.equal(result.reply,'狗叫声');
    assert.match(result.levels,/5 秒.*2\.25 秒/);
  }
  assert.equal(uploads.length,2);
  for(const wav of uploads) {
    assert.equal(wav.length,256044);
    assert.equal(wav.readUInt32LE(40),256000);
    assert.deepEqual(wav.subarray(44,160044),Buffer.from(pcm.buffer));
    assert.ok(wav.subarray(160044).every(v=>v===0));
  }
  assert.equal(waveform(pcm,{allowShort:true}).length,160044);
  assert.throws(()=>waveform(pcm),/8 秒/);
  for(const input of [new Int16Array(0),new Int16Array(128001),new Uint16Array(100)])assert.throws(()=>waveform(input,{allowShort:true,pad:true}),/8 秒/);
});

test('听音邀请由孩子选择，安静时和无关话题不额外提示',t=>{
  const {s}=fixture(t);
  const {soundHint}=require('../core/system-sound');
  const {capabilityLines}=require('../core/capabilities');
  const now=new Date();
  const hints=text=>capabilityLines(s,now,{text}).join('\n');
  assert.match(hints('我录了一段雨声'),/MP3\/WAV.*另发文字/);
  assert.match(hints('我录了一段雨声'),/也可以不听/);
  assert.doesNotMatch(hints('今天吃过饭了吗'),/MP3|能不能听/);
  s.soundLevel={level:'安静',at:+now};
  assert.doesNotMatch(soundHint(s,now),/好奇/);
  s.soundLevel.level='较响';
  assert.match(soundHint(s,now),/也可以不问.*拒绝/);
});
const models=()=>Response.json({data:[{id:model}]});
const answer=(text,finish_reason='stop')=>Response.json({choices:[{message:{content:text},finish_reason}]});

function setup(t){
  const {s}=fixture(t);
  s.settings.audio={mode:'midasheng',port:8080};
  s.settings.providers=[];
  const brain=new Brain(s);
  t.mock.method(brain,'chat',()=>assert.fail('不应转给聊天服务'));
  const listen=(confirm=()=>true,visible=()=>true,web=false)=>hearClip(s,brain,samples,confirm,visible,web);
  return {s,brain,listen};
}

test('两种声音来源都能独立在本机识别，不需要聊天服务和钥匙',async t=>{
  const {s,listen}=setup(t);
  const requests=[];
  t.mock.method(global,'fetch',async(url,opts)=>{
    requests.push({url,opts});
    return opts.body?answer(' 一只小狗在叫。 '):models();
  });
  for(const web of [false,true]){
    const result=await listen(target=>{
      assert.equal(target.host,'127.0.0.1:8080');
      assert.equal(target.model,model);
      assert.equal(target.local,true);
      return true;
    },()=>true,web);
    assert.equal(result.reply,'一只小狗在叫。');
    assert.equal(result.local,true);
  }
  assert.equal(requests.length,4);
  for(const {url,opts} of requests){
    assert.equal(opts.redirect,'error');
    assert.equal(new Headers(opts.headers).has('authorization'),false);
    assert.equal(url,'http://127.0.0.1:8080/v1/'+(opts.body?'chat/completions':'models'));
    if(!opts.body)continue;
    const body=JSON.parse(opts.body);
    assert.equal(body.model,model);
    assert.equal(body.temperature,0);
    assert.equal(body.stream,false);
    assert.equal(body.messages.length,1);
    const parts=body.messages[0].content;
    assert.deepEqual(parts.map(p=>p.type),['text','input_audio']);
    assert.equal(parts[1].input_audio.format,'wav');
    const wav=Buffer.from(parts[1].input_audio.data,'base64');
    assert.equal(wav.length,256044);
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.doesNotMatch(opts.body,/想看看鸟儿|https?:\/\//);
  }
  assert.equal(s.settings.active,'fake');
});

test('取消、换端口、非法配置和错误的本机服务都不能收到录音',async t=>{
  const {s,listen,brain}=setup(t);
  const request=t.mock.method(global,'fetch',async()=>Response.json({data:[{id:'other'}]}));
  assert.equal((await listen(()=>false)).canceled,true);
  await assert.rejects(listen(()=>{s.settings.audio.port=9999;return true;}),/变更/);
  for(const port of [0,-1,65536,'8080@other.test',1.2]){
    s.settings.audio.port=port;
    await assert.rejects(listen(),/端口|设置/);
  }
  assert.equal(request.mock.callCount(),0);
  s.settings.audio.port=8080;
  await assert.rejects(listen(),/模型|MiDasheng/);
  assert.equal(request.mock.callCount(),1);
  assert.ok(!request.mock.calls[0].arguments[1].body);
  request.mock.mockImplementation(async()=>{s.settings.audio.mode='chat';return models();});
  await assert.rejects(listen(),/变更/);
  assert.equal(request.mock.callCount(),2);
  assert.equal(brain.chat.mock.callCount(),0);
});

test('本机服务未启动、端口异常或返回非 JSON 时，不暴露错误正文，不传片段',async t=>{
  const {s,listen,brain}=setup(t);
  const request=t.mock.method(global,'fetch',async()=>{throw Error('私密错误');});
  await assert.rejects(listen(),/start-server\.bat/);
  request.mock.mockImplementation(async()=>new Response('私密错误'));
  await assert.rejects(listen(),/未发送音频/);
  s.settings.audio.mode='unexpected';
  await assert.rejects(listen(),/端口/);
  assert.equal(request.mock.callCount(),2);
  assert.ok(request.mock.calls.every(c=>!c.arguments[1].body));
  assert.equal(brain.chat.mock.callCount(),0);
});

test('本机识别失败不改投，隐藏或截断时不显示内容',async t=>{
  const {listen,brain}=setup(t);
  let visible=true;
  const queue=[new Response('私密错误',{status:503}),answer('NO_AUDIO'),answer('半句话','length'),answer('过期原话')];
  const request=t.mock.method(global,'fetch',async(url,opts)=>{
    if(!opts.body)return models();
    if(queue.length===1)visible=false;
    return queue.shift();
  });
  await assert.rejects(listen(),e=>/503/.test(e.message)&&!e.message.includes('私密'));
  await assert.rejects(listen(),/听音|识别/);
  await assert.rejects(listen(),/截断/);
  await assert.rejects(listen(()=>true,()=>visible),/已发送.*未显示/);
  assert.equal(request.mock.callCount(),8);
  assert.equal(brain.chat.mock.callCount(),0);
});
