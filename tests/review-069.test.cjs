const test = require('node:test');
const assert = require('node:assert/strict');
const { chatReminder } = require('../core/reminder-time');
const { MemoryStore } = require('../core/memory');

const now = new Date(2026,11,31,13);
const tomorrow = h => new Date(2027,0,1,h).toISOString();
function fixture() {
  const store = Object.assign(Object.create(MemoryStore.prototype), {
    reminders:{items:[]}, saveReminders() {}
  });
  const pending = store.addReminder(chatReminder('明天提醒我喝水',null,now));
  return {store,pending};
}

test('先说日期再补多个时间，保留原编号、指定日期和时段，重复时刻去重',()=>{
  const {pending}=fixture();
  for (const q of ['下午三点和四点','下午三点、三点和四点吧','下午三点和四点提醒我喝水','提醒我喝水，下午三点和四点']) {
    const result=chatReminder(q,pending,now);
    assert.equal(result?.updateId,pending.id,q);
    assert.deepEqual(result.items.map(r=>r.dueAt),[tomorrow(15),tomorrow(16)],q);
    assert.ok(result.items.every(r=>r.text==='喝水'));
  }
  assert.equal(chatReminder('下午三点和四点出门合适吗',pending,now),null);
  assert.equal(chatReminder('下午三点和四点提醒我吃饭',pending,now).updateId,undefined);
  assert.equal(chatReminder('下午三点和四点',null,now),null);
  const invalid=chatReminder('明天八点和25点提醒我喝水',pending,now);
  assert.ok(invalid.error);
  assert.equal(invalid.updateId,pending.id);
});

test('时间放在事项后面也更新原待办，不提前到今天，不挪用另一件事的日期',()=>{
  const {pending}=fixture();
  const r=chatReminder('提醒我喝水，下午三点',pending,now);
  assert.deepEqual(r,{updateId:pending.id,text:'喝水',dueAt:tomorrow(15)});
  const other=chatReminder('提醒我买菜，下午三点',pending,now);
  assert.deepEqual(other,{text:'买菜',dueAt:new Date(2026,11,31,15).toISOString()});
  assert.equal(chatReminder('提醒我喝水，今天下午三点',pending,now).dueAt,other.dueAt);
});

test('补多个时间只写一次，容量不足、写盘失败均完整保留未定时待办',()=>{
  const {store,pending}=fixture();
  const more=[{text:pending.text,dueAt:tomorrow(16)}];
  const assign=()=>store._scheduleTodo(pending.id,tomorrow(15),more);
  const before=structuredClone(pending);
  store.reminders.items.push(...Array.from({length:199},(_,id)=>({id:'r-'+id,done:false})));
  assert.throws(assign,{code:'REMINDER_LIMIT'});
  assert.deepEqual(pending,before);
  store.reminders.items[1].done=true;
  const all=structuredClone(store.reminders.items);
  store.saveReminders=()=>{throw Error('写盘失败');};
  assert.throws(assign,/写盘失败/);
  assert.deepEqual(store.reminders.items,all);
  let writes=0;
  store.saveReminders=()=>{writes++;};
  assign();
  assert.equal(writes,1);
  assert.equal(store.reminders.items.length,200);
  assert.equal(store.reminders.items[0],pending);
  assert.equal(pending.dueAt,tomorrow(15));
  assert.equal(store.reminders.items.at(-1).dueAt,tomorrow(16));
});

test('过期的提醒回执和完成操作不能吞掉同编号的新提醒',()=>{
  const {store,pending}=fixture();
  store._scheduleTodo(pending.id,tomorrow(15));
  const at = new Date(2027,0,1,16);
  store.markReminderDelivered(pending.id,at,tomorrow(13));
  assert.equal(pending.deliveredAt,undefined);
  assert.throws(()=>store.markReminderDone(pending.id,tomorrow(13)),/已变更/);
  assert.equal(pending.done,false);
  store.markReminderDelivered(pending.id,at,tomorrow(15));
  assert.equal(pending.deliveredAt,at.toISOString());
  store.markReminderDone(pending.id,tomorrow(15));
  assert.equal(pending.done,true);
});
