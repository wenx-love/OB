/**
 * 2026-12-14 《加密位置从值出发》S5：页面用浏览器自带的 crypto.subtle 加密、签名、算摘要时，加密函数不在页面脚本里，按写法挑不出来；
 * 结果在 Promise 里，记录时也拿不到返回值。记录加密调用时停在 crypto.subtle 的 encrypt / sign / digest / importKey 上，
 * 读调用处的实参（call-recorder.ts 的 subtleArgs：算法参数、数据的字节、importKey 收到的原始密钥），这里拿它们在本地按同样的 WebCrypto
 * 算一遍：算出来的字节出现在请求里的值里（整段，或其中一段，比如前面还拼着 iv），才算定了——算法、密钥、iv、明文都是这一次调用的，
 * 加密位置是调用 crypto.subtle 的那一行。密钥是 encrypt 收到的 CryptoKey（读不到字节）：拿记录到的 importKey 的原始密钥一个个试，算得出才算。
 * 实参的名字：「#第几个实参」或「#第几个实参.属性」（#0.name、#0.iv、#2）。
 */
import { hexOf, hexBytes, base64Bytes, type Bytes } from './algo-kit.js';

export interface SubtleValue { name: string; s?: string; h?: string; arg?: number }
export interface SubtleRow { seq: number; time: number; what: string; args: SubtleValue[] }
export interface SubtleHit {
  /** 算出这个值的那次调用；用到的密钥是哪次 importKey 导入的 */
  seq: number;
  keySeq?: number;
  /** AES-GCM、AES-CBC、AES-CTR、HMAC-SHA-256、SHA-256…… */
  algo: string;
  key?: string;
  iv?: string;
  counter?: string;
  additionalData?: string;
  /** 明文（数据）、本地算出来的结果：十六进制 */
  data: string;
  out: string;
  /** 请求里的值是这些字节的什么写法 */
  enc: 'base64' | 'base64url' | 'hex' | 'raw';
  /** 算出来的字节在值的字节里从第几个开始；是不是整段；前面那一段（十六进制，最多 64 个字节） */
  at: number;
  whole: boolean;
  prefix: string;
}

/** 至少这么多个字节对上才算（碰巧相同的可能可以不计） */
const MIN_BYTES = 16;
const MAX_TRIES = 200;

