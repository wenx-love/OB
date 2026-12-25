/**
 * 2026-12-16 用户（剑鱼标讯，断点停在 var u = await J[x(724, "(0wh")](c, t)，选中 J.AESDecrypt 悬停点「复现代码」）：
 * 「要能拿到页面这次调用真正 resolve 的结果……不能继续把 Promise 当成『不是纯数据』直接放弃」。
 *
 * 页面停着的时候 Promise 不会完成，只读地再调用一次 V8 也不让（返回 Promise 的函数一律按有副作用拒绝）。不在页面里多调用一次
 * （它可能又发一次请求），让页面自己把这一句走完：在走完以后先到的地方停下来，从它存的变量里读。
 * 这里只看代码：结果存在哪、走完这一句先到哪、停下时拿什么核对是不是同一次。下断点、放行、读值在后台（debugger/finish-call.ts）。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';
import { traverse } from './transforms/_common.js';
import { substitute, type DecodedSpan } from './selection-eval.js';
import { pageJsonExpression } from './function-export.js';

export interface FinishSpot {
  /** 停在原文这一段里的第一处 */
  start: number;
  end: number;
  /** 这一段里没有能停的地方时（while (!0) 写死的条件，V8 不在那里停），依次改用这几段 */
  or?: Range[];
  /**
   * next：这一句走完先到的地方；return：这一句返回的时候（读返回值）；callback：.then 的回调开头；
   * finally：这一句成了、抛了异常都会到；thrown：抛了异常才会到
   */
  kind: 'next' | 'return' | 'callback' | 'finally' | 'thrown';
  /** kind thrown：catch (e) 的 e */
  param?: string;
  /** 只有走完这一句才到得了这里（紧接在它后面的）：同时在跑的另一次，没有调用它的不会停在这里 */
  via?: true;
}

/** 一个参数：停在调用自己的位置上时照样再读一遍，应该和点的时候一样 */
export interface FinishInput {
  index: number;
  expression: string;
}

export interface Range { start: number; end: number }

export interface FinishPlan {
  /** 包着这次调用的函数（顶层代码就是整个脚本）：断点要停在它里面，它才会接着走到这一句 */
  fn: { start: number; end: number };
  /** 这次调用在原文里的范围 */
  call: { start: number; end: number };
  /** 断点停在这一段里的，接着一定会调用它；不一定的（hit || await f(c)、for 的第三段）是 null */
  certain: Range | null;
  /**
   * 不一定会调用的，停到调用自己的位置上才算调用了。位置在这一段里：参数都求完了、正要进去。V8 记在被调函数的写法最后的那个名字上，
   * 最后不是名字的（J[x(1)]、(0, J.dec)、名字是关键字的）记在左括号上
   */
  enter: Range;
  /** 在循环里：走过去了没有调用它，下一圈还可能调用 */
  loop: boolean;
  /** 函数从这几处返回：走到那里还没有调用它，这次就不调用了 */
  exits: Range[];
  /** 函数里别的 await、yield 到哪为止：断点停在那以后的，到这次调用以前不会让出去，先停到的一定是这一次 */
  waits: number;
  spots: FinishSpot[];
  /** 停下时读的写法；null：读这一句返回的 */
  read: string | null;
  /** 返回的是数组（编译成 return [4, f()] 的 await）：取第几项 */
  item?: number;
  /** 读到的是结果的哪一项：(await f()).data 是 ['data'] */
  path: string[];
  /** 读到的是结果里的这几项：const { data } = await f() */
  keys?: string[];
  /** 读到的是 JSON.parse 过的 */
  parsed: boolean;
  /** 代码里写的备用值（await f() || {}、const { data = {} } = await f()）：读到的和它一样的，说明不了结果是什么 */
  instead: string[];
  inputs: FinishInput[];
  /** 参数用到的变量里，别处改不了的：走完以后再读一遍，不一样的就是同时在跑的另一次。local：每次执行各有一份（不是外面的常量） */
  own: { name: string; local: boolean }[];
  /** 参数只由写死的值和 own 里的变量组成：它们都没变、又都不是对象的，就是同样的输入 */
  proof: boolean;
  /** 认不出读到的是不是这组输入的结果，为什么（参数是调用时当场算的……）；没有这样的事是空的 */
  loose: string;
  /** 断点已经停在这一段里的：这一句一定走完了（同一块代码里排在它后面），不用让页面再走 */
  done: { from: number; to: number } | null;
  /** 代码里等着它（await、yield、.then……）：它返回的是 Promise */
  awaited: boolean;
  /** 从调用到读到它，不会插进同一个函数的另一次执行：存下来的是它刚返回的那个（没有等），或者是顶层的代码 */
  direct: boolean;
  /** 代码里真的写着 await：这一句走完的时候一定是刚从 await 回来，调用栈里只有它自己这一帧 */
  resumed: boolean;
}
/** awaited：看不出结果存在哪，也要知道它是不是 Promise；callee：被调函数的写法（已解码的换成值；没找到这次调用时是空的） */
export type FinishResult = { ok: true; plan: FinishPlan; callee: string } | { ok: false; reason: string; awaited: boolean; callee: string };

const rangeOf = (n: t.Node): Range => ({ start: n.start as number, end: n.end as number });

