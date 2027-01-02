// 每个运行实例只保留最后一轮的重试任务。补写已生成的结果时不再请求模型。
const fileContext = require('../core/file-context');
const { drawSubject, artworkMemoryReply } = require('../core/image');
const comfort = require('../core/comfort');
const {silentReply}=require('../core/model-decision');
const { expressionForText, expressionStream, splitExpression } = require('../core/avatar');

function createChat({
  store, brain, input, requests, recipients, drawing, collectWebSections,
  broadcastExpression, emitExpression, notifyNote, maybeReflect
}) {
  const { openUserTurn, rollbackTurn, executeSuggestion, saveChatReminder } = input;
  const { prepareVision, prepareRequest } = requests;
  const { imageCfg, fileRoute, retryScope } = recipients;
  const { makePixelDrawing, checkedDrawingProvider, drawForText, recordWishDrawing } = drawing;

  // 重试只补缺少的步骤。开始新一轮时同时清空这两个引用。
  let drawingRetry = null;
  let textRetry = null;

  function replaceReply(item, content) {
    const previous = item.content;
    item.content = content;
    try { store.saveHistory(); }
    catch (err) { item.content = previous; throw err; }
  }

  async function finishDrawing(job, delivery) {
    let partial = '';
    try {
      if (!job.item) {
        job.item = await store.addChatMessage('assistant', job.caption, { replyTo:job.id, image: job.rel, drawingSubject: job.subject, fileOrigin:job.context.fileOrigin });
        recordWishDrawing(job.subject, job.rel);
      }
      if (store.locked || !store.history.messages.includes(job.item)) throw new Error('这张图已经离开当前聊天记录');
      const saveOnly = !!job.result;
      job.result ||= await brain.chatStream(job.messages, job.suffix, chunk => {
        partial += chunk;
        delivery.send('chat-delta', chunk);
      }, job.options);
      const { reply, provider } = job.result;
      replaceReply(job.item, reply.trim() || job.caption);
      if (saveOnly) delivery.send('chat-delta', job.item.content);
      delivery.persisted(job.item);
      drawingRetry = null;
      job.reminder?.();
      broadcastExpression(reply, {...job.context,providerId:provider,canContinue:job.options.canContinue});
      maybeReflect();
      return { ok: true, provider, stats: job.stats };
    } catch (err) {
      if (!job.result && partial.trim() && job.item && !store.locked) {
        const previous = job.item.content;
        job.item.content = partial.trim();
        try { store.saveHistory(); delivery.persisted(job.item); }
        catch (saveError) { job.item.content = previous; console.log('[画图] 配文保存失败：' + saveError.message); }
      }
      drawingRetry = job;
      return { ok: false, retryDrawing: job.id, saveOnly:!!job.result, reason: '图已经画好，补发配文失败：' + err.message };
    }
  }

  function answerLocally(userItem, reply, provider, delivery, context) {
    return streamTextJob({id:userItem.archiveId, userItem, result:{reply, provider}, local:true, context}, delivery);
  }

  async function completePixelTurn(turn, subject, vision, delivery, reminderStatus) {
    const {userItem,attachmentText,initialFileRoute}=turn;
    if (!imageCfg().enabled) throw new Error('画图已关闭，请在设置 → 图片中打开允许画图');
    if (!subject) throw new Error('请写下画面内容，例如“画图：一朵白色小花”');
    const reference=attachmentText ? {route:initialFileRoute,excerpt:attachmentText} : null;
    const drawn = await makePixelDrawing(subject, vision, 2, null, reference);
    if (reminderStatus) drawn.caption+='\n'+reminderStatus;
    const fileOrigin=reference ? fileContext.origin(reference.route) : undefined;
    return saveImageTurn({id:userItem.archiveId, userItem, subject, drawn, fileOrigin}, delivery);
  }

  async function saveImageTurn(job, delivery) {
    const {subject, drawn} = job;
    let item;
    try {
      item = await store.addChatMessage('assistant', drawn.caption, {replyTo:job.id,image:drawn.rel, drawingSubject:subject, fileOrigin:job.fileOrigin});
    } catch (err) {
      drawingRetry = job;
      return {ok:false, retryDrawing:job.id, saveOnly:true, reason:(drawn.pixel?'像素画':'画作')+'已保存在本机，聊天记录写入失败：' + err.message};
    }
    drawingRetry = null;
    recordWishDrawing(subject, drawn.rel);
    // 通知窗口失败时，仍可从已写盘的记录里找回这张画。
    try {
      delivery.send('child-image', { ...drawn, kind: 'draw' });
      delivery.persisted(item);
      emitExpression(expressionForText(drawn.caption));
    } catch (err) { console.log('[画图] 窗口通知失败：' + err.message); }
    return { ok: true, provider: drawn.provider, imageOnly: true };
  }

  // 断流仅重试生成，复用原请求和已保存的提问。保留一个可重试轮次。
  async function streamTextJob(job, delivery) {
    const { request } = job;
    let acc = '';
    let result = job.result;
    const saveOnly = !!result;
    try {
      if (!result) {
        let hold = request.allowSilence || (request.polish && comfort.canUse(store,'polish'));
        // 只有收到完整的留白标记才算沉默。普通正文、示例、false 和 null 仍按原话处理。
        const quietChoice=(text,partial=false)=>{
          if(!request.allowSilence) return false;
          const value=partial ? text.trimEnd().replace(/(?:SILEN|SILE|SIL|SI|S)$/i,'SILENT') : text;
          return /silent/i.test(value) && silentReply(value);
        };
        const showChunk=chunk=>{
          acc += chunk;
          if (!hold) delivery.send('chat-delta',chunk);
          else if (request.allowSilence && (acc.length<=32 || !acc.trim() || quietChoice(acc,true))) return;
          else if (acc.length>400 || comfort.protectedText(acc) || (acc.length>=12 && !comfort.needsRewrite(acc))) {
            hold=false;
            delivery.send('chat-delta',acc);
          }
        };
        const onDelta=request.inlineExpression?expressionStream(showChunk):showChunk;
        result = await brain.chatStream(request.messages, request.suffix, onDelta, request.options).catch(err=>{
          // 断线时引号或 Markdown 里的半截控制词也不落盘，普通半句仍可重试。
          if(hold && quietChoice(acc,true)) acc='';
          if (hold && acc) delivery.send('chat-delta',acc);
          throw err;
        });
        if(request.inlineExpression){
          const parsed=splitExpression(result.reply);
          if(!parsed.reply.trim()) throw Error('只收到了表情，没有收到回复正文，请重试');
          job.expression=parsed.expression;
          result={...result,reply:parsed.reply};
          if(!acc && !hold) delivery.send('chat-delta',result.reply);
        }
        const incomplete=request.stats?.outputLimit || request.stats?.unmarkedEnd;
        if(hold && quietChoice(result.reply,incomplete)) {
          acc='';
          if(incomplete || job.partial)
            throw Error('回复不完整，未替换原有内容，请重试');
          textRetry=null;
          return {ok:true,silent:true,provider:result.provider,stats:request.stats};
        }
        if (hold) {
          if(!incomplete) result=await comfort.rewrite(store,brain,result,request.options.canContinue);
          delivery.send('chat-delta',result.reply);
        }
      }
    } catch (err) {
      if (!acc.trim() && !job.partial) throw err;
      if (!job.partial) {
        try {
          job.partial = await store.addChatMessage('assistant', acc.trim(), {...job.context,replyTo:job.id});
          delivery.persisted(job.partial);
        } catch (saveError) { console.log('[聊天] 部分回复暂未保存：' + saveError.message); }
      }
      textRetry = job;
      return { ok:false, retryText:job.id, reason:err.message };
    }
    const { reply, provider } = result;
    if (String(reply || '').trim()) {
      job.result = result;
      try {
        if (job.partial) {
          replaceReply(job.partial, reply);
        } else {
          job.partial = await store.addChatMessage('assistant', reply, {...job.context,replyTo:job.id});
        }
      } catch (err) {
        textRetry = job;
        return { ok:false, retryText:job.id, saveOnly:true, reason:'回复已生成，但未能保存：' + err.message };
      }
      if (job.replay) delivery.send('child-image',{kind:'replay',rel:job.replay.image,dataUrl:job.replay.dataUrl,caption:reply});
      else if (saveOnly && !job.local) delivery.send('chat-delta', reply);
      delivery.persisted(job.partial);
    }
    textRetry = null;
    job.reminder?.();
    // 本机全文已经齐备。分开发送时，窗口可能先收到“完成”，把气泡关掉后才收到正文。
    if (job.local) return {ok:true, provider,...(job.replay?{imageOnly:true}:{localText:reply})};
    if(job.partial && request.avatarSeen) store.avatarHistory.delivered(request.avatarSeen);
    if(request.stats) request.stats.skillsUsed=!!request.skillsUsed;
    if(job.partial && request.skillsUsed && !request.stats?.outputLimit && !request.stats?.unmarkedEnd)
      store.skills?.finish(request.skills,reply);
    if(!saveOnly && job.partial) void require('../core/reply-review').check(store,brain,job.userItem,job.partial,
      job.context,provider,request.options.canContinue).catch(()=>{});
    broadcastExpression(reply, {...job.context,expression:job.expression,providerId:provider,canContinue:request.options.canContinue});
    maybeReflect();
    return { ok:true, provider, stats:request.stats };
  }

  async function retryMessage(payload, delivery) {
    if (payload.retryText) {
      if (!textRetry || payload.retryText !== textRetry.id ||
          (!textRetry.result && textRetry.scope !== retryScope(textRetry.context)) ||
          !store.history.messages.includes(textRetry.partial || textRetry.userItem)) {
        throw new Error('本轮设置或记录已变更，旧请求已停止，请重新提问');
      }
      return streamTextJob(textRetry, delivery);
    }
    textRetry = null;
    if (payload?.retryDrawing) {
      if (!drawingRetry || payload.retryDrawing !== drawingRetry.id) throw new Error('这次配文重试已过期，图片保存在本机');
      if (!store.history.messages.includes(drawingRetry.userItem)) throw new Error('原对话已变更，图片保存在本机');
      if (drawingRetry.drawn) {
        return saveImageTurn(drawingRetry, delivery);
      }
      if (!drawingRetry.result && drawingRetry.scope !== retryScope(drawingRetry.context)) throw new Error('接收方或授权已改变，请重新选择图片');
      return finishDrawing(drawingRetry, delivery);
    }
  }

  async function researchDrawing(turn,delivery,reminderStatus) {
    const {userItem,plan,imgCfg}=turn;
    const status=[reminderStatus].filter(Boolean);
    const stop=reason=>answerLocally(userItem,[...status,reason].join('\n'),'本机助手',delivery);
    const current=()=>plan.current() && fileRoute()===turn.initialFileRoute &&
      store.history.messages.includes(userItem) && store.settings.web?.enabled && imageCfg().enabled;
    let drawn;
    try{
      if(!current())return stop('设置或对话已变化，没有搜索或画图。');
      const pages=await collectWebSections(plan.web.query,new AbortController(),plan.web);
      if(!current())return stop('设置或对话已变化，停止画图。');
      if(!pages.length)return stop('没有取得可用的搜索资料，这次没画图。');
      const cues=require('../core/research-drawing').cues(pages);
      status.push(cues?'搜索资料里的外观词：'+cues+'。':'取得了资料，没提取到外观词，按原画题创作。');
      const subject=plan.drawing+(cues?'（外观参考：'+cues+'）':'');
      drawn=imgCfg.drawMode==='pixel' ? await makePixelDrawing(subject,null,2,null,null,current)
        : await drawForText(subject,delivery,checkedDrawingProvider(subject),false);
      if(!drawn?.rel)throw Error('没有可确认的画作记录');
      if(!current())return stop('画作已保存在本机。设置或对话已变化，没有在这里发送。');
    }catch(err){
      return stop((status.length>Number(!!reminderStatus)?'画图':'查画')+'未完成：'+err.message);
    }
    drawn.caption=[drawn.caption||plan.drawing,...status].join('\n');
    return saveImageTurn({id:userItem.archiveId,userItem,subject:plan.drawing,drawn},delivery);
  }

  async function turnTools(turn, subject, delivery) {
    if (turn.capabilityQuestion || turn.discussion) return [[],null];
    const provider = turn.drawRequested && checkedDrawingProvider(subject);
    const web = new AbortController();
    try {
      return await Promise.all([
        turn.artwork || (!turn.plan?.web && (turn.plan || turn.decision?.keys?.includes('web')))
          ? [] : collectWebSections(turn.clean, web, turn.plan?.web),
        provider ? drawForText(subject, delivery, provider) : null
      ]);
    } catch (err) {
      web.abort();
      throw err;
    }
  }

  async function sendMessageFlow(payload, delivery) {
    if (payload?.retryText || payload?.retryDrawing) return retryMessage(payload, delivery);
    textRetry = drawingRetry = null;
    const turn = await openUserTurn(payload);
    const { clean, withImage, decoded, imgCfg, userItem, reminder, artwork, localReply, localProvider, drawRequested } = turn;
    const drawingTopic = turn.plan?.drawing || (drawRequested ? drawSubject(clean) : '');
    if (turn.plan && ((turn.plan.combined && !turn.plan.current()) || turn.intentSettings!==store.settings || turn.initialFileRoute!==fileRoute() || store.locked))
      return answerLocally(userItem,'设置已变更，这次没有执行。','本机助手',delivery);
    if (turn.action) return answerLocally(userItem,executeSuggestion(turn.action),'本机助手',delivery);
    if (turn.plan?.timed?.dueAt && Date.parse(turn.plan.timed.dueAt)<=Date.now())
      return answerLocally(userItem,'确认时已经过了指定时间，请重新告诉我时间。','本机提醒',delivery);
    let job;
    if (!localReply && !clean && withImage && !decoded && !payload?.file) return { ok: true, provider: null };
    // 短提醒不能等绘图结束才开始计时。只在新消息这里写一次，补发配文不会重复添加。
    const reminderContext=userItem.localOnly?{localOnly:true}:{};
    const reminderStatus=turn.timed ? saveChatReminder(turn.timed,reminderContext) : '';
    if(turn.plan?.combined)return researchDrawing(turn,delivery,reminderStatus);
    try {
      if(turn.replay?.image) {
        return await streamTextJob({id:userItem.archiveId,userItem,local:true,replay:turn.replay,
          context:{localOnly:true,image:turn.replay.image},result:{reply:localReply,provider:localProvider}},delivery);
      }
      if (localReply || (reminderStatus && !drawRequested)) {
        const reply=[localReply,reminderStatus].filter(Boolean).join('\n');
        const result=await answerLocally(userItem, reply, artwork ? '本地画作记录' : localProvider, delivery, reminderContext);
        if(result.ok && turn.view) result.view=turn.view;
        return result;
      }
      const { context, scope, vision } = await prepareVision(turn,payload);
      if (artwork && !vision.artworkData) {
        const reply = (withImage && artwork.image && !artwork.shared ? '这张图片和我保存的原画一致。' : '') + artworkMemoryReply(artwork, vision.reason);
        return answerLocally(userItem, reply, '本地画作记录', delivery);
      }
      if (decoded && !vision.target) throw new Error('看图服务商不可用，请在设置 → 图片选择已配置的服务商');
      if (drawRequested && imgCfg.drawMode === 'pixel') {
        return await completePixelTurn(turn, drawingTopic, decoded ? { target:vision.target, data:withImage } : null, delivery, reminderStatus);
      }
      if (drawRequested && turn.hasAttachment) {
        return answerLocally(userItem,['要根据附件画图，请先切换到像素画模式。附件没有发给独立画图服务。',reminderStatus].filter(Boolean).join('\n'),'本机文件',delivery);
      }
      const [webSections, drawn] = await turnTools(turn,drawingTopic,delivery);
      const request = await prepareRequest(turn,vision,webSections,drawn,scope,context);

      if (drawn) {
        if (reminderStatus) {
          notifyNote(reminderStatus);
          request.suffix='本机处理提醒的实际结果：'+reminderStatus+'。只需给画配文，不要再承诺设置提醒。';
        }
        return finishDrawing({ ...request, reminder, scope, context, userItem, id:userItem.archiveId, rel:drawn.rel, caption:drawn.caption, subject:drawn.subject }, delivery);
      }
      job = { id:userItem.archiveId, userItem, reminder, request, scope, context };
      return await streamTextJob(job, delivery);
    } catch (e) {
      if (job?.result) throw e;
      if (drawingTopic) recordWishDrawing(drawingTopic);
      if (reminderStatus && drawRequested) {
        return answerLocally(userItem,reminderStatus+'\n画图未完成：'+e.message,'本机提醒',delivery);
      }
      await rollbackTurn(userItem, turn.before);
      throw e;
    }
  }

  return { sendMessageFlow };
}

module.exports = { createChat };
