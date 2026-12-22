// 只在用户点击后开启。不保留滚动录音，单次片段从点击录制时起采集。
(() => {
  const status=$('sound-status'), toggle=$('sound-toggle'), record=$('sound-record');
  const play=$('sound-play'), share=$('sound-share'), clear=$('sound-clear');
  const RATE=16000, labels=['安静','轻微','明显','较响'];
  let context, stream, source, meter, timer, recorder, watchdog, player, clip;
  let starting=false, sending=false, generation=0, last=-1, reported=0;
  window.soundActive=()=>!!(starting || stream || sending);
  function render() {
    const on=!!stream;
    toggle.disabled=starting || sending;
    toggle.textContent=starting?'正在开启…':on?'关闭音量感知':'开启音量感知';
    $('btn-sound').setAttribute('aria-pressed',String(on));
    $('btn-sound').querySelector('span').textContent=on?'声音·开':'声音';
    $('btn-sound').title=on?'正在感知电脑音量，点击管理':'电脑声音 · 已关闭';
    record.disabled=!on || !!recorder || sending || !!player;
    play.disabled=share.disabled=!clip || sending || !!player;
    clear.disabled=(!clip && !recorder) || sending;
    $('sound-close').disabled=sending;
  }
  function discard() {
    generation++;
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
  play.onclick=()=>{
    const buffer=context.createBuffer(1,clip.length,RATE);
    const data=buffer.getChannelData(0);
    for(let i=0;i<data.length;i++) data[i]=clip[i]/32768;
    player=context.createBufferSource();
    player.buffer=buffer;
    player.connect(context.destination);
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
      const result=await window.child.soundClip(clip);
      if(id!==generation) return;
      if(result.canceled) status.textContent='已取消，片段没有发送。';
      else { discard();status.textContent='它听到的内容（只显示在这里）\n'+result.reply; }
    } catch(err) {
      if (id===generation) status.textContent=String(err.message).split('Error: ').at(-1);
    } finally { sending=false;render(); }
  };
  clear.onclick=discard;
  $('btn-sound').onclick=()=>{openModal('sound-modal');render();};
  $('sound-close').onclick=()=>{discard();closeModal('sound-modal');};
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !$('sound-modal').classList.contains('hidden')) $('sound-close').click();
  });
  window.addEventListener('pagehide',()=>{if(stream || starting) shutdown();});
})();
