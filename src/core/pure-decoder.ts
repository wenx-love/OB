/**
 * 纯函数的字符串解码函数：不用断点，只看代码就能算出它返回什么（2026-12-17 用户，七麦 4072.*.js）。
 *
 *   !function (n) { … Jt = n(8, 21), Qt = n(22, 46) … }(function (a) {
 *     return function () { for (var n = arguments, t = "", e = 0, r = n.length; e < r; e++) t += a[n[e]]; return t };
 *   }(["p", "u", "s", "h", …]))
 *
 * 字符串表写死在代码里，没有旋转、没有缓存，同样的参数永远得到同样的字。还原视图原来只换断点核对过的解码调用（那是给会旋转数组、
 * 有内部状态的解码函数准备的）。这一种先证明它是纯的，再按代码算：
 *   1. 名字 → 函数：函数声明、只写过一次的变量、只调用一次的 IIFE 的形参（上例的 n）；后两种可以是「造函数的函数」立即调用的结果；
 *   2. 纯：函数里只写自己的局部变量；外面的变量只能是写死的字符串、数、数组，数组在整个脚本里只被按下标读；不碰 this、页面对象、
 *      没列出来的函数；
 *   3. 求值：一个很小的解释器，只认下面列出的写法，碰到别的、下标越界、步数太多都放弃，不猜。不用 eval，不执行页面的代码。
 * 结果必须是字符串，而且确实查过一张写死的表（或者用了 String.fromCharCode）：普通的小函数不算解码函数。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { memberName } from './global-object-idiom.js';
import { evalMayWrite } from './api-roles.js';
import { calledByName, iifeArgument, singleWrite, strip, sub, subs, usesArguments, type RunOrder, type SingleWrite } from './run-order.js';

type Prim = string | number | boolean | null | undefined;
interface Closure { fn: NodePath<t.Function>; env: Env }
type Value = Prim | Value[] | Closure;

class Bail extends Error {}
const bail = (): never => { throw new Bail(); };
const isFn = (v: Value): v is Closure => typeof v === 'object' && v !== null && !Array.isArray(v);
const prim = (v: Value): Prim => (typeof v === 'object' && v !== null ? bail() : v);
const truthy = (v: Value): boolean => (typeof v === 'object' && v !== null ? true : !!v);

/** 变量按绑定存，同名的不会混 */
class Env {
  private readonly vars = new Map<Binding, Value>();
  constructor(private readonly outer: Env | null, private readonly args: Value[] | null) {}
  find(b: Binding): Env | null { return this.vars.has(b) ? this : this.outer?.find(b) ?? null; }
  get(b: Binding): Value { return this.vars.get(b); }
  set(b: Binding, v: Value): void { this.vars.set(b, v); }
  /** 箭头函数没有自己的 arguments，用外面的 */
  argsOf(): Value[] | null { return this.args ?? this.outer?.argsOf() ?? null; }
}

const STRING_METHODS = new Set(['charAt', 'charCodeAt', 'codePointAt', 'indexOf', 'lastIndexOf', 'slice', 'substring', 'substr', 'split', 'concat', 'toLowerCase', 'toUpperCase', 'trim']);
/** 不改数组的。map 的回调能拿到数组本身，写死的表不许直接 map（readsOnly） */
const ARRAY_READS = new Set(['join', 'slice', 'concat', 'indexOf', 'map']);
/** 会改数组的：只会落在函数自己的数组上（写死的表这样用的，readsOnly 已经整个排除） */
const ARRAY_WRITES = new Set(['push', 'pop', 'shift', 'unshift', 'reverse']);
const BUILTINS = new Set(['String', 'Array', 'Number', 'parseInt', 'undefined', 'arguments']);
const MAX_STEPS = 200_000;

