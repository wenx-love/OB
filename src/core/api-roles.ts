/**
 * 语义还原（2026-11-29 用户：真实案例里 CryptoJS.AES.decrypt(_0x13737a, _0x500445, { iv: _0x112ea0, … }) 的 key、iv、密文没有还原）：
 * 按常见加密库的参数约定给变量起阅读名。参考 web-protocol-recovery 的 crypto-patterns.md：
 *   CryptoJS.AES.encrypt(明文, key, { iv, mode, padding })，key / iv 常由 CryptoJS.enc.Utf8.parse(文本) 得到；
 *   key / iv 也常由配置字段切片、拼接得到——这里只沿「直接的编码转换」追（enc.*.parse / stringify、CipherParams.create），
 *   不穿过切片、拼接、调用，避免把加工前的东西当成 key。
 *
 * 在还原视图的派生 AST 上跑（解码调用已换成值、成员名已变成 .xxx），覆盖整个脚本，不需要断点。
 * 只认根是全局（或脚本顶层）的 CryptoJS / JSEncrypt：函数里同名的局部变量不算。
 * 这是按库的参数约定推测，没有核对运行时的 CryptoJS 是否原版；注释里如实写「按 CryptoJS 参数约定」。
 * 同一个变量得到两个不同的名字时不起名。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { someNode, traverseWhere } from './quick-walk.js';
import { parseCode } from './parser.js';
import { nameDigestFunctions } from './digest-names.js';
import { detectCryptoConstants, type CryptoFinding } from './crypto-detect.js';

export interface ApiRoleItem {
  /** 声明在原文里的偏移 */
  declStart: number;
  original: string;
  name: string;
  facts: string[];
  /** 定值：从未重新赋值（且不是脚本顶层的全局属性）——断点时读到一次，整个页面期间都成立 */
  constant: boolean;
  /** 是函数（函数声明，或只赋过一次函数的变量） */
  fn?: true;
  /** 摘要函数（digest-names.ts） */
  digest?: true;
}

const CIPHERS = new Set(['AES', 'DES', 'TripleDES', 'RC4', 'Rabbit', 'RabbitLegacy', 'SM4']);
const HASHES = new Set(['MD5', 'SHA1', 'SHA224', 'SHA256', 'SHA384', 'SHA512', 'SHA3', 'RIPEMD160']);
/** 编码转换：parse 把文本变成 WordArray，名字加后缀；stringify 反过来去掉后缀 */
const ENC_SUFFIX: Record<string, string> = { Utf8: 'Text', Latin1: 'Text', Utf16: 'Text', Utf16LE: 'Text', Hex: 'Hex', Base64: 'Base64', Base64url: 'Base64url' };
type KeyRole = 'publicKey' | 'privateKey';
const KEY_ZH: Record<string, string> = { publicKey: '公钥', privateKey: '私钥' };
const SUFFIX_ZH: Record<string, string> = { Pem: '（PEM 文本）', Der: '（DER 字节）', Jwk: '（JWK）', Hex: '（十六进制）' };
/** 解析成密钥对象之前的那个值的说明 */
const sourceFact = (what: string, role: string, suffix: string): string => what + ' 解析前的' + KEY_ZH[role] + (SUFFIX_ZH[suffix] ?? '');
/** RSA 密钥的各个数（jsrsasign 的 setPublic / setPrivateEx、forge 的 setRsaPrivateKey 的参数顺序，名字同 PKCS#1） */
const KEY_PARTS: [string, string][] = [['modulus', '模 n'], ['publicExponent', '公钥指数 e'], ['privateExponent', '私钥指数 d'], ['prime1', '素数 p'], ['prime2', '素数 q'], ['exponent1', 'd mod (p-1)'], ['exponent2', 'd mod (q-1)'], ['coefficient', 'q 对 p 的逆元']];
/** 加解密的方法（JSEncrypt 的 encryptLong / decryptLong 是常见的分段加密扩展） */
const CRYPT_METH = new Set(['encrypt', 'decrypt', 'encryptLong', 'decryptLong']);
/** 构造函数名看得出是别的非对称算法（new lib.SM2Cipher()、new ECIES()）：不按 RSA 的 setPublic(n, e) 起名，实例也不叫 rsa（2026-12-18 a0 复核） */
const OTHER_ALGO = /sm2|sm3|sm4|ecc|ecies|ecdsa|ecdh|eddsa|ed25519|x25519|secp|elgamal|paillier/i;
/** 只换编码、不改变它是什么的函数（按名字认）：btoa、encodeURIComponent、hex2b64、arrayBufferToBase64、JSON.parse、String.fromCharCode、forge.util.encode64…… */
const CONVERT = /^(?:String|btoa|atob|escape|unescape|(?:en|de)codeURI(?:Component)?|fromCharCode|stringify|parse|(?:en|de)code(?:64|Utf8|Base64)|base64_?(?:en|de)code|linebrk)$|(?:2|to)_?(?:b64|base64|hex|str|string|utf_?8|text)$/i;
/** 结果自己的方法，得到的还是它：r.toString()、r.toUpperCase()、p.catch(…) */
const SAME_VALUE = new Set(['toString', 'toUpperCase', 'toLowerCase', 'trim', 'replace', 'catch', 'finally']);
const otherAlgo = (made: string[] | null): boolean => !!made && OTHER_ALGO.test(made[made.length - 1] ?? '');

/** 成员链的文本：CryptoJS.enc.Utf8.parse；计算属性只接受字符串字面量 */
function pathOf(n: t.Node): string | null {
  if (t.isIdentifier(n)) return n.name;
  if (t.isMemberExpression(n)) {
    const o = pathOf(n.object);
    const p = !n.computed && t.isIdentifier(n.property) ? n.property.name : t.isStringLiteral(n.property) ? n.property.value : null;
    return o && p ? o + '.' + p : null;
  }
  return null;
}

function rootOf(n: t.Node): t.Identifier | null {
  let x: t.Node = n;
  while (t.isMemberExpression(x)) x = x.object;
  return t.isIdentifier(x) ? x : null;
}

