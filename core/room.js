const { localDateKey, validCalendarDay } = require('./util');
const { roomTime } = require('./room-time');
const notebook = require('./first-notebook');
const kit=require('./house');

const FURNITURE = Object.freeze(kit.catalog.filter(f=>f.legacy).map(({id,name,price})=>({id,name,price})));
const SLOTS = ['窗边','左墙','右墙','门左','门右','书角'];
// 固定布置对应 renderer/room.js 绘制的房间；家具从存档读取。
const FIXED_DECOR = '墙是偏紫的，地板是木色的，有扇带窗帘的窗户，中间铺着地毯。';
const ROOM_FUNCTIONS = '小屋的房间里，你能来回走。房间用虚拟零钱买家具、搬位置或互换位置，还能点「让它挑一件」或开启每日自选。每个本地日首次进房间添 8 零钱。';

function validRoom(room) {
  if (room == null) return true;
  if (!Number.isSafeInteger(room.coins) || room.coins < 0 || room.coins > 999 ||
      typeof room.autoBuy !== 'boolean' || !validCalendarDay(room.lastVisit) ||
      !(room.lastChoice === '' || validCalendarDay(room.lastChoice)) ||
      !Array.isArray(room.items) || room.items.length > SLOTS.length) return false;
  const ids = new Set(), slots = new Set();
  for (const item of room.items) {
    if (!item || !FURNITURE.some(f => f.id === item.id) || !Number.isInteger(item.slot) ||
        item.slot < 0 || item.slot >= SLOTS.length || ids.has(item.id) || slots.has(item.slot)) return false;
    ids.add(item.id);
    slots.add(item.slot);
  }
  return require('./house-state').valid(room.house);
}

function recoverRoom(source) {
  if(validRoom(source))return source;
  if(!source || typeof source!=='object' || Array.isArray(source))return null;
  const items=[],slots=new Set();
  for(const row of Array.isArray(source.items)?source.items:[]) {
    if(!kit.find(row?.id)?.legacy || items.some(p=>p.id===row.id))continue;
    const slot=Number.isInteger(row.slot) && SLOTS[row.slot] && !slots.has(row.slot) ?
      row.slot : SLOTS.findIndex((_,i)=>!slots.has(i));
    items.push({...row,slot});slots.add(slot);
  }
  const house=require('./house-state').recover(source.house,items);
  const walletOK=Number.isSafeInteger(source.coins) && source.coins>=0 && source.coins<=999;
  const dayOK=validCalendarDay(source.lastVisit);
  const choiceOK=source.lastChoice==='' || validCalendarDay(source.lastChoice);
  return {items,house,coins:walletOK?source.coins:0,lastVisit:dayOK?source.lastVisit:localDateKey(),
    lastChoice:choiceOK?source.lastChoice:'',autoBuy:walletOK && dayOK && choiceOK && source.autoBuy===true};
}

function pickFurniture(room) {
  return FURNITURE.filter(item => item.price <= room.coins && !room.items.some(owned => item.id === owned.id));
}

function buy(room, item) {
  if (!item || !pickFurniture(room).includes(item)) throw new Error('这件家具已拥有，或房间零钱不够');
  const slot = SLOTS.findIndex((_name, index) => !room.items.some(owned => owned.slot === index));
  if(room.house && !kit.available(room,item,'bedroom',...kit.spots[slot]))return '';
  room.items.push({ id:item.id, slot });
  require('./house-state').syncSlots(room,[item.id]);
  room.coins -= item.price;
  return item.name;
}

