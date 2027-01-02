const test=require('node:test');
const assert=require('node:assert/strict');
const {Brain}=require('../core/brain');
const {orderFor,normalizeRoutes}=require('../core/provider-routing');
const {createRecipients}=require('../core/recipients');
const {normalizeSettings}=require('../core/providers');

function setup(){
  const store={
    settings:{active:'b',providers:['a','b','c'].map(id=>({id,name:id,baseUrl:'http://localhost/'+id,model:'model-'+id})),
      routes:{global:['b','c','a'],chat:['c','b'],memory:['a'],proactive:['a','b'],diary:['c','a'],pixel:['a','c']}},
    getProvider(id){return this.settings.providers.find(p=>p.id===id);},
    isUsableProvider(p){return !!p && !p.disabled;},
    getApiKey(){return '';}
  };
  return {store,brain:new Brain(store)};
}
test('旧设置仍首选原默认服务商，独立顺序排除停用、重复和无效项',()=>{
  const {store}=setup(),s=store.settings;
  const legacy={...s,routes:undefined};
  assert.deepEqual(orderFor(legacy,'chat'),['b','a','c']);
  assert.deepEqual(orderFor(s),['b','c','a']);
  assert.deepEqual(orderFor(s,'chat'),['c','b']);
  assert.deepEqual(orderFor(s,'memory'),['a']);
  assert.deepEqual(orderFor(s,'proactive'),['a','b']);
  assert.deepEqual(orderFor(s,'diary'),['c','a']);
  assert.deepEqual(normalizeRoutes({pixel:['c','bad','c',null,'b'],bad:['a']},s.providers),{pixel:['c','b']});
  s.providers[2].disabled=true;
  assert.deepEqual(orderFor(normalizeSettings(s),'chat'),['b']);
  assert.deepEqual(orderFor(s),['b','a']);
  assert.equal(createRecipients(store).pixelProvider().id,'a');
  assert.equal(createRecipients(store).pixelProvider({target:{providerId:'b'}}).id,'b');
  assert.equal(createRecipients(store).visionTarget({visionProviderId:'c'}),null);
});
test('模型列表兼容字符串和对象，去重并过滤不能保存的模型名',async t=>{
  const {brain}=setup();
  let response;
  t.mock.method(global,'fetch',async()=>Response.json(response));
  const list=()=>brain.listModels('http://localhost/v1','');
  for(response of [{models:['a',' b ','a']},{data:[{id:' b '},{name:'a'},{id:{}},{id:' '},null,{id:'c'.repeat(101)}]},['a','b']])
    assert.deepEqual(await list(),['a','b']);
});

test('调早系统时间后，限流冷却不被多延长一个小时，原优先级仍会恢复',t=>{
  const {brain}=setup();
  let now=8000000;
  t.mock.method(Date,'now',()=>now);
  for(let i=0;i<2;i++)brain.health.record(brain.health.entry('c'),now,Error('HTTP 429'));
  now-=3600000;
  assert.equal(brain.firstAvailable('chat'),'b');
  assert.ok(brain.health.snapshot().find(row=>row.id==='c').until<=now+120000);
  now+=120000;
  assert.equal(brain.firstAvailable('chat'),'c');
});

test('失败两次进入冷却，正常请求到期回试；统计不保留错误正文或服务地址',async t=>{
  const {brain}=setup();
  let now=1000000;
  t.mock.method(Date,'now',()=>now);
  const calls=[];
  let down=true;
  brain._request=async id=>{
    calls.push(id);now+=40;
    if(id==='c' && down) throw Error('HTTP 429 不可展示的私有错误');
    brain._emitUsage(id,{}, {total_tokens:45},0,0);
    return 'ok';
  };
  const ask=()=>brain.chat([],null,{task:'chat'});
  for(let i=0;i<3;i++) assert.equal((await ask()).provider,'b');
  assert.deepEqual(calls,['c','b','c','b','b']);
  const rows=brain.health.snapshot(),c=rows.find(r=>r.id==='c'),b=rows.find(r=>r.id==='b');
  assert.doesNotMatch(JSON.stringify(rows),/localhost|私有错误/);
  assert.equal(c.average,40);assert.equal(c.success,0);assert.equal(c.count,2);
  assert.match(c.reason,/限流/);assert.ok(c.until>now);
  assert.equal(b.tokens,135);assert.equal(b.success,3);
  now=c.until;down=false;
  assert.equal((await ask()).provider,'c');
  assert.equal(brain.health.entry('c').until,0);
  assert.equal(brain.health.entry('c').streak,0);
  assert.equal(calls.length,6);
});
test('文件、图片和单独指定服务只用指定接收方，流式输出和用户取消禁止切换',async()=>{
  const {brain}=setup();
  const calls=[];
  brain._request=async(id,rows,suffix,stream,push)=>{
    calls.push(id);
    if(stream) push('已输出的一部分');
    throw Error('HTTP 503');
  };
  for(let i=0;i<3;i++) await assert.rejects(brain.chat([],null,{task:'chat',providerId:'a',onlyPreferred:true}),/503/);
  assert.deepEqual(calls,['a','a','a']);
  await assert.rejects(brain.chatStream([],null,()=>{},{task:'chat'}),/503/);
  assert.deepEqual(calls,['a','a','a','c']);
  const ctrl=new AbortController();
  brain._request=async id=>{calls.push(id);ctrl.abort();throw Error('aborted');};
  await assert.rejects(brain.chat([],null,{task:'chat',signal:ctrl.signal}),/aborted/);
  assert.deepEqual(calls,['a','a','a','c','c']);
  assert.equal(brain.health.entry('c').count,1);
});
test('备用像素画请求也必须通过当天次数检查，首选成功时不读取备用钥匙',async()=>{
  const {brain}=setup(),tried=[],checked=[];
  brain.isUsable=id=>{checked.push(id);return true;};
  brain._request=async id=>{tried.push(id);return 'ok';};
  await brain.chat([],null,{task:'pixel'});
  assert.deepEqual(checked,['a']);
  brain._request=async id=>{tried.push(id);throw Error('HTTP 500');};
  await assert.rejects(brain.chat([],null,{task:'pixel',beforeFallback:()=>{throw Error('尝试次数已用完');}}),/次数/);
  assert.deepEqual(tried,['a','a']);
  assert.equal(brain.health.entry('c').count,0);
});
test('冷却中的单一服务商可以重试，认证更换后清空旧状态，配置变动终止旧请求',async()=>{
  const {store,brain}=setup(),calls=[];
  brain._request=async id=>{calls.push(id);throw Error('HTTP 402');};
  for(let i=0;i<3;i++) await assert.rejects(brain.chat([],null,{task:'memory'}),/402/);
  assert.deepEqual(calls,['a','a','a']);
  assert.match(brain.health.entry('a').reason,/余额/);
  const old=structuredClone(store.settings);
  store.getProvider('a').apiKey='changed';
  brain.health.changed(old);
  assert.equal(brain.health.entry('a').count,0);
  brain._request=async id=>{calls.push(id);store.settings={...store.settings};throw Error('HTTP 500');};
  await assert.rejects(brain.chat([],null,{task:'chat'}),/设置已改变/);
  assert.deepEqual(calls,['a','a','a','c']);
});
