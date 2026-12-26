/**
 * 一个函数的代码要用外面的哪些名字、每个名字怎么用（live-code.ts 按这些去页面里取）。
 * 只看写法，不碰页面。在 Worker 里对着整份脚本看（知道名字声明在哪）；脚本读不到时，拿 V8 给的函数源码单独看。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { parseCode } from './parser.js';
import { traverse } from './transforms/_common.js';
import { isStrictAt, neverRuns } from './function-export.js';

/** 一处用法：path 是它后面写死的几层属性，end 是最后拿它做什么。write：给它赋值；typeof：只问类型；value：别的（传走、按变量取属性……） */
export interface NameUse { path: string[]; end: 'call' | 'new' | 'value' | 'write' | 'typeof'; /** 调用时第一个参数是写死的：它的写法 */ arg?: string }
export interface FreeName {
  name: string;
  /** 声明在这份代码的哪里；没有声明的（页面全局）-1 */
  decl: number;
  /** 在 code 里出现的地方。short：{ a } 这样的简写 */
  at: { start: number; end: number; short?: true }[];
  uses: NameUse[];
}
export interface FnText {
  /** 函数的代码，是一个表达式。decl：原来是函数声明（code 里没有它的名字） */
  code: string;
  decl: boolean;
  kind: 'function' | 'arrow' | 'class';
  /** 自己的名字（function f () {}、class A {}）；没有的空着 */
  name: string;
  /** 在这份代码里的范围 */
  start: number;
  end: number;
  free: FreeName[];
  /** class A extends B 里的 B，在 code 里的位置：建这个类的时候就用完了，闭包里没有它，从类的原型上取 */
  base: { start: number; end: number; name: string } | null;
  /** 自己的 this 怎么用（类的不算） */
  self: NameUse[];
  /** 里面用自己的名字取了什么（fib.memo） */
  own: NameUse[];
  /** 用到的属性名（看页面给内置对象加的方法用到没有） */
  members: string[];
  params: number;
  strict: boolean;
  async: boolean;
  /** 单独拿出来跑不了的写法 */
  odd: string;
  /** 类的私有字段（#seen）：已经建好的实例，从外面取不出来 */
  secret: string[];
  /** 箭头函数用到外层 this 的地方（在 code 里的位置） */
  outer: number[];
}

type Fn = NodePath<t.Function | t.Class>;
const isMember = (n: t.Node | null | undefined): n is t.MemberExpression | t.OptionalMemberExpression => t.isMemberExpression(n) || t.isOptionalMemberExpression(n);
const keyOf = (m: t.MemberExpression | t.OptionalMemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);

/** 从一处名字（或者 this）往外看：取了它的什么、最后拿来做什么 */
function useOf(at: NodePath): NameUse {
  const path: string[] = [];
  let p: NodePath = at;
  for (;;) {
    const up = p.parentPath;
    if (!up || !isMember(up.node) || up.node.object !== p.node) break;
    const k = keyOf(up.node);
    if (k === null || path.length >= 6) return { path, end: 'value' };
    path.push(k);
    p = up;
  }
  const up = p.parentPath, n = up?.node;
  if ((t.isCallExpression(n) || t.isOptionalCallExpression(n)) && n.callee === p.node) { const a = n.arguments[0]; return { path, end: 'call', ...(t.isStringLiteral(a) || t.isNumericLiteral(a) ? { arg: JSON.stringify(a.value) } : {}) }; }
  if (t.isNewExpression(n) && n.callee === p.node) return { path, end: 'new' };
  if (t.isUnaryExpression(n, { operator: 'typeof' })) return { path, end: 'typeof' };
  if ((t.isAssignmentExpression(n, { operator: '=' }) && n.left === p.node) || t.isUnaryExpression(n, { operator: 'delete' }) || ((t.isForInStatement(n) || t.isForOfStatement(n)) && n.left === p.node)) return { path, end: 'write' };
  // 值没有用上的（x.y; 这样单独一句）也按读算
  return { path, end: 'value' };
}
const sameUse = (a: NameUse, b: NameUse): boolean => a.end === b.end && a.arg === b.arg && a.path.length === b.path.length && a.path.every((k, i) => k === b.path[i]);

