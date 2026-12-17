/**
 * 一个被调用的表达式到底是哪个函数：i.cv、obj.method、f → 它的函数定义（2026-12-17 用户，七麦 4072.*.js）。
 *
 *   21725: function (n, t, e) { e.d(t, { cv: function () { return p }, … }); … function p(t) {…} … },
 *   65165: function (n, t, e) { var i = e(21725); … (0, i.cv)(…) … }        // i.cv 就是 21725 里的 p
 *
 * 认得的来历（每一步都要证明中间没有被改过，证明不了就是不知道）：
 *   - 函数声明、只写过一次的变量、只调用一次的 IIFE 的形参；
 *   - webpack 模块：i = e(编号)，e 是同一张模块表里的模块函数的第三个参数，那个模块用 e.d(导出对象, { 名字: 取值函数 }) 导出。
 *     这样导出的属性只有 getter、不能重新定义，别的模块改不了。编号在这个文件里找不到、模块用 module.exports 或别的办法导出的，都不算；
 *   - 写死的对象 var obj = { method: function () {…} }：整个脚本里只按名字读它的属性，没有传出去、没有改过。
 * 前提：运行时模块编号对应的就是这个文件里的那个模块（同一个网站的打包结果里，编号相同就是同一个模块）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { memberName } from './global-object-idiom.js';
import { evalMayWrite } from './api-roles.js';
import { writesMember } from './pure-decoder.js';
import { iifeArgument, singleWrite, strip, sub, subs, usesArguments } from './run-order.js';

const keyOf = (p: t.ObjectProperty | t.ObjectMethod): string | null => {
  if (p.computed) return null;
  const k = p.key;
  return t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : t.isNumericLiteral(k) ? String(k.value) : null;
};
/** 在哪儿都不会让 this 起作用、也看不到调用它的写法的函数：没有 this、直接 eval、with */
export function ignoresThis(fn: t.Node): boolean {
  let ok = true;
  t.traverseFast(fn, (n) => {
    if (t.isThisExpression(n) || t.isWithStatement(n) || t.isSuper(n) || ((t.isCallExpression(n) || t.isOptionalCallExpression(n)) && t.isIdentifier(n.callee, { name: 'eval' }))) ok = false;
  });
  return ok;
}

type Fn = NodePath<t.Function>;

export class Definitions {
  private readonly exportsOf = new Map<t.Node, Map<string, NodePath> | null>();
  private readonly objects = new Map<Binding, Map<string, NodePath> | null>();
  private readonly tables = new Map<t.Node, Map<string, Fn> | null>();

