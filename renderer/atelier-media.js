'use strict';
const atelierMedia=(()=>{
  // 每次只播放一首，用本机合成器。关闭创作间、切页或隐藏窗口立即停止。
  let audio,release;
  function stop(){
    release?.();release=null;
    const old=audio;audio=null;
    if(old)old.close().catch(()=>{});
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
  async function play(song,button,hum){
    const same=button.dataset.playing;
    stop();
    if(same)return;
    const ctx=new AudioContext();audio=ctx;
    const label=button.textContent;
    const duration=({轻快:.23,安静:.44,温暖:.34})[song.mood] || .34;
    let timer;
    release=()=>{clearTimeout(timer);button.textContent=label;delete button.dataset.playing;};
    button.dataset.playing='yes';button.textContent='停止';
    try{
      await ctx.resume();
      if(ctx!==audio)return;
      synthesize(ctx,song,hum,duration);
      timer=setTimeout(stop,1000*(duration*song.notes.length+1));
    }catch(error){
      if(ctx!==audio)return;
      stop();
      throw error;
    }
  }
  function synthesize(ctx,song,hum,duration){
    const offset=ctx.currentTime+.06;
    song.notes.forEach((n,i)=>{
      const start=offset+i*duration,base=(hum?196:392)*2**(n/12);
      const voice=ctx.createOscillator(),gain=ctx.createGain();
      voice.type=hum?'triangle':'sine';
      voice.frequency.setValueAtTime(base*(hum ? .982 : 1),start);
      voice.frequency.exponentialRampToValueAtTime(base,start+.045);
      gain.gain.setValueAtTime(.0001,start);
      gain.gain.exponentialRampToValueAtTime(hum ? .065 : .052,start+(hum ? .05 : .012));
      gain.gain.exponentialRampToValueAtTime(.0001,start+duration*(hum?1.3:1.95));
      voice.connect(gain).connect(ctx.destination);voice.start(start);voice.stop(start+duration*2);
    });
  }
  // 只播放手选的本机视频，分享前固定预览帧。切换文件会销毁旧帧与对象 URL。
  function movie(box,{el,button,note,run,tell,vision}) {
    const file=el('input'),video=el('video'),preview=el('img'),reply=note('');
    file.type='file';file.accept='video/*,image/png,image/jpeg,image/webp';
    file.setAttribute('aria-label','选择本机影片或截图');
    video.controls=true;video.preload='metadata';video.hidden=true;
    preview.alt='将要分享的这一帧';preview.hidden=true;
    let url='',frame='',version=0;
    function clearFrame(){frame='';preview.removeAttribute('src');preview.hidden=true;share.disabled=true;reply.textContent='';}
    function clean(){
      version++;video.pause();video.removeAttribute('src');video.load();video.hidden=true;
      if(url)URL.revokeObjectURL(url);
      url='';clearFrame();capture.disabled=true;
    }
    function shot(source,w,h) {
      clearFrame();
      if(!w||!h)return tell('播放到想分享的画面，再截一帧。');
      const canvas=el('canvas'),scale=Math.min(1,960/Math.max(w,h));
      canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
      canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
      frame=canvas.toDataURL('image/jpeg',.82);
      preview.src=frame;preview.hidden=false;share.disabled=!vision;
    }
    const capture=button('截取这一帧',()=>{video.pause();shot(video,video.videoWidth,video.videoHeight);});
    const share=button('请它看这一帧',async()=>{
      if(!frame)return;
      const current=frame,seq=version;
      const result=await run('frame',{frame});
      if(seq!==version || current!==frame){
        share.disabled=!frame || !vision;
        capture.disabled=!url || video.readyState<2;
      }else if(result)reply.textContent=result.reaction||'它这次想安静地看一会儿。';
    });
    const clear=button('清除画面',()=>{clean();file.value='';});
    capture.disabled=share.disabled=true;
    file.onchange=async()=>{
      release=dispose;
      clean();const picked=file.files[0],seq=version;
      if(!picked)return;
      if(picked.type.startsWith('image/')){
        if(picked.size>8*1024*1024)return tell('截图请小于 8 MB。');
        try{
          const size=imageDimensions(new Uint8Array(await picked.slice(0,65536).arrayBuffer()));
          if(!size)throw Error('图片格式不支持');
          checkPixels(size);
          const bitmap=await createImageBitmap(picked);
          try{if(seq===version)shot(bitmap,bitmap.width,bitmap.height);}finally{bitmap.close();}
        }catch{if(seq===version)tell('读不到截图，请换一张较小的 PNG 或 JPEG。');}
      }else{
        url=URL.createObjectURL(picked);video.src=url;video.hidden=false;
      }
    };
    video.onloadeddata=()=>{capture.disabled=!url;};
    video.onerror=()=>{capture.disabled=true;if(url)tell('这部影片无法在这里播放，可以用播放器截图，再选择截图。');};
    box.append(note('选择本机影片或截图。只有你截取、预览并逐次确认的画面才会交给看图服务。不录屏、不发声音。'),
      file,video,capture,preview,share,clear,reply);
    if(!vision)box.append(note('看图服务尚未开启，可以先在本机播放。'));
    function dispose(){clean();file.value='';}
    release=dispose;
  }
  // 纸上群岛是想象中的路线，不推断地理坐标。
  function islands(canvas,places,point,highlight) {
    const c=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
    c.fillStyle='#273c53';c.fillRect(0,0,w,h);
    for(let y=10;y<h;y+=14)for(let x=9;x<w;x+=16){
      c.fillStyle='#3a566a';c.fillRect(x+(y%4),y,4,1);
    }
    for(const [x,y,r] of [[39,33,26],[92,63,15],[143,31,35],[204,69,20],[62,92,17],[226,16,9]]){
      for(let i=-r;i<=r;i++){
        const height=Math.round(Math.sqrt(r*r-i*i)*.58+Math.sin(i*.33)*2);
        const a=y-height+Math.round(Math.sin(i*.18)*4);
        c.fillStyle='#c89b76';c.fillRect(x+i,a,1,height*2+2);
        c.fillStyle='#6c9982';c.fillRect(x+i,a+1,1,height*2-2);
      }
      c.fillStyle='#436b63';c.fillRect(x-5,y-3,8,7);c.fillRect(x+4,y-2,5,6);
      c.fillStyle='#abd19b';c.fillRect(x-3,y-6,4,4);c.fillRect(x+5,y-4,3,3);
    }
    const xy=p=>[Math.round((w-12)*p.x/100)+6,Math.round((h-12)*p.y/100)+6];
    c.beginPath();places.forEach((p,i)=>i?c.lineTo(...xy(p)):c.moveTo(...xy(p)));
    c.setLineDash([2,3]);c.strokeStyle='#ffde9a';c.stroke();c.setLineDash([]);
    if(highlight){
      const [x,y]=xy(highlight);
      c.strokeStyle='#fff8d2';c.strokeRect(x-5.5,y-5.5,11,11);
    }
    for(const p of [...places,...(point?[point]:[])]){
      const [x,y]=xy(p);c.fillStyle='#382740';c.fillRect(x-2,y-4,6,7);
      c.fillStyle=p===point?'#ffe385':'#eb8b71';c.fillRect(x-2,y-5,5,5);c.fillRect(x,y,1,3);
      c.fillStyle='#fff3ce';c.fillRect(x,y-4,1,2);
    }
  }
  function branches(canvas,tree) {
    const c=canvas.getContext('2d');
    c.fillStyle='#1b2436';c.fillRect(0,0,240,96);
    for(let i=0;i<38;i++){c.fillStyle='#8c95ac';c.fillRect(i*43%240,i*71%79,1,1);}
    c.fillStyle='#354a48';c.fillRect(0,86,240,10);c.fillStyle='#648374';c.fillRect(0,86,240,2);
    c.fillStyle='#b98861';c.fillRect(117,23,6,64);
    tree.slice(-20).forEach((r,i)=>{
      const side=i%2?1:-1,y=81-Math.floor(i/2)*5,x=120+side*(26+((i*23)%61));
      c.strokeStyle='#b98861';c.lineWidth=2;c.beginPath();c.moveTo(120,y);c.lineTo(x,y-17);c.stroke();
      c.fillStyle=({'放下':'#cb9072','追问':'#9bbde1','变化':'#ffe097','告一段落':'#b29aca'})[r.type]||'#8ed1a6';
      c.fillRect(x-6,y-21,13,8);c.fillRect(x-4,y-24,8,14);c.fillStyle='#ffefbb';c.fillRect(x-2,y-21,3,2);
    });
  }
  return {stop,play,movie,islands,branches};
})();
