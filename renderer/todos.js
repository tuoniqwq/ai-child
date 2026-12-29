// 待办列表和聊天里的提醒卡片共用完成操作。只在卡片还显示时保留它的引用。
function createTodoView({ $, messagesEl, addBubble, fmtTime, friendlyError, openModal, closeModal, trimBubbles, scrollBottom, dismissReminder, earlyReminders }) {
  const cards = new Map();
  const list = $('todos-list');
  const displayFields = ['text', 'done', 'dueAt', 'targetDate', 'cancelled', 'deliveredAt', 'overdue'];
  let rows = new Map();
  const pageSize=200;
  let visibleCount=pageSize;
  let todosRevision = 0;
  let scheduled = null;

  function refreshOpenTodos() {
    if (!$('todos-modal').classList.contains('hidden')) return refreshTodos();
  }

  // 多条提醒同时送达时，每一条都回执，列表只需拉取最新状态。
  function scheduleRefresh() {
    if (scheduled !== null || $('todos-modal').classList.contains('hidden')) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      refreshOpenTodos();
    }, 0);
  }
  function retireCard(item) {
    const card = cards.get(item.id);
    if (!card || (!item.cancelled && card.dataset.dueAt === (item.dueAt || ''))) return;
    forgetReminder(card);
    delete card.dataset.reminderId;
    card.classList.add('done');
    const button = card.querySelector('button');
    button.disabled = true;
    button.textContent = item.cancelled ? '已取消' : '已改期';
  }
  window.child.onTodosChanged(item => {
    if (item) {
      const pending=earlyReminders.get(item.id);
      if(pending && (item.cancelled || pending.dueAt!==item.dueAt)) earlyReminders.delete(item.id);
      retireCard(item);
    }
    scheduleRefresh();
  });

  async function completeTodo({id, dueAt}, control) {
    control.disabled = true;
    try {
      const result = await window.child.todoDone(id, dueAt);
      if (!result?.items?.some(item=>item.id===id && item.done)) throw new Error('找不到这条待办，请重新打开列表。');
      const card = cards.get(id);
      if (card) {
        dismissReminder(card);
        card.classList.add('done');
        const btn = card.querySelector('button');
        btn.disabled = true;
        btn.textContent = '已完成';
        card.querySelector('.rc-time').textContent = '';
      }
      await refreshOpenTodos();
    } catch (e) {
      if (!control.closest('.reminder-card.done')) control.disabled = false;
      if (control.type==='checkbox') control.checked = false;
      addBubble('note', '待办未完成：' + friendlyError(e));
    }
  }

  function todoScheduleForm(item, draft) {
    const form = document.createElement('form');
    form.className = 'todo-schedule';
    const input = document.createElement('input');
    input.type = 'datetime-local';
    input.setAttribute('aria-label', '提醒时间：'+item.text);
    input.dataset.todoId = item.id;
    input.required = true;
    input.value = draft || '';
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = '设提醒';
    input.oninput = () => input.setCustomValidity('');
    form.onsubmit = async e => {
      e.preventDefault();
      btn.disabled = true;
      try {
        await window.child.todoSchedule(item.id,input.value);
      } catch (err) {
        input.setCustomValidity(friendlyError(err));
        input.reportValidity();
        btn.disabled = false;
      }
    };
    form.append(input,btn);
    return form;
  }

  function todoTimeLabel(item) {
    if (item.cancelled) return '已取消';
    if (!item.dueAt) return (item.targetDate ? item.targetDate + ' · ' : '') + '未设提醒时间';
    if (item.deliveredAt) return '已提醒：' + fmtTime(item.deliveredAt);
    return (item.overdue ? '已过点：' : '') + fmtTime(item.dueAt);
  }

  function todoRow(item, draft) {
    const row = document.createElement('div');
    row.className = 'todo-row' + (item.done ? ' done' : '');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!item.done;
    box.disabled = !!item.done;
    box.addEventListener('change', () => completeTodo(item,box));
    const main = document.createElement('div');
    main.className = 'todo-main';
    const text = document.createElement('div');
    text.className = 'todo-text';
    text.textContent = item.text;
    const time = document.createElement('div');
    time.className = 'todo-time' + (item.overdue ? ' overdue' : '');
    time.textContent = todoTimeLabel(item);
    if (item.deliveredAt && item.dueAt) time.title = '原定：' + fmtTime(item.dueAt);
    main.appendChild(text);
    main.appendChild(time);
    if (!item.done && !item.dueAt) main.appendChild(todoScheduleForm(item,draft));
    row.appendChild(box);
    row.appendChild(main);
    return row;
  }

  function showHint(text) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    list.replaceChildren(p);
    rows.clear();
  }

  function renderTodos(items) {
    if (!items.length) {
      showHint('还没有任何待办。在聊天里说"提醒我明天九点交材料"，它就会记下来。');
      return;
    }
    const next = new Map();
    const ordered = [];
    for (const item of items.slice(0,visibleCount)) {
      const previous = next.has(item.id) ? undefined : rows.get(item.id);
      let entry = previous;
      if (!previous || !displayFields.every(key => item[key] === previous.item[key])) {
        const draft = previous?.row.querySelector('[data-todo-id]')?.value;
        entry = { item, row:todoRow(item, draft) };
      }
      next.set(item.id, entry);
      ordered.push(entry.row);
    }
    if(items.length>visibleCount) {
      const more=document.createElement('button');
      more.className='mini todo-more';
      more.textContent='显示更多（还有 '+(items.length-visibleCount)+' 条）';
      more.addEventListener('click',()=>{
        visibleCount+=pageSize;
        renderTodos(items);
      });
      ordered.push(more);
    }
    if (!rows.size) {
      list.replaceChildren(...ordered);
      rows = next;
      return;
    }
    // 先移除失效的行。比如第一条移到已完成区时，其余 199 行都不用挪动，
    // 编辑中的日期框也能保留焦点、未填完整的时间和错误提示。
    const keep = new Set(ordered);
    for (const row of Array.from(list.children)) {
      if (!keep.has(row)) row.remove();
    }
    let cursor = list.firstElementChild;
    for (const row of ordered) {
      if (row === cursor) cursor = cursor.nextElementSibling;
      else list.insertBefore(row, cursor);
    }
    rows = next;
  }

  async function refreshTodos() {
    clearTimeout(scheduled);
    scheduled = null;
    const revision = ++todosRevision;
    try {
      const result = await window.child.todosList();
      if (revision === todosRevision) renderTodos(result?.items || []);
    } catch (e) {
      if (revision === todosRevision) showHint('待办读不出来：' + friendlyError(e));
    }
  }

  function openTodos() {
    openModal('todos-modal');
    refreshTodos();
  }

  // 重复投递只补回执，例如上次写入已提醒状态时临时失败。
  function appendReminder(r) {
    const acknowledge = () => window.child.reminderRendered(r.id,r.dueAt).then(scheduleRefresh).catch(err => console.error('[提醒] 回执失败', err));
    retireCard(r);
    if (cards.has(r.id)) {
      acknowledge();
      return;
    }
    const card = document.createElement('div');
    card.className = 'reminder-card';
    card.dataset.reminderId = r.id;
    card.dataset.dueAt = r.dueAt || '';
    const text = document.createElement('span');
    text.className = 'rc-text';
    text.textContent = '该提醒你了：' + (r.text || '');
    const time = document.createElement('span');
    time.className = 'rc-time';
    time.textContent = fmtTime(r.dueAt);
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = '完成了';
    btn.addEventListener('click', () => completeTodo(r,btn));
    card.appendChild(text);
    card.appendChild(time);
    card.appendChild(btn);
    cards.set(r.id, card);
    messagesEl.appendChild(card);
    trimBubbles();
    scrollBottom(card);
    acknowledge();
  }

  function forgetReminder(card) {
    const id = card.dataset.reminderId;
    if (id && cards.get(id) === card) {
      cards.delete(id);
      dismissReminder(card);
    }
  }

  $('btn-todos').addEventListener('click', openTodos);
  $('todos-close').addEventListener('click', () => closeModal('todos-modal'));
  return { openTodos, refreshTodos, todoRow, appendReminder, forgetReminder };
}
