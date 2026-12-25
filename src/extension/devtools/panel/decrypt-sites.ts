/**
 * 返回内容解密用到的位置、候选和缓存键
 */
import { BYTES_KEY, pageJsonExpression } from '../../../core/function-export.js';
import { type DecryptCandidate, type OutsideRef } from '../../../core/response-decode.js';
import { isBinaryString, latin1Bytes, bytesArgCode } from '../../../core/binary-payload.js';
import { type DecryptSite } from '../../../core/decrypt-sites.js';
import { type CipherHit } from '../../../core/cipher-search.js';
import { type FnAt } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import type { Script } from './types.js';
import { shortUrl } from './text.js';
import { session } from './session.js';
import { discoveredScripts } from './script-store.js';
import { retiredScriptIds } from './decoder-list.js';
import { type LocalOwner, type SiteJob, localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';

/** 调试器看到的这个脚本的编号（按 URL 与源码对；从网络收进来的脚本自己没记） */
export function liveScriptId(sc: Script): string | undefined {
  const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  return live?.scriptId ?? sc.scriptId;
}
/** 传给解密函数的一组输入（JSON 文本，buildExportCheck 用）：二进制的写成字节（ArrayBuffer 或 Uint8Array），别的是这个字符串 */
export function decryptArgs(value: string, form: 'ArrayBuffer' | 'Uint8Array' | null): string {
  return form ? JSON.stringify([{ [BYTES_KEY]: form, v: Array.from(latin1Bytes(value)) }]) : JSON.stringify([value]);
}

// ── 2026-12-05 返回内容：不在页面里执行解密的那条路 ──
// 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」
// 「加密方式我不要推测的……我要确定的，不确定的就写着不确定」。
// 实测（真实 Chrome）：V8 的只读检查拒绝 CryptoJS 的全部入口，在页面里只读调用解密函数这条路对用 CryptoJS 的站点都走不通。
// 这里不执行页面的解密代码：在脚本里找解密的调用（decrypt-sites.ts），把它附近的字面量、它所在函数闭包里的值
// （manualPanel.closureEval：按定义位置找到页面里活着的函数对象，只读地读）当候选的密钥，用本地的标准实现去解（cipher-search.ts）。
// 解得出，算法、密钥、IV、填充就都是确定的；解不出再走原来的路（页面里只读调用、沙箱）。
interface LocalScript { sc: Script; restored: boolean; code: string; sites: DecryptSite[] }
export interface LocalSite { u: LocalScript; site: DecryptSite }
export interface LocalDecrypt {
  hit: CipherHit | null;
  /** 命中的密钥所在的那一处解密调用（闭包里读到的：就是那一处；字面量：同一个脚本里最像的一处） */
  site: LocalSite | null;
  used: LocalScript[];
  /** 找的是解密的调用（返回内容）还是加密的调用（请求里的字段） */
  kind: 'decrypt' | 'encrypt';
  /** 找到的解密（加密）调用一共几处 */
  siteCount: number;
  literals: number;
  live: number;
  keys: number;
  tried: number;
  notes: string[];
  /** 按定义位置找到函数后直接只读调用得到的返回值（页面自己的函数算的；算法不一定是标准的） */
  direct: { at: LocalSite; out: unknown } | null;
}
/** 已经分析过的（脚本 + 用的是原文还是还原后代码）：还原视图后来才生成的再看一次 */
function localKey(sc: Script, restored: boolean, code: string): string { return sc.url + ':' + code.length + (restored ? ':r' : ':o'); }
/** 按内容认一份代码（缓存分析结果用）：地址、长度，再加均匀取的 4096 个字符算的校验 */
export function codeKey(sc: Script, restored: boolean, code: string): string {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = (Math.imul(h, 31) + code.charCodeAt(i)) | 0;
  return localKey(sc, restored, code) + ':' + h;
}
/** 这些脚本里原文像是有加密 / 解密调用的（有还原视图的用还原后的代码），按原来的先后 */
export function siteJobs(list: Script[], kind: 'decrypt' | 'encrypt'): SiteJob[] {
  return list.flatMap((sc) => {
    const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc), code = restored ? (sc.recovered as string) : sc.source;
    // 2026-12-22 观鸟记录：明文里只有 decode（CryptoJS.AES.decrypt 写成计算成员，原文里连 decrypt 字样都没有），
    // 解码函数本身是响应解密的候选，也要把它算进来取脚本里的字面量
    if (code.length > 3_000_000 || !(kind === 'encrypt' ? /encrypt|encipher/i : /decrypt|decipher|decode/i).test(code)) return [];
    return [{ sc, restored, code, key: localKey(sc, restored, code), ck: codeKey(sc, restored, code) + ':' + kind }];
  });
}
export interface CodeSrc { sc: Script; code: string; restored: boolean }
/**
 * 看过的请求的结果留着（最近 20 个）：再点同一个请求马上显示，不重新读取、重新解（2026-12-05 实测：每点一次都从头再来一遍）。
 * final：结果不会再变（普通内容、只是编码、本地确定了算法和密钥）；别的（没解出来、明文是页面的函数算的）在 world 变了之后重新来：
 * 多了脚本、多了还原视图、停过断点、换了当前脚本，都可能让原来解不出的解得出
 */
