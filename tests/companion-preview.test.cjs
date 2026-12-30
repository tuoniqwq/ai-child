'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto'),vm=require('node:vm');
const {standalone}=require('../previews/companion/export.cjs');

test('两种角色预览的离线导出都自带素材和脚本，内容策略只放行本次导出的代码',()=>{
  for(const mode of ['face','room']){
    const html=standalone(mode);
    assert.ok(html.includes('<body data-start="'+mode+'">'));
    assert.equal(html.match(/data:image\/png;base64,iVBOR/g)?.length,5);
    assert.doesNotMatch(html,/<(?:script|link|img) [^>]*(?:src|href)="(?!data:image\/png;)|url\((?!data:image\/png;)/);
    // 头、袖子与步行动画都按原图坐标取帧，替换图集时必须同步校对。
    for(const [id,w,h] of [['parts',1536,1024],['extras',1536,1024],['sheet',1254,1254]]){
      const head=html.match(new RegExp('id="'+id+'" src="data:image/png;base64,([A-Za-z0-9+/]{32})'));
      assert.ok(head,id);
      const png=Buffer.from(head[1],'base64');
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[w,h]);
    }
    const policy=html.match(/content="(default-src [^"]+)"/)[1];
    assert.match(policy,/connect-src 'none'/);
    assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval/);
    const parts=[...html.matchAll(/<(style|script)>([\s\S]*?)<\/\1>/g)];
    assert.deepEqual(parts.map(m=>m[1]),['style','script','script']);
    for(const [,type,body] of parts){
      const sha=crypto.createHash('sha256').update(body).digest('base64');
      assert.ok(policy.includes("'sha256-"+sha+"'"));
      if(type==='script')new vm.Script(body);
    }
  }
  assert.throws(()=>standalone('other'),/face/);
});
