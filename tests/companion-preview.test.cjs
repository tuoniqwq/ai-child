'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto'),vm=require('node:vm');
const {standalone}=require('../previews/companion/export.cjs');

test('两种角色预览的离线导出都自带素材和脚本，内容策略只放行本次导出的代码',()=>{
  for(const mode of ['face','room']){
    const html=standalone(mode);
    assert.ok(html.includes('<body data-start="'+mode+'">'));
    assert.match(html,/data:image\/png;base64,iVBOR/);
    assert.doesNotMatch(html,/<(?:script|link|img) [^>]*(?:src|href)=|url\(room.png\)/);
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
