// 画面和对话共用小屋的插画时段，与真实天气、日出日落无关。
function roomTime(now) {
  const hour = now.getHours() + now.getMinutes() / 60;
  const night = hour < 5 || hour >= 19;
  return {hour, night, label:night ? '星夜' : hour < 8 ? '晨光' : hour < 17 ? '白昼' : '晚霞'};
}

// 小屋作息与窗外的明暗分开。晚霞过后，孩子仍可以读一会儿书。
function roomSleeping(now) {
  return now.getHours()<6 || now.getHours()>=23;
}

function roomWeather(now,mode='season') {
  if(mode!=='season') return mode;
  const day=Math.floor(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())/86400000);
  return (day*17+Math.floor(now.getHours()/6))%7<2 ?
    ([11,0,1].includes(now.getMonth())?'snow':'rain'):'clear';
}
if (typeof module !== 'undefined') module.exports = {roomTime,roomWeather,roomSleeping};