/** 这一处对写死的数组的引用只是读：X[i]、X.length、X.join(…)；不是赋值的左边、delete、被调用的 X[i](…) */
function readsOnly(ref: NodePath): boolean {
  const m = ref.parent, p = ref.parentPath?.parent;
  if (!t.isMemberExpression(m) || m.object !== ref.node || !p) return false;
  if ((t.isCallExpression(p) || t.isNewExpression(p) || t.isOptionalCallExpression(p)) && p.callee === m) {
    const k = memberName(m);
    return k !== null && k !== 'map' && t.isCallExpression(p) && ARRAY_READS.has(k);
  }
  return !writesMember(ref.parentPath!);
}
/** 成员表达式在被写的位置：赋值、解构的左边，++、delete，for (… in / of) 的左边；标签模板的标签（会以它为 this 调用）也算 */
export function writesMember(m: NodePath): boolean {
  const p = m.parent;
  return t.isTaggedTemplateExpression(p) || t.isUpdateExpression(p) || t.isUnaryExpression(p, { operator: 'delete' }) || t.isPattern(p) || t.isRestElement(p)
    || ((t.isAssignmentExpression(p) || t.isForXStatement(p)) && p.left === m.node) || (t.isObjectProperty(p) && t.isObjectPattern(m.parentPath?.parent));
}

const within = (b: Binding, p: NodePath): boolean => b.scope.path.node === p.node || !!b.scope.path.findParent((x) => x.node === p.node);

/**
 * root（解码函数，或者「造函数的函数」，这时 inner 是它返回的解码函数）整段代码能不能证明是纯的。
 * 用到的外面的变量收进 outside。这里看的是整段代码，不只是这次会走到的：别的参数走到的那一支也不能改表
 */
function provenPure(root: NodePath<t.Function>, inner: NodePath<t.Function> | null, outside: Set<Binding>): boolean {
  const own = inner ?? root;
  // 箭头函数的 arguments 是外面那一层的，能拿到表本身
  if (t.isArrowFunctionExpression(own.node) && usesArguments(own)) return false;
  const fine = (p: NodePath): boolean => {
    const n = p.node;
    if (t.isThisExpression(n) || t.isSuper(n) || t.isAwaitExpression(n) || t.isYieldExpression(n) || t.isNewExpression(n) || t.isTaggedTemplateExpression(n) || t.isClass(n)
      || t.isWithStatement(n) || t.isTryStatement(n) || t.isThrowStatement(n) || t.isForInStatement(n) || t.isImport(n) || t.isMetaProperty(n) || t.isDebuggerStatement(n)) return false;
    if (t.isFunction(n)) {
      if (n.async || n.generator || t.isObjectMethod(n)) return false;
      // 循环里建的函数各自记住那一轮的变量，解释器不模拟
      if (p.node !== root.node && t.isLoop(p.findParent((x) => x.node === root.node || t.isLoop(x.node))?.node)) return false;
    }
    const target = t.isAssignmentExpression(n) ? n.left : t.isUpdateExpression(n) ? n.argument : null;
    if (t.isUnaryExpression(n, { operator: 'delete' })) return false;
    if (target) {
      // 只许写自己的局部变量，和放在局部变量里的数组的一项
      const base = t.isMemberExpression(target) ? target.object : target;
      const b = t.isIdentifier(base) ? p.scope.getBinding(base.name) : undefined;
      if (!b || !within(b, own)) return false;
      // 改形参会连 arguments 一起改
      if (b.kind === 'param' && usesArguments(own)) return false;
    }
    if (!p.isReferencedIdentifier()) return true;
    const name = (n as t.Identifier).name, b = p.scope.getBinding(name);
    if (!b) return BUILTINS.has(name);
    if (!within(b, root)) { outside.add(b); return true; }
    if (!inner || within(b, inner)) return true;
    // 「造函数的函数」里的变量可能就是那张表：只许读，或者当函数调用
    const d = b.path.node;
    return readsOnly(p) || (t.isCallExpression(p.parent) && p.parent.callee === n) || (t.isVariableDeclarator(d) && (t.isStringLiteral(d.init) || t.isNumericLiteral(d.init)));
  };
  let ok = fine(root);
  if (ok) root.traverse({ enter(p) { if (!fine(p)) { ok = false; p.stop(); } } });
  return ok;
}

