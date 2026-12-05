/**
 * 2026-12-05 用户：「目标地址：https://www.ccprec.com/projectSecPage/#/cqzspl 接口地址：https://www.ccprec.com/honsanCloudAct
 * 请求体和响应是加密的 插件没有解出来」。
 *
 * 实测：请求体和返回内容都是二进制——开头 11 个字节是可读的 "HS_CRYPT_V3"，后面是页面自己写的算法的密文
 * （页面把 JSON 交给 { encrypt: A, decrypt: k } 里的 A 加密成 ArrayBuffer，返回内容按 arraybuffer 收下交给 k 解密）。
 * 面板原来把二进制的返回内容一律写成「图片、压缩包、protobuf 等，不在这里解」，整段的请求体也不列成字段，所以什么都没解。
 *
 * 二进制在面板里写成「二进制字符串」：每个字符就是一个字节（0～255）。调试协议给的请求体本来就是这样
 * （Chrome 对不是 UTF-8 的正文按 Latin-1 转成字符串：实测 538 个字符与 postDataEntries 的 538 个字节一一相同）；
 * 返回内容是 Base64，解码后也写成这种字符串。原来按字符串传的地方（字段的值、密文、和记录到的调用比对）都不用改类型。
 * 认得出的文件格式（图片、字体、音视频、压缩包、PDF、WebAssembly、按类型标明的 protobuf）照旧不解。
 */

export type Bytes = Uint8Array;

/**
 * 每个字符都在 0～255，而且看起来是二进制：有 NUL，或控制字符（制表、换行、回车以外的 0x00～0x1F，和 0x7F～0x9F）占到 5%。
 * 随机的字节里控制字符约占四分之一；文字里几乎没有
 */
export function isBinaryString(s: string): boolean {
  if (s.length < 4) return false;
  let ctl = 0, nul = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) return false;
    if (c === 0) nul++;
    if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c < 0xa0)) ctl++;
  }
  return nul > 0 || ctl * 20 >= s.length;
}

/** 二进制字符串 → 字节（每个字符一个字节） */
export function latin1Bytes(s: string): Bytes {
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 0xff;
  return o;
}

/** 字节 → 二进制字符串 */
export function bytesString(b: Bytes): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 8192)));
  return s;
}

/** Base64（调试协议给的二进制返回内容）→ 字节；不是 Base64 时 null */
export function base64ToBytes(b64: string): Bytes | null {
  let bin: string;
  try { bin = atob(b64.replace(/\s+/g, '')); } catch { return null; }
  return latin1Bytes(bin);
}

const hex2 = (b: number): string => (b < 16 ? '0' : '') + b.toString(16);

/** 字节的十六进制（每个字节两个字符，连着写） */
export function hexOfBytes(b: Bytes): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += hex2(b[i]);
  return s;
}

/** 显示用：十六进制，每 16 个字节一行，最多 max 个字节 */
export function hexDump(b: Bytes, max = 4096): string {
  const rows: string[] = [];
  const n = Math.min(b.length, max);
  for (let i = 0; i < n; i += 16) rows.push(Array.from(b.subarray(i, Math.min(i + 16, n)), hex2).join(' '));
  if (b.length > n) rows.push('…（其余 ' + (b.length - n) + ' 个字节没有显示）');
  return rows.join('\n');
}

/**
 * 按开头的字节、Content-Type 认出来的常见格式：不是密文，不解。认不出的返回 null（可能是密文，接着找页面里解它的函数）
 */
