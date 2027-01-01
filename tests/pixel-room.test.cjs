'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name));
test('像素小屋入口、场景与角色都在桌面程序的运行目录',()=>{
  const html=read('renderer/index.html').toString();
  assert.match(html,/data-room="home"[^>]*>我们的家/);
  assert.doesNotMatch(html,/data-room="pixel"|id="pixel-scene"/);
  assert.match(html,/id="room-home"[^]*id="room-sprite"[^]*id="pixel-actions"/);
  assert.equal(html.match(/id="pixel-hint"/g).length,1,'绘图设置的提示不能被小屋覆盖');
  assert.match(html,/id="home-hint"/);
  assert.doesNotMatch(html,/面对面|previews\//);
  for(const script of ['pixel-child','pixel-room']){
    assert.ok(html.includes('src="'+script+'.js"'));
    new vm.Script(read('renderer/'+script+'.js').toString());
  }
  const sheet=read('assets/pixel-child.png');
  assert.deepEqual([sheet.readUInt32BE(16),sheet.readUInt32BE(20)],[1254,1254]);
  assert.equal(read('assets/pixel-room.png').toString('ascii',1,4),'PNG');
});

test('九格动作全在图集内，左右行走、戴围巾和停步会刷新，静止不重复绘制',async()=>{
  let loads=0;
  class Image {async decode(){loads++;}}
  const sprite=vm.runInNewContext(read('renderer/pixel-child.js')+';pixelChild',{Image});
  await Promise.all([sprite.load(),sprite.load()]);
  assert.equal(loads,1);
  const cells=new Set(),mirrors=[];
  let draws=0;
  const ctx={save(){},restore(){},translate(){},rotate(){},fillRect(){},clearRect(){},
    scale(x,y){if(x===-1 && y===1)mirrors.push(x);},
    drawImage(img,x,y,w,h){
      assert.ok(img.src.endsWith('pixel-child.png'));
      assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=1254 && y+h<=1254);
      cells.add(x+','+y);draws++;
    }};
  for(const key of ['idle','book','rest','show','water','wave'])sprite.pixel(ctx,{time:1,[key]:1},1);
  const canvas={dataset:{},width:896,height:128,getContext:()=>ctx};
  sprite.strip(canvas,'walk',-1);
  assert.equal(mirrors.length,8);
  assert.equal(cells.size,9);
  const count=draws;
  sprite.strip(canvas,'walk',-1);
  assert.equal(draws,count);
  sprite.strip(canvas,'walk',1);
  sprite.toggleScarf();
  sprite.strip(canvas,'walk',1);
  sprite.strip(canvas,'idle',1);
  assert.equal(draws,count+24);
  assert.equal(canvas.dataset.pose,'idle');
});
