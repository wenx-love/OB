/**
 * 2026-12-06 用户（国家医保局 fuwu.nhsa.gov.cn 的 queryFixedHospital）：「你去看看插件能不能分析出来…如果插件不能分析请改进，
 * 记住我要的是所有网站都能分析」。那里请求、返回内容的 encData 用 SM4-ECB 加密，密钥 "C3AE5873D08418DA" 不是写在哪里的值：
 * 页面先用 SM4-ECB 加密一个写在脚本里的字符串（密钥是请求体字段 appCode 的前 16 个字符），输出写成十六进制取前 16 个字符。
 * 记录加密调用时这次内层的加密也记下来了（返回值在），原来参数框里的密钥只写到「记录到的变量 …」。
 *
 * 这里是纯计算：一个密钥、IV（文字的写法和字节）是不是某次记录到的调用的输出，或者输出里的一段。
 * 看输出的几种写法：返回的字符串原样、字符串换了大小写（十六进制的字母）、返回的字节写成十六进制（小写、大写）、写成 Base64，
 * 以及返回的字节（字符串是十六进制、Base64 写的字节时，解出来的字节）里的一段。不认网站、函数名。
 */
import { type Bytes, hexOf, hexBytes, base64Of, base64Bytes } from './algo-kit.js';

export interface ReturnedValue { id: number; ret?: { s?: string; h?: string } }

/**
 * text：返回的字符串原样；upper / lower：返回的字符串换成大写 / 小写之后；hex / HEX：返回的字节写成十六进制（小写 / 大写）；
 * base64：返回的字节写成 Base64；bytes：返回的字节本身（返回的是十六进制、Base64 写的字符串时，retAs 写着是哪种，字节从它解出来）
 */
export type RetForm = 'text' | 'upper' | 'lower' | 'hex' | 'HEX' | 'base64' | 'bytes';

export interface RetPiece {
  id: number;
  form: RetForm;
  retAs?: 'hex' | 'base64';
  /** 在这种写法里的第 from+1～to 个（form 为 bytes 时是字节，别的是字符），共 of 个 */
  from: number;
  to: number;
  of: number;
}

/** 返回值比这长的不看（记录时一个值最多读 64 KB；十六进制写的是两倍） */
const MAX_RET = 262_144;
/** 只是一段时至少这么长才算（文字 12 个字符、8 个字节：在别的输出里碰巧出现的可能可以不计）；整个对上时 8 个就够 */
const MIN_PART_TEXT = 12;
const MIN_PART_BYTES = 8;
const MIN_WHOLE = 8;

const isHexText = (s: string): boolean => /^[0-9a-fA-F]+$/.test(s);

/** 一段字节在另一段字节里第一次出现的位置 */
function bytesIndex(hay: Bytes, needle: Bytes): number {
  if (needle.length === 0 || needle.length > hay.length) return -1;
  outer:
  for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

/** 返回的字符串是十六进制或 Base64 写的字节：这些字节 */
function textBytes(s: string): { b: Bytes; as: 'hex' | 'base64' } | null {
  const t = s.trim();
  if (t.length < 16) return null;
  if (isHexText(t) && t.length % 2 === 0) { const b = hexBytes(t); return b ? { b, as: 'hex' } : null; }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(t) && /[g-zG-Z+/_-]/.test(t)) { const b = base64Bytes(t); return b ? { b, as: 'base64' } : null; }
  return null;
}

/**
 * want 在 calls 的哪一次的输出里（整个或一段）。texts：值在页面里可能的写法（参数框那一行的文字、十六进制）；bytes：值的字节。
 * calls 按「最可能」排好（发请求之前、离得最近的在前），返回第一个对上的；同一次调用按上面 RetForm 的先后找。没有：null
 */
