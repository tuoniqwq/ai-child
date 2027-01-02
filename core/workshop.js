const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { digest } = require('./archive-text');
const { drawingSubject,drawingReceipt,sharedDrawings,released } = require('./proactive');
const { localDateKey, validCalendarDay } = require('./util');
const { subjectKey, drawingStopped, mayScheduleDrawing, generatedImagePath, saveImage, toDataUrl, IMAGE_DIR_NAME, EDITABLE_PIXEL_SIZES, storedImageRoot } = require('./image');
const { storedImagePath } = require('./imagefs');
const {backgroundRows} = require('./file-context');
const { validRoom, recoverRoom, visitRoom, plantView } = require('./room');
const agency=require('./agency');
const {enabled}=require('./comfort');
const plans=require('./plan-state');
const garden=require('./garden');
const climate=require('./plant-climate');

const WORKSHOP_FILE = 'workshop.json';
const POTS = ['clay','green','blue'];
const ORIGINAL = /^图片\/像素画-[^/\\:\x00-\x1f]{1,100}\.png$/u;
const EDITION = /^图片\/共创-\d{8}-\d{6}(?:-\d+)?\.png$/u;
const PNG_HEADER = Buffer.from('89504e470d0a1a0a','hex');
const MAX_PNG_BYTES = 4 * Math.max(...EDITABLE_PIXEL_SIZES) ** 2 + 64 * 1024;
const SIZE_ERROR = '只接受 128×128、256×256 或 512×512 的 PNG 像素画';
const states = ['waiting','failed','finished'];
const byNewestName = new Intl.Collator(undefined, {numeric:true});

function workshopDefaults() {
  return { plant:null, wishes:[], editions:[], topics:[], room:null };
}

function validPlant(plant) {
  return plant === null || !!(plant && typeof plant.name === 'string' && POTS.includes(plant.pot) &&
    validCalendarDay(plant.planted) && (plant.watered === null || validCalendarDay(plant.watered)) &&
    Number.isSafeInteger(plant.waters) && plant.waters >= 0 && climate.valid(plant.climate) &&
    (plant.faded===undefined || validCalendarDay(plant.faded)));
}
function recoverPlant(plant){
  if(validPlant(plant))return plant;
  if(!plant || typeof plant!=='object')return null;
  const {climate:damaged,faded,...old}=plant;
  return validPlant(old)?old:null;
}
const validWish = w => w && ['id','subject','quote','time'].every(k => typeof w[k] === 'string' && w[k]) &&
  states.includes(w.status) && (w.status !== 'finished' || validDrawing(w.image));
const validEdition = e => e && ORIGINAL.test(e.original) && EDITION.test(e.image) && typeof e.note === 'string' && typeof e.time === 'string';
const validTopic = topic => topic && typeof topic.id === 'string' && topic.id && typeof topic.text === 'string' &&
  topic.text.length > 0 && topic.text.length <= 240 && typeof topic.proactive === 'boolean' &&
  typeof topic.done === 'boolean' && typeof topic.offered === 'boolean' && typeof topic.created === 'string';

function recoverList(items, valid, identity) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  return items.filter(item => {
    if (!valid(item) || seen.has(item[identity])) return false;
    seen.add(item[identity]);
    return true;
  });
}

function validWorkshop(value) {
  if (!value || !Array.isArray(value.wishes) || !Array.isArray(value.editions)) return false;
  const { plant, wishes, editions, topics, room } = value;
  return garden.valid(value.garden) && require('./story').valid(value.story) && validPlant(plant) && validRoom(room) && (value.autoWater===undefined || typeof value.autoWater==='boolean') &&
    recoverList(wishes, validWish, 'id').length === wishes.length &&
    recoverList(editions, validEdition, 'image').length === editions.length &&
    (topics === undefined || (Array.isArray(topics) && topics.length <= 50 &&
      recoverList(topics, validTopic, 'id').length === topics.length));
}

