// 故事页不把信件、读物和暗号写入 DOM 属性或浏览器存储。
const storyDesk=(()=>{
  const api=window.child.workshop, root=$('room-story');
  let section='计划', data, active, revision=0, pending=false;
  const names=['计划','成长','画廊','收藏','约定','信箱','共读','月册'];
  function node(tag,text,css) {
    const el=document.createElement(tag);
    if(css) el.className=css;
    if(text!==undefined) el.textContent=text;
    return el;
  }
  const row=(...els)=>{const r=node('div',undefined,'workshop-row');r.append(...els);return r;};
  function note(text){return node('p',text,'story-note');}
  function card(title,detail) {
    const c=node('div',undefined,'wish-card');
    c.append(node('strong',title));
    if(detail) c.append(note(detail));
    root.append(c);
    return c;
  }
  function input(placeholder,maxLength=80,area=false) {
    const el=node(area?'textarea':'input');
    el.placeholder=placeholder;el.maxLength=maxLength;
    el.setAttribute('aria-label',placeholder);
    if(area) el.rows=4;
    return el;
  }
  function check(label,on,handler) {
    const box=node('input');box.type='checkbox';box.checked=!!on;
    const el=node('label');el.append(box,' '+label);el.box=box;
    if(handler) box.onchange=()=>handler(box.checked);
    return el;
  }
  function button(text,fn) {
    const b=node('button',text,'mini');b.type='button';
    b.onclick=()=>{if(!pending) fn();};
    return b;
  }
  function tell(text){$('workshop-status').textContent=text;}
  function error(e){tell(friendlyError(e));}
  async function run(action,value={},message='') {
    if(pending || !active()) return;
    const token=++revision;
    pending=true;root.setAttribute('aria-busy','true');
    tell(['read','write'].includes(action)?'等待确认和模型回复…':'正在处理…');
    try {
      const result=await api.story(action,value);
      if(token!==revision || !active()) return;
      if(action==='export') return tell(result.exported?'纪念册已保存，可以离线打开。':'已取消导出。');
      data=result;render();if(message) tell(message);
    } catch(e) { if(active() && token===revision) error(e); }
    finally {pending=false;root.removeAttribute('aria-busy');}
  }
  function remove(list,id) {
    return button('删除',()=>{if(confirm('确定删除这条记录？')) run('remove',{list,id});});
  }
  function photo(rel,alt) {
    const img=node('img');img.alt=alt;img.className='story-picture';
    window.child.readImage(rel,{thumb:true}).then(r=>{
      if(r.ok && img.isConnected) img.src=r.dataUrl;
      else if(!r.ok) img.alt='原画已移动或无法读取';
    }).catch(()=>{img.alt='读图失败';});
    return img;
  }
  function planForm(c,subject,original) {
    const topic=input('想画什么？例如海边的日落',40);
    topic.value=subject||'';
    const study=check('先联网查画题',false),hang=check('完成后挂到墙上',true);
    const start=button(original?'安排重画':'启动计划',()=>{
      if(!topic.value.trim()) return tell('先给画作取个题目吧。');
      run('plan',{subject:topic.value,web:study.box.checked,hang:hang.box.checked,original,origin:topic.title});
    });
    c.append(topic,row(study,hang,start));
    return topic;
  }
  function plans() {
    if(data.journal) {
      const j=data.journal,n=j.pages.length;
      const book=card('我的小目标 · 做一本好奇心手账',j.paused?'已暂停':n===3?'记满三个不同的日子了。':'从每天的独处思考里，选一个想弄明白的问题。');
      const meter=node('progress');meter.max=3;meter.value=n;meter.setAttribute('aria-label','已记录天数');
      book.append(row(meter,n+' / 3 天'));
      for(const page of j.pages) book.append(note(page.day+' · '+page.text));
      const controls=row();
      if(n<3) controls.append(button(j.paused?'继续记录':'暂停记录',()=>run('journal',{paused:!j.paused})));
      if(n) controls.append(button('收起并清空',()=>{if(confirm('清空这本好奇心手账并暂停记录？'))run('journal',{reset:true});}));
      book.append(controls);
    }
    const c=card('一件想慢慢完成的事','选题 → 可选查资料 → 画画 → 在聊天里分享。按主动联系和绘画额度排队，不保证具体完成时间。');
    const topic=planForm(c);
    if(data.ideas.length) {
      const chips=row();
      c.append(note('从多次出现的兴趣和你说过的喜好里挑一个'),chips);
      for(const idea of data.ideas) {
        const b=button(idea.subject,()=>{topic.value=idea.subject;topic.title=idea.source;topic.focus();});
        b.title=idea.source;chips.append(b);
      }
      topic.oninput=()=>{topic.title='';};
    }
    if(!data.draw || !data.web) c.append(note((data.draw?'':'自主画图或主动联系未开启。')+(data.web?'':'查资料需要自主联网权限。')+'未开启的步骤会等待。'));
    for(const p of data.plans) {
      const stage=p.paused?'已暂停':p.stage==='done'?'已分享':p.stage==='cancelled'?'已取消':p.stage==='failed'?'查资料或加入队列失败':
        p.stage==='research'?'等着查资料':p.waiting?'画好了，等着分享':p.wish==='failed'?'上次绘画失败，去「想做的事」查看':'排队等画';
      const item=card(p.subject+' · '+stage,[p.origin,p.source?'查到过「'+p.source+'」':'',p.original?'根据旧画题重画，原图保留':''].filter(Boolean).join('\n'));
      const history=row();
      for(const [label,time] of [['建计划',p.time],['查资料',p.studied],['入队',p.queued],['交付',p.finished]]) {
        if(time) history.append(node('small',label+' '+new Date(time).toLocaleDateString()));
      }
      item.append(history);
      if(p.image || p.original) {
        const pair=row();
        if(p.original) pair.append(photo(p.original,'过去'));
        if(p.image) pair.append(photo(p.image,'现在'));
        item.append(pair);
      }
      const op=(label,action)=>button(label,()=>run(action,{id:p.id}));
      if(['draw','research'].includes(p.stage)) item.append(row(op(p.paused?'继续':'暂停',p.paused?'resume':'pause'),op('取消计划','cancel')));
      else if(p.stage==='failed') item.append(row(op('重新查资料','retry'),op('移除记录','forgetPlan')));
      else item.append(op('移除计划记录','forgetPlan'));
    }
  }
  function growth() {
    const s=data.snapshots;
    const latest=s.at(-1);
    const lines=t=>[t.traits||'性格还在形成',t.style,t.saying?'常说「'+t.saying+'」':'',t.growth].filter(Boolean).join('\n');
    const c=card('今天的我 · '+data.today,latest?lines(latest):'还没有快照');
    c.append(toggle('偶尔沿用你们的口头禅','voice'));
    if(s.length>1) {
      const prev=card('和过去比一比');
      const select=node('select');select.setAttribute('aria-label','对比日期');
      for(const t of s.slice(0,-1).reverse()) select.add(new Option(t.day,t.day));
      const content=note('');
      const display=()=>{content.textContent=lines(s.find(t=>t.day===select.value));};
      select.onchange=display;display();prev.append(select,content);
    } else c.append(note('每天在本机留一份快照，第二天就可以对比。'));
    for(const pair of data.conflicts) {
      const item=card('我记得两种说法，哪条更准确？','① '+pair.a+'\n② '+pair.b);
      const keep=(label,key)=>button(label,()=>{
        if(key==='both' || confirm('只保留所选的记忆？另一条将从事实记忆中删除，聊天原文不变。')) run('resolve',{...pair,keep:key});
      });
      item.append(row(keep('保留①','a'),keep('保留②','b'),keep('两条都对','both')));
    }
    card('回复自查',data.audit.join('\n') || '近期记录里暂未发现重复回复、明显报时错误或未核实的到期承诺。');
  }
  function toggle(label,key) {return check(label,data[key],value=>run('settings',{key,value}));}
  async function gallery() {
    const token=revision;
    const wall=card('小屋的墙','选一幅画挂起来，或按旧画题画一次新的。重画不会把旧图上传。');
    if(data.frame) wall.append(row(photo(data.frame,'墙上的画'),button('取下',()=>run('frame',{image:''}))));
    const sky=node('select');sky.setAttribute('aria-label','模拟天气');
    for(const [key,name] of Object.entries({season:'随季节变化',clear:'晴天',rain:'下雨',snow:'下雪'})) sky.add(new Option(name,key));
    sky.value=data.weather;
    sky.onchange=()=>run('settings',{key:'weather',value:sky.value});
    wall.append(row('窗外 · 模拟天气',sky),row(toggle('每天自己挪一件家具','arrange'),toggle('桌面小动作','pet')));
    const g=await api.gallery();
    if(token!==revision || !active()) return;
    const list=[...g.originals,...g.editions.map(t=>({rel:t.image,title:t.note||'一起画的作品'}))];
    if(!list.length) return card('画廊还空着','有了像素画或共创作品就能在这里选画。');
    const c=card('从画册里挑一幅');
    const select=node('select');select.setAttribute('aria-label','选择旧画');
    list.forEach((item,i)=>select.add(new Option(item.title,String(i))));
    const preview=node('div');
    function choose() {
      const entry=list[+select.value];
      preview.replaceChildren(row(photo(entry.rel,'旧画'),button('挂到墙上',()=>run('frame',{image:entry.rel}))));
      planForm(preview,entry.title.slice(0,40),entry.rel);
    }
    select.onchange=choose;choose();c.append(select,preview);
  }
  function collection() {
    const c=card('收藏一件小东西','可以记下一片车票、一颗石头，也可以把孩子最近的兴趣收进来。收藏只用于本机展示和月册。');
    const name=input('名字'),desc=input('它是怎么来的？',240,true);
    const add=button('放进收藏盒',()=>run('treasure',{name:name.value,note:desc.value}));
    c.append(name,desc,row(add));
    for(const idea of data.ideas.slice(0,3)) c.append(button('＋ '+idea.subject,()=>{name.value=idea.subject;desc.value=idea.source;}));
    for(const t of data.treasures) card(t.name,t.note).append(remove('treasures',t.id));
  }
  function codes() {
    const c=card('只有我们懂的暗号','整句发送暗号就会收到约定的回复。可用来约定昵称、晚安仪式。触发的这轮聊天仅在本机处理。');
    const key=input('暗号，例如“小灯亮了”',40),reply=input('回应，例如“给你留了靠窗的位置。”',240,true);
    let id;
    const save=button('记下约定',()=>run('code',{id,key:key.value,reply:reply.value}));
    c.append(key,reply,save);
    for(const t of data.codes) card(t.key,t.reply).append(row(button('修改',()=>{
      id=t.id;key.value=t.key;reply.value=t.reply;save.textContent='保存修改';key.focus();
    }),remove('codes',t.id)));
  }
  function mailbox() {
    const c=card('给未来留封信','到指定日期才能在这里打开。按电脑日期封存，文件没有加密。写信给孩子可在到期后单独确认让它读。');
    const date=input('开启日期');date.type='date';date.min=data.today;
    const text=input('你写的信，或让孩子写信的主题（最多 100 字）',2000,true);
    c.append(date,text,row(button('封存我的信',()=>run('letter',{date:date.value,text:text.value})),
      button('请孩子写一封',()=>{if(text.value.length>100) return tell('给孩子的写作主题请控制在 100 字内。');run('write',{date:date.value,topic:text.value});})));
    for(const t of data.letters) {
      const item=card((t.author==='child'?'孩子写给你':'你写给孩子')+' · '+t.date,(t.text?'可以拆信了':'等待开启'));
      if(t.text) {
        const letter=node('details');letter.append(node('summary','拆开看看'),note(t.text));
        letter.ontoggle=()=>{if(letter.open && !t.opened) api.story('opened',{id:t.id}).then(()=>{t.opened=true;}).catch(()=>{});};
        if(t.author==='user') letter.append(button('让孩子读信回信',()=>run('answer',{id:t.id})));
        if(t.answer) letter.append(note(t.answer));
        item.append(letter);
      }
      item.append(remove('letters',t.id));
    }
  }
  function reading() {
    const b=data.book;
    card('一起读一本书','本机保存当前读物、书签和每页感想。按章节和篇幅分页，每次只在确认后发送当前页。').append(button(b?'换一本书':'从电脑选书',()=>run('book')));
    if(!b) return;
    const c=card(b.name,(b.page+1)+' / '+b.total+' 页'+(b.truncated?' · 只读到文件前段，请将后续内容分卷导入':''));
    const move=n=>button(n<0?'上一页':'下一页',()=>run('page',{page:b.page+n}));
    const prev=move(-1),next=move(1);prev.disabled=b.page===0;next.disabled=b.page+1===b.total;
    const index=input('页码');index.type='number';index.min=1;index.max=b.total;index.value=b.page+1;
    const page=note(b.text);page.classList.add('story-page');
    c.append(row(prev,next,index,button('跳转',()=>run('page',{page:Number(index.value)-1}))),page);
    if(b.note) c.append(node('strong','孩子的读书笔记'),note(b.note));
    c.append(row(button(b.note?'再读这页':'请孩子读这页',()=>run('read',{page:b.page})),button('移除读物',()=>{if(confirm('移除正文、书签和笔记？'))run('closeBook');})));
  }
  function month() {
    const c=card('每月成长纪念册','按本机记录自动整理，导出包含日记摘要、收藏和作品缩略图。请保管好导出文件。');
    const picker=input('月份');picker.type='month';picker.value=data.today.slice(0,7);
    const items=node('div');items.className='workshop-list';
    c.append(row(picker,button('保存离线月册',()=>run('export',{month:picker.value}))));
    root.append(items);
    async function load() {
      const token=++revision;
      try {
        const result=await api.story('month',{month:picker.value});
        if(token!==revision || !active()) return;
        items.replaceChildren(note(result.warning+'本月共 '+result.items.length+' 条记录'));
        for(const t of result.items.slice(0,60)) {
          const el=node('div',undefined,'wish-card');el.append(node('strong',t.date+' · '+t.title),note(t.detail||''));items.append(el);
        }
        if(result.items.length>60) items.append(note('预览前 60 条，导出时会保存全部记录。'));
      } catch(e){if(token===revision && active()) error(e);}
    }
    picker.onchange=load;load();
  }
  function render() {
    root.replaceChildren();
    const tabs=row();tabs.classList.add('story-tabs');
    for(const name of names) {
      const b=button(name,()=>{section=name;revision++;render();});
      b.setAttribute('aria-pressed',String(section===name));
      if(name==='成长' && data.conflicts.length || name==='信箱' && data.letters.some(t=>t.text && !t.opened)) b.classList.add('story-dot');
      tabs.append(b);
    }
    root.append(tabs);
    tell(data.today+' · '+(data.conflicts.length?'成长里有想和你核对的记忆':data.letters.some(t=>t.text && !t.opened)?'有信可以拆了':'今天也留一点小事'));
    const token=revision;
    Promise.resolve([plans,growth,gallery,collection,codes,mailbox,reading,month][names.indexOf(section)]())
      .catch(e=>{if(active() && token===revision) error(e);});
  }
  return {async open(current) {
    active=current;
    const token=++revision;
    root.replaceChildren();
    const result=await api.story('view');
    if(active() && token===revision) {data=result;render();}
  }};
})();
