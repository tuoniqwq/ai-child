'use strict';
// 两个小屋共用一份九格图。首次打开时解码，切换房间不重复解码。
const pixelChild=(()=>{
  const sheet=new Image(),{sin}=Math;
  let pending,scarf=false;
  function load(){
    if(!pending){
      sheet.src='../assets/pixel-child.png';
      pending=sheet.decode().catch(error=>{pending=null;throw error;});
    }
    return pending;
  }
  function joint(c,x,y,angle,scale,draw) {
    c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);draw();c.restore();
  }
  function stroke(c,d,fill,edge,width=2) {
    if (fill){c.fillStyle=fill;c.fill(d);}
    if (edge){c.strokeStyle=edge;c.lineWidth=width;c.stroke(d);}
  }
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
    if(scarf){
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

  // 家具房间沿用原来的寻路。预绘八帧交给 CSS，静止时不需要计时器。
  function strip(canvas,pose,dir){
    const key=pose+':'+dir+':'+scarf;
    if(canvas.dataset.strip===key)return;
    const ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingEnabled=false;
    for(let i=0;i<8;i++){
      ctx.save();ctx.translate(i*112+56,125);
      pixel(ctx,{time:i*.16,step:i*1.7,blink:i===6?1:0,[pose]:1},dir);
      ctx.restore();
    }
    canvas.dataset.strip=key;canvas.dataset.pose=pose;
  }
  return {load,pixel,strip,get scarf(){return scarf;},toggleScarf(){scarf=!scarf;}};
})();