function loadWorkshop(store) {
  const defaults = workshopDefaults();
  const source = { ...defaults, ...store._load(WORKSHOP_FILE, defaults) };
  if (validWorkshop(source)) return source;
  const repaired = { ...source, autoWater:source.autoWater===true,
    garden:garden.recover(source.garden),
    story:require('./story').recover(source.story),
    plant: recoverPlant(source.plant), room:recoverRoom(source.room),
    wishes:recoverList(source.wishes, validWish, 'id'), editions:recoverList(source.editions, validEdition, 'image'),
    topics:recoverList(source.topics, validTopic, 'id').slice(0,50)
  };
  const file = path.join(store.dir, WORKSHOP_FILE);
  try { fs.copyFileSync(file, file + '.broken-' + randomUUID(), fs.constants.COPYFILE_EXCL); }
  catch (err) {
    store.workshopSaveBlocked = true;
    console.log('[小屋] 原件暂未留底，只读取可恢复的数据：' + err.message);
    return repaired;
  }
  try { store._save(WORKSHOP_FILE,repaired,true); }
  catch (err) { console.log('[小屋] 修复结果暂未保存：' + err.message); }
  return repaired;
}


function validDrawing(rel) {
  return typeof rel === 'string' && rel.startsWith('图片/') && generatedImagePath(rel);
}

function candidateWishes(messages) {
  const candidates = [];
  for (const turn of backgroundRows(messages,160,new Date()).reverse()) {
    if (turn?.role !== 'assistant' || turn.image || turn.drawingCancelledAt || !Number.isFinite(Date.parse(turn.time))) continue;
    const subject = drawingSubject(turn.content);
    if (subject) candidates.push({
      id:turn.archiveId || digest(turn), subject, quote:String(turn.content).slice(0,180), time:turn.time
    });
  }
  return candidates;
}

function withinPNG(buffer, exact) {
  if (buffer.length < 24 || buffer.length > MAX_PNG_BYTES || !buffer.subarray(0,8).equals(PNG_HEADER) ||
      buffer.toString('ascii',12,16) !== 'IHDR') return false;
  const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20);
  return width === height && width > 0 && (EDITABLE_PIXEL_SIZES.includes(width) || (!exact && width < 128));
}

class Workshop {
  constructor(store) {
    this.store = store;
    this.state = loadWorkshop(store);
    store.acceptGarden=(offer,result,now)=>this.acceptGarden(offer,result,now);
    require('./reading').restore(store.dir,this.state.story?.book);
    this.publish();
    this.dir = path.join(store.dir, IMAGE_DIR_NAME);
    // 作品已落到聊天、但更新心愿时中断的情况，只补状态，不再生成图片。
    this.needsReconcile=true;
    store.onGoalActivity=(kind,time)=>{
      try {
        const story=require('./story'), current=story.get(this);
        const next=require('./goals').advance(current,kind,new Date(time));
        if(next!==current) story.save(this,next);
      } catch(err) { console.log('[小屋] 目标进度稍后补记：'+err.message); }
    };
    store.onSharedDrawing=m=>{
      store.onGoalActivity('drawing',m.time);
      try { this.clearDelivered([m]); this.settlePromises([m]); }
      catch(err) {
        this.needsReconcile=true;
        console.log('[小屋] 画作约定稍后补记：'+err.message);
      }
    };
    this.syncDelivery();
  }

  // 只补写进度，写盘恢复前不把已发出的图再交给自动绘图。
  syncDelivery() {
    if(!this.needsReconcile && !(Date.now()>=this.recheckDeliveryAt)) return true;
    try {
      this.reconcileWishes();
      this.needsReconcile=false;
      return true;
    } catch (err) {
      console.log('[小屋] 暂未同步画作：'+err.message);
      return false;
    }
  }

