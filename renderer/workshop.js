(() => {
  const api = window.child.workshop;
  const modal = $('workshop-modal');
  const status = $('workshop-status');
  let activeTab = 'wishes', revision = 0, priorFocus = null;
  const visible = () => !modal.classList.contains('hidden');
  const currentTab = (turn, name) => turn === revision && visible() && activeTab === name;

  function tell(text) { status.textContent = text; }

  function control(label, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'mini';
    el.textContent = label;
    el.addEventListener('click', onClick);
    return el;
  }

  async function show(name, original) {
    if(activeTab==='atelier')atelier.leave();
    clearTimeout(roomTimer);
    house.leave();
    const wasOpen = visible();
    if (!wasOpen) priorFocus = document.activeElement;
    openModal('workshop-modal');
    activeTab = name;
    const turn = ++revision;
    const story=name==='story';
    $('workshop-title').textContent=story?'我们的故事':'小屋';
    $('story-back').classList.toggle('hidden',!story);
    modal.querySelector('.workshop-tabs').classList.toggle('hidden',story);
    modal.querySelector('[data-room=story]').classList.toggle('hidden',story);
    if(story) $('story-back').focus();
    if(!story && name!=='atelier') api.atelier('notice').then(unread=>{
      if(turn===revision) modal.querySelector('[data-room=atelier]').textContent=unread?'创作间 · 有礼物':'创作间';
    }).catch(()=>{});
    if(!story) api.story('notice').then(text=>{
      if(turn===revision) modal.querySelector('[data-room=story]').textContent=text?'故事 · '+text:'我们的故事';
    }).catch(()=>{});
    for (const tab of modal.querySelectorAll('[data-room]')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.room === name));
      $('room-' + tab.dataset.room).classList.toggle('hidden', tab.dataset.room !== name);
    }
    tell('');
    if (!wasOpen) modal.querySelector('[data-room="' + name + '"]').focus();
    try {
      if (name === 'wishes') await refreshWishes(turn);
      if (name === 'living') await journal.showLife(()=>currentTab(turn,name));
      if (name === 'atelier') await atelier.enter(()=>currentTab(turn,name));
      if (name === 'skills') await skillDesk.open(()=>currentTab(turn,name));
      if (name === 'story') await storyDesk.open(()=>currentTab(turn,name),original,rel=>show('paint',rel));
      if (name === 'plant') {
        const plant = await api.plant(true);
        if (turn === revision && visible()) renderPlant(plant);
      }
      if (name === 'paint') {
        await openGallery(turn, original);
        if (currentTab(turn,'paint') && paintCompletion) tell(paintCompletion);
      }
      if (name === 'topics') await refreshTopics(turn);
      if (name === 'home') await changeRoom('visit', undefined, turn);
    } catch (e) { if (turn === revision && visible()) tell(friendlyError(e)); }
  }

  function hide() {
    if(activeTab==='atelier')atelier.leave();
    clearTimeout(roomTimer);
    house.leave();
    revision++;
    closeModal('workshop-modal');
    if (priorFocus && priorFocus.offsetParent) priorFocus.focus();
    else $('btn-workshop').focus();
  }

  $('btn-workshop').addEventListener('click', () => show('wishes'));
  api.onPaintIdea(async idea => {
    if (saving || handBusy || drawing || selectionDrag || loading) return;
    await show('paint');
    if (visible() && activeTab==='paint' && !$('paint-idea').value) $('paint-idea').value=idea;
  });
  $('workshop-close').addEventListener('click', hide);
  $('story-back').addEventListener('click',()=>{show('wishes');modal.querySelector('[data-room=story]').focus();});
  modal.addEventListener('click', e => { if (e.target === modal) hide(); });
  for (const tab of modal.querySelectorAll('[data-room]')) tab.addEventListener('click', () => show(tab.dataset.room));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && visible() && $('image-modal').classList.contains('hidden')) {
      if(!house.collapse())hide();
      e.stopImmediatePropagation();
    }
  }, true);

  $('image-workshop').addEventListener('click', e => {
    e.stopPropagation();
    const original = $('image-modal').dataset.rel;
    closeModal('image-modal');
    if (!$('timeline-modal').classList.contains('hidden')) closeModal('timeline-modal');
    if (!$('history-modal').classList.contains('hidden')) closeHistory();
    show('paint', original);
  });

  const stateLabel = {waiting:'想画',failed:'这次没画成',finished:'已画好'};
  function wishCard(item, pinned) {
    const row = document.createElement('article');
    row.className = 'wish-card';
    const head = document.createElement('div');
    head.className = 'workshop-row';
    const title = document.createElement('strong');
    title.textContent = item.subject;
    head.appendChild(title);
    const paused = item.status !== 'finished' && item.pausedUntil > Date.now();
    if (pinned || paused) {
      const label = document.createElement('span');
      label.className = 'wish-status';
      label.textContent = paused && item.pausedUntil===8640000000000000 ? '故事计划已暂停' :
        paused ? '已暂停，到 ' + new Date(item.pausedUntil).toLocaleString('zh-CN') + ' 恢复' :
        item.awaitingDelivery ? '已画好，等待发送' : stateLabel[item.status];
      head.appendChild(label);
    }
    const quote = document.createElement('p');
    quote.textContent = item.quote;
    row.append(head,quote);
    if (pinned) {
      const trail=document.createElement('p');
      trail.className='wish-progress';
      const steps=[fmtTime(item.time)+' 提出'];
      if(item.failures && item.failedAt) steps.push(fmtTime(item.failedAt)+' 最近一次没画成');
      if(item.finishedAt) steps.push(fmtTime(item.finishedAt)+' 已保存');
      else if(item.status==='waiting' && !paused && !item.awaitingDelivery) {
        steps.push(settings?.proactive && settings.image?.enabled && settings.image.autonomous ? '等待空闲时尝试' : '可手动画这张');
      }
      trail.textContent=steps.join('  ·  ');
      row.append(trail);
    }
    const actions = document.createElement('div');
    actions.className = 'workshop-row';
    if (!pinned) actions.append(control('钉住', async () => changePin(item.id,true)));
    else {
      if (item.status !== 'finished' && !item.awaitingDelivery && !paused) actions.append(control('画这张', () => {
        if (sendBtn.disabled || readingAttachment || readingImage) { tell('请等当前聊天或附件准备结束。'); return; }
        if (!settings?.image?.enabled) { tell('请先在设置里开启画图。'); return; }
        hide();
        send('画图：' + item.subject);
      }));
      else if (isPixelDrawing(item.image)) actions.append(control('一起画', () => show('paint',item.image)));
      if(item.planActive) actions.append(control('管理计划',()=>show('story')));
      else actions.append(control('取消钉住', async () => changePin(item.id,false)));
    }
    row.append(actions);
    if (item.image) {
      const thumb = document.createElement('div');
      thumb.className = 'chat-img-holder';
      thumb.dataset.rel = item.image;
      thumb.textContent = '正在载入图片…';
      row.append(thumb);
      if (thumbObserver) thumbObserver.observe(thumb);
      else loadThumbInto(thumb,item.image);
    }
    return row;
  }

  function renderWishes(result) {
    const cards = $('wish-cards');
    for (const holder of cards.querySelectorAll('[data-rel]')) thumbObserver?.unobserve(holder);
    cards.replaceChildren(...result.wishes.slice().reverse().map(item => wishCard(item,true)));
    if (!result.wishes.length) cards.textContent = '还没有钉住的想法。';
    const list = $('wish-suggestions');
    list.replaceChildren(...result.suggestions.map(item => wishCard(item,false)));
    if (!result.suggestions.length) list.textContent = '等它在聊天里提起想画的东西，就会出现在这里。';
  }

  async function refreshWishes(turn = revision) {
    const result = await api.wishes();
    if (currentTab(turn,'wishes')) renderWishes(result);
  }

  async function changePin(id, pin) {
    const turn = revision;
    try {
      const result = await (pin ? api.pin(id) : api.unpin(id));
      if (turn !== revision || !visible()) return;
      renderWishes(result);
      tell(pin ? '想法已钉住。' : '已取消钉住。');
    } catch (e) { if (turn === revision && visible()) tell(friendlyError(e)); }
  }

  function refreshLife() {
    const turn=revision;
    if(currentTab(turn,'story')) storyDesk.refresh().catch(e=>{if(currentTab(turn,'story')) tell(friendlyError(e));});
    if(currentTab(turn,'home') && !roomTask) changeRoom('peek');
    if(currentTab(turn,'living')) journal.showLife(()=>currentTab(turn,'living')).catch(e=>{if(currentTab(turn,'living')) tell(friendlyError(e));});
  }
  api.onLivingChanged(refreshLife);
  api.onChanged(() => {
    refreshLife();
    if(visible() && activeTab==='plant') {
      const turn=revision;
      api.plant(true).then(plant=>{if(currentTab(turn,'plant')) renderPlant(plant);}).catch(()=>{});
    }
    if (visible() && activeTab === 'wishes') refreshWishes().catch(e => tell(friendlyError(e)));
    if (visible() && activeTab === 'topics') refreshTopics(revision).catch(e => tell(friendlyError(e)));
  });

  function renderTopics(topics) {
    const target = $('topic-list');
    target.replaceChildren();
    if (!topics.length) target.textContent = '还没有留给下次的话。';
    for (const topic of topics.slice().reverse()) {
      const card = document.createElement('article');
      card.className = 'wish-card';
      const text = document.createElement('p');
      text.textContent = topic.text;
      const actions = document.createElement('div');
      actions.className = 'workshop-row';
      if (!topic.done) actions.append(control('接着聊', () => {
        const draft = inputEl.value.trim();
        inputEl.value = (draft ? draft + ' ' : '') + '接着聊这个：' + topic.text;
        inputEl.dispatchEvent(new Event('input'));
        hide();
        inputEl.focus();
      }));
      actions.append(control(topic.done ? '重新打开' : '聊完了', () => changeTopic(topic.done ? 'reopen' : 'done', topic.id)),
        control('移除', () => changeTopic('remove', topic.id)));
      const state = document.createElement('small');
      state.className = 'wish-status';
      state.textContent = topic.done ? '已聊完' : topic.offered ? '已用于一次主动接话' : topic.proactive ? '可以主动提起' : '留给你来开口';
      if(topic.thread && !topic.done && !topic.offered && topic.proactive) {
        const created=new Date(topic.created);
        state.textContent=topic.passed?'它选择暂时放下':Date.now()- +created>=7*86400000?'已放下 · 仍可手动聊':
          created.toDateString()===new Date().toDateString()?'明天起可接话一次':'一周内可接话一次';
      }
      card.append(state,text,actions);
      target.append(card);
    }
  }

  async function refreshTopics(turn) {
    const topics = await api.topics();
    if (currentTab(turn,'topics')) renderTopics(topics);
  }

  async function changeTopic(action, value) {
    const turn = revision;
    const submit = $('topic-save');
    submit.disabled = true;
    try {
      const topics = await api.changeTopic(action, value);
      if (turn !== revision || !visible()) return;
      if (action === 'add' && $('topic-text').value === value.text) {
        $('topic-text').value = '';
        $('topic-thread').checked=false;
      }
      renderTopics(topics);
      tell(action === 'add' ? '便签留好了。' : '');
    } catch (err) { if (turn === revision && visible()) tell(friendlyError(err)); }
    finally { submit.disabled = false; }
  }

  $('topic-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!$('topic-save').disabled) changeTopic('add', { text:$('topic-text').value, proactive:$('topic-proactive').checked,thread:$('topic-thread').checked });
  });
  $('topic-use-draft').addEventListener('click', () => {
    const draft = inputEl.value.trim();
    if (!draft) { tell('聊天输入框里还没有草稿。'); return; }
    $('topic-text').value = draft.slice(0,240);
    $('topic-text').focus();
  });

  let roomTask = null;
  let confirmedRoom = null;
  let roomTimer;
  const house=createHouseUI({control,show,changeRoom,tell,refresh:refreshRoomScene,active:()=>visible() && activeTab==='home',
    async water(){
      const turn=revision;
      if(roomTask || tending || watering)return false;
      watering=true;
      try{
        await api.tend('water');
        if(!currentTab(turn,'home'))return false;
        await changeRoom('peek',undefined,turn);
        if(!currentTab(turn,'home'))return false;
        tell('浇好水了，今天不用再浇。');return true;
      }catch(e){if(currentTab(turn,'home'))tell(friendlyError(e));return false;}
      finally{watering=false;}
    }});
  // 仅重画房间背景。不能重复 visit，否则会触发领零钱、购买或重建家具控件。
  function refreshRoomScene() {
    clearTimeout(roomTimer);
    if (!confirmedRoom || !visible() || activeTab !== 'home' || document.hidden) return;
    const now = new Date();
    roomTimer = setTimeout(refreshRoomScene, 60000 - (now.getSeconds()*1000 + now.getMilliseconds()));
    house.draw(now);
    // 整点只重读花盆，不重新进入房间，也不打断下一次整分刷新。
    const snapshot=confirmedRoom;
    const hour=Math.floor(+now/3600000);
    if(snapshot.plantStage!=null && snapshot.gardenHour!==hour){
      api.plant().then(plant=>{
        if(snapshot!==confirmedRoom || !visible() || activeTab!=='home' || document.hidden)return;
        snapshot.gardenHour=hour;
        snapshot.botany=plant;
        snapshot.plantStage=plant?.stage;snapshot.flowerColor=plant?.color;snapshot.watered=plant?.wateredToday;
        house.draw(new Date());
      }).catch(()=>{ /* 下一分钟重试，保留上次确认的花盆。 */ });
    }
  }
  document.addEventListener('visibilitychange', refreshRoomScene);
  function renderFurniture({ room:home, catalog, slots }) {
    house.render(confirmedRoom);
    refreshRoomScene();
    const catalogEl = $('room-catalog');
    catalogEl.replaceChildren();
    for (const item of catalog) {
      const owned = home.items.find(furniture => furniture.id === item.id);
      const card = document.createElement('div');
      card.className = 'room-item';
      const name = document.createElement('span');
      name.textContent = item.name;
      card.append(name);
      if(owned && !houseKit.inBedroom(home,owned.id)) {
        const label=document.createElement('small');
        label.textContent=houseKit.location(home.house.places[owned.id]);
        card.append(label);
      } else if (owned) {
        const select = document.createElement('select');
        select.setAttribute('aria-label','移动' + item.name);
        for (const [index, title] of slots.entries()) {
          const option = new Option(title,index,index === owned.slot,index === owned.slot);
          const other = home.items.find(entry => entry.id !== owned.id && entry.slot === index && houseKit.inBedroom(home,entry.id));
          if (other) option.text = title + '（与' + catalog.find(f => f.id === other.id).name + '换位）';
          select.add(option);
        }
        select.addEventListener('change', () => changeRoom('move', {id:owned.id,slot:Number(select.value)}));
        card.append(select);
      } else {
        const button = control('买 · ' + item.price, () => changeRoom('buy', item.id));
        button.disabled = home.coins < item.price;
        button.setAttribute('aria-label','买' + item.name + '，' + item.price + ' 个房间零钱');
        card.append(button);
      }
      catalogEl.append(card);
    }
  }

  async function changeRoom(action, value, turn = revision) {
    if (roomTask) {
      if (action !== 'visit') {
        if(action!=='peek')tell('正在保存上一次布置，请稍后再试。');
        return;
      }
      await roomTask.catch(() => {});
      if (!currentTab(turn,'home')) return;
    }
    const controls = [...$('room-home').querySelectorAll('#room-choose,#room-auto,#room-catalog button,#room-catalog select')]
      .filter(control => !control.disabled);
    for (const control of controls) control.disabled = true;
    // 首次进入时即便日常操作失败，也尽量显示最近一次成功保存的布局。
    const task = roomTask = api.room(action, value).catch(async err=>{
      if(action!=='visit')throw err;
      const saved=await api.room('peek');
      return {...saved,message:friendlyError(err)};
    });
    try {
      const result = await task;
      confirmedRoom = result;
      result.gardenHour=Math.floor(+new Date()/3600000);
      for(const key of ['frame','recentArt']) {
        if(!result[key]) continue;
        window.child.readImage(result[key],{thumb:true}).then(async pic=>{
          if(!pic.ok || confirmedRoom!==result) return;
          const art=new Image();
          art.src=pic.dataUrl;
          await art.decode();
          if(confirmedRoom===result) { result[key==='frame'?'art':'canvasArt']=art;refreshRoomScene(); }
        }).catch(()=>{});
      }
      if (!currentTab(turn,'home')) return;
      renderFurniture(result);
      tell(result.message || '每天来房间看看，会添 8 个房间零钱。');
    } catch (err) {
      if (!currentTab(turn,'home')) return;
      if (confirmedRoom) renderFurniture(confirmedRoom);
      else for (const control of controls) control.disabled = false;
      tell(friendlyError(err));
    } finally {
      if (roomTask === task) roomTask = null;
      $('room-auto').disabled = false;
    }
  }
  $('room-choose').addEventListener('click', () => changeRoom('choose'));
  $('room-auto').addEventListener('change', event => changeRoom('auto', event.target.checked));

  const potColors = {
    clay:['#af6253','#d18465'],
    green:['#447568','#69a487'],
    blue:['#4b628c','#718cba']
  };
  let tending=0,watering=false,plantQueue=Promise.resolve(),activePlant;
  function renderPlant({plant,garden,enabled}, submittedName) {
    activePlant=plant;
    const scene = $('plant-canvas');
    const pen = scene.getContext('2d');
    const square = (color,x,y,w,h) => { pen.fillStyle = color; pen.fillRect(x,y,w,h); };
    const [pot,rim] = potColors[plant?.pot] || potColors.clay;
    pen.clearRect(0,0,72,72);
    square('#171b29',17,63,38,3);
    square(pot,24,51,24,12);
    square(rim,22,48,28,5);
    square(plant?.moisture<24?'#bd8860':plant?.moisture>65?'#442e38':'#6c4948',25,49,22,2);
    if (plant && plant.stage > 0) {
      const droop=plant.wilted || plant.faded;
      const tip = 48 - plant.stage * 8;
      square(plant.faded?'#b79661':'#68ab77',35,tip,3,48-tip);
      for (let i=0; i<plant.stage; i++) {
        const y = 43 - i*7;
        if(droop){
          const x=i%2?38:29;
          square(plant.faded?'#bb945d':'#85a868',x,y,6,3);
          square(plant.faded?'#a97950':'#71945e',i%2?42:27,y+2,4,5);
        }else if (i%2 === 0) {
          square('#74b97e',26-i,y-3,9+i,4);
          square('#9dce8c',28-i,y-4,5,1);
        } else {
          square('#83c891',38,y-4,10+i,4);
          square('#a8d89a',42,y-5,4,1);
        }
      }
      if(plant.faded){
        square('#946344',31,13,11,7);square('#d7ab64',33,11,7,6);
        for(const x of [32,36,40])square('#724334',x,15,2,3);
        square(plant.color,24,45,5,2);square(plant.color,44,44,3,3);
      }else if(plant.stage===3){
        square('#9bca76',32,tip-3,9,6);square(plant.color,34,tip-6,5,6);
      }else if (plant.stage === 4) {
        pen.save();
        if(droop)pen.translate(4,4);
        square(plant.color,29,13,15,7);
        square(plant.color,33,9,7,14);
        if(plant.kind==='sun'||plant.kind==='snow')for(const x of [30,39])for(const y of [10,18])square(plant.color,x,y,4,4);
        square(plant.kind==='sun'?'#994f35':'#f2cc89',34,14,5,5);
        pen.restore();
      }
    } else if (plant) {
      square('#c7a073',34,45,4,3);
    }
    if (plant?.wateredToday) square('#8ac2d4',52,45,2,4);
    scene.setAttribute('aria-label',plant ? plant.name + ' · ' + plant.label : '空花盆');
    const ready=plant?.stage===4 && garden.flowers.some(f=>f.id===plant.flowerId);
    $('seed-picker').classList.toggle('hidden',!!plant && !ready);
    $('plant-seed').textContent=plant?'换种一盆':'种下一盆';
    const pick=$('plant-kind');
    if(!pick.options.length)for(const [kind,s] of Object.entries(garden.kinds))
      pick.add(new Option(s.title+' · '+s.tip,kind));
    $('plant-collect').classList.toggle('hidden',plant?.stage!==4 || ready);
    $('plant-auto').checked=garden.auto;
    $('garden-help').textContent='生长按小屋模拟的四季、光照和水分变化，适宜时约 1～3 周开花。缺水能恢复，花谢自动留种。开启后，空盆或花谢时它可以在独处时自己挑种子，也可以不换。'+
      (enabled?'':'目前小屋自主活动已关闭。');
    renderFlowers(garden,ready);
    $('plant-controls').classList.toggle('hidden',!plant);
    $('plant-status').textContent=plant ? `${plant.name} · 第 ${plant.days+1} 天 · ${plant.label}` : '种一盆小苗，光照、水分和温度都会影响长势。';
    if (!plant) return;
    $('plant-status').textContent+=' · '+plant.species+' 第 '+(plant.generation||1)+' 代'+
      (plant.plantedBy==='child'?' · 它挑的':'');
    $('plant-site').value=plant.site;
    $('plant-sky').textContent='模拟'+plant.sky+' · '+plant.temperature+'℃ · 光照'+plant.light;
    $('plant-soil').value=plant.moisture;
    $('plant-moisture').textContent=plant.moisture+'%';
    $('plant-phase').textContent=plant.stage===4?'花期':'生长';
    $('plant-growth').value=plant.stage===4?Math.round(100*plant.flowerDays/garden.kinds[plant.kind].bloom):plant.progress;
    $('plant-percent').textContent=plant.faded?(ready?'已留种':'待留种'):plant.stage===4?'余约 '+plant.flowerDays+' 天':plant.progress+'%';
    $('plant-advice').textContent=plant.condition+' · '+plant.advice+' '+garden.kinds[plant.kind].tip+'。'+
      (plant.site==='yard'?'小院可以接雨水。':'这里能避雨。');
    const name = $('plant-name');
    // 换盆、浇水和定时刷新不能覆盖未提交的名字。改名返回时也保留后来输入的新草稿。
    if (name.value === name.defaultValue || name.value === submittedName) name.value = plant.name;
    name.defaultValue = plant.name;
    $('plant-pot').value = plant.pot;
    $('plant-water').disabled = !plant.canWater;
    $('plant-water').textContent = plant.faded?'花期已过':plant.wateredToday ? (plant.wateredBy==='child'?'它今天浇过了':'今天已浇水') : plant.canWater?'浇水':'暂停浇水';
  }

  function renderFlowers(garden,ready){
    const album=$('flower-album');album.replaceChildren();
    for(const f of garden.flowers){
      const card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('small');
      const species=garden.kinds[f.kind];
      title.style.color=species.color;
      title.textContent='✿ '+f.name+' · '+species.title+' 第 '+f.generation+' 代'+(f.plantedBy==='child'?' · 它挑的':'');
      const earlier=f.waters-f.byUser-f.byChild;
      detail.textContent=f.planted+' 种下 · '+f.bloomed+' 见花 · 你浇了 '+f.byUser+' 次，孩子浇了 '+f.byChild+' 次'+
        (earlier>0?' · 早期另有 '+earlier+' 次未区分':'');
      const row=document.createElement('div');row.className='workshop-row';
      const sow=control(f.used?'已播种':'种下一代',()=>replacePlant({from:f.id}));
      sow.disabled=f.used||!ready;
      const press=control(f.page?'压花 · 第 '+f.page+' 页':garden.bookPage?'压在第 '+garden.bookPage+' 页':'先选共读书',
        ()=>garden.bookPage?tend('press',f.id):show('story','共读'));
      row.append(sow,press);
      for(const [spot,name] of Object.entries({bed:'床头',desk:'书桌',window:'窗台'})){
        const placed=garden.displays[spot]===f.id;
        const b=control((placed?'收回':'摆在')+name,()=>tend('display',{spot,id:f.id}));
        b.setAttribute('aria-pressed',String(placed));row.append(b);
      }
      card.append(title,detail,row);album.append(card);
    }
  }
  function replacePlant(choice){
    if(activePlant?.flowerId && confirm('把现在的花留在收藏里，花盆换种新的一代？'))
      tend('sow',{...choice,current:activePlant.flowerId});
  }
  function tend(action,value) {
    // 改名落盘后界面可能还在等刷新。紧接着的换盆、浇水按点击顺序保存。
    const turn=revision;
    tending++;
    $('plant-auto').disabled=true;
    plantQueue=plantQueue.then(()=>savePlant(action,value,turn));
    return plantQueue;
  }
  async function savePlant(action,value,turn) {
    try {
      await api.tend(action,value);
      const plant=await api.plant(true);
      if (turn !== revision || !visible()) return;
      renderPlant(plant,action === 'rename' ? value : undefined);
      tell({plant:'种好了。',water:'浇好水了。',pot:'换好花盆了。',site:'花盆搬好了。',rename:'名字已保存。',sow:'新种子入土了。',
        press:'压花已夹进共读书里。',display:'花的位置已保存。',collect:'这朵花和种子都收好了。',autoGrow:'自主播种设置已保存。'}[action]);
    } catch (e) {
      if(currentTab(turn,'plant')){
        tell(friendlyError(e));
        if(action==='autoGrow')$('plant-auto').checked=!value;
        if(action==='site' && activePlant)$('plant-site').value=activePlant.site;
      }
    } finally {tending--;$('plant-auto').disabled=tending>0;}
  }

  $('plant-seed').onclick=()=>activePlant?replacePlant({kind:$('plant-kind').value}):tend('plant',$('plant-kind').value||'pink');
  $('plant-auto').onchange=e=>tend('autoGrow',e.target.checked);
  $('plant-collect').onclick=()=>tend('collect');
  $('plant-water').addEventListener('click', () => tend('water'));
  $('plant-site').onchange=e=>tend('site',e.target.value);
  $('plant-pot').addEventListener('change', e => tend('pot',e.target.value));
  $('plant-name-form').addEventListener('submit',e=>{e.preventDefault();tend('rename',$('plant-name').value);});
  setInterval(async()=>{
    if (!visible() || activeTab !== 'plant') return;
    const turn = revision;
    try {
      const plant = await api.plant(true);
      if (turn === revision && visible() && document.activeElement !== $('plant-pot')) renderPlant(plant);
    } catch { /* 下次打开花盆会显示明确错误。 */ }
  },60000);

  const canvas = $('paint-canvas');
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingEnabled = false;
  let size = canvas.width;
  const undo = [];
  let gallery = null, original = '', edition = '', drawing = null, erase = false, dirty = false;
  let loading = false, saving = false, pictureTurn = 0;
  let selecting = false, region = null, selectionDrag = null, handBusy = false;
  let paintCompletion = '';
  let savedPixels, savedNote = '', pixelsChanged = false;
  const originalSelect = $('paint-source');
  const editionSelect = $('paint-edition');
  const note = $('paint-note');
  window.workshopIdle = () => atelier.idle() && !dirty && !loading && !saving && !handBusy && !drawing && !selectionDrag &&
    !undo.length && !$('topic-text').value && !$('paint-idea').value && $('plant-name').value === $('plant-name').defaultValue;
  window.currentSketch=()=>original && pixelsChanged && !loading ? canvas : null;
  function markCanvasSaved() {
    savedPixels = ctx.getImageData(0,0,size,size).data;
    savedNote = note.value;
    pixelsChanged = dirty = false;
  }
  const option = (text,value) => new Option(text,value);
  function canvasVision() {
    return settings?.comfort?.enabled && settings.comfort.flags.canvas && settings.image?.vision && settings.image.resolvedVisionId;
  }
  function paintEnabled() {
    const busy = loading || saving || handBusy;
    $('paint-save').disabled = !original || busy;
    $('paint-undo').disabled = !undo.length || busy;
    $('paint-bg').disabled = !original || busy;
    $('paint-pick-area').disabled = !original || busy;
    $('paint-take-turn').disabled = !region || region.width < 3 || region.height < 3 || !original || busy;
    $('paint-take-turn').textContent = handBusy ? '它在画…' : '轮到它';
    const withCanvas=canvasVision();
    $('paint-vision-note').classList.toggle('hidden',!withCanvas);
    $('paint-vision-note').textContent=withCanvas?'点「轮到它」会把整个画布发给「'+visionRecipient(settings.providers,settings.image)+'」。':'';
    originalSelect.disabled = busy;
    editionSelect.disabled = busy;
    note.disabled = busy;
  }

  paintEnabled();
  function showRegion(next) {
    region = next;
    const overlay = $('paint-selection');
    overlay.classList.toggle('hidden', !region);
    if (region) {
      overlay.style.left = (region.x * 100 / size) + '%';
      overlay.style.top = (region.y * 100 / size) + '%';
      overlay.style.width = (region.width * 100 / size) + '%';
      overlay.style.height = (region.height * 100 / size) + '%';
    }
    paintEnabled();
  }

  function pickRegion(from, to) {
    showRegion({ x:Math.min(from[0],to[0]), y:Math.min(from[1],to[1]),
      width:Math.abs(to[0]-from[0])+1, height:Math.abs(to[1]-from[1])+1 });
  }

  function selectMode(active) {
    selecting = active;
    $('paint-pick-area').setAttribute('aria-pressed',String(active));
    $('paint-brush').setAttribute('aria-pressed',String(!active && !erase));
    $('paint-erase').setAttribute('aria-pressed',String(!active && erase));
  }

  function renderEditions() {
    editionSelect.replaceChildren(option('从原画开始',''));
    for (const e of gallery.editions.filter(item => item.original === original).slice().reverse()) {
      editionSelect.append(option((e.note ? e.note.slice(0,22) + ' · ' : '') + fmtTime(e.time),e.image));
    }
    editionSelect.value = edition;
  }

  async function openGallery(turn, preferred) {
    const result = await api.gallery();
    if (!currentTab(turn,'paint')) return;
    gallery = result;
    if(preferred && preferred!==original && !result.originals.some(item=>item.rel===preferred)) {
      tell('原画已移动或不支持编辑，没有换成其他画。');
      return;
    }
    $('paint-empty').classList.toggle('hidden',!!result.originals.length);
    $('paint-controls').classList.toggle('hidden',!result.originals.length);
    if (!result.originals.length) return;
    originalSelect.replaceChildren();
    for (let start = 0; start < result.originals.length; start += 400) {
      if (start) await new Promise(resolve => setTimeout(resolve,0));
      if (!currentTab(turn,'paint')) return;
      const fragment = document.createDocumentFragment();
      for (const item of result.originals.slice(start,start+400)) fragment.append(option(item.title,item.rel));
      originalSelect.append(fragment);
    }
    const selection = result.originals.find(item=>item.rel === preferred)?.rel || original || result.originals[0].rel;
    const next = result.originals.some(item=>item.rel === selection) ? selection : result.originals[0].rel;
    if (next !== original) {
      if (handBusy) { originalSelect.value = original; return; }
      if (dirty && !confirm('切换原画会放弃未保存的修改。继续切换吗？')) {
        if (!Array.from(originalSelect.options).some(item => item.value === original)) originalSelect.append(option('当前画布',original));
        originalSelect.value = original;
        return;
      }
      await loadCanvas(next,'');
    } else {
      originalSelect.value = original;
      renderEditions();
      paintEnabled();
    }
  }

  async function loadCanvas(rel, version) {
    if (saving || handBusy) return;
    const call = ++pictureTurn;
    const tab = revision;
    loading = true;
    paintEnabled();
    try {
      const dataUrl = await api.picture(rel);
      const painted = version ? await api.picture(version) : dataUrl;
      const img = await loadImageElement(painted);
      if (call !== pictureTurn) return;
      // 老版小画沿用原来的 128 画布，新画按原生尺寸编辑。
      size = Math.max(128, img.naturalWidth);
      canvas.width = canvas.height = size;
      ctx.imageSmoothingEnabled = false;
      $('paint-size').textContent = '共创画布 ' + size + '×' + size;
      ctx.drawImage(img,0,0,size,size);
      $('paint-original').src = dataUrl;
      original = rel;
      edition = version;
      note.value = gallery.editions.find(item=>item.image === version)?.note || '';
      originalSelect.value = original;
      renderEditions();
      undo.length = 0;
      markCanvasSaved();
      paintCompletion = '';
      selectMode(false);
      showRegion(null);
      if (currentTab(tab,'paint')) tell('');
    } catch (e) {
      if (call !== pictureTurn) return;
      originalSelect.value = original;
      editionSelect.value = edition;
      if (currentTab(tab,'paint')) tell(friendlyError(e));
    } finally {
      if (call === pictureTurn) { loading = false; paintEnabled(); }
    }
  }

  function switchCanvas(rel,version) {
    if (dirty && !confirm('这张画还有未保存的修改。继续切换吗？')) {
      originalSelect.value = original;
      editionSelect.value = edition;
      return;
    }
    loadCanvas(rel,version);
  }

  originalSelect.addEventListener('change',()=>switchCanvas(originalSelect.value,''));
  editionSelect.addEventListener('change',()=>switchCanvas(original,editionSelect.value));
  note.addEventListener('input',()=>{dirty = pixelsChanged || note.value !== savedNote;});

  function checkpoint(patches) {
    undo.push(patches);
    if (undo.length > 20) undo.shift();
    pixelsChanged = dirty = true;
    paintEnabled();
  }

  function pixel(e) {
    const rect = canvas.getBoundingClientRect();
    const coord = n=>Math.max(0,Math.min(size-1,Math.floor(n*size)));
    return [coord((e.clientX-rect.left)/rect.width),coord((e.clientY-rect.top)/rect.height)];
  }

  function stroke([x,y],[endX,endY]) {
    const count = Math.max(Math.abs(endX-x),Math.abs(endY-y),1);
    ctx.fillStyle = $('paint-color').value;
    const width = Number($('paint-width').value) || size / 128;
    const offset = Math.floor(width / 2);
    // 一次拖动只保存画笔碰到的区域，每块在第一笔之前取一次原像素。
    const tile = 64;
    const left = Math.max(0, Math.min(x,endX)-offset);
    const top = Math.max(0, Math.min(y,endY)-offset);
    const right = Math.min(size, Math.max(x,endX)-offset+width);
    const bottom = Math.min(size, Math.max(y,endY)-offset+width);
    for (let ty=Math.floor(top/tile)*tile; ty<bottom; ty+=tile) {
      for (let tx=Math.floor(left/tile)*tile; tx<right; tx+=tile) {
        const key = ty*size + tx;
        if (drawing.tiles.has(key)) continue;
        drawing.tiles.add(key);
        drawing.patches.push({x:tx,y:ty,bitmap:ctx.getImageData(tx,ty,Math.min(tile,size-tx),Math.min(tile,size-ty))});
      }
    }
    for (let i=0; i<=count; i++) {
      const col = Math.round(x + (endX-x)*i/count);
      const row = Math.round(y + (endY-y)*i/count);
      if (erase) ctx.clearRect(col-offset,row-offset,width,width);
      else ctx.fillRect(col-offset,row-offset,width,width);
    }
  }

  canvas.addEventListener('pointerdown',e=>{
    if (e.button !== 0 || loading || saving || handBusy || !original || drawing || selectionDrag) return;
    e.preventDefault();
    const point = pixel(e);
    if (selecting) {
      selectionDrag = { id:e.pointerId, from:point };
      if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
      pickRegion(point,point);
      return;
    }
    drawing = {id:e.pointerId,point,tiles:new Set(),patches:[]};
    checkpoint(drawing.patches);
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
    stroke(point,point);
  });
  canvas.addEventListener('pointermove',e=>{
    if (selectionDrag?.id === e.pointerId) {
      pickRegion(selectionDrag.from,pixel(e));
      return;
    }
    if (drawing?.id !== e.pointerId) return;
    const point = pixel(e);
    stroke(drawing.point,point);
    drawing.point = point;
  });
  for (const event of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(event,e=>{
      if (drawing?.id === e.pointerId) drawing = null;
      if (selectionDrag?.id === e.pointerId) selectionDrag = null;
    });
  }

  for (const [id,mode] of [['paint-brush',false],['paint-erase',true]]) {
    $(id).addEventListener('click',()=>{
      erase = mode;
      selectMode(false);
    });
  }
  $('paint-pick-area').addEventListener('click', () => {
    selectMode(!selecting);
    if (!selecting) return;
    if (!region) showRegion({x:size*3/8,y:size*3/8,width:size/4,height:size/4});
    tell('拖动框选位置，或用方向键移动框。');
    canvas.focus();
  });
  canvas.addEventListener('keydown', e => {
    const directions = { ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] };
    const step = directions[e.key];
    if (!selecting || !region || !step || handBusy) return;
    e.preventDefault();
    const scale = e.shiftKey ? 8 : 1;
    showRegion({ ...region,
      x:Math.max(0,Math.min(size-region.width,region.x+scale*step[0])),
      y:Math.max(0,Math.min(size-region.height,region.y+scale*step[1])) });
  });

  function patchColors({x,y,width,height}) {
    const data = ctx.getImageData(x,y,width,height).data;
    const counts = new Map();
    for (let i = 0; i < data.length; i+=4) {
      if (data[i+3] < 128) continue;
      const rgb = ((data[i] & 0xf0) << 16) | ((data[i+1] & 0xf0) << 8) | (data[i+2] & 0xf0);
      counts.set(rgb, (counts.get(rgb) || 0) + 1);
    }
    return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([rgb])=>rgb.toString(16).padStart(6,'0'));
  }

  $('paint-hand').addEventListener('submit', async event => {
    event.preventDefault();
    if ($('paint-take-turn').disabled) return;
    const selection = { ...region };
    const selectedOriginal = original;
    handBusy = true;
    paintCompletion = '';
    if (visible() && activeTab === 'paint') tell('');
    paintEnabled();
    try {
      const extra = canvasVision() ? {canvas:canvas.toDataURL('image/png'),route:imageRoute()} : {};
      const dataUrl = await api.paintTogether({ original, size, region:selection, colors:patchColors(selection), idea:$('paint-idea').value,...extra });
      const stamp = await loadImageElement(dataUrl);
      if (original !== selectedOriginal) return;
      const before = ctx.getImageData(selection.x,selection.y,selection.width,selection.height);
      ctx.drawImage(stamp,selection.x,selection.y,selection.width,selection.height);
      const after = ctx.getImageData(selection.x,selection.y,selection.width,selection.height).data;
      const changed = after.some((byte,index) => byte !== before.data[index]);
      if (changed) checkpoint([{x:selection.x,y:selection.y,bitmap:before}]);
      selectMode(false);
      showRegion(null);
      paintCompletion = changed ? '它添好了一笔。可以撤销，或者另存为修改版。' : '这一笔和原来的像素一样，画布没有变化。';
      if (visible() && activeTab === 'paint') tell(paintCompletion);
    } catch (err) {
      if (original === selectedOriginal) {
        paintCompletion = friendlyError(err);
        if (visible() && activeTab === 'paint') tell(paintCompletion);
      }
    }
    finally { handBusy = false; paintEnabled(); }
  });
  $('paint-undo').addEventListener('click',()=>{
    if (!undo.length || loading || saving || handBusy || drawing) return;
    for (const patch of undo.pop()) ctx.putImageData(patch.bitmap,patch.x,patch.y);
    pixelsChanged = ctx.getImageData(0,0,size,size).data.some((value,index) => value !== savedPixels[index]);
    dirty = pixelsChanged || note.value !== savedNote;
    paintCompletion = '';
    tell('');
    paintEnabled();
  });

  $('paint-bg').addEventListener('click',()=>{
    if (!original || loading || saving || handBusy) return;
    const bitmap = ctx.getImageData(0,0,size,size);
    const pixels = new Uint32Array(bitmap.data.buffer);
    const old = pixels[0];
    const hex = $('paint-color').value.slice(1);
    const [r,g,b] = hex.match(/../g).map(v=>parseInt(v,16));
    const ink = (0xff000000 | b << 16 | g << 8 | r) >>> 0;
    if (ink === old) return;
    const queue = new Uint32Array(pixels.length);
    let tail = 1, maxX = 0, maxY = 0;
    pixels[0] = ink;
    function visit(point) {
      if (pixels[point] !== old) return;
      pixels[point] = ink;
      queue[tail++] = point;
    }
    for (let i=0;i<tail;i++) {
      const point = queue[i], x = point % size;
      maxX = Math.max(maxX,x);
      maxY = Math.max(maxY,Math.floor(point/size));
      if (x > 0) visit(point-1);
      if (x < size-1) visit(point+1);
      if (point >= size) visit(point-size);
      if (point < pixels.length-size) visit(point+size);
    }
    checkpoint([{x:0,y:0,bitmap:ctx.getImageData(0,0,maxX+1,maxY+1)}]);
    ctx.putImageData(bitmap,0,0);
  });

  $('paint-save-form').addEventListener('submit',async e=>{
    e.preventDefault();
    if (!original || saving || loading || handBusy) return;
    saving = true;
    paintEnabled();
    try {
      const saved = await api.savePicture({original,dataUrl:canvas.toDataURL('image/png'),note:note.value});
      gallery.editions.push(saved);
      edition = saved.image;
      note.value = saved.note;
      renderEditions();
      markCanvasSaved();
      paintCompletion = '';
      if (activeTab === 'paint') tell('修改版已保存，原画和留言在画册里。');
    } catch (err) { if (activeTab === 'paint') tell(friendlyError(err)); }
    finally { saving = false; paintEnabled(); }
  });
})();