/** 一个函数、类（fn）的代码 */
function textOf(fn: Fn, code: string, ast: t.File): FnText {
  const n = fn.node, start = n.start!, end = n.end!, cls = t.isClass(n);
  let text: string, shift: number, name = '', decl = false;
  const f = n as t.Function;
  if (cls) { text = code.slice(start, end); shift = -start; name = (n as t.Class).id?.name ?? ''; decl = t.isClassDeclaration(n) && !!name; }
  else if (t.isArrowFunctionExpression(n)) { text = code.slice(start, end); shift = -start; }
  else if (t.isFunctionExpression(n) && n.id) { text = code.slice(start, end); shift = -start; name = n.id.name; }
  else {
    // 函数声明、对象和类里的方法：写成没有名字的函数
    const key = t.isFunctionDeclaration(n) ? n.id : t.isFunctionExpression(n) ? null : (n as t.ObjectMethod | t.ClassMethod).key;
    const open = code.indexOf('(', key ? (key.end as number) : start), head = (f.async ? 'async ' : '') + 'function' + (f.generator ? '*' : '') + ' ';
    text = head + code.slice(open, end);
    shift = head.length - open;
    if (t.isFunctionDeclaration(n)) { decl = true; name = n.id?.name ?? ''; }
  }
  const free = new Map<string, FreeName>(), self: NameUse[] = [], own: NameUse[] = [], members = new Set<string>();
  let odd = '';
  const outer: number[] = [];
  const local = (p: NodePath, x: string): number | null => {
    const b = p.scope.getBinding(x);
    if (!b) return -1;
    const block = b.scope.block as t.Node;
    return block.start! >= start && block.end! <= end && !(block === ast.program as t.Node) ? null : b.identifier.start ?? -1;
  };
  const mention = (p: NodePath<t.Identifier>): void => {
    const x = p.node.name;
    if (x === 'undefined' && !p.scope.getBinding(x)) return;
    if (x === 'arguments' && !p.scope.getBinding(x)) { const own = p.findParent((q) => q.isFunction() && !q.isArrowFunctionExpression()); if (!own || (own.node.start! < start)) odd = '它用到了外层函数的 arguments'; return; }
    const at = local(p, x);
    if (at === null && x === name && p.scope.getBinding(x)!.path.node === n && p.isReferencedIdentifier()) { const u = useOf(p); if (!own.some((y) => sameUse(y, u))) own.push(u); }
    if (at === null || (decl && p.node === (n as t.FunctionDeclaration).id)) return;
    let one = free.get(x);
    if (!one) free.set(x, one = { name: x, decl: at, at: [], uses: [] });
    const up = p.parent, prop = t.isAssignmentPattern(up) && up.left === p.node ? p.parentPath?.parent : up;
    one.at.push({ start: p.node.start! + shift, end: p.node.start! + x.length + shift, ...(t.isObjectProperty(prop) && prop.shorthand ? { short: true as const } : {}) });
    const u: NameUse = p.isReferencedIdentifier() ? useOf(p) : t.isUpdateExpression(up) || (t.isAssignmentExpression(up) && up.operator !== '=') ? { path: [], end: 'value' } : { path: [], end: 'write' };
    if (!one.uses.some((y) => sameUse(y, u))) one.uses.push(u);
  };
  fn.traverse({
    enter(p: NodePath) {
      if (neverRuns(p) || (cls && p.key === 'superClass' && p.parent === n)) { p.skip(); return; }
      if (t.isIdentifier(p.node)) { if (p.isReferencedIdentifier() || p.isBindingIdentifier()) mention(p as NodePath<t.Identifier>); return; }
      if (isMember(p.node)) { const k = keyOf(p.node); if (k !== null) members.add(k); }
      else if (p.isThisExpression()) {
        const own = p.findParent((q) => (q.isFunction() && !q.isArrowFunctionExpression()) || q.isClassBody())?.node;
        if (own === n) { const u = useOf(p); if (!self.some((y) => sameUse(y, u))) self.push(u); }
        else if (t.isArrowFunctionExpression(n) && (!own || own.start! < start)) { odd = '它是箭头函数，用到了外层的 this'; outer.push(p.node.start! + shift); }
      } else if (p.isSuper() && !cls && (t.isObjectMethod(n) || t.isClassMethod(n)) && p.findParent((q) => (q.isFunction() && !q.isArrowFunctionExpression()) || q.isClassBody())?.node === n) odd = '它用到了 super';
    },
  } as any);
  const sup = cls ? (n as t.Class).superClass : null;
  return {
    base: sup ? { start: sup.start! + shift, end: sup.end! + shift, name: t.isIdentifier(sup) ? sup.name : 'Base' } : null,
    code: text, decl, kind: cls ? 'class' : t.isArrowFunctionExpression(n) ? 'arrow' : 'function', name, start, end, free: [...free.values()], self, own, members: [...members],
    params: cls ? 0 : f.params.length, strict: isStrictAt(fn as NodePath, ast), async: !cls && !!f.async, odd, outer,
    secret: cls ? (n as t.Class).body.body.flatMap((m) => ((t.isClassPrivateProperty(m) || t.isClassPrivateMethod(m)) && !m.static ? ['#' + m.key.id.name] : [])) : [],
  };
}

