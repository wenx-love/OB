/**
 * 语法树的快速遍历（2026-12-17 用户：「找找让用户等待的地方哪里可以变快」）。
 *
 * Babel 的 traverse 给每个节点建路径、维护上下文：690 KB 的脚本走一遍 150～450 毫秒，还原视图要走二十几遍，一共 10 秒。
 * 多数遍数只关心少数几种节点：
 *  - 只看节点自己（不要父节点、作用域）的：walk / someNode，走一遍 15 毫秒左右；
 *  - 要路径的：traverseWhere，先用 walk 的走法找出访问函数会起作用的节点，一个都没有就不走，有就只进含有它们的子树。
 * 先后与 Babel 相同：父节点在前，子节点按 VISITOR_KEYS 的先后。
 */
import _traverse from '@babel/traverse';
import type { NodePath, TraverseOptions } from '@babel/traverse';
import * as t from '@babel/types';

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;
const KEYS = t.VISITOR_KEYS as Record<string, string[] | undefined>;

/**
 * 作用域建一次要把整棵树走一遍（690 KB：约 300 毫秒）。还原视图的好几步开始前都要按现在的树重新建；上一次建了以后树没有改过的，接着用。
 * 只对登记过的树（trackScopes）这样做，登记的一方每次改了树都要说一声（changed）；没登记的每次都重新建。
 */
const tracked = new WeakMap<t.Node, { version: number; built: number }>();
export function trackScopes(ast: t.File): { changed(): void } {
  const s = { version: 0, built: -1 };
  tracked.set(ast, s);
  return { changed: () => { s.version++; } };
}
/** 丢掉以前建的路径和作用域，下次遍历时按现在的树重新建 */
export function freshScopes(ast: t.File): void {
  const s = tracked.get(ast);
  if (s && s.built === s.version) return;
  (traverse as any).cache?.clear?.();
  if (s) s.built = s.version;
}

/** 看每个节点（连同 root 自己） */
export function walk(root: t.Node | null | undefined, visit: (n: any) => void): void {
  if (!root) return;
  const keys = KEYS[root.type];
  if (!keys) return;
  visit(root);
  for (let i = 0; i < keys.length; i++) {
    const v = (root as any)[keys[i]];
    if (!v) continue;
    if (Array.isArray(v)) { for (let k = 0; k < v.length; k++) if (v[k]) walk(v[k], visit); } else walk(v, visit);
  }
}

/** 同 walk，连同父节点、父节点的父节点一起给 */
export function walkUp(root: t.Node, visit: (n: any, parent: any, grand: any) => void, parent: t.Node | undefined = undefined, grand: t.Node | undefined = undefined): void {
  const keys = KEYS[root.type];
  if (!keys) return;
  visit(root, parent, grand);
  for (let i = 0; i < keys.length; i++) {
    const v = (root as any)[keys[i]];
    if (!v) continue;
    if (Array.isArray(v)) { for (let k = 0; k < v.length; k++) if (v[k]) walkUp(v[k], visit, root, parent); } else walkUp(v, visit, root, parent);
  }
}

/** 有没有一个节点符合；找到就停 */
export function someNode(root: t.Node | null | undefined, test: (n: any) => boolean): boolean {
  if (!root) return false;
  const keys = KEYS[root.type];
  if (!keys) return false;
  if (test(root)) return true;
  for (let i = 0; i < keys.length; i++) {
    const v = (root as any)[keys[i]];
    if (!v) continue;
    if (Array.isArray(v)) { for (let k = 0; k < v.length; k++) if (v[k] && someNode(v[k], test)) return true; } else if (someNode(v, test)) return true;
  }
  return false;
}

/**
 * 与 traverse(ast, visitor) 的结果相同，只是不进没用的子树。wanted(n)：访问函数在这个节点上可能起作用（拿不准就给 true）。
 * 走之前判断一次；走的时候新换上去的节点都进去看。所以 wanted 要在前面的改动之后仍然成立：
 * 一个节点原来不 wanted，不能因为访问函数改了它里面（或者别处）的东西就变成要处理的。
 * 一个 wanted 都没有时不走（返回 false），也就不会建作用域。
 */
