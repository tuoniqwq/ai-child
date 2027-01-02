'use strict';
const {localDateKey}=require('./util');

function lastTurn(store) {
  const rows=store.history.messages;
  const i=rows.findLastIndex(m=>m.role==='user');
  const user=rows[i];
  if(!user?.archiveId)return null;
  // 老版本没记回复归属，只在确认框中列出紧邻的一条，后续主动消息不动。
  const replies=rows.slice(i+1).filter((m,index)=>m.role==='assistant' && !m.independent &&
    (m.replyTo===user.archiveId || (!user.chatTurn && !m.replyTo && index===0)));
  const original=Number.isSafeInteger(user.textLength)?user.content.slice(0,user.textLength):user.content.split(/\n\n附件《/)[0];
  const text=user.noInputText || (!user.chatTurn && original==='（给你看一张图）')?'':original;
  return {user,replies,text,preview:replies.map(m=>m.content).join('\n')};
}

function undoTurn(store,expected) {
  const turn=lastTurn(store);
  if(!turn || turn.user!==expected.user || turn.text!==expected.text || turn.preview!==expected.preview ||
      turn.replies.length!==expected.replies.length || turn.replies.some((m,i)=>m!==expected.replies[i]))
    throw Error('聊天已有变化，请重新确认。');
  const {user,replies,text}=turn;
  const rows=store.history.messages;
  const previous=rows.findLast(m=>m!==user && m.role==='user');
  const before=store._chatInteraction();
  before.lastInteraction=previous?.time || null;
  before.userProgress=previous?.archiveId?{id:previous.archiveId,count:Math.max(0,store.emotion.totalMessages-1)}:null;
  if(before.daily?.date===localDateKey(new Date(user.time))) {
    before.daily.count=Math.max(0,before.daily.count-1);
    if(user.localOnly)before.daily.localOnly=Math.max(0,(before.daily.localOnly||0)-1);
  }
  store._withRollback(['history','emotion'],()=>{
    for(const item of replies)store._undoChatAppend(item,before);
    store._undoChatAppend(user,before);
    store.emotion.reflectedCount=Math.min(store.emotion.reflectedCount,store.emotion.totalMessages);
    store.saveHistory();
    store.saveEmotion();
  });
  return {ids:[user,...replies].map(m=>m.archiveId).filter(Boolean),text};
}

module.exports={lastTurn,undoTurn};
