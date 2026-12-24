/**
 * 「这次读取一定发生在那次赋值之后」的证明（2026-12-17 用户，七麦 4072.*.js）。
 *
 *   !function (n) { var Jt, …; R = this, …, Jt = n(8, 21), …, (… = … || []).push([[95], { 65165: function (n, t, e) { … i[Jt] … } }]) }(…)
 *
 * 名字先在最前面声明、后面再赋值一次，和 var Jt = … 一样是常量，但要证明读的时候已经赋过值了：
 *   - 赋值在函数体里一定会执行到的位置（不在条件、循环、try 里）；
 *   - 同一个函数里，读取排在赋值后面；
 *   - 嵌套函数里的读取：函数表达式、箭头函数、方法是执行到那里才有的，写在赋值后面就行；函数声明会提升，
 *     要看赋值之前有没有代码能拿到它（直接提到，或者经过别的函数声明提到）。
 * 先后按语法树里的次序比，不按源码下标：前面几步挪过位置的语句（调度表展开）仍带着原来的下标。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { evalMayWrite } from './api-roles.js';

/** 取子路径。连着写 p.isXxx() 收窄路径的类型，tsc 会慢到几分钟：一律按 p.node 判断，用这两个取子路径 */
export const sub = (p: NodePath, k: string): NodePath => (p as NodePath<any>).get(k) as unknown as NodePath;
export const subs = (p: NodePath, k: string): NodePath[] => (p as NodePath<any>).get(k) as unknown as NodePath[];
/** 去掉外面的括号 */
export const strip = (p: NodePath): NodePath => { let x = p; while (t.isParenthesizedExpression(x.node)) x = sub(x, 'expression'); return x; };

const ancestors = (p: NodePath): NodePath[] => { const out: NodePath[] = []; for (let x: NodePath | null = p; x; x = x.parentPath) out.push(x); return out.reverse(); };

/** 语法树里 a 在 b 的前面：-1，后面：1，一个包着另一个：0 */
export function treeOrder(a: NodePath, b: NodePath): -1 | 0 | 1 {
  const x = ancestors(a), y = ancestors(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i].node === y[i].node) i++;
  if (i === x.length || i === y.length || i === 0) return 0;
  const p = x[i], q = y[i], keys = t.VISITOR_KEYS[x[i - 1].node.type] ?? [];
  const slot = (z: NodePath): number => keys.indexOf((z.listKey ?? z.key) as string);
  const d = slot(p) - slot(q) || Number(p.key) - Number(q.key);
  return d < 0 ? -1 : d > 0 ? 1 : 0;
}

/** p 在函数 fn 的函数体里一定会执行到（每次调用 fn 正好一次） */
export function alwaysRuns(p: NodePath, fn: NodePath): boolean {
  const body = (fn.node as t.Function).body;
  if (!t.isBlockStatement(body)) return false;
  for (let q: NodePath | null = p; q?.parentPath; q = q.parentPath) {
    const parent = q.parent, key = q.listKey ?? q.key;
    if (parent === body) return true;
    const ok = t.isSequenceExpression(parent) || t.isExpressionStatement(parent) || t.isVariableDeclaration(parent) || t.isParenthesizedExpression(parent)
      || t.isUnaryExpression(parent) || t.isBinaryExpression(parent) || t.isArrayExpression(parent) || t.isObjectExpression(parent) || t.isObjectProperty(parent)
      || t.isCallExpression(parent) || t.isNewExpression(parent) || t.isMemberExpression(parent) || t.isTemplateLiteral(parent)
      || t.isReturnStatement(parent) || t.isThrowStatement(parent)
      || (t.isVariableDeclarator(parent) && key === 'init')
      || (t.isAssignmentExpression(parent) && !/^(?:&&|\|\||\?\?)=$/.test(parent.operator))
      || ((t.isIfStatement(parent) || t.isConditionalExpression(parent)) && key === 'test')
      || (t.isLogicalExpression(parent) && key === 'left')
      || (t.isForStatement(parent) && key === 'init');
    if (!ok) return false;
  }
  return false;
}

export interface SingleWrite {
  /** 写它的地方：var 的声明项，或者那一次赋值 */
  at: NodePath;
  value: NodePath<t.Expression>;
  /** 在哪个函数里声明、赋值 */
  fn: NodePath<t.Function>;
}

/**
 * 只写过一次的局部变量（var / let / const，有初值或者后来赋值一次），写的地方和声明在同一个函数里、一定会执行到。
 * 脚本顶层的不算（是页面的全局变量，别的脚本可能改）；所在函数里有能改到它的 eval、with 的不算
 */
export function singleWrite(b: Binding | undefined): SingleWrite | null {
  const d = b?.path.node;
  if (!b || !['var', 'let', 'const'].includes(b.kind) || t.isProgram(b.scope.block) || !t.isVariableDeclarator(d) || !t.isIdentifier(d.id)) return null;
  const decl = b.path.parentPath;
  // for (var k in o)：没有初值也没有「重新赋值」的记录，其实每一轮都在写
  if (!decl || !t.isVariableDeclaration(decl.node) || (t.isForXStatement(decl.parent) && decl.key === 'left')) return null;
  let at: NodePath, value: NodePath;
  if (d.init) {
    if (b.constantViolations.length) return null;
    at = b.path;
    value = sub(b.path, 'init');
  } else {
    const w = b.constantViolations[0];
    if (b.constantViolations.length !== 1 || !t.isAssignmentExpression(w.node, { operator: '=' }) || !t.isIdentifier(w.node.left, { name: b.identifier.name })) return null;
    at = w;
    value = sub(w, 'right');
  }
  const fn = at.getFunctionParent();
  if (!fn || fn.node !== b.scope.getFunctionParent()?.path.node || !alwaysRuns(at, fn) || evalMayWrite(b.scope.block, b.identifier.name)) return null;
  return { at, value: value as NodePath<t.Expression>, fn: fn as NodePath<t.Function> };
}

