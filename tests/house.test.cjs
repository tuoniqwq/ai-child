const test=require('node:test');
const assert=require('node:assert/strict');
const kit=require('../core/house');
const state=require('../core/house-state');
const {visitRoom,validRoom,localRoomAnswer}=require('../core/room');
const {Workshop}=require('../core/workshop');
const agency=require('../core/agency');
const games=require('../renderer/house-games');
const now=new Date(2026,11,26,14,20);
const later=days=>new Date(+now+days*86400000);
function fixture(coins=100) {
  const store={settings:{comfort:{enabled:true,flags:{room:true}}},emotion:{life:{}},history:{messages:[]}};
  const home=Object.create(Workshop.prototype);
  home.store=store;
  home.state={room:{...visitRoom(null,'visit',null,now).room,coins},wishes:[]};
  store._save=(_name,next)=>{assert.ok(validRoom(next.room));};
  home.publish();
  const room=(a,v,t=now)=>home.furnishRoom(a,v,t).room;
  const act=(op,id,opts={},t=now)=>room('house',{op,id,space:'study',...opts},t);
  return {store,home,room,act};
}

test('新旧共用一个钱包，原有六格不变，落盘失败、重复购买或越界不碰原件',()=>{
  const {home,room,act,store}=fixture(60);
  assert.equal(kit.catalog.length,42);
  assert.equal(new Set(kit.catalog.map(f=>f.id)).size,42);
  assert.equal(room('buy','plant').coins,48);
  const r=act('buy','scope');
  assert.equal(r.coins,0);
  assert.match(localRoomAnswer('望远镜在哪',r),/书房/);
  const before=structuredClone(r);
  assert.throws(()=>act('buy','scope'));
  assert.throws(()=>act('buy','bed'));
  assert.throws(()=>act('place','scope',{x:999,y:77}));
  assert.throws(()=>act('decor','',{key:'wall',value:9}));
  assert.throws(()=>act('place','scope',{space:'__proto__'}));
  store._save=()=>{throw Error('disk');};
  assert.throws(()=>act('place','scope',{space:'store'}),/disk/);
  assert.deepEqual(home.state.room,before);
  assert.deepEqual(store.workshopRoom,before);
  assert.equal(state.valid({...r.house,album:[{...r.house.album[0],frame:'../x'}]}),false);
});

test('每日推荐不锁目录，全部商品均可搬动、转向、收纳及读档',()=>{
  const {act,home}=fixture(999);
  assert.deepEqual(kit.daily(now),kit.daily(now));
  assert.notDeepEqual(kit.daily(now),kit.daily(later(1)));
  for(const f of kit.catalog) {
    const space=Object.keys(kit.rooms)[f.group];
    act('buy',f.id,{space});
    act('place',f.id,{space,flip:true});
    assert.equal(home.state.room.house.places[f.id].flip,true);
    act('place',f.id,{space:'store'});
  }
  const r=JSON.parse(JSON.stringify(home.state.room));
  assert.ok(validRoom(r));assert.equal(kit.owned(r).length,42);
  assert.equal(r.coins,999-kit.catalog.reduce((a,b)=>a+b.price,0));
  assert.equal(r.house.album[0].items.length,0);
  assert.equal(r.house.events.length,48);
});

test('有明确兴趣才攒钱选望远镜，允许布置才搬椅子和挂真实画作，不反复搬回',()=>{
  const {store,home,act,room}=fixture(56);
  const changes={interest:{text:'夜空'}};
  const fields=agency.questions(store,['interest'],now).fields;
  assert.match(fields.focus,/scope/);
  agency.interpret(store,{fields,choices:[]},{focus:'scope'},changes,now);
  store.emotion.life=changes;
  room('buy','stool');room('auto',true);
  assert.equal(room('visit').coins,40);
  assert.equal(room('visit',null,later(1)).coins,0);
  assert.equal(kit.layout(home.state.room).find(p=>p.id==='stool').space,'bedroom');
  assert.equal(room('visit',null,later(1)).house.extra.length,1);
  act('projects','',{value:true},later(1));
  home.state.wishes=[{subject:'星空',status:'finished',image:'图片/像素画-天空.png'}];
  home.readDrawing=()=>{throw Error('missing');};
  let r=room('tick',null,later(1));
  assert.equal(r.house.places.stool.space,'study');assert.equal(r.house.art,undefined);
  home.readDrawing=()=>true;
  r=room('tick',null,later(1));assert.equal(r.house.art,home.state.wishes[0].image);
  act('place','stool',{space:'attic'},later(1));
  store.emotion.life.focus.time=later(2).toISOString();
  assert.equal(room('tick',null,later(2)).house.places.stool.space,'attic');
  assert.equal(room('peek',null,later(4)).coins,0);
  assert.equal(room('visit',null,later(4)).coins,8);
});

