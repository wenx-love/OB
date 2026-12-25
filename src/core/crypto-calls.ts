/**
 * 2026-12-05 用户（qcc.com 的搜索接口，请求头的名字和值都是算出来的，面板原来写「不确定」）：
 * 「你再看看研究一下，我的老师说这个函数本质上是HMAC 算法」「反正你自己结合Skill研究一下，我要所有的网站都能找到加密位置」。
 *
 * 实测那个请求头：名字 = HMAC-SHA512(密钥, 路径 + 正文) 的十六进制第 9～28 个字符，值 = HMAC-SHA512(密钥, 路径 + "pathString" + 正文 + window.tid)，
 * 密钥是页面按路径查一张 20 项的表现算的——不在请求里，也不是脚本里的字面量；请求头的名字也是算出来的，按名字找不到写入位置。
 * 只看请求和代码定不了这种值，要看页面运行时把什么交给了加密函数、加密函数返回了什么。
 *
 * 通用的做法（Skill：references/hook-techniques.md「capture pre-sign strings」「capturing only final hashes without the input string
 * that produced them」是坑；references/jsvmp-analysis-playbook.md「hook the I/O boundary including hash/HMAC」；
 * aliyun-captcha-v2-workflow.md「用提取的 SECRET 对已捕获的请求重算 Signature，必须与原始签名完全一致」；
 * references/doctrine-index.md「Names do not prove algorithms」——名字只用来决定在哪里记录，结论靠重算和返回值）：
 *   1. cryptoEntries：在脚本里认出加密函数——CryptoJS 的 _createHelper / _createHmacHelper 生成的函数（属性名压缩后还在）、
 *      名字像摘要 / 加密 / 签名的函数、含摘要初始值或 HMAC 填充常量的函数。用户点「记录加密调用」后，后台在它们的入口和返回处下断点，
 *      命中时只读地读参数和返回值、立刻继续（call-recorder.ts）。
 *   2. matchCalls：记录到的调用与请求里的一个值对：
 *        - 返回值就是这个值（或它的字节写成十六进制 / Base64 就是这个值）：这个值是这次调用算出来的，位置确定；
 *        - 拿参数在本地按标准实现重算（摘要、HMAC，谁是消息谁是密钥都试）算出了这个值：算法、消息、密钥都确定。
 *      128 个十六进制字符不会碰巧相同；短的值（不到 16 个字符）不拿来对。
 *   3. explainText：消息是由请求里的哪些值拼出来的（路径、正文、别的字段……），对不上的部分原样列出。
 *   4. traceFns / computedHeaderWrites：认不出加密函数的（页面自己写的算法）从写这个字段的函数往里追，见文件末尾。
 */
import * as t from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { boundInside, LightPath, lightPathsTo, NeedScope, traverseLight, traverseWhere, walk } from './quick-walk.js';
import { detectCryptoConstants, fnName, publishedNames } from './crypto-detect.js';
import { type Bytes, utf8Bytes, utf16leBytes, hexOf, hexBytes, base64Of, base64Bytes, DIGESTS, type DigestName } from './algo-kit.js';
import { isBinaryString } from './binary-payload.js';
import { valueShape, digestsOfSize, rareDigests, type DigestKind } from './field-verdict.js';

// ── 1. 在哪些函数上记录 ──

export interface CryptoEntry {
  /** 显示用：CryptoJS 的 HMAC 入口、函数 hex_md5、含 MD5 初始值的函数 f…… */
  label: string;
  /** helper：CryptoJS 的 _createHelper / _createHmacHelper 生成的函数；named：名字像摘要、加密、签名的函数；core：含摘要常量的函数（算法内部，消息在调用它的那几层手里） */
  kind: 'helper' | 'named' | 'core';
  /** decipher：解密的函数（返回内容是加密的时候，记录到的调用里参数就是那段密文的那一次，它的调用栈就是解密位置） */
  what: 'digest' | 'hmac' | 'cipher' | 'decipher' | 'sign' | 'modpow';
  /** 函数体开始的位置（一定在这个函数里面：按它问 V8 这个函数里可以停的位置） */
  bodyStart: number;
  /** 函数在原文里的范围 */
  start: number;
  end: number;
}

const PRE = '(?:hex|b64|str|rstr|any|raw|bin|binl|get|calc|to|do)';
const DIGEST = '(?:md5|sha_?1|sha_?224|sha_?256|sha_?384|sha_?512|sha_?3|sm3)';
const DIGEST_NAME = new RegExp('^(?:' + PRE + '_?)?(?:hmac_?)?' + DIGEST + '(?:_?(?:hmac|hex|digest|str|string|encode|hash))?$', 'i');
const HMAC_NAME = new RegExp('^(?:' + PRE + '_?)?hmac(?:_?' + DIGEST + ')?$|^(?:' + PRE + '_?)?' + DIGEST + '_?hmac$', 'i');
/** encrypt、encryptLong、doEncrypt、aesEncrypt、AES_encrypt、encryptByAES、rsa_encrypt……；按块、按轮的不要（算法内部，一次加密调用很多次） */
const CIPHER_NAME = /^(?:\w{0,12}_)?(?:do|rsa|aes|des|sm2|sm4|rc4|tea|xxtea|xtea)?_?en(?:crypt|cipher)(?!.*(?:block|round|word|byte|chunk)s?$)\w{0,12}$/i;
/** decrypt、decryptData、aesDecrypt、AES_decrypt、decryptByAES、doDecrypt……；按块、按轮的不要 */
const DECIPHER_NAME = /^(?:\w{0,12}_)?(?:do|rsa|aes|des|sm2|sm4|rc4|tea|xxtea|xtea)?_?de(?:crypt|cipher)(?!.*(?:block|round|word|byte|chunk)s?$)\w{0,12}$/i;
const SIGN_NAME = /^(?:(?:get|gen|make|create|calc|build|compute|do|add|set|to)_?)?sign(?:ature)?(?:_?(?:str|string|data|param|params|request|req|url|query|header|headers|v\d|md5|sha\d*|hmac))?$/i;
const CORE_ALGOS = new Set(['MD5', 'SHA-1', 'SHA-224', 'SHA-256', 'SHA-384', 'SHA-512', 'SM3', 'RIPEMD-160', 'Keccak / SHA-3', 'HMAC']);
const PER_SCRIPT = 60;

const keyName = (k: t.Node): string => (t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : '');
function bodyStartOf(f: t.Function): number | null {
  return f.body.start ?? null;
}
/** 函数体直接返回的那个函数（return function(…){…} / return (…) => …） */
function returnedFunction(f: t.Function): t.Function | null {
  if (!t.isBlockStatement(f.body)) return t.isFunction(f.body) ? f.body : null;
  for (const s of f.body.body) if (t.isReturnStatement(s) && s.argument && t.isFunction(s.argument)) return s.argument;
  return null;
}
/** 这个节点下面（不进嵌套的函数）有没有 x.name(…) 的调用 */
function callsMember(node: t.Node, name: string): boolean {
  let hit = false;
  t.traverseFast(node, (n) => { if (!hit && t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property, { name })) hit = true; });
  return hit;
}

