const furniturePositions=houseKit.spots;

// 一次画好八帧，由 CSS 切帧。窗口隐藏或减少动态效果时不挂绘制定时器。
function drawRoomAction(canvas,pose) {
  if(!['book','sketch','water','sleep','bird','leaf','light','rest'].includes(pose)) return false;
  if(canvas.dataset.pose===pose) return true;
  canvas.dataset.pose=pose;
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,256,32);
  for(let i=0;i<8;i++) {
    const rect=(color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(i*32+x,y,w,h);};
    const bob=[0,0,1,1,2,2,1,1][i];
    if(pose==='book') {
      rect('#774558',5,23,22,8);
      rect('#db8676',6,22,20,8);
      for(const x of [7,17]) {
        rect('#fff0cb',x,21,8,8);
        for(const y of [23,25]) rect('#cb927a',x+1,y,5,1);
      }
      const edge=23-i*2;
      rect('#ffe1af',Math.min(edge,16),20,Math.abs(edge-16)+1,8);
      rect('#be8e77',edge,20,1,8);
    } else if(pose==='sketch') {
      rect('#643f51',7,21,18,10);
      rect('#ffeabd',8,20,16,10);
      const x=11+i;
      for(let p=11;p<=x;p++) rect('#857a9e',p,26-Math.round(2*Math.sin((p-11)/2)),1,1);
      for(let p=1;p<9;p++) rect(p>6?'#eb826b':'#ffb03e',x+p,26-bob-p,2,2);
    } else if(pose==='water') {
      rect('#518fa8',5,21,11,9);rect('#87c5c6',5,20,11,7);
      rect('#518fa8',15,21,4,3);rect('#87c5c6',18,19,4,3);
      rect('#b76c54',23,28,7,4);rect('#8bc183',24,25,5,3);
      rect('#abeafa',22+i%4,21+i%4,1,2);
    } else if(pose==='sleep' || pose==='rest') {
      for(const [x,y] of [[19,9],[25,4]]) {
        rect('#fff1c5',x,y-bob,5,1);rect('#fff1c5',x,y+4-bob,5,1);
        for(let p=1;p<=3;p++) rect('#fff1c5',x+4-p,y+p-bob,1,1);
      }
    } else {
      const c=pose==='leaf'?'#b6dd89':pose==='bird'?'#a8d7f7':'#ffe9a1';
      rect(c,24,5-bob,1,5);rect(c,22,7-bob,5,1);
      rect(c,28,11+bob,2,2);
    }
  }
  return true;
}

