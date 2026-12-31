// 重发只在本机引用聊天里已有的原图。不要取用户上传的图片，也不要把重发时间当成作画时间。
const path=require('node:path');
const {generatedImagePath,subjectKey}=require('./image');
const {storedImagePath,readImageAsDataUrl}=require('./imagefs');
const {archivedArtworks}=require('./historyview');
const {fromFile}=require('./file-context');
const {localDateKey}=require('./util');

function replayRequest(text,ref='') {
  const s=String(text||'').normalize('NFKC').trim().replace(/\s+\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}$/u,'')
    .replace(/[\s\u200b-\u200d\ufeff]/gu,'').replace(/[呀呢啊吗啦吧哦好么嘛?。!~]+$/u,'');
  if(!s || s.length>120 || /附件|文件|模型|云端|上传|外发|转发|分享|群里|别人|朋友|邮箱|提醒我|画图:|重画|再画|画一[张幅只]|新画一|发给(?!我)|发到(?!这里|聊天)/u.test(s)) return null;
  // “能不能发出来”是问句。仅在识别本机重发时去掉疑问词，附件的外发限制保持原样。
  const q=s.replace(/能不能|可不可以|会不会/gu,'');
  if(/不能|不要|别|禁止|不准|不许|不用|不发|不想|不可以|拒绝|不希望|不允许|请勿|不需要/u.test(q)) return null;
  const verb=/(?:重发|重新发|再发|补发|发出来|发一下|发我|发给我|发到这里|给我看看|让我看看|给我看一下|给我看|给我瞧瞧|展示一下|再看一[眼下]|(?:我想|可以|想再)看看)/u;
  const art=/(?:你的画|你(?:上次|最近|刚才|今天|昨天|之前|前天)?画的|画作|作品|原画|旧画|[那这上](?:一)?[幅张](?:图|画)|像素画|[幅张]画|把画发|(?:上次|之前|刚才|今天|昨天|前天)的画)/u;
  if(!verb.test(q) || (!art.test(q) && !ref && !/(?:重发|补发|再发)(?:一下|一次|一遍)?(?:那|这|上一?|一|最后一|最近一)?[张幅]?(?:画|图|图片)$/u.test(q))) return null;
  if(/(?:为什么|怎么说|什么意思|如何|如果|假如|发给我之后|发出来之后|发出来以后|发不出来|发出来了|发出来过)/u.test(q)) return null;
  // 先识别整条重发指令，再处理撤回。已选中的原图也要等下一次明确请求。
  if(/(?:算了|取消|暂停)$|(?:暂停|取消)(?:重发|再发|补发|重新发)|等(?:一等|等|一下|会儿?)(?:$|再发|重发)|等我(?:确认|同意|允许|说)|(?:之前|前)先?问我|先问我/.test(q))
    return {cancelled:true};
  const subject=q.replace(verb,',').replace(/,(?:一下|一次|一遍)/u,',');
  let topic=subject.match(/你(?:最近|上次|今天|昨天|之前|刚才|前天)?画的(?:那[幅张]|这[幅张])?([^,。!?]{1,30})/u)?.[1] ||
    subject.match(/(?:把|,)([^,。!?]{1,20}?)那[幅张][画图]/u)?.[1] ||
    subject.match(/[那这][幅张]([^,。!?]{1,30})/u)?.[1] || '';
  topic=topic.replace(/^(?:一[只朵个]|那只)/u,'').replace(/(?:的画|的图|这幅画|那幅画|给我|请你|可以|能|你|再)+$/u,'');
  if(/^(?:图|画|画作|图片|作品|像素画|画儿|那张|那幅|东西|原图|原画|最后一张|最新的?|最近的?|你?(?:最近|刚才|上次|昨天|今天|前天|之前))?$/u.test(topic)) topic='';
  return {ref,topic,day:s.match(/今天|昨天|前天|刚才|刚刚/u)?.[0]||''};
}

async function replayArtwork(store,request,nativeImage,now=new Date()) {
  if(request.cancelled) return {reply:'这次没有重发。'};
  const {day,topic,ref}=request;
  const date=new Date(now);
  if(day) date.setDate(date.getDate()-({昨天:1,前天:2}[day]||0));
  const target=localDateKey(date);
  const candidates=new Map();
  function collect(rows) {
    for(let i=0;i<rows.length;i++) {
      const m=rows[i];
      if(m?.role!=='assistant' || m.localOnly || !generatedImagePath(m.image) || fromFile(m,rows[i-1]) ||
        (ref && m.image!==ref)) continue;
      const time=Date.parse(m.time);
      if(time>+now) continue;
      if(day && (!Number.isFinite(time) || (day.startsWith('刚') ?
          +now-time>3600000 : localDateKey(new Date(time))!==target))) continue;
      if(topic && !subjectKey(m.drawingSubject||m.content).includes(subjectKey(topic))) continue;
      const previous=candidates.get(m.image);
      if(!previous || time<previous.time) candidates.set(m.image,{image:m.image,time});
    }
  }
  collect(store.history.messages);
  if(!candidates.size) {
    const errors=new Map();
    try {
      collect(await archivedArtworks(store,errors));
      if(!candidates.size && errors.size) return {reply:'部分旧的作画记录暂时读不到，稍后再试试。'};
    }
    catch {return {reply:'旧的作画记录暂时读不到，稍后再试试。'};}
  }
  if(!candidates.size) return {reply:(day||'')+'没找到'+(topic?'符合这个画题的':'已发过的')+'原画。可以去「成长 → 相册」找找，或说“重发最近一幅画”。'};
  let item;
  for(const candidate of candidates.values()) if(!item || (candidate.time||0)>(item.time||0)) item=candidate;
  const stamp=Number.isFinite(item.time)?localDateKey(new Date(item.time)):'以前';
  try {
    const file=storedImagePath(path.join(store.dir,'图片'),item.image);
    const picture=readImageAsDataUrl(file,{nativeImage,thumb:true});
    if(picture.ok) return {reply:'这张是'+stamp+'的画，我再发一次。',image:item.image,dataUrl:picture.dataUrl};
  } catch { /* 文件缺失、被移动或不在图片目录内时，不换成别的画。 */ }
  return {reply:'找到了'+stamp+'的作画记录，但本机读不到原图。可以检查图片文件有没有被移动，或从备份恢复。'};
}
module.exports={replayRequest,replayArtwork};
