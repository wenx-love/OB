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

export interface ApiRoleItem {
  /** 声明在原文里的偏移 */
  declStart: number;
  original: string;
  name: string;
  facts: string[];
  /** 定值：从未重新赋值（且不是脚本顶层的全局属性）——断点时读到一次，整个页面期间都成立 */
  constant: boolean;
}

const CIPHERS = new Set(['AES', 'DES', 'TripleDES', 'RC4', 'Rabbit', 'RabbitLegacy', 'SM4']);
const HASHES = new Set(['MD5', 'SHA1', 'SHA224', 'SHA256', 'SHA384', 'SHA512', 'SHA3', 'RIPEMD160']);
/** 编码转换：parse 把文本变成 WordArray，名字加后缀；stringify 反过来去掉后缀 */
const ENC_SUFFIX: Record<string, string> = { Utf8: 'Text', Latin1: 'Text', Utf16: 'Text', Utf16LE: 'Text', Hex: 'Hex', Base64: 'Base64', Base64url: 'Base64url' };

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
 * ast：还原视图的派生 AST；toOriginal：派生偏移 → 原文偏移（只用 exact 的）。
 */
export function apiRoleNames(ast: File, toOriginal: (d: number) => { offset: number; exact: boolean }): ApiRoleItem[] {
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
      const init = b.path.get('init') as NodePath;
      if (init.node && b.constantViolations.length === 0) return init;
      if (!init.node && b.constantViolations.length === 1) {
        const v = b.constantViolations[0];
        if (v.isAssignmentExpression({ operator: '=' })) return v.get('right') as NodePath;
      }
    }
    return null;
  };

  /** 把角色 role 给表达式 path：变量直接起名并沿定义追下去；编码转换按后缀换名字继续追 */
  const give = (path: NodePath, role: string, fact: string, depth = 0, seen = new Set<Binding>()): void => {
    if (depth > 8 || !path.node) return;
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
    if (path.isCallExpression()) {
      const cp = pathOf(path.node.callee);
      const root = rootOf(path.node.callee);
      if (!cp || !root || root.name !== 'CryptoJS' || !globalRoot(path, 'CryptoJS')) return;
      const arg0 = path.get('arguments.0') as NodePath;
      let m = /^CryptoJS\.enc\.(\w+)\.parse$/.exec(cp);
      // plaintext / ciphertext 本身以 text 结尾：转换前的文本叫 plaintextStr，不叫 plaintextText
      if (m && ENC_SUFFIX[m[1]]) { give(arg0, role + (ENC_SUFFIX[m[1]] === 'Text' && /text$/i.test(role) ? 'Str' : ENC_SUFFIX[m[1]]), fact + ' 经 ' + cp + ' 转换前的' + (ENC_SUFFIX[m[1]] === 'Text' ? '文本' : ' ' + m[1] + ' 串'), depth + 1, seen); return; }
      m = /^CryptoJS\.enc\.(\w+)\.stringify$/.exec(cp);
      if (m && ENC_SUFFIX[m[1]]) { const suf = ENC_SUFFIX[m[1]]; give(arg0, role.endsWith(suf) ? role.slice(0, -suf.length) : role, fact, depth + 1, seen); return; }
      if (cp === 'CryptoJS.lib.CipherParams.create' && role === 'ciphertext') {
        const obj = arg0;
        if (obj && obj.isObjectExpression()) {
          for (const prop of obj.get('properties') as NodePath[]) {
            if (!prop.isObjectProperty()) continue;
            const k = t.isIdentifier(prop.node.key) ? prop.node.key.name : t.isStringLiteral(prop.node.key) ? prop.node.key.value : '';
            if (k === 'ciphertext' || k === 'iv' || k === 'key' || k === 'salt') give(prop.get('value') as NodePath, k, fact.replace(/ 的[^的]*$/, '') + ' 的' + (k === 'ciphertext' ? '密文' : ' ' + k) + '（CipherParams 里的 ' + k + '）', depth + 1, seen);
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
    if (p?.isVariableDeclarator() && p.node.init === c.node && t.isIdentifier(p.node.id)) return p.get('id') as NodePath;
    if (p?.isAssignmentExpression({ operator: '=' }) && p.node.right === c.node && t.isIdentifier(p.node.left)) return p.get('left') as NodePath;
    return null;
  };
  const giveResult = (call: NodePath, name: string, fact: string) => {
    const tgt = resultTarget(call);
    if (!tgt) return;
    const b = tgt.scope.getBinding((tgt.node as t.Identifier).name);
    if (b) record(b, name, fact);
  };

  /** 只包着一次加解密、并返回它结果的函数：aesDecrypt 之类 */
  const nameFunction = (call: NodePath, fname: string, fact: string) => {
    const fn = call.getFunctionParent();
    if (!fn) return;
    const body = fn.node.body;
    if (!t.isBlockStatement(body)) return;
    const ret = body.body[body.body.length - 1];
    if (!t.isReturnStatement(ret) || !ret.argument) return;
    let r: t.Node = ret.argument;
    if (t.isCallExpression(r) && t.isMemberExpression(r.callee) && t.isIdentifier(r.callee.property, { name: 'toString' })) r = r.callee.object;
    const tgt = resultTarget(call);
    const returnsIt = r === call.node || (tgt && t.isIdentifier(r) && t.isIdentifier(tgt.node) && r.name === tgt.node.name);
    if (!returnsIt) return;
    let b: Binding | undefined;
    const p = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) b = fn.scope.parent?.getBinding(fn.node.id.name);
    else if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) b = p.scope.getBinding(p.node.id.name);
    else if (p?.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(p.node.left)) {
      const bb = p.scope.getBinding(p.node.left.name);
      if (bb && definition(bb)?.node === fn.node) b = bb;
    }
    if (b) record(b, fname, fact);
  };

  const jsencrypt = someNode(ast, (n) => n.type === 'Identifier' && n.name === 'JSEncrypt');
  traverseWhere(ast, (n) => n.type === 'CallExpression' && t.isMemberExpression(n.callee) && (jsencrypt || rootOf(n.callee)?.name === 'CryptoJS'), {
    CallExpression(q: NodePath<t.CallExpression>) {
      const cp = pathOf(q.node.callee);
      if (!cp) return;
      const root = rootOf(q.node.callee);
      if (!root) return;
      const args = q.get('arguments') as NodePath[];
      if (root.name === 'CryptoJS' && globalRoot(q, 'CryptoJS')) {
        let m = /^CryptoJS\.(\w+)\.(encrypt|decrypt)$/.exec(cp);
        if (m && CIPHERS.has(m[1])) {
          const op = m[2];
          if (args[0]) give(args[0], op === 'encrypt' ? 'plaintext' : 'ciphertext', cp + ' 的' + (op === 'encrypt' ? '明文' : '密文') + '（第 1 个参数）');
          if (args[1]) give(args[1], 'key', cp + ' 的 key（第 2 个参数）');
          const cfg = args[2];
          if (cfg && cfg.isObjectExpression()) {
            for (const prop of cfg.get('properties') as NodePath[]) {
              if (prop.isObjectProperty() && (t.isIdentifier(prop.node.key, { name: 'iv' }) || t.isStringLiteral(prop.node.key, { value: 'iv' }))) give(prop.get('value') as NodePath, 'iv', cp + ' 的 iv（配置 iv）');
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
        if (meth === 'encrypt') { if (args[0]) give(args[0], 'plaintext', 'JSEncrypt.encrypt 的明文'); giveResult(q, 'encrypted', 'JSEncrypt.encrypt 的结果（RSA 密文）'); }
        if (meth === 'decrypt') { if (args[0]) give(args[0], 'ciphertext', 'JSEncrypt.decrypt 的密文'); giveResult(q, 'decrypted', 'JSEncrypt.decrypt 的结果'); }
      }
    },
  } as any);

  const out: ApiRoleItem[] = [];
  for (const [b, e] of got) {
    if (e.names.size !== 1 || typeof b.identifier.start !== 'number') continue;
    const o = toOriginal(b.identifier.start);
    if (!o.exact) continue;
    out.push({ declStart: o.offset, original: b.identifier.name, name: [...e.names][0], facts: e.facts.slice(0, 3), constant: isFixedBinding(b) });
  }
  return out.sort((a, b) => a.declStart - b.declStart);
}
