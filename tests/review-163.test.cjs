'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {localOnlyRequest}=require('../core/fileaccess');
const {Brain}=require('../core/brain');
const {SkillBook}=require('../core/skills');
const {starters}=require('../core/skill-library');
const intent=require('../core/intent');
const web=require('../core/web');

function setup() {
  const store={
    settings:{active:'a',providers:['a','b'].map(id=>({id,name:id,baseUrl:'http://localhost/'+id,model:'test'})),
      routes:{chat:['b']},intent:{reminder:true},comfort:{enabled:true,budget:50000},quiet:{enabled:false},
      proactive:true,web:{enabled:true,allowedDomains:['example.org'],autonomous:true,maxAutonomousPerDay:3}},
    getProvider(id){return this.settings.providers.find(p=>p.id===id);},
    isUsableProvider(p){return !!p && !p.disabled;},
    getApiKey(){return '';},saveEmotion(){},saveUsage(){},emotion:{},usage:{days:{}},history:{messages:[]}
  };
  return {store,brain:new Brain(store)};
}
test('智能判断、旧版提醒解析和联网判断只发给日常聊天允许的服务商',async t=>{
  const {store,brain}=setup(),urls=[];
  t.mock.method(global,'fetch',async url=>{
    urls.push(url);
    return Response.json({choices:[{message:{content:'{"action":"chat","need":false,"isReminder":false}'}}]});
  });
  const run=async()=>{
    await intent.assess(store,brain,'我明天去看海');
    await require('../core/reminders').parseReminder(brain,'我明天去看海').catch(()=>{});
    await require('../ipc/web').createWeb({store,brain,notifyNote(){}}).collectWebSections('查一下天气');
  };
  await run();
  assert.deepEqual(urls,Array(3).fill('http://localhost/b/chat/completions'));
  store.settings.providers[1].disabled=true;
  await run();assert.equal(urls.length,3);
});
test('表情标记不占断流缓冲，短回复重试只交付成功的那一次',async t=>{
  const {brain}=setup(),chunks=[];
  const content=['[face:angry]等一','[face:idle]我改主意了。'];
  t.mock.method(global,'fetch',async()=>{
    const text=content.shift();
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n'+(content.length?'':'data: [DONE]\n\n'));
  });
  const result=await brain.chatStream([{role:'user',content:'你想去吗？'}],null,c=>chunks.push(c),{task:'chat',inlineExpression:true});
  assert.equal(result.reply,'[face:idle]我改主意了。');
  assert.deepEqual(chunks,[result.reply]);
  assert.equal(brain.health.entry('b').count,2);
});

test('只有表情时至多补试一次，带结束标记的单个方括号仍是正文',async t=>{
  const {brain}=setup(),chunks=[];
  let requests=0;
  t.mock.method(global,'fetch',async()=>{
    requests++;
    return Response.json({choices:[{message:{content:requests<=2?'[face:idle]':'['}}]});
  });
  const send=()=>brain.chatStream([{role:'user',content:'随便说点什么'}],null,c=>chunks.push(c),{task:'chat',inlineExpression:true});
  await assert.rejects(send(),/没有收到回复正文/);
  assert.equal(requests,2);
  assert.deepEqual(chunks,[]);
  assert.equal((await send()).reply,'[');
  assert.equal(requests,3);
});

