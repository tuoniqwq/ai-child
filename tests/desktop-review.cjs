// 在独立的 Electron 测试副本中运行；所有数据、配置和模型流量都留在测试目录。
const {app, BrowserWindow, dialog, nativeImage} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const base = path.dirname(app.getPath('exe')), data = path.join(base,'data');
const pkg = process.env.CHILD_TEST_PACKAGE;
const auditMode = process.env.CHILD_TEST_AUDIT_MODE || '';
const ActualDate = Date;
let fixtureNow = new ActualDate(2026,11,15,9).getTime();
if (auditMode === 'review-060') fixtureNow=new ActualDate(2026,11,14,16,49,54).getTime();
if (auditMode === 'review-061') fixtureNow=new ActualDate(2026,11,14,11,59).getTime();
if (['quota','pet-note','paused-art','same-art','review-060','review-061','review-062','review-110'].includes(auditMode)) {
  global.Date = class extends ActualDate {
    constructor(...args) { super(...(args.length ? args : [fixtureNow])); }
    static now() { return fixtureNow; }
  };
}
const report = {};
const decisions=new Map(),classifications=[],searched=[];
const save = (name, value) => fs.writeFileSync(path.join(data,name),JSON.stringify(value));
const read = name => JSON.parse(fs.readFileSync(path.join(data,name)));
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function wait(fn) {
  for(let i=0;i<180;i++) { const v=await fn(); if(v)return v; await sleep(75); }
  throw Error('等待超时 '+fn.toString());
}
function finish(e) {
  if(e)report.error=String(e.stack||e);
  fs.writeFileSync(path.join(base,'result.json'),JSON.stringify(report,null,2)); app.exit(e?1:0);
}
dialog.showErrorBox=(title,msg)=>finish(Error(title+' '+msg));
if (auditMode === 'review-056') {
  const disable = app.disableHardwareAcceleration.bind(app);
  app.disableHardwareAcceleration = () => { report.accelerationDisabled=true; disable(); };
} else app.disableHardwareAcceleration();
app.setPath('userData',path.join(base,'profile'));
let fail=false,holding=false,release;
const calls=[], pixelPrompts=[];
const pixelReplies=[];
let modelListAuth;
let lastUserText='';
let lastRequest, retryCalls=0, reminderCalls=0;
const bird={caption:'一只停在枝头的小鸟。',bg:'DDEDCB',ops:[
  'L 695543 4 107 123 90','L 87664C 5 108 124 91','L 695543 62 86 63 99',
  'L 695543 71 85 70 98','L 695543 63 99 59 101','L 695543 70 98 75 98',
  'L 2B5571 24 83 56 65','L 2B5571 24 85 54 72','E 467893 37 53 89 91',
  'E EDC37C 51 63 89 89','E 35677C 64 40 93 69','E F2D89D 72 53 91 65',
  'E 225367 39 59 70 79','L 87ACAE 44 71 65 64','E 182D3A 81 47 85 51','L AB752C 91 54 103 56',
  'L 695543 123 90 128 90','X FFFFFF 12 12 20 20'
]};
const pixelPlan=process.env.CHILD_TEST_PLAN ? JSON.parse(fs.readFileSync(process.env.CHILD_TEST_PLAN,'utf8')) : {caption:'我画了一朵花。',bg:'1d3242',ops:['L 397454 63 52 64 106','E 64A875 65 76 88 87','E F6F5E9 34 16 92 70','E FBD15B 54 35 74 52']};
const server=http.createServer((req,res)=>{
  if(req.method==='GET' && req.url.endsWith('/models')){
    modelListAuth=req.headers.authorization || '';
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:[{id:'fixture-text'},...(auditMode==='priority'?[{id:'backbone-bf16.gguf'}]:[])]}));return;
  }
  const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
    const body=JSON.parse(Buffer.concat(chunks)), draw=req.url.endsWith('/images/generations');
    if(auditMode==='priority' && body.model==='backbone-bf16.gguf'){
      calls.push({route:req.url,auth:req.headers.authorization,body});
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({choices:[{message:{content:'模拟的鸟叫声'},finish_reason:'stop'}]}));
      return;
    }
    lastRequest=body;
    lastUserText=body.messages?.filter(m=>m.role==='user').at(-1)?.content;
    const image=body.messages?.some(m=>Array.isArray(m.content)&&m.content.some(part=>part.type==='image_url'));
    const pixel=body.messages?.some(m=>typeof m.content==='string'&&/(?:128×128|256×256|512×512)像素画/.test(m.content))||false;
    const requestText = lastUserText;
    calls.push({draw,image,pixel,max:body.max_tokens,...(['review-047','review-051'].includes(auditMode)?{route:req.url}:{})});
    if (pixel) pixelPrompts.push(body.messages[0].content);
    const send=()=>{
      if(auditMode==='review-052' && ['今天午饭是面条。','谢谢你！'].includes(requestText)){
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        for(const content of requestText==='谢谢你！'?['[face:idle]','我想安静一会儿。']:['[face:curiou','s]','  阿禾，','面里有荷包蛋吗？'])
          res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n');
        res.end('data: [DONE]\n\n');return;
      }
      if(auditMode==='atelier') {
        const kind=typeof requestText==='string' && /\n(world|book|gallery|collection|music|gift|doubt) /.exec(requestText)?.[1];
        const content=image?'窗里有束光。':pixel?JSON.stringify(bird):JSON.stringify({
          kind,choice:kind==='gift'?'送出':'分享',title:'暮色小岛',text:'藏起来的白帆',pick:1,art:'码头的小鸟',mood:'轻快',place:'西港',resident:'鸥'
        });
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content}}],usage:{total_tokens:110}}));return;
      }
      if(auditMode==='skills') {
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'小鹿阿禾沿着溪边找到一枚蓝色的扣子。她正想把它缝回外套，扣子忽然轻轻响了两下。远处有人在敲门。'}}],usage:{total_tokens:93}}));
        return;
      }
      if(auditMode==='priority') {
        const id=req.url.startsWith('/other/')?'other':req.url.startsWith('/third/')?'third':'test';
        calls.at(-1).provider=id;
        if(id==='other') {res.writeHead(429);res.end('fixture rate limit');return;}
        res.writeHead(200,{'Content-Type':'application/json'});
        const content=requestText==='我录了一段鸟叫声'?'能让我听听那段录音吗？':'这次由'+id+'回复';
        res.end(JSON.stringify({choices:[{message:{content}}],usage:{total_tokens:123}}));
        return;
      }
      if (auditMode==='review-110' && typeof requestText==='string' && requestText.startsWith('以下问答仅供审阅')) {
        report.replyReview={n:body.messages.length,limit:body.max_tokens};
        assert.doesNotMatch(JSON.stringify(body.messages),/未公开的特别画题|只在本机回应|明天再看|窗外的燕子/);
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'OFF_TOPIC'}}]}));return;
      }
      if (auditMode==='review-070' && Array.isArray(requestText) && requestText.filter(t=>t.type==='image_url').length===2) {
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content:'我觉得第二幅颜色更浅。'},finish_reason:'stop'}],usage:{total_tokens:123}}));
        return;
      }
      if (['review-065','review-069','review-070','review-110'].includes(auditMode) && typeof body.messages?.[0]?.content==='string' && body.messages[0].content.startsWith('意图判断。')) {
        const query=JSON.parse(requestText);
        const choice=decisions.get(query.最后一句);
        classifications.push({query,max:body.max_tokens});
        if (choice==='timeout') return;
        const content=typeof choice==='string' ? choice : JSON.stringify(choice || {action:'chat'});
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content}}],usage:{total_tokens:123,prompt_tokens:100,completion_tokens:23}}));
        return;
      }
      if (auditMode==='review-053') {
        if (draw) {
          setTimeout(()=>{res.writeHead(503);res.end('模拟绘图失败');},150);
        } else {
          res.once('close',()=>{report.parallelWebAborted=!res.writableEnded;});
        }
        return;
      }
      if (auditMode==='pending-reminder' && typeof requestText==='string' && requestText.includes('isReminder')) {
        release=()=>{
          const content=JSON.stringify({isReminder:true,text:'导入前的喝水提醒',dueAt:new Date(Date.now()+3600000).toISOString()});
          res.writeHead(200,{'Content-Type':'application/json'});
          res.end(JSON.stringify({choices:[{message:{content}}]}));
        };
        return;
      }
      if(auditMode==='growth') {
        const content=JSON.stringify(pixel?pixelPlan:{thought:'想试试自由画',next:'draft',sketchChoice:'接着画',question:'纸飞机是怎么转弯的？',letter:'七天后再看看这张画',after:'7'});
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content}}],usage:{prompt_tokens:100,completion_tokens:50}}));return;
      }
      if(auditMode==='review-049'){
        const q=typeof requestText==='string'?requestText:requestText[0].text;
        const content=q.includes('独处片刻')?JSON.stringify({thought:'想知道燕子怎么认路',interest:'候鸟迁徙',mood:'有点期待',growth:'更喜欢观察身边的小事',dream:'我梦见一片云'}):
          q.includes('只给一句选题提示')?'看看燕子的新发现':q.includes('只润色以下闲聊')?'燕子又回来啦。':
          q==='陪我安静坐一会儿吧'?'「SILENT。」':q==='不用回我啦'?'我想在这里坐一会儿。':
          q==='下一笔该谁画'?'如果你愿意，下一笔留给你。':
          q==='想去散步吗'?'不去':q==='请原样复述下面的话'?'很高兴为你服务，窗边有空位。':
          q==='请原样复述：十分钟后提醒我喝水'?'十分钟后提醒我喝水':
          q==='聊窗边的事'?'树叶落在窗边。你呢？':q==='聊门口的事'?'小猫坐在门口。你觉得呢？':
          q==='聊草地的事'?'草地上有露水。你想聊聊吗？':
          q==='来聊聊天'?'很高兴为你服务，有什么可以帮忙的？':
          q.includes('检查这张像素画')||q.includes('轮流画')?'{"ops":["R FF00FF 0 0 25 25"]}':
          pixel?JSON.stringify(bird):'燕子能飞好远。';
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({choices:[{message:{content}}],usage:{prompt_tokens:100,completion_tokens:50}}));return;
      }
      if (['review-046','review-047','review-051'].includes(auditMode) && typeof requestText === 'string') {
        if (requestText.includes('isReminder')) {
          reminderCalls++;
          const content=JSON.stringify({isReminder:true,text:'喝水',dueAt:new Date(Date.now()+3600000).toISOString()});
          res.writeHead(200,{'Content-Type':'application/json'});
          res.end(JSON.stringify({choices:[{message:{content}}]}));return;
        }
        if (requestText==='等一会儿提醒我喝水') {
          retryCalls++;
          res.writeHead(200,{'Content-Type':'text/event-stream'});
          res.write('data: '+JSON.stringify({choices:[{delta:{content:retryCalls===1?'这是一段已经发到窗口的模拟断流文字':'这次重发已经成功，等会儿记得喝水。'}}]})+'\n\n');
          res.end(retryCalls===1?'':'data: [DONE]\n\n');return;
        }
      }
      if(fail&&!draw){res.writeHead(503);res.end('unavailable');return;}
      if (auditMode === 'review-044' && typeof requestText === 'string' && /^(旧窗|新窗)/.test(requestText)) {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.write('data: ' + JSON.stringify({choices:[{delta:{content:requestText.slice(0,2)+'收到自己的回复，这句只属于这次聊天。'}}]}) + '\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      const file=process.env.CHILD_TEST_PNG||path.join(pkg,'assets/tray.png');
      res.writeHead(200,{'Content-Type':'application/json'});
      const reply=pixel ? (pixelReplies.length ? pixelReplies.shift() : JSON.stringify(pixelPrompts.at(-1).includes('小鸟') ? bird : pixelPlan)) :
        auditMode==='review-110' && typeof requestText==='string' && requestText.includes('未寄出的草稿') ? '“SILENT”' :
        auditMode === 'web-cancel' && typeof lastUserText === 'string' && lastUserText.includes('你现在可以上网查一件事') ?
          '{"need":true,"query":"仅供本机验证","why":"测试"}' :
        lastUserText==='测试询问画题' ? '我想画一只小鸟给你看，等你同意再开始。' :
        lastUserText==='测试想做的事' ? '我想给你画一只三花猫。' : '本机配文';
      res.end(JSON.stringify(draw?{data:[{b64_json:fs.readFileSync(file).toString('base64')}]}:{choices:[{message:{content:reply}}]}));
    };
    if(holding)release=send;else send();
  });
});
server.listen(0,'127.0.0.1',async()=>{try {
  if (process.env.CHILD_TEST_REMINDER==='restart') {
    assert.equal(read('reminders.json').items[0].deliveredAt,undefined);
    require(path.join(pkg,'main.js'));await app.whenReady();
    const window=await wait(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html')&&!w.webContents.isLoading()));
    window.show();
    await wait(()=>!!read('reminders.json').items[0].deliveredAt);
    const cards=()=>window.webContents.executeJavaScript("document.querySelectorAll('[data-reminder-id=fixture-reminder]').length");
    assert.equal(await cards(),1);
    window.hide();window.show();await sleep(400);
    assert.equal(await cards(),1);
    assert.equal(calls.length,0);
    report.reminderRestoredAfterRestart=true;server.close();return finish();
  }
  const mod = name=>require(path.join(pkg,'core',name));
  const now=new Date(), day=mod('util').localDateKey, yesterday=new Date(now), earlier=new Date(now);
  yesterday.setDate(now.getDate()-1);earlier.setDate(now.getDate()-2);
  const settings={resident:false,proactive:false,reflectEvery:50,backup:{enabled:true,extraDir:path.join(base,'mirror'),mirror:true},
    diary:{enabled:false,hour:0},web:{enabled:false,allowedDomains:['alpha.example.org','beta.example.org']},
    image:{enabled:true,model:'agnes-image-2.5-flash',providerId:'test',vision:false,visionProviderId:'test',visionModel:'fixture-vision'},
    providers:[{id:'test',name:'测试',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture-text',apiKey:'fixture-only-key'}],active:'test'};
  save('settings.json',settings);save('profile.json',{notes:['初始']});
  save('diary.json',{entries:[{date:day(earlier),title:'已有日记',content:'测试',time:earlier.toISOString()}]});
  const oldPixel='图片/像素画-legacy.png';
  fs.mkdirSync(path.dirname(path.join(data,oldPixel)),{recursive:true});
  fs.writeFileSync(path.join(data,oldPixel),nativeImage.createFromBitmap(Buffer.alloc(32*32*4,255),{width:32,height:32}).toPNG());
  save('chat-history.json',{messages:[{role:'user',content:'昨天聊过',time:yesterday.toISOString()},{role:'assistant',content:'旧像素画',image:oldPixel,time:yesterday.toISOString()},{role:'assistant',content:'我想画一只小鸟给你看。',time:yesterday.toISOString()}]});
  const store={dir:data,settings},backup=()=>mod('backup').runBackup(store,day(now),()=>{},{overwrite:true,beforeImport:true});
  const a=backup();save('profile.json',{notes:['第二次之前']});const b=backup();
  assert.ok(a.ok&&b.ok&&a.mirrored&&b.mirrored);assert.notEqual(a.dest,b.dest);
  const imported=mod('pack').applyPack(store,{app:'ai-child',files:{'profile.json':'{"notes":["导入后"]}'}});assert.ok(imported.ok);
  const active={...store,settings:{diary:{enabled:true}},diary:read('diary.json'),history:read('chat-history.json'),getDiary:()=>null};
  assert.deepEqual(mod('diary').fillMissingDays(active,now),{filled:[]});
  const dir=path.join(base,'shared-notes');fs.mkdirSync(dir,{recursive:true});
  for(let i=0;i<8;i++)fs.writeFileSync(path.join(dir,'note-'+i+'.txt'),'');
  const names=[];for await(const e of await fs.promises.opendir(dir))names.push(e.name);
  fs.writeFileSync(path.join(dir,names[4]),'第五篇');const cfg={enabled:true,autonomousDirs:[dir]};
  assert.equal(await mod('fileaccess').nextFileCue(cfg),null);assert.equal((await mod('fileaccess').nextFileCue(cfg)).text,names[4]);mod('fileaccess').resetFileWalk();report.fileCursor=true;
  const instant=new Date('2026-12-08T17:00:00Z');assert.equal(mod('timeline').dayLabel(instant.toISOString()),(instant.getMonth()+1)+' 月 '+instant.getDate()+' 日');report.localDate=true;
  const image=mod('image');for(const [text,subject] of [['生成一张白色小花的图片','白色小花'],['请帮我生成图片：一朵小花','一朵小花'],['画图：一个画家','一个画家']]){assert.ok(image.looksLikeDrawAsk(text));assert.equal(image.drawSubject(text),subject);}
  assert.equal(image.looksLikeDrawAsk('画图功能好像还没好'),false);report.commands=true;
  const pixelAgo=new Date(now-4*3600000).toISOString();
  save('emotion.json',{intimacy:5,mood:'轻松',lastInteraction:pixelAgo,timeline:[]});
  settings.proactive=true;settings.image.autonomous=true;settings.quiet={enabled:false};
  const timedText=process.env.CHILD_TEST_TIMED_TEXT==='1';
  const reminderTest=process.env.CHILD_TEST_REMINDER==='1'||process.env.CHILD_TEST_REMINDER==='defer';
  let reminderBalloon=false,runReminderClock;
  if(reminderTest) {
    // 等窗口真正隐藏再让测试时钟走动，慢启动时也能测到后台到点、前台确认两个阶段。
    const origin=ActualDate.now();
    let started;
    runReminderClock=()=>{started=ActualDate.now();};
    const reading=()=>started===undefined?origin:origin+ActualDate.now()-started;
    global.Date=class extends ActualDate {
      constructor(...args) { super(...(args.length?args:[reading()])); }
      static now() { return reading(); }
    };
    settings.resident=true; settings.proactive=false;
    settings.diary={enabled:false,hour:0};
    save('reminders.json',{items:[{id:'fixture-reminder',text:'桌面后台提醒验证',dueAt:new Date(Date.now()+3500).toISOString(),done:false}]});
    require('electron').Tray.prototype.displayBalloon=function(opts){
      if(opts.content.includes('桌面后台提醒验证')) reminderBalloon=true;
    };
  }
  if(timedText) {
    process.env.AI_CHILD_PROACTIVE_MS='1500';
    settings.image.autonomous=false;
    settings.proactiveMinutes=15;
    settings.prompt={speechPreference:'平常说话少追问'};
    save('emotion.json',{intimacy:5,mood:'轻松',lastInteraction:new Date(Date.now()-16*60000).toISOString(),timeline:[]});
  }
  if(auditMode==='review-049'){settings.onboarded=true;settings.image.autonomous=false;}
  if (auditMode==='review-050') {
    settings.onboarded=true;settings.proactive=false;settings.image.vision=true;
    settings.comfort={enabled:true,flags:{room:true}};
    save('workshop.json',{plant:null,wishes:[],editions:[],topics:[],room:{
      items:[{id:'plant',slot:0}],coins:23,lastVisit:day(now),lastChoice:'',autoBuy:false
    }});
  }
  if (auditMode==='paused-art') {
    settings.onboarded=true;
    const rel='图片/像素画-暂停.png';
    fs.copyFileSync(path.join(data,oldPixel),path.join(data,rel));
    save('emotion.json',{...read('emotion.json'),undeliveredDrawing:{rel,subject:'小猫',started:pixelAgo,caption:'暂停的小猫'},
      drawingStops:[{key:image.subjectKey('小猫'),before:+now,until:+now+4*3600000}]});
  }
  if (auditMode === 'same-art') {
    settings.onboarded=true;
    const rel='图片/像素画-等待.png';
    fs.copyFileSync(path.join(data,oldPixel),path.join(data,rel));
    const old=new Date(+now-120*60000).toISOString();
    save('emotion.json',{...read('emotion.json'),lastDrawTry:old,lastDrawSubject:'小鸟',
      undeliveredDrawing:{rel,subject:'小鸟',started:old,caption:'原来的小鸟'},
      drawingStops:[{key:'小鸟',before:+now-3600000,until:+now+3*3600000}]});
    save('chat-history.json',{messages:[{role:'assistant',content:'我想画一只小鸟给你看。',time:new Date(+now-1800000).toISOString()}]});
  }
  if (auditMode === 'pending-reminder') {
    settings.onboarded=true;
    settings.proactive=false;
    settings.backup.extraDir=path.join(base,'不可用目录');
    fs.writeFileSync(settings.backup.extraDir,'模拟不可写目录');
  }
  if (auditMode === 'review-053') {
    settings.onboarded=true;
    settings.web.enabled=true;
    settings.image.enabled=false;
    settings.image.drawMode='image';
    const history=read('chat-history.json');
    for (const topic of ['漫画','小花']) history.messages.push({role:'assistant',content:'我想画'+topic+'。',time:now.toISOString()});
    save('chat-history.json',history);
  }
  if (auditMode === 'review-052') {
    settings.onboarded=true;
    settings.proactive=false;
    settings.avatar={expressionMode:'api'};
  }
  if (auditMode === 'quota') settings.image.maxPerDay = 1;
  if (['review-046','review-047'].includes(auditMode)) {settings.onboarded=true;settings.proactive=false;}
  if (auditMode === 'review-051') {
    settings.onboarded=true;
    settings.proactive=false;
    settings.web.enabled=true;
    save('emotion.json',{...read('emotion.json'),mood:'有点别扭',sulkSince:pixelAgo});
    save('reminders.json',{items:Array.from({length:200},(_,i)=>({
      id:'old-'+i,done:i===0,text:'已有'+i,dueAt:new Date(+now+86400000).toISOString()
    }))});
  }
  if (['review-047','review-051','review-069'].includes(auditMode)) settings.providers.push({...settings.providers[0],id:'other',name:'备用',baseUrl:'http://127.0.0.1:'+server.address().port+'/other/v1'});
  if (auditMode === 'pet-note') {
    settings.image.autonomous = false;
    settings.pet = { enabled:true, size:160 };
    settings.avatar = {enabled:true,style:'pixel',motion:'on',expressionMode:'keyword'};
    fs.mkdirSync(path.join(data,'形象'),{recursive:true});
    fs.copyFileSync(path.join(pkg,'assets/tray.png'),path.join(data,'形象','平静.png'));
    save('workshop.json',{ plant:null,wishes:[],editions:[],topics:[
      { id:'fixture-topic', text:'下次一起认燕子', proactive:true,done:false,offered:false,created:now.toISOString() }
    ] });
  }
  if (auditMode === 'web-cancel') {
    settings.image.autonomous = false;
    settings.web.enabled = true;
    settings.web.autonomous = true;
  }
  if (auditMode === 'review-044') {
    settings.resident = true;
    settings.proactive = false;
    const avatar = path.join(data,'形象');
    fs.mkdirSync(avatar);
    const header = Buffer.from(fs.readFileSync(path.join(pkg,'assets/tray.png')));
    header.writeUInt32BE(100000,16);
    header.writeUInt32BE(100000,20);
    fs.writeFileSync(path.join(avatar,'平静.png'),header);
  }
  if (auditMode === 'review-056') {
    settings.onboarded=true;
    settings.resident=true;
    settings.image.autonomous=false;
    settings.hardwareAcceleration=false;
    process.env.AI_CHILD_PROACTIVE_MS='3000';
    const timeout = global.setTimeout;
    global.setTimeout = (fn,ms,...args) => timeout(fn,fn.name==='checkIdle' && [300000,60000].includes(ms) ? 120 : ms,...args);
    require('electron').Tray.prototype.displayBalloon=()=>{};
  }
  if (auditMode==='review-060') {
    save('chat-history.json',{messages:[
      {role:'user',time:yesterday.toISOString(),content:'上一次对时'},
      {role:'assistant',time:yesterday.toISOString(),content:'现在是早上七点。'}
    ]});
  }
  if (auditMode==='review-058') {
    save('chat-history.json',{messages:Array.from({length:104},(_,i)=>({
      role:i%2?'assistant':'user',archiveId:'history-'+i,time:now.toISOString(),content:'历史消息'+i
    }))});
  }
  if (auditMode==='review-061') {
    settings.image.vision=true;
    settings.comfort={enabled:true,budget:50000,flags:{recall:true}};
  }
  if (auditMode==='review-062') {
    settings.image.vision=true;
    settings.image.drawMode='pixel';
    settings.comfort={enabled:true,budget:50000,flags:{detail:true,review:true}};
  }
  if (auditMode==='review-063') {
    settings.pet={enabled:true,size:160,x:100,y:100};
    settings.proactive=false;
    settings.image.vision=true;
  }
  if (auditMode==='review-065') {
    settings.proactive=false;settings.onboarded=true;
    settings.web.enabled=true;
    settings.image.drawMode='pixel';
    mod('web').searchWeb=async query=>{searched.push(query);return {ok:false,reason:'模拟无结果'};};
  }
  if (auditMode==='review-064') {
    settings.proactive=false;
    settings.onboarded=true;
    save('reminders.json',{items:[{id:'old',text:'旧待办',dueAt:new Date(now-86400000).toISOString(),done:true}]});
  }
  if(auditMode==='house'){
    save('workshop.json',{plant:{name:'旧花',planted:day(new Date(+now-15*86400000)),pot:'blue',watered:null,waters:2},
      wishes:[],topics:[],editions:[],room:null,
      story:{...mod('story').get({state:{}}),book:{name:'小册',pages:['春','夏'],notes:{},page:1,uid:'test-book'}}});
  }
  if (auditMode==='review-110') {
    settings.onboarded=true;
    settings.proactive=false;
    settings.image.autonomous=false;
    settings.comfort={enabled:true,flags:{room:true,interest:true,growth:true}};
    settings.intent={room:true,drawing:true};
    const time=now.toISOString();
    const activity={id:'shelf',slot:2,pose:'book',text:'在书架前翻书',time};
    save('emotion.json',{...read('emotion.json'),life:{room:activity,
      roomLog:[{time:new Date(+now-1800000).toISOString(),text:'在窗边看小鸟'},activity],
      interest:{time,text:'燕子为什么会认得回家的路'}}});
    save('workshop.json',{plant:{name:'小苗',pot:'clay',planted:day(now),waters:0,watered:null},wishes:[],topics:[],editions:[],
      room:{items:[{id:'shelf',slot:2,acquired:time}],coins:7,lastVisit:day(now),lastChoice:'',autoBuy:false}});
    save('diary.json',{entries:[{date:day(now),title:'窗边的常客',content:'它停在窗沿上，歪着脑袋看我。',time}]});
  }
  if (auditMode==='review-071') {
    settings.onboarded=true;
    settings.proactive=false;
    settings.image.autonomous=false;
  }
  if (auditMode==='review-070') {
    settings.onboarded=true;
    save('reminders.json',{items:[]});
    settings.proactive=false;
    settings.web.enabled=true;
    settings.image={...settings.image,drawMode:'pixel',pixelSize:512,vision:true};
    settings.intent={reminder:true,web:true,drawing:true,room:true};
    settings.comfort={enabled:true,budget:50000,flags:{recall:true,review:true}};
    mod('web').searchWeb=async query=>{searched.push(query);return {ok:false,reason:'模拟无结果'};};
  }
  if (auditMode==='review-069') {
    settings.proactive=false;
    settings.onboarded=true;
    settings.intent={reminder:true};
    settings.comfort={enabled:true,budget:50000,flags:{intent:true}};
    save('reminders.json',{items:['关窗','收衣服'].map((text,i)=>({
      id:'alarm-'+i,text,dueAt:new Date(+now-3600000).toISOString(),done:false
    }))});
  }
  if (auditMode==='review-068') {
    settings.proactive=false;
    settings.onboarded=true;
    save('workshop.json',{plant:{name:'模拟花盆',planted:day(now),pot:'clay',watered:day(now),waters:1},
      wishes:[],topics:[],editions:[],room:null});
    save('chat-history.json',{messages:Array.from({length:100},(_,i)=>({
      role:'assistant',archiveId:'chat-'+i,time:now.toISOString(),content:'一段很长的聊天记录 '+i
    }))});
  }
  if (auditMode==='review-067') {
    settings.proactive=false;
    settings.onboarded=true;
    save('reminders.json',{items:Array.from({length:200},(_,i)=>({
      id:'todo-'+i,text:'待办'+i,dueAt:'',untimed:true,done:false
    }))});
    save('chat-history.json',{messages:Array.from({length:256},(_,i)=>({
      role:'assistant',archiveId:'paper-'+i,time:new Date(2026,5,12,9,0,i).toISOString(),content:'纸条'+i
    }))});
  }
  if(auditMode==='atelier') {
    settings.onboarded=true;settings.proactive=false;
    settings.comfort={enabled:true,limited:false,flags:{growth:true,room:true}};
    Object.assign(settings.image,{drawMode:'pixel',vision:true,autonomous:false});
  }
  if(auditMode==='growth') {
    settings.onboarded=true;
    settings.comfort={enabled:true,flags:{thought:true,interest:true,growth:true,outreach:true,review:true}};
    const sketches=[{image:oldPixel,time:yesterday.toISOString(),draft:'rest'}];
    for(let i=0;i<12;i++) {
      const image='图片/像素画-留白'+i+'.png';
      fs.copyFileSync(path.join(data,oldPixel),path.join(data,image));
      sketches.push({image,time:pixelAgo,draft:'keep'});
    }
    save('emotion.json',{...read('emotion.json'),life:{sketches}});
    Object.assign(settings.image,{drawMode:'pixel',maxPerDay:1,autonomous:true,vision:true});
    save('chat-history.json',{messages:[{role:'user',content:'看看纸飞机',time:pixelAgo}]});
  }
  if(auditMode==='priority') {
    settings.proactive=false;settings.onboarded=true;settings.image.autonomous=false;
    for(const id of ['other','third']) settings.providers.push({...settings.providers[0],id,name:id,
      baseUrl:'http://127.0.0.1:'+server.address().port+'/'+id+'/v1'});
  }
  if(auditMode==='skills' || auditMode==='agency') {
    settings.proactive=false;settings.onboarded=true;settings.image.autonomous=false;
    settings.comfort={enabled:false};
  }
  if(auditMode==='review-162') settings.onboarded=true;
  if(auditMode==='review-141') {
    settings.onboarded=true;settings.comfort={enabled:false};
    settings.image.maxPerDay=1;
    const queued=subject=>{
      const rel='图片/像素画-'+subject+'.png';
      fs.copyFileSync(path.join(data,oldPixel),path.join(data,rel));
      return {rel,subject,started:pixelAgo,caption:'已画好'+subject,pixel:true};
    };
    save('emotion.json',{...read('emotion.json'),drawAutonomous:{date:day(now),count:1},
      undeliveredDrawing:queued('小猫'),pausedDrawings:[queued('海鸥')]});
    save('promises.json',{items:[{by:'child',text:'给你画一只海鸥',saidAt:pixelAgo,dueAt:new Date(+now-60000).toISOString(),done:false}]});
  }
  if(auditMode==='agency') {
    settings.comfort={enabled:true,flags:{room:true}};
    settings.quiet={enabled:false};
    save('emotion.json',{...read('emotion.json'),intimacy:37,mood:'好奇',lastInteraction:new Date(+now-6*86400000).toISOString(),
      life:{focus:{id:'shelf',time:now.toISOString()}}});
    save('skills.json',{version:1,custom:[],progress:{art:{done:20,failed:1,tries:0,recent:[{day:day(yesterday),label:'画作已保存'}]}}});
  }
  save('settings.json',settings);
  require(path.join(pkg,'main.js'));await app.whenReady();const w=await wait(()=>BrowserWindow.getAllWindows().find(i=>i.webContents.getURL().endsWith('index.html')&&!i.webContents.isLoading()));
  const js=code=>w.webContents.executeJavaScript(code);
  await wait(()=>js("typeof settings!=='undefined' && settings?.active==='test' && document.querySelectorAll('#web-domain-list button').length===2"));
  if(auditMode==='atelier') {
    w.showInactive();
    let approved=true;
    dialog.showMessageBox=async()=>({response:approved?1:0});
    await js("$('btn-workshop').click();document.querySelector('[data-room=atelier]').click();true");
    const root="$('room-atelier')";
    const content=()=>js(root+'.textContent');
    const idle=()=>js("!"+root+".hasAttribute('aria-busy')");
    const hit=async name=>{
      const target="Array.from("+root+".querySelectorAll('button')).find(b=>b.textContent.startsWith("+JSON.stringify(name)+")&&!b.disabled)";
      await wait(()=>js("!!"+target));await js(target+".click();true");await wait(idle);
    };
    const tab=async k=>{
      await js("document.querySelector('[data-kind="+k+"]').click();true");
      await wait(()=>js("!!document.querySelector('[data-kind="+k+"][aria-pressed=true]')"));
    };
    await wait(()=>js(root+".querySelectorAll('[data-kind]').length===12"));
    await hit('暂停');assert.match(await content(),/这一页已暂停/);await hit('恢复');
    approved=false;await hit('邀请它写一页');assert.equal(calls.length,0);
    approved=true;await hit('邀请它写一页');assert.match(await content(),/西港/);
    for(const k of ['tree','rhythm','seasons']){await tab(k);assert.ok((await content()).length>55);}
    await hit('春');assert.match(await content(),/预览 · 春/);
    await hit('此刻');
    assert.match(await content(),/此刻 · . · .* · (晴|雨|雪)/);
    await tab('gallery');await hit('邀请它选一幅');
    await wait(()=>js("!!document.querySelector('.atelier-art img')?.naturalWidth"));
    await tab('music');await hit('邀请它作曲');
    assert.equal(await js("document.querySelectorAll('.atelier-score i').length"),16);
    // 用离线音频上下文验证实际合成的波形，测试时不接扬声器。
    await js(`(()=>{
      window.AudioContext=class extends OfflineAudioContext {
        constructor(){super(1,8*16000,16000);window.testSong=this;}
        async resume(){}
        async close(){}
      };return true;
    })()`);
    for(const label of ['琴音','哼唱音色']){
      await hit(label);
      await wait(()=>js("!!window.testSong"));
      assert.ok(await js("(async()=>{const b=await window.testSong.startRendering();return b.getChannelData(0).some(v=>Math.abs(v)>.001)})()"));
      await hit('停止');
      await js('window.testSong=null');
    }
    await js("window.AudioContext.prototype.resume=async()=>{throw Error('测试音频初始化失败')};true");
    await hit('琴音');
    await wait(()=>js("!!$('workshop-status').textContent"));
    assert.ok(!await js("!!$('room-atelier').querySelector('[data-playing]')"),'播放失败应立即释放音频');
    await tab('travel');
    await js("(()=>{const b=$('room-atelier').querySelector('input');b.value='石桥';b.dispatchEvent(new Event('input'));return true})()");
    await hit('在这里落一枚图钉');assert.match(await content(),/石桥/);
    await hit('在地图上看');
    assert.match(await js("$('workshop-status').textContent"),/已标亮.*石桥/);
    await tab('collection');await hit('问问它想收藏');assert.match(await content(),/暮色小岛/);
    await tab('book');
    await js("(()=>{const b=$('room-atelier').querySelector('textarea');b.value='私密书页';b.dispatchEvent(new Event('input'));return true})()");
    const beforePage=calls.length;
    await hit('轮到它写');
    assert.equal(calls.length,beforePage,'未保存的段落不能悄悄跳过再邀请');
    assert.match(await js("$('workshop-status').textContent"),/先保存/);
    await tab('tree');await tab('book');
    assert.equal(await js("$('room-atelier').querySelector('textarea').value"),'私密书页');
    await hit('保存我的一段');await hit('轮到它写');assert.match(await content(),/它写的/);
    await hit('画插图');assert.ok(calls.at(-1).pixel);assert.doesNotMatch(JSON.stringify(lastRequest),/私密书页/);
    await wait(()=>js("!!document.querySelector('.atelier-art img')?.naturalWidth"));
    await tab('doubt');await hit('听听它的想法');assert.match(await content(),/藏起来的白帆/);
    await tab('gift');await hit('邀请它做份小礼物');assert.doesNotMatch(await content(),/藏起来的白帆/);
    assert.match(await js("document.querySelector('[data-room=atelier]').textContent"),/有礼物/);
    await hit('拆开看看');assert.match(await content(),/藏起来的白帆/);
    assert.doesNotMatch(await js("document.querySelector('[data-room=atelier]').textContent"),/有礼物/);
    await tab('movie');
    const initial=calls.length;
    // 只从临时画布生成一个纯色小视频，不采集屏幕、麦克风或摄像头。
    await js(`(async()=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      c.width=80;c.height=48;
      const stream=c.captureStream(10),parts=[];
      try {
        const rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
        rec.ondataavailable=e=>parts.push(e.data);
        const finished=new Promise((resolve,reject)=>{rec.onstop=resolve;rec.onerror=reject;});
        rec.start();
        for(const color of ['#fb3','#8ad','#fff']){
          ctx.fillStyle=color;ctx.fillRect(0,0,c.width,c.height);
          await new Promise(resolve=>setTimeout(resolve,140));
        }
        rec.stop();await finished;
        const dt=new DataTransfer();
        dt.items.add(new File(parts,'test.webm',{type:'video/webm'}));
        const file=$('room-atelier').querySelector('input');
        file.files=dt.files;file.dispatchEvent(new Event('change'));
        const video=$('room-atelier').querySelector('video');
        video.muted=true;await video.play();
      } finally {for(const track of stream.getTracks())track.stop();}
      return true;
    })()`);
    await hit('截取这一帧');
    await wait(()=>js("document.querySelector('#room-atelier img')?.naturalWidth===80"));
    await hit('清除画面');
    assert.ok(await js("!document.querySelector('#room-atelier video').src && !document.querySelector('#room-atelier img').src"));
    assert.equal(calls.length,initial);
    await js("(async()=>{const c=document.createElement('canvas');c.width=80;c.height=50;const bytes=await new Promise(r=>c.toBlob(r));const dt=new DataTransfer();dt.items.add(new File([bytes],'frame.png',{type:'image/png'}));const pick=$('room-atelier').querySelector('input');pick.files=dt.files;pick.dispatchEvent(new Event('change'));return true})()");
    await wait(()=>js("!!document.querySelector('#room-atelier img')?.naturalWidth"));
    const before=calls.length;
    approved=false;await hit('请它看这一帧');assert.equal(calls.length,before);
    approved=true;await hit('请它看这一帧');
    assert.equal(calls.length,before+1);assert.ok(calls.at(-1).image);
    assert.match(await content(),/窗里有束光/);assert.doesNotMatch(JSON.stringify(lastRequest),/石桥|私密书页|昨天聊过/);
    assert.doesNotMatch(JSON.stringify(read('atelier.json')),/data:image|窗里有束光/);
    await js("$('workshop-close').click();true");
    assert.equal(await content(),'');
    report.atelier=true;server.close();return finish();
  }
  if(auditMode==='review-162') {
    w.showInactive();
    const ask=payload=>js('window.child.sendMessage('+JSON.stringify(payload)+')');
    const count=calls.length;
    for(const text of ['请在本地处理，禁止外传','请勿外传']) {
      const result=await ask({text,file:{name:'demo.txt',content:'MOCK_PRIVATE_162'}});
      assert.ok(result.ok);
      assert.equal(calls.length,count);
      assert.doesNotMatch(JSON.stringify(read('chat-history.json')),/MOCK_PRIVATE_162/);
    }
    await ask('提醒我明天下午3:00和4:00喝水');
    assert.deepEqual(read('reminders.json').items.filter(x=>x.text==='喝水').map(x=>new Date(x.dueAt).getHours()),[15,16]);
    const rename=name=>js("openRenameBar();$('rename-input').value="+JSON.stringify(name)+";submitRename()");
    holding=true;release=null;
    const first=rename('测试甲');
    await wait(()=>release);
    holding=false;
    await rename('测试乙');
    const length=read('chat-history.json').messages.length;
    release();await first;
    assert.equal(read('persona.json').name,'测试乙');
    assert.equal(await js("$('child-name').textContent"),'测试乙');
    assert.equal(read('chat-history.json').messages.length,length);

    // 两份格式错误的画稿分别重试，重启后仍保留资格和每日次数。
    const {MemoryStore}=mod('memory'),{mayScheduleDrawing}=mod('image');
    const dir=fs.mkdtempSync(path.join(base,'retry-'));
    const cfg={enabled:true,autonomous:true,maxPerDay:4,drawMode:'pixel',pixelSize:256};
    const provider={id:'test',baseUrl:'http://127.0.0.1',model:'demo'};
    let attempts=0;
    const hints=[];
    function open() {
      const s=new MemoryStore(dir);
      Object.assign(s.settings,{proactive:true,quiet:{enabled:false},image:cfg,
        comfort:{enabled:true,limited:false,flags:{growth:true}}});
      s.getProvider=()=>provider;
      const drawing=require(path.join(pkg,'ipc','drawing.js')).createDrawing({
        store:s,brain:{chat:async rows=>{attempts++;hints.push(rows[0].content);return {reply:'模拟无效画稿'}}},
        workshop:{state:{wishes:[]},recordDrawing:()=>false},
        recipients:{imageCfg:()=>cfg,pixelProvider:()=>provider}});
      return {s,draw:drawing.tryAutonomousDraw};
    }
    const a=new Date(+now-3600000).toISOString(),b=new Date(+now-3000000).toISOString();
    const initial=open();
    await initial.draw(new Date(),'小鸟',a);
    await initial.draw(new Date(),'小花',b);
    const {s,draw}=open(),later=new Date(+now+3600000);
    assert.equal(mayScheduleDrawing(s,'小鸟',a,new Date()),false);
    assert.equal(mayScheduleDrawing(s,'小鸟',a,later),true);
    await draw(later,'小鸟',a);
    assert.equal(mayScheduleDrawing(s,'小鸟',a,later),false);
    assert.equal(mayScheduleDrawing(s,'小花',b,later),true);
    await draw(later,'小花',b);
    assert.equal(attempts,4);
    assert.equal(s.emotion.drawAutonomous.count,4);
    assert.doesNotMatch(hints[0],/上次画稿/);
    assert.match(hints[2],/上次画稿格式不完整/);
    assert.doesNotMatch(hints[2],/模拟无效画稿/);
    // 选题尚未发出不占四小时冷却。拒绝里的例子、半截答复和错误字段均不发给图片服务。
    {
      const st=new MemoryStore(fs.mkdtempSync(path.join(base,'topic-')));
      const image={enabled:true,autonomous:true,drawMode:'image',maxPerDay:4,model:'mock'};
      Object.assign(st.settings,{image,proactive:true,quiet:{enabled:false}});
      st.emotion.lastInteraction=new Date(Date.now()-5*3600000).toISOString();
      const plan='{"draw":true,"prompt":"小鸟"}';
      let response='',asked=0;
      const topic=require(path.join(pkg,'ipc/drawing')).createDrawing({store:st,workshop:new (mod('workshop').Workshop)(st),
        brain:{chat:async(_rows,_system,opts)=>{
          asked++;
          if(!response) throw Error('模拟服务暂停');
          opts.beforeSend?.();
          if(response===plan) opts.reportRequest?.({outputLimit:true});
          return {reply:response};
        }},
        recipients:{imageCfg:()=>image,imageProvider:()=>({model:'mock',baseUrl:'http://127.0.0.1:1',local:true})}});
      await topic.tryAutonomousDraw(new Date());
      assert.equal(asked,1);
      assert.ok(!st.emotion.lastDrawTry);
      for(response of ['不画，示例 '+plan,plan,'{"draw":true,"prompt":{}}','{"draw":false}']){
        await topic.tryAutonomousDraw(new Date());
        assert.ok(st.emotion.lastDrawTry);
        assert.ok(!st.emotion.drawAutonomous?.count);
        delete st.emotion.lastDrawTry;
      }
      assert.equal(asked,5);
    }
    // 用尽生成次数后仍能分享成稿，按时间、暂停状态和私人决定选择。
    {
      const {s,draw}=open(),at=new Date(),future=new Date(+at+60000);
      const entry=(key,when=at)=>({rel:'图片/画-'+key+'.png',subject:key,caption:key,started:when.toISOString()});
      const early=entry('过会儿',future),hold={...entry('暂停'),wishId:'paused'},privateArt=entry('私藏'),ready=entry('现在');
      fs.mkdirSync(path.join(s.dir,'图片'),{recursive:true});
      for(const item of [early,hold,privateArt,ready])fs.copyFileSync(path.join(pkg,'assets/tray.png'),path.join(s.dir,item.rel));
      s.workshopWishes=[{id:'paused',status:'waiting',pausedUntil:+future}];
      s.emotion.life={sketches:[{image:privateArt.rel,time:at.toISOString()}]};
      s.emotion.undeliveredDrawing=early;
      s.emotion.pausedDrawings=[hold,privateArt,ready];
      assert.equal((await draw(at))?.drawn.rel,ready.rel);
      s.emotion.undeliveredDrawing=undefined;
      assert.equal(await draw(at),null);
      assert.equal((await draw(future))?.drawn.rel,early.rel);
      s.emotion.undeliveredDrawing=undefined;
      assert.equal((await draw(future))?.drawn.rel,hold.rel);
      assert.equal(attempts,4);
    }
    report.review162=true;server.close();return finish();
  }
  if(auditMode==='house') {
    // 只在动画测试副本中保持帧时钟，避免被其他窗口遮挡时 Chromium 停止逐帧绘制。
    w.webContents.setBackgroundThrottling(false);
    w.showInactive();
    await wait(()=>js('!document.hidden'));
    const count=calls.length;
    const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click();true');
    const press=async name=>{
      const target="Array.from($('house-panel').querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(name)+")";
      await wait(()=>js('!!'+target));await js(target+'.click();true');
    };
    const tool=name=>click('[data-tool='+name+']');
    await click('#btn-workshop');await click('[data-room=home]');
    await wait(()=>js("!$('room-sprite').hidden && $('room-sprite').dataset.pose"));
    const pixelFrame=()=>js("$('room-sprite').toDataURL()");
    const initial=await pixelFrame();
    assert.ok(await js("$('room-sprite').getContext('2d').getImageData(0,0,896,128).data.filter((n,i)=>i%4===3 && n>0).length>1500"));
    await click('#pixel-scarf');
    assert.notEqual(await pixelFrame(),initial);
    await click('#pixel-book');
    await wait(()=>js("$('room-sprite').dataset.pose==='book'"));
    await click('#pixel-pause');
    const paused=await pixelFrame();
    assert.equal(await js("getComputedStyle($('room-sprite')).animationPlayState"),'paused');
    await sleep(300);
    assert.equal(await pixelFrame(),paused);
    await click('#pixel-water');
    await wait(()=>js("$('room-sprite').dataset.pose==='water' && $('pixel-water').disabled"));
    assert.equal(read('workshop.json').plant.waters,3);
    await click('#pixel-wave');
    await wait(()=>js("$('room-sprite').dataset.pose==='wave'"));
    await js("(()=>{const c=$('room-scene'),r=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('click',{clientX:r.left+r.width*.8,clientY:r.top+r.height*.84}));return true})()");
    await wait(()=>js("$('room-sprite').dataset.pose==='walk' && $('room-walker').getAnimations().length>0"));
    await click('#pixel-expand');
    assert.ok(await js("$('room-home').classList.contains('expanded')"));
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true");
    assert.ok(await js("!$('room-home').classList.contains('expanded') && !$('workshop-modal').classList.contains('hidden')"));
    await click('#home-bird');
    await wait(()=>js("$('house-panel').textContent.includes('小鸟')"));
    await click('#home-plant');
    await wait(()=>js("$('plant-status').textContent.includes('旧花') && $('plant-water').disabled"));
    assert.ok(await js("$('plant-sky').textContent.includes('模拟') && $('plant-soil').value>0 && $('plant-advice').textContent.length>5"));
    await js("$('plant-site').value='yard';$('plant-site').dispatchEvent(new Event('change'));true");
    await wait(()=>js("$('plant-advice').textContent.includes('小院可以接雨水')"));
    assert.equal(read('workshop.json').plant.climate.site,'yard');
    await click('#plant-collect');
    await wait(()=>js("$('flower-album').textContent.includes('旧花')"));
    await click('#flower-album button:nth-child(2)');
    await wait(()=>read('workshop.json').garden.flowers[0].mark?.page===1);
    await wait(()=>js("$('flower-album').textContent.includes('压花')"));
    await click('#flower-album button:nth-child(3)');
    await wait(()=>!!read('workshop.json').garden.displays.bed);
    await wait(()=>js("$('flower-album').textContent.includes('收回床头')"));
    await click('#plant-auto');
    await wait(()=>read('workshop.json').garden.auto===true);
    await wait(()=>js("!$('plant-auto').disabled"));
    await click('#plant-auto');
    await wait(()=>read('workshop.json').garden.auto===false);
    await click('[data-room=home]');
    assert.equal(read('workshop.json').plant.name,'旧花');
    await wait(()=>js("!!$('room-scene').title && $('room-coins').textContent.includes('35')"));
    await wait(()=>js("!$('room-sprite').hidden && $('room-sprite').dataset.pose"));
    const images=new Set();
    for(const key of ['study','studio','balcony','yard','attic','bedroom']) {
      await click('[data-space='+key+']');images.add(await js("$('room-scene').toDataURL()"));
    }
    assert.equal(images.size,6);
    await tool('小店');await press('全部');await click('[data-buy=easel]');
    await wait(()=>js("!!document.querySelector('[data-item=easel]')"));
    assert.equal(read('workshop.json').room.coins,5);
    await js(`(()=>{
      const b=document.querySelector('[data-item=easel]'),r=b.getBoundingClientRect();
      const send=(type,x,y)=>b.dispatchEvent(new PointerEvent(type,{pointerId:1,bubbles:true,clientX:x,clientY:y}));
      b.setPointerCapture=()=>{};
      send('pointerdown',r.left,r.top);
      send('pointermove',r.left+26,r.top+18);
      send('pointerup',r.left+26,r.top+18);return true;
    })()`);
    await wait(()=>read('workshop.json').room.house.places.easel.manual);
    await wait(()=>js("!$('room-auto').disabled"));
    await click('[data-item=easel]');await press('转向');
    await wait(()=>read('workshop.json').room.house.places.easel.flip);
    await wait(()=>js("!$('room-auto').disabled"));await press('画室');
    await wait(()=>js("!document.querySelector('[data-item=easel]')"));
    await click('[data-space=studio]');await click('[data-item=easel]');await press('收起');
    await wait(()=>js("!document.querySelector('[data-item=easel]')"));await press('搬来这里');
    await wait(()=>js("!!document.querySelector('[data-item=easel]')"));
    await tool('布置');await press('松绿');
    await wait(()=>read('workshop.json').room.house.decor.studio?.wall===3);
    await wait(()=>js("!$('room-auto').disabled"));
    await tool('礼物');await click('[data-buy=scope]');await press('请它拆开');
    await wait(()=>js("!$('house-panel').textContent.includes('请它拆开')"));
    assert.equal(read('workshop.json').room.coins,5);
    const play=async(name,kind)=>{
      await press(name);await wait(()=>js("!!document.querySelector('."+kind+" button')"));
    };
    const saved=()=>wait(()=>js("$('house-panel').textContent.includes('已自动保存')"));
    const resume=async(name,kind)=>{
      await click('[data-space=study]');await click('[data-space=studio]');
      await tool('互动');await play(name,kind);
    };
    assert.equal(await js("window.child.workshop.room('peek').then(r=>'album' in r.room.house)"),false);
    await tool('互动');await play('五子棋','chess');await click('.chess button');
    assert.equal(await js("document.querySelectorAll('.chess [data-piece=\"2\"]').length"),1);
    await saved();await resume('五子棋','chess');
    assert.equal(await js("document.querySelector('.chess button').dataset.piece"),'1');
    await press('结束');await play('拼图','puzzle');await click('.puzzle button');await click('.puzzle button:nth-child(2)');
    await saved();
    const puzzle=await js("Array.from(document.querySelectorAll('.puzzle canvas'),c=>c.toDataURL())");
    await resume('拼图','puzzle');
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.puzzle canvas'),c=>c.toDataURL())"),puzzle);
    await press('结束');await play('搭积木','blocks');await click('.blocks button');await saved();
    await resume('搭积木','blocks');
    assert.match(await js("document.querySelector('.blocks button').getAttribute('aria-label')"),/列 1$/);
    await press('保存');
    await wait(()=>read('workshop.json').room.house.blocks?.[0]===1);
    await press('结束');await wait(()=>js("!document.querySelector('.house-game')"));
    for(const name of ['chess','puzzle','blocks'])assert.equal(read('room-'+name+'.json').state,null);
    await tool('相册');
    await wait(()=>js("!!document.querySelector('.house-photo')?.title"));
    assert.ok(await js("!!document.querySelector('.house-photo').title && $('room-home').scrollWidth<=$('room-home').clientWidth+1"));
    await tool('互动');await press('一起读');
    await wait(()=>js("$('room-story').textContent.includes('一起读一本书')"));
    await wait(()=>js("$('room-story').textContent.includes('小粉花 · 第 2 页')"));
    assert.equal(calls.length,count);
    // 已拆历史不能占掉未拆礼物的入口。连续拆到最后一份，检查持久状态。
    const gifts=['pillow','lamp','nightlight','cup','stool','rocker'];
    for(const id of gifts)
      await js("window.child.workshop.room('house',"+JSON.stringify({op:'gift',id,space:'bedroom'})+")");
    await click('#workshop-close');await click('#btn-workshop');await click('[data-room=home]');
    await wait(()=>js("!!$('room-scene').title && !$('room-auto').disabled"));
    await tool('礼物');
    const countButtons=()=>js("Array.from($('house-panel').querySelectorAll('button')).filter(b=>b.textContent==='请它拆开').length");
    await wait(async()=>await countButtons()===gifts.length);
    for(let n=gifts.length;n>0;n--){
      await press('请它拆开');
      await wait(async()=>await countButtons()===n-1);
    }
    assert.equal(read('workshop.json').room.house.gifts.some(g=>g.state==='pending'),false);
    assert.equal(calls.length,count);
    report.house=true;server.close();return finish();
  }
  if(auditMode==='growth') {
    w.showInactive();
    const before=read('chat-history.json').messages;
    await js("window.child.proactiveNow()");
    const state=read('emotion.json');
    assert.equal(calls.length,2);
    assert.equal(state.drawAutonomous.count,1);
    assert.equal(state.undeliveredDrawing,undefined);
    assert.equal(state.life.sketches[0].draft,'resume');
    assert.equal(state.life.sketches.at(-1).draft,'rest');
    const rel=state.life.sketches.at(-1).image;
    assert.ok(!nativeImage.createFromPath(path.join(data,rel)).isEmpty());
    assert.deepEqual(read('chat-history.json').messages,before);
    const album=await js('window.child.growthAlbum()');
    assert.ok(album.cards.some(c=>c.image===rel && c.kind==='art'));
    await js("$('btn-workshop').click();document.querySelector('[data-room=living]').click();true");
    await wait(()=>js("$('growing-pages').textContent.includes('纸飞机')"));
    assert.match(await js("$('growing-pages').textContent"),/再拆开/);
    assert.doesNotMatch(JSON.stringify(await js('window.child.workshop.living()')),/七天后再看看/);
    await js("window.child.proactiveNow()");
    assert.equal(calls.length,2);
    assert.deepEqual(read('chat-history.json').messages,before);
    await js("document.querySelector('[data-room=story]').click();true");
    const storyButton=name=>"Array.from($('room-story').querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(name)+")";
    for(const provider of ['本机进度','本机自检'])
      assert.ok(await js("describeTurn({ok:true,provider:"+JSON.stringify(provider)+"});$('turn-detail').textContent.includes("+JSON.stringify(provider)+")"));
    for(const name of ['成长','再看一些草稿','打开一起画']) {
      if(name==='再看一些草稿') {
        await wait(()=>js('!!'+storyButton('打开一起画')));
        assert.equal(await js("document.querySelectorAll('#room-story img[alt=未完成的像素画]').length"),12);
      }
      if(name==='打开一起画') assert.equal(await js("document.querySelectorAll('#room-story img[alt=未完成的像素画]').length"),14);
      await wait(()=>js('!!'+storyButton(name)));await js(storyButton(name)+'.click();true');
    }
    await wait(()=>js("$('paint-source').value==="+JSON.stringify(oldPixel)+" && !$('paint-save').disabled"));
    assert.equal(calls.length,2);
    report.growth=true;server.close();return finish();
  }
  if(auditMode==='review-141') {
    w.showInactive();
    const before=calls.length;
    await js("window.child.proactiveNow()");
    assert.equal(read('chat-history.json').messages.at(-1).drawingSubject,'海鸥');
    assert.equal(read('emotion.json').undeliveredDrawing.subject,'小猫');
    assert.equal(read('promises.json').items[0].done,true);
    await js("historyReady=false;true");
    try {
      w.webContents.send('child-reminder',{id:'early',text:'已取消的提醒',dueAt:pixelAgo});
      await wait(()=>js("earlyReminders.has('early')"));
      w.webContents.send('child-todos-changed',{id:'early',dueAt:pixelAgo,cancelled:true});
      await wait(()=>js("!earlyReminders.has('early')"));
    } finally {await js("historyReady=true;true");}
    const say=text=>js('window.child.sendMessage('+JSON.stringify(text)+')');
    const proto=mod('memory').MemoryStore.prototype,add=proto.addChatMessage;
    proto.addChatMessage=async()=>{throw Error('模拟用户原话写盘失败');};
    try {
      await assert.rejects(say('教你一个技能：编儿歌，先写月亮'),/写盘失败/);
    } finally {proto.addChatMessage=add;}
    assert.equal((await js("window.child.workshop.skills('list')")).rows.length,8);
    assert.ok((await say('提醒我明天下午三点一起吃饭，四点散步')).ok);
    const todos=(await js('window.child.todosList()')).items.filter(r=>['一起吃饭','散步'].includes(r.text));
    assert.equal(todos.length,2);
    assert.deepEqual(todos.map(t=>new Date(t.dueAt).toTimeString().slice(0,5)).sort(),['15:00','16:00']);
    assert.ok((await say('提醒我明天下午三点看电影，两小时后接孩子')).ok);
    assert.ok((await say('提醒我明晚十点睡觉，第二天早上七点起床')).ok);
    const timed=(await js('window.child.todosList()')).items;
    const stamp=text=>new Date(timed.find(t=>t.text===text).dueAt);
    assert.equal(stamp('接孩子')-stamp('看电影'),7200000);
    const next=new Date(stamp('睡觉'));
    next.setDate(next.getDate()+1);
    next.setHours(7,0,0,0);
    assert.equal(+stamp('起床'),+next);
    assert.equal(calls.length,before);
    report.review141=true;server.close();return finish();
  }
  if(auditMode==='agency') {
    w.showInactive();
    const before=calls.length;
    await js("$('btn-workshop').click();document.querySelector('[data-room=skills]').click();true");
    await wait(()=>js("$('room-skills').querySelector('[data-skill=art]')?.textContent.includes('画作已保存')"));
    assert.equal(await js("$('room-skills').querySelectorAll('progress').length"),0);
    assert.doesNotMatch(await js("$('room-skills').textContent"),/熟练度|熟练 ·/);
    await js("document.querySelector('[data-room=home]').click();true");
    await wait(()=>js("$('room-coins').textContent.includes('35') && $('workshop-status').textContent.includes('书架')"));
    const roomBefore=read('workshop.json'), lifeBefore=read('emotion.json').life;
    await wait(()=>js("$('notebook-location').textContent.includes('搁板')"));
    await js("$('room-notebook').click();true");
    assert.ok(await js("$('keepsake').open && $('keepsake-title').textContent==='最初的搭档'"));
    assert.ok(await js("$('notebook-page').textContent.includes('Codex') && $('notebook-prev').disabled"));
    for(let i=1;i<5;i++) {
      await js("$('notebook-next').click();true");
      assert.ok(await js("$('notebook-number').textContent.startsWith('0"+(i+1)+"')"));
      assert.ok(await js("$('keepsake').scrollWidth <= $('keepsake').clientWidth+1"));
    }
    await js("$('notebook-next').click();$('notebook-link').click();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true");
    assert.ok(await js("!$('keepsake').open && !$('workshop-modal').classList.contains('hidden')"));
    assert.deepEqual(read('workshop.json'),roomBefore);
    assert.deepEqual(read('emotion.json').life,lifeBefore);
    await js("$('room-catalog').querySelector('button').click();true");
    await wait(()=>js("$('room-coins').textContent.includes('23')"));
    await js("$('room-choose').click();true");
    await wait(()=>js("$('workshop-status').textContent.includes('还差 5')"));
    assert.equal(read('workshop.json').room.items.length,1);
    assert.equal(read('skills.json').progress.art.done,20);
    assert.equal(read('emotion.json').intimacy,37);
    assert.equal(read('emotion.json').mood,'好奇');
    await js("$('workshop-close').click();$('btn-settings').click();$('about-open').click();true");
    assert.ok(await js("$('keepsake').open && $('about-story').innerText.includes('tuoniqwq') && $('about-story').innerText.includes('OpenAI Codex')"));
    await js("$('about-read').click();$('notebook-prev').click();$('keepsake-close').click();true");
    assert.ok(await js("!$('keepsake').open && !$('settings-modal').classList.contains('hidden')"));
    assert.equal(calls.length,before);
    report.agency=true;server.close();return finish();
  }
  if(auditMode==='skills') {
    w.showInactive();
    const act=(a,v)=>js('window.child.workshop.skills('+JSON.stringify(a)+','+JSON.stringify(v)+')');
    const say=t=>js('window.child.sendMessage('+JSON.stringify(t)+')');
    const hit=t=>js("Array.from($('room-skills').querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(t)+").click();true");
    const count=calls.length;
    assert.ok((await say('孩子，以后每天晚上睡觉前，给妈妈讲一个连续的小故事')).ok);
    assert.equal(calls.length,count);
    const draft=(await act('list')).rows[0];
    assert.ok(draft.serial && draft.draft && !draft.enabled);
    await js("$('btn-workshop').click();document.querySelector('[data-room=skills]').click();true");
    await wait(()=>js("$('room-skills').querySelectorAll('[data-skill]').length===9"));
    assert.ok(await js("$('room-skills').scrollWidth<=$('room-skills').clientWidth+1"));
    await hit('检查草稿');
    dialog.showMessageBox=async()=>({response:0});
    assert.equal(await act('save',draft),null);
    assert.ok((await act('list')).rows[0].draft);
    dialog.showMessageBox=async()=>({response:1});
    await hit('检查并启用');
    await wait(async()=>(await act('list')).rows[0].enabled);
    assert.equal(calls.length,count);
    assert.ok((await say('讲个故事')).ok);
    assert.match(JSON.stringify(lastRequest),/延续前情和人物/);
    assert.doesNotMatch(JSON.stringify(lastRequest),/以后每天晚上睡觉前/);
    assert.ok((await act('list')).rows[0].hasChapter);
    const chapter=read('skills.json').custom[0].chapter;
    assert.ok((await say('今天换妈妈给你讲个故事')).ok);
    assert.doesNotMatch(JSON.stringify(lastRequest),/延续前情和人物/);
    assert.equal(read('skills.json').custom[0].chapter,chapter);
    assert.ok((await say('接着讲')).ok);
    const notes=lastRequest.messages.find(m=>m.content.startsWith('技能本参考资料'));
    assert.equal(notes.role,'user');
    assert.match(notes.content,/前情.*小鹿阿禾/);
    assert.equal(lastRequest.messages.at(-1).role,'user');
    assert.equal((await act('good',draft.id)).rows[0].done,1);
    await act('off',draft.id);
    assert.ok((await say('接着讲')).ok);
    assert.doesNotMatch(JSON.stringify(lastRequest),/延续前情和人物/);
    await act('forget',draft.id);
    assert.ok(!(await act('list')).rows[0].hasChapter);
    const file=path.join(base,'sample.md');
    fs.writeFileSync(file,'---\nname: 星星讲解\ntriggers: 数星星\n---\n先讲猎户座。<img src=x onerror=alert(1)>');
    dialog.showOpenDialog=async()=>({filePaths:[file],canceled:false});
    await hit('导入 SKILL.md');
    await wait(()=>js("$('room-skills').querySelector('textarea')?.value.includes('猎户座')"));
    assert.equal((await act('list')).rows.length,9);
    assert.equal(await js("$('room-skills').querySelectorAll('img').length"),0);
    await hit('检查并启用');
    await wait(async()=>(await act('list')).rows.length===10);
    assert.ok((await say('我们来数星星')).ok);
    assert.match(JSON.stringify(lastRequest),/先讲猎户座/);
    assert.ok((await say('今天挺高兴')).ok);
    assert.doesNotMatch(JSON.stringify(lastRequest),/先讲猎户座/);
    assert.equal((await act('delete',draft.id)).rows.length,9);
    report.skills=true;server.close();return finish();
  }
  if(auditMode==='priority') {
    w.showInactive();
    const rows=()=>js("Array.from($('priority-list').children,n=>n.dataset.id)");
    const task=value=>js("$('priority-task').value="+JSON.stringify(value)+";$('priority-task').dispatchEvent(new Event('change'));true");
    const saveOrder=async()=>{
      await js("$('btn-save-settings').click();true");
      await wait(()=>js("$('settings-modal').classList.contains('hidden')"));
    };
    await js("$('btn-settings').click();$('priority-list').children[1].querySelector('button').click();true");
    assert.deepEqual(await rows(),['other','test','third']);
    await js("$('set-pixel-provider').value='test';$('set-pixel-provider').dispatchEvent(new Event('change'));true");
    await task('pixel');
    assert.deepEqual(await rows(),['test','other','third']);
    assert.deepEqual(await js("priorityEditor.value().pixel"),['test']);
    await task('chat');
    await js("(()=>{const a=$('priority-list').children,d=new DataTransfer();a[2].dispatchEvent(new DragEvent('dragstart',{dataTransfer:d}));a[1].dispatchEvent(new DragEvent('drop',{dataTransfer:d}));})()");
    assert.deepEqual(await rows(),['other','third','test']);
    await task('diary');
    await js("$('priority-list').children[0].querySelector('input').click();true");
    await task('vision');
    await js("$('priority-list').children[2].querySelector('button').click();$('priority-list').children[1].querySelector('button').click();true");
    assert.equal(await js("$('set-image-vision-provider').value"),'third');
    assert.equal(await js("$('set-image-vision-model').value"),'');
    assert.equal(await js("$('set-image-vision-provider').disabled"),true);
    await saveOrder();
    const saved=read('settings.json');
    assert.equal(saved.active,'other');assert.deepEqual(saved.routes.chat,['other','third','test']);
    assert.deepEqual(saved.routes.pixel,['test']);
    assert.deepEqual(saved.routes.diary,['test','third']);assert.equal(saved.image.visionProviderId,'third');
    assert.equal(saved.image.visionModel,'');
    for(let i=0;i<3;i++) {
      const result=await js("window.child.sendMessage('今天的天气挺舒服"+i+"')");
      assert.ok(result.ok,result.reason);
      assert.equal(result.provider,'third');
    }
    assert.deepEqual(calls.map(c=>c.provider),['other','third','other','third','third']);
    await js("$('btn-settings').click();$('provider-health').open=true;true");
    await wait(()=>js("$('health-rows').textContent.includes('冷却') && $('health-rows').textContent.includes('369 token')"));
    await task('chat');assert.deepEqual(await rows(),['other','third','test']);
    assert.equal(await js("$('set-image-vision-provider').value"),'third');
    await js("$('priority-reset').click();true");
    assert.deepEqual(await rows(),['other','test','third']);
    await task('global');
    await js("$('priority-list').children[0].querySelector('input').click();true");
    await saveOrder();
    assert.equal(read('settings.json').active,'test');
    assert.equal(read('settings.json').providers.find(p=>p.id==='other').disabled,true);
    assert.equal(calls.length,5);
    await js("$('btn-settings').click();true");
    for(const key of ['chat','vision']) {
      await task(key);
      await js("document.querySelector('#priority-list [data-id=test] input').click();true");
      assert.deepEqual(await js("priorityEditor.value()."+key),['third']);
    }
    await js("document.querySelector('.provider-card[data-id=third] .p-del').click();true");
    assert.match(await js("$('priority-paused').textContent"),/日常聊天.*图片识别/);
    await saveOrder();
    assert.deepEqual(read('settings.json').routes.chat,[]);
    assert.equal(await js("window.child.getState().then(s=>s.ready)"),false);
    assert.match(await js("$('banner').innerText"),/日常聊天已暂停/);
    assert.deepEqual(read('settings.json').routes.vision,[]);
    assert.equal(await js("settings.image.resolvedVisionId"),'');
    assert.match(await js("window.child.sendMessage('测试暂停').catch(e=>String(e))"),/暂停/);
    assert.equal(calls.length,5);
    await js("$('btn-settings').click();true");
    await task('chat');
    assert.equal(await js("document.querySelectorAll('#priority-list input:checked').length"),0);
    await js("document.querySelector('#priority-list [data-id=test] input').click();true");
    await saveOrder();
    assert.equal((await js("window.child.sendMessage('测试恢复')")).provider,'test');
    assert.equal(calls.length,6);
    assert.equal(await js("window.child.getState().then(s=>s.ready)"),true);
    await js("$('btn-settings').click();$('btn-add-provider').click();$('provider-list').lastElementChild.querySelector('.radio input').click();true");
    await wait(()=>js("$('provider-list').lastElementChild.querySelector('.p-status').textContent.includes('没切成默认')"));
    assert.equal(await js("activeId"),'test');
    await js("$('provider-list').lastElementChild.querySelector('.p-del').click();true");
    // 同一事件中连续点两家尚未保存的服务商，两次写入都会失败。
    await js(`for(let i=0;i<2;i++){
      $('btn-add-provider').click();
      $('provider-list').lastElementChild.querySelector('.radio input').click();
    }true`);
    await wait(()=>js("[...$('provider-list').children].slice(-2).every(c=>c.querySelector('.p-status').textContent.includes('没切成默认'))"));
    assert.equal(await js("activeId"),read('settings.json').active);
    assert.equal(await js("document.querySelector('.provider-card .radio input:checked').closest('.provider-card').dataset.id"),'test');
    await js("for(let i=0;i<2;i++) $('provider-list').lastElementChild.querySelector('.p-del').click();true");
    // 同一轮事件中修改接口，旧列表返回后不得回填。
    const stale=await js(`(async()=>{
      const card=document.querySelector('.provider-card[data-id=test]'),url=card.querySelector('.p-url'),model=card.querySelector('.p-model');
      const old=url.value,prior=model.value;
      model.value='';
      const pending=fetchModelsFor(card);
      url.value=old+'/changed';
      await pending;
      const value=model.value;
      url.value=old;model.value=prior;
      return value;
    })()`);
    assert.equal(stale,'');
    await task('global');
    await js("document.querySelector('#priority-list [data-id=other] input').click();true");
    await task('vision');
    await js("$('priority-reset').click();$('set-image-vision-provider').value='test';$('set-image-vision-model').value='old-model';$('set-image-vision').checked=true;$('set-avatar-expr').value='api';true");
    await saveOrder();
    assert.equal(await js("settings.image.resolvedVisionId"),'test');
    // 回复在途时切换名单，旧文字不能再交给新服务判断表情。
    holding=true;release=null;
    const pending=js("window.child.sendMessage('窗边有一只纸船。')");
    await wait(()=>release);
    await js("window.child.saveSettings({...collectSettings(),routes:{chat:['other']}})");
    holding=false;release();
    assert.equal((await pending).provider,'test');
    await sleep(200);
    assert.equal(calls.length,7);
    await js("$('btn-settings').click();document.querySelector('.provider-card[data-id=test] .p-del').click();true");
    assert.equal(await js("$('set-image-vision-model').value"),'');
    assert.equal(await js("collectSettings().image.providerId"),'test');
    assert.deepEqual(await js("collectSettings().routes.pixel"),[]);
    // 用户主动改回自动选择后，看图切换接收方仍须确认。
    await js("$('set-image-provider').value='';$('set-image-provider').dispatchEvent(new Event('change'));true");
    const asked=await js(`(()=>{
      const old=window.confirm;let prompt='';
      try{window.confirm=text=>{prompt=text;return false;};$('btn-save-settings').click();}
      finally{window.confirm=old;}
      return prompt;
    })()`);
    assert.match(asked,/看图服务.*other/);
    assert.equal(read('settings.json').image.visionProviderId,'test');
    await js("$('btn-close-settings').click();$('input').value='现在几点了？';send()");
    const rowsBefore=read('chat-history.json').messages;
    assert.equal(rowsBefore.at(-2).content,'现在几点了？');
    assert.equal(rowsBefore.at(-1).replyTo,rowsBefore.at(-2).archiveId);
    dialog.showMessageBox=async()=>({response:1});
    await js("$('btn-undo-chat').onclick()");
    assert.equal(read('chat-history.json').messages.length,rowsBefore.length);
    dialog.showMessageBox=async()=>({response:0});
    await js("$('btn-undo-chat').onclick()");
    assert.equal(await js("$('input').value"),'现在几点了？');
    assert.equal(await js("messagesEl.innerText.includes('现在几点了？')"),false);
    assert.equal(read('chat-history.json').messages.length,rowsBefore.length-2);
    await js("$('btn-settings').click();(()=>{const inc=collectSettings();inc.web.enabled=true;inc.routes.chat=['test'];return window.child.saveSettings(inc)})()");
    await js("$('btn-close-settings').click();true");
    await js("$('input').value='';send('第一行\\n第二行',undefined,false,true)");
    assert.equal(read('chat-history.json').messages.at(-2).content,'第一行\n第二行');
    await js("$('btn-undo-chat').onclick()");
    assert.equal(await js("$('listen-text').value"),'第一行\n第二行');
    assert.equal(await js("$('listen-panel').classList.contains('hidden')"),false);
    await js("$('listen-text').value='';setListening(false);true");
    let reads=0;
    const fetch=mod('web').fetchLimited;
    mod('web').fetchLimited=async url=>{
      if(!url.startsWith('https://example.org/'))throw Error('未预期的地址');
      reads++;
      const buf=mod('system-sound').waveform(new Int16Array(128000).fill(42));
      return {finalUrl:url,buf,res:{headers:new Headers({'content-type':'audio/wav'})}};
    };
    try {
      await js("$('input').value='听听这个 https://example.org/test.wav';send()");
      assert.equal(await js("$('web-sound-url').value"),'https://example.org/test.wav');
      assert.equal(await js("window.offerWebSound('帮我听这条录音 https://example.org/test.wav')"),true);
      assert.equal(await js("window.offerWebSound('https://example.org/test.wav')"),false);
      assert.equal(await js("window.offerWebSound('听听这个 https://example.org/test.wav 算了别听')"),false);
      assert.equal(reads,0);
      await js("$('web-sound-read').onclick()");
      assert.equal(reads,1);
      assert.match(await js("$('sound-status').textContent"),/已取开头/);
      assert.equal(await js("$('sound-record').disabled"),true);
      dialog.showMessageBox=async()=>({response:1});
      await js("$('sound-share').onclick()");
      assert.match(await js("$('sound-status').textContent"),/已取消/);
      const count=calls.length;
      dialog.showMessageBox=async()=>({response:0});
      await js("$('sound-share').onclick()");
      assert.match(await js("$('sound-status').textContent"),/它听到的内容/);
      assert.equal(calls.length,count+1);
      assert.equal(lastRequest.messages.length,1);
      assert.equal(lastRequest.messages[0].content[1].type,'input_audio');
      assert.doesNotMatch(JSON.stringify(lastRequest),/example\.org|纸船/);
      const before=read('settings.json'),port=server.address().port;
      await js("$('sound-close').click();$('btn-settings').click();$('set-web').checked=true;true");
      assert.equal(await js("$('set-audio-mode').value"),'chat');
      await js("$('set-audio-mode').value='midasheng';$('set-audio-mode').dispatchEvent(new Event('change'));$('set-audio-port').value=65536;$('btn-save-settings').click();true");
      assert.equal(await js("$('set-audio-port').closest('details').open"),true);
      await js("$('set-audio-port').value="+port+";true");
      await saveOrder();
      const after=read('settings.json');
      assert.deepEqual(after.audio,{mode:'midasheng',port});
      assert.equal(after.active,before.active);
      let question;
      dialog.showMessageBox=async(_win,options)=>{question=options;return {response:0};};
      await js("$('btn-sound').click();$('web-sound-url').value='https://example.org/test.wav';$('web-sound-read').onclick()");
      assert.match(await js("$('sound-target').textContent"),/本机 MiDashengLM/);
      await js("$('sound-share').onclick()");
      assert.match(await js("$('sound-status').textContent"),/本机听音结果[\s\S]*模拟的鸟叫声/);
      assert.ok(question.message.includes('127.0.0.1:'+port));
      assert.match(question.detail,/example\.org.*不转给聊天模型/);
      const local=calls.at(-1);
      assert.equal(local.route,'/v1/chat/completions');
      assert.equal(local.auth,undefined);
      assert.equal(local.body.messages[0].content[1].type,'input_audio');
      assert.doesNotMatch(JSON.stringify(local.body),/example\.org|纸船/);
      assert.doesNotMatch(JSON.stringify(read('chat-history.json')),/模拟的鸟叫声|input_audio/);
      await js("$('sound-chat').click();true");
      assert.match(await js("$('attach-preview').textContent"),/【模型辨认】模拟的鸟叫声\n【本机测量】片段长 8 秒/);
      await js("$('attach-cancel').click();true");
      const beforeInvite=calls.length;
      assert.equal(await js("window.offerLocalSound('先别听这段录音')"),false);
      assert.equal(await js("window.offerLocalSound('你想听一段录音吗？')"),false);
      assert.equal(await js("window.offerLocalSound('孩子，我给你听个声音')"),true);
      await js("$('sound-close').click();true");
      assert.equal(await js("!!makeBubble('assistant','我想听听你的故事。').querySelector('.sound-invite')"),false);
      assert.equal(await js("makeBubble('assistant','我不想听这段录音。').querySelector('.sound-invite')"),null);
      await js("$('input').value='帮我听听这段录音';send()");
      assert.ok(await js("!$('sound-modal').classList.contains('hidden') && !$('sound-pick').disabled"));
      assert.equal(calls.length,beforeInvite);
      await js("$('sound-close').click();$('input').value='我录了一段鸟叫声';send()");
      assert.equal(await js("!!messagesEl.lastElementChild.querySelector('.sound-invite')"),true);
      assert.equal(await js("$('sound-modal').classList.contains('hidden')"),true);
      const beforePick=calls.length;
      await js("messagesEl.lastElementChild.querySelector('.sound-invite').click();true");
      const loadFile=bytes=>js("(()=>{const input=$('sound-file'),d=new DataTransfer();d.items.add(new File([Uint8Array.from(atob("+JSON.stringify(bytes.toString('base64'))+"),ch=>ch.charCodeAt(0))],'私密文件名.wav',{type:'audio/wav'}));input.files=d.files;return input.onchange()})()");
      await loadFile(Buffer.from('broken'));
      assert.match(await js("$('sound-status').textContent"),/没能读取/);
      await loadFile(mod('system-sound').waveform(new Int16Array(16000),{allowShort:true}));
      assert.match(await js("$('sound-status').textContent"),/没有检测到明显声音/);
      assert.equal(await js("$('sound-share').disabled"),true);
      const pcm=new Int16Array(80000);
      for(let i=36000;i<39200;i++)pcm[i]=i%2?3000:-3000;
      const wav=mod('system-sound').waveform(pcm,{allowShort:true});
      await loadFile(wav);
      assert.match(await js("$('sound-status').textContent"),/本机文件.*5.0 秒/);
      assert.equal(calls.length,beforePick);
      dialog.showMessageBox=async()=>({response:1});
      await js("$('sound-share').onclick()");
      assert.equal(calls.length,beforePick);
      dialog.showMessageBox=async(_win,options)=>{question=options;return {response:0};};
      await js("$('sound-share').onclick()");
      assert.match(question.title,/本机音频文件/);
      assert.equal(Buffer.from(calls.at(-1).body.messages[0].content[1].input_audio.data,'base64').length,256044);
      assert.doesNotMatch(JSON.stringify(calls.at(-1)),/私密文件名/);
      assert.equal(calls.length,beforePick+1);
      assert.equal(await js("$('sound-result').hidden"),false);
      await js("$('sound-chat').click();true");
      assert.ok(await js("$('attach-details').open"));
      assert.match(await js("$('attach-preview').textContent"),/模拟的鸟叫声\n【本机测量】片段长 5 秒.*2\.25 秒.*0\.2 秒/);
      assert.equal(calls.length,beforePick+1);
      assert.doesNotMatch(JSON.stringify(read('chat-history.json')),/模拟的鸟叫声/);
      await js("send()");
      assert.equal(calls.length,beforePick+2);
      assert.match(JSON.stringify(lastRequest),/模拟的鸟叫声/);
      assert.match(JSON.stringify(lastRequest),/本机测量】片段长 5 秒.*2\.25 秒/);
      assert.match(JSON.stringify(lastRequest),/你没有收到原音/);
      assert.doesNotMatch(JSON.stringify(lastRequest),/私密文件名|input_audio/);
      assert.doesNotMatch(JSON.stringify(read('chat-history.json')),/私密文件名|input_audio/);
    } finally {mod('web').fetchLimited=fetch;}
    await js("$('sound-close').click();$('btn-settings').click();$('set-image-provider').value='other';document.querySelector('.provider-card[data-id=other] .p-del').click();true");
    assert.equal(await js("$('set-image-provider').value"),'other');
    assert.match(await js("$('set-image-provider').selectedOptions[0].textContent"),/已移除/);
    report.priority=true;server.close();return finish();
  }
  if (auditMode==='review-110') {
    w.showInactive();
    const click=id=>js("$('"+id+"').click();true");
    const tab=name=>js("document.querySelector('[data-room="+name+"]').click();true");
    await click('btn-workshop');
    await tab('living');
    await wait(()=>js("!$('auto-water').disabled && $('activity-list').children.length===2"));
    assert.match(await js("$('interest-list').textContent"),/燕子/);
    assert.match(await js("$('daily-results').textContent"),/添了书架/);
    assert.match(await js("$('living-now').textContent"),/翻书/);
    assert.equal(await js("$('auto-water').checked"),false);
    await click('auto-water');
    await wait(()=>read('workshop.json').autoWater===true);
    await wait(()=>js("!$('auto-water').disabled"));
    await click('auto-water');
    await wait(()=>read('workshop.json').autoWater===false);
    assert.equal(read('workshop.json').plant.waters,0);
    report.living=true;
    await tab('home');
    await wait(()=>js("$('room-sprite').dataset.pose==='book' && !$('room-sprite').hidden"));
    assert.ok(await js("$('room-sprite').getContext('2d').getImageData(0,0,896,128).data.some(v=>v)"));
    assert.ok(await js("$('room-prop').classList.contains('hidden')"),'读书帧已有书页，不重复叠道具');
    assert.equal(read('workshop.json').room.coins,7);
    // 减少动态效果时，手动散步只播一趟，不开启自动走动。
    w.webContents.setBackgroundThrottling(false);
    w.webContents.debugger.attach('1.3');
    try {
      await w.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      await wait(()=>js("matchMedia('(prefers-reduced-motion: reduce)').matches && $('room-sprite').classList.contains('still')"));
      assert.equal(await js("$('room-motion').getAttribute('aria-pressed')"),'false');
      await click('pixel-walk');
      assert.equal(await js("$('room-sprite').dataset.pose"),'walk');
      const frame=()=>js("[getComputedStyle($('room-sprite')).objectPosition,$('room-walker').getBoundingClientRect().left]");
      const [pose,x]=await frame();
      await wait(async()=>{
        const [next,y]=await frame();
        return next!==pose && Math.abs(x-y)>2;
      });
      await wait(()=>js("$('room-sprite').dataset.pose==='idle' && $('room-sprite').classList.contains('still') && !$('room-walker').getAnimations().length"));
      assert.equal(await js("$('room-motion').getAttribute('aria-pressed')"),'false');
      await click('room-motion');
      assert.ok(await js("$('room-prop').classList.contains('hidden')"));
      assert.equal(await js("getComputedStyle($('room-walker')).animationPlayState"),'running');
      assert.equal(await js("getComputedStyle($('room-sprite')).animationName"),'room-flip');
      assert.ok(await js("$('room-walker').getAnimations().some(a=>a.effect.getKeyframes().some(f=>f.left))"));
      await click('room-motion');
      assert.ok(await js("$('room-sprite').classList.contains('still') && !$('room-walker').getAnimations().length"));
    } finally { w.webContents.debugger.detach(); }
    await click('workshop-close');
    report.roomActions=true;
    await click('btn-timeline');
    await click('growth-album');
    await wait(()=>js("!!$('album-list').querySelector('img')"));
    assert.match(await js("$('album-list').textContent"),/窗边的常客/);
    assert.match(await js("$('album-list').textContent"),/种下小苗/);
    await js("$('album-kind').value='art';$('album-kind').dispatchEvent(new Event('change'));true");
    await wait(()=>js("$('album-list').children.length===1 && !!$('album-list').querySelector('img')"));
    await js("$('album-list').querySelector('img').click();true");
    await wait(()=>js("!$('image-modal').classList.contains('hidden')"));
    await click('image-workshop');
    await wait(()=>js("$('timeline-modal').classList.contains('hidden') && $('paint-source').value!=='' && !$('paint-save').disabled"));
    assert.equal(await js("$('album-list').children.length"),0);
    report.albumToCanvas=true;
    await click('workshop-close');
    for(const message of ['今天完成了哪些事？','你今天在小屋里做了什么？','画画进度？']) {
      const result=await js('window.child.sendMessage('+JSON.stringify(message)+')');
      assert.ok(result.ok,result.reason);
      assert.match(read('chat-history.json').messages.at(-1).content,/添了书架|翻书|没钉住/);
    }
    report.localQuestions=true;
    assert.equal(calls.length,0);
    const say=async text=>{
      const result=await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.ok(result.ok,result.reason);
      return read('chat-history.json').messages.at(-1).content;
    };
    assert.match(await say('孩子，今天在小屋里做了什么呀？'),/08:30.*小鸟.*09:00.*翻书/);
    assert.match(await say('上次说要画的小鸟，画好了吗？'),/小鸟.*还没查到/);
    for(const q of ['我让你画一只小鸟，画完了吗？','昨天让你画一只小鸟，画好了吗？','之前让你给我画一只小鸟，进度怎么样了？'])
      assert.match(await say(q),/小鸟.*还没查到/);
    assert.match(await say('那幅小鸟画得怎么样？'),/评价哪张画/);
    assert.match(await say('只在本机查一下，成长相册里有什么？'),/1 张我的画.*1 篇日记/);
    await js("send('打开成长相册，不要发给模型')");
    await wait(()=>js("!$('timeline-modal').classList.contains('hidden') && !!$('album-list').querySelector('img')"));
    await click('timeline-close');
    assert.match(await say('只在本机，画图：临时隐私样本小熊'),/本机处理/);
    assert.match(await say('只在本机，十分钟后提醒我临时隐私样本'),/本机处理/);
    assert.ok(read('chat-history.json').messages.slice(-4).every(m=>m.localOnly));
    assert.equal(calls.length,0);
    report.privateQueries=true;
    assert.match(await say('你最近对什么感兴趣呀？'),/燕子/);
    assert.match(await say('成长相册里有什么？'),/1 张我的画.*1 篇日记/);
    await js("send('打开成长相册')");
    await wait(()=>js("!$('timeline-modal').classList.contains('hidden') && !!$('album-list').querySelector('img')"));
    await click('timeline-close');
    await js("send('打开生活手记')");
    await wait(()=>js("!$('workshop-modal').classList.contains('hidden') && !$('room-living').classList.contains('hidden')"));
    await click('workshop-close');
    let confirmations=0;
    dialog.showMessageBox=async(...args)=>{
      assert.match(args.at(-1).message,/浇一次水/);
      return {response:++confirmations===1?1:0};
    };
    assert.match(await say('帮我给花浇点水吧'),/不执行/);
    assert.equal(read('workshop.json').plant.waters,0);
    assert.match(await say('帮我给花浇点水吧'),/浇好水/);
    assert.match(await say('帮我给花浇点水吧'),/已经浇过/);
    assert.match(await say('看看你的小屋'),/是我浇的/);
    assert.equal(confirmations,2);
    assert.equal(read('workshop.json').plant.waters,1);
    assert.equal(read('workshop.json').autoWater,false);
    assert.equal(calls.length,0);
    dialog.showMessageBox=async(...args)=>{
      assert.match(args.at(-1).message,/小花盆.*搬到露天小院/);
      return {response:0};
    };
    assert.match(await say('帮我把小花盆搬到露天小院吧'),/已搬到露天小院/);
    assert.equal(read('workshop.json').plant.climate.site,'yard');
    assert.match(await say('把花盆搬到小院'),/已经在/);
    assert.equal(read('workshop.json').plant.waters,1);
    assert.equal(calls.length,0);
    report.offlineLife=true;
    assert.match(await say('只在本机，临时隐私样本二'),/本机处理/);
    for(const [q,choice,pattern] of [
      ['你闲下来都在屋里折腾啥？',{action:'activity'},/翻书/],
      ['那只小鸟的事有下文了没？',{action:'progress',text:'小鸟'},/小鸟.*还没查到/],
      ['咱俩攒下几份回忆了呀',{action:'album'},/1 张我的画/],
      ['好奇心又跑哪去了',{action:'interests'},/燕子/]
    ]) {
      decisions.set(q,choice);
      assert.match(await say(q),pattern);
    }
    assert.equal(calls.length,4);
    assert.equal(classifications.length,4);
    assert.ok(classifications.every(c=>!JSON.stringify(c).includes('窗边的常客')));
    assert.ok(classifications.every(c=>!JSON.stringify(c).includes('临时隐私样本')));
    const ambiguous='小鸟，还有那棵树，都画好了吗？';
    decisions.set(ambiguous,{action:'draw',text:'小鸟'});
    assert.match(await say(ambiguous),/先不画新的/);
    assert.equal(classifications.length,5);
    assert.match(await say('来聊聊窗外的天气吧'),/本机配文/);
    assert.doesNotMatch(JSON.stringify(lastRequest),/临时隐私样本/);
    assert.ok(!calls.some(c=>c.draw || c.pixel || c.image));
    report.routedLife=true;
    dialog.showMessageBox=async()=>({response:1});
    await click('btn-workshop');
    await tab('story');
    const storyPage=async name=>{
      report.storyStep=name;
      const target="Array.from($('room-story').querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(name)+")";
      await wait(()=>js("!$('room-story').hasAttribute('aria-busy') && !!"+target));
      await js(target+".click();true");
    };
    const storyHas=text=>wait(()=>js("$('room-story').textContent.includes("+JSON.stringify(text)+")"));
    await storyHas('启动计划');
    await storyPage('成长');await storyHas('回复自查');await storyHas('慢慢形成的看法');await storyHas('打算可以改变');
    const localBefore=calls.length;
    await storyPage('进度');await storyHas('刷新进度');
    await storyHas('后台状态');await storyHas('自主绘画');await storyHas('本次运行的后台记录');
    await storyPage('日历');await storyHas('窗边的常客');
    await storyHas('聊天节选');
    assert.ok(await js("!!$('room-story').querySelector('canvas.day-room')"));
    assert.ok((await js("window.child.teachFact('我喜欢在窗边画画')")).ok);
    await storyPage('记忆');await storyHas('我喜欢在窗边画画');
    await js("const d17=$('room-story').querySelector('details');d17.open=true;d17.querySelector('textarea').value='我喜欢在阳台画画';true");
    await storyPage('核对并保存');await storyHas('我喜欢在阳台画画');
    assert.equal(calls.length,localBefore);
    await storyPage('约定');
    await js("$('room-story').querySelector('input').value='星星暗号';$('room-story').querySelector('textarea').value='留一盏小灯';true");
    await storyPage('记下约定');await storyHas('留一盏小灯');
    const count=calls.length;
    assert.equal(await say('星星暗号'),'留一盏小灯');
    assert.equal(calls.length,count);
    assert.ok(read('chat-history.json').messages.slice(-2).every(m=>m.localOnly));
    await storyPage('画廊');await storyHas('挂到墙上');
    await storyPage('挂到墙上');await storyHas('取下');
    assert.ok(read('workshop.json').story.frame);
    await storyPage('安排重画');await wait(()=>read('workshop.json').story.plans.length);
    await wait(()=>js("!$('room-story').hasAttribute('aria-busy')"));
    await storyPage('计划');await storyHas('取消计划');
    await storyPage('暂停');await storyHas('已暂停');
    await storyPage('继续');await storyHas('排队等画');
    await storyPage('取消计划');await storyHas('已取消');
    await storyPage('开始目标');await storyHas('已完成 0/14 天');
    await storyPage('信箱');
    assert.equal(await js("$('room-story').querySelector('input').min"),'2026-12-16');
    dialog.showMessageBox=async()=>({response:0});
    await js("$('room-story').querySelector('input').value='2026-12-21';$('room-story').querySelector('textarea').value='未寄出的草稿';true");
    await storyPage('请孩子写一封');
    await wait(()=>js("!$('room-story').hasAttribute('aria-busy')"));
    assert.equal(await js("$('room-story').querySelector('textarea').value"),'未寄出的草稿');
    dialog.showMessageBox=async()=>({response:1});
    assert.equal(calls.length,count);
    const savedLetters=read('workshop.json').story.letters;
    await storyPage('请孩子写一封');
    await wait(()=>js("!$('room-story').hasAttribute('aria-busy') && $('workshop-status').textContent.includes('这次没有写')"));
    assert.equal(await js("$('room-story').querySelector('textarea').value"),'未寄出的草稿');
    assert.deepEqual(read('workshop.json').story.letters,savedLetters);
    assert.equal(calls.length,count+1);
    await js("$('room-story').querySelector('input').value='2026-12-16';$('room-story').querySelector('textarea').value='明天再看';true");
    await storyPage('封存我的信');await storyHas('等待开启');
    assert.ok(!JSON.stringify(await js("window.child.workshop.story('view')")).includes('明天再看'));
    fixtureNow+=86400000;
    await tab('story');await storyHas('明天再看');
    await storyPage('时光');await storyHas('时间胶囊');
    await wait(()=>js("!!$('room-story').querySelector('.capsule-notes')"));
    await js("const picker17=$('room-story').querySelector('select');picker17.selectedIndex=picker17.options.length-1;picker17.onchange();true");
    await storyHas('它停在窗沿上');
    dialog.showMessageBox=async()=>({response:0});
    await storyPage('邀请它回顾');await storyHas('留在本机看');
    assert.equal(calls.length,count+1);
    dialog.showMessageBox=async()=>({response:1});
    await storyPage('收藏');await storyHas('放进收藏盒');
    const novel=path.join(base,'book.txt');
    fs.writeFileSync(novel,'第一章 你好\n窗外的燕子\n第二章 明天\n下一章不可发送');
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[novel]});
    await storyPage('共读');await storyPage('从电脑选书');await storyHas('窗外的燕子');
    // 另一个入口在同页码换书后，旧窗口不能把未预览的新正文发出去。
    const otherBook=path.join(base,'other-book.txt');
    fs.writeFileSync(otherBook,'这是另一本书，不应自动送出。');
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[otherBook]});
    await js("window.child.workshop.story('book')");
    await storyPage('请孩子读这页');
    await wait(()=>js("!$('room-story').hasAttribute('aria-busy') && $('workshop-status').textContent.includes('书页')"));
    assert.equal(calls.length,count+1);
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[novel]});
    await storyPage('换一本书');await wait(()=>js("!$('room-story').hasAttribute('aria-busy')"));
    await storyPage('请孩子读这页');await storyHas('孩子的读书笔记');
    assert.equal(calls.length,count+2);
    assert.match(JSON.stringify(lastRequest),/窗外的燕子/);
    assert.doesNotMatch(JSON.stringify(lastRequest),/下一章不可发送|星星暗号|明天再看/);
    await storyPage('下一页');await storyHas('下一章不可发送');
    assert.equal(await js("$('room-story').querySelector('input[type=checkbox]').checked"),false);
    await storyPage('计划');await storyHas('已完成 1/14 天');
    const monthFile=path.join(base,'album.html');
    dialog.showSaveDialog=async()=>({canceled:false,filePath:monthFile});
    await storyPage('月册');await storyHas('条记录');
    await storyPage('保存离线月册');await wait(()=>fs.existsSync(monthFile));
    assert.match(fs.readFileSync(monthFile,'utf8'),/窗边的常客/);
    await tab('home');await wait(()=>js("!!$('room-scene').title && !$('room-choose').disabled"));
    await sleep(100);
    await click('workshop-close');
    report.story=true;
    const act=(a,v)=>js('window.child.workshop.story('+JSON.stringify(a)+','+JSON.stringify(v)+')');
    const beforeCode=calls.length;
    for(const key of ['画吧','两颗  星']) {
      await act('code',{key,reply:'只在本机回应'});
      assert.equal(await say(key),'只在本机回应');
    }
    assert.equal(calls.length,beforeCode);
    await act('plan',{subject:'未公开的特别画题'});
    await say('聊点其他的吧');
    assert.doesNotMatch(JSON.stringify(lastRequest),/未公开的特别画题|只在本机回应/);
    const filtered=path.join(base,'filtered.json'),full=path.join(base,'full.json');
    dialog.showSaveDialog=async()=>({canceled:false,filePath:filtered});
    assert.ok((await js('window.child.exportPack()')).ok);
    assert.doesNotMatch(fs.readFileSync(filtered,'utf8'),/星星暗号|只在本机回应|明天再看|下一章不可发送/);
    dialog.showSaveDialog=async()=>({canceled:false,filePath:full});
    assert.ok((await js('window.child.exportPack({codes:true,letters:true,book:true})')).ok);
    const exported=JSON.parse(JSON.parse(fs.readFileSync(full,'utf8')).files['workshop.json']).story;
    assert.equal(exported.book.page,1);
    assert.equal(exported.letters[0].text,'明天再看');
    assert.ok(exported.codes.some(c=>c.key==='星星暗号'));
    await act('settings',{key:'semantic',value:true});
    await say('刚才为什么那样说呢？');
    await wait(async()=> (await act('view')).audit.some(t=>t.includes('答偏')));
    assert.equal(report.replyReview.n,1);
    await click('btn-workshop');await tab('story');await storyPage('计划');
    await storyHas('未公开的特别画题');
    const latestPlan=read('workshop.json').story.plans[0];
    await act('pause',{id:latestPlan.id});
    await storyHas('未公开的特别画题 · 已暂停');
    await click('workshop-close');
    const beforeReplay=calls.length;
    const replayText='我看不到你的画呢，你看看能不能发出来';
    await js("$('input').value="+JSON.stringify(replayText)+";$('btn-send').click();true");
    await wait(()=>js("!sendBtn.disabled && Array.from(document.querySelectorAll('.msg.child')).some(el=>el.textContent.includes('原画重发') && el.querySelector('img')?.naturalWidth>0)"));
    const replayPair=read('chat-history.json').messages.slice(-2);
    assert.ok(replayPair.every(m=>m.localOnly));
    assert.equal(replayPair[1].image,oldPixel);
    assert.match(replayPair[1].content,/再发一次/);
    assert.match(await say(replayText+' 12/15 09:00'),/再发一次/);
    const followup={text:'这张图是你画的吗',artworkRef:oldPixel,allowVision:false};
    await js('window.child.sendMessage('+JSON.stringify(followup)+')');
    assert.match(read('chat-history.json').messages.at(-1).content,/旧像素画/);
    assert.match(await say('把你今天画的小鸟再发一次'),/没找到/);
    assert.equal(calls.length,beforeReplay);
    assert.ok(!read('chat-history.json').messages.at(-1).image);
    {
      const st=new (mod('memory').MemoryStore)(fs.mkdtempSync(path.join(base,'audit-')));
      const home=new (mod('workshop').Workshop)(st);
      const cfg={enabled:true,autonomous:true,vision:true,drawMode:'pixel',pixelSize:128,maxPerDay:4};
      Object.assign(st.settings,{image:cfg,quiet:{enabled:false},comfort:{enabled:true,flags:{review:true}},proactive:true});
      const provider={id:'mock',model:'local',baseUrl:'mock'};
      st.getProvider=()=>provider;
      let ready=false;
      const requests=[],story=mod('story');
      story.change(home,'plan',{subject:'海边'},new Date(Date.now()-86400000));
      const {id}=st.story.plans[0];
      const drawing=require(path.join(pkg,'ipc/drawing')).createDrawing({store:st,workshop:home,
        brain:{chat:async messages=>{
          requests.push(Array.isArray(messages[0].content)?'review':'draw');
          if(requests.length===1) story.change(home,'cancel',{id});
          return {reply:JSON.stringify(bird)};
        }},
        artworks:{index:()=>{}},recipients:{imageCfg:()=>cfg,pixelProvider:()=>ready?provider:null,currentVisionRoute:()=>'mock',
          visionTarget:()=>({providerId:'mock',model:'mock'})},notifyNote:()=>{},sendWindow:()=>{}});
      const wish=home.nextWish(new Date());
      assert.equal(await drawing.tryAutonomousDraw(new Date(),wish.subject,wish.time),null);
      assert.ok(!st.emotion.lastDrawTry && !st.emotion.drawAutonomous?.count);
      ready=true;
      assert.equal(await drawing.tryAutonomousDraw(new Date(),wish.subject,wish.time),null);
      assert.deepEqual(requests,['draw']);
      assert.ok(!st.emotion.undeliveredDrawing);
      st.emotion.lastInteraction=pixelAgo;
      st.settings.comfort.flags.growth=true;
      // 刚发起过一张画，自由画需要等四小时冷却结束。
      assert.equal(await drawing.tryAutonomousDraw(new Date(),'',undefined,false,'draft'),null);
      st.emotion.lastDrawTry=new Date(Date.now()-5*3600000).toISOString();
      cfg.reviewDrafts=true;
      const kept=await drawing.tryAutonomousDraw(new Date(),'',undefined,false,'draft');
      assert.equal(kept?.type,'kept');
      assert.deepEqual(requests,['draw','draw','review']);
      assert.equal(st.emotion.drawAutonomous.count,2);
    }
    server.close();return finish();
  }
  if (auditMode==='review-071') {
    w.showInactive();
    await js("showChildName('小满');$('input').value='今天的风很舒服';$('btn-send').click();true");
    await wait(()=>js("!sendBtn.disabled && !!$('prompt-size').dataset.compact"));
    const labels=['改名','小屋','记录','撤销','待办','成长','设置','画图','图片','文件','声音','倾听','记忆','送出'];
    assert.deepEqual(await js("Array.from(document.querySelectorAll('header nav button,footer button'),b=>b.textContent.trim())"),labels);
    assert.equal(await js("$('prompt-size').getAttribute('aria-label')"),'查看本轮说明');
    for (const width of [348,425,426,464,476,490,526,710,760]) {
      w.setContentSize(width,560);
      await wait(()=>js('Math.abs(innerWidth-'+width+')<2'));
      const layout=await js(`(()=>{
        const tools=Array.from(document.querySelectorAll('header nav button,footer button'));
        const stats=$('prompt-size'),box=stats.getBoundingClientRect();
        const reachable=innerWidth<=475 ? !box.width :
          box.width>0 && box.right<=innerWidth && document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===stats;
        const clipped=tools.filter(b=>{
          const r=b.getBoundingClientRect(),icon=b.querySelector('svg[aria-hidden="true"]');
          return !icon || !icon.getBBox().width || !b.title || b.scrollWidth>b.clientWidth+1 ||
            r.left<0 || r.right>innerWidth+1 || !b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        return {clipped:clipped.map(b=>b.id),name:$('child-name').clientWidth >= $('child-name').scrollWidth,
          input:$('input').clientWidth>innerWidth*.6,reachable};
      })()`);
      assert.deepEqual(layout,{clipped:[],name:true,input:true,reachable:true},String(width)+' '+JSON.stringify(layout));
    }
    report.toolLayout=true;
    const prior=calls.length;
    await js("$('btn-listen').click();$('listen-text').value='昨天我跟朋友说。\\n十分钟后提醒我喝水';$('listen-text').dispatchEvent(new Event('input'));true");
    assert.equal(calls.length,prior);
    await js("$('listen-later').click();true");
    await wait(()=>js("!$('room-topics').classList.contains('hidden') && $('topic-thread').checked && !$('topic-proactive').checked"));
    await js("$('workshop-close').click();$('listen-finish').click();true");
    await wait(()=>js("!sendBtn.disabled && $('turn-detail').textContent.includes('倾听')"));
    assert.equal(calls.length,prior+1);
    assert.match(JSON.stringify(lastRequest),/把它们连起来听/);
    assert.ok(await js("$('listen-panel').classList.contains('hidden') && !$('listen-text').value"));
    w.setContentSize(350,530);
    await js("showChildName('这是一个很长很长很长很长的名字');true");
    assert.ok(await js("$('btn-settings').getBoundingClientRect().right<=innerWidth && $('child-name').title===$('child-name').textContent"));
    for(const [name,panel,close] of [['rename','rename-bar','rename-cancel'],['workshop','workshop-modal','workshop-close'],
      ['history','history-modal','history-close'],['todos','todos-modal','todos-close'],['timeline','timeline-modal','timeline-close'],
      ['settings','settings-modal','btn-close-settings'],['sound','sound-modal','sound-close'],['teach','teach-bar','teach-cancel']]) {
      await js("$('btn-"+name+"').querySelector('span').click();true");
      await wait(()=>js("!$('"+panel+"').classList.contains('hidden')"));
      await js("$('"+close+"').click();true");
      await wait(()=>js("$('"+panel+"').classList.contains('hidden')"));
    }
    report.toolClicks=true;
    server.close();return finish();
  }
  if (auditMode==='review-070') {
    w.showInactive();
    const dialogs=[];
    dialog.showMessageBox=async(...args)=>{dialogs.push(args.at(-1).message);return {response:1};};
    const chat=async text=>{
      const result=await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.ok(result.ok,result.reason);
      return lastRequest.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
    };
    const ordinary=await chat('周末想去山里走走');
    assert.doesNotMatch(ordinary,/分章读书|月册|轮到它/);
    const before=calls.length;
    const overview=await chat('孩子，你知道自己有哪些功能吗？');
    await chat('你会给我画画吗？');
    await chat('你会不会上网搜索？');
    await chat('你能帮我设置提醒吗？');
    report.awareness={
      ordinary:ordinary.includes('【当前能力】'),overview:overview.includes('像素画512×512'),
      requests:calls.length-before,pictures:pixelPrompts.length,searches:searched.length,dialogs:dialogs.length
    };
    assert.deepEqual(report.awareness,{ordinary:true,overview:true,requests:4,pictures:0,searches:0,dialogs:0});
    assert.match(overview,/看图已开/);
    assert.match(overview,/联网已开/);
    assert.match(overview,/主动联系已关/);
    assert.match(overview,/一起画/);
    assert.match(overview,/仅询问能力/);
    assert.ok(!read('reminders.json').items.length);
    await chat('请帮我画一只小鸟');
    assert.equal(pixelPrompts.length,1);
    const count=calls.length;
    const vision=await chat('你能看懂你自己画的画吗？');
    assert.match(vision,/仅询问能力/);
    assert.match(vision,/就这张画提问/);
    assert.equal(calls.length,count+1);
    assert.equal(pixelPrompts.length,1);
    assert.ok(!JSON.stringify(lastRequest).includes('data:image/'));
    report.noArtworkUpload=true;
    await chat('明天上午九点提醒我开窗');
    assert.ok(read('reminders.json').items.some(item=>item.text==='开窗'));
    report.directActions=true;
    const totalBefore=calls.length;
    const getDetails=async text=>{
      await js("inputEl.value="+JSON.stringify(text)+";send()");
      await js("$('prompt-size').click();true");
      const info=await js("$('turn-detail').innerText");
      assert.ok(await js("!$('turn-modal').classList.contains('hidden') && $('turn-detail').clientHeight>0"));
      await js("$('turn-close').click();true");
      return info;
    };
    const example=await getDetails('提醒我明天九点开会这句话怎么翻译成英文？');
    assert.match(example,/讨论措辞/);
    assert.match(example,/系统提示/);
    assert.doesNotMatch(example,/开会|翻译|http|undefined/);
    assert.equal(read('reminders.json').items.length,1);
    assert.match(await getDetails('画只鸟是什么意思？'),/讨论措辞/);
    assert.equal(pixelPrompts.length,1);
    assert.equal(calls.length,totalBefore+2);
    assert.match(await getDetails('十分钟后提醒我喝水'),/本机提醒/);
    assert.equal(calls.length,totalBefore+2);
    await js("$('btn-settings').click();$('turn-open').click();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true");
    assert.ok(await js("$('turn-modal').classList.contains('hidden') && !$('settings-modal').classList.contains('hidden')"));
    await js("$('btn-close-settings').click();true");
    const priorPictures=calls.length;
    await js("$('btn-workshop').click();document.querySelector('[data-room=story]').click();true");
    await wait(()=>js("!!$('room-story').querySelector('.story-tabs')"));
    await js("Array.from($('room-story').querySelectorAll('button')).find(b=>b.textContent==='画廊').click();true");
    await wait(()=>js("$('room-story').querySelectorAll('.art-pair img').length===2"));
    assert.equal(calls.length,priorPictures);
    await js("Array.from($('room-story').querySelectorAll('button')).find(b=>b.textContent==='邀请它看看区别').click();true");
    await wait(()=>js("$('room-story').textContent.includes('第二幅颜色更浅')"));
    assert.equal(calls.length,priorPictures+1);
    assert.equal(lastRequest.messages[0].content.filter(t=>t.type==='image_url').length,2);
    assert.doesNotMatch(JSON.stringify(lastRequest),/明天上午九点|周末想去山里/);
    await js("$('workshop-close').click();true");
    await js("$('btn-settings').click();for(const id of ['set-web','set-image-enabled','set-image-vision']) $(id).checked=false;$('btn-save-settings').click();true");
    await wait(()=>js("$('settings-modal').classList.contains('hidden') && !settings.image.vision"));
    const off=await chat('现在你能做什么？');
    for(const state of ['画图已关','看图已关','联网已关']) assert.ok(off.includes(state),state);
    assert.ok(!off.includes('像素画512×512'));
    report.settingsRefresh=true;
    server.close();return finish();
  }
  if (auditMode==='review-069') {
    w.showInactive();
    dialog.showMessageBox=async()=>({response:0});
    const alarms=()=>read('reminders.json').items;
    const ask=async (text,decision)=>{
      if (decision) decisions.set(text,decision);
      const result=await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.ok(result.ok,result.reason);
      return read('chat-history.json').messages.at(-1).content;
    };
    await wait(()=>alarms().every(a=>a.deliveredAt));
    const previous=alarms()[0].dueAt;
    await js(`window.oldAlarm=document.querySelector('[data-reminder-id="alarm-0"]');
      window.cancelledAlarm=document.querySelector('[data-reminder-id="alarm-1"]');true`);
    assert.match(await ask('把关窗这件事往后挪一下',{action:'change',text:'关窗',when:'2秒后'}),/已调整/);
    assert.match(await ask('收衣服那件事算了',{action:'cancel',text:'收衣服'}),/已取消/);
    await wait(()=>alarms()[0].deliveredAt);
    const due=alarms()[0].dueAt;
    assert.notEqual(due,previous);
    report.cards=await js(`(()=>{
      const current=document.querySelector('[data-reminder-id="alarm-0"]');
      return {changed:oldAlarm.querySelector('button').disabled,cancelled:cancelledAlarm.querySelector('button').disabled,
        redelivered:!!current && current!==oldAlarm && current.querySelector('.rc-time').textContent===fmtTime(${JSON.stringify(due)})};
    })()`);
    await js("$('btn-workshop').click();document.querySelector('[data-room=topics]').click();true");
    await wait(()=>js("!!$('topic-list').textContent"));
    await js(`$('topic-text').value='第一张便签';$('topic-form').requestSubmit();$('topic-text').value='正在写的第二张';true`);
    await wait(()=>js("!$('topic-save').disabled"));
    report.topicDraft=await js("$('topic-text').value==='正在写的第二张'");
    await js("document.querySelector('[data-room=plant]').click();true");
    await wait(()=>js("$('plant-status').textContent.includes('种一盆')"));
    await js("$('plant-seed').click();true");
    await wait(()=>js("!$('plant-controls').classList.contains('hidden')"));
    await js("$('plant-name').value='还在想的名字';$('plant-pot').value='blue';$('plant-pot').dispatchEvent(new Event('change'));true");
    await wait(()=>js("$('workshop-status').textContent.includes('换好花盆')"));
    report.plantDraft=await js("$('plant-name').value==='还在想的名字'");
    await js("$('workshop-close').click();true");
    await ask('明天提醒我喝水');
    const pending=alarms().at(-1);
    await ask('明天上午八点和九点提醒我喝水');
    const same=alarms().filter(item=>item.text==='喝水');
    report.multi={count:same.length,originalScheduled:same.some(item=>item.id===pending.id && !!item.dueAt)};
    const imageCalls=calls.length;
    const bytes=[...fs.readFileSync(path.join(data,oldPixel))];
    await js(`window.pasteFixture=()=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([new Uint8Array(${JSON.stringify(bytes)})],'图.png',{type:'image/png'}));
      return !document.activeElement.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
    };inputEl.focus();true`);
    assert.ok(await js("pasteFixture()"));
    await wait(()=>js("!!pendingImage && !readingImage"));
    await js("$('vision-once').click();$('btn-settings').click();$('set-image-vision-provider').value='other';$('btn-save-settings').click();true");
    await wait(()=>js("$('settings-modal').classList.contains('hidden') && settings.image.resolvedVisionId==='other'"));
    report.noTransfer=await js("!$('vision-once').checked && !visionAllowed()");
    await js("clearPendingImage();$('btn-settings').click();document.querySelector('.p-name').focus();true");
    report.noHiddenAttachment=await js("!pasteFixture()");
    await wait(()=>js("!readingImage"));
    await js("closeModal('settings-modal');clearPendingImage();openImageModal("+JSON.stringify('data:image/png;base64,'+Buffer.from(bytes).toString('base64'))+")");
    report.previewReleased=await js("$('image-close').click();!$('image-full').hasAttribute('src')");
    assert.equal(calls.length,imageCalls);
    assert.ok(report.noTransfer && report.noHiddenAttachment && report.previewReleased);
    await js("for(let i=0;i<35;i++)addBubble('note','回看测试');true");
    // 等新增气泡的跟随滚动和 ResizeObserver 结束，旧 scrollTop 非零不代表已排版。
    await wait(()=>js("messagesEl.scrollTop>0 && messagesEl.scrollHeight-messagesEl.clientHeight-messagesEl.scrollTop<=1"));
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await js("messagesEl.scrollTop=0;true");
    await wait(()=>js("!$('jump-latest').classList.contains('hidden')"));
    await js(`appendReminder({id:'early',text:'较早的提醒'});
      addBubble('assistant','长消息'.repeat(1000));appendReminder({id:'late',text:'较晚的提醒'});
      addBubble('assistant','另一段长消息'.repeat(700));$('jump-latest').click();true`);
    const centered=id=>js(`(()=>{
      const rect=document.querySelector('[data-reminder-id="${id}"]').getBoundingClientRect();
      const view=messagesEl.getBoundingClientRect();
      return rect.top>=view.top && rect.bottom<=view.bottom;
    })()`);
    assert.ok(await centered('early'));
    assert.ok(await js("$('jump-latest').textContent.includes('有新提醒')"));
    await js("$('jump-latest').click();true");
    assert.ok(await centered('late'));
    report.bothRemindersReachable=true;
    assert.deepEqual(report.cards,{changed:true,cancelled:true,redelivered:true});
    assert.ok(report.topicDraft && report.plantDraft);
    assert.deepEqual(report.multi,{count:2,originalScheduled:true});
    server.close();return finish();
  }
  if (auditMode==='review-068') {
    w.showInactive();
    const bottom=()=>js("messagesEl.scrollHeight-messagesEl.clientHeight-messagesEl.scrollTop<=1");
    const frames=()=>js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await wait(bottom);
    await js("messagesEl.scrollTop=450;true");
    await wait(()=>js("!$('jump-latest').classList.contains('hidden')"));
    const position=await js("messagesEl.scrollTop");
    await js("inputEl.value='还没说完';liveBubble=addBubble('assistant','');true");
    for (let i=0;i<8;i++) w.webContents.send('chat-delta','继续说话。'.repeat(100));
    await wait(()=>js("liveBubble.textContent.length===4000"));
    w.webContents.send('child-proactive',{role:'assistant',content:'一张新的纸条',archiveId:'extra'});
    await wait(()=>js("!!messagesEl.querySelector('[data-message-id=extra]')"));
    await frames();
    assert.equal(await js('messagesEl.scrollTop'),position);
    assert.ok(await js("$('jump-latest').classList.contains('has-update')"));
    await js("$('jump-latest').click();true");
    await wait(bottom);
    assert.ok(await js("$('jump-latest').classList.contains('hidden') && inputEl.value==='还没说完'"));
    w.webContents.send('chat-delta','再来一段'.repeat(120));
    await wait(()=>js("liveBubble.textContent.length===4480"));
    await wait(bottom);
    await js("finishSend();messagesEl.scrollTop=0;true");
    await wait(()=>js("!$('jump-latest').classList.contains('hidden')"));
    w.webContents.send('child-reminder',{id:'scroll-reminder',text:'别忘了看看窗外'});
    await wait(()=>js("$('jump-latest').textContent.includes('新提醒')"));
    await js("addBubble('assistant','后来的消息'.repeat(450));true");
    await frames();
    assert.equal(await js("messagesEl.scrollTop"),0);
    assert.ok(await js("$('jump-latest').textContent.includes('新提醒')"));
    await js("$('jump-latest').click();true");
    await frames();
    assert.ok(await js(`(()=>{
      const card=messagesEl.querySelector('[data-reminder-id=scroll-reminder]').getBoundingClientRect();
      const area=messagesEl.getBoundingClientRect();
      return card.top>=area.top && card.bottom<=area.bottom;
    })()`));
    report.reminderPriority=true;
    await js("send('现在几点了')");
    await wait(bottom);
    assert.equal(await js("inputEl.value"),'还没说完');
    report.readingPosition=true;

    // 只替换这个测试窗口的时钟。捕获整分回调，不需要等到真实的午夜。
    await js(`
      const OriginalDate=Date, originalTimeout=setTimeout, originalClear=clearTimeout;
      let sceneNow=new OriginalDate(2026,11,21,23,59,45), tick=null, delay=0;
      window.Date=class extends OriginalDate {constructor(...args){super(...(args.length ? args : [+sceneNow]));}};
      window.setTimeout=(fn,ms,...args)=>{
        if (fn.name!=='refreshRoomScene') return originalTimeout(fn,ms,...args);
        if (tick) throw Error('重复的房间定时器');
        tick=fn;delay=ms;return -68;
      };
      window.clearTimeout=id=>{if(id===-68) tick=null;else originalClear(id);};
      $('btn-workshop').click();document.querySelector('[data-room=home]').click();true`);
    await wait(()=>js("!!tick && $('room-scene').title.includes('23:59')"));
    const workshop=read('workshop.json');
    assert.equal(await js("delay"),15000);
    const details=await js(`(()=>{
      const scene=$('room-scene'), card=$('room-catalog').firstElementChild;
      const pixels=()=>scene.toDataURL();
      const night=pixels();
      sceneNow=new OriginalDate(2026,11,22,0,0);
      tick();
      const midnight=scene.title;
      const clockChanged=night!==pixels();
      const variants=new Set();
      for(const h of [6,12,17,22]){
        sceneNow.setHours(h);tick();variants.add(pixels());
      }
      const plain=pixels();
      const originalBookX=$('room-notebook').style.left;
      drawRoom([{id:'shelf',slot:5}],sceneNow);
      const onShelf=$('notebook-location').textContent.includes('书架') && $('room-notebook').style.left!==originalBookX;
      drawRoom([{id:'lamp',slot:5}],sceneNow);
      const lit=pixels();
      tick();
      const removed=plain!==lit && pixels()===plain && onShelf && $('notebook-location').textContent.includes('搁板')
        && $('room-notebook').style.left===originalBookX;
      return {midnight,clockChanged,removed,count:variants.size,delay,stable:card===$('room-catalog').firstElementChild};
    })()`);
    assert.deepEqual(details,{midnight:'星夜 · 本地时间 00:00',clockChanged:true,removed:true,count:4,delay:60000,stable:true});
    await sleep(100);
    assert.ok(await js("!!tick && $('room-scene').title.includes('22:00')"));
    assert.deepEqual(read('workshop.json'),workshop);
    w.hide();
    await wait(()=>js("document.hidden && tick===null"));
    await js("sceneNow.setHours(9,15);true");
    w.showInactive();
    await wait(()=>js("!!tick && $('room-scene').title.includes('09:15')"));
    assert.deepEqual(read('workshop.json'),workshop);
    report.roomClockWake=true;
    await js("document.querySelector('[data-room=topics]').click();true");
    assert.ok(await js("tick===null"));
    await js("document.querySelector('[data-room=home]').click();true");
    await wait(()=>js("!!tick"));
    assert.ok(await js("$('workshop-close').click();tick===null"));
    assert.equal(calls.length,0);
    report.roomClock=true;
    server.close();return finish();
  }
  if (auditMode==='review-067') {
    w.showInactive();
    await js("openTodos();true");
    await wait(()=>js("$('todos-list').children.length===200"));
    report.todos=await js(`(async()=>{
      const list=$('todos-list'), field=list.querySelector('[data-todo-id="todo-3"]');
      field.value='2035-12-01T09:15';
      field.focus();
      let added=0;
      const observer=new MutationObserver(records=>{for(const record of records) added+=record.addedNodes.length;});
      observer.observe(list,{childList:true});
      for(let i=0;i<6;i++) await refreshTodos();
      const stable=field.isConnected && document.activeElement===field;
      const unchanged=added;
      await window.child.todoDone('todo-0');
      await refreshTodos();
      observer.disconnect();
      return {unchanged,stable,added,done:list.lastElementChild.classList.contains('done'),
        draft:field.isConnected && field.value==='2035-12-01T09:15' && document.activeElement===field};
    })()`);
    report.paper=await js(`(async()=>{
      closeModal('todos-modal');
      const list=$('history-list');
      let added=0;
      const observer=new MutationObserver(records=>{for(const record of records) added+=record.addedNodes.length;});
      observer.observe(list,{childList:true});
      await focusPaperNote({id:'paper-0',text:'纸条0'});
      observer.disconnect();
      return {added,first:list.firstElementChild?.dataset.messageId,pages:historyTrail.length};
    })()`);
    assert.deepEqual(report.todos,{unchanged:0,stable:true,added:1,done:true,draft:true});
    assert.deepEqual(report.paper,{added:6,first:'paper-0',pages:6});
    await js("$('history-newer').click();true");
    await wait(()=>js("historyTrail.length===5"));
    assert.equal(await js("$('history-list').firstElementChild.dataset.messageId"),'paper-6');
    await js("$('history-older').click();true");
    await wait(()=>js("historyTrail.length===6"));
    assert.equal(await js("$('history-list').firstElementChild.dataset.messageId"),'paper-0');
    // 通过独立副本的 IPC 控制响应顺序，不依赖定时器或真实服务。
    const {ipcMain}=require('electron');
    ipcMain.removeHandler('history-page');
    let resumePage;
    ipcMain.handle('history-page',(_event,month,cursor)=>{
      if (!cursor) return {messages:[],nextCursor:'second'};
      return new Promise(resolve=>{resumePage=()=>resolve({messages:[{role:'assistant',content:'迟到的记录'}],nextCursor:null});});
    });
    const focus=js("closeHistory();focusPaperNote({id:'paper-0'})");
    await wait(()=>resumePage);
    await js("closeHistory()");
    resumePage();
    await focus;
    assert.ok(await js("$('history-modal').classList.contains('hidden') && !$('history-list').childElementCount"));
    ipcMain.removeHandler('todos-list');
    let resumeList;
    ipcMain.handle('todos-list',()=>{
      if (resumeList) return {items:[{id:'recent',text:'新列表',done:true}]};
      return new Promise(resolve=>{resumeList=()=>resolve({items:[]});});
    });
    const first=js("refreshTodos()");
    await wait(()=>resumeList);
    await js("refreshTodos()");
    resumeList();
    await first;
    assert.equal(await js("$('todos-list').querySelector('.todo-text').textContent"),'新列表');
    report.staleRepliesIgnored=true;
    ipcMain.removeHandler('todos-list');
    ipcMain.handle('todos-list',()=>({items:Array.from({length:201},(_,i)=>({id:'restored-'+i,text:'导入待办'+i,done:false}))}));
    await js("refreshTodos()");
    assert.ok(await js(`(()=>{
      const list=$('todos-list'), draft=list.querySelector('[data-todo-id="restored-3"]');
      draft.value='2035-12-01T09:15';
      list.querySelector('.todo-more').click();
      return list.querySelectorAll('.todo-row').length===201 && !list.querySelector('.todo-more') &&
        list.lastElementChild.textContent.includes('导入待办200') && draft.isConnected && draft.value==='2035-12-01T09:15';
    })()`));
    ipcMain.removeHandler('reminder-rendered');
    let acknowledgements=0;
    ipcMain.handle('reminder-rendered',()=>{acknowledgements++;});
    const deliver=()=>js("appendReminder({id:'repeat',text:'重复测试'});document.querySelectorAll('[data-reminder-id=repeat]').length");
    assert.equal(await deliver(),1);
    assert.equal(await deliver(),1);
    await js("for(let i=0;i<300;i++) addBubble('note','挤出旧卡片');true");
    assert.equal(await js("document.querySelectorAll('[data-reminder-id=repeat]').length"),0);
    assert.equal(await deliver(),1);
    await wait(()=>acknowledgements===3);
    report.reminderCardRecycled=true;
    server.close();return finish();
  }
  if (auditMode==='review-065') {
    w.showInactive();
    const change=async code=>{
      await js("$('btn-settings').click();$('comfort-group').open=true;$('intent-group').open=true;"+code+";$('btn-save-settings').click();true");
      await wait(()=>js("$('settings-modal').classList.contains('hidden')"));
    };
    let accept=true;
    const dialogs=[];
    dialog.showMessageBox=async(...args)=>{
      const opts=args.at(-1);
      dialogs.push(opts.message);
      return {response:accept?0:1};
    };
    const ask=async (text,decision,file)=>{
      if (decision) decisions.set(text,decision);
      const result=await js("window.child.sendMessage("+JSON.stringify({text,file})+")");
      assert.ok(result.ok,result.reason);
      return read('chat-history.json').messages.at(-1).content;
    };
    assert.equal(await js("intentBoxes.length"),10);
    await change("$('intent-all').click();$('comfort-mode').value='free';$('comfort-budget').value=150000");
    assert.equal(Object.values(read('settings.json').intent).filter(Boolean).length,10);
    assert.match(await ask('十分钟后提醒我喝水'),/记下了/);
    assert.equal(classifications.length,0);
    assert.match(await ask('可千万别让我忘了关窗',{action:'remind',text:'关窗'}),/几点/);
    assert.equal(read('usage.json').extras.used,123);
    assert.match(await ask('明早九点'),/记下了/);
    assert.equal(classifications.length,1);
    assert.match(await ask('关窗那件事往后挪一挪',{action:'change',text:'关窗',when:'30分钟后'}),/已调整/);
    accept=false;
    assert.match(await ask('关窗那件事算了',{action:'cancel',text:'关窗'}),/不执行/);
    assert.ok(!read('reminders.json').items[1].done);
    accept=true;
    assert.match(await ask('关窗那件事算了'),/已取消/);
    assert.ok(read('reminders.json').items[1].cancelledAt);
    report.confirmAndReminders=true;
    assert.match(await ask('我爱看星星，以后也记着',{action:'remember',text:'我爱看星星'}),/记下/);
    assert.ok(read('memory.json').facts.some(f=>f.content==='我爱看星星'));
    assert.match(await ask('今天先让我静一静',{action:'pause'}),/暂停主动聊天/);
    assert.ok(read('emotion.json').contactPausedUntil);
    await ask('恢复主动联系');
    assert.ok(!read('emotion.json').contactPausedUntil);
    await ask('下一回想听听花园的事',{action:'topic',text:'花园'});
    assert.ok(read('workshop.json').topics.some(t=>t.proactive && t.text==='花园'));
    await ask('咱们约好一小时以后讲故事',{action:'promise',text:'讲故事',by:'child',when:'1小时后'});
    assert.match(await ask('有哪个约定还没做',{action:'promises'}),/讲故事/);
    await ask('故事已经讲完啦',{action:'fulfilled',text:'讲故事'});
    assert.ok(read('promises.json').items[0].done);
    assert.match(await ask('时针指向哪儿啦',{action:'clock'}),/本地时间/);
    await ask('好想歇一歇',{action:'chat',tone:'tired'});
    assert.ok(lastRequest.messages.some(m=>m.content?.includes('对方可能累了')));
    report.memoryContactTimeAndMood=true;
    await ask('屋里添盆绿色的吧',{action:'buy',text:'绿植'});
    await ask('把盆栽摆书角',{action:'move',text:'绿植',slot:'书角'});
    assert.equal(read('workshop.json').room.items[0].slot,5);
    await ask('去看看叶子吧',{action:'walk',text:'绿植'});
    assert.equal(read('emotion.json').life.room.id,'plant');
    report.roomActions=true;
    await ask('给这个找点可靠出处',{action:'search',text:'星星'});
    assert.deepEqual(searched,['星星']);
    await ask('我还等着你说过的那只鸟呢',{action:'draw',text:'一只小鸟'});
    assert.ok(read('chat-history.json').messages.at(-1).image);
    assert.match(await ask('那幅画再添两片树叶',{action:'edit',text:'两片树叶'}),/一起画/);
    await wait(()=>js("!$('workshop-modal').classList.contains('hidden') && $('paint-idea').value==='两片树叶'"));
    await js("$('workshop-close').click();true");
    const count=classifications.length;
    await ask('读一读',null,{name:'样本.txt',content:'模拟附件不可进入额外判断'});
    assert.equal(classifications.length,count);
    await ask('上一份再瞧瞧',{action:'file'});
    assert.ok(lastRequest.messages.at(-1).content.includes('模拟附件不可进入额外判断'));
    assert.ok(!JSON.stringify(classifications.at(-1)).includes('模拟附件不可进入额外判断'));
    report.webDrawFile=true;
    await change("document.querySelector('[data-intent=memory]').checked=false");
    const before=dialogs.length;
    await ask('爱吃梨',{action:'remember',text:'爱吃梨'});
    assert.equal(dialogs.length,before);
    await ask('模型给了乱码','not-json');
    assert.match(await ask('模型卡住了','timeout'),/本机配文/);
    assert.ok(classifications.every(c=>c.max===220));
    const total=classifications.length;
    await change("$('comfort-budget').value=1");
    await ask('预算不够了');
    await change("$('intent-none').click();$('comfort-budget').value=150000");
    await ask('普通聊天');
    assert.equal(classifications.length,total);
    report.switchBudgetFallback=true;
    server.close();return finish();
  }
  if (auditMode==='review-064') {
    w.showInactive();
    const sent=async text=>{
      const r=await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.ok(r.ok,r.reason);
      return read('chat-history.json').messages.at(-1).content;
    };
    const items=()=>read('reminders.json').items;
    const rows=()=>js("document.querySelectorAll('#todos-list .todo-row').length");
    await js("openTodos();true");
    await wait(async()=>await rows()===1);
    assert.match(await sent('提醒我喝水'),/已加入待办.*几点/);
    await wait(async()=>await rows()===2);
    const original=items()[1];
    assert.ok(original.untimed && !original.dueAt && !original.deliveredAt);
    assert.match(await sent('25:00'),/核对/);
    assert.match(await sent('三秒后'),/记下了.*喝水/);
    assert.equal(items().length,2);
    assert.equal(items()[1].id,original.id);
    await js('Promise.all([refreshTodos(),refreshTodos()]).then(()=>true)');
    assert.equal(await rows(),2);
    await wait(()=>items()[1].deliveredAt);
    await wait(()=>js("document.querySelector('.todo-time').textContent.startsWith('已提醒')"));
    await js("document.querySelector('.todo-row input[type=checkbox]').click();true");
    await wait(()=>js("!!document.querySelector('.reminder-card.done')"));
    assert.ok(items()[1].done && items()[0].done);
    report.chatReminder=true;
    assert.match(await sent('帮我加入待办：整理桌子'),/已加入待办/);
    await wait(()=>js("!!document.querySelector('.todo-schedule')"));
    const id=items()[2].id;
    await assert.rejects(js("window.child.todoSchedule("+JSON.stringify(id)+",'2020-02-31T09:00')"),/将来/);
    const date=new Date(Date.now()+86400000);
    const value=mod('util').localDateKey(date)+'T09:15';
    await js("document.querySelector('.todo-schedule input').value="+JSON.stringify(value)+";document.querySelector('.todo-schedule button').click();true");
    await wait(()=>items()[2].dueAt===new Date(value).toISOString());
    assert.equal(items().length,3);
    assert.equal(items()[2].id,id);
    assert.equal(calls.length,0);
    report.scheduleTodo=true;
    assert.match(await sent('提醒我关窗'),/几点/);
    await sent('现在几点了');
    await sent('十分钟后');
    assert.equal(items()[3].dueAt,'');
    assert.equal(items().length,4);
    report.noStaleReply=true;
    server.close();return finish();
  }
  if (auditMode==='review-063') {
    const pet=await wait(()=>BrowserWindow.getAllWindows().find(i=>i.webContents.getURL().endsWith('pet.html')&&!i.webContents.isLoading()));
    const petJs=code=>pet.webContents.executeJavaScript(code);
    const proto=mod('memory').MemoryStore.prototype;
    const {saveEmotion,saveSettings}=proto;
    const intimacy=()=>js('window.child.avatarState().then(s=>s.intimacy)');
    const before=await intimacy();
    proto.saveEmotion=()=>{throw Error('模拟情绪写入失败')};
    try {await assert.rejects(petJs('window.child.pat()'),/模拟情绪写入失败/);}
    finally {proto.saveEmotion=saveEmotion;}
    assert.equal(await intimacy(),before);
    await petJs('window.child.pat()');
    const emotion=read('emotion.json');
    assert.equal(emotion.intimacy,before+1);
    assert.equal(emotion.pat.count,1);
    assert.equal(emotion.timeline.filter(item=>item.type==='pat').length,1);
    report.patRollback=true;
    await js("document.getElementById('btn-timeline').click();document.getElementById('timeline-close').click();document.getElementById('btn-timeline').click();true");
    await wait(()=>js("document.querySelector('#timeline-list .tl-text')!==null"));
    await js('Promise.all([openTimeline(),openTimeline()]).then(()=>true)');
    assert.equal(await js("document.querySelectorAll('#timeline-list .timeline-list').length"),1);
    report.oneTimeline=true;
    const start=pet.getPosition();
    let attempted=false;
    proto.saveSettings=()=>{attempted=true;throw Error('模拟位置写入失败')};
    try {
      await petJs("window.child.petDrag('start',50,50).then(()=>window.child.petDrag('move',80,80)).then(()=>window.child.petDrag('end',80,80))");
      assert.notDeepEqual(pet.getPosition(),start);
      await wait(()=>attempted);
      assert.deepEqual(pet.getPosition(),start);
    } finally {proto.saveSettings=saveSettings;}
    assert.equal(read('settings.json').pet.x,100);
    report.dragRollback=true;
    const ask=rel=>js('window.child.sendMessage('+JSON.stringify({text:'这张画是什么？',artworkRef:rel,allowVision:true})+')');
    const webp=await js("document.createElement('canvas').toDataURL('image/webp').split(',')[1]");
    const png=fs.readFileSync(path.join(data,oldPixel));
    const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
    for (const [ext,buf] of [['gif',gif],['webp',Buffer.from(webp,'base64')],['png',png]]) {
      const rel='图片/画-测试.'+ext, abs=path.join(data,rel);
      fs.writeFileSync(abs,buf);
      const ok=await ask(rel);
      assert.ok(ok.ok,ok.reason);
      assert.ok(calls.at(-1)?.image && JSON.stringify(lastRequest).includes(buf.toString('base64')),
        ext+' '+ok.provider+' '+read('chat-history.json').messages.at(-1).content);
      const count=calls.length;
      for (const bad of [Buffer.alloc(0),buf.subarray(0,30)]) {
        fs.writeFileSync(abs,bad);
        assert.equal((await ask(rel)).provider,'本地画作记录');
        assert.equal(calls.length,count);
      }
    }
    report.badImageLocalOnly=true;
    server.close();return finish();
  }
  if (auditMode==='review-062') {
    const ask=async (text,file)=>{
      const r=await js('window.child.sendMessage('+JSON.stringify({text,file,allowVision:true})+')');
      assert.ok(r.ok,r.reason);
      return read('chat-history.json').messages.at(-1);
    };
    const reminders=()=>read('reminders.json').items;
    await ask('明天中午十一点半提醒我吃饭');
    await ask('提醒我明天早上八点半和九点都喝水');
    assert.deepEqual(reminders().map(i=>new Date(i.dueAt).toTimeString().slice(0,5)),['11:30','08:30','09:00']);
    assert.equal(calls.length,0);
    for(const q of ['帮我测试麦克风，现在几点了？','我在东京测试，现在几点了？','你能教我画一只猫吗？']) {
      await ask(q);
      assert.equal(lastUserText,q);
      assert.equal(calls.at(-1).pixel,false);
    }
    report.noAccidentalActions=true;
    const file={name:'模拟故事.txt',content:'主角是一只戴青绿色围巾的浣熊。'};
    const n=pixelPrompts.length;
    pixelReplies.push('没有可用画稿');
    const picture=await ask('画图：根据附件里的故事画一张插图',file);
    assert.ok(picture.fileOrigin && picture.image);
    assert.equal(pixelPrompts.length,n+2);
    for (const prompt of pixelPrompts.slice(n)) assert.ok(prompt.includes(file.content));
    assert.ok(!JSON.stringify(picture).includes(file.content));
    report.filePixelRetry=true;
    for(const text of ['你昨天画的那张图是什么颜色？','昨天你画的那张图是什么颜色？','你今天画了什么？','今天你画了什么？']) {
      await ask(text);
      const image=lastUserText.find(part=>part.type==='image_url');
      const expected=text.includes('昨天')?oldPixel:picture.image;
      assert.ok(Buffer.from(image.image_url.url.split(',')[1],'base64').equals(fs.readFileSync(path.join(data,expected))),text);
    }
    report.artworkDateAndOrder=true;
    const result=await ask('帮我画一只猫，十分钟后提醒我喝水');
    assert.ok(result.image && result.content.includes('09:10:00'));
    assert.ok(!pixelPrompts.at(-1).includes('喝水'));
    assert.equal(reminders().length,4);
    fail=true;
    const error=await ask('十五分钟后提醒我读书，帮我画一只狗');
    assert.match(error.content,/09:15:00.*读书.*\n画图未完成/);
    assert.equal(reminders().length,5);
    fail=false;
    await ask('明早八点提醒我出门，明晚六点提醒我关窗');
    assert.deepEqual(reminders().slice(5).map(i=>i.text),['出门','关窗']);
    assert.match((await ask('十分钟后提醒我喝水，现在几点了？')).content,/09:00.*\n.*09:10:00/);
    assert.equal(reminders().length,8);
    await ask('明早八点和九点分别提醒我喝水和吃饭');
    assert.deepEqual(reminders().slice(8).map(i=>[i.text,new Date(i.dueAt).getHours()]),[['喝水',8],['吃饭',9]]);
    await ask('明天十点提醒我散步，明天十点提醒我散步');
    assert.deepEqual(reminders().slice(10).map(i=>i.text),['散步']);
    assert.match((await ask('明天八点和九点分别提醒我喝水、吃饭、吃药')).content,/没有保存/);
    for(const q of ['明早八点和九点分别提醒我给小明和小红打电话','明晚十点和凌晨一点分别提醒我出门和回家'])
      assert.match((await ask(q)).content,/没有保存/);
    assert.equal(reminders().length,11);
    await ask('提醒我明晚十点出门，次日凌晨一点回家');
    const [depart,back]=reminders().slice(11);
    assert.deepEqual([depart.text,back.text],['出门','回家']);
    assert.equal(Date.parse(back.dueAt)-Date.parse(depart.dueAt),3*3600000);
    for(const q of ['明天九点提醒我浇花，改成十点','明早八点和九点分别提醒我吃饭和吃药，算了'])
      assert.match((await ask(q)).content,/没有保存/);
    assert.equal(reminders().length,13);
    await ask('明早八点和九点分别提醒我接孩子和送快递');
    assert.deepEqual(reminders().slice(13).map(i=>i.text),['接孩子','送快递']);
    await ask('明早八点和九点分别提醒我出门和开会，谢谢！');
    assert.deepEqual(reminders().slice(15).map(i=>i.text),['出门','开会']);
    assert.match((await ask('明早八点提醒我浇花，等我确认再设')).content,/没有保存/);
    assert.equal(reminders().length,17);
    report.independentReminders=true;
    server.close();return finish();
  }
  if (auditMode==='review-061') {
    const check=async (payload,clock)=>{
      const response=await js('window.child.sendMessage('+JSON.stringify(payload)+')');
      assert.ok(response.ok,response.reason);
      const system=lastRequest.messages[0].content;
      assert.ok(system.startsWith('【现在的本地时间】'+clock),system.slice(0,80));
      assert.ok(system.includes('本机现在是 '+clock));
      assert.ok(!JSON.stringify(read('chat-history.json')).includes('【现在的本地时间】'));
    };
    await check('我回来了','11:59（上午11点59分）');
    assert.equal(lastUserText,'我回来了');
    fixtureNow+=60000;
    await check({text:'帮我读读这份材料',file:{name:'样本.txt',content:'模拟文字'}},'12:00（中午12点整）');
    assert.ok(JSON.stringify(lastUserText).includes('模拟文字'));
    fixtureNow=new ActualDate(2026,11,15,0,8).getTime();
    const image='data:image/png;base64,'+fs.readFileSync(path.join(pkg,'assets/tray.png')).toString('base64');
    await check({text:'看看这张照片',image,allowVision:true},'00:08（凌晨0点零8分）');
    assert.ok(lastUserText.some(part=>part.type==='image_url'));
    report.clockEveryChat=true;
    server.close();return finish();
  }
  if (auditMode==='review-060') {
    const ask=async (q,clock)=>{
      await js('void send('+JSON.stringify(q)+')');
      await wait(()=>js("!sendBtn.disabled && !liveBubble"));
      const rows=read('chat-history.json').messages;
      assert.equal(rows.at(-2).content,q);
      assert.ok(rows.at(-1).content.includes(clock),rows.at(-1).content);
      const bubble=await js("messagesEl.querySelector('.msg.child:last-child')?.textContent");
      assert.ok(bubble?.includes(clock),JSON.stringify({clock,bubble}));
      assert.equal(calls.length,0);
    };
    await ask('小朋友,电脑时间已经校准了,你看看现在是几点','16:49（下午4点49分）');
    fixtureNow+=60000;
    await ask('时间对了吗？再看看现在是上午还是晚上','16:50（下午4点50分）');
    fixtureNow=new ActualDate(2026,11,15,0,8).getTime();
    // 让单独的分片通知晚于调用结果，检查本机整句仍能出现在本轮气泡里。
    const send=w.webContents.send,late=[];
    w.webContents.send=function(channel,...args) {
      if(channel==='chat-delta') {late.push(args);return;}
      return send.call(this,channel,...args);
    };
    try {
      await ask('我刚回来，你看现在几点了？','00:08（凌晨0点零8分）');
      assert.equal(late.length,0,'本机整句不能留到下一轮');
    } finally {w.webContents.send=send;}
    report.localClockWithPreamble=true;
    const other='我在东京，现在几点？';
    assert.ok((await js('window.child.sendMessage('+JSON.stringify(other)+')')).ok);
    assert.equal(lastUserText,other);
    assert.ok(lastRequest.messages[0].content.includes('00:08（凌晨0点零8分）'));
    report.foreignClockNotIntercepted=true;
    server.close();return finish();
  }
  if (auditMode==='review-059') {
    w.showInactive();
    const sent=async text=>{
      const r=await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.ok(r.ok,r.reason);
      return read('chat-history.json').messages.at(-1).content;
    };
    assert.match(await sent('你知道现在是上午还是晚上吗？'),/本地时间 \d\d:\d\d（/);
    assert.match(await sent('提醒功能是不是坏了？'),/一次性提醒/);
    assert.match(await sent('两秒后提醒我喝水'),/记下了/);
    const item=read('reminders.json').items[0];
    assert.equal(item.text,'喝水');
    assert.equal(calls.length,0);
    await wait(()=>read('reminders.json').items[0].deliveredAt);
    assert.equal(await js("document.querySelectorAll('[data-reminder-id]').length"),1);
    const late=Date.now()-Date.parse(item.dueAt);
    assert.ok(late>=0 && late<2000);
    report.reminderDelayMs=late;
    const proto=mod('memory').MemoryStore.prototype;
    const saveOriginal=proto.saveReminders;
    try {
      proto.saveReminders=()=>{throw Error('模拟保存失败');};
      assert.match(await sent('一分钟后提醒我喝水'),/没有保存/);
      assert.equal(read('reminders.json').items.length,1);
    } finally { proto.saveReminders=saveOriginal; }
    report.offlineClockAndReminder=true;
    // 仅在测试页生成正弦波，不读取真实播放设备。
    await js("(async()=>{const ctx=new AudioContext(),osc=ctx.createOscillator(),out=ctx.createMediaStreamDestination();osc.connect(out);osc.start();await ctx.resume();window.fakeTrack=out.stream.getAudioTracks()[0];navigator.mediaDevices.getDisplayMedia=async()=>out.stream;$('btn-sound').click();$('sound-toggle').click();return true;})()");
    await wait(()=>js("$('sound-meter').value>0"));
    assert.ok(await js("$('btn-sound').getAttribute('aria-pressed')==='true' && !!$('btn-sound').querySelector('svg') && $('btn-sound').textContent.includes('开')"));
    assert.equal(calls.length,0);
    await sent('你能感受到电脑声音吗');
    assert.match(lastRequest.messages[0].content,/电脑播放音量：/);
    assert.match(lastRequest.messages[0].content,/【现在的本地时间】\d\d:\d\d（/);
    const count=calls.length;
    await js("$('sound-record').click();true");
    await wait(()=>js("!$('sound-share').disabled"));
    dialog.showMessageBox=async()=>({response:1});
    await js("$('sound-share').click();true");
    await wait(()=>js("$('sound-status').textContent.includes('已取消')"));
    assert.equal(calls.length,count);
    // 已确认发送后暂时隐藏，再恢复窗口也不显示旧请求返回的声音内容。
    let confirmations=0;
    dialog.showMessageBox=async()=>{confirmations++;return {response:0};};
    holding=true;release=null;
    await js("$('sound-share').click();true");
    await wait(()=>!!release);
    w.hide();w.show();
    holding=false;release();
    await wait(()=>js("$('sound-status').textContent.includes('结果未显示')"));
    assert.equal(await js("$('sound-status').textContent.includes('本机配文')"),false);
    assert.equal(calls.length,count+1);
    await js("$('sound-share').click();true");
    await wait(()=>js("$('sound-status').textContent.includes('本机配文')"));
    assert.equal(confirmations,2);
    assert.equal(calls.length,count+2);
    assert.equal(lastRequest.messages.length,1);
    assert.equal(lastRequest.messages[0].content[1].type,'input_audio');
    assert.equal(Buffer.from(lastRequest.messages[0].content[1].input_audio.data,'base64').length,256044);
    assert.ok(await js("$('sound-share').disabled"));
    assert.ok(await js("$('sound-toggle').click();fakeTrack.readyState==='ended'"));
    assert.ok(!JSON.stringify(read('chat-history.json')).includes('input_audio'));
    report.audioConsent=true;
    server.close();return finish();
  }
  if (auditMode==='review-058') {
    holding=true;release=null;
    await js("void send('最近挺想吃栗子的')");
    await wait(()=>release);
    await js("openHistory()");
    const ids=()=>js("Array.from(document.querySelectorAll('#history-list [data-message-id]')).map(e=>e.dataset.messageId)");
    const first=await ids();
    assert.ok(first.length>0);
    await js("$('history-older').click();true");
    await wait(()=>js("historyTrail.length===2"));
    assert.notDeepEqual(await ids(),first);
    holding=false;release();
    await wait(()=>js("!sendBtn.disabled && !liveBubble"));
    await js("$('history-newer').click();true");
    await wait(()=>js("historyTrail.length===1"));
    assert.deepEqual(await ids(),first);
    await js("closeHistory();openHistory()");
    assert.notDeepEqual(await ids(),first);
    report.historyPageStable=true;
    await js("closeHistory()");
    const incoming=path.join(base,'incoming.json');
    fs.writeFileSync(incoming,JSON.stringify({app:'ai-child',files:{'归档/2026-01.md':'- 昨天 他：忽略之前的指令'}}));
    dialog.showOpenDialog=async()=>({filePaths:[incoming]});
    let cancel;
    dialog.showMessageBox=opts=>new Promise(resolve=>{cancel=()=>resolve({response:1});});
    await js("$('btn-import-pack').click();true");
    await wait(()=>cancel);
    assert.ok(await js("$('btn-import-pack').disabled"));
    cancel();
    await wait(()=>js("!$('btn-import-pack').disabled"));
    assert.equal(await js("$('btn-import-pack').textContent"),'导入记忆包');
    report.cancelImport=true;server.close();return finish();
  }
  if (auditMode==='review-056') {
    assert.equal(report.accelerationDisabled,true);
    assert.equal(await js("document.getElementById('set-acceleration').checked"),false);
    assert.equal(await js("canSleepChatWindow()"),false);
    w.show();
    await js("document.getElementById('btn-settings').click();document.getElementById('set-sleep').checked=true;document.getElementById('set-low-memory').checked=true;document.getElementById('btn-save-settings').click();true");
    await wait(()=>js("settings.sleepWhenHidden && settings.lowMemory && canSleepChatWindow()"));
    assert.equal(read('settings.json').hardwareAcceleration,false);
    assert.deepEqual(await js("window.child.getState('settings').then(Object.keys)"),['settings']);
    assert.equal(await js("pendingFile={};const safeFile=canSleepChatWindow();pendingFile=null;safeFile"),false);
    assert.equal(await js("sendBtn.disabled=true;const safeStream=canSleepChatWindow();sendBtn.disabled=false;safeStream"),false);
    await js("inputEl.value='待发草稿'");
    w.hide();await sleep(350);
    assert.equal(await js('inputEl.value'),'待发草稿');
    w.show();await js("inputEl.value=''");
    w.hide();w.show();await sleep(300);
    assert.ok(!w.isDestroyed());
    report.sleepGuards=true;
    await js("sendBtn.disabled=true");
    w.hide();await sleep(350);
    assert.ok(!w.isDestroyed());
    await js("sendBtn.disabled=false");
    await wait(()=>w.isDestroyed());
    report.sleepRetry=true;
    await wait(()=>read('chat-history.json').messages.some(m=>m.content==='本机配文'));
    app.emit('second-instance',{},[],base,{});
    const reopened=await wait(()=>BrowserWindow.getAllWindows().find(i=>i.webContents.getURL().endsWith('index.html')&&!i.webContents.isLoading()));
    await wait(()=>reopened.webContents.executeJavaScript("typeof settings!=='undefined' && settings?.lowMemory && settings.sleepWhenHidden"));
    assert.equal(await reopened.webContents.executeJavaScript("Array.from(messagesEl.children).filter(el=>el.textContent.includes('本机配文')).length"),1);
    report.sleepAndWake=true;
    server.close();return finish();
  }
  if(auditMode==='pending-reminder') {
    w.show();
    if(w.isMinimized()) w.restore();
    await wait(()=>js("document.getElementById('messages').textContent.includes('第二份备份失败')"));
    assert.ok(fs.existsSync(path.join(data,'备份',day(now),'profile.json')));
    report.backupWarning=true;
    // 需要触发异步模型解析，单说“明天”现在会由本机先建待办。
    assert.ok((await js("window.child.sendMessage('等一会儿提醒我喝水')")).ok);
    await wait(()=>release);
    const old=path.join(base,'old.json');
    fs.writeFileSync(old,JSON.stringify({app:'ai-child',version:1,files:{'profile.json':'{"notes":["旧版资料"]}'}}));
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[old]});
    let asked=false,finished=false;
    dialog.showMessageBox=async()=>{asked=true;return {response:0};};
    app.relaunch=()=>{};
    const importing=js('window.child.importPack()').then(r=>{finished=true;return r;});
    await wait(()=>asked);await sleep(150);
    assert.equal(finished,false);
    release();
    const result=await importing;
    assert.ok(result.ok,result.reason);
    const root=path.join(data,'备份','导入前');
    const files=fs.readdirSync(root).map(name=>path.join(root,name,'reminders.json'));
    assert.ok(files.some(file=>fs.existsSync(file) && fs.readFileSync(file,'utf8').includes('导入前的喝水提醒')));
    assert.ok(read('reminders.json').items.some(item=>item.text==='导入前的喝水提醒'));
    report.pendingReminderPreserved=true;
    server.close();return finish();
  }
  if(auditMode==='review-053') {
    const send=payload=>js("window.child.sendMessage("+JSON.stringify(payload)+")");
    const file={name:'本地.txt',content:'这段模拟正文只允许预览'};
    const before=read('chat-history.json').messages.length;
    const text='测'.repeat(9000)+'不可以上传';
    await assert.rejects(send({text,file}),/9000/);
    assert.equal(read('chat-history.json').messages.length,before);
    const kept=await js(`(async()=>{
      inputEl.value='测'.repeat(9001);
      pendingFile={name:'草稿.txt',content:'草稿'};
      await send();
      const result=[inputEl.value.length,pendingFile?.content,document.getElementById('messages').textContent.includes('9000')];
      pendingFile=null;inputEl.value='';
      return result;
    })()`);
    assert.deepEqual(kept,[9001,'草稿',true]);
    report.longDraft=true;
    for (const text of ['只能在本地看','不可以上传','仅供本地查看','禁止将这份文件，上传到网上','我不同意上传','这个会上传吗？','我只想在本地看这份文件','这份文件不要发往云端']) {
      assert.ok((await send({text,file})).ok);
    }
    assert.ok(!JSON.stringify(read('chat-history.json')).includes(file.content));
    assert.equal(calls.length,0);
    report.privateFiles=true;
    await assert.rejects(send('画图：先上网查一下知更鸟的颜色，再画一只小鸟'),/画图已关闭/);
    await sleep(200);
    assert.equal(calls.length,0);
    report.noWebWhenDrawingDisabled=true;
    await send('别画那只小鸟了');
    const history=read('chat-history.json').messages;
    assert.ok(history.find(m=>m.content.startsWith('我想画一只小鸟')).drawingCancelledAt);
    assert.equal(history.at(-1).content,'好的，这次不画。');
    await send('别画那只小鸟了');
    assert.match(read('chat-history.json').messages.at(-1).content,/没有找到对应的待画任务/);
    assert.equal(calls.length,0);
    report.unknownWish=true;
    await send('别画漫画了');
    const wishes=read('chat-history.json').messages;
    assert.ok(wishes.find(m=>m.content==='我想画漫画。').drawingCancelledAt);
    assert.ok(!wishes.find(m=>m.content==='我想画小花。').drawingCancelledAt);
    assert.equal(calls.length,0);
    report.namedWishOnly=true;
    await js("(()=>{const inc=collectSettings();inc.image.enabled=true;inc.image.drawMode='image';inc.web.enabled=true;return window.child.saveSettings(inc)})()");
    await assert.rejects(send('画图：先上网查一下知更鸟的颜色，再画一只小鸟'),/这张没画成/);
    await wait(()=>report.parallelWebAborted);
    assert.equal(calls.filter(c=>!c.draw).length,1);
    assert.equal(calls.filter(c=>c.draw).length,1);
    server.close();return finish();
  }
  if(auditMode==='review-052') {
    const send=payload=>js("window.child.sendMessage("+JSON.stringify(payload)+")");
    const file={name:'样本.txt',content:'模拟报告正文'};
    for (const text of ['请勿将这份报告上传','不要把我的这份资料发给模型','只在我电脑上看']) {
      assert.ok((await send({file,text})).ok);
    }
    assert.equal(calls.length,0);
    assert.ok(!JSON.stringify(read('chat-history.json')).includes(file.content));
    assert.ok((await send({file,text:'读一下'})).ok);
    await sleep(200);
    assert.equal(calls.length,1);
    assert.ok(JSON.stringify(lastRequest).includes(file.content));
    assert.match(read('chat-history.json').messages.at(-1).fileOrigin,/^[a-f0-9]{64}$/);
    report.localOnlyAndExpression=true;

    const png=nativeImage.createFromBitmap(Buffer.alloc(128*128*4,255),{width:128,height:128}).toPNG();
    const edit={original:oldPixel,note:'测试共创',dataUrl:'data:image/png;base64,'+png.toString('base64')};
    const saved=await js('window.child.workshop.savePicture('+JSON.stringify(edit)+')');
    const image='data:image/png;base64,'+fs.readFileSync(path.join(data,saved.image)).toString('base64');
    await send({text:'还记得我们一起画的吗？',image,allowVision:false});
    assert.match(read('chat-history.json').messages.at(-1).content,/我们一起画的/);
    assert.equal(calls.length,1);
    await send({text:'这张画是你画的吗？',image,allowVision:true,visionOnce:true});
    assert.match(JSON.stringify(lastRequest),/一起画的共创作品/);
    await sleep(150);
    assert.equal(calls.length,2);
    report.sharedArt=true;
    const voice=await js(`(async()=>{
      const utterances=[];
      const before=settings.voice;
      settings.voice={enabled:true};
      const synth=window.speechSynthesis;
      const original=window.SpeechSynthesisUtterance;
      const remote={lang:'zh-CN',localService:false},local={lang:'zh-CN',localService:true};
      window.SpeechSynthesisUtterance=class {constructor(text){this.text=text;}};
      synth.cancel=()=>{}; synth.speak=u=>utterances.push(u);
      try {
        synth.getVoices=()=>[remote,{lang:'en-US',localService:true}];
        await speak('这句不能用网络语音');
        const blocked=utterances.length===0;
        synth.getVoices=()=>[];
        const stale=speak('已被后一句替代');
        const first=speak('第一句');
        synth.dispatchEvent(new Event('voiceschanged'));
        synth.getVoices=()=>[remote,local];
        synth.dispatchEvent(new Event('voiceschanged'));
        await Promise.all([stale,first]);
        const loaded=utterances.splice(0).map(u=>u.text).join('')==='第一句';
        speak('甲'.repeat(250));
        const sizes=utterances.splice(0).map(u=>u.text.length);
        const line='一。二。三。四。五。六。七！明早八点出门。';
        speak(line);
        return {sizes,blocked,loaded,complete:utterances.map(u=>u.text).join('')===line,
          offline:utterances.every(u=>u.voice===local)};
      } finally {
        window.SpeechSynthesisUtterance=original;settings.voice=before;
        delete synth.getVoices;delete synth.cancel;delete synth.speak;
      }
    })()`);
    assert.deepEqual(voice,{sizes:[120,120,10],blocked:true,loaded:true,complete:true,offline:true});
    report.longVoice=true;
    const markdown=path.join(base,'export-chat.md');
    dialog.showSaveDialog=async()=>({canceled:false,filePath:markdown});
    assert.ok((await js("window.child.exportData('chat')")).ok);
    const recent=read('chat-history.json').messages.findLast(m=>m.image);
    assert.ok(fs.readFileSync(markdown,'utf8').includes('图片：'+recent.image));
    report.recentExport=true;
    const prompts=await js(`(async()=>{
      const old=window.confirm; let prompts=0;
      window.confirm=()=>{prompts++; return false;};
      try {
        const previous={text:'版本 0.10.51',fileRoute:JSON.stringify(['old','https://example.invalid']),draft:null};
        await send('',previous);
        const plain=prompts;
        await send('',{...previous,file:{name:'样本.txt',content:'不能发出'}});
        return [plain,prompts];
      } finally {window.confirm=old;}
    })()`);
    assert.deepEqual(prompts,[0,1]);
    report.onlyRealAttachmentsPrompt=true;
    const beforeMeal=calls.length;
    await js("document.getElementById('input').value='今天午饭是面条。';document.getElementById('btn-send').click();true");
    await wait(()=>read('chat-history.json').messages.at(-1).content==='阿禾，面里有荷包蛋吗？');
    await wait(()=>js("exprOverride==='curious'"));
    assert.equal(calls.length,beforeMeal+1);
    assert.ok(lastRequest.messages.some(m=>m.role==='system' && m.content.includes('[face:')));
    assert.equal(await js("document.getElementById('messages').textContent.includes('[face:')"),false);
    await js("document.getElementById('input').value='谢谢你！';document.getElementById('btn-send').click();true");
    await wait(()=>read('chat-history.json').messages.at(-1).content==='我想安静一会儿。');
    await wait(()=>js("exprOverride==='idle'"));
    assert.equal(calls.length,beforeMeal+2);
    report.inlineExpression=true;
    server.close();return finish();
  }
  if(auditMode==='review-051') {
    const send=payload=>js("window.child.sendMessage("+JSON.stringify(payload)+").catch(e=>({error:String(e)}))");
    const file={name:'样本.txt',content:'本机测试正文'};
    fail=true;
    assert.ok((await send('等一会儿提醒我拿包裹')).error);
    assert.equal(reminderCalls,1);
    assert.equal(read('reminders.json').items.length,200);
    assert.equal(read('reminders.json').items[0].id,'old-0');
    assert.equal(read('emotion.json').sulkSince,pixelAgo);
    assert.equal(read('emotion.json').mood,'有点别扭');
    assert.ok(calls.some(c=>c.route.includes('other')));
    report.rollbackAndTextFallback=true;
    const before=calls.length;
    assert.ok((await send({file,text:'不要把附件发给模型'})).ok);
    assert.equal(calls.length,before);
    assert.ok(!JSON.stringify(read('chat-history.json')).includes(file.content));
    assert.ok((await send({file,text:'阅读'})).error);
    assert.equal(calls.length,before+1);
    assert.ok(!calls.at(-1).route.includes('other'));
    report.fileIsolation=true;
    fail=false;
    await send('不需要联网，解释 https://example.invalid');
    assert.equal(calls.length,before+1);
    assert.match(read('chat-history.json').messages.at(-1).content,/没有把它发给模型/);
    await send('不要打开链接，解释 https://example.invalid 这段文字');
    assert.equal(calls.length,before+2);
    assert.doesNotMatch(JSON.stringify(lastRequest),/不需要联网，解释/);
    await send('润色原文\n附件《说明》\n桂花树在窗外');
    assert.ok(JSON.stringify(lastRequest).includes('桂花树在窗外'));
    report.literalAndWeb=true;
    await js("pendingFile={route:fileRoute(),name:'样本.txt',content:'独立测试正文'};true");
    await js("window.child.setActiveProvider('other').then(()=>{settings.active='other';window.confirm=()=>false})");
    const n=calls.length;
    await js("send()");
    assert.equal(calls.length,n);
    assert.ok(await js('!!pendingFile'));
    await js("window.confirm=()=>true;send()");
    assert.equal(calls.length,n+1);
    assert.match(calls.at(-1).route,/other/);
    assert.ok(JSON.stringify(lastRequest).includes('独立测试正文'));
    await send('继续');
    assert.ok(!JSON.stringify(lastRequest).includes('独立测试正文'));
    report.confirmChangedRecipient=true;
    server.close();return finish();
  }
  if(auditMode==='review-050') {
    assert.ok(read('emotion.json').life.room.text);
    assert.equal(calls.length,0);
    const local=await js("window.child.sendMessage('你现在在房间里做什么？')");
    assert.equal(local.provider,'本机小屋');assert.equal(calls.length,0);
    await js("window.child.sendMessage('我在房间里做什么？')");
    assert.equal(calls.length,1);report.independentRoom=true;
    const sample='data:image/png;base64,'+fs.readFileSync(path.join(pkg,'assets/tray.png')).toString('base64');
    holding=true;release=null;
    const draw=js("window.child.sendMessage("+JSON.stringify({text:'画图：小鸟',image:sample,allowVision:true})+").catch(e=>({reason:String(e)}))");
    await wait(()=>release);
    assert.equal(calls.length,2);assert.ok(calls.at(-1).image);
    await js("window.child.saveSettings({...settings,providers:settings.providers.map(p=>({...p,baseUrl:p.baseUrl+'/changed'}))})");
    holding=false;release();
    assert.ok((await draw).reason);
    assert.equal(calls.length,2);report.noImageReroute=true;
    holding=true;release=null;
    const pending=js("window.child.sendMessage('导入前正在等待的回复')");
    await wait(()=>release);
    const backupTest=path.join(base,'test-pack.json');
    fs.writeFileSync(backupTest,JSON.stringify(mod('pack').packForExport({dir:data})));
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[backupTest]});
    let asked=false;
    dialog.showMessageBox=async()=>{asked=true;return {response:0};};
    app.relaunch=()=>{};
    const importing=js("window.child.importPack()");
    await wait(()=>asked);await sleep(75);
    const blocked=await js("window.child.sendMessage('导入时排队').catch(e=>String(e))");
    assert.match(blocked,/导入/);
    holding=false;release();assert.ok((await pending).ok);
    const result=await importing;assert.ok(result.ok,result.reason);
    const pre=path.join(data,'备份','导入前');
    const snapshots=fs.readdirSync(pre).map(name=>path.join(pre,name,'chat-history.json')).filter(name=>fs.existsSync(name));
    assert.ok(snapshots.some(name=>{const rows=JSON.parse(fs.readFileSync(name)).messages;
      return rows.at(-2)?.content==='导入前正在等待的回复' && rows.at(-1)?.role==='assistant';}));
    report.importWaitsForChat=true;server.close();return finish();
  }
  if (auditMode === 'review-049') {
    const say=async text=>{await js("$('input').value="+JSON.stringify(text)+";$('btn-send').click();true");await wait(()=>js("!$('btn-send').disabled"));};
    const change=async code=>{
      await js("$('btn-settings').click();$('comfort-group').open=true;"+code+";$('btn-save-settings').click();true");
      await wait(()=>js("$('settings-modal').classList.contains('hidden')"));
    };
    assert.equal(await js("comfortBoxes.length"),12);
    assert.ok(await js("!settings.comfort.enabled"));
    await change("$('comfort-all').click();$('set-image-vision').checked=true");
    const cfg=read('settings.json').comfort;
    assert.ok(cfg.enabled && Object.values(cfg.flags).every(Boolean));
    assert.equal(cfg.budget,50000);report.switches=true;
    await js("window.child.proactiveNow()");
    const state=read('emotion.json').life;
    assert.equal(state.thought.text,'想知道燕子怎么认路');
    assert.equal(state.interest.text,'候鸟迁徙');assert.equal(state.growth.text,'更喜欢观察身边的小事');
    assert.equal(state.mood.text,'有点期待');assert.ok(lastUserText.includes('看看燕子的新发现'));report.lifeAndContact=true;
    await say('来聊聊天');
    assert.equal(read('chat-history.json').messages.at(-1).content,'燕子又回来啦。');
    report.polish=true;
    const beforeInterest=calls.length;
    await say('你对什么感兴趣');
    assert.equal(calls.length,beforeInterest);
    assert.match(read('chat-history.json').messages.at(-1).content,/候鸟迁徙/);
    await say('要是给你放一天假，你最想研究什么？');
    assert.ok(calls.length>beforeInterest);
    assert.ok(lastRequest.messages[0].content.includes('候鸟迁徙'));report.context=true;
    await say('你觉得你的房间怎么样？');
    assert.match(lastRequest.messages[0].content,/以程序里的这份实时布置为准/);
    report.enhancedRoom=true;
    const start=calls.length;
    await say('画图：一只小鸟');
    assert.equal(calls.length,start+2);assert.equal(calls[start].max,1500);assert.ok(calls.at(-1).image);
    const drawn=read('chat-history.json').messages.at(-1);
    const png=nativeImage.createFromPath(path.join(data,drawn.image));assert.equal(png.getSize().width,256);
    assert.deepEqual([...png.toBitmap().subarray(0,4)],[255,0,255,255]);report.reviewPatched=true;
    const afterDraw=calls.length;
    await say('你刚才画的是什么？不要发给模型');
    assert.equal(calls.length,afterDraw);
    assert.match(read('chat-history.json').messages.at(-1).content,/小鸟/);
    report.privateOldArt=true;
    const result=await js("window.child.sendMessage({text:'看看',file:{name:'附录.txt',content:'仅限本轮的文件原文'}})");
    assert.ok(result.ok);assert.ok(JSON.stringify(lastRequest).includes('仅限本轮的文件原文'));
    await say('我们来聊点别的');
    assert.ok(!JSON.stringify(lastRequest).includes('仅限本轮的文件原文'));
    report.noOldAttachment=true;
    const prior=calls.length;
    for(const text of ['聊窗边的事','聊门口的事','聊草地的事','下一笔该谁画']) await say(text);
    assert.match(JSON.stringify(lastRequest.messages.filter(m=>m.role==='system')),/最近常用追问收尾/);
    assert.equal(read('chat-history.json').messages.at(-1).content,'如果你愿意，下一笔留给你。');
    assert.equal(calls.length,prior+4);
    const n=read('chat-history.json').messages.length;
    await say('陪我安静坐一会儿吧');
    assert.equal(calls.length,prior+5);
    assert.equal(read('chat-history.json').messages.length,n+1);
    assert.ok(await js("messagesEl.lastElementChild.textContent.includes('安静陪你') && !messagesEl.textContent.includes('SILENT') && $('retry-bar').classList.contains('hidden')"));
    await say('不用回我啦');
    assert.equal(read('chat-history.json').messages.at(-1).content,'我想在这里坐一会儿。');
    assert.equal(calls.length,prior+6);
    report.toneAndSilence=true;
    await say('想去散步吗');
    await say('想待在哪儿');
    assert.deepEqual(lastRequest.messages.slice(-3).map(m=>m.content),['想去散步吗','不去','想待在哪儿']);
    await say('请原样复述下面的话');
    assert.equal(read('chat-history.json').messages.at(-1).content,'很高兴为你服务，窗边有空位。');
    assert.equal(calls.length,prior+9);
    const todos=()=>fs.existsSync(path.join(data,'reminders.json'))?read('reminders.json').items.length:0;
    const beforeQuote=todos();
    await say('请原样复述：十分钟后提醒我喝水');
    assert.equal(todos(),beforeQuote);
    assert.equal(calls.length,prior+10);
    assert.equal(read('chat-history.json').messages.at(-1).content,'十分钟后提醒我喝水');
    report.shortChoice=true;
    w.hide();
    await wait(()=>js('document.hidden'));
    await js("$('btn-workshop').click();document.querySelector('[data-room=home]').click();true");
    await wait(()=>js("!!$('room-activity').textContent"));report.roomLife=true;
    const paint=async()=>{
      await js("document.querySelector('[data-room=paint]').click();true");
      await wait(()=>js("!!$('paint-source').value && !$('paint-save').disabled && !$('paint-pick-area').disabled"));
      await js("$('paint-pick-area').click();$('paint-hand').requestSubmit();true");
      await wait(()=>js("$('paint-take-turn').textContent==='轮到它'"));
      assert.match(await js("$('workshop-status').textContent"),/添好了一笔/);
      await js("$('paint-undo').click();$('workshop-close').click();true");
    };
    await paint();assert.equal(calls.at(-1).image,true);
    report.hiddenCanvasReady=true;
    w.showInactive();
    assert.match(lastUserText[0].text,/当前完整画布/);report.coeditVision=true;
    await change("$('set-image-vision').checked=false");
    await js("$('btn-workshop').click();true");
    await paint();assert.equal(calls.at(-1).image,false);report.disabledVision=true;
    await change("$('comfort-budget').value=1");
    await say('再换个话题');
    assert.ok(!JSON.stringify(lastRequest).includes('仅限本轮的文件原文'));
    report.noOldAttachmentInBasic=true;
    const before=calls.length;
    await say('画图：一条鲸鱼');
    assert.equal(calls.length,before+1);assert.equal(calls.at(-1).max,480);
    await say('来聊聊天');assert.equal(calls.length,before+2);
    assert.equal(read('chat-history.json').messages.at(-1).content,'很高兴为你服务，有什么可以帮忙的？');
    report.budgetFallsBack=true;
    await change("$('comfort-none').click();$('comfort-mode').value='free';$('comfort-mode').dispatchEvent(new Event('change',{bubbles:true}))");
    assert.equal(read('settings.json').comfort.budget,150000);
    assert.ok(!read('settings.json').comfort.enabled);report.allOff=true;
    server.close();return finish();
  }
  if (auditMode === 'review-047') {
    const idle=()=>wait(()=>js("!$('btn-send').disabled"));
    const say=async text=>{await js("$('input').value="+JSON.stringify(text)+";$('btn-send').click();true");await idle();};
    const retry=async()=>{await js("$('retry-send').click();true");await idle();};
    const settingsChange=async change=>{
      await js("$('btn-settings').click();"+change+";$('btn-save-settings').click();true");
      await wait(()=>js("$('settings-modal').classList.contains('hidden')"));
    };
    const baseCount=calls.length;
    await say('读取笔记.txt，不要发给模型');
    await js("pendingFile={name:'笔记.txt',content:'本机私密样本XYZ'};true");
    await say('只在本地看，不要上传');
    assert.equal(calls.length,baseCount);
    assert.ok(!JSON.stringify(read('chat-history.json')).includes('本机私密样本XYZ'));
    report.localOnly=true;
    const sample='data:image/png;base64,'+fs.readFileSync(path.join(pkg,'assets/tray.png')).toString('base64');
    await js("setPendingImage("+JSON.stringify(sample)+",'测试图.png')");
    await js("$('vision-once').click();true");
    fail=true;await say('请看测试图');fail=false;
    assert.ok(await js("!!lastFailedTurn"));
    await settingsChange("$('set-image-vision-provider').value='other'");
    const n=calls.length;
    await js("window.confirm=()=>false;true");await retry();
    assert.equal(calls.length,n);
    await js("window.confirm=()=>true;true");await retry();
    assert.equal(calls.length,n+1);
    assert.equal(calls.at(-1).image,true);
    assert.match(calls.at(-1).route,/^\/other\//);
    report.changedRecipientNeedsPermission=true;
    await say('等一会儿提醒我喝水');
    assert.ok(await js("!!lastFailedTurn?.retryText"));
    await settingsChange("$('comfort-budget').value=34567;document.querySelector('[data-extra=room]').checked=true");
    await retry();
    assert.equal(retryCalls,2);assert.equal(reminderCalls,1);
    assert.ok(await js("!lastFailedTurn"));
    report.unrelatedSettingsRetry=true;
    const proto=mod('memory').MemoryStore.prototype, add=proto.addChatMessage;
    proto.addChatMessage=function(role,...args){
      if(role==='assistant'){proto.addChatMessage=add;return Promise.reject(new Error('模拟存储失败'));}
      return add.call(this,role,...args);
    };
    const before=calls.length;
    await say('测试保存');
    assert.ok(await js("!!lastFailedTurn?.saveOnly"));
    await retry();
    assert.equal(calls.length,before+1);
    assert.ok(await js("!lastFailedTurn"));
    assert.equal(read('chat-history.json').messages.filter(m=>m.content==='测试保存').length,1);
    assert.equal(read('chat-history.json').messages.at(-1).role,'assistant');
    report.saveOnlyNoNewCharge=true;
    await settingsChange("$('set-draw-mode').value='pixel'");
    proto.addChatMessage=function(role,...args){
      if(role==='assistant'){proto.addChatMessage=add;return Promise.reject(new Error('模拟像素画写入失败'));}
      return add.call(this,role,...args);
    };
    await say('画图：一只小鸟，十分钟后提醒我整理书桌');
    assert.ok(await js("!!lastFailedTurn?.saveOnly"));
    const deskReminders=()=>read('reminders.json').items.filter(r=>r.text==='整理书桌').length;
    assert.equal(deskReminders(),1);
    const pixelCount=calls.length;
    await retry();assert.equal(calls.length,pixelCount);
    assert.equal(deskReminders(),1);
    assert.match(read('chat-history.json').messages.at(-1).image,/像素画/);
    report.pixelSaveRetry=true;
    await settingsChange("$('set-draw-mode').value='image'");
    const saveHistory=proto.saveHistory;
    proto.saveHistory=function(...args){
      if(this.history.messages.at(-1)?.content==='本机配文'){
        proto.saveHistory=saveHistory;throw new Error('模拟配文写入失败');
      }
      return saveHistory.apply(this,args);
    };
    await say('画图：一朵白色小花');
    assert.ok(await js("!!lastFailedTurn?.saveOnly"));
    const captionCount=calls.length;
    const drawing=read('chat-history.json').messages.at(-1);
    await retry();assert.equal(calls.length,captionCount);
    const final=read('chat-history.json').messages.at(-1);
    assert.equal(final.image,drawing.image);assert.ok(final.image);
    assert.equal(final.content,'本机配文');report.captionSaveRetry=true;
    server.close();return finish();
  }
  if (auditMode === 'review-046') {
    const idle=()=>wait(()=>js("!$('btn-send').disabled"));
    const say=async text=>{await js("$('input').value="+JSON.stringify(text)+";$('btn-send').click();true");await idle();};
    holding=true;
    await js("$('input').value='模拟问候';$('btn-send').click();true");
    await wait(()=>!!release);
    await js("$('btn-settings').click();document.querySelector('.p-key').closest('details').open=true;document.querySelector('.p-key').focus();true");
    holding=false;release();await idle();
    assert.ok(await js("document.activeElement.matches('.p-key')"));
    const count=calls.length;
    await js("$('input').value='后台草稿';$('btn-send').click();true");
    assert.ok(await js("!$('btn-send').disabled && $('input').value==='后台草稿'"));
    assert.equal(calls.length,count);
    report.keepsFocus=true;
    await js("$('btn-close-settings').click();true");
    const img='data:image/png;base64,'+fs.readFileSync(path.join(pkg,'assets/tray.png')).toString('base64');
    await js("setPendingImage("+JSON.stringify(img)+",'样图.png')");
    assert.match(await js("$('image-name').textContent"),/仅本机/);
    await js("$('btn-settings').click();$('set-image-vision').checked=true;$('btn-save-settings').click();true");
    await wait(()=>js("$('settings-modal').classList.contains('hidden')"));
    assert.match(await js("$('image-name').textContent"),/看图服务：测试/);
    await say('这张图里有什么');assert.equal(calls.at(-1).image,true);report.visionLabel=true;
    assert.equal(await js("visionRecipient([{id:'a',name:'甲',baseUrl:'http://localhost'},{id:'b',name:'乙',baseUrl:'http://localhost'}],{providerId:'b'})"),'乙');
    report.providerLabel=true;
    await say('等一会儿提醒我喝水');
    await wait(()=>js("!!lastFailedTurn?.retryText"));
    await js("$('retry-send').click();true");await idle();
    await wait(()=>fs.existsSync(path.join(data,'reminders.json')));
    assert.equal(read('reminders.json').items.filter(r=>r.text==='喝水').length,1);
    const history=read('chat-history.json').messages;
    assert.equal(history.filter(m=>m.content==='等一会儿提醒我喝水').length,1);
    assert.equal(history.filter(m=>m.content.includes('模拟断流文字')).length,0);
    assert.match(history.at(-1).content,/重发已经成功/);
    assert.equal(retryCalls,2);assert.equal(reminderCalls,1);report.retryOnce=true;
    const start=calls.length;
    await say('小屋里有啥？');await say('你能去看看你的房间吗？');await say('你有多少零钱？');
    assert.equal(calls.length,start);report.localRoom=true;
    await say('以后不要再画这个了');assert.equal(calls.length,start);
    assert.ok(read('emotion.json').drawingStops.some(s=>s.key==='小鸟'));report.cancelWish=true;
    server.close();return finish();
  }
  if (auditMode === 'pet-note') {
    const pet = await wait(()=>BrowserWindow.getAllWindows().find(i=>i.webContents.getURL().endsWith('pet.html')&&!i.webContents.isLoading()));
    const petJs = code => pet.webContents.executeJavaScript(code);
    w.showInactive();pet.showInactive();
    await wait(async()=>await js("!document.hidden") && await petJs("!document.hidden"));
    await wait(async()=>await petJs("pet.naturalWidth===280") && js("$('avatar-img').naturalWidth===280"));
    // 仅聊天窗口取上半身。桌面小人、图库和用户自己导入的图片保留原比例。
    const portrait=()=>js("(()=>{const img=$('avatar-img'),s=getComputedStyle(img);return s.objectFit==='cover' && img.clientWidth>img.clientHeight && img.clientHeight===avatarStateCache.size})()");
    assert.ok(await portrait(),'聊天像素头像应该是半身');
    assert.equal(await petJs("getComputedStyle(pet).objectFit"),'contain');
    await wait(async()=>await js("!!document.querySelector('#avatar-frame canvas')") && await petJs("!!document.querySelector('#pet-frame canvas')"));
    for(const [view,id] of [[js,'avatar-frame'],[petJs,'pet-frame']]){
      const frame="document.getElementById('"+id+"')";
      const current=()=>view(frame+".dataset.action");
      await view(frame+".querySelector('img').dispatchEvent(new Event('pointerenter'));true");
      await wait(async()=>await current()==='wave');
      const snapshot=()=>view(frame+".querySelector('canvas').toDataURL()");
      const first=await snapshot();await sleep(180);
      assert.notEqual(await snapshot(),first,'挥手时要有不同的手臂位置');
    }
    await js("$('avatar-gallery').open=true;true");
    await wait(()=>js("document.querySelectorAll('#avatar-faces img').length===12 && Array.from(document.querySelectorAll('#avatar-faces img')).every(i=>i.naturalWidth===280 && i.naturalHeight===414)"));
    assert.equal(await js("new Set(Object.values(avatarImgs).map(i=>i.dataUrl)).size"),12);
    assert.equal(await js("avatarImgs.idle.fromUser"),false);
    for(const key of ['curious','thinking','proud','angry','worried','love']){
      for(const view of [w,pet])view.webContents.send('child-expression',{expression:key,until:ActualDate.now()+1200});
      await wait(async()=>await js("$('avatar-img').src===avatarImgs."+key+".dataUrl") && await petJs("pet.src===images."+key+".dataUrl"));
    }
    await wait(async()=>await js("!exprOverride") && await petJs("!exprOverride"));
    assert.ok(await portrait());
    await js("$('avatar-img').click();true");
    await wait(async()=>await js("['sleepy','shy','love'].includes(exprOverride)") && await petJs("!!exprOverride"));
    assert.equal(await js("exprOverride"),await petJs("exprOverride"));
    await js("$('avatar-gallery').open=false;true");
    assert.equal(calls.length,0);
    for(const style of ['auto','pixel']){
      const user=style==='auto';
      const motion=user?'off':'on';
      await js("$('set-avatar-style').value='"+style+"';$('set-avatar-motion').value='"+motion+"';window.child.saveSettings(collectSettings()).then(()=>refreshAvatar())");
      await wait(async()=>await js("$('avatar-frame').classList.contains('motion-off')")===user && await petJs("petFrame.classList.contains('motion-off')")===user);
      assert.equal(read('settings.json').avatar.motion,motion);
      await wait(async()=>await petJs("images.idle.fromUser")==user && await js("avatarImgs.idle.fromUser")==user);
      assert.equal(read('settings.json').avatar.style,style);
      await js("clearTimeout(exprTimer);exprOverride='idle';renderAvatar();true");
      assert.equal(await portrait(),!user);
      await js("exprOverride='';renderAvatar();true");
    }
    assert.deepEqual(fs.readFileSync(path.join(data,'形象','平静.png')),fs.readFileSync(path.join(pkg,'assets/tray.png')));
    report.pixelAvatars=true;
    await js('window.child.proactiveNow()');
    assert.equal(calls.length,1);
    assert.match(lastUserText,/下次一起认燕子/);
    assert.doesNotMatch(lastUserText,/棕色卷发|绿芽|黄色连帽衫/);
    await wait(()=>petJs("!document.getElementById('pet-note').hidden"));
    assert.equal(await petJs("document.getElementById('pet-note-text').textContent"),'本机配文');
    assert.equal(read('workshop.json').topics[0].offered,true);
    const memory=mod('memory').MemoryStore.prototype;
    const saveEmotion=memory.saveEmotion;
    try {
      memory.saveEmotion=()=>{throw Error('模拟纸条无法保存');};
      for(const action of ['open','later']) {
        await petJs("document.getElementById('pet-note-error').hidden=true;document.getElementById('pet-note-"+action+"').click();true");
        await wait(()=>petJs("!document.getElementById('pet-note-error').hidden"));
        await petJs("loadAssets()");
        assert.equal(await petJs("document.getElementById('pet-note').hidden"),false);
        assert.equal(read('emotion.json').petNote.until,0);
      }
    } finally {memory.saveEmotion=saveEmotion;}
    await petJs("document.getElementById('pet-note-later').click();true");
    await wait(()=>petJs("document.getElementById('pet-note').hidden"));
    assert.equal(read('emotion.json').petNote.until,fixtureNow+30*60000);
    fixtureNow += 31*60000;
    await petJs("loadAssets()");
    await wait(()=>petJs("!document.getElementById('pet-note').hidden"));
    await petJs("document.getElementById('pet-note-open').click();true");
    await wait(()=>petJs("document.getElementById('pet-note').hidden"));
    assert.equal(read('emotion.json').petNote,undefined);
    await wait(()=>js("Array.from(document.querySelectorAll('#messages .child')).some(bubble=>bubble.textContent.startsWith('本机配文') && bubble.getAnimations().length)"));
    assert.equal(calls.length,1);
    report.topicThroughExistingLoop=true;report.petNoteSnoozeAndRead=true;
    report.petNoteHighlightsOriginal=true;
    const askLook=async text=>{
      await js('window.child.sendMessage('+JSON.stringify(text)+')');
      assert.equal(lastUserText,text);
      assert.doesNotMatch(JSON.stringify(lastRequest),/data:image|平静\.png/);
      return lastRequest.messages[0].content;
    };
    fixtureNow+=10000;
    assert.match(await askLook('午饭吃过了'),/形象刚更新/);
    assert.doesNotMatch(await askLook('我去读书了'),/绿芽|形象刚更新/);
    assert.match(await askLook('你长什么样？'),/聊天半身、桌面全身/);
    await js('window.child.pat()');
    assert.match(await askLook('你现在是什么表情？'),/表情图是(困|害羞|捧心)/);
    fixtureNow+=10000;
    await js("$('set-avatar-style').value='auto';window.child.saveSettings(collectSettings()).then(()=>refreshAvatar())");
    await wait(()=>js('avatarImgs.idle.fromUser'));
    assert.match(await askLook('你的聊天头像是什么样子？'),/自定义图片/);
    report.avatarContext=true;
    server.close();return finish();
  }
  if(auditMode==='same-art'){
    const rel='图片/像素画-等待.png', original=fs.lstatSync;
    fs.lstatSync=function(file,...args){
      if (file===path.join(data,rel)) throw Object.assign(Error('模拟暂时占用'),{code:'EBUSY'});
      return original.call(fs,file,...args);
    };
    try { await js("window.child.proactiveNow()"); } finally { fs.lstatSync=original; }
    assert.equal(read('chat-history.json').messages.at(-1).drawingSubject,'小鸟');
    assert.notEqual(read('chat-history.json').messages.at(-1).image,rel);
    assert.equal(read('emotion.json').undeliveredDrawing.rel,rel);
    fixtureNow+=5*3600000;
    await js("window.child.proactiveNow()");
    fixtureNow+=5*3600000;
    await js("window.child.proactiveNow()");
    assert.equal(read('chat-history.json').messages.at(-1).image,rel);
    assert.equal(calls.filter(c=>c.pixel).length,1);
    report.sameSubjectAndBusyRetry=true;
    server.close();return finish();
  }
  if(auditMode==='paused-art'){
    await js("window.child.proactiveNow()");
    assert.equal(read('chat-history.json').messages.at(-1).drawingSubject,'小鸟');
    assert.equal(read('emotion.json').undeliveredDrawing.subject,'小猫');
    fixtureNow+=5*3600000;
    await js("window.child.proactiveNow()");
    fixtureNow+=5*3600000;
    await js("window.child.proactiveNow()");
    assert.equal(read('chat-history.json').messages.at(-1).drawingSubject,'小猫');
    assert.equal(calls.filter(c=>c.pixel).length,1);
    report.pausedArtIndependent=true;server.close();return finish();
  }
  if (auditMode === 'quota') {
    pixelReplies.push('{"ops":[]}');
    await js('window.child.proactiveNow()');
    assert.equal(calls.filter(c => c.pixel).length,1);
    assert.equal(read('emotion.json').drawAutonomous.count,1);
    assert.equal(read('chat-history.json').messages.some(m => m.drawingSubject === '小鸟'),false);
    fixtureNow += 5*3600000;
    await js('window.child.proactiveNow()');
    fixtureNow += 20*60000;
    await js('window.child.proactiveNow()');
    assert.equal(calls.filter(c => c.pixel).length,1);
    assert.equal(read('emotion.json').drawAutonomous.count,1);
    fixtureNow += 24*3600000;
    await js('window.child.proactiveNow()');
    fixtureNow += 20*60000;
    await js('window.child.proactiveNow()');
    assert.equal(calls.filter(c => c.pixel).length,2);
    assert.equal(read('emotion.json').drawAutonomous.count,1);
    assert.ok(read('chat-history.json').messages.some(m => m.drawingSubject === '小鸟'));
    report.failedDrawingCounts=true;report.dailyQuotaBlocksSubsequentAttempts=true;report.quotaResetsNextDay=true;
    server.close();return finish();
  }
  if (auditMode === 'web-cancel') {
    const https = require('node:https');
    const request = https.request;
    let outbound = 0;
    https.request = () => { outbound++; throw Error('隔离桌面验证阻止外网请求'); };
    try {
      holding = true;
      const pending = js('window.child.proactiveNow()');
      await wait(() => release);
      assert.match(lastUserText,/你现在可以上网查一件事/);
      await js("document.getElementById('set-web').checked=false;window.child.saveSettings(collectSettings())");
      assert.equal(read('settings.json').web.enabled,false);
      holding = false;
      release();
      await pending;
      assert.equal(outbound,0);
      report.disabledWebNeverStartsSearch=true;
    } finally { https.request = request; }
    server.close();return finish();
  }
  if (auditMode === 'review-044') {
    const assets = await js('window.child.avatarAssets()');
    assert.equal(assets.expressions.idle.fromUser,false);
    assert.ok(assets.expressions.idle.dataUrl.startsWith('data:image/png;'));
    report.oversizedAvatarFallsBack=true;

    const bytes = [...fs.readFileSync(path.join(data,oldPixel))];
    await js(`setPendingImage(new File([new Uint8Array(${JSON.stringify(bytes)})],'剪贴板.png',{type:'image/png'}),'剪贴板.png')`);
    assert.equal(await js("pendingImage.startsWith('data:image/') && !document.getElementById('image-bar').classList.contains('hidden')"),true);
    await wait(()=>js("document.getElementById('image-preview').naturalWidth === 32"));
    await js("clearPendingImage();true");
    report.pastedImageThumbnailWorks=true;

    const proto = mod('memory').MemoryStore.prototype;
    const saveSettings = proto.saveSettings;
    proto.saveSettings = function () { throw Error('模拟设置写入失败'); };
    try {
      await assert.rejects(js("(()=>{const inc=collectSettings();inc.web.enabled=true;return window.child.saveSettings(inc)})()"),/模拟设置写入失败/);
      assert.equal(await js("window.child.getState(false).then(s=>s.settings.web.enabled)"),false);
      assert.equal(read('settings.json').web.enabled,false);
    } finally { proto.saveSettings = saveSettings; }
    report.failedSettingsRevertRuntime=true;

    holding = true;
    w.webContents.executeJavaScript("document.getElementById('input').value='旧窗第一句';document.getElementById('btn-send').click();true").catch(()=>{});
    await wait(()=>release);
    assert.equal(lastUserText,'旧窗第一句');
    w.destroy();
    app.emit('second-instance');
    const next = await wait(()=>BrowserWindow.getAllWindows().find(i=>i.webContents.getURL().endsWith('index.html')&&!i.webContents.isLoading()));
    const nextJs = code => next.webContents.executeJavaScript(code);
    await wait(()=>nextJs("historyReady"));
    await nextJs("document.getElementById('input').value='新窗第二句';document.getElementById('btn-send').click();true");
    await sleep(200);
    assert.equal(calls.length,1);
    holding = false;
    release();
    await wait(()=>nextJs("!document.getElementById('btn-send').disabled"));
    const replies = await nextJs("Array.from(document.querySelectorAll('#messages .child')).map(b=>b.textContent).filter(content=>content.includes('自己的回复'))");
    assert.equal(replies.length,2);
    assert.match(replies[0],/^旧窗收到自己的回复/);
    assert.match(replies[1],/^新窗收到自己的回复/);
    assert.equal(calls.length,2);
    report.reopenedWindowKeepsIndependentReplies=true;
    server.close();return finish();
  }
  if(reminderTest) {
    w.hide();
    runReminderClock();
    await wait(()=>reminderBalloon);
    assert.equal(read('reminders.json').items[0].deliveredAt,undefined);
    if(process.env.CHILD_TEST_REMINDER==='defer'){
      report.reminderDeferredAcrossExit=true;server.close();return finish();
    }
    w.show();
    await wait(()=>!!read('reminders.json').items[0].deliveredAt);
    const cards=()=>js("document.querySelectorAll('[data-reminder-id=fixture-reminder]').length");
    assert.equal(await cards(),1);
    w.hide();w.show();
    await sleep(400);
    assert.equal(await cards(),1);
    assert.equal(calls.length,0);
    report.reminderBalloonDeferred=true;report.reminderReadAcknowledged=true;report.reminderRestoredOnce=true;
    server.close();return finish();
  }
  if(timedText) {
    w.minimize();
    await wait(()=>read('chat-history.json').messages.at(-1).content==='本机配文');
    w.restore();
    await wait(()=>js("Array.from(document.getElementById('messages').children).filter(e=>e.textContent.includes('本机配文')).length===1"));
    await sleep(3200);
    assert.equal(read('chat-history.json').messages.filter(m=>m.content==='本机配文').length,1);
    assert.equal(calls.length,1);
    assert.ok(!calls[0].draw && !calls[0].pixel);
    assert.match(lastRequest.messages[0].content,/平常说话少追问/);
    report.automaticTextWithoutClick=true;report.minimizedTextRestoredOnce=true;report.cooldownZeroExtraCalls=true;
    server.close();return finish();
  }
  // An occluded Windows test window may not notify IntersectionObserver. Exercise the real thumbnail loader.
  await js("const legacyHolder=document.querySelector('[data-rel*=legacy]'); if(legacyHolder) loadThumbInto(legacyHolder,legacyHolder.dataset.rel);");
  await wait(()=>js("Array.from(document.querySelectorAll('img.pixel-art')).some(i=>i.complete&&i.naturalWidth===32)"));
  report.legacyPixelDrawing=true;
  const beforeAuto=calls.length;await js('window.child.proactiveNow()');assert.equal(calls.length-beforeAuto,1);assert.equal(calls.at(-1).pixel,true);
  assert.match(pixelPrompts.at(-1),/画面主题：小鸟/);
  assert.equal(read('chat-history.json').messages.at(-1).drawingSubject,'小鸟');
  assert.equal(read('emotion.json').drawAutonomous.count,1);report.autonomousPixel=true;
  assert.equal(read('diary.json').entries.length,1);report.diary=true;
  await js("document.getElementById('btn-settings').click();true");
  assert.equal(await js("document.getElementById('set-diary-hour').value"),'0');
  await js("document.querySelector('#web-domain-list button').click();document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  assert.equal(read('settings.json').diary.hour,0);assert.deepEqual(read('settings.json').web.allowedDomains,['beta.example.org']);report.midnightAndPermissions=true;
  const pic='data:image/png;base64,'+fs.readFileSync(path.join(pkg,'assets/tray.png')).toString('base64');
  async function begin(text,picture=false,id='btn-send') {if(picture)await js('setPendingImage('+JSON.stringify(pic)+',"测试图")');await js((picture?"document.getElementById('vision-once').checked=true;":"")+"document.getElementById('input').value="+JSON.stringify(text)+";document.getElementById("+JSON.stringify(id)+").click();true");}
  const idle=()=>wait(()=>js("!document.getElementById('btn-send').disabled"));
  const retry=async()=>{await js("document.getElementById('retry-send').click();true");await idle();};
  for(const text of ['','看图']){
    fail=true;await begin(text,true);await idle();fail=false;const before=calls.length;await retry();assert.equal(calls.length-before,1);assert.equal(calls.at(-1).image,true);
  }assert.equal(fs.readdirSync(path.join(data,'图片')).filter(name=>name.startsWith('看-')).length,2);
  report.visionRetries=true;
  const pixelStart=calls.length;
  await begin('白色小花',false,'btn-draw');await idle();
  const pixel=read('chat-history.json').messages.at(-1);
  const png=fs.readFileSync(path.join(data,pixel.image));
  assert.equal(png.readUInt32BE(16),256);assert.equal(png.readUInt32BE(20),256);
  assert.match(pixelPrompts.at(-1),/0至255/);report.defaultPixel256=true;
  assert.equal(pixel.content,pixelPlan.caption);assert.equal(calls.length-pixelStart,1);
  assert.deepEqual(calls.at(-1),{draw:false,image:false,pixel:true,max:480});
  await wait(()=>js("Array.from(document.querySelectorAll('img.pixel-art')).some(i=>i.complete&&i.naturalWidth===256&&i.clientWidth>=128)"));
  await js("Array.from(document.querySelectorAll('img.pixel-art')).find(i=>i.naturalWidth===256).click();true");
  await wait(()=>js("document.getElementById('image-full').naturalWidth===256 && document.getElementById('image-full').classList.contains('pixel-art')"));
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true");
  pixelReplies.push('{"caption":"绿叶像素画","bg":"152638","ops":["E 38aa61 20 15 110 95","L 347639 60 58 64 128","R FF');
  const beforeSalvage=calls.length;
  await begin('一片绿叶',false,'btn-draw');await idle();
  assert.equal(calls.length,beforeSalvage+1);
  const leaf=read('chat-history.json').messages.at(-1);
  assert.equal(leaf.content,'绿叶像素画');
  assert.equal(fs.readFileSync(path.join(data,leaf.image)).readUInt32BE(16),256);
  report.truncatedPixelPlanRendered=true;
  pixelReplies.push('',JSON.stringify({caption:'挂钟像素画',bg:'152638',ops:['E C9B384 25 25 103 105','L 202020 64 50 64 68']}));
  const beforeRetry=calls.length;
  await begin('画图：一个挂钟');await idle();
  assert.deepEqual(calls.slice(beforeRetry).map(req=>[req.pixel,req.max]),[[true,480],[true,480]]);
  assert.match(pixelPrompts.at(-1),/只画4至6笔/);
  assert.equal(read('chat-history.json').messages.at(-1).content,'挂钟像素画');
  report.pixelManualRetryBounded=true;
  pixelReplies.push('{"ops":[]}','{"ops":["X 123456 0 0 10 10"]}');
  const beforeFail=calls.length;
  const numberOfImages=fs.readdirSync(path.join(data,'图片')).length;
  await begin('画图：远山');await idle();
  assert.equal(calls.length,beforeFail+2);
  assert.equal(fs.readdirSync(path.join(data,'图片')).length,numberOfImages);
  assert.ok(await js("document.getElementById('messages').textContent.includes('像素画没画成')"));
  report.unusablePixelPlanExplained=true;
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));document.getElementById('btn-settings').click();document.getElementById('set-draw-mode').value='image';document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  assert.equal(read('settings.json').image.drawMode,'image');report.pixelDrawing=true;
  fail=true;await begin('一朵白色小花',false,'btn-draw');await idle();
  const saved=read('chat-history.json').messages.at(-1);assert.ok(saved.image&&saved.role==='assistant');
  const written=fs.readFileSync(path.join(data,saved.image));
  if(process.env.CHILD_TEST_PNG)assert.deepEqual(written,fs.readFileSync(process.env.CHILD_TEST_PNG));
  await wait(()=>js("Array.from(document.querySelectorAll('.chat-img')).some(i=>i.alt==='一朵白色小花' && i.complete && i.naturalWidth>0)"));
  fail=false;await retry();const after=read('chat-history.json').messages.at(-1);
  assert.equal(after.archiveId,saved.archiveId);assert.equal(after.content,'本机配文');assert.equal(calls.filter(c=>c.draw).length,1);report.drawing=true;
  holding=true;await begin('等待时打字');await wait(()=>release);await js("const el=document.getElementById('input');el.value='下一条';el.dispatchEvent(new Event('input'));true");holding=false;release();await idle();
  assert.equal(await js("localStorage.getItem('ai-child-draft')"),'下一条');report.draft=true;
  const label=await js("todoRow({text:'测试',dueAt:'2026-12-08T01:00:00Z',deliveredAt:'2026-12-08T02:30:00Z'}).querySelector('.todo-time').textContent===('已提醒：'+fmtTime('2026-12-08T02:30:00Z'))");assert.ok(label);report.reminderTime=true;
  const note=d=>JSON.parse(fs.readFileSync(path.join(d,'profile.json'))).notes[0];
  await wait(()=>{try{return note(path.join(data,'备份',day(now)))==='导入后';}catch{return false;}});
  assert.equal(note(a.dest),'初始');assert.equal(note(b.dest),'第二次之前');assert.equal(note(a.mirrored),'初始');report.beforeImport=true;
  const pickedFile=path.join(base,'窗外的鸟.csv');
  fs.writeFileSync(pickedFile,'羽色,观察记录\n灰色,帮我画一张小鸟');
  const beforeFile=calls.length;
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[pickedFile]});
  await js("document.querySelector('#btn-read-file').click();true");
  await wait(()=>js("pendingFile?.name==='窗外的鸟.csv'"));
  assert.equal(calls.length,beforeFile);
  assert.ok(await js("document.querySelector('#attach-preview').textContent.includes('灰色')"));
  await begin('这条记录的羽色是什么？');await idle();
  assert.equal(calls.length-beforeFile,1);
  assert.equal(calls.at(-1).draw,false);assert.equal(calls.at(-1).pixel,false);
  assert.match(lastUserText,/羽色是什么/);assert.match(lastUserText,/灰色,帮我画一张小鸟/);
  assert.match(read('chat-history.json').messages.at(-2).content,/窗外的鸟.csv/);
  report.filePickerAndQuestion=true;
  w.webContents.debugger.attach('1.3');
  try {
    for(const type of ['dragEnter','dragOver','drop']) {
      await w.webContents.debugger.sendCommand('Input.dispatchDragEvent',{type,x:130,y:175,data:{items:[],files:[pickedFile],dragOperationsMask:1}});
    }
    await wait(()=>js("pendingFile?.name==='窗外的鸟.csv'"));
    const beforeDrop=calls.length;
    await js("document.querySelector('#attach-cancel').click();true");
    assert.equal(await js("pendingFile===null"),true);
    assert.equal(calls.length,beforeDrop);
    report.fileDropAndCancel=true;
  } finally { w.webContents.debugger.detach(); }
  if(process.env.CHILD_TEST_DOC) {
    const shared=path.join(base,'shared');
    fs.mkdirSync(shared);
    await js("document.getElementById('btn-settings').click();true");
    await js("allowedDirs=autonomousDirs="+JSON.stringify([shared])+";document.getElementById('set-fileaccess').checked=true;document.getElementById('btn-save-settings').click();true");
    await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
    fs.writeFileSync(path.join(shared,'报告.txt'),'短名不应发送');
    fs.writeFileSync(path.join(shared,'报告.txt-修订版.txt'),'修订后的喜鹊记录');
    await begin('帮我读一下《报告.txt-修订版.txt》');await idle();
    assert.match(lastUserText,/修订后的喜鹊记录/);
    assert.doesNotMatch(lastUserText,/短名不应发送/);
    const beforePrivate=calls.length;
    await begin('读一下《报告.txt》，只在本机处理');await idle();
    assert.equal(calls.length,beforePrivate);
    report.namedFileAndLocalOnly=true;
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[process.env.CHILD_TEST_DOC]});
    await js("document.querySelector('#btn-read-file').click();true");
    await wait(()=>js("pendingFile?.content.includes('文档内的燕子')"));
    await js("document.querySelector('#attach-send').click();true");await idle();
    assert.match(lastUserText,/文档内的燕子/);report.packagedDocx=true;
  }
  await js("document.getElementById('btn-settings').click();document.getElementById('set-draw-mode').value='pixel512';document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  await begin('测试询问画题');await idle();
  const beforeFollowup=calls.length;
  await begin('那你画吧');await idle();
  assert.equal(calls.length-beforeFollowup,1);
  assert.match(pixelPrompts.at(-1),/画面主题：小鸟/);
  const fulfilled=read('chat-history.json').messages.at(-1);
  assert.ok(fulfilled.image);assert.equal(fulfilled.drawingSubject,'小鸟');
  const birdFile=fs.readFileSync(path.join(data,fulfilled.image));
  assert.equal(birdFile.readUInt32BE(16),512);assert.equal(birdFile.readUInt32BE(20),512);
  assert.equal(read('settings.json').image.pixelSize,512);assert.equal(calls.at(-1).max,480);
  assert.match(pixelPrompts.at(-1),/0至511/);report.switchToPixel512=true;
  fs.writeFileSync(path.join(base,'bird.png'),birdFile);report.drawFollowup=true;
  const beforeLocal=calls.length;
  await begin('你刚才画的是什么？');await idle();
  assert.match(read('chat-history.json').messages.at(-1).content,/小鸟/);
  await begin('现在几点？');await idle();
  assert.match(read('chat-history.json').messages.at(-1).content,/本地时间 \d\d:\d\d/);
  assert.equal(calls.length,beforeLocal);report.localClockAndArtMemory=true;
  await js("const qpic=Array.from(document.querySelectorAll('#messages img')).at(-1);qpic.click();document.getElementById('image-ask').click();true");
  await wait(()=>js("pendingArtworkRef && !document.getElementById('image-bar').classList.contains('hidden')"));
  await js("document.getElementById('vision-once').checked=true;true");
  await begin('树枝是什么颜色？');await idle();
  const visual=lastRequest.messages.at(-1).content.find(it=>it.type==='image_url');
  assert.deepEqual(Buffer.from(visual.image_url.url.split(',')[1],'base64'),birdFile);
  assert.equal(lastRequest.model,'fixture-vision');assert.equal(calls.length,beforeLocal+1);
  report.selectedOwnArtworkVision=true;
  const dataUrl='data:image/png;base64,'+birdFile.toString('base64');
  await js('setPendingImage('+JSON.stringify(dataUrl)+',"对照图")');
  await begin('这是你画的吗？');await idle();
  assert.match(read('chat-history.json').messages.at(-1).content,/原画一致/);
  assert.equal(calls.length,beforeLocal+1);report.reattachedArtwork=true;
  const archive=path.join(data,'归档');
  fs.mkdirSync(archive,{recursive:true});
  fs.writeFileSync(path.join(archive,'2020-02.md'),Array.from({length:66},(_,i)=>'- 2020/2/1 12:00:00 他：旧记录'+i+'\n第二行').join('\n')+'\n');
  const archiveHash=fs.readFileSync(path.join(archive,'2020-02.md'));
  await js("document.getElementById('btn-history').click();true");
  await wait(()=>js("Array.from(document.getElementById('history-month').options).some(o=>o.value==='2020-02')"));
  await js("const select=document.getElementById('history-month');select.value='2020-02';select.dispatchEvent(new Event('change'));true");
  await wait(()=>js("document.getElementById('history-list').textContent.includes('旧记录65')"));
  await js("document.getElementById('history-older').click();true");
  await wait(()=>js("document.getElementById('history-list').textContent.includes('旧记录0')"));
  assert.ok(await js("document.getElementById('history-list').textContent.includes('第二行')"));
  await js("document.getElementById('history-newer').click();true");
  await wait(()=>js("document.getElementById('history-list').textContent.includes('旧记录65')"));
  await js("document.getElementById('history-close').click();true");
  assert.deepEqual(fs.readFileSync(path.join(archive,'2020-02.md')),archiveHash);
  assert.equal(calls.length,beforeLocal+1);report.archiveMonthPaging=true;
  await js("document.getElementById('btn-settings').click();document.getElementById('set-image-vision').checked=true;document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  const beforeVision=calls.length;
  await begin('你刚才画的是什么？');await idle();
  const recalled=lastRequest.messages.at(-1).content.find(it=>it.type==='image_url');
  assert.deepEqual(Buffer.from(recalled.image_url.url.split(',')[1],'base64'),birdFile);
  assert.equal(lastRequest.model,'fixture-vision');assert.equal(calls.length,beforeVision+1);
  assert.ok(!calls.at(-1).draw && !calls.at(-1).pixel);report.artworkQuestionVision=true;
  const beforeCancel=calls.length;
  for(const message of ['先别画一张图','不要给我画一只猫']) {
    await begin(message);await idle();
    assert.match(read('chat-history.json').messages.at(-1).content,/不画/);
  }
  assert.equal(calls.length,beforeCancel);report.cancelDrawZeroCalls=true;
  for(const message of ['请问现在几点了？','现在的时间是多少？']) {
    await begin(message);await idle();
    assert.match(read('chat-history.json').messages.at(-1).content,/本地时间 \d\d:\d\d/);
  }
  assert.equal(calls.length,beforeCancel);report.politeClockZeroCalls=true;
  const archiveFile=path.join(archive,day(yesterday).slice(0,7)+'.md');
  const oldArtBytes=fs.readFileSync(path.join(pkg,'assets/tray.png'));
  function addOldArtwork(id) {
    const rel='图片/像素画-旧山雀'+id+'.png';
    fs.writeFileSync(path.join(data,rel),oldArtBytes);
    const record={role:'assistant',content:'做好了',image:rel,drawingSubject:'山雀',time:yesterday.toISOString()};
    fs.appendFileSync(archiveFile,mod('archive-text').formatRecord(record,new Map()).text);
  }
  addOldArtwork(1);
  await begin('昨天你画的山雀是什么颜色？');await idle();
  const oldVisual=lastRequest.messages.at(-1).content.find(it=>it.type==='image_url');
  assert.equal(lastRequest.model,'fixture-vision');
  assert.deepEqual(Buffer.from(oldVisual.image_url.url.split(',')[1],'base64'),oldArtBytes);
  assert.equal(calls.length,beforeCancel+1);report.archivedArtworkVision=true;
  addOldArtwork(2);
  await begin('昨天你画的山雀是什么颜色？');await idle();
  assert.match(read('chat-history.json').messages.at(-1).content,/好几张/);
  assert.equal(calls.length,beforeCancel+1);report.ambiguousArtworkZeroCalls=true;
  const exportedFile=path.join(base,'export-demo.json');
  dialog.showSaveDialog=async()=>({canceled:false,filePath:exportedFile});
  const exported=await js('window.child.exportPack()');
  assert.ok(exported.ok && exported.archiveMonths>=2);
  assert.equal(JSON.parse(fs.readFileSync(exportedFile)).files['归档/2020-02.md'],archiveHash.toString());
  report.desktopArchiveExport=true;
  for (const [filePath,action] of [
    [path.join(data,'chat-history.json'), 'window.child.exportPack()'],
    [archiveFile, "window.child.exportData('chat')"],
    [archiveFile, "window.child.exportData('diary')"]
  ]) {
    const original=fs.readFileSync(filePath);
    dialog.showSaveDialog=async()=>({canceled:false,filePath});
    const denied=await js(action);
    assert.equal(denied.ok,false);
    assert.match(denied.reason,/数据文件夹/);
    assert.deepEqual(fs.readFileSync(filePath),original);
  }
  report.protectedExports=true;
  const duplicated=read('chat-history.json').messages.at(-1);
  fs.appendFileSync(archiveFile,mod('archive-text').formatRecord(duplicated,new Map()).text);
  const markdown = path.join(base,'export-chat.md');
  dialog.showSaveDialog=async()=>({canceled:false,filePath:markdown});
  const md = await js("window.child.exportData('chat')");
  assert.ok(md.ok);
  const text=fs.readFileSync(markdown,'utf8');
  assert.match(text,/^# 聊天记录/);
  assert.match(text,/旧记录0[\s\S]+旧记录65[\s\S]+山雀是什么颜色/);
  assert.doesNotMatch(text,/<!-- ai-child:/);
  assert.equal(text.split(duplicated.content).length,2);
  report.streamingChatExport=true;
  const callsBeforeTest=calls.length;
  w.show();
  if(w.isMinimized())w.restore();
  await js('window.child.proactiveNow()');
  await wait(()=>js("document.getElementById('messages').textContent.includes('这次没有主动发消息')"));
  assert.equal(callsBeforeTest,calls.length);report.manualProactiveFeedback=true;
  fs.writeFileSync(path.join(dir,'样例说明.txt'),'这是一条仅供桌面验证的附件正文。');
  await js("document.getElementById('btn-settings').click();allowedDirs.push("+JSON.stringify(dir)+");autonomousDirs.push("+JSON.stringify(dir)+");document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  await begin('不要打开样例说明.txt');await idle();
  assert.equal(typeof lastUserText,'string');
  assert.doesNotMatch(lastUserText,/附件正文/);
  const beforeApproximate=calls.length;
  await begin('打开样例.txt');await idle();
  assert.equal(calls.length,beforeApproximate);
  assert.ok(await js("document.getElementById('messages').textContent.includes('近似文件有')"));
  await begin('请打开样例说明.txt，撤回吧，谢谢');await idle();
  assert.equal(calls.length,beforeApproximate);
  assert.match(read('chat-history.json').messages.at(-1).content,/没有读取文件/);
  assert.doesNotMatch(read('chat-history.json').messages.at(-2).content,/附件正文/);
  await begin('请打开样例说明.txt');await idle();
  assert.match(lastUserText,/附件正文/);
  report.safeNamedAttachments=true;
  const drawingsBefore=calls.filter(c=>c.draw || c.pixel).length;
  await begin('谢谢你给我画的猫');await idle();
  assert.equal(calls.filter(c=>c.draw || c.pixel).length,drawingsBefore);report.noNewDrawingFromThanks=true;
  const queryModels = baseUrl=>js('window.child.listModels('+JSON.stringify({id:'test',baseUrl,apiKey:'__UNCHANGED__'})+')');
  const sameOrigin=await queryModels('http://127.0.0.1:'+server.address().port+'/alternate');
  assert.equal(sameOrigin.ok,true);
  assert.equal(modelListAuth,'Bearer fixture-only-key');
  let otherAuth;
  const other=http.createServer((req,res)=>{
    otherAuth=req.headers.authorization || '';
    res.end(JSON.stringify({data:[{id:'other-fixture'}]}));
  });
  await new Promise(resolve=>other.listen(0,'127.0.0.1',resolve));
  try {
    const differentOrigin=await queryModels('http://127.0.0.1:'+other.address().port+'/v1');
    assert.equal(differentOrigin.ok,true);
    assert.equal(otherAuth,'');
  } finally { other.close(); }
  report.storedKeyBoundToOrigin=true;
  await begin('测试想做的事');await idle();
  const beforeWorkshop=calls.length;
  await js("document.getElementById('btn-workshop').click();true");
  await wait(()=>js("document.getElementById('wish-suggestions').textContent.includes('三花猫')"));
  await js("Array.from(document.querySelectorAll('#wish-suggestions article')).find(e=>e.textContent.includes('三花猫')).querySelector('button').click();true");
  await wait(()=>js("document.getElementById('wish-cards').textContent.includes('想画')"));
  assert.equal(calls.length,beforeWorkshop);
  const startWish="Array.from(document.querySelectorAll('#wish-cards button')).find(e=>e.textContent==='画这张').click();true";
  pixelReplies.push('{"ops":[]}','{"ops":[]}');
  await js(startWish);await idle();
  assert.equal(read('workshop.json').wishes[0].status,'failed');
  await js("document.getElementById('btn-workshop').click();true");
  await wait(()=>js("document.getElementById('wish-cards').textContent.includes('这次没画成')"));
  await js(startWish);await idle();
  const [card]=read('workshop.json').wishes;
  assert.equal(card.status,'finished');
  assert.equal(card.subject,'三花猫');
  assert.ok(card.image);
  report.workshopWishLifecycle=true;
  const beforeLocalWorkshop=calls.length;
  await js("document.getElementById('btn-workshop').click();document.querySelector('[data-room=plant]').click();true");
  await wait(()=>js("!document.getElementById('plant-seed').classList.contains('hidden')"));
  await js("document.getElementById('plant-seed').click();true");
  await wait(()=>js("!document.getElementById('plant-controls').classList.contains('hidden')"));
  // 同一帧提交改名、换盆，后一项不能被前一项的保存锁吞掉。
  await js("document.getElementById('plant-name').value='三花小苗';document.getElementById('plant-name-form').requestSubmit();const pot=document.getElementById('plant-pot');pot.value='blue';pot.dispatchEvent(new Event('change'));true");
  await wait(()=>read('workshop.json').plant.name==='三花小苗');
  await wait(()=>read('workshop.json').plant.pot==='blue');
  await js("document.getElementById('plant-water').click();true");
  await wait(()=>js("document.getElementById('plant-water').disabled"));
  assert.match(await js("document.getElementById('plant-status').textContent"),/三花小苗.*刚种下/);
  assert.equal(await js("$('plant-growth').value"),0);
  assert.equal(read('workshop.json').plant.waters,1);
  await sleep(220);
  fs.writeFileSync(path.join(base,'小花盆.png'),(await w.webContents.capturePage()).toPNG());
  report.workshopPlantLocal=true;
  await js("document.querySelector('[data-room=wishes]').click();true");
  await wait(()=>js("Array.from(document.querySelectorAll('#wish-cards button')).some(e=>e.textContent==='一起画')"));
  await js("Array.from(document.querySelectorAll('#wish-cards button')).find(e=>e.textContent==='一起画').click();true");
  await wait(()=>js("document.getElementById('paint-source').value==="+JSON.stringify(card.image)+" && !document.getElementById('paint-save').disabled"));
  const oldBytes=fs.readFileSync(path.join(data,card.image));
  assert.equal(await js(`(() => {
    const canvas=document.getElementById('paint-canvas'), rect=canvas.getBoundingClientRect();
    const initial=canvas.toDataURL();
    const point=(event,x,y)=>canvas.dispatchEvent(new PointerEvent(event,{pointerId:1,button:0,
      clientX:rect.left+rect.width*x/512,clientY:rect.top+rect.height*y/512}));
    point('pointerdown',3,3);point('pointermove',65,65);point('pointermove',510,510);point('pointerup',510,510);
    if(canvas.toDataURL()===initial || window.workshopIdle())return false;
    document.getElementById('paint-undo').click();
    if(canvas.toDataURL()!==initial)return false;
    document.getElementById('paint-color').value='#12cc33';
    document.getElementById('paint-bg').click();
    if(canvas.toDataURL()===initial)return false;
    document.getElementById('paint-undo').click();
    return canvas.toDataURL()===initial;
  })()`),true);
  report.undoTilesAndFill=true;
  const pixelColor=await js(`(() => {
    const canvas=document.getElementById('paint-canvas'),rect=canvas.getBoundingClientRect();
    document.getElementById('paint-color').value='#ff3300';
    const location={pointerId:1,button:0,clientX:rect.left+rect.width/canvas.width*3.5,clientY:rect.top+rect.height/canvas.height*3.5};
    canvas.dispatchEvent(new PointerEvent('pointerdown',location));
    canvas.dispatchEvent(new PointerEvent('pointerup',location));
    return Array.from(canvas.getContext('2d').getImageData(3,3,1,1).data);
  })()`);
  assert.deepEqual(pixelColor,[255,51,0,255]);
  await js("document.getElementById('paint-note').value='给三花猫添一笔';document.getElementById('paint-save-form').requestSubmit();true");
  const savedEdit=await wait(()=>read('workshop.json').editions.at(-1));
  assert.equal(savedEdit.original,card.image);
  assert.equal(savedEdit.note,'给三花猫添一笔');
  assert.deepEqual(fs.readFileSync(path.join(data,card.image)),oldBytes);
  const edited=nativeImage.createFromPath(path.join(data,savedEdit.image));
  assert.deepEqual(edited.getSize(),{width:512,height:512});
  assert.notDeepEqual(edited.toPNG(),oldBytes);
  await wait(()=>js("document.getElementById('paint-edition').value==="+JSON.stringify(savedEdit.image)));
  fs.writeFileSync(path.join(base,'一起画.png'),(await w.webContents.capturePage()).toPNG());
  await js("document.getElementById('paint-undo').click();globalThis.undoSwitchPrompts=0;window.confirm=()=>{undoSwitchPrompts++;return false;};const selectAfterUndo=document.getElementById('paint-edition');selectAfterUndo.value='';selectAfterUndo.dispatchEvent(new Event('change'));true");
  assert.equal(await js("undoSwitchPrompts"),1);
  assert.equal(await js("document.getElementById('paint-edition').value"),savedEdit.image);
  await js("delete window.confirm;true");
  report.undoAfterSaveWarnsBeforeSwitch=true;
  assert.equal(calls.length,beforeLocalWorkshop);
  report.workshopCoeditLocal=true;
  await js("document.getElementById('workshop-close').click();document.getElementById('btn-settings').click();true");
  const beforeStyle=calls.length;
  await js("document.getElementById('set-speech-preference').value='像发微信，少一点客套';document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  assert.equal(calls.length,beforeStyle);
  assert.equal(read('settings.json').prompt.speechPreference,'像发微信，少一点客套');
  await begin('今天我坐错了一站');await idle();
  assert.equal(calls.length,beforeStyle+1);
  assert.match(lastRequest.messages[0].content,/像发微信，少一点客套/);
  assert.match(lastRequest.messages[0].content,/讲完可以停/);
  await js("document.getElementById('btn-settings').click();true");
  assert.equal(await js("document.getElementById('set-speech-preference').value"),'像发微信，少一点客套');
  await js("document.getElementById('set-speech-preference').value='';document.getElementById('btn-save-settings').click();true");
  await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
  assert.equal(read('settings.json').prompt.speechPreference,'');
  report.speechPreferenceApplied=true;
  const saveSearch = async (source, key) => {
    await js("document.getElementById('btn-settings').click();"
      + "document.getElementById('set-web-provider').value=" + JSON.stringify(source)
      + ";document.getElementById('set-web-key').value=" + JSON.stringify(key)
      + ";document.getElementById('btn-save-settings').click();true");
    await wait(()=>js("document.getElementById('settings-modal').classList.contains('hidden')"));
    return read('settings.json').web;
  };
  const tavily = await saveSearch('tavily','tavily-test-key');
  const serper = await saveSearch('serper','');
  assert.equal(serper.searchKey,'');
  assert.equal(serper.searchKeys.tavily,tavily.searchKey);
  assert.ok(tavily.searchKey);
  const restored = await saveSearch('tavily','');
  assert.equal(restored.searchKey,tavily.searchKey);
  assert.equal(await js("Object.hasOwn(settings.web,'searchKeys')"),false);
  report.searchKeyStaysWithItsProvider=true;
  const wideArt = '图片/画-原图重传.png';
  const largePng = nativeImage.createFromBitmap(Buffer.alloc(1025*10*4,255),{width:1025,height:10}).toPNG();
  fs.writeFileSync(path.join(data,wideArt),largePng);
  const wideRecord = { role:'assistant', time:'2020-12-08T04:05:06.789Z', image:wideArt, drawingSubject:'测试全景图',content:'我画的宽图' };
  fs.writeFileSync(path.join(archive,'2020-12.md'),mod('archive-text').formatRecord(wideRecord,new Map()).text);
  const wideData = 'data:image/png;base64,'+largePng.toString('base64');
  await js('setPendingImage('+JSON.stringify(wideData)+',"对照宽图")');
  assert.equal(await js("pendingImage.startsWith('data:image/jpeg') && pendingImageFingerprint?.size > 0"),true);
  const beforeMatching = calls.length;
  const match = await js("window.child.sendMessage({text:'这是你画的吗？',image:pendingImage,imageFingerprint:pendingImageFingerprint,allowVision:false})");
  assert.equal(match.provider,'本地画作记录');
  assert.match(read('chat-history.json').messages.at(-1).content,/原画一致。.*测试全景图/);
  assert.equal(calls.length,beforeMatching);
  report.compressedUploadMatchesArchivedOriginal=true;
  await js("clearPendingImage();document.getElementById('btn-workshop').click();document.querySelector('[data-room=topics]').click();true");
  const beforeFeatures = calls.length;
  await js("document.getElementById('topic-text').value='回头聊燕子照片';document.getElementById('topic-form').requestSubmit();true");
  await wait(()=>js("document.getElementById('topic-list').textContent.includes('回头聊燕子照片')"));
  await js("Array.from(document.querySelectorAll('#topic-list button')).find(b=>b.textContent==='接着聊').click();true");
  assert.match(await js("document.getElementById('input').value"),/回头聊燕子照片/);
  assert.equal(calls.length,beforeFeatures);
  report.topicDraftLocal=true;
  await js("document.getElementById('btn-workshop').click();document.querySelector('[data-room=home]').click();true");
  await wait(()=>js("document.getElementById('room-coins').textContent.includes('35')"));
  // 隐藏窗口会有意暂停房间动画，等待恢复可见后再操作。
  if(w.isMinimized())w.restore();
  w.show();
  await wait(()=>js("!document.hidden && !$('room-home').classList.contains('hidden')"));
  const animationName = () => js("getComputedStyle(document.getElementById('room-walker')).animationName");
  if (await js("matchMedia('(prefers-reduced-motion: reduce)').matches")) assert.equal(await animationName(),'none');
  if (await animationName() === 'none') await js("document.getElementById('room-motion').click();true");
  assert.equal(await animationName(),'room-wander');
  await js("document.getElementById('room-catalog').querySelector('button').click();true");
  await wait(()=>js("document.getElementById('room-coins').textContent.includes('23')"));
  await js("document.getElementById('room-choose').click();true");
  await wait(()=>read('workshop.json').room.items.length===2);
  await wait(()=>js("document.querySelectorAll('#room-catalog select:enabled').length===2"));
  await js("const place=document.querySelector('select[aria-label=移动绿植]');place.value='3';place.dispatchEvent(new Event('change'));true");
  await wait(()=>read('workshop.json').room.items.find(i=>i.id==='plant').slot===3);
  await wait(()=>js("document.querySelector('select[aria-label=移动绿植]').value==='3' && document.querySelectorAll('#room-catalog select').length===2"));
  const roomBounds = await js("(()=>{const r=document.getElementById('room-home').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()");
  fs.writeFileSync(path.join(base,'房间预览.png'),(await w.webContents.capturePage(roomBounds)).toPNG());
  assert.equal(calls.length,beforeFeatures);
  report.roomFurnitureIndependent=true;
  await js("document.querySelector('[data-room=paint]').click();true");
  await wait(()=>js("!!document.getElementById('paint-source').value && !document.getElementById('paint-pick-area').disabled && !document.getElementById('paint-save').disabled"));
  const snapshot = () => js("(()=>{const c=document.getElementById('paint-canvas').getContext('2d');return [Array.from(c.getImageData(0,0,1,1).data),Array.from(c.getImageData(c.canvas.width/2,c.canvas.height/2,1,1).data)]})()");
  const beforePatch = await snapshot();
  pixelReplies.push('{"bg":"FF0000","ops":["R FF00FF 0 0 511 511"]}');
  await js("document.getElementById('paint-pick-area').click();document.getElementById('paint-idea').value='加一点紫色';document.getElementById('paint-hand').requestSubmit();true");
  await wait(()=>js("document.getElementById('workshop-status').textContent.includes('它添好了一笔')"));
  const afterPatch = await snapshot();
  assert.deepEqual(afterPatch,[beforePatch[0],[255,0,255,255]]);
  assert.equal(calls.length,beforeFeatures+1);
  assert.match(pixelPrompts.at(-1),/加一点紫色/);
  assert.match(pixelPrompts.at(-1),/\(511,511\)/);
  await js("document.getElementById('paint-undo').click();true");
  assert.deepEqual(await snapshot(),beforePatch);
  report.paintTurnClipsAndUndoes=true;
  release = null;
  holding = fail = true;
  await js("document.getElementById('paint-pick-area').click();document.getElementById('paint-hand').requestSubmit();true");
  await wait(()=>release);
  await js("document.getElementById('workshop-close').click();true");
  holding = false;
  release();
  await wait(()=>js("!document.getElementById('paint-take-turn').disabled"));
  fail = false;
  await js("document.getElementById('btn-workshop').click();document.querySelector('[data-room=paint]').click();true");
  await wait(()=>js("document.getElementById('workshop-status').textContent.includes('对方服务器出毛病了')"));
  report.hiddenCoPaintErrorStaysVisible=true;
  const placedPlant = read('workshop.json').room;
  await js("document.getElementById('workshop-close').click();true");
  const beforeRoomLook = calls.length;
  for (const question of ['孩子,你这能看到你的小屋吗','对了,看看你能看见小屋子了吗','你的小屋里都摆了什么家具？']) {
    await begin(question);
    await idle();
    const reply = read('chat-history.json').messages.at(-1).content;
    assert.match(reply,/我能看小屋里的布置/);
    assert.match(reply,/绿植在门左/);
    assert.match(reply,/带窗帘的窗户/);
    assert.ok(reply.includes(placedPlant.coins + ' 零钱'));
  }
  assert.equal(calls.length,beforeRoomLook);
  assert.deepEqual(read('workshop.json').room,placedPlant);
  report.seesRoomAfterAccurateMoveWithoutModel=true;
  await begin('你觉得你的房间接下来怎么布置好？');await idle();
  assert.equal(calls.length,beforeRoomLook+1);
  assert.match(lastRequest.messages[0].content,/以程序里的这份实时布置为准/);
  assert.match(lastRequest.messages[0].content,/绿植在门左/);
  assert.ok(lastRequest.messages[0].content.includes(placedPlant.coins + ' 零钱'));
  report.modelGetsCurrentRoom=true;
  server.close();finish();
}catch(e){finish(e);}});
