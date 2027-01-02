'use strict';
// 话题只决定加载哪些说明，绝不授予工具权限。聊天、增强窗口和诊断共用同一份分类。
const topics = {
  概览:/功能|能力|本事|技能|工具|会什么|能做什么|能干嘛|能做啥|能干啥/,
  提醒:/提醒|待办|叫我|喊我|闹钟/,
  画作:/画图|画画|画作|绘画|像素画|看图|识图|认图|识别图片|自己画|一起画|共创|你的画|你画的|重发|画多大/,
  文件:/文件|文档|附件|pdf|word|excel|ppt/i,
  联网:/上网|联网|搜索|查资料|网址|网页|链接|https?:\/\//i,
  主动联系:/主动|自己(?:画|上网)|找我聊天|联系我/,
  花盆:/小花盆|花盆|(?:小屋|你).{0,6}(?:那|这)盆花|移盆|(?:能|会|允许|自主|自己)换种(?!说法|方式|语气|表达|风格|思路|方法|话题)|浇水|种花|自主播种|留种|压花|你(?:自己)?(?:的|那盆|那株|种的|养的)(?:那盆|那株|那朵)?(?:小粉花|小花|花儿|向日葵|矢车菊|白雏菊)/,
  创作间:/小世界|成长树|作息|一起看电影|放映室|画展|展览|小调|哼歌|旅行地图|小收藏|合写|一起写书|你(?:能|会)写书|创作间|四季|疑惑|惊喜/,
  小屋:/小屋|房间|家具|浇水|花盆|种花|相册|生活手记|画画进度|做了什么|心愿/,
  故事页:/成长|心情记录|自己的打算|纠错|长期目标|画画计划|重画|挂画|收藏|暗号|写信|信箱|读书|读物|月册/,
  声音:/声音|音频|录音|播客|听到|听见|听得见|听得到|屏幕|桌面|朗读|麦克风|电脑.*声|雨声|鸟叫|风声|听听这段|听一段|录了.{0,6}声/,
  技能:/技能本|连载|教你/,
  回顾:/时间胶囊|时光胶囊|生活日历|成长画廊|记忆来源|核对记忆|对比画作|比较两幅画|约定进度/,
  倾听:/先听我说|倾听|讲完再|等我说完|未完的话题|续聊便签/,
  约定:/约定|承诺|记住/
};
function topicsFor(text) {
  const found=Object.keys(topics).filter(key=>topics[key].test(text || ''));
  return realPlant(text) ? found.filter(k=>k!=='花盆' && k!=='小屋') : found;
}

