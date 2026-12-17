const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {MemoryStore} = require('../core/memory');
const {localOnlyRequest, readMentionedAttachment} = require('../core/fileaccess');
const {origin, forRecipient} = require('../core/file-context');
const {buildDiaryPrompt,buildReflectPrompt,buildProactivePrompt} = require('../core/prompt');
const {applyPack,packForExport,validatePack} = require('../core/pack');
const {parseReminder} = require('../core/reminders');
const {Workshop} = require('../core/workshop');
const {stopDrawingWish} = require('../core/proactive');
const {simpleDrawCancellation} = require('../core/image');
const {digest,formatRecord,archiveExportBlocks} = require('../core/archive-text');
const {readHistoryPage,localMonth,historyMarkers} = require('../core/historyview');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'child-054-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return new MemoryStore(dir);
}

const pack = messages => ({app:'ai-child',version:1,files:{'chat-history.json':JSON.stringify({messages})}});

test('明确拒绝上传或仅要求本机处理时，附件和点名文件走同一个判断',async()=>{
  for (const q of ['我不同意上传','我还没有同意上传','这个会上传吗？','会不会发给模型？','这个是否要上传','这份文件不要发往云端','我只想在本地看这份文件','只希望在我的电脑上看',
    '禁止传至模型','我 不 同 意 将这份文件发给模型','不授权把附件透露给第三方','请勿将报告，上传']) {
    assert.ok(localOnlyRequest(q),q);
    const r=await readMentionedAttachment('请读一下「报告.txt」，'+q,{enabled:false},100);
    assert.match(r.reason,/没有把附件正文交给模型/);
  }
  for (const q of ['请分析本地报告','确认上传这份文件','请分别上传','可以在本地查看吗','读一下']) {
    assert.equal(localOnlyRequest(q),false,q);
  }
});

test('无来源的旧包不能解除主动分享文件的限制，重复导入和重启仍生效',t=>{
  const s=fixture(t);
  const url='http://127.0.0.1:9090',key=origin(JSON.stringify(['a',url]));
  const m=s.addMessage('assistant','模拟摘录9876',{fileOrigin:key});
  const old=pack([{role:m.role,time:m.time,content:m.content}]);
  const original=JSON.stringify(old);
  let current=s;
  for (let n=0;n<2;n++) {
    assert.ok(applyPack(current,old).ok);
    current=new MemoryStore(s.dir);
    assert.equal(current.history.messages[0].fileOrigin,key);
    assert.equal(current.history.messages[0].content,m.content);
    for(const build of [buildDiaryPrompt,buildReflectPrompt,buildProactivePrompt]) {
      assert.ok(!build(current).includes(m.content));
    }
    const messages=current.buildMessages('系统');
    assert.equal(forRecipient(messages,'a',url).at(-1).content,m.content);
    assert.notEqual(forRecipient(messages,'b',url).at(-1).content,m.content);
    assert.equal(JSON.stringify(old),original);
  }
});

test('两边记录指向不同服务商时均不还原，旧附件回复失去上文也不进入日记',t=>{
  const s=fixture(t), url='http://127.0.0.1:9090';
  const route=id=>origin(JSON.stringify([id,url]));
  const a=s.addMessage('assistant','模拟机密甲',{fileOrigin:route('a')});
  s.addMessage('user','读一下\n\n附件《模拟.txt》\n文件内容',{textLength:3});
  const b=s.addMessage('assistant','模拟机密乙');
  assert.ok(applyPack(s,pack([{...a,fileOrigin:route('b')},b])).ok);
  const current=new MemoryStore(s.dir);
  assert.doesNotMatch(buildDiaryPrompt(current),/模拟机密/);
  for (const id of ['a','b']) {
    assert.doesNotMatch(JSON.stringify(forRecipient(current.buildMessages('系统'),id,url)),/模拟机密/);
  }
});

