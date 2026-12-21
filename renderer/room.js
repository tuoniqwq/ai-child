// 房间场景使用固定像素坐标。中间留给小人走动，家具沿墙和门摆放。
const furniturePositions = [[105,75],[43,91],[199,88],[34,131],[204,129],[155,77]];

function drawRoom(items, now = new Date()) {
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
  drawRoomWindow(ctx, rect, light);
  drawWallClock(rect, now);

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
      part('#e9c892',2,-25,5,8); part('#8295ac',-6,-11,5,7); part('#d58a85',1,-9,6,5);
    }
  }
}