type Done = { ret: Value } | 'break' | 'continue' | null;

class Machine {
  /** 查过写死的表，或者用过 String.fromCharCode */
  tableUsed = false;
  private steps = 0;
  /** 调用时传进来的：从这里面取一项不算查表 */
  private readonly given = new Set<Value>();
  /** 正在执行的函数 */
  private readonly active = new Set<t.Node>();
  constructor(private readonly outside: Map<Binding, Value>) {}

  run(c: Closure, args: Value[]): Value {
    const first = !this.active.has(c.fn.node);
    this.active.add(c.fn.node);
    const v = this.body(c, args);
    if (first) this.active.delete(c.fn.node);
    return v;
  }

  private body(c: Closure, args: Value[]): Value {
    const env = new Env(c.env, t.isArrowFunctionExpression(c.fn.node) ? null : args);
    for (const a of [args, ...args]) this.given.add(a);
    subs(c.fn, 'params').forEach((p, i) => {
      const n = p.node;
      if (t.isIdentifier(n)) env.set(this.bindingOf(p), args[i]);
      else if (t.isRestElement(n) && t.isIdentifier(n.argument)) { const rest = args.slice(i); this.given.add(rest); env.set(this.bindingOf(sub(p, 'argument')), rest); }
      else if (t.isAssignmentPattern(n) && t.isIdentifier(n.left)) env.set(this.bindingOf(sub(p, 'left')), args[i] === undefined ? this.eval(sub(p, 'right'), env) : args[i]);
      else bail();
    });
    const body = sub(c.fn, 'body');
    if (!t.isBlockStatement(body.node)) return this.eval(body, env);
    const r = this.exec(body, env);
    return r && typeof r === 'object' ? r.ret : undefined;
  }

  private bindingOf(p: NodePath): Binding { return p.scope.getBinding((p.node as t.Identifier).name) ?? bail(); }
  private tick(): void { if (++this.steps > MAX_STEPS) bail(); }

  private exec(p: NodePath, env: Env): Done {
    this.tick();
    const n = p.node;
    switch (n.type) {
      case 'BlockStatement':
        for (const s of subs(p, 'body')) { const r = this.exec(s, env); if (r) return r; }
        return null;
      case 'ExpressionStatement': this.eval(sub(p, 'expression'), env); return null;
      case 'VariableDeclaration':
        for (const d of subs(p, 'declarations')) {
          const { id, init } = d.node as t.VariableDeclarator;
          if (!t.isIdentifier(id)) bail();
          if (init) env.set(this.bindingOf(sub(d, 'id')), this.eval(sub(d, 'init'), env));
          else if (n.kind !== 'var') env.set(this.bindingOf(sub(d, 'id')), undefined);
        }
        return null;
      case 'ReturnStatement': return { ret: n.argument ? this.eval(sub(p, 'argument'), env) : undefined };
      case 'IfStatement':
        if (truthy(this.eval(sub(p, 'test'), env))) return this.exec(sub(p, 'consequent'), env);
        return n.alternate ? this.exec(sub(p, 'alternate'), env) : null;
      case 'ForOfStatement': return this.forOf(p, n, env);
      case 'ForStatement':
      case 'WhileStatement':
      case 'DoWhileStatement': return this.loop(p, n, env);
      case 'BreakStatement': return n.label ? bail() : 'break';
      case 'ContinueStatement': return n.label ? bail() : 'continue';
      case 'FunctionDeclaration':
      case 'EmptyStatement': return null;
      default: return bail();
    }
  }