  publish() {
    this.store.story=this.state.story;
    this.store.workshopRoom=this.state.room;
    this.store.workshopPlant=this.state.plant;
    this.store.workshopGarden=this.state.garden;
    this.store.workshopWishes=this.state.wishes;
    this.store.lastSharedArt=this.state.editions?.at(-1)?.time;
    if(this.publishedEditions!==this.state.editions) {
      this.publishedEditions=this.state.editions;
      this.store.sharedOriginals=new Set(this.state.editions.map(e=>e.original));
      this.store.sharedArtDays=this.state.editions.slice(-12).map(e=>e.time);
    }
    this.store.autoWater=this.state.autoWater===true;
  }

  // 约定的完成状态要比近期聊天保留得更久。重启时也可补记已落盘的旧画。
  settlePromises(rows) {
    const pending=(this.store.promises?.items || []).filter(p=>p && p.by!=='user' && !p.done && !p.cancelledAt && !p.expiredAt);
    if(!pending.length) return;
    const receipt=drawingReceipt(this.store,rows);
    const changed=[];
    for(const p of pending) {
      const time=receipt(p);
      if(!time) continue;
      changed.push(p);
      p.done=true;
      p.finishedAt=time;
    }
    if(!changed.length) return;
    try { this.store.savePromises(); }
    catch(err) {
      for(const p of changed) { p.done=false;delete p.finishedAt; }
      throw err;
    }
  }

  // 手动画的新图也能交付同一画题。只移除早于交付的队列记录，原图仍留在本地。
  clearDelivered(rows) {
    const {emotion}=this.store;
    const queue=[emotion.undeliveredDrawing,...(Array.isArray(emotion.pausedDrawings)?emotion.pausedDrawings:[])].filter(Boolean);
    if(!queue.length) return;
    const {delivered}=sharedDrawings(rows || backgroundRows(this.store.history.messages));
    const keep=queue.filter(d=>!delivered(this.store,d));
    if(keep.length===queue.length) return;
    this.store._withRollback(['emotion'],()=>{
      emotion.undeliveredDrawing=keep[0];
      emotion.pausedDrawings=keep.slice(1);
      this.store.saveEmotion();
    });
  }

  // 改钟后不提前完成心愿。到达下一张画的记录时间，再在正常查询时核对，无需常驻定时器。
  deliveryRows() {
    const now=Date.now();
    this.recheckDeliveryAt=Infinity;
    const rows=backgroundRows(this.store.history?.messages || []).filter(m=>{
      if(m.role!=='assistant' || !m.image) return false;
      const time=Date.parse(m.time);
      if(time>now) this.recheckDeliveryAt=Math.min(this.recheckDeliveryAt,time);
      return time<=now;
    });
    // 调钟或恢复存档后，追加顺序可能和交付时间不同。仅排序临时的图片列表。
    return rows.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
  }

  reconcileWishes() {
    const rows=this.deliveryRows();
    this.clearDelivered(rows);
    this.settlePromises(rows);
    if(!this.state.wishes.some(w=>w.status!=='finished' && !w.cancelledAt)) return;
    const completed=new Set(this.state.wishes.map(w=>w.image).filter(Boolean));
    const latest=new Map();
    for(const m of rows) {
      if(m?.role!=='assistant' || m.fileOrigin || !validDrawing(m.image) || !m.drawingSubject || completed.has(m.image)) continue;
      latest.set(subjectKey(m.drawingSubject),m);
    }
    let changed=false;
    const wishes=this.state.wishes.map(w=>{
      const key=subjectKey(w.subject), pic=latest.get(key);
      if(w.status==='finished' || w.cancelledAt || !pic || !(Date.parse(pic.time)>=Date.parse(w.resumedAt || w.time)) ||
          w.pausedUntil>Date.parse(pic.time) || drawingStopped(this.store,w.subject,w.time,new Date(pic.time))) return w;
      changed=true;
      latest.delete(key);
      return {...w,status:'finished',image:pic.image,finishedAt:pic.time};
    });
    if(changed) this.commit({...this.state,wishes});
  }

  topics() { return this.state.topics; }