/** 执行一条语句时先到的地方：按先后的几段，前一段里没有能停的地方才看后一段。不产生动作的（函数声明、没有初值的 var、空语句）是空的，接着看后一条 */
function firstIn(n: t.Statement | t.Declaration): Range[] {
  switch (n.type) {
    case 'FunctionDeclaration': case 'EmptyStatement': case 'ImportDeclaration': case 'ExportAllDeclaration': return [];
    case 'VariableDeclaration': return n.declarations.some((d) => d.init) ? [rangeOf(n)] : [];
    case 'ExportNamedDeclaration': return n.declaration ? firstIn(n.declaration) : [];
    case 'BlockStatement': return firstOf(n.body);
    case 'LabeledStatement': return firstIn(n.body);
    case 'DoWhileStatement': return [...firstIn(n.body), rangeOf(n.test)];
    case 'TryStatement': return [...firstOf(n.block.body), ...(n.finalizer ? firstOf(n.finalizer.body) : [])];
    case 'ForStatement': return [...(n.init ? [rangeOf(n.init)] : []), ...(n.test ? [rangeOf(n.test)] : []), ...firstIn(n.body)];
    // 先求 of 后面的；一项也没有的，不会到 const k 那里
    case 'ForOfStatement': case 'ForInStatement': return [rangeOf(n.right), rangeOf(n)];
    // return u; 只有一处可停：在分号后面
    case 'ReturnStatement': return [{ start: n.start as number, end: (n.end as number) + 1 }];
    default: return [rangeOf(n)];
  }
}
function firstOf(list: t.Statement[]): Range[] {
  const out: Range[] = [];
  for (const s of list) { out.push(...firstIn(s)); if (out.length >= 6) break; }
  return out;
}

const spotOf = (r: Range[], kind: FinishSpot['kind']): FinishSpot => ({ ...r[0], kind, ...(r.length > 1 ? { or: r.slice(1, 6) } : {}) });

const leaves = (b: t.BlockStatement): boolean => { const x = b.body[b.body.length - 1]; return t.isReturnStatement(x) || t.isThrowStatement(x) || t.isBreakStatement(x) || t.isContinueStatement(x); };

/**
 * 走完 p 这一句以后先到的地方：同一块里的后一条；是最后一条的，往外找；在循环里的，连循环头也算（下一圈、最后一圈各到一处）。
 * via：走这一句就一定调用了它
 */
function after(p: NodePath, via: boolean): FinishSpot[] {
  const out: FinishSpot[] = [];
  const add = (r: Range[], kind: FinishSpot['kind'] = 'next'): boolean => { if (r.length) out.push({ ...spotOf(r, kind), ...(via && kind === 'next' ? { via: true as const } : {}) }); return !!r.length; };
  for (let cur: NodePath = p; ;) {
    const parent = cur.parentPath;
    if (Array.isArray(cur.container) && typeof cur.key === 'number' && add(firstOf((cur.container as t.Statement[]).slice(cur.key + 1)))) return out;
    if (!parent || parent.isProgram()) return out;
    if (parent.isFunction()) { const e = parent.node.end as number; add([{ start: e - 1, end: e }]); return out; }
    // 往外走，不经过这一句也到得了的：if、循环、case、break 到标签外面、catch 里走完的
    if (!parent.isBlockStatement() && !(parent.isTryStatement() && (cur.key === 'finalizer' || (cur.key === 'block' && !!parent.node.handler && leaves(parent.node.handler.body))))) via = false;
    // 条件是写死的（while (true)、for (; !0;)），V8 不在那里停：接着是循环体的第一处
    if (parent.isForStatement()) {
      const n = parent.node;
      // 第一段走完接着一定到条件那里，不会先到循环外面
      if (add([...(n.update && cur.key === 'body' ? [rangeOf(n.update)] : []), ...(n.test ? [rangeOf(n.test)] : []), ...firstIn(n.body)]) && cur.key === 'init') return out;
    }
    else if (parent.isWhileStatement() || parent.isDoWhileStatement()) add([rangeOf(parent.node.test), ...firstIn(parent.node.body)]);
    else if (parent.isForXStatement()) add([{ start: parent.node.start as number, end: parent.node.body.start as number }]);
    else if (parent.isSwitchCase()) {
      // 没有 break 的，接着执行下一个 case
      const rest = (parent.container as t.SwitchCase[]).slice((parent.key as number) + 1);
      if (add(firstOf(rest.flatMap((c) => c.consequent)))) return out;
      cur = parent.parentPath!;
      continue;
    } else if (parent.isTryStatement() && cur.key !== 'finalizer' && parent.node.finalizer) {
      // 没有 catch 的、在 catch 里的：抛了异常也是先到 finally
      if (add(firstOf(parent.node.finalizer.body), cur.key === 'handler' || !parent.node.handler ? 'finally' : 'next')) return out;
    }
    cur = parent;
  }
}

/** 这一句抛了异常时先到的地方：包着它的 try 的 catch（catch 是空的，先到它后面；没有 catch 的、在 catch 里的，先到 finally） */
function thrownAt(p: NodePath): FinishSpot[] {
  for (let cur: NodePath = p; ;) {
    const parent = cur.parentPath;
    if (!parent || parent.isProgram() || parent.isFunction()) return [];
    if (parent.isTryStatement() && (cur.key === 'block' || (cur.key === 'handler' && parent.node.finalizer))) {
      const h = cur.key === 'block' ? parent.node.handler : null, r = firstOf((h ? h.body : parent.node.finalizer!).body);
      // try 里只有它前面没有别的，才一定是它抛的
      if (r.length) return [{ ...spotOf(r, 'thrown'), ...(h && t.isIdentifier(h.param) ? { param: h.param.name } : {}), ...(cur.key === 'block' && parent.node.block.body[0] === p.node ? { via: true as const } : {}) }];
      if (h) return after(parent.get('block') as unknown as NodePath, false).map((x) => ({ ...x, kind: 'thrown' as const }));
    }
    cur = parent;
  }
}