/** 脚本 code 里这几个位置各自所在的最里层的函数；cls 的要的是类 */
export function fnTexts(ast: t.File, code: string, items: { at: number; cls: boolean }[]): (FnText | null)[] {
  const hit: (Fn | null)[] = items.map(() => null);
  traverse(ast, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      if (!items.some((x) => x.at >= n.start! && x.at <= n.end!)) { p.skip(); return; }
      const fn = p.isFunction(), cls = p.isClass();
      if (fn || cls) items.forEach((x, i) => { if (x.cls === cls && x.at >= n.start! && x.at <= n.end!) hit[i] = p as Fn; });
    },
  } as any);
  return hit.map((p) => (p ? textOf(p, code, ast) : null));
}

/** 只有函数自己的源码（V8 给的）时。方法写成 f () {}，要放在对象、类里才解析得了 */
export function fnTextOf(source: string): FnText | null {
  const cls = /^class\b/.test(source);
  for (const [a, b] of [['(', '\n)'], ['({', '\n})'], ['(class {', '\n})']]) {
    try {
      const code = a + source + b, ast = parseCode(code) as t.File, got = fnTexts(ast, code, [{ at: a.length, cls }])[0];
      if (got) return { ...got, strict: got.strict && /^\s*(?:async\s+)?(?:function\b[^{]*|\([^)]*\)\s*=>\s*)?\{\s*(['"])use strict\1/.test(source) };
    } catch { /* 换一种 */ }
  }
  return null;
}
/** 一个表达式（一次调用的参数）要用外面的哪些名字。names：到停着的那一帧里读的写法；里面的 this 写成 that（一样长，位置不变） */
export function exprText(source: string): (FnText & { names: string[] }) | null {
  try {
    const code = '() => (' + source + '\n)', got = fnTexts(parseCode(code) as t.File, code, [{ at: 0, cls: false }])[0];
    if (!got || (got.odd && !got.outer.length)) return null;
    if (!got.outer.length) return { ...got, names: got.free.map((f) => f.name) };
    if (/\bthat\b/.test(source)) return null;
    let text = got.code;
    for (const at of got.outer) text = text.slice(0, at) + 'that' + text.slice(at + 4);
    const free = [...got.free, { name: 'that', decl: -1, at: got.outer.map((at) => ({ start: at, end: at + 4 })), uses: [{ path: [], end: 'value' as const }] }];
    return { ...got, code: text, odd: '', outer: [], free, names: free.map((f) => (f.name === 'that' ? 'this' : f.name)) };
  } catch { return null; }
}
