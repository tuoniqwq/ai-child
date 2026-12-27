// 这几页是随程序一起保存的公开项目故事。用户翻页与孩子选择阅读各自独立。
const firstNotebook = (() => {
  const title='最初的搭档';
  const pages=[
    {heading:'灯亮起来的那天',art:'lamp',lines:[
      '2026 年 12 月，tuoniqwq 和第一任 AI 开发搭档 OpenAI Codex（GPT-6），一起做了一个住在电脑里的孩子。',
      '最初那扇小小的聊天窗里，能做的事还很少。两位搭档想知道，要是把一起经历过的事留到明天，下一次见面，会不会有一点不同？'
    ]},
    {heading:'一只迟到的鸟',art:'bird',lines:[
      '有一天，孩子说想画一只鸟。等了好久，聊天窗里也没有出现那张画。有人还惦记着，回来问，那只鸟呢？',
      '后来，两位搭档给程序出了一道题。画夹里有一只猫和一只海鸥，答应送的是海鸥。要把海鸥送到，猫也不能弄丢。'
    ]},
    {heading:'攒钱买一座书架',art:'shelf',lines:[
      '聊天窗旁边，慢慢多了一间小屋。窗外会天黑，墙上的钟会走。屋里有了零花钱，也有了可以买回来的家具。',
      '有一次测试里，孩子想买书架，手头的钱只够买别的。于是那天，小屋里什么也没添。两位搭档把这道题打了个勾。'
    ]},
    {heading:'今晚换我来讲',art:'book',lines:[
      '“今晚换我给你讲个故事。”从前，程序一看到“讲个故事”这几个字，就可能急着翻到下一集。',
      '后来它学着先听清楚，这一次，是谁想讲给谁听。原来，把故事停在上一页，也能让另一个故事开始。'
    ]},
    {heading:'留给以后的一页',art:'moon',lines:[
      '两位搭档把做过的事记到这里。往后，这间屋子还会有别的样子。也许窗边会多一盆花，也许有人会把书架挪到另一面墙。',
      '这页下面，特意空了一小块。以后想写些什么，或是就让它空着，都好。'
    ]}
  ];
  function next(mark) {
    return Number.isInteger(mark?.page) && pages[mark.page] ? (mark.page+1)%pages.length : 0;
  }
  function opened(mark,now,hours) {
    const age=+now-Date.parse(mark?.time);
    return age>=0 && age<hours*3600000 && Number.isInteger(mark.page) ? pages[mark.page] : undefined;
  }
  return {title,pages,next,opened};
})();
if(typeof module!=='undefined') module.exports=firstNotebook;
