'use strict';

const skillDesk=(()=>{
  const api=window.child.workshop.skills;
  function node(tag,text,cls) {
    const el=document.createElement(tag);
    if(text) el.textContent=text;
    if(cls) el.className=cls;
    return el;
  }
  async function open(current) {
    const host=document.getElementById('room-skills');
    const status=document.getElementById('workshop-status');
    const tell=text=>{if(current()) status.textContent=text;};
    const button=(text,run)=>{
      const b=node('button',text,'mini');
      b.type='button';
      b.onclick=async()=>{
        if(!current() || b.disabled) return;
        b.disabled=true;
        try { tell(''); await run(); }
        catch(err) { tell(err.message); }
        finally { b.disabled=false; }
      };
      return b;
    };
    async function act(action,value) {
      const data=await api(action,value);
      if(data && current()) render(data);
    }
    function editor(skill={}) {
      if(!current()) return;
      const card=node('div','','wish-card');
      card.append(node('strong',skill.draft?'检查草稿':skill.id?'编辑技能':'教一个新技能'));
      if(skill.notice) card.append(node('p',skill.notice,'wish-status'));
      function field(title,value,max,area=false) {
        const label=node('label',title);
        const input=node(area?'textarea':'input');
        input.maxLength=max;
        input.value=value || '';
        if(area) input.rows=6;
        label.append(input);
        card.append(label);
        return input;
      }
      const name=field('技能名',skill.name,32);
      const keys=field('什么时候用 · 触发词用逗号分开，每个至少两字',Array.isArray(skill.keys)?skill.keys.join('，'):skill.keys,256);
      keys.placeholder='例如 睡前故事，接着讲';
      const guide=field('怎么做 · 最多 600 字',skill.guide,600,true);
      guide.placeholder='例如 讲个小故事，每次结尾都留一个线索。';
      const serial=node('input');
      serial.type='checkbox';
      serial.checked=!!skill.serial;
      const label=node('label','睡前连载 · 保存前情，晚上 20–23 点可以邀请我听','skill-tick');
      label.prepend(serial);
      card.append(label,node('p','匹配时会把做法和连载前情发给聊天服务。请先去掉私人信息和不需要的指令。改写做法会重新计算熟练度。'));
      const controls=node('div','','workshop-row skill-tools');
      controls.append(button('检查并启用',()=>act('save',{id:skill.id,name:name.value,keys:keys.value,guide:guide.value,serial:serial.checked})),
        button('返回',()=>act('list')));
      card.append(controls);
      host.replaceChildren(card);
      name.focus();
    }
    function card(row) {
      const box=node('div','','wish-card');
      box.dataset.skill=row.id;
      const heading=node('div','','workshop-row');
      heading.append(node('strong',row.name),node('span',row.draft?'待确认':!row.enabled?'已暂停':
        row.level+' · 完成 '+row.done+' 次','wish-status'));
      box.append(heading);
      if(!row.draft) {
        const progress=node('progress');
        progress.max=row.done<1?1:row.done<5?5:20;
        progress.value=Math.min(progress.max,row.done);
        progress.setAttribute('aria-label',row.name+'熟练度');
        box.append(progress);
      }
      const details=node('details');
      details.open=row.draft;
      details.append(node('summary',row.fixed?row.keys.slice(0,3).join(' · '):'查看做法与记录'),
        node('p','触发词 · '+row.keys.join('、')),node('p',row.guide));
      if(row.serial) details.append(node('p',row.hasChapter?'睡前连载 · 已记下上一次的前情':'睡前连载 · 等待第一集'));
      if(row.retry) details.append(node('p','下次试试 · '+(row.retryText || '先确认关键细节，再分步尝试。'),'wish-status'));
      if(row.tries || row.failed) details.append(node('p','练习回复 '+row.tries+' 次 · 还要练 '+row.failed+' 次'));
      for(const log of row.recent) details.append(node('p',log.day+'　'+log.label,'wish-progress'));
      box.append(details);
      const tools=node('div','','workshop-row skill-tools');
      const action=(text,key)=>button(text,()=>act(key,row.id));
      if(!row.draft) tools.append(action(row.enabled?'暂停':'启用',row.enabled?'off':'on'));
      if(!row.fixed) tools.append(button(row.draft?'检查草稿':'编辑',()=>editor(row)));
      if(row.pending && row.enabled) tools.append(action('有帮助','good'),action('还要练','again'));
      if(row.hasChapter) tools.append(action('清除前情','forget'));
      if(!row.fixed) tools.append(action('删除','delete'));
      box.append(tools);
      return box;
    }
    function render(data) {
      if(!current()) return;
      tell(data.warning || '按需使用，每轮最多两项。暂停技能会保留原功能。');
      const bar=node('div','','workshop-row skill-tools');
      bar.append(button('教新技能',()=>editor()),button('导入 SKILL.md',async()=>{
        const preview=await api('import');
        if(preview) editor(preview);
      }),button('刷新',()=>act('list')));
      const rows=data.rows;
      const picks=node('details','','wish-card');
      picks.append(node('summary','试试现成的做法 · 先预览，再启用'));
      const templates=node('div','','workshop-row skill-tools');
      for(const sample of data.starters) templates.append(button(sample.name,()=>editor(sample)));
      picks.append(templates);
      host.replaceChildren(bar,node('p','完成真实操作或收到「有帮助」才会升级。练习记录留在这台电脑，不随记忆包导出。','skill-quiet'),
        ...(data.starters.length?[picks]:[]),
        ...rows.filter(s=>!s.fixed).map(card),node('strong','已有的本领'),...rows.filter(s=>s.fixed).map(card));
    }
    await act('list');
  }
  return {open};
})();
