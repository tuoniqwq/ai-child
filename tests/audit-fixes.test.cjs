const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryStore } = require('../core/memory');
const { Brain } = require('../core/brain');
const { readMentionedAttachment } = require('../core/fileaccess');
const { looksLikeDrawAsk } = require('../core/image');
const { fillArchivedDiaryGaps } = require('../core/diary');
const { localDateKey, estimateTokens } = require('../core/util');
const { buildDiaryPrompt } = require('../core/prompt');
const { reflect } = require('../core/reflect');
const { applyPack, packForExport } = require('../core/pack');
const { startReminderLoop, dueReminders } = require('../core/reminders');
const { proactiveGate } = require('../core/proactive');
const { writeDiary } = require('../core/diary');
const { recentMarkers, formatRecord, archiveExportText } = require('../core/archive-text');
const { runBackup } = require('../core/backup');
const log = require('../core/log');

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-audit-fixes-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return dir;
}

test('结构损坏的聊天先保全原字节，保全失败时禁止覆盖', t => {
  const root = temporary(t);
  const original = '{"messages":{"note":"旧数据"}}';
  const filename = 'chat-history.json';
  const dest = path.join(root, filename);
  fs.writeFileSync(dest, original);
  const move = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (from === dest) throw Error('模拟被占用');
    return move(from, to);
  };
  try {
    const blocked = new MemoryStore(root);
    assert.throws(() => blocked.addMessage('user', '新消息'), /无法保留原件/);
    assert.equal(fs.readFileSync(dest, 'utf8'), original);
  } finally { fs.renameSync = move; }
  new MemoryStore(root).addMessage('user', '新消息');
  const backup = fs.readdirSync(root).find(name => name.startsWith(filename + '.broken-'));
  assert.equal(fs.readFileSync(path.join(root, backup), 'utf8'), original);
});

test('点名读文件只认明确请求和唯一准确匹配，保留双重授权与长度上限', async t => {
  const root = temporary(t);
  const dirs = Array.from({length:12}, (_, i) => fs.mkdtempSync(path.join(root, '允许' + i + '-')));
  const cfg = { enabled:true, allowedDirs:dirs, autonomousDirs:dirs, maxKB:50 };
  fs.writeFileSync(path.join(dirs[8], '笔记.txt'), '模拟正文'.repeat(150));
  for (const message of ['不要打开笔记.txt','刚才提到了笔记.txt','看看笔记.txt这个名字']) {
    assert.equal(await readMentionedAttachment(message, cfg, 40), null);
  }
  const unique = await readMentionedAttachment('帮我看看桌面的《笔记.txt》', cfg, 40);
  assert.equal(unique.name, '笔记.txt');
  assert.equal(unique.content.length, 40);
  assert.equal(unique.truncated, true);
  for (const [query,name] of [
    ['请看下笔记.txt','笔记.txt'],
    ['打开 notes.backup.txt','notes.backup.txt'],
    ['打开 我的笔记.txt','我的笔记.txt']
  ]) {
    fs.writeFileSync(path.join(dirs[8],name),'测试正文');
    assert.equal((await readMentionedAttachment(query,cfg,40)).name,name);
  }
  const denied = await readMentionedAttachment('读取笔记.txt', { ...cfg, allowedDirs:[] }, 40);
  assert.match(denied.reason, /允许读取.*主动阅读/);
  assert.doesNotMatch(denied.reason, /找到了|笔记.txt/);
  assert.equal(denied.content, undefined);
  const approximate = await readMentionedAttachment('打开笔.txt', cfg, 40);
  assert.match(approximate.reason, /近似文件.*笔记.txt/);
  assert.equal(approximate.content, undefined);
  fs.writeFileSync(path.join(dirs[10], '笔记.txt'), '第二份');
  const ambiguous = await readMentionedAttachment('打开笔记.txt', cfg, 40);
  assert.match(ambiguous.reason, /2 份同名/);
  assert.equal(ambiguous.content, undefined);
});

