/**
 * 2026-12-09 用户（知网登录：左栏 var signature = md5(signatureold) 上选中 md5 悬停，提示框里函数代码下面圈了一个空位写「复现代码」）：
 * 「像这种对加密参数加密的函数这里能不能加个复现代码？如果需要补环境的话用iv8，你默认我本地有crypto-js、npm install jsencrypt这些库」。
 *
 * 复现代码用断点时这次调用的输入、页面只读调用一次算出的结果来写，写法照用户自己的复现.js（crypto-js、sm-crypto、jsencrypt 用 require，
 * 输入写在代码里，不读文件、不读命令行）：
 *   - 拿这次的输入在本地按标准算法重算出了页面的结果（crypto-calls.ts 的 matchCalls：MD5、SHA-1/224/256/384/512、SM3 和它们的 HMAC）：
 *     standardReproCode 用 crypto-js 写（SM3 用 sm-crypto），函数名、参数照页面这次的调用；
 *   - 不是标准算法：面板切出函数和它依赖的代码（function-export.ts）；页面加载的 crypto-js、jsencrypt、sm-crypto 换成 require（libraryOf），
 *     还缺浏览器环境（window、document、navigator……）的写成 iv8 的 Python 脚本（iv8Script，写法见 Skill 的 iv8 Provider）
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { parseCode } from './parser.js';
import { closeBrackets } from './pos-map.js';
import { traverse } from './transforms/_common.js';
import type { CallMatch, RecordedCall } from './crypto-calls.js';
import { bundledLibs, cryptoJsHeads, shaped, type LibShape } from './bundled-libs.js';
import type { ExportExternal, ExportPlan, ExportValues, ExportCase } from './function-export.js';
import { bytesOfResult, callWith, missingExternals, valueCode } from './function-export.js';

export interface ReproArg {
  /** 原文里这个参数的写法 */
  text: string;
  /** 断点时的值 */
  value: unknown;
}

export interface ReproCall {
  /** 被调函数的写法（右栏里还原后的名字优先） */
  callee: string;
  args: ReproArg[];
  /** 页面算出的结果 */
  expected: string;
  /** 结果不是页面这次算出的：怎么来的，写在代码最后（「切出页面的代码在沙箱里算出的」） */
  from?: string;
  /** 这个结果是页面 await 得到的（函数返回 Promise） */
  awaited?: boolean;
  /** 函数在哪里（脚本地址 第 N 行） */
  fnAt: string;
  /** 这次调用在哪里 */
  callAt: string;
}

const RESERVED = new Set(['CryptoJS', 'sm2', 'sm3', 'sm4', 'crypto', 'zlib', 'require', 'module', 'console', 'Buffer']);

/** 生成的代码里函数的名字：被调函数是名字或成员（a.b.md5）时取最后一段；都不是时 other */
export function reproName(callee: string, other = 'encrypt'): string {
  const last = callee.trim().split('.').pop() ?? '';
  return t.isValidIdentifier(last) && !RESERVED.has(last) ? last : other;
}

/**
 * 右栏里从 at 开始的这次调用，每个参数在右栏里的写法（原文 W["QCqSI"](yK(0x2eb, "nti]"), M)，右栏 "xialuo" + M）。
 * callee：右栏里显示的被调函数；对不上（不是这样写的、参数个数不同）返回 null，照原文写
 */
export function shownArgs(right: string, at: number, callee: string, count: number): string[] | null {
  if (!callee || !right.startsWith(callee + '(', at)) return null;
  return argsOfCall(right.slice(at, closeBrackets(right, at, at + callee.length + 1)), count);
}

/** 右栏里的一次调用（text 正好是它），每个参数的写法；不是一次调用、个数不同的 null */
export function argsOfCall(text: string, count: number): string[] | null {
  try {
    const st = (parseCode(text) as t.File).program.body, e = st.length === 1 && t.isExpressionStatement(st[0]) ? st[0].expression : null;
    return t.isCallExpression(e) && e.arguments.length === count && e.end === text.length ? e.arguments.map((a) => text.slice(a.start!, a.end!)) : null;
  } catch { return null; }
}
/** 参数在代码里的常量名：原文写的是一个名字就用它（重名、保留的名字换成 argN） */
export function argNames(args: ReproArg[], fnName: string): string[] {
  const used = new Set([fnName, ...RESERVED]);
  return args.map((a, i) => {
    const x = a.text.trim();
    const name = t.isValidIdentifier(x) && !used.has(x) ? x : 'arg' + (i + 1);
    used.add(name);
    return name;
  });
}

const literal = (v: unknown): string => JSON.stringify(v) ?? 'undefined';
/** 写进注释的只能有一行：页面里换行写的参数，第二行起会变成代码 */
export const oneLine = (s: string): string => s.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ');
export const cut = (text: string, n: number): string => { const s = oneLine(text); return s.length > n ? s.slice(0, n) + '…' : s; };

const CJS_HASH: Record<string, string> = { MD5: 'MD5', 'SHA-1': 'SHA1', 'SHA-224': 'SHA224', 'SHA-256': 'SHA256', 'SHA-384': 'SHA384', 'SHA-512': 'SHA512', 'RIPEMD-160': 'RIPEMD160', 'Keccak-512': 'SHA3', 'Keccak-256': 'SHA3' };
const OUTPUT_TEXT: Record<string, string> = {
  '十六进制（小写）': '小写十六进制', '十六进制（大写）': '大写十六进制', Base64: 'Base64', 'Base64（URL 写法）': 'URL 写法的 Base64',
};

/**
 * 标准算法（matchCalls 拿这次调用的参数重算出了页面的结果）写成 crypto-js / sm-crypto 的代码。
 * 改过常量的、输入是字节的、输出不是十六进制或 Base64 的不写（返回 null，面板改为切出页面的代码）
 */