/** 在 try…finally、for…of 里直接返回的：返回推迟到 finally、迭代器收尾以后，V8 不在这里停 */
function lateReturn(p: NodePath): boolean {
  for (let cur: NodePath = p; ;) {
    const parent = cur.parentPath;
    if (!parent || parent.isProgram() || parent.isFunction()) return false;
    if (parent.isForOfStatement() || (parent.isTryStatement() && cur.key !== 'finalizer' && !!parent.node.finalizer)) return true;
    cur = parent;
  }
}

/** 名字、数字、字符串和它们组成的写法：再读一遍没有动作。已解码的调用换成了值，也算 */
function stable(n: t.Node, decoded: (n: t.Node) => boolean): boolean {
  if (decoded(n)) return true;
  if (t.isIdentifier(n) || t.isThisExpression(n) || t.isSuper(n) || t.isPrivateName(n)) return true;
  if (t.isLiteral(n)) return !t.isTemplateLiteral(n) || n.expressions.every((e) => stable(e, decoded));
  if (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) return stable(n.object, decoded) && (!n.computed || stable(n.property, decoded));
  if (t.isUnaryExpression(n)) return n.operator !== 'delete' && n.operator !== 'throw' && stable(n.argument, decoded);
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return stable(n.left, decoded) && stable(n.right, decoded);
  if (t.isConditionalExpression(n)) return stable(n.test, decoded) && stable(n.consequent, decoded) && stable(n.alternate, decoded);
  if (t.isArrayExpression(n)) return n.elements.every((e) => !!e && !t.isSpreadElement(e) && stable(e, decoded));
  if (t.isObjectExpression(n)) return n.properties.every((p) => t.isObjectProperty(p) && (!p.computed || stable(p.key, decoded)) && stable(p.value, decoded));
  return false;
}

/** 写法里用到的变量（不进函数） */
function namesIn(p: NodePath): NodePath<t.Identifier>[] {
  const out: NodePath<t.Identifier>[] = [];
  const visit = (q: NodePath): void => { if (q.isIdentifier() && (q as any).isReferencedIdentifier()) out.push(q as NodePath<t.Identifier>); };
  visit(p);
  p.traverse({ enter: visit } as any);
  return out;
}

/**
 * 编译过的 await（regenerator）：case 里 return e.next = 5, f()；没压缩的是前一句 e.next = 5，再 return f()。
 * e 是外面那个 switch (e.prev = e.next)（新的写法是 switch (e.n)）读的那个对象
 */
function compiledAwait(ret: NodePath<t.ReturnStatement>): boolean {
  const sw = ret.findParent((p) => p.isFunction() || p.isSwitchStatement());
  if (!sw?.isSwitchStatement()) return false;
  const d = sw.node.discriminant, m = t.isAssignmentExpression(d) ? d.right : d;
  if (!t.isMemberExpression(m) || !t.isIdentifier(m.object)) return false;
  const state = m.object.name;
  const sets = (n: t.Node | null | undefined): boolean => (t.isSequenceExpression(n) ? n.expressions.some(sets)
    : t.isAssignmentExpression(n, { operator: '=' }) && t.isMemberExpression(n.left) && t.isIdentifier(n.left.object, { name: state }) && t.isNumericLiteral(n.right));
  const prev = typeof ret.key === 'number' && ret.key > 0 ? ret.getPrevSibling().node : null;
  return sets(ret.node.argument) || (t.isExpressionStatement(prev) && sets(prev.expression));
}

/** TypeScript 编译成 ES5 的 await：return [4, f()]（yield 的那一项） */
const yieldPair = (n: t.Node | null | undefined): n is t.ArrayExpression => t.isArrayExpression(n) && n.elements.length === 2 && t.isNumericLiteral(n.elements[0], { value: 4 });

/** 一个变量，或者它里面的一项：o.a["b"] 是 ['o', 'a', 'b']；o[k] 是 ['o', null]（哪一项看不出来） */
type Ref = (string | null)[];
function refOf(n: t.Node): Ref {
  if (t.isIdentifier(n)) return [n.name];
  if (t.isThisExpression(n)) return ['this'];
  if (!t.isMemberExpression(n) && !t.isOptionalMemberExpression(n)) return [null];
  const o = refOf(n.object), k = n.property;
  if (o[o.length - 1] === null) return o;
  return [...o, t.isPrivateName(k) ? '#' + k.id.name : !n.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) || t.isNumericLiteral(k) ? String(k.value) : null];
}
/** 改了 w，读 r 会不会跟着变 */
const hits = (w: Ref, r: Ref): boolean => { for (let i = 0; i < w.length && i < r.length; i++) { if (w[i] === null || r[i] === null) return true; if (w[i] !== r[i]) return false; } return true; };

/** 赋值号左边、声明的写法里，给了哪几处 */
function targetsOf(x: t.Node | null | undefined): Ref[] {
  if (!x) return [];
  if (t.isObjectPattern(x)) return x.properties.flatMap((q) => targetsOf(t.isRestElement(q) ? q.argument : q.value));
  if (t.isArrayPattern(x)) return x.elements.flatMap((q) => targetsOf(q));
  if (t.isAssignmentPattern(x)) return targetsOf(x.left);
  if (t.isRestElement(x)) return targetsOf(x.argument);
  return [refOf(x)];
}

