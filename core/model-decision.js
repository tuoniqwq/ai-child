'use strict';
// 只有完整的单个对象才表示决定，拒绝语句中的示例不代表授权。
function decision(reply){
  const raw=String(reply||'').trim();
  const fenced=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  try{
    const value=JSON.parse(fenced?fenced[1]:raw);
    if(value && typeof value==='object' && !Array.isArray(value))return value;
  }catch{ /* 没有结构化决定，保持原样 */ }
  return null;
}

function silentReply(value) {
  // 只接受整条控制词，允许模型加引号或 Markdown，不吞掉解释这个词的正常句子。
  return /^[“「『（(\["'*_\x60\s]*(?:SILENT|false|null)[”」』）)\]"'*_\x60。.!！…\s]*$/iu.test(String(value || ''));
}

module.exports={decision,silentReply};
