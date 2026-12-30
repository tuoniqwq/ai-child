'use strict';
(() => {
  const $=id=>document.getElementById(id);
  const stage=$('stage'),canvas=$('scene'),ctx=canvas.getContext('2d');
  let loaded=false,wide=false;
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const mode=()=>location.hash?location.hash==='#room':document.body.dataset.start==='room';
  let small=mode(),paused=motion.matches,track=!motion.matches,scarf=false;
  let w,h,clock=0,last=0,raf=0,action='',start=0,end=0,autoAt=8,manual=false;
  let at=.5,target=.5,step=0,dir=1,headX=0,headY=0,headRadius=0,gazeX=0,gazeY=0;
  let mouse=null,speech='',lineEnd=0;
  const state={pat:0,wave:0,show:0,rest:0,book:0,water:0,walk:0};
  const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));
  const icons={
    pat:'M7 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7q0 7-7 7-4 0-6-4l-3-5q0-3 3-1l2 2',
    wave:'M3 11a9 8 0 1 1 5 7l-5 2 1-5Z M8 11h.1m4 0h.1m4 0h.1',
    show:'M3 4h18v16H3Z M3 16l6-6 5 5 3-3 4 5 M15 8h.1',
    scarf:'M4 6q8 4 16 0v7q-8 4-16 0Z M6 14l-1 7h6l1-6m-6 3h5',
    walk:'M12 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4M5 13l2-4 5-1 4 4h4M12 8l-2 7 5 2 1 5m-6-7-3 5-4 1',
    book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    water:'M4 10h11v10H4Z M4 11Q0 3 9 4q6 0 6 6M15 12l5-5 2 2-7 8',
    rest:'M19 15A8.5 8.5 0 0 1 9 4a8.5 8.5 0 1 0 10 11M17 3v6m-3-3h6'
  };
  const titles={pat:'摸摸头',wave:'打招呼',show:'看画',scarf:'围巾',walk:'散步',book:'读书',water:'浇花',rest:'打盹'};
  const durations={pat:2,wave:3.3,show:5.8,book:8,rest:8,water:4,walk:1.1};
  const lines={wave:'嗨，来坐一会儿呀。',show:'看！这次把小鸟画出来啦。',pat:'嘿嘿。'};
  const noMotion=()=>!loaded || paused || document.hidden;
  function message(str,seconds) {
    speech=str;lineEnd=clock+seconds;$('line').textContent=str;
  }
  function buttons(){
    $('face').setAttribute('aria-pressed',String(!small));
    $('room').setAttribute('aria-pressed',String(small));
    $('track').hidden=small;
    $('zoom').hidden=small;
    stage.classList.toggle('pixel',small);
    $('actions').replaceChildren();
    for(const name of small?['walk','book','water','rest','show','scarf']:['pat','wave','show','scarf']){
      const b=document.createElement('button');
      b.id=name;
      b.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[name]+'"/></svg>'+titles[name];
      b.onclick=()=>perform(name);$('actions').append(b);
    }
    refresh();
  }
  function refresh(){
    $('track').setAttribute('aria-pressed',String(track));
    $('scarf').setAttribute('aria-pressed',String(scarf));
    $('scarf').title=scarf?'摘下蓝围巾':'戴上蓝围巾';
    stage.classList.toggle('paused',paused);
    $('pause').title=paused?'继续动画':'暂停动画';
    $('pause').setAttribute('aria-label',$('pause').title);
    $('hint').textContent=paused?'已暂停 · 点播放继续':small?'点地板走动，点他打招呼':'试着摸摸头，或点一下胸前的徽章';
  }
  function resize(){
    const r=stage.getBoundingClientRect();
    if(!r.height||!r.width)return;
    const ratio=Math.min(2,Math.max(1,devicePixelRatio),1600/r.height);
    canvas.width=Math.round(r.width*ratio);canvas.height=Math.round(r.height*ratio);
    h=small?200:canvas.height;w=h*r.width/r.height;
    ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    ctx.imageSmoothingQuality='high';
    $('zoom').hidden=small||w/h<.88;
    if(small && action==='water' && w>0){target=flowerSpot()/w;if(Number.isFinite(end))at=target;}
    draw(0);
  }
  function run(){
    if(raf || noMotion())return;
    last=performance.now();raf=requestAnimationFrame(frame);
  }
  function stop(){
    cancelAnimationFrame(raf);raf=0;
  }
  function play(on){
    paused=!on;refresh();if(on)run();else stop();
  }
  function switchMode(pixel){
    if(small===pixel)return;
    small=pixel;mouse=null;action='';target=at=.5;dir=1;gazeX=gazeY=0;autoAt=clock+7;
    for(const k in state)state[k]=0;
    message('',0);buttons();resize();run();
  }
  function perform(name,to,auto=false){
    if(name==='scarf'){scarf=!scarf;refresh();draw(0);return;}
    if(paused)play(true);
    manual=!auto;
    action=name;start=clock;end=Infinity;
    target=small?(to??({book:.71,water:flowerSpot()/w,walk:at>.5?.25:.75}[name]??at)):at;
    if(name!=='water')target=clamp(target,Math.min(.38,36/w),Math.max(.62,1-36/w));
    if(!small || Math.abs(target-at)*w<.6){at=target;arrive();}
    message(manual?lines[name]||'':'',name==='show'?3.6:2.3);
  }
  function arrive(){
    end=clock+durations[action];
    if(action==='water')dir=1;
    if(action==='book')dir=-1;
  }
  function advance(dt) {
    clock+=dt;
    if(speech && clock>=lineEnd)message('',0);
    if(action && clock>=end){
      action='';autoAt=clock+4+Math.random()*6;
    }
    if(small && !action && clock>=autoAt){
      const options=['walk','book','rest','water',''];
      const next=options[Math.floor(Math.random()*options.length)];
      if(next)perform(next,undefined,true);else autoAt=clock+7;
    }
    const moving=small && Math.abs(target-at)*w>.01;
    if(moving){
      const change=target-at;
      dir=change>0?1:-1;
      const distance=Math.min(35*dt,Math.abs(change*w));
      at+=dir*distance/w;step+=distance*.285;
      if(Math.abs(target-at)*w<=.01){at=target;arrive();}
    }
    const smooth=1-Math.exp(-dt*12);
    for(const key in state){
      const active=key==='walk'?moving:action===key && !moving && Number.isFinite(end);
      state[key]+=((active?1:0)-state[key])*smooth;
    }
    const watching=track && mouse && !small;
    gazeX+=((watching?clamp((mouse.x-.5)*2.6,-1,1):.12*Math.sin(clock*.87))-gazeX)*smooth;
    gazeY+=((watching?clamp((mouse.y-.45)*2.7,-1,1):.06*Math.sin(clock*1.2))-gazeY)*smooth;
  }
  function dust(){
    for(let i=0;i<35;i++){
      const x=((i*71.756+Math.sin(clock*.35+i)*.03)%1+1)%1*w;
      const y=((i*.311+1-clock*.015%1)%1)*h;
      const k=small?1:h*.003;
      ctx.fillStyle='rgba(255,247,184,'+(.34+.33*Math.sin(i*5+clock*1.5))+')';
      ctx.fillRect(x|0,y|0,k,k);
    }
  }
  // 花盆固定在地板上，壶口和水滴按同一落脚点计算。
  const flowerX=()=>Math.max(12,Math.round(w*.135));
  const flowerSpot=()=>Math.min(w-31,flowerX()+47);
  const floorAt=pos=>153+Math.round(Math.cos((pos-.5)*5)*9);
  function flower(){
    const cx=flowerX(),cy=floorAt(flowerSpot()/w)-2;
    ctx.save();ctx.translate(cx,cy);
    function block(x,y,a,b,color){ctx.fillStyle=color;ctx.fillRect(x,y,a,b);}
    block(-9,-1,20,2,'#592f3255');block(-7,-11,14,11,'#663531');
    block(-6,-10,12,9,'#ae5334');block(-6,-10,7,8,'#dc7542');
    block(-5,-9,2,6,'#ffac60');block(-9,-13,18,5,'#663531');
    block(-8,-12,16,3,'#ef8551');block(-8,-12,9,1,'#ffc078');
    block(-1,-25,2,12,'#36512a');block(-6,-19,6,4,'#466530');block(1,-21,6,5,'#4f702d');
    block(-7,-20,5,3,'#99b93e');block(3,-22,5,3,'#bfcc52');
    ctx.translate(Math.round(Math.sin(clock*2.1)),state.water>.6?-2:0);
    block(-3,-29,6,9,'#a05e34');block(-5,-27,10,5,'#8c4a32');
    block(-2,-29,4,8,'#ffefa5');block(-4,-27,8,4,'#fff9d6');
    block(-2,-26,4,3,'#ffab16');
    ctx.restore();
  }
  function sprite(p) {
    flower();
    const px=Math.round(w*at),floor=floorAt(at);
    ctx.save();ctx.translate(px,floor);
    ctx.fillStyle='#452e4255';ctx.beginPath();ctx.ellipse(0,-1,23,3,0,0,7);ctx.fill();
    const pose=character.pixel(ctx,p,dir);
    if(pose===7){
      ctx.fillStyle='#84e3ff';
      for(let i=0;i<5;i++){
        const a=(clock*1.5+i/5)%1;
        ctx.fillRect(-47-Math.round(2*a),-46+Math.round(16*a*a),1,2);
      }
    }
    if(pose===8){
      ctx.fillStyle='#fff9d4';ctx.font='bold 10px monospace';
      ctx.fillText('z',22,-83+Math.round(3*Math.sin(clock*2)));
      ctx.fillText('Z',30,-90+Math.round(4*Math.sin(clock*2)));
    }
    ctx.restore();headX=px;headY=floor-72;headRadius=37;
  }
  // 闭合快于睁开，完全合眼保留至少一个近景动画帧。
  function blinkAt(offset){
    if(offset>=-.026 && offset<=.026)return 1;
    const phase=clamp(offset<0?(offset+.116)/.09:(.177-offset)/.151,0,1);
    return phase*phase*(3-2*phase);
  }
  function draw(){
    if(!w||!h||!loaded)return;
    ctx.clearRect(0,0,w,h);dust();
    const blink=small
      ? Math.max(0,1-Math.abs(clock%4.35-2.37)*9,1-Math.abs(clock%9.4-6.02)*10)
      : Math.max(blinkAt(clock%4.35-2.37),blinkAt(clock%9.4-6.02));
    const elapsed=clock-start;
    const speaking=!!speech && elapsed<1.65 && ['wave','show'].includes(action);
    const p={...state,time:clock,step,scarf,lookX:gazeX,lookY:gazeY,blink,
      talk:speaking?Math.abs(Math.sin(elapsed*13)*Math.cos(elapsed*4.1)):0};
    if(small){sprite(p);return;}
    const full=wide || w/h<.88;
    const zoom=Math.min(h/(full?1850:982),w/(670+200*p.show+116*p.wave));
    const origin=full?h*.39:h*.613;
    headX=w*.5+zoom*(p.show*88+p.wave*43);headY=origin-zoom*255;headRadius=zoom*275;
    ctx.save();ctx.translate(headX,origin);ctx.scale(zoom,zoom);
    if(full){
      ctx.fillStyle='#69362055';ctx.beginPath();ctx.ellipse(0,807,199,25,0,0,Math.PI*2);ctx.fill();
    }
    character.portrait(ctx,p);
    if(state.pat>.15){
      for(let i=0;i<3;i++){
        const a=(elapsed*.65+.33*i)%1;
        ctx.save();ctx.translate(223+48*Math.sin(i+3*a),-202-150*a);ctx.scale(1-a*.55,1-a*.55);
        ctx.fillStyle='#ff8373';ctx.globalAlpha=state.pat*(1-a);
        ctx.fill(new Path2D('M0 12C-39 -11 -9 -26 0 -11C12 -27 39 -10 0 12Z'));ctx.restore();
      }
    }
    ctx.restore();
  }
  function frame(now){
    raf=0;if(noMotion())return;
    if(now-last>=(small?60:30)){
      advance(Math.min(.1,(now-last)/1000));draw();last=now;
    }
    raf=requestAnimationFrame(frame);
  }
  canvas.onpointermove=e=>{
    if(!track||small||paused)return;
    mouse={x:e.offsetX/canvas.clientWidth,y:e.offsetY/canvas.clientHeight};
  };
  canvas.onpointerleave=()=>{mouse=null;};
  canvas.onclick=e=>{
    const x=e.offsetX/canvas.clientWidth*w,y=e.offsetY/canvas.clientHeight*h;
    if(small){
      if(Math.abs(x-flowerX())<14 && y>floorAt(flowerSpot()/w)-38 && y<floorAt(flowerSpot()/w)+4)perform('water');
      else if(Math.abs(x-headX)<31 && Math.abs(y-headY)<74)perform('wave');
      else if(y>h*.58)perform('walk',x/w);
      else if(x>w*.59)perform('book');
      else perform('water');
    }else if(Math.abs(x-headX)<headRadius && y<headY+headRadius*.82)perform('pat');
    else perform('show');
  };
  $('face').onclick=()=>{location.hash='face';switchMode(false);};
  $('room').onclick=()=>{location.hash='room';switchMode(true);};
  window.onhashchange=()=>switchMode(mode());
  $('zoom').onclick=()=>{
    wide=!wide;
    $('zoom').setAttribute('aria-pressed',String(wide));
    $('zoom').title=wide?'看近景':'看全身';
    draw();
  };
  $('track').onclick=()=>{track=!track;mouse=null;refresh();};
  $('pause').onclick=()=>play(paused);
  $('full').onclick=async()=>{
    try{if(document.fullscreenElement)await document.exitFullscreen();else await stage.requestFullscreen();}
    catch{message('当前窗口无法全屏',2);}
  };
  if(!document.fullscreenEnabled)$('full').hidden=true;
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();else run();});
  window.addEventListener('resize',resize);
  new ResizeObserver(resize).observe(stage);
  buttons();resize();
  character.ready.then(()=>{
    loaded=true;draw();run();
  }).catch(()=>{ $('hint').textContent='角色素材未能加载，请重新打开完整的离线预览。'; });
})();
