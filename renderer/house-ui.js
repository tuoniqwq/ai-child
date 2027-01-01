function createHouseUI({control,show,changeRoom,tell,refresh,active,water}) {
  const kit=houseKit,panel=$('house-panel'),walker=$('room-walker'),prop=$('room-prop'),scene=$('room-scene');
  const avatar=$('room-avatar'),sprite=$('room-sprite');
  let decoded=false;
  const sky=$('house-sky'),hits=$('house-hits'),reduce=matchMedia('(prefers-reduced-motion: reduce)');
  let space='bedroom',tab='',filter='今日',selected='',game='',shared='',data,h,list=[],first=true;
  let timer,walk,forecast,sequence=0,guest='',animation,previewKey=0,walkPreference=null;
  const available=()=>active() && !document.hidden;
  let preview=null,restore,paused=false;
  const pixel=createPixelRoom({control,perform});
  function resetPreview(){
    clearTimeout(restore);preview=null;
  }
  function location(){
    const board=scene.getBoundingClientRect(),body=walker.getBoundingClientRect();
    return walker.hidden || !board.width?[115,125]:
      [(body.left+body.width/2-board.left)*240/board.width,(body.bottom-board.top)*150/board.height];
  }
  async function perform(name,to){
    if(!available() || !data)return;
    if(name==='scarf'){pixelChild.toggleScarf();motion();return;}
    if(name==='pause'){
      paused=!paused;
      if(paused){
        const [x,y]=location();
        clearTimeout(timer);clearTimeout(restore);sequence++;
        walk?.cancel();animation?.cancel();position(walker,x,y);position(prop,x,y);
        clearInterval(forecast);
        $('room-home').classList.add('paused');
        $('pixel-pause').textContent='播放';
        $('home-hint').textContent='动画已暂停，点播放或选择动作继续。';
        return;
      }
      resetPreview();motion();weather();return;
    }
    if(name==='water'){
      if(data.plantStage==null)return show('plant');
      const previous=space;
      if(!await water() || !available() || space!==previous)return;
      travel(data.botany?.site||'balcony');
    }
    const from=location();
    resetPreview();
    if(paused){paused=false;weather();}
    if(name==='walk')to??=[from[0]>120?55:185,120];
    preview={pose:name,from,to:name==='water'?[112,82]:to};
    motion();
    restore=setTimeout(()=>{resetPreview();if(available())motion();},({book:7000,rest:7000,water:5000,walk:5200,wave:2300})[name]||4000);
  }
  scene.onclick=e=>{
    const r=scene.getBoundingClientRect(),x=(e.clientX-r.left)*240/r.width,y=(e.clientY-r.top)*150/r.height;
    const [px,py]=location();
    if(!walker.hidden && Math.abs(x-px)<17 && y>py-49 && y<=py)perform('wave');
    else if(y>=72)perform('walk',[x,y]);
  };
  $('home-plant').onclick=()=>show('plant');
  $('home-bird').onclick=()=>{if(data)interact('bird');};
  const text=(tag,value,css='')=>{const el=document.createElement(tag);el.textContent=value;el.className=css;return el;};
  const note=value=>panel.append(text('p',value));
  const row=(...els)=>{const r=text('div','','house-row');r.append(...els);panel.append(r);return r;};
  const btn=(name,fn,on)=>{const b=control(name,fn);if(on!=null)b.setAttribute('aria-pressed',String(on));return b;};
  const send=v=>changeRoom('house',v);
  const story=name=>show('story',name);
  const here=()=>list.filter(p=>p.space===space);
  const resident=()=>list.find(p=>p.id===data.activity?.id && p.space!=='store')?.space||'bedroom';
  const visibleShelf=items=>items.find(p=>p.id==='shelf' && p.space!=='store')?.space||'bedroom';
  const pending=id=>h.gifts.some(g=>g.id===id && g.state==='pending');
  const labels={sit:'坐一会儿',night:'晚安灯',plant:'照顾花盆',read:'一起读',paint:'一起画',sky:'看天空',bird:'看小鸟',
    blocks:'搭积木',puzzle:'拼图',chess:'五子棋',art:'挑一幅画',album:'翻相册',mail:'拆信',gift:'送礼物',store:'打开收纳箱',
    tree:'看看小树',globe:'转转地球仪',fish:'看水波',train:'开小火车',beat:'打节拍',clay:'捏陶泥'};
  function choose(next,id='') {
    if(!data)return;
    resetPreview();
    tab=next;selected=id;game='';shared='';guest='';
    panel.replaceChildren();renderPanel();motion();
  }
  function travel(key) {
    if(!data)return;
    if(space!==key) {space=key;choose('');}
    render(data);refresh();
  }
  for(const [k,label] of Object.entries(kit.rooms)) {
    const b=btn(label,()=>travel(k));b.dataset.space=k;$('house-rooms').append(b);
  }
  const tabs=['互动','布置','小店','收纳','礼物','相册'];
  for(const key of tabs) {
    const b=btn(key,()=>choose(tab===key?'':key));b.dataset.tool=key;$('house-tools').append(b);
  }
  function position(el,x,y) {el.style.left=x/2.4+'%';el.style.top=y/1.5+'%';}
  function hotspot(p,fn,drag=false) {
    const b=btn('',fn);b.className='house-hit';b.title=p.name;
    b.setAttribute('aria-label',p.name);b.dataset.item=p.id;
    position(b,p.x,p.y);b.style.width=(p.w+3)/2.4+'%';b.style.height=(p.h+2)/1.5+'%';
    hits.append(b);
    if(!drag)return;
    let start,point;
    b.onpointerdown=e=>{
      if(e.button!==0)return;
      point=null;start=[e.clientX,e.clientY];b.setPointerCapture(e.pointerId);
    };
    b.onpointermove=e=>{
      if(!start || Math.hypot(e.clientX-start[0],e.clientY-start[1])<5 && !point)return;
      const r=scene.getBoundingClientRect();
      const x=Math.round(p.x+(e.clientX-start[0])*240/r.width),y=Math.round(p.y+(e.clientY-start[1])*150/r.height);
      point={x,y};position(b,x,y);b.classList.add('dragging');
      b.classList.toggle('invalid',!kit.fits({...p,x,y},here()));
    };
    function reset(){start=point=null;position(b,p.x,p.y);b.classList.remove('dragging','invalid');}
    b.onpointercancel=reset;
    b.onpointerup=()=>{
      if(point) {
        b.addEventListener('click',e=>e.stopImmediatePropagation(),{capture:true,once:true});
        if(kit.fits({...p,...point},here()))send({op:'place',id:p.id,space,...point,exact:true});
        else tell('这里放不下，试试空一点的地方。');
      }
      reset();
    };
  }
  function draw(now) {
    if(!data)return;
    const visitor=data.garden?.visitor;
    if(visitor && (+now-Date.parse(visitor.time)>=7200000 || +now<Date.parse(visitor.time) || now.getHours()>=19)){
      data.garden.visitor=null;
      hits.querySelector('[data-item=visitor]')?.remove();
      $('home-bird').textContent='窗边来客';$('home-bird').classList.remove('arrived');
      if(tab==='一起' && selected==='bird')renderPanel();
    }
    const p=data.botany;
    $('home-plant').textContent='小花盆'+(p?' · '+(p.faded?'花期已过':p.wilted?'缺水':data.plantStage===4?'已开花':p.condition):'');
    $('pixel-water').lastChild.textContent=p?.faded?'花谢':data.watered?'已浇':'浇花';
    $('pixel-water').disabled=!!p && !p.canWater;
    drawRoom(here(),now,data.weather,data.art,{space,decor:h.decor,book:h.book,shelfSpace:visibleShelf(list),canvasArt:data.canvasArt,
      uses:h.uses,plantStage:data.plantStage,botany:p,flowerColor:data.flowerColor,garden:data.garden,bookPage:data.bookPage,blocks:h.blocks,draft:window.currentSketch?.(),pending:data.pendingArt});
    const season=['冬','春','夏','秋'][Math.floor(((now.getMonth()+1)%12)/3)];
    const skyName={clear:'晴',rain:'雨',snow:'雪'}[roomWeather(now,data.weather)];
    $('house-caption').textContent=season+' · '+scene.title+' · 模拟'+skyName+'　'+(data.newLetters?'有 '+data.newLetters+' 封信可拆':'点家具互动，拖动可搬家');
    weather();
  }
  function weather() {
    clearInterval(forecast);
    const ctx=sky.getContext('2d'),outside=['yard','balcony'].includes(space);
    const now=new Date(),mode=roomWeather(now,data.weather),autumn=[8,9,10].includes(now.getMonth());
    const x=outside?10:69,y=outside?7:16,w=outside?218:54,height=outside?53:34;
    let tick=0;
    function paint() {
      if(!available()){clearInterval(forecast);return;}
      ctx.clearRect(0,0,240,150);ctx.save();ctx.beginPath();ctx.rect(x,y,w,height);ctx.clip();
      const wet=mode!=='clear',snow=mode==='snow';
      if(wet||autumn)for(let i=0;i<(outside?48:11);i++) {
        ctx.fillStyle=snow?'#fffdf4cd':wet?'#d1e6ffac':'#ffc26aa1';
        ctx.fillRect(x+(i*37+Math.floor(tick/3))%w,y+(i*19+tick*(wet&&!snow?4:1))%height,wet?1:2,snow?1:wet?3:1);
      }
      if(mode==='clear' && !roomTime(now).night) {
        const i=x+(Math.floor(tick/4)%(w+22))-20;
        ctx.fillStyle='#fff7dd68';ctx.fillRect(i,y+8,20,2);ctx.fillRect(i+5,y+6,9,2);
        if(tick%210<60) {
          ctx.fillStyle='#483954';const n=x+Math.floor((tick%210)*w/60);
          ctx.fillRect(n,y+13,3,1);ctx.fillRect(n+3,y+(tick%6<3?12:14),2,1);
        }
      }
      ctx.restore();tick++;
    }
    paint();
    if(!paused && !reduce.matches && available() && (mode!=='clear'||autumn||!roomTime(now).night)) forecast=setInterval(paint,150);
  }
  function stop() {
    resetPreview();
    clearInterval(forecast);clearTimeout(timer);walk?.cancel();animation?.cancel();sequence++;
  }
  $('room-motion').addEventListener('click',()=>{
    resetPreview();paused=false;weather();
    walkPreference=$('room-motion').getAttribute('aria-pressed')!=='true';
    motion();
  });
  function motion() {
    clearTimeout(timer);walk?.cancel();animation?.cancel();
    const turn=++sequence;
    if(!data)return;
    // 窗口隐藏时仍同步活动文字，动画等重新可见再启动。
    const activity=$('room-activity');
    activity.textContent=shared || (data.activity?'它在'+kit.rooms[resident()]+'，'+data.activity.text+'。':'');
    activity.classList.toggle('hidden',!activity.textContent);
    if(!available())return;
    const items=here(),target=items.find(p=>p.id===data.activity?.id);
    const visitor=items.find(p=>p.id===guest);
    const pose=preview?.pose || (shared?(shared.includes('晚安')?'sleep':'rest'):data.activity?.pose);
    const resting=!!target || (pose && pose!=='walk');
    const present=resident()===space || !!shared || !!preview;
    $('room-motion').disabled=!present || !!shared;
    const moving=present && !shared && !preview && !paused && (walkPreference??(!reduce.matches && !resting));
    $('room-motion').setAttribute('aria-pressed',String(moving));
    walker.classList.toggle('is-moving',moving);
    const expression=moving?'idle':pose==='sleep'?'sleepy':pose==='bird'?'happy':'idle';
    const item=avatarImgs[expression]?.fromUser?avatarImgs[expression]:avatarImgs.idle?.fromUser?avatarImgs.idle:avatarImgs[expression];
    const url=item?.dataUrl || avatarImgs.idle?.dataUrl || '../assets/character/'+expression+'.png';
    if(avatar.getAttribute('src')!==url)avatar.src=url;
    const custom=item?.fromUser;
    pixel.controls(paused,custom);
    $('room-home').classList.toggle('paused',paused);
    if(!decoded && !custom)pixelChild.load().then(()=>{
      if(decoded)return;
      decoded=true;
      if(available())motion();
    }).catch(()=>{}); // 图集损坏时保留原有形象与道具
    const builtin=decoded && !custom;
    avatar.hidden=builtin;sprite.hidden=!builtin;
    prop.classList.toggle('still',walkPreference===false);
    walker.hidden=!present;prop.hidden=!present;
    $('room-board').classList.toggle('bedtime',shared.includes('晚安'));
    if(!present)return;
    const goal=preview?null:visitor||target;
    const dest=preview?(preview.to||preview.from):goal?[goal.x,goal.y+12]:({bird:[89,82],water:[119,105],sleep:[128,107],book:[61,85]})[pose]||[108,116];
    let pos=kit.route(items,dest,dest)[0]||[115,117];
    function at([x,y]){position(walker,x,y);position(prop,x,y);}
    at(pos);
    // 系统要求减少动画时，只有亲手点了走动才允许路径和逐帧动画。
    const canWalk=!paused && (moving || (!reduce.matches && (preview || walkPreference!==false)));
    const still=moving?'idle':({sleep:'rest',rest:'rest',water:'water',book:'book',wave:'wave',show:'show'})[pose]||'idle';
    const hasProp=!moving && !(builtin && ['book','water'].includes(pose)) && drawRoomAction(prop,pose);
    function stance(direction=0){
      if(builtin)pixelChild.strip(sprite,direction?'walk':still,direction||1);
      prop.classList.toggle('hidden',!hasProp || !!direction);
    }
    sprite.classList.toggle('still',!canWalk);
    stance();
    if(!canWalk)return;
    const reading=goal?.use==='read' && data.bookPage && !shared && !['yard','balcony'].includes(space);
    const painting=goal?.use==='paint' && data.recentArt && !shared && !['yard','balcony'].includes(space);
    const path=preview?(preview.to?[dest]:[]):shared?[dest]:moving?[[48,110],[166,88],[192,122],[83,129]]:
      reading?[dest,[93,83]]:painting?[dest,[175,80]]:goal?[dest]:[];
    if(!path.length)return;
    pos=preview?.from||kit.route(items,[115,125],dest)[0]||pos;
    let index=0;
    function step() {
      if(!available()||turn!==sequence)return;
      const points=kit.route(items,pos,path[index]);
      if(!points.length)return;
      const frames=points.map(([x,y])=>({left:x/2.4+'%',top:y/1.5+'%'}));
      at(points[0]);pos=points.at(-1);
      if(frames.length>1) {
        if(builtin)stance(pos[0]<points[0][0]?-1:1);
        walk=walker.animate(frames,{duration:100*(frames.length-1),fill:'forwards'});
        animation=prop.animate(frames,{duration:100*(frames.length-1),fill:'forwards'});
      }
      timer=setTimeout(()=>{
        if(turn!==sequence||!available())return;
        at(pos);walk?.cancel();animation?.cancel();stance();
        index++;
        if(index>=path.length && !moving || shared) {
          const reached=Math.hypot(pos[0]-path.at(-1)[0],pos[1]-path.at(-1)[1])<25;
          if(reading && !moving && reached)activity.textContent='它带着书坐到窗边 · 共读书签在第 '+data.bookPage+' 页。';
          if(painting && !moving && reached)activity.textContent='它走到墙边 · 可以翻看已完成的画。';
          return;
        }
        index%=path.length;timer=setTimeout(step,2200);
      },100*(frames.length-1)+50);
    }
    step();
  }
  function render(result) {
    data=result;h=data.room.house||{places:{},extra:[],stars:[],decor:{},uses:{},events:[],gifts:[],album:[]};
    $('room-auto').checked=data.room.autoBuy;
    list=kit.layout(data.room);
    if(first){space=resident();first=false;}
    for(const b of $('house-rooms').children) {
      b.setAttribute('aria-pressed',String(b.dataset.space===space));
      b.classList.toggle('occupied',b.dataset.space===resident());
    }
    hits.replaceChildren();
    const fixture=houseArt.fixture(space);
    hotspot({...fixture,id:'fixture'},()=>interact(fixture.use));
    hotspot({id:'window',name:'看看窗外',x:96,y:54,w:57,h:40},()=>interact('sky'));
    if(space===data.botany?.site)hotspot({id:'garden',name:'照顾花盆',x:96,y:space==='study'?54:68,w:18,h:28},()=>show('plant'));
    const bird=data.garden?.visitor;
    $('home-bird').textContent=bird?'来客 · '+bird.title:'窗边来客';
    $('home-bird').classList.toggle('arrived',!!bird);
    if(bird)hotspot({id:'visitor',name:bird.title,x:116,y:54,w:16,h:14},()=>interact('bird'));
    hotspot({id:'wall',name:'看看画廊',x:185,y:45,w:32,h:28},()=>story('画廊'));
    for(const p of here().sort((a,b)=>a.y-b.y))hotspot(p,()=>choose('家具',p.id),true);
    const want=kit.find(data.focus);
    const budget=want&&!list.some(p=>p.id===want.id)?' · 想添'+want.name+'（'+data.room.coins+'/'+want.price+'）':'';
    $('room-coins').textContent='零钱 '+data.room.coins+budget;
    $('room-choose').disabled=list.length===kit.catalog.length;
    if(!game)renderPanel();
    motion();
  }
  function renderPanel() {
    for(const b of $('house-tools').children) {
      b.setAttribute('aria-pressed',String(b.dataset.tool===tab));
      b.classList.toggle('occupied',b.dataset.tool==='礼物' && h.gifts.some(g=>g.state==='pending'));
    }
    panel.hidden=!tab;
    if(!tab || game)return;
    const offset=panel.scrollTop;
    panel.replaceChildren();
    if(tab==='家具')furniture();
    if(tab==='互动')activities();
    if(tab==='布置')decor();
    if(tab==='小店'||tab==='礼物')shop();
    if(tab==='收纳')storage();
    if(tab==='相册')album().catch(err=>{if(tab==='相册' && active())tell(friendlyError(err));});
    if(tab==='一起')together();
    panel.scrollTop=offset;
  }
  function furniture() {
    const p=list.find(i=>i.id===selected);
    if(!p){note('这件家具暂时不在这里。');return;}
    const move=(space,opts)=>send({op:'place',id:p.id,space,...opts});
    row(text('strong',p.name),btn(labels[p.use],()=>interact(p.use,p)),btn('转向',()=>move(space,{flip:true})),btn('收起',()=>{tab='收纳';move('store');}));
    const r=row('搬到');
    for(const [key,label] of Object.entries(kit.rooms))if(key!==p.space)r.append(btn(label,()=>{tab='收纳';move(key);}));
    const nudges=row('微调');
    for(const [label,dx,dy] of [['左',-5,0],['右',5,0],['前',0,5],['后',0,-5]])nudges.append(btn(label,()=>move(p.space,{x:p.x+dx,y:p.y+dy,exact:true})));
    note(kit.location(p)+' · 一起用过 '+(h.uses[p.id]||0)+' 次'+(p.id==='tree'?' · 种下 '+Math.max(0,Math.floor((Date.now()-Date.parse(p.acquired))/86400000))+' 天':''));
  }
  function activities() {
    const r=row();
    for(const kind of ['sit','read','paint','sky','chess','blocks','puzzle','mail','night','gift'])r.append(btn(labels[kind],()=>interact(kind)));
    note('小游戏在本机运行。共读和一起画会先打开原来的页面。');
    if(data.bookPage)note('共读停在第 '+data.bookPage+' 页。');
    if(window.currentSketch?.())row(btn('回到没画完的画',()=>show('paint')));
    if(data.pendingArt)row(btn('查看 '+data.pendingArt+' 个待画心愿',()=>show('wishes')));
    if(data.recentArt)row(btn('看看最近完成的画',()=>show('paint',data.recentArt)));
    if(resident()!==space)row(btn('去找它 · '+kit.rooms[resident()],()=>travel(resident())));
  }
  async function openGame(kind,p) {
    game=kind;tab='互动';panel.hidden=false;panel.replaceChildren();
    const status=text('small','读取进度中…');
    const current=()=>game===kind && status.isConnected;
    const call=(op,state)=>window.child.workshop.room('game',{kind,op,state});
    let ending=false;
    const end=btn('结束',async()=>{
      if(ending)return;
      ending=true;
      panel.inert=true;
      try {
        await call('end');
        if(current())choose('互动');
      }catch(err){if(current())tell(friendlyError(err));}
      finally {panel.inert=false;ending=false;}
    });
    row(text('strong',labels[kind]),btn('暂离',()=>choose('互动')),end,status);
    let revision=0;
    function persist(state) {
      const version=++revision;
      status.textContent='保存中…';
      call('save',state).then(()=>{
        if(current() && version===revision)status.textContent='已自动保存';
      }).catch(err=>{
        if(current() && version===revision)status.replaceChildren(btn('保存失败，重试',()=>persist(state)));
        if(active())tell(friendlyError(err));
      });
    }
    try {
      const saved=await call('load');
      if(!current() || ending)return;
      let picture;
      if(saved && kind==='puzzle') {
        picture=new Image();picture.src=saved.picture;
        await picture.decode();
        if(!current() || ending)return;
      }
      status.textContent=saved?'已接上上次进度':'本机自动保存';
      houseGames.start(kind,panel,btn,h,send,saved,picture,persist);
      if(p)send({op:'use',id:p.id});
    }catch(err){if(current())status.textContent='无法恢复进度。'+friendlyError(err);}
  }
  function interact(kind,p) {
    const busy=['sleep','book','sketch'].includes(data.activity?.pose);
    if((busy && kind==='sit') || (kind==='night' && ['book','sketch'].includes(data.activity?.pose))) {
      choose('互动');note('它还在忙自己的事，等会儿再邀请吧。');return;
    }
    if(['chess','puzzle','blocks'].includes(kind))return openGame(kind,p);
    if(p)send({op:'use',id:p.id});
    if(kind==='read')return story('共读');
    if(kind==='art')return story('画廊');
    if(kind==='mail')return story('信箱');
    if(kind==='plant')return show('plant');
    if(kind==='paint')return show('paint');
    if(kind==='store')return choose('收纳');
    if(kind==='gift')return choose('礼物');
    if(kind==='album')return choose('相册');
    guest=p?.id||'';tab='一起';selected=kind;game='';
    shared=kind==='sit'?'一起安静地坐一会儿。':kind==='night'?'晚安，留一盏小灯。':'';
    renderPanel();motion();
    if(kind==='bird')panel.scrollIntoView({block:'nearest'});
  }
  function together() {
    row(text('strong',labels[selected]),btn('回到互动',()=>choose('互动')));
    if(shared){note(shared);return;}
    if(selected==='bird'){
      const {visitor,visits=[]}=data.garden||{};
      note(visitor?visitor.title+'正在窗边，这是第 '+visitor.number+' 次来。':'现在没有新访客。窗台那只蓝鸟一直住在这里。');
      note(data.roomEnabled?'白天偶尔有小鸟来。花开了、摆出喂鸟台都会增加来访机会。':'开启设置里的小屋活动后，白天可能有小鸟来。');
      for(const v of visits)note(v.day+' · '+v.title+' · 第 '+v.number+' 次'+(v.observed?' · 它留意过':''));
      return;
    }
    if(selected==='sky') {
      note($('house-caption').textContent.split('　')[0]+' · '+(roomTime(new Date()).night?'小鸟把脑袋藏进了翅膀。':'看看天边有没有小鸟飞过。'));
      row(btn('换一种模拟天气',()=>story('画廊')));return;
    }
    if(selected==='tree') {
      const p=list.find(p=>p.id==='tree');
      note('种于 '+new Date(p.acquired).toLocaleDateString()+'，小树会随日子长高。');
      row(btn('去看看花盆',()=>show('plant')));return;
    }
    const p=list.find(p=>p.id===guest);if(!p)return;
    const c=document.createElement('canvas');c.width=120;c.height=48;c.className='house-toy';panel.append(c);
    let step=0;
    const paint=()=>{
      const ctx=c.getContext('2d');ctx.clearRect(0,0,120,48);
      ctx.save();ctx.translate(selected==='train'?20+step%9*10:60,37);
      if(selected==='beat')ctx.translate(0,step%2?-6:0);
      if(selected==='clay')ctx.scale(1+step%4*.14,1-step%4*.09);
      if(selected==='globe'){ctx.translate(0,-15);ctx.rotate(step*Math.PI/4);ctx.translate(0,15);}
      houseArt.sprite(ctx,{...p,x:0,y:0,flip:step%2===1});
      ctx.restore();
      if(selected==='fish'){ctx.fillStyle='#c4f6f5';for(let i=0;i<4;i++)ctx.fillRect(52+i*4,30-(step*3+i*6)%22,2,2);}
    };
    paint();row(btn(labels[selected],()=>{step++;paint();}));
  }
  function decor() {
    const d=houseArt.style(space,h.decor[space]);
    for(const [key,names] of Object.entries(kit.themes)) {
      if(['yard','balcony'].includes(space)&&['wall','curtain'].includes(key))continue;
      row(text('strong',({wall:'墙纸',floor:'地板',curtain:'窗帘',rug:'地毯'})[key]),
        ...names.map((name,value)=>btn(name,()=>send({op:'decor',space,key,value}),d[key]===value)));
    }
    row(btn('旧笔记本放这里',()=>send({op:'book',space})),btn('跟着书架',()=>send({op:'book',space:''})));
    const input=document.createElement('input');input.type='checkbox';input.checked=!!h.projects;
    input.onchange=()=>send({op:'projects',value:input.checked});
    const label=text('label','允许它为兴趣搬座位、收藏旧笔记本和挑画');label.prepend(input);row(label);
    note('每天最多挪一个座位或收一件用了一周的玩具，保留手动摆放。'+(data.roomEnabled?'':'自主活动还需在设置里开启房间自主生活。'));
    if(h.art)row(btn('收起它选的画',()=>send({op:'resetArt'})));
    row(btn('去画廊换画和天气',()=>story('画廊')));
  }
  function shop() {
    const gift=tab==='礼物';
    if(gift) {
      note('送一件还没拥有的家具，不花零钱。它可以摆出来，也可以先收好。');
      const pending=h.gifts.filter(g=>g.state==='pending');
      const opened=h.gifts.filter(g=>g.state!=='pending').slice(0,5);
      for(const g of [...pending,...opened]) {
        const r=row(kit.find(g.id).name+' · '+({pending:'等它拆开',use:'已摆出来',keep:'先珍藏'})[g.state]);
        if(g.state==='pending')r.append(btn('请它拆开',()=>send({op:'unwrap',id:g.id})));
      }
    } else note('有 '+data.room.coins+' 零钱 · 每日轮换推荐，所有家具一直都在。');
    row(...['今日','全部','收藏',...kit.groups].map(k=>btn(k,()=>{filter=k;renderPanel();panel.scrollTop=0;},filter===k)));
    const goods=filter==='今日'?kit.daily(new Date()):kit.catalog.filter(f=>filter==='全部'||(filter==='收藏'?h.stars.includes(f.id):kit.groups[f.group]===filter));
    if(!goods.length)note('点一下家具旁的星号，留着慢慢比较。');
    for(const f of goods) {
      const p=list.find(p=>p.id===f.id);
      const r=row(text('strong',f.name),text('small',gift?'':f.price+' 枚'));
      if(!f.legacy) {
        const icon=document.createElement('canvas');icon.width=50;icon.height=42;
        icon.className='house-icon';icon.setAttribute('aria-hidden','true');
        houseArt.sprite(icon.getContext('2d'),{...f,x:25,y:38});
        r.prepend(icon);
      }
      if(p){r.append(text('small',pending(f.id)?'待拆':kit.location(p)));continue;}
      const star=btn(h.stars.includes(f.id)?'★':'☆',()=>send({op:'star',id:f.id}));
      star.setAttribute('aria-label','收藏'+f.name);
      const buy=btn(gift?'送给它':f.price>data.room.coins?'差 '+(f.price-data.room.coins):'买入',()=>send({op:gift?'gift':'buy',id:f.id,space}));
      buy.disabled=!gift && f.price>data.room.coins;buy.dataset.buy=f.id;
      r.append(star,buy);
    }
  }
  function storage() {
    note('收起的物品一直保留，随时可以取回来。');
    for(const p of list) {
      const r=row(text('strong',p.name),text('small',pending(p.id)?'待拆':kit.location(p)));
      if(pending(p.id))r.append(btn('去拆礼物',()=>choose('礼物')));
      else if(p.space===space)r.append(btn('摆放',()=>choose('家具',p.id)),btn('收起',()=>send({op:'place',space:'store',id:p.id})));
      else r.append(btn('搬来这里',()=>send({op:'place',space,id:p.id})));
    }
    if(!list.length)row(btn('去挑第一件',()=>choose('小店')));
  }
  async function album() {
    const turn=++previewKey;
    const photos=await window.child.workshop.room('album');
    if(turn!==previewKey || tab!=='相册' || !active())return;
    const select=document.createElement('select');select.setAttribute('aria-label','过去的布置');
    photos.forEach((s,i)=>select.add(new Option(s.day,i)));
    const c=document.createElement('canvas');c.width=240;c.height=150;c.className='house-photo';
    const label=text('p','');
    row(select,btn('记下今天',()=>send({op:'photo'})),btn('成长月册',()=>story('月册')));
    panel.append(c,label);
    async function preview(){
      const s=photos[+select.value];if(!s)return;
      const key=++previewKey;
      const view={canvas:c,space,book:s.book,decor:s.decor,shelfSpace:visibleShelf(s.items),uses:s.uses,bookPage:s.bookPage,blocks:s.blocks};
      const draw=art=>drawRoom(s.items.filter(p=>p.space===space),new Date(s.time),s.weather,art,view);
      draw();label.textContent=kit.rooms[space]+' · '+c.title+' · 每天保留最后一次布置，最多 120 天。';
      let art;
      for(const rel of [s.frame,s.canvasArt])if(rel)try{
        const pic=await window.child.readImage(rel,{thumb:true});
        if(!pic.ok)throw Error();
        const img=new Image();img.src=pic.dataUrl;await img.decode();
        if(key!==previewKey || !c.isConnected)return;
        if(rel===s.frame)art=img;
        if(rel===s.canvasArt)view.canvasArt=img;
        draw(art);
      }catch{if(key===previewKey)label.textContent+=' 原画已无法读取。';}
    }
    select.onchange=preview;preview();
    for(const e of h.events.slice(0,12))note(new Date(e.time).toLocaleDateString()+' · '+e.text);
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();else if(available())motion();});
  reduce.addEventListener('change',()=>{
    if(reduce.matches && walkPreference===true) walkPreference=null;
    if(available()){motion();weather();}
  });
  return {draw,render,stop,motion,collapse:pixel.collapse,leave:()=>{pixel.leave();stop();}};
}