// 添加一个聊天操作时，操作名和简述只登记一次。解码白名单和对话里的操作说明从此处生成。
const operations={
  reminder:{remind:'设提醒',change:'改期',cancel:'取消',todos:'查待办',clarifyTime:'核对时间',clarifyTasks:'拆分事项'},
  drawing:{draw:'画图',edit:'续画',progress:'查进度'},web:{search:'公开搜索'},file:{file:'读授权文件'},
  memory:{remember:'记事'},outreach:{pause:'暂停联系',resume:'恢复联系',topic:'留便签'},
  promise:{promises:'查约定',promise:'记约定',fulfilled:'记录兑现'},time:{clock:'报时',elapsed:'算间隔'},
  room:{room:'看小屋',buy:'买家具',move:'搬家具',walk:'走动',water:'浇水',site:'移盆',plant:'看长势',
    activity:'查活动',results:'查成果',interests:'查兴趣',album:'查相册'},emotion:{}
};
const groups=Object.fromEntries(Object.entries(operations).map(([k,v])=>[k,Object.keys(v)]));
const labels=Object.fromEntries(Object.entries(operations).map(([k,v])=>[k,Object.values(v).join('、')]));
function allowedGroups(settings){
  return Object.keys(groups).filter(k=>settings.intent?.[k]===true &&
    (k!=='web'||settings.web?.enabled) && (k!=='drawing'||settings.image?.enabled));
}
const rules = {
  reminder:'remind新增待办，change改时间，cancel取消，todos列出。text写事项，修改或取消用原事项名称。没说具体时间不要猜。区分提醒时间、背景时间、截止时间和后续更正。明确要提醒但日期或时段有歧义选clarifyTime，多件事无法安全拆开或指代不清选clarifyTasks。明确撤回不新增。',
  drawing:'progress查画画进度，包括问以前的画有没有下文，text只摘原句中的主体，不带“让我画”等动词。只有明确要求现在出新图、兑现或重画才选draw，text写完整画题。edit在已有画上续画，text写修改要求。评价、转述、假设、询问能力或画法选chat。无法区分查进度和新画时选chat。',
  web:'search明确需要查询外部资料，text提炼公开搜索词，禁含隐私、网址。',
  file:'file阅读文件，text只取本句原样文件名；指刚才的附件则留空。',
  memory:'remember对方希望长期记住的稳定事实，text用对方原话，排除猜测、临时状态和秘密。',
  outreach:'pause要求暂时不打扰，resume恢复主动联系，topic下次主动聊的主题写进text。',
  promise:'promises查未完成承诺，promise记录明确约定，by填child或user，fulfilled标记已经兑现。text写承诺内容，愿望不算。',
  time:'clock问本地日期或时间，elapsed问距上次聊天的时间。可换算相对日期，时刻模糊则when留空。',
  room:'activity查今天或昨天小屋活动，results查今天完成事项，interests查兴趣，album查相册概况，plant查花盆的土壤干湿、位置、长势与浇水状态，water明确要求给虚拟花盆浇水。site仅用于明确要求移动虚拟花盆，slot写原话中的书房窗边、有顶阳台或露天小院。room问小屋布置，buy买家具，move搬家具，walk走过去。text填用户说的家具全名或地毯。slot填窗边、左墙、右墙、门左、门右、书角或卧室、书房、画室、阳台、小院、阁楼。',
  emotion:'tone优先区分想倾诉vent、只要陪伴company、明确求建议advice。也可选tired、upset、happy、playful。没依据留空，不诊断。'
};
function realPlant(text){
  return /(?:我家的?|我的|我种的|我养的|我这边|现实(?:里|中)?|外面的).{0,10}(?:花盆|花|向日葵|雏菊|矢车菊|浇水|植物)/u.test(text||'');
}
const gardenFollow=/^(?:那|所以|然后|现在|今天|它|这|还|要|能|花|叶子|多久|大概|什么时候|下雨|雨水|会|需要|放|可以|怎么|土).{0,20}(?:开花|花期|花谢|谢了|留种|种子|发芽|淋|雨水|日照|阳光|温度|湿度|缺水|长大|长得|水分|要浇|搬到|挪到|蔫|枯萎|再种)/u;
const follow=/^(?:那|它|这个|这项|那个|这要|还|然后|具体|接着|再|怎么|在哪|能不能|可以|要不要|你能|要我|我能){1,3}(?:要|还|能|需要|可以|自己|帮我|再|怎么|在哪里|在哪|用|做|看|开|打开|关|关闭|设置|操作|弄|试|知道|允许|授权|同意|确认|手动|自动|收费|一次|呢|什么|条件|步骤|吗|呀|啊|[？?，,。 ]){0,12}$/u;
// 只返回分类，不把旧消息拼回工具参数或能力说明。
function conversationTopics(text,history,current,now){
  const direct=topicsFor(text);
  if(realPlant(text)||direct.length||!text||text.length>42)return direct;
  const isPlant=gardenFollow.test(text);
  if(!isPlant && !follow.test(text))return direct;
  let i=history.length-1;
  if(current && history[i]?.role==='user')i--;
  for(let n=0;i>=0 && n<8;i--,n++){
    const m=history[i],age=+now-Date.parse(m.time);
    if(m.localOnly || m.fileOrigin || m.image || m.textLength!=null || !(age>=0 && age<=30*60000))break;
    if(m.role!=='user')continue;
    const q=m.content;
    if(typeof q!=='string'||q.length>180||q.includes('附件《')||realPlant(q))break;
    const prior=topicsFor(q).filter(k=>k!=='概览');
    if(prior.includes('提醒') && /提醒我|叫我|喊我/.test(q))return isPlant?[]:['提醒'];
    if(prior.includes('花盆'))return ['花盆'];
    if(!isPlant && prior.length===2 && prior.includes('主动联系') && /自己(?:上网|画)/.test(q))return prior;
    if(prior.length)return !isPlant && prior.length===1 ? prior : [];
    if(!(gardenFollow.test(q)||follow.test(q)))break;
  }
  return direct;
}


// 位置只认整句中的一个明确目的地。模型建议不能替换用户原话。
function siteRequest(text){
  const match=/^(?:请|你|帮我|帮忙|现在|去|把|将|给|小屋里?的?|咱们的|你的){0,8}(?:小?花盆|这盆花|那盆花|盆栽)(?:先)?(?:移|搬|放|挪)(?:一下|过去)?(?:到|去|在)(书房窗边|书房|有顶阳台|阳台|露天小院|小院)(?:吧|啦|呀)?[。！!]*$/u.exec(text);
  const reversed=/^(?:请|你|帮我|现在){0,4}(?:搬|挪|移)(?:一下)?小?花盆到(书房窗边|书房|有顶阳台|阳台|露天小院|小院)(?:吧|啦|呀)?[。！!]*$/u.exec(text);
  const place=(match||reversed)?.[1];
  return place && (place.startsWith('书房')?'study':place.endsWith('阳台')?'balcony':'yard');
}
module.exports={topics,topicsFor,groups,rules,labels,allowedGroups,conversationTopics,realPlant,siteRequest};
