// 每次打开、整分或重新显示房间时，直接按电脑的本地时间画一帧。
// 天色是插画配色，不推算真实日出，也不需要位置或天气权限。
function roomLight(now) {
  const {hour,night,label} = roomTime(now);
  // 时刻、天顶、地平线、远山、近树、室内暗度。
  const colors = [
    [0,  0x252548, 0x655581, 0x494268, 0x343457, .38],
    [5,  0x393860, 0xb7778d, 0x725578, 0x494467, .31],
    [6,  0x9588bf, 0xffc690, 0xb38088, 0x69617f, .17],
    [8,  0x78b5d4, 0xffebbb, 0x88adb1, 0x648880, .02],
    [12, 0x5098ce, 0xbaebed, 0x74a6b1, 0x48877b, 0],
    [16, 0x739fc8, 0xffd8a3, 0x938ea3, 0x656e79, .03],
    [17.5,0xb66c95,0xffb469, 0x935876, 0x664767, .10],
    [18.5,0x544478,0xf4847b, 0x864e77, 0x4c3b66, .22],
    [20, 0x282753, 0x8a6598, 0x574770, 0x393359, .33],
    [24, 0x252548, 0x655581, 0x494268, 0x343457, .38]
  ];
  const end = colors.findIndex(key => key[0] > hour);
  const a = colors[end - 1], b = colors[end];
  const t = (hour - a[0]) / (b[0] - a[0]);
  function mix(index) {
    const rgb = [16, 8, 0].map(shift => {
      const start = (a[index] >> shift) & 255;
      return Math.round(start + (((b[index] >> shift) & 255) - start) * t);
    });
    return 'rgb(' + rgb.join(',') + ')';
  }
  // 窗景也随季节换叶色，夜晚仍跟着本地时钟自然变暗。
  const season=Math.floor(((now.getMonth()+1)%12)/3);
  const leaves=['#a4bbc8','#dc9fa5','#4c9a78','#c77a46'];
  return {
    hour, season, sky:mix(1), horizon:mix(2), hills:mix(3), trees:night?mix(4):leaves[season],
    shade:a[5] + (b[5] - a[5]) * t, night,
    label,
    time:[now.getHours(),now.getMinutes()].map(n => String(n).padStart(2,'0')).join(':')
  };
}

// 四角留出像素台阶，时针随分钟偏移。
function drawWallClock(rect, now) {
  const x = 151, y = 29;
  function face(color, radius) {
    for (let dy = -radius; dy <= radius; dy++) {
      const w = Math.round(Math.sqrt(radius * radius - dy * dy));
      rect(color,x-w,y+dy,2*w+1,1);
    }
  }
  face('#4a344a',12);
  face('#bc8266',11);
  face('#f4d5a2',9);
  function hand(color, turn, length, start = 0) {
    const angle = turn * Math.PI * 2;
    for (let i = start; i <= length; i++) {
      rect(color,x+Math.round(Math.sin(angle)*i),y-Math.round(Math.cos(angle)*i),1,1);
    }
  }
  for (let mark=0; mark<12; mark++) hand('#a56c55',mark/12,8,mark%3 ? 8 : 7);
  hand('#493345',(now.getHours()+now.getMinutes()/60)/12,5);
  hand('#714558',now.getMinutes()/60,7);
  rect('#bd684f',x,y,1,1);
}

