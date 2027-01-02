'use strict';
const web=require('./web');
const limit=1024*1024;

// 只找静态播放器，脚本、iframe、视频和播放列表都不执行或展开。
function audioSource(html) {
  const inert=html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  let audio=false;
  for(const [tag] of inert.matchAll(/<\/?(?:audio|source)\b[^>]{0,4096}>/gi)) {
    if(/^<\/?audio\b/i.test(tag))audio=tag[1]!=='/';
    if(!audio)continue;
    const attr=/\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>]+))/i.exec(tag);
    if(!attr)continue;
    const src=web.decodeEntities(attr[1]||attr[2]||attr[3]).trim();
    // 同一播放器经常先列 Ogg，再给兼容的 MP3。跳过明确不支持的格式，不试下载。
    if(!src || /\stype\s*=\s*["']?audio\/(?:ogg|opus|flac|webm|mp4|aac)\b/i.test(tag) ||
        /\.(?:ogg|oga|opus|flac|webm|m4a|aac|m3u8)(?:[?#]|$)/i.test(src))continue;
    return src;
  }
}

async function readAudio(raw,ask,signal) {
  const approved=new Set();
  async function allow(url) {
    const {origin}=new URL(url);
    signal?.throwIfAborted();
    if(!approved.has(origin) && !await ask(origin))throw Error('已取消访问网站。');
    signal?.throwIfAborted();
    approved.add(origin);
    return true;
  }
  async function download(url) {
    const target=web.normalizeUrl(url);
    if(!target.ok)throw Error(target.reason);
    await allow(target.url);
    const result=await web.fetchLimited(target.url,{signal,maxBytes:limit,timeoutMs:15000,
      headers:{Range:'bytes=0-'+(limit-1)},allowRedirectHost:(_,next)=>allow(next)});
    signal?.throwIfAborted();
    return result;
  }
  let got=await download(raw);
  const type=got.res.headers.get('content-type')||'';
  if(/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
    const src=audioSource(web.decodeBody(got.buf,type));
    if(!src)throw Error('没找到普通网页音频。请粘贴公开的 MP3 或 WAV 直链。');
    got=await download(new URL(src,got.finalUrl).href);
  }
  const b=got.buf;
  const wav=b.toString('latin1',0,4)==='RIFF' && b.toString('latin1',8,12)==='WAVE';
  const mp3=b.toString('latin1',0,3)==='ID3' || (b[0]===255 && (b[1]&230)===226);
  if(!wav && !mp3)throw Error('暂时只支持公开的 MP3 或 WAV 录音。');
  return {bytes:b,origin:new URL(got.finalUrl).origin};
}
module.exports={readAudio};
