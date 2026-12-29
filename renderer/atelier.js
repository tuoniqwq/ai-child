'use strict';
const atelier=(()=>{
  const root=$('room-atelier'),api=window.child.workshop.atelier;
  const names={world:'小世界',tree:'成长树',rhythm:'作息',movie:'放映室',gallery:'画展',music:'小调',
    travel:'旅行地图',collection:'小收藏',book:'合写一本书',seasons:'四季',doubt:'疑惑',gift:'惊喜'};
  const intro={
    world:'这里的地点和居民都来自想象。它可以慢慢续写，也可以把故事只留给自己。',
    tree:'青绿是兴趣，蓝色是追问，金色是变化，棕色是放下。树上显示最近 20 个节点。',
    rhythm:'最近四周，同一时段在不同日子主动选过的活动。下次独处时可以换个安排。',
    gallery:'它可以从最近分享的画里挑作品、取名字、写展签。选展只参考画题，不会上传图片。',
    music:'它选名字和气氛，本机谱成一段小调。两种音色都在本机合成，不使用录音。',
    travel:'把聊过的地点和学到的事印在想象群岛上。点地图放一枚图钉。位置由你决定，不使用定位。',
    collection:'它自己选的小东西，哪天不再喜欢也可以放下。',
    book:'你写一段，它可以接着写，也可以留白。一次邀请最多带最近三段，每段前 320 字。插图要单独确认。',
    seasons:'窗外是模拟的四季。花盆沿用房间里那一株，翻看季节不会改变它的生长进度。',
    doubt:'有些事情可以暂时没想明白。这里记的是它的疑问和后来形成的看法，未经事实核实。',
    gift:'只有它决定送出的礼物才会出现在这里。拆开不需要回礼。'
  };
  const inviteLabels={world:'邀请它写一页',gallery:'邀请它选一幅',music:'邀请它作曲',collection:'问问它想收藏什么',
    book:'轮到它写',doubt:'听听它的想法',gift:'邀请它做份小礼物'};
  let session,kind='world',busy=false,visible=()=>false,data,limit=12;
  const draft={book:{},travel:{}};
  function el(tag,text,css){
    const n=document.createElement(tag);if(text!==undefined)n.textContent=text;
    if(css)n.className=css;return n;
  }
  const note=t=>el('p',t,'atelier-note');
  const date=r=>new Date(r.time).toLocaleDateString('zh-CN');
  const tell=text=>{$('workshop-status').textContent=text;};
  function button(text,fn){
    const b=el('button',text,'mini');b.type='button';
    b.onclick=()=>Promise.resolve().then(fn).catch(e=>tell(friendlyError(e)));return b;
  }
  function line(...items){const row=el('div',undefined,'workshop-row');row.append(...items);return row;}
  function card(title,info) {
    const c=el('article',undefined,'wish-card');if(title)c.append(el('strong',title));
    if(info)c.append(note(info));root.append(c);return c;
  }
  function input(key,placeholder,max,area=false) {
    const box=el(area?'textarea':'input'),item=draft[kind];
    box.value=item[key]||'';box.placeholder=placeholder;box.maxLength=max;
    box.setAttribute('aria-label',placeholder);
    if(area)box.rows=4;
    box.oninput=()=>{item[key]=box.value;};
    return box;
  }
  function paper(height,label){
    const c=el('canvas');c.width=240;c.height=height;c.setAttribute('aria-label',label);return c;
  }
  function leave(){
    atelierMedia.stop();
    if(session)api('leave',{},session).catch(()=>{});
    session=null;busy=false;visible=()=>false;root.replaceChildren();
  }
  async function enter(active,section=kind) {
    leave();visible=active;kind=section;limit=12;
    const id=session=crypto.randomUUID();
    const view=await api('enter',{},id);
    if(visible() && id===session){data=view;render();}
  }
  async function run(action,value={}){
    if(busy || !visible())return;
    if(action==='invite' && kind==='book' && (draft.book.title?.trim() || draft.book.text?.trim())){
      tell('有一段还没保存。请先保存或清空草稿，再邀请它接着写。');
      return;
    }
    const id=session;
    busy=true;root.setAttribute('aria-busy','true');
    const controls=[...root.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)')];
    for(const n of controls)if(!n.dataset.kind && !n.dataset.pause)n.disabled=true;
    tell(['invite','frame','illustrate'].includes(action)?'等待确认和回应…':'');
    try{
      const result=await api(action,{rev:data.rev,...value},id);
      if(id!==session || !visible())return;
      if(result.cancelled){tell('这次没有继续。');return;}
      if(action==='frame'){tell('');return result;}
      if(action==='page'||action==='pin')draft[kind]={};
      data=result;render();tell(result.notice||'');
      return result;
    }catch(e){if(id===session&&visible())tell(friendlyError(e));}
    finally{
      if(id===session){busy=false;root.removeAttribute('aria-busy');for(const n of controls)n.disabled=false;}
    }
  }
  function picture(c,rel) {
    const b=button('',()=>openImageModal(img.src,rel)),img=el('img');img.alt='查看原画';b.classList.add('atelier-art');
    b.disabled=true;b.append(img);c.append(b);
    window.child.readImage(rel,{thumb:true}).then(r=>{
      if(!b.isConnected)return;
      if(!r.ok)throw Error();
      img.src=r.dataUrl;b.disabled=false;
    }).catch(()=>{img.alt='原画暂时读不到';});
  }
  function music(c,r) {
    const score=line();score.classList.add('atelier-score');
    for(const n of r.notes){const bar=el('i');bar.style.height=(n+4)+'px';score.append(bar);}
    c.append(score);
    const keys=line();
    for(const hum of [false,true]){
      const b=button(hum?'哼唱音色':'琴音',()=>atelierMedia.play(r,b,hum));keys.append(b);
    }
    c.append(keys);
  }
  function map(c,rows) {
    const d=draft.travel,canvas=paper(112,'想象群岛，选择图钉位置');
    canvas.className='atelier-map';
    const point=d.point||{x:50,y:50},marker=note('');
    function update(){
      d.point=point;atelierMedia.islands(canvas,rows,point);
      marker.textContent='图钉位置 '+point.x+' / '+point.y;
    }
    canvas.tabIndex=0;
    canvas.onclick=e=>{
      const rect=canvas.getBoundingClientRect();
      const pos=(n,size)=>Math.max(0,Math.min(100,Math.round(100*(n-6)/(size-12))));
      point.x=pos((e.clientX-rect.left)*240/rect.width,240);point.y=pos((e.clientY-rect.top)*112/rect.height,112);update();
    };
    canvas.onkeydown=e=>{
      const step={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,1],ArrowUp:[0,-1]}[e.key];
      if(!step)return;e.preventDefault();
      point.x=Math.max(0,Math.min(100,point.x+step[0]));point.y=Math.max(0,Math.min(100,point.y+step[1]));update();
    };
    update();
    const title=input('title','这站叫什么？',50);
    c.append(canvas,marker);
    if(data.stops.length){
      const select=el('select');
      select.setAttribute('aria-label','最近聊过的地点或话题');
      select.add(new Option('最近聊过的地点或话题',''));
      for(const name of data.stops)select.add(new Option(name,name));
      select.onchange=()=>{
        if(select.value && (!title.value || confirm('替换这站的名字？')))title.value=d.title=select.value;
        select.value='';
      };
      c.append(select);
    }
    c.append(title,input('text','记下我们聊过的事',800,true),
      button('在这里落一枚图钉',()=>run('pin',{...point,title:d.title,text:d.text})));
  }
  function seasons(c) {
    const p=data.plant,canvas=paper(150,'四季窗景'),tabs=line(),caption=note('');
    const labels=['冬','春','夏','秋'];
    function draw(i) {
      const at=new Date();
      if(i!==null)at.setMonth(i*3,15);
      const season=Math.floor(((at.getMonth()+1)%12)/3);
      const ctx=canvas.getContext('2d'),rect=(color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
      const weather=roomWeather(at,i===null?data.weather:'season'),light=roomLight(at);
      houseArt.base(ctx,rect,'yard',houseArt.style('yard'),light,at,weather);
      drawRoomLight(ctx,rect,light);
      caption.textContent=(i===null?'此刻 · ':'预览 · ')+labels[season]+' · '+light.label+' · '+({rain:'雨',snow:'雪',clear:'晴'})[weather];
      [...tabs.children].forEach((b,j)=>b.setAttribute('aria-pressed',String(j===(i===null?0:i+1))));
    }
    tabs.append(button('此刻',()=>draw(null)),...labels.map((s,i)=>button(s,()=>draw(i))));
    c.append(canvas,tabs,caption,note(p?p.name+' · '+p.label+' · 第 '+(p.days+1)+' 天 · '+(p.wateredToday?'今天浇过水':'今天还没浇水'):'还没有种下植物，可以在小花盆里选一株。'));
    draw(null);
  }
  function showEntry(r) {
    if(r.kind==='gift' && !r.opened){
      card('有一份未拆的惊喜',date(r)).append(button('拆开看看',()=>run('open',{id:r.id})));return;
    }
    const c=card(r.title||r.type||'无题');
    if(kind==='travel'){
      const locate=button('在地图上看',()=>{
        const canvas=root.querySelector('.atelier-map');
        atelierMedia.islands(canvas,data.rows.filter(row=>row.kind==='travel'),draft.travel.point,r);
        canvas.focus();
        canvas.scrollIntoView({block:'nearest'});
        tell('已标亮「'+r.title+'」，待放置的图钉位置不变。');
      });
      c.append(locate);
    }
    const tags=[date(r),r.author==='user'?'你写的':r.author==='child'?'它写的':'',r.place,r.resident,r.mood,r.rested?'已放下':'',
      r.countDays>1?r.countDays+' 个不同的日子':'',r.from?'从「'+r.from+'」想到':''].filter(Boolean);
    c.append(el('small',tags.join(' · ')));
    if(r.image)picture(c,r.image);
    c.append(note(r.text));
    if(r.steps)for(const t of r.steps)c.append(note('↳ '+t));
    if(r.answer)c.append(note('后来的想法 · '+r.answer));
    if(kind==='music')music(c,r);
    if(kind==='book' && r.art && !r.image)c.append(button('画插图 · '+r.art,()=>run('illustrate',{id:r.id})));
    if(['travel','book','gallery'].includes(kind))c.append(button(kind==='gallery'?'撤下展签':'删除这一页',()=>{
      if(confirm('从这里移除这条记录？原画会保留。'))return run('remove',{id:r.id});
    }));
  }
  function render(){
    atelierMedia.stop();root.replaceChildren();root.removeAttribute('aria-busy');
    document.querySelector('[data-room=atelier]').textContent=data.unread?'创作间 · 有礼物':'创作间';
    const tabs=el('nav',undefined,'atelier-tabs');tabs.setAttribute('aria-label','创作间');
    for(const [key,name] of Object.entries(names)){
      const unread=key==='gift' && data.unread;
      const b=button(name+(unread?' •':''),()=>{tell('');return enter(visible,key);});
      b.dataset.kind=key;b.setAttribute('aria-pressed',String(kind===key));tabs.append(b);
    }
    root.append(tabs);
    const paused=data.paused.includes(kind),head=card(),bar=line(el('strong',names[kind]));
    const section=kind;
    const toggle=button(paused?'恢复':'暂停',async()=>{
      if(busy)await enter(visible,section);
      if(section===kind && visible())return run('pause',{kind:section,paused:!paused});
    });toggle.dataset.pause='1';
    bar.append(button('刷新',()=>enter(visible,kind)),toggle);head.append(bar);
    if(paused){head.append(note('这一页已暂停，已有记录会保留。'));return;}
    if(intro[kind])head.append(note(intro[kind]));
    if(kind==='world' && data.resting)head.append(note('它暂时放下了这个世界，可以自己决定何时重拾。'));
    if(kind==='movie'){atelierMedia.movie(head,{el,button,note,run,tell,vision:data.vision&&data.growth});
      if(!data.growth)head.append(note('邀请它看画面需要开启性格成长。'));return;}
    const rows=data.rows.filter(r=>r.kind===kind);
    if(kind==='tree'){
      const tree=paper(96,'兴趣与追问的成长树');atelierMedia.branches(tree,data.tree);head.append(tree);
      rows.push(...data.tree);
    }
    if(kind==='rhythm'){
      for(const h of data.rhythm){
        const meter=el('progress');meter.max=28;meter.value=h.days;
        head.append(line(el('small',h.slot+' · '+h.name+' · '+h.days+' 天'),meter));
      }
      if(!data.rhythm.length)head.append(note('开启小屋和成长增强后，等它在不同日子作出相似选择。'));return;
    }
    if(kind==='travel')map(head,rows);
    if(kind==='seasons'){seasons(head);return;}
    if(kind==='book')head.append(input('title','小标题（可选）',50),input('text','写下这一段，先保存在本机',800,true),
      button('保存我的一段',()=>run('page',{...draft.book})));
    if(inviteLabels[kind]){
      const invite=button(inviteLabels[kind],()=>run('invite',{kind}));head.append(invite);
      invite.disabled=!data.growth || (kind==='gallery'&&!data.works);
      if(!data.growth)head.append(note('邀请创作需要开启陪伴增强里的性格成长。'));
      else if(kind==='gallery'&&!data.works)head.append(note('最近的聊天里没有还未参展的新画。'));
      else if(kind!=='book')head.append(el('small',data.proactive?'它也能在独处时自己选择，随时可以停下。':'主动联系已关，只在邀请时创作。'));
    }
    if(!rows.length)head.append(note('这一页还空着。'));
    if(kind==='book') {
      const volume=rows.slice(-limit);
      if(rows.length>limit)head.append(button('翻看前面的书页',more));
      volume.forEach(showEntry);
    }else{
      rows.slice(-limit).reverse().forEach(showEntry);
      if(rows.length>limit)root.append(button('再看一些',more));
    }
    function more(){limit+=12;render();}
  }
  return {enter,leave,idle:()=>!busy && !Object.values(draft).some(d=>d.text||d.title)};
})();
