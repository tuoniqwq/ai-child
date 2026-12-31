'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {MemoryStore}=require('../core/memory');
const {Workshop}=require('../core/workshop');
const {localDateKey}=require('../core/util');
const records=require('../core/continuity');
const growth=require('../core/growth');
const register=require('../ipc/story');
const now=new Date(2025,10,6,12), time=now.toISOString(), day=localDateKey(now);
const tomorrow=new Date(+now+86400000);
const msg=content=>({content,role:'user',time});
function fixture(t) {
  const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'child-thread-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),root);
    assert.equal(fs.realpathSync(dir),dir);
    assert.ok(path.basename(dir).startsWith('child-thread-') && !fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const store=new MemoryStore(dir);
  store.settings.comfort={enabled:true,flags:{growth:true,review:true,interest:true}};
  const home=new Workshop(store);
  return {store,home};
}

test('记忆只关联能核对的对话，更正重启后生效，旧的归纳不会原样回来',async t=>{
  const {store}=fixture(t);
  store.history.messages=[msg('今天我想说，我喜欢红茶。'),{...msg('保密的喜好'),localOnly:true},msg('附件《笔记》\n仅供阅读')];
  const rows=records.evidenceRows(store);
  assert.equal(rows.length,1);
  assert.equal(records.evidence(rows,'保密的喜好'),undefined);
  assert.equal(records.evidence([...rows,...rows],'我喜欢红茶'),undefined);
  store.history.messages=rows;
  store.addFact('喜欢红茶',3,{source:'reflected',evidence:records.evidence(rows,'我喜欢红茶')});
  assert.equal(records.facts(store)[0].excerpt,'我喜欢红茶');
  store._archive(rows);
  store.history.messages=[msg('新的文字')];
  assert.equal(await records.originalQuote(store,records.facts(store)[0]),'我喜欢红茶');
  assert.equal(records.facts(store)[0].excerpt,'');
  store.addProfileNotes(['喜欢红茶']);
  const fix={index:0,old:'喜欢红茶',time:store.memory.facts[0].time,text:'喜欢绿茶'};
  records.correct(store,fix);
  assert.throws(()=>records.correct(store,fix));
  const restored=new MemoryStore(store.dir);
  assert.equal(restored.memory.facts[0].source,'confirmed');
  assert.equal(restored.addFact('喜欢红茶。',4,{source:'reflected'}),'duplicate');
  restored.addProfileNotes(['喜欢红茶']);
  assert.deepEqual(restored.profile.notes,[]);
  assert.equal(restored.memory.facts[0].content,'喜欢绿茶');
  assert.equal(restored.memory.facts[0].evidence,undefined);
});

test('临时续聊从隔天开始，过期、撤回或已送达后不主动提，普通便签不受影响',t=>{
  const {home}=fixture(t);
  home.changeTopic('add',{thread:true,proactive:true,text:'燕子回来了'});
  const first=home.topics()[0],start=new Date(first.created);
  const later=new Date(+start+86400000);
  assert.equal(home.topicCues(start).length,0);
  assert.equal(home.topicCues(later).length,1);
  assert.ok(!home.topicStillAllowed(first.id,new Date(+start+7*86400000)));
  home.changeTopic('done',first.id);
  assert.ok(!home.topicStillAllowed(first.id,later));
  home.changeTopic('reopen',first.id);
  home.changeTopic('pass',first.id);
  assert.equal(home.topicCues(later).length,0);
  home.changeTopic('done',first.id);
  home.changeTopic('reopen',first.id);
  home.changeTopic('offer',first.id);
  assert.equal(home.topicCues(later).length,0);
  home.changeTopic('add',{text:'普通便签',proactive:true});
  assert.equal(home.topicCues().length,1);
  assert.throws(()=>home.changeTopic('add',{text:'只在本机，不要联网',thread:true,proactive:true}));
});

test('画的愿望、承诺、尝试、待交付和完成分开显示',t=>{
  const {store,home}=fixture(t);
  store.addPromises([{text:'画一只海鸥',dueAt:tomorrow.toISOString(),by:'child'}],now);
  const status=()=>records.progress(home,now)[0].status;
  assert.equal(status(),'已约定');
  store.drawingNow={time,subject:'一只海鸥'};
  assert.equal(status(),'正在尝试');
  delete store.drawingNow;
  store.emotion.drawingFailures=[{time,key:require('../core/image').subjectKey('一只海鸥')}];
  assert.equal(status(),'上次尝试未成功');
  store.emotion.undeliveredDrawing={subject:'一只海鸥',started:time,rel:'图片/像素画-1.png'};
  assert.equal(status(),'已画好，待分享');
  store.promises.items[0].done=true;
  assert.equal(status(),'已完成');
});

test('没有依据就留白，只有明确改主意才连接两条看法，不能改写性格',t=>{
  const {store}=fixture(t);
  const before=structuredClone(store.persona);
  function record(n,r){
    const fields={},changes={};
    growth.options(store,['growth'],n,fields);
    growth.update(store,fields,r,changes,n);
    store.emotion.life={...store.emotion.life,...changes};
  }
  record(now,{view:'更喜欢清晨'});
  assert.equal(growth.opinions(store).length,0);
  record(now,{view:'更喜欢清晨',why:'窗外亮得早'});
  record(tomorrow,{view:'最近喜欢傍晚',why:'看见了晚霞',revise:'改主意'});
  assert.equal(growth.opinions(store)[1].before,'更喜欢清晨');
  store.settings.comfort.enabled=false;
  record(new Date(+tomorrow+86400000),{view:'改变',why:'不应写入'});
  assert.equal(growth.opinions(store).length,2);
  assert.deepEqual(store.persona,before);
});

test('独处回顾要单独开启，时间不到或主动留白时没有伪造的感想',t=>{
  const {store,home}=fixture(t);
  const old=new Date(+now-35*86400000).toISOString();
  store.emotion.life={sketches:[{time:old,image:'图片/像素画-不传原图.png'}],opinions:[{time,text:'还没满月',why:'最近'}]};
  let fields={};
  growth.options(store,['growth'],now,fields);
  assert.ok(!fields.revisit);
  require('../core/story').change(home,'settings',{key:'revisit',value:true},now);
  fields={};
  const notes=growth.options(store,['growth'],now,fields);
  assert.ok(fields.revisit);
  assert.match(notes.join(''),/没有附图/);
  assert.doesNotMatch(notes.join(''),/不传原图/);
  const changes={};
  growth.update(store,fields,{revisit:''},changes,now);
  assert.equal(changes.lastRevisit.source,old);
  assert.ok(!changes.revisits);
  const skipped={};
  growth.update(store,fields,{revisit:'「SILENT。」'},skipped,now);
  assert.ok(!skipped.revisits);
  Object.assign(store.emotion.life,changes);
  fields={};growth.options(store,['growth'],tomorrow,fields);
  assert.ok(!fields.revisit);
  const later=new Date(+now+8*86400000);
  fields={};growth.options(store,['growth'],later,fields);
  assert.ok(fields.revisit);
  require('../core/story').change(home,'settings',{key:'revisit',value:false},later);
  const ignored={};growth.update(store,fields,{revisit:'不要写'},ignored,later);
  assert.ok(!ignored.revisits);
});

test('日历按本地日期取聊天和布置，胶囊不读聊天、信件和未到的日期',async t=>{
  const {store,home}=fixture(t);
  store.history.messages=[msg('只在日历里'),{...msg('另一天'),time:tomorrow.toISOString()}];
  store.diary={entries:[{time,date:day,content:'晴天',title:'小时候'},{time:'2999-03-01',content:'未来'}]};
  home.furnishRoom('visit',undefined,now);
  const cells=Array(64).fill(1);
  home.furnishRoom('house',{op:'blocks',cells},now);
  cells[0]=5;
  const calendar=await records.calendar(home,day);
  assert.equal(calendar.history.count,1);
  assert.equal(calendar.history.lines[0].text,'只在日历里');
  assert.equal(calendar.room.blocks[0],1);
  const result=JSON.stringify(await records.capsules(home));
  assert.match(result,/晴天/);
  assert.doesNotMatch(result,/只在日历里|另一天|未来/);
  await assert.rejects(records.calendar(home,'2025-02-29'));
});

test('比较画作与翻看胶囊均要单次授权，限制接收方，允许拒绝或沉默',async t=>{
  const {store,home}=fixture(t);
  const dir=path.join(store.dir,'图片');
  fs.mkdirSync(dir,{recursive:true});
  const [left,right]=[1,2].map(i=>{
    const file='像素画-20250101-01000'+i+'.png';
    fs.copyFileSync(path.join(__dirname,'../assets/tray.png'),path.join(dir,file));
    return '图片/'+file;
  });
  store.settings.providers=[{id:'local',baseUrl:'http://127.0.0.1:8080/v1',model:'mock'}];
  store.settings.active='local';
  store.settings.image={vision:true,enabled:true};
  store.diary={entries:[{time,date:day,title:'回忆',content:'橙色的树叶'}]};
  store.history.messages=[msg('不应该发送的聊天')];
  let api,answer=0,req,reply='SILENT';
  const brain={isUsable:()=>true,chat:async(messages,_,opts)=>{req={messages,opts};return {reply};}};
  register({handleIPC:(_,fn)=>{api=(op,v)=>fn(null,op,v);},store,workshop:home,brain,
    askBox:async()=>({response:answer})});
  assert.ok((await api('compare',{left,right})).cancelled);
  assert.ok(!req);
  answer=1;
  await assert.rejects(api('compare',{left,right:'图片/看-1.png'}));
  assert.equal((await api('compare',{left,right})).text,'');
  assert.equal(req.messages[0].content.filter(c=>c.type==='image_url').length,2);
  assert.ok(req.opts.onlyPreferred);
  assert.doesNotMatch(JSON.stringify(req.messages),/橙色的树叶|不应该发送/);
  const item=(await api('capsules')).items.find(t=>t.day===day);
  await assert.rejects(api('revisit',{day,preview:'{}'}));
  reply='“SILENT”';
  assert.equal((await api('compare',{left,right})).text,'');
  reply='SILENT。\n想重画';
  assert.deepEqual(await api('revisit',{day,preview:JSON.stringify(item)}),{text:'',redraw:false});
  reply='那片叶子还在吗？\n想重画';
  assert.ok((await api('revisit',{day,preview:JSON.stringify(item)})).redraw);
  assert.match(req.messages[0].content,/橙色的树叶/);
  assert.doesNotMatch(req.messages[0].content,/不应该发送/);
  assert.equal(home.state.wishes.length,0);
  store.settings.image.vision=false;
  await assert.rejects(api('compare',{left,right}));
  store.settings.image.vision=true;
  req=null;
  register({handleIPC:(_,fn)=>{api=(op,v)=>fn(null,op,v);},store,workshop:home,brain,
    askBox:async()=>{store.settings.providers[0].baseUrl='http://localhost:9999';return {response:1};}});
  await assert.rejects(api('compare',{left,right}),/设置或额度/);
  assert.equal(req,null);
});
