/**
 * 写死的 key、iv、盐、公钥：声明里就是字面量，使用的地方直接写出来。
 * 2026-12-24 用户（mashangpa 第 7 题 AES.decrypt(x, kkkk, {iv: iiii})）：「iv 和 key 不是不变的吗？为什么没有直接显示？」
 *   - let k = CryptoJS.enc.Utf8.parse("…")：得到的是对象，可能被改写，只在每一处都只是读它时换（声明和使用在同一个函数里的留着名字）；
 *   - const KEY = "…"：只换用在加密库参数里的（enc.*.parse(KEY)、AES.encrypt(_, KEY)、{ iv: IV }、setPublicKey(KEY)……），别处的字符串不动。
 * 声明保留。名字有没有被改写、读取时赋值是不是已经执行过，按 name-stability.ts 判断；只差「看不清」的，列在 checks 里到页面核对此刻的值
 */
import * as t from '@babel/types';
import type { Binding, NodePath, Scope } from '@babel/traverse';
import type { ImplicitGlobalAssignment } from '../dead-decoder.js';
import { walk } from '../quick-walk.js';
import { global, identity, keyOf, nameStability, type Init, type Member } from './name-stability.js';
import { isWriteContext } from './read-only-objects.js';

/** 要到页面里核对的一条：id 此刻的值是不是 text（enc 有值时，是按这个编码解析 text 得到的 WordArray） */
export type MaterialCheck = { id: t.Identifier; enc: string | null; text: string };
export type MaterialApplied = { id: t.Identifier; init: Init; global: boolean; checked: boolean; reads: { node: t.Identifier; value: t.Expression }[] };

const ENCODERS = new Set(['Utf8', 'Latin1', 'Utf16', 'Utf16LE', 'Hex', 'Base64', 'Base64url']);
const CIPHERS = new Set(['AES', 'DES', 'TripleDES', 'RC4', 'RC4Drop', 'Rabbit', 'RabbitLegacy', 'Blowfish', 'SM4', 'sm4']);
const DIGEST = /^(?:Hmac)?(?:MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160|SM3)$/;

const isMember = (n: t.Node | null | undefined): n is t.MemberExpression => t.isMemberExpression(n);
/** 一次调用的函数名和它前面那一级：CryptoJS.AES.encrypt → ['AES', 'encrypt'] */
function calleeTail(callee: t.Node): [string | null, string | null] {
  if (t.isIdentifier(callee)) return [null, callee.name];
  return isMember(callee) ? [isMember(callee.object) ? keyOf(callee.object) : t.isIdentifier(callee.object) ? callee.object.name : null, keyOf(callee)] : [null, null];
}

/** NS.enc.Utf8.parse(x)。NS 是一个名字，或 webpack 引入模块的写法 r()、r.a、r.default */
function encoded(n: t.Node | null | undefined): { root: t.Identifier; plain: boolean; enc: string; arg: t.Node } | null {
  if (!t.isCallExpression(n) || n.arguments.length !== 1 || !isMember(n.callee) || keyOf(n.callee) !== 'parse' || !isMember(n.callee.object)) return null;
  const enc = keyOf(n.callee.object), holder = n.callee.object.object;
  if (!enc || !ENCODERS.has(enc) || !isMember(holder) || keyOf(holder) !== 'enc') return null;
  const ns = holder.object;
  const root = t.isCallExpression(ns) && !ns.arguments.length ? ns.callee : isMember(ns) && ['a', 'default'].includes(keyOf(ns) ?? '') ? ns.object : ns;
  return t.isIdentifier(root) ? { root, plain: root === ns, enc, arg: n.arguments[0] } : null;
}

/** 这次调用的第 i 个参数是加密库收 key、口令、盐、公钥的位置 */
function materialArg(call: t.CallExpression, i: number): boolean {
  const [holder, fn] = calleeTail(call.callee);
  if (!fn) return false;
  if (fn === 'parse') return i === 0 && ENCODERS.has(holder ?? '');
  if (fn === 'encrypt' || fn === 'decrypt') return i === 1 && CIPHERS.has(holder ?? '');
  if (fn === 'PBKDF2' || fn === 'EvpKDF') return i < 2;
  if (fn === 'setPublicKey' || fn === 'setPrivateKey') return i === 0;
  if (fn === 'doEncrypt' || fn === 'doDecrypt' || fn === 'doSignature') return i === 1;
  return i === 1 && fn.startsWith('Hmac') && DIGEST.test(fn);
}
const propName = (p: t.ObjectProperty): string | null => (!p.computed && t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) ? p.key.value : null);

