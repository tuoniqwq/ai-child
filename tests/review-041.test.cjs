const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Brain } = require('../core/brain');
const { MemoryStore } = require('../core/memory');
const { archiveExportText, formatRecord } = require('../core/archive-text');
const { readHistoryPage, listHistoryMonths } = require('../core/historyview');
const { buildSystemPrompt } = require('../core/prompt');
const { startProactive } = require('../core/proactive');
const { isInside, readMentionedAttachment } = require('../core/fileaccess');

function temporary(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent, 'child-review-041-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('归档保留正文里的图片字样、标记、原始时刻与真正的作品元数据', async t => {
  const store = new MemoryStore(temporary(t));
  const time = '2020-02-02T08:00:00.123Z';
  const image = '图片/画-确实保存.png';
  const original = { role:'assistant', time, image, drawingSubject:'树枝', archiveId:'new',
    content:'这里是正文\r\n<!-- ai-child:' + 'b'.repeat(64) + ':1 -->\n  图片：图片/画-示例.png' };
  const record = formatRecord(original, new Map());
  const old = '<!-- ai-child:' + 'a'.repeat(64) + ':1 -->\n- 2020/2/1 12:00:00 他：旧归档\n';
  const archive = path.join(store.dir, '归档');
  fs.mkdirSync(archive);
  fs.writeFileSync(path.join(archive, '2020-02.md'), old + record.text);
  assert.deepEqual((await readHistoryPage(store, '2020-02')).messages.at(-1),
    { role:'assistant', time, image, drawingSubject:'树枝', content:original.content });
  const exported = archiveExportText(old + record.text, new Set());
  assert.ok(exported.includes(original.content));
  assert.ok(exported.includes('  图片：' + image));
  assert.ok(exported.includes('旧归档'));
  assert.ok(!exported.includes('<!-- ai-child-meta:'));
});

test('复用已经建立的月归档索引，只打开当前页的文件', async t => {
  const store = new MemoryStore(temporary(t));
  const archive = path.join(store.dir, '归档');
  fs.mkdirSync(archive);
  for (const month of ['01','02','03']) {
    const key = '2020-' + month;
    const sample = { role:'user', time:key + '-15T08:00:00Z', content:key, archiveId:key };
    fs.writeFileSync(path.join(archive, key + '.md'), formatRecord(sample, new Map()).text);
  }
  assert.equal((await listHistoryMonths(store)).length, 3);
  const open = fs.promises.open, opened = [];
  fs.promises.open = async (file, ...args) => {
    if (path.dirname(file) === archive) opened.push(path.basename(file));
    return open(file, ...args);
  };
  try { assert.equal((await readHistoryPage(store, '2020-02')).messages[0].content, '2020-02'); }
  finally { fs.promises.open = open; }
  assert.deepEqual(opened, ['2020-02.md']);
});

test('部分历史损坏时留底并保留好记录，失败的同步消息也不会混进下一次保存', t => {
  const dir = temporary(t);
  const filename = path.join(dir, 'chat-history.json');
  const raw = '{"messages":[null,{"role":"user","content":"旧消息"}]}';
  fs.writeFileSync(filename, raw);
  const store = new MemoryStore(dir);
  const backup = fs.readdirSync(dir).find(name => name.startsWith('chat-history.json.broken-'));
  assert.equal(fs.readFileSync(path.join(dir, backup), 'utf8'), raw);
  assert.equal(store.buildMessages('测试').at(-1).content, '旧消息');
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === filename) throw Error('模拟写失败');
    return rename(from, to);
  };
  try { assert.throws(() => store.addMessage('assistant', '没存好的消息'), /模拟写失败/); }
  finally { fs.renameSync = rename; }
  store.addMessage('assistant', '新消息');
  assert.deepEqual(JSON.parse(fs.readFileSync(filename, 'utf8')).messages.map(m => m.content), ['旧消息', '新消息']);
});

test('持续有绘画愿望也不挤掉主动联网、读文件和纯文字轮次', async t => {
  const store = new MemoryStore(temporary(t));
  Object.assign(store.settings, { proactive:true, web:{enabled:true,autonomous:true},
    fileAccess:{enabled:true,autonomousDirs:[store.dir]}, image:{enabled:true,autonomous:true} });
  const picked = [];
  const hooks = {
    tryWebCue: async () => { picked.push('联网'); return null; },
    tryFileCue: async () => { picked.push('文件'); return null; },
    tryDrawCue: async (_now, subject) => { picked.push(subject); return { type:'draw',text:'画好了' }; },
    nextDrawingWish: () => ({subject:'画画'})
  };
  const brain = { hasUsable:() => true, chat:async () => ({reply:'本机模拟回复'}) };
  const loop = startProactive(store, brain, () => {}, () => {}, hooks);
  t.after(() => loop.stop());
  for (let i = 0; i < 8; i++) {
    store.emotion.lastInteraction = new Date(Date.now() - 4 * 3600000).toISOString();
    store.emotion.lastProactiveTry = '';
    store.emotion.recentProactive = [];
    const before = picked.length;
    await loop.tickNow();
    if (picked.length === before) picked.push('纯文字');
  }
  assert.deepEqual(picked, ['联网','文件','画画','纯文字','联网','文件','画画','纯文字']);
});

test('长人设在最小预算下仍保留说话偏好', t => {
  const store = new MemoryStore(temporary(t));
  store.settings.prompt = { maxChars:1200, speechPreference:'叫我青禾' };
  store.persona.selfNote = '长'.repeat(1800);
  const stats = {};
  const text = buildSystemPrompt(store, '测试', { stats });
  assert.ok(text.includes('叫我青禾') && text.includes('按本轮要求说完整'));
  assert.ok(text.length <= 1200);
  assert.ok(stats.trimmed.includes('身份背景（截短）'));
});

test('流式回复结束过早时保留已显示的字并报告中断', async t => {
  const brain = new Brain({ settings:{active:'fixture',providers:[{id:'fixture'}]},
    getProvider:() => ({model:'fixture'}), getApiKey:() => '', isUsableProvider:() => true });
  const content = '这句话开头发出来了，但发送还没有完整结束';
  const sse = 'data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\n\n';
  t.mock.method(global, 'fetch', async () => new Response(sse));
  const drawn = [];
  await assert.rejects(brain.chatStream([{role:'user',content:'测试'}], null, piece => drawn.push(piece)), /没有收到结束标记/);
  assert.equal(drawn.join(''), content);
});

test('权限检查认目录分隔符，点名阅读区分没有找到与找到空文件', async t => {
  const dir = temporary(t);
  assert.ok(isInside(path.join(dir, '..notes.txt'), dir));
  assert.ok(!isInside(path.join(dir, '..', 'notes.txt'), dir));
  const cfg = {enabled:true, allowedDirs:[dir], autonomousDirs:[dir]};
  fs.writeFileSync(path.join(dir, '样例.txt'), '');
  assert.match((await readMentionedAttachment('请打开样例.txt', cfg, 100)).reason, /找到了.*没有可发送/);
  assert.match((await readMentionedAttachment('请打开别的文件.txt', cfg, 100)).reason, /找不到/);
});
