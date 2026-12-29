// 所有家具均在 240×150 的本地像素网格里画，预览、实景和相册共用。
const houseArt=(()=>{
  const wood='#82505a',oak='#c98865',gold='#ffcd82',linen='#ffebbc',ink='#493952',
    aqua='#83cec0',rose='#ed8d83',blue='#759acc',leaf='#60a482';
  const colors=[rose,gold,aqua,blue,linen];
  const palettes={
    wall:[['#785a72','#624961'],['#526a83','#405570'],['#b47b69','#8d5c57'],['#537775','#395d60']],
    floor:[['#bc8867','#996456'],['#956353','#744753'],['#d9aa7a','#ba815d'],['#819396','#626f80']],
    rug:[['#b66570','#f3ac81'],['#4c7c89','#94cebf'],['#c78251','#ffda8b']],
    curtain:[['#a25468','#eb9081'],['#c49e90','#ffe9c9'],['#427472','#83c5a4'],['#ca7b50','#ffc878']]
  };
  const defaults={bedroom:[0,0,0,0],study:[3,1,3,1],studio:[2,2,1,2],balcony:[1,0,2,1],yard:[3,3,2,3],attic:[0,1,3,2]};
  // 固定在墙边的小景，不占地板，也不计入已购家具。
  function fixture(space) {
    const [id,name]=({bedroom:['nightlight','床头的晚安灯'],study:['papers','共读角'],studio:['brush','共创角'],
      balcony:['wind','观景台'],yard:['flowers','照料花盆'],attic:['box','旧相册']})[space];
    return {...houseKit.find(id),name,x:space==='yard'||space==='balcony'?52:148,y:63};
  }
  function style(space,d={}) {
    return Object.fromEntries(Object.keys(houseKit.themes).map((k,i)=>[k,d[k]??defaults[space][i]]));
  }
  function base(ctx,r,space,d,light,now,weather) {
    const [wall,shade]=palettes.wall[d.wall],[floor,line]=palettes.floor[d.floor];
    const outside=['yard','balcony'].includes(space);
    r('#28243b',0,0,240,150);
    r(shade,8,5,224,65);r(wall,17,9,206,52);
    for(let i=0;i<206;i+=8) {
      r('#ffecc610',17+i,9,2,51);
      for(let y=15;y<56;y+=13) r('#ffdfae30',19+i,y+(i%16?3:0),1,2);
    }
    r(wood,9,60,222,9);r(oak,9,60,222,2);r('#fdc684',9,63,222,1);
    r(floor,9,69,222,71);
    for(let y=71;y<139;y+=9){
      r(line,9,y,222,1);
      for(let x=20+(y%2)*19;x<231;x+=42) {
        r(line,x,y+1,1,Math.min(8,139-y));r('#ffd5a633',x-8,y+4,6,1);
      }
    }
    r('#724652',9,140,222,4);r('#daa074',9,140,222,1);
    // 窗沿两侧的斜墙和踢脚线
    for(let i=0;i<9;i++) {
      for(const x of [8+i,231-i]) {
        r('#31223850',x,5+i,1,64-i);
        r('#54374d',x,69-i,1,2);
        r('#dc9469',x,67-i,1,2);
      }
    }
    if(outside) {
      const sky=ctx.createLinearGradient(0,6,0,59);
      sky.addColorStop(0,light.sky);sky.addColorStop(1,light.horizon);r(sky,9,6,222,53);
      for(let i=0;i<111;i++) {
        const y=Math.round(42+Math.sin(i*.12)*6+Math.sin(i*.31)*3);
        r(light.hills,9+i*2,y,2,60-y);r(light.trees,9+i*2,51+i%5,2,12-i%5);
      }
      const winter=weather==='snow',season=light.season ?? Math.floor(((now.getMonth()+1)%12)/3);
      for(const x of [21,195,216]) {
        r(wood,x,29,4,39);
        for(let i=0;i<4;i++) {
          const y=20+i*7;
          r(['#729694','#dd9291','#568875','#c2714f'][season],x-7-i*2,y,18+i*4,9);
          r(winter?'#f1ecff':['#a6c6b3','#ffc1ac','#99bb65','#f6aa54'][season],x-7-i*2,y,15+i*3,3);
        }
      }
      for(let x=13;x<231;x+=14){r(wood,x,48,4,21);r(oak,x,48,2,19);}
      r('#86565a',9,48,222,5);r(winter?'#f4efff':gold,9,48,222,2);
      if(space==='yard') for(let x=12;x<228;x+=6) {
        r(['#91a9af','#7e9e6a','#47815b','#aa734e'][season],x,65,6,5+(x%5));
        r(winter?'#f6f5ff':['#c1d6df',x%4?linen:rose,'#b6cd67',gold][season],x,64,2,2);
      }
      if(light.night) for(let i=0;i<30;i++) r(linen,18+i*7,10+(i*37)%23,1,1);
    } else {
      for(let x=19;x<222;x+=12) {
        const y=9+Math.round(3*Math.sin(x/24));
        r(wood,x,y,12,1);r(gold,x+2,y+1,2,3);r(linen,x+2,y+2,1,1);
      }
      if(space==='attic') for(let i=0;i<48;i++) {
        r(wood,10+i,50-i,4,5);r(wood,226-i,50-i,4,5);
      }
      if(space==='study'||space==='studio') {
        r(wood,175,49,42,4);
        for(let i=0;i<9;i++) {
          const h=space==='study'?7+i*7%10:5;
          r(colors[i%5],177+i*4,49-h,3,h);
        }
      }
    }
    if(d.rug!==3) {
      const [dark,edge]=palettes.rug[d.rug];
      for(let i=0;i<34;i++) {
        const dx=Math.round(i/4);
        r(edge,79-dx,94+i,82+dx*2,1);
        if(i>2 && i<31)r(dark,83-dx,94+i,74+dx*2,1);
      }
      for(let j=0;j<15;j++) {r(linen,80+j*5,92,2,2);r(linen,73+j*6,128,2,2);}
      for(const x of [91,120,149]) for(let i=-7;i<=7;i++) {
        const w=7-Math.abs(i);r(edge,x-w,110+i,2*w+1,1);
        if(w>2) r(dark,x-w+2,110+i,2*w-3,1);
      }
    }
  }
  function sprite(ctx,p,now=new Date(),art) {
    const {x,y,id,flip,w}=p;
    ctx.save();ctx.translate(x,y);if(flip)ctx.scale(-1,1);
    const r=(c,i,j,a,b)=>{ctx.fillStyle=c;ctx.fillRect(i,j,a,b);};
    const oval=(c,i,j,a,b)=>{for(let n=-b;n<=b;n++){
      const half=Math.round(a*Math.sqrt(1-(n/b)**2));r(c,i-half,j+n,half*2+1,1);
    }};
    const leg=(a,h)=>{for(const i of [-a,a-3]) {r(wood,i,-h,3,h);r(oak,i,-h,1,h-1);}};
    const desk=(a,h)=>{leg(a-3,h);r(wood,-a,-h,a*2,5);r(gold,-a,-h,a*2,2);};
    const star=(i,j)=>{r(gold,i-3,j,7,1);r(gold,i,j-3,1,7);r(linen,i-1,j-1,3,3);};
    const pot=(i,j)=>{r('#ae6254',i-5,j-7,10,7);r('#f7a16a',i-6,j-8,12,2);r(gold,i-4,j-5,2,4);};
    const treeAge=Math.max(0,Math.floor((+now-Date.parse(p.acquired))/86400000))||0;
    const mirror=flip?-1:1;
    r('#3a223b48',-Math.floor(w/2),-1,w,4);
    switch(id) {
      case 'bed':
        leg(20,12);r(wood,-20,-23,4,20);r(oak,-20,-23,4,3);r(wood,-18,-10,38,7);
        r(linen,-17,-15,35,7);r('#fff6dc',-16,-18,11,5);r(blue,-5,-16,24,10);
        r(aqua,-3,-14,19,2);r('#557495',14,-13,4,7);star(4,-11);break;
      case 'pillow':case 'blanket':
        r('#b4596b',-9,-11,18,11);r(rose,-8,-13,16,10);r('#ffb388',-6,-13,12,2);
        if(id==='pillow')star(0,-7);else for(let i=-8;i<10;i+=4)r(gold,i,-10,2,11);break;
      case 'nightlight':r(wood,-6,-3,12,3);r(linen,-3,-14,6,11);oval(rose,0,-14,8,6);r(gold,-9,-13,18,3);r(linen,-4,-17,3,3);r(linen,3,-16,2,2);break;
      case 'rocker':leg(8,12);r(oak,-12,-2,24,2);r(oak,-13,-4,2,3);r(oak,11,-4,2,3);r(wood,-10,-25,4,17);r(aqua,-7,-23,4,13);r(aqua,-7,-13,17,5);r(gold,-10,-9,21,2);break;
      case 'cup':case 'tea':{
        const j=id==='tea'?-11:0;if(j)desk(15,11);
        r(gold,3,j-8,5,6);r(wood,4,j-7,3,4);r(aqua,-5,j-9,10,9);r(linen,-5,j-9,10,2);r(wood,-3,j-9,6,1);r('#ffffff88',-1,j-13,1,3);break;
      }
      case 'bench':case 'desk':desk(16,16);r(wood,-13,-13,12,9);r(oak,-12,-12,10,6);r(gold,-8,-10,2,2);
        r(linen,-6,-19,10,3);r(blue,7,-23,6,7);r(rose,8,-26,2,6);r(gold,11,-25,1,4);break;
      case 'globe':r(wood,-7,-3,14,3);r(gold,-1,-11,2,9);oval(gold,0,-15,10,10);oval(blue,0,-15,8,8);
        r(leaf,-6,-20,8,5);r(aqua,-3,-16,4,7);r(leaf,3,-15,4,4);r(linen,-4,-21,3,1);break;
      case 'scope':case 'easel':case 'atlas':case 'frame': {
        for(let i=0;i<19;i++){r(wood,-11+Math.floor(i/2),-i,3,1);r(oak,9-Math.floor(i/2),-i,3,1);}
        r(wood,-1,-20,2,19);
        if(id==='scope'){
          for(let i=0;i<22;i++){const j=-17-Math.floor(i*.5);r(i<4?ink:i>17?gold:blue,i-11,j,1,7);r(linen,i-11,j,1,1);}
          r(ink,10,-29,4,10);r(aqua,12,-28,2,8);r(gold,-3,-16,6,3);break;
        }
        const a=id==='frame'?15:11;
        r(oak,-a,-28,2*a,21);r(id==='atlas'?ink:linen,-a+2,-26,2*a-4,17);
        if(id==='atlas'){star(-4,-22);star(4,-16);r(blue,0,-20,2,2);}
        else if(art){ctx.save();ctx.scale(mirror,1);ctx.drawImage(art,-8,-26,16,16);ctx.restore();}
        else {r(aqua,-8,-16,16,6);r(blue,-5,-19,6,7);r(rose,3,-23,4,4);}
        r(gold,-a-1,-9,2*a+2,2);break;
      }
      case 'papers':for(let i=0;i<3;i++){r(colors[i],-10+i,-5-i*5,19,5);r(linen,-8+i,-4-i*5,17,3);}break;
      case 'palette':case 'paints':oval(oak,0,-6,11,6);colors.forEach((c,i)=>r(c,-9+i*4,-9+i%2*3,3,3));break;
      case 'brush':colors.forEach((c,i)=>r(c,-6+i*3,-21+i%3,2,14));r(blue,-6,-11,12,11);r(aqua,-7,-11,14,3);break;
      case 'clay':oval(wood,0,-3,11,3);oval(rose,0,-11,7,6);pot(0,-12);break;
      case 'blocks':case 'puzzle':case 'chess':
        if(id==='chess'){desk(14,14);r(oak,-13,-17,26,4);for(let i=0;i<6;i++)r(i%2?linen:ink,i*4-11,-18+i%3,3,3);}
        else for(let i=0;i<6;i++){const j=id==='blocks'?[0,0,0,1,1,2][i]:Math.floor(i/3);const a=-11+(i%3)*7+(id==='puzzle'?0:j===2?-7:j*3);
          r(colors[i%5],a,-6-j*6,7,6);r('#fff6b4a0',a,-6-j*6,6,1);}break;
      case 'bear':oval(oak,0,-7,8,7);for(const i of [-6,6])oval(oak,i,-20,4,4);
        oval('#df9d64',0,-15,9,7);oval(linen,0,-13,4,3);r(ink,-1,-14,3,2);for(const i of [-5,5])r(ink,i,-17,2,2);r(rose,-5,-9,10,2);break;
      case 'train':r(rose,-16,-10,32,7);r(blue,0,-16,11,9);r(linen,2,-14,6,4);r(gold,12,-14,3,5);
        for(const i of [-12,-5,4,12])oval(ink,i,-3,3,3);break;
      case 'drum':r(rose,-9,-12,18,11);r(gold,-9,-3,18,2);oval(linen,0,-12,9,3);r(oak,-9,-15,12,1);break;
      case 'flowers':case 'tree':{
        const a=id==='tree'?Math.min(12,4+Math.floor(treeAge/2)):4;
        r(wood,-1,-11-a,3,10+a);oval(leaf,0,-11-a,a+3,a);oval('#9bc671',-3,-13-a,a,a-1);
        if(id==='flowers'||a>=9)for(let i=0;i<5;i++)r(colors[i],-6+i*3,-12-a-i%2*4,3,3);
        pot(0,0);break;
      }
      case 'tank':case 'fountain':r(ink,-14,-21,28,21);r(blue,-12,-18,24,15);r(aqua,-12,-18,24,3);r(leaf,-10,-12,3,9);
        if(id==='tank'){r(gold,-2,-11,7,4);r(rose,-5,-12,3,6);r(linen,6,-14,2,2);}
        else {r(linen,-1,-23,2,18);r(aqua,-7,-20,14,2);}r(oak,-15,-3,30,3);break;
      case 'feeder':case 'mail':case 'wind':{
        r(wood,-2,-21,4,21);r(oak,-7,-3,14,3);
        if(id==='wind'){for(let i=0;i<4;i++){ctx.translate(0,-18);ctx.rotate(Math.PI/2);ctx.translate(0,18);r(colors[i],0,-29,5,10);}star(0,-18);}
        else {r(oak,-9,-21,18,9);r(ink,-4,-19,8,4);r(gold,-11,-12,22,2);
          for(let i=0;i<7;i++)r(rose,-11+i,-21-i,22-2*i,1);
          if(id==='mail')r(linen,-5,-18,10,5);else if(!roomTime(now).night){r(blue,4,-18,7,5);r(blue,8,-21,5,4);r(gold,12,-19,3,1);}}
        break;
      }
      case 'lights':leg(16,23);for(let i=-14;i<=14;i++){const j=-16-Math.round(i*i/30);r(wood,i,j,1,1);if(i%6===0)star(i,j+3);}break;
      case 'box':case 'gift':case 'trunk':{
        const a=Math.floor(w/2);
        r(id==='gift'?rose:wood,-a,-14,2*a,14);r(id==='gift'?gold:oak,-a,-16,2*a,5);
        r(gold,-2,-14,4,id==='gift'?14:6);if(id==='gift'){r(rose,-6,-20,12,4);r(gold,-1,-21,2,6);}
        if(id==='trunk')colors.forEach((c,i)=>r(c,-12+i*5,-21,4,5));break;
      }
    }
    ctx.restore();
  }
  return {base,sprite,style,palettes,fixture};
})();
