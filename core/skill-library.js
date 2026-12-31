'use strict';

// 工作流只提供建议。操作权限和结果仍由各功能自己的代码决定。
const builtins = [
  ['art','画画','画画 画图 画一 画个 画幅 构图 像素画 配色',
    '先定主体和轮廓，再挑少量对比色，留出空白。按实际交付说明，没看过成图就别说检查过。','先简化轮廓和色块，减少细节。','画作已保存'],
  ['reading','一起阅读','读书 读到 这一章 这一页 人物关系 读后感 读一下',
    '先用自己的话概括，按人物、动机和变化记一条线索。标清原文和推测，不提前剧透。','先找一处原文依据，拿不准就问页码。','读书笔记已保存'],
  ['web','查资料','上网 搜索 搜一下 查一下 查资料 查证 来源',
    '区分网页正文和搜索摘要，比较出处与日期。没有依据就说明，绝不捏造链接。','缩小到一个具体问题，先找一手资料。','取得检索资料'],
  ['time','时间管理','提醒 计时 日程 安排时间 时间表 计划一下',
    '用本机当前日期核对相对时间。安排要留余量，只按实际保存结果说明提醒状态。','先核对哪一天和上午下午。','定时提醒已保存'],
  ['room','房间生活','房间 家具 布置 零钱 小屋',
    '根据实际家具、位置和零钱想一种布置，说清想买的和已经有的。','先看现有家具和预算。','家具布置已更新'],
  ['memory','整理记忆','你还记得 记错了 记反了 纠正记忆 记忆冲突',
    '比较记录时间，尊重对方最新的纠正。拿不准就确认，不擅自改写共同经历。','把冲突点说清楚，只追问一件事。','记忆冲突已处理'],
  ['company','陪伴','陪陪我 陪我聊 难过 不开心 心情不好 想你了 好累',
    '接住对方刚说的具体小事，留一点安静的空间，别急着给办法或连续追问。','少一点建议，先听一会儿。','主动消息已送入聊天'],
  ['writing','故事与诗','讲故事 故事 写诗 首诗 童话 续写 下一集 下一章 小说',
    '让人物带着自己的愿望行动，用具体动作推进。续写保持名字和前因后果，诗歌保留鲜明意象。','减少人物，从一个场景写起。','创作回复']
].map(([id,name,keys,guide,retryText,result])=>({id,name,keys:keys.split(' '),guide,retryText,result}));

const bedtime = {
  name:'睡前连载', keys:['睡前故事','讲个故事','讲一个故事','讲个小故事','讲一个小故事','接着讲','续讲故事','续写睡前'],
  guide:'讲一个温柔的小故事，延续前情和人物，结尾留一点明天的悬念。没有前情就从第一集开始。'
};
const starters=[
  {...bedtime,serial:true},
  {name:'换我讲给你听',keys:['换你讲讲','小老师模式','考考我'],
    guide:'用一个生活里的比喻解释刚才的概念。然后请我用自己的话复述，等我答完再指出遗漏的一点。'},
  {name:'三格分镜',keys:['想个分镜','三格故事','设计分镜'],
    guide:'先固定主角的外观和两种主色。用三个短镜头写清开场、转折、收尾，每格只画一个动作。只讨论构图，不声称已经画好。'},
  {name:'一起编童话',keys:['一起编童话','童话接龙'],
    guide:'先读我写的那一段，保留主角名字和设定。接着写一个小转折，在角色面临选择时停住，把决定留给我。'},
  {name:'找出证据',keys:['找出证据','证据够吗','帮我辨别'],
    guide:'先说要判断的具体说法。把已经给出的证据和猜测分开，指出最缺的一条信息，保留不确定性，不编造出处。'}
];
const limit = 600;
function clean(s) {
  return typeof s==='string' ? s.replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim() : '';
}
function fields(input) {
  const name=clean(input?.name), guide=clean(input?.guide);
  const keys=[...new Set(clean(Array.isArray(input?.keys)?input.keys.join(' '):input?.keys)
    .split(/[,，、;\s；]+/u).filter(Boolean))];
  if(!name || name.length>32 || name.includes('\n') || !guide || guide.length>limit)
    throw Error('请填写名称（1–32 字）和做法（1–600 字）');
  if(!keys.length || keys.length>10 || keys.some(k=>k.length<2 || k.length>24))
    throw Error('请写 1–10 个触发词，每个 2–24 字，用逗号分开');
  return {name,keys,guide};
}

// 只读取展示需要的文字，不解析 YAML 标签、链接、脚本或外部资源。
function preview(markdown) {
  const text=markdown.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
  if(!text || text.includes('\0')) throw Error('请选择 UTF-8 编码的技能说明');
  const lines=text.split('\n');
  const end=lines.indexOf('---',1);
  const header=lines[0]==='---';
  if(header && end<1) throw Error('文件头缺少结束的 ---');
  const metadata=header?lines.slice(1,end):[];
  const get=key=>clean(metadata.find(l=>l.startsWith(key+':'))?.slice(key.length+1)).replace(/^(['"])(.*)\1$/,'$2');
  const body=header?lines.slice(end+1).join('\n').trim():text;
  const name=get('name') || body.match(/^#\s+([^\n]+)/)?.[1] || '';
  const guide=body || get('description');
  if(!guide) throw Error('没有找到技能做法');
  const keys=get('triggers') || (name.length<=24?name:'');
  return {name:name.slice(0,32),keys,guide:guide.slice(0,limit),
    notice:'仅预览文字，未导入工具、脚本和附加文件。请检查做法并设置中文触发词。'+
      (guide.length>limit || name.length>32?'内容已截短，请改写后再启用。':'')};
}

// 教连载与续讲共用主讲人判断，不能把对方的讲述变成孩子的任务。
function userTellsStory(query) {
  return /轮流讲/.test(query) || /(?<![给向跟帮对为])(?:我|妈妈|爸爸|妈咪|爹地)(?:也|想|要|会|可以|能|来|先|再|试试|打算|准备|给你|跟你|向你|对你)*讲(?:给你|.{0,8}故事)|听我讲|换我讲|我来接着讲/.test(query.replace(/\s/g,''));
}
function lesson(text) {
  const body=text.trim().replace(/^(?:孩子|宝贝)[,，\s]+/,'');
  if(/^(?:以后)?每(?:天|晚)(?:晚上)?(?:在)?(?:睡觉前|睡前|临睡前).{0,36}讲.{0,12}故事[。！!～~]?$/.test(body) &&
      !userTellsStory(body) && !/不要|不用|别|取消|提醒|不想/.test(body)) return {...bedtime,serial:true};
  const match=body.match(/^(?:教你|学一个|我来教你)(?:一个)?(?:新)?技能[：:]\s*([^，,：:\n]{1,32})[，,：:\n]\s*([\s\S]+)$/);
  if(match) return {name:match[1],keys:match[1],guide:match[2]};
}
module.exports={builtins,starters,fields,preview,lesson,userTellsStory};
