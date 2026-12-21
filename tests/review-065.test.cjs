const test=require('node:test');
const assert=require('node:assert/strict');
const intent=require('../core/intent');
const {MemoryStore}=require('../core/memory');
const {proactiveGate}=require('../core/proactive');
const {origin}=require('../core/file-context');
const {listItems}=require('../core/reminders');
const now=new Date(2026,11,31,23,50);
const keys=Object.keys(intent.normalize());

function fixture() {
  return Object.assign(Object.create(MemoryStore.prototype),{
    settings:{active:'a',providers:[{id:'a',name:'原接收方'}],comfort:{enabled:true,budget:10000},
      intent:Object.fromEntries(keys.map(k=>[k,true])),image:{enabled:true},web:{enabled:true}},
    history:{messages:[]},emotion:{},promises:{items:[]},reminders:{items:[]},
    saveReminders(){},saveEmotion(){},savePromises(){}
  });
}
test('十项各自限制模型动作，不能用自定义状态或自由文本替代指令',()=>{
  const actions=['remind','draw','search','file','remember','pause','promise','clock','room'];
  assert.equal(keys.length,10);
  actions.forEach((action,i)=>{
    const reply=JSON.stringify({action});
    assert.equal(intent.decode(reply,[keys[i]]).action,action);
    assert.equal(intent.decode(reply,keys.filter(k=>k!==keys[i])),null);
  });
  assert.equal(intent.decode('{"action":"chat","tone":"tired"}',[]).tone,'');
  assert.equal(intent.decode('{"action":"chat","tone":"任意内容"}',keys).tone,'');
  assert.equal(intent.decode('{"action":"delete"}',keys),null);
  assert.equal(intent.decode('{"action":"draw","text":["x"]}',keys),null);
  assert.equal(intent.decode('{"action":"file","text":"a\\nb"}',keys),null);
  assert.ok(!intent.normalize({file:'true'}).file);
});

test('只判断一次，绑定当前服务商，附件及关联回复均不进判断，切换设置后丢弃旧建议',async()=>{
  const s=fixture();
  s.history.messages=[{role:'user',content:'读\n\n附件《样本.txt》\n模拟正文',textLength:1},
    {role:'assistant',content:'模拟解读',fileOrigin:origin('a')}];
  let calls=0,checked=false;
  const brain={isUsable:()=>true,chat:async(messages,suffix,options)=>{
    calls++;
    assert.equal(options.providerId,'a');
    assert.ok(options.onlyPreferred && options.canContinue());
    assert.equal(options.extra.key,'intent');
    assert.doesNotMatch(JSON.stringify(messages),/模拟正文|模拟解读/);
    s.settings={...s.settings,active:'b'};
    assert.ok(!options.canContinue());
    checked=true;
    return {reply:'{"action":"draw","text":"星星"}'};
  }};
  assert.equal(await intent.assess(s,brain,'只在本地处理这份文件'),null);
  assert.equal(calls,0);
  assert.equal(await intent.assess(s,brain,'瞧瞧上个文档'),null);
  assert.equal(calls,1);
  assert.ok(checked);
  s.settings.comfort.enabled=false;
  assert.equal(await intent.assess(s,brain,'现在读'),null);
  assert.equal(calls,1);
});

test('禁止跨服务商重发文件、猜文件名、私自联网或杜撰记忆',()=>{
  const s=fixture();
  s.history.messages=[{role:'user',content:'读\n\n附件《样本.txt》\n模拟正文',textLength:1},
    {role:'assistant',content:'回复',fileOrigin:origin('a')}];
  const propose=(action,text,route='a')=>intent.propose(s,{action,text},'不要上网，重读刚才的附件',route,now);
  assert.equal(propose('file','').attachment.content,'模拟正文');
  assert.ok(!propose('file','','b').attachment);
  assert.ok(!propose('file','其他.txt').filename);
  assert.ok(!propose('search','花朵').web);
  assert.ok(!propose('remember','未说过的事').confirm);
});

test('多条同名、确认时内容已变和落盘失败都不改原提醒',()=>{
  const s=fixture(), p={action:'change',text:'喝水',when:'20分钟后'};
  const propose=()=>intent.propose(s,p,'',null,now);
  const r=s.addReminder({text:'喝水',dueAt:'',untimed:true});
  const old=propose();
  r.dueAt=new Date(+now+60000).toISOString();
  assert.match(intent.apply(s,null,p,old,now),/没有改动/);
  const plan=propose();
  assert.equal(plan.due.getFullYear(),2027);
  s.saveReminders=()=>{throw Error('模拟保存失败')};
  assert.throws(()=>intent.apply(s,null,p,plan,now),/模拟保存失败/);
  assert.equal(s.reminders.items[0],r);
  s.reminders.items.push({...r,id:'another'});
  assert.ok(!propose().confirm);
  assert.equal(listItems(s).length,2);
  for (const invalid of ['昨天','2027-02-29 08:00','2026-12-31 12:00','0分钟后','2027-01-01 25:00'])
    assert.equal(intent.dueTime(invalid,now),null);
});

test('临时不打扰跨午夜自动解除，不改变原有主动联系开关',()=>{
  const s=fixture(), p={action:'pause',text:''};
  s.settings.proactive=true;
  intent.apply(s,null,p,intent.propose(s,p,'',null,now),now);
  assert.equal(proactiveGate(s,now,[true]).ask,false);
  assert.equal(proactiveGate(s,new Date(2027,0,1),[true]).ask,true);
  assert.equal(s.settings.proactive,true);
});