  private forOf(p: NodePath, n: t.ForOfStatement, env: Env): Done {
    const list = this.eval(sub(p, 'right'), env);
    if (n.await || !t.isVariableDeclaration(n.left) || !t.isIdentifier(n.left.declarations[0].id) || !(Array.isArray(list) || typeof list === 'string')) return bail();
    const id = sub(subs(sub(p, 'left'), 'declarations')[0], 'id');
    for (const x of list as Iterable<Value>) {
      this.tick();
      env.set(this.bindingOf(id), x);
      const r = this.exec(sub(p, 'body'), env);
      if (r === 'break') break;
      if (r && r !== 'continue') return r;
    }
    return null;
  }

  private loop(p: NodePath, n: t.ForStatement | t.WhileStatement | t.DoWhileStatement, env: Env): Done {
    if (t.isForStatement(n) && n.init) { if (t.isVariableDeclaration(n.init)) this.exec(sub(p, 'init'), env); else this.eval(sub(p, 'init'), env); }
    for (let first = t.isDoWhileStatement(n); ; first = false) {
      this.tick();
      if (!first && n.test && !truthy(this.eval(sub(p, 'test'), env))) return null;
      const r = this.exec(sub(p, 'body'), env);
      if (r === 'break') return null;
      if (r && r !== 'continue') return r;
      if (t.isForStatement(n) && n.update) this.eval(sub(p, 'update'), env);
    }
  }

  private read(p: NodePath, env: Env): Value {
    const name = (p.node as t.Identifier).name, b = p.scope.getBinding(name);
    if (!b) return name === 'undefined' ? undefined : name === 'arguments' ? env.argsOf() ?? bail() : bail();
    if (this.outside.has(b)) return this.outside.get(b);
    const e = env.find(b);
    if (e) return e.get(b);
    if (b.kind === 'hoisted' && t.isFunctionDeclaration(b.path.node) && !b.constantViolations.length) return { fn: b.path as NodePath<t.Function>, env };
    // var 在赋值之前是 undefined；let / const 在声明之前读会报错
    return b.kind === 'var' && t.isVariableDeclarator(b.path.node) && this.active.has(b.scope.block) ? undefined : bail();
  }

  private assign(target: NodePath, v: Value, env: Env): Value {
    const n = target.node;
    if (t.isIdentifier(n)) { const b = this.bindingOf(target); (env.find(b) ?? env).set(b, v); return v; }
    if (!t.isMemberExpression(n) || !n.computed) return bail();
    const o = this.eval(sub(target, 'object'), env), k = prim(this.eval(sub(target, 'property'), env));
    if (!Array.isArray(o) || typeof k !== 'number' || !Number.isInteger(k) || k < 0 || k > o.length) return bail();
    o[k] = v;
    return v;
  }

  eval(p: NodePath, env: Env): Value {
    this.tick();
    const n = p.node, at = (k: string): Value => this.eval(sub(p, k), env);
    switch (n.type) {
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral': return n.value;
      case 'NullLiteral': return null;
      case 'Identifier': return this.read(p, env);
      case 'ParenthesizedExpression': return at('expression');
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': return { fn: p as NodePath<t.Function>, env };
      case 'SequenceExpression': { let v: Value; for (const x of subs(p, 'expressions')) v = this.eval(x, env); return v; }
      case 'ConditionalExpression': return truthy(at('test')) ? at('consequent') : at('alternate');
      case 'LogicalExpression': {
        const a = at('left');
        return (n.operator === '&&' ? truthy(a) : n.operator === '||' ? !truthy(a) : a === null || a === undefined) ? at('right') : a;
      }
      case 'ArrayExpression': return subs(p, 'elements').map((x) => (x.node && t.isExpression(x.node) ? this.eval(x, env) : bail()));
      case 'TemplateLiteral': {
        const xs = subs(p, 'expressions');
        return n.quasis.map((q, i) => (q.value.cooked ?? bail()) + (xs[i] ? String(prim(this.eval(xs[i], env))) : '')).join('');
      }
      case 'UnaryExpression': {
        const v = at('argument');
        switch (n.operator) {
          case '!': return !truthy(v);
          case '-': return -(prim(v) as number);
          case '+': return +(prim(v) as number);
          case '~': return ~(prim(v) as number);
          case 'void': return undefined;
          default: return bail();
        }
      }
      case 'BinaryExpression': return t.isPrivateName(n.left) ? bail() : this.binary(n.operator, prim(at('left')), prim(at('right')));
      case 'UpdateExpression': {
        const old = Number(prim(at('argument'))), next = n.operator === '++' ? old + 1 : old - 1;
        this.assign(sub(p, 'argument'), next, env);
        return n.prefix ? next : old;
      }
      case 'AssignmentExpression': {
        if (n.operator === '=') return this.assign(sub(p, 'left'), at('right'), env);
        if (/^(?:&&|\|\||\?\?)=$/.test(n.operator)) return bail();
        const a = prim(at('left'));
        return this.assign(sub(p, 'left'), this.binary(n.operator.slice(0, -1), a, prim(at('right'))), env);
      }
      case 'MemberExpression': return this.member(p, n, env);
      case 'CallExpression': return this.callExpression(p, n, env);
      default: return bail();
    }
  }

