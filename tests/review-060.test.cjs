const test = require('node:test');
const assert = require('node:assert/strict');
const {localClockAnswer} = require('../core/util');
const {buildSystemPrompt} = require('../core/prompt');

const now = new Date(2026,10,14,16,49,54);
const reply = text => localClockAnswer(text,now,null,'小禾');

test('只问本机时间时允许带称呼、铺垫、校时反馈和语气词',()=>{
  for (const q of [
    '孩子,时钟应该已经调好了,你看看现在是几点',
    '小禾，更新完了。你再看一下现在几点几分啦？',
    '时间对了吗？再看看现在是上午还是晚上',
    '小朋友，时间校准好了你看看现在几点了',
    '我刚回来，你看现在几点了？',
    '小禾，你现在看看是几点了？',
    '孩子，你看看现在是几点，别算错了',
    '你再看看时间','我说的是现在几点'
  ]) assert.equal(reply(q),'现在是本地时间 16:49（下午4点49分）。',q);
});

test('保留地点、引文、提醒、日程和复合问题，不把整条消息截成问时',()=>{
  for (const q of [
    '纽约，现在几点了？','我在东京，现在几点？','我想问一下，伦敦现在几点？',
    '翻译这句，现在几点了？','你刚才说的是“现在几点了”吗？',
    '五点提醒我买菜，现在几点了？','时间改了，现在几点出发合适？',
    '给我讲个故事，你看看现在几点了','现在几点，距离六点还有多久？',
    '我刚醒，几点去吃饭？','你看看现在是几点的车','小禾，明天上午还是下午见面？'
  ]) assert.equal(reply(q),'',q);
});

test('包含其他任务的问时在受限上下文里也保留本机时刻，旧记录不能替代当前时间',()=>{
  const s={persona:{traits:[],selfNote:'长'.repeat(2600)},settings:{prompt:{maxChars:1200}},
    history:{messages:[{role:'assistant',content:'上午七点'}]},emotion:{},memory:{facts:[]}};
  const prompt=buildSystemPrompt(s,'现在几点了，离五点还有多长时间？',{now});
  assert.ok(prompt.length<=1200);
  assert.match(prompt,/^【现在的本地时间】16:49（下午4点49分）/);
  assert.match(prompt.slice(prompt.lastIndexOf('【怎么说话】')),/本机现在是 16:49（下午4点49分）/);
});
