'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {MemoryStore}=require('../core/memory');
const {Workshop}=require('../core/workshop');
const {startProactive}=require('../core/proactive');
const {startReminderLoop}=require('../core/reminders');
const {SkillBook}=require('../core/skills');
const {reflectLife,roomActivity}=require('../core/life');
const {buildSystemPrompt}=require('../core/prompt');
const agency=require('../core/agency');
const story=require('../core/story');

const now=new Date(2026,11,26,14,30);
const ago=ms=>new Date(+now-ms).toISOString();
const day=86400000;

function scenario(title,verify) {
  test(title,async t=>{
    t.mock.timers.enable({apis:['Date'],now:+now});
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'child-choice-'));
    const cleanup=[];
    try {
      const s=new MemoryStore(root);
      s.settings.proactive=true;
      s.settings.quiet={enabled:false};
      s.settings.comfort={enabled:true,budget:50000,flags:{outreach:true,thought:true,mood:true,room:true,growth:true}};
      s.emotion.intimacy=56;
      s.emotion.mood='期待';
      s.emotion.lastInteraction=ago(6*day);
      s.history.messages=[{role:'user',time:ago(6*day),content:'讲讲昨天的绘本吧'}];
      const home=new Workshop(s);
      const loop=(brain,deliver,hooks)=>{
        const instance=startProactive(s,brain,deliver,()=>{},hooks);
        cleanup.push(()=>instance.stop());
        return instance;
      };
      await verify({s,home,root,loop,cleanup,t});
    } finally {
      for(const fn of cleanup) fn();
      if(path.dirname(root)!==os.tmpdir() || fs.lstatSync(root).isSymbolicLink()) throw Error('测试目录已变动');
      fs.rmSync(root,{recursive:true});
    }
  });
}
const model=reply=>({hasUsable:()=>true,chat:async()=>({reply:JSON.stringify(reply)})});

scenario('独处时能自选花种或留白，不为花盆多发请求，不把种花当成主动消息',async({s,home})=>{
  home.tendPlant('autoGrow',true,now);
  let calls=0;
  const brain={hasUsable:()=>true,chat:async messages=>{
    calls++;
    assert.match(messages[0].content,/花盆允许自己播种/);
    return {reply:JSON.stringify({thought:'想看蓝色的小花',seed:'blue'})};
  }};
  assert.equal(await reflectLife(s,brain,now),undefined);
  assert.equal(calls,1);
  assert.equal(home.state.plant.kind,'blue');
  assert.equal(home.state.plant.plantedBy,'child');
  assert.equal(s.history.messages.length,1);
});

scenario('主动消息达到输出上限时不投递，不当作成功分享',async({s,loop})=>{
  let deliveries=0;
  const brain={hasUsable:()=>true,chat:async(_m,_s,opts)=>{
    opts.reportRequest?.({outputLimit:true});
    return {reply:'我今天翻了那本绘本，里面有一只'};
  }};
  const result=await loop(brain,()=>{deliveries++;},{}).tickNow();
  assert.equal(deliveries,0);
  assert.match(result,/未完成/);
  assert.equal(s.emotion.recentProactive?.length || 0,0);
  assert.ok(s.emotion.lastProactiveTry);
});

scenario('纪念册由孩子自己选择，手头的阅读和家具计划保持不变',async({s,home,root})=>{
  const notebook=require('../core/first-notebook');
  const {lines}=require('../core/comfort');
  const pref={id:'save',time:ago(60000)};
  s.emotion.life={focus:pref};
  const originalBook=home.state.story?.book;
  const before=JSON.stringify(home.state);
  const room={items:[],lastVisit:'2026-12-26'};
  const prompts=[];
  const brain={hasUsable:()=>true,chat:async m=>{
    prompts.push(m[0].content);
    return {reply:JSON.stringify({thought:'想翻翻那本旧册子',focus:'notebook',place:'左墙'})};
  }};
  assert.ok(!lines(s,now,undefined,true).join('').includes('Codex'));
  const bookPrompt=buildSystemPrompt(s,'你见过《最初的搭档》吗？');
  assert.match(bookPrompt,/最初的搭档.*门上方的小搁板/);
  assert.doesNotMatch(bookPrompt,/Codex|灯亮起来的那天/);
  await reflectLife(s,brain,now);
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/最初的搭档/);
  assert.doesNotMatch(prompts[0],/Codex/);
  assert.deepEqual(s.emotion.life.focus,pref);
  assert.equal(s.emotion.life.notebook.page,0);
  assert.equal(roomActivity(s,room,now).pose,'book');
  assert.match(s.emotion.life.room.text,/灯亮起来的那天/);
  assert.equal(JSON.stringify(home.state),before);
  assert.equal(home.state.story?.book,originalBook);
  assert.equal(new MemoryStore(root).emotion.life.notebook.page,0);
  assert.match(lines(s,now,undefined,true).join(''),/Codex/);
  assert.doesNotMatch(lines(s,now).join(''),/Codex/);
  assert.doesNotMatch(lines(s,new Date(+now+day),undefined,true).join(''),/Codex/);
  assert.equal(notebook.next({page:notebook.pages.length-1}),0);
  assert.equal(notebook.opened({page:99,time:now.toISOString()},now,24),undefined);
  assert.equal(notebook.opened({page:0,time:new Date(+now+1).toISOString()},now,24),undefined);
  const opts=agency.questions(s,['thought'],now);
  const changes={thought:{text:'留在窗边'}};
  agency.interpret(s,opts,{focus:'walk'},changes,now);
  assert.equal(changes.notebook,undefined);
  const turn={thought:{text:'想再看看'}};
  agency.interpret(s,opts,{focus:'notebook'},turn,now);
  assert.equal(turn.notebook.page,1);
  for(const hour of [5,23]) {
    const night=new Date(now);
    night.setHours(hour);
    assert.doesNotMatch(agency.questions(s,['thought'],night).fields.focus,/notebook/);
    const sleepy={thought:{text:'准备睡觉'}};
    agency.interpret(s,opts,{focus:'notebook'},sleepy,night);
    assert.equal(sleepy.notebook,undefined);
  }
  s.settings.comfort.budget=0;
  assert.doesNotMatch(lines(s,now,undefined,true).join(''),/Codex/);
  assert.doesNotMatch(agency.questions(s,['thought'],now).fields.focus,/notebook/);
  s.settings.comfort.budget=50000;
  s.settings.comfort.flags.room=false;
  assert.doesNotMatch(lines(s,now,undefined,true).join(''),/Codex/);
  const off={thought:{text:'不翻书'}};
  agency.interpret(s,opts,{focus:'notebook'},off,now);
  assert.equal(off.notebook,undefined);
  assert.equal(agency.questions(s,['thought'],now).fields.focus,undefined);
});

