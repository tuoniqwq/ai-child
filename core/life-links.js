// 独处时只把固定的公开主题串起来，不把网页原文、旧作品路径或用户资料拼进绘图请求。
const {canUse,fresh,clean,currentRoomActivity}=require('./comfort');
const {localDateKey,validCalendarDay}=require('./util');
const {generatedImagePath}=require('./image');
const {backgroundRows}=require('./file-context');

const themes=[
  {pattern:/纸飞机|折纸/,poses:[],label:'折纸',question:'纸飞机的机翼为什么能让它转弯',scene:'一架纸飞机在空中划过弧线'},
  {pattern:/小鸟|燕子|麻雀|候鸟|鸟类|飞鸟/,poses:['bird'],label:'小鸟',question:'候鸟怎样辨认方向',scene:'窗台上一只抖开翅膀的小鸟'},
  {pattern:/植物|叶子|花盆|发芽|花朵|开花/,poses:['leaf','water'],label:'花草',question:'幼苗如何朝着阳光生长',scene:'阳光里探出花盆的一对嫩叶'},
  {pattern:/星空|星星|月亮|月相/,poses:[],label:'星空',question:'月相为什么会变化',scene:'弯月下的屋顶和星星'},
  {pattern:/书架|读书|书签|翻书/,poses:['book'],label:'书本',question:'古人用什么做书签',scene:'翻开的书里露出一片叶子书签'}
];
// 来自问题、画题或搜索的自由文字只用于本地归类。
function themeOf(text) {
  return themes.find(t=>t.pattern.test(clean(text,100)))?.label || '';
}
function inspiration(store,now,forDraw=false) {
  if(!canUse(store,'interest')) return '';
  const life=store.emotion.life || {};
  const collection=Array.isArray(life.collection)?life.collection.at(-1):null;
  const from=item=>themes.find(t=>t.pattern.test(clean(item?.text,100)));
  const studied=store.settings.web?.enabled && store.settings.web.autonomous && fresh(collection,now,48) && from(collection);
  const current=canUse(store,'room') && currentRoomActivity(life.room,now) && themes.find(t=>t.poses.includes(life.room.pose));
  const active=fresh(life.interest,now,168);
  const question=require('./growth').openQuestion(life,now);
  const rested=Array.isArray(life.interests)?life.interests.filter(t=>t?.rested).map(from):[];
  const fallback=forDraw?(studied || current):current;
  // 不了解的新兴趣也可以自由发挥，不拿旧收藏顶替。画图服务只收到内置词，不传原始问题。
  const pursuit=canUse(store,'growth') && require('./inner-life').currentPlan(store,now);
  const candidates=[question?.follow && from(question),active && from(life.interest),question && from(question),pursuit && from(pursuit)];
  if(!active && !question && !pursuit && !rested.includes(fallback)) candidates.push(fallback);
  const options=[...new Set(candidates.filter(Boolean))];
  if(!options.length) return '';
  if(!forDraw) {
    const prompts=options.map(t=>studied===t?'上次已查过'+t.label+'，没有新问题就跳过':'“'+t.question+'”');
    return '可以任选一个方向或都跳过：'+prompts.join('、')+'。';
  }
  const recent=backgroundRows(store.history?.messages || [],40);
  const scenes=options.filter(t=>!recent.some(m=>m.role==='assistant' && m.image &&
    t.pattern.test(clean(m.drawingSubject || m.content)))).map(t=>t.scene);
  return scenes.length?'自由画灵感：'+scenes.join('；或')+'。任选、另选或放弃，不要声称查过资料。':'';
}

// 只在原本可发送的闲聊轮次替换选题。只引用日期、作品类别和固定的主题词。
function reminisce(store,now) {
  if(!canUse(store,'recall') || !canUse(store,'outreach')) return null;
  const last=store.emotion.lastRecollection;
  const elapsed=+now-Date.parse(last?.time);
  if(elapsed<3*86400000) return null;
  const cutoff=new Date(now);
  cutoff.setDate(now.getDate()-3);
  const before=localDateKey(cutoff);
  const candidates=[];
  function add(day,kind) {
    if(!validCalendarDay(day) || day>before) return;
    const text=day+'，'+kind;
    if(text!==last?.text) candidates.push({type:'recollection',text});
  }
  for(const row of backgroundRows(store.history?.messages || [],160)) {
    if(row.role!=='assistant' || row.fileOrigin || !generatedImagePath(row.image) || !Number.isFinite(Date.parse(row.time))) continue;
    const theme=themes.find(t=>t.pattern.test(clean(row.drawingSubject)));
    add(localDateKey(new Date(row.time)),theme?'画过一幅关于'+theme.label+'的画':'保存过一幅画');
  }
  const entries=store.diary?.entries;
  if(Array.isArray(entries)) for(const d of entries.slice(-32)) {
    if(d && !d.placeholder && d.content) add(d.date,'写过一篇日记');
  }
  return candidates.length?candidates[Math.floor(+now/86400000)%candidates.length]:null;
}

module.exports={inspiration,reminisce,themeOf,themeLabels:themes.map(t=>t.label)};
