// 本地手记和相册只展示已保存的事件，打开页面不触发聊天、浇水或购买。
const journal=(()=>{
  function element(tag,text,css) {
    const el=document.createElement(tag);
    el.textContent=text;
    if(css) el.className=css;
    return el;
  }
  const dateLabel=time=>new Date(time).toLocaleDateString('zh-CN',{month:'long',day:'numeric'});
  const water=$('auto-water');
  let lifeTurn=0, saving=false;
  async function showLife(current) {
    const turn=++lifeTurn;
    water.disabled=true;
    const data=await window.child.workshop.living();
    if(!current() || turn!==lifeTurn) return;
    const now=new Date(data.now), latest=data.recent[0];
    const active=latest && +now-Date.parse(latest.time)<30*60000 && roomSleeping(now)===roomSleeping(new Date(latest.time));
    $('living-date').textContent=dateLabel(now)+' · 小屋生活';
    $('living-now').textContent=!data.roomOn?'自主生活已关闭':active?latest.text:'还没有新的活动';
    $('room-living').classList.toggle('night',roomTime(now).night);
    if(!saving) {
      water.checked=data.autoWater;
      water.disabled=false;
    }
    $('care-hint').textContent=data.roomOn?'程序运行时，早上 7 点到晚上 9 点看土补水，一天最多一次。土湿、露天淋雨或花期结束就不浇。':
      '需要先在「设置 → 陪伴增强」开启房间自主生活。关闭期间不会自动浇水。';
    const results=$('daily-results');
    results.replaceChildren(...data.results.map(text=>element('span',text)));
    if(!data.results.length) results.textContent='今天还没有记录。';
    const pages=$('growing-pages');
    pages.replaceChildren();
    for(const item of data.growth || []) {
      const row=element('article','','growth-page');
      row.append(element('small',item.label),element('div',item.text));
      for(const note of item.notes || []) row.append(element('p',note));
      pages.append(row);
    }
    $('growing-notes').hidden=!pages.childElementCount;
    const list=$('interest-list');
    list.replaceChildren();
    if(!data.interests.length) list.textContent=data.interestOn?'等它慢慢发现喜欢的事。':'可在陪伴增强里打开「兴趣与收藏」。';
    for(const item of data.interests) {
      const row=element('article','','interest-row');
      row.append(element('span',item.text),element('small',dateLabel(item.first)+' 起 · '+(item.rested?'已经放下，留作回忆':'在 '+item.countDays+' 天的手记里出现过')));
      if(item.memory) row.append(element('p','想起了：'+item.memory));
      list.append(row);
    }
    const log=$('activity-list');
    log.replaceChildren();
    if(!latest) log.textContent='小屋有了动静，就会记在这里。';
    for(const item of data.recent) {
      const row=element('div','','activity-row');
      row.append(element('time',fmtTime(item.time)),element('span',item.text));
      log.append(row);
    }
  }

  water.addEventListener('change',async()=>{
    if(saving) return;
    saving=true;
    water.disabled=true;
    const next=water.checked;
    try {
      water.checked=await window.child.workshop.autoWater(next);
    } catch(e) {
      water.checked=!next;
      $('care-hint').textContent=friendlyError(e);
    } finally {saving=false;water.disabled=false;}
  });

  const list=$('album-list'), month=$('album-month'), kind=$('album-kind');
  let records=[], page=0, request=0, warning='';
  const size=12;
  const labels={art:'它的画',together:'一起画',moment:'纪念日',diary:'日记'};
  function clearPage() {
    for(const el of list.querySelectorAll('[data-rel]')) thumbObserver?.unobserve(el);
    list.replaceChildren();
    list.scrollTop=0;
  }
  function tab(album) {
    $('growth-time').setAttribute('aria-pressed',String(!album));
    $('growth-album').setAttribute('aria-pressed',String(album));
    $('growth-events').classList.toggle('hidden',album);
    $('album').classList.toggle('hidden',!album);
  }
  function closeAlbum() {
    request++;
    tab(false);
    records=[];
    warning='';
    clearPage();
    month.replaceChildren();
  }
  function drawPage(index) {
    clearPage();
    const matches=records.filter(r=>(!month.value || r.date.startsWith(month.value)) && (!kind.value || r.kind===kind.value));
    const pages=Math.ceil(matches.length/size);
    page=Math.max(0,Math.min(index,pages-1));
    $('album-status').textContent=warning || (matches.length?matches.length+' 条回忆 · 只在本机查看':records.length?'这个月份还没有这一类记录。':'画一幅画，或在小花盆种下一颗种子吧。');
    $('album-page').textContent=pages?(page+1)+' / '+pages:'';
    $('album-prev').disabled=page===0;
    $('album-next').disabled=page+1>=pages;
    for(const record of matches.slice(page*size,(page+1)*size)) {
      const card=element('article','','keepsake '+record.kind);
      if(record.image) {
        const holder=element('div','正在载入…','album-picture');
        holder.dataset.rel=record.image;
        holder.dataset.alt=record.title;
        card.append(holder);
        if(thumbObserver) thumbObserver.observe(holder);
        else loadThumbInto(holder,record.image);
      }
      card.append(element('small',labels[record.kind]+' · '+record.date),element('strong',record.title));
      if(record.detail) card.append(element('p',record.detail));
      list.append(card);
    }
  }
  $('growth-time').onclick=closeAlbum;
  $('growth-album').onclick=async()=>{
    closeAlbum();
    const id=request;
    tab(true);
    kind.value='';
    month.add(new Option('全部月份',''));
    warning='正在翻找过去的日子…';
    drawPage(0);
    try {
      const data=await window.child.growthAlbum();
      if(id!==request) return;
      records=data.cards;
      warning=data.warning;
      for(const key of new Set(records.map(entry=>entry.date.slice(0,7)))) month.add(new Option(key,key));
    } catch(e) {
      if(id!==request) return;
      warning=friendlyError(e);
    }
    drawPage(0);
  };
  month.onchange=kind.onchange=()=>drawPage(0);
  $('album-prev').onclick=()=>drawPage(page-1);
  $('album-next').onclick=()=>drawPage(page+1);
  return {showLife,closeAlbum};
})();
