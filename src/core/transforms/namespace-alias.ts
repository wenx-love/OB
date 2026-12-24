/** 命名空间别名只改变还原视图。保留原对象、属性初始化和方法调用的接收者。
 * 用绑定区分同名变量；没有声明的名字才以字符串为身份。全局数据属性在其他脚本里不被
 * 改写是显示时明确标注的假设，不把这类对象计入 provenObjects。
 */
import * as t from '@babel/types';
import type { Binding, NodePath, Scope } from '@babel/traverse';
import type { ImplicitGlobalAssignment } from '../dead-decoder.js';
import { evalStringInfo } from '../eval-scope.js';
import { freshScopes, traverseWhere, walk } from '../quick-walk.js';
import { isWriteContext, type ObjectRejection } from './read-only-objects.js';

type SymbolKey = Binding | string;
type Init = t.VariableDeclarator | t.AssignmentExpression;
type Body = t.Program | t.BlockStatement;
type Candidate = {
  id: t.Identifier; init: Init; path: NodePath<Init>; value: t.ObjectExpression; scope: Scope; body: Body;
  symbol: SymbolKey; afterRotation: boolean;
};
type Risk = { scope: Scope | null; names: Set<string> | null; reason: string };
type Read = { member: t.MemberExpression; target: string };
type Applied = { id: t.Identifier; init: Init; global: boolean; reads: Read[] };

const CURRENT_HOSTS = new Set(['window', 'globalThis', 'self', 'frames']);
const HOSTS = new Set([...CURRENT_HOSTS, 'top', 'parent']);
const CODE = new Set(['eval', 'Function', 'setTimeout', 'setInterval']);
const identity = (scope: Scope, name: string): SymbolKey => scope.getBinding(name) ?? name;
const global = (s: SymbolKey) => typeof s === 'string' || s.scope.path.isProgram();
const keyOf = (m: t.MemberExpression | t.OptionalMemberExpression) => !m.computed && t.isIdentifier(m.property)
  ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null;
const empty = (n: t.Node | null | undefined): n is t.ObjectExpression => t.isObjectExpression(n) && !n.properties.length;
const namespace = (n: t.Node | null | undefined): n is t.ObjectExpression => t.isObjectExpression(n) &&
  (!n.properties.length || n.properties.some((p) => t.isObjectProperty(p) && t.isIdentifier(p.value)));

/** 旧式初始化 IIFE 只声明函数并把函数挂到当前窗口时，函数体此时没有执行。
 * 不接受实参、默认参数、计算键或其他可执行语句，它们可能提前调用后面的提升函数。 */
function installsFunctionsOnly(p: NodePath<t.CallExpression>): boolean {
  const { callee, arguments: args } = p.node;
  if (args.length || !t.isFunctionExpression(callee) || callee.async || callee.generator || !callee.params.every(x => t.isIdentifier(x))) return false;
  const scope = p.get('callee').scope;
  return callee.body.body.every(s => {
    if (t.isFunctionDeclaration(s) || t.isEmptyStatement(s)) return true;
    if (!t.isExpressionStatement(s) || !t.isAssignmentExpression(s.expression, { operator: '=' })) return false;
    const { left, right } = s.expression;
    return t.isMemberExpression(left, { computed: false }) && t.isIdentifier(left.property) && left.property.name !== '__proto__' &&
      t.isIdentifier(left.object) && CURRENT_HOSTS.has(left.object.name) && !scope.getBinding(left.object.name) &&
      (t.isFunctionExpression(right) || t.isArrowFunctionExpression(right));
  });
}

/** 只拆语句列表里的逗号项和声明项，不把分支、短路、循环内的表达式当作无条件执行。 */
function executionOrder(body: Body, initializers: ReadonlySet<t.Node>) {
  const items: t.Node[] = [];
  const append = (n: t.Node): void => {
    if (t.isExpressionStatement(n)) append(n.expression);
    else if (t.isSequenceExpression(n)) n.expressions.forEach(append);
    else if (t.isVariableDeclaration(n)) n.declarations.forEach(append);
    else items.push(n);
  };
  body.body.forEach(append);
  const index = new Map(items.map((n, i) => [n, i]));
  // 提升的函数可能被前面的可执行语句调用。普通声明和简单引用的初始化不调用业务代码。
  const inert = (x: t.Node | null | undefined) => !x || t.isIdentifier(x) || t.isFunctionExpression(x) ||
    t.isArrowFunctionExpression(x) || (t.isLiteral(x) && !t.isTemplateLiteral(x));
  const firstEffect = items.findIndex((n) => {
    if (t.isFunctionDeclaration(n) || t.isEmptyStatement(n) || initializers.has(n)) return false;
    const v = t.isVariableDeclarator(n) && t.isIdentifier(n.id) ? n.init :
      t.isAssignmentExpression(n, { operator: '=' }) && t.isIdentifier(n.left) ? n.right : n;
    return !inert(v) && !(t.isObjectExpression(v) && v.properties.every((p) => t.isObjectProperty(p) && !p.computed && inert(p.value)));
  });
  return { items, index, firstEffect };
}

