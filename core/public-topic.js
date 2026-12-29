'use strict';

// 自主搜索的候选必须是短的公开话题。先检查整句，避免截短后把隐私字段误当成普通词。
function publicTopic(value,limit=40) {
  if(typeof value!=='string') return '';
  const text=value.normalize('NFKC').trim();
  if(!text || !/\p{L}/u.test(text) || text.length>limit || !/^[\p{L}\p{M}\p{N} ,。、？?·“”‘’()《》\-]+$/u.test(text)) return '';
  if(/(?:\d[ \-]*){6}|[零〇一二三四五六七八九幺]{7}|[a-z0-9]{22}|(?:sk|ghp|key|token|bearer|password|api[- ]?key)[ -]/i.test(text)) return '';
  const compact=text.replace(/ +/g,'');
  if(/电话|手机号|验证码|密码|密钥|口令|身份证|银行卡|账号|帐号|用户名|网名|昵称|姓名|地址|住址|我家|我叫|真名|家庭地址|微信|邮箱|经纬度|附近|收件人|联系人|(?:路|街|巷|弄|小区|公寓).{0,12}(?:号|栋|室|单元)/u.test(compact)) return '';
  // 过滤整句中的私人事实，空格和全角字符不能把关键词拆开。
  if(/(?:生日(?:是|在|为)|出生日期|生于|名叫|真实名字|本名|确诊|患有|患了|查出|诊疗|入院|所在学校|就读|就职于|班主任|班级|母校)|(?:我|你|他|她|爸|妈|哥|姐|弟|妹|孩子|家人|朋友|同学|老师)(?:的)?(?:生日|名为|学校|小学|中学|大学|公司|单位|校名|病情|病症|工作地点)|在.{1,18}(?:学校|小学|中学|大学|学院|幼儿园|读书|上学|上班)/u.test(compact) ||
     /\b(?:my (?:birthday|school|father|mother)|diagnosed with|born on|date of birth)\b/i.test(text)) return '';
  if(/病历|病史|诊断书|体检报告|就诊|住院号|处方单|学号|工号|车牌|护照|联系我|住在|住哪|家庭住|(?:我|你|他|她|爸|妈|朋友|同学|家人|老师|哥哥|姐姐|弟弟|妹妹)(?:的)?(?:名字|叫|住|患|得了|确诊)|(?:QQ|Q号|微信号|邮箱|手机号|电邮|wechat|email|passport)/i.test(compact) ||
     /medical record|my name is|\b(?:phone|address|mobile number|live at|contact me)\b/i.test(text)) return '';
  return text;
}
module.exports={publicTopic};