export const respDone = new Map<string, { r: NetworkRequestInfo; lines: HTMLElement[]; final: boolean; world: string; enc: boolean }>();
/** 每个脚本里解密函数的候选、候选从外面怎么取到（在 Worker 里算，按脚本留着） */
export const candsBy = new Map<string, DecryptCandidate[]>();
export const refsBy = new Map<string, OutsideRef>();
/** 解密函数的一个候选：在哪个脚本、原文里的范围（view：在哪一版还原后代码里的哪里开始） */
export interface CandAt { sc: Script; c: DecryptCandidate; o: { start: number; end: number }; view?: { code: string; start: number }; near?: boolean }
/** 页面里的函数解出了明文。out：结果的 JSON 文本；args：传给它的那组输入（JSON 文本，导出时核对用） */
export interface CandHit extends CandAt { out: string; plain: string; json?: unknown; where: string; ref: string; source: 'page' | 'sandbox'; args: string }
/** 解出的明文：是 JSON 时交给 bodyBlock 按设置排版（解密函数直接返回对象时没有原文，按 JSON 写出来；返回的是 JSON 文本时用它的原文） */
export function plainTextOf(plain: string, json: unknown): string {
  if (json === undefined) return plain;
  try { JSON.parse(plain); return plain; } catch { return JSON.stringify(json); }
}
/** 明文是怎么得到的（「明文」后面的灰色小字） */
export function candHitHint(h: CandHit, path: string): string {
  // 字段名（data）前后空一格，「请求体」「返回内容」不空
  const p = /^[\x21-\x7e]/.test(path) ? ' ' + path + ' ' : path;
  return h.source === 'page'
    ? '页面里用 ' + h.ref + ' 解' + p + '得到（' + h.where + '）；' + shortUrl(h.sc.url) + ' · ' + h.c.why
    : '用 ' + h.ref + ' 在沙箱里解' + p + '得到（页面里只读调用被 V8 拒绝：切出了它和它依赖的代码，它用到的页面里的值已读取）；' + shortUrl(h.sc.url) + ' · ' + h.c.why;
}
/** 从外面取不到的函数（模块里的局部函数）：按定义位置找到页面里的函数对象，只读地调用一次。out：结果的 JSON 文本 */
export async function callByLocation(x: CandAt, value: string, owner: LocalOwner, alive: () => boolean, known?: FnAt | null): Promise<{ out?: string; reason: string }> {
  if (!session.manualPanel) return { reason: '没有连接调试器' };
  const sc = x.sc;
  let fn = known;
  if (fn === undefined) {
    const fa = await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: x.o.start, end: x.o.end }] }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
    if (!alive()) return { reason: '已经在看别的' };
    fn = fa?.[0];
  }
  if (!fn) return { reason: '原文里对不上这个函数' };
  const bin = isBinaryString(value);
  const r = await session.manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'f', start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, deep: true }],
    [{ id: 'call', target: 'f', expression: pageJsonExpression(bin ? '__f(' + bytesArgCode('ArrayBuffer', '__v') + ')' : '__f(__v)'), names: [], value: bin ? Array.from(latin1Bytes(value)) : value }]);
  if (!r || !r.success) return { reason: '页面里按定义位置找函数失败' + (r?.error ? '：' + r.error : '') };
  if ((r.targets.f?.found ?? 0) === 0) return { reason: '页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）' };
  const res = r.results.find((y) => y.id === 'call');
  if (res?.ok && typeof res.value === 'string') return { out: res.value, reason: '' };
  if (res?.sideEffect) return { reason: '页面里只读调用被 V8 拒绝（它认为可能有副作用）' };
  return { reason: /ob-not-data/.test(res?.error ?? '') ? '结果不是纯数据' : '页面里调用它出错：' + (res?.error ?? '没有结果').slice(0, 120) };
}