/** 这一段代码里（from 以后的）改过的（同名的新声明也算：里面的代码读到的就是那一个了） */
function writtenIn(p: NodePath, from = 0): Ref[] {
  const out: Ref[] = [];
  const visit = (q: NodePath): void => {
    const n = q.node;
    if ((n.start as number) < from) return;
    if (t.isAssignmentExpression(n)) out.push(...targetsOf(n.left));
    else if (t.isUpdateExpression(n) || t.isUnaryExpression(n, { operator: 'delete' })) out.push(refOf(n.argument));
    else if (t.isVariableDeclarator(n)) { if (n.init || q.parentPath?.parentPath?.isForXStatement()) out.push(...targetsOf(n.id)); }
    else if (t.isForXStatement(n)) { if (!t.isVariableDeclaration(n.left)) out.push(...targetsOf(n.left)); }
    else if (t.isCatchClause(n)) out.push(...targetsOf(n.param));
    else if (t.isFunctionDeclaration(n) || t.isClassDeclaration(n)) out.push(...targetsOf(n.id));
  };
  visit(p);
  p.traverse({ enter: visit } as any);
  return out;
}

/** 一个写法读了哪几处 */
function readsOf(p: NodePath): Ref[] {
  const out: Ref[] = [];
  const visit = (q: NodePath): void => {
    if (!q.isThisExpression() && !(q.isIdentifier() && (q as any).isReferencedIdentifier())) return;
    let top: NodePath = q;
    while (top !== p && top.key === 'object' && (top.parentPath?.isMemberExpression() || top.parentPath?.isOptionalMemberExpression())) top = top.parentPath;
    out.push(refOf(top.node));
  };
  visit(p);
  p.traverse({ enter: visit } as any);
  return out;
}
const touches = (written: Ref[], read: Ref[]): boolean => written.some((w) => read.some((r) => hits(w, r)));

/** 断点停在这一句后面的，最多往后看这么多字（点一下就要看完，不能卡住面板） */
const FAR = 200_000;
const NOT_KEPT = '页面没有把它的结果留在变量里';

/** top 这一句走一遍，site 这次调用一定执行：不在 a || f()、a ? f() : b、for 的第三段里，也不是 o?.f() */
function always(site: NodePath, top: NodePath): boolean {
  if (site.isOptionalCallExpression()) return false;
  for (let cur: NodePath = site; cur !== top; ) {
    const up: NodePath | null = cur.parentPath;
    if (!up) return false;
    if ((up.isLogicalExpression() && cur.key === 'right') || (up.isConditionalExpression() && cur.key !== 'test') || (up.isForStatement() && cur.key === 'update')) return false;
    if ((up.isOptionalMemberExpression() && cur.key === 'property') || (up.isOptionalCallExpression() && cur.key !== 'callee')) return false;
    cur = up;
  }
  return true;
}

/** 接着一定会调用它的那一段、在不在循环里、函数从哪返回、别的 await 到哪为止；compiled：async 编译成了状态机 */
function around(site: NodePath<t.CallExpression | t.OptionalCallExpression>, fn: NodePath | null, isDecoded: (n: t.Node) => boolean): Pick<FinishPlan, 'certain' | 'loop' | 'exits' | 'waits'> & { compiled: boolean } {
  const end = site.node.end as number;
  // 这次调用所在的那一句；箭头函数直接返回的，是那个表达式
  let top: NodePath = site;
  while (top.parentPath && !top.isStatement() && !(top.key === 'body' && top.parentPath.isFunction())) top = top.parentPath;
  // 同一句里排在它前面的动作（压缩过的代码：c = g(c), u = await f(c, t)；var k = g(), u = await f(c, k)）：停在它们前面的，读到的参数还不是调用时的
  let from = (top.isDoWhileStatement() ? top.node.test : top.node).start as number;
  if (top !== site) top.traverse({
    enter(q: NodePath) {
      const n = q.node;
      if (q.isFunction() || isDecoded(n) || (n.start as number) >= (site.node.callee.end as number)) { q.skip(); return; }
      if ((n.end as number) >= end && (n.start as number) <= (site.node.start as number)) return;
      if (q.isAssignmentExpression() || q.isUpdateExpression() || q.isCallExpression() || q.isOptionalCallExpression() || q.isNewExpression() || q.isTaggedTemplateExpression() || q.isAwaitExpression() || q.isYieldExpression()
        || (q.isVariableDeclarator() && !!q.node.init) || q.isUnaryExpression({ operator: 'delete' })) from = Math.max(from, n.end as number);
    },
  } as any);
  const certain = always(site, top) ? { start: from, end } : null;
  const outerLoop = (p: NodePath): NodePath | null => { let out: NodePath | null = null; for (let q = p.parentPath; q && q !== fn; q = q.parentPath) if (q.isLoop()) out = q; return out; };
  const exits: Range[] = [];
  let waits = 0, compiled = false;
  (fn ?? site.scope.getProgramParent().path).traverse({
    enter(q: NodePath) {
      if (q.isFunction()) { q.skip(); return; }
      const n = q.node, machine = q.isReturnStatement() && (compiledAwait(q) || yieldPair(q.node.argument));
      if (machine) compiled = true; else if (q.isReturnStatement()) exits.push({ start: n.start as number, end: (n.end as number) + 1 });
      if (!(machine || q.isAwaitExpression() || q.isYieldExpression() || (q.isForOfStatement() && q.node.await)) || ((n.start as number) <= (site.node.start as number) && (n.end as number) >= end)) return;
      // 在循环里的，整个循环都算：停在它后面，下一圈还会到它
      waits = Math.max(waits, (outerLoop(q) ?? q).node.end as number);
    },
  } as any);
  const body = fn && (fn.node as t.Function).body;
  if (body && t.isBlockStatement(body)) exits.push({ start: (body.end as number) - 1, end: body.end as number });
  // 编译成状态机的：每个 await 都从这个函数返回，以后再进来
  return { certain, loop: !!outerLoop(site), exits: compiled ? [] : exits, waits, compiled };
}

