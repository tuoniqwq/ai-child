const {pathToFileURL}=require('url');
const path=require('path');
const {LEVELS,hearClip}=require('../core/system-sound');

function registerSound({session,handleIPC,getWin,store,brain,dialog}) {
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
  let busy=false;
  handleIPC('sound-clip',async (_,samples)=>{
    if (busy) throw Error('上一段还在处理。');
    const win=getWin();
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return {canceled:true};
    let interrupted=false;
    const cancel=()=>{interrupted=true;};
    const current=()=>!interrupted && getWin()===win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    busy=true;
    win.once('hide',cancel);
    win.once('minimize',cancel);
    try {
      return await hearClip(store,brain,samples,async ({name,host,model})=>{
        const answer=await dialog.showMessageBox(win,{
          type:'question',title:'发送这 8 秒电脑声音？',message:'只把这一次录音发给 '+name+'（'+host+'）？',
          detail:'模型 '+model+'。可能包含通话、视频等私人内容。只发这段音频和识别要求，不附聊天记录，可能消耗 API 额度。',
          buttons:['发送这一次','取消'],defaultId:1,cancelId:1
        });
        return answer.response===0 && current();
      },current);
    } finally {
      win.removeListener('hide',cancel);
      win.removeListener('minimize',cancel);
      busy=false;
    }
  });
}

module.exports={registerSound};
