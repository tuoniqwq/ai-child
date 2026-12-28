'use strict';

// 自主搜索的候选必须是短的公开话题。先检查整句，避免截短后把隐私字段误当成普通词。
function publicTopic(value,limit=40) {
  if(typeof value!=='string') return '';
  const text=value.normalize('NFKC').trim();
  if(!text || !/\p{L}/u.test(text) || text.length>limit || !/^[\p{L}\p{M}\p{N} ，。、？?·“”‘’()《》\-]+$/u.test(text)) return '';
  if(/(?:\d[ \-]*){6}|[零〇一二三四五六七八九幺]{7}|[a-z0-9]{22}|(?:sk|ghp|key|token|bearer|password|api[- ]?key)[ -]/i.test(text)) return '';
  if(/电话|手机号|验证码|密码|密钥|口令|身份证|银行卡|账号|帐号|用户名|网名|昵称|姓名|地址|住址|我家|我叫|真名|家庭地址|微信|邮箱|经纬度|附近|收件人|联系人|(?:路|街|巷|弄|小区|公寓).{0,12}(?:号|栋|室|单元)/u.test(text)) return '';
  return text;
}
module.exports={publicTopic};
