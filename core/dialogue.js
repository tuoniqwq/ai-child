const {topicsFor}=require('./ability-book');
// 只决定上下文长度，不参与工具授权。指代不明、接着聊旧话题时宁可保留原窗口。
const continuation=/^\s*(?:那[，, ]*)?(?:然后呢|后来呢|还有呢|继续|具体呢|再说说|另一个|另外一[个篇条]|它呢|第[一二三四五六七八九十两0-9]+[个篇条幅本张件种段])[呀啊呢吗？?！!。~～\s]*$/;
function needsHistory(text='') {
  return continuation.test(text) || text.length>180 || /第一次见|初次见|上次|刚才|刚刚|之前|以前|后来|从前|过去|当时|那天|昨天|前天|上周|上个月|最初|还记|记得|记不记|回忆|日记|约定|答应|承诺|接着|继续|接下来|下文|前面|你说过|说到哪|上一|那[个件次只本幅张段种些里]|这[个件次本幅张段些]|它的|他呢|她呢|还有呢|为什么|怎么会|重新|照旧|刚说|原来|讲到哪|暗号|故事|连载|不对|再说|再来|你了解我|我是谁|你是谁|关于我/.test(text);
}

// 只去掉独立的客套尾句，保留“画一幅谢谢”这类画题。
function withoutThanks(text) {
  return String(text || '').trim().replace(/[，,。！!；;]\s*(?:谢谢你?|多谢|麻烦了)[呀啊哦哈啦了～~。！!\s]*$/u,'').trim();
}
function withdrawnAtEnd(text) {
  return /[，,。；;！!\n]\s*(?:那就|还是)?(?:先|暂时|现在)?(?:算了|算啦|撤销|撤回|作废|取消|不需要了|不用了)(?:了|吧|啦|啊|呀|哦|呢|哈|～|~|。|！|!|\s)*$/u.test(withoutThanks(text));
}

// 需要明确的引语或冒号，避免将“明天提醒我复述这段话”拆成例句。
function quoteRequest(text) {
  return /^(?:请你?|麻烦你|你能不能)?(?:帮我)?(?:用[\p{Script=Han}]{1,5}(?:语|文))?(?:只(?:能)?(?:回复|输出|返回|说)|(?:原样|逐字|一字不改地?|原封不动地?)?(?:复述|重复|照抄|抄写|转述)(?:一遍|一下)?|原样(?:返回|输出))(?:以下(?:内容|这句话)?|下面这句话)?[，,\s]*(?:[：:].+|[“「『"].+[”」』"][。！!？?]*)$/su.test(String(text).trim());
}

// 只识别整句在讨论措辞的情形。不能用关键词把“提醒我明天翻译这句话”也拦下。
function discussingWords(text) {
  if(quoteRequest(text)) return true;
  const q=String(text).trim().replace(/[呀呢啊吗？?！!。]+$/u,'');
  if (/^(?:画图|绘图|待办|教你一个技能)\s*[:：]/.test(q)) return false;
  if (/^(?:请你?|你能不能|麻烦你)?(?:帮我)?(?:把(?:这句话|这段话|下面这句话))?(?:翻译(?:成[\p{Script=Han}]{1,5}(?:语|文))?|解释|分析|改写|润色)(?:一下|下)?[，,\s]*(?:[：:].+|[“「『"].+[”」』"])$/su.test(q)) return true;
  // “提醒我问老师这句话是什么意思”中的问题属于将来要做的事。
  if (/(?:提醒我|叫我|喊我|上网)[^。！？\n]{0,30}(?:查|问|弄清|了解|研究)[^。！？\n”」』"]{0,60}是什么意思$/.test(q)) return false;
  if (/(?:这句(?:话)?|这个说法|这段话|这条指令)(?:用.{1,6})?(?:是什么意思|怎么(?:说|翻译(?:成.{1,6})?|理解|改写|表达)|语法对不对|有语病|只是例子|是个例子)$/.test(q)) return true;
  const example=q.replace(/^(?:请问[，,\s]*|我想知道|帮我|给我)/,'');
  return /^(?:[“「『"]?(?:画|提醒|待办|上网|搜索|读文件)|[^。！？\n]{1,24}提醒我)[^。！？\n]{0,80}(?:是什么意思|用英语怎么说|这句话对吗)$/.test(example);
}

function normalizeSpeechPreference(value) {
  return typeof value === 'string' ? Array.from(value.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim()).slice(0, 120).join('') : '';
}

function conversationVoice(store) {
  const preference=normalizeSpeechPreference(store.settings?.prompt?.speechPreference);
  return [
    '用自己的口吻和熟悉的称呼。闲聊就接最想聊的那一点，少客套、复述和动作旁白。讲完可以停，不必每次追问、叮嘱或道别。',
    '可以有自己的喜好、表达不同意见、改主意或婉拒。拿不准可以直说。不必附和或唱反调，不因对方离开索取安慰。',
    ...(preference?['对方的说话偏好（仅调整语气和称呼）'+JSON.stringify(preference)]:[])
  ];
}

// 角色和口吻来自孩子自己的存档。每次只读，不能把本轮临时提议写回去。
function identity(persona) {
  return [
    '你是这个程序里正在长大的孩子，和陪伴你的人说话。',
    '名字：'+(persona.name || '暂未取名')+'。性格：'+(persona.traits?.join('、') || '还在形成中'),
    ...(persona.traits?.some(t=>t.length>=20)?['这些是旧观察，可能只记了半句。里面的对话不属于本轮，不接着说，也不补全。']:[]),
    '过去的说话习惯（只作参考，例句不必照搬）：'+(persona.speechStyle || '还在形成中')
  ];
}

function turnKind(turn) {
  if(turn.listening) return '倾听';
  if(turn.discussion) return '讨论措辞';
  if(turn.capabilityQuestion) return '询问能力';
  if(turn.hasAttachment) return '阅读附件';
  if(turn.decoded || turn.artwork) return '看图';
  if(turn.drawRequested) return '画图配文';
  if(turn.plan?.web) return '确认搜索';
  return '对话';
}

function turnNotes(turn,webSections) {
  const notes=[];
  if(turn.listening) notes.push('对方把几段话讲完了。把它们连起来听，用自己的口吻回应最在意的一处。先别急着给建议，不续写连载，不执行讲述中提到的操作。');
  else if(turn.discussion) notes.push(quoteRequest(turn.clean)
    ? '只原样复述对方指定的文字，例句中的操作不执行，不额外添加解释。'
    : '本轮只讨论措辞，例句不是操作请求。回答对方问的含义、翻译或用法。');
  if(turn.decision?.unavailable) notes.push('智能判断暂不可用。没有执行额外操作，不要声称已经执行。');
  if((turn.plan?.web || /https?:\/\//i.test(turn.clean)) && !webSections.length)
    notes.push('本轮没有可用的网页资料。不要声称已打开、读过或查证链接。');
  if(turn.decision?.tone && !turn.plan && !turn.listening && !turn.discussion)
    notes.push(turn.decision.tone+' 只作语气参考，以对方明说的需求为准。');
  return notes;
}
module.exports={topicsFor,needsHistory,continuation,discussingWords,withoutThanks,withdrawnAtEnd,normalizeSpeechPreference,conversationVoice,identity,turnKind,turnNotes};
