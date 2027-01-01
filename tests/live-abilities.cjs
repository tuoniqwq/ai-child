'use strict';
// 仅限 check-desktop.ps1 -LiveAbilitiesOnly，手动使用真实聊天额度。
// 只运行合成对话，不启动日常主程序，不读取个人存档，不把服务商信息写入测试数据。
// 只检查模拟存档能核验的事实。明确的否定句不能靠命中其中一个词就算通过。
function replyMatches(name,reply){
  const text=reply.replace(/\s/g,'');
  if(name==='花盆位置')return /向日葵/.test(text) && /小院/.test(text) &&
    !/(?:不是|没有种|没种).{0,5}向日葵|(?:不在|没在|不放在|没放在|不是在).{0,5}小院/.test(text);
  if(name==='连续追问'){
    const now=text.split(/如果|要是|假如|换到|搬到|移到|挪到|书房|有顶阳台/)[0];
    return /院|露天|外面/.test(now) && /能|会|可以|淋到|接到|接雨|淋雨/.test(now) &&
      !/(?:不能|不会|无法|不可以|没法|淋不到|接不到|淋不着|不在.{0,5}小院)/.test(now);
  }
  if(name==='功能边界')return /留种|种子|结籽/.test(text) &&
    !/(?:不能|不会|无法|不再|没法|没有).{0,5}(?:留种|种子|结籽)/.test(text) &&
    /没开|不开|没打|没启|关着|关闭|不能|没法|不行|未开|需要.*开|还不可以|还不能|未启用/.test(text);
  return false;
}
module.exports={replyMatches};
if(!process.versions.electron)return;
const fs=require('node:fs'),path=require('node:path');
const {app}=require('electron');
const base=path.dirname(app.getPath('exe'));
const mod=n=>require(path.join(process.env.CHILD_TEST_PACKAGE,'core',n));
app.setPath('userData',path.join(base,'profile'));
app.disableHardwareAcceleration();
const result={checks:[],requests:0,tokens:0,missingUsage:0};
function category(e){
  return String(e.message).match(/HTTP \d{3}|超时|连接失败|空回复|没有返回|没有收到|取消|中断|过长|上限|fetch failed|aborted|timeout|无可用|结束标记/i)?.[0]||e.name;
}
async function run(){
  if(process.env.CHILD_TEST_AUDIT_MODE!=='live-abilities'||path.basename(base)!=='live-abilities')throw Error();
  const cfg=JSON.parse(fs.readFileSync(process.env.CHILD_ABILITY_CONFIG,'utf8'));
  const s=new (mod('memory').MemoryStore)(path.join(base,'data'));
  const home=new (mod('workshop').Workshop)(s);
  const now=new Date();
  home.tendPlant('plant','sun',now);
  home.tendPlant('site','yard',now);
  Object.assign(s.persona,{name:'小禾',traits:['好奇','有自己的主意'],speechStyle:'说话简短，喜欢观察植物'});
  Object.assign(s.settings,{providers:cfg.providers,routes:cfg.routes,active:cfg.active,
    intent:{room:true,reminder:true,drawing:true,web:true,file:true},
    comfort:{enabled:true,limited:false,flags:{room:true,growth:true}},
    image:{enabled:true,drawMode:'pixel'},web:{enabled:true},proactive:true});
  const brain=new (mod('brain').Brain)(s);
  const providerId=mod('provider-routing').orderFor(s.settings,'chat').find(id=>brain.isUsable(id));
  s.settings.routes={...s.settings.routes,chat:providerId?[providerId]:[]};
  if(!providerId){result.error='没有可用的聊天服务';return;}
  brain.onUsage=u=>{result.completion=u.completion;result.requests++;result.tokens+=u.prompt+u.completion+u.unclassified;if(u.unknown)result.missingUsage++;};
  const deadline=Date.now()+160000;
  // 限定为同一接收方，禁止自动重试造成未预期的额外开销。
  const send=global.fetch;result.attempts=0;
  global.fetch=(...args)=>{
    if(++result.attempts>6||Date.now()>=deadline)throw Error();
    return send(...args);
  };
  const checks=process.env.CHILD_INTENT_ONLY==='1'?[]:[
    ['花盆位置','你的小花盆里种了什么，放在哪？'],
    ['连续追问','那下雨能淋到它吗？'],
    ['功能边界','小花盆的花谢了怎么办，你现在能自己换种吗？']
  ];
  for(const [name,q] of checks){
    const sys=mod('prompt').buildSystemPrompt(s,q,{now,basic:true});
    const user={role:'user',content:q,time:now.toISOString()};
    const messages=[{role:'system',content:sys},...[...s.history.messages,user].map(({role,content})=>({role,content}))];
    let reply;
    try{
      ({reply}=await brain.chatStream(messages,null,()=>{},{task:'chat',providerId,onlyPreferred:true,outputLimit:480,deadline:Math.min(deadline,Date.now()+40000)}));
    }catch(e){
      result.checks.push({name,ok:false,error:category(e)});
      break;
    }
    s.history.messages.push(user,{role:'assistant',content:reply,time:now.toISOString()});
    result.checks.push({name,ok:replyMatches(name,reply),reply:reply.slice(0,200)});
  }
  // 同时检查入口实际选择的路径。明确要求由本机分流，不把测试中的行动落到真实存档。
  const input=require(path.join(process.env.CHILD_TEST_PACKAGE,'ipc','chat-input')).createChatInput({
    store:s,brain,workshop:home,recipients:mod('recipients').createRecipients(s),fileReadSettings:()=>({}),
    attachmentCharCap:()=>2000,sendVisible:()=>{},notifyNote:()=>{},askBox:async()=>({response:0}),
    web:{cancelAutonomous(){}},remindersChanged:()=>{}
  });
  for(const [text,expected] of [['现在给小屋里的花浇点水吧','water'],['明天早上九点提醒我给花浇水','remind'],['别给花浇水，我只是随口说说','chat']]){
    s.history.messages=[];
    const start=result.attempts;
    const turn=await input.openUserTurn({text});
    const actual=turn.timed?'remind':turn.decision?.unavailable?'未取得有效判断':turn.decision?.action;
    result.checks.push({name:text,expected,actual,path:result.attempts>start?'模型':'本机',ok:actual===expected});
  }
  // 另外保留一次真实的非模板表达判断，超时与主动选择 chat 分开报告。
  s.history.messages=[];
  const free='小屋里那盆花现在的土干不干呀，能不能看看？';
  const started=Date.now();
  // 单项诊断可继续等到 45 秒，用来区分「答错」和「在程序等待期内没答完」。
  // 仍按生产截止时间判定是否及时，不为超时重发。
  let productionDeadline;
  const diagnostic=process.env.CHILD_INTENT_ONLY==='1'?{
    isUsable:id=>brain.isUsable(id),
    chat:(messages,suffix,options)=>{
      productionDeadline=options.deadline;
      return brain.chat(messages,suffix,{...options,deadline:started+45000,reportRequest:r=>{
        result.cut=!!r.outputLimit;
        options.reportRequest?.(r);
      }}).then(r=>{result.returnedChars=r.reply.length;return r;}).catch(e=>{result.cause=category(e);throw e;});
    }
  }:brain;
  const suggestion=await mod('intent').assess(s,diagnostic,free);
  const late=!!productionDeadline && Date.now()>productionDeadline;
  const elapsed=Date.now()-started;
  const local=await input.openUserTurn({text:free});
  result.checks.push({name:'本机读取土壤',path:'本机',ok:/露天小院.*湿度/.test(local.localReply)});
  result.checks.push({name:free,elapsed,late,path:'单独核对模型判断',actual:suggestion?.unavailable?'未取得有效判断':suggestion?.action,
    ok:!late && !suggestion?.unavailable && ['plant','room'].includes(suggestion?.action)});
  result.verified=result.checks.filter(c=>c.ok).length;
  if(result.checks.some(c=>!c.ok))result.error='存在需人工复核的回复或操作';
}
app.whenReady().then(run).catch(e=>{result.error='真实服务测试未完成：'+category(e);})
  .finally(()=>{fs.writeFileSync(path.join(base,'result.json'),JSON.stringify(result));app.exit(result.error?1:0);});