/** 根标识符是全局或脚本顶层（库本身），不是函数里的同名局部变量 */
function globalRoot(p: NodePath, name: string): boolean {
  const b = p.scope.getBinding(name);
  return !b || b.scope.path.isProgram();
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * 定值：整个页面期间只赋一次值的变量——从未重新赋值、不是形参，且声明在只执行一次的立即调用函数（IIFE）里
 * （混淆脚本外层常见的 (function () { … })() / !function () { … }() / (function () { … }).call(this)）。
 * 2026-11-29：形参、普通函数里的局部变量每次调用都可能不同，即使从未重新赋值也不算；脚本顶层变量是全局属性，别的脚本可能改，也不算
 */
export function isFixedBinding(b: Binding): boolean {
  if (!b.constant || b.kind === 'param' || b.scope.path.isProgram()) return false;
  const fn = b.scope.getFunctionParent()?.path;
  if (!fn) return false;
  // 先看是不是只执行一次的 IIFE（便宜），再扫 eval（2026-12-01：还原视图对每个变量都要问一遍，顺序调换，结果不变）
  const p = fn.parentPath;
  const iife = (p?.isCallExpression() && p.node.callee === fn.node)
    || (p?.isMemberExpression() && p.node.object === fn.node && t.isIdentifier(p.node.property) && ['call', 'apply'].includes(p.node.property.name) && p.parentPath?.isCallExpression() && p.parentPath.node.callee === p.node);
  if (!iife) return false;
  return !evalMayWrite(b.scope.block, b.identifier.name);
}

/**
 * 2026-11-30：作用域分析看不到 eval 字符串里的代码。所在函数（含嵌套函数）里有直接 eval 时：
 * 实参不是字符串字面量、字符串解析失败、字符串里还有 eval / with，或者有 with 语句——执行的代码未知，按「可能改写」处理；
 * 字符串字面量里顶层声明了这个名字（var / function 会泄漏到调用处），或对它赋值、自增（字符串里没有自己的同名绑定）——会改写。
 * 结果按函数节点缓存（同一个函数里的多个变量共用一次扫描）。
 */
const evalScanCache = new WeakMap<t.Node, { unknown: boolean; written: Set<string> }>();
export function evalMayWrite(block: t.Node, name: string): boolean {
  let r = evalScanCache.get(block);
  if (!r) {
    const res = { unknown: false, written: new Set<string>() };
    t.traverseFast(block, (n: any) => {
      if (res.unknown) return;
      if (t.isWithStatement(n)) { res.unknown = true; return; }
      if (!t.isCallExpression(n) || !t.isIdentifier(n.callee, { name: 'eval' })) return;
      if (n.arguments.length !== 1 || !t.isStringLiteral(n.arguments[0])) { res.unknown = true; return; }
      let inner: File;
      try { inner = parseCode((n.arguments[0] as t.StringLiteral).value) as File; } catch { res.unknown = true; return; }
      traverse(inner as any, {
        Program(q: any) { for (const [k, ib] of Object.entries(q.scope.bindings) as any) if (ib.kind === 'var' || ib.kind === 'hoisted') res.written.add(k); },
        WithStatement() { res.unknown = true; },
        CallExpression(q: any) { if (t.isIdentifier(q.node.callee, { name: 'eval' })) res.unknown = true; },
        'AssignmentExpression|UpdateExpression'(q: any) {
          const target = q.isAssignmentExpression() ? q.node.left : q.node.argument;
          for (const k of Object.keys(t.getBindingIdentifiers(target))) { const ib = q.scope.getBinding(k); if (!ib || ib.scope.path.isProgram()) res.written.add(k); }
        },
      } as any);
    });
    r = res;
    evalScanCache.set(block, r);
  }
  return r.unknown || r.written.has(name);
}

/**
 * ast：还原视图的派生 AST；toOriginal：派生偏移 → 原文偏移（只用 exact 的）；constants：这份代码里认出的算法常量，已经算过的传进来。
 */
export function apiRoleNames(ast: File, toOriginal: (d: number) => { offset: number; exact: boolean }, constants: CryptoFinding[] = detectCryptoConstants(ast)): ApiRoleItem[] {
  const got = new Map<Binding, { names: Set<string>; facts: string[] }>();
  const record = (b: Binding, name: string, fact: string) => {
    let e = got.get(b);
    if (!e) { e = { names: new Set(), facts: [] }; got.set(b, e); }
    e.names.add(name);
    if (!e.facts.includes(fact)) e.facts.push(fact);
  };

  /** 绑定唯一的定义表达式：var 的初值（之后从未赋值），或没有初值时唯一的一次 = 赋值 */
  const definition = (b: Binding): NodePath | null => {
    if (b.path.isVariableDeclarator()) {
      const init = b.path.get('init') as unknown as NodePath;
      if (init.node && b.constantViolations.length === 0) return init;
      if (!init.node && b.constantViolations.length === 1) {
        const v = b.constantViolations[0];
        if (v.isAssignmentExpression({ operator: '=' })) return v.get('right') as unknown as NodePath;
      }
    }
    return null;
  };

  /**
   * 成员链上的名字：KEYUTIL.getKey → ['KEYUTIL', 'getKey']，this.enc.encrypt → ['this', 'enc', 'encrypt']，n(5).pki.publicKeyFromPem → ['pki', 'publicKeyFromPem']。
   * 根是只赋过一次成员链的变量时换回那条链（var s = window.crypto.subtle; s.importKey → [… 'crypto', 'subtle', 'importKey']）。计算属性只接受字符串字面量
   */
  const namesOf = (p: NodePath, n: t.Node, depth = 0): string[] | null => {
    const props: string[] = [];
    let x: t.Node = n;
    while (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) {
      const k = !x.computed && t.isIdentifier(x.property) ? x.property.name : t.isStringLiteral(x.property) ? x.property.value : null;
      if (k === null) return null;
      props.unshift(k);
      x = x.object;
    }
    if (t.isThisExpression(x)) return ['this', ...props];
    if (!t.isIdentifier(x)) return props;
    const b = depth < 2 && props.length ? p.scope.getBinding(x.name) : undefined;
    const d = b ? definition(b) : null;
    const alias = d && (d.isMemberExpression() || d.isOptionalMemberExpression()) ? namesOf(d, d.node, depth + 1) : null;
    return [...(alias ?? [x.name]), ...props];
  };
  const endsWith = (ns: string[], tail: string[]): boolean => ns.length >= tail.length && tail.every((s, i) => ns[ns.length - tail.length + i] === s);
  /** crypto.subtle 的算法参数：'RSA-OAEP' 或 { name: 'RSA-OAEP', … } */
  const algName = (n: t.Node | undefined): string | null => {
    if (t.isStringLiteral(n)) return n.value;
    if (!t.isObjectExpression(n)) return null;
    for (const p of n.properties) if (t.isObjectProperty(p) && !p.computed && (t.isIdentifier(p.key, { name: 'name' }) || t.isStringLiteral(p.key, { value: 'name' })) && t.isStringLiteral(p.value)) return p.value.value;
    return null;
  };
  /** crypto.subtle.importKey(格式, 数据, 算法, 可导出, 用途) 导入的是公钥还是私钥："spki" 公钥、"pkcs8" 私钥，"jwk" 看 RSA / EC 的用途；"raw"（对称密钥）不算 */
  const importRole = (call: NodePath<t.CallExpression>): { role: KeyRole; suffix: string } | null => {
    const [f, , alg, , use] = call.node.arguments;
    if (!t.isStringLiteral(f)) return null;
    if (f.value === 'spki') return { role: 'publicKey', suffix: 'Der' };
    if (f.value === 'pkcs8') return { role: 'privateKey', suffix: 'Der' };
    if (f.value !== 'jwk' || !/^(RSA|EC)/i.test(algName(alg as t.Node) ?? '') || !t.isArrayExpression(use)) return null;
    const us = use.elements.map((e) => (t.isStringLiteral(e) ? e.value : ''));
    const pub = us.some((u) => ['encrypt', 'verify', 'wrapKey'].includes(u));
    const pri = us.some((u) => ['decrypt', 'sign', 'unwrapKey', 'deriveKey', 'deriveBits'].includes(u));
    return pub === pri ? null : { role: pub ? 'publicKey' : 'privateKey', suffix: 'Jwk' };
  };
  /** 把文本解析成公钥、私钥对象的调用：解析第几个参数、解析前的值的名字后缀；role 为 null 的（KEYUTIL.getKey）看之后怎么用 */
  const keySource = (call: NodePath): { role: KeyRole | null; arg: number; suffix: string; what: string } | null => {
    if (!call.isCallExpression()) return null;
    const ns = namesOf(call, call.node.callee);
    if (!ns) return null;
    if (endsWith(ns, ['KEYUTIL', 'getKey'])) {
      // KEYUTIL.getKey(十六进制, 口令, "pkcs8prv" / "pkcs5prv" / "pkcs8pub")：第 3 个参数说了是哪种
      const ht = call.node.arguments[2];
      if (t.isStringLiteral(ht)) return /prv$/.test(ht.value) ? { role: 'privateKey', arg: 0, suffix: 'Hex', what: 'KEYUTIL.getKey' } : /pub$/.test(ht.value) ? { role: 'publicKey', arg: 0, suffix: 'Hex', what: 'KEYUTIL.getKey' } : null;
      return { role: null, arg: 0, suffix: 'Pem', what: 'KEYUTIL.getKey' };
    }
    if (endsWith(ns, ['pki', 'setRsaPublicKey']) || endsWith(ns, ['pki', 'rsa', 'setPublicKey'])) return { role: 'publicKey', arg: -1, suffix: '', what: 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.') };
    if (endsWith(ns, ['pki', 'setRsaPrivateKey']) || endsWith(ns, ['pki', 'rsa', 'setPrivateKey'])) return { role: 'privateKey', arg: -1, suffix: '', what: 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.') };
    if (endsWith(ns, ['pki', 'publicKeyFromPem'])) return { role: 'publicKey', arg: 0, suffix: 'Pem', what: 'forge.pki.publicKeyFromPem' };
    if (endsWith(ns, ['pki', 'privateKeyFromPem'])) return { role: 'privateKey', arg: 0, suffix: 'Pem', what: 'forge.pki.privateKeyFromPem' };
    if (endsWith(ns, ['crypto', 'subtle', 'importKey'])) { const r = importRole(call); return r ? { role: r.role, arg: 1, suffix: r.suffix, what: 'crypto.subtle.importKey' } : null; }
    return null;
  };
  /**
   * 2026-12-18（8e 改完以后 a0 独立复核）：沿变量的定义、解析函数的参数追到写死的文本，文本带 PEM 头时按头说的是哪种。
   * PUBLIC KEY / RSA PUBLIC KEY → 公钥；PRIVATE KEY / RSA PRIVATE KEY / EC PRIVATE KEY / ENCRYPTED PRIVATE KEY → 私钥；CERTIFICATE → 证书；
   * 别的头 other；追不到写死的文本、文本没有 PEM 头 null（看不出，按方法名、用法起名）。
   * 例：KEYUTIL.getKey("-----BEGIN RSA PRIVATE KEY-----…") 解析出的对象也能 encrypt、verify，只看用法会起成公钥；JSEncrypt 的 setPublicKey 其实是 setKey，私钥也收
   */
  const pemRole = (p: NodePath | null | undefined, depth = 0): KeyRole | 'certificate' | 'other' | null => {
    if (!p?.node || depth > 6) return null;
    const pieces: string[] = [];
    const lit = (n: t.Node): boolean => {
      if (t.isStringLiteral(n)) { pieces.push(n.value); return true; }
      if (t.isTemplateLiteral(n)) { for (const q of n.quasis) pieces.push(q.value.cooked ?? q.value.raw); return true; }
      if (t.isBinaryExpression(n, { operator: '+' })) { const a = lit(n.left as t.Node), b = lit(n.right); return a || b; }
      return false;
    };
    if (lit(p.node)) {
      const m = /-----BEGIN ([A-Z0-9 ]+)-----/.exec(pieces.join(String.fromCharCode(0)));
      if (!m) return null;
      return /(^| )PUBLIC KEY$/.test(m[1]) ? 'publicKey' : /(^| )PRIVATE KEY$/.test(m[1]) ? 'privateKey' : /CERTIFICATE$/.test(m[1]) ? 'certificate' : 'other';
    }
    if (p.isIdentifier()) { const b = p.scope.getBinding(p.node.name); const d = b ? definition(b) : null; return d ? pemRole(d, depth + 1) : null; }
    if (p.isAwaitExpression()) return pemRole(p.get('argument') as unknown as NodePath, depth + 1);
    if (p.isCallExpression()) { const ks = keySource(p); return ks && ks.arg >= 0 ? pemRole(p.get('arguments.' + ks.arg) as unknown as NodePath, depth + 1) : null; }
    return null;
  };
  /** 这个值是解析函数解析出的密钥对象（沿变量的定义追到 KEYUTIL.getKey(…) 之类），不是文本 */
  const parsedKey = (p: NodePath | null | undefined, depth = 0): boolean => {
    if (!p?.node || depth > 6) return false;
    if (p.isIdentifier()) { const b = p.scope.getBinding(p.node.name); const d = b ? definition(b) : null; return !!d && parsedKey(d, depth + 1); }
    if (p.isAwaitExpression()) return parsedKey(p.get('argument') as unknown as NodePath, depth + 1);
    return p.isCallExpression() && !!keySource(p);
  };
  /** 按方法名、用法要起 role 的这个值，PEM 头没说反（obj：它是解析出的密钥对象——证书解析出来的是公钥） */
  const keyOk = (p: NodePath | null | undefined, role: KeyRole, obj = false): boolean => {
    const r = pemRole(p);
    return r === null || r === role || (obj && role === 'publicKey' && r === 'certificate');
  };

  /** 把角色 role 给表达式 path：变量直接起名并沿定义追下去；编码转换按后缀换名字继续追 */
  const give = (path: NodePath, role: string, fact: string, depth = 0, seen = new Set<Binding>()): void => {
    if (depth > 8 || !path.node) return;
    const keyRole = /^publicKey/.test(role) ? 'publicKey' : /^privateKey/.test(role) ? 'privateKey' : null;
    if (keyRole && role !== keyRole && !path.isCallExpression() && !path.isAwaitExpression()) {
      // 解析前的文本（…Pem / …Hex / …Der / …Jwk）：证书是证书，头说反了的不起
      const r = pemRole(path);
      if (r === 'certificate' && keyRole === 'publicKey' && role.endsWith('Pem')) { give(path, 'certificatePem', fact.replace('公钥（PEM 文本）', '证书（PEM 文本，里面带着公钥）'), depth + 1, seen); return; }
      if (r !== null && r !== keyRole) return;
    } else if (keyRole && !keyOk(path, keyRole, parsedKey(path))) return;
    if (path.isIdentifier()) {
      const b = path.scope.getBinding(path.node.name);
      if (!b || seen.has(b)) return;
      seen.add(b);
      const def = definition(b);
      // 由 CipherParams.create({ ciphertext }) 建出来的：它自己是 cipherParams，里面的 ciphertext 才是密文
      if (def && def.isCallExpression() && pathOf(def.node.callee) === 'CryptoJS.lib.CipherParams.create' && role === 'ciphertext') {
        record(b, 'cipherParams', fact + '（由 CryptoJS.lib.CipherParams.create 包装的密文）');
        give(def, role, fact, depth + 1, seen);
        return;
      }
      // key / iv 是否固定（用户：key 是不会变的）：外层函数里从未重新赋值的变量 → 固定不变；
      // 本函数里、每次由那样的固定变量直接转换而来 → 注明「由固定不变的 X 转换而来」
      let extra = '';
      if (/^(key|iv)/.test(role) && b.constant && b.kind !== 'param' && !b.scope.path.isProgram()) {
        const useFn = path.getFunctionParent();
        const local = !!useFn && b.scope.getFunctionParent() === useFn.scope;
        if (!local && isFixedBinding(b)) extra = '；外层变量，从未重新赋值，固定不变';
        else if (def && def.isCallExpression()) {
          const a0 = def.node.arguments[0];
          const src = t.isIdentifier(a0) ? def.scope.getBinding(a0.name) : undefined;
          if (src && isFixedBinding(src) && src.scope.getFunctionParent() !== useFn!.scope) extra = '；由固定不变的 ' + (a0 as t.Identifier).name + '（外层变量）转换而来，每次调用都一样';
        }
      }
      record(b, role, fact + extra);
      if (def) give(def, role, fact, depth + 1, seen);
      return;
    }
    // 2026-12-18：公钥、私钥由解析函数得到的（var k = KEYUTIL.getKey(pem)、await crypto.subtle.importKey("spki", der, …)）：
    // 解析前的那个值叫 publicKeyPem / publicKeyDer / publicKeyJwk（解析函数和角色对不上的不追）
    if (path.isAwaitExpression()) { give(path.get('argument') as unknown as NodePath, role, fact, depth + 1, seen); return; }
    if (path.isCallExpression() && (role === 'publicKey' || role === 'privateKey')) {
      const ks = keySource(path);
      if (!ks || ks.arg < 0 || (ks.role !== null && ks.role !== role)) return;
      const a = path.get('arguments.' + ks.arg) as unknown as NodePath;
      if (!a?.node) return;
      // KEYUTIL.getKey 也收 JWK 对象、{ n, e }：参数是对象的不叫 …Pem
      const ab = a.isIdentifier() ? a.scope.getBinding(a.node.name) : undefined;
      if (ks.suffix === 'Pem' && (a.isObjectExpression() || (ab && definition(ab)?.isObjectExpression()))) return;
      give(a, role + ks.suffix, sourceFact(ks.what, role, ks.suffix), depth + 1, seen);
      return;
    }
    if (path.isCallExpression()) {
      const cp = pathOf(path.node.callee);
      const root = rootOf(path.node.callee);
      if (!cp || !root || root.name !== 'CryptoJS' || !globalRoot(path, 'CryptoJS')) return;
      const arg0 = path.get('arguments.0') as unknown as NodePath;
      let m = /^CryptoJS\.enc\.(\w+)\.parse$/.exec(cp);
      // plaintext / ciphertext 本身以 text 结尾：转换前的文本叫 plaintextStr，不叫 plaintextText
      if (m && ENC_SUFFIX[m[1]]) { give(arg0, role + (ENC_SUFFIX[m[1]] === 'Text' && /text$/i.test(role) ? 'Str' : ENC_SUFFIX[m[1]]), fact + ' 经 ' + cp + ' 转换前的' + (ENC_SUFFIX[m[1]] === 'Text' ? '文本' : ' ' + m[1] + ' 串'), depth + 1, seen); return; }
      m = /^CryptoJS\.enc\.(\w+)\.stringify$/.exec(cp);
      if (m && ENC_SUFFIX[m[1]]) { const suf = ENC_SUFFIX[m[1]]; give(arg0, role.endsWith(suf) ? role.slice(0, -suf.length) : role, fact, depth + 1, seen); return; }
      if (cp === 'CryptoJS.lib.CipherParams.create' && role === 'ciphertext') {
        const obj = arg0;
        if (obj && obj.isObjectExpression()) {
          for (const prop of obj.get('properties') as unknown as NodePath[]) {
            if (!prop.isObjectProperty()) continue;
            const k = t.isIdentifier(prop.node.key) ? prop.node.key.name : t.isStringLiteral(prop.node.key) ? prop.node.key.value : '';
            if (k === 'ciphertext' || k === 'iv' || k === 'key' || k === 'salt') give(prop.get('value') as unknown as NodePath, k, fact.replace(/ 的[^的]*$/, '') + ' 的' + (k === 'ciphertext' ? '密文' : ' ' + k) + '（CipherParams 里的 ' + k + '）', depth + 1, seen);
          }
        }
      }
    }
  };

  /** 调用结果交给哪个变量：var x = C / x = C，或 C.toString(…) 再赋值 */
  const resultTarget = (call: NodePath): NodePath | null => {
    let c = call;
    const par = c.parentPath;
    if (par?.isMemberExpression() && par.node.object === c.node && t.isIdentifier(par.node.property, { name: 'toString' }) && par.parentPath?.isCallExpression()) c = par.parentPath;
    const p = c.parentPath;
    if (p?.isVariableDeclarator() && p.node.init === c.node && t.isIdentifier(p.node.id)) return p.get('id') as unknown as NodePath;
    if (p?.isAssignmentExpression({ operator: '=' }) && p.node.right === c.node && t.isIdentifier(p.node.left)) return p.get('left') as unknown as NodePath;
    return null;
  };
  const giveResult = (call: NodePath, name: string, fact: string) => {
    const tgt = resultTarget(call);
    if (!tgt) return;
    const b = tgt.scope.getBinding((tgt.node as t.Identifier).name);
    if (b) record(b, name, fact);
  };

  /**
   * 返回一次加解密结果的函数：aesDecrypt、rsaEncrypt 之类。
   * 2026-12-25 用户（网易云 core.js 的 return setMaxDigits(131), d = new RSAKeyPair(b, "", c), e = encryptedString(d, a)）：「RSA加密，函数名没有变成rsaEncrypt」。
   * 返回的写法不限于 return r、return r.toString()：逗号表达式、赋值、三元、分段拼接、换编码、await、.then 都沿着值看，
   * 每一处来源都看得清（这次的结果，或没有调用的普通值）才算；掺了别的调用的（两种密文拼在一起）不起名
   */
  const nameFunction = (call: NodePath, fname: string, fact: string): void => { const b = returning(call); if (b) record(b, fname, fact); };
  /** 函数的名字绑定（名字又被赋过别的值的不算：那时它就不是这个函数了） */
  const bindingOf = (fn: NodePath): Binding | undefined => {
    const p = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) { const b = fn.scope.parent?.getBinding(fn.node.id.name); return b?.path.node === fn.node && b.constantViolations.length === 0 ? b : undefined; }
    if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) { const b = p.scope.getBinding(p.node.id.name); return b && b.constantViolations.length === 0 ? b : undefined; }
    if (p?.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(p.node.left)) {
      const b = p.scope.getBinding(p.node.left.name);
      if (b && definition(b)?.node === fn.node) return b;
    }
    return undefined;
  };
  /** 返回这次调用的结果（或它换了编码）的那个函数的名字绑定 */
  const returning = (call: NodePath, depth = 0): Binding | undefined => {
    const fn = call.getFunctionParent();
    if (!fn || depth > 3) return undefined;
    const tgt = resultTarget(call);
    const result = tgt ? tgt.scope.getBinding((tgt.node as t.Identifier).name) : undefined;
    const rets = returnsOf(fn);
    const kinds = rets.map((r) => valueKind(r, { call: call.node, given: new Set(result ? [result] : []), seen: new Set() }));
    // 函数体最后一句返回的就是它：前面提前返回的不看
    const body = fn.node.body;
    const last = t.isBlockStatement(body) ? body.body[body.body.length - 1] : null;
    const atEnd = t.isReturnStatement(last) && rets.some((r, i) => r.node === last.argument && kinds[i] === 'result');
    if (!atEnd && together(kinds) !== 'result') return undefined;
    const b = bindingOf(fn), p = fn.parentPath;
    if (b) return b;
    // importKey(…).then(function (k) { return subtle.encrypt(…) })：结果从 .then 出来，看外面那个函数返不返回它
    return p?.isCallExpression() && p.node.arguments[0] === fn.node && lastName(p.node.callee) === 'then' ? returning(p, depth + 1) : undefined;
  };

  /** result：就是这次加解密的结果（或它换了编码）；plain：没有调用的普通值；other：掺了别的 */
  type ValueKind = 'result' | 'plain' | 'other';
  type Trace = { call: t.Node; given: Set<Binding>; seen: Set<Binding> };
  /** 几个来源放在一起：有一个看不清就不算 */
  function together(ks: ValueKind[]): ValueKind {
    return ks.includes('other') ? 'other' : ks.includes('result') ? 'result' : 'plain';
  }
  /** 函数自己的（不含里层函数的）返回值；箭头函数直接写值的就是那个值 */
  function returnsOf(fn: NodePath): NodePath[] {
    const body = fn.get('body') as unknown as NodePath;
    if (!body.isBlockStatement()) return [body];
    const out: NodePath[] = [];
    body.traverse({ Function(q: NodePath) { q.skip(); }, ReturnStatement(q: NodePath) { if ((q.node as t.ReturnStatement).argument) out.push(q.get('argument') as unknown as NodePath); } } as any);
    return out;
  }
  function lastName(n: t.Node): string | null {
    if (t.isIdentifier(n)) return n.name;
    if (!t.isMemberExpression(n) && !t.isOptionalMemberExpression(n)) return null;
    return !n.computed && t.isIdentifier(n.property) ? n.property.name : t.isStringLiteral(n.property) ? n.property.value : null;
  }
  function valueKind(p: NodePath, tr: Trace): ValueKind {
    const n = p.node as t.Node | null | undefined;
    if (!n) return 'plain';
    if (n === tr.call) return 'result';
    const at = (k: string): ValueKind => valueKind(p.get(k) as unknown as NodePath, tr);
    if (t.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b) return 'plain';
      if (tr.given.has(b)) return 'result';
      if (tr.seen.has(b) || !b.path.isVariableDeclarator() || b.scope.getFunctionParent() !== p.scope.getFunctionParent()) return 'plain';
      // 本函数里的变量：初值和每一次赋值都是它的来源
      tr.seen.add(b);
      const from = [valueKind(b.path.get('init') as unknown as NodePath, tr)];
      for (const v of b.constantViolations) from.push(v.isAssignmentExpression() && t.isIdentifier(v.node.left) ? valueKind(v.get('right') as unknown as NodePath, tr) : 'other');
      tr.seen.delete(b);
      return together(from);
    }
    if (t.isSequenceExpression(n)) return at('expressions.' + (n.expressions.length - 1));
    if (t.isAssignmentExpression(n)) return n.operator === '=' || n.operator === '+=' ? at('right') : 'other';
    if (t.isAwaitExpression(n) || t.isSpreadElement(n)) return at('argument');
    if (t.isConditionalExpression(n)) return together([at('consequent'), at('alternate')]);
    // a && b 走到左边时左边是假值，值看右边
    if (t.isLogicalExpression(n)) return n.operator === '&&' ? at('right') : together([at('left'), at('right')]);
    if (t.isBinaryExpression(n, { operator: '+' })) return together([at('left'), at('right')]);
    if (t.isTemplateLiteral(n)) return together(n.expressions.map((_, i) => at('expressions.' + i)));
    // CryptoJS 的结果对象里的密文
    if (t.isMemberExpression(n) && lastName(n) === 'ciphertext') return at('object');
    if (t.isNewExpression(n) && t.isIdentifier(n.callee, { name: 'Uint8Array' })) return at('arguments.0');
    if (t.isCallExpression(n) || t.isOptionalCallExpression(n)) {
      const name = lastName(n.callee) ?? '';
      if (t.isMemberExpression(n.callee) || t.isOptionalMemberExpression(n.callee)) {
        const recv = (): ValueKind => at('callee.object');
        if (SAME_VALUE.has(name) && recv() === 'result') return 'result';
        // String.fromCharCode.apply(null, new Uint8Array(r))
        if (name === 'apply' && CONVERT.test(lastName(n.callee.object) ?? '')) return at('arguments.1');
        if (name === 'then') {
          const f = p.get('arguments.0') as unknown as NodePath, param = f?.isFunction() ? (f.get('params.0') as unknown as NodePath) : null;
          const pb = param?.isIdentifier() ? f.scope.getBinding(param.node.name) : undefined;
          if (!pb || recv() !== 'result') return 'other';
          return together(returnsOf(f).map((r) => valueKind(r, { ...tr, given: new Set([...tr.given, pb]) })));
        }
      }
      return CONVERT.test(name) && n.arguments.length ? at('arguments.0') : 'other';
    }
    return someNode(n, (x) => x.type === 'CallExpression' || x.type === 'OptionalCallExpression' || x.type === 'NewExpression' || x.type === 'TaggedTemplateExpression') ? 'other' : 'plain';
  }
  /** RSA 的一次加解密：函数叫 rsaEncrypt / rsaDecrypt */
  const nameRsa = (call: NodePath, enc: boolean, what: string): void => nameFunction(call, enc ? 'rsaEncrypt' : 'rsaDecrypt', '函数体里用 ' + what + ' 做 RSA ' + (enc ? '加密' : '解密') + '并返回它的结果');

  const jsencrypt = someNode(ast, (n) => n.type === 'Identifier' && n.name === 'JSEncrypt');
  traverseWhere(ast, (n) => n.type === 'CallExpression' && t.isMemberExpression(n.callee) && (jsencrypt || rootOf(n.callee)?.name === 'CryptoJS'), {
    CallExpression(q: NodePath<t.CallExpression>) {
      const cp = pathOf(q.node.callee);
      if (!cp) return;
      const root = rootOf(q.node.callee);
      if (!root) return;
      const args = q.get('arguments') as unknown as NodePath[];
      if (root.name === 'CryptoJS' && globalRoot(q, 'CryptoJS')) {
        let m = /^CryptoJS\.(\w+)\.(encrypt|decrypt)$/.exec(cp);
        if (m && CIPHERS.has(m[1])) {
          const op = m[2];
          if (args[0]) give(args[0], op === 'encrypt' ? 'plaintext' : 'ciphertext', cp + ' 的' + (op === 'encrypt' ? '明文' : '密文') + '（第 1 个参数）');
          if (args[1]) give(args[1], 'key', cp + ' 的 key（第 2 个参数）');
          const cfg = args[2];
          if (cfg && cfg.isObjectExpression()) {
            for (const prop of cfg.get('properties') as unknown as NodePath[]) {
              if (prop.isObjectProperty() && (t.isIdentifier(prop.node.key, { name: 'iv' }) || t.isStringLiteral(prop.node.key, { value: 'iv' }))) give(prop.get('value') as unknown as NodePath, 'iv', cp + ' 的 iv（配置 iv）');
            }
          }
          giveResult(q, op === 'encrypt' ? 'encrypted' : 'decrypted', cp + ' 的结果（' + (op === 'encrypt' ? '密文' : '解密后的明文') + '）');
          nameFunction(q, m[1].toLowerCase() + cap(op), '函数体里调用 ' + cp + ' 并返回它的结果');
          return;
        }
        m = /^CryptoJS\.(Hmac)?(\w+)$/.exec(cp);
        if (m && HASHES.has(m[2])) {
          if (args[0]) give(args[0], 'message', cp + ' 的输入（第 1 个参数）');
          if (m[1] && args[1]) give(args[1], 'hmacKey', cp + ' 的密钥（第 2 个参数）');
          giveResult(q, m[1] ? 'hmac' : m[2].toLowerCase() + 'Hash', cp + ' 的结果');
          return;
        }
        if (cp === 'CryptoJS.PBKDF2') {
          if (args[0]) give(args[0], 'password', cp + ' 的口令（第 1 个参数）');
          if (args[1]) give(args[1], 'salt', cp + ' 的盐（第 2 个参数）');
          giveResult(q, 'derivedKey', cp + ' 的结果（派生出的密钥）');
        }
        return;
      }
      // JSEncrypt：实例由 new JSEncrypt() 建出
      const callee = q.node.callee;
      if (t.isMemberExpression(callee) && t.isIdentifier(callee.object) && !callee.computed && t.isIdentifier(callee.property)) {
        const ib = q.scope.getBinding(callee.object.name);
        const def = ib ? definition(ib) : null;
        if (!def || !def.isNewExpression() || !t.isIdentifier(def.node.callee, { name: 'JSEncrypt' }) || !globalRoot(def, 'JSEncrypt')) return;
        const meth = callee.property.name;
        if (ib) record(ib, 'rsa', 'new JSEncrypt() 的实例');
        if (meth === 'setPublicKey' && args[0]) give(args[0], 'publicKey', 'JSEncrypt.setPublicKey 的公钥');
        if (meth === 'setPrivateKey' && args[0]) give(args[0], 'privateKey', 'JSEncrypt.setPrivateKey 的私钥');
        if (CRYPT_METH.has(meth)) {
          const enc = meth.startsWith('encrypt'), what = 'JSEncrypt.' + meth;
          if (args[0]) give(args[0], enc ? 'plaintext' : 'ciphertext', what + ' 的' + (enc ? '明文' : '密文'));
          giveResult(q, enc ? 'encrypted' : 'decrypted', what + ' 的结果' + (enc ? '（RSA 密文）' : ''));
          nameRsa(q, enc, what);
        }
      }
    },
  } as any);
  rsaRoles();

  /**
   * 2026-12-18 用户：「如果加密是RSA，语义还原有没有把公钥还原成publicKey，私钥还原成privateKey？」——上面只认全局的 new JSEncrypt()。
   * 这里补上别的写法，只按库的方法名、参数位置起名：
   *   - JSEncrypt 不叫这个名字（webpack 里的 new o.default()）、实例放在 this 上：同一个实例上既设了密钥（setPublicKey / setPrivateKey）
   *     又加解密（encrypt / decrypt / encryptLong / decryptLong）才算；只有 encrypt 的对象、只设了密钥的对象都不算；
   *   - jsrsasign / jsbn 的 RSAKey：new RSAKey()，或同一个实例上 setPublic(n, e) 又 encrypt：模、指数；
   *   - jsrsasign 的 KEYUTIL.getKey(pem)：看之后在它上面做什么（加密、验签 → 公钥；解密、签名 → 私钥）；KJUR.crypto.Cipher.encrypt(明文, 公钥)、
   *     KJUR.crypto.Signature 的 init(密钥) 之后 sign() / verify()；
   *   - node-forge：pki.publicKeyFromPem / privateKeyFromPem、setRsaPublicKey / setRsaPrivateKey（pki.rsa.setPublicKey / setPrivateKey）；
   *   - crypto.subtle：importKey("spki") 公钥、"pkcs8" 私钥、"jwk" 按用途；encrypt / decrypt（RSA-OAEP）、sign / verify（RSA、ECDSA）里密钥的位置。
   * 同一个变量得到两个名字（既当公钥又当私钥）时照旧不起名。
   * 返回加解密结果的函数叫 rsaEncrypt / rsaDecrypt（nameRsa）
   */
  function rsaRoles(): void {
    /** 调用结果交给的变量：var x = C、x = C、var x = await C、C.then(function (x) { … }) */
    const giveTo = (call: NodePath, name: string, fact: string): void => {
      let tgt = resultTarget(call);
      const p = call.parentPath;
      if (!tgt && p?.isAwaitExpression()) {
        const pp = p.parentPath;
        if (pp?.isVariableDeclarator() && pp.node.init === p.node && t.isIdentifier(pp.node.id)) tgt = pp.get('id') as unknown as NodePath;
        else if (pp?.isAssignmentExpression({ operator: '=' }) && pp.node.right === p.node && t.isIdentifier(pp.node.left)) tgt = pp.get('left') as unknown as NodePath;
      } else if (!tgt && p?.isMemberExpression() && p.node.object === call.node && t.isIdentifier(p.node.property, { name: 'then' }) && p.parentPath?.isCallExpression() && p.parentPath.node.callee === p.node) {
        const f = p.parentPath.get('arguments.0') as unknown as NodePath;
        const ps = f?.isFunction() ? (f.get('params') as unknown as NodePath[]) : [];
        if (ps[0]?.isIdentifier()) tgt = ps[0];
      }
      if (!tgt) return;
      const b = tgt.scope.getBinding((tgt.node as t.Identifier).name);
      if (b) record(b, name, fact);
    };
    const parts = (args: NodePath[], n: number, what: string): void => args.slice(0, n).forEach((a, i) => give(a, KEY_PARTS[i][0], what + ' 的第 ' + (i + 1) + ' 个参数（' + KEY_PARTS[i][1] + '）'));
    /** rsa：看得出是 RSA（构造函数看不到、或是别的算法的，参数照常起名，函数不叫 rsaEncrypt） */
    const crypt = (u: { q: NodePath<t.CallExpression>; meth: string; args: NodePath[] }, what: string, rsa: boolean): void => {
      const enc = u.meth.startsWith('encrypt');
      if (u.args[0]) give(u.args[0], enc ? 'plaintext' : 'ciphertext', what + '.' + u.meth + ' 的' + (enc ? '明文' : '密文'));
      giveTo(u.q, enc ? 'encrypted' : 'decrypted', what + '.' + u.meth + ' 的结果');
      if (rsa) nameRsa(u.q, enc, what + '.' + u.meth);
    };
    const ids = new Map<Binding, number>();
    const idOf = (b: Binding): number => { let id = ids.get(b); if (id === undefined) { id = ids.size; ids.set(b, id); } return id; };
    /** 构造函数 X 的实例：function X() {…}、var X = function () {…}、X.prototype.m = function () {…}、X.prototype = { m() {…} } 里的 this 是同一类 */
    const ctorKey = (p: NodePath, n: t.Node): string | null => {
      if (t.isIdentifier(n)) { const b = p.scope.getBinding(n.name); return b ? 'c' + idOf(b) : 'cg:' + n.name; }
      const ns = namesOf(p, n);
      return ns ? 'cn:' + ns.join('.') : null;
    };
    /** X.prototype 的 X；不是 null */
    const protoOf = (n: t.Node | null | undefined): t.Node | null => (t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property, { name: 'prototype' }) ? n.object : null);
    /** this 按它所在的类、对象字面量、构造函数和它的 prototype 方法（方法之间共用一个实例），都不在的按所在的函数分开 */
    const owners = new Map<t.Node | string, number>();
    const thisOwner = (p: NodePath): number => {
      let fn: NodePath | null = p.getFunctionParent();
      while (fn?.isArrowFunctionExpression()) fn = fn.getFunctionParent();
      let o: t.Node | string = fn?.node ?? p.scope.getProgramParent().block;
      const fp = fn?.parentPath;
      const obj = fn?.isObjectMethod() ? fp : fn && fp?.isObjectProperty() && fp.parentPath?.isObjectExpression() ? fp.parentPath : null;
      if (fn?.isClassMethod() || fn?.isClassPrivateMethod()) o = fp!.parentPath!.node;
      else if (obj) {
        o = obj.node;
        // X.prototype = { init: function () {…}, run: function () {…} }
        const as = obj.parentPath;
        const x = as?.isAssignmentExpression({ operator: '=' }) && as.node.right === obj.node ? protoOf(as.node.left) : null;
        if (x) o = ctorKey(as!, x) ?? o;
      } else if (fp?.isAssignmentExpression({ operator: '=' }) && fp.node.right === fn!.node && t.isMemberExpression(fp.node.left)) {
        // X.prototype.run = function () {…}
        const x = protoOf(fp.node.left.object);
        if (x) o = ctorKey(fp, x) ?? o;
      } else if (fn?.isFunctionDeclaration() && fn.node.id) o = ctorKey(fp!, fn.node.id) ?? o;
      else if (fn?.isFunctionExpression() && fp?.isVariableDeclarator() && t.isIdentifier(fp.node.id)) o = ctorKey(fp, fp.node.id) ?? o;
      let id = owners.get(o);
      if (id === undefined) { id = owners.size; owners.set(o, id); }
      return id;
    };
    /** 实例的身份：变量按绑定，this.x / a.b 按根加属性名 */
    const recvKey = (r: NodePath): string | null => {
      const ns = namesOf(r, r.node);
      if (!ns) return null;
      let x: t.Node = r.node;
      while (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) x = x.object;
      if (t.isThisExpression(x)) return 'this' + thisOwner(r) + '.' + ns.slice(1).join('.');
      if (!t.isIdentifier(x)) return null;
      const b = r.scope.getBinding(x.name);
      if (!b) return 'g:' + x.name + (ns.length > 1 ? '.' + ns.slice(1).join('.') : '');
      const id = idOf(b);
      let rest = '';
      for (let y: t.Node = r.node; t.isMemberExpression(y) || t.isOptionalMemberExpression(y); y = y.object) rest = '.' + (t.isIdentifier(y.property) && !y.computed ? y.property.name : (y.property as t.StringLiteral).value) + rest;
      return 'b' + id + rest;
    };
    const GROUP = new Set([...CRYPT_METH, 'setPublicKey', 'setPrivateKey', 'setPublic', 'setPrivate', 'setPrivateEx', 'init', 'sign', 'verify', 'signString', 'verifyString']);
    const SINGLE = new Set(['getKeyPair', 'encryptedString', 'decryptedString', 'getKey', 'publicKeyFromPem', 'privateKeyFromPem', 'setRsaPublicKey', 'setRsaPrivateKey', 'setPublicKey', 'setPrivateKey', 'importKey', 'encrypt', 'decrypt', 'sign', 'verify']);
    const lastProp = (n: any): string | null => {
      const c = n.callee;
      if (!c || (c.type !== 'MemberExpression' && c.type !== 'OptionalMemberExpression')) return null;
      return !c.computed && c.property.type === 'Identifier' ? c.property.name : c.property.type === 'StringLiteral' ? c.property.value : null;
    };
    type Use = { q: NodePath<t.CallExpression>; meth: string; args: NodePath[] };
    const groups = new Map<string, { recv: NodePath; uses: Use[] }>();
    const singles: (Use & { ns: string[] })[] = [];
    /** 解析出密钥接着就用、没有放进变量的：forge.pki.publicKeyFromPem(pem).encrypt(s) */
    const chained: { recv: NodePath; u: Use }[] = [];
    /** RSA.js：全局函数 encryptedString(key, s) / decryptedString(key, s)、new RSAKeyPair(e, d, n) */
    const RSAJS_FN = new Set(['encryptedString', 'decryptedString']);
    const rsaJs: { q: NodePath; kind: 'pair' | 'encryptedString' | 'decryptedString'; args: NodePath[]; what: string }[] = [];
    const bareName = (n: any): string | null => (n.callee?.type === 'Identifier' ? n.callee.name : null);
    traverseWhere(ast, (n) => (n.type === 'CallExpression' && (GROUP.has(lastProp(n) ?? '') || SINGLE.has(lastProp(n) ?? '') || RSAJS_FN.has(bareName(n) ?? ''))) || (n.type === 'NewExpression' && (bareName(n) === 'RSAKeyPair' || lastProp(n) === 'RSAKeyPair')), {
      NewExpression(q: NodePath<t.NewExpression>) {
        if (bareName(q.node) === 'RSAKeyPair' || lastProp(q.node) === 'RSAKeyPair') rsaJs.push({ q, kind: 'pair', args: q.get('arguments') as unknown as NodePath[], what: 'new RSAKeyPair' });
      },
      CallExpression(q: NodePath<t.CallExpression>) {
        const bare = bareName(q.node);
        // 全局的（RSA.js 本身放在脚本顶层）或同名的两个参数的函数（打包进模块里的 RSA.js）
        if (bare && RSAJS_FN.has(bare)) {
          const b = q.scope.getBinding(bare);
          if (!b || b.scope.path.isProgram() || (b.path.isFunctionDeclaration() && b.path.node.params.length === 2)) rsaJs.push({ q, kind: bare as 'encryptedString' | 'decryptedString', args: q.get('arguments') as unknown as NodePath[], what: bare });
          return;
        }
        const meth = lastProp(q.node);
        if (!meth) return;
        const args = q.get('arguments') as unknown as NodePath[];
        if (GROUP.has(meth)) {
          const recv = q.get('callee.object') as unknown as NodePath;
          const k = recvKey(recv);
          if (!k && CRYPT_METH.has(meth) && recv.isCallExpression()) chained.push({ recv, u: { q, meth, args } });
          if (k) { let g = groups.get(k); if (!g) { g = { recv, uses: [] }; groups.set(k, g); } g.uses.push({ q, meth, args }); }
        }
        if (SINGLE.has(meth)) { const ns = namesOf(q, q.node.callee); if (ns && ns.length >= 2) singles.push({ q, meth, args, ns }); }
      },
    } as any);

    for (const s of singles) {
      const { q, args, ns } = s;
      const is = (...tail: string[]): boolean => endsWith(ns, tail);
      const m = s.meth;
      // 2026-12-25：打包进 webpack 的（o.encryptedString(key, s)、o.default.getKeyPair(e, "", n)）前面不叫 RSAUtils，按方法名和参数认
      const lib = is('RSAUtils', m) ? 'RSAUtils.' : '';
      if (m === 'getKeyPair' && (lib || (args.length >= 3 && t.isStringLiteral(args[1].node, { value: '' })))) rsaJs.push({ q, kind: 'pair', args, what: lib + m });
      else if (RSAJS_FN.has(m) && (lib || args.length >= 2)) rsaJs.push({ q, kind: m as 'encryptedString' | 'decryptedString', args, what: lib + m });
      else if (is('crypto', 'Cipher', 'encrypt') || is('crypto', 'Cipher', 'decrypt')) {
        // jsrsasign：KJUR.crypto.Cipher.encrypt(明文, 公钥, 算法) / decrypt(密文, 私钥, 算法)
        const enc = m === 'encrypt';
        const w = 'KJUR.crypto.Cipher.' + m;
        if (args[0]) give(args[0], enc ? 'plaintext' : 'ciphertext', w + ' 的' + (enc ? '明文' : '密文') + '（第 1 个参数）');
        if (args[1]) give(args[1], enc ? 'publicKey' : 'privateKey', w + ' 的' + (enc ? '公钥' : '私钥') + '（第 2 个参数）');
        giveTo(q, enc ? 'encrypted' : 'decrypted', w + ' 的结果');
        // 第 3 个参数是算法：RSA、RSAOAEP……；新版也收 aes256-CBC
        const alg = q.node.arguments[2];
        if (!t.isStringLiteral(alg) || /^RSA/i.test(alg.value)) nameRsa(q, enc, w);
      } else if (is('pki', 'publicKeyFromPem') || is('pki', 'privateKeyFromPem')) {
        const role: KeyRole = m === 'publicKeyFromPem' ? 'publicKey' : 'privateKey';
        if (!keyOk(args[0], role)) continue;
        giveTo(q, role, 'forge.pki.' + m + ' 解析出的' + KEY_ZH[role]);
        if (args[0]) give(args[0], role + 'Pem', sourceFact('forge.pki.' + m, role, 'Pem'));
      } else if (is('pki', 'setRsaPublicKey') || is('pki', 'rsa', 'setPublicKey')) {
        giveTo(q, 'publicKey', 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.') + ' 建出的公钥');
        parts(args, 2, 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.'));
      } else if (is('pki', 'setRsaPrivateKey') || is('pki', 'rsa', 'setPrivateKey')) {
        giveTo(q, 'privateKey', 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.') + ' 建出的私钥');
        parts(args, 8, 'forge.pki.' + ns.slice(ns.indexOf('pki') + 1).join('.'));
      } else if (is('crypto', 'subtle', 'importKey')) {
        const r = importRole(q);
        if (!r) continue;
        const fmt = (q.node.arguments[0] as t.StringLiteral).value;
        giveTo(q, r.role, 'crypto.subtle.importKey 导入的' + KEY_ZH[r.role] + '（格式 ' + fmt + '）');
        if (args[1]) give(args[1], r.role + r.suffix, sourceFact('crypto.subtle.importKey', r.role, r.suffix));
      } else if (is('crypto', 'subtle', m)) {
        const alg = algName(q.node.arguments[0] as t.Node) ?? '';
        const w = 'crypto.subtle.' + m + '（' + alg + '）';
        if ((m === 'encrypt' || m === 'decrypt') && /^RSA-OAEP$/i.test(alg)) {
          const enc = m === 'encrypt';
          if (args[1]) give(args[1], enc ? 'publicKey' : 'privateKey', w + ' 的' + (enc ? '公钥' : '私钥') + '（第 2 个参数）');
          if (args[2]) give(args[2], enc ? 'plaintext' : 'ciphertext', w + ' 的' + (enc ? '明文' : '密文') + '（第 3 个参数）');
          giveTo(q, enc ? 'encrypted' : 'decrypted', w + ' 的结果');
          nameRsa(q, enc, w);
        } else if ((m === 'sign' || m === 'verify') && /^(RSASSA-PKCS1-v1_5|RSA-PSS|ECDSA)$/i.test(alg)) {
          if (m === 'sign') {
            if (args[1]) give(args[1], 'privateKey', w + ' 的私钥（第 2 个参数）');
            if (args[2]) give(args[2], 'message', w + ' 签名的数据（第 3 个参数）');
            giveTo(q, 'signature', w + ' 的结果（签名）');
          } else {
            if (args[1]) give(args[1], 'publicKey', w + ' 的公钥（第 2 个参数）');
            if (args[2]) give(args[2], 'signature', w + ' 的签名（第 3 个参数）');
            if (args[3]) give(args[3], 'message', w + ' 验签的数据（第 4 个参数）');
          }
        }
      }
    }

    // RSA.js（Dave Shapiro）与 security.js 的 RSAUtils：new RSAKeyPair(加密指数, 解密指数, 模)、RSAUtils.getKeyPair(同样的顺序)；
    // encryptedString(key, 明文) 用 key 里的 e（公钥），decryptedString(key, 密文) 用 d（私钥）
    for (const x of rsaJs) {
      const { q, args, what } = x;
      if (x.kind === 'pair') {
        const pubOnly = t.isStringLiteral(args[1]?.node, { value: '' });
        if (args[0]) give(args[0], 'publicExponent', what + ' 的第 1 个参数（加密指数 e）');
        if (args[1] && !pubOnly) give(args[1], 'privateExponent', what + ' 的第 2 个参数（解密指数 d）');
        if (args[2]) give(args[2], 'modulus', what + ' 的第 3 个参数（模 n）');
        if (pubOnly) giveTo(q, 'publicKey', what + ' 建出的公钥（解密指数是空的）');
      } else {
        const enc = x.kind === 'encryptedString';
        if (args[0]) give(args[0], enc ? 'publicKey' : 'privateKey', what + ' 的第 1 个参数（' + (enc ? '公钥' : '私钥') + '）');
        if (args[1]) give(args[1], enc ? 'plaintext' : 'ciphertext', what + ' 的第 2 个参数（' + (enc ? '明文' : '密文') + '）');
        giveTo(q, enc ? 'encrypted' : 'decrypted', what + ' 的结果');
        nameRsa(q, enc, what);
      }
    }

    for (const { recv, u } of chained) {
      const ks = keySource(recv), role: KeyRole = u.meth.startsWith('encrypt') ? 'publicKey' : 'privateKey';
      if (!ks || (ks.role !== null && ks.role !== role) || !keyOk(recv, role, true)) continue;
      give(recv, role, ks.what + ' 解析出的' + KEY_ZH[role]);
      crypt(u, KEY_ZH[role] + '对象', true);
    }

    for (const { recv, uses } of groups.values()) {
      const ms = new Set(uses.map((u) => u.meth));
      const rb = recv.isIdentifier() ? recv.scope.getBinding(recv.node.name) : undefined;
      let def = rb ? definition(rb) : null;
      if (def?.isAwaitExpression()) def = def.get('argument') as unknown as NodePath;
      const made = def?.isNewExpression() ? namesOf(def, def.node.callee) ?? [] : null;
      // 上面按全局的 new JSEncrypt() 起过名的：不再起一遍
      if (made && made.length === 1 && made[0] === 'JSEncrypt' && globalRoot(def!, 'JSEncrypt')) continue;
      if ((ms.has('setPublicKey') || ms.has('setPrivateKey')) && [...CRYPT_METH].some((x) => ms.has(x))) {
        const why = '（同一个实例上设了密钥又加解密，JSEncrypt 的用法）';
        for (const u of uses) {
          if ((u.meth === 'setPublicKey' || u.meth === 'setPrivateKey') && u.args[0]) give(u.args[0], u.meth === 'setPublicKey' ? 'publicKey' : 'privateKey', u.meth + ' 的' + (u.meth === 'setPublicKey' ? '公钥' : '私钥') + why);
          if (CRYPT_METH.has(u.meth)) crypt(u, 'JSEncrypt', !!made && !otherAlgo(made));
        }
        if (rb && made && !otherAlgo(made)) record(rb, 'rsa', 'new 出来的实例' + why);
        continue;
      }
      if ((made && made[made.length - 1] === 'RSAKey') || (made && !otherAlgo(made) && uses.some((u) => u.meth === 'setPublic' && u.args.length === 2) && ms.has('encrypt'))) {
        for (const u of uses) {
          if (u.meth === 'setPublic') parts(u.args, 2, 'RSAKey.setPublic');
          if (u.meth === 'setPrivate') parts(u.args, 3, 'RSAKey.setPrivate');
          if (u.meth === 'setPrivateEx') parts(u.args, 8, 'RSAKey.setPrivateEx');
          if (u.meth === 'encrypt' || u.meth === 'decrypt') crypt(u, 'RSAKey', true);
        }
        if (rb && made) record(rb, 'rsa', made[made.length - 1] === 'RSAKey' ? 'new RSAKey() 的实例' : 'new 出来的实例（同一个实例上 setPublic(n, e) 又 encrypt，RSAKey 的用法）');
        continue;
      }
      // 由解析函数得到的密钥对象（KEYUTIL.getKey、forge.pki.publicKeyFromPem……）：看在它上面做什么
      const ks = def ? keySource(def) : null;
      if (ks) {
        const pub = uses.some((u) => ['encrypt', 'verify', 'verifyString'].includes(u.meth));
        const pri = uses.some((u) => ['decrypt', 'sign', 'signString'].includes(u.meth));
        if (pub === pri) continue;
        const role: KeyRole = pub ? 'publicKey' : 'privateKey';
        if ((ks.role !== null && ks.role !== role) || !keyOk(recv, role, true)) continue;
        // 解析函数自己定了是公钥还是私钥的，上面按那次调用起过名；KEYUTIL.getKey 这样看不出的，按这里的用法起名（连解析前的文本）
        if (ks.role === null) give(recv, role, ks.what + ' 解析出的' + KEY_ZH[role] + '（之后用它' + (pub ? '加密或验签' : '解密或签名') + '）');
        else if (ks.suffix === 'Hex') give(recv, role, ks.what + ' 解析出的' + KEY_ZH[role] + '（第 3 个参数写明了）');
        for (const u of uses) if (u.meth === 'encrypt' || u.meth === 'decrypt') crypt(u, KEY_ZH[role] + '对象', true);
        continue;
      }
      // jsrsasign 的签名对象：new KJUR.crypto.Signature(…)，init(密钥) 之后 sign() → 私钥，verify(…) → 公钥
      if (made && endsWith(made, ['crypto', 'Signature']) && ms.has('init') && ms.has('sign') !== ms.has('verify')) {
        const role: KeyRole = ms.has('sign') ? 'privateKey' : 'publicKey';
        for (const u of uses) if (u.meth === 'init' && u.args[0]) give(u.args[0], role, 'KJUR.crypto.Signature 的 init 传入的' + KEY_ZH[role] + '（之后' + (role === 'privateKey' ? '签名' : '验签') + '）');
      }
    }
  }

  // 已经按加解密起了名的函数不再按摘要起
  const ciphers = new Set(got.keys()), digests = new Set<Binding>();
  nameDigestFunctions(ast, constants, { bindingOf, returning, lastName, converts: (n) => CONVERT.test(n), record: (b, name, fact) => { if (!ciphers.has(b)) { record(b, name, fact); digests.add(b); } } });

  const isFn = (b: Binding): boolean => (b.path.isFunctionDeclaration() && b.constantViolations.length === 0) || !!definition(b)?.isFunction();
  const out: ApiRoleItem[] = [];
  for (const [b, e] of got) {
    if (e.names.size !== 1 || typeof b.identifier.start !== 'number') continue;
    const o = toOriginal(b.identifier.start);
    if (!o.exact) continue;
    out.push({ declStart: o.offset, original: b.identifier.name, name: [...e.names][0], facts: e.facts.slice(0, 3), constant: isFixedBinding(b), ...(isFn(b) ? { fn: true as const } : {}), ...(digests.has(b) ? { digest: true as const } : {}) });
  }
  return out.sort((a, b) => a.declStart - b.declStart);
}
