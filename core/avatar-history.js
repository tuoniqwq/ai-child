'use strict';
const {createHash}=require('node:crypto');
const {EXPRESSIONS, PIXEL_LOOK, PIXEL_DETAILS, avatarLines}=require('./avatar');
const {withoutAttachment}=require('./util');
const FILE='avatar-history.json';
// 换内置造型时保留旧版本的描述。只从程序内的词表取文字，不把存档原文拼进提示词。
const LOOKS={'sprout-1':PIXEL_LOOK+'，'+PIXEL_DETAILS};
const CURRENT='sprout-1';
const valid=row=>row && Object.hasOwn(LOOKS,row.look) && Number.isFinite(Date.parse(row.at)) &&
  Array.isArray(row.custom) && row.custom.every(key=>EXPRESSIONS.some(e=>e.key===key));

function describe(row) {
  if(!row.custom.length) return LOOKS[row.look];
  const names=EXPRESSIONS.filter(e=>row.custom.includes(e.key)).map(e=>e.cn);
  return (names.length===EXPRESSIONS.length?'全部表情':names.join('、')+'表情')+'用自定义图，图片内容未知';
}

class AvatarHistory {
  constructor(store) {
    this.store=store;
    this.data=store._load(FILE,{entries:[],pending:false},d=>Array.isArray(d.entries) && d.entries.every(valid));
  }
  save(data) {
    if(this.store.locked) return;
    try {
      this.store._save(FILE,data,true);
      this.data=data;
    } catch { console.log('[形象] 留档暂未保存，保留上次记录'); }
  }
  record(images,now=new Date()) {
    if(!images.idle || this.store.locked) return;
    const custom=EXPRESSIONS.map(e=>e.key).filter(key=>images[key]?.fromUser);
    // 只有重新构建素材时才计算。文件改名、摸头、表情和窗口尺寸变化都不新增记录。
    const hash=createHash('sha256').update(CURRENT);
    for(const key of custom)hash.update(key).update(images[key].dataUrl);
    const id=hash.digest('hex');
    const {entries}=this.data;
    if(entries.at(-1)?.id===id) return;
    const row={at:now.toISOString(),look:CURRENT,custom,id};
    row.summary=describe(row); // 本地也留一份可读的快照，提示词只使用上面的受信描述。
    this.save({entries:[...entries,row],pending:entries.length>0});
  }
  notice() {
    const {entries,pending}=this.data;
    if(!pending || entries.length<2) return null;
    const current=entries.at(-1);
    const short=row=>row.custom.length ? row.custom.length+'种表情使用自定义图' : '小屋像素形象';
    const from=short(entries.at(-2)),to=short(current);
    const change=from===to?'更换了'+to:'从'+from+'换成'+to;
    return {current,line:'形象刚更新。'+change+'。不必主动提起。'};
  }
  delivered(notice) {
    if(this.data.pending && this.data.entries.at(-1)===notice.current)
      this.save({...this.data,pending:false});
  }
  previous(text) {
    const rows=this.data.entries;
    if(rows.length<2) return '还没有更早的形象记录，不猜过去的样子。';
    const first=/最初|一开始|第一次|第一版/.test(text);
    return (first?'最早记录的形象是':'上一版形象是')+describe(first?rows[0]:rows.at(-2))+'。';
  }
}

const appearance=/你(?:自己)?(?:的)?[^我他她。！？\n]{0,10}(?:长什么样|长啥样|长得|什么模样|什么样子|样貌|长相|外观|外貌|造型|形象|头像|表情|头顶|头上|头发|发色|眼睛|穿着|穿的|穿什么|穿了|背着|背的|身上|包上|挎包|衣服|鞋子|变样|的样子)|自画像|画你自己|(?:换|改)(?:了|过)?(?:新|个)?(?:头像|形象)|桌面小人|聊天头像|小绿芽|(?:最初|以前|之前|第一版|上一版)的?(?:你长|头像|形象)/;
const follow=/^(?:那|还有|以前呢|之前呢|哪里|什么颜色|头发|头顶|头上|鞋|包|衣服|眼睛|裤子|最初|第一版|上一版|现在呢)/;
function avatarContext(store,now,text,notice) {
  const history=store.history?.messages || [];
  const previous=history.at(history.at(-1)?.role==='user'?-3:-2);
  const related=appearance.test(text) || (follow.test(text) && previous?.role==='user' &&
    !previous.localOnly && appearance.test(withoutAttachment(previous.content,previous)));
  if(!notice && !related) return [];
  const lines=avatarLines(store,now,require('./inner-life').current(store,now));
  if(notice) lines.push(notice.line);
  if(related && /以前|过去|之前|原来|上一版|上次|最初|一开始|第一次|第一版|变了|变化/.test(text))
    lines.push(store.avatarHistory?.previous(text) || '没有旧形象记录。');
  return lines;
}

module.exports={AvatarHistory,avatarContext};