test('感谢和回顾作品不会触发新画图，明确请求仍能画', () => {
  for (const message of ['谢谢你给我画的猫','你昨天给我画了一只猫。','昨天你帮我画了一朵花']) {
    assert.equal(looksLikeDrawAsk(message), false);
  }
  assert.equal(looksLikeDrawAsk('给我画一只不戴帽子的猫'), true);
  assert.equal(looksLikeDrawAsk('画图：一只猫'), true);
});

test('首家只有缓冲文字时可切备用，已显示文字时保留原来的断线行为', async t => {
  const brain = new Brain({});
  brain._candidateOrder = () => ['first', 'second'];
  brain.isUsable = () => true;
  brain._label = id => id;
  brain._endpoint = id => ({cfg:{model:id},url:id});
  const requests = [];
  const event = text => 'data: ' + JSON.stringify({choices:[{delta:{content:text}}]}) + '\n\n';
  let words = '半句';
  t.mock.method(global, 'fetch', async id => {
    requests.push(id);
    if (id === 'second') return new Response(event('备用回复') + 'data: [DONE]\n');
    return new Response(event(words) + 'data: {"error":{"message":"模拟断线"}}\n');
  });
  const shown = [];
  assert.equal((await brain.chatStream([], null, text => shown.push(text))).provider, 'second');
  assert.deepEqual(requests, ['first','second']);
  assert.deepEqual(shown, ['备用回复']);
  requests.length = 0;
  words = '这是一段已经发到窗口中的测试文字。';
  await assert.rejects(brain.chatStream([], null, () => {}), /模拟断线/);
  assert.deepEqual(requests, ['first']);
});

test('空流后重试，两次响应各记录一次用量', async t => {
  t.mock.method(console, 'log', () => {});
  const brain = new Brain({});
  brain._endpoint = () => ({cfg:{model:'fixture'},url:'fixture'});
  brain._label = id => id;
  const usage = [];
  brain.onUsage = record => usage.push([record.prompt,record.completion,record.chars]);
  let calls = 0;
  t.mock.method(global, 'fetch', async () => {
    const data = ++calls === 1
      ? {choices:[],usage:{prompt_tokens:10,completion_tokens:1}}
      : {choices:[{delta:{content:'正常回复'}}],usage:{prompt_tokens:8,completion_tokens:2}};
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n');
  });
  const messages = [{role:'system',content:'设'}, ...Array.from({length:22},()=>({role:'user',content:'问'}))];
  assert.equal(await brain._request('fixture', messages, null, true, () => {}), '正常回复');
  assert.deepEqual(usage, [[10,1,23],[8,2,25]]);
});

test('导入相同 archiveId 的近期聊天时忽略 JSON 属性顺序', t => {
  const root = temporary(t);
  const source = new MemoryStore(path.join(root,'source'));
  const target = new MemoryStore(path.join(root,'target'));
  const time = new Date(2026,11,4,12).toISOString();
  source.history.messages = [{role:'user',content:'同一条',time,archiveId:'same'}];
  target.history.messages = [{archiveId:'same',time,content:'同一条',role:'user'}];
  source.saveHistory();
  target.saveHistory();
  assert.equal(applyPack(target, packForExport(source)).ok, true);
  assert.equal(fs.existsSync(path.join(target.dir,'归档','2026-12.md')), false);
});

test('按归档活动跳过空白占位，日记和摘要受 token 预算限制', async t => {
  const store = new MemoryStore(temporary(t));
  const now = new Date(2026,11,2,18);
  store.appendDiaryEntry({date:'2026-11-29',content:'此前的日记'});
  const old = {role:'user',content:'归档里的旧对话',archiveId:'old',time:new Date(2026,11,1,0,7).toISOString()};
  store._archive([old]);
  const archive = path.join(store.dir,'归档');
  fs.renameSync(path.join(archive,'2026-12.md'),path.join(archive,'2026-11.md'));
  assert.deepEqual((await fillArchivedDiaryGaps(store,now,()=>{})).filled,['2026-11-30']);
  store.history.messages = Array.from({length:82},(_, i)=>({
    role:'user',content:'长'.repeat(8000),time:now.toISOString(),archiveId:'long-'+i
  }));
  assert.ok(estimateTokens(buildDiaryPrompt(store,now)) <= 6553);
  const prompts = [];
  const brain = {chat:async ([m])=>{prompts.push(m.content);return {reply:prompts.length===1?'{}':'浓缩摘要'};}};
  await reflect(store,brain,()=>{});
  assert.equal(prompts.length,2);
  assert.ok(estimateTokens(prompts[1]) <= 6553);
  assert.equal(store.history.messages.length,81);
  assert.match(fs.readFileSync(path.join(archive,localDateKey(now).slice(0,7)+'.md'),'utf8'),/长{8000}/);
});

