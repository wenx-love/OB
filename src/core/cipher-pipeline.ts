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
import { hexOf } from './algo-kit.js';
import type { CipherSpec } from './algorithm-ir.js';
import type { CipherHit, KeyMaterial } from './cipher-search.js';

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
