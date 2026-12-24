/**
 * 固定调度表的另一种来源：局部字符串表、一次旋转初始化、按整数下标读表的函数。
 * 只求 switch 顺序；不执行脚本，不按同名调用批量替换。任一层无法证明就留给原来的拒绝流程。
 */
import * as t from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';
import { someNode } from '../quick-walk.js';
import { RunOrder, singleWrite } from '../run-order.js';
import { rotationTarget } from '../string-rotation.js';
import { readOnlyProperties } from './read-only-objects.js';

const id = (n: t.Node | undefined | null, name: string) => t.isIdentifier(n, { name });
const distinct = (...xs: string[]) => new Set(xs).size === xs.length && !xs.includes('arguments');
const numeric = (n: t.Node | undefined) => t.isNumericLiteral(n) && Number.isSafeInteger(n.value) ? n.value : null;
type Lookup = (index: number) => string | undefined;

/** function f(a,b){var v=…;return (f=function(a,b){return …})(a,b)}；表工厂也是这一形状（无参）。 */
function memo(b: Binding) {
  const fn = b.path.node;
  if (!t.isFunctionDeclaration(fn) || !fn.id || fn.async || fn.generator || fn.body.body.length !== 2 ||
      b.kind !== 'hoisted' || !t.isFunction(b.scope.block) || b.path.parent !== b.scope.block.body) return null;
  const [decl, ret] = fn.body.body;
  if (!t.isVariableDeclaration(decl) || decl.declarations.length !== 1 || !t.isReturnStatement(ret) || !t.isCallExpression(ret.argument)) return null;
  const { id: local, init } = decl.declarations[0], { callee, arguments: args } = ret.argument;
  if (!t.isIdentifier(local) || !init || !t.isAssignmentExpression(callee, { operator: '=' }) || !id(callee.left, fn.id.name) ||
      b.constantViolations.length !== 1 || b.constantViolations[0].node !== callee) return null;
  const inner = callee.right;
  if (!t.isFunctionExpression(inner) || inner.id || inner.async || inner.generator || inner.body.body.length !== 1 ||
      !t.isReturnStatement(inner.body.body[0]) || !fn.params.every(p => t.isIdentifier(p)) || !inner.params.every(p => t.isIdentifier(p))) return null;
  const params = fn.params.map(p => p.name), names = inner.params.map(p => p.name);
  if (!distinct(fn.id.name, local.name, ...params) || !distinct(local.name, ...names) || names.length !== params.length ||
      args.length !== params.length || !params.every((p, i) => id(args[i], p))) return null;
  return { init, local: local.name, names, result: inner.body.body[0].argument };
}

/** 自替换只改变函数身份：若代码还能比较、传出或改写它，即使返回值相同也不能消掉那次调用。 */
function localCallsOnly(root: Binding): boolean {
  const aliases = new Set([root]);
  for (const b of aliases) for (const ref of b.referencePaths) {
    const p = ref.parentPath;
    if (!p) return false;
    if (t.isCallExpression(p.node) && p.node.callee === ref.node && p.node.arguments.length === 1 && numeric(p.node.arguments[0]) !== null) continue;
    if (!t.isVariableDeclarator(p.node) || p.node.init !== ref.node || !t.isIdentifier(p.node.id)) return false;
    const alias = p.scope.getBinding(p.node.id.name);
    if (!alias?.constant || alias.path.node !== p.node || !['var', 'let', 'const'].includes(alias.kind)) return false;
    aliases.add(alias);
  }
  return true;
}

/** 只认函数体最前面的初始化（可能是逗号序列第一项），之前最多有提升声明和解码函数别名。 */
function startsBody(call: NodePath, decoder: Binding): boolean {
  const seq = call.parentPath;
  const statement = seq?.isSequenceExpression() && call.key === 0 ? seq.parentPath : seq;
  const fn = decoder.scope.block;
  if (!statement?.isExpressionStatement() || !t.isFunction(fn) || !t.isBlockStatement(fn.body) || statement.parent !== fn.body ||
      !fn.params.every(p => t.isIdentifier(p)) || typeof statement.key !== 'number') return false;
  return fn.body.body.slice(0, statement.key).every(s => t.isFunctionDeclaration(s) || (t.isVariableDeclaration(s) &&
    s.declarations.every(d => t.isIdentifier(d.id) && (!d.init || id(d.init, decoder.identifier.name)))));
}

