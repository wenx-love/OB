import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { parseCode } from './parser.js';

/**
 * 2026-12-08 birdreport aes.util.js（用户：「好像没有解混淆」）：老版本 obfuscator.io 的解码函数里有「取全局对象、没有 atob 就补一个」：
 *   (function(){ var G; try { var F = Function('return (function() ' + '{}.constructor("return this")( )' + ');'); G = F(); }
 *     catch (e) { G = window; } G['atob'] || (G['atob'] = function (s) { … }); }());
 * 同一套模板还有 G = Function(…)()、包成 getGlobal() 再 return G、G = typeof window !== 'undefined' ? window : (typeof process === 'object' && … ? global : this)。
 * 原来 Function、window 一律算页面环境，整个解码函数被拒，不下断点时右栏一个也解不出。
 * Function 的参数是常量、函数体只是返回全局对象，window 只拿来当全局对象，而全局对象又只用来读写沙箱里也有的内置函数名字（atob……）时：
 * 沙箱里拿到的是沙箱自己的全局对象，读写的是同样的内置函数，算出的值与页面相同，这几处不算页面环境。
 * 全局对象还读写别的名字（location、cookie……）、流到别处（当实参、存进对象），Function 的参数不是常量、不只是返回全局对象时，照旧拒绝。
 * 两处用到：沙箱规划（sandbox-decode.ts 的 refsOf：这几处 Function、window 不算页面环境）；
 * 解码函数的静态特征（function-features.ts：这样的 Function(…) 不算「无法分析的全局函数」，否则单次观测和替换预检都会拒绝）
 */
/** refsOf 里没有绑定的这些名字先记下，认过「取全局对象」的写法再定算不算页面环境 */
export const GLOBAL_IDIOM_NAMES = new Set(['window', 'Function', 'self', 'globalThis', 'global', 'process', 'require']);

/** 常量字符串：字符串字面量、没有插值的模板字符串，以及它们用 + 连起来 */
function constString(n: t.Node | null | undefined): string | null {
  if (t.isStringLiteral(n)) return n.value;
  if (t.isTemplateLiteral(n) && n.expressions.length === 0) return n.quasis.map((q) => q.value.cooked ?? '').join('');
  if (t.isBinaryExpression(n, { operator: '+' })) {
    const a = constString(n.left);
    const b = a === null ? null : constString(n.right);
    return b === null ? null : a + b;
  }
  return null;
}

/** G.atob、G['atob'] 读写的名字；算出来的名字给 null */
function memberName(m: t.MemberExpression | t.OptionalMemberExpression): string | null {
  if (!m.computed) return t.isIdentifier(m.property) ? m.property.name : null;
  return constString(m.property);
}

const globalBodies = new Map<string, boolean>();
/** Function 的常量函数体只是返回全局对象：return this，或 return (function(){}.constructor("return this"))()、Function("return this")()（可以再套几层） */
function returnsGlobalObject(body: string, depth = 0): boolean {
  if (depth > 3 || body.length > 300) return false;
  const hit = globalBodies.get(body);
  if (hit !== undefined) return hit;
  let ok = false;
  try {
    const prog = parseCode('(function(){' + body + '\n})').program.body;
    const fn = prog.length === 1 && t.isExpressionStatement(prog[0]) && t.isFunctionExpression(prog[0].expression) ? prog[0].expression : null;
    // 有 "use strict" 时 this 是 undefined
    const ret = fn && fn.body.directives.length === 0 && fn.body.body.length === 1 && t.isReturnStatement(fn.body.body[0]) ? fn.body.body[0].argument : null;
    if (t.isThisExpression(ret)) ok = true;
    else if (t.isCallExpression(ret) && ret.arguments.length === 0 && (t.isCallExpression(ret.callee) || t.isNewExpression(ret.callee)) && ret.callee.arguments.length === 1) {
      // 函数字面量的 constructor 就是 Function
      const c = ret.callee.callee;
      const isFn = t.isIdentifier(c, { name: 'Function' }) || (t.isMemberExpression(c) && t.isFunction(c.object) && memberName(c) === 'constructor');
      const inner = constString(ret.callee.arguments[0]);
      ok = isFn && inner !== null && returnsGlobalObject(inner, depth + 1);
    }
  } catch { ok = false; }
  if (globalBodies.size > 64) globalBodies.clear();
  globalBodies.set(body, ok);
  return ok;
}