test('画题里含画字、绘制与生成指令都只取消指定对象，未匹配时不动其他愿望',t=>{
  for (const [topic,text] of [['漫画','别画漫画了'],['油画','别画这幅油画了'],['月亮','取消绘制月亮'],
    ['小鸟','取消画小鸟的任务'],['小猫','不要生成一张小猫的图片'],['兔子先生','别画兔子先生了']]) {
    const s=fixture(t),w=new Workshop(s);
    s.addMessage('assistant','我想画'+topic+'。');
    s.addMessage('assistant','我想画小花。');
    assert.ok(simpleDrawCancellation(text),text);
    assert.equal(stopDrawingWish(s,text,null,new Date(),w),true,text);
    assert.deepEqual(w.getWishes().suggestions.map(x=>x.subject),['小花']);
    assert.equal(stopDrawingWish(s,'别画风景画了',null,new Date(),w),false);
    assert.deepEqual(w.getWishes().suggestions.map(x=>x.subject),['小花']);
  }
});

test('归档后恢复取消前的备份，翻页、流式导出和再归档均不重复',async t=>{
  const s=fixture(t), m=s.addMessage('assistant','我想画一只小鸟。');
  const old=packForExport(s);
  assert.ok(stopDrawingWish(s,'别画那只小鸟了',null,new Date(),new Workshop(s)));
  s._archive(s.history.messages);
  s.history.messages=[];s.saveHistory();
  assert.ok(applyPack(s,old).ok);
  const current=new MemoryStore(s.dir),month=localMonth(m.time);
  const file=path.join(s.dir,'归档',month+'.md');
  const page=await readHistoryPage(current,month);
  assert.deepEqual(page.messages.map(x=>x.content),[m.content]);
  const seen=await historyMarkers(current,current.history.messages);
  let archived='';
  for await (const part of archiveExportBlocks(fs.createReadStream(file,{encoding:'utf8',highWaterMark:7}),seen)) archived+=part;
  assert.equal(archived,'');
  const before=fs.readFileSync(file,'utf8');
  current._archive(current.history.messages);
  assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('兼容旧版全字段标记，核对多行正文，保留同编号改稿和不同编号的重复发言',async t=>{
  const s=fixture(t), content='甲'.repeat(300)+'\n末行';
  const m=s.addMessage('assistant',content);
  const same={...m,drawingCancelledAt:new Date().toISOString()};
  const edited={...same,content:content+'修改'};
  const other={...same,archiveId:'other'};
  const month=localMonth(m.time);
  const blocks=[same,edited,other].map(item=>{
    const {text,marker}=formatRecord(item,new Map());
    return text.replace(marker,'<!-- ai-child:'+digest(item)+':1 -->');
  });
  fs.mkdirSync(path.join(s.dir,'归档'),{recursive:true});
  fs.writeFileSync(path.join(s.dir,'归档',month+'.md'),blocks.join(''));
  const page=await readHistoryPage(s,month);
  assert.deepEqual(page.messages.map(x=>x.content).sort(),[content,content,content+'修改'].sort());
  const seen=await historyMarkers(s,[m]);
  let exported='';
  for await (const part of archiveExportBlocks(blocks,seen)) exported+=part;
  assert.equal(exported.match(/末行/g).length,2);
  assert.match(exported,/末行修改/);
  s._archive([m]);
  s.history.messages=[];
  const archived=await readHistoryPage(s,month);
  assert.deepEqual(archived.messages.map(x=>x.content).sort(),[content,content,content+'修改'].sort());
});

test('斜杠和缺前导零的日期也必须真实存在，标准闰日与时区不变',async t=>{
  const s=fixture(t),now=new Date('2027-02-01T00:00:00Z');
  const parse=dueAt=>parseReminder({chat:async()=>({reply:JSON.stringify({isReminder:true,text:'浇花',dueAt})})},'提醒我浇花',now);
  for(const dueAt of ['2027/02/29 08:00','2027-2-29 08:00','2028-04-31T00:00Z','2028-02-29T24:00Z','2028-02-29T08:60Z']) {
    assert.equal(await parse(dueAt),null,dueAt);
    s.addPromises([{text:'浇花',dueAt}],now);
    assert.equal(s.promises.items.length,0);
    const data={app:'ai-child',files:{'reminders.json':JSON.stringify({items:[{id:'a',text:'浇花',dueAt}]})}};
    assert.equal(validatePack(data).ok,false);
  }
  for(const value of ['2028-02-29T08:00:00+08:00','2028/2/29 8:00+08:00','2028-2-29 08:00:00+0800']) {
    assert.equal((await parse(value)).dueAt,'2028-02-29T00:00:00.000Z');
  }
});
