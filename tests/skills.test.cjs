'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {SkillBook,valid}=require('../core/skills');
const {preview,fields,starters,lesson}=require('../core/skill-library');
const {MemoryStore}=require('../core/memory');
const {Brain}=require('../core/brain');
const {startProactive}=require('../core/proactive');
const {readPreview}=require('../ipc/skills');

function fixture() {
  let saved;
  const store={
    _load:(_,fallback)=>structuredClone(saved || fallback),
    _save:(_,data)=>{assert.ok(valid(data));saved=structuredClone(data);}
  };
  return {store,book:new SkillBook(store)};
}
const serial=starters[0];
const row=(book,id)=>book.rows().find(s=>s.id===id);

test('八种本领按需匹配，关闭后不计数，点名查询留在本机',()=>{
  const {store,book}=fixture();
  assert.equal(book.rows().length,8);
  assert.deepEqual(book.select('早呀'),[]);
  assert.equal(book.select('上网查一下家具配色和故事').length,2);
  assert.match(book.command('你会哪些技能？'),/画画/);
  assert.equal(book.command('十分钟后提醒我喝水'),'');
  const normal=book.hint('art');
  book.result('art',false);
  assert.notEqual(book.hint('art'),normal);
  book.result('art');
  assert.equal(book.hint('art'),normal);
  book.update('off','art');
  assert.equal(book.hint('art'),'');
  book.result('art');
  assert.equal(row(new SkillBook(store),'art').done,1);
  assert.doesNotMatch(book.command('技能进度'),/画画/);
  book.update('on','art');
  for(let i=0;i<4;i++) book.result('art');
  assert.equal(row(book,'art').done,5);
  assert.doesNotMatch(book.command('技能进度'),/上手|熟练|初试/);
  assert.match(book.command('技能进度'),/画作已保存/);
  assert.equal(row(book,'art').recent.length,3);
});

test('先教后启用，改写和删除不会让旧回复写回；资料不会触发额外工具',()=>{
  const {book}=fixture();
  assert.match(book.command('教你一个技能：蓝色按钮，先写四行短诗'),/草稿/);
  const draft=book.view().rows[0];
  assert.ok(draft.draft && !draft.enabled);
  assert.deepEqual(book.select('蓝色按钮'),[]);
  assert.throws(()=>book.update('on',draft.id));
  book.save(draft);
  const chosen=book.select('蓝色按钮');
  assert.equal(chosen[0].id,draft.id);
  assert.ok(book.select('蓝色按钮',true).every(t=>t.id!==draft.id));
  book.finish(chosen,'小小的风车转起来了。');
  assert.equal(row(book,draft.id).done,0);
  book.update('good',draft.id);
  assert.match(book.select('蓝色按钮')[0].tip,/篇幅/);
  assert.throws(()=>book.update('good',draft.id));
  book.finish(chosen,'再来一首小诗。');
  book.update('again',draft.id);
  assert.match(book.select('蓝色按钮')[0].tip,/分小步/);
  book.save({...draft,guide:'先画轮廓'});
  book.finish(chosen,'迟到的回复');
  assert.equal(row(book,draft.id).tries,0);
  book.update('delete',draft.id);
  assert.equal(book.current(chosen),false);
  assert.equal(book.view().rows.length,8);
});

test('连载只在确认后按触发词续讲，截短前情，清除和停用即时生效',()=>{
  const {store,book}=fixture();
  assert.ok(!lesson('以后每天晚上睡觉前不要给我讲故事'));
  assert.ok(!lesson('每天睡前提醒我讲故事'));
  assert.match(book.command('孩子，以后每天晚上睡觉前，给妈妈讲一个连续的小故事'),/草稿/);
  const draft=book.rows()[0],at=h=>new Date(2026,11,26,h);
  assert.equal(book.invitation(at(21)),null);
  book.save(draft);
  assert.equal(book.invitation(at(19)),null);
  assert.ok(book.invitation(at(20)));
  assert.equal(book.invitation(at(23)),null);
  book.invited(at(22));
  assert.equal(new SkillBook(store).invitation(at(22)),null);
  assert.ok(book.invitation(new Date(2026,11,27,21)));
  assert.throws(()=>book.save({...serial,name:'再开一篇'}));
  book.finish(book.select('讲个故事'),'阿禾'+ '走'.repeat(1000)+'兔子');
  const next=new SkillBook(store).select('接着讲')[0];
  assert.match(next.chapter,/^阿禾.*兔子$/);
  assert.ok(next.chapter.length<=480);
  assert.ok(!JSON.stringify(book.view()).includes('阿禾'));
  for(const text of ['接着讲物理','不要讲个故事','我先睡了','下一集动画']) {
    assert.ok(book.select(text).every(s=>!s.serial));
  }
  book.update('forget',draft.id);
  assert.ok(!book.current([next]));
  book.update('off',draft.id);
  assert.ok(!book.select('接着讲').length);
});

