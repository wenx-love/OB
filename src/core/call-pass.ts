/**
 * 一帧调用里面那个函数的那一行，交过去的实参是什么（2026-12-18 观鸟记录 birdreport 的 sign）。
 * 记录加密调用时，按写法挑出的函数只读两帧的变量，往上找到的函数只读它自己那一帧。消息一层层传进 MD5 库，读到的几帧都拿着它；
 * 再往外的那一帧（网站自己的 beforeSend，和库打包在同一个脚本里）谁都没读，面板就按「第一个不在库那个脚本里的帧」把加密位置标到了 jQuery 的 ajax 上。
 * 这里看那一帧调用里面那个函数的那一行，交过去的是什么：
 *  - at：调试器给的这一帧的位置（在被调函数那一段、实参之前，同 arg-fields.ts）；index：里面那个函数的第几个参数拿着这个值
 *  - param：是这个函数自己的参数，这次调用之前没改过：值是从更外面传进来的
 *  - local：这个函数自己声明的变量：值是这个函数手里的（是不是在这个函数里拼的，见 localMade）
 *  - expr：现写的式子（拼接、调用、字面量……）：值是在这一行给出的
 *  - outer（2026-12-18 8e 用 487 个随机页面在真的 V8 里找出的反例）：取属性、逻辑式、三目、逗号、赋值、await、this、闭包和全局的名字：值可能原样从别处来，不算这一行拼的
 *  - made：取的是这个函数在调用之前写进对象的属性，写进去的都是现拼的（o.d = o.d + '#'; return md5(o.d)）：值是在这个函数里给出的
 *  - null：看不出来（找不到调用、展开的实参、apply / bind、现算出来的被调函数、收回调的内置方法、调用前可能改过的参数（里面的函数里改的也算）、arguments、eval、with）
 */
import * as t from '@babel/types';

export type PassKind = { kind: 'param' | 'local'; name: string } | { kind: 'expr' } | { kind: 'outer' } | { kind: 'made' } | null;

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

/** 函数 f 自己的参数或声明遮住了 name：它里面的 name 是它自己的 */
const shadows = (f: t.Function, name: string): boolean => f.params.some((p) => binds(p, name)) || ownDecl(f, name);
/** n 里面（包括更里面的函数）有没有给 name 赋值、++/--；自己的参数、声明遮住了 name 的函数里改的是它自己的，不算 */
function assignsIn(n: t.Node, name: string): boolean {
  let hit = false;
  const go = (v: unknown): void => {
    if (hit || !v || typeof (v as t.Node).type !== 'string') return;
    const x = v as t.Node;
    if (t.isFunction(x) && shadows(x, name)) return;
    if (t.isAssignmentExpression(x) && t.isLVal(x.left) && binds(x.left, name)) { hit = true; return; }
    if (t.isUpdateExpression(x) && t.isIdentifier(x.argument, { name })) { hit = true; return; }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) { const c = (x as unknown as Record<string, unknown>)[k]; if (Array.isArray(c)) c.forEach(go); else go(c); }
  };
  go(n);
  return hit;
}
/** f 自己（不进里面的函数）有没有声明 name：var / let / const / function / class / catch */
function ownDecl(f: t.Function, name: string): boolean {
  let hit = false;
  const go = (v: unknown): void => {
    if (hit || !v || typeof (v as t.Node).type !== 'string') return;
    const x = v as t.Node;
    if (t.isFunction(x)) { if ((t.isFunctionDeclaration(x)) && x.id?.name === name) hit = true; return; }
    if (t.isVariableDeclarator(x) && binds(x.id, name)) { hit = true; return; }
    if (t.isClassDeclaration(x) && x.id?.name === name) { hit = true; return; }
    if (t.isCatchClause(x) && binds(x.param, name)) { hit = true; return; }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) { const c = (x as unknown as Record<string, unknown>)[k]; if (Array.isArray(c)) c.forEach(go); else go(c); }
  };
  go(f.body);
  return hit;
}
/** 收回调的内置方法：实参和被调函数的参数对不上 */
const CALLBACK = new Set(['map', 'forEach', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'sort', 'replace', 'replaceAll', 'then', 'catch', 'finally', 'from', 'stringify', 'parse', 'addEventListener', 'setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame']);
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
    if (t.isFunction(n)) { if (assignsIn(n, name)) bad = true; return; }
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
    if (t.isCallExpression(cal) || t.isOptionalCallExpression(cal) || t.isNewExpression(cal)) return null;
    if ((t.isMemberExpression(cal) || t.isOptionalMemberExpression(cal)) && CALLBACK.has(keyOf(cal) ?? '')) return null;
    if (!t.isNewExpression(call) && (t.isMemberExpression(cal) || t.isOptionalMemberExpression(cal))) {
      const p = keyOf(cal);
      if (p === 'call') k = index + 1;
      else if (p === 'apply' || p === 'bind') return null;
    }
    if (k >= call.arguments.length || call.arguments.slice(0, k + 1).some((a) => t.isSpreadElement(a) || t.isArgumentPlaceholder(a))) return null;
    const arg = call.arguments[k];
    let fi = -1;
    for (let i = ci - 1; i >= 0 && fi < 0; i--) if (t.isFunction(chain[i])) fi = i;
    if ((t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg)) && fi >= 0 && propMade(chain[fi] as t.Function, arg, call)) return { kind: 'made' };
    if (t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg) || t.isLogicalExpression(arg) || t.isConditionalExpression(arg) || t.isSequenceExpression(arg) || t.isAssignmentExpression(arg) || t.isAwaitExpression(arg) || t.isThisExpression(arg)) return { kind: 'outer' };
    if (!t.isIdentifier(arg)) return { kind: 'expr' };
    if (arg.name === 'arguments') return null;
    if (arg.name === 'undefined') return { kind: 'expr' };
    if (fi < 0) return null;
    const f = chain[fi] as t.Function;
    if (!paramNames(f).includes(arg.name)) return ownDecl(f, arg.name) ? { kind: 'local', name: arg.name } : { kind: 'outer' };
    const loops = chain.slice(fi + 1, ci).filter((n) => t.isLoop(n));
    return unsure(f, arg.name, call, loops) ? null : { kind: 'param', name: arg.name };
  });
}

