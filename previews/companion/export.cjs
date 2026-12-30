'use strict';
// 打包为可直接双击的离线网页。只使用同目录里的内置素材，不访问程序数据。
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replaceAll('\r\n','\n');
const hash=text=>"'sha256-"+crypto.createHash('sha256').update(text).digest('base64')+"'";
function standalone(mode){
  if(!['face','room'].includes(mode))throw Error('请选择 face 或 room');
  const embed=name=>'data:image/png;base64,'+fs.readFileSync(path.join(__dirname,name)).toString('base64');
  const css=read('style.css').replace(/url\((room\.png|attic\.png)\)/g,(_,file)=>'url('+embed(file)+')');
  const scripts=['puppet.js','scene.js'].map(read);
  const policy="default-src 'none'; img-src data:; style-src "+hash(css)+"; script-src "+scripts.map(hash).join(' ')+"; connect-src 'none'";
  return read('index.html')
    .replace(/content="default-src [^"]+"/, 'content="'+policy+'"')
    .replace('<body>','<body data-start="'+mode+'">')
    .replace(/src="((?:parts|extras|sheet)\.png)"/g,(_,file)=>'src="'+embed(file)+'"')
    .replace('<link rel="stylesheet" href="style.css">',()=>'<style>'+css+'</style>')
    .replace(/<script src="puppet.js">[\s\S]*?<\/script>\s*<script src="scene.js"><\/script>/,
      ()=>scripts.map(src=>'<script>'+src+'</script>').join('\n'));
}
if(require.main===module){
  if(!process.argv[2])throw Error('请指定输出目录');
  for(const [mode,label] of [['face','面对面'],['room','像素小屋']]){
    const out=path.resolve(process.argv[2],'AI孩子-原画版-'+label+'.html');
    fs.writeFileSync(out,standalone(mode),{flag:'wx'});
    console.log(out);
  }
}
module.exports={standalone};
