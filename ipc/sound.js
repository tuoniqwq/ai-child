const {pathToFileURL}=require('url');
const path=require('path');
const {LEVELS,hearClip}=require('../core/system-sound');

function registerSound({session,handleIPC,getWin,store,brain,dialog,web}) {
  const page=pathToFileURL(path.join(__dirname,'..','renderer','index.html')).href;
  // getDisplayMedia 要求提供视频源，只授权发起请求的聊天页自身。渲染端立即关掉视频轨。
  session.setDisplayMediaRequestHandler((request,callback)=>{
    const win=getWin();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || store?.locked || !request.userGesture || !request.audioRequested ||
        !request.frame || request.frame!==win.webContents.mainFrame || request.frame.url!==page) {
      callback(null);
      return;
    }
    callback({video:request.frame,audio:'loopback'});
  });
  handleIPC('sound-level',(_,index)=>{
    store.soundLevel=Number.isInteger(index) && LEVELS[index] ? {level:LEVELS[index],at:Date.now()} : null;
  });
  let busy=false,reading,source;
  handleIPC('web-sound-cancel',()=>{
    reading?.abort();
    source=null;
  });
  handleIPC('web-sound',async (_,url)=>{
    if(busy || reading)throw Error('上一段还在处理。');
    const win=getWin();
    const request=new AbortController();
    const current=()=>!request.signal.aborted && !store.locked && win && getWin()===win &&
      !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    if(!current())throw Error('请回到聊天窗口再试。');
    reading=request;
    source=null;
    const cancel=()=>request.abort();
    win.once('hide',cancel);
    win.once('minimize',cancel);
    win.once('closed',cancel);
    try {
      const {bytes,origin,revision}=await web.readAudio(url,request,current);
      if(!current())throw Error('读取已取消。');
      source={origin,revision,win,id:require('node:crypto').randomUUID()};
      return {bytes,origin,id:source.id};
    } finally {
      reading=null;
      for(const name of ['hide','minimize','closed'])win.removeListener(name,cancel);
    }
  });
  handleIPC('sound-clip',async (_,samples,webId,fromFile)=>{
    if (busy) throw Error('上一段还在处理。');
    const win=getWin();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return {canceled:true};
    let interrupted=false;
    const cancel=()=>{interrupted=true;};
    const site=webId?source:null;
    const current=()=>!interrupted && getWin()===win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() &&
      (!webId || (site && site===source && site.id===webId && site.win===win && store.settings.web.enabled && web.webStillAllowed(site)));
    if(!current())throw Error('网站授权已变化，请重新读取音频。');
    busy=true;
    win.once('hide',cancel);
    win.once('minimize',cancel);
    try {
      return await hearClip(store,brain,samples,async ({name,host,model,local})=>{
        const answer=await dialog.showMessageBox(win,{
          type:'question',title:site?'发送这段网站音频？':fromFile?'识别本机音频文件？':'发送这 8 秒电脑声音？',message:'只把这一次录音发给 '+name+'（'+host+'）？',
          detail:'模型 '+model+'。'+(site?'来源 '+site.origin+'，最多前 8 秒。':fromFile?'只取文件开头最多 8 秒，不附文件名或路径。':'可能包含通话、视频等私人内容。')+
            (local?'只把片段和识别要求交给本机服务，不附聊天记录和网址，不转给聊天模型。':'只发这段音频和识别要求，不附聊天记录，可能消耗 API 额度。'),
          buttons:['发送这一次','取消'],defaultId:1,cancelId:1
        });
        return answer.response===0 && current();
      },current,!!site,!!fromFile);
    } finally {
      win.removeListener('hide',cancel);
      win.removeListener('minimize',cancel);
      busy=false;
    }
  });
}

module.exports={registerSound};