type Call = t.CallExpression | t.NewExpression | t.OptionalCallExpression;
/** 一帧的位置 at 所在的函数、那一行的调用（at 在被调函数那一段的，同 passAt）、两者之间的循环；找不到 null */
function frameAt(ast: t.File, at: number): { f: t.Function; call: Call; loops: t.Node[] } | null {
  const chain = chainAt(ast, at);
  let ci = -1;
  for (let i = chain.length - 1; i >= 0 && ci < 0; i--) {
    const n = chain[i];
    if (!t.isCallExpression(n) && !t.isNewExpression(n) && !t.isOptionalCallExpression(n)) continue;
    const argsAt = n.arguments.length ? n.arguments[0].start ?? n.end! : n.end!;
    if (at >= n.start! && at < argsAt) ci = i;
  }
  let fi = -1;
  for (let i = ci - 1; i >= 0 && fi < 0; i--) if (t.isFunction(chain[i])) fi = i;
  if (ci < 0 || fi < 0) return null;
  return { f: chain[fi] as t.Function, call: chain[ci] as Call, loops: chain.slice(fi + 1, ci).filter((n) => t.isLoop(n)) };
}
/** 走一遍 f 自己的代码（不进里面的函数：里面的函数交给 fn），parent 是上一层 */
function walkOwn(f: t.Function, each: (n: t.Node, parent: t.Node | null) => void, fn: (g: t.Function) => void): void {
  const visit = (v: unknown, parent: t.Node | null): void => {
    if (!v || typeof (v as t.Node).type !== 'string') return;
    const n = v as t.Node;
    if (t.isFunction(n)) { fn(n); return; }
    each(n, parent);
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const c = (n as unknown as Record<string, unknown>)[k];
      if (Array.isArray(c)) for (const x of c) visit(x, n);
      else visit(c, n);
    }
  };
  if (t.isBlockStatement(f.body)) for (const s of f.body.body) visit(s, f.body);
  else visit(f.body, null);
}
/**
 * 写在 n 那里的赋值一定在这次调用之前执行：写在调用前面的（右边包着这次调用的除外：r = g(r) 是交过去以后才改的），或者写在这次调用的实参里的。
 * 只因为和调用在同一个循环里才可能在前面的（上一轮）不算，另外看
 */
