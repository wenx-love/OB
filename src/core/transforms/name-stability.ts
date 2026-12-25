/**
 * 还原视图里要把一个名字的读取换成别的写法时，先看这个名字稳不稳：有没有别处改写、读取时赋值是不是已经执行过、
 * 有没有看不清内容的动态代码。命名空间别名（namespace-alias.ts）和写死的 key / iv（fixed-material.ts）共用。
 * 用绑定区分同名变量；没有声明的名字才以字符串为身份。
 */
import * as t from '@babel/types';
import type { Binding, NodePath, Scope } from '@babel/traverse';
import type { ImplicitGlobalAssignment } from '../dead-decoder.js';
import { evalStringInfo } from '../eval-scope.js';
import { freshScopes, traverseWhere } from '../quick-walk.js';
import { isWriteContext } from './read-only-objects.js';

export type SymbolKey = Binding | string;
export type Init = t.VariableDeclarator | t.AssignmentExpression;
export type Body = t.Program | t.BlockStatement;
export type Order = ReturnType<typeof executionOrder>;
/** 一个名字和给它赋初值的那一句。inner：隐式全局的赋值写在函数或块里（webpack 的模块函数），静态看不出它什么时候执行 */
export type Member = { id: t.Identifier; init: Init; body: Body; symbol: SymbolKey; inner?: true };
/** open：代码的内容或全局对象的去向查不清，但没有看到它碰这个名字——可以到页面里核对此刻的值 */
type Risk = { scope: Scope | null; names: Set<string> | null; reason: string; open?: true };

const CURRENT_HOSTS = new Set(['window', 'globalThis', 'self', 'frames']);
const HOSTS = new Set([...CURRENT_HOSTS, 'top', 'parent']);
const CODE = new Set(['eval', 'Function', 'setTimeout', 'setInterval']);
export const identity = (scope: Scope, name: string): SymbolKey => scope.getBinding(name) ?? name;
export const global = (s: SymbolKey) => typeof s === 'string' || s.scope.path.isProgram();
export const keyOf = (m: t.MemberExpression | t.OptionalMemberExpression) => !m.computed && t.isIdentifier(m.property)
  ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null;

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

/** 读取时别名是否已经建立。字符串：只有内容查不清的动态代码可能提前调用，写明是哪一处 */
export type When = boolean | string;
/** 函数声明会提升，原名可能在初始化之前就被调用；由 nameStability 按绑定、全局属性和动态代码判断 */
type EarlyCall = (fn: NodePath<t.FunctionDeclaration>, order: ReturnType<typeof executionOrder>, at: number) => When;

/** export function 同样提升，按里面的函数声明算 */
const declared = (p: NodePath): NodePath => (p.isExportNamedDeclaration() || p.isExportDefaultDeclaration()) && p.node.declaration ? p.get('declaration') as unknown as NodePath : p;

/** 在成员读取处向上找同一列表中的执行项，不能仅比较源码偏移（尤其是函数声明）。 */
function after(read: NodePath, order: ReturnType<typeof executionOrder>, at: number, early: EarlyCall, rotation = -1): When {
  for (let p: NodePath | null = read; p; p = p.parentPath) {
    const i = order.index.get(p.node);
    if (i === undefined) continue;
    if (i <= at) return false;
    const effect = order.firstEffect;
    const fn = declared(p);
    if (!fn.isFunctionDeclaration()) return true;
    if (effect < 0 || effect > at || (effect === rotation && at === rotation + 1)) return true;
    const may = early(fn, order, at);
    return typeof may === 'string' ? may : !may;
  }
  return false;
}

/** 只追踪没有重新赋值的函数声明和标识符别名。 */
export function functionOf(arg: t.Node, scope: Scope): t.Function | undefined {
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
  const unknown = () => { risks.push({ scope, names: null, reason: name + ' 的动态代码无法确定', ...(scope ? {} : { open: true as const }) }); };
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
function hostUse(p: NodePath, risks: Risk[], properties: Map<string, string>, set: Set<string>) {
  const up = p.parentPath;
  if (!up) return;
  if (up.isSequenceExpression() && up.node.expressions.at(-1) === p.node) return hostUse(up, risks, properties, set);
  const unknown = () => { risks.push({ scope: null, names: null, reason: '全局对象被传出或使用了动态键', open: true }); };
  if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === p.node) {
    const key = keyOf(up.node);
    if (key === null) return unknown();
    if (HOSTS.has(key)) return hostUse(up, risks, properties, set);
    if (CODE.has(key)) dynamicCode(up, key, risks);
    properties.set(key, '通过全局对象访问了 ' + key);
    if (isWriteContext(up)) set.add(key);
  } else if ((up.isCallExpression() || up.isNewExpression()) && up.node.arguments.includes(p.node as t.Expression)) {
    const [obj, key] = up.node.arguments;
    const fn = up.node.callee;
    if (obj === p.node && t.isMemberExpression(fn) && t.isIdentifier(fn.object) && ['Object', 'Reflect'].includes(fn.object.name) &&
        ['defineProperty', 'getOwnPropertyDescriptor', 'deleteProperty', 'set', 'get', 'has'].includes(keyOf(fn) ?? '') && t.isStringLiteral(key)) {
      properties.set(key.value, '通过全局对象访问了 ' + key.value);
      if (!/^(?:get|has)/.test(keyOf(fn)!)) set.add(key.value);
    } else unknown();
  } else if (up.isVariableDeclarator() || up.isAssignmentExpression() || up.isReturnStatement() || up.isSpreadElement() ||
             up.isObjectProperty() || up.isArrayExpression() || up.isOptionalCallExpression()) unknown();
}