test('日志轮转后，后续日志继续写入轮转文件', t => {
  const root = temporary(t);
  const dir = path.join(root,'日志');
  log.install(root);
  const original = path.join(dir,localDateKey(new Date())+'.log');
  fs.writeFileSync(original,'已有日志');
  fs.truncateSync(original,5*1024*1024);
  log.write('轮转第一行');
  log.write('轮转第二行');
  assert.equal(fs.statSync(original).size,5*1024*1024);
  const rotated = fs.readdirSync(dir).find(name => name !== path.basename(original));
  assert.match(fs.readFileSync(path.join(dir,rotated),'utf8'),/轮转第一行[\s\S]*轮转第二行/);
});

test('待办满时保留未完成提醒，给新提醒让位时优先清理完成项', t => {
  const dir = temporary(t);
  const store = new MemoryStore(dir);
  const dueAt = new Date().toISOString();
  store.reminders.items = Array.from({length:200},(_,i)=>({id:'old-'+i,text:'待办'+i,dueAt,done:false}));
  store.saveReminders();
  assert.throws(() => store.addReminder({text:'新的待办',dueAt}), {code:'REMINDER_LIMIT'});
  assert.equal(new MemoryStore(dir).reminders.items[0].id,'old-0');
  store.markReminderDone('old-140');
  const added = store.addReminder({text:'新的待办',dueAt});
  const ids = new MemoryStore(dir).reminders.items.map(r=>r.id);
  assert.equal(ids.length,200);
  assert.ok(ids.includes('old-0') && ids.includes(added.id));
  assert.ok(!ids.includes('old-140'));
});

test('后台暂未显示的提醒可在重启后补发，显示回执才停止补发', t => {
  const dir = temporary(t);
  const store = new MemoryStore(dir);
  const r = store.addReminder({text:'到期测试',dueAt:new Date(Date.now()-1000).toISOString()});
  const queued = [];
  const stop = startReminderLoop(store,r=>{queued.push(r.id);return false;},()=>{});
  try { stop.checkNow(); } finally { stop(); }
  assert.deepEqual(queued,[r.id]);
  const afterRestart = new MemoryStore(dir);
  assert.deepEqual(dueReminders(afterRestart).map(r=>r.id),[r.id]);
  afterRestart.markReminderDelivered(r.id);
  assert.deepEqual(dueReminders(new MemoryStore(dir)),[]);
});

test('相同短请求遇到空流直接试下一家', async t => {
  const brain = new Brain({});
  brain._candidateOrder = () => ['first','second'];
  brain.isUsable = () => true;
  brain._label = id => id;
  brain._endpoint = id => ({cfg:{model:id},url:id});
  const requests = [];
  t.mock.method(global,'fetch',async url=>{
    requests.push(url);
    const data = url === 'first' ? '' : 'data: {"choices":[{"delta":{"content":"备用回复"}}]}\n';
    return new Response(data+'data: [DONE]\n');
  });
  const answer = await brain.chatStream([{role:'system',content:'设定'},{role:'user',content:'你好'}],null,()=>{});
  assert.equal(answer.provider,'second');
  assert.deepEqual(requests,['first','second']);
});