test('空回复和断流重试分别记账，不重复统计最后一次成功',async t=>{
  const {brain}=setup();
  const content=['','半句','说完了'];
  t.mock.method(global,'fetch',async()=>{
    const text=content.shift();
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n'+(content.length?'':'data: [DONE]\n\n'));
  });
  const messages=Array.from({length:24},(_,i)=>({role:i%2?'user':'assistant',content:'测试'+i}));
  const result=await brain.chatStream(messages,null,()=>{},{task:'chat'});
  assert.equal(result.reply,'说完了');
  const {count,success,unknown}=brain.health.entry('b');
  assert.deepEqual([count,success,unknown],[3,1,3]);
});
test('联网请求区分能不能和否定语，拒绝优先',()=>{
  for(const s of ['能不能上网查查天气','你能不能查一下今天的天气','能不能搜索今晚的新闻']) {
    assert.equal(localOnlyRequest(s),false,s);
    assert.equal(web.looksLikeWebAsk(s),true,s);
  }
  for(const s of ['不要浏览','这个链接不用看','先别看这个链接','能不能不要联网','不能打开','禁止访问'])
    assert.equal(web.deniesWeb(s+' https://example.org/a'),true,s);
  assert.equal(localOnlyRequest('能不能发给模型'),true);
});
test('只贴链接先确认，拒绝和取消不读取，中文后文不进入地址',async t=>{
  const {store}=setup(),read=[],asked=[];
  let consent=false;
  t.mock.method(web,'readPage',async url=>{read.push(url);return {ok:false,reason:'模拟'};});
  const name=require.resolve('../ipc/web');
  const cached=require.cache[name];delete require.cache[name];
  t.after(()=>{if(cached) require.cache[name]=cached;else delete require.cache[name];});
  const run=require(name).createWeb({store,brain:{chat:async()=>({reply:'{"need":false}'})},
    askBox:async opts=>{asked.push(opts);return {response:consent?0:opts.cancelId};},notifyNote(){}}).collectWebSections;
  const url='https://example.org/a?q=1&b=二';
  await run('先别看这个链接 '+url);
  assert.equal(asked.length,0);
  await run(url);
  assert.equal(asked.length,1);assert.equal(read.length,0);
  consent=true;
  for(const ending of ['撤销吧','不需要了','算了吧，谢谢','取消吧','先别读了，谢谢',
      '不读了，谢谢','算了不读了，谢谢','取消访问吧，谢谢','取消这次读取','不打开了，多谢']){
    await run('请读一下 '+url+'，'+ending);
    assert.equal(read.length,0,ending);
    assert.equal(asked.length,1,ending);
  }
  await run(url);await run('请读一下 '+url+'，告诉我重点。');
  assert.deepEqual(read,[new URL(url).href,new URL(url).href]);
  await run('打开 https://example.org/wiki/Bird_(film)。');
  assert.equal(read.at(-1),'https://example.org/wiki/Bird_(film)');
  assert.equal(asked.length,2);
});
test('聊天插入中止研究不标失败，真正的搜索失败仍保留手动重试',async t=>{
  const {store}=setup();
  let cancel=true,finish=[],started;
  const ready=new Promise(resolve=>started=resolve);
  t.mock.method(web,'searchWeb',async(_,cfg)=>{
    started();
    if(cancel) await new Promise(resolve=>cfg.signal.addEventListener('abort',resolve,{once:true}));
    return {ok:false,reason:'模拟失败'};
  });
  const name=require.resolve('../ipc/web'),cached=require.cache[name];delete require.cache[name];
  t.after(()=>{if(cached) require.cache[name]=cached;else delete require.cache[name];});
  const service=require(name).createWeb({store,notifyNote(){}});
  const plan={query:'海鸥',active:()=>true,finish:v=>finish.push(v)};
  const pending=service.tryAutonomousWeb(new Date(),plan);
  await ready;service.cancelAutonomous();await pending;
  assert.deepEqual(finish,[]);
  cancel=false;
  await service.tryAutonomousWeb(new Date(Date.now()+3610000),plan);
  assert.deepEqual(finish,[null]);
});
test('讨论睡前故事不写入新章节，明确续讲仍可接上原文',()=>{
  const book=new SkillBook({_load:(_f,v)=>v,_save(){},history:{messages:[]},emotion:{}});
  book.save(starters[0]);
  const first='小兔子去森林里找月亮。'.repeat(8);
  book.finish(book.select('请讲一个睡前故事'),first);
  for(const text of ['昨天的睡前故事真好听','睡前故事可以再短一点','我想讨论一下睡前故事','昨天讲个故事哄我睡着了']){
    const selected=book.select(text);
    assert.ok(!selected.some(s=>s.serial),text);
    book.finish(selected,'谢谢你喜欢昨天的故事呀！'.repeat(6));
  }
  assert.equal(book.select('接着讲')[0].chapter,first);
});
