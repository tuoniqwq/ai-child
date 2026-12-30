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

module.exports={decision};
