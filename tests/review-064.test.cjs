const test=require('node:test');
const assert=require('node:assert/strict');
const {chatReminder,reminderReply}=require('../core/reminder-time');
const {dueReminders,listItems}=require('../core/reminders');
const {MemoryStore}=require('../core/memory');
const {validatePack}=require('../core/pack');

const now=new Date(2026,11,31,16,50);
test('明确说要提醒但没有时间，先记待办；不把普通问题和否定句记进去',()=>{
  for (const q of ['提醒我买点菜','请帮我提醒一下我买点菜','帮我加入待办：买点菜','待办：买点菜','把买点菜加入待办']) {
    const item=chatReminder(q,null,now);
    assert.equal(item.text,'买点菜',q);
    assert.ok(item.untimed && !item.dueAt);
    assert.equal(reminderReply(item).includes('几点'),q.includes('提醒'));
  }
  for (const q of ['你提醒我了吗','不用提醒我吃饭','提醒功能坏了吗','提醒我什么','明天有空吗','每天提醒我喝水','取消待办','等一会儿提醒我喝水']) {
    assert.equal(chatReminder(q,null,now),null,q);
  }
  assert.ok(chatReminder('提醒我',null,now).error);
  assert.ok(chatReminder('帮我把这个加入待办',null,now).error);
});

test('补时间只更新未完成的原条目，不会把下一句普通聊天当成时间',()=>{
  const pending={id:'r',text:'喝水',dueAt:'',untimed:true};
  for (const q of ['明早九点','明早九点提醒我喝水']) {
    assert.deepEqual(chatReminder(q,pending,now),{text:'喝水',dueAt:new Date(2027,0,1,9).toISOString(),updateId:'r'});
  }
  assert.equal(chatReminder('提醒我喝水，十分钟后',null,now).dueAt,new Date(+now+600000).toISOString());
  assert.equal(chatReminder('明早九点出发好吗',pending,now),null);
  assert.equal(chatReminder('十分钟后',{...pending,done:true},now),null);
  assert.equal(chatReminder('十分钟后',null,now),null);
  assert.equal(chatReminder('十分钟后提醒我吃饭',pending,now).updateId,undefined);
});

test('只说了哪天，补几点时保留指定日期，跨年和跨午夜也生效',()=>{
  for (const q of ['明天提醒我喝水','提醒我明天喝水']) {
    const pending={...chatReminder(q,null,now),id:'r'};
    assert.equal(pending.targetDate,'2027-01-01');
    assert.equal(chatReminder('晚上八点提醒我喝水',pending,now).dueAt,new Date(2027,0,1,20).toISOString());
    for (const at of [now,new Date(2027,0,1,0,2)]) {
      assert.equal(chatReminder('九点吧',pending,at).dueAt,new Date(2027,0,1,9).toISOString());
    }
    assert.ok(chatReminder('九点',pending,new Date(2027,0,2,8)).error);
  }
});

test('无时间的待办可以导入导出，不会到点；补时间写入失败时保留原条目',()=>{
  const store=Object.create(MemoryStore.prototype);
  store.reminders={items:[]};
  store.saveReminders=()=>{};
  const todo=store.addReminder(chatReminder('提醒我喝水'));
  const due=store.addReminder({text:'出发',dueAt:now.toISOString()});
  assert.deepEqual(dueReminders(store,now),[due]);
  assert.deepEqual(listItems(store).map(x=>x.id),[due.id,todo.id]);
  const valid=items=>validatePack({app:'ai-child',version:1,files:{'reminders.json':JSON.stringify({items})}}).ok;
  assert.ok(valid(store.reminders.items));
  assert.ok(!valid([{...todo,targetDate:'2026-02-31'}]));
  assert.ok(!valid([todo,todo]) && !valid([{...todo,untimed:false}]) && !valid([{...todo,dueAt:'bad'}]));
  store.saveReminders=()=>{throw Error('模拟写入失败')};
  assert.throws(()=>store._scheduleTodo(todo.id,now.toISOString()),/模拟写入失败/);
  assert.ok(todo.untimed && !todo.dueAt);
  store.saveReminders=()=>{};
  store._scheduleTodo(todo.id,now.toISOString());
  assert.equal(todo.untimed,undefined);
  assert.throws(()=>store._scheduleTodo(todo.id,now.toISOString()));
  assert.ok(valid(store.reminders.items));
});
