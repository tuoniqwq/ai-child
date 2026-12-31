'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,clock,iso}=require('./scenario.cjs');
const {reflectLife,relatedInterest}=require('../core/life');
const web=require('../core/web');
const {registerSound}=require('../ipc/sound');
const {hearClip}=require('../core/system-sound');
const model=value=>({hasUsable:()=>true,chat:async()=>({reply:typeof value==='string'?value:JSON.stringify(value)})});

test('独处明确沉默时不退回主动闲聊，不把控制词存成兴趣或目标依据',async t=>{
  const {s}=fixture(t);
  let goals=0;
  s.onGoalActivity=()=>goals++;
  const previous={time:iso(-24),text:'月相',count:2};
  s.emotion.life={interest:previous};
  const next=await reflectLife(s,model({thought:'“SILENT”',interest:'SILENT',mood:'**SILENT**',
    growth:'null',view:'SILENT',why:'我看过星空',direction:'开始',aim:'望远镜',motive:'「SILENT」',
    question:'SILENT',focus:'lamp',next:'SILENT'}),clock);
  const life=s.emotion.life;
  assert.deepEqual(life.interest,previous);
  for(const k of ['thought','mood','growth','opinions','pursuit','question','focus'])assert.equal(life[k],undefined,k);
  assert.equal(goals,0);
  assert.equal(next,'skip');
  assert.equal(life.emptyChecks.interest.count,s.emotion.totalMessages);
});
test('独处整条沉默只跳过本轮，讨论这个词的原话仍可记下',async t=>{
  const {s}=fixture(t);
  assert.equal(await reflectLife(s,model('「SILENT。」'),clock),'skip');
  t.mock.timers.tick(3600000);
  const thought='SILENT 是刚看到的一个词。';
  await reflectLife(s,model({thought,next:'chat'}),new Date());
  assert.equal(s.emotion.life.thought.text,thought);
});
test('想安静时仍能记下真实念头，但不再额外选题、联网或发消息',async t=>{
  const {s}=fixture(t),calls=[];
  const brain={hasUsable:()=>true,chat:async(_m,_p,opts)=>{
    calls.push(opts.task);
    return {reply:JSON.stringify({thought:'想听雨落在叶子上。',next:'「SILENT」'})};
  }};
  const loop=require('../core/proactive').startProactive(s,brain,()=>calls.push('发消息'),()=>{},{
    live:(at,idle)=>reflectLife(s,brain,at,idle),tryWebCue:()=>calls.push('联网'),planContact:()=>calls.push('选题')
  });
  t.after(()=>loop.stop());
  assert.match(await loop.tickNow(),/安静/);
  assert.deepEqual(calls,['diary']);
  assert.equal(s.emotion.life.thought.text,'想听雨落在叶子上。');
});
test('已经放下的兴趣仍可回忆，但要注明原来的决定',t=>{
  const {s}=fixture(t);
  s.emotion.life={interests:[{time:iso(-48),text:'候鸟迁徙',rested:true}]};
  assert.match(relatedInterest(s,'又见到候鸟啦',clock),/放下.*候鸟迁徙/);
  s.emotion.life.interests[0].rested=false;
  assert.doesNotMatch(relatedInterest(s,'又见到候鸟啦',clock),/放下/);
});

function webCase(t,read,answer=opts=>opts.cancelId) {
  const {s}=fixture(t),feedback=[],notes=[],asks=[];
  s.skills={result:(...args)=>feedback.push(args)};
  s.settings.web.allowedDomains=['example.org'];
  const file=require.resolve('../ipc/web'),old=require.cache[file];
  t.mock.method(web,'readPage',read);
  delete require.cache[file];
  t.after(()=>{if(old)require.cache[file]=old;else delete require.cache[file];});
  const api=require(file).createWeb({store:s,askBox:async opts=>{asks.push(opts);return {response:answer(opts)};},
    notifyNote:line=>notes.push(line)});
  return {s,feedback,notes,asks,run:api.collectWebSections};
}
test('同一句话末尾撤回访问，已允许网站也不打开，正常的阅读邀请仍能读',async t=>{
  const got=[],url='https://example.org/river';
  const {run,asks}=webCase(t,async u=>{got.push(u);return {ok:true,title:'河岸',text:'河边有树'};});
  for(const suffix of ['，算了不看了','，算了还是不读了','，还是先不看了','，还是算了',' 算了吧','，算了，不用了','，先不读了','\n取消访问','，先不打开','，还是不看了。']){
    await run('帮我打开 '+url+suffix);
    assert.deepEqual(got,[],suffix);
  }
  assert.equal(asks.length,0);
  await run('你能不能打开 '+url+'，看看小鸟？');
  assert.deepEqual(got,[url]);
  assert.equal(web.deniesWeb('帮我查一下天气，还是算了吧'),true);
});
test('拒绝访问或不同意跳转不能算孩子练习失败，实际读取失败仍计一次',async t=>{
  const got=[];
  const {run,feedback,notes}=webCase(t,async (url,options)=>{
    got.push(url);
    if(url.endsWith('/redirect'))assert.equal(await options.allowRedirectHost('example.net'),false);
    return {ok:false,reason:'模拟网页未取得正文'};
  });
  await run('打开 https://example.net/start');
  await run('打开 https://example.org/redirect');
  assert.deepEqual(got,['https://example.org/redirect']);
  assert.deepEqual(feedback,[]);
  assert.doesNotMatch(notes.join(' '),/没读成|打不开|对方不让抓/);
  await run('打开 https://example.org/error');
  assert.deepEqual(feedback,[['web',false]]);
});
test('授权名单已满时仍可单次访问，并告知没有永久记住该网站',async t=>{
  const {run,s,asks,notes}=webCase(t,async()=>({ok:true,title:'云',text:'白云'}),()=>0);
  s.settings.web.allowedDomains=Array.from({length:100},(_,i)=>'site'+i+'.example.org');
  const result=await run('打开 https://example.net/sky');
  assert.equal(result.length,1);
  assert.equal(s.settings.web.allowedDomains.length,100);
  assert.match(asks[0].detail+notes.join(' '),/已满|上限/);
});