  changeTopic(action, value) {
    let topics = this.topics();
    if (action === 'add') {
      const text = typeof value?.text === 'string' ? value.text.trim().slice(0, 240) : '';
      if (!text) throw new Error('请先写下想接着聊的事');
      if (topics.length >= 50) throw new Error('便签已满，请先清理一张旧便签');
      if(value.thread===true && (require('./fileaccess').localOnlyRequest(text) ||
        text.split(/\r?\n/).some(line=>this.store.story?.codes?.some(t=>t.key===line.trim())))) throw Error('本机限定的内容不能用于续聊，请另写一句');
      topics = [...topics, { id:randomUUID(), text, ...(value.thread===true?{thread:true}:{}), proactive:value.proactive === true, done:false, offered:false, created:new Date().toISOString() }];
    } else {
      const existing = topics.find(topic => topic.id === value);
      if (!existing) throw new Error('这张便签已经移除了');
      if (action === 'remove') topics = topics.filter(topic => topic !== existing);
      else if (action === 'done' || action === 'reopen' || action === 'pass' || action === 'offer') {
        if (action === 'offer' && existing.offered) return topics;
        if(action==='pass' && (!existing.thread || existing.done || existing.offered)) return topics;
        const next = action==='pass'?{...existing,passed:true}:action === 'offer' ? { ...existing, offered:true } :
          { ...existing, ...(existing.thread && action==='reopen'?{created:new Date().toISOString(),passed:false}:{}), done:action === 'done', offered:action === 'done' && existing.offered };
        topics = topics.map(topic => topic === existing ? next : topic);
      } else throw new Error('不认识这项便签操作');
    }
    this.commit({ ...this.state, topics });
    return topics;
  }

  topicCue() {
    return this.topicCues()[0] || null;
  }

  topicCues(now=new Date()) {
    return this.topics().filter(item => require('./continuity').topicOpen(item,now))
      .map(item => ({ type:'topic', id:item.id, text:item.text,...(item.thread?{thread:true}:{}) }));
  }

  topicStillAllowed(id,now=new Date()) {
    return this.topics().some(item => item.id === id && require('./continuity').topicOpen(item,now));
  }

  furnishRoom(action, value, now=new Date()) {
    const preference=['choose','visit','tick'].includes(action) ? agency.focus(this.store,now) ||
      (action==='visit' && this.state.room?.autoBuy && enabled(this.store,'room')?'save':'') : '';
    const result = require('./house-state').update(this,action,value,now,preference,visitRoom);
    if(action==='peek'||result.room===this.state.room) return result;
    const previous=this.state.room?.items.length || 0;
    if(result.room.items.length>previous) result.room.items.at(-1).acquired=now.toISOString();
    if (JSON.stringify(this.state.room) !== JSON.stringify(result.room)) {
      const changed=JSON.stringify(this.state.room?.items || [])!==JSON.stringify(result.room.items) ||
        (this.state.room?.house?.extra.length||0)!==(result.room.house?.extra.length||0);
      this.commit({ ...this.state, room:result.room });
      const old=this.store.emotion.life?.room;
      if(old?.id && !require('./house').layout(result.room).some(p=>p.id===old.id && p.space!=='store' &&
          p.slot===old.slot && (!old.space || p.space===old.space))) {
        try { require('./life').roomActivity(this.store,result.room,now); }
        catch(err) { console.log('[小屋] 家具已保存，活动稍后刷新：'+err.message); }
      }
      if(changed) this.store.skills?.result('room');
    }
    return result;
  }

  commit(next) {
    if (this.store.locked) throw new Error('正在切换记忆，请重新打开程序');
    if (this.store.workshopSaveBlocked) throw new Error('小屋记录损坏且暂时无法留底，已暂停保存');
    if(next.wishes!==this.state.wishes) next=plans.settle(next);
    const planChanged=next.story?.plans!==this.state.story?.plans;
    this.store._save(WORKSHOP_FILE, next, true);
    this.state = next;
    this.publish();
    if(planChanged) this.onPlansChanged?.();
  }

  stopWish(key, before, until) {
    const next=plans.stop(this.state,key,before,until);
    if(next!==this.state) this.commit(next);
  }

