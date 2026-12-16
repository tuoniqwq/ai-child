const MAX_IMAGE_PIXELS = 32 * 1024 * 1024;

// 从常见图片的文件头读取尺寸，在创建解码表面前检查内存预算。
function imageDimensions(bytes) {
  if (bytes.byteLength < 30) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0) === 0x89504e47 && v.getUint32(12) === 0x49484452)
    return [v.getUint32(16), v.getUint32(20)];
  if (v.getUint16(0) === 0x4749 && bytes[2] === 0x46)
    return [v.getUint16(6, true), v.getUint16(8, true)];
  if (v.getUint32(8) === 0x57454250) {
    const kind = v.getUint32(12);
    if (kind === 0x56503858) return [1 + (v.getUint32(24, true) & 0xffffff), 1 + (v.getUint32(26, true) >>> 8)];
    if (kind === 0x5650384c) {
      const bits = v.getUint32(21, true);
      return [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    if (kind === 0x56503820) return [v.getUint16(26, true) & 16383, v.getUint16(28, true) & 16383];
  }
  if (v.getUint16(0) === 0x424d && v.getUint32(14, true) >= 40)
    return [v.getInt32(18, true), Math.abs(v.getInt32(22, true))];
  if (v.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 8 < bytes.length && bytes[i] === 255) {
      while (i < bytes.length && bytes[i] === 255) i++;
      const marker = bytes[i++];
      if (i + 7 > bytes.length || marker === 0xda || marker === 0xd9) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return [v.getUint16(i + 5), v.getUint16(i + 3)];
      const size = v.getUint16(i);
      if (size < 2) break;
      i += size;
    }
  }
  return null;
}
function checkPixels(size) {
  if (size && size[0] * size[1] > MAX_IMAGE_PIXELS) throw new Error('图片像素太多，请先缩小后再发');
}
if (typeof module === 'object' && module.exports) module.exports = { imageDimensions, checkPixels };