function drawRoom(items, now = new Date(), weather='clear', art, view={}) {
  const {space='bedroom',canvas:scene=document.getElementById('room-scene')}=view;
  const decor=houseArt.style(space,view.decor?.[space]);
  const outside=space==='yard'||space==='balcony';
  items=items.map(p=>({...houseKit.find(p.id),...p,...(p.x==null?{x:furniturePositions[p.slot][0],y:furniturePositions[p.slot][1]}:{})}));
  const ctx = scene.getContext('2d');
  const light = roomLight(now);
  scene.title = light.label + ' · 本地时间 ' + light.time;
  scene.setAttribute('aria-label', '小人的房间和家具，' + scene.title);
  const rect = (color,x,y,w,h) => {
    ctx.fillStyle = color;
    ctx.fillRect(x,y,w,h);
  };
  weather=roomWeather(now,weather);
  houseArt.base(ctx,rect,space,decor,light,now,weather);
  function drawPlant(){
    ctx.save();
    if(!outside)ctx.translate(0,-14);
    const stage=view.plantStage,y=58-stage*3;
    rect('#824850',90,60,13,8);rect('#ed996b',88,58,17,3);
    if(stage>0){
      rect('#447452',96,y-4,2,62-y);
      if(view.botany?.wilted || view.botany?.faded){
        rect('#9b9954',92,y,4,6);rect('#ac9f52',98,y-1,4,6);
      }else{
        rect('#9ccd72',91,y,6,3);rect('#6ca267',98,y-2,5,3);
      }
      if(stage>=3)rect(view.botany?.faded?'#a87954':stage===4?view.flowerColor||'#ff9c9e':'#ffca73',94,y-7,6,6);
      if(stage===4)rect('#ffe5a6',96,y-5,2,2);
    }
    ctx.restore();
  }
  if(!outside){
  rect('#513e55',170,24,24,21);
  rect('#c89975',172,26,20,17);
  rect('#efe0a6',174,28,16,13);
  rect('#75897c',176,34,12,5);
  rect('#d5a276',181,31,4,4);

  rect('#855b61',18,31,27,36);
  rect('#936a6b',21,34,21,32);
  rect('#835964',23,36,17,13);
  rect('#a77a71',24,37,15,11);
  rect('#835964',23,55,17,9);
  rect('#a77a71',24,56,15,7);
  rect('#f1bc86',25,51,3,3);
  rect('#f6c48d',15,67,33,3);

  }
  drawRoomLight(ctx,rect,light);
  if(!outside) drawRoomWindow(ctx,rect,light,weather,now.getMinutes(),houseArt.palettes.curtain[decor.curtain]);
  const flowers=view.garden?.flowers;
  function vase(x,y,color){
    rect('#64495a',x-5,y,11,2);rect('#80bdbc',x-3,y-5,7,5);
    rect('#b1e6cf',x-2,y-5,2,4);rect('#56805b',x,y-11,1,6);rect('#93be75',x-3,y-8,3,2);
    rect(color,x-4,y-13,9,4);rect(color,x-2,y-15,5,8);rect('#efac58',x-1,y-12,3,3);
  }
  const livePlant=Number.isInteger(view.plantStage) && (view.botany?view.botany.site===space:outside);
  if(!outside && flowers?.window)vase(livePlant?106:96,53,flowers.window);
  if(livePlant)drawPlant();
  const place=space==='study'?'desk':space==='bedroom'?'bed':null;
  if(place && flowers?.[place] && !items.some(p=>p.id===place))vase(135,63,flowers[place]);
  const bird=view.garden?.visitor;
  if(bird){
    rect('#422e42',111,52,2,3);rect('#422e42',117,52,2,3);
    rect('#40334d',108,45,13,8);rect(bird.color,109,44,11,8);
    rect(bird.color,106,41,8,8);rect('#e3a45b',103,45,4,2);
    rect('#231d34',107,43,2,2);rect('#fff4e0',109,48,5,4);
    rect('#5a475b',114,47,7,4);rect(bird.color,119,46,6,3);
    rect(bird.mark,bird.bird===0?123:bird.bird===1?109:116,48,4,3);
  }
  if(art) {
    ctx.imageSmoothingEnabled=false;
    rect('#523848',170,15,34,34);
    rect('#e1a66c',172,17,30,30);
    rect('#fff1ce',174,19,26,26);
    const ratio=24/Math.max(art.naturalWidth,art.naturalHeight);
    const w=Math.max(1,Math.round(art.naturalWidth*ratio)),h=Math.max(1,Math.round(art.naturalHeight*ratio));
    ctx.drawImage(art,187-Math.ceil(w/2),32-Math.ceil(h/2),w,h);
  }
  if(!outside) drawWallClock(rect, now);
  const fixture=houseArt.fixture(space);
  rect('#e7a874',fixture.x-14,63,28,2);
  houseArt.sprite(ctx,fixture,now);

  // 没添置落地书架时，笔记本放在门上的小搁板，不占家具格。
  const shelf=!view.book && items.find(item=>item.id==='shelf');
  const visible=space===(view.book||view.shelfSpace||'bedroom');
  const [bx,by]=shelf ? [shelf.x,shelf.y] : [41,26];
  if(visible && !shelf) {
    rect('#523949',26,26,28,3);
    rect('#d3996d',25,24,30,2);
    rect('#f7c878',28,17,3,7);
    rect('#c98072',32,15,4,9);
    rect('#93ae89',47,18,4,6);
  }
  for(const p of [...items].sort((a,b)=>a.y-b.y)) {
    const {id,x,y,flip}=p;
    const uses=view.uses?.[id]||0;
    if(p.use==='paint' && uses>0) {
      for(let i=0;i<Math.min(uses,4);i++)rect(['#f1be75','#7abaaa','#c16e71','#829bd2'][i],x-9+5*i,y+3+i%2,3,2);
    }
    if(p.use==='sit' && uses>=3) {
      rect('#98605c',x-10,y+2,20,3);rect('#f5b182',x-8,y+2,16,1);
    }
    if(!light.night) for(let i=0;i<7;i++) {
      rect('#50334a29',x-Math.floor(p.w/2)+Math.round((light.hour-12)*i/6),y+i,p.w,1);
    }
    if(!p.legacy) {
      if(['nightlight','lights'].includes(id))drawLampGlow(ctx,rect,light,x,y);
      houseArt.sprite(ctx,p,now,id==='easel'?view.canvasArt:art);
      if((id==='bed'||id==='desk') && flowers?.[id])vase(x+(flip?1:-1)*(id==='bed'?17:10),y-(id==='bed'?23:16),flowers[id]);
      continue;
    }
    const part = (color,dx,dy,w,h) => rect(color,x+(flip?-dx-w:dx),y+dy,w,h);
    part('#563a5055',-Math.floor(p.w/2),0,p.w,3);
    if (id === 'plant') {
      part('#a66762',-5,-7,10,8); part('#d78a71',-6,-8,12,3);
      part('#638a76',-1,-23,2,16); part('#82a77b',-7,-19,7,4); part('#95b584',1,-22,7,4);
    } else if (id === 'stool') {
      part('#6c494e',-8,-10,3,11); part('#6c494e',5,-10,3,11);
      part('#aa726a',-10,-13,20,6); part('#e6a182',-10,-15,20,3);
    } else if (id === 'table') {
      part('#6e4c55',-11,-11,3,12); part('#6e4c55',8,-11,3,12);
      part('#a46e62',-13,-14,26,5); part('#e5ac80',-14,-17,28,4);
      part('#efd9a4',-3,-21,7,4); part('#cf897e',-1,-23,4,2);
    } else if (id === 'lamp') {
      part('#59485e',-7,-2,15,3); part('#755e67',-1,-22,2,20);
      part('#b97d74',-7,-30,14,10); part('#f4bb80',-5,-28,10,5); part('#e7a876',-9,-22,18,3);
      drawLampGlow(ctx, rect, light, x, y);
    } else if (id === 'sofa') {
      part('#583c52',-16,-4,4,6); part('#583c52',12,-4,4,6);
      part('#ab6f7c',-16,-18,32,9); part('#db9290',-14,-20,28,8);
      part('#c47a83',-20,-12,40,11); part('#ebac9a',-16,-11,32,6); part('#e9c293',-11,-16,8,7);
    } else if (id === 'shelf') {
      part('#805d60',-12,-28,24,29); part('#c58f76',-13,-30,26,3);
      part('#664d5d',-9,-25,18,9); part('#664d5d',-9,-13,18,10);
      part('#db9c87',-8,-24,4,7); part('#8bb39a',-3,-23,3,6);
      part('#8295ac',-6,-11,5,7); part('#d58a85',1,-9,6,5);
      if(view.bookPage)part('#ffd064',-6,-10,2,9);
    }
  }
  // 只画有记录的物品。共创草稿仅留在本窗口，不写入历史快照。
  if(space==='study' && view.bookPage) {
    rect('#654754',83,126,38,5);rect('#c48058',82,123,40,5);
    rect('#774b46',86,131,4,7);rect('#774b46',114,131,4,7);
    rect('#9a6150',88,111,28,14);rect('#ffedbd',89,110,12,13);rect('#f6dca2',102,110,13,13);
    for(let i=0;i<3;i++)rect('#cca07c',91,113+i*3,8-i,1);
    rect('#b74d58',106,109,3,9);rect('#f7b27c',106,116,1,1);
  }
  if(space==='studio' && (view.draft || view.pending)) {
    rect('#704546',152,91,3,42);rect('#704546',171,91,3,42);
    rect('#ae6749',146,92,34,31);rect('#fbe2b1',148,94,30,27);
    if(view.draft) {ctx.imageSmoothingEnabled=false;ctx.drawImage(view.draft,150,95,26,26);}
    else {rect('#d1a372',154,102,18,1);rect('#d1a372',154,106,12,1);}
    rect('#ffb467',144,122,38,3);rect('#be6b5a',157,90,12,6);
  }
  if(space==='bedroom' && view.blocks?.some(Boolean)) {
    rect('#4d384580',90,111,34,34);
    view.blocks.forEach((v,i)=>{
      if(!v) return;
      const x=91+i%8*4,y=111+Math.floor(i/8)*4;
      rect(['','#d66b61','#d29c43','#559480','#667cbe','#95599f'][v],x,y,4,4);
      rect('#ffefbc99',x,y,3,1);rect('#50304266',x+3,y+1,1,3);
    });
  }
  const button=document.getElementById('room-notebook');
  if(!view.canvas) button.hidden=!visible;
  if(!visible) {
    if(!view.canvas) document.getElementById('notebook-location').textContent=houseKit.rooms[view.book||view.shelfSpace||'bedroom']+'里的旧笔记本';
    return;
  }
  const x=bx+(shelf?(shelf.flip?-4:4):0), y=by-(shelf?22:7);
  rect('#243e42',x-4,y-5,9,10);
  rect('#3e8277',x-3,y-4,7,8);
  rect('#82b9a0',x-3,y-4,1,8);
  rect('#ffda85',x-1,y,4,1);
  rect('#ffda85',x,y-1,1,3);
  rect('#bd6054',x+2,y+3,1,4);
  if(view.canvas) return;
  const location=document.getElementById('notebook-location');
  const label=shelf?'书架上的旧笔记本':'门上方小搁板上的旧笔记本';
  if(location.textContent!==label) location.textContent=label;
  button.style.left=x/240*100+'%';
  button.style.top=y/150*100+'%';
}