/** 脚本里可以记录的加密函数（见文件开头）。最多 60 个：CryptoJS 的入口在前，名字像的其次，含常量的最后 */
export function cryptoEntries(ast: File): CryptoEntry[] {
  const out: CryptoEntry[] = [];
  const seen = new Set<number>();
  const fnAt = new Map<number, t.Function>();
  const add = (f: t.Function, e: Pick<CryptoEntry, 'label' | 'kind' | 'what'>): void => {
    const bs = bodyStartOf(f);
    if (bs === null || f.start == null || f.end == null || seen.has(f.start)) return;
    seen.add(f.start);
    out.push({ ...e, bodyStart: bs, start: f.start, end: f.end });
  };
  const named: { f: t.Function; e: Pick<CryptoEntry, 'label' | 'kind' | 'what'> }[] = [];
  // 压缩后的函数自己叫 A、k，对外的名字（{ encrypt: A }、x.decrypt = k、export { k as decrypt }）才看得出它是做什么的
  const whatOf = (n: string): CryptoEntry['what'] | null => (HMAC_NAME.test(n) ? 'hmac' : DIGEST_NAME.test(n) ? 'digest' : CIPHER_NAME.test(n) ? 'cipher' : DECIPHER_NAME.test(n) ? 'decipher' : SIGN_NAME.test(n) ? 'sign' : null);
  const pub = publishedNames(ast, (n) => whatOf(n) !== null);
  traverseLight(ast, {
    Function(p: NodePath<t.Function>) {
      const f = p.node;
      if (f.start != null) fnAt.set(f.start, f);
      // CryptoJS：_createHelper: function (hasher) { return function (message, cfg) { return new hasher.init(cfg).finalize(message) } }
      const parent = p.parentPath;
      const key = parent?.isObjectProperty() && parent.node.value === f ? keyName(parent.node.key) : (p.isObjectMethod() ? keyName((f as t.ObjectMethod).key) : '');
      if (key === '_createHmacHelper' || key === '_createHelper') {
        const g = returnedFunction(f);
        if (g && key === '_createHmacHelper') add(g, { label: 'CryptoJS 的 HMAC 入口（_createHmacHelper 生成的函数）', kind: 'helper', what: 'hmac' });
        else if (g && callsMember(g.body, 'finalize')) add(g, { label: 'CryptoJS 的摘要入口（_createHelper 生成的函数）', kind: 'helper', what: 'digest' });
        else if (g) {
          // 加密算法的 _createHelper：return function (cipher) { return { encrypt: function (message, key, cfg) {…}, decrypt: … } }
          t.traverseFast(g.body, (n) => {
            const k = t.isObjectProperty(n) || t.isObjectMethod(n) ? keyName(n.key) : '';
            if (k !== 'encrypt' && k !== 'decrypt') return;
            const e = k === 'encrypt' ? { label: 'CryptoJS 的加密入口（_createHelper 生成的 encrypt）', kind: 'helper' as const, what: 'cipher' as const } : { label: 'CryptoJS 的解密入口（_createHelper 生成的 decrypt）', kind: 'helper' as const, what: 'decipher' as const };
            if (t.isObjectProperty(n) && t.isFunction(n.value)) add(n.value, e);
            else if (t.isObjectMethod(n)) add(n, e);
          });
        }
        return;
      }
      const name = fnName(p);
      if (!name) return;
      let what = whatOf(name);
      let label = '函数 ' + name;
      if (!what) {
        for (const a of f.start != null ? pub.get(f.start) ?? [] : []) {
          const w = whatOf(a);
          if (w) { what = w; label = '函数 ' + name + '（对外叫 ' + a + '）'; break; }
        }
      }
      if (!what || f.params.length > 6 || (what !== 'sign' && f.params.length === 0)) return;
      named.push({ f, e: { label, kind: 'named', what } });
    },
  } as any);
  for (const n of named) add(n.f, n.e);
  // 同一个函数里认出几组常量时只记一个；SHA-512 每个常量的高 32 位就是 SHA-256 的同一个常量，两样都认出来的是 SHA-512
  const findings = detectCryptoConstants(ast).filter((fd) => fd.fn && CORE_ALGOS.has(fd.algo) && fd.fn.end - fd.fn.start <= 60_000);
  const sha512At = new Set(findings.filter((fd) => fd.algo === 'SHA-512').map((fd) => fd.fn!.start));
  for (const fd of findings) {
    const f = fnAt.get(fd.fn!.start);
    if (!f) continue;
    const wide = sha512At.has(fd.fn!.start) && /^SHA-(256|224)$/.test(fd.algo);
    add(f, { label: '含 ' + (wide ? 'SHA-512 ' + fd.part.replace(/（.*）$/, '') : fd.algo + ' ' + fd.part) + '的函数 ' + (fd.fn!.name || '(匿名函数)'), kind: 'core', what: fd.algo === 'HMAC' ? 'hmac' : 'digest' });
  }
  return out.slice(0, PER_SCRIPT);
}

/** 这些位置各自所在的（最里面一层）函数的参数名；不在函数里、参数不是简单名字的给 null（看一个值是传进来的还是函数里自己算的） */
export function paramsAt(ast: File, offsets: number[]): (string[] | null)[] {
  const best: ({ size: number; names: string[] | null } | null)[] = offsets.map(() => null);
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const f = p.node;
      if (f.start == null || f.end == null) return;
      offsets.forEach((o, i) => {
        if (o < f.start! || o >= f.end!) return;
        const size = f.end! - f.start!;
        if (best[i] && best[i]!.size <= size) return;
        const names = f.params.map((x) => (t.isIdentifier(x) ? x.name : t.isAssignmentPattern(x) && t.isIdentifier(x.left) ? x.left.name : t.isRestElement(x) && t.isIdentifier(x.argument) ? x.argument.name : null));
        best[i] = { size, names: names.every((n) => n !== null) ? (names as string[]) : null };
      });
    },
  } as any);
  return best.map((b) => (b ? b.names : null));
}

// ── 2. 记录到的调用与请求里的值对 ──

/** 记录到的一个值：字符串，或一段字节（CryptoJS 的 WordArray、Uint8Array、字节数组；写成十六进制） */
export interface CallValue {
  /** 变量的名字（参数名） */
  name: string;
  /** 第几帧读到的（0：加密函数自己；往上是调用它的） */
  frame: number;
  s?: string;
  h?: string;
  /** 返回时才读的，不能说成传给它的（见 types.ts 的 CallRecordValue） */
  local?: 'own' | 'changed';
}
export interface RecordedCall {
  id: number;
  args: CallValue[];
  ret?: { s?: string; h?: string };
}

export interface CallMatch {
  id: number;
  /**
   * returned：返回值就是这个值；returned-bytes：返回的字节写成十六进制 / Base64 就是这个值；
   * returned-part：这个值是返回值的一部分；recomputed：拿参数在本地重算出了这个值
   */
  how: 'returned' | 'returned-bytes' | 'returned-part' | 'recomputed';
  /** recomputed：算法 */
  kind?: string;
  /** 改过常量的：改了哪几处 */
  changes?: string[];
  hmac?: boolean;
  /** args 里的下标：消息、密钥 */
  msg?: number;
  key?: number;
  /** 字符串按什么换成字节（latin1：每个字符一个字节，页面自己先转成了「二进制字符串」；utf16le：每个字符两个字节、低位在前） */
  msgAs?: CallBytesAs;
  keyAs?: CallBytesAs;
  /** 输出怎么写的 */
  output?: string;
  /** 只取了十六进制的一段：第 from+1～to 个字符（共 of 个） */
  slice?: { from: number; to: number; of: number };
  /** returned-bytes 且返回值是字符串：它是按什么写的字节（十六进制、Base64），页面换了一种写法发出去 */
  /** raw：返回的是一串原始字节（每个字符一个字节），请求里是这些字节的 Base64 / 十六进制 */
  retAs?: 'hex' | 'base64' | 'raw';
}
export interface CallSearch {
  /** 对上的（返回值对上的在前，重算对上的在后；同一次调用可以两样都对上） */
  matches: CallMatch[];
  /** 看了多少次调用、重算了多少次 */
  calls: number;
  tried: number;
  kinds: string[];
  timedOut: boolean;
}