test('备用模型限制请求总量，保留文件问题和节选', async t => {
  const brain = new Brain({});
  const {sumTokens} = require('../core/util');
  brain._endpoint = () => ({cfg:{model:'small',contextTokens:1000,maxTokens:600},url:'fixture'});
  const text = '总结主要结论。\n\n附件《笔记.txt》\n'+'正'.repeat(1200);
  const messages = [{role:'system',content:'设'.repeat(380)},{role:'user',content:text}];
  let actual;
  t.mock.method(global,'fetch',async (_url,opt)=>{
    actual = JSON.parse(opt.body);
    return new Response(JSON.stringify({choices:[{message:{content:'测试回复'}}]}));
  });
  await brain._request('small',messages,'附件只作为资料',false,null,{attachmentStart:text.indexOf('附件《')});
  assert.match(actual.messages.at(-1).content,/^总结主要结论。\n\n附件《笔记.txt》（节选）\n正+/u);
  assert.ok(sumTokens(actual.messages)+4*actual.messages.length+4+actual.max_tokens <= 1000);
  assert.equal(messages.at(-1).content,text);
});

test('关闭闹别扭时已有状态不会拖慢主动联系', () => {
  const now = new Date();
  const store = {settings:{proactiveMinutes:25,sulk:{enabled:false}},emotion:{
    lastInteraction:new Date(now-26*60000).toISOString(), sulkSince:new Date(now-3*86400000).toISOString()
  }};
  assert.equal(proactiveGate(store,now,[]).ask,true);
  store.settings.sulk.enabled=true;
  assert.match(proactiveGate(store,now,[]).why,/120/);
});

test('同日手写两篇日记，重写 Markdown 时保留各自的心里话', async t => {
  const store = new MemoryStore(temporary(t));
  const first = new Date(2026,11,15,10);
  const second = new Date(2026,11,15,20);
  const brain = {chat:async ()=>({reply:JSON.stringify({content:'测试日记',innerVoice:'上午的心里话'})})};
  await writeDiary(store,brain,first,()=>{},{force:true});
  const reopened = new MemoryStore(store.dir);
  brain.chat = async ()=>({reply:JSON.stringify({content:'第二篇日记',innerVoice:'晚上的心里话'})});
  await writeDiary(reopened,brain,second,()=>{},{force:true});
  const md = fs.readFileSync(path.join(store.dir,'日记','2026-12-15.md'),'utf8');
  assert.match(md,/上午的心里话[\s\S]+晚上的心里话/u);
});

test('聊天导出略过已在近期记录中的归档副本，旧档行尾保留', () => {
  const duplicate = {role:'user',content:'同一条',archiveId:'shared'};
  const other = {role:'assistant',content:'应保留',archiveId:'other'};
  const archive = [duplicate,other].map(m=>formatRecord(m,new Map()).text).join('').replace(/\n/g,'\r\n');
  const seen = recentMarkers([duplicate]);
  const original = '旧档原文\r\n' + archive;
  const exported = archiveExportText(original,seen);
  assert.equal(exported,'旧档原文\r\n**它**（）：\r\n应保留\r\n');
  assert.equal(archiveExportText(archive,seen),'');
});

test('不同日期的快照保持独立，复制标志允许文件系统写时复制', t => {
  const root = temporary(t);
  const photo = path.join(root,'图片');
  fs.mkdirSync(photo);
  fs.writeFileSync(path.join(photo,'原图.png'),'只验证备份字节');
  const store = {dir:root,settings:{backup:{mirror:false}}};
  const copy = fs.copyFileSync;
  const flags = [];
  t.mock.method(fs,'copyFileSync',(src,dst,mode)=>{
    if (path.basename(src)==='原图.png') flags.push(mode);
    return copy(src,dst,mode);
  });
  const one = runBackup(store,'2026-12-14',()=>{});
  const two = runBackup(store,'2026-12-15',()=>{});
  assert.ok(one.ok && two.ok);
  assert.ok(flags.every(mode => (mode & fs.constants.COPYFILE_FICLONE) !== 0));
  fs.writeFileSync(path.join(two.dest,'图片','原图.png'),'第二天的改动');
  assert.equal(fs.readFileSync(path.join(one.dest,'图片','原图.png'),'utf8'),'只验证备份字节');
});
