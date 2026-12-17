/**
 * 纯函数解码的调用换成字符串，存着它们的名字也换成值（2026-12-17 用户，七麦 4072.*.js）。
 *
 *   Jt = n(8, 21), Y = n(20, 5, 12, B = 1, 5, …), … (0, i[Jt])(…)
 *   → Jt = "cv", Y = (B = 1, "requestAnimationFrame"), … (0, i["cv"])(…)
 *
 * 1. 解码调用：哪个名字是纯的解码函数、算出来是什么，见 ../pure-decoder.ts；实参都写死的才换。实参里夹着的赋值（B = 1）有作用，留下。
 * 2. 别名：和解码函数声明在同一个函数里、只写过一次、写的是字面量的变量（这类混淆把数字、字符串都提到最前面起别名：Jt = "cv"、B = 1）。
 *    一定在赋值之后才执行的读取换成值（../run-order.ts）。没有解码函数的脚本，普通写着字面量的变量不动。
 * 换上去的字面量带着原来那一处的位置，两栏对得上。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { traverse, generate } from './_common.js';
import { constantArgument, decoderReady, pureDecoderOf } from '../pure-decoder.js';
import { RunOrder, singleWrite, sub, subs } from '../run-order.js';
import { freshScopes, someNode, traverseWhere, walk } from '../quick-walk.js';
import type { SourceRange } from './control-flow-recovery.js';

export interface PureDecodeRecord {
  rule: 'pure-decoder' | 'decoded-local';
  range: SourceRange;
  original: string;
  replaced: string;
}

/** 几轮之间记着的：scopes 是找到过解码函数的那些函数；null：第一轮没有找到，后面不用再看 */
export interface PureDecodeState { scopes: Set<t.Node> | null }
export const newPureDecodeState = (): PureDecodeState => ({ scopes: new Set() });

const compact = (n: t.Node): string => generate(n as any, { compact: true, comments: false }).code;
const rangeOf = (n: t.Node): SourceRange => ({ start: n.start ?? null, end: n.end ?? null });
const at = <T extends t.Node>(n: T, from: t.Node): T => { n.start = from.start; n.end = from.end; n.loc = from.loc; return n; };

/** 实参：写死的值，或者 B = 写死的值 */
function argumentOf(p: NodePath): { v: string | number | boolean; effect?: t.AssignmentExpression } | null {
  const n = p.node;
  if (t.isAssignmentExpression(n, { operator: '=' }) && t.isIdentifier(n.left)) {
    const c = constantArgument(sub(p, 'right'));
    return c ? { v: c.v, effect: n } : null;
  }
  return constantArgument(p);
}

const fixed = (a: t.Node): boolean => t.isLiteral(a) || t.isUnaryExpression(a) || t.isBinaryExpression(a) || t.isAssignmentExpression(a) || t.isParenthesizedExpression(a);
/** 实参都写死的普通调用：被调用的名字 */
const fixedCall = (n: any): string | null => (n.type === 'CallExpression' && t.isIdentifier(n.callee) && n.arguments.length && n.arguments.every(fixed) ? n.callee.name : null);
const bare = (n: t.Node | null | undefined): t.Node | null | undefined => (t.isParenthesizedExpression(n) ? bare(n.expression) : n);
const READS_TEXT = new Set(['fromCharCode', 'charAt', 'charCodeAt', 'codePointAt']);
/**
 * 可能是纯的解码函数（或者造它的函数）：查过表（X[i]、fromCharCode、charAt），没有一看就不纯的写法（../pure-decoder.ts 的 provenPure）。
 * webpack 的 n(123) 到处都是，n 是模块函数的形参、或者那个带缓存的 require：不为它们建作用域
 */
function mayDecode(fn: t.Node | null | undefined): boolean {
  const n = bare(fn);
  if (!t.isFunction(n) || n.async || n.generator) return false;
  let reads = false;
  const impure = someNode(n, (x) => {
    switch (x.type) {
      case 'ThisExpression': case 'Super': case 'AwaitExpression': case 'YieldExpression': case 'NewExpression': case 'TaggedTemplateExpression': case 'ClassExpression': case 'ClassDeclaration':
      case 'WithStatement': case 'TryStatement': case 'ThrowStatement': case 'ForInStatement': case 'Import': case 'MetaProperty': case 'DebuggerStatement': case 'ObjectMethod': return true;
      case 'UnaryExpression': return x.operator === 'delete';
      case 'MemberExpression': if (x.computed || READS_TEXT.has(x.property.name)) reads = true; return false;
      default: return false;
    }
  });
  return !impure && reads;
}
/** 一个名字的值：解码函数，或者「造函数的函数」立即调用的结果 */
const mayBeDecoder = (value: t.Node | null | undefined): boolean => { const v = bare(value); return mayDecode(t.isCallExpression(v) ? v.callee : v); };