function runsBefore(n: t.Node, rhs: t.Node | null | undefined, call: Call): boolean {
  const args0 = call.arguments.length ? call.arguments[0].start! : call.end!;
  return (n.start! < call.start! && !(rhs && within(call, rhs))) || (n.start! >= args0 && n.end! <= call.end!);
}
/** root 里从上到下包着 target 的节点（按位置） */
function pathTo(root: t.Node, target: t.Node): t.Node[] {
  const out: t.Node[] = [];
  let n: t.Node | null = root;
  while (n) {
    out.push(n);
    if (n === target) return out;
    let next: t.Node | null = null;
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const v = (n as unknown as Record<string, unknown>)[k];
      for (const c of Array.isArray(v) ? v : [v]) { const x = c as t.Node | null; if (x && typeof x.type === 'string' && x.start! <= target.start! && target.end! <= x.end! && (x !== n)) { next = x; break; } }
      if (next) break;
    }
    n = next;
  }
  return out;
}
/** 包着一个节点时，里面的一定会执行的那些节点；条件、循环、switch、try、短路（&& || ?? ?:）、?.、函数都不在里面 */
const ALWAYS = new Set(['ExpressionStatement', 'VariableDeclaration', 'VariableDeclarator', 'BlockStatement', 'ReturnStatement', 'ThrowStatement', 'AssignmentExpression', 'SequenceExpression', 'BinaryExpression', 'UnaryExpression', 'UpdateExpression', 'CallExpression', 'NewExpression', 'MemberExpression', 'TemplateLiteral', 'TaggedTemplateExpression', 'ArrayExpression', 'ObjectExpression', 'ObjectProperty', 'SpreadElement', 'ParenthesizedExpression', 'AwaitExpression']);
/** 短路赋值（a ||= b、a &&= b、a ??= b）：右边不一定求值，左边的变量也不一定被写 */
const LOGICAL_ASSIGN = new Set(['||=', '&&=', '??=']);
/** 包在别的节点里的时候，里面的一定会执行 */
const always = (n: t.Node): boolean => ALWAYS.has(n.type) && !(t.isAssignmentExpression(n) && LOGICAL_ASSIGN.has(n.operator));
/** 写在 n 的赋值，只要这次调用执行了，就一定在它之前执行过（n 已知写在调用前面或实参里） */
function surelyRuns(f: t.Function, n: t.Node, call: Call): boolean {
  const a = pathTo(f.body, n), b = pathTo(f.body, call);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  // a[i - 1] 是两者共同的那一层；从它下面一层到 n 的上一层都要是一定会执行的
  for (let j = i; j < a.length - 1; j++) if (!always(a[j])) return false;
  return true;
}
/** g 里给 name 的每一处赋值都一定会执行（g 自己的代码里，不经过条件、循环、里面的函数），并且值确实变了 */
function surelyWrites(g: t.Function, name: string): boolean {
  let n = 0, ok = true;
  const go = (v: unknown): void => {
    if (!ok || !v || typeof (v as t.Node).type !== 'string') return;
    const x = v as t.Node;
    if (t.isFunction(x) && x !== g) { if (!shadows(x, name) && assignsIn(x, name)) ok = false; return; }
    if ((t.isAssignmentExpression(x) && t.isLVal(x.left) && binds(x.left, name)) || (t.isUpdateExpression(x) && t.isIdentifier(x.argument, { name }))) {
      n++;
      const p = pathTo(g.body, x);
      if (p.slice(1, -1).some((y) => !always(y)) || (t.isAssignmentExpression(x) && (LOGICAL_ASSIGN.has(x.operator) || (x.operator === '=' && keepsValue(x.right, name))))) ok = false;
    }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) { const c = (x as unknown as Record<string, unknown>)[k]; if (Array.isArray(c)) c.forEach(go); else go(c); }
  };
  go(g.body);
  return ok && n > 0;
}
/** 赋的值可能就是原来的值：x = x || ''、x = x ?? ''、x = c ? x : y */
/** 空字符串：'' 或者 ``（没有 ${}） */
const emptyText = (n: t.Node): boolean => (t.isStringLiteral(n) && n.value === '') || (t.isTemplateLiteral(n) && !n.expressions.length && n.quasis.every((q) => !q.value.raw));
/**
 * 赋的值可能就是原来的值：x = x || ''、x = x ?? ''、x = c ? x : y；
 * 2026-12-18 加：只是转成字符串的（x + ''、'' + x、String(x)、x.toString()、x.valueOf()、`${x}`），消息本来就是字符串时值没变
 */
