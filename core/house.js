// 主进程与像素画布共用同一份目录、坐标和碰撞规则。旧六格只作快捷定位。
const houseKit=(()=>{
  const rooms={bedroom:'卧室',study:'书房',studio:'画室',balcony:'阳台',yard:'小院',attic:'阁楼'};
  const spots=[[105,75],[43,91],[199,88],[34,131],[204,129],[155,77]];
  const themes={wall:['暮紫','海盐','杏仁','松绿'],floor:['橡木','胡桃','浅枫','青砖'],
    curtain:['蔷薇','月白','青竹','蜜糖'],rug:['朝霞','湖水','向日葵','收起']};
  const groups=['起居','读写','画室','游戏','花园','收藏'];
  // 名称、价格、分组、交互、画面宽高、日常动作
  const catalog=[
    ['plant','绿植',12,4,'plant',16,23,'在看新叶'],
    ['stool','小凳',16,0,'sit',20,15,'坐在小凳上'],
    ['table','边桌',18,0,'paint',28,23,'在边桌上构思画'],
    ['lamp','落地灯',20,0,'night',18,30,'在灯下发呆'],
    ['sofa','软沙发',24,0,'sit',40,20,'窝在沙发里'],
    ['shelf','书架',28,1,'read',26,30,'在书架边翻书'],
    ['bed','单人床',32,0,'night',42,24,'坐在床沿'],
    ['pillow','星星抱枕',9,0,'sit',20,15,'抱着星星靠垫'],
    ['nightlight','蘑菇夜灯',14,0,'night',18,21,'在看夜灯'],
    ['rocker','摇椅',27,0,'sit',26,26,'在摇椅上休息'],
    ['blanket','针织毯',11,0,'sit',26,12,'裹着针织毯'],
    ['tea','茶几',21,0,'sit',32,18,'在茶几边歇脚'],
    ['cup','陶杯',7,0,'sit',15,13,'捧着陶杯'],
    ['desk','写字台',26,1,'read',34,25,'坐在写字台前'],
    ['globe','地球仪',23,1,'globe',21,26,'在转地球仪'],
    ['scope','望远镜',48,1,'sky',30,32,'在望远镜旁看天'],
    ['atlas','星图架',19,1,'sky',24,27,'在认星星'],
    ['papers','一摞书',10,1,'read',22,15,'在挑一本书'],
    ['easel','画架',30,2,'paint',26,33,'在画架前构思'],
    ['paints','颜料盒',13,2,'paint',24,12,'在挑颜色'],
    ['bench','手工台',29,2,'blocks',36,26,'在拼积木'],
    ['brush','画笔筒',8,2,'paint',16,22,'在理画笔'],
    ['clay','陶艺转盘',20,2,'clay',23,20,'在捏陶泥'],
    ['palette','调色盘',12,2,'paint',22,13,'在试配色'],
    ['blocks','彩色积木',14,3,'blocks',26,19,'在搭积木'],
    ['chess','五子棋桌',25,3,'chess',30,19,'在琢磨棋谱'],
    ['puzzle','拼图盒',16,3,'puzzle',23,15,'在拼图'],
    ['bear','布熊',17,3,'sit',22,24,'在陪布熊坐着'],
    ['train','木火车',22,3,'train',34,17,'在摆弄小火车'],
    ['drum','小鼓',12,3,'beat',20,16,'在打拍子'],
    ['flowers','野花篮',12,4,'plant',21,21,'在看野花'],
    ['tank','小鱼缸',28,4,'fish',30,24,'在看小鱼游泳'],
    ['feeder','喂鸟台',24,4,'bird',26,29,'在等小鸟来'],
    ['tree','小树苗',18,4,'tree',34,39,'在树下乘凉'],
    ['fountain','喷泉',34,4,'fish',28,24,'在看水花'],
    ['wind','小风车',15,4,'sky',24,29,'在看风车'],
    ['frame','画墙',27,5,'art',34,29,'在看画墙'],
    ['box','回忆箱',18,5,'album',25,17,'在整理回忆箱'],
    ['mail','小信箱',16,5,'mail',22,27,'在信箱旁停留'],
    ['gift','礼物盒',9,5,'gift',20,20,'在整理礼物'],
    ['lights','星星串灯',20,5,'night',34,24,'在看串灯'],
    ['trunk','玩具柜',23,5,'store',30,22,'在收拾玩具']
  ].map(([id,name,price,group,use,w,h,text],i)=>({id,name,price,group,use,w,h,text,legacy:i<6}));
  const find=id=>catalog.find(f=>f.id===id);
  const owned=room=>[...(room?.items||[]),...(room?.house?.extra||[])];
  const space=id=>Object.hasOwn(rooms,id) && typeof id==='string';
  const inBedroom=(room,id)=>(room.house?.places[id]?.space??'bedroom')==='bedroom';
  function available(room,item,space,x,y) {
    const p={...find(item.id),space,x,y},all=layout(room);
    return fits(p,all) || !!nearest(p,all,x,y);
  }
  function layout(room) {
    return owned(room).map(({id,slot,acquired})=>{
      const [x,y]=spots[slot]||spots[0];
      const p=room.house?.places[id];
      return {...find(id),slot,acquired,space:p?.space||'bedroom',x:p?.x??x,y:p?.y??y,flip:p?.flip===true,manual:p?.manual===true};
    });
  }
  function fits(item,list) {
    return item.x>=11+item.w/2 && item.x<=229-item.w/2 && item.y>=74 && item.y<=136 &&
      !list.some(p=>p.id!==item.id && p.space===item.space && Math.abs(item.x-p.x)<(item.w+p.w)/2+2 &&
        Math.abs(item.y-p.y)<14);
  }
  function nearest(item,list,x,y) {
    let best,score=Infinity;
    for(let j=75;j<=135;j+=5) for(let i=20;i<=220;i+=5) {
      const d=(x-i)**2+(y-j)**2;
      if(d<score && fits({...item,x:i,y:j},list)) {best={x:i,y:j};score=d;}
    }
    return best;
  }
  // 在脚下的通行网格做广度优先搜索。目标被围住时停在最近的可达点。
  function route(items,from,to) {
    const points=new Map();
    let start,min=Infinity;
    const dist=([x,y],[i,j])=>(x-i)**2+(y-j)**2;
    for(let y=80;y<=135;y+=5) for(let x=25;x<=215;x+=5) {
      if(items.some(p=>Math.abs(p.x-x)<p.w/2+6 && Math.abs(y-p.y)<10)) continue;
      const p=[x,y],d=dist(p,from);
      points.set(y*250+x,p);
      if(d<min) {start=p;min=d;}
    }
    if(!start) return [];
    const queue=[start],prev=new Map([[start,null]]);
    let end=start;
    for(let i=0;i<queue.length;i++) {
      const p=queue[i],key=p[1]*250+p[0];
      if(dist(p,to)<dist(end,to)) end=p;
      for(const delta of [-5,5,-1250,1250]) {
        const next=points.get(key+delta);
        if(next && !prev.has(next)) {queue.push(next);prev.set(next,p);}
      }
    }
    const path=[];
    for(let p=end;p;p=prev.get(p)) path.push(p);
    return path.reverse();
  }
  const location=p=>p.space==='store'?'收纳箱':rooms[p.space]+'·'+(p.y<=85 && p.x>=65 && p.x<=130?'窗边':
    (p.x<80?'左侧':p.x>160?'右侧':'中间')+(p.y>110?'前排':'后排'));
  function daily(date) {
    const n=Math.floor(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())/86400000);
    return groups.map((_,i)=>{const a=catalog.filter(f=>f.group===i);return a[Math.abs(n+i)%a.length];});
  }
  const labels={sit:'坐一会儿',night:'晚安灯',plant:'照顾花盆',read:'一起读',paint:'一起画',sky:'看天空',bird:'看小鸟',
    blocks:'搭积木',puzzle:'拼图',chess:'五子棋',art:'挑一幅画',album:'翻相册',mail:'拆信',gift:'送礼物',store:'打开收纳箱',
    tree:'看看小树',globe:'转转地球仪',fish:'看水波',train:'开小火车',beat:'打节拍',clay:'捏陶泥'};
  return {rooms,spots,themes,groups,catalog,labels,find,owned,space,inBedroom,available,layout,fits,nearest,route,location,daily};
})();
if(typeof module!=='undefined') module.exports=houseKit;