export function pieceOfReturn(want: { texts: readonly string[]; bytes: Bytes }, calls: readonly ReturnedValue[]): RetPiece | null {
  const texts = [...new Set(want.texts)].filter((t) => t.length >= MIN_WHOLE);
  const wantBytes = want.bytes.length >= MIN_WHOLE ? want.bytes : null;
  for (const c of calls) {
    const r = c.ret;
    if (!r) continue;
    const ok = (len: number, of: number, part: number): boolean => len === of || len >= part;
    if (typeof r.s === 'string' && r.s.length <= MAX_RET) {
      const s = r.s;
      for (const t of texts) {
        const at = s.indexOf(t);
        if (at >= 0 && ok(t.length, s.length, MIN_PART_TEXT)) return { id: c.id, form: 'text', from: at, to: at + t.length, of: s.length };
      }
      // 十六进制的字母换了大小写（页面取一段之后又 toUpperCase 的）
      if (isHexText(s)) {
        const low = s.toLowerCase();
        for (const t of texts) {
          if (!isHexText(t)) continue;
          const at = low.indexOf(t.toLowerCase());
          if (at >= 0 && ok(t.length, s.length, MIN_PART_TEXT)) return { id: c.id, form: t === t.toUpperCase() ? 'upper' : 'lower', from: at, to: at + t.length, of: s.length };
        }
      }
      const tb = wantBytes ? textBytes(s) : null;
      if (tb && wantBytes) {
        const at = bytesIndex(tb.b, wantBytes);
        if (at >= 0 && ok(wantBytes.length, tb.b.length, MIN_PART_BYTES)) return { id: c.id, form: 'bytes', retAs: tb.as, from: at, to: at + wantBytes.length, of: tb.b.length };
      }
    } else if (typeof r.h === 'string' && r.h.length <= MAX_RET) {
      const h = r.h.toLowerCase();
      for (const t of texts) {
        if (!isHexText(t)) continue;
        const at = h.indexOf(t.toLowerCase());
        if (at >= 0 && ok(t.length, h.length, MIN_PART_TEXT)) return { id: c.id, form: /[A-F]/.test(t) ? 'HEX' : 'hex', from: at, to: at + t.length, of: h.length };
      }
      const b = hexBytes(h);
      if (b && b.length <= 65_536) {
        const b64 = base64Of(b);
        for (const t of texts) {
          if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) continue;
          const at = b64.indexOf(t);
          if (at >= 0 && ok(t.length, b64.length, MIN_PART_TEXT)) return { id: c.id, form: 'base64', from: at, to: at + t.length, of: b64.length };
        }
      }
      if (b && wantBytes) {
        const at = bytesIndex(b, wantBytes);
        if (at >= 0 && ok(wantBytes.length, b.length, MIN_PART_BYTES)) return { id: c.id, form: 'bytes', from: at, to: at + wantBytes.length, of: b.length };
      }
    }
  }
  return null;
}

/** 「输出（十六进制，大写）的第 1～16 个字符」这样的一段说明；整个就是输出时只写「输出」那一部分 */
export function pieceText(p: RetPiece): string {
  const whole = p.from === 0 && p.to === p.of;
  // 输出按哪种写法看
  const form = p.form === 'hex' ? '写成十六进制（小写）' : p.form === 'HEX' ? '写成十六进制（大写）' : p.form === 'base64' ? '写成 Base64'
    : p.form === 'bytes' && p.retAs ? (p.retAs === 'hex' ? '（十六进制写的字节）' : '（Base64 写的字节）') : '';
  const range = whole ? '' : (/[A-Za-z0-9]$/.test(form) ? ' ' : '') + '的第 ' + (p.from + 1) + '～' + p.to + (p.form === 'bytes' ? ' 个字节' : ' 个字符');
  const fold = p.form === 'upper' ? '大写' : p.form === 'lower' ? '小写' : '';
  return '输出' + form + range + (fold ? (whole ? '（换成' + fold + '）' : '，换成' + fold) : '');
}

/** 一段文字在 hay 里（整个或一段）：第 from+1～to 个字符。短于 MIN_PART_TEXT 的只认整个 */
export function textPiece(hay: string, t: string): { from: number; to: number; of: number } | null {
  if (t.length < MIN_WHOLE) return null;
  if (hay === t) return { from: 0, to: t.length, of: t.length };
  if (t.length < MIN_PART_TEXT) return null;
  const at = hay.indexOf(t);
  return at >= 0 ? { from: at, to: at + t.length, of: hay.length } : null;
}

/** 字节能当文本读（可见的 ASCII）时的文字，否则十六进制 */
export function bytesLabelText(b: Bytes): { text: string; hex: boolean } {
  let ok = b.length > 0;
  for (let i = 0; i < b.length && ok; i++) ok = b[i] >= 0x20 && b[i] < 0x7f;
  return ok ? { text: String.fromCharCode(...b), hex: false } : { text: hexOf(b), hex: true };
}
