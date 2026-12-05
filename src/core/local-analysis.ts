/**
 * 「返回内容本地解密」「加密字段核对」里重的纯计算，按任务分开：解析脚本找加密 / 解密的调用和它们附近的字面量、
 * 在本地试密钥、用请求里的值重算摘要、认摘要算法的常量。
 *
 * 2026-12-05 用户：「请求这里有点卡，读取返回内容的时候是点不了另一个请求的，而且滚动也卡」。
 * 实测（840 KB 的业务脚本）：解析 0.13 秒、找解密调用 0.5 秒、收字面量 0.28 秒、试密钥一整段 1.6 秒，原来都在面板的主线程上。
 * 现在面板在 Worker 里调 runLocalJob（decoder-analysis.worker.ts 的 op: 'local-analysis'）；开不了 Worker 时在主线程上调同一个函数。
 * 进出都是普通数据（能在线程之间传），不带函数、不带语法树。
 */
import { parseCode } from './parser.js';
import { decryptSites, withText, nearRanges, secretLiterals, fnRangeAt, callOffsets, moduleRanges, type DecryptSite } from './decrypt-sites.js';
import { searchCipher, decodeOnly, type SecretSource, type CipherHit, type CipherSearchStats } from './cipher-search.js';
import { detectCryptoConstants, hashCandidates, type CryptoFinding } from './crypto-detect.js';
import { recomputeDigest, variantsFromFindings, formulaText, formulaValues, type Atom, type DigestKind } from './field-verdict.js';
import { decryptCandidates, outsideRefsFor, type DecryptCandidate, type OutsideRef } from './response-decode.js';
import { planFunctionExport, type ExportPlan, type ExportReject } from './function-export.js';
import { findFieldWriters, relateAcrossScripts, type FieldWriter, type RelatedWriter, type StackOffset, type WantedTarget } from './field-writers.js';

/** 一个函数在原文里的范围和它的参数个数、名字（按定义位置在页面里找函数对象用） */
export interface FnAt { start: number; end: number; arity: number; names: string[] }

export type LocalJob =
  /** 脚本里加密 / 解密的调用，和它们附近的字面量 */
  | { job: 'sites'; code: string; kind: 'decrypt' | 'encrypt' }
  /** 这些范围各自对应的函数（范围是从还原后代码对回原文的，不一定正好落在函数的边上） */
  | { job: 'fn-ranges'; code: string; ranges: { start: number; end: number }[] }
  /** 用这些来源当密钥在本地解 value */
  | { job: 'cipher'; value: string; sources: SecretSource[]; maxMs: number }
  /** 脚本里摘要算法的常量（标准的、改过的），和名字像标准摘要的函数 */
  | { job: 'crypto'; code: string }
  /** 这些位置和名字像摘要、签名的调用所在的模块里的字面量（可能是盐、密钥） */
  | { job: 'salts'; code: string; offsets: number[]; hashCall: string }
  /** 用这些值重算摘要；findings 是各脚本里认出的常量，改过的会换进标准实现一并试 */
  | { job: 'digest'; value: string; atoms: Atom[]; findings: CryptoFinding[][]; maxMs: number }
  /** 名字像解密、或里面调用了解密函数的函数（在页面里只读调用的候选） */
  | { job: 'decrypt-cands'; code: string }
  /** 这些函数从外面怎么取到（声明的名字、赋值左边的写法、对象.键），和各自里面嵌套的函数 */
  | { job: 'outside-refs'; code: string; items: { start: number; end: number }[] }
  /** 只是编码、没有加密的：解码（可以再有一层压缩）之后的文本 */
  | { job: 'decode-only'; value: string }
  /** 切出 at 所在的函数与它的依赖（沙箱里解密用） */
  | { job: 'export-plan'; code: string; at: number }
  /** 脚本里写这个字段的位置 */
  | { job: 'field-writers'; code: string; field: string; header: boolean; cookie: boolean }
  /** 几个脚本放在一起，按这次请求的调用栈给写入位置分类（写字段的函数和调用它的函数常常不在同一个文件里） */
  | { job: 'relate-writers'; scripts: { label: string; url: string; code: string; stack: StackOffset[] }[]; field: string; header: boolean; cookie: boolean };

export interface SitesResult { sites: DecryptSite[]; literals: SecretSource[] }
export interface CipherResult { hit: CipherHit | null; stats: CipherSearchStats }
export interface CryptoResult {
  findings: CryptoFinding[];
  /** 名字像标准摘要的函数（只收有函数体的）：用固定输入核对用 */
  cands: { label: string; algo: string; at: number; fn: FnAt }[];
}
export interface DigestResult {
  match: null | {
    /** MD5、SHA-256、改过的 MD5…… */
    kindName: string;
    /** 改过的：改了哪几处 */
    changes?: string[];
    hmac: boolean;
    /** 这个值是怎么拼出来的（formulaText） */
    text: string;
    /** 各段的值（formulaValues） */
    values: string[];
    /** 参与的值（拼进去的各段、套在外面的盐、HMAC 的密钥） */
    atoms: Atom[];
  };
  kinds: string[];
  tried: number;
  ms: number;
  timedOut: boolean;
}
export interface RelatedResult { related: RelatedWriter[][]; wanted: WantedTarget[] }
export type LocalResult = SitesResult | (FnAt | null)[] | CipherResult | CryptoResult | SecretSource[] | DigestResult | DecryptCandidate[] | OutsideRef[] | { steps: string[]; text: string } | null | ExportPlan | ExportReject | FieldWriter[] | RelatedResult;

