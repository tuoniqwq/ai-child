const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatQueue } = require('../core/chat-queue');
const { createChatCommands } = require('../core/chat-commands');
const { createRecipients } = require('../core/recipients');
const { createSettings, reusableProviderKey } = require('../core/settings');
const { MemoryStore } = require('../core/memory');
const { recallFacts, tokenize, RECALL_SCAN_CHARS } = require('../core/prompt');
const { createChat } = require('../ipc/chat');

function fixture() {
  return Object.assign(Object.create(MemoryStore.prototype), {
    settings:{
      active:'one', providers:[{id:'one', name:'测试', baseUrl:'http://localhost:9999/v1', model:'mock', apiKey:'fixture-only'}],
      fileAccess:{enabled:true, allowedDirs:[], autonomousDirs:[]}, image:{enabled:true,vision:true},
      prompt:{}, web:{provider:'bing',allowedDomains:[]}, pet:{enabled:false}, backup:{}
    },
    emotion:{}, persona:{name:'小叶'}, history:{messages:[]}, reminders:{items:[]}
  });
}

test('每个实例串行发送，上轮失败不会卡住下一轮或其他实例', async () => {
  const first = createChatQueue({},()=>[]), second = createChatQueue({},()=>[]);
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const events = [];
  const broken = first.enqueue(async()=>{events.push('开始'); await gate; throw Error('断流');});
  const next = first.enqueue(()=>events.push('下一轮'));
  await second.enqueue(()=>events.push('独立实例'));
  assert.deepEqual(events,['开始','独立实例']);
  release();
  await assert.rejects(broken,/断流/);
  await next;
  assert.equal(events.at(-1),'下一轮');
});

test('导入先等在途聊天、提醒和连续写盘，失败后恢复接收消息', async () => {
  const store = {}, queue = createChatQueue(store,()=>[]);
  const events = [];
  let release;
  const delayed = new Promise(resolve=>{release=resolve;});
  const chat = queue.enqueue(()=>{
    queue.trackReminder(delayed.then(()=>{
      events.push('提醒');
      store.chatWrites=Promise.resolve().then(()=>{
        events.push('写盘');
        store.chatWrites=Promise.resolve().then(()=>{events.push('补写');delete store.chatWrites;});
      });
    }));
  });
  const attempt = queue.withImportGate(()=>{events.push('导入'); throw Error('导入失败');});
  assert.throws(()=>queue.enqueue(()=>{}),/正在导入/);
  assert.equal((await queue.withImportGate(()=>{})).ok,false);
  await chat;
  assert.deepEqual(events,[]);
  release();
  await assert.rejects(attempt,/导入失败/);
  assert.deepEqual(events,['提醒','写盘','补写','导入']);
  assert.equal(queue.importing,false);
  assert.equal(await queue.enqueue(()=>42),42);
  store.locked=true;
  await assert.rejects(queue.enqueue(()=>{}),/记忆正在切换/);
});

test('接收方每轮重读，普通聊天和附件请求只受各自相关的设置影响',()=>{
  const store=fixture(), recipients=createRecipients(store);
  const snapshot=()=>[recipients.fileRoute(),recipients.retryScope({}),
    recipients.retryScope({hasAttachment:true}),recipients.retryScope({decoded:true})];
  const before=snapshot();
  assert.doesNotMatch(JSON.stringify(before),/fixture-only/);
  store.settings.fileAccess.maxKB=200;
  const attachment=snapshot();
  assert.deepEqual(before.map((v,i)=>v!==attachment[i]),[false,false,true,false]);
  store.settings.image.visionModel='another-vision';
  const vision=snapshot();
  assert.deepEqual(attachment.map((v,i)=>v!==vision[i]),[false,false,false,true]);
  store.settings.providers[0].baseUrl='http://localhost:9988/v1';
  assert.ok(snapshot().every((v,i)=>v!==vision[i]));
});

test('设置保存失败时旧对象和授权原样保留，给界面的配置不带钥匙',()=>{
  const store=fixture(), previous=store.settings, original=JSON.stringify(previous);
  const settings=createSettings(store,createRecipients(store),()=>null);
  const view=settings.publicSettings();
  assert.equal(view.providers[0].apiKey,'');
  assert.doesNotMatch(JSON.stringify(view),/fixture-only/);
  assert.throws(()=>reusableProviderKey(previous.providers[0],'https://other.invalid'),/来源已改变/);
  store.saveSettings=()=>{assert.equal(store.stagingSettings,true);throw Error('模拟写入失败');};
  assert.throws(()=>settings.commitSettings({...view,proactive:true}),/模拟写入失败/);
  assert.equal(store.settings,previous);
  assert.equal(JSON.stringify(previous),original);
  assert.equal(store.stagingSettings,false);
});

