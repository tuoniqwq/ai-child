'use strict';
function createPixelRoom({api,tell,control}){
  const panel=$('room-pixel'),canvas=$('pixel-scene'),ctx=canvas.getContext('2d');
  const w=canvas.width,h=canvas.height,reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const titles={walk:'散步',book:'读书',water:'浇花',rest:'打盹',show:'看画',scarf:'围巾',wave:'招手'};
  const duration={book:7,rest:7,water:3.8,wave:2,show:4,walk:1.5};
  const icons={
    wave:'M3 11a9 8 0 1 1 5 7l-5 2 1-5Z M8 11h.1m4 0h.1m4 0h.1',
    show:'M3 4h18v16H3Z M3 16l6-6 5 5 3-3 4 5 M15 8h.1',
    scarf:'M4 6q8 4 16 0v7q-8 4-16 0Z M6 14l-1 7h6l1-6m-6 3h5',
    walk:'M12 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4M5 13l2-4 5-1 4 4h4M12 8l-2 7 5 2 1 5m-6-7-3 5-4 1',
    book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    water:'M4 10h11v10H4Z M4 11Q0 3 9 4q6 0 6 6M15 12l5-5 2 2-7 8',
    rest:'M19 15A8.5 8.5 0 0 1 9 4a8.5 8.5 0 1 0 10 11M17 3v6m-3-3h6'
  };
  let opened=false,loaded=false,paused=reduce.matches,request=0,raf=0,last=0,clock=0;
  let at=.5,target=.5,step=0,dir=1,action='',until=0,habit='',nextWalk=0;
  let refreshTimer;
  const live=()=>opened && loaded && !document.hidden;
  const picking=()=>target!==at?'walk':action;
  for(const [id,label] of Object.entries(titles)){
    const button=control(label,()=>perform(id));
    button.id='pixel-'+id;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const line=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    line.setAttribute('d',icons[id]);svg.append(line);button.prepend(svg);
    $('pixel-actions').append(button);
  }
  function expand(on){
    panel.classList.toggle('expanded',on);
    $('pixel-expand').setAttribute('aria-pressed',String(on));
    $('pixel-expand').textContent=on?'收起':'放大';
  }
  $('pixel-expand').onclick=()=>expand(!panel.classList.contains('expanded'));
  function collapse(){
    if(!panel.classList.contains('expanded'))return false;
    expand(false);$('pixel-expand').focus();return true;
  }
  function controls(){
    $('pixel-pause').textContent=paused?'播放':'暂停';
    $('pixel-hint').textContent=paused?'动画已暂停，点播放或任选一个动作继续。':'点小人打招呼，点地板走动。动作只在这里播放，不改存档。';
    $('pixel-scarf').setAttribute('aria-pressed',String(pixelChild.scarf));
  }
  function stop(){
    cancelAnimationFrame(raf);raf=0;
    canvas.dataset.running='false';
  }
  function play(){
    controls();
    if(!live() || paused){stop();return;}
    if(raf)return;
    last=performance.now();canvas.dataset.running='true';raf=requestAnimationFrame(frame);
  }
  $('pixel-pause').onclick=()=>{paused=!paused;play();};
  reduce.addEventListener('change',()=>{paused=reduce.matches;play();});
  function perform(name,to){
    if(!live())return;
    if(name==='scarf'){pixelChild.toggleScarf();controls();draw();return;}
    paused=false;
    action=name;
    const goal=to??({walk:at>.5?.24:.76,book:.71,water:flowerSpot()/w}[name]??at);
    target=Math.max(.14,Math.min(.86,goal));
    until=clock+Math.abs(target-at)*w/45+duration[name];
    play();draw();
  }
  canvas.onclick=e=>{
    const x=e.offsetX/canvas.clientWidth*w,y=e.offsetY/canvas.clientHeight*h;
    if(Math.abs(x-flowerX())<15 && Math.abs(y-floorAt(flowerSpot()/w)+16)<22)perform('water');
    else if(Math.abs(x-at*w)<33 && y>floorAt(at)-120 && y<=floorAt(at))perform('wave');
    else if(y>h*.55)perform('walk',x/w);
  };
  // 只读房间里已有的活动。手动动作短暂覆盖画面，结束后接着做自己的事。
  async function refresh(){
    if(!opened || document.hidden)return;
    const turn=++request;
    clearTimeout(refreshTimer);
    try{
      const {activity}=await api.room('peek');
      if(turn!==request)return;
      const pose=activity?.pose;
      const next=({sleep:'rest',rest:'rest',book:'book',water:'water',walk:'walk'})[pose]||'';
      if(next!==habit && !action){target=at;nextWalk=clock+2;}
      habit=next;
      tell(activity?.text?'此刻 · '+activity.text:'点地板走动，或点小人打个招呼。');
    }catch(e){
      if(turn!==request)return;
      habit='';tell(friendlyError(e));
    }
    if(live())draw();
    refreshTimer=setTimeout(refresh,60000);
  }
  function resumeHabit(){
    action='';target=at;nextWalk=clock+2;
  }
  function frame(now){
    raf=0;
    if(!live()||paused)return;
    if(now-last>=60){
      const dt=Math.min(.1,(now-last)/1000);last=now;clock+=dt;
      if(target!==at){
        dir=target>at?1:-1;
        const distance=Math.abs(target-at)*w;
        const shift=Math.min(45*dt,distance);
        at=shift>=distance?target:at+dir*shift/w;
        step+=shift*.285;
      }else if(action && clock>=until)resumeHabit();
      else if(!action && habit==='walk' && clock>=nextWalk){
        target=at>.5?.25:.75;nextWalk=clock+7;
      }
      draw();
    }
    raf=requestAnimationFrame(frame);
  }
  function dust(){
    for(let i=0;i<35;i++){
      const x=((i*71.756+Math.sin(clock*.35+i)*.03)%1+1)%1*w;
      const y=((i*.311+1-clock*.015%1)%1)*h;
      ctx.fillStyle='rgba(255,247,184,'+(.34+.33*Math.sin(i*5+clock*1.5))+')';
      ctx.fillRect(x|0,y|0,1,1);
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
    ctx.translate(Math.round(Math.sin(clock*2.1)),(picking()||habit)==='water'?-2:0);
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
    const pose=pixelChild.pixel(ctx,p,dir);
    canvas.dataset.pose=['idle','wave','show','walk','walk','walk','book','water','rest'][pose];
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
    ctx.restore();
  }
  function draw(){
    if(!live())return;
    ctx.clearRect(0,0,w,h);dust();
    const blink=Math.max(0,1-Math.abs(clock%4.35-2.37)*9);
    const pose=picking()||(habit==='walk'?'':habit);
    if(!action && pose==='water')at=target=flowerSpot()/w;
    sprite({time:clock,step,blink,[pose]:1});
  }
  async function enter(){
    opened=true;controls();refresh();
    try{
      await pixelChild.load();
      if(!opened)return;
      loaded=true;ctx.imageSmoothingEnabled=false;draw();play();
      canvas.dataset.ready='true';
    }catch{if(opened)tell('像素小人加载失败，请重新打开小屋。');}
  }
  function leave(){
    opened=false;request++;clearTimeout(refreshTimer);stop();expand(false);
    habit='';resumeHabit();
  }
  document.addEventListener('visibilitychange',()=>{
    if(!opened)return;
    if(document.hidden){request++;clearTimeout(refreshTimer);stop();}
    else{refresh();draw();play();}
  });
  return {enter,leave,refresh,collapse};
}