test('小窗口和空回复重试可丢弃提示，保留用户原话，不虚记练习',()=>{
  const {book}=fixture();
  book.save({name:'读一首诗',guide:'诗'.repeat(600),keys:'朗读'});
  const last={role:'user',content:'朗读'+'文'.repeat(460)};
  const system={role:'system',content:'系统'};
  const request={messages:[system,last],options:{basic:{messages:[system,last]}}};
  book.attach(request,last.content,false);
  assert.equal(request.messages.length,3);
  assert.equal(request.options.basic.messages[1].role,'user');
  const messages=new Brain({})._trimToContext({contextTokens:1000},request.messages);
  request.options.onFitted(messages);
  assert.equal(messages.at(-1),last);
  assert.equal(request.skillsUsed,false);
  request.options.onFitted(request.options.basic.messages);
  assert.equal(request.skillsUsed,true);
  request.options.onFitted([system,last]);
  assert.equal(request.skillsUsed,false);
});

test('导入只取文字，限制文件和触发词，所有模板都能通过校验',async()=>{
  for(const sample of starters) fields(sample);
  const doc=preview('\uFEFF---\r\nname: "看一看"\r\nallowed-tools: Any\r\ntriggers: 看一看,小画家\r\n---\r\n只写画面。');
  assert.equal(doc.name,'看一看');
  assert.deepEqual(fields(doc).keys,['看一看','小画家']);
  assert.equal(doc.guide,'只写画面。');
  assert.throws(()=>preview('---\nname: abc'));
  assert.throws(()=>fields({...doc,keys:'画'}));
  assert.throws(()=>fields({...doc,guide:'长'.repeat(601)}));
  assert.match(preview('大'.repeat(650)).notice,/截短/);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'child-skill-preview-'));
  try {
    const file=path.join(root,'SKILL.md');
    fs.writeFileSync(file,'# 睡前故事\n讲故事');
    assert.equal((await readPreview(file)).name,'睡前故事');
    fs.writeFileSync(file,Buffer.alloc(65537));
    await assert.rejects(readPreview(file),/64 KB/);
    await assert.rejects(readPreview(file+'.exe'),/Markdown/);
  } finally {
    if(path.dirname(root)===os.tmpdir() && fs.realpathSync(root)===root) fs.rmSync(root,{recursive:true});
  }
});

test('写入失败不会破坏上一次的进度，锁定后禁止确认，读失败不覆盖原文件',()=>{
  const {store,book}=fixture();
  book.result('time');
  store.locked=true;
  assert.throws(()=>book.save(serial));
  store.locked=false;
  store._save=()=>{throw Error('busy');};
  book.result('time');
  assert.equal(row(book,'time').done,1);
  assert.ok(book.view().warning);
  assert.throws(()=>book.save(serial));
  store._load=()=>{throw Error('busy');};
  const locked=new SkillBook(store);
  assert.deepEqual(locked.select('讲故事'),[]);
  assert.throws(()=>locked.save(serial),/不能写入/);
  assert.ok(!valid({version:1,custom:[{}],progress:{}}));
});

test('夜间邀请复用主动联系开关、勿扰和冷却，只在投递成功后记账，无额外模型调用',async t=>{
  const now=new Date(2026,11,26,21);
  t.mock.timers.enable({apis:['Date'],now:+now});
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'child-skill-night-'));
  let loop;
  try {
    const store=new MemoryStore(root);
    store.skills=new SkillBook(store);
    store.skills.save(serial);
    store.settings.proactive=false;
    store.settings.quiet={enabled:true,from:20,to:8};
    store.emotion.lastInteraction=new Date(+now-5*3600000).toISOString();
    let calls=0,deliveries=0;
    loop=startProactive(store,{hasUsable:()=>true,chat:async()=>{calls++;}},(msg,cue)=>{
      assert.equal(cue.type,'bedtime');assert.match(msg,/故事/);deliveries++;return true;
    },()=>{});
    assert.match(await loop.tickNow(),/关闭/);
    store.settings.proactive=true;
    assert.match(await loop.tickNow(),/勿扰/);
    store.settings.quiet.enabled=false;
    store.emotion.contactPausedUntil=new Date(+now+60000).toISOString();
    assert.match(await loop.tickNow(),/打扰/);
    delete store.emotion.contactPausedUntil;
    await loop.tickNow();
    assert.equal(deliveries,1);
    assert.equal(store.skills.invitation(now),null);
    const sent=store.emotion.recentProactive.at(-1);
    assert.ok(!store.skills.select('好呀').length);
    store.history.messages=[{role:'assistant',time:sent.time,content:sent.message},{role:'user',content:'好呀'}];
    assert.ok(store.skills.select('好呀')[0].serial);
    store.history.messages[0].time=new Date(+now-31*60000).toISOString();
    assert.ok(!store.skills.select('好呀').length);
    await loop.tickNow();
    assert.equal(deliveries,1);
    assert.equal(calls,0);
  } finally {
    loop?.stop();
    if(path.dirname(root)===os.tmpdir() && fs.realpathSync(root)===root) fs.rmSync(root,{recursive:true});
  }
});