const latin1Bytes = (s: string): Bytes | null => {
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 255) return null; o[i] = c; }
  return o;
};
export type CallBytesAs = 'utf8' | 'latin1' | 'utf16le' | 'bytes';
/**
 * 一个值可以当成的字节：字符串按 UTF-8；全是 0～255 的字符且有 128 以上的，也按每个字符一个字节；字节原样。
 * 2026-12-14（match/1：md5.js 的 chrsz = 16）：字符串也按 UTF-16（每个字符两个字节、低位在前）
 */
function bytesOf(v: { s?: string; h?: string }): { b: Bytes; as: CallBytesAs }[] {
  if (typeof v.h === 'string') { const b = v.h === '' ? new Uint8Array(0) : hexBytes(v.h); return b ? [{ b, as: 'bytes' }] : []; }
  if (typeof v.s !== 'string') return [];
  const out: { b: Bytes; as: CallBytesAs }[] = [{ b: utf8Bytes(v.s), as: 'utf8' }];
  if (/[\x80-\xff]/.test(v.s)) { const l = latin1Bytes(v.s); if (l) out.push({ b: l, as: 'latin1' }); }
  if (v.s !== '') out.push({ b: utf16leBytes(v.s), as: 'utf16le' });
  return out;
}
const kindOf = (n: DigestName): DigestKind => ({ name: n, fn: DIGESTS[n].fn, size: DIGESTS[n].size, block: DIGESTS[n].block });
function hmacWith(k: DigestKind, key: Bytes, msg: Bytes): Bytes {
  let kk = key.length > k.block ? k.fn(key) : key;
  if (kk.length < k.block) { const p = new Uint8Array(k.block); p.set(kk); kk = p; }
  const i = new Uint8Array(k.block + msg.length), o = new Uint8Array(k.block + k.size);
  for (let x = 0; x < k.block; x++) { i[x] = kk[x] ^ 0x36; o[x] = kk[x] ^ 0x5c; }
  i.set(msg, k.block);
  o.set(k.fn(i), k.block);
  return k.fn(o);
}
const ALL_DIGESTS: DigestName[] = ['MD5', 'SHA-1', 'SHA-224', 'SHA-256', 'SHA-384', 'SHA-512', 'SM3'];
/** 值本身是二进制（请求体、返回内容整段是字节）：返回的字节原样就是它 */
export const BINARY_OUTPUT = '二进制（原样）';
/** 记录时一个值最多读 64 KB（call-recorder.ts 的 OBJECT_READER）、请求体最多转 32 KB（cdp-client.ts）：到了上限的只比前面那一段 */
const CAPPED_HEX = [2 * 65536, 2 * 32768];
/** 一段十六进制里取出来的值至少这么长才算（64 位：几千次重算里碰巧相同的可能可以不计） */
const MIN_SLICE = 16;
const MAX_ARG = 200_000;

/**
 * 2026-12-14 DeepSeek 任务 F（F1）：8 个字节的 Base64 去掉 = 只有 11 个字符，valueShape 不当成 Base64（太短，普通字符串也常常像）。
 * 这里只用来和记录到的返回值逐字节比：字节完全一样（至少 8 个）才算对上，碰巧的可能可以不计
 */