const keepsValue = (r: t.Node | null | undefined, name: string): boolean => {
  if (!r) return false;
  const me = (x: t.Node): boolean => t.isIdentifier(x, { name });
  if (me(r)) return true;
  if (t.isLogicalExpression(r)) return me(r.left) || me(r.right);
  if (t.isConditionalExpression(r)) return me(r.consequent) || me(r.alternate);
  if (t.isSequenceExpression(r)) return keepsValue(r.expressions[r.expressions.length - 1], name);
  if (t.isBinaryExpression(r) && r.operator === '+') return (me(r.left) && emptyText(r.right)) || (emptyText(r.left) && t.isExpression(r.left) && me(r.right));
  if (t.isTemplateLiteral(r)) return r.expressions.length === 1 && me(r.expressions[0]) && r.quasis.every((q) => !q.value.raw);
  if (t.isCallExpression(r) && t.isIdentifier(r.callee, { name: 'String' })) return r.arguments.length === 1 && me(r.arguments[0]);
  if (t.isCallExpression(r) && t.isMemberExpression(r.callee) && !r.arguments.length) return me(r.callee.object) && ['toString', 'valueOf'].includes(keyOf(r.callee) ?? '');
  return false;
};
/**
 * 交过去的 o.d（this.d）是 f 在这次调用之前写进去的现拼的值：f 自己的代码里写在调用前面的 o.d = …至少一处，每一处都是现拼的（或 +=）；
 * 有一处只是抄别处的值（名字、取属性……），或者里面的函数也写 o.d：不算
 */
function propMade(f: t.Function, m: t.MemberExpression | t.OptionalMemberExpression, call: Call): boolean {
  const key = keyOf(m), base = m.object;
  if (key === null || !(t.isIdentifier(base) || t.isThisExpression(base))) return false;
  const same = (x: t.Node): boolean => t.isMemberExpression(x) && keyOf(x) === key && (t.isThisExpression(base) ? t.isThisExpression(x.object) : t.isIdentifier(x.object, { name: base.name }));
  const copyLike = (r: t.Node): boolean => t.isIdentifier(r) || t.isMemberExpression(r) || t.isOptionalMemberExpression(r) || t.isThisExpression(r) || t.isAwaitExpression(r) || t.isLogicalExpression(r) || t.isConditionalExpression(r) || t.isSequenceExpression(r) || t.isAssignmentExpression(r);
  let made = 0, copied = 0;
  const inner = (v: unknown): void => {
    if (copied || !v || typeof (v as t.Node).type !== 'string') return;
    const x = v as t.Node;
    if (t.isAssignmentExpression(x) && same(x.left)) { copied++; return; }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) { const c = (x as unknown as Record<string, unknown>)[k]; if (Array.isArray(c)) c.forEach(inner); else inner(c); }
  };
  let last = -1;
  walkOwn(f, (n) => {
    if (!t.isAssignmentExpression(n) || !same(n.left) || !runsBefore(n, n.right, call)) return;
    if (!LOGICAL_ASSIGN.has(n.operator) && (n.operator !== '=' || !copyLike(n.right)) && surelyRuns(f, n, call)) { made++; last = Math.max(last, n.end!); }
    else copied++;
  }, inner);
  if (!made || copied) return false;
  let between = false;
  walkOwn(f, (n) => {
    if (between || n.start! < last || n.end! > call.start!) return;
    if (t.isCallExpression(n) || t.isNewExpression(n) || t.isOptionalCallExpression(n)) between = true;
    else if (t.isIdentifier(base) && ((t.isAssignmentExpression(n) && t.isLVal(n.left) && binds(n.left, base.name)) || (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name: base.name })))) between = true;
  }, () => undefined);
  return !between;
}
const isArgumentsUse = (n: t.Node, parent: t.Node | null): boolean => t.isIdentifier(n, { name: 'arguments' }) && !(parent && t.isMemberExpression(parent) && parent.object === n && keyOf(parent) === 'length');