  private binary(op: string, a: any, b: any): Prim {
    switch (op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return a / b;
      case '%': return a % b;
      case '**': return a ** b;
      case '|': return a | b;
      case '&': return a & b;
      case '^': return a ^ b;
      case '<<': return a << b;
      case '>>': return a >> b;
      case '>>>': return a >>> b;
      case '<': return a < b;
      case '<=': return a <= b;
      case '>': return a > b;
      case '>=': return a >= b;
      case '===': return a === b;
      case '!==': return a !== b;
      // eslint-disable-next-line eqeqeq
      case '==': return a == b;
      // eslint-disable-next-line eqeqeq
      case '!=': return a != b;
      default: return bail();
    }
  }

  private member(p: NodePath, n: t.MemberExpression, env: Env): Value {
    const o = this.eval(sub(p, 'object'), env);
    if (typeof o !== 'string' && !Array.isArray(o)) return bail();
    const k = n.computed ? prim(this.eval(sub(p, 'property'), env)) : memberName(n);
    if (k === 'length') return o.length;
    const i = typeof k === 'string' && /^(?:0|[1-9]\d{0,9})$/.test(k) ? Number(k) : k;
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0) return bail();
    // 没有传的参数是 undefined；表的下标越界会去读原型链，写死的表不该这样用，放弃
    if (i >= o.length) return o === env.argsOf() ? undefined : bail();
    if (!this.given.has(o)) this.tableUsed = true;
    return o[i];
  }

  private callExpression(p: NodePath, n: t.CallExpression, env: Env): Value {
    const callee = sub(p, 'callee'), c = callee.node;
    const args = (): Value[] => subs(p, 'arguments').flatMap((a): Value[] => {
      if (!t.isSpreadElement(a.node)) return [this.eval(a, env)];
      const v = this.eval(sub(a, 'argument'), env);
      return Array.isArray(v) ? v : bail();
    });
    if (t.isIdentifier(c) && !callee.scope.getBinding(c.name)) {
      const v = args().map(prim);
      if (c.name === 'parseInt' && v.length && v.length <= 2) return parseInt(String(v[0]), v[1] === undefined ? undefined : Number(v[1]));
      if (c.name === 'String' && v.length === 1) return String(v[0]);
      if (c.name === 'Number' && v.length === 1) return Number(v[0]);
      return bail();
    }
    if (t.isMemberExpression(c)) {
      const k = memberName(c), whole = builtinPath(callee);
      if (k === null) return bail();
      if (whole === 'String.fromCharCode' || whole === 'String.fromCharCode.apply') {
        const v = args(), codes = whole.endsWith('apply') ? v[1] : v;
        if (!Array.isArray(codes)) return bail();
        this.tableUsed = true;
        return String.fromCharCode(...codes.map((x) => Number(prim(x))));
      }
      // Array.from(arguments)、Array.prototype.slice.call(arguments)、[].map.call(arguments, f)
      const via = whole === 'Array.from' ? 'slice' : k === 'call' ? arrayMethod(sub(callee, 'object')) : null;
      if (via) {
        const v = args();
        if (!Array.isArray(v[0]) || !ARRAY_READS.has(via) || (whole === 'Array.from' && v.length !== 1)) return bail();
        const r = this.method(v[0], via, v.slice(1));
        if (this.given.has(v[0]) && via === 'slice') this.given.add(r);
        return r;
      }
      const o = this.eval(sub(callee, 'object'), env);
      return isFn(o) ? bail() : this.method(o, k, args());
    }
    const f = this.eval(callee, env);
    return isFn(f) ? this.run(f, args()) : bail();
  }

  private method(o: Value, k: string, args: Value[]): Value {
    if (typeof o === 'string') {
      if (!STRING_METHODS.has(k)) return bail();
      if (k === 'charAt' || k === 'charCodeAt' || k === 'codePointAt') {
        const i = args.length ? Number(prim(args[0])) : 0;
        if (!(i >= 0 && i < o.length)) return bail();
        if (!this.given.has(o)) this.tableUsed = true;
      }
      return (o as any)[k](...args.map(prim)) as Value;
    }
    if (Array.isArray(o)) {
      if (k === 'map') { const f = args[0]; return isFn(f) && f.fn.node.params.length <= 2 && !usesArguments(f.fn) ? o.map((x, i) => this.run(f, [x, i])) : bail(); }
      if (k === 'join') return o.some((x) => typeof x === 'object' && x !== null) ? bail() : o.join(args.length ? String(prim(args[0])) : ',');
      return ARRAY_READS.has(k) || ARRAY_WRITES.has(k) ? ((o as any)[k](...args) as Value) : bail();
    }
    if (typeof o === 'number' && k === 'toString') return o.toString(args.length ? Number(prim(args[0])) : 10);
    return bail();
  }
}

