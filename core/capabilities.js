// 只向模型交代操作范围和开关。这里不读文件、不解密密钥、不试连服务。
const {cfgOf:imageConfig}=require('./image');
const {cfgOf:webConfig}=require('./web');
const {localDateKey,inQuietHours,proactiveInterval}=require('./util');
const {soundHint}=require('./system-sound');
const comfort=require('./comfort');
const {topicsFor}=require('./dialogue');

// 只识别整句都在询问能力的情况。有具体画题、搜索词、附件或时间时走原来的执行路径。
const overview=[
  /^(?:有|会|能|可以|支持|掌握|具备|能用|可以用)?(?:什么|哪些|啥|多少)(?:功能|能力|本事|技能|用处|工具)$/,
  /^(?:能|会|可以)(?:帮我|为我)?(?:做|干|帮)?(?:些|点)?(?:什么|啥|哪些事|嘛)(?:事|事情|忙)?$/,
  /^(?:的)?(?:功能|能力)(?:有|是)?(?:哪些|什么|啥)$/
];
const abilities=[
  /^(?:查看|看|打开|翻翻|翻阅|读|查)?(?:成长相册|相册|生活手记|画画进度|最近的兴趣)$/,
  /^(?:画画|画图|绘画|画|画什么图?|画多大的图|像素画|画像素画|一起画画?|共创)$/,
  /^(?:看图|识图|认图|看图片|识别图片|看(?:到|见|懂)?(?:你)?自己画的(?:画|图|图片))$/,
  /^(?:读|读取|看|打开)(?:本地|电脑上的|我的)?(?:文件|文档|哪些文件|什么文件|(?:pdf|word|excel|ppt)(?:文件|文档)?)$/i,
  /^(?:(?:联|上)网(?:查资料|搜索|查东西)?|搜(?:索)?资料|查资料|搜索)$/,
  /^(?:(?:设置?|添加)?提醒(?:我)?|记(?:录)?待办|记住事情|记忆|写日记|看时间|报时)$/,
  /^(?:移盆|移动花盆|搬花盆|种花|换种|照顾小花盆|一起看电影|写书|办画展|教技能|找我(?:聊天)?|发消息|联系我|聊天|买家具|搬家具|走动|浇水|朗读|说话)$/,
  /^(?:听(?:到|见)?电脑(?:的)?声音|看(?:到|见)?(?:我的|电脑的)?(?:屏幕|桌面))$/
];
function isAbility(part) {
  const action=part.replace(/^(?:主动|自己|自动|帮我|给我|和我|跟我|替我){0,2}/,'');
  return abilities.some(pattern=>pattern.test(action));
}
function isCapabilityQuestion(text,name) {
  if (typeof text!=='string' || text.length>100) return false;
  let q=text.trim();
  if (name && q.startsWith(name) && /^[，,、\s]/.test(q.slice(name.length))) q=q.slice(name.length);
  q=q.replace(/^[，,、\s]+/,'').replace(/^(?:(?:孩子|宝贝|对了|请问|我想问一下)[，,、\s]*)+/,'')
    .replace(/^(?:现在|目前)(?=你)/,'').replace(/(?:(?<!什)么|[吗呢呀啊了。！？?!\s])+$/,'')
    .replace(/^你(?:现在|目前)(?=知道|清楚|记得)/,'你');
  const topic=q.replace(/^你?(?:知道|清楚|记得|介绍一下|说说)?(?:你自己|自己|你)?(?:现在|目前|还|都|一共|到底){0,3}/,'');
  if (overview.some(pattern=>pattern.test(topic)) || /^你(?:知道|清楚|记得)(?:你)?自己的?(?:功能|能力)$/.test(q)) return true;
  if (/^(?:你(?:的)?)?(?:画图|看图|联网|上网|读文件|主动联系|提醒|日记)(?:功能)?(?:开着|开启|打开|能用|可用|怎么用|怎么开)$/.test(q)) return true;
  const ask=/^你(?:现在|目前|还|到底){0,2}(?:会不会|能不能|可不可以|支不支持|能否|可以|会|能|支持)(?:帮我|给我|和我|跟我|替我)?(.+)$/.exec(q);
  return !!ask && ask[1].split(/以及|和|、|还有/).every(isAbility);
}

function attempts(cfg,limit,record,now,contact) {
  if (!cfg.enabled || !cfg.autonomous) return '关';
  if (contact!=='已开') return '暂不触发';
  const used=record?.date===localDateKey(now) ? Number(record.count)||0 : 0;
  return '今日剩'+Math.max(0,limit-used)+'次尝试';
}

