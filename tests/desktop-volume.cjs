// 仅供用户同意后运行。独立 Electron 副本，离线、无服务商，只读音量表，禁止录制和发送。
const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const base=path.dirname(app.getPath('exe')),pkg=process.env.CHILD_TEST_PACKAGE;
if(process.env.CHILD_TEST_VOLUME!=='meter-only' || !pkg || !base.startsWith(app.getPath('temp')+path.sep)) {
  throw Error('请在独立临时目录中明确启用音量测试');
}
app.setPath('userData',path.join(base,'profile'));
app.disableHardwareAcceleration();
const report={electron:process.versions.electron};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function finish(error) {
  if(error) report.error=String(error);
  fs.writeFileSync(path.join(base,'result.json'),JSON.stringify(report));
  app.exit(error?1:0);
}
setTimeout(()=>finish('测试超时'),11000);
app.whenReady().then(async()=>{
  const offline=session.fromPartition('volume-check');
  offline.enableNetworkEmulation({offline:true});
  const options={show:false,webPreferences:{sandbox:true,session:offline,backgroundThrottling:false}};
  const w=new BrowserWindow(options);
  const js=s=>w.webContents.executeJavaScript(s);
  const probe={setDisplayMediaRequestHandler(handler){
    offline.setDisplayMediaRequestHandler((r,respond)=>{
      report.request={gesture:r.userGesture,audio:r.audioRequested,chat:r.frame===w.webContents.mainFrame};
      report.visible=w.isVisible();
      report.samePage=r.frame?.url===require('node:url').pathToFileURL(path.join(pkg,'renderer/index.html')).href;
      handler(r,streams=>{report.granted=!!streams;respond(streams);});
    });
  }};
  require(path.join(pkg,'ipc/sound')).registerSound({session:probe,handleIPC:()=>{},getWin:()=>w});
  w.webContents.on('console-message',(_event,_level,text)=>{
    if (String(text).startsWith('[电脑声音]')) report.reason=text;
  });
  await w.loadFile(path.join(pkg,'renderer/index.html'));
  await js("window.child={soundLevel:async()=>{}};document.getElementById('sound-record').onclick=null;document.getElementById('btn-sound').click();true");
  w.show();
  if(!w.isVisible()){w.hide();w.show();}
  await sleep(250);
  const point=await js("(()=>{const b=document.getElementById('sound-toggle').getBoundingClientRect();return {x:Math.floor(b.x+b.width/2),y:Math.floor(b.y+b.height/2)}})()");
  for (const type of ['mouseDown','mouseUp']) w.webContents.sendInputEvent({...point,type,button:'left',clickCount:1});
  await sleep(1300);
  report.status=await js("document.getElementById('sound-status').textContent");
  if (!await js("window.soundActive()")) throw Error('音量感知未开启');
  const level=()=>js("document.getElementById('sound-meter').value");
  report.before=await level();
  const player=new BrowserWindow(options);
  await player.loadURL('about:blank');
  await player.webContents.executeJavaScript("(async()=>{const c=new AudioContext();await c.resume();const o=c.createOscillator(),g=c.createGain();o.frequency.value=523;g.gain.value=0;g.gain.linearRampToValueAtTime(.025,c.currentTime+.08);g.gain.setValueAtTime(.025,c.currentTime+.87);g.gain.linearRampToValueAtTime(0,c.currentTime+.98);o.connect(g);g.connect(c.destination);o.start();o.stop(c.currentTime+1);return true})()",true);
  report.peak=0;
  for(let i=0;i<11;i++){await sleep(100);report.peak=Math.max(report.peak,await level());}
  await sleep(500);
  report.after=await level();
  await js("document.getElementById('sound-toggle').click();true");
  report.stopped=await js("!window.soundActive()");
  if(report.peak<2 || !report.stopped)throw Error('未检测到播放音量或未停止');
  finish();
}).catch(finish);
