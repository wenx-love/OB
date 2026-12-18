/**
 * 一帧调用里面那个函数的那一行，交过去的实参是什么（2026-12-18 观鸟记录 birdreport 的 sign）。
 * 记录加密调用时，按写法挑出的函数只读两帧的变量，往上找到的函数只读它自己那一帧。消息一层层传进 MD5 库，读到的几帧都拿着它；
 * 再往外的那一帧（网站自己的 beforeSend，和库打包在同一个脚本里）谁都没读，面板就按「第一个不在库那个脚本里的帧」把加密位置标到了 jQuery 的 ajax 上。
 * 这里看那一帧调用里面那个函数的那一行，交过去的是什么：
 *  - at：调试器给的这一帧的位置（在被调函数那一段、实参之前，同 arg-fields.ts）；index：里面那个函数的第几个参数拿着这个值
 *  - param：是这个函数自己的参数，这次调用之前没改过：值是从更外面传进来的
 *  - local：是别的名字（函数里的变量、闭包里的、全局的）：值是这个函数手里的
 *  - expr：现写的式子（拼接、调用、取属性、字面量……）：值是在这一行给出的
 *  - null：看不出来（找不到调用、展开的实参、apply / bind、调用前可能改过的参数、arguments、eval、with）
 */
import * as t from '@babel/types';

export type PassKind = { kind: 'param' | 'local'; name: string } | { kind: 'expr' } | null;

/** 从整棵树往下，一路走进包着 at 的节点（由外到里） */
function chainAt(root: t.Node, at: number): t.Node[] {
  const out: t.Node[] = [];
  let n: t.Node | null = root;
  while (n) {
    out.push(n);
    let next: t.Node | null = null;
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const v = (n as unknown as Record<string, unknown>)[k];
      for (const c of Array.isArray(v) ? v : [v]) {
        const x = c as t.Node | null;
        if (x && typeof x.type === 'string' && x.start != null && x.end != null && x.start <= at && at < x.end) { next = x; break; }
      }
      if (next) break;
    }
    n = next;
  }
  return out;
}

const paramNames = (f: t.Function): (string | null)[] => f.params.map((x) => (t.isIdentifier(x) ? x.name : t.isAssignmentPattern(x) && t.isIdentifier(x.left) ? x.left.name : null));
const binds = (p: t.Node | null | undefined, name: string): boolean => !!p && Object.prototype.hasOwnProperty.call(t.getBindingIdentifiers(p), name);
const keyOf = (m: t.MemberExpression | t.OptionalMemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);
const within = (n: t.Node, o: t.Node): boolean => o.start! <= n.start! && n.end! <= o.end!;

/**
 * f 里（不进里面的函数）这个参数在 call 之前可能改过、被别的声明遮住，或者用了 arguments（长度以外）、eval、with：看不准。
 * 「之前」：写在 call 前面的，或者和 call 在同一个循环里的；赋值的右边包着 call 的（r = g(r)）是交过去以后才改的，不算
 */
function unsure(f: t.Function, name: string, call: t.Node, loops: t.Node[]): boolean {
  let bad = false;
  const early = (n: t.Node): boolean => n.start! < call.start! || loops.some((l) => within(n, l));
  const visit = (v: unknown, parent: t.Node | null): void => {
    if (bad || !v || typeof (v as t.Node).type !== 'string') return;
    const n = v as t.Node;
    if (t.isFunction(n)) return;
    if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' }))) { bad = true; return; }
    if (t.isIdentifier(n, { name: 'arguments' }) && !(parent && t.isMemberExpression(parent) && parent.object === n && keyOf(parent) === 'length')) { bad = true; return; }
    if (t.isAssignmentExpression(n) && binds(t.isLVal(n.left) ? n.left : null, name) && !within(call, n.right) && early(n)) { bad = true; return; }
    if (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name }) && early(n)) { bad = true; return; }
    if ((t.isForInStatement(n) || t.isForOfStatement(n)) && t.isIdentifier(n.left, { name })) { bad = true; return; }
    if (t.isVariableDeclarator(n) && binds(n.id, name)) { bad = true; return; }
    if ((t.isFunctionDeclaration(n) || t.isClassDeclaration(n)) && n.id?.name === name) { bad = true; return; }
    if (t.isCatchClause(n) && binds(n.param, name)) { bad = true; return; }
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const c = (n as unknown as Record<string, unknown>)[k];
      if (Array.isArray(c)) for (const x of c) visit(x, n);
      else visit(c, n);
    }
  };
  for (const k of t.VISITOR_KEYS[f.body.type] ?? []) {
    const c = (f.body as unknown as Record<string, unknown>)[k];
    if (Array.isArray(c)) for (const x of c) visit(x, f.body);
    else visit(c, f.body);
  }
  // 箭头函数直接返回一个式子：f.body 就是那个式子
  if (!t.isBlockStatement(f.body)) visit(f.body, null);
  return bad;
}

export function passAt(ast: t.File, items: { at: number; index: number }[]): PassKind[] {
  return items.map(({ at, index }): PassKind => {
    const chain = chainAt(ast, at);
    // 这个位置上的调用：at 在被调函数那一段（实参之前）的，里面最小的那个
    let ci = -1;
    for (let i = chain.length - 1; i >= 0 && ci < 0; i--) {
      const n = chain[i];
      if (!t.isCallExpression(n) && !t.isNewExpression(n) && !t.isOptionalCallExpression(n)) continue;
      const argsAt = n.arguments.length ? n.arguments[0].start ?? n.end! : n.end!;
      if (at >= n.start! && at < argsAt) ci = i;
    }
    if (ci < 0) return null;
    const call = chain[ci] as t.CallExpression | t.NewExpression | t.OptionalCallExpression;
    let k = index;
    const cal = call.callee;
    if (!t.isNewExpression(call) && (t.isMemberExpression(cal) || t.isOptionalMemberExpression(cal))) {
      const p = keyOf(cal);
      if (p === 'call') k = index + 1;
      else if (p === 'apply' || p === 'bind') return null;
    }
    if (k >= call.arguments.length || call.arguments.slice(0, k + 1).some((a) => t.isSpreadElement(a) || t.isArgumentPlaceholder(a))) return null;
    const arg = call.arguments[k];
    if (!t.isIdentifier(arg)) return { kind: 'expr' };
    if (arg.name === 'arguments') return null;
    if (arg.name === 'undefined') return { kind: 'expr' };
    let fi = -1;
    for (let i = ci - 1; i >= 0 && fi < 0; i--) if (t.isFunction(chain[i])) fi = i;
    if (fi < 0) return { kind: 'local', name: arg.name };
    const f = chain[fi] as t.Function;
    if (!paramNames(f).includes(arg.name)) return { kind: 'local', name: arg.name };
    const loops = chain.slice(fi + 1, ci).filter((n) => t.isLoop(n));
    return unsure(f, arg.name, call, loops) ? null : { kind: 'param', name: arg.name };
  });
}
