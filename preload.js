// preload.js - 安全桥：渲染进程与主进程之间的窄接口
const { contextBridge, ipcRenderer, webUtils } = require('electron');

ipcRenderer.on('check-artwork', (event, dataUrl) => {
  const [port] = event.ports;
  if (!port) return;
  const img = new Image();
  const finish = valid => { port.postMessage(valid); port.close(); };
  img.onload = () => finish(img.naturalWidth > 0 && img.naturalHeight > 0);
  img.onerror = () => finish(false);
  img.src = dataUrl;
});

contextBridge.exposeInMainWorld('child', {
  getState: (consumePending) => ipcRenderer.invoke('get-state', consumePending),
  historyMonths: () => ipcRenderer.invoke('history-months'),
  undoChat: () => ipcRenderer.invoke('undo-chat'),
  historyPage: (month, cursor) => ipcRenderer.invoke('history-page', month, cursor),
  sendMessage: async text => {
    const result=await ipcRenderer.invoke('send-message',text);
    if(typeof result?.localText!=='string') return result;
    const {localText,...status}=result;
    // 维持原有窗口接口，先交付一次正文，随后才让发送方结束本轮。
    ipcRenderer.emit('chat-delta',null,localText);
    return status;
  },
  soundLevel: level => ipcRenderer.invoke('sound-level',level),
  soundClip: (samples,id,fromFile) => ipcRenderer.invoke('sound-clip',samples,id,fromFile),
  webSound: url => ipcRenderer.invoke('web-sound',url),
  cancelWebSound: () => ipcRenderer.invoke('web-sound-cancel'),
  setName: (name) => ipcRenderer.invoke('set-name', name),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  setActiveProvider: (id) => ipcRenderer.invoke('set-active-provider', id), // 点"默认"立刻生效
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  listModels: (req) => ipcRenderer.invoke('list-models', req),
  pickFile: () => ipcRenderer.invoke('pick-file'),
  onFileDrop: (cb) => {
    document.addEventListener('drop', e => {
      const file = e.dataTransfer?.files[0];
      if (!e.isTrusted || !file) return;
      e.preventDefault();
      const filePath = webUtils.getPathForFile(file);
      cb(() => filePath ? ipcRenderer.invoke('preview-dropped-file', filePath)
        : Promise.resolve({ ok: false, reason: '读不到拖入文件的位置，请点回形针选择文件。' }));
    });
  },
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  pickDir: () => ipcRenderer.invoke('pick-dir'),
  writeDiaryNow: () => ipcRenderer.invoke('write-diary-now'),
  testProvider: (id) => ipcRenderer.invoke('test-provider', id),
  exportData: (kind) => ipcRenderer.invoke('export-data', kind),
  avatarAssets: () => ipcRenderer.invoke('avatar-assets'),
  avatarState: () => ipcRenderer.invoke('avatar-state'),
  pat: () => ipcRenderer.invoke('pat'),
  petDrag: (phase, screenX, screenY) => ipcRenderer.invoke('pet-drag', { phase, screenX, screenY }),
  petMenu: () => ipcRenderer.invoke('pet-menu'),
  petNoteAction: (action, id) => ipcRenderer.invoke('pet-note-action', action, id),
  onAvatarChanged: cb => ipcRenderer.on('child-avatar-changed',()=>cb()),
  onPetNote: (cb) => ipcRenderer.on('child-pet-note', (_e, note) => cb(note)),
  onPetArt: cb => ipcRenderer.on('child-pet-art',(_e,src)=>cb(src)),
  onPaperFocus: (cb) => ipcRenderer.on('child-paper-focus', (_e, note) => cb(note)),
  paperHistoryLocation: note => ipcRenderer.invoke('paper-history-location', note),
  webSearch: (query) => ipcRenderer.invoke('web-search', query),
  proactiveNow: () => ipcRenderer.invoke('proactive-now'),
  pickImage: () => ipcRenderer.invoke('pick-image'),
  readImage: (rel, opts) => ipcRenderer.invoke('read-image', rel, opts),
  workshop: {
    atelier: (action,value,token) => ipcRenderer.invoke('workshop-atelier',action,value,token),
    skills: (action,value) => ipcRenderer.invoke('workshop-skills',action,value),
    story: (action,value) => ipcRenderer.invoke('workshop-story',action,value),
    living: () => ipcRenderer.invoke('workshop-living'),
    autoWater: value => ipcRenderer.invoke('workshop-auto-water', value),
    onLivingChanged: cb => ipcRenderer.on('child-living-changed',()=>cb()),
    wishes: () => ipcRenderer.invoke('workshop-wishes'),
    pin: (id) => ipcRenderer.invoke('workshop-pin', id),
    unpin: (id) => ipcRenderer.invoke('workshop-unpin', id),
    plant: (details=false) => ipcRenderer.invoke('workshop-plant',details),
    tend: (action, value) => ipcRenderer.invoke('workshop-tend', action, value),
    gallery: () => ipcRenderer.invoke('workshop-gallery'),
    picture: (rel) => ipcRenderer.invoke('workshop-picture', rel),
    savePicture: (edit) => ipcRenderer.invoke('workshop-save-picture', edit),
    topics: () => ipcRenderer.invoke('workshop-topics'),
    changeTopic: (action, value) => ipcRenderer.invoke('workshop-topic-change', action, value),
    room: (action, value) => ipcRenderer.invoke('workshop-room', action, value),
    paintTogether: (edit) => ipcRenderer.invoke('workshop-paint-together', edit),
    onPaintIdea: (cb) => ipcRenderer.on('child-paint-idea', (_e,idea) => cb(idea)),
    onChanged: (cb) => ipcRenderer.on('child-workshop-changed', () => cb())
  },
  todosList: () => ipcRenderer.invoke('todos-list'),
  todoDone: (id, dueAt) => ipcRenderer.invoke('todo-done', id, dueAt),
  todoSchedule: (id,value) => ipcRenderer.invoke('todo-schedule',id,value),
  onTodosChanged: (cb) => ipcRenderer.on('child-todos-changed', (_event, item) => cb(item)),
  reminderRendered: (id, dueAt) => ipcRenderer.invoke('reminder-rendered', id, dueAt),
  usageSummary: () => ipcRenderer.invoke('usage-summary'),
  timelineData: () => ipcRenderer.invoke('timeline-data'),
  growthAlbum: () => ipcRenderer.invoke('growth-album'),
  teachFact: (text) => ipcRenderer.invoke('teach-fact', text),
  onboardedDone: () => ipcRenderer.invoke('onboarded-done'),
  exportPack: selection => ipcRenderer.invoke('export-pack',selection),
  importPack: () => ipcRenderer.invoke('import-pack'),
  onNote: (cb) => ipcRenderer.on('child-note', (_e, msg) => cb(msg)),
  onProactive: (cb) => ipcRenderer.on('child-proactive', (_e, msg) => cb(msg)),
  onDelta: (cb) => ipcRenderer.on('chat-delta', (_e, chunk) => cb(chunk)),
  onExpression: (cb) => ipcRenderer.on('child-expression', (_e, p) => cb(p)),
  onReminder: (cb) => ipcRenderer.on('child-reminder', (_e, r) => cb(r)),
  onImage: (cb) => ipcRenderer.on('child-image', (_e, p) => cb(p))
});
