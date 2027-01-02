'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const https = require('node:https');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { parseBingResults, searchWeb, readPage, ensurePublicHost } = require('../core/web');

const entry = href => '<li class="b_algo"><h2><a href="' + href + '">示例</a></h2><p>摘要</p></li>';
const wrap = url => 'https://www.bing.com/ck/a?!&amp;p=abc&amp;u=a1' + Buffer.from(url).toString('base64url');

test('Bing 中转链接还原后再检查地址、文件类型和重复项', () => {
  const url = 'https://example.org/目录.pdf?a=1&b=2';
  const html = [wrap('http://127.0.0.1/'),wrap('file:///test'),'https://www.bing.com/ck/a?u=a1!',
    wrap(url),new URL(url).href,'https://example.org/news'].map(entry).join('');
  assert.deepEqual(parseBingResults(html, 2), [
    {title:'示例', url:new URL(url).href, snippet:'摘要', file:true},
    {title:'示例', url:'https://example.org/news', snippet:'摘要', file:false}
  ]);
});

test('仅固定的 Bing 搜索请求兼容代理虚拟地址，普通读页、混合私网和站外跳转仍受限', async t => {
  let addresses = ['198.18.0.9'];
  t.mock.method(dns, 'lookup', (_host, _options, done) =>
    done(null, addresses.map(address => ({address, family:4}))));
  let redirect = '';
  const visited = [];
  t.mock.method(https, 'request', (url, options, respond) => {
    const req = new EventEmitter();
    req.end = () => {
      const target = new URL(url);
      options.lookup(target.hostname, {all:true}, (err, list) => {
        if (err) return req.emit('error', err);
        visited.push(target.host);
        assert.equal(target.protocol, 'https:');
        assert.equal(target.pathname, '/search');
        assert.notEqual(options.rejectUnauthorized, false);
        assert.equal(target.searchParams.get('q'), '北京故宫 & 茶');
        assert.equal(list[0].address, addresses[0]);
        const res = Readable.from([Buffer.from(entry(wrap('https://example.org/')))]);
        res.statusCode = redirect && target.host === 'www.bing.com' ? 302 : 200;
        res.headers = res.statusCode === 302 ? {location:redirect} : {};
        respond(res);
      });
    };
    return req;
  });
  const cfg = {enabled:true};
  const search = () => searchWeb('北京故宫 & 茶',cfg);
  const result = await search();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.items[0].url, 'https://example.org/');
  await assert.rejects(ensurePublicHost('www.bing.com'), /公网地址/);
  for (const url of ['https://www.bing.com/search?q=test','https://example.org/']) {
    assert.match((await readPage(url,cfg)).reason, /公网地址/);
  }
  addresses = ['198.19.2.3'];
  assert.equal((await search()).ok, true);
  redirect = 'https://cn.bing.com/search?q=' + encodeURIComponent('北京故宫 & 茶');
  assert.equal((await search()).ok, true);
  assert.deepEqual(visited, ['www.bing.com','www.bing.com','www.bing.com','cn.bing.com']);
  addresses.push('192.168.0.1');
  assert.match((await search()).reason, /公网地址/);
  addresses = ['1.1.1.1'];
  for (redirect of ['https://example.org/','http://www.bing.com/search?q=test','https://www.bing.com/ck/a']) {
    assert.match((await search()).reason, /跳转/);
  }
  assert.deepEqual(visited.slice(4), Array(3).fill('www.bing.com'));
});
