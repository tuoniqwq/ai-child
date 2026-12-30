'use strict';
// 固定的虚构家庭与聊天记录。用于比较相同输入下组装出的请求，不读取用户数据。
module.exports=function fixture(s,now) {
  const when=i=>new Date(+now-i*60000).toISOString();
  s.settings.prompt={maxChars:3600,windowChars:2000};
  s.settings.avatar={enabled:true,style:'pixel',expressionMode:'api'};
  s.settings.image.enabled=true;s.settings.image.drawMode='pixel';s.settings.web.enabled=true;
  s.settings.intent=Object.fromEntries('reminder drawing web file memory outreach promise time room emotion'.split(' ').map(k=>[k,true]));
  s.settings.comfort={enabled:true,mode:'free',limited:true,budget:150000,
    flags:Object.fromEntries('recall thought outreach detail review mood interest room dream polish growth canvas'.split(' ').map(k=>[k,true]))};
  s.persona={name:'小榛',traits:['好奇','有主见'],speechStyle:'喜欢说短句，叫对方阿禾。',selfNote:'喜欢慢慢观察，不喜欢被催。喜欢慢慢观察，不喜欢被催。想学会分辨不同的鸟叫。'};
  const topics='雨伞 木桥 车站 书架 玻璃杯 小花园 野餐 看展 蛋糕 夜市 枫叶 风筝 台灯 雪花 石子 贝壳 铅笔 松树 风铃 明信片'.split(' ');
  s.history.messages=topics.flatMap((word,i)=>[
    {role:'user',content:'放学路上看见了'+word+'，让我想起一件有趣的事，下次讲给你听。',time:when(40-i*2)},
    {role:'assistant',content:'说到'+word+'，我有点好奇你是在哪里看见的。今天我把窗边那叠纸重新理了一遍，找到几张压在下面的旧书签。最小的那张上面有一颗星星，我把它夹在没读完的那本书里了。',time:when(39-i*2)}
  ]);
  s.profile.notes=['习惯被叫阿禾',...topics.slice(0,11).map(k=>'有一次在散步时提到'+k+'，那天沿着小河走了很远。')];
  s.memory.facts=topics.map((k,i)=>({importance:4,time:when(60+i),source:'taught',content:'之前在旧笔记里记过'+k+'，那是一次周末出门时想要画下来的东西。'}));
  s.memory.facts.push({importance:1,source:'confirmed',content:'那只纸船叫晚星。'});
  s.memory.summary=topics.map(k=>'那时聊过'+k+'，也在想怎么把沿路的风景都画到一张长长的纸上。').join('');
  s.recentDiaries=()=>topics.slice(0,3).map((k,i)=>({date:'2026-12-2'+i,title:k,content:'日记里画了一幅'+k+'。傍晚把给窗边的花浇水的事情做完了。后来想找一首诗读，书还搁在窗台上。'}));
  s.emotion.lastInteraction=when(1);
};