function visitRoom(previous, action, value, now = new Date(), random = Math.random, preference='') {
  const today = localDateKey(now);
  const room = previous ? { ...previous, items:previous.items.slice() } :
    { coins:35, lastVisit:today, lastChoice:'', autoBuy:false, items:[] };
  let message = '';
  if(action==='peek') return {room,catalog:FURNITURE,slots:SLOTS,message};
  if (room.lastVisit < today) {
    room.coins = Math.min(999, room.coins + 8);
    room.lastVisit = today;
  }
  if (action === 'buy') {
    const name=buy(room, FURNITURE.find(item => item.id === value));
    if(!name)throw Error('卧室已经放满了，请先收起一件家具。');
    message = '添了一件' + name + '。';
  } else if (action === 'move') {
    const index = room.items.findIndex(item => item.id === value?.id);
    const slot = value?.slot;
    if (index < 0 || !Number.isInteger(slot) || slot < 0 || slot >= SLOTS.length) throw new Error('这个位置放不了这件家具');
    const other = room.items.findIndex((item,i) => item.slot === slot && i !== index);
    if(!kit.inBedroom(room,value.id))throw Error('请先从收纳页把这件家具搬回卧室。');
    const swap=other>=0 && kit.inBedroom(room,room.items[other].id);
    if (other >= 0) room.items[other] = { ...room.items[other], slot:room.items[index].slot };
    room.items[index] = { ...room.items[index], slot };
    require('./house-state').syncSlots(room,[value.id,...(other>=0?[room.items[other].id]:[])]);
    message = swap ? '两件家具已经互换位置。' : '家具搬好啦。';
  } else if (action === 'auto') {
    room.autoBuy = value === true;
    message = room.autoBuy ? '每天可以自己挑一件，也可以把零钱攒起来。' : '已暂停自己添家具。';
  } else if (action !== 'visit' && action !== 'choose') {
    throw new Error('不认识这项房间操作');
  }
  const mayChoose = action === 'choose' || (action === 'visit' && room.autoBuy && room.lastChoice < today);
  const desired=FURNITURE.find(item=>item.id===preference);
  const wanted=desired && !room.items.some(item=>item.id===desired.id);
  if(action==='visit' && !mayChoose) {
    if(wanted) message='最近想添一件'+desired.name+'，需要 '+desired.price+' 个零钱。';
    else if(preference==='save') message='最近想把零钱攒起来。';
    if(message && !room.autoBuy) message+=' 自动购买已关闭。';
  }
  if (mayChoose) {
    const options = pickFurniture(room);
    if(preference && !wanted) {
      message='暂时没有想添的家具，先攒着零钱。';
    } else if(wanted && room.coins<desired.price) {
      message='在攒钱买'+desired.name+'，还差 '+(desired.price-room.coins)+' 个零钱。';
    } else if (options.length) {
      const chosen = desired || options[Math.floor(random() * options.length)];
      const name = buy(room, chosen);
      if (name && room.lastChoice < today) room.lastChoice = today;
      message = name ? '它给房间挑了一件' + name + '。' : '卧室放不下'+chosen.name+'，零钱先留着。';
    } else if (action === 'choose') {
      message = room.items.length === FURNITURE.length ? '家具都添齐了。' : '房间零钱还不够。';
    }
  }
  return { room, catalog:FURNITURE, slots:SLOTS, message };
}

function furnishedLayout(room) {
  if(room?.house) return kit.layout(room).map(p=>p.name+'在'+(room.house.places[p.id]?kit.location(p):SLOTS[p.slot])).join('、');
  return (room?.items || []).map(({id,slot}) => FURNITURE.find(item => item.id === id).name + '在' + SLOTS[slot]).join('、');
}

function roomLayout(room) {
  if (!room) return '还没添家具，首次打开有 35 零钱。';
  return '房间现在有 ' + room.coins + ' 零钱，' + (furnishedLayout(room) || '还没添家具') + '。';
}

function describeRoom(room, includeLayout = true) {
  if(room?.house && includeLayout) {
    const items=kit.layout(room);
    const brief=items.slice(0,4).map(p=>p.name+'在'+(room.house.places[p.id]?kit.location(p):SLOTS[p.slot])).join('、');
    return '房间有 '+room.coins+' 零钱，'+(brief||'还没添家具')+(items.length>4?'等共'+items.length+'件':'')+
      '。可点「让它挑一件」，每日自选'+(room.autoBuy?'已开启':'已关闭')+'。';
  }
  return ROOM_FUNCTIONS + (includeLayout ? roomLayout(room) : '') +
    (room?.house?'点家具可互动，布置里能换装饰，收纳可跨房间搬动。可一起读书、画画、拼图、搭积木、下五子棋，礼物可收好。'+
      (room.house.projects?'允许按兴趣布置角落。':'自主布置角落已关闭。'):'') +
    (room ? '每日自选' + (room.autoBuy ? '已开启' : '已关闭') + '。' : '') + '添家具可在房间操作。';
}

const itemNames = kit.catalog.map(item => item.name).join('|');
const nicknames={sofa:'沙发',stool:'凳子',desk:'书桌',bed:'床',scope:'天文镜',tank:'鱼缸',chess:'棋桌',feeder:'鸟食台',train:'小火车',bear:'小熊'};
const personalFurniture=new RegExp('(?:我家(?:里|的)?|我这边的?|我的|现实中的?)(?:那|这)?(?:个|张|把|盏|台|套)?(?:家具|'+itemNames+'|'+Object.values(nicknames).join('|')+')');
const roomNouns = '(?:房间|小屋|家具|桌|椅|床|地毯|灯|盆栽|' + itemNames + ')';
const priceQuestion = new RegExp(roomNouns + '.{0,12}(?:多少|价格|买|挑|选|划算|够)|(?:买|挑|选|价格).{0,12}' + roomNouns);
function realRoom(text) {
  return personalFurniture.test(text) || /(?:我(?:家|的|家的)|现实(?:中|里的)?|现实世界的)(?:小屋|房间)|(?:小屋|房间).{0,12}(?:漏水|装修施工|怎么修|维修)/.test(text);
}
function asksFurniturePrice(text) {
  return !realRoom(text) && priceQuestion.test(text || '');
}
function isRoomTopic(text) {
  if (realRoom(text)) return false;
  if (String(text || '').includes(notebook.title)) return true;
  return /小屋|(?:你(?:自己的|的|这间|那间)?|虚拟|程序里的)房间|^\s*房间(?:里|内|现在|布置|怎么|[？?。]*$)/.test(String(text || ''));
}

