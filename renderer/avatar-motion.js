'use strict';
// 图集裁出的每张表情都是 280×414。动作在原坐标系里画，取景交给各窗口的 CSS。
const createAvatarMotion=(()=>{
  const head=new Path2D('M0 0H280V169H181L163 175L157 177H124L112 174L101 169H0Z');
  const arm=new Path2D('M21 148H69L84 160L85 170L101 181L106 189L113 192Q128 216 106 232L82 235L36 215Z');
  const shoulder=new Path2D('M87 193L103 186L117 194L117 232L98 236L89 219Z');
  const sleeve=new Path2D('M89 197L107 191L117 198L117 227L100 230Z');
  const brows=new Path2D('M102 134L129 143L128 146L112 141Z M152 142L178 131L170 138L153 146Z');
  const bounds=new Path2D();bounds.rect(0,0,280,414);
  // 眼角、闭眼高度和倾斜量随脸的朝向变化。避开眼眉、手指和眼泪。
  const eyes={
    idle:[[102,132,143,30,-2],[154,183,140,30,2]],
    curious:[[127,161,150,32,-8],[179,200,134,29,-5]],
    thinking:[[107,142,145,32,-8],[166,195,130,30,-6]],
    surprised:[[97,128,146,30,-3],[153,183,142,29,1]],
    worried:[[99,131,151,30,-1],[156,188,149,31,2]],
    angry:[[96,129,156,23,6],[152,185,152,25,-6]],
    sad:[[98,132,153,19,-3],[156,189,151,20,4]]
  };
  const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
  function eyelid(c,[left,right,y,height,slant],amount){
    const width=right-left;
    c.save();c.translate(left,y);c.transform(1,slant/width,0,1,0,-slant/2);
    const upper=-height*.63*(1-amount);
    const lower=height*.39*(1-amount);
    const tone=c.createLinearGradient(0,-height*.68,0,height*.42);
    tone.addColorStop(0,'#f4aa82');tone.addColorStop(.58,'#ffce9f');tone.addColorStop(1,'#ffb28c');
    // 分成两像素一列，睫毛和上眼皮走同一条线，闭合时保留弯曲的眼尾。
    for(let x=0;x<width;x+=2){
      const arc=1-(2*(x+1)/width-1)**2;
      const bend=amount*(arc*4-2);
      const top=Math.round(upper*(.48+.52*arc)+bend);
      const bottom=Math.round(lower*(.65+.35*arc)+bend);
      const edge=Math.round(height*(.43+.3*arc))+1;
      c.fillStyle=tone;
      c.fillRect(x,-edge,2,Math.max(0,edge+top));
      c.fillRect(x,bottom,2,Math.max(0,Math.round(height*.425)-bottom));
      const ink=x<3 || x>width-4?2:4;
      c.fillStyle='#512620';c.fillRect(x,top-ink+1,2,ink);
    }
    c.restore();
  }
  function joint(c,image,mask,x,y,angle){
    const rest=new Path2D(bounds);rest.addPath(mask);
    c.save();c.clip(rest,'evenodd');c.drawImage(image,0,0);c.restore();
    c.save();c.translate(x,y);c.rotate(angle);c.translate(-x,-y);
    c.clip(mask);c.drawImage(image,0,0);c.restore();
  }
  function paint(c,image,key,action,t,dir){
    c.clearRect(0,0,280,414);
    if(action==='wave'){
      // 肩膀固定，两次摆手，在靠近脸的一端收住。
      const envelope=smooth(t/.16)*smooth((1-t)/.2);
      const angle=envelope*(-.15-.34*Math.sin(t*Math.PI*4.5-.5));
      c.fillStyle='#452018';c.fill(shoulder);
      c.fillStyle='#ef9e32';c.fill(sleeve);
      joint(c,image,arm,107,207,angle);
    }else if(action==='tilt'){
      const angle=.126*dir*smooth(t/.32)*smooth((1-t)/.4);
      c.fillStyle='#49241a';c.fillRect(121,162,40,17);
      c.fillStyle='#df9261';c.fillRect(130,168,24,12);
      joint(c,image,head,143,175,angle);
    }else{
      c.drawImage(image,0,0);
      const closed=smooth(t/.34)*smooth((1-t)/.46);
      if(closed>.07){
        for(const eye of eyes[key])eyelid(c,eye,closed);
        if(key==='angry'){c.fillStyle='#532820';c.fill(brows);}
      }
    }
  }
  return function create(img){
    const frame=img.parentElement;
    const layer=document.createElement('canvas');
    layer.width=280;layer.height=414;layer.setAttribute('aria-hidden','true');
    frame.append(layer);
    const ctx=layer.getContext('2d');
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    const smile=new Image();
    let key='',mode='system',source=null,enabled=false,held=false,dir=1;
    let timer=0,raf=0,blinks=0,lastWave=-Infinity,pendingWave=false;
    const ready=image=>image.complete && image.naturalWidth===280 && image.naturalHeight===414;
    const allowed=()=>enabled && !held && !document.hidden && !frame.classList.contains('dragging');
    function cancel(){
      clearTimeout(timer);cancelAnimationFrame(raf);timer=raf=0;
      delete frame.dataset.action;
    }
    // 空闲时只等下一次动作，不常驻逐帧绘制。休息、闭眼笑等表情不再画第二双眼睛。
    function schedule(){
      if(!allowed() || timer || raf || !eyes[key])return;
      timer=setTimeout(()=>{
        timer=0;
        if(key==='idle' && blinks>=2){blinks=0;play('tilt');}
        else{blinks++;play('blink');}
      },2400+Math.random()*3100);
    }
    function play(action){
      if(!allowed())return;
      const image=action==='wave'?smile:img;
      if(!ready(image)){schedule();return;}
      if(action==='wave'){
        if(performance.now()-lastWave<2800)return;
        lastWave=performance.now();
      }
      cancel();
      const duration={wave:1280,tilt:1570,blink:236}[action];
      const start=performance.now();
      let last=-Infinity;
      if(action==='tilt')dir*=-1;
      function tick(now){
        raf=0;
        const t=(now-start)/duration;
        if(!allowed() || t>=1){cancel();schedule();return;}
        if(now-last>=(action==='blink'?22:32)){
          last=now;paint(ctx,image,key,action,Math.max(t,0),dir);
          frame.dataset.action=action;
        }
        raf=requestAnimationFrame(tick);
      }
      tick(start);
    }
    function restart(){
      pendingWave=false;
      cancel();
      const off=mode==='off' || (mode!=='on' && reduce.matches);
      frame.classList.toggle('motion-off',off);
      if(off){frame.classList.remove('pop');delete frame.dataset.pose;}
      enabled=!!source && !off && !!ctx;
      if(!allowed())return;
      if(key==='happy' && ready(smile))play('wave');
      else schedule();
    }
    function update(expression,images,preference='system'){
      const item=images[expression];
      const next=item && !item.fromUser ? item : null;
      if(key===expression && mode===preference && source===next)return;
      key=expression;source=next;mode=preference;blinks=0;
      const happy=images.happy;
      if(source && happy && !happy.fromUser){
        if(smile.getAttribute('src')!==happy.dataUrl)smile.src=happy.dataUrl;
      }else smile.removeAttribute('src');
      restart();
    }
    // 平静头像有时比挥手素材先加载完。只补当前这次仍有效的悬停。
    smile.onload=()=>{
      const wave=pendingWave || (key==='happy' && !raf);
      pendingWave=false;
      if(wave)play('wave');
    };
    img.addEventListener('pointerenter',()=>{
      if(!allowed() || (key!=='idle' && key!=='happy') || !smile.hasAttribute('src'))return;
      pendingWave=!ready(smile);
      if(!pendingWave)play('wave');
    });
    img.addEventListener('pointerleave',()=>{pendingWave=false;});
    img.addEventListener('pointerdown',e=>{if(e.button===0){pendingWave=false;held=true;cancel();}});
    const release=()=>{if(held){held=false;schedule();}};
    window.addEventListener('pointerup',release);
    window.addEventListener('pointercancel',release);
    window.addEventListener('blur',release);
    document.addEventListener('visibilitychange',()=>{held=false;restart();});
    reduce.addEventListener('change',restart);
    return {update,stop(){pendingWave=false;source=null;enabled=false;cancel();}};
  };
})();
