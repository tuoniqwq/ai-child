// 只解析用户原话和本地状态，不写盘、不请求模型。
const path = require('path');
const fileContext = require('./file-context');
const { drawingSubject } = require('./proactive');
const { localClockAnswer, localDateKey, localMinute } = require('./util');
const { looksLikeDrawAsk } = require('./image');
const comfort = require('./comfort');
const {receipts}=require('./keepsakes');
const { localRoomAnswer } = require('./room');
const { localReminder, chatReminder } = require('./reminder-time');

function createChatCommands(store, attachmentCharCap, workshop) {
  // 仅拆开有明确分句、两项要求都能独立识别的指令。“明天提醒我画猫”只建提醒。
  function pairedTasks(text) {
    if (!/提醒我|叫我|喊我/.test(text) || /[「」“”"']|不要|不用|取消|如果|或者|还是|(?<!分)别提醒/.test(text)) return;
    const parts=text.split(/[，,。；;！!\n]+/).map(s=>s.trim().replace(/^(?:顺便|再|然后)/,'')).filter(Boolean);
    if (parts.length!==2) return;
    const now=new Date();
    for (const i of [0,1]) {
      const timed=localReminder(parts[i],now);
      if (!timed) continue;
      const other=parts[1-i];
      const second=localReminder(other,now);
      if (second) {
        if (timed.error || second.error) return {timed:timed.error ? timed : second};
        return {timed:{items:[...(timed.items || [timed]),...(second.items || [second])]}};
      }
      if (looksLikeDrawAsk(other)) return {timed,draw:other};
      const clock=localClockAnswer(other,now,store.emotion.lastInteraction,store.persona.name);
      if (clock) return {timed,clock};
    }
  }

  function localAnswer(clean, fileReply, hasMedia, capabilityQuestion = false) {
    if (fileReply) return { localReply:fileReply, localProvider:'本机文件' };
    if (hasMedia) return {};
    const clock = localClockAnswer(clean, new Date(), store.emotion.lastInteraction, store.persona.name);
    if (clock) return { localReply:clock, localProvider:'本机时钟' };
    if (/^(?:你(?:的)?|现在)?(?:还能提醒我吗|能(?:不能)?(?:设置)?提醒(?:我)?吗|提醒功能(?:是不是|是|还)?(?:坏了|失效了|能用|正常)(?:吗|么)?)[？?。！!]*$/.test(clean)) {
      return {localProvider:'本机提醒',localReply:'我可以设一次性提醒，比如“十分钟后提醒我喝水”。保存成功会出现在待办里。程序需要保持运行，勿扰期间会延后。'};
    }
    if (capabilityQuestion) return {};
    if(workshop?.state && /^(?:你)?今天(?:你)?(?:都)?(?:办到|完成|办成)了(?:哪些事|什么事情|什么事|什么)[呢吗？?。！!]*$/.test(clean)) {
      const entries=receipts(store,workshop.state);
      return {localProvider:'本机手记',localReply:entries.length?'今天记下来的有这些。'+entries.join('，')+'。':'今天的手记还没有记下办成的事。'};
    }
    if(comfort.enabled(store,'room') && /^(?:孩子[，, ]*)?(?:你)?今天(?:你)?在(?:小屋|房间)(?:里)?(?:都)?(?:做了什么|做了啥|干了什么|干了啥)[呢吗？?。！!]*$/.test(clean)) {
      const now=new Date(), day=localDateKey(now);
      const log=store.emotion.life?.roomLog;
      const activities=Array.isArray(log)?log.slice(-96).filter(item=>item && Date.parse(item.time)<=+now &&
        localDateKey(new Date(item.time))===day && comfort.clean(item.text)):[];
      const steps=activities.slice(-4).map(item=>localMinute(new Date(item.time)).slice(-5)+' '+comfort.clean(item.text,64));
      return {localProvider:'本机小屋',localReply:steps.length?'今天在小屋里，'+steps.join('，')+'。':'今天的小屋手记还没记下活动。'};
    }
    if(workshop && /^(?:你)?(?:现在|还有|的)?(?:画画进度|画图进度|画画心愿|待画清单|哪些画还没画完|还有哪些画没画完|有哪些画没画完)[呢吗？?。！!]*$/.test(clean)) {
      const {wishes}=workshop.getWishes();
      const unfinished=wishes.filter(w=>w.status!=='finished');
      const rows=(unfinished.length?unfinished:wishes.slice(-3)).slice(0,6).map(w=>{
        const status=w.status==='finished'?'已画好':w.pausedUntil>Date.now()?'暂停中':
          w.awaitingDelivery?'已画好，等着发送':w.status==='failed'?'上次没画成':'等着画';
        return '「'+w.subject+'」'+status;
      });
      return {localProvider:'本机小屋',localReply:rows.length?'钉住的画里，'+rows.join('，')+'。':'小屋里还没钉住画画心愿。'};
    }
    const name=store.persona.name;
    const last=store.history.messages.at(-1);
    const pending=last?.role==='assistant' && last.pendingTodoId
      ? store.reminders.items.find(r=>r.id===last.pendingTodoId) : null;
    const timed = chatReminder(name && clean.startsWith(name) && /^[，,、\s]/.test(clean.slice(name.length))
      ? clean.slice(name.length).replace(/^[，,、\s]+/,'') : clean,pending);
    if (timed) return {localProvider:'本机提醒',timed};
    const activity=comfort.enabled(store,'room') && store.emotion.life?.room;
    if(comfort.fresh(activity,new Date(),8) && /^(?:(?:你|你自己|现在|刚才|这会儿|此刻|正在|又|都|正|呀|呢|[，,\s]){0,10})在(?:你的小屋|你的房间|小屋|房间)(?:里|中|现在|正|在|又|都|\s){0,5}(?:干嘛|做什么|干什么)/.test(clean))
      return {localReply:'我'+comfort.clean(activity.text)+'。',localProvider:'本机小屋'};
    const room = localRoomAnswer(clean, store.workshopRoom, store.workshopPlant);
    return room ? { localReply:room, localProvider:'本机小屋' } : {};
  }

  function attachmentExcerpt(attachment) {
    if (!attachment) return '';
    if (typeof attachment.content !== 'string' || !attachment.content.trim()) throw new Error('附件没有可发送的正文');
    const name = path.basename(String(attachment.name || '文件')).replace(/[\r\n]/g,' ').slice(0,180);
    const cap = attachmentCharCap();
    const excerpt = attachment.truncated || attachment.content.length > cap;
    return '附件《' + name + '》' + (excerpt ? '（节选）' : '') + '\n' + attachment.content.slice(0,cap);
  }

  function parseTurnInput(payload) {
    const rawText = typeof payload === 'string' ? payload : String((payload && payload.text) || '');
    const withImage = payload && typeof payload === 'object' ? String(payload.image || '') : '';
    const original = rawText.trim();
    if (original.length > 9000) throw new Error('消息超过 9000 个字符，请分段发送。本次没有发送文字或附件。');
    let clean = original;
    if (!payload?.file && /^(?:(?:好[的呀啊]?|行|那|那你|你|现在|就)[，,\s]*)*(?:画吧|画一下吧|开始画吧|画给我看)[啦呀啊！!。\s]*$/.test(original)) {
      const last = fileContext.backgroundRows(store.history.messages,1)[0];
      const subject = last?.role === 'assistant' && !last.image && drawingSubject(last.content);
      if (!subject) throw new Error('想让我画什么？可以说“画图：一只小鸟”。');
      clean = '画图：' + subject;
    }
    return {original, clean, withImage};
  }

  return { pairedTasks, localAnswer, parseTurnInput, attachmentExcerpt };
}

module.exports = { createChatCommands };