// 普通叙述里的窗台、书架等可能就在对方身边，不能据此把小屋场景当成聊天事实。
function needsRoomScene(text='') {
  if(realRoom(text)) return false;
  if(/你(?:自己)?(?:种|养)的(?:那盆|那株|那朵)?(?:小?花|向日葵|矢车菊|白雏菊)|你(?:的|那盆|那株)(?:小?花|向日葵|矢车菊|白雏菊)(?:开|长|谢|缺|蔫|还|怎么|现在|需要)/u.test(text))return true;
  if(/(?:你(?:那边|那儿|那|的|自己)?|小屋|房间).{0,6}(?:窗台|窗外|天气|墙上|花盆|书架)|你(?:现在|刚才)?在(?:干嘛|做什么)/u.test(text)) return true;
  if(/(?:我家(?:里|的)?|我的|我这边|现实中).{0,10}(?:窗台|窗外|天气|墙上|花盆|书架|家具)/u.test(text)) return false;
  if(/窗边来客|窗台(?:上)?的?小鸟|浇水|挂画|零钱|买了什么|在干嘛|在做什么/u.test(text)) return true;
  return /(?:屋里|房间|家具|墙上|花盆|窗台|窗外|布置|书架|天气).{0,20}(?:什么|怎么|在哪|多少|几|哪[些个里]|有没|吗|呢|[?？])/u.test(text);
}

const plantView=require('./plant-climate').view;

function roomScene(now, plant, speaking=false) {
  const {label,night}=roomTime(now);
  const view=plantView(plant,now);
  const pot=view ? '小花盆'+view.label+'，今天'+(view.wateredToday?'浇过水':'还没浇水')+'。'+
    (view.wateredToday && view.wateredBy==='child'?(speaking?'是我浇的。':'是你在小屋浇的。'):'') : '小花盆还没种。';
  return '挂钟跟着电脑时间走，窗外是'+label+'，窗台的小鸟'+(night?'睡着了':'醒着')+'。'+pot+
    (view?'种的是'+view.species+'，第'+(plant.generation||1)+'代。'+view.place+'，模拟'+view.temperature+'℃，盆土湿度'+view.moisture+'%，'+view.condition+'。':'');
}

function notebookLocation(room) {
  if(room?.house?.book) return '绿皮笔记本《'+notebook.title+'》在'+kit.rooms[room.house.book]+'的搁板上。';
  const p=room?.house?.places.shelf;
  if(p) return '绿皮笔记本《'+notebook.title+'》在'+(p.space==='store'?'卧室门上方的小搁板':kit.location(p)+'的书架')+'上。';
  const shelf=room?.items.find(item=>item.id==='shelf');
  const place=shelf ? SLOTS[shelf.slot]+'的书架' : '门上方的小搁板';
  return '绿皮笔记本《'+notebook.title+'》在'+place+'上。';
}

function furnitureHint(room,text='') {
  if(realRoom(text) || /我家|我这边|现实中|我的(?:房间|家具)/.test(text))return '';
  const general=/家具/.test(text) || (isRoomTopic(text) && /摆|布置|能玩|能用|互动|都有|有什么|有哪些|收纳/.test(text));
  if(!general && !/你|怎么用|什么用|能做什么|放在哪|有吗|小屋/.test(text))return '';
  const named=kit.catalog.filter(f=>text.includes(f.name) || (nicknames[f.id] && text.includes(nicknames[f.id]) &&
    (f.id!=='bed' || /(?:你的|买|单人|这张|那张|有)床|床(?:在哪|放在|有什么用)/.test(text))));
  if(!general && !named.length)return '';
  const owned=new Map(kit.layout(room).map(p=>[p.id,p]));
  const list=named.length?named:[...owned.values()];
  if(!list.length)return '小屋暂时没有已购家具。';
  return '小屋家具（点开后的互动，收起的要先摆出，不能当成已经做过）：'+list.map(f=>{
    const p=owned.get(f.id);
    const where=p?(room.house?.places[f.id]?kit.location(p):'卧室·'+SLOTS[p.slot]):'未拥有，需'+f.price+'零钱';
    const pending=room?.house?.gifts?.some(g=>g.id===f.id && g.state==='pending');
    const used=room?.house?.uses?.[f.id];
    return f.name+'（'+where+(pending?'，礼物还没拆':used?'，互动过'+used+'次':'')+'）→'+kit.labels[f.use];
  }).join('、')+'。';
}