function looseBytes(v: string): Bytes | null {
  if (!/^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(v) || v.replace(/=+$/, '').length % 4 === 1) return null;
  const b = base64Bytes(v.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  return b && b.length >= 8 ? b : null;
}

/**
 * 记录到的调用里，哪一次算出了 value。calls 按「最可能」排好（发这次请求之前、离得最近的在前），找到重算对上的就停。
 * slice：value 可能只是摘要十六进制里的一段（请求头的名字、截短的签名）——各种摘要都算，在十六进制里找。
 * 'after'（2026-12-25）：值正好也是一种摘要的长度（SHA-256 取前 32 个字符和 MD5 一样长），整段的都对不上再找一段
 */
export function matchCalls(value: string, calls: RecordedCall[], opts: { extra?: DigestKind[]; maxMs?: number; slice?: boolean | 'after' } = {}): CallSearch {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 2500;
  const res: CallSearch = { matches: [], calls: 0, tried: 0, kinds: [], timedOut: false };
  // 二进制的值（整段请求体是字节）：不去头尾的空白（那也是字节），按每个字符一个字节比
  const bin = isBinaryString(value);
  const v = bin ? value : value.trim();
  if (v.length < 8) return res;
  const shape = valueShape(v);
  const want = shape.bytes ?? (bin ? latin1Bytes(v) : null);
  // 值的形状认不出字节、又像一段短的 Base64：只拿来和返回值逐字节比（不用来猜摘要、不用来重算）
  const loose = want || bin ? null : looseBytes(v);
  const wantHex = want ? hexOf(want) : loose ? hexOf(loose) : null;
  const outLabel = shape.enc || !loose ? outputName(shape.enc) : /[-_]/.test(v) ? 'Base64（URL 写法）' : 'Base64';
  const sameBytes = (h: string): boolean => {
    if (!wantHex) return false;
    const x = h.toLowerCase();
    if (x === wantHex) return true;
    // 一边到了上限：只比前面那一段（至少 32 KB，碰巧相同不可能）
    const [short, long] = x.length < wantHex.length ? [x, wantHex] : [wantHex, x];
    return CAPPED_HEX.includes(short.length) && long.startsWith(short);
  };
  // ① 返回值
  for (const c of calls) {
    const r = c.ret;
    if (!r) continue;
    if (typeof r.s === 'string') {
      if (r.s === v) res.matches.push({ id: c.id, how: 'returned' });
      else if (!bin && v.length >= MIN_SLICE && r.s.length <= MAX_ARG && r.s.includes(v)) res.matches.push({ id: c.id, how: 'returned-part' });
      else {
        // 2026-12-06 nhsa 的 signData：sm-crypto 的 doSignature 返回十六进制的字符串，页面换成 Base64 发出去——字节相同就是它返回的
        const as = textBytesHex(r.s);
        if (as && as.hex.length >= 16 && sameBytes(as.hex)) res.matches.push({ id: c.id, how: 'returned-bytes', output: outLabel, retAs: as.as });
        // 2026-12-14 《加密位置从值出发》S1（七麦 analysis）：异或函数返回 38 个字节的串（每个字符一个字节），页面再交给 btoa——
        // 返回的原始字节就是请求里那段 Base64 的字节
        else if (!bin && (want ?? loose) && r.s.length >= 8 && r.s.length === (want ?? loose)!.length) { const lb = latin1Bytes(r.s); if (lb && sameBytes(hexOf(lb))) res.matches.push({ id: c.id, how: 'returned-bytes', output: outLabel, retAs: 'raw' }); }
      }
    } else if (typeof r.h === 'string' && r.h.length >= 16 && sameBytes(r.h)) {
      res.matches.push({ id: c.id, how: 'returned-bytes', output: bin ? BINARY_OUTPUT : outLabel });
    }
  }
  // ② 重算
  const extra = opts.extra ?? [];
  const full: DigestKind[] = want ? [...digestsOfSize(want.length).filter((n) => n !== 'CRC32').map(kindOf), ...extra.filter((k) => k.size === want.length), ...rareDigests(want.length).map(kindOf)] : [];
  const isHex = /^[0-9a-f]+$/.test(v) || /^[0-9A-F]+$/.test(v);
  const sliced: DigestKind[] = opts.slice && isHex && v.length >= MIN_SLICE ? [...ALL_DIGESTS.map(kindOf), ...extra].filter((k) => k.size * 2 > v.length) : [];
  res.kinds = [...new Set([...full, ...sliced].map((k) => k.name))];
  if (!full.length && !sliced.length) return res;
  const lower = v.toLowerCase();
  const same = (d: Bytes): boolean => { if (!want || d.length !== want.length) return false; for (let i = 0; i < d.length; i++) if (d[i] !== want[i]) return false; return true; };
  const check = (k: DigestKind, d: Bytes, isFull: boolean): Pick<CallMatch, 'output' | 'slice'> | null => {
    res.tried++;
    if (isFull) return same(d) ? { output: outputName(shape.enc) } : null;
    const h = hexOf(d);
    const at = h.indexOf(lower);
    return at >= 0 ? { output: /[A-F]/.test(v) ? '十六进制（大写）' : '十六进制（小写）', slice: { from: at, to: at + lower.length, of: h.length } } : null;
  };
  const asFull = full.map((k) => [k, true] as [DigestKind, boolean]), asCut = sliced.map((k) => [k, false] as [DigestKind, boolean]);
  const passes = (opts.slice === 'after' ? [asFull, asCut] : [[...asFull, ...asCut]]).filter((x) => x.length);
  for (const [turn, kinds] of passes.entries()) {
  if (turn && res.matches.length) break;
  const seenArgs = new Set<string>();
  for (const c of calls) {
    if (Date.now() - t0 > maxMs) { res.timedOut = true; break; }
    const args = c.args.map((a, i) => ({ a, i })).filter((x) => (x.a.s ?? x.a.h ?? '').length <= MAX_ARG && (typeof x.a.s === 'string' || typeof x.a.h === 'string')).slice(0, 10);
    if (!args.length) continue;
    // 参数完全相同的调用只算一次
    const sig = args.map((x) => (x.a.s !== undefined ? 's' + x.a.s : 'h' + x.a.h)).join('\u0001');
    if (seenArgs.has(sig)) continue;
    seenArgs.add(sig);
    if (!turn) res.calls++;
    const forms = args.map((x) => ({ i: x.i, list: bytesOf(x.a) }));
    let hit: CallMatch | null = null;
    outer:
    for (const [k, isFull] of kinds) {
      // 单个参数的摘要
      for (const m of forms) for (const mb of m.list) {
        const got = check(k, k.fn(mb.b), isFull);
        if (got) { hit = { id: c.id, how: 'recomputed', kind: k.name, ...(k.changes ? { changes: k.changes } : {}), msg: m.i, msgAs: mb.as, ...got }; break outer; }
      }
      // HMAC：两个参数，谁是密钥都试
      for (const m of forms) for (const ky of forms) {
        if (m.i === ky.i) continue;
        for (const mb of m.list) for (const kb of ky.list) {
          const got = check(k, hmacWith(k, kb.b, mb.b), isFull);
          if (got) { hit = { id: c.id, how: 'recomputed', kind: k.name, ...(k.changes ? { changes: k.changes } : {}), hmac: true, msg: m.i, key: ky.i, msgAs: mb.as, keyAs: kb.as, ...got }; break outer; }
        }
      }
      if (Date.now() - t0 > maxMs) { res.timedOut = true; break; }
    }
    if (hit) { res.matches.push(hit); break; }
  }
  }
  return res;
}
/** 字符串是十六进制或 Base64 写的字节：这些字节的十六进制（小写）；都不是给 null */
function textBytesHex(s: string): { hex: string; as: 'hex' | 'base64' } | null {
  const t = s.trim();
  if (t.length < 16 || t.length > MAX_ARG) return null;
  if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) return { hex: t.toLowerCase(), as: 'hex' };
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) { const b = base64Bytes(t.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')); if (b) return { hex: hexOf(b), as: 'base64' }; }
  return null;
}
function outputName(enc: string | null): string {
  return enc === 'hex' ? '十六进制（小写）' : enc === 'HEX' ? '十六进制（大写）' : enc === 'base64url' ? 'Base64（URL 写法）' : enc === 'base64' ? 'Base64' : '原样';
}

/** 一段字节常见的几种写法（返回值是字节时，拿去和请求里的值比） */
export function bytesForms(h: string): string[] {
  const b = hexBytes(h);
  if (!b) return [];
  const b64 = base64Of(b);
  return [h.toLowerCase(), h.toUpperCase(), b64, b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')];
}

// ── 3. 消息是由请求里的哪些值拼出来的 ──

export interface TextPart {
  text: string;
  /** 这一段是请求里的哪个值；没有：对不上的一段（原样） */
  label?: string;
}

/**
 * 把 text 按 atoms（请求里的值）切开：从左到右，每个位置取对得上的最长的值；值的小写、大写、URL 解码后的写法也算。
 * 对不上的字符连成一段原样列出。只是把「这一段和请求里的哪个值相同」这个事实写出来
 */
export function explainText(text: string, atoms: { label: string; text: string }[]): TextPart[] {
  const cands: { label: string; text: string }[] = [];
  const seen = new Set<string>();
  const push = (label: string, s: string): void => { if (s.length >= 4 && s.length <= text.length && !seen.has(s)) { seen.add(s); cands.push({ label, text: s }); } };
  for (const a of atoms) {
    push(a.label, a.text);
    push(a.label + '（转成小写）', a.text.toLowerCase());
    push(a.label + '（转成大写）', a.text.toUpperCase());
    if (a.text.includes('%')) { try { push(a.label + '（URL 解码后）', decodeURIComponent(a.text)); } catch { /* 不是 URL 编码 */ } }
  }
  // 按第一个字符分组，长的在前
  const byFirst = new Map<string, { label: string; text: string }[]>();
  for (const c of cands) { const k = c.text[0]; const l = byFirst.get(k) ?? []; l.push(c); byFirst.set(k, l); }
  for (const l of byFirst.values()) l.sort((a, b) => b.text.length - a.text.length);
  const out: TextPart[] = [];
  let raw = '';
  const flush = (): void => { if (raw) { out.push({ text: raw }); raw = ''; } };
  for (let i = 0; i < text.length;) {
    const hit = (byFirst.get(text[i]) ?? []).find((c) => text.startsWith(c.text, i));
    if (hit) { flush(); out.push({ text: hit.text, label: hit.label }); i += hit.text.length; }
    else raw += text[i++];
  }
  flush();
  // 对不上的一段里，有没有哪个值的开头或结尾（时间戳的前 6 位这种）：至少 6 个字符，取最长的
  const cut = (part: TextPart, depth: number): TextPart[] => {
    if (part.label || part.text.length < 6 || part.text.length > 600 || depth > 3) return [part];
    let best: { at: number; len: number; label: string } | null = null;
    for (const a of atoms) {
      if (a.text.length < 7) continue;
      // 从长到短试：这个值的前 n 个 / 后 n 个字符在不在这一段里（整个值在的话上面已经标了）
      for (let n = Math.min(part.text.length, a.text.length - 1, 256); n >= 6 && (!best || n > best.len); n--) {
        const head = part.text.indexOf(a.text.slice(0, n));
        if (head >= 0) { best = { at: head, len: n, label: a.label + ' 的前 ' + n + ' 个字符' }; break; }
        const tail = part.text.indexOf(a.text.slice(a.text.length - n));
        if (tail >= 0) { best = { at: tail, len: n, label: a.label + ' 的后 ' + n + ' 个字符' }; break; }
      }
    }
    if (!best) return [part];
    const b = best;
    const left = part.text.slice(0, b.at), right = part.text.slice(b.at + b.len);
    return [...(left ? cut({ text: left }, depth + 1) : []), { text: part.text.slice(b.at, b.at + b.len), label: b.label }, ...(right ? cut({ text: right }, depth + 1) : [])];
  };
  return out.flatMap((part) => cut(part, 0));
}

/**
 * 2026-12-06 nhsa 的 signData：签名原文里的 data={"pageNum":"1","pageSize":"10","queryDataSource":"es","regnCode":"330100"}
 * 是业务参数 {"addr":"","regnCode":"330100",…,"pageNum":1,…}（也就是 SM4 加密的明文）按键排序、去掉空值、值都写成字符串之后的 JSON。
 * 按值切的话，这一段只剩零碎的几个字符对得上（330100 还碰巧与一个 Cookie 相同）。签名、摘要之前把参数这样规整一遍很常见
 * （sign = MD5(排好序的参数 + 密钥)），所以通用地认：消息里的每一段 JSON，与别处见到的 JSON（请求体、记录到的调用的参数）
 * 按这几种改写比，改写后一个字符不差的，整段标成「那个 JSON（按键排序、去掉空值……）」。
 */
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const JSON_STEPS = ['按键排序', '去掉空值', '值都写成字符串'] as const;
function rewriteJson(x: Json, sort: boolean, drop: boolean, str: boolean): Json {
  if (Array.isArray(x)) return x.map((y) => rewriteJson(y, sort, drop, str));
  if (x && typeof x === 'object') {
    const keys = Object.keys(x);
    if (sort) keys.sort();
    const o: { [k: string]: Json } = {};
    for (const k of keys) {
      const v = x[k];
      if (drop && (v === null || v === '' || (Array.isArray(v) && v.length === 0))) continue;
      o[k] = rewriteJson(v, sort, drop, str);
    }
    return o;
  }
  if (str && (typeof x === 'number' || typeof x === 'boolean')) return String(x);
  return x;
}
/** text 里的每一段 JSON（对象、数组；开头的 { [ 到配对的 } ]，字符串里的括号不算）：位置和解析出来的值 */
function jsonSegments(text: string, max = 24): { text: string; value: Json }[] {
  const out: { text: string; value: Json }[] = [];
  for (let i = 0; i < text.length && out.length < max; i++) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') continue;
    let depth = 0, inStr = false, end = -1;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) { end = j + 1; break; } }
    }
    if (end < 0) continue;
    const seg = text.slice(i, end);
    try {
      const v = JSON.parse(seg) as Json;
      if (v && typeof v === 'object' && (Array.isArray(v) ? v.length : Object.keys(v).length)) { out.push({ text: seg, value: v }); i = end - 1; }
    } catch { /* 不是 JSON */ }
  }
  return out;
}
/** 一段 JSON 文字里所有的对象、数组（连同嵌在里面的，最多 3 层），带着它在里面的路径 */
function jsonValuesOf(text: string): { path: string; value: Json }[] {
  const t = text.trim();
  if (t.length < 2 || t.length > 200_000 || (t[0] !== '{' && t[0] !== '[')) return [];
  let v: Json;
  try { v = JSON.parse(t) as Json; } catch { return []; }
  const out: { path: string; value: Json }[] = [];
  const walk = (x: Json, path: string, depth: number): void => {
    if (!x || typeof x !== 'object' || out.length >= 40) return;
    out.push({ path, value: x });
    if (depth >= 3) return;
    if (Array.isArray(x)) x.slice(0, 8).forEach((y, i) => walk(y, path + '[' + i + ']', depth + 1));
    else for (const k of Object.keys(x)) walk(x[k], path ? path + '.' + k : k, depth + 1);
  };
  walk(v, '', 0);
  return out;
}
/**
 * 消息 text 里的 JSON 是由 sources（别处见到的 JSON 文字）里的哪一个改写出来的。给 explainText 当值用：
 * label 写明出处和改写的步骤（原样相同的不写步骤），text 是消息里那一段
 */