function shiftsLeft(s: t.Statement, name: string): boolean {
  if (!t.isExpressionStatement(s) || !t.isCallExpression(s.expression)) return false;
  const m = s.expression.callee;
  return t.isMemberExpression(m) && !m.computed && id(m.property, 'push') && id(rotationTarget(s.expression), name);
}

/** 验证 (function(f){for(var read=d, a=f();;)try{if(…==…)break; a.push(a.shift())}catch(e){…}})(factory)。 */
function rotation(call: NodePath, decoder: Binding, table: string[], base: number, budget: { left: number }): number | null {
  const n = call.node;
  if (!t.isCallExpression(n) || n.arguments.length !== 1 || !t.isFunctionExpression(n.callee) || !startsBody(call, decoder)) return null;
  const fn = n.callee, param = fn.params[0], loop = fn.body.body[0];
  if (fn.async || fn.generator || fn.id || fn.params.length !== 1 || !t.isIdentifier(param) || fn.body.body.length !== 1 ||
      !t.isForStatement(loop) || loop.test || loop.update || !t.isVariableDeclaration(loop.init) || loop.init.declarations.length !== 2) return null;
  const [d, a] = loop.init.declarations;
  if (!t.isIdentifier(d.id) || !t.isIdentifier(a.id) || !id(d.init, decoder.identifier.name) ||
      !t.isCallExpression(a.init) || a.init.arguments.length || !id(a.init.callee, param.name) ||
      !distinct(param.name, d.id.name, a.id.name, decoder.identifier.name, 'parseInt') || call.scope.getBinding('parseInt')) return null;
  const body = t.isBlockStatement(loop.body) && loop.body.body.length === 1 ? loop.body.body[0] : loop.body;
  if (!t.isTryStatement(body) || body.finalizer || !body.handler || body.block.body.length !== 2 || body.handler.body.body.length !== 1 ||
      (body.handler.param && (!t.isIdentifier(body.handler.param) || body.handler.param.name === a.id.name))) return null;
  const [guard, shift] = body.block.body;
  if (!t.isIfStatement(guard) || guard.alternate || !t.isBreakStatement(guard.consequent) || guard.consequent.label ||
      !t.isBinaryExpression(guard.test) || !['===', '=='].includes(guard.test.operator) ||
      !shiftsLeft(shift, a.id.name) || !shiftsLeft(body.handler.body.body[0], a.id.name)) return null;

  // 只解释数字、四则运算和 parseInt(read(整数))。只动下标，最多看一圈，超出预算保留原结构。
  const read = d.id.name, values = table.map(s => Number.parseInt(s));
  function number(x: t.Node, pos: number, depth = 0): number {
    if (--budget.left < 0 || depth > 48) return NaN;
    if (t.isNumericLiteral(x)) return x.value;
    if (t.isUnaryExpression(x) && (x.operator === '-' || x.operator === '+')) return (x.operator === '-' ? -1 : 1) * number(x.argument, pos, depth + 1);
    if (t.isBinaryExpression(x)) {
      const l = number(x.left, pos, depth + 1), r = number(x.right, pos, depth + 1);
      switch (x.operator) { case '+': return l + r; case '-': return l - r; case '*': return l * r; case '/': return l / r; }
    }
    if (t.isCallExpression(x) && id(x.callee, 'parseInt') && x.arguments.length === 1) {
      const arg = x.arguments[0];
      if (t.isCallExpression(arg) && id(arg.callee, read) && arg.arguments.length === 1) {
        const idx = numeric(arg.arguments[0]);
        if (idx !== null && idx >= base && idx - base < values.length) return values[(idx - base + pos) % values.length];
      }
    }
    return NaN;
  }
  for (let pos = 0; pos < table.length && budget.left > 0; pos++) {
    const left = number(guard.test.left, pos), right = number(guard.test.right, pos);
    if (Number.isFinite(left) && left === right) return pos;
  }
  return null;
}

/** 给查表解码器共用：证明这个立即调用只是在旋转 decoder 读的那张字符串表，并算出转了 pos 格（0 = 没转）。 */
export function tableRotationOffset(call: NodePath<t.CallExpression>, decoder: Binding, table: string[], base: number, budget = { left: 1_000_000 }): number | null {
  return rotation(call, decoder, table, base, budget);
}