  getWishes(limit=12) {
    this.syncDelivery();
    const now = new Date();
    const pinned = new Set(this.state.wishes.map(w => w.id));
    const visible = w => !w.cancelledAt && !drawingStopped(this.store, w.subject, w.time, now, false);
    const pauses = this.store.emotion?.drawingStops;
    const withPause = w => {
      if (w.status === 'finished' || !Array.isArray(pauses)) return w;
      const pause = pauses.findLast(s => s?.until > now.getTime() && s.before >= Date.parse(w.time) && s.key === subjectKey(w.subject));
      return pause ? {...w,pausedUntil:Math.max(w.pausedUntil||0,pause.until)} : w;
    };
    const wishes=this.state.wishes.filter(w=>w.status==='finished' || visible(w)).map(withPause).map(w=>({
      ...w,...(this.state.story?.plans.some(p=>p.id===w.id && p.stage==='draw')?{planActive:true}:{}),
      awaitingDelivery:w.status!=='finished' && plans.drawingStatus(this.store,w.subject,w.time,w.id,now,w.resumedAt || w.time)==='已画好，待分享'
    }));
    return { wishes,
      suggestions:candidateWishes(this.store.history.messages).filter(w => !pinned.has(w.id) && visible(w) &&
        !released(this.store,w.subject,w.time)).slice(0,limit).map(withPause) };
  }

  pin(id) {
    if (this.state.wishes.some(w => w.id === id)) return this.getWishes();
    const source = candidateWishes(this.store.history.messages).find(item => item.id === id);
    if (!source || drawingStopped(this.store, source.subject, source.time, new Date(), false)) throw new Error('这条想法已离开近期聊天，请刷新想法列表');
    const alreadyDrawn = this.deliveryRows().findLast(m =>
      m?.role === 'assistant' && !m.fileOrigin && validDrawing(m.image) && Date.parse(m.time) >= Date.parse(source.time) &&
      m.drawingSubject && subjectKey(m.drawingSubject) === subjectKey(source.subject));
    const wish = alreadyDrawn
      ? { ...source, status:'finished', image:alreadyDrawn.image, finishedAt:alreadyDrawn.time }
      : { ...source, status:'waiting' };
    this.commit({ ...this.state, wishes:[...this.state.wishes,wish] });
    return this.getWishes();
  }

  unpin(id) {
    if(this.state.story?.plans.some(p=>p.id===id && p.stage==='draw')) throw Error('请先在「故事 → 计划」里取消这项计划');
    this.commit({ ...this.state, wishes:this.state.wishes.filter(w => w.id !== id) });
    return this.getWishes();
  }

  recordDrawing(subject, image, wishId = null) {
    const key = subjectKey(subject);
    if (!key || (image && !validDrawing(image))) return;
    const now = new Date();
    const wish = this.state.wishes.find(w => (!wishId || w.id === wishId) && w.status !== 'finished' && !w.cancelledAt &&
      !(Date.parse(w.time)>+now) &&
      !(w.pausedUntil > now.getTime()) && !drawingStopped(this.store, w.subject, w.time, now) &&
      subjectKey(w.subject) === key);
    if (!wish) return false;
    const wishes = this.state.wishes.map(w => {
      if (w !== wish) return w;
      return image ? { ...w, status:'finished', image, finishedAt:now.toISOString() } :
        { ...w, status:'failed', failedAt:now.toISOString(), failures:(Number.isSafeInteger(w.failures)?w.failures:0)+1 };
    });
    try { this.commit({ ...this.state, wishes }); }
    catch (err) {
      if(image) this.needsReconcile=true;
      throw err;
    }
    return true;
  }

  nextWish(now) {
    if(!this.syncDelivery()) return null;
    const scheduled = new Set((this.store.promises?.items || []).filter(p =>
      p && !p.done && !p.expiredAt && !p.cancelledAt && (p.by || 'child') === 'child' && Date.parse(p.dueAt) > now.getTime()
    ).map(p => subjectKey(drawingSubject(p.text, true))));
    return this.state.wishes.find(w => w.status!=='finished' && !scheduled.has(subjectKey(w.subject)) &&
      mayScheduleDrawing(this.store,w.subject,w.time,now)) || null;
  }

