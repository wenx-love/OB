/**
 * 本地解密：密钥从哪来、怎么用
 */
import { type ClosureFn } from '../manual-panel.js';
import { mapRange } from '../../../core/pos-map.js';
import { valueShape } from '../../../core/field-verdict.js';
import { isBinaryString, latin1Bytes, bytesArgCode } from '../../../core/binary-payload.js';
import { closureProbes, type DecryptSite } from '../../../core/decrypt-sites.js';
import type { ChainResult } from '../../../core/call-chain.js';
import type { BigCall } from '../../../core/rsa-check.js';
import { cipherName, sourcesFromPage, encodingFacts, PAGE_SECRETS_FN, type SecretSource, type CipherHit } from '../../../core/cipher-search.js';
import type { CallValue } from '../../../core/crypto-calls.js';
import { longText, sameLong, type LongText } from '../../../core/long-text.js';
import type { KeyUses } from '../../../core/key-uses.js';
import type { RsaOpened } from '../../../core/local-analysis.js';
import { type CipherResult, type FnAt } from '../../../core/local-analysis.js';
import { type ExportKeyLayer } from '../../../core/cipher-export.js';
import { panelBudget, PANEL_WORKER_LIMIT, estimateBytes, LOCAL_BYTES_PER_CHAR } from '../worker-budget.js';
import type { NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { Script } from './types.js';
import { inspectedTabId } from './dom.js';
import { hexText, labelInText, shortUrl } from './text.js';
import { session } from './session.js';
import { type ParamRow, paramBox, provEvidence, provHead, provLine, whyUnsure } from './detail-lines.js';
import { type LocalOwner, SITES_AHEAD_MAX, type SiteJob, localLanes, localTry, sitesBy, sitesOf, sitesRunning } from './local-worker.js';
import { pairsOf } from './view-spots.js';
import { type LocalDecrypt, type LocalSite, liveScriptId, siteJobs } from './decrypt-sites.js';
import { ONE_SCRIPT_MAX, cryptoCalls, recAdds } from './recording-store.js';

// ── 重的纯计算放到 Worker 里（core/local-analysis.ts）──
// 2026-12-05 用户：「我感觉请求这里有点卡，读取返回内容的时候是点不了另一个请求的，而且滚动也卡」。
// 实测（真实站点，840 KB 的业务脚本）：解析、找解密调用、收字面量、试密钥，点一次在面板主线程上连着算 2.9 秒，最长的一段 1.6 秒；
// 在页面里只读调用之前给每个候选走一遍语法树，一次 1.2～1.5 秒；点加密字段时解析脚本、找写入位置一段 0.2 秒。
// 这些都交给专用的 Worker，面板这边只等结果。返回内容、加密字段各用各的 Worker：点字段不用等返回内容那边算完，反过来也一样。
// 用户点了别的请求（别的字段）：这一类排着的活去掉；正在算的连 Worker 一起停掉（同步的计算中途停不下来），下一个活来了再开。
export async function pumpSites(jobs: SiteJob[], kind: 'decrypt' | 'encrypt', owner: LocalOwner, on: () => boolean, ahead: boolean): Promise<void> {
  for (const j of jobs.slice(0, SITES_AHEAD_MAX)) {
    if (!on()) return;
    if (sitesBy.has(j.ck) || sitesRunning.has(j.ck)) continue;
    if (ahead && estimateBytes(j.code.length, LOCAL_BYTES_PER_CHAR) > PANEL_WORKER_LIMIT - panelBudget.total() + localLanes[owner].slot.held) return;
    await sitesOf(j, kind, owner);
  }
}
export async function localDecrypt(value: string, list: Script[], skip: Set<string>, alive: () => boolean, progress: (text: string) => void, kind: 'decrypt' | 'encrypt' = 'decrypt', deadline = Infinity): Promise<LocalDecrypt | null> {
  const word = kind === 'encrypt' ? '加密' : '解密';
  const owner: LocalOwner = kind === 'encrypt' ? 'field' : 'resp';
  const res: LocalDecrypt = { hit: null, site: null, used: [], kind, siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null };
  const literals: SecretSource[] = [];
  /** 改过的 AES S 盒；自己写的 AES 常常单独一个脚本，里面没有调用也要看 */
  const sboxes: string[] = [];
  // deadline：请求里的字段点一下就要有结果，整个过程有时间上限；返回内容不限（每一步自己有上限）
  const left = (ms: number): number => Math.max(200, Math.min(ms, deadline - Date.now()));
  const jobs = siteJobs(list, kind).filter((j) => !skip.has(j.key));
  let looking = true;
  const on = (): boolean => looking && alive() && Date.now() <= deadline;
  void pumpSites(jobs, kind, owner, on, false);
  if (jobs.length > 1) void pumpSites(jobs, kind, 'scan', on, true);
  for (const j of jobs) {
    if (res.used.length >= 8 || Date.now() > deadline) break;
    const { sc, restored, code } = j;
    if (skip.has(j.key)) continue;
    skip.add(j.key);
    if (!sitesBy.has(j.ck)) progress('正在 ' + shortUrl(sc.url) + ' 里找' + word + '的调用…');
    const got = await sitesOf(j, kind, owner);
    if (!alive()) { looking = false; return null; }
    for (const b of got?.sboxes ?? []) if (sboxes.length < 4 && !sboxes.includes(b)) sboxes.push(b);
    if (!got || (!got.sites.length && !got.literals.length)) continue;
    const idx = res.used.length;
    res.used.push({ sc, restored, code, sites: got.sites });
    res.siteCount += got.sites.length;
    for (const l of got.literals) literals.push({ ...l, script: String(idx) });
  }
  looking = false;
  if (!res.used.length) return res;
  res.literals = literals.length;
  const count = (s: CipherResult): void => { res.tried += s.stats.tried; res.keys = Math.max(res.keys, s.stats.keys + s.stats.passphrases); };
  progress('正在用脚本里的 ' + literals.length + ' 个字面量当密钥，在本地按标准算法试…');
  const first = await localTry<CipherResult>({ job: 'cipher', value, sources: literals, maxMs: left(3000), ...(sboxes.length ? { sboxes } : {}) }, owner, '本地' + word + '核对：试密钥出错');
  if (!alive()) return null;
  if (first) count(first);
  let hit = first ? first.hit : null;
  // 字面量解不出（密钥是算出来的、拼出来的）：读解密调用所在函数闭包里的值
  const live: SecretSource[] = [];
  if ((!hit || hit.ivUnknown) && session.manualPanel) {
    let asked = 0;
    for (let ui = 0; ui < res.used.length && asked < 3 && Date.now() <= deadline; ui++) {
      const u = res.used[ui];
      const fns: ClosureFn[] = [];
      const kept: { s: DecryptSite; si: number; fallback: string[] }[] = [];
      const picked = u.sites.map((s, si) => ({ s, si })).filter((x) => x.s.fn && x.s.score >= 3).slice(0, 8);
      if (!picked.length) continue;
      // 每一处：它所在的函数，后面跟着包着它的外层函数
      const flat: FnAt[] = picked.flatMap((x) => [x.s.fn!, ...x.s.fn!.outer]);
      let raw: (FnAt | null)[] = flat;
      if (u.restored) {
        // 在还原后的代码里找到的：对回原文，取范围最接近的那个函数（页面里的函数对象是按原文的源码找的）
        const pm = pairsOf(u.sc, u.code);
        const back = flat.map((fn) => (pm ? mapRange(pm, 'gen-to-input', fn.start, fn.end, u.sc.source) : null));
        const asks = back.filter((o): o is NonNullable<typeof o> => !!o).map((o) => ({ start: o.start, end: o.end }));
        const got = asks.length ? await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: u.sc.source, ranges: asks }, owner, '本地' + word + '核对：分析 ' + shortUrl(u.sc.url) + ' 出错') : [];
        if (!alive()) return null;
        if (!got) continue;
        let k = 0;
        raw = back.map((o) => (o ? got[k++] ?? null : null));
      }
      let at = 0;
      for (const x of picked) {
        const mine = raw.slice(at, at + 1 + x.s.fn!.outer.length);
        at += mine.length;
        if (kept.length >= 4) continue;
        const fn = mine[0];
        const i = kept.length;
        const deep = x.s.score >= 6 ? { deep: true } : {};
        if (fn) fns.push({ key: 'f' + i, start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, ...deep });
        // 包着它的外层函数：解密调用写在调用时才创建的匿名函数里时，页面里常驻的是外层的函数，闭包变量从它那里读
        const fallback: string[] = [];
        mine.slice(1).forEach((of, j) => {
          if (!of) return;
          fns.push({ key: 'f' + i + 'o' + j, start: of.start, end: of.end, arity: of.arity, names: of.names, ...deep });
          fallback.push('f' + i + 'o' + j);
        });
        if (!fn && !fallback.length) continue;
        kept.push({ s: x.s, si: x.si, fallback });
      }
      if (!fns.length) continue;
      const probes = kept.flatMap((k, i) => closureProbes(k.s, PAGE_SECRETS_FN).map((p) => ({ ...p, target: 'f' + i, fallback: k.fallback, id: 'f' + i + ':' + p.id, tag: ui + '#' + k.si })));
      // 二进制的密文按 ArrayBuffer 传（页面里先按长度建好再逐个写进去：V8 的只读检查不让用数组直接构造）
      const binArg = isBinaryString(value) ? Array.from(latin1Bytes(value)) : null;
      const calls = kept.flatMap((k, i) => (kind === 'decrypt' && k.s.fn!.params === 1 && value.length <= 512 * 1024
        ? [{ id: 'f' + i + ':direct', target: 'f' + i, expression: binArg ? '__f(' + bytesArgCode('ArrayBuffer', '__v') + ')' : '__f(__v)', names: [] as string[], value: binArg ?? value }] : []));
      progress('正在读 ' + shortUrl(u.sc.url) + ' 里' + word + '函数闭包里的值（只读）…');
      const r = await session.manualPanel.closureEval({ url: u.sc.url, source: u.sc.source, scriptId: liveScriptId(u.sc) }, fns, [...probes.map((p) => ({ id: p.id, target: p.target, fallback: p.fallback, expression: p.expression, names: p.names })), ...calls]);
      if (!alive()) return null;
      if (!r) continue;
      asked++;
      if (!r.success) { res.notes.push(shortUrl(u.sc.url) + '：' + (r.error ?? '读不到闭包')); continue; }
      kept.forEach((k, i) => { if ((r.targets['f' + i]?.found ?? 0) === 0 && !k.fallback.some((key) => (r.targets[key]?.found ?? 0) > 0)) res.notes.push(shortUrl(u.sc.url) + ' 的 ' + k.s.fn!.label + '：页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）'); });
      let got = 0;
      for (const x of r.results) {
        const p = probes.find((y) => y.id === x.id);
        if (p) { if (x.ok) for (const s of sourcesFromPage(x.value, p.what)) { live.push({ ...s, script: p.tag }); got++; } continue; }
        const i = Number(/^f(\d+):direct$/.exec(x.id)?.[1] ?? -1);
        if (x.ok && kept[i] && !res.direct && x.value != null) res.direct = { at: { u, site: kept[i].s }, out: x.value };
      }
      if (!got) continue;
      progress('正在用' + word + '函数闭包里读到的 ' + live.length + ' 个值当密钥，在本地按标准算法试…');
      const again = await localTry<CipherResult>({ job: 'cipher', value, sources: [...live, ...literals], maxMs: left(3000), ...(sboxes.length ? { sboxes } : {}) }, owner, '本地' + word + '核对：试密钥出错');
      if (!alive()) return null;
      if (!again) continue;
      count(again);
      if (again.hit && (!again.hit.ivUnknown || !hit)) hit = again.hit;
      if (hit && !hit.ivUnknown) break;
    }
  }
  res.live = live.length;
  res.hit = hit;
  if (hit) {
    const [ui, si] = String(hit.key.source.script ?? '').split('#');
    const u = res.used[Number(ui)];
    // 密钥是写在脚本里的：排在最前面的那处解密调用。写着 RSA、SM2 的用不到它（解开密文的是对称算法）
    const at = !u ? undefined : si !== undefined ? u.sites[Number(si)] : kind === 'decrypt' ? u.sites.find((x) => x.cipher || !ASYM_CALL.test(x.callee)) : u.sites[0];
    if (at) res.site = { u, site: at };
  }
  return res;
}
/** 一段密文在记录里的样子：原文；解码后的字节（参数是 ArrayBuffer、Uint8Array 的记成十六进制，最多 64 KB，这里多留一点）；太长没记原文的那种（long-text.ts） */
interface CipherLook { value: string; n: number; hex: string; long: LongText }
const READ_CAP = 65_536;
export function cipherLook(value: string): CipherLook {
  const bytes = isBinaryString(value) ? latin1Bytes(value) : valueShape(value).bytes, n = bytes && bytes.length >= 16 ? bytes.length : 0;
  return { value, n, hex: n ? hexText(Uint8Array.from(bytes!.slice(0, READ_CAP + 64))) : '', long: longText(value) };
}
export const looksSame = (a: CallValue, k: CipherLook): boolean => a.s === k.value || (k.n > 0 && a.h !== undefined && a.h === k.hex.slice(0, 2 * Math.min(k.n, READ_CAP)));
/** 这次调用的哪个变量拿着它：最里面那一帧的 */
export function heldIn(c: CallRecordRow, k: CipherLook): CallValue | null {
  let best: CallValue | null = null;
  for (const a of c.args) if ((!best || a.frame < best.frame) && looksSame(a, k)) best = a;
  for (const a of c.longs ?? []) if ((!best || a.frame < best.frame) && sameLong(a, k.long)) best = { name: a.name, frame: a.frame, s: k.value, ...(a.at !== undefined ? { at: a.at } : {}), ...(a.local ? { local: a.local } : {}) };
  return best;
}
/** 页面把这段密文交给了浏览器自带的 crypto.subtle.decrypt：收到的字节是密文解码后的一段（前面可以有 IV、计数器，后面可以有校验值，各不超过 64 个字节） */
export function subtleHeld(c: CallRecordRow, k: CipherLook): CallValue | null {
  return c.args.find((a) => {
    if (a.arg !== 2 || a.h === undefined || a.h.length < 32 || !k.n) return false;
    const at = k.hex.indexOf(a.h), n = a.h.length / 2;
    return at >= 0 && at % 2 === 0 && at <= 128 && (n === READ_CAP || at / 2 + n >= k.n - 64);
  }) ?? null;
}
/**
 * 解这段密文的那一次调用。how：
 *   own 密文是它自己的参数（解密函数，或返回了明文的）；subtle 浏览器自带的 crypto.subtle.decrypt 收到了它；plain 它返回的就是明文；
 *   key 解密函数，收到了解出来用的那把密钥；part 密文是它的参数，但只知道它拿着（Base64 解码之类）；outer 解密函数，密文只在调用它的那几层的变量里看到。
 * layers：外面几层也拿着这段密文的解密函数（由里到外）
 */