/**
 * 2026-12-18：at（一帧的位置）所在的函数里，参数 name 到这次调用为止改过没有（8e 的反例：function L3(x) { x = x + '#'; return md5(x); }，
 * 拿着消息的是改过的 x，原来却按「参数是外面传进来的」标了调用 L3 的那一行）
 *  - same：没改过，值就是调用它的那一行交过来的
 *  - changed：调用之前改过：写在调用前面（或调用的实参里）的赋值、++/--、带初始值的 var、for-in/of；同名的函数声明（进函数就换掉了参数）；
 *    里面的函数改它的（函数声明，或写在调用前面的函数）
 *  - unknown：看不出：arguments（长度以外）、eval、with、let/const/class/catch 遮住的、只在同一个循环里写在调用后面的、不是参数
 * 只写 var x; 不赋值的不改参数的值
 */
export function paramSame(ast: t.File, items: { at: number; name: string }[]): ('same' | 'changed' | 'unknown')[] {
  return items.map(({ at, name }) => {
    const fr = frameAt(ast, at);
    if (!fr || !paramNames(fr.f).includes(name)) return 'unknown';
    const { f, call, loops } = fr;
    const inLoop = (n: t.Node): boolean => loops.some((l) => within(n, l));
    let changed = false, unknown = false;
    const wrote = (n: t.Node, rhs: t.Node | null | undefined): void => { if (runsBefore(n, rhs, call)) { if (surelyRuns(f, n, call) && !keepsValue(rhs, name)) changed = true; else unknown = true; } else if (inLoop(n)) unknown = true; };
    walkOwn(f, (n, parent) => {
      if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' })) || isArgumentsUse(n, parent)) unknown = true;
      else if (t.isAssignmentExpression(n) && t.isLVal(n.left) && binds(n.left, name)) { if (LOGICAL_ASSIGN.has(n.operator)) { if (runsBefore(n, n.right, call) || inLoop(n)) unknown = true; } else wrote(n, n.right); }
      else if (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name })) wrote(n, null);
      else if ((t.isForInStatement(n) || t.isForOfStatement(n)) && binds(n.left, name)) { if (n.start! < call.start!) unknown = true; }
      else if (t.isVariableDeclarator(n) && binds(n.id, name)) {
        if (parent && t.isVariableDeclaration(parent) && parent.kind !== 'var') unknown = true;
        else if (n.init) wrote(n, n.init);
      } else if ((t.isClassDeclaration(n) && n.id?.name === name) || (t.isCatchClause(n) && binds(n.param, name))) unknown = true;
    }, (g) => {
      if (t.isFunctionDeclaration(g) && g.id?.name === name) changed = true;
      else if (assignsIn(g, name)) {
        // 里面的函数声明，在这次调用之前一定被调用过（f 自己的代码里写在前面、不经过条件的 g()），里面的赋值也一定执行：改过
        let sure = false;
        // 函数声明，或者 var / let / const 一个名字 = 函数表达式（这个名字后来没有再赋值）
        let id = t.isFunctionDeclaration(g) && g.id ? g.id.name : '';
        if (!id) walkOwn(f, (n) => { if (t.isVariableDeclarator(n) && n.init === g && t.isIdentifier(n.id)) id = n.id.name; }, () => undefined);
        if (id && !t.isFunctionDeclaration(g)) walkOwn(f, (n) => { if ((t.isAssignmentExpression(n) && t.isLVal(n.left) && binds(n.left, id)) || (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name: id }))) id = ''; }, () => undefined);
        if (id && surelyWrites(g, name)) {
          walkOwn(f, (n) => { if (!sure && t.isCallExpression(n) && t.isIdentifier(n.callee, { name: id }) && n.end! <= call.start! && surelyRuns(f, n, call)) sure = true; }, () => undefined);
        }
        if (sure) changed = true; else if (t.isFunctionDeclaration(g) || g.start! < call.start! || inLoop(g)) unknown = true;
      }
    });
    return changed ? 'changed' : unknown ? 'unknown' : 'same';
  });
}

