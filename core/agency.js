'use strict';

const {enabled,canUse}=require('./comfort');
const {SLOTS}=require('./room');
const {catalog:FURNITURE,owned:possessions,labels}=require('./house');
const {localDateKey}=require('./util');
const notebook=require('./first-notebook');
const {roomSleeping}=require('./room-time');
const {cfgOf:imageConfig,mayScheduleDrawing,queuedDrawingReady}=require('./image');
const {cfgOf:webConfig}=require('./web');

// 选题和实际调度共享当天的可用范围。已画好的图不需要再花一次生成额度。
function tools(store,now) {
  const {settings,emotion}=store;
  const image=imageConfig(settings.image);
  const web=webConfig(settings.web);
  const day=localDateKey(now);
  const used=item=>item?.date===day?Number(item.count)||0:0;
  const queued=queuedDrawingReady(store,emotion.undeliveredDrawing,now) ||
    (Array.isArray(emotion.pausedDrawings) && emotion.pausedDrawings.some(d=>queuedDrawingReady(store,d,now)));
  const drawing=image.enabled && image.autonomous && image.maxPerDay>0;
  const generate=drawing && used(emotion.drawAutonomous)<image.maxPerDay &&
    (image.drawMode!=='pixel' || !settings.routes?.pixel || require('./provider-routing').taskAvailable(store,'pixel'));
  return {
    generate,draw:generate || (drawing && !!queued),
    web:web.enabled && web.autonomous && used(emotion.webAutonomous)<web.maxAutonomousPerDay,
    file:!!(settings.fileAccess?.enabled && settings.fileAccess.autonomousDirs?.length)
  };
}

// 独处记录只能选择已经开放的活动，不能指定网址、路径、画题或执行参数。
const activities={
  ...Object.fromEntries(FURNITURE.filter(f=>!f.legacy).map(f=>[f.id,'用'+f.name])),
  plant:'养植物',stool:'坐坐',table:'构思画',lamp:'灯下发呆',sofa:'休息',shelf:'读书',
  bird:'窗边看鸟',walk:'散步',save:'攒零钱'
};

function canOpenNotebook(store,now) {
  return !roomSleeping(now) && canUse(store,'room');
}

// 参考技能本真实的执行结果，独处只看到已允许选项的统计，不传教过的原文。
function practice(store,choices){
  if(!canUse(store,'growth') || !store.skills?.enabled)return '';
  const rows=[];
  for(const [choice,id,label] of [['draw','art','画图'],['web','web','查资料']]){
    if(!choices.includes(choice) || !store.skills.enabled(id))continue;
    const p=store.skills.data?.progress?.[id];
    if(p && (p.done || p.failed))rows.push(label+'完成'+p.done+'次'+(p.retry?'，上次未完成':''));
  }
  if(choices.includes('bedtime')){
    // 连载的 done 是收到好评的次数，实际练习次数另记在 tries。
    const serial=store.skills.data?.custom?.find(s=>s.serial && s.enabled);
    const tries=serial && store.skills.data.progress[serial.id]?.tries;
    if(tries)rows.push('睡前连载练习'+tries+'次');
  }
  return rows.length?' 技能本记录：'+rows.join('、')+'。可再试、探索别的或休息，次数不代表你的喜好。':'';
}

function questions(store,due,now) {
  const {settings}=store;
  const fields={};
  const choices=[];
  let notebookOffered=false;
  if(!due.some(k=>k!=='dream')) return {fields,choices};
  if(canUse(store,'outreach')) {
    choices.push('chat');
    if(settings.sulk?.enabled!==false) choices.push('quiet');
    const available=tools(store,now);
    for(const key of ['draw','web','file']) if(available[key]) choices.push(key);
    if(available.generate && canUse(store,'growth') && +now-Date.parse(store.emotion.lastInteraction)>=3*3600000)
      choices.push('sketch');
    if(choices.includes('sketch') && imageConfig(settings.image).drawMode==='pixel') choices.push('draft');
    if(store.skills?.invitation?.(now)) choices.push('bedtime');
    fields.next='只为这一次选一项 '+choices.join('/')+'，结合你自己的念头。'+
      (choices.includes('quiet')?'quiet 表示想独处。':'')+
      (choices.includes('sketch')?'sketch 表示自由画留在本机相册，不发聊天。':'')+
      (choices.includes('draft')?'draft 表示在相同额度内留一幅未完成的像素画，隔天再决定，不会自动续画。':'')+
      (choices.includes('bedtime')?'bedtime 表示邀请听连载。':'')+'不确定就留空。'+practice(store,choices);
  }
  if(enabled(store,'room')) {
    const owned=possessions(store.workshopRoom).map(item=>item.id);
    const furniture=FURNITURE.map(f=>f.id+' '+f.name+(owned.includes(f.id)?
      (store.workshopRoom.house?.places[f.id]?.space==='store'?'已收起':'已有·'+labels[f.use]):f.price)).join('/');
    fields.focus='从近况选在小屋想做的事，填一个英文键。'+
      (store.workshopRoom?'零钱 '+store.workshopRoom.coins+'。':'')+'家具与价格 '+furniture+'。'+
      (roomNote(store,now)||'')+
      '可以继续原来的活动、改选、为未买的家具攒钱、bird 看鸟、walk 散步、save 攒钱或 release 放下打算。没想法留空。';
    if(canOpenNotebook(store,now)) {
      notebookOffered=true;
      fields.focus+=' 也可填 notebook 翻一页《'+notebook.title+'》（小屋的来历），不感兴趣就跳过。';
    }
    if(store.story?.arrange) fields.place='想搬动 focus 对应的家具时，填'+SLOTS.join('、')+'之一，不想搬就留空。';
    const h=store.workshopRoom?.house;
    if(h?.projects) {
      const toys=FURNITURE.filter(f=>f.group===3 && owned.includes(f.id) && !h.places[f.id]?.manual && h.places[f.id]?.space!=='store');
      if(toys.length)fields.putAway='若换了兴趣，想把某件旧玩具暂时收好，可填 '+toys.map(f=>f.id).join('/')+'。没想法留空。';
    }
  }
  if(due.includes('mood') && settings.moodDrift?.enabled!==false)
    fields.feeling='若本次 mood 有具体经历支持，用两到六个字描述现在的感受，否则留空。不要因对方没来而预设感受。';
  return {fields,choices,notebookOffered};
}

