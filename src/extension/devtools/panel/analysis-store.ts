/**
 * 2026-12-24（「导出这一轮」带上核对过的分析）：面板算出来的签名、响应解密原来只画在页面上，这里记一份，导出时用（analysis-export.ts）。
 * 只在内存里，关了面板就没有；里面有密钥，只会写进 round.secret.json
 */
import type { IrNode, IrSample } from '../../../core/algorithm-ir.js';
import type { CipherHit } from '../../../core/cipher-search.js';
import type { WireField } from '../../../core/semantic-names.js';
import type { DigestRecipe, RsaRecipe } from '../../../core/sign-export.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';

/** 点过的一个签名字段：r、f 是点的那一次。recipe：重算找到的拼法；pipe：写成的管线，clocks 是核对时各个值对应的时钟 */
export interface SignNote { r: NetworkRequestInfo; f: WireField; recipe?: DigestRecipe; pipe?: { root: IrNode; clocks: Map<string, number> };
  /** 2026-12-25：RSA 公钥加密的，记录到的公钥；plain：哪个请求（requestId）加密前是什么 */
  rsa?: RsaRecipe & { plain: Map<string, string> } }
/**
 * 2026-12-25 用户（zfcg 的 sign 点过、面板写着 MD5，导出件里没有签名函数）：加密方式是对着记录到的加密调用定下来的，面板就不再重算拼法，
 * 这里什么也没记。先记下怎么重算，导出时还没有记到拼法的再算一次
 */
export interface LaterNote { r: NetworkRequestInfo; f: WireField; /** 没补成的可以说明原因，写在导出窗口里 */ run: () => Promise<string | void> }
export const signLater = new Map<string, LaterNote>();
const LATER_MAX = 12;
/** 点开过的一段加密的返回内容：path 是它在返回内容里的位置，value 是密文 */
export interface DecryptNote { r: NetworkRequestInfo; path: string; value: string; hit: CipherHit }
export const signNotes = new Map<string, SignNote>();
export const decryptNotes = new Map<string, DecryptNote>();
const NOTES_MAX = 40;

const where = (r: NetworkRequestInfo): string => r.method.toUpperCase() + ' ' + r.url.split(/[?#]/)[0];
export const signKey = (r: NetworkRequestInfo, f: WireField): string => where(r) + ' ' + f.where + ' ' + f.path;
function put<T>(m: Map<string, T>, k: string, v: T, max = NOTES_MAX): void {
  m.delete(k);
  m.set(k, v);
  for (const old of m.keys()) { if (m.size <= max) break; m.delete(old); }
}
/** 重算出来的摘要：换掉这个字段以前记的 */
export function noteRecipe(r: NetworkRequestInfo, f: WireField, recipe: DigestRecipe): void { const k = signKey(r, f); signLater.delete(k); put(signNotes, k, { r, f, recipe }); }
/** 全都逐字对上的管线 */
export function notePipe(r: NetworkRequestInfo, f: WireField, root: IrNode, samples: IrSample[], clocks: readonly (number | undefined)[] = []): void {
  const k = signKey(r, f), had = signNotes.get(k), at = new Map<string, number>();
  signLater.delete(k);
  samples.forEach((s, i) => { if (clocks[i] !== undefined) at.set(s.value.trim(), clocks[i]!); });
  put(signNotes, k, { r, f, ...(had?.recipe ? { recipe: had.recipe } : {}), pipe: { root, clocks: at } });
}
/** 记录加密调用时核对到的 RSA 公钥加密 */
export function noteRsa(r: NetworkRequestInfo, f: WireField, rsa: RsaRecipe, plain: Map<string, string>): void { const k = signKey(r, f); signLater.delete(k); put(signNotes, k, { r, f, rsa: { ...rsa, plain } }); }
export function noteLater(r: NetworkRequestInfo, f: WireField, run: LaterNote['run']): void { const k = signKey(r, f); if (!signNotes.has(k)) put(signLater, k, { r, f, run }, LATER_MAX); }
export function noteDecrypt(r: NetworkRequestInfo, path: string, value: string, hit: CipherHit): void { put(decryptNotes, where(r) + ' ' + path, { r, path, value, hit }); }