export interface DecryptCall { c: CallRecordRow; arg: CallValue; via?: CallRecordRow; layers: CallRecordRow[]; how: 'own' | 'subtle' | 'plain' | 'key' | 'part' | 'outer' }
/** 已经知道的：返回内容里别的加密的部分；解开了的话，那把密钥、明文；open：还没返回的那几次 */
export interface DecryptClues { others?: string[]; isKey?: (v: { s?: string; h?: string } | undefined) => boolean; plain?: string | null; open?: CallRecordRow[] }
/** 问后台：进去了还没返回的调用里，哪几次拿着这段密文（async 函数停在 await 的、返回时分不清是哪一次的，要到停止记录才交过来） */
export function openCallsWith(value: string): Promise<CallRecordRow[]> {
  const port = session.rtPort;
  if (!port) return Promise.resolve([]);
  const k = cipherLook(value), id = ++session.recAddSeq;
  return new Promise((resolve) => {
    const done = (data: any): void => { recAdds.delete(id); resolve(Array.isArray(data) ? data : []); };
    recAdds.set(id, done);
    window.setTimeout(() => { if (recAdds.has(id)) done(null); }, 3000);
    try { port.postMessage({ type: 'call-record-open', tabId: inspectedTabId, id, find: { ...k.long, ...(k.n ? { hex: k.hex.slice(0, 2 * Math.min(k.n, 256)) } : {}) } }); } catch { done(null); }
  });
}
/** 加密库自己的文件（crypto-js.min.js、jsencrypt.min.js、aes.js），只看文件名；打包在一起的，看那个模块里有没有库里才有的写法 */
export const CRYPTO_FILE = /(?:crypt|cipher|jsbn|asn1|forge|sjcl|(?:^|[^a-z])(?:aes|des|rsa|md5|sha\d*|sm[234])(?:[^a-z]|$))[^/]*\.js$/i;
export const CRYPTO_LIB_CODE = /_createHelper|_doCryptBlock|_doProcessBlock|SerializableCipher|bnpModPow|doPrivate|setPrivateKey/;
/** 调用的写法里写明了是非对称的：J.rsaDecrypt(…)、sm2.doDecrypt(…)、privateDecrypt(…) */
const ASYM_CALL = /rsa|sm2|jsencrypt|privateDecrypt/i;
/**
 * 一次都没有记录时（localDecrypt）：at 是「在它附近读到了这把密钥」的那处解密调用，不一定就是解密文的。剑鱼标讯的密钥从 q.plainKey 读到，
 * 离得最近的是 t = J.rsaDecrypt(o, q.privateKey)——它解出来的是密钥。解开密文的是对称算法，所以写着 RSA、SM2 的不是解密文的；
 * 结果又交给了另一处解密调用的也不是。uses：密钥交给了哪几处；key：看得出它解出来的就是这把密钥（交给了另一处解密调用，或者存进了读到密钥的那个变量 from）。
 * 不是这样的：null；用户已经点了别的：undefined。many：返回内容里不止一个加密的部分
 */
