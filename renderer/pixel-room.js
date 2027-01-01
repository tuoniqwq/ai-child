'use strict';
function createPixelRoom({control,perform}){
  const panel=$('room-home');
  const titles={walk:'散步',book:'读书',water:'浇花',rest:'打盹',show:'看画',scarf:'围巾',wave:'招手'};
  const icons={
    wave:'M3 11a9 8 0 1 1 5 7l-5 2 1-5Z M8 11h.1m4 0h.1m4 0h.1',
    show:'M3 4h18v16H3Z M3 16l6-6 5 5 3-3 4 5 M15 8h.1',
    scarf:'M4 6q8 4 16 0v7q-8 4-16 0Z M6 14l-1 7h6l1-6m-6 3h5',
    walk:'M12 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4M5 13l2-4 5-1 4 4h4M12 8l-2 7 5 2 1 5m-6-7-3 5-4 1',
    book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    water:'M4 10h11v10H4Z M4 11Q0 3 9 4q6 0 6 6M15 12l5-5 2 2-7 8',
    rest:'M19 15A8.5 8.5 0 0 1 9 4a8.5 8.5 0 1 0 10 11M17 3v6m-3-3h6'
  };
  for(const [id,label] of Object.entries(titles)){
    const button=control(label,()=>perform(id));
    button.id='pixel-'+id;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const line=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    line.setAttribute('d',icons[id]);svg.append(line);button.prepend(svg);
    $('pixel-actions').append(button);
  }
  function expand(on){
    panel.classList.toggle('expanded',on);
    $('pixel-expand').setAttribute('aria-pressed',String(on));
    $('pixel-expand').textContent=on?'收起':'放大';
  }
  $('pixel-expand').onclick=()=>expand(!panel.classList.contains('expanded'));
  function collapse(){
    if(!panel.classList.contains('expanded'))return false;
    expand(false);$('pixel-expand').focus();return true;
  }
  function controls(paused,custom){
    $('pixel-pause').textContent=paused?'播放':'暂停';
    $('home-hint').textContent=paused?'动画已暂停，点播放或选一个动作继续。':'点小人招手，点地板散步。浇花会给小花盆浇水，其余动作只预览。';
    $('pixel-scarf').disabled=!!custom;
    $('pixel-scarf').setAttribute('aria-pressed',String(pixelChild.scarf));
  }
  $('pixel-pause').onclick=()=>perform('pause');
  return {controls,collapse,leave:()=>expand(false)};
}
