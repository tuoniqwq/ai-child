// 只解析用户原话和本地状态，不写盘、不请求模型。
const path = require('path');
const fileContext = require('./file-context');
const { acceptedDrawing } = require('./proactive');
const { localClockAnswer } = require('./util');
const { looksLikeDrawAsk } = require('./image');
const comfort = require('./comfort');
const {matchQuery,queryLife}=require('./life-queries');
const { localRoomAnswer } = require('./room');
const { localReminder, chatReminder } = require('./reminder-time');

function createChatCommands(store, attachmentCharCap, workshop) {
  function findCode(text) {
    const key=comfort.clean(text,9000);
    return store.story?.codes?.find(c=>c.key===key);
  }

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
        // 两条提醒要沿用原句的“再、然后”，否则第二个间隔会从现在开始算。
        const combined=localReminder(text,now);
        if(combined) return {timed:combined};
        if (timed.error || second.error) return {timed:timed.error ? timed : second};
        return {timed:{items:[...(timed.items || [timed]),...(second.items || [second])]}};
      }
      if (looksLikeDrawAsk(other)) return {timed,draw:other};
      const clock=localClockAnswer(other,now,store.emotion.lastInteraction,store.persona.name);
      if (clock) return {timed,clock};
    }
  }

  function localAnswer(clean, fileReply, hasMedia, capabilityQuestion = false, lifeQuery) {
    if (fileReply) return { localReply:fileReply, localProvider:'本机文件' };
    if (hasMedia) return {};
    const status=require('./activity-status').lookup(clean);
    if(status==='health') {
      const {rows}=require('./activity-status').report(store);
      return {localProvider:'本机自检',localReply:rows.map(row=>row.join(' · ')).join('\n')};
    }
    if(status==='tasks' && workshop?.getWishes) {
      const jobs=require('./continuity').progress(workshop).filter(t=>!t.closed && t.type!=='曾经想过');
      const more=jobs.length>12?'\n共 '+jobs.length+' 项，全部可在小屋的「进度」里查看。':'';
      return {localProvider:'本机进度',localReply:jobs.length?jobs.slice(0,12).map(t=>t.type+'「'+t.text+'」 · '+t.status).join('\n')+more:'目前没有查到待办、约定或画画心愿。'};
    }
    if(status==='shared') {
      const moments=require('./companion').shared(store);
      return {localProvider:'本机小屋',localReply:moments.length?moments.join('\n'):'近三个月没有找到可用的共创或共读记录。'};
    }
    const ownPlan=()=>require('./inner-life').planAnswer(store,new Date());
    if(/^(?:你|你的|咱们的|我们的)?长期目标(?:是什么|有哪些|怎么样了|进度)?[呀呢？?。]*$/u.test(clean)) {
      const personal=ownPlan();
      const shared=store.story?.goal || !personal ? require('./goals').describe(store.story?.goal) : '';
      return {localReply:[personal,shared].filter(Boolean).join('\n'),localProvider:'本机小屋'};
    }
    const clock = localClockAnswer(clean, new Date(), store.emotion.lastInteraction, store.persona.name);
    if (clock) return { localReply:clock, localProvider:'本机时钟' };
    if (/^(?:你(?:的)?|现在)?(?:还能提醒我吗|能(?:不能)?(?:设置)?提醒(?:我)?吗|提醒功能(?:是不是|是|还)?(?:坏了|失效了|能用|正常)(?:吗|么)?)[？?。！!]*$/.test(clean)) {
      return {localProvider:'本机提醒',localReply:'我可以设一次性提醒，比如“十分钟后提醒我喝水”。保存成功会出现在待办里。程序需要保持运行，勿扰期间会延后。'};
    }
    if (capabilityQuestion) return {};
    const query=lifeQuery ?? matchQuery(clean,store.persona.name);
    const answer=queryLife(store,workshop,query,clean);
    if(answer) return {localProvider:'本机小屋',localReply:answer,view:query.view};
    const name=store.persona.name;
    const last=store.history.messages.at(-1);
    const pending=last?.role==='assistant' && last.pendingTodoId && !(Date.parse(last.time)>Date.now())
      ? store.reminders.items.find(r=>r.id===last.pendingTodoId) : null;
    const timed = chatReminder(name && clean.startsWith(name) && /^[，,、\s]/.test(clean.slice(name.length))
      ? clean.slice(name.length).replace(/^[，,、\s]+/,'') : clean,pending);
    if (timed) return {localProvider:'本机提醒',timed};
    let room = localRoomAnswer(clean, store.workshopRoom, store.workshopPlant);
    if(room.includes('挂钟跟着电脑时间走'))room+=require('./garden').hint(store,new Date(),false,true);
    if(store.story && (room.includes('挂钟跟着电脑时间走') || /^(?:你|你的)?(?:小屋|房间)(?:的|里)?窗外(?:是|在|什么|天气|下|有)/.test(clean))) {
      const sky=require('./room-time').roomWeather(new Date(),store.story.weather);
      room+='小屋窗外'+({snow:'飘着雪',rain:'下着雨',clear:'是晴天'}[sky])+'，是模拟的天气。';
      if(store.story.frame||store.workshopRoom?.house?.art) room+='墙上还挂着一幅收藏画。';
    }
    if(store.story && /^(?:你|你的|你有|有什么|最近的)?(?:长期计划|画画计划|行动计划)(?:是什么|有哪些|怎么样了|进度)?[呀呢？?。]*$/u.test(clean)) {
      const states=require('./plan-state').describe(store).slice(0,5).map(p=>'「'+p.subject+'」'+p.label);
      const personal=clean.includes('长期计划')?ownPlan():'';
      room=[personal,states.length?states.join('，')+'。':''].filter(Boolean).join('\n') ||
        '还没安排。可以在「小屋 → 故事 → 计划」里一起选画题。';
    }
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
    if(!withImage && !payload?.file && !payload?.artworkRef) {
      const code=findCode(original);
      if(code) return {original,clean,withImage,code};
    }
    if (!payload?.listening && !payload?.file && /^(?:(?:好[的呀啊]?|行|那|那你|你|现在|就)[，,\s]*)*(?:画吧|画一下吧|开始画吧|画给我看)[啦呀啊！!。\s]*$/.test(original)) {
      const last = fileContext.backgroundRows(store.history.messages,1,new Date())[0];
      // 本轮明确说“画吧”只满足紧邻的同意条件，撤回和其他前提仍然有效。
      const offered=last?.role==='assistant' && !last.image && !last.drawingCancelledAt &&
        last.content;
      const subject=offered && acceptedDrawing(offered);
      if (!subject) throw new Error('想让我画什么？可以说“画图：一只小鸟”。');
      clean = '画图：' + subject;
    }
    return {original, clean, withImage};
  }

  return { pairedTasks, localAnswer, parseTurnInput, attachmentExcerpt, findCode };
}

module.exports = { createChatCommands };