  getPlant(now = new Date()) {
    return plantView(this.state.plant,now,this.state.story?.weather);
  }

  // 生长不依赖模型或自主开关。每日本地存一次，开花和自然留种时立即保存。
  growPlant(now=new Date()){
    const p=this.state.plant;
    if(!p || p.faded || this.store.locked || p.planted>localDateKey(now) ||
      p.watered>localDateKey(now) || (p.climate && p.climate.at>=climate.hour(now)))return false;
    const next=garden.settle(this.state,now);
    if(p.climate && p.climate.at+24>climate.hour(now) && p.bloomed===next.plant.bloomed && !next.plant.faded)return false;
    this.commit(next);
    return true;
  }

  acceptGarden(offer,result,now) {
    const next=garden.decide(this.store,this.state,offer,result,now);
    if(next){this.commit(next);this.onGardenChanged?.();}
  }

  visitWindow(now=new Date()) {
    if(this.store.locked || !enabled(this.store,'room'))return false;
    const next=garden.arrival(this.state,now);
    if(!next)return false;
    this.commit({...this.state,garden:next});
    return true;
  }

  setAutoWater(value) {
    if(typeof value!=='boolean') throw new Error('请选择是否自动浇水');
    if(this.state.autoWater!==value) this.commit({...this.state,autoWater:value});
    return value;
  }

  // 与手动浇水共用按日去重。不开机的日子不补浇，不为浏览相册改变植物。
  careForPlant(now=new Date()) {
    if(!this.state.plant || this.store.locked)return false;
    const view=this.getPlant(now);
    if(this.state.autoWater===true && now.getHours()>=7 && now.getHours()<21 &&
        view.canWater && view.needsWater && !view.drinkingRain && view.temperature>3) {
      this.tendPlant('water',null,now,true);
      return true;
    }
    this.growPlant(now);
    return false;
  }

  tendPlant(action, value, now = new Date(), automatic=false) {
    const today = localDateKey(now);
    const view=this.getPlant(now);
    if(view?.clockBack && ['site','water','collect','sow'].includes(action))throw Error('电脑时间早于花盆记录，请核对时间');
    const state=garden.settle(this.state,now);
    let plant = state.plant;
    if (action === 'plant') {
      plant ||= garden.seed(value??'pink',now,'clay',null,false,state.story?.weather);
    } else if(['collect','autoGrow','sow','press','display'].includes(action)){
      this.commit(garden.change(state,action,value,now,view?.stage));
      return this.getPlant(now);
    } else {
      if (!plant) throw new Error('先种下一盆植物');
      plant = { ...plant };
      if (action === 'water') {
        if (plant.watered === today) return this.getPlant(now);
        if(plant.faded)throw Error('花期已经结束，可以种下一代。');
        if(!view.canWater)throw Error('盆土已经很湿了，先让它排水。');
        plant.climate.soil=Math.min(100,plant.climate.soil+40);
        plant.watered = today;
        plant.wateredBy=automatic?'child':'user';
        const who=automatic?'byChild':'byUser';
        plant[who]=(plant[who]||0)+1;
        plant.waters++;
      } else if(action==='site' && climate.isSite(value)){
        plant.climate.site=value;
      } else if (action === 'rename') {
        const name = typeof value === 'string' && value.trim().slice(0,18);
        if (!name) throw new Error('请填一个名字');
        plant.name = name;
      } else if (action === 'pot' && POTS.includes(value)) {
        plant.pot = value;
      } else throw new Error('无法执行这项花盆操作');
    }
    let next={...state,plant};
    if(action==='water' && plant.flowerId && next.garden){
      const flowers=next.garden.flowers.map(f=>f.id===plant.flowerId?
        {...f,waters:plant.waters,byUser:plant.byUser||0,byChild:plant.byChild||0}:f);
      next.garden={...next.garden,flowers};
    }
    this.commit(next);
    return this.getPlant(now);
  }

