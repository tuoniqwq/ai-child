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