/** 没有同名局部变量的 String.fromCharCode、Array.from……：写成一串名字 */
function builtinPath(p: NodePath): string | null {
  const n = p.node;
  if (t.isIdentifier(n)) return p.scope.getBinding(n.name) ? null : n.name;
  if (!t.isMemberExpression(n)) return null;
  const k = memberName(n), o = builtinPath(sub(p, 'object'));
  return k && o ? o + '.' + k : null;
}
/** Array.prototype.slice、[].slice 的 slice */
function arrayMethod(p: NodePath): string | null {
  const n = p.node;
  if (!t.isMemberExpression(n)) return null;
  return builtinPath(sub(p, 'object')) === 'Array.prototype' || (t.isArrayExpression(n.object) && !n.object.elements.length) ? memberName(n) : null;
}

const quiet = <T>(f: () => T): T | null => { try { return f(); } catch (e) { if (e instanceof Bail || e instanceof RangeError) return null; throw e; } };

/** 写死的值：字面量、字面量的数组、"a|b|c".split("|")。算不出给 null */
function constant(p: NodePath): { v: Value } | null {
  let plain = true;
  t.traverseFast(p.node, (n) => { if (t.isIdentifier(n) || t.isFunction(n) || t.isThisExpression(n)) plain = plain && t.isIdentifier(n); });
  return plain ? quiet(() => ({ v: new Machine(new Map()).eval(p, new Env(null, null)) })) : null;
}
/** 调用处的实参：写死的数、字符串、布尔 */
export function constantArgument(p: NodePath): { v: string | number | boolean } | null {
  const n = p.node;
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return { v: n.value };
  if (!t.isUnaryExpression(n) && !t.isBinaryExpression(n) && !t.isParenthesizedExpression(n)) return null;
  const c = constant(p);
  return c && (typeof c.v === 'string' || typeof c.v === 'number' || typeof c.v === 'boolean') ? { v: c.v } : null;
}
/** 单个值，或者一层的数组 */
const flat = (v: Value): boolean => (Array.isArray(v) ? v.length > 0 && v.every((x) => typeof x !== 'object') : !isFn(v));