/** 这次调用自己的位置（FinishPlan.enter） */
function enterOf(n: t.CallExpression | t.OptionalCallExpression, source: string): Range {
  const c = n.callee, end = c.end as number;
  const name = (t.isMemberExpression(c) || t.isOptionalMemberExpression(c)) && !c.computed ? c.property : c;
  // 左括号：跳过 ?.、包着被调函数的右括号、空白、注释
  const skip = /(?:\s|\)|\?\.|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*/y;
  skip.lastIndex = end;
  skip.exec(source);
  return { start: t.isIdentifier(name) ? (name.start as number) : end, end: Math.min(Math.max(skip.lastIndex, end), (n.end as number) - 1) + 1 };
}

/** 结果落在哪：从这次调用往外走，走到存它的变量、返回它的那一句，或者 .then 的回调 */
interface Landing {
  /** 存它的赋值、声明（它后面读得到），或者返回它的那一句、回调函数 */
  at: NodePath;
  kind: 'stored' | 'return' | 'callback';
  read: string | null;
  item?: number;
  path: string[];
  keys?: string[];
  parsed: boolean;
  instead: string[];
}

function callPath(ast: File, call: Range): NodePath<t.CallExpression | t.OptionalCallExpression> | null {
  let found: NodePath<t.CallExpression | t.OptionalCallExpression> | null = null;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || n.start > call.start || n.end < call.end) { p.skip(); return; }
      if ((p.isCallExpression() || p.isOptionalCallExpression()) && n.start === call.start && n.end === call.end) { found = p as any; p.stop(); }
    },
  } as any);
  return found;
}
/**
 * 这次调用返回的直接存在哪（x = f(…)、var x = f(…)、c.h["m"] = f(…)）：读它的写法、它在哪个函数里（2026-12-25 mashangpa 第 8 题：
 * return …, config.headers["m"] = OOOoOo(…), config.headers["t"] = …, config.data = …，断点停在最后一段上，m 已经存好了）。
 * 只说存在哪，不管以后有没有改过（planFinish 才管）：读到的要另外核对
 */
export function keptIn(ast: File, source: string, call: Range, decoded: DecodedSpan[]): { read: string; fn: Range } | null {
  const site = callPath(ast, call), known = new Set(decoded.map((d) => d.start + ':' + d.end));
  let cur: NodePath | null = site;
  while (cur?.parentPath?.isParenthesizedExpression()) cur = cur.parentPath;
  const up = cur?.parentPath, target = up?.isAssignmentExpression() && up.node.operator === '=' && up.node.right === cur!.node ? up.node.left : up?.isVariableDeclarator() ? up.node.id : null;
  if (!site || !target || !(t.isIdentifier(target) || (t.isMemberExpression(target) && stable(target, (n) => known.has(n.start + ':' + n.end))))) return null;
  const fn = (site.getFunctionParent()?.node ?? ast.program) as t.Node;
  return { read: substitute(source, target.start as number, target.end as number, decoded).expression, fn: { start: fn.start as number, end: fn.end as number } };
}