/**
 * names：要判断的名字；targets：它们指向的名字（库、参数），只看有没有被改写。
 * collect：每一处「名字 = 值」的声明或赋值（已经确认写在语句列表里、是普通变量或隐式全局；不在脚本顶层的隐式全局带 inner）
 */
export function nameStability(ast: t.File, globals: ImplicitGlobalAssignment[], names: ReadonlySet<string>, targets: ReadonlySet<string>,
  collect: (m: Member & { path: NodePath<Init>; scope: Scope; afterRotation: boolean }, value: t.Node) => void) {
  freshScopes(ast);
  const implicit = new Map(globals.map((g) => [g.id, g]));
  const refs = new Map<SymbolKey, NodePath<t.Identifier>[]>();
  const writes = new Map<SymbolKey, t.Identifier[]>();
  const shadowed = new Set<SymbolKey>();
  const argsUsed = new Set<Scope>();
  const unsafeReceivers = new Set<t.Node>();
  const risks: Risk[] = [];
  const properties = new Map<string, string>();
  /** 经 window.X = … 之类改写过的全局属性 */
  const setProperties = new Set<string>();
  const initializers = new Set<t.Node>();
  const orders = new Map<Body, ReturnType<typeof executionOrder>>();
  function orderOf(body: Body) {
    if (!orders.has(body)) orders.set(body, executionOrder(body, initializers));
    return orders.get(body)!;
  }
  // var 的声明提升，但初值不提升。对象可能保存了 undefined；读取时名字却已经有新值。
  function initialized(s: SymbolKey, c: Member & { path: NodePath<Init> }, at: number): boolean {
    if (typeof s === 'string' || s.kind !== 'var') return true;
    const d = s.path;
    if (!d.isVariableDeclarator() || !t.isIdentifier(d.node.id)) return false;
    if (!d.node.init) return true;
    const parent = d.parentPath.parentPath;
    if (!(parent?.isProgram() || parent?.isBlockStatement())) return false;
    const order = orderOf(parent.node);
    const start = order.index.get(d.node);
    if (start === undefined) return false;
    return c.body === parent.node ? start < at : after(c.path, order, start, mayRunEarly) === true;
  }
  function assigned(p: NodePath<Init>, id: t.Node, value: t.Node | null | undefined) {
    if (!t.isIdentifier(id) || !value || !names.has(id.name)) return;
    const symbol = identity(p.scope, id.name);
    const stmt = p.getStatementParent();
    if (!stmt || !stmt.inList || !(stmt.parentPath.isProgram() || stmt.parentPath.isBlockStatement())) return;
    if (typeof symbol === 'string' && (!implicit.has(id) || p.isInStrictMode())) return;
    const inner = typeof symbol === 'string' && !stmt.parentPath.isProgram();
    if (typeof symbol !== 'string' && !['var', 'let', 'const'].includes(symbol.kind)) return;
    collect({ id, init: p.node, path: p, symbol, scope: p.scope, body: stmt.parentPath.node, afterRotation: !!implicit.get(id)?.afterRotation, ...(inner ? { inner } : {}) }, value);
  }
  // 一次按绑定分组，不为每个对象重新扫描脚本。
  const wanted = (n: t.Node) => t.isThisExpression(n) || t.isWithStatement(n) || (t.isIdentifier(n) &&
    (names.has(n.name) || targets.has(n.name) || HOSTS.has(n.name) || CODE.has(n.name) || n.name === 'arguments'));
  traverseWhere(ast, wanted, {
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) { assigned(p, p.node.id, p.node.init); },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      if (p.node.operator !== '=') return;
      if (hostSelfAssignment(p)) initializers.add(p.node);
      else assigned(p, p.node.left, p.node.right);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      if (t.isFunctionExpression(p.node.callee) && p.scope.path.isProgram() && installsFunctionsOnly(p)) initializers.add(p.node);
    },
    WithStatement(p: NodePath) { risks.push({ scope: p.scope, names: null, reason: 'with 使名字解析不确定' }); },
    ThisExpression(p: NodePath) {
      const owner = p.findParent((x) => (x.isFunction() && !x.isArrowFunctionExpression()) || x.isClass());
      if (!owner) {
        if (!initializers.has(p.parent)) hostUse(p, risks, properties, setProperties);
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
      if ((owner.isFunctionDeclaration() || owner.isFunctionExpression()) && !owner.isInStrictMode() && keyOf(m.node) !== null) hostUse(p, risks, properties, setProperties);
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
      if (!b && HOSTS.has(name) && !initializers.has(p.parent)) hostUse(p, risks, properties, setProperties);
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

  /** 代码里看不到确切位置的改写或调用：全局属性、动态代码、with。看到了名字的优先于查不清内容的（open） */
  function outside(s: SymbolKey, name: string): { reason: string; open: boolean } | undefined {
    if (global(s) && properties.has(name)) return { reason: properties.get(name)!, open: false };
    let open: string | undefined;
    for (const r of risks) {
      if ((r.names && !r.names.has(name)) || !(r.scope ? identity(r.scope, name) === s : global(s))) continue;
      if (!r.open) return { reason: r.reason, open: false };
      open ??= r.reason;
    }
    return open === undefined ? undefined : { reason: open, open: true };
  }
  /**
   * 提升的函数在 at 之前会不会被调用：看同一执行列表里 at 之前有没有取到它的名字；别的函数声明里用到它的，看那个函数会不会提前被调用。
   * 顶层函数同时是全局属性，window.read()、eval("read()") 也能调用它。
   */
  function mayRunEarly(fn: NodePath<t.FunctionDeclaration>, order: ReturnType<typeof executionOrder>, at: number, seen = new Set<Binding>()): When {
    const name = fn.node.id?.name;
    const binding = name ? fn.parentPath.scope.getBinding(name) : undefined;
    if (!name || !binding) return true;
    if (seen.has(binding)) return false;
    seen.add(binding);
    const out = outside(binding, name);
    if (out && !out.open) return true;
    let doubt = out?.reason;
    for (const r of binding.referencePaths) {
      let top: NodePath | null = r;
      while (top && !order.index.has(top.node)) top = top.parentPath;
      if (!top) return true;
      // export function read、export { read }、export default read：只是导出，这时没有调用
      if (top.isExportDeclaration() && (r === top || r.parentPath === top || r.parentPath?.isExportSpecifier())) continue;
      const user = declared(top);
      if (!user.isFunctionDeclaration()) {
        if (order.index.get(top.node)! <= at) return true;
        continue;
      }
      const via = mayRunEarly(user, order, at, seen);
      if (via === true) return true;
      if (via) doubt ??= via;
    }
    return doubt ?? false;
  }
  /** 不能替换的理由；open 表示只是查不清，可以到页面里核对 */
  function risk(s: SymbolKey, init?: Member): { reason: string; open: boolean } | undefined {
    const reason = shadowed.has(s) ? (typeof s === 'string' ? s : s.identifier.name) + ' 存在同名遮蔽' : rewritten(s, init);
    return reason ? { reason, open: false } : outside(s, typeof s === 'string' ? s : s.identifier.name);
  }
  function rewritten(s: SymbolKey, init?: Member): string | undefined {
    const name = typeof s === 'string' ? s : s.identifier.name;
    if (typeof s === 'string') {
      if (writes.get(s)?.some((n) => n !== init?.id)) return name + ' 被重新赋值或删除';
    } else if (init) {
      // let m; m = {...} 是首次初始化；已有初值的变量再赋对象不是新的一组别名。
      if (t.isAssignmentExpression(init.init) && (!s.path.isVariableDeclarator() || s.path.node.init)) return name + ' 被重新赋值';
      if (s.kind === 'module' || (s.kind === 'param' && argsUsed.has(s.scope))) return name + ' 是动态绑定或形参可经 arguments 改写';
      if (s.constantViolations.some((v) => v.node !== init.init)) return name + ' 被重新赋值';
    } else {
      if (s.kind === 'module' || (s.kind === 'param' && argsUsed.has(s.scope))) return name + ' 是动态绑定或形参可经 arguments 改写';
      if (s.constantViolations.length) return name + ' 被重新赋值';
    }
  }

  const ready = (read: NodePath, order: Order, at: number, rotation = -1): When => after(read, order, at, mayRunEarly, rotation);
  const setOnHost = (s: SymbolKey): boolean => global(s) && setProperties.has(typeof s === 'string' ? s : s.identifier.name);
  return { refs, unsafeReceivers, orderOf, initialized, rewritten, outside, setOnHost, risk, ready };
}