function audioCase(t) {
  const {s}=fixture(t),handlers={},win=new (require('node:events').EventEmitter)();
  const frame={url:require('node:url').pathToFileURL(require('node:path').resolve(__dirname,'../renderer/index.html')).href};
  let minimized=false,permission,interrupt;
  Object.assign(win,{isVisible:()=>true,isMinimized:()=>minimized,isDestroyed:()=>false,webContents:{mainFrame:frame}});
  const brain={isUsable:()=>true,chat:async()=>{interrupt?.();return {reply:'模拟声音'};}};
  registerSound({store:s,getWin:()=>win,session:{setDisplayMediaRequestHandler(fn){permission=fn;}},
    handleIPC:(key,fn)=>{handlers[key]=fn;},brain,dialog:{showMessageBox:async()=>({response:0})}});
  return {s,win,frame,permission,handlers,minimize(){minimized=true;},during(fn){interrupt=fn;}};
}
test('电脑声音仅向可见且未最小化的聊天主页面开放',t=>{
  const x=audioCase(t);
  const ask=(over={})=>{let answer;x.permission({frame:x.frame,userGesture:true,audioRequested:true,...over},v=>answer=v);return answer;};
  assert.equal(ask().audio,'loopback');
  assert.equal(ask({userGesture:false}),null);
  assert.equal(ask({frame:{...x.frame}}),null);
  x.minimize();
  assert.equal(ask(),null);
});
test('声音发出后若窗口隐藏、切换模型或锁定，旧结果不再显示，也不误报未发送',async t=>{
  const x=audioCase(t);
  for(const fn of [()=>x.win.emit('hide'),()=>x.win.emit('minimize'),()=>x.s.settings.providers[0].model='new',()=>x.s.locked=true]){
    x.during(fn);
    await assert.rejects(x.handlers['sound-clip']({},new Int16Array(128000)),/已发送.*未显示|已发送.*丢弃/);
    assert.deepEqual(x.win.eventNames(),[]);
  }
});
test('声音模型空白回复不能冒充识别成功',async t=>{
  const {s}=fixture(t);
  await assert.rejects(hearClip(s,{isUsable:()=>true,chat:async()=>({reply:'  '})},new Int16Array(128000),()=>true),/有效|空白/);
});

test('启动自检不动同名的旧文件，写入失败时明确提示临时目录不可用',t=>{
  const {s}=fixture(t),fs=require('node:fs'),path=require('node:path');
  const {checkHealth}=require('../core/health');
  t.mock.method(require('node:os'),'tmpdir',()=>s.dir);
  const old=path.join(s.dir,'.ai-child-health-'+process.pid);
  fs.writeFileSync(old,'已有内容');
  const before=fs.readdirSync(s.dir);
  assert.deepEqual(checkHealth(s,{statfs:()=>({bavail:300,bsize:1048576})}),[]);
  assert.deepEqual(fs.readdirSync(s.dir),before);
  assert.equal(fs.readFileSync(old,'utf8'),'已有内容');
  t.mock.method(fs,'writeFileSync',()=>{throw Error('模拟磁盘已满');});
  assert.match(checkHealth(s).join(' '),/临时目录/);
});
test('系统存储报错时仍提醒明文保存，但不把底层异常原文发给窗口或日志',()=>{
  const seen=[],token='模拟测试内容';
  const electron={
    safeStorage:{isEncryptionAvailable:()=>true,encryptString(){throw Error('模拟系统异常'+token);}},
    BrowserWindow:{getAllWindows:()=>[{isDestroyed:()=>false,webContents:{send:(_channel,text)=>seen.push(text)}}]}
  };
  const context={module:{},console:{log:line=>seen.push(line)},require:name=>{assert.equal(name,'electron');return electron;}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../core/secure'),'utf8'),context);
  const api=context.module.exports;
  let saves=0;
  api.bindStore({settings:{},saveSettings(){saves++;}});
  assert.equal(api.encrypt(token),token);
  api.encrypt(token);
  assert.equal(saves,1);
  assert.equal(seen.length,2);
  for(const line of seen){
    assert.match(line,/明文/);
    assert.ok(!line.includes(token));
  }
});
