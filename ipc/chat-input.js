// 处理输入、权限确认和用户消息落盘。只有成功落盘的消息才会进入回复流程。
const path = require('path');
const fs = require('fs');
const { stopDrawingWish } = require('../core/proactive');
const { localOnlyRequest, declinesReading, LOCAL_ONLY_NOTICE, readMentionedAttachment } = require('../core/fileaccess');
const { imageAbs, storedImagePath } = require('../core/imagefs');
const { imageDimensions, checkPixels } = require('../core/image-size');
const { archivedArtworks } = require('../core/historyview');
const {replayRequest,replayArtwork}=require('../core/artwork-replay');
const {
  looksLikeDrawAsk, drawingInquiry, simpleDrawCancellation, recentArtwork, originalArtwork, artworkMemoryReply, generatedImagePath,
  artworkQuestion, decodeDataUrl, extForMime, saveImage
} = require('../core/image');
const intent = require('../core/intent');
const { looksLikeReminder, parseReminder } = require('../core/reminders');
const { reminderReply, declinesNewReminder, plainEnding } = require('../core/reminder-time');
const { looksLikeWebAsk } = require('../core/web');
const { createChatCommands } = require('../core/chat-commands');
const { isCapabilityQuestion } = require('../core/capabilities');
const {discussingWords}=require('../core/dialogue');
const {matchQuery,queryLife,albumSummary}=require('../core/life-queries');

// 限制语只从本机查找的副本中去掉，原话照常留在本地历史，禁止降级到联网聊天。
function localQuestion(text) {
  const parts=text.split(/[，,。；;\n]/u).map(s=>s.trim()).filter(Boolean);
  const content=parts.filter(s=>!localOnlyRequest(s));
  return (content.length?content.join('，'):text)
    .replace(/^(?:请)?(?:只在|仅在|只用|仅限|只走|仅)(?:本机|本地|离线)(?:查一下|查查|查|看看|处理)?[：:\s]*/u,'').trim();
}

