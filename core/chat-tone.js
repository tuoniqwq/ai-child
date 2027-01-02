'use strict';
// 只检查最近几轮的短回复。原文不存档、不拼进提示，不根据频率给性格打分。
const {fromFile}=require('./file-context');
const {localDateKey}=require('./util');
const {silentReply}=require('./model-decision');

const quiet=/^(?:(?:我只是想说说|我就说说|我说完了)[，, ]*)?(?:你?(?:不用|可以不|不必)(?:回复|回我|回应|说话)|(?:请|你)?陪我(?:安静(?:地)?坐|静静地坐|安静|静静)(?:一会儿?|一下)?)[呀啊啦吧哦。！!~～]*$/u;
function allowsQuiet(text) {
  return typeof text==='string' && quiet.test(text.trim());
}

function familiar(store,text,now) {
  const style=store.persona?.speechStyle;
  if(typeof style==='string') {
    for(const part of style.matchAll(/[“「『"‘]([^”」』"’\n]{1,32})[”」』"’]/gu))
      if(text.includes(part[1])) return true;
    const first=text.split(/[，,。！!？?～~…\s]/u,1)[0];
    // 习惯中可能写作“哥，……”，省略号不属于实际称呼。
    if(first.length===1 && /[，,]/u.test(text[1]) && (style.includes('“'+first+'，') || style.includes('「'+first+'，'))) return true;
    if(first.length>=2 && first.length<=12 && style.includes(first)) return true;
  }
  // 用户指定的称呼有时只写在说话偏好里，避免第二次生成把它改掉。
  const preference=store.settings?.prompt?.speechPreference;
  if(typeof preference==='string') {
    for(const part of preference.matchAll(/(?:称呼我|喊我|叫我|叫对方|称对方为|称我为)\s*[「“‘"']?([\p{L}0-9·]{1,16})/gu))
      if(text.includes(part[1])) return true;
  }
  const story=store.story;
  if(story?.voice && Array.isArray(story.snapshots)) {
    const day=localDateKey(now);
    const phrase=story.snapshots.findLast(p=>p?.day<=day)?.saying;
    if(typeof phrase==='string' && phrase && text.includes(phrase)) return true;
  }
  return false;
}

// 对原话及润色结果使用同一条边界，不能让润色模型代为选择或增加追问。
function personal(store,text) {
  if(/我(?:这次|就|更|还是|自己|也|倒|只|先){0,3}(?:改?选|想|愿意|决定|宁可|偏向|偏要|乐意|情愿)/u.test(text)) return true;
  return silentReply(text) || /我(?:更|最|自己|倒|还是|有点|只|也)?(?:想|要|愿意|宁愿|希望|选择|决定|觉得|认为|猜|打算|倾向|同意|反对|在意|怕)|拿不准|说不准|说不清|大概|似乎|未必|算了|再想想|改主意|留给你|如果你愿意|妈妈|爸爸|奶奶|爷爷|哥哥|姐姐|[?？]|[吗呢][。！!…]*$/u.test(text) ||
    familiar(store,text,new Date());
}

const follow=/(?:你(?:呢|觉得呢|怎么想|觉得怎么样|想(?:不想)?聊聊吗|愿意(?:再)?说说吗|还有什么想说的(?:吗)?|有什么想法(?:吗)?|想说点什么(?:吗)?)|要不要(?:再)?(?:聊聊|说说|告诉我)|可以跟我说说吗)$/u;
const evaluation=/这(?:份|种|本身就?|也)?[^，。！!？?]{0,10}(?:很珍贵|很了不起|很有力量|值得被|很勇敢|很有意义)|你(?:已经|真的|其实)[^，。！!？?]{0,8}(?:很棒|很勇敢|做得很好|很了不起)|(?:我能理解|我理解|我完全理解)你的感受|(?:听起来|我能感受到)你[^。！？]{0,15}(?:一定|肯定|真的很)/u;
const requested=/请你问|采访|提问|多问|追问|问我|猜谜|猜一猜|接龙|问答|练习|考考|测验|引导我|安慰我|夸夸|鼓励我|按步骤|详细|解释|翻译|分析|写作|故事|连载|写诗|改写|润色|仿写|模仿|照着|只(?:能)?(?:回|输出|说)|提醒|待办|文件|上网|画图|搜索|https?:/iu;

function hint(store,now,text='',proactive=false) {
  if(!require('./comfort').canUse(store,'polish') || requested.test(text)) return '';
  const rows=proactive?store.emotion?.recentProactive:store.history?.messages;
  if(!Array.isArray(rows)) return '';
  const sent=store.emotion?.recentProactive;
  const proactiveRows=!proactive && Array.isArray(sent)?sent.slice(-8):[];
  const samples=[];
  for(let i=rows.length-1;i>=Math.max(0,rows.length-16) && samples.length<5;i--) {
    const m=rows[i],prev=rows[i-1];
    const age=+now-Date.parse(m?.time);
    if(!(age>=0 && age<7*86400000) || m.localOnly || m.fileOrigin || m.image || m.textLength!=null) continue;
    if(proactive) {
      if(/^(?:file|web|todo|promise|userPromise|bedtime|draw):/.test(m.cue)) continue;
    } else {
      if(m.role!=='assistant' || m.pendingTodoId || fromFile(m,prev)) continue;
      // 主动消息也写入聊天记录，两条路径分开统计，避免同一轮既算主动又算回答。
      if(proactiveRows.some(p=>p?.message===m.content && Math.abs(Date.parse(p?.time)-Date.parse(m.time))<1500)) continue;
      if(prev?.role==='user' && (prev.localOnly || prev.image || prev.textLength!=null ||
         requested.test(String(prev.content).slice(0,240)))) continue;
    }
    const line=proactive?m.message:m.content;
    if(typeof line!=='string' || !line.trim() || line.length>240 || /[「『“"\x60]|https?:|附件《/u.test(line)) continue;
    if(!familiar(store,line,now)) samples.push(line.trim());
  }
  if(samples.length<3) return '';
  const lately=samples.slice(0,4);
  const tail=line=>line.replace(/[？?。!！~～呀啊\s]+$/u,'').split(/[，,。！!？?；;\n]/u).at(-1);
  const style=[store.persona?.speechStyle,store.settings.prompt?.speechPreference].join(' ');
  const likesQuestions=/爱问|喜欢(?:反问|问|追问)|多问|常用问句|爱追问/.test(style) &&
    !/(?:不要|不用|不必|别|少|不喜欢|不爱|不想).{0,5}(?:追问|反问|多问|问句|问我)/u.test(style);
  if(!likesQuestions && lately.filter(line=>{
    const end=tail(line);
    return end.length<=16 && follow.test(end) && (/[？?][呀啊～~]*$/u.test(line) || /[呢吗]$/u.test(end));
  }).length>=3) return '最近常用追问收尾。真有疑问再问，讲完可以停。';
  if(lately.filter(line=>evaluation.test(line)).length>=2)
    return '最近常替对方评价感受。可以只聊眼前的小事，不必升华，也可以有不同感受。';
  // 开头和收尾都相同、中间内容有变化才算。一个常用称呼或口头禅不算。
  const shapes=new Map();
  for(const line of samples) {
    if(line.length<14 || !/[，,。！？!?]/u.test(line)) continue;
    const plain=line.replace(/[\s，,。！!？?～~…]/gu,'');
    if(plain.length<12 || (likesQuestions && follow.test(tail(line)))) continue;
    const key=plain.slice(0,5)+'|'+plain.slice(-5);
    if(!shapes.has(key)) shapes.set(key,new Set());
    shapes.get(key).add(plain);
    if(shapes.get(key).size>=3) return '最近几次用了相同句式。这次可以换个说法，保留自己的口头禅。';
  }
  return '';
}
module.exports={allowsQuiet,personal,hint};