function capabilityParts(store,now,{question=false,text='',vision=false,proactive=false,topics=topicsFor(text)}={}) {
  const s=store.settings || {}, e=store.emotion || {};
  const image=imageConfig(s.image), web=webConfig(s.web);
  const quiet=inQuietHours(s.quiet,now);
  const paused=key=>s.routes?.[key]?.length===0;
  const contact=!s.proactive ? '已关' : paused('proactive') || Date.parse(e.contactPausedUntil)>+now ? '暂停中' : quiet ? '勿扰中' : '已开';
  const pixelUnavailable=paused('pixel') || (!!s.routes?.pixel && typeof store.isUsableProvider==='function' &&
    !require('./provider-routing').taskAvailable(store,'pixel'));
  const pixelPaused=image.enabled && image.drawMode==='pixel' && pixelUnavailable;
  const draw=!image.enabled ? '画图已关' : pixelPaused ? '像素画暂停中' :
    image.drawMode==='pixel' ? '像素画'+image.pixelSize+'×'+image.pixelSize : '独立画图服务';
  const sight=paused('vision') ? '看图暂停中' : image.vision ? '看图已开' : vision ? '仅本次看图' : '看图已关';
  const internet=web.enabled ? '联网已开' : '联网已关';
  const dirs=s.fileAccess;
  const named=!!(dirs?.enabled && dirs.allowedDirs?.length && dirs.autonomousDirs?.length);
  // “提醒功能怎么开”只需要提醒说明。“你有哪些功能？比如提醒呢”仍保留总览。
  const overviewAsked=/(?:什么|哪些|啥|多少)(?:功能|能力|本事|技能|工具)|(?:功能|能力)有哪些|能做什么|能干啥|会什么/.test(text);
  const general=(topics.includes('概览') && (topics.length===1 || overviewAsked)) || (question && !topics.length);
  const relevant=key=>general || topics.includes(key);
  const compact=!proactive && !question && !topics.length && !/日记|手记/.test(text);
  const available=[draw,sight,internet];
  if(!compact) available.push('主动联系'+contact,'日记'+(!s.diary?.enabled?'已关':paused('diary')?'暂停中':'已开'));
  const status=[
    '【当前能力】'+available.join('、')+'。',
    '开关仅表示许可。依本轮结果，不虚报完成、画面或故障。'
  ];
  if (question) status.push('仅询问能力，本轮没执行操作。只聊问到的事，笼统问时举两三个生活例子，不照念设置。');
  const lines=[];
  if(topics.includes('花盆')) lines.push(...require('./garden').guidance(store,now,comfort.enabled(store,'room'),s.comfort?.enabled && s.intent?.room));
  if(general)lines.push('创作间能合写、送礼或看确认过的单帧画面。花盆能浇水、移盆、留种。');
  if((general || topics.includes('画作') && topics.includes('联网')) && web.enabled && image.enabled && !pixelPaused)
    lines.push('能组合查外观、画图和提醒，先一起确认。没有搜索结果就不画，已设提醒保留。');
  if (relevant('提醒') || relevant('约定')) lines.push('可查本机时间、记忆与承诺、待办和一次性提醒。');
  if (relevant('文件')) lines.push('可读手选附件'+(named?'、按文件名查双重授权范围。':'，未配置点名读取。'));
  if (relevant('小屋')) lines.push('小屋有想做的事、小花盆、一起画、续聊便签、我们的家（六个房间、窗边来客）和生活手记。「成长」可看本地相册。');
  if (relevant('故事页')) lines.push('小屋「故事」可分章读书、查成长里的心情与打算、纠错、设多周目标、启停画画计划、重画、挂画、收藏、设暗号、封信和导出月册。操作在故事页完成。');
  if(relevant('回顾')) lines.push('小屋 → 我们的故事里，记忆可核对出处，进度看约定，日历翻本地记录，画廊能并排看画，时光可回顾旧日。只有对方确认后才会发选定的材料，想回应再回应。');
  if(relevant('倾听')) lines.push('聊天框的「倾听」可分段写完再一起送出。在小屋的续聊便签里，可以留一条未完的话题，明天起一周内有机会主动接话一次。');
  const room=comfort.enabled(store,'room');
  const state=k=>comfort.enabled(store,k)?(comfort.canUse(store,k)?'开':'预算已用完'):'关';
  lines.push('小屋作息'+(room?'开':'关')+'，自动浇水'+(!store.autoWater?'关':room?'开':'待开启作息')+
    '，每日选家具'+(store.workshopRoom?.autoBuy?'开':'关')+'，兴趣'+state('interest')+'，深度记忆'+state('recall')+'。');
  if (proactive || relevant('主动联系') || topics.includes('画作') || topics.includes('联网'))
    lines.push('主动画图'+(pixelPaused?'暂停中':attempts(image,image.maxPerDay,e.drawAutonomous,now,contact))+'，主动联网'+attempts(web,web.maxAutonomousPerDay,e.webAutonomous,now,contact)+'。');
  if (proactive) return {status,lines};
  if(store.skills && relevant('技能'))
    lines.push('小屋的「技能本」可教新做法、导入文字、评价和暂停。说“教你一个技能：名称，做法”只生成草稿，需本人确认启用。问“你会哪些技能”能查进度。');
  if(topics.includes('技能') && store.skills?.rows) {
    const rows=store.skills.rows();
    const enabled=rows.filter(r=>r.enabled);
    const fixed=enabled.filter(r=>r.fixed).map(r=>r.name);
    lines.push('技能本已启用：'+(fixed.join('、')||'暂无内置做法')+'。确认启用的自学做法有'+
      (enabled.length-fixed.length)+'项。暂停、草稿不算已掌握。');
  }
  if (relevant('主动联系')) {
    lines.push('主动联系最短间隔'+proactiveInterval(s)+'分钟，勿扰时不发，不保证到点就发。');
  }
  if (topics.includes('提醒')) lines.push('说“提醒我喝水”可先记待办再补时间。时间或事项不清楚时追问，保存结果以待办和系统通知为准。需保持运行，勿扰时延后。');
  if (topics.includes('文件')) {
    lines.push('点「文件」或拖入可预览文本、PDF和常见办公文档，送出才读正文。点名查找需同时授权允许读取和主动阅读。');
  }
  if (web.enabled && topics.includes('联网')) lines.push('可请求搜索或读公开网页，'+(web.allowedDomains.length?'有域名限制，':'')+'有本轮网页结果才能说查到。');
  if (topics.includes('画作')) {
    lines.push('说“重发最近一幅画”可在聊天中查看旧画，只有实际出现图片才算发出。');
    lines.push('点开原画可选「就这张画提问」，看图可单次授权。一起画可选像素画和区域，点「轮到它」，另存修改版。');
    if (image.enabled && image.vision && !paused('vision') && !pixelUnavailable && comfort.canUse(store,'canvas')) lines.push('共创看图已开，可将整张画布交给看图服务。');
  }
  if (general || /相册|生活手记|画画进度|做了什么|心愿/.test(text)) lines.push('可问今天的小屋活动、完成事项、兴趣或某幅画的进度，也能说“打开成长相册”或“打开生活手记”。只在本机翻记录，不凭标题猜画面或日记内容。');
  if (relevant('声音')) {
    lines.push('桌面小人'+(s.pet?.enabled?'已开':'已关')+'，系统朗读'+(s.voice?.enabled?'已开':'已关')+'。不能窥屏或听麦克风。');
    lines.push((soundHint(store,now)?'现在只感知播放音量':'当前没有实时音量读数')+'。「声音」里录制8秒、试听确认后才可识别内容。');
    if(s.audio?.mode==='midasheng')lines.push('已选择本机听音，主要辨认环境声。');
    lines.push('对方也能在「声音」选本机 MP3/WAV，确认识别后可另发文字。只收到描述就不假装听过原音。');
    if(!question && /声音|音频|录音|播客|雨声|风声|鸟叫|听一段|听听这段|录了.{0,6}声/.test(text))
      lines.push('真想听时可以用自己的话问能不能听一小段，也可以不听。别催，对方拒绝就停。');
    if(/音频|录音|播客|网站.*听|听.*网站/.test(text))lines.push((web.enabled?'':'先打开允许上网。')+'「声音 → 听网站音频」可读公开 MP3、WAV 或普通网页播放器，逐次确认站点和模型后识别开头最多8秒。没有结果不能说听过。');
  }
  if ((question || relevant('约定') || topics.includes('小屋') || topics.includes('主动联系')) && comfort.canUse(store,'intent')) {
    const {labels:actions,allowedGroups}=require('./ability-book');
    const enabled=allowedGroups(s).filter(key=>!['emotion','time'].includes(key) &&
      (key!=='drawing'||!pixelPaused) && (general || ({
        room:topics.includes('小屋'),reminder:topics.includes('提醒'),web:topics.includes('联网'),
        file:topics.includes('文件'),drawing:topics.includes('画作'),promise:topics.includes('约定'),
        memory:topics.includes('约定'),outreach:topics.includes('主动联系')
      })[key]));
    if (enabled.length) lines.push('聊天里可提议'+enabled.map(key=>actions[key]).join('、')+'，推测的操作需等对方确认，以实际结果为准。');
  }
  return {status,lines};
}

function capabilityLines(store,now,opts) {
  const {status,lines}=capabilityParts(store,now,opts);
  return [...status,...lines];
}

module.exports={isCapabilityQuestion,capabilityLines,capabilityParts};