export function traverseWhere(ast: t.File, wanted: (n: any) => boolean, visitor: TraverseOptions | Record<string, unknown>): boolean {
  const shouldSkip = skipDull(ast, wanted);
  if (!shouldSkip) return false;
  const opts: any = { ...(visitor as object), shouldSkip };
  // 路径记着最后一次遍历用的这个对象：不建作用域只管这一遍，以后删节点时照常更新作用域
  try { traverse(ast, opts); } finally { if (opts.noScope) opts.noScope = false; }
  return true;
}
/** traverseWhere 用的 shouldSkip（path.traverse 也能用）；一个 wanted 都没有：null */
export function skipDull(root: t.Node, wanted: (n: any) => boolean): ((p: NodePath) => boolean) | null {
  /** 进得去的节点下面、整棵都用不着看的子树 */
  const dull = new Set<t.Node>();
  const keep = (n: any): boolean => {
    const keys = KEYS[n.type];
    if (!keys) return false;
    let yes = wanted(n), skipped: t.Node[] | null = null;
    for (let i = 0; i < keys.length; i++) {
      const v = n[keys[i]];
      if (!v) continue;
      if (Array.isArray(v)) {
        for (let k = 0; k < v.length; k++) { const c = v[k]; if (c) { if (keep(c)) yes = true; else (skipped ??= []).push(c); } }
      } else if (keep(v)) yes = true; else (skipped ??= []).push(v);
    }
    if (yes && skipped) for (const c of skipped) dull.add(c);
    return yes;
  };
  return keep(root) ? (p) => dull.has(p.node) : null;
}

/** 轻路径上没有作用域：访问函数用到它时抛出这个，调用的地方改用 Babel 的路径 */
export class NeedScope extends Error {}
type Visit = (p: LightPath) => void;
type LightVisitor = Record<string, unknown>;
const compiled = new WeakMap<object, Record<string, { enter: Visit[]; exit: Visit[] }>>();
/** 访问函数的写法同 traverse（'A|B'、别名、{ enter, exit }），按节点类型排好 */
function compile(v: LightVisitor): Record<string, { enter: Visit[]; exit: Visit[] }> {
  const had = compiled.get(v);
  if (had) return had;
  const out: Record<string, { enter: Visit[]; exit: Visit[] }> = Object.create(null);
  for (const [names, fn] of Object.entries(v)) for (const name of names.split('|')) for (const type of (t.FLIPPED_ALIAS_KEYS as Record<string, string[] | undefined>)[name] ?? [name]) {
    const h = out[type] ??= { enter: [], exit: [] };
    if (typeof fn === 'function') h.enter.push(fn as Visit);
    else { const o = fn as { enter?: Visit; exit?: Visit }; if (o.enter) h.enter.push(o.enter); if (o.exit) h.exit.push(o.exit); }
  }
  compiled.set(v, out);
  return out;
}
/**
 * 只看不改的遍历用的轻路径：node、parent、parentPath、key、listKey、isXxx()、getFunctionParent()、traverse()、skip()，写法同 NodePath。
 * 没有作用域（scope 抛 NeedScope），不能换、不能删节点。建一个只是几个字段，整个脚本走一遍约是 Babel 的十分之一
 */
export class LightPath<T extends t.Node = t.Node> {
  skipped = false;
  constructor(readonly node: T, readonly parentPath: LightPath | null, readonly key: string | number | null, readonly listKey: string | null) {}
  get parent(): t.Node | undefined { return this.parentPath?.node; }
  get scope(): never { throw new NeedScope(); }
  getFunctionParent(): LightPath<t.Function> | null {
    for (let p = this.parentPath; p; p = p.parentPath) if (t.isFunction(p.node)) return p as LightPath<t.Function>;
    return null;
  }
  isReferencedIdentifier(): boolean { return t.isIdentifier(this.node) && t.isReferenced(this.node, this.parent as t.Node, this.parentPath?.parent); }
  skip(): void { this.skipped = true; }
  traverse(visitor: LightVisitor): void { under(this as LightPath, compile(visitor)); }
}
for (const type of t.TYPES) (LightPath.prototype as any)['is' + type] ??= function (this: LightPath, opts?: object): boolean { return (t as any)['is' + type](this.node, opts); };

function visitLight(node: t.Node, up: LightPath, key: string | number, listKey: string | null, h: Record<string, { enter: Visit[]; exit: Visit[] }>): void {
  const keys = KEYS[node.type];
  if (!keys) return;
  const f = h[node.type];
  if (!f && !keys.length) return;
  const p = new LightPath(node, up, key, listKey);
  if (f) for (const fn of f.enter) { fn(p); if (p.skipped) return; }
  under(p, h);
  if (f) for (const fn of f.exit) fn(p);
}
function under(p: LightPath, h: Record<string, { enter: Visit[]; exit: Visit[] }>): void {
  const n = p.node as any, keys = KEYS[n.type] ?? [];
  for (let i = 0; i < keys.length; i++) {
    const v = n[keys[i]];
    if (!v) continue;
    if (Array.isArray(v)) { for (let k = 0; k < v.length; k++) if (v[k]) visitLight(v[k], p, k, keys[i], h); } else visitLight(v, p, keys[i], null, h);
  }
}
/** 从整个脚本开始看（只看不改）。访问函数用到作用域时抛 NeedScope */
export function traverseLight(ast: t.File, visitor: LightVisitor): void { new LightPath(ast, null, null, null).traverse(visitor); }
/**
 * 从整个脚本到这几个节点的轻路径：只往包着它们的节点里走（按原文位置），不把整个脚本走一遍。
 * ast 是解析出来没改过的；位置对不上的（找不全）照旧整个走一遍
 */
