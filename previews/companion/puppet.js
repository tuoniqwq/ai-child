'use strict';
// 面对面以领口为原点。图集坐标固定，头、发梢、肩、手、衣服分别绕各自的支点运动。
const character = (() => {
  const parts = document.getElementById('parts');
  const extras = document.getElementById('extras');
  const sheet = document.getElementById('sheet');
  const ready = Promise.all([parts, extras, sheet].map(image => image.decode()));
  const { sin, max } = Math;
  const sprout = new Path2D('M246 50H592V183L449 185Q372 199 386 269L374 264Q322 242 313 230L266 199Z');
  const face = new Path2D('M10 34H870V600L805 625V892H10Z');
  const base = new Path2D(face);
  base.addPath(sprout);
  const torso = new Path2D('M880 10H1440V510L1337 514L1336 482Q1300 492 1256 484L1211 478L1201 463L1004 465L995 510H880Z');
  const raised = new Path2D('M985 8V151Q1008 190 1037 222L1028 304L1017 361L1007 385L1015 445L1013 513H1435V0H985Z');
  const eyes = [
    {x:350,y:666, area:new Path2D('M265 668Q282 602 351 607Q386 609 401 653L396 692Q384 708 336 712Q289 721 267 688Z')},
    {x:572,y:660, area:new Path2D('M524 650Q539 601 578 601Q630 598 655 654L651 676Q638 707 599 706Q542 701 532 691Z')}
  ];
  function joint(c,x,y,angle,scale,draw) {
    c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);draw();c.restore();
  }
  function stroke(c,d,fill,edge,width=2) {
    if (fill){c.fillStyle=fill;c.fill(d);}
    if (edge){c.strokeStyle=edge;c.lineWidth=width;c.stroke(d);}
  }
  // 左右眼的局部坐标从内眼角指向外眼角，两边避开刘海的形状不同。
  const socket=[
    new Path2D('M262 658Q272 630 301 619Q328 600 363 604Q387 611 399 647L402 689Q395 711 343 717Q285 724 265 685Z'),
    new Path2D('M520 648Q526 598 579 596Q601 598 607 609L633 615L652 644Q660 679 622 706Q593 714 547 700Q521 695 520 648Z')
  ];
  function gaze(c,eye,p){
    const dx=p.lookX*7,dy=p.lookY*3;
    if(Math.abs(dx)+Math.abs(dy)<=.7)return;
    const {x,y,area}=eye;
    c.save();c.clip(area);c.beginPath();c.ellipse(x,y,46,44,0,0,Math.PI*2);c.clip();
    c.fillStyle='#ffede4';c.fillRect(x-50,y-50,100,100);
    c.drawImage(parts,x-45,y-45,90,90,x-45+dx,y-45+dy,90,90);
    c.restore();
  }

  function lids(c,index,amount,p){
    const smile=p.pat;
    const ox=index?589:334,oy=index?658:665;
    const side=index?1:-1;
    const mix=(open,closed)=>open+(closed-open)*amount;
    const inner=mix(-15,10+3*smile),outer=mix(7,6-3*smile);
    const innerX=mix(-59,-49),outerX=mix(61,53);
    const y1=mix(-80,28-46*smile),y2=mix(-64,31-49*smile);
    const line=new Path2D();
    line.moveTo(innerX,inner);
    line.bezierCurveTo(mix(-47,-24),y1,mix(66,24),y2,outerX,outer);
    const reveal=new Path2D(line);
    reveal.bezierCurveTo(mix(54,24),mix(56,31-49*smile),mix(-74,-24),mix(66,28-46*smile),innerX,inner);
    reveal.closePath();

    // 眼眶底色延续脸颊的渐变；沿同一条睑缘收起眼白与虹膜。
    c.save();c.clip(socket[index]);c.translate(ox,oy);c.scale(side,1);
    const skin=c.createLinearGradient(0,-62,0,48);
    skin.addColorStop(0,'#fac5a4');skin.addColorStop(.28,'#ffccab');
    skin.addColorStop(.67,'#feccab');skin.addColorStop(1,'#fec19e');
    c.fillStyle=skin;c.fillRect(-80,-76,160,140);
    const glow=c.createRadialGradient(-13,-7,1,-13,-7,63);
    glow.addColorStop(0,'#ffebcc38');glow.addColorStop(1,'#ffebcf00');
    c.fillStyle=glow;c.fillRect(-80,-76,160,140);
    const cheek=c.createRadialGradient(0,61,0,0,61,60);
    cheek.addColorStop(0,'#ff9162d9');cheek.addColorStop(1,'#ff985f00');
    c.fillStyle=cheek;c.fillRect(-76,0,152,64);
    if(amount<.992){
      c.clip(reveal);c.scale(side,1);c.translate(-ox,-oy);
      c.drawImage(parts,ox-76,oy-70,152,132,ox-76,oy-70,152,132);
      gaze(c,eyes[index],p);
    }
    c.restore();

    joint(c,ox,oy,0,1,()=>{
      c.scale(side,1);
      const weight=mix(11,5.4);
      const lash=new Path2D(line);
      lash.quadraticCurveTo(outerX+6,outer+1,outerX+11,outer-5);
      lash.quadraticCurveTo(outerX+5,outer+weight+2,outerX-3,outer+weight*.68);
      lash.bezierCurveTo(mix(61,25),y2+weight*1.65,mix(-41,-20),y1+weight,innerX,inner);
      const ink=c.createLinearGradient(-55,0,65,0);
      ink.addColorStop(0,'#9b4934');ink.addColorStop(.38,'#4c211f');
      ink.addColorStop(.79,'#401c1e');ink.addColorStop(1,'#6d3426');
      c.save();c.translate(0,3);stroke(c,lash,'#c0603e52');c.restore();
      stroke(c,lash,ink);
      c.globalAlpha*=amount;
      stroke(c,new Path2D('M-36 36Q-11 43 10 39Q-6 45 -36 36Z'),'#cc6b4933');
      stroke(c,new Path2D('M-27 -22Q-8 -35 14 -28Q-10 -32 -27 -22Z'),'#bc5e474d');
    });
  }

  function eyelids(c,p) {
    const closed=max(p.blink,p.pat);
    for(const [index,eye] of eyes.entries()){
      if(closed<=.01)gaze(c,eye,p);
      else lids(c,index,closed,p);
    }
  }
  function head(c,p){
    const t=p.time;
    c.save();c.clip(base,'evenodd');
    c.drawImage(parts,10,35,854,853,10,35,854,853);
    c.restore();
    // 叶子与头发相接，转动幅度受限，避免发根出现裂隙。
    joint(c,380,264,.034*sin(t*2.6)+.044*p.pat+.018*p.lookX,1,()=>{
      c.translate(-380,-264);c.clip(sprout);
      c.drawImage(parts,236,42,370,240,236,42,370,240);
    });
    eyelids(c,p);
    const open=max(p.talk*.8,p.pat*.66);
    if(open>.06)joint(c,465,765,0,1,()=>{
      c.scale(1,open);
      stroke(c,new Path2D('M-42 1Q-3 13 43 -2Q37 45 2 47Q-28 47 -42 1Z'),'#8f3e37','#77291e',3);
      stroke(c,new Path2D('M-27 29Q-5 15 27 31Q3 60 -27 29Z'),'#ff9b85');
    });
  }
  // 后领在颈后，前领压住颈根。下颌阴影随头部高度与倾斜变化。
  const neck=new Path2D('M-34 -81L-35 -24Q-36 -14 -47 -11Q-20 1 3 20Q26 2 50 -11Q36 -14 36 -25L34 -81Z');
  function neckline(c,chin,tilt){
    const tone=c.createLinearGradient(-8,-25,4,19);
    tone.addColorStop(0,'#bd664a');tone.addColorStop(.46,'#f6aa7d');
    tone.addColorStop(.77,'#ffcea2');tone.addColorStop(1,'#ffdaa9');
    stroke(c,neck,tone,'#89472c',1.7);
    c.save();c.clip(neck);c.translate(0,chin);c.rotate(tilt);
    const shade=c.createLinearGradient(0,-4,0,23);
    shade.addColorStop(0,'#833925ab');shade.addColorStop(.65,'#ab442549');shade.addColorStop(1,'#de734100');
    c.fillStyle=shade;c.fillRect(-56,-12,112,40);c.restore();
  }
  function portrait(c,p){
    const t=p.time,breathe=sin(t*2.2);
    const angle=.008*breathe+.009*p.lookX-.017*p.show;
    // 腿脚保持落地，肩和头随呼吸抬起。
    c.drawImage(extras,97,24,690,984,-193,275,381,543);
    const gesture=p.wave>.18 || p.show>.18;
    joint(c,0,breathe*3,angle,1,()=>{
      c.save();c.translate(-1165,-93);c.clip(torso);
      if(gesture)c.clip(raised);
      c.drawImage(parts,880,10,570,555,880,10,570,555);
      c.restore();
      if(gesture){
        if(p.show>p.wave){
          joint(c,-113,47,-.03+.026*breathe-.9*(1-p.show),1.03,()=>{
            c.drawImage(parts,1098,638,401,331,-364,-97,401,331);
          });
        }else{
          joint(c,-129,65,-.095+.17*sin(t*8)-1.16*(1-p.wave),1.03,()=>{
            c.drawImage(parts,814,616,281,316,-234,-174,281,316);
          });
        }
      }
      const tilt=-.055-.16*p.show-.14*p.pat+.065*p.lookX+.019*sin(t*1.32);
      const chin=-28+p.lookY*4+6*p.pat+2*sin(2.2*t-.48);
      neckline(c,chin,tilt);
      if(p.scarf)joint(c,0,-69,.025*sin(2.3*t),.434,()=>{
        c.drawImage(extras,792,167,663,652,-370,-30,663,652);
      });
      joint(c,6*p.lookX,chin,tilt,.65,()=>{
        c.translate(-458,-853);head(c,p);
      });
    });
  }

  // 每个姿势单独指定落脚点和围巾位置。行走按行进距离换帧，停下时恢复站姿。
  // [左、上、右、下、脚下中心、领口横坐标、领口纵坐标、围巾宽度]
  const frames=[
    [126,0,339,411,235,234,178,97],
    [508,0,735,411,627,624,178,98],
    [881,0,1127,411,1021,1016,177,98],
    [103,416,368,825,228,222,581,82],
    [513,416,733,825,611,616,581,83],
    [902,416,1154,825,1008,1010,581,83],
    [92,835,365,1243,235,221,1052,98],
    [442,832,738,1244,627,628,1016,85],
    [897,842,1176,1240,1034,1033,1066,98]
  ];
  const stride=[3,4,5,4];
  function pixel(c,p,dir){
    const walking=p.walk>.45;
    const frame=walking?stride[Math.floor(p.step/1.7)%4]:
      p.book>.45?6:p.water>.45?7:p.rest>.45?8:p.show>.45?2:p.wave>.45?1:0;
    const [left,top,right,bottom,anchor,neckX,neckY,span]=frames[frame];
    const size=(frame===6||frame===8) ? .245 : .292;
    const bob=walking?(frame===4?-2:0):Math.round(sin(p.time*(frame===8?1.4:2.5))*.85);
    c.save();
    if(walking)c.scale(dir,1);
    c.translate(0,bob);c.scale(size,size);c.translate(-anchor,-bottom+8);
    c.drawImage(sheet,left,top,right-left,bottom-top,left,top,right-left,bottom-top);
    if(p.scarf){
      // 坐下和侧身时只露出领口，避免围巾跨过下巴、书页或水壶。
      const short=frame===6 || frame===7;
      joint(c,neckX,neckY+(short?4:0),0,span/21,()=>{
        const block=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h);};
        if(!short){
          const left=frame===2?4:-9;
          block(left,1,5,10,'#392433');block(left+1,2,3,8,'#295067');
          block(left+1,4,1,6,'#579899');block(left+1,8,3,1,'#ffdb94');
          block(left+1,11,1,1,'#392433');block(left+3,11,1,1,'#392433');
        }
        block(-9,0,18,3,'#33212c');block(-8,-1,16,5,'#36232e');block(-5,4,10,1,'#392433');
        block(-8,0,16,3,'#25465f');block(-5,2,10,2,'#316679');
        block(-7,-1,3,2,'#72b2a6');block(-5,0,5,2,'#498a92');block(0,1,4,1,'#5ba1a2');
        block(4,0,3,1,'#589296');block(-1,2,4,1,'#23445a');block(-4,3,2,1,'#427785');
      });
    }
    if(frame===6){
      // 书的中缝锚定在手绘页边，两侧按翻页的进度交替露出。
      const phase=p.time%3.2;
      if(phase<.64){
        const angle=Math.PI*phase/.64;
        const reach=Math.round(15*Math.cos(angle))*4;
        const height=Math.round(8*Math.sin(angle))*4;
        const page=new Path2D();
        page.moveTo(213,1092);page.lineTo(213+reach,1068-height);
        page.lineTo(213+reach,1077-height);page.lineTo(213,1101);page.closePath();
        stroke(c,page,angle<1.57?'#fff1cc':'#ecbb85','#955535',2);
      }
    }
    if(frame===0&&p.blink>.45){
      for(const [x,y] of [[217,142],[260,138]]){
        c.fillStyle='#ffcca1';c.fillRect(x-13,y-13,25,24);
        c.fillStyle='#491d1c';c.fillRect(x-11,y,22,4);c.fillRect(x-7,y+3,14,3);
      }
    }
    c.restore();
    return frame;
  }
  return {ready,portrait,pixel};
})();
