const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readAttachment, nextFileCue, resetFileWalk } = require('../core/fileaccess');

test('手选文件单独授权，目录授权与程序数据保护仍然生效', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-attach-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '笔记.custom');
  fs.writeFileSync(file, '白色小花'.repeat(2200));
  const cfg = { enabled: false, allowedDirs: [] };
  assert.equal((await readAttachment(file, cfg)).ok, false);
  const picked = await readAttachment(file, cfg, { picked: true });
  assert.ok(picked.ok && picked.truncated);
  assert.equal(picked.content.length, 8000);
  assert.equal((await readAttachment(file, { ...cfg, denyDirs: [root] }, { picked: true })).ok, false);
  const limited = { enabled: true, allowedDirs: [root], allowedExt: ['.csv'] };
  assert.equal((await readAttachment(file, limited)).ok, false);
});

test('常见中文编码、无扩展名文本与 CSV 可读，任意二进制不能伪装成文本', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-format-'));
  t.after(() => { resetFileWalk(); fs.rmSync(root, { recursive: true, force: true }); });
  const file = path.join(root, 'README');
  const cfg = { enabled: true, allowedDirs: [root] };
  fs.writeFileSync(file, Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
  assert.equal((await readAttachment(file, cfg)).content, '中文');
  fs.writeFileSync(file, Buffer.from([0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]));
  assert.equal((await readAttachment(file, cfg)).content, '中文');
  fs.writeFileSync(file, Buffer.from([0, 1, 2, 3, 4, 5]));
  assert.equal((await readAttachment(file, cfg)).ok, false);
  fs.writeFileSync(path.join(root, '鸟.csv'), '名字,羽毛\n燕子,黑色');
  const cue = await nextFileCue({ ...cfg, autonomousDirs: [root] });
  assert.equal(cue.text, '鸟.csv');
  assert.match(cue.lines[0], /燕子/);
});