function valueForms(v: string): { b: Bytes; enc: SubtleHit['enc'] }[] {
  const out: { b: Bytes; enc: SubtleHit['enc'] }[] = [];
  if (/^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0) { const b = hexBytes(v.toLowerCase()); if (b) out.push({ b, enc: 'hex' }); }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v) && v.replace(/=+$/, '').length % 4 !== 1) {
    const b = base64Bytes(v.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
    if (b) out.push({ b, enc: /[-_]/.test(v) ? 'base64url' : 'base64' });
  }
  if (!/[^\u0000-ÿ]/.test(v)) out.push({ b: Uint8Array.from(v, (c) => c.charCodeAt(0)), enc: 'raw' });
  return out;
}
function indexOfBytes(hay: Bytes, needle: Bytes): number {
  if (!needle.length || needle.length > hay.length) return -1;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
/** TypeScript 新版把 Uint8Array<ArrayBufferLike> 和 BufferSource 分开了：交给 WebCrypto 时复制成 ArrayBuffer 上的一份 */
const bs = (b: Bytes): BufferSource => new Uint8Array(b) as unknown as BufferSource;
const arg = (r: SubtleRow, name: string): SubtleValue | undefined => r.args.find((a) => a.name === name);
const bytesOf = (v: SubtleValue | undefined): Bytes | null => (v?.h !== undefined ? (v.h === '' ? new Uint8Array(0) : hexBytes(v.h)) : null);
const textOf = (v: SubtleValue | undefined): string | undefined => v?.s;
/** 算法名：实参是字符串（'SHA-256'），或对象的 name */
const algoName = (r: SubtleRow, i: number): string => (textOf(arg(r, '#' + i)) ?? textOf(arg(r, '#' + i + '.name')) ?? '').toUpperCase();

/** 记录到的 crypto.subtle 调用里，哪一次算出了 value（新的在前试）。没有：null */
export async function subtleMatch(value: string, rows: SubtleRow[], opts: { subtle?: SubtleCrypto; maxTries?: number } = {}): Promise<SubtleHit | null> {
  const subtle = opts.subtle ?? (globalThis as any).crypto?.subtle as SubtleCrypto | undefined;
  if (!subtle) return null;
  const forms = valueForms(value.trim());
  if (!forms.length) return null;
  const maxTries = opts.maxTries ?? MAX_TRIES;
  let tries = 0;
  const found = (out: Bytes): { enc: SubtleHit['enc']; at: number; whole: boolean; prefix: string } | null => {
    if (out.length < MIN_BYTES) return null;
    for (const f of forms) {
      const at = indexOfBytes(f.b, out);
      if (at >= 0) return { enc: f.enc, at, whole: at === 0 && out.length === f.b.length, prefix: hexOf(f.b.slice(Math.max(0, at - 64), at)) };
    }
    return null;
  };
  const byNew = [...rows].sort((a, b) => b.time - a.time || b.seq - a.seq);
  const imports = byNew.filter((r) => r.what === 'subtle-import').map((r) => ({ r, key: bytesOf(arg(r, '#1')), name: algoName(r, 2), hash: (textOf(arg(r, '#2.hash')) ?? '').toUpperCase() })).filter((k) => !!k.key && k.key.length > 0) as { r: SubtleRow; key: Bytes; name: string; hash: string }[];
  for (const op of byNew) {
    if (tries >= maxTries) break;
    if (op.what === 'subtle-digest') {
      const name = algoName(op, 0);
      const data = bytesOf(arg(op, '#1'));
      if (!/^SHA-(1|256|384|512)$/.test(name) || !data) continue;
      tries++;
      try {
        const out = new Uint8Array(await subtle.digest(name, bs(data)));
        const at = found(out);
        if (at) return { seq: op.seq, algo: name, data: hexOf(data), out: hexOf(out), ...at };
      } catch { /* 算不了 */ }
    } else if (op.what === 'subtle-encrypt') {
      const name = algoName(op, 0);
      const data = bytesOf(arg(op, '#2'));
      if (!/^AES-(GCM|CBC|CTR)$/.test(name) || !data) continue;
      const iv = bytesOf(arg(op, '#0.iv')), counter = bytesOf(arg(op, '#0.counter')), ad = bytesOf(arg(op, '#0.additionalData'));
      const length = Number(textOf(arg(op, '#0.length')) ?? NaN), tagLength = Number(textOf(arg(op, '#0.tagLength')) ?? NaN);
      const params: any = { name, ...(iv ? { iv: bs(iv) } : {}), ...(counter ? { counter: bs(counter) } : {}), ...(ad ? { additionalData: bs(ad) } : {}), ...(Number.isFinite(length) ? { length } : {}), ...(Number.isFinite(tagLength) ? { tagLength } : {}) };
      // 导入在这次加密之前的、长度能当 AES 密钥的
      for (const k of imports) {
        if (k.r.time > op.time + 50 || ![16, 24, 32].includes(k.key.length) || (k.name && k.name !== name)) continue;
        if (++tries > maxTries) break;
        try {
          const key = await subtle.importKey('raw', bs(k.key), { name }, false, ['encrypt']);
          const out = new Uint8Array(await subtle.encrypt(params, key, bs(data)));
          const at = found(out);
          if (at) return { seq: op.seq, keySeq: k.r.seq, algo: name, key: hexOf(k.key), ...(iv ? { iv: hexOf(iv) } : {}), ...(counter ? { counter: hexOf(counter) } : {}), ...(ad ? { additionalData: hexOf(ad) } : {}), data: hexOf(data), out: hexOf(out), ...at };
        } catch { /* 这把密钥、这组参数算不了 */ }
      }
    } else if (op.what === 'subtle-sign') {
      const name = algoName(op, 0);
      const data = bytesOf(arg(op, '#2'));
      if (name !== 'HMAC' || !data) continue;
      for (const k of imports) {
        if (k.r.time > op.time + 50 || (k.name && k.name !== 'HMAC')) continue;
        for (const hash of k.hash ? [k.hash] : ['SHA-256', 'SHA-1', 'SHA-384', 'SHA-512']) {
          if (++tries > maxTries) break;
          try {
            const key = await subtle.importKey('raw', bs(k.key), { name: 'HMAC', hash }, false, ['sign']);
            const out = new Uint8Array(await subtle.sign('HMAC', key, bs(data)));
            const at = found(out);
            if (at) return { seq: op.seq, keySeq: k.r.seq, algo: 'HMAC-' + hash, key: hexOf(k.key), data: hexOf(data), out: hexOf(out), ...at };
          } catch { /* 算不了 */ }
        }
      }
    }
  }
  return null;
}
