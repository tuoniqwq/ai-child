// 故事页不把信件、读物和暗号写入 DOM 属性或浏览器存储。
const storyDesk=(()=>{
  const api=window.child.workshop, root=$('room-story');
  let continueDrawing;
  let section='计划', data, active, revision=0, dirty=false, draft=null;
  const pending=new Set();
  root.addEventListener('input',()=>{dirty=true;});
  const names=['计划','成长','画廊','收藏','约定','信箱','共读','月册','记忆','进度','日历','时光'];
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
    b.onclick=fn;
    return b;
  }
  function tell(text){$('workshop-status').textContent=text;}
  function error(e){tell(friendlyError(e));}
  async function run(action,value={},message='') {
    if(!active() || pending.has(action)) return;
    if(pending.size && !['pause','cancel','resume'].includes(action)) return tell('还有一项操作没结束，请稍等。');
    const token=++revision;
    pending.add(action);root.setAttribute('aria-busy','true');
    tell(['read','write'].includes(action)?'等待确认和模型回复…':'正在处理…');
    try {
      const result=await api.story(action,value);
      if(result.declined) {
        if(token===revision && active()) tell('它这次没有写，之前的内容还在。');
        return;
      }
      if(result.cancelled) {
        if(token===revision && active()) tell('已取消，填写的内容还在。');
        return;
      }
      if(['letter','write'].includes(action) && draft?.text===(value.text??value.topic) && draft.date===value.date) draft=null;
      if(token!==revision || !active()) return;
      if(action==='export') return tell(result.exported?'纪念册已保存，可以离线打开。':'已取消导出。');
      data=result;render();if(message) tell(message);
    } catch(e) { if(active() && token===revision) error(e); }
    finally {
      pending.delete(action);
      if(!pending.size) {
        root.removeAttribute('aria-busy');
        if(token!==revision && active()) refresh().catch(error);
      }
    }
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
        const b=button(idea.subject,()=>{dirty=true;topic.value=idea.subject;topic.title=idea.source;topic.focus();});
        b.title=idea.source;chips.append(b);
      }
      topic.oninput=()=>{topic.title='';};
    }
    if(!data.draw || !data.web) c.append(note((data.draw?'':'自主画图或主动联系未开启。')+(data.web?'':'查资料需要自主联网权限。')+'未开启的步骤会等待。'));
    for(const p of data.plans) {
      const stage=p.label;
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
    goalCard();
  }
  function goalCard() {
    const g=data.goal;
    const c=card('长期目标',g?data.goalLabel:'只记录真实活动，同一天算一次。不用连续打卡，也不会自动调用模型。');
    const span=node('select');span.setAttribute('aria-label','目标天数');
    for(const n of [7,14,21,28]) if(!g || n>=g.days.length) span.add(new Option(n+' 天',String(n)));
    span.value=String(g?.target||14);
    const act=op=>run('goal',{op,target:Number(span.value)});
    if(!g) {
      const kind=node('select');kind.setAttribute('aria-label','目标类型');
      for(const [value,label] of [['reading','一起读书 · 留下笔记'],['drawing','分享画作 · 发到聊天'],['interest','新兴趣 · 独处思考']])
        kind.add(new Option(label,value));
      c.append(row(kind,span,button('开始目标',()=>run('goal',{op:'start',kind:kind.value,target:Number(span.value)}))));
      return;
    }
    const meter=node('progress');meter.max=g.target;meter.value=g.days.length;meter.setAttribute('aria-label',data.goalLabel);
    c.append(meter,note(g.days.join(' · ')||'还没有记录，慢慢来。'));
    const actions=row(span,button('调整天数',()=>act('target')));
    if(g.days.length<g.target) actions.append(button(g.paused?'继续目标':'暂停目标',()=>act(g.paused?'resume':'pause')));
    actions.append(button('清除目标',()=>{if(confirm('清除目标和计数？原来的笔记和画作都会保留。')) act('clear');}));
    c.append(actions);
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
    const token=revision;
    const diary=card('心情与自己的打算');
    api.story('inner').then(info=>{
      if(!active() || token!==revision) return;
      diary.append(note('现在 · '+info.current));
      if(info.feelings.length) {
        const list=node('details');
        list.append(node('summary','翻看最近的感受'));
        for(const line of info.feelings) list.append(note(line));
        diary.append(list);
      }
      for(const idea of info.ideas) diary.append(note(idea));
      if(info.shared?.length) {
        const moments=node('details');
        moments.append(node('summary','一起留下的记录'));
        for(const item of info.shared) moments.append(note(item));
        diary.append(moments);
      }
      if(info.drafts?.length) {
        const drafts=node('div',undefined,'wish-card');
        drafts.append(node('strong','还没画完的画'),note('先留在本机。接着画会打开原画，不会自动上传、改图或发消息。'));
        let shown=0;
        const more=button('再看一些草稿',showMore);
        function showMore() {
          if(!active() || token!==revision) return;
          more.remove();
          for(const d of info.drafts.slice(shown,shown+12)) {
            const item=row(photo(d.image,'未完成的像素画'),note(new Date(d.time).toLocaleDateString()+' · '+d.label));
            if(d.resume && continueDrawing) item.append(button('打开一起画',()=>continueDrawing(d.image)));
            drafts.append(item);
            shown++;
          }
          if(shown<info.drafts.length) drafts.append(more);
        }
        showMore();
        diary.append(drafts);
      }
      diary.append(note('打算可以改变，也可以放下。这里的想法不会变成提醒或约定。'));
    }).catch(e=>{if(active() && token===revision) error(e);});
    const views=card('慢慢形成的看法','只有它自己愿意写下理由时，才会留在这里。');
    api.story('opinions').then(items=>{
      if(!active() || token!==revision || !items.length) return;
      const list=node('details');
      list.append(node('summary','翻看 '+items.length+' 条记录'));
      for(const t of items.reverse()) list.append(note(new Date(t.time).toLocaleDateString()+' · '+(t.before?'以前「'+t.before+'」\n现在 · ':'')+t.text+'\n缘由 · '+t.why));
      views.append(note(items[0].text),list);
    }).catch(e=>{if(active() && token===revision) error(e);});
    for(const pair of data.conflicts) {
      const item=card('我记得两种说法，哪条更准确？','① '+pair.a+'\n② '+pair.b);
      const keep=(label,key)=>button(label,()=>{
        if(key==='both' || confirm('只保留所选的记忆？将同步移除事实和个人档案中的同一条旧说法，聊天原文不变。')) run('resolve',{...pair,keep:key});
      });
      item.append(row(keep('保留①','a'),keep('保留②','b'),keep('两条都对','both')));
    }
    const audit=card('回复自查',data.audit.join('\n') || '近期记录里暂未发现重复回复、明显报时错误或未核实的到期承诺。');
    audit.append(toggle('用当前对话模型复核部分回复','semantic'),
      note('遇到追问、质疑或声称操作完成时，可能额外发送本轮纯文字问答，使用性格成长额度。仅提示可能的问题，不会改写聊天。'));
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
    wall.append(row('窗外 · 模拟天气',sky),row(toggle('每天可以挪一件家具','arrange'),toggle('桌面小动作','pet')));
    const g=await api.gallery();
    if(token!==revision || !active()) return;
    const list=[...g.originals,...g.editions.map(t=>({rel:t.image,title:t.note||'一起画的作品'}))];
    if(!list.length) return card('画廊还空着','有了像素画或共创作品就能在这里选画。');
    if(list.length>1) compareArt(list);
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
    const date=input('开启日期');date.type='date';
    // 按主进程给出的本地日历日加一天，避免时区和夏令时改变可选日期。
    date.min=new Date(Date.parse(data.today)+86400000).toISOString().slice(0,10);
    const text=input('你写的信，或让孩子写信的主题（最多 100 字）',2000,true);
    if(draft) {date.value=draft.date;text.value=draft.text;}
    date.oninput=text.oninput=()=>{draft={date:date.value,text:text.value};};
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
    card('一起读一本书','本机保存读物、书签和笔记。确认后发送当前页，可另外勾选带上前文笔记。').append(button(b?'换一本书':'从电脑选书',()=>run('book')));
    if(!b) return;
    const c=card(b.name,(b.page+1)+' / '+b.total+' 页'+(b.truncated?' · 只读到文件前段，请将后续内容分卷导入':''));
    if(b.flowers?.length){
      const marks=row();
      for(const f of b.flowers){
        const mark=button('✿ '+f.title+' · 第 '+(f.page+1)+' 页',()=>run('page',{page:f.page}));
        mark.style.color=f.color;mark.setAttribute('aria-pressed',String(f.page===b.page));marks.append(mark);
      }
      c.append(marks);
    }
    const move=n=>button(n<0?'上一页':'下一页',()=>run('page',{page:b.page+n}));
    const prev=move(-1),next=move(1);prev.disabled=b.page===0;next.disabled=b.page+1===b.total;
    const index=input('页码');index.type='number';index.min=1;index.max=b.total;index.value=b.page+1;
    const page=note(b.text);page.classList.add('story-page');
    c.append(row(prev,next,index,button('跳转',()=>run('page',{page:Number(index.value)-1}))),page);
    if(b.note) c.append(node('strong','孩子的读书笔记'),note(b.note));
    const carry=check('这次带上前面最多三页的笔记',false);
    if(b.previous) {
      const preview=node('details');preview.append(node('summary','查看将附带的笔记'),note(b.previous));
      c.append(carry,preview);
    }
    c.append(row(button(b.note?'再读这页':'请孩子读这页',()=>run('read',{page:b.page,carry:carry.box.checked,
      preview:{text:b.text,previous:carry.box.checked?b.previous:''}})),button('移除读物',()=>{if(confirm('移除正文、书签和笔记？'))run('closeBook');})));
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
  function invite(container,label,action,value,after) {
    const reply=note(''), token=revision;
    const trigger=button(label,async()=>{
      if(pending.size || !trigger.isConnected) return tell('请等上一轮结束。');
      pending.add(action);trigger.disabled=true;
      reply.textContent='等待确认和回应…';
      try {
        const response=await api.story(action,value());
        if(!active() || token!==revision || !trigger.isConnected) return;
        reply.textContent=response.cancelled?'留在本机看。':response.text || (response.redraw?'它想再画一次。':'这次没有留下想说的话。');
        if(response.redraw) after?.();
      } catch(e) {if(trigger.isConnected) reply.textContent=friendlyError(e);}
      finally {pending.delete(action);trigger.disabled=false;}
    });
    container.append(trigger,reply);
  }
  function compareArt(list) {
    const c=card('两幅画放在一起','先在本机看。邀请它聊聊时，确认后才会发送两幅图。');
    const picks=[0,1].map((n)=>{
      const s=node('select');s.setAttribute('aria-label',n?'第二幅作品':'第一幅作品');
      for(const [i,t] of list.entries()) {
        const date=t.rel.match(/-(\d{4})(\d{2})(\d{2})-/);
        s.add(new Option((date?date.slice(1).join('.')+' · ':'')+t.title,i));
      }
      s.selectedIndex=n;return s;
    });
    const columns=node('div',undefined,'art-pair'), action=node('div');
    c.append(columns,action);
    function show(){
      columns.replaceChildren();action.replaceChildren();
      for(const [i,s] of picks.entries()){
        const t=list[s.selectedIndex], side=node('div');
        side.append(s,photo(t.rel,i?'第二幅画':'第一幅画'));columns.append(side);
      }
      const [left,right]=picks.map(s=>list[s.selectedIndex].rel);
      if(left===right) return action.append(note('选两幅不同的画吧。'));
      invite(action,'邀请它看看区别','compare',()=>({left,right}));
    }
    for(const s of picks) s.onchange=show;
    show();
  }
  async function calendar() {
    const c=card('共同生活日历','选一天，看看那天留下了什么。聊天节选只在本机显示。');
    const date=input('翻到哪天');date.type='date';date.value=data.today;date.max=data.today;
    const contents=node('div',undefined,'workshop-list');
    let serial=0;
    const token=revision;
    function shift(delta){
      if(!date.value) return;
      if(delta<0) date.stepDown(); else if(date.value<data.today) date.stepUp();
      load();
    }
    c.append(row(button('前一天',()=>shift(-1)),date,button('后一天',()=>shift(1))));
    root.append(contents);
    async function load(){
      const id=++serial;
      const current=()=>id===serial && token===revision && active();
      contents.replaceChildren(note('正在翻记录…'));
      try {
        const result=await api.story('calendar',{day:date.value});
        if(!current()) return;
        const {history,room,plans,cards,opinions,warning}=result;
        contents.replaceChildren();
        const block=(title,detail)=>{
          const el=node('div',undefined,'wish-card');el.append(node('strong',title));
          if(detail) el.append(note(detail));
          contents.append(el);return el;
        };
        if(warning || history.warning) contents.append(note([warning,history.warning].filter(Boolean).join('\n')));
        if(room) {
          const scene=block('那天的小屋'), canvas=node('canvas'), select=node('select');
          canvas.width=240;canvas.height=150;canvas.className='day-room';
          select.setAttribute('aria-label','那天的房间');
          for(const [id,name] of Object.entries(houseKit.rooms)) select.add(new Option(name,id));
          scene.append(select,canvas);
          const view={canvas,book:room.book,decor:room.decor,uses:room.uses,blocks:room.blocks,bookPage:room.bookPage,
            shelfSpace:room.items.find(p=>p.id==='shelf')?.space};
          let wall;
          function paint(){view.space=select.value;drawRoom(room.items.filter(p=>p.space===select.value),new Date(room.time),room.weather,wall,view);}
          select.onchange=paint;paint();
          for(const rel of new Set([room.frame,room.canvasArt].filter(Boolean))) {
            window.child.readImage(rel,{thumb:true}).then(async pic=>{
              if(!pic.ok) throw Error();
              const img=new Image();img.src=pic.dataUrl;await img.decode();
              if(!current()) return;
              if(room.frame===rel) wall=img;
              if(room.canvasArt===rel) view.canvasArt=img;
              paint();
            }).catch(()=>{if(current()) scene.append(note('有一幅旧画已经读不到了。'));});
          }
        }
        for(const p of plans) block((p.by==='user'?'你':'孩子')+'的约定 · 那天'+p.when+' · 目前'+p.state,p.text);
        for(const v of opinions) block('当时的看法',v.text+'\n'+v.why);
        if(history.count){
          const chats=block('聊了 '+history.count+' 条','展示最后 '+history.lines.length+' 条的节选，完整内容在「记录」。');
          for(const t of history.lines) chats.append(note(new Date(t.time).toLocaleTimeString()+' · '+(t.role==='user'?'你':'孩子')+'　'+t.text));
        }
        let pos=0;
        const more=button('再翻 12 条',page);
        function page(){
          more.remove();
          for(const t of cards.slice(pos,pos+12)){
            const el=block(t.title,t.detail);
            if(t.image) el.append(photo(t.image,t.title));
          }
          pos+=12;if(pos<cards.length) contents.append(more);
        }
        page();
        if(!contents.childElementCount) contents.append(note('这一天没有找到记录。'));
      } catch(e) { if(current()) contents.replaceChildren(note(friendlyError(e))); }
    }
    date.onchange=load;await load();
  }
  async function capsules() {
    const token=revision;
    const c=card('时间胶囊 · 那时的自己','从昨天以前的记录里挑一天。你可以自己翻看，也可以邀请它重读。它可以安静地看完。');
    c.append(toggle('允许它偶尔自己翻看','revisit'),
      note('只在性格成长的独处轮次中，最多每周带入一条满 30 天的旧看法、用色或留画日期。不会自动发送画面、日记或信件。'));
    const {items,warning,revisits}=await api.story('capsules');
    if(!active() || token!==revision) return;
    if(warning) c.append(note(warning));
    if(revisits.length) {
      const shelf=node('details');shelf.append(node('summary','它自己留下的话'));
      for(const r of revisits.reverse()) shelf.append(note(r.day+' · 回望 '+r.past+'\n'+r.text));
      c.append(shelf);
    }
    if(!items.length) return c.append(note('以前还没留下合适的材料。等有了画、日记或心愿再来看吧。'));
    const picker=node('select'), detail=node('div',undefined,'capsule-notes');
    picker.setAttribute('aria-label','胶囊日期');
    for(const [i,item] of items.entries()) picker.add(new Option(item.day+(item.image?' · 有画':''),i));
    function open(){
      const t=items[picker.selectedIndex];
      detail.replaceChildren();
      const art=check('也让它看这张画（发送给看图服务）',false);
      if(t.image) detail.append(photo(t.image,t.title),note(t.title),art);
      for(const n of t.notes) detail.append(note(n));
      const idea=node('div');
      invite(detail,'邀请它回顾','revisit',()=>({day:t.day,preview:JSON.stringify(t),includeArt:!!t.image && art.box.checked}),()=>{
        idea.replaceChildren(note('它有重画的想法。想把这件事约下来，再确认计划。'));
        planForm(idea,t.title||'',t.image||'');
      });
      detail.append(idea);
    }
    picker.onchange=open;
    c.append(row(picker,button('随手翻一天',()=>{picker.selectedIndex=Math.floor(Math.random()*items.length);open();})),detail);
    open();
  }

  async function memories() {
    const token=revision;
    const top=card('它是怎么记住的','改正后以新说法为准，过去的聊天和日记保持原样。展开可核对原话，找不到就不补写。');
    const search=input('找一条记忆');
    top.append(search);
    const records=await api.story('facts');
    if(!active() || token!==revision) return;
    const results=node('div',undefined,'workshop-list');
    root.append(results);
    function list(){
      results.replaceChildren();
      const filtered=records.filter(f=>f.text.includes(search.value.trim()));
      if(!filtered.length) results.append(note('还没有符合的记忆。'));
      let pos=0;
      const more=button('再看 20 条',page);
      function page(){
        more.remove();
        for(const f of filtered.slice(pos,pos+20)){
          const item=node('details',undefined,'wish-card');
          const source=({taught:'亲自教的',confirmed:'你核对过',reflected:'对话归纳'})[f.source] || '来源不详';
          const stamp=t=>Number.isFinite(Date.parse(t))?new Date(t).toLocaleString():'日期不详';
          item.append(node('summary',f.text),note(source+' · '+stamp(f.time)));
          if(f.correctedAt) item.append(note('更正于 '+stamp(f.correctedAt)));
          if(f.at) {
            const sourceLine=note(stamp(f.at)+(f.excerpt?' · 原话「'+f.excerpt+'」':' · 展开后查找归档'));
            item.append(sourceLine);
            if(!f.excerpt) item.ontoggle=async()=>{
              if(!item.open) return;
              item.ontoggle=null;
              try{
                const original=await api.story('quote',{index:f.index,text:f.text,at:f.at});
                sourceLine.textContent=stamp(f.at)+(original?' · 原话「'+original+'」':' · 未找到可核对的原话');
              }catch{sourceLine.textContent=stamp(f.at)+' · 归档暂时无法读取';}
            };
          } else if(f.source==='reflected') item.append(note('没有可核对的原话。'));
          const value=input('请写下准确的说法',200,true); value.value=f.text;
          const save=button('核对并保存',async()=>{
            if(save.disabled || token!==revision) return;
            save.disabled=true;
            try {
              const next=await api.story('correct',{index:f.index,old:f.text,time:f.time,text:value.value});
              if(!active() || token!==revision) return;
              records.splice(0,records.length,...next);list();tell('已核对，本轮之后按新说法记。');
            } catch(e){if(active() && token===revision) error(e);}
            finally{save.disabled=false;}
          });
          item.append(value,save);results.append(item);
        }
        pos+=20;
        if(pos<filtered.length) results.append(more);
      }
      page();
    }
    search.oninput=list;list();
  }

  async function progress() {
    const token=revision;
    card('说过的事，后来呢','心愿可以放下。只有记录到完成或分享，才会显示对应状态。')
      .append(button('刷新进度',()=>{revision++;render();}));
    const [rows,health]=await Promise.all([api.story('progress'),api.story('health')]);
    if(!active() || token!==revision) return;
    const status=card('后台状态',health.rows.map(r=>r.join(' · ')).join('\n'));
    const details=node('details');
    details.append(node('summary','本次运行的后台记录（最近 24 组）'));
    if(!health.events.length) details.append(note('暂无记录。检查状态不会发起模型请求。'));
    for(const e of health.events) details.append(note(new Date(e.time).toLocaleString()+' · '+e.kind+' · '+e.result+
      (e.count>1?' × '+e.count:'')));
    status.append(details);
    if(!rows.length) return card('还没有待办、约定或画画心愿');
    for(const t of rows) {
      const day=Number.isFinite(Date.parse(t.time))?new Date(t.time).toLocaleDateString():'日期未记录';
      const item=card(t.text,t.type+' · '+day+(t.due?' · 约在 '+new Date(t.due).toLocaleString():''));
      item.append(node('span',t.status,'wish-status'));
    }
  }

  function render() {
    dirty=false;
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
    Promise.resolve([plans,growth,gallery,collection,codes,mailbox,reading,month,memories,progress,calendar,capsules][names.indexOf(section)]())
      .catch(e=>{if(active() && token===revision) error(e);});
  }
  async function refresh() {
    const token=revision;
    const idle=()=>active?.() && !pending.size && !dirty && token===revision && !root.querySelector('details[open]');
    if(!idle() || !['计划','成长','信箱'].includes(section)) return;
    const result=await api.story('view');
    if(!idle() || JSON.stringify(data)===JSON.stringify(result)) return;
    data=result;revision++;render();
  }
  return {refresh,async open(current,target,openDraft) {
    continueDrawing=openDraft;
    if(names.includes(target)) section=target;
    active=current;
    const token=++revision;
    root.replaceChildren();
    const result=await api.story('view');
    if(active() && token===revision) {data=result;render();}
  }};
})();