scenario('独处请求跨过 23 点，不在睡觉后翻书，也不丢掉正常的想法',async({s,t})=>{
  const start=new Date(2026,11,26,22,59,59);
  t.mock.timers.setTime(+start);
  const brain={hasUsable:()=>true,chat:async messages=>{
    assert.match(messages[0].content,/最初的搭档/);
    t.mock.timers.setTime(+start+2000);
    return {reply:JSON.stringify({thought:'有点困了',focus:'notebook'})};
  }};
  await reflectLife(s,brain,start);
  assert.equal(s.emotion.life.thought.text,'有点困了');
  assert.equal(s.emotion.life.notebook,undefined);
});

scenario('主动回复生成期间切换设置，丢弃按旧设置生成的消息',async({s,loop})=>{
  const messages=[];
  const brain={hasUsable:()=>true,chat:async()=>{
    s.settings={...s.settings,active:'other'};
    return {reply:'刚才看到了一只小鸟。'};
  }};
  const job=loop(brain,message=>messages.push(message),{live:async()=>'chat'});
  assert.match(await job.tickNow(),/设置已改变/);
  assert.deepEqual(messages,[]);
});

scenario('离开多天不自动扣分或改心情，想独处时不发动工具，定时提醒照常只送一次',async({s,loop,cleanup})=>{
  s.settings.image={enabled:true,autonomous:true};
  s.settings.web={enabled:true,autonomous:true};
  const calls=[];
  const brain={hasUsable:()=>true,chat:async(_m,_p,opts)=>{
    calls.push(opts.task);
    return {reply:JSON.stringify({thought:'',next:'quiet'})};
  }};
  const item=s.addReminder({dueAt:ago(1000),text:'浇花'});
  const reminders=[];
  const stop=startReminderLoop(s,r=>reminders.push(r.id),()=>{});
  cleanup.push(stop);
  const job=loop(brain,()=>calls.push('deliver'),{
    live:(at,idle)=>reflectLife(s,brain,at,idle),tryDrawCue:()=>calls.push('draw'),tryWebCue:()=>calls.push('web')
  });
  assert.match(await job.tickNow(),/安静/);
  await job.tickNow();
  assert.deepEqual(calls,['diary']);
  assert.equal(s.emotion.mood,'期待');
  assert.equal(s.emotion.intimacy,56);
  assert.ok(!s.emotion.sulkSince);
  stop.checkNow();stop.checkNow();
  assert.deepEqual(reminders,[item.id]);
});

scenario('一次独处可选画画、读书和心情，当前意向覆盖固定轮换；资料没有权力触发工具',async({s,loop,root})=>{
  s.settings.image={enabled:true,autonomous:true};
  s.settings.web={enabled:true,autonomous:true};
  const brain=model({next:'draw',focus:'shelf',feeling:'好奇',mood:'想知道最后一页的小鸟去了哪',thought:'再画一只小鸟'});
  const called=[];
  const job=loop(brain,()=>called.push('delivered'),{
    live:(at,idle)=>reflectLife(s,brain,at,idle),tryWebCue:()=>called.push('web'),
    tryDrawCue:async(_at,subject)=>{called.push('draw');assert.equal(subject,'');return {type:'draw',text:'画好了。'};}
  });
  await job.tickNow();
  assert.deepEqual(called,['draw','delivered']);
  const reloaded=new MemoryStore(root);
  assert.equal(reloaded.emotion.mood,'好奇');
  assert.equal(reloaded.emotion.life.focus.id,'shelf');
  assert.match(buildSystemPrompt(s,'最近想添什么家具？'),/还没买书架/);
  assert.equal(agency.preference(s,new Date(+now+8*day)),undefined);
  assert.equal(agency.preference(s,new Date(+now-1)),undefined);
  s.settings.comfort.flags.room=false;
  assert.equal(agency.focus(s,now),'');
});