// 解析结果留最近的 10 个脚本（同一个页面上连着点几个请求、几个字段，用的是同一批脚本；给写入位置分类时一次要用到十来个）。
// 面板闲了两分钟会把这个 Worker 关掉，这些就都放掉了
const asts = new Map<string, ReturnType<typeof parseCode>>();
function astOf(code: string): ReturnType<typeof parseCode> {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = (Math.imul(h, 31) + code.charCodeAt(i)) | 0;
  const key = code.length + ':' + h + ':' + code.slice(0, 48) + code.slice(-48);
  let ast = asts.get(key);
  if (ast) { asts.delete(key); asts.set(key, ast); return ast; }
  ast = parseCode(code);
  if (asts.size >= 10) asts.delete(asts.keys().next().value as string);
  asts.set(key, ast);
  return ast;
}

/**
 * 写入位置按语法树留着。relateAcrossScripts 靠写入位置这个对象本身找回它在语法树里的节点（field-writers.ts 的 writerPaths），
 * 所以分类时用的必须是这里找出来的那一批对象，不能是在线程之间传过一遍的副本（副本找不回节点，「用到了这个对象」这一类就认不出来）
 */
const writersOf = new WeakMap<object, Map<string, FieldWriter[]>>();
function writersIn(code: string, field: string, header: boolean, cookie: boolean): FieldWriter[] {
  const ast = astOf(code) as unknown as object;
  let m = writersOf.get(ast);
  if (!m) { m = new Map(); writersOf.set(ast, m); }
  const k = (header ? 'h' : '') + (cookie ? 'c' : '') + ':' + field;
  let ws = m.get(k);
  if (!ws) {
    ws = findFieldWriters(ast as any, code, field, header, cookie);
    if (m.size >= 16) m.delete(m.keys().next().value as string);
    m.set(k, ws);
  }
  return ws;
}

/** 改过常量的变体：几个脚本里一样的只留一个 */
function variantsOf(findings: CryptoFinding[][]): DigestKind[] {
  const out: DigestKind[] = [];
  for (const fs of findings) for (const k of variantsFromFindings(fs)) if (!out.some((x) => x.name === k.name && (x.changes ?? []).join() === (k.changes ?? []).join())) out.push(k);
  return out;
}

export function runLocalJob(j: LocalJob): LocalResult {
  switch (j.job) {
    case 'sites': {
      const ast = astOf(j.code);
      const sites = withText(decryptSites(ast as any, j.kind), j.code);
      let literals: SecretSource[] = [];
      if (sites.length) { try { literals = secretLiterals(ast as any, nearRanges(ast as any, sites.slice(0, 8)), ''); } catch { literals = []; } }
      return { sites, literals };
    }
    case 'fn-ranges': {
      const ast = astOf(j.code);
      return j.ranges.map((r) => fnRangeAt(ast as any, r.start, r.end));
    }
    case 'cipher':
      return searchCipher(j.value, j.sources, { maxMs: j.maxMs });
    case 'crypto': {
      const ast = astOf(j.code);
      const cands: CryptoResult['cands'] = [];
      for (const c of hashCandidates(ast as any)) {
        if (!c.fn || cands.length >= 24) continue;
        const r = fnRangeAt(ast as any, c.fn.start, c.fn.end);
        if (r) cands.push({ label: c.label, algo: c.algo, at: c.at, fn: r });
      }
      return { findings: detectCryptoConstants(ast as any), cands };
    }
    case 'salts': {
      const ast = astOf(j.code);
      const offs = [...j.offsets, ...callOffsets(ast as any, new RegExp(j.hashCall, 'i'), 60)];
      return secretLiterals(ast as any, moduleRanges(ast as any, offs), '').filter((s) => s.near && typeof s.text === 'string' && s.text.length <= 128);
    }
    case 'digest': {
      const r = recomputeDigest(j.value, j.atoms, variantsOf(j.findings), { maxMs: j.maxMs });
      const m = r.match;
      return {
        match: m ? {
          kindName: m.kind.name, ...(m.kind.changes ? { changes: m.kind.changes } : {}), hmac: !!m.hmacKey, text: formulaText(m), values: formulaValues(m),
          atoms: [...m.parts.filter((p): p is Atom => !('sep' in p)), ...(m.inner?.tail ? [m.inner.tail] : []), ...(m.hmacKey ? [m.hmacKey] : [])],
        } : null,
        kinds: r.kinds, tried: r.tried, ms: r.ms, timedOut: r.timedOut,
      };
    }
    case 'decrypt-cands':
      return decryptCandidates(astOf(j.code) as any);
    case 'outside-refs':
      return outsideRefsFor(astOf(j.code) as any, j.code, j.items);
    case 'decode-only':
      return decodeOnly(j.value);
    case 'export-plan':
      return planFunctionExport(j.code, j.at);
    case 'field-writers':
      return writersIn(j.code, j.field, j.header, j.cookie);
    case 'relate-writers':
      return relateAcrossScripts(j.scripts.map((x) => ({ label: x.label, url: x.url, ast: astOf(x.code) as any, stack: x.stack, writers: writersIn(x.code, j.field, j.header, j.cookie) })));
  }
}