function createChatInput({
  store, brain, workshop, artworks, recipients, queue, web, sendVisible, nativeImage,
  attachmentCharCap, fileReadSettings, notifyNote, askBox, remindersChanged
}) {
  const { fileRoute, imageCfg, visionScope, currentVisionRoute } = recipients;
  const { pairedTasks, localAnswer, parseTurnInput, attachmentExcerpt, findCode } = createChatCommands(store, attachmentCharCap, workshop);

  // 只撤回仍在解析的请求。已保存的提醒继续走原有的确认流程。
  const pendingReminders=new Set();
  function withdrawPending(text) {
    if(!pendingReminders.size) return;
    const line=plainEnding(text).replace(/^(?:麻烦你?|请你?|帮我)[，,]?/,'')
      .replace(/^(算了[，,]?|先|暂时|还是)?(?:不需要|无需)/,'$1不用');
    // 只撤销尚未落盘的请求。指明“两件”时不能顺带撤掉第三件。
    const all=/^(?:算了[，,]?)?(这两个|这两件|这两条|这些|全部|所有)(?:提醒)?都?(?:不用|不要|不必|别)(?:再)?提醒(?:我)?(?:了|吧)*$/.exec(line);
    if(all) {
      if(!all[1].startsWith('这两') || pendingReminders.size===2) pendingReminders.clear();
      return;
    }
    const named=/^(?:取消|撤回|撤销)(.+?)的提醒(?:了|吧)*$/.exec(line);
    if(named && /^(?:刚才|刚刚|上一条|上一个)$/.test(named[1])) {
      // “刚才”只指紧邻的用户请求，不能因为旧任务返回得慢就撤掉它。
      const last=store.history.messages.findLast(m=>m.role==='user');
      for(const job of pendingReminders) if(job.userItem===last) pendingReminders.delete(job);
      return;
    }
    const m=named || /^(?:算了[，,]?|先|暂时|还是)?(?:取消|撤回|撤销|不用|不要|不必|别|不)(?:再)?(?:提醒(?:我)?|设(?:置)?(?:提醒)?)(.*?)$/.exec(line);
    if(!m) return;
    // 优先保留“书吧”这样的完整词，找不到时才尝试忽略礼貌语气词。
    const topic=m[1].replace(/[了啦]+$/,'');
    const base=topic.replace(/[了吧啦]+$/,'');
    const jobs=[...pendingReminders];
    for(const suffix of base ? new Set([topic,base,base+'吧']) : ['']) {
      const matches=jobs.filter(job=>{
        if(!suffix || job.source===suffix) return true;
        if(!job.source.endsWith(suffix)) return false;
        // “喝水”不能匹配“给小狗喝水”。事项前应当是提醒动词或时间。
        const before=job.source.slice(0,-suffix.length);
        return /(?:提醒(?:一下)?我|叫我|喊我|记得|别忘了?)(?:一下)?[，,：:]?$/.test(before) ||
          /(?:这个时候|这个时间|明天|后天|早上|中午|晚上|下午|一会儿?|分钟后|小时后|[点时]半?)[，,：:]?$/.test(before);
      });
      if(matches.length===1) pendingReminders.delete(matches[0]);
      if(matches.length) return;
    }
  }

  // 仅在统一意图判断未接管提醒时使用旧解析流程。
  // 先并行解析，等聊天回复保存成功再提交。失败或重试不会挤掉旧待办。
  function maybeParseReminder(clean,userItem) {
    if (!looksLikeReminder(clean) || declinesNewReminder(clean)) return null;
    const target=store.reminders;
    const parsed = parseReminder(brain,clean).catch(err => {
      console.log('[提醒] 解析失败：' + err.message);
      return null;
    });
    let committed = false;
    return () => {
      if (committed) return;
      committed = true;
      const job={source:plainEnding(clean),userItem};
      pendingReminders.add(job);
      const task = parsed.then(r => {
        if (!pendingReminders.delete(job) || store.locked || store.reminders!==target || !store.history.messages.includes(userItem)) return;
        if (!r) {
          if ((/提醒我/.test(clean) || (/叫我|喊我/.test(clean) && /分钟|[点时秒]|明天|一会儿/.test(clean))) &&
              !/取消|不用|不要|别再|功能|坏了/.test(clean)) {
            notifyNote('这次没有新增提醒。请写清时间和事情，例如“十分钟后提醒我喝水”。');
          }
          return;
        }
        if(Date.parse(r.dueAt)<=Date.now()) {
          notifyNote('解析完成时指定时间已过，没有新增提醒。请重新告诉我时间。');
          return;
        }
        store.addReminder(r);
        store.skills?.result('time');
        remindersChanged();
        notifyNote(`记下了：${r.text}（${new Date(r.dueAt).toLocaleString('zh-CN')}）`);
      }).catch(err => notifyNote('提醒未保存：' + err.message));
      queue.trackReminder(task);
    };
  }

  async function resolveArtwork(payload, clean, attachment, withImage, decoded) {
    const ref = !withImage && !attachment && generatedImagePath(payload?.artworkRef) &&
      imageAbs(path.join(store.dir, '图片'), payload.artworkRef) ? payload.artworkRef : '';
    let artwork = ref ? originalArtwork(store.history.messages,ref) :
      !attachment && !withImage ? recentArtwork(clean, store.history.messages) :
      decoded && (artworkQuestion(clean) || (!looksLikeDrawAsk(clean) && /(?:一起画|共创|认得这|还记得这)/.test(clean)))
        ? await artworks.match(decoded.buf, payload.imageFingerprint) : null;
    // 上传图片的匹配结果可能只有共创标记，不能用同名的聊天文件替换。
    if (!withImage && !attachment && artwork?.image && !artwork.content && !artwork.drawingSubject) {
      const old = await archivedArtworks(store).catch(() => []);
      const original=originalArtwork(old,artwork.image);
      if(original.content || original.drawingSubject) artwork=original;
    }
    if (artwork && !ref && !withImage && !attachment &&
        (!artwork.image || /昨天|前天|今天|之前|上次|以前|画(?:过的|的).{1,25}(?:什么颜色|是|有几|颜色)/.test(clean))) {
      const old = await archivedArtworks(store);
      if (old.length) artwork = recentArtwork(clean, [...old, ...store.history.messages]);
    }
    return { artwork, ref };
  }

  function saveChatReminder(timed,context) {
    if (timed.updateId) context.pendingTodoId=timed.updateId;
    if (timed.error) return timed.error;
    try {
      if (timed.updateId) {
        const [first,...others]=timed.items || [timed];
        store._scheduleTodo(timed.updateId,first.dueAt,others);
      } else if (timed.items) store._addReminders(timed.items);
      else {
        const item=store.addReminder(timed);
        if (timed.askTime) context.pendingTodoId=item.id;
      }
    } catch (err) {
      store.skills?.result('time',false);
      return '提醒没有保存：'+err.message;
    }
    if(!timed.askTime && (timed.dueAt || timed.items?.some(t=>t.dueAt))) store.skills?.result('time');
    if (timed.updateId) delete context.pendingTodoId;
    remindersChanged();
    return reminderReply(timed);
  }

  async function assessTurn(clean,route) {
    const settings=store.settings;
    const changed=()=>store.locked || settings!==store.settings || route!==fileRoute();
    const stale={reply:'设置已变更，这次没有执行，请再说一次。'};
    if (/^恢复主动(?:聊天|联系)[。！!]*$/.test(clean) && store.emotion.contactPausedUntil) {
      return {decision:{action:'resume'},plan:{confirm:'解除临时暂停，仍遵守主动联系和勿扰设置'},settings};
    }
    const water=/^(?:请|你|帮我|给我|去|现在|给|把|小屋的|小屋里的?|小花盆|花盆|小花|花){0,8}浇(?:点|一下|一次|些)?水(?:吧|啦|呀)?[。！!]*$/.test(clean);
    const site=require('../core/ability-book').siteRequest(clean);
    if(site && !(settings.comfort?.enabled && settings.intent?.room))
      return {reply:'聊天里的小屋互动还没开。可以去「小屋 → 小花盆」手动移盆。'};
    if(water && !(settings.comfort?.enabled && settings.intent?.room))
      return {reply:'聊天里的小屋互动还没开。可以去「小屋 → 小花盆」手动浇水。'};
    const decision=site?{action:'site'}:water?{action:'water'}:await intent.assess(store,brain,clean);
    if (changed()) return stale;
    if(drawingInquiry(clean) && decision?.action!=='progress')
      return {reply:'你是想查画画进度，还是想看看某幅画？可以告诉我画题，我先不画新的。'};
    if (!decision) return {};
    if(['plant','room','water','site'].includes(decision.action) && require('../core/ability-book').realPlant(clean))
      return {decision:{...decision,action:'chat'}};
    if(decision.action==='album') return {reply:await albumSummary(store,workshop)};
    if(['activity','results','interests','progress','plant'].includes(decision.action)) {
      const topic=decision.action==='progress' && clean.includes(decision.text)?decision.text:'';
      return {reply:queryLife(store,workshop,{kind:decision.action,topic},clean)};
    }
    if (decision.unavailable && ((decision.keys.includes('reminder') && /提醒我|叫我|喊我|待办/.test(clean)) ||
        (decision.keys.includes('web') && looksLikeWebAsk(clean)))) {
      notifyNote('这次智能判断不可用，没有新增待办或联网。可以直接说“十分钟后提醒我喝水”。');
    }
    const plan=intent.propose(store,decision,clean,route);
    if (!plan) return {decision};
    if (plan.reply) return plan;
    const answer=await askBox({type:'question',title:'确认聊天里的操作',message:plan.confirm+'？',
      detail:'这是根据对话推测的操作。选择取消就不会执行。',buttons:['确认','取消'],defaultId:1,cancelId:1});
    if (answer.response!==0) return {reply:'好的，这次不执行。'};
    if (changed()) return stale;
    if (plan.filename) {
      const found=await readMentionedAttachment('读取《'+plan.filename+'》',fileReadSettings(),attachmentCharCap());
      if (changed()) return stale;
      if (!found?.ok || found.name.toLowerCase()!==plan.filename.toLowerCase())
        return {reply:found?.reason || '没有精确匹配这份文件。请点「文件」重新选择。'};
      plan.attachment=found;
    }
    if (plan.attachment && !brain.isUsable(settings.active)) return {reply:'原来的文件接收方不可用，这次没有发送。'};
    return {decision,plan,settings};
  }

  function executeSuggestion(suggestion) {
    const {decision,plan,settings}=suggestion;
    if (settings!==store.settings || store.locked) return '设置已变更，这次没有执行。';
    if (decision.action==='edit') {
      sendVisible('child-paint-idea',decision.text);
      return '在小屋的「一起画」里选好原画和位置，再点「轮到它」。原图会保留。';
    }
    let reply;
    try { reply=intent.apply(store,workshop,decision,plan); }
    catch (err) { return '这次没有完成：'+err.message; }
    if (['change','cancel'].includes(decision.action)) remindersChanged(plan.record?.id);
    if (['walk','move','buy','topic','water','site'].includes(decision.action)) sendVisible('child-workshop-changed');
    return reply;
  }

  async function prepareMedia(payload, { original, clean, withImage, code }) {
    const imgCfg = imageCfg();
    if(code) return {localOnly:true,fileReply:code.reply,imgCfg};
    if((payload?.file || withImage || payload?.artworkRef) && declinesReading(original))
      return {localOnly:true,privateAttachment:true,fileReply:'这次没有发送附件，也没有把附件内容写入聊天。',imgCfg};
    const localOnly = localOnlyRequest(original) || (!withImage && !payload?.file && !payload?.artworkRef &&
      !!require('../core/activity-status').lookup(original));
    if(!withImage && !payload?.file && !payload?.artworkRef) {
      // 在查找附件、提取画题和读取往期作品之前区分例句。只在本机的要求仍优先。
      if(payload?.listening===true) {
        if(localOnly || original.split(/\r?\n/).some(line=>localOnlyRequest(line) || findCode(line)))
          throw Error('这段含有仅限本机的内容或暗号，请分开处理。');
        return {discussion:true,listening:true,imgCfg,initialFileRoute:fileRoute()};
      }
      if(discussingWords(localOnly?localQuestion(original):original))
        return {discussion:true,localOnly,imgCfg,initialFileRoute:fileRoute()};
      const skillCommand=store.skills?.prepareCommand(original);
      if(skillCommand) return {localOnly:true,skillCommand,imgCfg};
    }
    if(!withImage && !payload?.file) {
      const request=replayRequest(original,payload?.artworkRef || '');
      if(request) return {localOnly:true,replay:await replayArtwork(store,request,nativeImage),imgCfg};
    }
    const initialVision = (imgCfg.vision || withImage || payload?.artworkRef) ? visionScope(imgCfg) : null;
    const initialFileRoute = fileRoute();
    if (!localOnly && !withImage && !payload?.file && !payload?.artworkRef && isCapabilityQuestion(clean,store.persona.name)) {
      return {capabilityQuestion:true,imgCfg,initialFileRoute,initialVision};
    }
    if (withImage && payload?.file) throw new Error('请一次发送一份文件或一张图片');
    const privateAttachment = (withImage || payload?.file || payload?.artworkRef) && localOnly;
    if (!privateAttachment && (withImage || payload?.artworkRef) && payload.allowVision &&
        payload.visionRoute && payload.visionRoute !== currentVisionRoute(imgCfg)) {
      throw new Error('看图接收方已变更，请重新确认图片接收方');
    }
    const visionOn = !privateAttachment && !!withImage && payload.allowVision !== false && (imgCfg.vision || payload.visionOnce === true);
    const decoded = withImage ? decodeDataUrl(withImage) : null;
    if (withImage && !decoded) throw new Error('图片格式不对或超过 8MB');
    if (decoded) checkPixels(imageDimensions(decoded.buf));
    let attachment = privateAttachment ? null : payload?.file;
    let fileReply = privateAttachment ? LOCAL_ONLY_NOTICE : '';
    if (!fileReply && !attachment && !withImage && clean) {
      const authorization = store.settings.fileAccess;
      const found = await readMentionedAttachment(clean, fileReadSettings(), attachmentCharCap());
      if (found?.ok) {
        if (authorization === store.settings.fileAccess) attachment = found;
        else fileReply = '读取设置在查找文件时变更了，请再说一次文件名。';
      } else fileReply = found?.reason || '';
    }
    if (attachment && ((payload?.fileRoute && payload.fileRoute !== initialFileRoute) || fileRoute() !== initialFileRoute)) {
      throw new Error('文件接收方已变更，请重新确认后发送');
    }
    if (attachment && !brain.isUsable(store.settings.active)) throw new Error('当前对话服务商不可用，文件没有发送，请重新选择服务商');
    const cancelDraw = !withImage && !attachment && simpleDrawCancellation(original);
    const lookup=localOnly?localQuestion(clean):clean;
    const query=!withImage && !attachment && !payload?.artworkRef && !cancelDraw && !fileReply && matchQuery(lookup,store.persona.name);
    const unclear=!withImage && !attachment && !payload?.artworkRef && !cancelDraw && drawingInquiry(clean)?.kind==='unclear';
    const { artwork, ref } = fileReply || query || unclear ? {artwork:null, ref:''} : cancelDraw ? { artwork:{reason:'好的，这次不画。'}, ref:'' } :
      await resolveArtwork(payload, clean, attachment, withImage, decoded);
    if (localOnly && artwork) fileReply = artworkMemoryReply(artwork, '按你的要求只看本地记录');
    if (!clean && !decoded && !attachment) throw new Error('空消息');
    return { attachment, fileReply, artwork, ref, imgCfg, localOnly, initialVision, initialFileRoute,
      privateAttachment, visionOn, decoded, cancelDraw,query,lookup };
  }

  async function routeTurn(payload, { clean, withImage }, media) {
    if(media.discussion) return {discussion:true,listening:media.listening,hasAttachment:false,directDraw:false,
      localReply:media.localOnly?'这次只在本机处理，没有执行例句里的操作，也没有发送给模型。':'',
      localProvider:media.localOnly?'仅本机':undefined};
    if(media.skillCommand) return {localProvider:'本机技能本',hasAttachment:false,directDraw:false};
    if(media.replay) return {localReply:media.replay.reply,localProvider:'本机画册',replay:media.replay,
      hasAttachment:false,directDraw:false};
    const {capabilityQuestion}=media;
    const { fileReply, artwork, localOnly, initialFileRoute, visionOn } = media;
    let { attachment } = media;
    if(!localOnly && !capabilityQuestion && !fileReply && !artwork && !attachment && !withImage && !payload?.artworkRef){
      const settings=store.settings;
      const research=require('../core/research-drawing');
      const plan=research.planFor(clean,settings);
      if(plan){
        const stop=localReply=>({localReply,localProvider:'本机助手',hasAttachment:false,directDraw:false});
        if(plan.reply)return stop(plan.reply);
        plan.current=research.watchSettings(store);
        const answer=await askBox({type:'question',title:'确认这几步操作',message:plan.confirm+'？',
          detail:'只搜索列出的词。缺少搜索结果就不画图。取消后所有步骤都不执行。',
          buttons:['确认','取消'],defaultId:1,cancelId:1});
        if(answer.response!==0)return stop('已取消，没有搜索、画图或设置提醒。');
        if(!plan.current())return stop('设置已变化，没有搜索、画图或设置提醒。');
        return {plan,timed:plan.timed,intentSettings:settings,hasAttachment:false,directDraw:true};
      }
    }
    const pair=!localOnly && !capabilityQuestion && !fileReply && !artwork && pairedTasks(clean);
    let { localReply, localProvider, timed, view } = pair && (pair.draw || (!attachment && !withImage))
      ? {localReply:pair.clock,localProvider:'本机提醒',timed:pair.timed}
      : localAnswer(media.lookup ?? clean, fileReply, attachment || withImage || artwork, capabilityQuestion,media.query);
    if(media.query?.kind==='album' && !view) localReply=await albumSummary(store,workshop);
    if(localOnly) {
      return {localReply:localReply || '这句话还不能只靠本机处理。我没有把它发给模型。',
        localProvider:localProvider || '仅本机',view,hasAttachment:false,directDraw:false};
    }
    const directDraw=!!pair?.draw || (!capabilityQuestion && !timed && !artwork && !localReply && looksLikeDrawAsk(clean));
    let suggestion={};
    if (!capabilityQuestion && !localReply && !timed && !directDraw && !artwork && !attachment && !withImage && !localOnly &&
        !payload?.artworkRef && !/https?:\/\//i.test(clean)) {
      suggestion=await assessTurn(clean,initialFileRoute);
      if (suggestion.reply) { localReply=suggestion.reply; localProvider='本机助手'; }
      if (suggestion.plan?.attachment) attachment=suggestion.plan.attachment;
      if (suggestion.plan?.timed) { timed=suggestion.plan.timed; localProvider='本机提醒'; }
    }
    const {plan,decision}=suggestion;
    const action=plan && !plan.attachment && !plan.drawing && !plan.web && !plan.timed ? suggestion : null;
    const attachmentText = attachmentExcerpt(attachment);
    if (!localReply && !action && !timed && !artwork && (clean || attachmentText || visionOn) && !brain.hasUsable()) throw new Error('还没有可用的服务商：请先打开设置，添加一家并填写钥匙');
    return { attachmentText, soundResult:attachment?.soundResult===true, localReply, localProvider, timed, plan, decision, action, capabilityQuestion, view,
      intentSettings:suggestion.settings, directDraw, hasAttachment:!!attachment, drawText:pair?.draw };
  }

  async function recordInput({ original }, { ref, decoded, privateAttachment, cancelDraw, fileReply, artwork, localOnly, attachment }, attachmentText) {
    // 它要看的图先落盘（聊天记录只留路径，绝不留 base64）
    let inputImage = ref;
    if (decoded && !privateAttachment) {
      try {
        const saved = await saveImage(path.join(store.dir, '图片'), decoded.buf, extForMime(decoded.mime), new Date(), '看');
        inputImage = saved.rel;
      } catch (e) { throw new Error('图片保存失败：' + e.message); }
    }
    const defaultRequest=attachment?.soundResult===true?'（分享了一段声音的识别文字）':'请读一下这个文件。';
    const textForHistory = attachmentText ? (original || defaultRequest) + '\n\n' + attachmentText : original || '（给你看一张图）';
    // 留住这条消息的引用：发送失败时按引用把它摘掉，比"看最后一条内容对不对"可靠
    const before = store._chatInteraction();
    const previousInteraction = before.lastInteraction;
    web.cancelAutonomous();
    const meta = inputImage ? {image:inputImage} : {};
    if(!original)meta.noInputText=true;
    if(localOnly) meta.localOnly=true;
    if (textForHistory.includes('附件《')) meta.textLength = attachmentText
      ? textForHistory.length - attachmentText.length - 2 : textForHistory.length;
    const userItem = await addImageTurnMessage('user',textForHistory,meta,!!decoded);
    if (cancelDraw && !fileReply) {
      try {
        const matched = stopDrawingWish(store, original, workshop.nextWish(new Date()), new Date(userItem.time), workshop);
        if (!matched) artwork.reason = '这次不画了。没有找到对应的待画任务。';
        sendVisible('child-workshop-changed');
      } catch (err) { artwork.reason = '这次不画了，但没能完整保存取消状态：' + err.message; }
    }
    return { before, previousInteraction, textForHistory, userItem };
  }

  async function openUserTurn(payload) {
    const input = parseTurnInput(payload);
    const media = await prepareMedia(payload,input);
    if(!media.discussion && !media.attachment && !input.withImage && !input.code && !media.fileReply)
      withdrawPending(input.clean);
    const route = await routeTurn(payload,input,media);
    const saved = await recordInput(input,media,route.attachmentText);
    // 用户原话写盘成功后才允许建立草稿，避免发送失败时留下幽灵技能。
    if(media.skillCommand) route.localReply=media.skillCommand();
    const { plan, decision, timed, localReply, directDraw, drawText, ...fields } = route;
    const { artwork, imgCfg, initialVision, initialFileRoute } = media;
    const { clean, withImage } = input;
    const drawRequested = directDraw || !!plan?.drawing;
    const reminder = media.localOnly || fields.discussion || fields.capabilityQuestion || timed || localReply || artwork || plan || decision?.keys?.includes('reminder') ||
      (imgCfg.drawMode === 'pixel' && drawRequested) ? null : maybeParseReminder(clean,saved.userItem);
    return { ...saved, ...fields, clean:drawText || clean, withImage, decoded:media.visionOn ? media.decoded : null,
      imgCfg, plan, decision, reminder, artwork, localReply, timed, drawRequested, initialVision, initialFileRoute };
  }

  async function removeUnlinkedTurnImage(rel) {
    if (!rel || store.locked || store.history.messages.some(m => m?.image === rel)) return;
    try {
      const file = storedImagePath(path.join(store.dir, '图片'), rel);
      await fs.promises.unlink(file);
    } catch (err) {
      if (err.code !== 'ENOENT') console.log('[图片] 未能清理失败轮次的图片：' + err.message);
    }
  }

  async function addImageTurnMessage(role, text, meta, ownsImage) {
    try { return await store.addChatMessage(role, text, meta); }
    catch (err) {
      if (ownsImage) await removeUnlinkedTurnImage(meta?.image);
      throw err;
    }
  }

  // 回复失败且没有保留部分回复时，恢复本轮之前的计数、心情及交互时间。
  async function rollbackTurn(userItem, before) {
    if (!store.history.messages.includes(userItem)) return;
    store._withRollback(['history','emotion'], () => {
      store._undoChatAppend(userItem,before);
      store.saveHistory();
      store.saveEmotion();
    });
    if (userItem.image?.startsWith('图片/看-')) await removeUnlinkedTurnImage(userItem.image);
  }

  return { openUserTurn, rollbackTurn, executeSuggestion, saveChatReminder };
}

module.exports = { createChatInput };