export function jsonForms(text: string, sources: { label: string; text: string }[]): { label: string; text: string }[] {
  const segs = jsonSegments(text);
  if (!segs.length) return [];
  const vals = sources.flatMap((s) => jsonValuesOf(s.text).map((x) => ({ label: s.label + (x.path ? ' 里的 ' + x.path : ''), value: x.value })));
  const out: { label: string; text: string }[] = [];
  for (const seg of segs) {
    let hit: { label: string; text: string } | null = null;
    for (const src of vals) {
      for (let m = 0; m < 8 && !hit; m++) {
        const sort = !!(m & 1), drop = !!(m & 2), str = !!(m & 4);
        if (JSON.stringify(rewriteJson(src.value, sort, drop, str)) !== seg.text) continue;
        const steps = JSON_STEPS.filter((_, k) => (m >> k) & 1);
        hit = { label: src.label + (steps.length ? '（' + steps.join('、') + '）' : ''), text: seg.text };
      }
      if (hit) break;
    }
    if (hit) out.push(hit);
  }
  return out;
}

// ── 4. 页面自己写的算法：从写这个字段的函数往里追 ──
// 认不出加密函数（名字压缩了、算法是页面自己写的）时，换一个起点：写这个字段的函数一定执行过。记录它，再把它调用的函数在运行时
// 求出来（call-recorder.ts 的 resolveCallees：只读），接着记录它们的返回值；哪一个返回了请求里的值，就接着往它里面追。
// 最里面那个返回这个值的函数就是算出它的函数，调用它的那一行就是加密位置——都是运行时看到的，不靠名字。

export interface TraceFn {
  /** 函数在原文里的范围、函数体开始的位置（按它问 V8 这个函数里可以停的位置） */
  start: number;
  end: number;
  bodyStart: number;
  name: string;
  /** 它里面调用的函数（表达式原文）：离写入位置 / 返回值最近的在前。只收只读就能求出来的写法 */
  callees: string[];
  /** 调用太多没收进来的 */
  more: number;
}

const MAX_CALLEES = 24;
/** 这些名字的方法几乎总是浏览器自带的（数组、字符串、Promise、Math、DOM），不去求 */
const NATIVE_ONLY = new Set(['push', 'pop', 'shift', 'unshift', 'forEach', 'map', 'filter', 'reduce', 'some', 'every', 'find', 'findIndex', 'indexOf', 'lastIndexOf', 'includes',
  'hasOwnProperty', 'then', 'catch', 'finally', 'test', 'exec', 'charCodeAt', 'charAt', 'codePointAt', 'fromCharCode', 'keys', 'values', 'entries', 'assign', 'defineProperty', 'isArray',
  'floor', 'ceil', 'round', 'random', 'now', 'getTime', 'setTimeout', 'clearTimeout', 'setInterval', 'addEventListener', 'removeEventListener', 'log', 'warn', 'error', 'querySelector',
  'querySelectorAll', 'getElementById', 'getItem', 'setItem', 'startsWith', 'endsWith', 'padStart', 'padEnd', 'trim', 'sort', 'reverse', 'fill', 'isNaN', 'min', 'max', 'abs', 'pow',
  'setRequestHeader', 'open', 'send', 'resolve', 'reject', 'all', 'getAttribute', 'setAttribute', 'createElement', 'appendChild']);

/**
 * 只读就能求出来的写法：名字、this、a.b、a["b"]、a[b]、(0, a.b)、不带参数的调用 r()（webpack 的取值函数）。
 * 别的写法（带参数的调用、运算）求的时候会执行页面里的代码，不要。返回 null：不是这几种写法
 */