export function standardReproCode(m: CallMatch, c: ReproCall): { code: string; algo: string } | null {
  if (m.how !== 'recomputed' || !m.kind || m.changes?.length || m.msg === undefined || m.slice) return null;
  if (m.msgAs === 'bytes' || (m.hmac && (m.key === undefined || m.keyAs === 'bytes'))) return null;
  const out = m.output ?? '';
  if (!(out in OUTPUT_TEXT)) return null;
  const sm3 = m.kind === 'SM3';
  const cjs = CJS_HASH[m.kind];
  if (!sm3 && !cjs) return null;
  // CryptoJS.SHA3 默认就是 Keccak-512；Keccak-256 要写明输出长度，CryptoJS.HmacSHA3 改不了长度
  const only = m.kind === 'Keccak-256' ? ', { outputLength: 256 }' : '';
  if (only && m.hmac) return null;
  const name = reproName(c.callee);
  // 函数的参数：消息、密钥按这次调用的位置；别的参数（不影响结果的开关）照样留着
  const params = c.args.map((_, i) => (i === m.msg ? (m.hmac ? 'msg' : 'text') : m.hmac && i === m.key ? 'key' : 'arg' + (i + 1)));
  const msgP = params[m.msg];
  const keyP = m.hmac ? params[m.key!] : '';
  const algo = (m.hmac ? 'HMAC-' : '') + m.kind;
  const padded = c.expected.trim().endsWith('=');
  const L: string[] = [];
  let body: string;
  if (sm3) {
    L.push("const { sm3 } = require('sm-crypto');");
    // sm-crypto 的 sm3：字符串按 UTF-8；密钥是字符串时当十六进制读，所以密钥一律给字节数组
    const bytes = (p: string, as: CallMatch['msgAs']): string => (as === 'latin1' ? 'Array.from(' + p + ', (ch) => ch.charCodeAt(0))' : 'Array.from(Buffer.from(' + p + ', \'' + (as === 'utf16le' ? 'utf16le' : 'utf8') + '\'))');
    const msgE = m.msgAs === 'latin1' || m.msgAs === 'utf16le' ? bytes(msgP, m.msgAs) : msgP;
    const hex = m.hmac ? 'sm3(' + msgE + ', { key: ' + bytes(keyP, m.keyAs) + ' })' : 'sm3(' + msgE + ')';
    body = out === '十六进制（大写）' ? hex + '.toUpperCase()'
      : out === '十六进制（小写）' ? hex
      : 'Buffer.from(' + hex + ", 'hex').toString('base64')" + (out === 'Base64（URL 写法）' ? b64url(padded) : '');
  } else {
    L.push("const CryptoJS = require('crypto-js');");
    const enc = (p: string, as: CallMatch['msgAs']): string => (as === 'latin1' ? 'CryptoJS.enc.Latin1.parse(' + p + ')' : as === 'utf16le' ? 'CryptoJS.enc.Utf16LE.parse(' + p + ')' : p);
    const call = m.hmac ? 'CryptoJS.Hmac' + cjs + '(' + enc(msgP, m.msgAs) + ', ' + enc(keyP, m.keyAs) + ')' : 'CryptoJS.' + cjs + '(' + enc(msgP, m.msgAs) + only + ')';
    body = out === '十六进制（大写）' ? call + '.toString().toUpperCase()'
      : out === '十六进制（小写）' ? call + '.toString()'
      : call + '.toString(CryptoJS.enc.Base64)' + (out === 'Base64（URL 写法）' ? b64url(padded) : '');
  }
  L.push('');
  L.push('');
  L.push('// ' + name + '：标准 ' + algo + '，结果是' + OUTPUT_TEXT[out] + (c.fnAt ? '（页面里的函数在 ' + c.fnAt + '）' : ''));
  L.push('function ' + name + '(' + params.join(', ') + ') {');
  L.push('    return ' + body + ';');
  L.push('}');
  L.push('');
  L.push('');
  const names = argNames(c.args, name);
  L.push('// 断点时这次调用的输入：' + cut(c.callee + '(' + c.args.map((a) => a.text).join(', ') + ')', 120) + (c.callAt ? '（' + c.callAt + '）' : ''));
  c.args.forEach((a, i) => L.push('const ' + names[i] + ' = ' + literal(a.value) + ';' + (names[i] !== a.text.trim() ? ' // 原文：' + cut(a.text.replace(/\s+/g, ' '), 80) : '')));
  L.push('');
  L.push('console.log(' + name + '(' + names.join(', ') + '));');
  L.push('// ' + (c.from ?? '页面' + (c.awaited ? ' await 得到的' : '算出的')) + '：' + literal(c.expected));
  return { code: L.join('\n') + '\n', algo };
}

// ── 页面直接调用的是库自己的函数（sm-crypto 的 sm2.doEncrypt）：照用户的复现.js 用 require 写，不切库的内部 ──
// 2026-12-09 用户（知网，选中 sm2.doEncrypt 点「复现代码」：切出的是 sm-crypto 的内部，「还缺页面里的 r」）：
// 「有些值没有复现出来比如这个r，能不能让插件自己弄出来」。r 是 sm-crypto 打包时的模块加载函数（r(0).BigInteger、r(1).sm3），
// 不是数据；页面调用的就是 sm-crypto 的 sm2.doEncrypt，用户自己的复现.js 写的是 const {sm2} = require('sm-crypto'); sm2.doEncrypt(plaintext, publicKey, 0)