export function lightPathsTo(ast: t.File, wanted: ReadonlySet<t.Node>): Map<t.Node, LightPath> {
  const out = new Map<t.Node, LightPath>(), spans = [...wanted].filter((n) => n.start != null && n.end != null).map((n) => [n.start!, n.end!] as const);
  const look = (p: LightPath, all: boolean): void => {
    const n = p.node as any;
    if (wanted.has(n)) out.set(n, p);
    const keys = KEYS[n.type] ?? [];
    const go = (c: any, key: string | number, listKey: string | null): void => {
      if (!c || (!all && c.start != null && c.end != null && !spans.some(([a, b]) => a >= c.start && b <= c.end))) return;
      look(new LightPath(c, p, key, listKey), all);
    };
    for (let i = 0; i < keys.length; i++) {
      const v = n[keys[i]];
      if (Array.isArray(v)) for (let k = 0; k < v.length; k++) go(v[k], k, keys[i]); else go(v, keys[i], null);
    }
  };
  look(new LightPath(ast, null, null, null), false);
  if (out.size < wanted.size) look(new LightPath(ast, null, null, null), true);
  return out;
}

/** 这个函数里（不含里面别的函数）用 var 声明的名字 */
const varsIn = new WeakMap<t.Node, Set<string>>();
function varNames(fn: t.Node): Set<string> {
  let names = varsIn.get(fn);
  if (names) return names;
  varsIn.set(fn, names = new Set());
  const add = names, look = (n: any): void => {
    if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const k of Object.keys(t.getBindingIdentifiers(n))) add.add(k);
    for (const key of KEYS[n.type] ?? []) for (const c of Array.isArray(n[key]) ? n[key] : [n[key]]) if (c && !t.isFunction(c) && c.type !== 'StaticBlock') look(c);
  };
  for (const key of KEYS[fn.type] ?? []) for (const c of Array.isArray((fn as any)[key]) ? (fn as any)[key] : [(fn as any)[key]]) if (c && !t.isFunction(c)) look(c);
  return names;
}
const lexical = (list: t.Node[], name: string): boolean => list.some((s) => {
  const d: t.Node | null | undefined = t.isExportNamedDeclaration(s) || t.isExportDefaultDeclaration(s) ? s.declaration : s;
  return (t.isFunctionDeclaration(d) || t.isClassDeclaration(d)) ? d.id?.name === name : t.isVariableDeclaration(d) && d.kind !== 'var' && name in t.getBindingIdentifiers(d);
});
/** name 在 p 那里指的是不是 f 里面更内层的函数自己声明的（参数、变量、函数、类、catch 的参数）。f 是包着 p 的一个函数；和 Babel 的 scope.getBinding 一样按声明的范围找 */
export function boundInside(p: LightPath, name: string, f: t.Node): boolean {
  let inner = false;
  // 最外面那个内层函数以外、f 以内的块（声明属于 f）不算：先找到它
  let last: LightPath | null = null;
  for (let q: LightPath | null = p; q && q.node !== f; q = q.parentPath) if (t.isFunction(q.node)) last = q;
  if (!last) return false;
  for (let q: LightPath | null = p; q && !inner; q = q.parentPath) {
    const n = q.node;
    if (t.isFunction(n)) inner = n.params.some((x) => name in t.getBindingIdentifiers(x)) || (t.isFunctionExpression(n) && n.id?.name === name) || varNames(n).has(name);
    else if (t.isBlockStatement(n) || t.isStaticBlock(n)) inner = lexical(n.body, name);
    else if (t.isSwitchStatement(n)) inner = n.cases.some((c) => lexical(c.consequent, name));
    else if (t.isForStatement(n)) inner = !!n.init && lexical([n.init], name);
    else if (t.isForXStatement(n)) inner = lexical([n.left], name);
    else if (t.isCatchClause(n)) inner = !!n.param && name in t.getBindingIdentifiers(n.param);
    else if (t.isClass(n)) inner = n.id?.name === name;
    if (q === last) break;
  }
  return inner;
}