  imageRoot() {
    return storedImageRoot(this.dir);
  }

  imageFile(rel) {
    if (!ORIGINAL.test(rel) && !EDITION.test(rel)) throw new Error('请选择画册里的像素画');
    return storedImagePath(this.dir, rel);
  }

  readDrawing(rel) {
    let file;
    try { file = this.imageFile(rel); }
    catch (err) { if (err.code === 'ENOENT') throw new Error('这张像素画已移动或缺失'); throw err; }
    if (fs.statSync(file).size > MAX_PNG_BYTES) throw new Error('像素画文件过大');
    const image = fs.readFileSync(file);
    if (!withinPNG(image,EDITION.test(rel))) throw new Error('这张像素画的格式或尺寸不支持');
    return toDataUrl(image,'image/png');
  }

  async getGallery() {
    let originals = [];
    try {
      const root = this.imageRoot();
      const stat = await fs.promises.stat(root);
      const key = [stat.dev,stat.ino,stat.mtimeMs,stat.ctimeMs].join(':');
      if (key === this.galleryIndex?.key) originals = this.galleryIndex.originals;
      else {
        const files = await fs.promises.readdir(root, {withFileTypes:true});
        originals = files.filter(f=>f.isFile()).map(f=>IMAGE_DIR_NAME+'/'+f.name).filter(rel=>ORIGINAL.test(rel));
        originals.sort((a,b)=>byNewestName.compare(b,a));
        this.galleryIndex = { key, originals };
      }
    }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const titles = new Map();
    for (const m of this.store.history.messages) {
      if (m?.role === 'assistant' && m.image && (m.drawingSubject || !titles.has(m.image))) {
        titles.set(m.image, m.drawingSubject || String(m.content || '').slice(0,36));
      }
    }
    for (const wish of this.state.wishes) if (wish.image && !titles.has(wish.image)) titles.set(wish.image,wish.subject);
    if (originals.some(rel => !titles.has(rel))) {
      const { archivedArtworks } = require('./historyview');
      const missing = new Set(originals.filter(rel => !titles.has(rel)));
      const old = await archivedArtworks(this.store).catch(() => []);
      for (const m of old) if (missing.has(m.image)) {
        const title = m.drawingSubject || String(m.content || '').slice(0,36);
        if (title) titles.set(m.image, title);
      }
    }
    return { originals:originals.map(rel=>({rel,title:titles.get(rel)||path.basename(rel,'.png')})), editions:this.state.editions };
  }

  async saveEdition({ original, dataUrl, note }, nativeImage) {
    if (typeof original !== 'string' || !ORIGINAL.test(original)) throw new Error('请先选一张原画');
    this.imageFile(original);
    const prefix = 'data:image/png;base64,';
    if (typeof dataUrl !== 'string' || dataUrl.length > prefix.length + Math.ceil(MAX_PNG_BYTES/3)*4 || !dataUrl.startsWith(prefix)) {
      throw new Error(SIZE_ERROR);
    }
    const bytes = Buffer.from(dataUrl.slice(prefix.length),'base64');
    if (!withinPNG(bytes,true)) throw new Error(SIZE_ERROR);
    const decoded = nativeImage.createFromBuffer(bytes);
    const size = decoded.getSize();
    if (decoded.isEmpty() || size.width !== bytes.readUInt32BE(16) || size.height !== size.width) throw new Error('像素画文件无法解码');
    const now = new Date();
    const image = await saveImage(this.dir,decoded.toPNG(),'.png',now,'共创');
    const edition = { image:image.rel, original, note:typeof note === 'string' ? note.trim().slice(0,120) : '', time:now.toISOString() };
    try { this.commit({ ...this.state, editions:[...this.state.editions,edition] }); }
    catch (err) { await fs.promises.unlink(image.abs).catch(()=>{}); throw err; }
    return edition;
  }
}

module.exports = { Workshop, WORKSHOP_FILE, validWorkshop };
