'use strict';
// 仅处理本项目的小型纯 JS 应用包。打包工作区中已跟踪的运行文件，不执行待检查的包。
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');

const [mode, file] = process.argv.slice(2);
if (!file || !['pack','check'].includes(mode)) throw Error('用法：node tools/app-asar.cjs pack|check 文件路径');
const root = path.resolve(__dirname,'..');
const sha = data => createHash('sha256').update(data).digest('hex');
const source = /^(?:main\.js|preload\.js|package\.json|core\/(?:[\w-]+\.js|documents\.ps1)|ipc\/[\w-]+\.js|renderer\/[\w-]+\.(?:js|css|html)|assets\/(?:character\/)?[\w-]+\.png)$/;
const names = execFileSync('git',['ls-files','-z','--','main.js','preload.js','package.json','assets','core','ipc','renderer'],
  {cwd:root,encoding:'utf8'}).split('\0').filter(Boolean).sort();
for (const required of ['package.json','main.js','preload.js','renderer/index.html']) assert.ok(names.includes(required),required);
const files = new Map();
for (const name of names) {
  const full = path.join(root,name);
  assert.ok(source.test(name) && fs.realpathSync(full) === full && fs.lstatSync(full).isFile(),name);
  files.set(name,fs.readFileSync(full));
}

function pack(entries) {
  const tree = {files:Object.create(null)}, blockSize = 4*1024*1024;
  let offset=0;
  for (const [name,bytes] of entries) {
    const parts=name.split('/'), leaf=parts.pop();
    let dir=tree;
    for (const part of parts) dir=dir.files[part] ??= {files:Object.create(null)};
    assert.ok(bytes.length && bytes.length<=blockSize,'不支持空文件或超过 4 MiB 的单文件：'+name);
    const hash=sha(bytes);
    dir.files[leaf]={size:bytes.length,offset:String(offset),integrity:{algorithm:'SHA256',hash,blockSize,blocks:[hash]}};
    offset+=bytes.length;
  }
  // ASAR 两段长度头，JSON 以 UTF-8 字节计长并补齐至 4 字节边界。
  const json=Buffer.from(JSON.stringify(tree)), padded=Math.ceil(json.length/4)*4;
  const header=Buffer.alloc(16+padded);
  [4,padded+8,padded+4,json.length].forEach((v,i)=>header.writeUInt32LE(v,i*4));
  json.copy(header,16);
  return Buffer.concat([header,...entries.values()]);
}

// 旧工作区可能保留 CRLF。只有重建整份旧包也能字节匹配，才判定为纯换行差异。
function lineEndingsOnly(actual,index,base) {
  const original=new Map(), changed=[];
  const lf=buf=>Buffer.from(buf.toString('latin1').replace(/\r\n/g,'\n'),'latin1');
  for(const [name,expected] of files) {
    const entry=name.split('/').reduce((dir,part)=>dir?.files?.[part],index);
    if(!entry || !Number.isSafeInteger(entry.size) || !Number.isSafeInteger(Number(entry.offset))) return;
    const start=base+Number(entry.offset);
    const bytes=actual.subarray(start,start+entry.size);
    if(!bytes.equals(expected)) {
      if(name.endsWith('.png') || !lf(bytes).equals(lf(expected))) return;
      changed.push(name);
    }
    original.set(name,bytes);
  }
  if(changed.length && pack(original).equals(actual)) return changed;
}

const expected=pack(files);
if (mode==='pack') fs.writeFileSync(file,expected,{flag:'wx'});
const actual=fs.readFileSync(file);
const index=JSON.parse(actual.toString('utf8',16,16+actual.readUInt32LE(12)));
const pkg=index.files['package.json'];
const start=8+actual.readUInt32LE(4)+Number(pkg.offset);
const version=JSON.parse(actual.toString('utf8',start,start+pkg.size)).version;
console.log('app.asar',version,'SHA-256',sha(actual));
if(actual.equals(expected)) console.log(files.size,'个运行文件，整包字节一致');
else {
  const changed=lineEndingsOnly(actual,index,8+actual.readUInt32LE(4));
  assert.ok(changed,'与工作区生成的包不一致，请先核对版本、源码和打包方式');
  console.warn('整包哈希不同，仅 CRLF/LF 换行有差异：'+changed.join('、'));
  process.exitCode=2;
}