/**
 * 2026-12-18（8e 的反例：var y = G; return md5(y)，消息是在外面拼好放进全局变量 G 的，原来标成「在这个函数里」）：
 * at（一帧的位置）所在的函数里，局部变量 name 到这次调用为止的值是不是在这个函数里拼出来的
 *  - made：有一次赋值是现拼的式子（拼接、调用、字面量……）或者 +=
 *  - copied：每次赋值都只是抄别处的值：参数、闭包和全局的名字、取属性、this、await（经过这个函数别的局部变量抄的也算）
 *  - unknown：看不出：不是这个函数自己声明的、调用前没有赋值、解构、for-in/of、catch、里面的函数改它、eval、with
 */
export function localMade(ast: t.File, items: { at: number; name: string }[]): ('made' | 'copied' | 'unknown')[] {
  return items.map(({ at, name }) => {
    const fr = frameAt(ast, at);
    return fr ? madeOf(fr.f, name, fr.call, fr.loops, 0) : 'unknown';
  });
}
function madeOf(f: t.Function, name: string, call: Call, loops: t.Node[], depth: number): 'made' | 'copied' | 'unknown' {
  if (depth > 4 || f.params.some((p) => binds(p, name)) || !ownDecl(f, name)) return 'unknown';
  const early = (n: t.Node, rhs: t.Node | null | undefined): boolean => runsBefore(n, rhs, call) || loops.some((l) => within(n, l));
  const kinds: ('made' | 'copied' | 'unknown')[] = [];
  let bad = false;
  const exprKind = (e: t.Node): 'made' | 'copied' | 'unknown' => {
    if (t.isIdentifier(e)) {
      if (e.name === 'undefined') return 'made';
      if (f.params.some((p) => binds(p, e.name)) || !ownDecl(f, e.name)) return 'copied';
      return madeOf(f, e.name, call, loops, depth + 1);
    }
    if (t.isMemberExpression(e) || t.isOptionalMemberExpression(e) || t.isThisExpression(e) || t.isAwaitExpression(e)) return 'copied';
    if (t.isSequenceExpression(e)) return exprKind(e.expressions[e.expressions.length - 1]);
    if (t.isAssignmentExpression(e)) return e.operator === '=' ? exprKind(e.right) : LOGICAL_ASSIGN.has(e.operator) ? 'unknown' : 'made';
    if (t.isLogicalExpression(e) || t.isConditionalExpression(e)) {
      const ks = t.isLogicalExpression(e) ? [exprKind(e.left), exprKind(e.right)] : [exprKind(e.consequent), exprKind(e.alternate)];
      return ks.every((k) => k === 'made') ? 'made' : ks.every((k) => k === 'copied') ? 'copied' : 'unknown';
    }
    return 'made';
  };
  walkOwn(f, (n) => {
    if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' }))) bad = true;
    else if (t.isVariableDeclarator(n) && binds(n.id, name)) { if (!t.isIdentifier(n.id)) bad = true; else if (n.init && early(n, n.init)) kinds.push(surelyRuns(f, n, call) ? exprKind(n.init) : 'unknown'); }
    else if (t.isAssignmentExpression(n) && t.isLVal(n.left) && binds(n.left, name)) { if (!t.isIdentifier(n.left)) bad = true; else if (early(n, n.right)) kinds.push(!surelyRuns(f, n, call) || LOGICAL_ASSIGN.has(n.operator) ? 'unknown' : n.operator === '=' ? exprKind(n.right) : 'made'); }
    else if (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name })) { if (early(n, null)) kinds.push(surelyRuns(f, n, call) ? 'made' : 'unknown'); }
    else if (((t.isForInStatement(n) || t.isForOfStatement(n)) && binds(n.left, name)) || (t.isCatchClause(n) && binds(n.param, name))) bad = true;
  }, (g) => { if (assignsIn(g, name)) bad = true; });
  if (bad || !kinds.length) return 'unknown';
  return kinds.includes('unknown') ? 'unknown' : kinds.includes('made') ? 'made' : 'copied';
}