/** 同一批证明共用的：每个函数里的函数声明、每处赋值之前就能被拿到的函数声明 */
export class RunOrder {
  /** 函数 → 直接写在它里面的函数声明 → 提到这个声明的地方 */
  private readonly hoisted = new Map<t.Node, Map<t.Node, NodePath[]>>();
  private readonly early = new Map<t.Node, Set<t.Node>>();

  private hoistedOf(fn: NodePath<t.Function>): Map<t.Node, NodePath[]> {
    const had = this.hoisted.get(fn.node);
    if (had) return had;
    const found = new Map<t.Node, NodePath[]>();
    fn.traverse({
      Function(p) {
        if (t.isFunctionDeclaration(p.node)) {
          const name = p.node.id?.name, b = name ? p.parentPath!.scope.getBinding(name) : undefined;
          found.set(p.node, b ? b.referencePaths : []);
        }
        p.skip();
      },
    });
    this.hoisted.set(fn.node, found);
    return found;
  }

  /** 在 w 这次赋值完成之前就可能被调用的函数声明 */
  private earlyOf(w: SingleWrite): Set<t.Node> {
    const had = this.early.get(w.at.node);
    if (had) return had;
    const out = new Set<t.Node>(), all = this.hoistedOf(w.fn);
    let grown = true;
    while (grown) {
      grown = false;
      for (const [node, refs] of all) {
        if (out.has(node)) continue;
        const reachable = refs.some((r) => {
          const top = topFunction(r, w.fn);
          // 写在别的函数声明里的：那个声明能提前调用，它才能
          if (top && all.has(top.node)) return top.node !== node && out.has(top.node);
          return treeOrder(w.at, r) !== -1;
        });
        if (reachable) { out.add(node); grown = true; }
      }
    }
    this.early.set(w.at.node, out);
    return out;
  }

  /** read 一定在 w 这次赋值之后执行 */
  after(w: SingleWrite, read: NodePath): boolean {
    const top = topFunction(read, w.fn);
    if (top === undefined) return false;
    if (!top) return treeOrder(w.at, read) === -1;
    return t.isFunctionDeclaration(top.node) ? !this.earlyOf(w).has(top.node) : treeOrder(w.at, top) === -1;
  }
}

/** p 到 fn 之间最外面的一层函数；null：p 直接在 fn 里；undefined：p 不在 fn 里 */
function topFunction(p: NodePath, fn: NodePath): NodePath<t.Function> | null | undefined {
  let top: NodePath<t.Function> | null = null;
  for (let x: NodePath | null = p; x; x = x.parentPath) {
    if (x.node === fn.node) return top;
    if (t.isFunction(x.node)) top = x as NodePath<t.Function>;
  }
  return undefined;
}

/**
 * 立即调用一次的函数表达式 (function (a, b) {…})(x, y)、!function (a) {…}(x)、(function (a) {…}).call(this, x)：形参 b 收到的实参。
 * 函数自己有名字又被用到（可能再调用一次）、用到 arguments（能从旁边改形参）、前面的实参里有展开的，都不算
 */
export function iifeArgument(b: Binding | undefined): NodePath<t.Expression> | null {
  if (!b || b.kind !== 'param' || b.constantViolations.length) return null;
  const fn = b.scope.path, n = fn.node, name = b.identifier.name;
  if (!(t.isFunctionExpression(n) || t.isArrowFunctionExpression(n)) || n.generator || n.async || n.params.some((p) => !t.isIdentifier(p))) return null;
  const index = n.params.findIndex((p) => t.isIdentifier(p, { name }));
  if (index < 0 || n.params.filter((p) => t.isIdentifier(p, { name })).length !== 1 || calledByName(fn)) return null;
  let callee: NodePath = fn, shift = 0;
  while (callee.parentPath && t.isParenthesizedExpression(callee.parent)) callee = callee.parentPath;
  const m = callee.parent;
  if (t.isMemberExpression(m) && m.object === callee.node && !m.computed && t.isIdentifier(m.property, { name: 'call' })) { callee = callee.parentPath!; shift = 1; }
  if (!callee.parentPath || !t.isCallExpression(callee.parent) || callee.parent.callee !== callee.node) return null;
  const args = subs(callee.parentPath, 'arguments'), at = index + shift;
  if (!args[at] || args.slice(0, at + 1).some((x) => !t.isExpression(x.node)) || evalMayWrite(n, name) || usesArguments(fn)) return null;
  return args[at] as NodePath<t.Expression>;
}

/** 函数表达式自己的名字被用到了：可能再调用一次 */
export function calledByName(fn: NodePath): boolean {
  const id = t.isFunctionExpression(fn.node) ? fn.node.id : null;
  return !!id && !!fn.scope.getBinding(id.name)?.referenced;
}

/** 函数自己的 arguments 被用到（嵌套的普通函数有自己的 arguments，不算） */
export function usesArguments(fn: NodePath): boolean {
  let found = false;
  fn.traverse({
    Function(p) { if (!t.isArrowFunctionExpression(p.node)) p.skip(); },
    Identifier(p) { if (p.node.name === 'arguments' && p.isReferencedIdentifier()) { found = true; p.stop(); } },
  });
  return found;
}
