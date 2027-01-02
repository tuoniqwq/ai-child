// 只在用户点击后开启。不保留滚动录音，单次片段从点击录制时起采集。
(() => {
  const status=$('sound-status'), toggle=$('sound-toggle'), record=$('sound-record');
  const play=$('sound-play'), share=$('sound-share'), clear=$('sound-clear');
  const RATE=16000, labels=['安静','轻微','明显','较响'];
  let context, stream, source, meter, timer, recorder, watchdog, player, clip;
  let starting=false, sending=false, generation=0, last=-1, reported=0;
  const webUrl=$('web-sound-url'),read=$('web-sound-read');
  let loading=false,webId,preview,chatRequest;
  window.soundActive=()=>!!(starting || stream || sending || loading);
  function render() {
    const on=!!stream;
    toggle.disabled=starting || sending || (!on && (loading || !!clip));
    toggle.textContent=starting?'正在开启…':on?'关闭音量感知':'开启音量感知';
    $('btn-sound').setAttribute('aria-pressed',String(on));
    $('btn-sound').querySelector('span').textContent=on?'声音·开':'声音';
    $('btn-sound').title=on?'正在感知电脑音量，点击管理':'电脑声音 / 听网站音频';
    read.disabled=webUrl.disabled=!!(starting || loading || sending || recorder || clip);
    record.disabled=!on || !!recorder || sending || !!player || loading || !!clip;
    play.disabled=share.disabled=!clip || sending || !!player;
    clear.disabled=(!clip && !recorder) || sending;
    $('sound-close').disabled=sending;
  }
  function discard() {
    generation++;
    if(loading || webId)window.child.cancelWebSound().catch(()=>{});
    loading=false;
    webId=null;
    preview?.close().catch(()=>{});
    preview=null;
    clearTimeout(watchdog);
    if (recorder) {
      source.disconnect(recorder);
      recorder.disconnect();
      recorder.onaudioprocess=null;
      recorder=null;
    }
    if (player) { player.onended=null; player.stop(); player=null; }
    clip?.fill(0);
    clip=null;
    status.textContent='';
    render();
  }
  function shutdown(message='') {
    discard();
    clearInterval(timer);
    stream?.getTracks().forEach(track=>track.stop());
    stream=null;
    context?.close().catch(()=>{});
    context=source=meter=null;
    last=-1;
    $('sound-meter').value=0;
    $('sound-value').textContent='已关闭';
    window.child.soundLevel(-1).catch(()=>{});
    status.textContent=message;
    render();
  }
  function monitor() {
    const samples=new Float32Array(meter.fftSize);
    timer=setInterval(()=>{
      if (!stream) return;
      if (context.state==='suspended') context.resume().catch(()=>{});
      meter.getFloatTimeDomainData(samples);
      let sum=0;
      for (const v of samples) sum+=v*v;
      const db=10*Math.log10(sum/samples.length+1e-10);
      const level=db<-65?0:db<-38?1:db<-18?2:3;
      $('sound-meter').value=Math.max(0,Math.min(100,(db+65)*100/65));
      $('sound-value').textContent=labels[level];
      const age=Date.now()-reported;
      if ((level!==last && age>=750) || age>=5000 || age<0 || last<0) {
        last=level;
        reported=Date.now();
        window.child.soundLevel(level).catch(()=>{last=-1;});
      }
    },250);
  }
  toggle.onclick=async()=>{
    if (stream) { shutdown(); return; }
    starting=true;
    render();
    const id=++generation;
    try {
      const captured=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true,systemAudio:'include'});
      captured.getVideoTracks().forEach(track=>track.stop());
      if (id!==generation) { captured.getTracks().forEach(track=>track.stop()); return; }
      stream=captured;
      const track=stream.getAudioTracks()[0];
      if (!track || track.readyState!=='live') throw Error('无可用播放设备');
      track.onended=()=>shutdown('电脑声音已断开，请重新开启。');
      context=new AudioContext({sampleRate:RATE});
      source=context.createMediaStreamSource(new MediaStream([track]));
      meter=context.createAnalyser();
      meter.fftSize=4096;
      source.connect(meter);
      await context.resume();
      if (id!==generation) { shutdown(); return; }
      status.textContent='正在本机测量音量，未录制。';
      monitor();
    } catch (err) {
      console.warn('[电脑声音] '+err.name+' '+err.message);
      shutdown('无法读取电脑声音。请检查 Windows 播放设备后重新开启。');
    } finally { starting=false; render(); }
  };
  record.onclick=()=>{
    discard();
    const pcm=new Int16Array(RATE*8);
    let pos=0;
    const node=context.createScriptProcessor(1024,1,1);
    recorder=node;
    node.onaudioprocess=e=>{
      if (node!==recorder) return;
      const input=e.inputBuffer.getChannelData(0);
      for (let i=0;i<input.length && pos<pcm.length;i++) pcm[pos++]=Math.round(Math.max(-1,Math.min(1,input[i]))*32767);
      status.textContent='正在录制，还剩 '+Math.ceil(8-pos/RATE)+' 秒。';
      if (pos===pcm.length) {
        discard();
        if (pcm.some(n=>Math.abs(n)>15)) {
          clip=pcm;
          status.textContent='已录好 8 秒，仅在内存中。请先试听，确认没有私人内容。';
        } else status.textContent='没有检测到明显的电脑声音，片段已丢弃。';
        render();
      }
    };
    source.connect(node);
    node.connect(context.destination); // 输出缓冲保持静音，避免回授。
    watchdog=setTimeout(()=>{discard();status.textContent='录制超时，请重试。';},12000);
    status.textContent='开始录制…';
    render();
  };
  // 聊天只把地址填进面板，用户仍需点击读取、核对站点和接收方。
  window.offerWebSound=text=>{
    const urls=text.match(/https?:\/\/[^\s，。；！？、<>“”]+/gi);
    if(urls?.length!==1)return false;
    const instruction=text.replace(urls[0],'').trim();
    if(!/(?:听听|听一下|听一听|听下|听(?:这|那)?(?:个|段|条|份)?(?:网页|网站|音频|录音|播客|语音)|听这个|听这段|(?:请|帮我|你来|你能不能|你能|可以|去|^)听[：:\s]*$)/.test(instruction) ||
       /不要听|不用听|别听|先不听|取消|别联网|不要联网|算了|不要发|别发/.test(instruction))return false;
    chatRequest=text;
    if(!webUrl.disabled)webUrl.value=urls[0].replace(/[.,;!?]+$/,'');
    $('btn-sound').click();
    webUrl.focus();
    return true;
  };
  read.onclick=async()=>{
    if(!webUrl.value.trim()){webUrl.focus();status.textContent='请先粘贴网页或录音地址。';return;}
    const id=++generation;
    loading=true;render();
    status.textContent='正在确认网站并读取片段…';
    try {
      const result=await window.child.webSound(webUrl.value.trim());
      if(id!==generation)return;
      webId=result.id;
      const audio=new OfflineAudioContext(1,RATE*8,RATE);
      const decoded=await audio.decodeAudioData(result.bytes.slice().buffer);
      if(id!==generation)return;
      const node=audio.createBufferSource();
      node.buffer=decoded;node.connect(audio.destination);node.start();
      const buffer=await audio.startRendering();
      if(id!==generation)return;
      clip=Int16Array.from(buffer.getChannelData(0),n=>Math.round(Math.max(-1,Math.min(1,n))*32767));
      status.textContent=result.origin+' · 已取开头 '+Math.min(8,decoded.duration).toFixed(1)+' 秒，仅在本机。请先试听。';
    } catch(err) {
      if(id!==generation)return;
      discard();
      status.textContent=err.name==='EncodingError'?'没能解码，请换一条 MP3 或 WAV 录音直链。':err.message.split('Error: ').at(-1);
    } finally {if(id===generation){loading=false;render();}}
  };
  play.onclick=()=>{
    const ctx=context || (preview??=new AudioContext({sampleRate:RATE}));
    const buffer=ctx.createBuffer(1,clip.length,RATE);
    const data=buffer.getChannelData(0);
    for(let i=0;i<data.length;i++) data[i]=clip[i]/32768;
    player=ctx.createBufferSource();
    player.buffer=buffer;
    player.connect(ctx.destination);
    player.onended=()=>{player=null;render();};
    player.start();
    render();
  };
  share.onclick=async()=>{
    if (!clip || sending) return;
    const id=generation;
    sending=true;
    status.textContent='等待确认和识别…';
    render();
    try {
      const result=await window.child.soundClip(clip,webId);
      if(id!==generation) return;
      if(result.canceled) status.textContent='已取消，片段没有发送。';
      else {
        if(webId && chatRequest && inputEl.value.trim()===chatRequest) {
          inputEl.value='';
          inputEl.dispatchEvent(new Event('input'));
        }
        discard();
        status.textContent=(result.local?'本机听音结果':'它听到的内容')+'（只显示在这里）\n'+result.reply;
      }
    } catch(err) {
      if (id===generation) status.textContent=String(err.message).split('Error: ').at(-1);
    } finally { sending=false;render(); }
  };
  clear.onclick=discard;
  $('btn-sound').onclick=()=>{
    const audio=settings?.audio;
    $('sound-target').textContent=audio?.mode==='midasheng'
      ? '确认后只交给本机 MiDashengLM（127.0.0.1:'+audio.port+'），不转给聊天模型。'
      : '确认后交给当前对话模型，需要支持 WAV 音频输入。可在「设置 → 听音」切换。';
    openModal('sound-modal');render();
  };
  $('sound-close').onclick=()=>{discard();chatRequest=null;webUrl.value='';closeModal('sound-modal');};
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !$('sound-modal').classList.contains('hidden')) $('sound-close').click();
  });
  window.addEventListener('pagehide',()=>shutdown());
})();