test('礼物不花钱，待拆时不能被搬走，夜里不自动拆，旧玩具只有明确放下才收好',()=>{
  const {act,room,store}=fixture();
  let r=act('gift','bear');
  assert.throws(()=>act('place','bear'));
  assert.equal(r.coins,100);
  const night=new Date(+now+9*3600000);
  r=room('tick',null,night);
  assert.equal(r.house.gifts[0].state,'pending');
  store.emotion.life.focus={id:'bear',time:now.toISOString()};
  r=room('tick',null,later(1));assert.equal(r.house.gifts[0].state,'use');
  act('projects','',{value:true},later(1));
  act('buy','scope',{},later(1));
  store.emotion.life.focus={id:'scope',putAway:'bear',time:later(8).toISOString()};
  r=room('tick',null,later(8));assert.equal(r.house.places.bear.space,'store');
  r=act('place','bear',{space:'yard'},later(8));
  assert.equal(r.house.places.bear.space,'yard');
  assert.equal(room('tick',null,later(9)).house.places.bear.space,'yard');
});

test('相册每日一帧，跨天隔离，120 天封顶，不保存聊天和文件正文',()=>{
  const {room,act,store}=fixture();
  store.story={book:{page:0,pages:['不可展示']},letters:[{text:'私信'}]};
  act('decor','',{key:'floor',value:1});
  let r=act('decor','',{key:'floor',value:2},later(1));
  assert.equal(r.house.album[1].decor.study.floor,1);
  const before=structuredClone(r);
  assert.deepEqual(room('peek',null,later(2)),before);
  for(let i=2;i<124;i++)r=room('tick',null,later(i));
  assert.equal(r.house.album.length,120);
  assert.doesNotMatch(JSON.stringify(r.house),/私信|不可展示/);
  assert.equal(r.coins,100);
});

test('家具挡路时绕行，不能穿过封闭的一排，棋手能赢也能堵四连',()=>{
  const obstacle={x:100,y:100,w:30};
  const path=kit.route([obstacle],[40,100],[180,100]);
  assert.deepEqual(path.at(-1),[180,100]);
  assert.ok(path.every(([x,y])=>Math.abs(x-100)>=21 || Math.abs(y-100)>=10));
  const wall=[80,95,110,125,135].map(y=>({...obstacle,y}));
  assert.ok(kit.route(wall,[40,100],[180,100]).every(([x])=>x<100));
  const board=Array(121).fill(0);board.fill(1,0,4);
  assert.equal(games.reply(board),4);
  board.fill(2,11,15);assert.equal(games.reply(board),15);
  assert.equal(games.score(board,15,2),1e6);
  assert.notEqual(games.score(board,11,1),1e6);
});

test('书房和卧室放满仍能进屋、收纳和再次自选，失败不扣钱也不消耗当天次数',()=>{
  for(const [space,id] of [['study','scope'],['bedroom','sofa']]) {
    const {home,store,act,room}=fixture(999);
    for(const item of kit.catalog.slice().sort((a,b)=>b.w-a.w)) {
      if(item.id===id)continue;
      try {act('buy',item.id,{space});}
      catch(e) {assert.match(e.message,/放满/);}
    }
    const before=room('auto',true);
    store.emotion.life.focus={id,time:now.toISOString()};
    for(const day of [0,1]) {
      const result=home.furnishRoom('visit',null,later(day));
      assert.match(result.message,/放不下/);
      assert.equal(result.room.coins,before.coins+day*8);
      assert.equal(result.room.lastChoice,'');
      assert.ok(!kit.owned(result.room).some(p=>p.id===id));
    }
    for(const p of kit.layout(before))act('place',p.id,{space:'store'},later(1));
    const after=room('visit',null,later(1));
    assert.equal(after.coins,before.coins+8-kit.find(id).price);
    assert.ok(kit.owned(after).some(p=>p.id===id));
  }
});

test('旧格换位保留跨房间和收纳坐标，待拆礼物也不会被带回卧室',()=>{
  const {act,room}=fixture();
  room('buy','plant');room('buy','stool');
  for(const space of ['store','attic']) {
    const r=act('place','plant',{space,flip:true});
    const p=r.house.places.plant;
    const after=room('move',{id:'stool',slot:r.items[0].slot});
    assert.deepEqual(after.house.places.plant,p);
    assert.ok(validRoom(after));
  }
  const gift=act('gift','shelf');
  const after=room('move',{id:'stool',slot:gift.items.at(-1).slot});
  assert.equal(after.house.places.shelf.space,'store');
  assert.equal(after.house.gifts[0].state,'pending');
});