/** 被调函数的方法名：a.b.doEncrypt、x["doEncrypt"] → doEncrypt；本身是名字的就是它 */
export function lastProp(callee: string): string {
  const s = callee.trim();
  const m = /(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(["'])([^"'\\]+)\2\s*\])\s*$/.exec(s);
  return m ? (m[1] ?? m[3]) : t.isValidIdentifier(s) ? s : '';
}

/** sm-crypto 的 sm2 对象上的方法（页面里读到的对象有其中 4 个以上，就是 sm-crypto 的 sm2） */
export const SM2_API = ['doEncrypt', 'doDecrypt', 'doSignature', 'doVerifySignature', 'generateKeyPairHex', 'getPublicKeyFromPrivateKey', 'getPoint', 'verifyPublicKey'];
const SM2_CALLS: Record<string, { what: string; random: boolean }> = {
  doEncrypt: { what: 'SM2 加密', random: true },
  doDecrypt: { what: 'SM2 解密', random: false },
  doSignature: { what: 'SM2 签名', random: true },
  doVerifySignature: { what: 'SM2 验签', random: false },
};

export interface LibraryCall {
  obj: 'sm2' | 'sm4';
  method: string;
  /** 说明：sm-crypto 的 SM2 加密，cipherMode 0（C1C2C3） */
  what: string;
  /** 每次结果都不同（带随机数）：没法和页面算出的逐字比 */
  random: boolean;
}

/**
 * 被调函数是不是库自己的函数。keys：页面里被调函数所在的对象自己和它原型上的属性名（evaluateCall 只读读的），读不到时 null（不认）。
 * sm-crypto 的 sm2：对象上有 doEncrypt、doDecrypt、doSignature、doVerifySignature 这些方法里的 4 个以上（不看对象叫什么，webpack 里的模块对象也认）；
 * sm4：被调的写成 sm4.encrypt / sm4.decrypt，对象上有 encrypt、decrypt
 */
export function libraryCallOf(callee: string, keys: string[] | null, args: unknown[]): LibraryCall | null {
  if (!keys) return null;
  const method = lastProp(callee);
  const has = new Set(keys);
  if (SM2_CALLS[method] && SM2_API.filter((k) => has.has(k)).length >= 4) {
    const c = SM2_CALLS[method];
    const mode = method === 'doEncrypt' || method === 'doDecrypt' ? (args[2] === 0 || args[2] === '0' ? 0 : 1) : null;
    return { obj: 'sm2', method, random: c.random, what: 'sm-crypto 的 ' + c.what + (mode !== null ? '，cipherMode ' + mode + '（' + (mode === 0 ? 'C1C2C3' : 'C1C3C2') + '）' : '') };
  }
  if (/(^|\.)sm4\s*\.\s*(encrypt|decrypt)$/.test(callee.trim()) && has.has('encrypt') && has.has('decrypt')) {
    return { obj: 'sm4', method, random: false, what: 'sm-crypto 的 SM4 ' + (method === 'encrypt' ? '加密' : '解密') };
  }
  return null;
}

/** 参数原文是一个字面量（数字、字符串、true / false / null）：代码里照值写，不另起常量 */
const LITERAL = /^(?:-?\d+(?:\.\d+)?|true|false|null|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;

/** 库自己的函数写成 require 的复现代码：断点时这次调用的输入写在代码里，页面算出的写在注释里 */
export function libraryCallCode(lc: LibraryCall, c: { callee: string; args: ReproArg[]; expected: string | null; fnAt: string; callAt: string }): string {
  const L: string[] = [];
  L.push('const { ' + lc.obj + " } = require('sm-crypto');");
  L.push('');
  L.push('');
  L.push('// ' + lc.obj + '.' + lc.method + '：' + lc.what + (c.fnAt ? '（页面里的函数在 ' + c.fnAt + '）' : ''));
  if (lc.random) L.push('// 每次带随机数，结果每次都不同，和页面算出的不会逐字相同');
  L.push('');
  L.push('');
  const lit = c.args.map((a) => LITERAL.test(a.text.trim()));
  const names = argNames(c.args.map((a, i) => (lit[i] ? { ...a, text: '' } : a)), lc.method);
  L.push('// 断点时这次调用的输入：' + cut(c.callee + '(' + c.args.map((a) => a.text).join(', ') + ')', 120) + (c.callAt ? '（' + c.callAt + '）' : ''));
  c.args.forEach((a, i) => { if (!lit[i]) L.push('const ' + names[i] + ' = ' + literal(a.value) + ';' + (names[i] !== a.text.trim() ? ' // 原文：' + cut(a.text.replace(/\s+/g, ' '), 80) : '')); });
  L.push('');
  L.push('console.log(' + lc.obj + '.' + lc.method + '(' + c.args.map((a, i) => (lit[i] ? literal(a.value) : names[i])).join(', ') + '));');
  if (c.expected !== null) L.push('// 页面' + (lc.random ? '这次' : '') + '算出的' + (lc.random ? '（每次都不同）' : '') + '：' + cut(c.expected, 2000));
  return L.join('\n') + '\n';
}

// ── 「记录加密调用」记到的同一次调用：页面里不让只读调用时，用它的返回值当页面算出的 ──

/** 记录到的一次调用里这里用到的几样（CallRecordRow） */
export interface RecordedRow {
  frames: RecordedFrame[];
  args: { name: string; frame: number; s?: string; local?: string }[];
  /** 数字、布尔：原样的写法 */
  lits?: { name: string; text: string }[];
  ret?: { s?: string; h?: string; big?: boolean };
  /** 返回的是 Promise，ret 是它的结果（页面 await 得到的） */
  awaited?: boolean;
  /** 返回值没记到的原因 */
  note?: string;
  /** 参数没有都记下的原因 */
  partial?: string;
}
export interface RecordedFrame { scriptId: string; lineNumber: number; columnNumber: number; fn?: { lineNumber: number; columnNumber: number } }
/**
 * 「记录加密调用」记到的、在这个函数里面算的那些（2026-12-24 用户：「插件不是说是标准的 MD5 吗，为什么复现代码说复现不了」）：
 * 输入不用和断点时这次一样，只用来认它是什么算法。args 按函数的参数排；own：记到的就是这个函数自己，ret 是它的返回值；
 * 不是的，ret 是它里面算摘要的函数返回的
 */
export function recordedInside(rows: RecordedRow[], fn: { scriptId: string; lineNumber: number; columnNumber: number }, params: string[], max = 6): { call: RecordedCall; at: number[]; own: boolean }[] {
  const out: { call: RecordedCall; at: number[]; own: boolean }[] = [], seen = new Set<string>();
  for (const row of rows) {
    const ret = row.ret?.s;
    if (typeof ret !== 'string' || out.length >= max) continue;
    row.frames.forEach((f, k) => {
      if (f.scriptId !== fn.scriptId || f.fn?.lineNumber !== fn.lineNumber || f.fn.columnNumber !== fn.columnNumber) return;
      const given = row.args.filter((a) => a.frame === k && !a.local && a.s !== undefined && params.includes(a.name)), key = k + JSON.stringify([given, ret]);
      if (!given.length || seen.has(key)) return;
      seen.add(key);
      out.push({ call: { id: out.length, args: given.map((a) => ({ name: a.name, frame: 0, s: a.s! })), ret: { s: ret } }, at: given.map((a) => params.indexOf(a.name)), own: k === 0 });
    });
  }
  return out;
}

/** 页面调用过它的一次：args 是输入（JSON 数组），ret 是记录到的返回值（文字，或者字节的十六进制） */
export interface PageCase { args: string; ret: { s?: string; h?: string } }
/**
 * 「记录加密调用」记到的、这个函数的几次调用，最近的在前（2026-12-25 用户，mashangpa 第 8 题的 OOOoOo(str + time + page, str)：「我重新记录加密调用还是显示这句话」）。
 * 输入里带时间戳的，断点时这次的输入页面还没有算过，记录里不可能有；切出的代码对不对，拿哪一次的输入核对都一样。
 * 参数要每个都记下了原样的文字、数字、布尔才用：对象、函数、没传的看不出是什么
 */
export function recordedCases(rows: RecordedRow[], fn: { scriptId: string; lineNumber: number; columnNumber: number }, params: string[] | null, awaited = false, max = 5): PageCase[] {
  const out = new Map<string, PageCase>();
  for (let i = rows.length - 1; params && i >= 0 && out.size < max; i--) {
    const { frames: [f0], ret, partial, args, lits, awaited: later } = rows[i];
    if (f0?.scriptId !== fn.scriptId || f0.fn?.lineNumber !== fn.lineNumber || f0.fn.columnNumber !== fn.columnNumber) continue;
    if (!ret || ret.big || (ret.s === undefined && ret.h === undefined) || partial || !!later !== awaited) continue;
    const given = params.map((name) => {
      const text = args.find((a) => a.frame === 0 && !a.local && a.name === name)?.s, lit = text === undefined ? lits?.find((l) => l.name === name)?.text : undefined;
      return text !== undefined ? JSON.stringify(text) : lit !== undefined && /^(?:true|false|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/.test(lit) ? lit : null;
    });
    if (given.includes(null)) continue;
    const key = '[' + given.join(',') + ']';
    if (!out.has(key)) out.set(key, { args: key, ret });
  }
  return [...out.values()];
}
/** 切出的代码算出的（JSON 文本；undefined 是 null）和记录到的返回值一样。数字、布尔也是按文字记的，字节按十六进制记 */
export function sameAsRecorded(out: string | null, ret: PageCase['ret']): boolean {
  if (out === null) return false;
  if (ret.h !== undefined) {
    let v: unknown = bytesOfResult(out);
    if (!v) { try { v = JSON.parse(out); } catch { return false; } }
    return (v instanceof Uint8Array || Array.isArray(v)) && Array.from(v as ArrayLike<unknown>, (x) => (typeof x === 'number' ? (x & 0xff).toString(16).padStart(2, '0') : '?')).join('') === ret.h.toLowerCase();
  }
  let v: unknown;
  try { v = JSON.parse(out); } catch { return false; }
  return /^(?:string|number|boolean)$/.test(typeof v) && String(v) === ret.s;
}

/** 断点时的这次调用 */
export interface PausedCall {
  args: unknown[];
  /** 每个参数在代码里的写法 */
  argTexts: string[];
  /** 函数声明的参数名；读不到、有解构的给 null */
  params: string[] | null;
  /** 记录到的那一次，调用它的那一帧是不是停在代码里的同一处调用上 */
  here: (caller: RecordedFrame) => boolean;
  /** 经混淆器的代理函数调用的（O.f(md5, t)）：中间隔着几层代理函数，写着这次调用的是再外面一帧 */
  hops?: number;
  /** 这次调用返回的是 Promise：只认记到它的结果的那几条。不是 Promise 的只认直接返回的 */
  awaited?: boolean;
}
/** 写死在代码里的参数：从同一处调用，每次都一样 */
export const CONSTANT = /^(?:undefined|void 0|!0|!1|true|false|null|-?(?:0[xX][\da-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;

/**
 * 2026-12-09 用户：「比如使用加密调用记录这里，就能自己得到」。记录到的同一次调用：同一个函数（第 0 帧的函数起点和悬停给的函数位置相同）、
 * 从代码里同一处调用、每个参数都和断点时这次相同。json 是它返回的字符串（写成 JSON）；没有能用的，no 写原因（没有记到这样输入的一次是空的）。
 * 2026-12-16：原来只比字符串参数，cb(s) 和 cb(s, 回调)、doEncrypt(s, key, 0) 和 (s, key, 1) 会当成同一次。记录里没有函数、对象、空字符串、没传的参数，
 * 也没有只从 arguments 里取的（ES5 的库：sm-crypto 的第 3 个参数）：从同一处调用，传几个、写死的是什么就都一样，其余的要和记下的对上
 */
export function recordedReturn(rows: RecordedRow[], fn: { scriptId: string; lineNumber: number; columnNumber: number }, call: PausedCall): { json: string } | { no: string } {
  const { args, argTexts, params } = call;
  const fixed = args.map((_, k) => CONSTANT.test(argTexts[k] ?? ''));
  if (!params || !args.some((v) => typeof v === 'string') || !args.every((v, k) => fixed[k] || (k < params.length && v !== '' && /^(?:string|number|boolean)$/.test(typeof v)))) {
    return { no: '这次的输入和「记录加密调用」记到的对不出是不是同一次，记录到的结果没有拿来核对' };
  }
  const got = new Set<string>();
  let lack = '';
  for (const c of rows) {
    const f0 = c.frames[0], from = c.frames[1 + (call.hops ?? 0)];
    if (f0?.scriptId !== fn.scriptId || f0.fn?.lineNumber !== fn.lineNumber || f0.fn.columnNumber !== fn.columnNumber || (from && !call.here(from))) continue;
    if (!args.every((v, k) => fixed[k] || (typeof v === 'string' ? c.args.some((a) => a.frame === 0 && !a.local && a.name === params[k] && a.s === v) : !!c.lits?.some((l) => l.name === params[k] && l.text === String(v))))) continue;
    // 记到了这一次，没有它返回的文字：再记一次也一样，说明原因
    if (typeof c.ret?.s !== 'string') lack = c.ret?.h !== undefined ? '返回的是字节' : c.note ?? lack;
    // async 函数返回时才记的，栈上没有调用它的那一帧
    else if (!from) { if (c.awaited) lack = '没有记下它是从哪里调用的'; }
    else if (!!c.awaited === !!call.awaited) got.add(c.ret.s);
  }
  if (got.size > 1) return { no: '「记录加密调用」记到的同样输入的几次，返回的不一样（带随机数，或者用到了会变的值），不能用来核对' };
  for (const s of got) {
    // 返回的数字也是按文字记的
    return String(Number(s)) === s ? { no: '「记录加密调用」记到的返回值 ' + s + ' 看不出是数字还是字符串，没有拿来核对' } : { json: JSON.stringify(s) };
  }
  return { no: lack ? '「记录加密调用」记到了同样输入的这次调用，但' + lack + '，不能用来核对' : '' };
}

/** Base64 换成 URL 写法；页面的值没有 = 时也去掉 */
function b64url(padded: boolean): string {
  return ".replace(/\\+/g, '-').replace(/\\//g, '_')" + (padded ? '' : ".replace(/=+$/, '')");
}

// ── 切出页面代码时：页面加载的库换成 require，浏览器环境用 iv8 补 ──

export type LibName = 'crypto-js' | 'jsencrypt' | 'sm-crypto';

/** sm-crypto 的 sm2、sm3、sm4 用到的方法 */
const SM_USES: Record<string, RegExp> = {
  sm2: /^(doEncrypt|doDecrypt|doSignature|doVerifySignature|generateKeyPairHex|getPublicKeyFromPrivateKey|compressPublicKeyHex|comparePublicKeyHex|getPoint|verifyPublicKey)$/,
  sm4: /^(encrypt|decrypt)$/,
};

/**
 * 缺的页面名字是不是用户本地有的库（2026-12-09 用户：「你默认我本地有crypto-js、npm install jsencrypt这些库」）：
 *   - 用法全是 crypto-js 的成员（CryptoJS.AES.encrypt、o.enc.Utf8.parse……，webpack 里的模块对象也一样认）→ crypto-js；
 *   - 名字是 JSEncrypt（new JSEncrypt()）→ jsencrypt；
 *   - 名字是 sm2 / sm3 / sm4，用法是 sm-crypto 的方法（sm2.doEncrypt……；sm3 只被直接调用）→ sm-crypto。
 * 认不出的返回 null（照旧列为缺的页面环境）
 */
export function libraryOf(x: ExportExternal): LibName | null {
  const rest = x.uses.map((u) => (u === x.name ? '' : u.startsWith(x.name + '.') ? u.slice(x.name.length + 1) : null));
  if (rest.some((r) => r === null)) return null;
  const heads = (rest as string[]).filter((r) => r !== '').map((r) => r.split('.')[0]);
  if (x.name === 'JSEncrypt') return heads.every((h) => h === 'prototype' || h === 'default') ? 'jsencrypt' : null;
  if (x.name === 'sm3' && heads.length === 0) return 'sm-crypto';
  if ((x.name === 'sm2' || x.name === 'sm4') && heads.length && heads.every((h) => SM_USES[x.name].test(h))) return 'sm-crypto';
  if (cryptoJsHeads(heads)) return 'crypto-js';
  return null;
}

/** 在 Node 里拿到这个库的写法 */
/** member：代码里的名字和 sm-crypto 导出的不同时（webpack 里的 r），是哪一个（sm2） */
export function requireCode(name: string, lib: LibName, shape?: LibShape, member = name): string {
  if (lib === 'sm-crypto') return 'const ' + name + " = require('sm-crypto')." + member + ';';
  return 'const ' + name + ' = ' + shaped("require('" + lib + "')", shape) + ';';
}

/**
 * 浏览器才有的全局（Node 里没有，要补环境）。atob、btoa、TextEncoder、URL、setTimeout、crypto.getRandomValues 这些 Node 18+ 自己有，不算
 */
const BROWSER_GLOBALS = new Set([
  'window', 'self', 'top', 'parent', 'frames', 'document', 'navigator', 'location', 'history', 'screen', 'localStorage', 'sessionStorage',
  'indexedDB', 'XMLHttpRequest', 'Image', 'Element', 'HTMLElement', 'HTMLCanvasElement', 'HTMLDocument', 'Node', 'Event', 'CustomEvent',
  'MutationObserver', 'DOMParser', 'FileReader', 'Blob', 'webkitURL', 'devicePixelRatio', 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight',
  'screenX', 'screenY', 'pageXOffset', 'pageYOffset', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'matchMedia', 'alert',
  'name', 'origin', 'chrome', 'external', 'opener', 'closed', 'frameElement', 'customElements', 'visualViewport', 'speechSynthesis',
  'RTCPeerConnection', 'WebGLRenderingContext', 'AudioContext', 'OfflineAudioContext', 'webkitRequestAnimationFrame', 'ActiveXObject',
]);

/** 导出的代码还缺的页面名字分三类：本地有的库、浏览器环境、别的（页面自己的对象、函数——补不上） */
export interface MissingKinds {
  /** 换成库的名字（缺的页面名字，或 webpack 里 var o = n(123) 加载的模块对象） */
  libs: { name: string; lib: LibName; shape?: LibShape; member?: string }[];
  /** 换成库之后不用再切进文件的依赖（var o = n(123)） */
  dropPieces: Set<string>;
  browser: ExportExternal[];
  other: ExportExternal[];
  /**
   * Node 自己就有的浏览器对象，写法不同：crypto（WebCrypto）、window.crypto、window.atob……。code 是 Node 里拿到它的那一句；
   * heads：name 是 window 这样的对象时用到的几项，null：name 就是它自己；subtle：用到了 crypto.subtle
   */
  node: { name: string; heads: string[] | null; code: string; subtle: boolean }[];
  /** other 里被当成模块加载函数用的（r(0)、n("abc")：打包工具把别的模块按编号加载进来），和它加载的几个编号 */
  loaders: Map<string, string[]>;
}

/** 切出的代码里 name(编号) 这样的调用：打包工具（webpack）的模块加载函数按编号加载同一个脚本里的模块 */
function loaderIds(pieces: { code: string }[], name: string): string[] {
  const re = new RegExp('(?<![\\w$.])' + name.replace(/\$/g, '\\$') + '\\(\\s*(\\d+|"[^"\\\\]*"|\'[^\'\\\\]*\')\\s*\\)', 'g');
  const ids = new Set<string>();
  for (const p of pieces) for (const m of p.code.matchAll(re)) ids.add(m[1]);
  return [...ids];
}

/** 一段切出的代码里，名字 name 的用法：成员路径的第一段（o.AES.encrypt → AES）；有别的用法（当值传走、调用它）记 '' */
function memberHeads(code: string, name: string, out: string[]): void {
  let ast: t.File;
  try { ast = parseCode(code) as t.File; } catch { out.push(''); return; }
  traverse(ast, {
    Identifier(p: NodePath<t.Identifier>) {
      if (p.node.name !== name || !(p as any).isReferencedIdentifier() || p.scope.getBinding(name)) return;
      const m = p.parentPath;
      if (m?.isMemberExpression() && m.node.object === p.node) {
        const k = !m.node.computed && t.isIdentifier(m.node.property) ? m.node.property.name : t.isStringLiteral(m.node.property) ? m.node.property.value : '';
        out.push(k);
      } else out.push('');
    },
  } as any);
}

/** WebCrypto：Node 的 require('crypto').webcrypto 就是它 */
const WEBCRYPTO = /^crypto\.(?:subtle|getRandomValues|randomUUID)\b/;
/** Node 18 起全局也有的：window.atob 这样写的，换成 Node 自己的 */
const NODE_HAS = new Set(['atob', 'btoa', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'structuredClone', 'Promise', 'Uint8Array', 'ArrayBuffer', 'JSON', 'Math', 'String', 'Object', 'Array', 'Number', 'Date',
  'encodeURIComponent', 'decodeURIComponent', 'escape', 'unescape', 'parseInt', 'parseFloat']);
function nodeOwn(x: ExportExternal): MissingKinds['node'][number] | null {
  if (x.kind !== 'global' || !x.uses.length) return null;
  const subtle = x.uses.some((u) => /\bcrypto\.subtle\b/.test(u));
  if (x.name === 'crypto') return x.uses.every((u) => WEBCRYPTO.test(u)) ? { name: 'crypto', heads: null, code: "const crypto = require('crypto').webcrypto;", subtle } : null;
  if (x.name !== 'window' && x.name !== 'self' && x.name !== 'globalThis') return null;
  // 只有用到 window.crypto 的才这样写；用法记到 8 种为止，再多的看不全
  const uses = x.uses.map((u) => u.slice(x.name.length + 1)), heads = [...new Set(uses.map((u) => u.split('.')[0]))];
  if (x.uses.length >= 8 || !heads.includes('crypto') || !uses.every((u) => (u.startsWith('crypto') ? WEBCRYPTO.test(u) : NODE_HAS.has(u.split('.')[0])))) return null;
  return { name: x.name, heads, subtle, code: 'const ' + x.name + " = { crypto: require('crypto').webcrypto" + heads.filter((k) => k !== 'crypto').map((k) => ', ' + k).join('') + ' };' };
}

/**
 * 切出的代码要靠别的窗口、线程发回消息才有结果（把数据 postMessage 给隐藏的 iframe、Worker，等它算完发回来）：单独切出来只会一直等。
 * 给出它用的是什么；不靠这些的 null。只有 MessageChannel 的不算（常拿来排队，Node 里也有）
 */
export function waitsForOthers(plan: ExportPlan): string | null {
  const names = new Set<string>();
  for (const p of plan.pieces) {
    let ast: t.File;
    try { ast = parseCode(p.code) as t.File; } catch { continue; }
    traverse(ast, {
      MemberExpression(q: NodePath<t.MemberExpression>) {
        const n = q.node, k = !n.computed && t.isIdentifier(n.property) ? n.property.name : t.isStringLiteral(n.property) ? n.property.value : '';
        if (/^(?:postMessage|contentWindow|contentDocument|serviceWorker|onmessage)$/.test(k)) names.add(k);
      },
      Identifier(q: NodePath<t.Identifier>) { if (q.node.name === 'postMessage' && (q as any).isReferencedIdentifier() && !q.scope.getBinding('postMessage')) names.add('postMessage'); },
      NewExpression(q: NodePath<t.NewExpression>) { const c = q.node.callee; if (t.isIdentifier(c) && /^(?:Worker|SharedWorker|BroadcastChannel|MessageChannel)$/.test(c.name)) names.add(c.name); },
      StringLiteral(q: NodePath<t.StringLiteral>) {
        const c = /^iframe$/i.test(q.node.value) && t.isCallExpression(q.parent) && q.parent.callee;
        if (c && t.isMemberExpression(c) && !c.computed && /^(?:createElement|querySelector|getElementsByTagName)$/.test((c.property as t.Identifier).name)) names.add('iframe');
      },
    } as any);
  }
  if (names.has('Worker') || names.has('SharedWorker')) return 'Worker';
  if (names.has('BroadcastChannel')) return 'BroadcastChannel';
  // 只是建一个 iframe、拿它干净的 atob 来用，没有发消息的不算
  if (!names.has('postMessage')) return null;
  if (names.has('serviceWorker')) return 'Service Worker';
  if (names.has('iframe') || names.has('contentWindow') || names.has('contentDocument')) return 'iframe';
  return names.has('MessageChannel') ? null : '别的窗口';
}

export function classifyMissing(plan: ExportPlan, values: ExportValues): MissingKinds {
  const out: MissingKinds = { libs: [], dropPieces: new Set(), browser: [], other: [], node: [], loaders: new Map() };
  let missing = missingExternals(plan, values);
  // webpack：var o = n(123)（n 是模块函数的参数，没读到值），o 的用法全是 crypto-js、jsencrypt 的——o 换成库，这一句不切
  const loaders = new Set(missing.filter((x) => x.kind === 'closure').map((x) => x.name));
  const bundled = bundledLibs(plan.pieces, loaders);
  out.libs.push(...bundled.libs);
  out.dropPieces = bundled.drop;
  // 加载函数 n 只在不切的那几句里用到：不再算缺
  if (out.dropPieces.size) {
    missing = missing.filter((x) => {
      if (!loaders.has(x.name)) return true;
      const heads: string[] = [];
      for (const q of plan.pieces) if (!out.dropPieces.has(q.name)) memberHeads(q.code, x.name, heads);
      return heads.length > 0;
    });
  }
  for (const x of missing) {
    const known = plan.libs?.find((l) => l.name === x.name), lib = known?.lib ?? libraryOf(x), own = nodeOwn(x);
    if (lib) out.libs.push({ name: x.name, lib, ...(known?.member && known.member !== x.name ? { member: known.member } : {}) });
    else if (own) out.node.push(own);
    else if (x.kind === 'global' && BROWSER_GLOBALS.has(x.name)) out.browser.push(x);
    else {
      out.other.push(x);
      const ids = loaderIds(plan.pieces.filter((p) => !out.dropPieces.has(p.name)), x.name);
      if (ids.length) out.loaders.set(x.name, ids);
    }
  }
  return out;
}

/** 页面里的值、依赖、函数本身：Node 和 iv8 共用的那一段 JS（'use strict' 和库的 require 不在里面） */
function exportBody(plan: ExportPlan, values: ExportValues, kinds: MissingKinds): string[] {
  const L: string[] = [];
  const vals = plan.externals.filter((x) => x.name in values);
  for (const x of vals) L.push('var ' + x.name + ' = ' + valueCode(values[x.name]) + '; // 断点时页面里的值' + (x.kind === 'global' ? '（页面全局）' : ''));
  if (vals.length) L.push('');
  for (const p of plan.pieces) {
    if (kinds.dropPieces.has(p.name)) continue;
    L.push(p.code);
    L.push('');
  }
  return L;
}

/** 这次调用没有参数（args：JSON 文本） */
const noArgs = (args: string): boolean => { try { const a: unknown = JSON.parse(args); return Array.isArray(a) && a.length === 0; } catch { return false; } };

/** 停下来读到了页面 await 得到的，没能核对出是断点时这一次（同一个函数可能同时在跑几次）：写在这个值旁边 */
export const DOUBT = '（没能认定是不是断点时这一次）';

/**
 * 切出的代码写成 Node 里能跑的复现文件：库用 require，断点时这次调用的输入写在代码里，打印结果；页面算出的写在注释里。
 * later：它返回的是 Promise，等它完成再打印。
 * 2026-12-17 用户（birdreport 的 getUuid()）：没有参数的直接写 getUuid()，不写 const args = []
 */
export function nodeReproFile(plan: ExportPlan, values: ExportValues, kinds: MissingKinds, c: ExportCase | null, head: string[], later = !!plan.target.async): string {
  const L: string[] = [];
  if (plan.strict) L.push("'use strict';");
  for (const l of kinds.libs) L.push(requireCode(l.name, l.lib, l.shape, l.member));
  for (const x of kinds.node) L.push(x.code);
  if (kinds.libs.length || kinds.node.length) { L.push(''); L.push(''); }
  for (const h of head) L.push('// ' + oneLine(h));
  L.push(...exportBody(plan, values, kinds));
  L.push('');
  if (c) {
    const bare = noArgs(c.args), call = callWith(plan, bare ? '' : '...args');
    if (bare) L.push('// 断点时这次调用没有参数');
    else {
      L.push('// 断点时这次调用的输入');
      L.push('const args = ' + valueCode(c.args) + ';');
      L.push('');
    }
    L.push(later ? call + '.then((result) => console.log(result));' : 'console.log(' + call + ');');
    if (c.expected !== undefined) L.push('// 页面' + (later ? ' await 得到' : '算出') + '的' + (c.doubt ? DOUBT : '') + '：' + cut(c.expected, 2000));
  } else {
    L.push('module.exports = { ' + JSON.stringify(plan.target.methodKey ?? plan.target.callee) + ': ' + plan.target.callee + ' };');
  }
  return L.join('\n') + '\n';
}

/** Python 的字符串字面量：放得进 r"""…""" 的原样放，不然写成转义的字符串 */
function pyString(s: string): string {
  if (!s.includes('"""') && !s.endsWith('\\') && !/\r/.test(s)) return 'r"""\n' + s + '\n"""';
  return JSON.stringify(s);
}

/** 在 iv8 里加载本地 node_modules 里的库（UMD 写法，在浏览器环境里挂到 window 上） */
const LIB_FILE: Record<LibName, string> = {
  'crypto-js': 'node_modules/crypto-js/crypto-js.js',
  jsencrypt: 'node_modules/jsencrypt/bin/jsencrypt.min.js',
  'sm-crypto': 'node_modules/sm-crypto/dist/{name}.js',
};
/** UMD 挂到 window 上的名字 */
const LIB_GLOBAL: Record<LibName, string> = { 'crypto-js': 'CryptoJS', jsencrypt: 'JSEncrypt', 'sm-crypto': '{name}' };

/**
 * 还缺浏览器环境（window、document、navigator……）时写成 iv8 的 Python 脚本（Skill：references/providers/implementation/iv8）：
 * 用页面的地址、User-Agent 建 iv8.JSContext，把切出的代码放进去执行，再用断点时的输入调用，打印结果并和页面算出的比。
 * 库从本地 node_modules 读进 iv8（crypto-js、jsencrypt 的 UMD 写法在浏览器环境里挂到 window 上）。
 * later：它返回的是 Promise，先调用，让 iv8 的事件循环往前走，等它完成再取结果；没有完成的照实退出，不打印 {}
 */
export function iv8ReproFile(plan: ExportPlan, values: ExportValues, kinds: MissingKinds, c: ExportCase | null, env: { url: string; userAgent: string }, head: string[], later = !!plan.target.async): string {
  const libs = kinds.libs;
  const js: string[] = [];
  if (plan.strict) js.push("'use strict';");
  // 库挂在 window 上的名字和代码里用的名字不同时（webpack 里的模块对象 o）补一句
  for (const l of libs) {
    const g = LIB_GLOBAL[l.lib].replace('{name}', l.member ?? l.name);
    if (g !== l.name || (l.shape && l.shape !== 'none')) js.push('var ' + l.name + ' = ' + shaped('window.' + g, l.shape) + ';');
  }
  if (js.length) js.push('');
  js.push(...exportBody(plan, values, kinds));
  const P: string[] = [];
  for (const h of head) P.push('# ' + oneLine(h));
  P.push('import json');
  P.push('from pathlib import Path');
  P.push('from urllib.parse import urlparse');
  P.push('');
  P.push('import iv8');
  P.push('');
  P.push('');
  P.push('PAGE_URL = ' + JSON.stringify(env.url) + '  # 断点时页面的地址');
  P.push('USER_AGENT = ' + JSON.stringify(env.userAgent) + '  # 断点时页面的 navigator.userAgent');
  if (libs.length) P.push('PROJECT_DIR = Path(__file__).resolve().parent  # 装了 ' + [...new Set(libs.map((l) => l.lib))].join('、') + ' 的目录（里面有 node_modules）');
  P.push('');
  P.push('# 切出的代码：断点时页面里的值、依赖、函数本身');
  P.push('JS_CODE = ' + pyString(js.join('\n')));
  P.push('');
  if (c) {
    P.push('# 断点时这次调用的输入（JS 写法）');
    P.push('ARGS_JS = ' + JSON.stringify(valueCode(c.args)));
    if (c.expected !== undefined) P.push('EXPECTED = ' + JSON.stringify(c.expected) + '  # 页面' + (later ? ' await 得到' : '算出') + '的结果（JSON）' + (c.doubt ? DOUBT : ''));
    P.push('');
  }
  P.push('');
  P.push('def build_environment(page_url):');
  P.push('    u = urlparse(page_url)');
  P.push('    return {');
  P.push('        "location": {');
  P.push('            "href": page_url,');
  P.push('            "origin": f"{u.scheme}://{u.netloc}",');
  P.push('            "protocol": f"{u.scheme}:",');
  P.push('            "host": u.netloc,');
  P.push('            "hostname": u.hostname or "",');
  P.push('            "port": str(u.port or ""),');
  P.push('            "pathname": u.path or "/",');
  P.push('            "search": f"?{u.query}" if u.query else "",');
  P.push('            "hash": f"#{u.fragment}" if u.fragment else "",');
  P.push('        },');
  P.push('        "navigator": {');
  P.push('            "userAgent": USER_AGENT,');
  P.push('            "platform": "Win32",');
  P.push('            "language": "zh-CN",');
  P.push('            "languages": ["zh-CN", "zh"],');
  P.push('            "webdriver": False,');
  P.push('        },');
  P.push('    }');
  P.push('');
  P.push('');
  P.push('with iv8.JSContext(environment=build_environment(PAGE_URL), config={"timezone": "Asia/Shanghai"}) as ctx:');
  for (const file of [...new Set(libs.map((l) => LIB_FILE[l.lib].replace('{name}', l.member ?? l.name)))]) {
    P.push('    ctx.eval((PROJECT_DIR / ' + JSON.stringify(file) + ').read_text(encoding="utf-8"), name=' + JSON.stringify(file) + ')');
  }
  P.push('    ctx.eval(JS_CODE, name=PAGE_URL)');
  if (c) {
    // 结果写成 JSON 文本再交给 Python，和页面算出的（也是 JSON 文本）直接比；结果是字节的只打印
    if (later) {
      // Promise 的微任务、到期的定时器是两回事（iv8 的 drainMicrotasks、sleep）：轮着来，定时器里又有 await 的也走得完
      P.push('    # 它返回的是 Promise：先调用，让事件循环一步步往前走（微任务、定时器），等它完成再取结果');
      P.push('    ctx.eval(' + JSON.stringify('var __reply = {}; Promise.resolve(' + plan.target.callee + '(...') + ' + ARGS_JS + ' + JSON.stringify(")).then(function (v) { __reply.done = true; __reply.value = JSON.stringify(v); }, function (e) { __reply.error = String(e && e.stack || e); }); 0") + ')');
      P.push('    for _ in range(31):');
      P.push('        ctx.eval("window.__iv8__.eventLoop.drainMicrotasks()")');
      P.push('        if ctx.eval("__reply.done === true || __reply.error !== undefined") is True:');
      P.push('            break');
      P.push('        ctx.eval("window.__iv8__.eventLoop.sleep(100)")');
      P.push('    error = ctx.eval("__reply.error")');
      P.push('    if isinstance(error, str):');
      P.push('        raise SystemExit("函数报错：" + error)');
      P.push('    if ctx.eval("__reply.done === true") is not True:');
      P.push('        raise SystemExit("3 秒后 Promise 还没有完成：它在等 iv8 里没有的东西")');
      P.push('    result = ctx.eval("__reply.value")');
    } else P.push('    result = ctx.eval(' + JSON.stringify('JSON.stringify(' + plan.target.callee + '(...') + ' + ARGS_JS + "))")');
    P.push('    print(json.loads(result) if isinstance(result, str) else result)');
    if (c.expected !== undefined && !c.expected.includes('\\u0000ob-bytes')) { const by = later ? ' await 得到的' : '算出的'; P.push('    print("和页面' + by + '一样" if result == EXPECTED else "和页面' + by + '不一样' + (c.doubt ? DOUBT : '') + '")'); }
  }
  return P.join('\n') + '\n';
}
