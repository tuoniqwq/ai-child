const test=require('node:test');
const assert=require('node:assert/strict');
const {localClockAnswer,localClockReading}=require('../core/util');
const {localReminder}=require('../core/reminder-time');
const {startReminderLoop}=require('../core/reminders');
const {soundHint,hearClip,waveform}=require('../core/system-sound');
const {buildSystemPrompt,buildProactivePrompt,buildDrawTopicPrompt}=require('../core/prompt');

test('问几点、问时段、带名字问时间都读本机，出行安排和外地时间不拦截',()=>{
  const now=new Date(2026,11,20,15,44);
  for (const text of ['小夏，你看现在都几点了？','你知道现在是上午还是晚上吗？','现在白天还是黑夜','现在几点几分','你那边几点啦','现在是晚上吗','现在的时间是什么？']) {
    assert.match(localClockAnswer(text,now,null,'小夏'),/15:44（下午3点44分）/,text);
  }
  for (const text of ['你觉得现在几点出发合适？','纽约现在几点','明天上午还是晚上见面','早上好','现在提醒我喝水']) {
    assert.equal(localClockAnswer(text,now),'');
  }
  for (const [h,p] of [[0,'凌晨0点'],[5,'早上5点'],[10,'上午10点'],[12,'中午12点'],[13,'下午1点'],[17,'傍晚5点'],[18,'晚上6点'],[23,'晚上11点']]) {
    assert.ok(localClockReading(new Date(2026,11,20,h)).includes(p));
  }
});

test('长人设裁剪、主动消息和绘画配文保留当下时段，音量过期后不再沿用',()=>{
  const now=new Date(2026,11,20,21,30);
  const store={persona:{name:'小夏',traits:[],selfNote:'甲'.repeat(3000)},settings:{prompt:{maxChars:1200}},
    history:{messages:[]},emotion:{},memory:{facts:[]},soundLevel:{at:+now,level:'安静'}};
  const chat=buildSystemPrompt(store,'现在呢',{now});
  assert.ok(chat.startsWith('【现在的本地时间】21:30（晚上9点30分）'));
  assert.ok(chat.length<=1200);
  const proactive=buildProactivePrompt(store,now,[]);
  assert.match(proactive,/晚上9点30分/);
  assert.match(proactive,/电脑播放音量：安静/);
  assert.match(buildDrawTopicPrompt(store,now),/晚上9点30分/);
  assert.equal(soundHint(store,new Date(+now+16000)),'');
  assert.equal(soundHint(store,new Date(+now-1)),'');
});

test('本机提醒按秒、半小时、中文钟点、跨年和次日计算，其他对话不误建',()=>{
  const now=new Date(2026,11,31,23,59,55);
  for(const [q,delay] of [['10秒后提醒我喝水',10],['提醒我在半小时后喝水',1800],['请你五分钟后提醒我喝水',300],['一小时后提醒我喝水',3600]]) {
    assert.deepEqual(localReminder(q,now),{text:'喝水',dueAt:new Date(+now+delay*1000).toISOString()});
  }
  for (const [q,h,m] of [['明天上午九点半提醒我出发',9,30],['提醒我明天下午三点一刻出发',15,15],['06:15叫我起床',6,15],['明晚八点提醒我关窗',20,0]]) {
    assert.equal(localReminder(q,now)?.dueAt,new Date(2027,0,1,h,m).toISOString(),q);
  }
  assert.ok(localReminder('今天下午两点提醒我喝水',now).error);
  assert.ok(localReminder('提醒我明天25:00出门',now).error);
  for(const text of ['你还记得明天要干什么吗','不要十分钟后提醒我喝水','每天下午两点提醒我睡觉','明天上午九点我出发','提醒我去喝水','提醒功能坏了吗']) {
    assert.equal(localReminder(text,now),null,text);
  }
});

test('勿扰结束后补发，已完成或已有回执的提醒不重复发',()=>{
  const now=new Date(), item={id:'one',dueAt:new Date(+now-1).toISOString()};
  const store={settings:{quiet:{enabled:true,from:now.getHours(),to:(now.getHours()+2)%24}},
    reminders:{items:[item,{...item,done:true}]},saveReminders(){}};
  let seen=0;
  const stop=startReminderLoop(store,()=>{seen++;},()=>{});
  try {
    stop.checkNow();assert.equal(seen,0);
    store.settings.quiet.enabled=false;
    stop.checkNow();stop.checkNow();assert.equal(seen,1);
  } finally {stop();}
});

test('录音格式固定，未确认、接收方变更及非法片段均不能上传；只发送本次的音频',async()=>{
  const p={id:'demo',model:'fixture',baseUrl:'https://example.invalid/v1'};
  const store={settings:{active:p.id},getProvider:()=>p};
  const samples=new Int16Array(128000);
  samples[0]=123;
  const wav=waveform(samples);
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readInt16LE(44),123);
  let calls=0;
  const brain={isUsable:()=>true,chat:async (m,s,opts)=>{
    calls++;
    assert.equal(opts.onlyPreferred,true);assert.equal(opts.providerId,p.id);
    assert.equal(m.length,1);assert.equal(m[0].content[1].input_audio.format,'wav');
    return {reply:'声音'};
  }};
  assert.ok((await hearClip(store,brain,samples,()=>false)).canceled);
  await assert.rejects(hearClip(store,brain,samples,()=>{p.model='changed';return true;}),/变更/);
  await assert.rejects(hearClip(store,brain,new Int16Array(16),()=>true),/8 秒/);
  assert.equal(calls,0);
  assert.equal((await hearClip(store,brain,samples,()=>true)).reply,'声音');
  assert.equal(calls,1);
});
