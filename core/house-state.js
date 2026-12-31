'use strict';
const kit=require('./house');
const {localDateKey,validCalendarDay}=require('./util');
const {generatedImagePath}=require('./image');
const {roomSleeping}=require('./room-time');
const {enabled}=require('./comfort');

const empty=()=>({extra:[],places:{},decor:{},stars:[],gifts:[],events:[],album:[],uses:{},book:'',projects:false});
const record=v=>v && typeof v==='object' && !Array.isArray(v);
const time=v=>typeof v==='string' && Number.isFinite(Date.parse(v));
const image=v=>typeof v==='string' && (generatedImagePath(v)||/^图片\/共创-\d{8}-\d{6}(?:-\d+)?\.png$/.test(v));
const place=p=>record(p) && (p.space==='store'||kit.space(p.space)) &&
  Number.isInteger(p.x) && p.x>=10 && p.x<=230 && Number.isInteger(p.y) && p.y>=74 && p.y<=136;
const theme=(key,value)=>Object.hasOwn(kit.themes,key) && Number.isInteger(value) && !!kit.themes[key][value];
const decor=d=>record(d) && Object.entries(d).every(([k,v])=>kit.space(k) && record(v) &&
  Object.entries(v).every(([key,n])=>theme(key,n)));
const list=(v,max,valid)=>Array.isArray(v) && v.length<=max && v.every(valid);
const id=k=>!!kit.find(k);
const book=v=>v==='' || kit.space(v);
const extraItem=i=>id(i?.id) && !kit.find(i.id).legacy && time(i.acquired);
const gift=g=>id(g?.id) && time(g.time) && ['pending','use','keep'].includes(g.state);
const event=e=>time(e?.time) && typeof e.text==='string' && e.text.length<200;
const uses=n=>Number.isSafeInteger(n) && n>=0;
const blocks=v=>list(v,64,n=>Number.isInteger(n) && n>=0 && n<=5) && v.length===64;
const photo=s=>(!s?.blocks || blocks(s.blocks)) && time(s?.time) && validCalendarDay(s.day) && decor(s.decor) && book(s.book) &&
  (!s.frame || image(s.frame)) && (!s.canvasArt || image(s.canvasArt)) &&
  list(s.items,42,i=>id(i?.id) && place(i));
function valid(h) {
  if(h===undefined) return true;
  return record(h) && list(h.extra,36,extraItem) &&
    new Set(h.extra.map(i=>i.id)).size===h.extra.length &&
    record(h.places) && Object.entries(h.places).every(([k,v])=>id(k) && place(v)) &&
    decor(h.decor) && book(h.book) && list(h.stars,42,id) && typeof h.projects==='boolean' &&
    list(h.gifts,42,gift) && list(h.events,48,event) &&
    record(h.uses) && Object.entries(h.uses).every(([k,v])=>id(k) && uses(v)) &&
    (!h.art || image(h.art)) && (!h.blocks || blocks(h.blocks)) && list(h.album,120,photo);
}

// 加载器会先留底再写入修复结果。这里仅清理坏条目，不重建钱包或回放购买。
function recover(source,legacy) {
  const h=empty();
  if(!record(source))return h;
  const clean=(rows,check,limit=Infinity)=>Array.isArray(rows)?rows.filter(check).slice(0,limit):[];
  const entries=v=>record(v)?Object.entries(v):[];
  const owned=new Set(legacy.map(p=>p.id));
  for(const item of clean(source.extra,extraItem)) {
    if(owned.has(item.id))continue;
    owned.add(item.id);h.extra.push(item);
  }
  for(const [key,p] of entries(source.places)) if(owned.has(key) && place(p))h.places[key]=p;
  for(const [key,n] of entries(source.uses)) if(owned.has(key) && uses(n))h.uses[key]=n;
  for(const [space,d] of entries(source.decor)) if(kit.space(space))
    h.decor[space]=Object.fromEntries(entries(d).filter(([key,n])=>theme(key,n)));
  h.stars=clean(source.stars,id,42);
  h.gifts=clean(source.gifts,g=>gift(g) && owned.has(g.id),42);
  h.events=clean(source.events,event,48);
  h.album=clean(source.album,photo,120);
  if(book(source.book))h.book=source.book;
  if(image(source.art))h.art=source.art;
  if(blocks(source.blocks))h.blocks=source.blocks;
  for(const key of ['projects','bookPinned'])h[key]=source[key]===true;
  for(const key of ['arranged','arrangeDay','artKey'])if(typeof source[key]==='string')h[key]=source[key];
  // 缺少有效坐标的新增物品先放回收纳，避免叠在窗边。
  for(const {id} of [...legacy,...h.extra]) {
    if(!h.places[id] && (!kit.find(id).legacy || h.gifts.some(g=>g.id===id && g.state==='pending')))
      h.places[id]={space:'store',x:105,y:75};
  }
  return h;
}