/** Function(常量) / new Function(常量)，常量函数体只是返回全局对象 */
function globalGetterMaker(p: NodePath): boolean {
  const n = p.node;
  if (!(t.isCallExpression(n) || t.isNewExpression(n)) || n.arguments.length !== 1 || !t.isIdentifier(n.callee, { name: 'Function' }) || p.scope.getBinding('Function')) return false;
  const s = constString(n.arguments[0]);
  return s !== null && returnsGlobalObject(s);
}

/** typeof window !== 'undefined'（== / === / 左右对调都算）：window 页面改不掉，页面和沙箱 iframe 里都成立。返回总会走的那个分支 */
function windowGuard(c: NodePath<t.ConditionalExpression>): 'consequent' | 'alternate' | null {
  const n = c.node.test;
  if (!t.isBinaryExpression(n) || !['===', '!==', '==', '!='].includes(n.operator) || c.scope.getBinding('window')) return null;
  const typeofWindow = (x: t.Node): boolean => t.isUnaryExpression(x, { operator: 'typeof' }) && t.isIdentifier(x.argument, { name: 'window' });
  const undef = (x: t.Node): boolean => t.isStringLiteral(x, { value: 'undefined' });
  if (!((typeofWindow(n.left) && undef(n.right)) || (undef(n.left) && typeofWindow(n.right)))) return null;
  return n.operator.startsWith('!') ? 'consequent' : 'alternate';
}

/** 走不到的那个分支只许是 this、名字、字面量和 typeof、比较、逻辑、条件（没有调用、赋值） */
function inertBranch(n: t.Node): boolean {
  if (t.isThisExpression(n) || t.isIdentifier(n) || t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n)) return true;
  if (t.isUnaryExpression(n) && ['typeof', '!', 'void'].includes(n.operator)) return inertBranch(n.argument);
  if (t.isBinaryExpression(n) && ['===', '!==', '==', '!='].includes(n.operator)) return inertBranch(n.left) && inertBranch(n.right);
  if (t.isLogicalExpression(n)) return inertBranch(n.left) && inertBranch(n.right);
  if (t.isConditionalExpression(n)) return inertBranch(n.test) && inertBranch(n.consequent) && inertBranch(n.alternate);
  return false;
}

/**
 * special（refsOf 记下的、没有绑定的 GLOBAL_IDIOM_NAMES 引用）里，属于「取全局对象」写法、可以放行的那些标识符节点。
 * safeName：全局对象上允许读写的名字（沙箱规划给沙箱里有的内置函数，静态特征检查给纯内置函数）。
 * 全局对象的去向只认三种：变量 G（每次写入都是全局对象）、函数 H（每个 return 都是全局对象，只被无参调用）、F = Function(常量)（只被无参调用）。
 * 最后都只能落到「读写安全内置函数的名字」上。先假定找到的都算，不满足的剔掉，反复做到不变
 */