/** given：只有这几个参数是输入。经混淆器的代理函数调用的（O.f(J.dec, c, t)），第一个参数是被调的函数，不拿来认是不是同一次 */
export function planFinish(ast: File, source: string, call: { start: number; end: number; given?: number[] }, decoded: DecodedSpan[]): FinishResult {
  const site = callPath(ast, call);
  if (!site) return { ok: false, reason: '在原文里没找到这次调用', awaited: false, callee: '' };
  const codeOf = (n: t.Node): string => substitute(source, n.start as number, n.end as number, decoded).expression;
  const known = new Set(decoded.map((d) => d.start + ':' + d.end)), isDecoded = (n: t.Node): boolean => known.has(n.start + ':' + n.end);
  /** 成员的名字：.data、["data"]、[x(724, "(0wh")]（已解码） */
  const keyOf = (key: t.Node, computed: boolean): string | null => {
    if (!computed && t.isIdentifier(key)) return key.name;
    if (t.isStringLiteral(key)) return key.value;
    const d = decoded.find((x) => x.start === key.start && x.end === key.end);
    if (!d) return null;
    try { const v = JSON.parse(d.text); return typeof v === 'string' ? v : null; } catch { return null; }
  };

  let awaited = false, promise = true, resumed = false, swallowed = false;
  const callee = codeOf(site.node.callee);
  const no = (reason: string): FinishResult => ({ ok: false, reason, awaited, callee });
  /** 抛了异常时，页面先进的回调（.catch(function (e) {…})、.then(ok, fail)）；own：直接接在这次调用后面的 */
  const caught: { cb: NodePath<t.FunctionExpression | t.ArrowFunctionExpression>; own: boolean }[] = [];
  const inline = (a: NodePath | undefined): a is NodePath<t.FunctionExpression | t.ArrowFunctionExpression> => !!a && (a.isFunctionExpression() || a.isArrowFunctionExpression());
  const entryOf = (cb: NodePath<t.FunctionExpression | t.ArrowFunctionExpression>): Range[] => { const body = cb.node.body; return t.isBlockStatement(body) ? [...firstOf(body.body), { start: (body.end as number) - 1, end: body.end as number }] : [{ start: body.start as number, end: (body.end as number) + 1 }]; };
  /** 存进 target 里：读它的写法。备用值写成当场算的：分不出来，不读 */
  const into = (target: t.Node, at: NodePath, kind: Landing['kind'], path: string[], parsed: boolean, instead: string[]): Landing | null => {
    if (t.isIdentifier(target)) return { at, kind, read: target.name, path, parsed, instead };
    if ((t.isMemberExpression(target) || t.isOptionalMemberExpression(target)) && stable(target, isDecoded)) return { at, kind, read: codeOf(target), path, parsed, instead };
    if (t.isAssignmentPattern(target)) return stable(target.right, isDecoded) ? into(target.left, at, kind, path, parsed, [...instead, codeOf(target.right)]) : null;
    if (t.isObjectPattern(target)) {
      const all: { key: string; name: string; spare: t.Node | null }[] = [];
      for (const p of target.properties) {
        if (!t.isObjectProperty(p)) continue;
        const key = keyOf(p.key, p.computed), v = t.isAssignmentPattern(p.value) ? p.value.left : p.value;
        if (key !== null && t.isIdentifier(v)) all.push({ key, name: v.name, spare: t.isAssignmentPattern(p.value) ? p.value.right : null });
      }
      // 有备用值的几项，只在没有别的可读时读一项
      const plain = all.filter((x) => !x.spare), got = plain.length ? plain : all.filter((x) => stable(x.spare!, isDecoded)).slice(0, 1);
      if (!got.length) return null;
      const each = (of: (x: (typeof got)[number]) => string): string => '({' + got.map((x) => JSON.stringify(x.key) + ': ' + of(x)).join(', ') + '})';
      return { at, kind, read: each((x) => x.name), path, keys: got.map((x) => x.key), parsed,
        instead: [...instead.map((e) => each((x) => '(' + e + ')[' + JSON.stringify(x.key) + ']')), ...(got[0].spare ? [each((x) => '(' + codeOf(x.spare!) + ')')] : [])] };
    }
    return null;
  };
  /** 这一处所在的那一句；箭头函数直接返回的，没有 */
  const stmtOf = (p: NodePath): NodePath | null => { let x: NodePath | null = p; while (x && !t.isStatement(x.node)) { if (x !== p && x.isFunction()) return null; x = x.parentPath; } return x; };
  const landing = ((): Landing | string => {
    const path: string[] = [];
    let parsed = false, instead: string[] = [];
    for (let cur: NodePath = site; ;) {
      const up: NodePath | null = cur.parentPath, n = cur.node;
      if (!up) return NOT_KEPT;
      if (up.isAwaitExpression() || (up.isYieldExpression() && !up.node.delegate)) { awaited = true; if (promise && up.isAwaitExpression()) resumed = true; promise = false; cur = up; continue; }
      if (up.isParenthesizedExpression() || up.isTSNonNullExpression() || up.isTSAsExpression()) { cur = up; continue; }
      if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === n) {
        const key = keyOf(up.node.property, up.node.computed), outer = up.parentPath;
        if (outer && (outer.isCallExpression() || outer.isOptionalCallExpression()) && outer.node.callee === up.node) {
          if (promise && key === 'then') {
            awaited = true; promise = false;
            const [cb, bad] = outer.get('arguments') as unknown as NodePath[];
            if (!inline(cb)) return '它的结果交给了 .then 里的另一个函数';
            // 抛了异常的，到链上第一个接异常的回调里
            if (bad) { if (inline(bad)) caught.push({ cb: bad, own: true }); }
            else for (let q: NodePath = outer; q.key === 'object' && q.parentPath?.key === 'callee' && q.parentPath.parentPath?.isCallExpression();) {
              const m = q.parentPath.node as t.MemberExpression, next: NodePath = q.parentPath.parentPath, k = keyOf(m.property, m.computed), h = (next.get('arguments') as unknown as NodePath[])[k === 'then' ? 1 : 0];
              if ((k === 'catch' || k === 'then') && h) { if (inline(h)) caught.push({ cb: h, own: false }); break; }
              q = next;
            }
            const p0 = cb.node.params[0];
            return (p0 && into(p0, cb, 'callback', path, parsed, instead)) ?? NOT_KEPT;
          }
          if (promise && (key === 'catch' || key === 'finally')) {
            awaited = true;
            const h = (outer.get('arguments') as unknown as NodePath[])[0];
            if (key === 'catch') { if (inline(h)) caught.push({ cb: h, own: true }); else swallowed = true; }
            cur = outer;
            continue;
          }
          return NOT_KEPT;
        }
        if (key === null || parsed) return NOT_KEPT;
        path.push(key);
        instead = instead.map((e) => '(' + e + ')[' + JSON.stringify(key) + ']');
        cur = up;
        continue;
      }
      if (up.isCallExpression() && up.node.arguments.length === 1 && up.node.arguments[0] === n && (t.isMemberExpression(up.node.callee) || t.isOptionalMemberExpression(up.node.callee)) && t.isIdentifier(up.node.callee.object)) {
        const key = keyOf(up.node.callee.property, up.node.callee.computed), obj = up.node.callee.object.name;
        if (promise && obj === 'Promise' && key === 'resolve') { awaited = true; cur = up; continue; }
        if (!promise && !parsed && obj === 'JSON' && key === 'parse') { parsed = true; instead = instead.map((e) => 'JSON.parse(' + e + ')'); cur = up; continue; }
        return NOT_KEPT;
      }
      if (up.isSequenceExpression()) { if (up.node.expressions[up.node.expressions.length - 1] !== n) return NOT_KEPT; cur = up; continue; }
      if (up.isConditionalExpression() && up.node.test !== n) { cur = up; continue; }
      if (up.isLogicalExpression() && (up.node.right === n || up.node.operator !== '&&')) {
        // await f() || 备用值：f 的结果是空的，存下来的就是备用值（Promise 不会是空的）
        if (up.node.left === n && !promise) { if (!stable(up.node.right, isDecoded)) return '它的结果是空的时候，页面会换成另一个算出来的值，分不出来'; instead.push(codeOf(up.node.right)); }
        cur = up;
        continue;
      }
      if (up.isAssignmentExpression() && up.node.operator === '=' && up.node.right === n) {
        if (!stmtOf(up)) { cur = up; continue; } // (c) => (u = await f(c))：也是它返回的
        return into(up.node.left, up, 'stored', path, parsed, instead) ?? NOT_KEPT;
      }
      if (up.isVariableDeclarator()) return into(up.node.id, up, 'stored', path, parsed, instead) ?? NOT_KEPT;
      if (up.isReturnStatement()) { if (compiledAwait(up)) awaited = true; return { at: up, kind: 'return', read: null, path, parsed, instead }; }
      if (up.isArrowFunctionExpression() && up.node.body === n) return { at: cur, kind: 'return', read: null, path, parsed, instead };
      if (yieldPair(up.node) && up.node.elements[1] === n && up.parentPath?.isReturnStatement()) {
        awaited = true;
        return { at: up.parentPath, kind: 'return', read: null, item: 1, path, parsed, instead };
      }
      return NOT_KEPT;
    }
  })();
  if (typeof landing === 'string') return no(landing);
  if (landing.kind === 'return' && lateReturn(landing.at)) return no('页面在 try…finally（或 for…of）里直接返回它的结果，停不到返回的那一刻');

  const fnPath = site.getFunctionParent();
  const fnNode: t.Node = fnPath ? fnPath.node : ast.program;
  const { compiled, ...calls } = around(site, fnPath, isDecoded);
  const stmt = stmtOf(landing.at);
  const args = site.get('arguments') as unknown as NodePath[];
  const to = landing.kind === 'stored' ? (landing.at.get(landing.at.isAssignmentExpression() ? 'left' : 'id') as unknown as NodePath) : null;
  // 存它的那一处，和参数读的那几处
  const kept = to ? [...targetsOf(to.node), ...readsOf(to)] : [], given = args.flatMap(readsOf);
  // 调用以后这一句还改了什么（c = await f(c, t)）；在它前面改的（var c = g(), u = await f(c, t)），调用时已经是那个值了
  const late = stmt ? [...(to ? targetsOf(to.node) : []), ...writtenIn(stmt, call.end)] : [];
  const spots: FinishSpot[] = [];
  let done: FinishPlan['done'] = null;
  if (landing.kind === 'return') {
    // 返回的那一刻停在这一句（箭头函数直接返回的，那个表达式）的末尾
    spots.push({ start: landing.at.node.start as number, end: ((stmt ?? landing.at.parentPath!).node.end as number) + 1, kind: 'return', ...(always(site, landing.at) ? { via: true as const } : {}) });
  } else if (landing.kind === 'callback') {
    spots.push({ ...spotOf(entryOf(landing.at as NodePath<t.FunctionExpression | t.ArrowFunctionExpression>), 'callback'), via: true });
  } else if (stmt) {
    const from = landing.at.node.end as number, end = stmt.node.end as number, sure = always(site, stmt);
    // 同一句里后面还有别的（压缩过的代码：u = await f(c, t), r = g(u)）
    if (/[^\s;)}\]]/.test(source.slice(from, end))) {
      // 后面马上又改了它（u = await f(c, t), u = u.data）：停下来时已经不是这次返回的了
      if (touches(writtenIn(stmt, from), kept)) return no('页面拿到结果以后，同一句里又把它改了');
      spots.push({ start: from, end, kind: 'next', ...(sure ? { via: true as const } : {}) });
    }
    spots.push(...after(stmt, sure));
    // 断点停在后面的：同一块里排在它后面、它和参数都还没有被改过的那一段
    if (Array.isArray(stmt.container) && typeof stmt.key === 'number' && sure && !touches(late, given)) {
      const list = stmt.container as t.Node[], block = stmt.parentPath;
      let last = (block?.isProgram() || block?.isBlockStatement() ? block.node : list[list.length - 1]).end as number;
      const either = [...kept, ...given];
      for (let k = stmt.key + 1; k < list.length; k++) if ((list[k].end as number) - from > FAR || touches(writtenIn(stmt.getSibling(k)), either)) { last = (list[k].start as number) + 1; break; }
      done = { from, to: last };
    }
  }
  if (landing.kind !== 'callback') for (const x of thrownAt(stmt ?? landing.at)) {
    // 成了、抛了异常都先到同一处的（它是 try 里的最后一句、catch 是空的）
    const same = spots.find((y) => y.start === x.start);
    if (same) { same.kind = 'finally'; delete same.via; } else spots.push(x);
  }
  for (const h of caught) { const p0 = h.cb.node.params[0]; spots.push({ ...spotOf(entryOf(h.cb), 'thrown'), ...(t.isIdentifier(p0) ? { param: p0.name } : {}), ...(h.own ? { via: true as const } : {}) }); }

  // 停下来的那几处还读得到这个变量：let、const 出了自己那一块就没有了，外面同名的是另一个
  const callback = landing.kind === 'callback' ? landing.at : null;
  const seen = (b: Binding): boolean => {
    const n = b.scope.block, r = rangeOf(t.isForXStatement(n) ? n.body : n);
    return (!callback || callback.scope.getBinding(b.identifier.name) === b) && spots.every((x) => x.kind === 'thrown' || [x, ...(x.or ?? [])].every((y) => y.start >= r.start && y.start < r.end));
  };
  for (const r of kept) { const b = typeof r[0] === 'string' ? landing.at.scope.getBinding(r[0]) : undefined; if (b && !seen(b)) return no('存它的变量出了这一块就没有了，走完这一句时已经读不到'); }

  // 同一个函数可能同时在跑几次：拿参数用到的变量认。编译过的 async 函数，参数在外面一层：return wrap(function (e) {…})、
  // return __awaiter(this, …, function* () {…})，每次调用各有一份，算同一次执行
  const layers = new Set<NodePath | null>([fnPath]);
  if (fnPath && ((fnPath.node as t.Function).generator || compiled)) for (let f: NodePath | null = fnPath; f && f.listKey === 'arguments' && f.parentPath?.parentPath?.isReturnStatement();) { f = f.parentPath.getFunctionParent(); if (f) layers.add(f); }
  const local = (b: Binding): boolean => layers.has(b.scope.getFunctionParent()?.path ?? null) && b.constantViolations.every((v) => layers.has(v.getFunctionParent() ?? null));
  // 外面的：给了值就不再变的。顶层的 var、let 别的脚本也能改，import 进来的由那个模块改
  const fixed = (b: Binding): boolean => !b.constantViolations.length && b.kind !== 'module' && (b.kind === 'const' || !!b.scope.getFunctionParent());
  const own = new Map<string, boolean>(), inputs: FinishInput[] = [];
  let proof = true, loose = swallowed ? '它抛异常的时候，页面会换成别的值' : '';
  args.forEach((a, index) => {
    if (isDecoded(a.node) || (call.given && !call.given.includes(index))) return;
    if (!a.isExpression() || !stable(a.node, isDecoded)) { loose ||= '有的参数是调用时当场算的，和点的时候读到的不一定一样'; return; }
    const at = (q: NodePath): boolean => !decoded.some((d) => d.start <= (q.node.start as number) && d.end >= (q.node.end as number));
    const ids = namesIn(a).filter((q) => at(q) && !(/^(undefined|NaN|Infinity)$/.test(q.node.name) && !q.scope.getBinding(q.node.name))), self = readsOf(a).some((r) => r[0] === 'this');
    if (!ids.length && !self) return; // 写死的，每一次都一样
    inputs.push({ index, expression: codeOf(a.node) });
    if (self) proof = false;
    for (const q of ids) {
      const b = q.scope.getBinding(q.node.name);
      // 这一句自己改的（c = await f(c, t)），走完以后读到的就不是它了
      if (!b || !(local(b) || fixed(b)) || !seen(b) || late.some((w) => w.length === 1 && w[0] === q.node.name)) proof = false;
      else own.set(q.node.name, local(b));
    }
  });
  return {
    ok: true, callee,
    plan: {
      fn: rangeOf(fnNode), call: { start: call.start, end: call.end }, enter: enterOf(site.node, source), ...calls, spots, read: landing.read, ...(landing.item !== undefined ? { item: landing.item } : {}),
      path: landing.path, ...(landing.keys ? { keys: landing.keys } : {}), parsed: landing.parsed, instead: landing.instead, inputs, done, awaited,
      own: fnPath ? [...own].map(([name, l]) => ({ name, local: l })) : [], proof, loose, direct: promise || (!fnPath && landing.kind !== 'callback'), resumed,
    },
  };
}