/** 只读；看不清（交给了内容未知的函数）；改写了它（或者拿它比较是不是同一个对象） */
type Use = 'read' | 'unknown' | 'write';
const worst = (a: Use, b: Use): Use => (a === 'write' || b === 'write' ? 'write' : a === 'unknown' || b === 'unknown' ? 'unknown' : 'read');

/** 对象（WordArray）在 p 这个位置怎么被用：沿变量、对象字面量、本脚本的函数参数追下去 */
function useOf(p: NodePath, seen: Set<Binding>, depth = 0): Use {
  const up = p.parentPath, n = p.node;
  if (!up || depth > 12) return 'unknown';
  const flow = (): Use => useOf(up, seen, depth + 1);
  const into = (b: Binding | undefined): Use => {
    if (!b) return 'unknown';
    if (seen.has(b)) return 'read';
    seen.add(b);
    return b.referencePaths.reduce<Use>((r, x) => (r === 'write' ? r : worst(r, useOf(x, seen, depth + 1))), 'read');
  };
  if (up.isMemberExpression() || up.isOptionalMemberExpression()) {
    if (up.node.object !== n) return 'read'; // obj[k]：按字符串用
    if (isWriteContext(up)) return 'write';
    const call = up.parentPath;
    if ((call?.isCallExpression() || call?.isOptionalCallExpression()) && call.node.callee === up.node) return ['toString', 'clone', 'slice', 'join'].includes(keyOf(up.node) ?? '') ? 'read' : ['concat', 'clamp', 'push', 'splice', 'fill', 'sort', 'reverse'].includes(keyOf(up.node) ?? '') ? 'write' : 'unknown';
    return flow();
  }
  // 比较的是不是同一个对象：换成新建的就不相等了
  if (up.isBinaryExpression() && /^[!=]==?$|^instanceof$/.test(up.node.operator)) return 'write';
  if (up.isExpressionStatement() || up.isBinaryExpression() || up.isTemplateLiteral() || (up.isUnaryExpression() && up.node.operator !== 'delete')) return 'read';
  if ((up.isIfStatement() || up.isWhileStatement() || up.isConditionalExpression()) && up.node.test === n) return 'read';
  if (up.isSequenceExpression()) return up.node.expressions.at(-1) === n ? flow() : 'read';
  if (up.isLogicalExpression() || up.isConditionalExpression() || up.isObjectExpression() || up.isArrayExpression()) return flow();
  if (up.isObjectProperty()) return up.node.value === n && up.parentPath.isObjectExpression() ? useOf(up.parentPath, seen, depth + 1) : 'unknown';
  if (up.isVariableDeclarator()) return t.isIdentifier(up.node.id) ? into(up.scope.getBinding(up.node.id.name)) : 'unknown';
  if (up.isAssignmentExpression({ operator: '=' }) && up.node.right === n) return t.isIdentifier(up.node.left) ? worst(into(up.scope.getBinding(up.node.left.name)), flow()) : 'unknown';
  if (up.isCallExpression() && up.node.callee !== n) {
    const i = up.node.arguments.indexOf(n as t.Expression), [holder, fn] = calleeTail(up.node.callee);
    // 加密库自己不改写传进去的 key、iv、配置
    if (fn && (((fn === 'encrypt' || fn === 'decrypt') && CIPHERS.has(holder ?? '')) || (holder && (DIGEST.test(fn) || fn === 'PBKDF2' || fn === 'EvpKDF')) || (fn === 'stringify' && (holder === 'JSON' || ENCODERS.has(holder ?? ''))) || (!holder && fn === 'String' && !up.scope.getBinding(fn)))) return 'read';
    if (holder === 'console') return 'read';
    // 本脚本里的函数：看那个形参怎么用
    const b = t.isIdentifier(up.node.callee) ? up.scope.getBinding(up.node.callee.name) : undefined;
    const f = !b?.constant ? null : b.path.isFunctionDeclaration() ? b.path : b.path.isVariableDeclarator() ? b.path.get('init') as unknown as NodePath : null;
    if (!f?.isFunction() || up.node.arguments.slice(0, i + 1).some((a) => t.isSpreadElement(a))) return 'unknown';
    const param = f.node.params[i];
    let usesArguments = false;
    t.traverseFast(f.node, (x) => { if (t.isIdentifier(x, { name: 'arguments' })) usesArguments = true; });
    if (usesArguments || f.node.params.slice(0, i + 1).some((x) => t.isRestElement(x))) return 'unknown';
    return !param ? 'read' : t.isIdentifier(param) ? into(f.scope.getBinding(param.name)) : 'unknown';
  }
  return 'unknown';
}