function readableCallee(n: t.Node, calls = 0): string | null {
  if (t.isIdentifier(n)) return n.name;
  if (t.isThisExpression(n)) return 'this';
  if (t.isParenthesizedExpression(n)) return readableCallee(n.expression, calls);
  if (t.isSequenceExpression(n)) return n.expressions.slice(0, -1).every((x) => t.isNumericLiteral(x)) ? readableCallee(n.expressions[n.expressions.length - 1], calls) : null;
  if (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) {
    const o = readableCallee(n.object, calls);
    if (o === null) return null;
    const pr = n.property;
    if (!n.computed) return t.isIdentifier(pr) ? o + '.' + pr.name : null;
    if (t.isStringLiteral(pr)) return o + '[' + JSON.stringify(pr.value) + ']';
    if (t.isNumericLiteral(pr)) return o + '[' + pr.value + ']';
    return t.isIdentifier(pr) ? o + '[' + pr.name + ']' : null;
  }
  if (t.isCallExpression(n) && n.arguments.length === 0 && calls === 0) { const c = readableCallee(n.callee, 1); return c === null || c === 'this' ? null : c + '()'; }
  return null;
}
/** 立即执行的函数：(function(){…})()、(function(){…}).call(this)、!function(){…}() */
function isImmediate(p: NodePath<t.Function>): boolean {
  if ((p.node as any).generator || (p.node as any).async || !(p.isFunctionExpression() || p.isArrowFunctionExpression())) return false;
  let par: NodePath | null = p.parentPath;
  let child: t.Node = p.node;
  while (par && par.isParenthesizedExpression()) { child = par.node; par = par.parentPath; }
  if (!par) return false;
  if (par.isCallExpression() && par.node.callee === child) return true;
  if (par.isMemberExpression() && par.node.object === child && !par.node.computed && t.isIdentifier(par.node.property) && /^(call|apply)$/.test(par.node.property.name)) {
    const g = par.parentPath;
    return !!g && g.isCallExpression() && g.node.callee === par.node;
  }
  return false;
}
/** fp 里调用的函数。focus：写入位置的范围（没有就看返回值）——在它里面的调用、它用到的变量是怎么算的，排在前面 */
function calleesOf(fp: NodePath<t.Function>, focus: { start: number; end: number } | null): { list: string[]; more: number } {
  const f = fp.node;
  const cands: { text: string; pos: number }[] = [];
  const defs: { name: string; start: number; end: number }[] = [];
  const idents: { name: string; pos: number }[] = [];
  const returns: { start: number; end: number }[] = [];
  const within = (pos: number, r: { start: number; end: number }): boolean => pos >= r.start && pos < r.end;
  fp.traverse({
    Function(np: NodePath<t.Function>) { if (!isImmediate(np)) np.skip(); },
    Identifier(ip: NodePath<t.Identifier>) { if (ip.node.start != null && ip.isReferencedIdentifier()) idents.push({ name: ip.node.name, pos: ip.node.start }); },
    VariableDeclarator(vp: NodePath<t.VariableDeclarator>) {
      const n = vp.node;
      if (t.isIdentifier(n.id) && n.init && n.init.start != null && n.init.end != null) defs.push({ name: n.id.name, start: n.init.start, end: n.init.end });
    },
    AssignmentExpression(ap: NodePath<t.AssignmentExpression>) {
      const n = ap.node;
      if (t.isIdentifier(n.left) && n.right.start != null && n.right.end != null) defs.push({ name: n.left.name, start: n.right.start, end: n.right.end });
    },
    ReturnStatement(rp: NodePath<t.ReturnStatement>) {
      const a = rp.node.argument;
      if (a && a.start != null && a.end != null) returns.push({ start: a.start, end: a.end });
    },
    CallExpression(cp: NodePath<t.CallExpression>) {
      let c: t.Node = cp.node.callee;
      while (t.isParenthesizedExpression(c)) c = c.expression;
      if (t.isFunction(c) || cp.node.start == null) return;
      // f.call(x, …) / f.apply(x, …)：被调用的是 f
      if (t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property) && /^(call|apply)$/.test(c.property.name)) c = c.object;
      if (t.isFunction(c)) return;
      if (t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property) && NATIVE_ONLY.has(c.property.name)) return;
      const text = readableCallee(c);
      if (text === null || text === 'this') return;
      // 在立即执行的函数里：它自己声明的名字（参数、变量）、它的 this，在外面这一帧里求不到
      const home = cp.getFunctionParent();
      if (home && home.node !== f) {
        const root = /^[A-Za-z_$][\w$]*/.exec(text)?.[0] ?? '';
        if (root === 'this' && !home.isArrowFunctionExpression()) return;
        if ((cp as unknown) instanceof LightPath) {
          if (root !== 'this' && boundInside(cp as unknown as LightPath, root, f)) return;
          cands.push({ text, pos: cp.node.start });
          return;
        }
        const b = root === 'this' ? undefined : cp.scope.getBinding(root);
        const owner = b ? (b.scope.getFunctionParent()?.block ?? b.scope.block) : null;
        if (owner && owner !== f && owner.start != null && f.start != null && f.end != null && owner.start > f.start && owner.start < f.end) return;
      }
      cands.push({ text, pos: cp.node.start });
    },
  } as any);
  // 要看的范围：写入位置（或各个 return 的值），加上它们用到的变量是怎么算出来的（按名字往回找三层）
  const zones: { start: number; end: number }[] = focus ? [focus] : [...returns];
  const first = zones.length;
  const names = new Set<string>();
  const taken = new Set<number>();
  let from = 0;
  for (let round = 0; round < 3; round++) {
    for (const z of zones.slice(from)) for (const id of idents) if (within(id.pos, z)) names.add(id.name);
    from = zones.length;
    defs.forEach((d, i) => { if (!taken.has(i) && names.has(d.name)) { taken.add(i); zones.push({ start: d.start, end: d.end }); } });
    if (from === zones.length) break;
  }
  const rank = (pos: number): number => (zones.slice(0, first).some((z) => within(pos, z)) ? 0 : zones.slice(first).some((z) => within(pos, z)) ? 1 : 2);
  const near = (pos: number): number => (focus ? (pos <= focus.start ? focus.start - pos : 1e9 + pos - focus.start) : -pos);
  cands.sort((a, b) => rank(a.pos) - rank(b.pos) || near(a.pos) - near(b.pos));
  const list: string[] = [];
  const seen = new Set<string>();
  for (const c of cands) { if (!seen.has(c.text)) { seen.add(c.text); list.push(c.text); } }
  return { list: list.slice(0, MAX_CALLEES), more: Math.max(0, list.length - MAX_CALLEES) };
}

/**
 * at 里每个位置对应的函数和它调用的函数：
 *   write：这个位置（到 end）是一处写入，要的是它所在的最里面一层函数；
 *   body：这个位置在函数体里（认出的加密函数的 bodyStart），要的是它所在的最里面一层函数；
 *   loc：这个位置是 V8 给的函数位置（[[FunctionLocation]]：参数表开始的地方），要的是参数表从这里开始的函数。
 * 不在函数里的给 null
 */
/**
 * 一份脚本里的函数，按原文的先后。一次请求的核对里同一个脚本要找几十次（2026-12-17 网易云：记录以后点一个字段找 72 次，每次把整个脚本走一遍，
 * 一共 14.6 秒），语法树留着就只收一次。语法树是解析出来没改过的
 */
