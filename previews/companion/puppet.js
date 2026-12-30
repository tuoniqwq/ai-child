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
  const raised = new Path2D('M1073 33L1090 116Q1069 142 1050 184L1028 304L1017 361L1007 385L1015 445L1013 513H1435V0H1073Z');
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
  // 眼白上的瞳孔只在眼睑内移动。眨眼用上下眼皮遮挡，保持瞳孔原有的圆度。
  function eyelids(c,p) {
    const closed=max(p.blink,p.pat);
    const dx=p.lookX*9,dy=p.lookY*4;
    for(const eye of eyes){
      const {x,y,area}=eye;
      c.save();c.clip(area);
      if(Math.abs(dx)+Math.abs(dy)>.7){
        c.save();c.beginPath();c.ellipse(x,y,47,44,0,0,Math.PI*2);c.clip();
        c.fillStyle='#fff5ee';c.fillRect(x-50,y-50,100,100);
        c.drawImage(parts,x-45,y-45,90,90,x-45+dx,y-45+dy,90,90);
        c.restore();
      }
      if(closed>.04){
        const tone=c.createLinearGradient(0,y-63,0,y+51);
        tone.addColorStop(0,'#ffc09f');tone.addColorStop(.48,'#ffdbba');tone.addColorStop(1,'#ffbd9e');
        const top=y-55+closed*72;
        const line=new Path2D();
        line.moveTo(x-97,y-90);line.lineTo(x+97,y-90);line.lineTo(x+93,top+12);
        line.quadraticCurveTo(x,top-46*closed,x-94,top+12);line.closePath();
        stroke(c,line,tone,'#552723',6);
        if(closed>.72)c.fillRect(x-98,y-72,196,139);
      }
      c.restore();
      if(closed>.72){
        const side=x<450?-1:1;
        joint(c,x,y,0,1,()=>{
          c.scale(side,1);
          const d=new Path2D(p.pat>.5?'M-40 16Q-1 -25 51 9L61 4Q48 20 32 10Q-5 -7 -40 16Z':
            'M-40 5Q4 29 51 4L61 0Q57 8 49 13Q-3 40 -40 5Z');
          stroke(c,d,'#52251e','#49201e',2);
        });
      }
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
      if(p.scarf)joint(c,0,-60,.025*sin(2.3*t),.434,()=>{
        c.drawImage(extras,792,167,663,652,-370,-30,663,652);
      });
      const tilt=-.055-.16*p.show-.14*p.pat+.065*p.lookX+.019*sin(t*1.32);
      joint(c,6*p.lookX,11+p.lookY*4+6*p.pat+2*sin(2.2*t-.48),tilt,.65,()=>{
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
