'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const script=fs.readFileSync(require.resolve('../renderer/avatar-motion.js'),'utf8');

// 时钟手动推进，验证动作的调度和打断。真实画布由桌面 pet-note 场景检查。
function setup(){
  const window=new EventTarget(),document=new EventTarget(),reduce=new EventTarget();
  const classes=new Set();
  const frame={dataset:{},append(){},classList:{
    toggle:(k,on)=>on?classes.add(k):classes.delete(k),
    contains:k=>classes.has(k),remove:k=>classes.delete(k)
  }};
  let smile;
  class Image extends EventTarget {
    constructor(){super();smile=this;}
    complete=true;naturalWidth=280;naturalHeight=414;
    getAttribute(k){return this[k];}
    hasAttribute(k){return !!this[k];}
    removeAttribute(k){delete this[k];}
  }
  const img=new Image();
  img.parentElement=frame;
  const ctx=new Proxy({createLinearGradient:()=>({addColorStop(){}})},{get:(o,k)=>o[k]||(()=>{})});
  document.createElement=()=>({setAttribute(){},getContext:()=>ctx});
  let timer,raf,now=0;
  const create=vm.runInNewContext(script+'\ncreateAvatarMotion',{
    window,document,Image,Path2D:class {rect(){} addPath(){}},matchMedia:()=>reduce,
    performance:{now:()=>now},
    setTimeout:fn=>{assert.ok(!timer);timer=fn;return 1;},clearTimeout:()=>{timer=null;},
    requestAnimationFrame:fn=>{assert.ok(!raf);raf=fn;return 1;},cancelAnimationFrame:()=>{raf=null;}
  });
  const motion=create(img);
  const images={idle:{},happy:{dataUrl:'smile'},sleepy:{},thinking:{fromUser:true}};
  return {
    update:(key,mode)=>motion.update(key,images,mode),stop:motion.stop,
    action:()=>frame.dataset.action,waiting:()=>!!timer,playing:()=>!!raf,
    next(){const fn=timer;timer=null;now+=3600;fn();},
    finish(){const fn=raf;raf=null;now+=1800;fn(now);},
    loading:()=>{smile.complete=false;},
    loaded:()=>{smile.complete=true;smile.onload();},
    leave:()=>img.dispatchEvent(new Event('pointerleave')),
    hover:()=>img.dispatchEvent(new Event('pointerenter')),
    press:()=>img.dispatchEvent(Object.assign(new Event('pointerdown'),{button:0})),
    release:()=>window.dispatchEvent(new Event('pointerup')),
    hidden(v){document.hidden=v;document.dispatchEvent(new Event('visibilitychange'));},
    reduce(v){reduce.matches=v;reduce.dispatchEvent(new Event('change'));}
  };
}

test('平静时眨眼和歪头，刷新同一表情不中断，隐藏窗口时停止',()=>{
  const m=setup();
  m.update('idle');
  for(const action of ['blink','blink','tilt']){
    m.next();m.update('idle');
    assert.equal(m.action(),action);
    assert.ok(m.playing() && !m.waiting());
    m.finish();
    assert.ok(!m.playing() && m.waiting());
    assert.equal(m.action(),undefined);
  }
  m.next();m.hidden(true);
  assert.ok(!m.playing() && !m.waiting());
  m.hidden(false);assert.ok(m.waiting());
  m.stop();m.hover();assert.ok(!m.waiting() && !m.playing());
});

test('打招呼有冷却时间，按下停止挥手，松开恢复，换表情时清掉旧帧',()=>{
  const m=setup();
  m.update('idle');m.hover();assert.equal(m.action(),'wave');
  m.press();m.hover();assert.ok(!m.playing() && !m.waiting());
  m.release();m.hover();assert.ok(m.waiting() && !m.playing());
  m.next();m.update('happy');assert.equal(m.action(),'wave');
  for(const key of ['sleepy','thinking']){
    m.update(key);m.hover();
    assert.equal(m.action(),undefined);
    assert.ok(!m.playing() && !m.waiting());
  }
});

test('默认遵守系统减少动态效果，显式开关优先',()=>{
  const m=setup();
  m.reduce(true);m.update('idle');m.hover();
  assert.ok(!m.waiting() && !m.playing());
  m.reduce(false);assert.ok(m.waiting());
  m.update('idle','off');m.hover();assert.ok(!m.waiting() && !m.playing());
  m.reduce(true);m.update('idle','on');m.next();
  assert.equal(m.action(),'blink');
  m.update('idle','off');assert.ok(!m.playing() && !m.waiting());
});

test('启动时提前悬停，笑脸加载后补挥一次手，离开、按下或隐藏则作废',()=>{
  for(const cancel of [null,m=>m.leave(),m=>{m.press();m.release();},m=>{m.hidden(true);m.hidden(false);},
    m=>m.update('sleepy'),m=>m.update('idle','off'),m=>m.stop()]){
    const m=setup();
    m.loading();m.update('idle');m.hover();
    assert.equal(m.action(),undefined);
    cancel?.(m);
    m.loaded();
    assert.equal(m.action(),cancel?undefined:'wave');
  }
});