const isPlain = (n: t.Node): boolean => t.isFunctionExpression(n) || t.isArrowFunctionExpression(n);

export interface PureDecoder {
  name: string;
  /** 解码函数和它用到的外面的变量在哪里赋的值：调用要在这些之后 */
  writes: SingleWrite[];
  /** 返回的字符串；算不出、不是查表得来的：null */
  call(args: (string | number | boolean)[]): string | null;
}

/** 名字 b 是不是纯的解码函数；不是、或者证明不了：null */
export function pureDecoderOf(b: Binding): PureDecoder | null {
  const writes: SingleWrite[] = [];
  let expr: NodePath | null = null;
  if (b.kind === 'hoisted') {
    if (t.isFunctionDeclaration(b.path.node) && !b.constantViolations.length && !t.isProgram(b.scope.block) && !evalMayWrite(b.scope.block, b.identifier.name)) expr = b.path;
  } else if (b.kind === 'param') expr = iifeArgument(b);
  else { const w = singleWrite(b); if (w) { writes.push(w); expr = w.value; } }
  if (!expr) return null;
  expr = strip(expr);
  let root = expr as NodePath<t.Function>, inner: NodePath<t.Function> | null = null;
  if (!t.isFunction(expr.node)) {
    // 造函数的函数：function (a) { return function () {…} }([…])
    if (!t.isCallExpression(expr.node)) return null;
    const maker = strip(sub(expr, 'callee'));
    if (!isPlain(maker.node) || calledByName(maker)) return null;
    root = maker as NodePath<t.Function>;
    let ret: NodePath | null = sub(maker, 'body');
    if (t.isBlockStatement(ret.node)) { const last = subs(ret, 'body').slice(-1)[0]; ret = last && t.isReturnStatement(last.node) && last.node.argument ? sub(last, 'argument') : null; }
    inner = ret && isPlain(strip(ret).node) ? (strip(ret) as NodePath<t.Function>) : null;
    if (!inner) return null;
  }
  const used = new Set<Binding>();
  if (!provenPure(root, inner, used)) return null;
  const outside = new Map<Binding, Value>();
  for (const o of used) {
    if (o === b) return null;
    let from: NodePath | null = iifeArgument(o);
    if (!from) { const w = singleWrite(o); if (!w) return null; writes.push(w); from = w.value; }
    const c = constant(from);
    if (!c || !flat(c.v) || (Array.isArray(c.v) && !o.referencePaths.every(readsOnly))) return null;
    outside.set(o, c.v);
  }
  const none = new Env(null, null);
  let made: Value | null = { fn: root, env: none };
  if (inner) {
    const args = subs(expr, 'arguments').map((a) => (t.isExpression(a.node) ? constant(a) : null));
    if (args.some((a) => !a || !flat(a.v))) return null;
    made = quiet(() => new Machine(outside).run({ fn: root, env: none }, args.map((a) => a!.v)));
    if (made === null || !isFn(made) || made.fn.node !== inner.node) return null;
  }
  const fn = made as Closure, seen = new Map<string, string | null>();
  return {
    name: b.identifier.name,
    writes,
    call(args) {
      const key = JSON.stringify(args);
      let r = seen.get(key);
      if (r === undefined) {
        const m = new Machine(outside), v = quiet(() => m.run(fn, args.slice()));
        r = typeof v === 'string' && m.tableUsed ? v : null;
        seen.set(key, r);
      }
      return r;
    },
  };
}

/** 调用处 at 一定在解码函数（和它用到的表）准备好以后才执行 */
export const decoderReady = (d: PureDecoder, at: NodePath, order: RunOrder): boolean => d.writes.every((w) => order.after(w, at));