function note(h,now,text) {
  h.events=[{time:now.toISOString(),text},...h.events].slice(0,48);
}
function position(room,id,space,x,y,exact=false,manual=false) {
  const h=room.house, item=kit.layout(room).find(p=>p.id===id);
  if(!item || (!kit.space(space) && space!=='store')) throw Error('没有找到家具或房间');
  const p={space,x,y,flip:!!item.flip,manual};
  if(!place(p)) throw Error('请把家具放在地板上');
  if(space!=='store') {
    const all=kit.layout(room);
    if(!kit.fits({...item,...p},all)) {
      if(exact) throw Error('这里放不下，换个空位试试');
      const free=kit.nearest({...item,space},all,x,y);
      if(!free) throw Error('这个房间已经放满了');
      Object.assign(p,free);
    }
  }
  h.places[id]=p;
}
function syncSlots(room,ids) {
  if(!room.house) return;
  const h=room.house={...room.house,places:{...room.house.places}};
  // 其他房间和收纳中的旧家具仍需占一个唯一的兼容槽号，不能因此重置实际坐标。
  ids=ids.filter(id=>kit.inBedroom(room,id));
  for(const id of ids) delete h.places[id];
  for(const id of ids) {
    const p=kit.layout(room).find(item=>item.id===id);
    if(!kit.fits(p,kit.layout(room))) position(room,id,p.space,p.x,p.y);
  }
}
function acquire(room,f,now,space,gift=false) {
  if(!f || kit.owned(room).some(p=>p.id===f.id)) throw Error('这件家具已拥有或不在目录里');
  if(!gift && room.coins<f.price) throw Error('房间零钱不够');
  const [x,y]=kit.spots[(kit.owned(room).length+1)%kit.spots.length];
  if(!gift && !kit.available(room,f,space,x,y))return false;
  if(!gift) room.coins-=f.price;
  const h=room.house, item={id:f.id,acquired:now.toISOString()};
  if(f.legacy) {
    item.slot=kit.spots.findIndex((_,slot)=>!room.items.some(p=>p.slot===slot));
    room.items.push(item);
  } else h.extra.push(item);
  position(room,f.id,gift?'store':space,x,y);
  if(gift) h.gifts.unshift({id:f.id,time:item.acquired,state:'pending'});
  return true;
}
function act(room,v,now,home) {
  const h=room.house,f=kit.find(v?.id),p=kit.layout(room).find(i=>i.id===v?.id);
  const name=f?.name;
  const pending=h.gifts.some(g=>g.id===v?.id && g.state==='pending');
  if(pending && v.op!=='unwrap') throw Error('礼物还没拆，先留给它吧');
  switch(v?.op) {
    case 'gift': case 'buy':
      if(!kit.space(v.space)) break;
      if(!acquire(room,f,now,v.space,v.op==='gift'))throw Error('这个房间已经放满了，请先收起一件家具。');
      return v.op==='gift'?'送出'+name+'，留给它自己拆。':'添了一件'+name+'。';
    case 'star':
      if(!f || p) break;
      h.stars=h.stars.includes(f.id)?h.stars.filter(k=>k!==f.id):[...h.stars,f.id];
      return h.stars.includes(f.id)?'已收藏'+name+'。':'已取消收藏。';
    case 'place':
      if(!p) break;
      position(room,p.id,v.space,v.x??p.x,v.y??p.y,v.exact===true,true);
      if(v.flip===true) h.places[p.id].flip=!p.flip;
      return name+'已放到'+kit.location(h.places[p.id])+'。';
    case 'decor':
      if(!kit.space(v.space) || !theme(v.key,v.value)) break;
      h.decor[v.space]={...h.decor[v.space],[v.key]:v.value};
      return kit.rooms[v.space]+'换了新布置。';
    case 'book':
      if(!book(v.space)) break;
      h.book=v.space;h.bookPinned=true;return v.space?'旧笔记本搬到了'+kit.rooms[v.space]+'。':'旧笔记本又跟着书架了。';
    case 'projects':
      h.projects=v.value===true;
      return h.projects?'可以按自己的想法布置角落了。':'已暂停自主布置角落。';
    case 'blocks':
      if(!blocks(v.cells)) break;
      h.blocks=v.cells.slice();return '积木留在原地了。';
    case 'use':
      if(!p || p.space==='store') break;
      h.uses[p.id]=Math.min(99999,(h.uses[p.id]||0)+1);
      return '一起用过'+name+'。';
    case 'unwrap':
      if(!pending) break;
      return openGift(room,now,v.id,home.store);
    case 'resetArt':
      delete h.art;return '收起了它挑的画。';
    case 'photo': return '今天的布置收进相册了。';
  }
  throw Error('这项布置没有生效，请重新打开房间');
}
function openGift(room,now,id,store) {
  const h=room.house,g=h.gifts.find(v=>v.id===id),f=kit.find(id);
  const pref=require('./agency').focus(store,now);
  const recent=store.emotion.life?.roomLog;
  const familiar=Array.isArray(recent) && recent.slice(-12).some(row=>row?.id &&
    kit.find(row.id)?.use===f.use && +now>=Date.parse(row.time) && +now-Date.parse(row.time)<7*86400000);
  const use=pref===id || (!pref && !roomSleeping(now) && familiar);
  if(use) {
    const space=['bedroom','study','studio','attic','yard','attic'][f.group];
    try { position(room,id,space,100,83);g.state='use'; }
    catch { /* 没有空位就先收藏。 */ }
  }
  if(g.state!=='use') g.state='keep';
  return '拆开了'+f.name+'，'+(g.state==='keep'?'先珍藏在收纳箱。':'放在了'+kit.rooms[h.places[id].space]+'。');
}
function arrange(home,room,focus,now) {
  const h=room.house,day=localDateKey(now);
  if(!enabled(home.store,'room') || roomSleeping(now)) return;
  const gift=h.gifts.findLast(g=>g.state==='pending' && +now-Date.parse(g.time)>=60000);
  if(gift) note(h,now,openGift(room,now,gift.id,home.store));
  if(!h.projects || !focus || !kit.find(focus)) return;
  const action=require('./agency').preference(home.store,now);
  if(action?.id!==focus) return;
  const key=focus+'@'+action.time;
  const list=kit.layout(room),goal=list.find(p=>p.id===focus && p.space!=='store');
  const toy=list.find(p=>p.group===3 && p.id===action.putAway && p.id!==focus && p.space!=='store' && !p.manual);
  if(toy && h.arrangeDay!==day && h.arranged!==key && +now-Date.parse(toy.acquired)>=7*86400000) {
    position(room,toy.id,'store',toy.x,toy.y);
    h.arranged=key;h.arrangeDay=day;
    note(h,now,'先把'+toy.name+'放进收纳箱了。');
  }
  if(!goal) return;
  if(h.arranged!==key && h.arrangeDay!==day) {
    const seat=list.find(p=>['rocker','stool','pillow','sofa'].includes(p.id) && !p.manual && p.space!=='store' && p.id!==focus);
    if(seat && ['sky','read','paint','bird','fish'].includes(goal.use)) {
      try {
        position(room,seat.id,goal.space,goal.use==='sky'?92:Math.min(215,goal.x+32),goal.use==='sky'?79:goal.y);
        note(h,now,'为了用'+goal.name+'，把'+seat.name+'搬到'+kit.location(h.places[seat.id])+'。');
        h.arrangeDay=day;
      } catch { /* 拥挤时保留原位。 */ }
    }
    if(focus==='box' && !h.book && !h.bookPinned) { h.book='attic';note(h,now,'把旧笔记本放进阁楼。'); }
    h.arranged=key;
  }
  // 只选实际保存过的本地像素画。不读附件、未寄出的信或随笔，不替换手动选的画。
  const subject={sky:/星|月亮|夜空|银河|宇宙/,bird:/鸟|雀|燕/,plant:/花|草|树/,fish:/鱼|海/,read:/书|阅读/}[goal.use];
  if(subject && !home.store.story?.frame && h.artKey!==key) {
    const candidates=home.state.wishes.filter(w=>w.status==='finished' && subject.test(w.subject) && pixel(w.image));
    for(const m of home.store.history?.messages||[]) {
      if(m.role==='assistant' && !m.fileOrigin && !m.localOnly && subject.test(m.drawingSubject) && pixel(m.image))
        candidates.push(m);
    }
    const tried=new Set();
    for(const row of candidates.sort((a,b)=>finished(b)-finished(a))) {
      if(finished(row)>+now || tried.has(row.image))continue;
      tried.add(row.image);
      try {home.readDrawing(row.image);} catch {continue;}
      h.art=row.image;h.artKey=key;
      note(h,now,'挑了一幅和'+goal.name+'有关的旧画挂起来。');
      break;
    }
  }
}
const pixel=rel=>image(rel) && rel.startsWith('图片/像素画-') && rel.endsWith('.png');
const finished=w=>Date.parse(w.finishedAt)||Date.parse(w.time)||0;
function latestCanvas(state,now=new Date()) {
  let latest;
  for(const w of state.wishes) {
    if(w.status==='finished' && pixel(w.image) && finished(w)<=+now && (!latest || finished(w)>=finished(latest)))latest=w;
  }
  return latest?.image;
}
// 只裁剪给窗口的副本。相册仍由主进程持有，打开相册时再取。
function displayRoom(result) {
  const {room}=result;
  if(!room.house)return result;
  const {album,...house}=room.house;
  return {...result,room:{...room,house}};
}
function snapshot(room,story,now,canvasArt) {
  const h=room.house,day=localDateKey(now);
  const items=kit.layout(room).filter(p=>p.space!=='store').map(({id,x,y,space,flip,acquired})=>({id,x,y,space,flip,acquired}));
  const snap={day,time:now.toISOString(),items,decor:structuredClone(h.decor),book:h.book,canvasArt,
    uses:{...h.uses},...(h.blocks?{blocks:h.blocks.slice()}:{}),bookPage:story?.book?story.book.page+1:0,
    weather:story?.weather||'season',frame:story?.frame||h.art||''};
  h.album=[snap,...h.album.filter(s=>s.day!==day)].slice(0,120);
}
function update(home,action,value,now,preference,visitRoom) {
  const previous=home.state.room;
  let f=kit.find(preference);
  if(!preference && previous?.items.length===6 && (action==='choose'||action==='visit' && previous.autoBuy)) {
    const owned=new Set(kit.owned(previous).map(p=>p.id));
    f=kit.daily(now).find(item=>!owned.has(item.id) && item.price<=previous.coins) ||
      kit.catalog.find(item=>!owned.has(item.id));
  }
  const special=action==='house'||action==='tick';
  const extra=f && !f.legacy;
  const result=visitRoom(previous,special?'peek':action,value,now,Math.random,extra?'save':preference);
  const room=result.room,day=localDateKey(now);
  if(action==='peek') return result;
  const h=room.house={...empty(),...room.house};
  for(const key of ['extra','places','decor','stars','gifts','uses']) h[key]=structuredClone(h[key]);
  if(action==='house') {
    result.message=act(room,value,now,home);
    if(!['star','projects','use','photo','blocks'].includes(value.op)) note(h,now,result.message);
  }
  if(extra && !kit.owned(room).some(i=>i.id===f.id) && (action==='visit'||action==='choose')) {
    const may=action==='choose'||(room.autoBuy && room.lastChoice<day);
    result.message='想添'+f.name+'，'+(room.coins<f.price?'还差 '+(f.price-room.coins)+' 个零钱。':'需要 '+f.price+' 个零钱。');
    if(may && room.coins>=f.price) {
      const space=['bedroom','study','studio','attic','yard','attic'][f.group];
      if(acquire(room,f,now,space)) {
        room.lastChoice=day;
        result.message='它给自己挑了'+f.name+'。';
        note(h,now,result.message);
      } else result.message=kit.rooms[space]+'放不下'+f.name+'，零钱先留着。';
    }
  }
  if(action==='visit'||action==='tick'||action==='choose') arrange(home,room,preference,now);
  // 商店、赠礼、聊天购买和每日自选共用。顺便清掉旧存档里已经拥有的家具收藏。
  if(h.stars.length) {
    const owned=new Set(kit.owned(room).map(item=>item.id));
    h.stars=h.stars.filter(id=>!owned.has(id));
  }
  const canvasArt=latestCanvas(home.state,now);
  const current=kit.layout(room).filter(p=>p.space!=='store');
  const archived=h.album[0]?.items;
  const moved=archived?.length!==current.length || current.some((p,i)=>['id','space','x','y','flip'].some(k=>p[k]!==archived[i][k]));
  if(!['visit','tick'].includes(action) || moved || h.events!==previous?.house?.events || h.album[0]?.day!==day ||
    h.album[0]?.canvasArt!==canvasArt || h.album[0]?.bookPage!==(home.store.story?.book?home.store.story.book.page+1:0) ||
    h.album[0]?.frame!==(home.store.story?.frame||h.art||'') || h.album[0]?.weather!==(home.store.story?.weather||'season'))
    snapshot(room,home.store.story,now,canvasArt);
  else if(action==='tick' && h.arranged===previous.house.arranged) result.room=previous;
  return result;
}
module.exports={valid,recover,update,syncSlots,latestCanvas,displayRoom};
