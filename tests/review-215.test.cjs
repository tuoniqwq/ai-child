'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {fixture} = require('./scenario.cjs');
const {readMentionedAttachment,readAttachment,nextFileCue,resetFileWalk} = require('../core/fileaccess');

function library(t) {
  const {s}=fixture(t);
  const dir=fs.mkdtempSync(path.join(s.dir,'files-'));
  const cfg={enabled:true,allowedDirs:[dir],autonomousDirs:[dir]};
  const put=(name,body=name)=>fs.writeFileSync(path.join(dir,name),body);
  return {dir,cfg,put,read:(text,settings=cfg)=>readMentionedAttachment(text,settings,100)};
}

test('点名按完整文件名找，带版本号、逗号、空格或书名号时不能误发短名文件',async t=>{
  const {put,read}=library(t);
  put('报告.txt');
  for(const name of ['报告.txt-修订版.txt','说明.v1-final.txt','资料.prod_backup.json','计划,样例.txt','甲 和 乙.md','报告.txt 的副本.txt']) {
    put(name);
    assert.equal((await read('帮我读一下《'+name+'》'))?.content,name);
  }
  assert.equal((await read('读一下说明.v1-final.txt'))?.content,'说明.v1-final.txt');
  assert.equal((await read('读一下报告.txt-修订版.txt'))?.content,'报告.txt-修订版.txt');
  assert.equal((await read('读《报告.txt-不存在.txt》'))?.content,undefined);
  assert.equal((await read('读一下「报告.txt」，帮我总结一下'))?.content,'报告.txt');
  assert.equal(await read('看看《报告.txt》这个名字'),null);
  for(const sep of ['，','和','、','\n']) {
    assert.match((await read('打开《计划,样例.txt》'+sep+'报告.txt'))?.reason,/多份/);
  }
});

test('点名含路径不偷换成别处的同名文件，撤回和只在本机的要求优先',async t=>{
  const {put,read}=library(t);
  put('报告.txt');
  for(const text of ['读取《其他/报告.txt》','读一下 D:\\其他\\报告.txt','打开 ../报告.txt']) {
    const r=await read(text);
    assert.equal(r?.content,undefined);
    assert.match(r?.reason,/手动|选择/);
  }
  for(const suffix of ['，又不想看了','，我还是不读了','，算了','，先别打开了']) {
    assert.match((await read('读一下报告.txt'+suffix))?.reason,/撤回/);
  }
  assert.match((await read('读一下报告.txt，只在本机处理'))?.reason,/没有把附件/);
});

test('点名后撤回或要等确认，连目录都不查，明确提出的新请求仍可读',async t=>{
  const {put,read}=library(t);
  put('报告.txt','测试正文');
  const scan=t.mock.method(fs.promises,'opendir');
  for(const suffix of ['撤回','撤销吧，谢谢','不需要了，谢谢你','不用了','取消这次读取','等我确认后再读','先别读了，谢谢',
      '等我确认','先等我确认后再读','等我同意再发','暂时别读附件','我还没同意发']){
    const r=await read('帮我打开《报告.txt》，'+suffix);
    assert.equal(r?.content,undefined,suffix);
    assert.match(r.reason,/没有读取/);
  }
  assert.equal(scan.mock.callCount(),0);
  assert.equal((await read('打开《报告.txt》，总结一下取消订阅的步骤')).content,'测试正文');
});

test('智能判断不能把已经撤回的读文件请求重新变成确认操作',t=>{
  const {s}=fixture(t);
  const plan=require('../core/intent').propose(s,{action:'file',text:'报告.txt'},'能帮我分析报告.txt，撤回吧');
  assert.ok(!plan.confirm && !plan.filename);
});

test('点名查找先核对两个目录授权，禁止目录的文件名不参与相似提示、重名和计数',async t=>{
  const {put,read,cfg,dir}=library(t);
  const hidden=path.join(dir,'private'),shared=path.join(dir,'shared');
  fs.mkdirSync(hidden);fs.mkdirSync(shared);
  put('private/资料-不展示.txt');put('private/报告.txt');put('shared/报告.txt','已允许');
  for(const settings of [{...cfg,denyDirs:[hidden]},{...cfg,allowedDirs:[shared]}]) {
    assert.doesNotMatch((await read('读取资料.txt',settings)).reason,/不展示/);
    assert.equal((await read('读取报告.txt',settings)).content,'已允许');
  }
  assert.match((await read('读取报告.txt',{...cfg,allowedDirs:[]})).reason,/允许读取/);
  assert.match((await read('读取报告.txt',cfg)).reason,/同名/);
});

test('主动阅读跳过敏感文件和多链接文件，点名也不能读取多链接文件',async t=>{
  const {dir,cfg,put,read}=library(t);
  put('链接.txt');fs.linkSync(path.join(dir,'链接.txt'),path.join(dir,'别名.txt'));
  put('私有.env.local');put('可读.txt','可分享'.repeat(300));
  try {
    assert.equal((await read('读链接.txt'))?.content,undefined);
    const cue=await nextFileCue(cfg);
    assert.equal(cue.text,'可读.txt');
    assert.equal(JSON.parse(cue.lines[0]).摘录.length,600);
    assert.equal(await nextFileCue(cfg,[cue.key]),null);
  } finally { resetFileWalk(); }
});

test('手选覆盖中文编码、二进制、截断和文件大小，目录开关不影响手动预览',async t=>{
  const {dir,put}=library(t);
  const pick=name=>readAttachment(path.join(dir,name),{enabled:false},{picked:true,limit:3});
  put('中文.csv',Buffer.from('d6d0cec4','hex'));
  put('正文.md',Buffer.from('\ufeff中文🐦','utf16le'));
  put('无格式',Buffer.from([0,1,2,3]));
  put('大.txt','');fs.truncateSync(path.join(dir,'大.txt'),16*1024*1024+1);
  assert.equal((await pick('中文.csv')).content,'中文');
  const item=await pick('正文.md');
  assert.ok(item.truncated);assert.equal(item.content,'中文');
  assert.equal((await pick('无格式')).ok,false);
  assert.match((await pick('大.txt')).reason,/太大/);
});