const fnsBy = new WeakMap<File, t.Function[]>();
function functionsOf(ast: File): t.Function[] {
  let fns = fnsBy.get(ast);
  if (!fns) {
    const list: t.Function[] = [];
    walk(ast, (f: t.Node) => { if (t.isFunction(f) && f.start != null && f.end != null && f.body.start != null) list.push(f); });
    fnsBy.set(ast, fns = list);
  }
  return fns;
}
export function traceFns(ast: File, at: { offset: number; end?: number; mode: 'write' | 'body' | 'loc' }[]): (TraceFn | null)[] {
  const fns = functionsOf(ast);
  const picks = at.map((a): t.Function | null => {
    let cur: t.Function | null = null;
    for (const f of fns) {
      const ok = a.mode === 'loc' ? a.offset >= f.start! && a.offset <= f.body.start! : a.offset >= f.start! && a.offset < f.end!;
      if (ok && (!cur || cur.end! - cur.start! > f.end! - f.start!)) cur = f;
    }
    return cur;
  });
  const wanted = new Set<t.Node>(picks.filter((f): f is t.Function => !!f));
  let paths = (wanted.size ? lightPathsTo(ast, wanted) : new Map()) as Map<t.Node, NodePath<t.Function>>;
  const of = (i: number): TraceFn | null => {
    const f = picks[i], p = f && paths.get(f);
    if (!f || !p) return null;
    const a = at[i];
    const c = calleesOf(p, a.mode === 'write' ? { start: a.offset, end: Math.max(a.end ?? 0, a.offset + 1) } : null);
    return { start: f.start!, end: f.end!, bodyStart: f.body.start!, name: fnName(p), callees: c.list, more: c.more };
  };
  try { return picks.map((_, i) => of(i)); } catch (e) {
    // 里面有立即执行的函数，要看名字是哪一层声明的：换成带作用域的路径
    if (!(e instanceof NeedScope)) throw e;
    paths = new Map();
    traverseWhere(ast, (n) => wanted.has(n), { Function(p: NodePath<t.Function>) { if (wanted.has(p.node)) paths.set(p.node, p); } });
    return picks.map((_, i) => of(i));
  }
}

/**
 * 名字是运行时算出来的请求头写入：x.headers[名字] = 值、headers[名字] = 值、xhr.setRequestHeader(名字, 值)、headers.set / append(名字, 值)，
 * 名字不是字面量的。按名字找不到写入位置的请求头（名字本身就是算出来的）从这些地方开始追。最多 24 处
 */
export function computedHeaderWrites(ast: File): ComputedHeaderWrite[] {
  const out: ComputedHeaderWrite[] = [];
  const headersLike = (n: t.Node): boolean => (t.isIdentifier(n) ? /headers?$/i.test(n.name) : t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property) ? /headers?$/i.test(n.property.name)
    : t.isMemberExpression(n) && t.isStringLiteral(n.property) ? /headers?$/i.test(n.property.value) : false);
  const literal = (n: t.Node): boolean => t.isStringLiteral(n) || t.isNumericLiteral(n) || (t.isTemplateLiteral(n) && n.expressions.length === 0);
  const span = (n: t.Node): { start: number; end: number } | undefined => (n.start != null && n.end != null ? { start: n.start, end: n.end } : undefined);
  t.traverseFast(ast, (n) => {
    if (out.length >= 24 || n.start == null || n.end == null) return;
    if (t.isAssignmentExpression(n) && t.isMemberExpression(n.left) && n.left.computed && !literal(n.left.property) && headersLike(n.left.object)) {
      const name = span(n.left.property), value = span(n.right);
      out.push({ start: n.start, end: n.end, ...(name ? { name } : {}), ...(value ? { value } : {}) });
    } else if (t.isCallExpression(n) && t.isMemberExpression(n.callee) && !n.callee.computed && t.isIdentifier(n.callee.property) && n.arguments.length >= 2 && !literal(n.arguments[0])) {
      const m = n.callee.property.name;
      if (m === 'setRequestHeader' || ((m === 'set' || m === 'append') && headersLike(n.callee.object))) {
        const name = span(n.arguments[0]), value = span(n.arguments[1]);
        out.push({ start: n.start, end: n.end, ...(name ? { name } : {}), ...(value ? { value } : {}) });
      }
    }
  });
  return out;
}
/**
 * 2026-12-06 同花顺：写进请求的值是一个变量（this.setRequestHeader(Pn, c) 的 c）时，这个变量在哪几处得到值：声明时的初值、各处赋值
 * （chameleon 里是 c = W() 和 c = qn.update()，都在换上去的 open 里，c 声明在外面一层）。按作用域找同一个绑定，不按名字猜。
 * callee：右边是一次调用时被调用的函数（只读就能求出来的写法，面板在闭包里求它的定义位置）。offset 不是一个变量的引用：null
 */
export interface ValueAssign { start: number; end: number; text: string; callee?: string }
export function valueAssigns(ast: File, code: string, offset: number): ValueAssign[] | null {
  let hit: NodePath<t.Identifier> | null = null;
  traverse(ast, {
    Identifier(p: NodePath<t.Identifier>) {
      if (p.node.start === offset && p.isReferencedIdentifier()) { hit = p; p.stop(); }
    },
  } as any);
  const id = hit as NodePath<t.Identifier> | null;
  if (!id) return null;
  const b = id.scope.getBinding(id.node.name);
  if (!b) return null;
  const out: ValueAssign[] = [];
  const add = (n: t.Node, rhs: t.Node | null | undefined): void => {
    if (n.start == null || n.end == null || out.length >= 8) return;
    let r = rhs ?? null;
    while (r && t.isParenthesizedExpression(r)) r = r.expression;
    const callee = r && t.isCallExpression(r) ? readableCallee(r.callee) : null;
    out.push({ start: n.start, end: n.end, text: code.slice(n.start, Math.min(n.end, n.start + 120)).replace(/\s+/g, ' '), ...(callee && callee !== 'this' ? { callee } : {}) });
  };
  if (t.isVariableDeclarator(b.path.node) && b.path.node.init) add(b.path.node, b.path.node.init);
  for (const v of b.constantViolations) {
    const n = v.node;
    if (t.isAssignmentExpression(n)) add(n, n.operator === '=' ? n.right : null);
    else add(n, null);
  }
  return out;
}

/**
 * 2026-12-06 同花顺：写进请求的值来自一个函数（c = W()）时，这个函数返回的是什么，一层层往里跟（W 返回 r，r = qn.update()；
 * qn.update 返回 R()；R 返回 Qn.encode(t)，t = E.toBuffer() …），不用暂停就能看到值是从哪个函数一路返回出来的。
 *   returns：每个 return 返回的东西（逗号表达式取最后一个，a ? b : c、a || b 两边都算）。是一次调用的给出被调用的函数（callee，面板在闭包里求它的定义位置）；
 *     是这个函数自己的变量的，跟到它在这个函数里得到值的那几处（via 是那一处的原文，是一次调用的给出 callee）；
 *     args：返回的那次调用里，实参是这个函数自己的变量、由一次调用得到值的（Qn.encode(t) 的 t = E.toBuffer()）。
 *   passes：这个函数里把要返回的那个变量当实参交出去的调用（W 里的 Wn.setCookie(On, r, …)、$n.set(Pn, r)）：args 是各个实参的范围，
 *     valueArg 是那个变量是第几个。面板在闭包里求其它实参：读出来是请求里的哪个字段名，那就是写这个字段的调用。
 * offset：V8 给的函数位置（[[FunctionLocation]]，同 traceFns 的 loc）。不在函数里：null
 */