scenario('到期的绘画约定优先于临时独处，成功交付才标记兑现',async({s,loop})=>{
  s.settings.image={enabled:true,autonomous:true};
  s.addPromises([{by:'child',text:'给你画一只海鸥',dueAt:new Date(+now+60000).toISOString()}],new Date(ago(day)));
  s.promises.items[0].dueAt=ago(1000);
  const subjects=[];
  const job=loop(model({}),()=>true,{live:async()=>'quiet',tryDrawCue:async(_at,subject)=>{
    subjects.push(subject);return {type:'draw',text:'画好了',drawn:{subject,rel:'图片/海鸥.png'}};
  }});
  await job.tickNow();
  assert.deepEqual(subjects,['海鸥']);
  assert.equal(s.promises.items[0].done,true);
});

scenario('只接收启用的选项，不保存任意路径和无依据的意向；用户插话后舍弃旧决定',async({s})=>{
  s.settings.sulk={enabled:false};
  s.settings.moodDrift={enabled:false};
  s.settings.image={enabled:false};
  s.settings.fileAccess={enabled:false};
  s.settings.web={enabled:false};
  const options=agency.questions(s,['thought','mood'],now);
  assert.deepEqual(options.choices,['chat']);
  assert.deepEqual(agency.questions(s,['dream'],now).choices,[]);
  const changes={mood:{text:'平静'}};
  const invalid={next:'file',focus:'私人文件.txt',place:'书角',feeling:'心烦'};
  assert.equal(agency.interpret(s,options,invalid,changes,now),undefined);
  assert.deepEqual(changes,{mood:{text:'平静'}});
  assert.equal(agency.interpret(s,options,{next:'chat',focus:'lamp'},{},now),undefined);
  const brain={hasUsable:()=>true,chat:async()=>{
    s.emotion.lastInteraction=now.toISOString();
    return {reply:'{"next":"chat","thought":"出去玩","focus":"lamp"}'};
  }};
  assert.equal(await reflectLife(s,brain,now),undefined);
  assert.ok(!s.emotion.life?.focus);
});

scenario('想要书架时愿意攒钱，手动购买照常，够钱后只买一次，能改变主意保留现有布置',async({s,home})=>{
  story.change(home,'settings',{key:'arrange',value:true});
  await reflectLife(s,model({thought:'想接着看书',focus:'shelf',place:'书角'}),now);
  home.furnishRoom('auto',true,now);
  assert.match(home.furnishRoom('buy','plant',now).message,/绿植/);
  const first=home.furnishRoom('visit',null,now);
  assert.match(first.message,/还差 5/);
  assert.equal(first.room.coins,23);
  const tomorrow=new Date(+now+day);
  const next=home.furnishRoom('visit',null,tomorrow);
  assert.equal(next.room.items[1].id,'shelf');
  assert.equal(home.furnishRoom('visit',null,tomorrow).room.coins,3);
  story.tick(home,tomorrow);
  assert.equal(home.state.room.items[1].slot,5);
  assert.equal(roomActivity(s,home.state.room,tomorrow).pose,'book');
  s.emotion.life.focus={id:'save',time:tomorrow.toISOString()};
  assert.equal(home.furnishRoom('visit',null,new Date(+now+2*day)).room.coins,11);
  const later=new Date(+now+4*day);
  assert.match(home.furnishRoom('visit',null,later).message,/攒/);
  assert.equal(home.state.room.coins,19);
  assert.equal(home.state.room.items.length,2);
  assert.equal(home.furnishRoom('buy','stool',later).room.items.length,3);
  const before=structuredClone(home.state.room.items);
  story.tick(home,later);
  assert.deepEqual(home.state.room.items,before);
});

scenario('旧技能本按原记录加载，评价只保留表达方式和篇幅，不保存回复内容',async({s,root})=>{
  s._save('skills.json',{version:1,custom:[],progress:{art:{done:20,failed:0,tries:0,recent:[]}}});
  const book=new SkillBook(s);
  const selected=book.select('写个故事');
  book.finish(selected,'“听说午夜有蓝色的鱼。”小鹿抬起头。');
  book.update('good','writing');
  const reopened=new SkillBook(s);
  assert.equal(reopened.rows().find(r=>r.id==='art').done,20);
  assert.match(reopened.select('写个故事')[0].tip,/用对话推进/);
  assert.doesNotMatch(fs.readFileSync(path.join(root,'skills.json'),'utf8'),/蓝色的鱼/);
  assert.doesNotMatch(reopened.command('技能进度'),/熟练|上手/);
});
