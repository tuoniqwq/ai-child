// 这扇窗只读内置文字。手动翻页不改孩子的书签，也不走聊天或阅读 IPC。
(() => {
  const dialog=$('keepsake');
  const pages=firstNotebook.pages;
  let page=0,fromAbout=false;
  function open(about) {
    fromAbout=about;
    show(about ? -1 : 0);
    dialog.showModal();
  }
  function show(index) {
    page=index;
    const about=page<0;
    const entry=pages[page];
    dialog.classList.toggle('on-paper',!about);
    $('keepsake-title').textContent=about?'关于 AI 孩子':firstNotebook.title;
    $('about-story').hidden=!about;
    $('notebook-page').hidden=about;
    $('notebook-nav').hidden=about;
    if(!about) {
      const title=document.createElement('h3');
      title.textContent=entry.heading;
      const lines=entry.lines.map(text=>{
        const p=document.createElement('p');
        p.textContent=text;
        return p;
      });
      $('notebook-page').replaceChildren(title,...lines);
      $('notebook-prev').textContent=page===0 && fromAbout?'‹ 关于':'‹ 上一页';
      $('notebook-prev').disabled=page===0 && !fromAbout;
      $('notebook-next').textContent=page===pages.length-1?'合上':'下一页 ›';
      $('notebook-number').textContent=String(page+1).padStart(2,'0')+' / '+String(pages.length).padStart(2,'0');
    }
    drawScene(entry?.art);
    $('keepsake-body').scrollTop=0;
  }
  function forward() {
    if(page===pages.length-1) dialog.close();
    else show(page+1);
  }
  function back() {
    if(page>0 || (page===0 && fromAbout)) show(page-1);
    if(page<0) $('about-read').focus({preventScroll:true});
    else if($('notebook-prev').disabled) $('notebook-next').focus();
  }
  $('about-open').onclick=()=>open(true);
  $('notebook-link').onclick=$('room-notebook').onclick=()=>open(false);
  $('keepsake-close').onclick=()=>dialog.close();
  $('about-read').onclick=()=>{ show(0); $('notebook-next').focus(); };
  $('notebook-prev').onclick=back;
  $('notebook-next').onclick=forward;
  // 先于小屋和设置的快捷键接住 Esc，保留底下尚未保存的设置。
  window.addEventListener('keydown',event=>{
    if(!dialog.open || !['Escape','ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if(event.key==='Escape') dialog.close();
    else if(event.key==='ArrowRight') forward();
    else if(page>=0) back();
  },true);

  // 192 × 54 的窗景，翻页时才重画。小鸟、台灯和书架来自笔记里的几个片段。
  function drawScene(art) {
    const ctx=$('keepsake-art').getContext('2d');
    const r=(color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
    const gold='#ffdb8d',ink='#27273f',cream='#fff0bc';
    const morning=art==='bird'||art==='shelf';
    const sky=morning?['#54869d','#7ea7b3','#b3c6bc','#efd7ac','#ffdc95']:
      ['#272842','#373657','#55517b','#9f7185','#e8a37a'];
    sky.forEach((c,i)=>r(c,0,i*8,192,9));
    for(const [x,y] of [[9,12],[68,6],[83,19],[133,9],[103,13],[159,19],[183,6],[126,23],[78,12]]) {
      r(cream,x,y,1,1);
      if(x===103 || x===68) { r(cream,x-1,y,3,1); r(cream,x,y-1,1,3); }
    }
    for(let i=-6;i<=6;i++) {
      const width=Math.round(Math.sqrt(38-i*i));
      r(cream,149-width,12+i,2*width+1,1);
      if(!morning && i<=3) {
        const shade=Math.floor(Math.sqrt(Math.max(0,36-(i+2)**2)));
        r(sky[Math.floor((12+i)/8)],153-shade,12+i,2*shade+1,1);
      }
    }
    for(let x=0;x<192;x+=2) {
      const h=Math.round(31+4*Math.sin(x/12)+3*Math.cos(x/7));
      r(morning?'#608387':'#514866',x,h,2,42-h);
      const ridge=Math.round(35+3*Math.cos(x/11));
      r(morning?'#35595f':'#353650',x,ridge,2,42-ridge);
    }
    for(const x of [0,13,58,119,129,169,181,190]) {
      const y=20+x%13;
      for(let row=0;row<3;row++) for(let j=0;j<5;j++) {
        const w=j+row;
        r(ink,x-w,y+row*4+j,1+2*w,1);
      }
      r(ink,x-1,y+10,3,10);
    }
    for(const x of [74,84,98,107,139,152]) {
      const y=33+x%4;
      r(ink,x,y,8,10);r(ink,x+2,y-2,4,2);
      r(gold,x+2,y+2,2,2);r('#de9975',x+5,y+2,1,2);
    }
    r('#50384b',0,41,192,13);r('#ce8860',0,41,192,2);r('#8b5553',0,43,192,7);
    r('#d18a67',10,47,48,1);r('#b5735c',112,45,70,1);
    // 窗边的老台灯。
    r(ink,18,44,35,2);r('#c5834c',32,21,4,22);r('#ffc477',33,24,1,17);
    r('#ecae62',24,41,20,2);r(gold,27,40,14,1);
    r(ink,32,7,4,4);
    for(let i=0;i<13;i++){
      const d=i>>1;
      r('#cf7246',25-d,10+i,18+d*2,1);
      r('#ffc473',27-d,10+i,13+d*2,1);
      r('#ffe29a',29-(d>>1),10+i,6+d,1);
    }
    r(cream,19,22,30,2);r(gold,31,24,6,2);
    if(art==='shelf') {
      r(ink,108,11,48,33);
      for(const y of [14,29]) {
        for(let i=0;i<9;i++){
          const h=8+(i*3+y)%5;
          r(['#c87966','#47877b','#e5b578','#8397b8'][i%4],110+i*5,y+12-h,4,h);
          r(cream,111+i*5,y+9,2,1);
        }
        r('#a96b52',106,y+12,52,2);
      }
    }
    // 纸页与红书签。
    const x=art==='book'?91:70;
    r(ink,x-24,47,49,2);r('#3f8274',x-23,44,47,3);
    for(let i=0;i<22;i++) {
      const y=37+Math.max(0,3-(i>>1));
      r(cream,x-i,y,1,45-y);r('#f7cd8d',x+i,y,1,45-y);
    }
    r('#c45646',x+5,42,2,8);r('#c39770',x-16,40,8,1);r('#c39770',x-16,42,12,1);
    if(art!=='shelf' && art!=='moon') {
      const b=art==='bird'?111:137;
      r(ink,b-8,45,22,1);r('#eb9d52',b-4,41,2,4);r('#eb9d52',b+2,41,2,4);
      r('#57889c',b-6,31,14,11);r('#85bac1',b-8,26,11,10);r('#85bac1',b-6,24,7,3);
      r('#f9eac3',b-8,32,8,8);r('#f9eac3',b-5,39,9,3);
      r('#f7b550',b-12,31,4,2);r(ink,b-6,28,2,2);r('#385671',b,33,9,5);
      r('#618da5',b+5,36,9,3);r('#add4d0',b+1,33,6,1);
    }
  }
})();