/** 实参都写死的调用里，哪些名字有可能是解码函数（不看作用域，同名的都算；不建路径） */
function candidateNames(ast: File): Set<string> {
  const called = new Set<string>(), out = new Set<string>();
  walk(ast.program, (n) => { const name = fixedCall(n); if (name) called.add(name); });
  if (!called.size) return out;
  const add = (id: t.Node | null | undefined, value: () => boolean): void => { if (t.isIdentifier(id) && called.has(id.name) && !out.has(id.name) && value()) out.add(id.name); };
  walk(ast.program, (n) => {
    if (n.type === 'FunctionDeclaration') add(n.id, () => mayDecode(n));
    else if (n.type === 'VariableDeclarator') add(n.id, () => mayBeDecoder(n.init));
    else if (n.type === 'AssignmentExpression') add(n.left, () => mayBeDecoder(n.right));
    else if (n.type === 'CallExpression') {
      // 只调用一次的函数的形参：值是对应的实参（f.call(this, …) 差一个）
      const c = bare(n.callee), f = t.isFunction(c) ? c : t.isMemberExpression(c) ? bare(c.object) : null;
      if (t.isFunction(f)) f.params.forEach((p, i) => add(p, () => mayBeDecoder(n.arguments[f === c ? i : i + 1])));
    }
  });
  return out;
}
/** 有没有实参都写死的普通调用 */
const hasCandidate = (ast: File): boolean => someNode(ast.program, (n) => fixedCall(n) !== null);

const isCallee = (p: NodePath): boolean => (t.isCallExpression(p.parent) || t.isOptionalCallExpression(p.parent) || t.isNewExpression(p.parent)) && p.parent.callee === p.node
  || (t.isTaggedTemplateExpression(p.parent) && p.parent.tag === p.node);

function decodeCalls(ast: File, scopes: Set<t.Node>, out: PureDecodeRecord[]): void {
  freshScopes(ast);
  const names = candidateNames(ast);
  if (!names.size) return;
  const calls = new Map<Binding, NodePath<t.CallExpression>[]>();
  traverseWhere(ast, (n) => n.type === 'CallExpression' && t.isIdentifier(n.callee) && names.has(n.callee.name), {
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isIdentifier(c) || !p.node.arguments.length || isCallee(p)) return;
      const b = p.scope.getBinding(c.name);
      if (!b || t.isProgram(b.scope.block)) return;
      const list = calls.get(b);
      if (list) list.push(p); else calls.set(b, [p]);
    },
  });
  const order = new RunOrder(), todo: { p: NodePath<t.CallExpression>; value: string; effects: t.AssignmentExpression[] }[] = [];
  for (const [b, list] of calls) {
    const ready = list.map((p) => ({ p, args: subs(p, 'arguments').map(argumentOf) })).filter((x) => x.args.every((a) => a !== null));
    const d = ready.length ? pureDecoderOf(b) : null;
    if (!d) continue;
    for (const { p, args } of ready) {
      const value = d.call(args.map((a) => a!.v));
      if (value === null || !decoderReady(d, p, order)) continue;
      todo.push({ p, value, effects: args.flatMap((a) => (a!.effect ? [a!.effect] : [])) });
      const fn = b.scope.getFunctionParent();
      if (fn) scopes.add(fn.block);
    }
  }
  for (const { p, value, effects } of todo) {
    const n = p.node, lit = at(t.stringLiteral(value), n), next = effects.length ? at(t.sequenceExpression([...effects, lit]), n) : lit;
    out.push({ rule: 'pure-decoder', range: rangeOf(n), original: compact(n), replaced: compact(next) });
    p.replaceWith(next);
    p.skip();
  }
}

/** 赋的值是字面量：Jt = "cv"、C = 70538、z = -1；Y = (B = 1, "…") 取最后一项 */
function literalOf(n: t.Node): t.Expression | null {
  if (t.isParenthesizedExpression(n)) return literalOf(n.expression);
  if (t.isSequenceExpression(n)) return literalOf(n.expressions[n.expressions.length - 1]);
  if (t.isUnaryExpression(n, { operator: '-' }) && t.isNumericLiteral(n.argument)) return n;
  return t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) ? n : null;
}

function inlineAliases(ast: File, scopes: Set<t.Node>, out: PureDecodeRecord[]): void {
  (traverse as any).cache?.clear?.();
  const fns: NodePath<t.Function>[] = [];
  traverse(ast, { Function(p) { if (scopes.has(p.node)) fns.push(p); } });
  const order = new RunOrder(), todo: { r: NodePath; value: t.Expression; name: string }[] = [];
  for (const fn of fns) {
    for (const [name, b] of Object.entries(fn.scope.bindings)) {
      if (!b.referenced) continue;
      const w = singleWrite(b), value = w ? literalOf(w.value.node) : null;
      if (!w || !value) continue;
      for (const r of b.referencePaths) {
        if (!t.isIdentifier(r.node, { name }) || isCallee(r) || t.isUnaryExpression(r.parent, { operator: 'delete' }) || t.isUnaryExpression(r.parent, { operator: 'typeof' })) continue;
        if (order.after(w, r)) todo.push({ r, value, name });
      }
    }
  }
  for (const { r, value, name } of todo) {
    const n = r.node, parent = r.parent, lit = at(t.cloneNode(value, true, true), n);
    if (t.isObjectProperty(parent) && parent.shorthand && parent.value === n) parent.shorthand = false;
    out.push({ rule: 'decoded-local', range: rangeOf(n), original: name, replaced: compact(lit) });
    r.replaceWith(lit);
    r.skip();
  }
}

/** 原地修改语法树；每次都重新建立作用域信息。没有这种解码函数的脚本只看第一轮 */
export function inlinePureDecoders(ast: File, state: PureDecodeState): PureDecodeRecord[] {
  const out: PureDecodeRecord[] = [], { scopes } = state;
  if (!scopes) return out;
  if (hasCandidate(ast)) decodeCalls(ast, scopes, out);
  if (!scopes.size) { state.scopes = null; return out; }
  inlineAliases(ast, scopes, out);
  return out;
}
