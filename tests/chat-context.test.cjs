const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { localClockAnswer } = require('../core/util');
const { buildSystemPrompt, buildProactivePrompt } = require('../core/prompt');
const { recentArtwork, looksLikeDrawAsk } = require('../core/image');
const { listHistoryMonths, readHistoryPage } = require('../core/historyview');

function workspace(t) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'child-context-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return new MemoryStore(folder);
}
test('普通、增强和主动对话都知道内置形象，短窗口里也不靠旧记忆猜长相',t=>{
  const s=workspace(t),now=new Date(2026,11,30,16);
  s.settings.avatar.style='pixel';
  s.settings.prompt.maxChars=1200;
  s.persona.selfNote='从前不清楚自己的样子。'.repeat(150);
  s.emotion.mood='好奇';s.emotion.moodAt=now.toISOString();
  for(const basic of [true,false]){
    const prompt=buildSystemPrompt(s,'午饭吃过了',{now,basic});
    assert.ok(prompt.length<=1200);
    assert.match(prompt,/棕色.*绿芽.*黄色连帽衫/);
    assert.match(prompt,/表情.*好奇.*睁着大眼睛/);
    assert.match(prompt,/蓝色小鸟/);
  }
  assert.match(buildProactivePrompt(s,now,[]),/绿芽/);
  const p=buildSystemPrompt(s,'你长什么样，背的是什么？',{now});
  assert.match(p,/斜挎包/);assert.match(p,/小鸟/);
  assert.match(p,/半身/);
});

test('自定义图只说明来源，关闭窗口和某个表情回退内置时分别处理',t=>{
  const s=workspace(t);
  s.settings.avatar.style='auto';s.settings.pet.enabled=false;
  const ask=()=>buildSystemPrompt(s,'你的头像是什么样子？');
  s.avatarSnapshot=()=>({expression:'thinking',fromUser:true,dataUrl:'秘密图片',file:'秘密路径'});
  const custom=ask();
  assert.match(custom,/聊天头像当前用自定义图片/);
  assert.doesNotMatch(custom,/秘密|桌面全身|托着下巴/);
  s.avatarSnapshot=()=>({expression:'thinking',fromUser:false});
  assert.match(ask(),/聊天半身.*思考（托着下巴）/);
  s.settings.avatar.enabled=false;
  assert.match(ask(),/均已关闭/);
  assert.doesNotMatch(ask(),/托着下巴/);
});

test('自画像参考小屋形象，别人的画像和孩子自己选择的画题不变',()=>{
  const {portraitSubject}=require('../core/avatar');
  const {drawSubject}=require('../core/image');
  for(const text of ['画一张自画像','画你自己','画一下你的样子']){
    assert.match(portraitSubject(drawSubject(text)),/绿芽.*黄色连帽衫.*斜挎包/);
  }
  for(const subject of ['我的自画像','梵高的自画像','你自己想画的东西','你的朋友','小鸟','',undefined]){
    assert.equal(portraitSubject(subject),subject);
  }
});

test('跨午夜按真实间隔计时，并保留用户原话',t=>{
  const s=workspace(t), now=new Date(2026,11,9,0,7), last=new Date(2026,11,8,23,58).toISOString();
  s.history.messages=[{role:'user',content:'今天有月亮',time:last},{role:'assistant',content:'记下了',time:last},{role:'user',content:'我们多久没聊了？',time:now.toISOString()}];
  s.emotion.lastInteraction=last;
  assert.match(localClockAnswer('我们多久没聊了？',now,last),/23:58，.*9 分钟/);
  assert.match(localClockAnswer('现在几点？',now,last),/00:07/);
  assert.match(localClockAnswer('我们多久没聊了？',now,'bad'),/没有可靠/);
  assert.equal(localClockAnswer('现在几点出发更好？',now,last),'');
  const request=s.buildMessages(buildSystemPrompt(s,'',{now,previousInteraction:last}),now);
  assert.match(request[0].content,/昨天 2026-12-08 23:58/);
  assert.match(request[0].content,/UTC[+-]/);assert.match(request[0].content,/倒数3/);
  assert.equal(request.at(-1).content,'我们多久没聊了？');
  assert.match(buildProactivePrompt(s,now,[]),/2026-12-08 23:58 养育者/);
});
test('自己的画与用户传入的图分开查找，询问作品不会再画一张',()=>{
  const own={role:'assistant',image:'图片/像素画-01.png',content:'小鸟'}, user={role:'user',image:'图片/看-02.png'};
  assert.equal(recentArtwork('你刚才画了什么？',[own,user]),own);
  assert.equal(recentArtwork('这张图里有什么？',[own,user]),null);
  assert.equal(recentArtwork('背景什么颜色？',[own]),own);
  assert.equal(looksLikeDrawAsk('帮我画一只小鸟'),true);
  assert.equal(looksLikeDrawAsk('你给我画的是什么？'),false);
});
test('按月翻页能看到归档与近期的原话，哈希相同的同一条只显示一次',async t=>{
  const s=workspace(t);
  const records=Array.from({length:70},(_,i)=>({role:i%2?'assistant':'user',archiveId:'demo'+i,content:'记录'+i+'\n下一行',time:'2022-01-03T11:00:00Z'}));
  records[4].image='图片/像素画-旧.png';
  s._archive(records);
  s.history.messages=records.slice(-3);
  assert.deepEqual(await listHistoryMonths(s),['2022-01']);
  let cursor=null, all=[];
  do {
    const page=await readHistoryPage(s,'2022-01',cursor,9);
    all=[...page.messages,...all];cursor=page.nextCursor;
  } while(cursor);
  assert.deepEqual(all.map(m=>m.content),records.map(m=>m.content));
  assert.equal(all[4].image,records[4].image);
  await assert.rejects(readHistoryPage(s,'无效'));
});
