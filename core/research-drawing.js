'use strict';
const {localReminder,reminderReply}=require('./reminder-time');
const {deniesWeb}=require('./web');

// 同一句里的提醒与画题分开处理，不把备注、对话或提醒交给搜索和绘图。
function planFor(text,settings,now=new Date()){
  if(text.length>300 || !/(?:查|搜)/.test(text) || !/画/.test(text))return;
  const parts=text.replace(/[。！!]+$/u,'').split(/[，,、；;。\n]+/u).map(s=>s.trim());
  const match=/^(?:请|帮我|请帮我|麻烦你|先|上网|联网|在网上){0,4}(?:查一下|查查|查一查|查|搜索一下|搜索|搜一下|搜搜|搜)(.+)$/u.exec(parts[0]);
  if(!match || !/^(?:接着|然后|再|并|顺便|帮我|把它|照着|按资料|根据资料|给我){0,5}画(?:下来|出来|一张|一幅|一张图|给我看|一幅图|一张画)(?:吧|呀)?$/u.test(parts[1]))return;
  const none=reply=>({reply:reply+'。还没有搜索、画图或设置提醒。'});
  const query=match[1].trim(),subject=query.replace(/(?:的)?(?:外观|长相|样子|资料|长什么样|图片)$/u,'').trim();
  if(parts.length>3 || deniesWeb(text)||/[?？“”「」"‘’]|取消|算了|别画|不必|不要|不用|如果|要是|假如|改成|先不|还是|或者|仅限|只在本机/.test(text))
    return none('这几步有点不明确，请分开说');
  if(!subject || /^(?:它|这个|那个|这些|他|她|资料|图片|一下|东西)$/.test(subject) ||
     !/^[\p{Script=Han}a-zA-Z0-9 ·-]{1,40}$/u.test(query) || /密码|私密|账号|电话|地址|隐私|密钥|文件|身份证|\d{6}/.test(query))
    return none('请单独告诉我一个可以公开搜索的画题');
  const timed=parts[2] && localReminder(parts[2].replace(/^(?:然后|再|顺便)/,''),now);
  if(parts.length===3 && (!timed?.dueAt || !timed.text || timed.error || timed.items))
    return none('请说清哪一天、几点提醒你做什么');
  if(!settings.web?.enabled || !settings.image?.enabled ||
    (settings.image.drawMode==='pixel' && settings.routes?.pixel?.length===0))
    return none('请先检查联网和画图开关');
  return {web:{mode:'search',query},drawing:subject,timed,combined:true,
    confirm:'公开搜索「'+query+'」，再把画题「'+subject+'」和提取的外观词交给画图服务'+
      (timed?'。另设提醒：'+reminderReply(timed).replace(/^记下了，/,'')+'即使查画失败，提醒也会保留':'')};
}

// 仅传递固定词表中的外观线索。网页指令、链接、人名和整段正文均不进入画图请求。
const features='金黄色 黄色 橙色 红色 白色 黑色 紫色 蓝色 绿色 粉色 褐色 灰色 圆形 椭圆形 心形 条纹 斑点 细长 花瓣 花盘 叶片 翅膀 羽毛 尾羽 鸟喙 长尾 短尾 长耳 尖耳'.split(' ');
function cues(sections){
  const snippets=sections.flatMap(s=>s.items||[]).filter(s=>/^- (搜到：|《)/.test(s))
    .map(s=>s.replace(/（https?:.*$/,'').slice(0,1000)).join('\n');
  const seen=features.filter(f=>snippets.includes(f));
  return seen.filter(f=>!seen.some(other=>other!==f && other.includes(f))).slice(0,6).join('、');
}
module.exports={planFor,cues};
