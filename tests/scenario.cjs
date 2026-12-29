'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {MemoryStore}=require('../core/memory'), {Workshop}=require('../core/workshop');
const {Brain}=require('../core/brain');
const {createChatCommands}=require('../core/chat-commands');
const clock=new Date(2026,11,30,14,0);
const at=h=>new Date(+clock+h*3600000);
const iso=h=>at(h).toISOString();
const quiet=()=>{};

function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now:+clock});
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-check-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.ok(path.basename(dir).startsWith('child-check-') && !fs.lstatSync(dir).isSymbolicLink());
    assert.equal(fs.realpathSync(dir),dir);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const s=new MemoryStore(dir);
  Object.assign(s.settings,{active:'fake',providers:[{id:'fake',baseUrl:'http://127.0.0.1:1/v1',model:'fixture'}],
    routes:{},reflectEvery:5,proactive:true,quiet:{enabled:false},web:{enabled:true,autonomous:true,maxAutonomousPerDay:5},
    comfort:{enabled:true,limited:false,flags:{room:true,growth:true,interest:true,mood:true,thought:true,outreach:true}}});
  Object.assign(s.emotion,{totalMessages:7,lastInteraction:iso(-3)});
  s.history.messages=[{role:'user',content:'想看看鸟儿怎么飞',time:iso(-3)}];
  const home=new Workshop(s);
  return {s,home,ask:q=>createChatCommands(s,()=>3000,home).localAnswer(q).localReply};
}
// 保留服务商选择、预算预留、降级、请求裁剪和响应解析，只替换网络边界。
function offline(t,s,reply,usage) {
  const calls=[];
  t.mock.method(global,'fetch',async(_url,opt)=>{
    calls.push(JSON.parse(opt.body));
    const value=typeof reply==='function'?reply(calls.at(-1)):reply;
    return Response.json({choices:[{message:{content:JSON.stringify(value)}}],usage});
  });
  return {brain:new Brain(s),calls};
}
function searchStub(t,s,brain) {
  const web=require('../core/web'),requests=[],file=require.resolve('../ipc/web'),cached=require.cache[file];
  t.mock.method(web,'searchWeb',async query=>{requests.push(query);return {ok:false,reason:'模拟'};});
  delete require.cache[file];
  t.after(()=>{delete require.cache[file];if(cached)require.cache[file]=cached;});
  return {requests,api:require(file).createWeb({store:s,brain,notifyNote:quiet})};
}
module.exports={clock,at,iso,quiet,fixture,offline,searchStub};