export interface Place { lineNumber: number; columnNumber: number }
export interface PlaceRange { start: Place; end: Place }
/** 交给后台的（debugger/finish-call.ts）：位置换成调试器的，读值的写法换成写出 JSON 文字的。没有说明的几项同 FinishPlan */
export interface FinishPlaces extends Pick<FinishPlan, 'read' | 'item' | 'own' | 'proof' | 'loose' | 'direct' | 'resumed' | 'instead'> {
  spots: (PlaceRange & Pick<FinishSpot, 'kind' | 'param' | 'via'> & { or?: PlaceRange[] })[];
  /**
   * 断点停的地方到这次调用还有岔路：停到 enter 才算调用了。没有这一项的，接着一定会调用。stopped：现在停着的位置（在被调函数里面停着的，是外面那一帧的，就是这次调用的位置）；
   * alone：走到那里以前不会让出去，先停到的一定是这一次
   */
  call?: { enter: PlaceRange; stopped: Place; exits: PlaceRange[]; loop: boolean; alone: boolean };
}
/** offset：包着这次调用的那个函数现在停在哪 */
export function finishPlaces(plan: FinishPlan, offset: number, place: (offset: number) => Place): FinishPlaces {
  const at = (r: Range): PlaceRange => ({ start: place(r.start), end: place(r.end) }), c = plan.certain;
  return {
    read: plan.read, ...(plan.item !== undefined ? { item: plan.item } : {}), own: plan.own, proof: plan.proof, loose: plan.loose, direct: plan.direct, resumed: plan.resumed, instead: plan.instead.map(pageJsonExpression),
    spots: plan.spots.map((s) => ({ kind: s.kind, ...at(s), ...(s.or ? { or: s.or.map(at) } : {}), ...(s.param ? { param: s.param } : {}), ...(s.via ? { via: s.via } : {}) })),
    ...(c && offset >= c.start && offset <= c.end ? {} : { call: { enter: at(plan.enter), stopped: place(offset), exits: plan.exits.map(at), loop: plan.loop, alone: plan.waits <= offset } }),
  };
}