test('一帧相册损坏不会清掉家具、钱包、礼物和装修，错误位置可以单独收纳',()=>{
  const {act,room}=fixture(200);
  room('buy','plant');act('buy','scope');act('buy','easel');act('gift','tree');
  const r=act('decor',null,{key:'floor',value:2},later(1));
  const broken=structuredClone(r);
  broken.house.album[0].day='bad';broken.house.places.easel.x=999;
  broken.house.decor.study.rug=99;
  broken.items.push({id:'bad',slot:27});
  assert.equal(validRoom(broken),false);
  const recovered=require('../core/room').recoverRoom(broken);
  assert.ok(validRoom(recovered));
  assert.deepEqual(recovered.house.album,[r.house.album[1]]);
  assert.equal(recovered.coins,r.coins);
  assert.deepEqual(recovered.house.extra,r.house.extra);
  assert.deepEqual(recovered.house.gifts,r.house.gifts);
  assert.equal(recovered.house.places.easel.space,'store');
  assert.deepEqual(recovered.house.places.scope,r.house.places.scope);
  assert.equal(recovered.house.decor.study.floor,2);
  assert.equal(broken.house.album[0].day,'bad');
});

test('按完成时间挑画，挂画遇到缺失原件继续找，跳过聊天附件和仅本机消息',()=>{
  const {home,store,room,act}=fixture();
  act('buy','scope');act('projects','',{value:true});
  store.emotion.life.focus={id:'scope',time:now.toISOString()};
  const work=(title,d)=>({subject:'星空',status:'finished',image:'图片/像素画-'+title+'.png',finishedAt:later(d).toISOString()});
  const newest=work('最近完成',0),other=work('旧画',-1);
  home.state.wishes=[newest,other];
  store.history.messages=[{role:'assistant',drawingSubject:'星',image:'图片/像素画-附件.png',fileOrigin:true,time:now.toISOString()},
    {role:'assistant',drawingSubject:'星',image:'图片/像素画-私人.png',localOnly:true,time:now.toISOString()}];
  const seen=[];
  home.readDrawing=rel=>{seen.push(rel);if(rel===newest.image)throw Error('missing');};
  assert.equal(state.latestCanvas(home.state,now),newest.image);
  assert.equal(room('tick').house.art,other.image);
  assert.deepEqual(seen,[newest.image,other.image]);
});

test('窗口常规刷新不复制历史相册，主进程的存档仍然完整',()=>{
  const {room,home}=fixture();
  for(let i=0;i<120;i++)room('tick',null,later(i));
  const result=home.furnishRoom('peek');
  const brief=state.displayRoom(result);
  assert.equal(brief.room.house.album,undefined);
  assert.equal(result.room.house.album.length,120);
  assert.equal(home.state.room.house.album.length,120);
  assert.ok(JSON.stringify(brief).length<JSON.stringify(result).length/10);
});

test('游戏存档互不覆盖，错误棋盘和切换记忆期间不写入，主动结束只清本局',()=>{
  const {change}=require('../core/room-games');
  const files=new Map(),store={_save:(name,val)=>files.set(name,JSON.stringify(val)),_load:(name,def)=>files.has(name)?JSON.parse(files.get(name)):def};
  const move=(kind,op,state)=>change(store,{kind,op,state});
  const chess={board:Array(121).fill(0)},blocks={board:Array(64).fill(3),color:4};
  chess.board[5]=1;chess.board[60]=2;
  move('chess','save',chess);move('blocks','save',blocks);
  assert.throws(()=>move('chess','save',blocks));
  assert.throws(()=>move('puzzle','save',{board:Array(9).fill(1)}));
  assert.throws(()=>move('../invalid','load'));
  store.locked=true;assert.throws(()=>move('blocks','end'));
  store.locked=false;
  assert.deepEqual(move('chess','load'),chess);
  move('chess','end');assert.equal(move('chess','load'),null);
  assert.deepEqual(move('blocks','load'),blocks);
});

test('聊天或孩子选购旧款家具后同步移出收藏，写盘失败保留原收藏',()=>{
  const {room,act,store,home}=fixture();
  act('star','lamp');act('star','plant');
  store.emotion.life.focus={id:'plant',time:now.toISOString()};
  assert.deepEqual(room('choose').house.stars,['lamp']);
  const save=store._save;
  store._save=()=>{throw Error('模拟磁盘写入失败');};
  assert.throws(()=>room('buy','lamp'),/模拟/);
  assert.deepEqual(home.state.room.house.stars,['lamp']);
  store._save=save;
  assert.deepEqual(room('buy','lamp').house.stars,[]);
});

test('系统改钟后不提前把未来完成的画挂上墙或放进今天的相册',()=>{
  const {room,act,store,home}=fixture();
  act('buy','scope');act('projects','',{value:true});
  store.emotion.life.focus={id:'scope',time:now.toISOString()};
  const work=d=>({subject:'星空',status:'finished',image:'图片/像素画-星空'+d+'.png',finishedAt:later(d).toISOString()});
  const past=work(-1),future=work(1);
  home.state.wishes=[past,future];
  store.history.messages=[{role:'assistant',drawingSubject:'星星',image:'图片/像素画-未来.png',time:later(2).toISOString()}];
  const seen=[];home.readDrawing=rel=>seen.push(rel);
  const h=room('tick').house;
  assert.equal(h.art,past.image);
  assert.deepEqual(seen,[past.image]);
  assert.equal(h.album[0].canvasArt,past.image);
  assert.equal(state.latestCanvas(home.state,later(1)),future.image);
});