export async function keySiteUses(at: LocalSite, from: string, many: boolean, alive: () => boolean): Promise<{ uses: KeyUses['uses']; key: boolean } | null | undefined> {
  const { u, site } = at, asym = !site.cipher && ASYM_CALL.test(site.callee);
  if (site.cipher || (!asym && !many) || u.code.length > ONE_SCRIPT_MAX) return null;
  const what = '解密位置：分析 ' + shortUrl(u.sc.url) + ' 出错';
  const found: KeyUses['uses'] = [], stored: string[] = [];
  const look = async (offset: number): Promise<KeyUses | null> => {
    const k = await localTry<KeyUses>({ job: 'key-uses', code: u.code, at: offset, holds: [] }, 'resp', what);
    for (const x of k?.uses ?? []) if (!found.some((y) => y.start === x.start)) found.push(x);
    stored.push(...(k?.stored ?? []));
    return k;
  };
  const first = await look(site.start);
  if (!alive()) return undefined;
  // 包着它的函数把结果返回出去了：到调用这个函数的地方接着看
  if (!found.length && first?.returned) {
    const chain = await localTry<ChainResult>({ job: 'call-chain', code: u.code, offset: site.start }, 'resp', what);
    if (!alive()) return undefined;
    for (const row of (chain?.rows ?? []).filter((x) => x.depth === 1 && (x.how === 'call' || x.how === 'byname')).slice(0, 4)) { await look(row.start); if (!alive()) return undefined; }
  }
  const sure = found.filter((x) => u.sites.some((y) => y.start === x.start && y.start !== site.start && !ASYM_CALL.test(y.callee))).map((x) => ({ ...x, data: true }));
  if (sure.length) return { uses: sure, key: true };
  const key = stored.some((x) => from.endsWith(' ' + x));
  return asym ? { uses: key ? found : [], key } : null;
}
/** 解出来用的那把密钥：记录里的一个值是不是它 */
export function keyTester(h: CipherHit): (v: { s?: string; h?: string } | undefined) => boolean {
  const hex = hexText(h.key.bytes), text = h.key.source.text, asText = h.key.how === 'UTF-8 文本' ? new TextDecoder().decode(h.key.bytes) : undefined;
  return (v) => !!v && ((v.s !== undefined && v.s.length >= 8 && (v.s === text || v.s === asText)) || (v.h !== undefined && v.h === hex));
}
/**
 * 解出来用的那把密钥是不是发这次请求之后记录到的某次调用的返回值（jianyu360 真实站点：密钥作为参数传给了 AESDecrypt，
 * 而它是 JSEncrypt 的 decrypt 刚算出来的）。是：返回最早返回它的那一次
 */
