'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,quiet}=require('./scenario.cjs');
const {drawingSubject,acceptedDrawing,startProactive,looseWish}=require('../core/proactive');
const {chatReminder}=require('../core/reminder-time');

test('给自己留的画不进入主动分享和小屋候选，单说画吧也不会覆盖孩子的选择',t=>{
  const {s,home}=fixture(t);
  for(const end of ['只留给自己。','我想把这张留给自己。','但我不想发出来。','这张先不分享。','只给自己看。','这次不发给你。','先当草稿吧。',
    '只想自己看看。','我只想自己欣赏。','先存成草稿。','暂时不想给别人看。','这次只让自己看。','别发到聊天里。']){
    const line='我想画一只小鸟，'+end;
    s.addMessage('assistant',line);
    assert.equal(drawingSubject(line),'',line);
    assert.equal(acceptedDrawing(line),'',line);
  }
  assert.deepEqual(home.getWishes().suggestions,[]);
  assert.equal(looseWish(s,clock),undefined);
  assert.equal(drawingSubject('我想画一只小鸟，只留给自己。我决定画一朵花，给你看看。'),'花');
  assert.equal(drawingSubject('我想画一只小鸟，不画背景。'),'小鸟');
  assert.equal(drawingSubject('我想画一只小鸟，你自己留着吧。'),'小鸟');
  assert.equal(drawingSubject('我想画一只小鸟，分享给你。'),'小鸟');
  assert.equal(drawingSubject('我想画一只小鸟，画完想给你看看。'),'小鸟');
});

test('主动选题和回复尊重带引号的沉默标记，不吞掉讨论单词的正常消息',async t=>{
  const {s}=fixture(t),sent=[];
  let plan='',reply='',calls=0;
  const loop=startProactive(s,{hasUsable:()=>true,chat:async()=>{calls++;return {reply};}},
    text=>sent.push(text),quiet,{planContact:async()=>plan});
  t.after(()=>loop.stop());
  for(const value of ['“SILENT”','**SILENT**','"SILENT"。','（SILENT）','[SILENT]','「silent。」']){
    s.emotion.lastProactiveTry=null;
    plan=value;reply='本轮不该生成内容';
    const before=calls;
    await loop.tickNow();
    assert.equal(calls,before,value);
    s.emotion.lastProactiveTry=null;
    plan='';reply=value;
    await loop.tickNow();
    assert.equal(calls,before+1,value);
    assert.deepEqual(sent,[]);
  }
  s.emotion.lastProactiveTry=null;
  reply='“SILENT”这个词让我想起下雪。';
  await loop.tickNow();assert.deepEqual(sent,[reply]);
});

test('数字分钟后面的分享、分析等词保留完整，明确的分钟单位照常解析',()=>{
  const now=new Date(2026,11,31,18);
  for(const [time,text] of [['八点三十','分享照片'],['8点30','分析报告'],['08:30','分配任务'],['八点三十分','开会'],['八点三十分','分享照片']]){
    assert.deepEqual(chatReminder('提醒我明天'+time+text,null,now),{text,dueAt:new Date(2027,0,1,8,30).toISOString()});
  }
});