function roomViewFacts(room, now=new Date(), plant, speaking=false) {
  return [
    roomLayout(room),
    room?.house ? '小屋有卧室、书房、画室、阳台、小院和阁楼，卧室里有带窗帘的窗户。'+
      Object.entries(room.house.decor).map(([space,d])=>kit.rooms[space]+'的布置是'+Object.entries(d).map(([k,v])=>kit.themes[k][v]).join('、')+'。').join('') : FIXED_DECOR,
    notebookLocation(room),
    roomScene(now,plant,speaking)
  ];
}

function localRoomAnswer(text, room, plant) {
  const query = String(text || '').replace(/[\s，,：:]/g, '').replace(/(?:(?<!什)么|[吗呢呀啊吧啦了。！？?!])+$/, '')
    .replace(/^(?:孩子|宝贝|对了|我想问一下|我想问|请问)+/, '');
  if (realRoom(query)) return '';
  if (/^(?:你|你现在|你的小屋|你的房间|小屋|房间)(?:里|里头)?(?:现在|还)?(?:有|剩|还有|剩下)?多少(?:房间)?零钱$/.test(query)) {
    return room ? '我现在有 ' + room.coins + ' 零钱。' : roomLayout(room);
  }
  const named = query.replace(/^(?:(?:你的?)?(?:小屋|房间)(?:里面|里)?的?|你的)/, '');
  const book=named.match(/^(?:那本|这本)?(.+?)(?:放|摆)?在(?:哪|哪里|哪儿|什么位置)$/)?.[1];
  if (book && [notebook.title,'《'+notebook.title+'》','绿皮笔记本','旧笔记本','小屋纪念册'].includes(book))
    return notebookLocation(room);
  for (const item of kit.catalog) {
    const match=[item.name,nicknames[item.id]].find(name=>name && named.startsWith(name));
    if (!match) continue;
    const rest = named.slice(match.length);
    if (/^(?:有什么用(?:处)?|用来做什么|能做什么|能干嘛|能干什么|怎么玩|怎么用|怎么互动)$/.test(rest)) {
      const placed=kit.layout(room).find(p=>p.id===item.id);
      const action='点开'+item.name+'可以选「'+kit.labels[item.use]+'」。';
      if(!placed)return '我还没添'+item.name+'，要 '+item.price+' 房间零钱。摆好后，'+action;
      if(placed.space!=='store')return action;
      const pending=room.house.gifts?.some(g=>g.id===item.id && g.state==='pending');
      return item.name+'还在收纳箱，'+(pending?'礼物还没拆。':'要先摆出来。')+action;
    }
    if (/^(?:放|摆)?在(?:哪|哪里|哪儿|什么位置)$/.test(rest)) {
      const owned = kit.owned(room).find(entry => entry.id === item.id);
      if(owned && room.house?.places[item.id]) return item.name+'在'+kit.location(room.house.places[item.id])+'。';
      return owned ? item.name + '在' + SLOTS[owned.slot] + '。' : '我还没添' + item.name + '。';
    }
    if (/^(?:要|卖)?多少(?:钱|零钱)$/.test(rest)) return item.name + '要 ' + item.price + ' 房间零钱。';
  }
  const look = /^(?:(?:我|再)?看看)?你?(?:现在|这会儿|这边|这回|这下|这儿|这|还|已经){0,3}(?:能不能|能|可不可以|可以)?(?:自己)?(?:去)?(?:看到|看见|看得见|看得到|看不到|看不见|看一下|看一看|看看)(?:你(?:自己的|的)?|自己的|这个|那个)?(?:小屋子?|房间)(?:里|里面)?$/;
  const contents = /^(?:看看|说说|告诉我)?(?:你(?:自己的|的)?|自己的)?(?:小屋子?|房间)(?:里|里面)?(?:现在)?(?:都)?(?:(?:摆了|放了|有)(?:什么|哪些|啥)(?:家具)?|什么样|长什么样|是什么样子)$/;
  if (!look.test(query) && !contents.test(query)) return '';
  return (query.includes('啥') ? '' : '我能看小屋里的布置。') + roomViewFacts(room,new Date(),plant,true).join('');
}

function furniturePrices() {
  return kit.catalog.map(item => item.name + ' ' + item.price).join('、');
}

module.exports = { validRoom, recoverRoom, visitRoom, describeRoom, furniturePrices, furnitureHint, asksFurniturePrice, isRoomTopic, needsRoomScene, roomViewFacts, localRoomAnswer, plantView, roomScene, FURNITURE, SLOTS };