export interface ValueReturn { start: number; end: number; text: string; callee?: string; via?: string; args?: string[] }
export interface ValuePass { start: number; end: number; text: string; callee: string; valueArg: number; args: { start: number; end: number }[] }
export interface ValueFlow { returns: ValueReturn[]; passes: ValuePass[] }
export function valueFlow(ast: File, code: string, offset: number): ValueFlow | null {
  let pick: NodePath<t.Function> | null = null;
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const f = p.node;
      if (f.start == null || f.end == null || f.body.start == null || offset < f.start || offset > f.body.start) return;
      const cur = pick as NodePath<t.Function> | null;
      if (!cur || cur.node.end! - cur.node.start! > f.end - f.start) pick = p;
    },
  } as any);
  const fn = pick as NodePath<t.Function> | null;
  if (!fn) return null;
  const text = (n: t.Node, max = 120): string => code.slice(n.start!, Math.min(n.end!, n.start! + max)).replace(/\s+/g, ' ');
  const unwrap = (n: t.Node | null | undefined): t.Node | null => { let r = n ?? null; while (r && t.isParenthesizedExpression(r)) r = r.expression; return r; };
  // 这个函数自己的变量（参数不算：值是调用的人给的）
  const own = (p: NodePath, name: string): Binding | null => {
    const b = p.scope.getBinding(name);
    if (!b || b.kind === 'param') return null;
    return (b.scope.getFunctionParent() ?? b.scope).block === fn.node ? b : null;
  };
  const inFn = (p: NodePath): boolean => p.getFunctionParent()?.node === fn.node;
  // 一个变量在这个函数里得到值的那几处：声明时的初值、各处 =
  const assignsOf = (b: Binding): { node: t.Node; rhs: t.Node | null }[] => {
    const out: { node: t.Node; rhs: t.Node | null }[] = [];
    if (t.isVariableDeclarator(b.path.node) && b.path.node.init) out.push({ node: b.path.node, rhs: unwrap(b.path.node.init) });
    for (const v of b.constantViolations) {
      if (!inFn(v)) continue;
      const n = v.node;
      out.push({ node: n, rhs: t.isAssignmentExpression(n) && n.operator === '=' ? unwrap(n.right) : null });
    }
    return out.filter((x) => x.node.start != null && x.node.end != null).slice(0, 4);
  };
  const leaves: NodePath[] = [];
  const leafOf = (p: NodePath | null | undefined, depth = 0): void => {
    if (!p?.node || depth > 6 || leaves.length >= 6) return;
    const n = p.node;
    if (t.isParenthesizedExpression(n)) return leafOf(p.get('expression') as unknown as NodePath, depth + 1);
    if (t.isAwaitExpression(n)) return leafOf(p.get('argument') as unknown as NodePath, depth + 1);
    if (t.isSequenceExpression(n)) { const es = p.get('expressions') as unknown as NodePath[]; return leafOf(es[es.length - 1], depth + 1); }
    if (t.isConditionalExpression(n)) { leafOf(p.get('consequent') as unknown as NodePath, depth + 1); leafOf(p.get('alternate') as unknown as NodePath, depth + 1); return; }
    if (t.isLogicalExpression(n)) { leafOf(p.get('left') as unknown as NodePath, depth + 1); leafOf(p.get('right') as unknown as NodePath, depth + 1); return; }
    if (n.start != null && n.end != null) leaves.push(p);
  };
  if (!t.isBlockStatement(fn.node.body)) leafOf(fn.get('body') as unknown as NodePath);
  fn.traverse({
    Function(p: NodePath) { p.skip(); },
    ReturnStatement(p: NodePath<t.ReturnStatement>) { if (p.node.argument) leafOf(p.get('argument') as unknown as NodePath); },
  } as any);
  const returns: ValueReturn[] = [];
  const passes: ValuePass[] = [];
  const followed: Binding[] = [];
  for (const p of leaves) {
    const n = p.node;
    if (t.isCallExpression(n)) {
      const callee = readableCallee(n.callee);
      const args: string[] = [];
      (p.get('arguments') as unknown as NodePath[]).forEach((a) => {
        if (args.length >= 3 || !t.isIdentifier(a.node)) return;
        const b = own(a, a.node.name);
        const src = b ? assignsOf(b).find((x) => x.rhs && t.isCallExpression(x.rhs)) : undefined;
        if (src) args.push(text(src.node));
      });
      returns.push({ start: n.start!, end: n.end!, text: text(n), ...(callee && callee !== 'this' ? { callee } : {}), ...(args.length ? { args } : {}) });
    } else if (t.isIdentifier(n)) {
      const b = own(p, n.name);
      const srcs = b ? assignsOf(b) : [];
      if (b && !followed.includes(b)) followed.push(b);
      const calls = srcs.filter((x) => x.rhs && t.isCallExpression(x.rhs));
      if (!calls.length) returns.push({ start: n.start!, end: n.end!, text: n.name });
      for (const x of calls) {
        const callee = readableCallee((x.rhs as t.CallExpression).callee);
        returns.push({ start: n.start!, end: n.end!, text: n.name, via: text(x.node), ...(callee && callee !== 'this' ? { callee } : {}) });
      }
    } else if (!t.isLiteral(n)) {
      returns.push({ start: n.start!, end: n.end!, text: text(n) });
    }
    if (returns.length >= 8) break;
  }
  // 把要返回的那个变量当实参交出去的调用
  for (const b of followed) {
    for (const ref of b.referencePaths) {
      const call = ref.parentPath;
      if (passes.length >= 8 || !call?.isCallExpression() || ref.listKey !== 'arguments' || !inFn(call)) continue;
      const c = call.node as t.CallExpression;
      const callee = readableCallee(c.callee);
      if (!callee || c.start == null || c.end == null || passes.some((x) => x.start === c.start)) continue;
      const args = c.arguments.filter((a) => a.start != null && a.end != null).map((a) => ({ start: a.start!, end: a.end! }));
      if (args.length !== c.arguments.length) continue;
      passes.push({ start: c.start, end: c.end, text: text(c), callee, valueArg: Number(ref.key), args });
    }
  }
  return { returns, passes };
}

/**
 * 2026-12-06 同花顺：在一个函数的闭包里求表达式之前，先看用到的名字是不是这个函数自己的（参数、var、let / const、里面的函数声明）。
 * 压缩过的代码里一个字母的名字到处重用：W 自己的 t 在闭包里求，求到的是外面那一层的字符串表 t，读出来的值是错的。自己的变量不求。
 * mode：loc——offset 是 V8 给的函数位置（参数表开始处，同 traceFns）；in——offset 在函数里，要最里面那一层。不在函数里：null
 */
export function ownNames(ast: File, offset: number, mode: 'loc' | 'in'): string[] | null {
  let pick: NodePath<t.Function> | null = null;
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const f = p.node;
      if (f.start == null || f.end == null || f.body.start == null) return;
      if (mode === 'loc' ? offset < f.start || offset > f.body.start : offset < f.start || offset >= f.end) return;
      const cur = pick as NodePath<t.Function> | null;
      if (!cur || cur.node.end! - cur.node.start! > f.end - f.start) pick = p;
    },
  } as any);
  const fn = pick as NodePath<t.Function> | null;
  if (!fn) return null;
  const names = new Set<string>(Object.keys(fn.scope.bindings));
  fn.traverse({
    Scopable(p: NodePath) {
      if (p.isFunction()) { p.skip(); return; }
      for (const k of Object.keys(p.scope.bindings)) names.add(k);
    },
  } as any);
  return [...names].slice(0, 5000);
}

/**
 * 一处名字是运行时算出来的请求头写入：整个写入（调用、赋值）的范围；name、value：写名字、值的那两个表达式的范围
 * （2026-12-06 同花顺：页面换上去的 XMLHttpRequest.open 里 this.setRequestHeader(Pn, c)，面板在这个函数的闭包里只读地求 Pn、c）
 */
export interface ComputedHeaderWrite { start: number; end: number; name?: { start: number; end: number }; value?: { start: number; end: number } }