export function knownBinaryFormat(b: Bytes, mime = ''): string | null {
  const at = (sig: number[], off = 0): boolean => b.length >= off + sig.length && sig.every((x, i) => b[off + i] === x);
  const ascii = (s: string, off = 0): boolean => at(Array.from(s, (c) => c.charCodeAt(0)), off);
  const m = mime.toLowerCase();
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'PNG 图片';
  if (at([0xff, 0xd8, 0xff])) return 'JPEG 图片';
  if (ascii('GIF87a') || ascii('GIF89a')) return 'GIF 图片';
  if (ascii('RIFF') && ascii('WEBP', 8)) return 'WebP 图片';
  if (ascii('RIFF') && ascii('WAVE', 8)) return 'WAV 音频';
  if (ascii('ftyp', 4)) return 'MP4 一类的媒体文件（' + String.fromCharCode(...b.subarray(8, 12)).replace(/[^\x20-\x7e]/g, '?') + '）';
  if (ascii('%PDF-')) return 'PDF 文件';
  if (at([0x50, 0x4b, 0x03, 0x04]) || at([0x50, 0x4b, 0x05, 0x06])) return 'ZIP 压缩包（xlsx、docx 这类文件也是）';
  if (at([0x1f, 0x8b, 0x08])) return 'gzip 压缩数据';
  if (at([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z 压缩包';
  if (ascii('Rar!\x1a\x07')) return 'RAR 压缩包';
  if (ascii('wOFF')) return 'WOFF 字体';
  if (ascii('wOF2')) return 'WOFF2 字体';
  if (ascii('OTTO')) return 'OpenType 字体';
  if (ascii('ID3')) return 'MP3 音频';
  if (ascii('OggS')) return 'Ogg 音视频';
  if (ascii('fLaC')) return 'FLAC 音频';
  if (at([0x1a, 0x45, 0xdf, 0xa3])) return 'WebM / MKV 视频';
  if (at([0x00, 0x61, 0x73, 0x6d])) return 'WebAssembly 模块';
  if (ascii('SQLite format 3\x00')) return 'SQLite 数据库';
  if (at([0x00, 0x00, 0x01, 0x00]) && /icon/.test(m)) return 'ICO 图标';
  if (at([0x00, 0x01, 0x00, 0x00, 0x00]) && /font/.test(m)) return 'TrueType 字体';
  const ct = m.split(';')[0].trim();
  if (/^(image|audio|video|font)\//.test(ct)) return ct + ' 文件（按 Content-Type 认的）';
  if (/^application\/(pdf|zip|x-zip-compressed|x-7z-compressed|x-rar-compressed|gzip|x-gzip|wasm|msword|vnd\.ms-|vnd\.openxmlformats|x-font|font-)/.test(ct)) return ct + ' 文件（按 Content-Type 认的）';
  if (/protobuf|grpc|x-protobuf|msgpack|cbor|thrift|avro/.test(ct)) return ct + ' 数据（按 Content-Type 认的序列化格式）';
  return null;
}

/** 能按 UTF-8 读通、几乎没有控制字符的文本（调试协议按类型给了 Base64，内容其实是文本）；不是时 null */
export function utf8TextOf(b: Bytes): string | null {
  let s: string;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; }
  let ctl = 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) ctl++; }
  return ctl * 50 <= s.length ? s : null;
}

/** 开头可读的那一段（格式的标记，例如 "HS_CRYPT_V3"）有几个字节 */
function readableHead(b: Bytes): number {
  let n = 0;
  while (n < b.length && n < 40 && b[n] >= 0x20 && b[n] < 0x7f) n++;
  return n;
}

/**
 * 一段二进制看得出来的事实：多少字节、开头可读的那一段（格式的标记）、是不是分组长度的整数倍。只写事实，不由此猜算法
 */
export function binaryFacts(b: Bytes): string {
  const n = readableHead(b);
  const head = n >= 4 ? '，开头 ' + n + ' 个字节是可读的 ' + JSON.stringify(String.fromCharCode(...b.subarray(0, n))) + '（格式的标记），后面的看不出规律' : '';
  const blocks = n >= 4 ? '' : b.length % 16 === 0 ? '（16 的整数倍）' : b.length % 8 === 0 ? '（8 的整数倍，不是 16 的整数倍）' : '';
  return '二进制，' + b.length + ' 个字节' + blocks + head;
}

/** 在页面或沙箱里把这些字节做成 ArrayBuffer / Uint8Array 的写法（V8 的只读检查不让用数组直接构造类型化数组：先按长度建好，再逐个写进去） */
export function bytesArgCode(form: 'ArrayBuffer' | 'Uint8Array', bytesVar: string): string {
  return '(function(a){var u=new Uint8Array(a.length);for(var i=0;i<a.length;i++)u[i]=a[i];return u' + (form === 'ArrayBuffer' ? '.buffer' : '') + '})(' + bytesVar + ')';
}
