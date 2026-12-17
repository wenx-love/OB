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

/** 有没有实参都写死的普通调用（不建路径扫一遍） */
function hasCandidate(ast: File): boolean {
  let found = false;
  const fixed = (a: t.Node): boolean => t.isLiteral(a) || t.isUnaryExpression(a) || t.isBinaryExpression(a) || t.isAssignmentExpression(a) || t.isParenthesizedExpression(a);
  t.traverseFast(ast.program, (n) => { if (!found && t.isCallExpression(n) && t.isIdentifier(n.callee) && n.arguments.length && n.arguments.every(fixed)) found = true; });
  return found;
}

const isCallee = (p: NodePath): boolean => (t.isCallExpression(p.parent) || t.isOptionalCallExpression(p.parent) || t.isNewExpression(p.parent)) && p.parent.callee === p.node
  || (t.isTaggedTemplateExpression(p.parent) && p.parent.tag === p.node);

function decodeCalls(ast: File, scopes: Set<t.Node>, out: PureDecodeRecord[]): void {
  (traverse as any).cache?.clear?.();
  const calls = new Map<Binding, NodePath<t.CallExpression>[]>();
  traverse(ast, {
    CallExpression(p) {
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