export function inlineFixedMaterial(ast: t.File, globals: ImplicitGlobalAssignment[], holds: (c: MaterialCheck) => boolean = () => false) {
  const applied: MaterialApplied[] = [], held: { id: t.Identifier; why: string }[] = [], checks: MaterialCheck[] = [];
  const done = { applied, held, checks };
  const objects = new Set<string>(), texts = new Set<string>(), slots = new Set<string>(), roots = new Set<string>();
  let patched = false;
  walk(ast, (n) => {
    if (t.isCallExpression(n)) n.arguments.forEach((a, i) => { if (t.isIdentifier(a) && materialArg(n, i)) slots.add(a.name); });
    else if (t.isObjectProperty(n)) { if (t.isIdentifier(n.value) && propName(n) === 'iv') slots.add(n.value.name); }
    const id = t.isVariableDeclarator(n) ? n.id : t.isAssignmentExpression(n, { operator: '=' }) ? n.left : null;
    const value = t.isVariableDeclarator(n) ? n.init : t.isAssignmentExpression(n) ? n.right : null;
    // CryptoJS.enc.Utf8.parse = …：脚本换掉了库的方法
    if (isMember(id) && keyOf(id) === 'parse' && isMember(id.object) && ENCODERS.has(keyOf(id.object) ?? '')) patched = true;
    if (!t.isIdentifier(id)) return;
    const e = encoded(value);
    if (e) { objects.add(id.name); roots.add(e.root.name); } else if (t.isStringLiteral(value) && value.value) texts.add(id.name);
  });
  const names = new Set([...objects, ...[...texts].filter((x) => slots.has(x))]);
  if (!names.size) return done;

  const found: (Member & { path: NodePath<Init>; scope: Scope; afterRotation: boolean })[] = [];
  const st = nameStability(ast, globals, names, roots, (m) => { if (!m.inner) found.push(m); });
  const valueOf = (m: Member): t.Node | null | undefined => (t.isVariableDeclarator(m.init) ? m.init.init : m.init.right);
  // 先换字符串：enc.Utf8.parse(KEY) 换成 enc.Utf8.parse("…") 以后，它自己才是写死的
  for (const wantText of [true, false]) for (const m of found) {
    const value = valueOf(m), e = wantText ? null : encoded(value);
    const text = wantText ? value : e?.arg;
    if (!t.isStringLiteral(text)) continue;
    const order = st.orderOf(m.body), at = order.index.get(m.init);
    const reads = (st.refs.get(m.symbol) ?? []).filter((r) => {
      const up = r.parentPath;
      // 声明就在同一个函数里：值就在上面，名字（key、iv）也认得出，不再写一遍
      if (e) return !up?.isUnaryExpression() && (global(m.symbol) || r.getFunctionParent()?.node !== m.path.getFunctionParent()?.node);
      return up?.isCallExpression() ? materialArg(up.node, up.node.arguments.indexOf(r.node)) : !!up?.isObjectProperty() && up.node.value === r.node && propName(up.node) === 'iv';
    });
    if (at === undefined || !reads.length) continue;
    const name = m.id.name, hold = (why: string): void => { held.push({ id: m.id, why }); };
    const why = st.rewritten(m.symbol, m), out = st.outside(m.symbol, name);
    if (why || (out && !out.open)) { hold(why ?? out!.reason); continue; }
    let doubt = out?.reason;
    const rootSymbol = e ? identity(m.scope, e.root.name) : null;
    if (e && rootSymbol) {
      if (patched || st.rewritten(rootSymbol) || st.setOnHost(rootSymbol) || (!e.plain && (typeof rootSymbol === 'string' || !rootSymbol.constant))) { hold(e.root.name + ' 的编码方法可能被换掉'); continue; }
      const seen = new Set<Binding>();
      const use = (st.refs.get(m.symbol) ?? []).reduce<Use>((r, x) => worst(r, useOf(x, seen)), 'read');
      if (use === 'write') { hold(name + ' 的内容被改写，或者拿它比较是不是同一个对象'); continue; }
      if (use === 'unknown') {
        // 没有直接用在加密调用里的，不为它去页面里核对
        if (!slots.has(name)) { hold(name + ' 交给了内容看不清的代码，可能被改写'); continue; }
        doubt ??= name + ' 交给了内容看不清的代码，可能被改写';
      }
    }
    const ok = reads.filter((r) => {
      if (rootSymbol && identity(r.scope, e!.root.name) !== rootSymbol) return false;
      const when = st.ready(r, order, at, m.afterRotation ? at - 1 : -1);
      if (typeof when === 'string') doubt ??= when;
      return !!when;
    });
    if (!ok.length) { hold(name + ' 可能在赋值前读取'); continue; }
    if (doubt) {
      if (!global(m.symbol) || ast.program.sourceType !== 'script') { hold(doubt); continue; }
      const check: MaterialCheck = { id: m.id, enc: e?.enc ?? null, text: text.value };
      checks.push(check);
      if (!holds(check)) { hold(doubt + '，还没有在页面里核对到它此刻的值'); continue; }
    }
    const list: MaterialApplied['reads'] = [];
    for (const r of ok) {
      const node = r.node, up = r.parentPath;
      const literal = t.cloneNode(value as t.Expression, true, true);
      literal.leadingComments = literal.innerComments = literal.trailingComments = null;
      if (up?.isObjectProperty() && up.node.shorthand) up.node.shorthand = false;
      r.replaceWith(t.inherits(literal, node));
      list.push({ node, value: literal });
    }
    applied.push({ id: m.id, init: m.init, global: global(m.symbol), checked: !!doubt, reads: list });
  }
  return done;
}