export function keyOrigin(h: CipherHit, r: NetworkRequestInfo): RecordedKeyHit | null {
  const isKey = keyTester(h);
  const row = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000 && c.ret && !c.ret.big && isKey(c.ret))
    .sort((a, b) => (a.out ?? a.in ?? 0) - (b.out ?? b.in ?? 0) || a.time - b.time)[0];
  return row ? { hit: h, row, role: 'ret' } : null;
}
export interface RecordedKeyHit {
  hit: CipherHit;
  /** 密钥出自哪次调用 */
  row: CallRecordRow;
  role: 'ret' | 'arg';
}
export async function recordedKeyDecrypt(value: string, r: NetworkRequestInfo, alive: () => boolean): Promise<RecordedKeyHit | null> {
  const rows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000).sort((a, b) => a.time - b.time || a.seq - b.seq);
  if (!rows.length) return null;
  const seen = new Set<string>();
  const cands: { src: SecretSource; row: CallRecordRow; role: 'ret' | 'arg' }[] = [];
  const add = (row: CallRecordRow, role: 'ret' | 'arg', name: string, v: { s?: string; h?: string; big?: boolean; local?: string }): void => {
    if (v.big || cands.length >= 80) return;
    const lab = labelInText(row.label);
    const from = role === 'ret' ? '记录到的' + lab + '这次的返回值' : '记录到的变量 ' + name + (v.local ? '（' + lab.trim() + ' 里的）' : '（传给' + lab + '的）');
    if (v.s !== undefined) {
      if (v.s.length < 8 || v.s.length > 128 || v.s === value || seen.has('s' + v.s)) return;
      seen.add('s' + v.s);
      cands.push({ src: { from, text: v.s, near: true }, row, role });
    } else if (v.h !== undefined) {
      const n = v.h.length / 2;
      if (![8, 16, 24, 32].includes(n) || seen.has('h' + v.h)) return;
      seen.add('h' + v.h);
      cands.push({ src: { from, bytes: (v.h.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }, row, role });
    }
  };
  // 返回值在前：同一个值既是某次调用算出来的、又传给了后面的调用时，说它是算出来的那一次
  for (const c of rows) if (c.ret) add(c, 'ret', '', c.ret);
  for (const c of rows) for (const a of c.args) add(c, 'arg', a.name, a);
  if (!cands.length) return null;
  const cr = await localTry<CipherResult>({ job: 'cipher', value, sources: cands.map((x) => x.src), maxMs: 3000 }, 'resp', '返回数据解密：用记录到的值当密钥解出错');
  if (!alive()) return null;
  const h = cr?.hit;
  if (!h || h.ivUnknown || h.text === null) return null;
  const k = h.key.source;
  const hex = Array.from(h.key.bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const hit = cands.find((x) => x.src.from === k.from && (k.text !== undefined ? x.src.text === k.text : true))
    ?? cands.find((x) => (x.src.text !== undefined && x.src.text === k.text) || (x.src.bytes !== undefined && Array.from(x.src.bytes as number[], (b) => b.toString(16).padStart(2, '0')).join('') === hex));
  return hit ? { hit: h, row: hit.row, role: hit.role } : null;
}
/**
 * 2026-12-17 用户：「RSA 这里怎么没有像上面那个 AES 加密一样，有密钥、iv、填充这样的表格」。和 AES 的框一样，一个参数一行。
 * 2026-12-18 用户（两张截图都是 RSA）：「第二张写的啥？RSA没有IV你为什么要显示？」：IV 那一行去掉；和请求里 RSA 的框一样，解出来的明文写在第一行
 */
function rsaKeyBox(rsa: RsaOpened, texts: [string, string][], plain: ParamRow): HTMLDivElement {
  const k = rsa.key, what = k?.kind === 'public' ? '公钥' : '私钥', rows: (string | ParamRow)[] = [plain], pad = rsa.padding, size = (rsa.bits + 7) >> 3;
  const own = k?.text ? texts[k.text.index] : undefined;
  if (k && own) rows.push({ k: what, v: own[0].replace(/\\r/g, '').replace(/\\n/g, '\n').trim(), m: rsa.bits + ' 位 · ' + k.text!.format + (k.text!.armored ? '' : '，只有 Base64 正文') + ' · ' + own[1], pre: true });
  else if (k?.pem) rows.push({ k: what, v: k.pem, m: rsa.bits + ' 位 · PEM（' + (k.kind === 'public' ? 'SPKI' : 'PKCS#8') + '），由页面解密时用的' + (rsa.crt ? '两个素数和指数' : '模和指数') + '写成', pre: true });
  else if (k) rows.push({ k: '模 n', v: k.n, m: rsa.bits + ' 位，十六进制' }, ...(k.exp ? [{ k: '私钥指数 d', v: k.exp, m: '十六进制' }] : []));
  rows.push('填充：' + (pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5（密钥前面补 00 02、' + pad.random + ' 个随机字节和一个 00，凑满 ' + size + ' 个字节）' : pad.kind === 'oaep' ? 'OAEP（' + pad.hash + '，标签为空）'
    : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充（密钥前面补 00 01、一串 FF 和一个 00，凑满 ' + size + ' 个字节）' : '无填充'));
  return paramBox(rows);
}
/**
 * 返回内容里另一个加密的部分（jianyu360 的 secretKey）解开就是上面那把密钥：发这次请求之后记录到的模幂调用（私钥运算）在本地重算核对。
 * 对上了：写明是 RSA、多少位、什么填充、依据。对不上：只写记录到的事实（哪次调用拿它算出了密钥），算法写不确定
 */
export async function keyLayerLines(e: { path: string; value: string }, key: RecordedKeyHit, r: NetworkRequestInfo, alive: () => boolean, of = ''): Promise<{ lines: HTMLElement[]; layer?: ExportKeyLayer } | null> {
  const keyHex = Array.from(key.hit.key.bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const keyText = key.hit.key.source.text;
  const pows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000 && c.ret?.big && c.ret.h);
  const bigCalls: BigCall[] = pows.slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h! })), ret: c.ret!.h! }));
  // 页面把私钥当文字传过的（rsaDecrypt(密文, 私钥)、setPrivateKey(私钥)）：照那段文字写
  const texts = new Map<string, string>(), isPem = /^(?:-----BEGIN |[\s"']*MI[A-Za-z0-9+/\s\\]+={0,2})/;
  const held = bigCalls.length ? cryptoCalls.filter((c) => c.time <= r.time + 120_000).flatMap((c) => c.args.filter((a) => a.s !== undefined && a.s.length >= 200 && a.s.length <= 20_000 && a.s !== e.value && isPem.test(a.s)).map((a) => ({ c, a }))) : [];
  // 同一段文字好几层都拿着：写真正收到它的那个函数（它自己的参数）；只在外面几层的变量里看到的，写是哪个函数里的
  for (const { c, a } of held.sort((x, y) => x.a.frame - y.a.frame)) {
    if (texts.size >= 40 || texts.has(a.s!)) continue;
    const fr = c.frames[a.frame];
    texts.set(a.s!, '记录到的变量 ' + a.name + (a.frame === 0 && !a.local ? '（传给' + labelInText(c.label) + '的）' : '（' + (a.frame && fr ? '函数 ' + (fr.functionName || '(匿名函数)') + '（' + shortUrl(fr.url) + '）' : c.label) + ' 里的）'));
  }
  const rsa = bigCalls.length ? await localTry<RsaOpened | null>({ job: 'rsa-decrypt-calls', value: e.value, calls: bigCalls, maxMs: 2000, texts: [...texts.keys()] }, 'resp', '返回数据解密：重算记录到的模幂出错') : null;
  if (!alive()) return null;
  const facts = encodingFacts(e.value);
  if (rsa && (rsa.hex === keyHex || (keyText !== undefined && rsa.text === keyText))) {
    const pad = rsa.padding;
    const padText = (pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5 填充' : pad.kind === 'oaep' ? 'OAEP 填充（' + pad.hash + '，标签为空）' : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充' : '无填充') + '（' + rsa.bits + ' 位）';
    const shape = pad.kind === 'pkcs1-enc' ? '00 02 + ' + pad.random + ' 个非零的随机字节 + 00 + ' + rsa.hex.length / 2 + ' 个字节' : pad.kind === 'oaep' ? 'OAEP 的块（用 MGF1 解开掩码，标签的摘要对得上），里面是 ' + rsa.hex.length / 2 + ' 个字节' : '';
    const used = rsa.ids.map((id) => pows.find((c) => c.seq === id)).filter((c): c is CallRecordRow => !!c);
    const label = used[0]?.label ?? '模幂函数';
    return {
      // 导出用：沿用上面核对出的 rsa 与记录到的文本，不另认字段名/函数名
      layer: { kind: 'rsa', path: e.path, rsa, texts: [...texts.keys()] },
      lines: [
        // 写法和请求里的 RSA 一样（rsaLines）：页面用私钥解开的，是公钥加密的；用公钥解开的，是私钥运算的
        provHead('ok', '加密方式（' + e.path + '）', 'RSA ' + (rsa.key?.kind === 'public' ? '私钥运算' : '公钥加密') + '，' + padText + (pad.kind === 'none' ? '' : '（标准的）')),
        provLine('info', '页面用' + (rsa.key?.kind === 'public' ? '公' : '私') + '钥把 ' + e.path + ' 解开，解出来的就是解' + (of === '(正文)' ? '返回内容' : of ? ' ' + of + ' ' : '') + '用的 ' + cipherName(key.hit) + ' 密钥'),
        rsaKeyBox(rsa, [...texts], { k: '明文', v: keyText ?? keyHex, m: keyText !== undefined ? keyText.length + ' 个字符' : keyHex.length / 2 + ' 个字节，十六进制' }),
        provEvidence('依据：把 ' + e.path + '（' + facts + '）当成一个整数，用发这次请求之后记录到的 ' + rsa.ids.length + ' 次模幂调用（' + label + '）的指数和模在本地重算，结果和页面那' + (rsa.crt ? '两' : '一') + '次算出来的一样'
          + (rsa.crt ? '；这两次的模是两个素数，相乘正好 ' + rsa.bits + ' 位——私钥按中国剩余定理分成两半算，合起来' : '；算出来') + '是 ' + (shape || '明文') + '，这 ' + rsa.hex.length / 2 + ' 个字节就是上面的密钥'),
      ],
    };
  }
  // 记录到了拿它算出密钥的那次调用，但里面没有能重算的模幂：照实写
  const arg = key.role === 'ret' ? key.row.args.find((a) => a.s === e.value) : undefined;
  if (arg) {
    return {
      lines: [
        provHead('warn', '加密方式（' + e.path + '）', '不确定'),
        provEvidence('记录到的事实：' + key.row.label + ' 这次拿 ' + e.path + '（变量 ' + arg.name + '）算出了上面那把密钥'),
        whyUnsure('它里面没有记录到可以在本地重算核对的运算，由此定不了它用的是什么算法'),
      ],
    };
  }
  return null;
}