function buildLookup(b: Binding, budget: { left: number }): Lookup | null {
  const d = memo(b);
  if (!d || !d.names.length || !t.isCallExpression(d.init) || d.init.arguments.length || !t.isIdentifier(d.init.callee) ||
      !t.isMemberExpression(d.result) || !d.result.computed || !id(d.result.object, d.local)) return null;
  const index = d.result.property;
  if (!t.isAssignmentExpression(index, { operator: '-=' }) || !id(index.left, d.names[0])) return null;
  const factoryName = d.init.callee;
  const base = numeric(index.right), factory = b.path.scope.getBinding(factoryName.name);
  if (base === null || !factory || factory.scope !== b.scope || factory.referencePaths.length !== 2) return null;
  const f = memo(factory);
  if (!f || f.names.length || !id(f.result, f.local) || !t.isArrayExpression(f.init) || !f.init.elements.length ||
      f.init.elements.length > 65536 || !f.init.elements.every(x => t.isStringLiteral(x))) return null;
  const arg = factory.referencePaths.find(r => r.node !== factoryName);
  if (!arg?.parentPath || arg.listKey !== 'arguments' || arg.key !== 0 || !localCallsOnly(b) ||
      someNode(b.scope.block, x => t.isWithStatement(x) || (t.isCallExpression(x) && id(x.callee, 'eval')))) return null;
  const table = f.init.elements.map(x => x.value);
  const offset = rotation(arg.parentPath, b, table, base, budget);
  if (offset === null) return null;
  return i => i >= base && i - base < table.length ? table[(i - base + offset) % table.length] : undefined;
}

/** 缓存只在本轮 AST 内有效，按 Babel 绑定区分同名的函数和对象。 */
export class DispatchOrders {
  private readonly lookups = new Map<Binding, Lookup | null>();
  private readonly objects = new Map<Binding, ReturnType<typeof readOnlyProperties>>();
  private readonly order = new RunOrder();
  private readonly budget = { left: 1_000_000 };

  private lookup(b: Binding | undefined, at: NodePath, depth: number): Lookup | null {
    if (!b || depth > 16) return null;
    if (t.isVariableDeclarator(b.path.node) && t.isIdentifier(b.path.node.init)) {
      const w = singleWrite(b);
      if (!w || !this.order.after(w, at)) return null;
      return this.lookup(b.path.scope.getBinding(b.path.node.init.name), b.path, depth + 1);
    }
    if (!this.lookups.has(b)) this.lookups.set(b, buildLookup(b, this.budget));
    return this.lookups.get(b) ?? null;
  }

  private text(n: t.Node, at: NodePath, depth = 0): string | undefined {
    if (depth > 12 || --this.budget.left < 0) return;
    if (t.isStringLiteral(n)) return n.value;
    if (t.isCallExpression(n) && t.isIdentifier(n.callee) && n.arguments.length === 1) {
      const index = numeric(n.arguments[0]);
      if (index !== null) return this.lookup(at.scope.getBinding(n.callee.name), at, 0)?.(index);
    }
    if (!t.isMemberExpression(n) || !t.isIdentifier(n.object)) return;
    const key = n.computed ? this.text(n.property, at, depth + 1) : t.isIdentifier(n.property) ? n.property.name : undefined;
    const b = at.scope.getBinding(n.object.name);
    if (!b || key === undefined) return;
    if (!this.objects.has(b)) this.objects.set(b, readOnlyProperties(b));
    const value = this.objects.get(b)?.get(key)?.value;
    if (value) return this.text(value, b.path, depth + 1);
  }

  resolve(decl: NodePath, sw: t.SwitchStatement): string[] | null {
    const n = decl.node;
    if (!t.isVariableDeclarator(n) || !t.isCallExpression(n.init) || n.init.arguments.length !== 1 ||
        !t.isStringLiteral(n.init.arguments[0], { value: '|' }) || !t.isMemberExpression(n.init.callee)) return null;
    const method = n.init.callee;
    if (method.computed ? this.text(method.property, decl) !== 'split' : !id(method.property, 'split')) return null;
    const text = this.text(method.object, decl);
    if (!text || text.length > 65536) return null;
    const keys = text.split('|'), seen = new Set(keys);
    // 间接求出的顺序必须恰好覆盖每个分支；缺项、重复、未知键均不据此删除代码。
    return keys.length === sw.cases.length && seen.size === keys.length &&
      sw.cases.every(c => t.isStringLiteral(c.test) && seen.has(c.test.value)) ? keys : null;
  }
}