export function globalIdiomRefs(special: NodePath[], safeName: (name: string) => boolean): Set<t.Node> {
  const makers = new Set<any>();
  const getters = new Set<any>();
  const holders = new Set<any>();
  const bindingAt = (p: NodePath, name: string): any => p.scope.getBinding(name) ?? null;
  const fnBinding = (fn: NodePath): any => {
    if (fn.isFunctionDeclaration() && fn.node.id) { const b = bindingAt(fn.parentPath!, fn.node.id.name); return b && b.path.node === fn.node ? b : null; }
    const up = fn.parentPath!;
    if ((fn.isFunctionExpression() || fn.isArrowFunctionExpression()) && up.isVariableDeclarator() && fn.key === 'init' && t.isIdentifier(up.node.id)) return bindingAt(up, up.node.id.name);
    return null;
  };
  const getterFn = (b: any): NodePath | null => {
    if (b.kind === 'hoisted' && b.path.isFunctionDeclaration()) return b.path;
    if (['var', 'let', 'const'].includes(b.kind) && b.path.isVariableDeclarator()) {
      const init = b.path.get('init') as NodePath;
      if (init.isFunctionExpression() || (init.isArrowFunctionExpression() && t.isBlockStatement(init.node.body))) return init;
    }
    return null;
  };
  // 赋值表达式的值没人用（整条语句就是它，或逗号表达式里的一项）
  const discarded = (a: NodePath): boolean => a.parentPath!.isExpressionStatement() || (a.parentPath!.isSequenceExpression() && a.parentPath!.parentPath!.isExpressionStatement());
  const calledBare = (r: NodePath): boolean => r.key === 'callee' && r.parentPath!.isCallExpression() && (r.parentPath!.node as t.CallExpression).arguments.length === 0;
  // 变量的每一处写入（声明的初值、此后的 = 赋值）的右边；看不懂的写法（参数、+=、++、for-in……）给 null
  const writesOf = (b: any): NodePath[] | null => {
    if (!['var', 'let', 'const'].includes(b.kind)) return null;
    const out: NodePath[] = [];
    for (const w of [b.path as NodePath, ...(b.constantViolations as NodePath[])]) {
      if (w.isVariableDeclarator() && t.isIdentifier(w.node.id)) { if (w.node.init) out.push(w.get('init') as NodePath); }
      else if (w.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(w.node.left)) out.push(w.get('right') as NodePath);
      else return null;
    }
    return out;
  };
  /** 这个表达式的值是全局对象 */
  const isGlobal = (p: NodePath): boolean => {
    const n = p.node;
    if (t.isIdentifier(n)) { const b = bindingAt(p, n.name); return b ? holders.has(b) : n.name === 'window'; }
    if (t.isCallExpression(n) && n.arguments.length === 0) {
      const c = p.get('callee') as NodePath;
      if (globalGetterMaker(c)) return true;
      if (!t.isIdentifier(c.node)) return false;
      const b = bindingAt(c, c.node.name);
      return !!b && (makers.has(b) || getters.has(b));
    }
    if (p.isConditionalExpression()) {
      const live = windowGuard(p);
      return !!live && inertBranch(p.node[live === 'consequent' ? 'alternate' : 'consequent']) && isGlobal(p.get(live) as NodePath);
    }
    return false;
  };
  /** 全局对象（表达式 p 的值）只落到允许的地方 */
  const useOk = (p: NodePath, depth = 0): boolean => {
    const up = p.parentPath!;
    if (depth > 8) return false;
    if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && p.key === 'object') {
      const k = memberName(up.node as t.MemberExpression);
      return k !== null && safeName(k);
    }
    if (up.isVariableDeclarator() && p.key === 'init' && t.isIdentifier(up.node.id)) return holders.has(bindingAt(up, up.node.id.name));
    if (up.isAssignmentExpression({ operator: '=' }) && p.key === 'right' && t.isIdentifier(up.node.left)) return holders.has(bindingAt(up, up.node.left.name)) && (discarded(up) || useOk(up, depth + 1));
    if (up.isReturnStatement()) { const fn = up.getFunctionParent(); return !!fn && getters.has(fnBinding(fn)); }
    if (up.isConditionalExpression() && p.key !== 'test') return isGlobal(up) && useOk(up, depth + 1);
    return false;
  };
  // 从 special 出发找出候选的 G、H、F
  const seen = new Set<t.Node>();
  const flow = (p: NodePath): void => {
    if (seen.has(p.node)) return;
    seen.add(p.node);
    const up = p.parentPath!;
    const hold = (b: any): void => { if (b && !holders.has(b)) { holders.add(b); for (const r of b.referencePaths) flow(r); } };
    if (up.isVariableDeclarator() && p.key === 'init' && t.isIdentifier(up.node.id)) hold(bindingAt(up, up.node.id.name));
    else if (up.isAssignmentExpression({ operator: '=' }) && p.key === 'right' && t.isIdentifier(up.node.left)) { hold(bindingAt(up, up.node.left.name)); flow(up); }
    else if (up.isReturnStatement()) {
      const fn = up.getFunctionParent();
      const b = fn ? fnBinding(fn) : null;
      if (b && !getters.has(b)) { getters.add(b); for (const r of b.referencePaths) if (calledBare(r)) flow(r.parentPath!); }
    } else if (up.isConditionalExpression() && p.key !== 'test') flow(up);
  };
  const makerTarget = (m: NodePath): any => {
    const up = m.parentPath!;
    if (up.isVariableDeclarator() && m.key === 'init' && t.isIdentifier(up.node.id)) return bindingAt(up, up.node.id.name);
    if (up.isAssignmentExpression({ operator: '=' }) && m.key === 'right' && t.isIdentifier(up.node.left) && discarded(up)) return bindingAt(up, up.node.left.name);
    return null;
  };
  for (const p of special) {
    const name = (p.node as t.Identifier).name;
    if (name === 'Function' && p.key === 'callee' && globalGetterMaker(p.parentPath!)) {
      const m = p.parentPath!;
      if (m.key === 'callee' && calledBare(m)) flow(m.parentPath!);
      else {
        const F = makerTarget(m);
        if (F && !makers.has(F)) { makers.add(F); for (const r of F.referencePaths) if (calledBare(r)) flow(r.parentPath!); }
      }
    } else if (name === 'window' && !p.parentPath!.isUnaryExpression({ operator: 'typeof' })) flow(p);
  }
  const validMaker = (b: any): boolean => {
    const ws = writesOf(b);
    if (!ws || ws.length === 0 || !ws.every((w) => globalGetterMaker(w) && makerTarget(w) === b)) return false;
    return (b.referencePaths as NodePath[]).every((r) => calledBare(r) && useOk(r.parentPath!));
  };
  const validGetter = (b: any): boolean => {
    const fn = getterFn(b);
    if (!fn || b.constantViolations.length > 0) return false;
    const rets: NodePath<t.ReturnStatement>[] = [];
    fn.traverse({ Function(q: NodePath) { q.skip(); }, ReturnStatement(q: NodePath<t.ReturnStatement>) { rets.push(q); } } as any);
    if (rets.length === 0 || !rets.every((q) => !!q.node.argument && isGlobal(q.get('argument') as NodePath))) return false;
    return (b.referencePaths as NodePath[]).every((r) => calledBare(r) && useOk(r.parentPath!));
  };
  const validHolder = (b: any): boolean => {
    const ws = writesOf(b);
    return !!ws && ws.every((w) => isGlobal(w)) && (b.referencePaths as NodePath[]).every((r) => useOk(r));
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [set, valid] of [[makers, validMaker], [getters, validGetter], [holders, validHolder]] as const) {
      for (const b of [...set]) if (!valid(b)) { set.delete(b); changed = true; }
    }
  }
  // typeof window 守卫里、走不到的分支里的名字：所在的条件表达式整个是全局对象、并且只落到允许的地方
  const guardedBy = (p: NodePath): NodePath | null => {
    for (let q: NodePath = p; q.parentPath; q = q.parentPath) {
      const up = q.parentPath;
      if (up.isConditionalExpression()) {
        const live = windowGuard(up);
        if (live && (q.key === 'test' || q.key !== live)) return up;
      }
      if (!q.isExpression() || !up.isExpression()) return null;
    }
    return null;
  };
  const out = new Set<t.Node>();
  for (const p of special) {
    const name = (p.node as t.Identifier).name;
    let ok = false;
    if (name === 'Function') {
      const m = p.parentPath!;
      if (p.key === 'callee' && globalGetterMaker(m)) ok = m.key === 'callee' && calledBare(m) ? useOk(m.parentPath!) : makers.has(makerTarget(m));
    } else {
      const c = guardedBy(p);
      if (c) ok = isGlobal(c) && useOk(c);
      else if (name === 'window') ok = useOk(p);
    }
    if (ok) out.add(p.node);
  }
  return out;
}