function interpret(store,options,result,changes,now,finished=now) {
  const {fields,choices}=options;
  const next=enabled(store,'outreach') && choices.includes(result?.next) ? result.next : undefined;
  // 放下旧打算不需要编一段新经历。仍然按下方的依据检查限制新行动。
  if(fields.focus && enabled(store,'room') && result?.focus==='release') {
    changes.focus=null;
    if(store.emotion.life?.roomChoices?.length) changes.roomChoices=[];
  }
  // 梦境、空结果和资料中的单独指令不能充当新经历。
  const grounded=['thought','interest','growth','mood'].some(k=>changes[k]?.text) ||
    (enabled(store,'growth') && Object.hasOwn(changes,'pursuit'));
  if(!grounded) {
    // 缺少创作依据时，私人画也不能回退成公开活动。跳过本轮与独处开关无关。
    if(next==='sketch' || next==='draft') return 'skip';
    return next==='quiet' ? next : undefined;
  }
  // 翻一页不会改变已有家具偏好，也不把这本纪念册当作用户导入的书。
  if(options.notebookOffered && result.focus==='notebook' && enabled(store,'room') && !roomSleeping(now) && !roomSleeping(finished)) {
    changes.notebook={page:notebook.next(store.emotion.life?.notebook),time:finished.toISOString()};
  }
  if(fields.focus && enabled(store,'room') && typeof result.focus==='string' && Object.hasOwn(activities,result.focus)) {
    changes.focus={id:result.focus,time:now.toISOString()};
    if(enabled(store,'growth') && (FURNITURE.some(f=>f.id===result.focus) || ['walk','bird','save'].includes(result.focus))) {
      const previous=store.emotion.life?.roomChoices;
      changes.roomChoices=[...(Array.isArray(previous)?previous.slice(-23):[]),{...changes.focus}];
    }
    if(fields.putAway && store.workshopRoom?.house?.projects && result.putAway!==result.focus &&
      FURNITURE.some(f=>f.group===3 && f.id===result.putAway)) changes.focus.putAway=result.putAway;
    if(fields.place && store.story?.arrange && SLOTS.includes(result.place))
      changes.focus.place=result.place;
  }
  if(fields.feeling && changes.mood) {
    const feeling=require('./inner-life').label(result.feeling);
    if(feeling) changes.mood.feeling=feeling;
  }
  return next;
}

function preference(store,now) {
  if(!enabled(store,'room')) return;
  const item=store.emotion.life?.focus;
  const age=+now-Date.parse(item?.time);
  if(age>=0 && age<7*86400000 && typeof item.id==='string' && Object.hasOwn(activities,item.id)) return item;
}

function roomNote(store,now) {
  const pref=preference(store,now);
  if(!pref) return '';
  const furniture=FURNITURE.find(f=>f.id===pref.id);
  const missing=furniture && !possessions(store.workshopRoom).some(item=>item.id===pref.id);
  return '前些时候想'+activities[pref.id]+(missing?'，还没买'+furniture.name+'，要攒到'+furniture.price+'零钱':'')+'。这只是想法，可以改变。';
}

function focus(store,now) {
  const pref=preference(store,now);
  if(pref) return pref.id;
  if(!enabled(store,'room')) return '';
  if(store.workshopWishes?.some(w=>w.status==='waiting' && !w.cancelledAt && !(w.pausedUntil>+now) &&
    mayScheduleDrawing(store,w.subject,w.time,now))) return 'table';
  const goal=store.story?.goal;
  if(store.story?.book && goal?.kind==='reading' && !goal.paused && goal.days?.length<goal.target) return 'shelf';
  return '';
}

module.exports={questions,interpret,focus,preference,roomNote,tools};
