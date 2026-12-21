// 聊天记录按月份建立快照。只保存首页和翻页游标，离开时释放快照引用和图片观察。
function createHistoryView({ $, messagesEl, addBubble, friendlyError, openModal, closeModal, bubbleForMessage, stopWatchingThumbs }) {
  const list = $('history-list');
  const select = $('history-month');
  const status = $('history-status');
  const older = $('history-older');
  const newer = $('history-newer');
  const historyTrail = [null];
  let historyRequest = 0;
  let historyNext = null;
  let historyFirst = null;

  function resetHistory() {
    historyFirst = null;
    historyNext = null;
    historyTrail.length = 1;
    older.disabled = newer.disabled = true;
    stopWatchingThumbs(list);
    list.replaceChildren();
  }

  function renderPage(page) {
    const frag = document.createDocumentFragment();
    for (const item of page.messages) frag.appendChild(bubbleForMessage(item));
    stopWatchingThumbs(list);
    list.replaceChildren(frag);
    list.scrollTop = list.scrollHeight;
    status.textContent = page.warning || (page.messages.length ? '' : '这个月没有聊天记录。');
  }

  // 找纸条时沿用正常翻页的游标。旧存档可能只有时间和正文，需要在同一时刻的页上核对。
  function mayContainNote(page, note) {
    return page.messages.some(item => item.role === 'assistant' &&
      (item.archiveId === note.id || (note.time && note.text && item.time === note.time)));
  }

  async function showHistoryPage(depth, cursor, note) {
    const request = ++historyRequest;
    const month = select.value;
    status.textContent = '正在读取…';
    older.disabled = newer.disabled = true;
    let unrendered = null;
    try {
      while (true) {
        // 返回首页时复用同一页，避免新消息挤走页边界的一条。
        const page = depth === 0 && historyFirst ? historyFirst : await window.child.historyPage(month, cursor);
        if (request !== historyRequest) return;
        if (depth === 0) historyFirst = page;
        historyTrail[depth] = cursor;
        historyTrail.length = depth + 1;
        historyNext = page.nextCursor;
        if (!note || historyNext === null || mayContainNote(page, note)) {
          renderPage(page);
          unrendered = null;
          if (!note || highlightPaperIn(list, note) || historyNext === null) return true;
        } else {
          unrendered = page;
        }
        cursor = historyNext;
        depth++;
      }
    } catch (err) {
      if (request !== historyRequest) return;
      if (unrendered) renderPage(unrendered);
      status.textContent = '读取记录失败：' + friendlyError(err);
    } finally {
      if (request === historyRequest) {
        older.disabled = historyNext === null;
        newer.disabled = historyTrail.length < 2;
      }
    }
  }

  async function openHistory(month, note) {
    const request = ++historyRequest;
    openModal('history-modal');
    select.replaceChildren();
    status.textContent = '正在查找月份…';
    resetHistory();
    try {
      const months = await window.child.historyMonths();
      if (request !== historyRequest) return;
      for (const key of months) select.add(new Option(key, key));
      if (!months.length) {
        status.textContent = '还没有保存的聊天记录。';
        return;
      }
      if (months.includes(month)) select.value = month;
      return await showHistoryPage(0, null, select.value === month ? note : null);
    } catch (err) {
      if (request === historyRequest) status.textContent = '读取月份失败：' + friendlyError(err);
    }
  }

  function highlightPaperIn(list, note) {
    const bubbles = Array.from(list.querySelectorAll('.msg.child'));
    const hit = bubbles.find(bubble => bubble.dataset.messageId === note.id)
      || (note.time && note.text && bubbles.find(bubble =>
        bubble.dataset.messageTime === note.time && bubble.textContent.trim().startsWith(note.text)));
    if (!hit) return false;
    hit.scrollIntoView({ block:'center' });
    hit.animate([{ outline:'2px solid #a15a35' }, { outline:'2px solid transparent' }], { duration:3200 });
    return true;
  }

  async function focusPaperNote(note) {
    if (highlightPaperIn(messagesEl, note)) return;
    const request = ++historyRequest;
    try {
      const location = await window.child.paperHistoryLocation(note);
      if (request !== historyRequest) return;
      if (!location) return await openHistory();
      await openHistory(location.month, { ...note, time:location.time || note.time });
    } catch (err) {
      if (request === historyRequest) addBubble('note', '纸条对应的聊天记录暂时读不到：' + friendlyError(err));
    }
  }

  function closeHistory() {
    historyRequest++;
    resetHistory();
    closeModal('history-modal');
    $('btn-history').focus();
  }

  $('btn-history').addEventListener('click', () => openHistory());
  select.addEventListener('change', () => {
    resetHistory();
    showHistoryPage(0, null);
  });
  older.addEventListener('click', () => {
    if (historyNext !== null) showHistoryPage(historyTrail.length, historyNext);
  });
  newer.addEventListener('click', () => {
    if (historyTrail.length > 1) showHistoryPage(historyTrail.length - 2, historyTrail.at(-2));
  });
  $('history-close').addEventListener('click', closeHistory);
  return { openHistory, closeHistory, focusPaperNote, historyTrail };
}