function drawRoomWindow(ctx, rect, light,weather,minute,curtain=['#944f66','#e49581']) {
  rect('#4a344a',62,11,68,45);
  rect('#ebb486',65,13,62,40);
  const sky = ctx.createLinearGradient(0,16,0,44);
  sky.addColorStop(0,light.sky);
  sky.addColorStop(1,light.horizon);
  rect(sky,68,16,56,34);
  if (light.night) {
    for (const [x,y] of [[72,25],[77,19],[90,29],[87,22],[104,21],[113,31],[117,18],[120,25]]) {
      rect('#fff4c5',x,y,1,1);
    }
    rect('#ffeabc',78,28,5,1);
    rect('#ffeabc',80,26,1,5);
    const crescent = [[2,2],[1,2],[0,3],[0,3],[0,4],[0,5],[1,8],[2,6],[3,4]];
    crescent.forEach(([dx,w],i) => rect('#ffecb9',106+dx,20+i,w,1));
  } else {
    const progress = (light.hour - 5) / 14;
    const x = Math.round(74 + 43 * progress);
    const y = Math.round(36 - Math.sin(Math.PI * progress) * 14);
    rect('#fff1b8',x-2,y-4,5,9);
    rect('#fff1b8',x-4,y-2,9,5);
    rect('#fff1b8',x-3,y-3,7,7);
    for (const [cx,cy] of [[70,26],[101,30],[110,22]]) {
      rect('#fff1d594',cx,cy,11,2);
      rect('#fff1d594',cx+3,cy-2,5,2);
    }
  }
  for (let i=0; i<28; i++) {
    const ridge = Math.round(36 + 3*Math.sin(i*.5) + 2*Math.sin(i*.9));
    rect(light.hills,68+i*2,ridge,2,50-ridge);
    const leaf = 41 + (i*7 % 5);
    rect(light.trees,68+i*2,leaf,2,50-leaf);
  }
  if(!light.night) for(let i=0;i<14;i++) {
    const x=69+i*4,y=41+(i*7%5);
    rect(['#ecf4fd','#ffe0df','#b3db81','#ffcb74'][light.season],x,y,3,light.season===0?2:1);
  }
  // 山坡上的小屋入夜后亮灯。
  for (const [x,y] of [[73,39],[83,41],[109,38],[117,41]]) {
    rect(light.trees,x,y,5,7);
    rect(light.trees,x+1,y-1,3,1);
    rect(light.night ? '#ffd388' : light.horizon,x+1,y+2,1,2);
  }
  if(weather==='snow' || weather==='rain') {
    const snow=weather==='snow';
    rect('rgba(83,99,146,.23)',68,16,56,34);
    for(let i=0;i<26;i++) {
      const x=70+(i*17+minute*3)%51,y=17+(i*i*7+i*5+minute*7)%29;
      rect(snow?'#fffde9':'#a6d5ed',x,y,1,snow?1:3);
      if(i%3===0) rect(snow?'#e8ebfa':'#92bddf',x-1,y+(snow?0:2),1,1);
    }
    if(snow) rect('#f7efef',68,48,56,2);
  }
  rect('#e7b68b',94,16,3,34);
  rect('#f1c697',68,33,56,2);
  rect('#bb795f',62,52,68,4);
  rect('#ffd5a1',60,51,72,2);
  for (const x of [60,123]) {
    rect(curtain[0],x,12,9,39);
    rect(curtain[1],x+1,13,6,37);
    rect('#fff0ca66',x+3,14,2,35);
    rect('#f7bd7c',x,36,9,3);
  }

  // 在窗台等天亮的小鸟，白天望向屋里，夜里把头埋进翅膀。
  const x = 79;
  rect('#57425a',x,50,1,1);
  rect('#57425a',x+4,50,1,1);
  rect('#353858',x-6,44,6,3);
  rect('#485682',x-3,45,10,4);
  rect('#f5ca92',x,46,7,4);
  rect('#9accdc',x-3,44,6,3);
  rect('#557aa9',x+2,light.night ? 43 : 40,6,6);
  rect('#acd7e6',x+3,light.night ? 42 : 39,4,1);
  rect('#ffedce',x+4,46,3,3);
  if (light.night) rect('#2c2943',x+4,45,3,1);
  else {
    rect('#29243d',x+5,42,2,2);
    rect('#fff5de',x+6,42,1,1);
    rect('#ffab5d',x+8,44,3,1);
  }
}

function drawRoomLight(ctx, rect, light) {
  rect('rgba(30,24,70,' + light.shade + ')',9,7,222,136);
  if (!light.night) {
    // 两扇窗的投影一起斜过地板，保留窗棂的缝。
    const slope = (12 - light.hour) / 6;
    const alpha = .17 * Math.min(1,light.hour-5,19-light.hour);
    const tint = 'rgba(255,218,135,' + alpha + ')';
    for (let i=0; i<42; i++) {
      if (i===19 || i===20) continue;
      const left = Math.round(67 + slope*(i+13));
      rect(tint,left,69+i,26,1);
      rect(tint,left+29,69+i,26,1);
    }
  }
}

function drawLampGlow(ctx, rect, light, x, y) {
  if (light.shade > .05) {
    const glow = ctx.createRadialGradient(x,y-24,2,x,y-24,39);
    glow.addColorStop(0,'rgba(255,205,115,' + Math.min(.72,light.shade*2) + ')');
    glow.addColorStop(1,'rgba(255,166,82,0)');
    rect(glow,9,7,222,136);
    rect('#fff1b2',x-5,y-28,10,5);
  }
}
