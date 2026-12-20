const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {checkHealth} = require('../core/health');
const {readImageAsDataUrl} = require('../core/imagefs');
const {readAttachment,nextFileCue,resetFileWalk} = require('../core/fileaccess');
const {buildProactivePrompt} = require('../core/prompt');

async function inTemp(run) {
  const parent=fs.realpathSync(os.tmpdir());
  const root=fs.mkdtempSync(path.join(parent,'child-063-'));
  try { await run(root); }
  finally {
    assert.equal(fs.realpathSync(root),root);
    assert.equal(path.dirname(root),parent);
    assert.ok(path.basename(root).startsWith('child-063-'));
    fs.rmSync(root,{recursive:true,force:true});
  }
}

test('图片路径为普通文件时自检报警，缺失目录不误报也不创建',t=>inTemp(dir=>{
  t.mock.method(os,'tmpdir',()=>dir);
  const settings={image:{vision:true}};
  const problems=()=>checkHealth({dir,settings},{statfs:()=>({bavail:300,bsize:1048576})});
  const images=path.join(dir,'图片');
  assert.deepEqual(problems(),[]);
  assert.equal(fs.existsSync(images),false);
  fs.writeFileSync(images,'占位');
  assert.match(problems().join(),/图片文件夹不可用/);
  assert.equal(fs.readFileSync(images,'utf8'),'占位');
  fs.unlinkSync(images);
  fs.mkdirSync(images);
  assert.deepEqual(problems(),[]);
}));

test('空图、损坏文件、解码失败和超大尺寸不会返回可发送的地址',()=>inTemp(dir=>{
  for (const ext of ['gif','webp','jpg','png']) {
    const file=path.join(dir,'picture.'+ext);
    for (const bytes of [Buffer.alloc(0),Buffer.alloc(60)]) {
      fs.writeFileSync(file,bytes);
      assert.equal(readImageAsDataUrl(file).ok,false);
    }
  }
  const file=path.join(dir,'small.png'), bytes=fs.readFileSync(path.join(__dirname,'../assets/tray.png'));
  fs.writeFileSync(file,bytes);
  const nativeImage={createFromBuffer:()=>({isEmpty:()=>true})};
  assert.equal(readImageAsDataUrl(file,{nativeImage}).ok,false);
  bytes.writeUInt32BE(10000,16); bytes.writeUInt32BE(10000,20);
  fs.writeFileSync(file,bytes);
  assert.match(readImageAsDataUrl(file).reason,/像素太多/);
}));

function makeOfficeFiles(dir) {
  // 用系统 ZIP 组件生成最小的文档内容页，不依赖办公软件或第三方库。
  const files={
    'notes.docx':{
      'word/document.xml':'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>'+
        '<w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN-DIRECT</w:t></w:r>'+
        '<w:r><w:rPr><w:rStyle w:val="derived"/></w:rPr><w:t>HIDDEN-STYLE</w:t></w:r>'+
        '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>VISIBLE-WORD</w:t></w:r></w:p></w:body></w:document>',
      'word/styles.xml':'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+
        '<w:style w:styleId="derived"><w:basedOn w:val="base"/></w:style>'+
        '<w:style w:styleId="base"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'
    },
    'table.xlsx':{
      'xl/workbook.xml':'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+
        '<sheet name="public" r:id="one"/><sheet name="HIDDEN-SHEET" state="hidden" r:id="two"/>'+
        '<sheet name="HIDDEN-EXTRA" state="veryHidden" r:id="three"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':'<Relationships>'+['one','two','three'].map(id=>
        '<Relationship Id="'+id+'" Target="worksheets/'+id+'.xml"/>').join('')+'</Relationships>',
      'xl/worksheets/one.xml':'<worksheet><cols><col min="3" max="27" hidden="1"/></cols><sheetData>'+
        '<row hidden="1"><c r="A1" t="inlineStr"><is><t>HIDDEN-ROW</t></is></c></row>'+
        '<row r="2"><c r="AA2" t="inlineStr"><is><t>HIDDEN-COL</t></is></c>'+
        '<c r="AB2" t="inlineStr"><is><t>VISIBLE-CELL</t></is></c></row></sheetData></worksheet>',
      'xl/worksheets/two.xml':'<worksheet><sheetData><row><c><v>HIDDEN-VALUE</v></c></row></sheetData></worksheet>',
      'xl/worksheets/three.xml':'<worksheet><sheetData><row><c><v>HIDDEN-OTHER</v></c></row></sheetData></worksheet>'
    }
  };
  const script=[
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$files = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    'foreach ($file in $files.PSObject.Properties) {',
    '$zip=[IO.Compression.ZipFile]::Open((Join-Path $pwd $file.Name),"Create")',
    'try { foreach ($part in $file.Value.PSObject.Properties) {',
    '$out=[IO.StreamWriter]::new($zip.CreateEntry($part.Name).Open())',
    'try { $out.Write($part.Value) } finally { $out.Dispose() }',
    '} } finally { $zip.Dispose() } }'
  ].join('\n');
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {cwd:dir,input:JSON.stringify(files),windowsHide:true,timeout:20000});
  fs.writeFileSync(path.join(dir,'text.rtf'),'{\\rtf1\\ansi {\\v HIDDEN-RTF {\\b HIDDEN-NESTED}}\\v HIDDEN-AGAIN\\v0 VISIBLE-RTF{\\info\\v0 HIDDEN-INFO}}');
}

test('手选文档和主动阅读都只提取可见的 Word、Excel、RTF 样例文字',{skip:process.platform!=='win32'},()=>inTemp(async dir=>{
  makeOfficeFiles(dir);
  const cfg={enabled:true,autonomousDirs:[dir],allowedExt:['.rtf','.docx','.xlsx']};
  for (const name of fs.readdirSync(dir)) {
    const r=await readAttachment(path.join(dir,name),cfg,{picked:true});
    assert.ok(r.ok,r.reason);
    assert.match(r.content,/VISIBLE-/);
    assert.doesNotMatch(r.content,/HIDDEN/);
  }
  const store={settings:{},persona:{traits:[]},memory:{facts:[]},emotion:{},history:{messages:[]}};
  const seen=[];
  try {
    for (let i=0;i<3;i++) {
      const cue=await nextFileCue(cfg,seen);
      assert.ok(cue);
      seen.push(cue.key);
      const prompt=buildProactivePrompt(store,new Date(),[cue]);
      assert.match(prompt,/VISIBLE-/);
      assert.doesNotMatch(prompt,/HIDDEN/);
    }
  } finally { resetFileWalk(); }
}));
