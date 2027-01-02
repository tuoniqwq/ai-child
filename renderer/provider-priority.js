// 排序区只操作 ID，不重建下面正在编辑的接口、密钥和模型列表。
function createPriorityEditor({providers,active,choose,sync,canUse,updateVision}) {
  const el=id=>document.getElementById(id);
  const list=el('priority-list'),task=el('priority-task'),reset=el('priority-reset');
  const vision=el('set-image-vision-provider');
  const pixel=el('set-pixel-provider');
  const visionModel=el('set-image-vision-model');
  let routes={},dragged='',health=[],refreshId=0,priorVision;
  const node=(tag,text,css)=>{
    const n=document.createElement(tag);
    if(text!==undefined) n.textContent=text;
    if(css) n.className=css;
    return n;
  };
  function ordered(key) {
    const byId=new Map(providers().map(p=>[p.id,p]));
    const global=[active(),...(routes.global||[]),...byId.keys()];
    const ids=key==='global'?global:[...(routes[key]||[]),...global];
    return [...new Set(ids)].map(id=>byId.get(id)).filter(Boolean);
  }
  function included(key,p) {
    return !p.disabled && (key==='global' || !routes[key] || routes[key].includes(p.id));
  }
  function updateTarget() {
    const ids=routes.pixel;
    pixel.replaceChildren(new Option('跟随全局优先级',''));
    if(ids && ids.length!==1) {
      const opt=new Option(ids.length?'自定义顺序 · '+ids.length+' 家':'已暂停');
      opt.disabled=opt.selected=true;
      pixel.add(opt);
    }
    for(const p of ordered('pixel')) {
      const opt=new Option((p.name||p.id)+(p.disabled?'（停用）':!canUse(p)?'（待配置）':''),p.id);
      opt.disabled=!!p.disabled;
      pixel.add(opt);
    }
    if(ids?.length===1)pixel.value=ids[0];
    else pixel.selectedIndex=ids?1:0;
    vision.disabled=!!routes.vision;
    if(routes.vision) {
      priorVision??={id:vision.value,model:visionModel.value};
      const first=ordered('vision').find(p=>included('vision',p) && canUse(p));
      const target=first?.id || routes.vision[0] || '';
      if(vision.value!==target) {
        vision.value=target;
        visionModel.value=target===priorVision.id?priorVision.model:'';
      }
    } else if(priorVision) {
      vision.value=providers().some(p=>p.id===priorVision.id)?priorVision.id:'';
      visionModel.value=vision.value===priorVision.id?priorVision.model:'';
      priorVision=null;
    }
    updateVision();
  }
  function commit(rows,focus) {
    const key=task.value;
    if(key==='global') {
      routes.global=rows.map(p=>p.id);
      const first=rows.find(p=>!p.disabled && canUse(p)) || rows.find(p=>!p.disabled);
      choose(first?.id||'');
    } else {
      routes[key]=rows.filter(p=>included(key,p)).map(p=>p.id);
    }
    render();
    if(focus) [...list.children].find(n=>n.dataset.id===focus)?.focus({preventScroll:true});
  }
  function move(id,to) {
    sync();
    const rows=ordered(task.value),from=rows.findIndex(p=>p.id===id);
    if(from<0 || from===to || to<0 || to>=rows.length) return;
    rows.splice(to,0,rows.splice(from,1)[0]);
    commit(rows,id);
  }
  function toggle(id,checked) {
    sync();
    const key=task.value,rows=ordered(key);
    const p=rows.find(item=>item.id===id);
    if(!p) return;
    if(key==='global') p.disabled=!checked;
    else {
      const ids=rows.filter(item=>item===p?checked:included(key,item)).map(item=>item.id);
      if(!ids.length) {render();el('priority-tip').textContent='至少保留一家，或点右上角恢复默认顺序。';return;}
      routes[key]=ids;
    }
    commit(rows,id);
  }
  function render() {
    const key=task.value,global=key==='global',photo=key==='vision';
    const rows=ordered(key);
    reset.hidden=global;
    reset.disabled=!routes[key];
    reset.textContent=photo?'沿用图片设置':'跟随全局';
    const paused=Array.from(task.options).filter(o=>routes[o.value]?.length===0).map(o=>o.textContent);
    el('priority-paused').textContent=paused.length?'已暂停 '+paused.join('、')+'。请切换到对应功能，重新勾选服务商或恢复默认。':'';
    el('priority-paused').hidden=!paused.length;
    el('priority-tip').textContent=global?'从上到下尝试已勾选且配置完整的服务商。取消勾选会全局停用。':
      photo?(routes.vision?'保存时只选第一家可用的看图服务。请核对「图片」中的看图模型名。图片不会因请求失败转发。':'正在沿用「图片」中指定的接收方。调整下方顺序后可单独选定，图片不会因请求失败转发。'):
      (routes[key]?'独立顺序。只尝试本项勾选的服务商。':'当前跟随全局。调整顺序或勾选后单独生效。');
    list.replaceChildren();
    if(!rows.length) list.append(node('small','先添加一家服务商。'));
    let rank=0;
    rows.forEach((p,i)=>{
      const on=included(key,p),ready=on && canUse(p);
      const line=node('div',undefined,'priority-line'+(ready?'':' off'));
      line.dataset.id=p.id;line.tabIndex=-1;line.draggable=true;
      const label=p.name||p.id;
      const box=node('input');box.type='checkbox';box.checked=on;box.disabled=!global && !!p.disabled;
      box.setAttribute('aria-label',(global?'启用':'参与此功能')+' '+label);
      box.onchange=()=>toggle(p.id,box.checked);
      const name=node('div',undefined,'priority-name');
      const status=p.disabled?'已停用':!on?'不参与':!ready?'待配置':photo && !routes.vision?'沿用图片设置':rank===0?'首选':'备用';
      name.append(node('span',label),node('small',[status,p.model].filter(Boolean).join(' · ')));
      name.title=label+' '+(p.model||'');
      line.append(node('span',ready?String(++rank):'–','rank'),box,name);
      for(const [direction,icon,title] of [[-1,'↑','上移'],[1,'↓','下移']]) {
        const b=node('button',icon,'mini');
        b.type='button';b.disabled=i+direction<0 || i+direction>=rows.length || (!global && !on);
        b.title=title+' '+label;b.setAttribute('aria-label',b.title);
        b.onclick=()=>move(p.id,i+direction);line.append(b);
      }
      line.ondragstart=e=>{
        if(!global && !on) {e.preventDefault();return;}
        dragged=p.id;e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('text/plain',String(i+1));
      };
      line.ondragover=e=>{if(dragged) {e.preventDefault();line.classList.add('drag-over');}};
      line.ondragleave=()=>line.classList.remove('drag-over');
      line.ondrop=e=>{e.preventDefault();if(dragged) move(dragged,i);dragged='';};
      line.ondragend=()=>{dragged='';for(const row of list.children) row.classList.remove('drag-over');};
      list.append(line);
    });
    updateTarget();
    if(el('provider-health').open) showHealth();
  }
  function showHealth() {
    const target=el('health-rows');
    target.replaceChildren();
    for(const p of ordered('global')) {
      const h=health.find(r=>r.id===p.id);
      const wait=Math.ceil(((h?.until||0)-Date.now())/1000);
      const state=p.disabled?'已停用':!canUse(p)?'待配置':wait>0?'冷却约 '+wait+' 秒':!h?.count?'暂无请求':h.until?'等待重试':'可尝试';
      const box=node('article');
      box.append(node('strong',(p.name||p.id)+' · '+state,wait>0?'warn':''));
      if(h?.count) {
        box.append(node('small','成功 '+h.success+'/'+h.count+'（'+Math.round(100*h.success/h.count)+'%） · 平均 '+h.average+' ms · '+h.tokens.toLocaleString()+' token'+(h.unknown?' · '+h.unknown+' 次用量未知':'')));
        if(h.reason) box.append(node('small','上次失败 '+new Date(h.failedAt).toLocaleTimeString()+' · '+h.reason,'warn'));
      }
      target.append(box);
    }
  }
  async function refresh() {
    const id=++refreshId;
    try {
      const data=await window.child.getState('health');
      if(id!==refreshId) return;
      health=data.health||[];showHealth();
    } catch {if(id===refreshId) el('health-rows').textContent='暂时读不到统计';}
  }
  pixel.onchange=()=>{
    sync();
    if(!pixel.value)delete routes.pixel;
    else if(providers().some(p=>p.id===pixel.value && !p.disabled))routes.pixel=[pixel.value];
    render();
  };
  task.onchange=()=>{sync();render();};
  reset.onclick=()=>{delete routes[task.value];render();};
  el('provider-health').ontoggle=()=>{if(el('provider-health').open) refresh();};
  el('health-refresh').onclick=refresh;
  return {
    load(s) {
      priorVision=null;routes=structuredClone(s.routes||{});task.value='global';render();
      if(el('provider-health').open) refresh();
    },
    render,
    remove(id) {
      for(const [key,ids] of Object.entries(routes)) {
        routes[key]=ids.filter(x=>x!==id);
        if(key==='global' && !routes[key].length) delete routes[key];
      }
      render();
    },
    value:()=>structuredClone(routes)
  };
}
