// 房间场景使用固定像素坐标。中间留给小人走动，家具沿墙和门摆放。
const furniturePositions = [[105,75],[43,91],[199,88],[34,131],[204,129],[155,77]];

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

function drawRoom(items, now = new Date(), weather='clear', art) {
  const scene = document.getElementById('room-scene');
  const ctx = scene.getContext('2d');
  const light = roomLight(now);
  scene.title = light.label + ' · 本地时间 ' + light.time;
  scene.setAttribute('aria-label', '小人的房间和家具，' + scene.title);
  const rect = (color,x,y,w,h) => {
    ctx.fillStyle = color;
    ctx.fillRect(x,y,w,h);
  };
  rect('#30273e',0,0,240,150);
  rect('#695067',9,7,222,61);
  rect('#785a6c',16,12,208,45);
  rect('#5a435c',16,57,208,10);
  rect('#a57d63',9,65,222,4);
  rect('#b98c68',9,69,222,71);
  for (let y = 72; y < 139; y += 9) {
    rect('#a77960',9,y,222,1);
    for (let x = 22 + (y % 2) * 17; x < 231; x += 42) rect('#a77960',x,y+1,1,Math.min(8,139-y));
  }
  rect('#8c6157',9,140,222,3);

  rect('#513e55',170,24,24,21);
  rect('#c89975',172,26,20,17);
  rect('#efe0a6',174,28,16,13);
  rect('#75897c',176,34,12,5);
  rect('#d5a276',181,31,4,4);

  rect('#a56d64',77,94,88,32);
  rect('#f2be94',79,97,84,26);
  rect('#bd7c77',82,100,78,20);
  rect('#e5a08b',92,105,58,10);
  rect('#e0a784',82,107,78,4);
  for (const x of [89,120,151]) {
    rect('#f9c991',x-1,105,3,9);
    rect('#f9c991',x-4,108,9,3);
    rect('#ffdfad',x-1,108,3,3);
  }
  for (let i = 0; i < 14; i++) {
    rect('#f2cfaa',79+i*6,92,3,2);
    rect('#f2cfaa',79+i*6,126,3,2);
  }
  rect('#855b61',18,31,27,36);
  rect('#936a6b',21,34,21,32);
  rect('#835964',23,36,17,13);
  rect('#a77a71',24,37,15,11);
  rect('#835964',23,55,17,9);
  rect('#a77a71',24,56,15,7);
  rect('#f1bc86',25,51,3,3);
  rect('#f6c48d',15,67,33,3);

  drawRoomLight(ctx, rect, light);
  weather=roomWeather(now,weather);
  drawRoomWindow(ctx, rect, light,weather,now.getMinutes());
  if(art) {
    ctx.imageSmoothingEnabled=false;
    rect('#523848',170,15,34,34);
    rect('#e1a66c',172,17,30,30);
    rect('#fff1ce',174,19,26,26);
    const ratio=24/Math.max(art.naturalWidth,art.naturalHeight);
    const w=Math.max(1,Math.round(art.naturalWidth*ratio)),h=Math.max(1,Math.round(art.naturalHeight*ratio));
    ctx.drawImage(art,187-Math.ceil(w/2),32-Math.ceil(h/2),w,h);
  }
  drawWallClock(rect, now);

  // 没添置落地书架时，笔记本放在门上的小搁板，不占家具格。
  const shelf=items.find(item=>item.id==='shelf');
  const [bx,by]=shelf ? furniturePositions[shelf.slot] : [41,26];
  if(!shelf) {
    rect('#523949',26,26,28,3);
    rect('#d3996d',25,24,30,2);
    rect('#f7c878',28,17,3,7);
    rect('#c98072',32,15,4,9);
    rect('#93ae89',47,18,4,6);
  }

  for (const { id, slot } of [...items].sort((a,b) => furniturePositions[a.slot][1]-furniturePositions[b.slot][1])) {
    const [x,y] = furniturePositions[slot];
    const part = (color, dx,dy,w,h) => rect(color,x+dx,y+dy,w,h);
    part('#93655f',-14,0,28,3);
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
    }
  }
  const x=bx+(shelf?4:0), y=by-(shelf?22:7);
  rect('#243e42',x-4,y-5,9,10);
  rect('#3e8277',x-3,y-4,7,8);
  rect('#82b9a0',x-3,y-4,1,8);
  rect('#ffda85',x-1,y,4,1);
  rect('#ffda85',x,y-1,1,3);
  rect('#bd6054',x+2,y+3,1,4);
  const button=document.getElementById('room-notebook');
  const location=document.getElementById('notebook-location');
  const label=shelf?'书架上的旧笔记本':'门上方小搁板上的旧笔记本';
  if(location.textContent!==label) location.textContent=label;
  button.style.left=x/240*100+'%';
  button.style.top=y/150*100+'%';
}