  /** 表达式的值一定是哪个函数；不知道：null */
  resolve(expr: NodePath, depth = 0): Fn | null {
    if (depth > 8) return null;
    const p = strip(expr), n = p.node;
    if (t.isFunctionExpression(n) || t.isArrowFunctionExpression(n)) return p as Fn;
    if (t.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b) return null;
      if (b.kind === 'hoisted') {
        // 脚本顶层的函数别的脚本能换掉：直接写名字调用的，换成哪个都一样；存进对象属性的就不一样了
        if (depth && t.isProgram(b.scope.block)) return null;
        return t.isFunctionDeclaration(b.path.node) && !b.constantViolations.length && !evalMayWrite(b.scope.block, n.name) ? (b.path as Fn) : null;
      }
      const from = b.kind === 'param' ? iifeArgument(b) : singleWrite(b)?.value;
      return from ? this.resolve(from, depth + 1) : null;
    }
    if (t.isMemberExpression(n)) {
      const k = memberName(n), v = k === null ? undefined : this.members(sub(p, 'object'), depth + 1)?.get(k);
      return !v ? null : t.isObjectMethod(v.node) ? (v as Fn) : this.resolve(v, depth + 1);
    }
    return null;
  }

  /** 一个对象有哪些属性（名字 → 值）；不知道：null */
  private members(obj: NodePath, depth: number): Map<string, NodePath> | null {
    const p = strip(obj), n = p.node;
    if (depth > 8) return null;
    if (t.isCallExpression(n)) return this.required(p, n);
    const b = t.isIdentifier(n) ? p.scope.getBinding(n.name) : undefined, w = singleWrite(b);
    if (!b || !w) return null;
    const v = strip(w.value);
    if (t.isCallExpression(v.node)) return this.required(v, v.node);
    return t.isObjectExpression(v.node) ? this.literal(b, v) : null;
  }

  /** e(21725)：那个模块导出的 */
  private required(call: NodePath, n: t.CallExpression): Map<string, NodePath> | null {
    const callee = strip(sub(call, 'callee')), id = n.arguments[0];
    if (!t.isIdentifier(callee.node) || n.arguments.length !== 1 || !(t.isNumericLiteral(id) || t.isStringLiteral(id))) return null;
    const name = callee.node.name, b = callee.scope.getBinding(name), from = b?.scope.path;
    if (!b || !from || b.kind !== 'param' || b.constantViolations.length || !t.isFunction(from.node) || !t.isIdentifier(from.node.params[2], { name }) || evalMayWrite(from.node, name)) return null;
    const target = this.moduleTable(from as Fn)?.get(String(id.value));
    return target ? this.exported(target) : null;
  }

  /** 模块函数 (module, exports, require) 用 require.d 导出的名字 → 取值函数返回的表达式 */
  private exported(fn: Fn): Map<string, NodePath> | null {
    const had = this.exportsOf.get(fn.node);
    if (had !== undefined) return had;
    this.exportsOf.set(fn.node, null);
    const ps = fn.node.params;
    if (ps.length !== 3 || ps.some((p) => !t.isIdentifier(p))) return null;
    const [mod, exp, req] = ps.map((p) => fn.scope.getOwnBinding((p as t.Identifier).name));
    if (!mod || !exp || !req || mod === exp || [mod, exp, req].some((b) => b.constantViolations.length) || mod.referenced || evalMayWrite(fn.node, exp.identifier.name) || usesArguments(fn)) return null;
    const out = new Map<string, NodePath>();
    const add = (k: string | null, getter: NodePath): boolean => {
      const g = getter.node;
      if (k === null || out.has(k) || !(t.isFunctionExpression(g) || t.isArrowFunctionExpression(g) || t.isObjectMethod(g, { kind: 'method' })) || g.params.length) return false;
      let value: NodePath | null = sub(getter, 'body');
      if (t.isBlockStatement(value.node)) { const [first, ...more] = subs(value, 'body'); value = first && !more.length && t.isReturnStatement(first.node) && first.node.argument ? sub(first, 'argument') : null; }
      if (!value) return false;
      out.set(k, value);
      return true;
    };
    for (const r of exp.referencePaths) {
      const call = r.parentPath;
      if (!call || !t.isCallExpression(call.node) || call.node.arguments[0] !== r.node) return null;
      const c = strip(sub(call, 'callee'));
      if (!t.isMemberExpression(c.node) || !t.isIdentifier(c.node.object) || c.scope.getBinding(c.node.object.name) !== req) return null;
      const how = memberName(c.node), args = subs(call, 'arguments'), what = args[1]?.node;
      if (how === 'r' && args.length === 1) continue;
      if (how !== 'd') return null;
      // webpack 5：e.d(t, { cv: () => p })；webpack 4：e.d(t, "cv", function () { return p })
      if (args.length === 3 && t.isStringLiteral(what)) { if (!add(what.value, strip(args[2]))) return null; continue; }
      if (args.length !== 2 || !t.isObjectExpression(what)) return null;
      for (const p of subs(args[1], 'properties')) {
        if (t.isSpreadElement(p.node) || !add(keyOf(p.node as t.ObjectProperty), t.isObjectMethod(p.node) ? p : strip(sub(p, 'value')))) return null;
      }
    }
    this.exportsOf.set(fn.node, out);
    return out;
  }

  /** var obj = { … }：只按名字读、没有传出去、没有改过；用 obj.x(…) 调用的都不碰 this（碰 this 的能改 obj） */
  private literal(b: Binding, v: NodePath): Map<string, NodePath> | null {
    const had = this.objects.get(b);
    if (had !== undefined) return had;
    this.objects.set(b, null);
    const out = new Map<string, NodePath>();
    for (const p of subs(v, 'properties')) {
      const n = p.node, k = t.isObjectProperty(n) || t.isObjectMethod(n, { kind: 'method' }) ? keyOf(n) : null;
      if (k === null || k === '__proto__' || out.has(k)) return null;
      out.set(k, t.isObjectProperty(n) ? strip(sub(p, 'value')) : p);
    }
    for (const r of b.referencePaths) {
      const m = r.parentPath;
      if (!m || !t.isMemberExpression(m.node) || m.node.object !== r.node || writesMember(m)) return null;
      const k = memberName(m.node), p = m.parent;
      if (k === null) return null;
      if ((t.isCallExpression(p) || t.isOptionalCallExpression(p)) && p.callee === m.node) {
        const f = out.get(k)?.node;
        if (!f || !t.isFunction(f) || !ignoresThis(f)) return null;
      }
    }
    this.objects.set(b, out);
    return out;
  }

  /**
   * 模块函数所在的模块表：编号 → 模块函数。认得的三种：(… = … || []).push([[块编号], { 编号: 函数 }])、
   * webpack 4 的 (function (modules) {…})({ 编号: 函数 }) / ([函数, 函数])、var modules = { 编号: 函数 }
   */
  private moduleTable(fn: Fn): Map<string, Fn> | null {
    const cached = this.tables.get(fn.node);
    if (cached !== undefined) return cached;
    const holder = t.isObjectMethod(fn.node) ? (fn as NodePath) : t.isObjectProperty(fn.parent) && fn.parent.value === fn.node ? fn.parentPath : null;
    const box = holder ? holder.parentPath : fn.parentPath;
    let out: Map<string, Fn> | null = null;
    if (box && (holder ? t.isObjectExpression(box.node) : t.isArrayExpression(box.node)) && isModuleTable(box)) {
      out = new Map();
      const list = !holder;
      for (const [i, p] of subs(box, list ? 'elements' : 'properties').entries()) {
        const n = p.node;
        // 数组里空着的编号
        if (list && !n) continue;
        const k = list ? String(i) : t.isObjectProperty(n) || t.isObjectMethod(n, { kind: 'method' }) ? keyOf(n) : null;
        const f = t.isObjectProperty(n) ? strip(sub(p, 'value')) : p;
        if (k === null || !t.isFunction(f.node) || out.has(k)) { out = null; break; }
        out.set(k, f as Fn);
      }
    }
    for (const f of out?.values() ?? [fn]) this.tables.set(f.node, out);
    return out;
  }
}

function isModuleTable(box: NodePath): boolean {
  const p = box.parent;
  if (t.isArrayExpression(p) && box.key === 1 && t.isArrayExpression(p.elements[0]) && p.elements[0].elements.every((x) => t.isNumericLiteral(x) || t.isStringLiteral(x))) {
    const call = box.parentPath!.parent;
    return t.isCallExpression(call) && call.arguments[0] === p && t.isMemberExpression(call.callee) && memberName(call.callee) === 'push';
  }
  if (t.isCallExpression(p)) return p.arguments[0] === box.node && t.isFunctionExpression(strip(sub(box.parentPath!, 'callee')).node);
  return t.isVariableDeclarator(p) && p.init === box.node;
}