/** 按编码解析 text 得到的字节；解析不了、太长的 null */
function bytesOf(enc: string, text: string): number[] | null {
  try {
    if (enc === 'Utf8') { encodeURIComponent(text); return [...new TextEncoder().encode(text)]; }
    if (enc === 'Latin1') return [...text].map((c) => c.charCodeAt(0) & 255);
    if (enc === 'Hex') return /^(?:[0-9a-f]{2})*$/i.test(text) ? (text.match(/../g) ?? []).map((h) => parseInt(h, 16)) : null;
    if (enc === 'Base64') return /^[A-Za-z0-9+/]*={0,2}$/.test(text) && text.length % 4 === 0 ? [...atob(text)].map((c) => c.charCodeAt(0)) : null;
  } catch { /* 不成对的代理项之类 */ }
  return null;
}
/** 在页面里核对用的两边（name：原文里的名字）。WordArray 逐个比较里面的数，不调用页面的函数 */
export function materialPair(c: MaterialCheck, name: string): { left: string; right: string; label: string } | null {
  const label = name + ' 的值';
  if (!c.enc) return { left: name, right: JSON.stringify(c.text), label };
  const b = bytesOf(c.enc, c.text);
  if (!b || b.length > 512) return null;
  const words: number[] = [];
  b.forEach((x, i) => { words[i >>> 2] = (words[i >>> 2] ?? 0) | (x << (24 - (i % 4) * 8)); });
  return { left: '(' + [name + '.sigBytes===' + b.length, ...words.map((w, i) => name + '.words[' + i + ']===' + w)].join('&&') + ')', right: 'true', label };
}