/** 在成员读取处向上找同一列表中的执行项，不能仅比较源码偏移（尤其是函数声明）。 */
function after(read: NodePath, order: ReturnType<typeof executionOrder>, at: number, rotation = -1) {
  for (let p: NodePath | null = read; p; p = p.parentPath) {
    const i = order.index.get(p.node);
    if (i === undefined) continue;
    if (i <= at) return false;
    const effect = order.firstEffect;
    return !p.isFunctionDeclaration() || effect < 0 || effect > at || (effect === rotation && at === rotation + 1);
  }
  return false;
}

/** 只追踪没有重新赋值的函数声明和标识符别名。 */
function functionOf(arg: t.Node, scope: Scope): t.Function | undefined {
  if (t.isFunction(arg)) return arg;
  if (!t.isIdentifier(arg)) return;
  const seen = new Set<Binding>();
  let b = scope.getBinding(arg.name);
  while (b?.constant && !seen.has(b)) {
    seen.add(b);
    if (b.path.isFunctionDeclaration()) return b.path.node;
    if (!b.path.isVariableDeclarator()) return;
    const init = b.path.node.init;
    if (!t.isIdentifier(init)) return t.isFunction(init) ? init : undefined;
    b = b.path.scope.getBinding(init.name);
  }
}

/** 直接 eval 还看得到本地绑定；间接 eval、Function 和字符串计时器只看全局。 */
function dynamicCode(p: NodePath, name: string, risks: Risk[]) {
  const parent = p.parentPath;
  const callee = parent?.isSequenceExpression() && parent.node.expressions.at(-1) === p.node ? parent : p;
  const up = callee.parentPath;
  const direct = name === 'eval' && p.isIdentifier() && up?.isCallExpression() && up.node.callee === p.node;
  const scope = direct ? p.scope : null;
  const unknown = () => { risks.push({ scope, names: null, reason: name + ' 的动态代码无法确定' }); };
  if (!(up?.isCallExpression() || up?.isOptionalCallExpression() || up?.isNewExpression()) || up.node.callee !== callee.node) {
    if (up?.isMemberExpression() && up.node.object === callee.node && keyOf(up.node) === 'prototype') return;
    if (!up?.isUnaryExpression({ operator: 'typeof' }) && !up?.isBinaryExpression() && !up?.isExpressionStatement()) unknown();
    return;
  }
  const args = up.node.arguments;
  if (!args.length || ((name === 'setTimeout' || name === 'setInterval') && functionOf(args[0], p.scope))) return;
  const names = new Set<string>();
  for (const a of name === 'Function' ? args : args.slice(0, 1)) {
    const text = t.isStringLiteral(a) ? a.value : t.isTemplateLiteral(a) && !a.expressions.length ? a.quasis[0].value.cooked : null;
    if (text == null) return unknown();
    const info = evalStringInfo(text);
    if (info.unknown || [...info.names].some((x) => CODE.has(x)) || /(?:window|globalThis|self|top|parent|frames|this)\s*\[(?!\s*(?:'[^'\\]*'|"[^"\\]*")\s*\])/.test(text)) return unknown();
    for (const n of info.names) names.add(n);
    // 也包含 window['name'] 这类字符串键。
    for (const m of text.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) names.add(m[0]);
  }
  risks.push({ scope, names, reason: name + ' 的字符串引用了相关名字' });
}

/** 旧式脚本常以 window = this, … 开头。只豁免顶层独立语句里的宿主自赋值；
 * foo(window = this) 和 g = window = this 仍然传出了赋值结果。 */
function hostSelfAssignment(a: NodePath<t.AssignmentExpression>): boolean {
  const { left, right } = a.node;
  if (!t.isIdentifier(left) || !HOSTS.has(left.name) || a.scope.getBinding(left.name)) return false;
  // 嵌套窗口里的 parent 和 top 不一定是当前窗口。
  const sameHost = t.isThisExpression(right) ? CURRENT_HOSTS.has(left.name) : t.isIdentifier(right, { name: left.name });
  if (!sameHost) return false;
  let stmt: NodePath | null = a.parentPath;
  while (stmt?.isSequenceExpression()) stmt = stmt.parentPath;
  return !!stmt?.isExpressionStatement() && stmt.parentPath.isProgram({ sourceType: 'script' });
}

/** window.location 与 window.mm 无关。只记下真正取用的全局属性；计算不出的键按未知处理。 */
function hostUse(p: NodePath, risks: Risk[], properties: Map<string, string>) {
  const up = p.parentPath;
  if (!up) return;
  if (up.isSequenceExpression() && up.node.expressions.at(-1) === p.node) return hostUse(up, risks, properties);
  const unknown = () => { risks.push({ scope: null, names: null, reason: '全局对象被传出或使用了动态键' }); };
  if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === p.node) {
    const key = keyOf(up.node);
    if (key === null) return unknown();
    if (HOSTS.has(key)) return hostUse(up, risks, properties);
    if (CODE.has(key)) dynamicCode(up, key, risks);
    properties.set(key, '通过全局对象访问了 ' + key);
  } else if ((up.isCallExpression() || up.isNewExpression()) && up.node.arguments.includes(p.node as t.Expression)) {
    const [obj, key] = up.node.arguments;
    const fn = up.node.callee;
    if (obj === p.node && t.isMemberExpression(fn) && t.isIdentifier(fn.object) && ['Object', 'Reflect'].includes(fn.object.name) &&
        ['defineProperty', 'getOwnPropertyDescriptor', 'deleteProperty', 'set', 'get', 'has'].includes(keyOf(fn) ?? '') && t.isStringLiteral(key)) {
      properties.set(key.value, '通过全局对象访问了 ' + key.value);
    } else unknown();
  } else if (up.isVariableDeclarator() || up.isAssignmentExpression() || up.isReturnStatement() || up.isSpreadElement() ||
             up.isObjectProperty() || up.isArrayExpression() || up.isOptionalCallExpression()) unknown();
}

export function inlineNamespaceAlias(ast: t.File, globals: ImplicitGlobalAssignment[]) {
  const applied: Applied[] = [], rejected: ObjectRejection[] = [];
  const implicit = new Map(globals.map((g) => [g.id, g]));
  const names = new Set<string>();
  const targets = new Set<string>();
  walk(ast, (n) => {
    if (t.isAssignmentExpression(n) && t.isMemberExpression(n.left) && t.isIdentifier(n.right)) targets.add(n.right.name);
    const obj = t.isVariableDeclarator(n) ? n.init : t.isAssignmentExpression(n) ? n.right : null;
    if (!namespace(obj)) return;
    const id = t.isVariableDeclarator(n) ? n.id : n.left;
    if (!t.isIdentifier(id)) return;
    names.add(id.name);
    for (const prop of obj.properties) if (t.isObjectProperty(prop) && t.isIdentifier(prop.value)) targets.add(prop.value.name);
  });
  if (!names.size || !targets.size) return { applied, rejected };
  freshScopes(ast);
  const candidates: Candidate[] = [];
  const refs = new Map<SymbolKey, NodePath<t.Identifier>[]>();
  const writes = new Map<SymbolKey, t.Identifier[]>();
  const shadowed = new Set<SymbolKey>();
  const argsUsed = new Set<Scope>();
  const unsafeReceivers = new Set<t.Node>();
  const risks: Risk[] = [];
  const properties = new Map<string, string>();
  const initializers = new Set<t.Node>();
  const orders = new Map<Body, ReturnType<typeof executionOrder>>();
  function orderOf(body: Body) {
    if (!orders.has(body)) orders.set(body, executionOrder(body, initializers));
    return orders.get(body)!;
  }
  // var 的声明提升，但初值不提升。对象可能保存了 undefined；读取时名字却已经有新值。
  function initialized(s: SymbolKey, c: Candidate, at: number): boolean {
    if (typeof s === 'string' || s.kind !== 'var') return true;
    const d = s.path;
    if (!d.isVariableDeclarator() || !t.isIdentifier(d.node.id)) return false;
    if (!d.node.init) return true;
    const parent = d.parentPath.parentPath;
    if (!(parent?.isProgram() || parent?.isBlockStatement())) return false;
    const order = orderOf(parent.node);
    const start = order.index.get(d.node);
    if (start === undefined) return false;
    return c.body === parent.node ? start < at : after(c.path, order, start);
  }
  function collect(p: NodePath<Init>, id: t.Node, value: t.Node | null | undefined) {
    if (!t.isIdentifier(id) || !namespace(value)) return;
    const symbol = identity(p.scope, id.name);
    const stmt = p.getStatementParent();
    if (!stmt || !stmt.inList || !(stmt.parentPath.isProgram() || stmt.parentPath.isBlockStatement())) return;
    if (typeof symbol === 'string' && (!implicit.has(id) || !stmt.parentPath.isProgram() || p.isInStrictMode())) return;
    if (typeof symbol !== 'string' && !['var', 'let', 'const'].includes(symbol.kind)) return;
    candidates.push({ id, init: p.node, path: p, value, symbol, scope: p.scope, body: stmt.parentPath.node, afterRotation: !!implicit.get(id)?.afterRotation });
  }
  // 一次按绑定分组，不为每个对象重新扫描脚本。
  const wanted = (n: t.Node) => t.isThisExpression(n) || t.isWithStatement(n) || (t.isIdentifier(n) &&
    (names.has(n.name) || targets.has(n.name) || HOSTS.has(n.name) || CODE.has(n.name) || n.name === 'arguments'));
  traverseWhere(ast, wanted, {
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) { collect(p, p.node.id, p.node.init); },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      if (p.node.operator !== '=') return;
      if (hostSelfAssignment(p)) initializers.add(p.node);
      else collect(p, p.node.left, p.node.right);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      if (t.isFunctionExpression(p.node.callee) && p.scope.path.isProgram() && installsFunctionsOnly(p)) initializers.add(p.node);
    },
    WithStatement(p: NodePath) { risks.push({ scope: p.scope, names: null, reason: 'with 使名字解析不确定' }); },
    ThisExpression(p: NodePath) {
      const owner = p.findParent((x) => (x.isFunction() && !x.isArrowFunctionExpression()) || x.isClass());
      if (!owner) {
        if (!initializers.has(p.parent)) hostUse(p, risks, properties);
        return;
      }
      const m = p.parentPath;
      // 普通 this.label 不影响别名。方法可写入或传出 this 时，不能把调用后的值当成初值。
      if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== p.node) {
        unsafeReceivers.add(owner.node);
        return;
      }
      const up = m.parentPath;
      if (isWriteContext(m) || ((up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === m.node)) unsafeReceivers.add(owner.node);
      // 非严格模式普通函数的无接收者调用也可能以全局对象为 this，只检查涉及的属性。
      if ((owner.isFunctionDeclaration() || owner.isFunctionExpression()) && !owner.isInStrictMode() && keyOf(m.node) !== null) hostUse(p, risks, properties);
    },
    Identifier(p: NodePath<t.Identifier>) {
      const n = p.node, name = n.name;
      if (!wanted(n)) return;
      const b = p.scope.getBinding(name);
      const s = b ?? name;
      if (b && b.identifier === n && b.scope.parent) shadowed.add(identity(b.scope.parent, name));
      if (!b && p.isBindingIdentifier()) {
        if (!writes.has(s)) writes.set(s, []);
        writes.get(s)!.push(n);
      }
      if (!p.isReferencedIdentifier()) return;
      if (!b && HOSTS.has(name) && !initializers.has(p.parent)) hostUse(p, risks, properties);
      if (!b && CODE.has(name)) dynamicCode(p, name, risks);
      if (!b && name === 'arguments') {
        const fn = p.findParent((x) => x.isFunction() && !x.isArrowFunctionExpression());
        if (fn) argsUsed.add(fn.scope);
      }
      if (!names.has(name)) return;
      if (!refs.has(s)) refs.set(s, []);
      refs.get(s)!.push(p);
    },
  });

  function risk(s: SymbolKey, init?: Candidate): string | undefined {
    const name = typeof s === 'string' ? s : s.identifier.name;
    if (shadowed.has(s)) return name + ' 存在同名遮蔽';
    if (typeof s === 'string') {
      if (writes.get(s)?.some((n) => n !== init?.id)) return name + ' 被重新赋值或删除';
    } else {
      // let m; m = {...} 是首次初始化；已有初值的变量再赋对象不是新的一组别名。
      if (init && t.isAssignmentExpression(init.init) && (!s.path.isVariableDeclarator() || s.path.node.init)) return name + ' 被重新赋值';
      if (s.kind === 'module' || (s.kind === 'param' && argsUsed.has(s.scope))) return name + ' 是动态绑定或形参可经 arguments 改写';
      if (s.constantViolations.some((v) => v.node !== init?.init)) return name + ' 被重新赋值';
    }
    if (global(s) && properties.has(name)) return properties.get(name);
    return risks.find((r) => (!r.names || r.names.has(name)) && (r.scope ? identity(r.scope, name) === s : global(s)))?.reason;
  }

  for (const c of candidates) {
    const uses = refs.get(c.symbol);
    if (!uses?.length) continue;
    const order = orderOf(c.body);
    const at = order.index.get(c.init);
    if (at === undefined) continue;
    const { id, value, init } = c;
    const seen = new Set<string>();
    const reject = (reason: string, code: ObjectRejection['code'] = 'namespace-alias') => {
      if (seen.has(reason)) return;
      seen.add(reason);
      rejected.push({ object: id.name, objectRange: { start: init.start ?? null, end: init.end ?? null },
        line: id.loc?.start.line ?? 0, column: id.loc?.start.column ?? -1, code, message: '别名保留：' + reason });
    };
    const props = new Map<string, { target: string; at: number }>();
    const values = new Map<string, t.Node>();
    const setup = new Set<t.MemberExpression>();
    function add(key: string | null, v: t.Node, i: number) {
      if (key === null || key === '__proto__' || values.has(key)) return false;
      values.set(key, v);
      if (t.isIdentifier(v)) props.set(key, { target: v.name, at: i });
      return true;
    }
    let invalid = !value.properties.every((p) => {
      if (t.isSpreadElement(p) || p.computed || (t.isObjectMethod(p) && p.kind !== 'method')) return false;
      const key = t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) || t.isNumericLiteral(p.key) ? String(p.key.value) : null;
      return add(key, t.isObjectMethod(p) ? p : p.value, at);
    });
    if (empty(value)) {
      for (let i = at + 1; i < order.items.length; i++) {
        const a = order.items[i];
        if (!t.isAssignmentExpression(a, { operator: '=' }) || !t.isMemberExpression(a.left) || !t.isIdentifier(a.left.object, { name: id.name })) break;
        if (!add(keyOf(a.left), a.right, i)) { invalid = true; break; }
        setup.add(a.left);
      }
    }
    if (invalid) { reject('对象包含动态、重复或非普通属性', 'non-plain-literal'); continue; }
    if (!props.size) continue;
    const problem = risk(c.symbol, c);
    if (problem) { reject(problem); continue; }
    const pending: { path: NodePath<t.MemberExpression>; target: string }[] = [];
    for (const r of uses) {
      const m = r.parentPath;
      if (!(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== r.node) {
        reject('对象本身被传出或参与运算', 'escapes'); invalid = true; break;
      }
      if (m.isMemberExpression() && setup.has(m.node)) continue;
      const key = keyOf(m.node);
      if (key === null || isWriteContext(m)) {
        reject(key === null ? '对象使用动态键' : '属性 ' + key + ' 被写入或删除', 'written'); invalid = true; break;
      }
      const prop = props.get(key);
      const up = m.parentPath;
      const receiver = ((up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === m.node) ||
        (up.isTaggedTemplateExpression() && up.node.tag === m.node);
      if (receiver) {
        const v = values.get(key);
        if (!v) { reject('调用继承方法可能传出或改写对象', 'escapes'); invalid = true; break; }
        const fn = functionOf(v, c.scope);
        if (fn && unsafeReceivers.has(fn)) { reject(key + ' 可能通过 this 改写或传出对象', 'function-uses-this'); invalid = true; break; }
        reject(key + ' 作为方法调用，保留 this'); continue;
      }
      if (!prop) continue;
      if (!m.isMemberExpression() || !after(m, order, prop.at, c.afterRotation ? at - 1 : -1)) {
        reject(key + ' 是可选访问或可能在初始化前读取'); continue;
      }
      const name = prop.target, source = identity(c.scope, name);
      if (source === c.symbol || !t.isValidIdentifier(name) || name === 'arguments' || identity(m.scope, name) !== source) {
        reject(name + ' 无法解析到相同绑定'); continue;
      }
      const why = risk(source);
      if (why) { reject(why); continue; }
      if (!initialized(source, c, prop.at)) { reject(name + ' 的 var 初值可能尚未执行'); continue; }
      pending.push({ path: m, target: name });
    }
    if (invalid || !pending.length) continue;
    const reads = pending.map(({ path, target }) => {
      const member = path.node;
      // 继承每个读取点的位置，而非声明处的位置；保留裸值的参数、初始化、返回等上下文。
      path.replaceWith(t.inherits(t.identifier(target), member));
      return { member, target };
    });
    applied.push({ id, init, global: global(c.symbol) || reads.some((r) => global(identity(c.scope, r.target))), reads });
  }
  return { applied, rejected };
}
