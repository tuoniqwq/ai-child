'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const avatar=require('../core/avatar');
const {EXPRESSIONS,expressionForMood,expressionForText,expressionFromToken}=avatar;
test('十二种像素表情有独立取景，保留旧表情和自定义文件名',()=>{
  assert.equal(EXPRESSIONS.length,12);
  const cells=new Set();
  for(const expr of EXPRESSIONS){
    const {sheet,x,y,width,height}=expr.pixel;
    assert.ok(expr.files.includes(expr.key) && expr.files.includes(expr.cn));
    assert.ok(x>=0 && y>=0 && x+width<=1254 && y+height<=1254);
    cells.add([sheet,x,y].join(':'));
  }
  assert.equal(cells.size,12);
  assert.equal(expressionForText('哈哈，太好啦'),'happy');
  assert.equal(expressionForText('我喜欢看小鸟'),'happy');
  assert.equal(expressionFromToken('unhappy'),'sad');
});
test('新增表情可从心情、回复和模型标签触发，否定语句不反向触发',()=>{
  for(const [key,mood,line] of [
    ['curious','好奇','我有点好奇，窗外是什么？'],['thinking','思考','让我想想。'],
    ['proud','得意','嘿嘿，我做到了！'],['angry','生气','我有点生气。'],
    ['worried','担心','我有点担心你。'],['love','喜欢你','好喜欢你呀！']
  ]){
    assert.equal(expressionForMood(mood),key);
    assert.equal(expressionForText(line),key);
    assert.equal(expressionFromToken(key+'.'),key);
    assert.equal(expressionFromToken('not '+key),null);
  }
  for(const text of ['别担心','我没生气','我不好奇','不用担心我','你生气了吗？','你担心我吗？','我不想抱抱','没什么好得意的']){
    assert.equal(expressionForText(text),null,text);
  }
  assert.equal(expressionFromToken('glove'),null);
  assert.equal(expressionFromToken('not angry'),null);
});
