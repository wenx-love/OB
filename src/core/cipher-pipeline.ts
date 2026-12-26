/**
 * 2026-12-25 加密识别升级第 1.4 步（docs/OB-Recover-加密识别升级-开发流程.md）：分组加密写成管线的一步。
 * cipher-search.ts 在一个值上解开了（算法、模式、填充、密钥、IV 都核对过），这里换成管线 cipher 那一步要的参数；
 * 搜索（pipeline-search.ts）拿它把各个请求的值都解开，明文接着往里解释；核对时重新加密，和线上的值逐字比。
 *
 * 写不成的给 null，照原来的写法显示：
 *   - 密钥、IV 不是脚本里的字面量（只在页面闭包里读到的）：换一次打开可能就变，不能写成常量；
 *   - IV 带在密文开头的、口令加盐的：每次随机，重算不出同一个值；IV 没找到的；
 *   - GCM、RC4、压缩过的明文、ISO 10126（填充是随机的）：没有做。
 * ivLikely（开头一个分组没能严格核对）的照样给：明文要用各次请求的值逐字拼得出来，IV 不对就拼不出
 */
import { hexBytes, hexOf, utf8Text, type CipherMode } from './algo-kit.js';
import type { CipherSpec } from './algorithm-ir.js';
import type { CipherHit, KeyMaterial } from './cipher-search.js';
import type { SubtleHit } from './subtle-match.js';

const literal = (m: KeyMaterial): boolean => !!m.inScript || m.source.at !== undefined;

export function cipherSpecOf(h: CipherHit): CipherSpec | null {
  if (h.algo === 'RC4' || !h.mode || h.mode === 'GCM' || h.derived || h.compressed || h.text === null || h.ivUnknown) return null;
  if (!h.padding || h.padding === 'ISO 10126' || !literal(h.key)) return null;
  const size = h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8;
  const base = { alg: h.algo, mode: h.mode, padding: h.padding, key: hexOf(h.key.bytes), ...(h.sbox ? { sbox: hexOf(h.sbox) } : {}) };
  if (h.mode === 'ECB') return base;
  const iv = h.ivRule === 'key' ? h.key.bytes.subarray(0, size) : h.ivRule === 'zero' ? new Uint8Array(size) : !h.ivRule && h.iv && literal(h.iv) ? h.iv.bytes : null;
  return iv && iv.length === size ? { ...base, iv: hexOf(iv) } : null;
}
/** 上面给 null、又不是因为密钥、IV 没写在脚本里的：为什么写不成（导出时写给用户看） */
export function cipherNo(h: CipherHit): string {
  if (h.algo === 'RC4' || h.mode === 'GCM') return (h.algo === 'RC4' ? 'RC4' : h.algo + '-GCM') + ' 加密的还写不成函数';
  if (h.derived || h.ivRule === 'prefix' || h.padding === 'ISO 10126') return (h.derived ? '口令加的盐' : h.ivRule === 'prefix' ? 'IV ' : '填充的字节') + '每次加密都换，同样的明文每次的值都不同，没法拿抓到的请求逐字核对';
  if (h.compressed) return '明文加密前压缩过，还写不成函数';
  return h.ivUnknown ? '没找到加密用的 IV' : '明文不是文字，还写不成函数';
}
/** 2026-12-26：对着记录到的 crypto.subtle.encrypt 定下来的 AES（subtle-match.ts），换成和 cipher-search.ts 解开的一样的写法。不是 AES 的 null */
export function subtleCipher(h: SubtleHit): CipherHit | null {
  const mode = /^AES-(CBC|CTR|GCM)$/.exec(h.algo)?.[1] as CipherMode | 'GCM' | undefined;
  if (!mode || !h.key) return null;
  const part = (hex: string, from: string): KeyMaterial => ({ bytes: hexBytes(hex)!, how: '字节', source: { from, bytes: hexBytes(hex)! } });
  const iv = h.iv ?? h.counter, plain = h.data ? hexBytes(h.data)! : new Uint8Array(0);
  return {
    algo: 'AES', keyBits: h.key.length * 4, mode, padding: mode === 'GCM' ? null : mode === 'CBC' ? 'PKCS7' : 'None',
    input: h.enc === 'hex' ? '十六进制' : h.enc === 'raw' ? '二进制' : 'Base64', inputBytes: h.at + h.out.length / 2,
    key: part(h.key, 'crypto.subtle.importKey 导入的密钥'), iv: iv ? part(iv, 'crypto.subtle.encrypt 收到的 IV') : null,
    ...(iv && h.at > 0 && h.prefix.endsWith(iv) ? { ivRule: 'prefix' as const } : {}), plain, text: utf8Text(plain),
  };
}