test('本地指令和普通附件保持优先顺序，提醒里的画题不会被额外执行',()=>{
  const c=createChatCommands(fixture(),()=>4);
  assert.equal(c.localAnswer('十分钟后提醒我画一只猫').timed.text,'画一只猫');
  assert.deepEqual(c.localAnswer('现在几点了','',true),{});
  assert.equal(c.localAnswer('现在几点了','文件回执',true).localReply,'文件回执');
  assert.equal(c.pairedTasks('画一只猫，十分钟后提醒我喝水').draw,'画一只猫');
  assert.equal(c.attachmentExcerpt({name:'测试.txt',content:'一二三四五'}),'附件《测试.txt》（节选）\n一二三四');
  assert.throws(()=>c.parseTurnInput('长'.repeat(9001)),/9000/);
});

test('保存本地回复失败后重试只重写回复，不重复建提醒或重新调用工具',async()=>{
  const store=fixture(), userItem={archiveId:'turn-1',role:'user',content:'提醒我喝水'};
  store.history.messages.push(userItem);
  let attempts=0, saved=0;
  store.addChatMessage=async(role,content)=>{
    if (++attempts===1) throw Error('模拟写入失败');
    return {role,content};
  };
  const input={
    openUserTurn:async()=>({userItem,clean:userItem.content,timed:{},localProvider:'本机提醒'}),
    saveChatReminder:()=>{saved++;return '已记下';}
  };
  const {sendMessageFlow}=createChat({store,input,requests:{},recipients:{},drawing:{}});
  const delivery={send(){},persisted(item){assert.equal(item.content,'已记下');}};
  const result=await sendMessageFlow('提醒我喝水',delivery);
  assert.equal(result.saveOnly,true);
  const retry={retryText:result.retryText};
  assert.equal((await sendMessageFlow(retry,delivery)).ok,true);
  assert.equal(saved,1);
  assert.equal(attempts,2);
  await assert.rejects(sendMessageFlow(retry,delivery),/旧请求已停止/);
});

test('长短文本的记忆召回与逐词查找一致，重叠片段只计一次，同分保序',()=>{
  const text=Array.from({length:180},(_,i)=>String.fromCharCode(0x4e00+i)).join('');
  const facts=Array.from({length:80},(_,i)=>({content:text.slice(i,i+1+i%13)+'，ABcd，桂花桂花𠮷'}));
  facts.push(facts[1],facts[1],{content:'其他内容'});
  for(const query of [text,'桂花',text+' 𠮷 AB ABCD 桂花',text.repeat(13)+'其他内容','', 'ab'.repeat(90)]){
    const tokens=tokenize(query.slice(0,RECALL_SCAN_CHARS));
    const sorted=facts.map(f=>({f,score:tokens.filter(t=>f.content.toLowerCase().includes(t)).length}))
      .filter(row=>row.score).sort((a,b)=>b.score-a.score).map(row=>row.f);
    for(const limit of [0,1,5,60,100]) {
      const result=recallFacts(facts,query,limit);
      assert.deepEqual(result,sorted.slice(0,limit));
      assert.ok(result.every((f,i)=>f===sorted[i]));
    }
  }
});

test('时间提示优先保留跨天记录，其次补同一天的最近消息，最多六个时间点',()=>{
  const store=fixture();
  const start=new Date(2026,11,25,10);
  store.history.messages=Array.from({length:40},(_,i)=>({
    role:i%2?'assistant':'user',content:'普通消息'+i,
    time:new Date(+start+Math.min(i,3)*86400000+i*60000).toISOString()
  }));
  const messages=store.buildMessages('测试',new Date(2026,11,29));
  const positions=[...messages[0].content.matchAll(/倒数(\d+) /g)].map(m=>Number(m[1]));
  assert.deepEqual(positions,[1,38,39,40,2,3]);
  assert.equal(messages.at(-1).content,'普通消息39');
});
