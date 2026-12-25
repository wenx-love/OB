/**
 * Phase 6（2026-11-29）：控制流——断点处说明这一次调用走了哪个分支。
 *
 * 只看断点所在函数里、这一次调用中「一定已经执行过」的分支：
 *   - 断点在某个分支的块里（if 块 / else 块 / ?: 的一项 / && 右边 / 某个 case）：这次走的就是这一边（structural，结构上确定）；
 *   - 断点所在语句及其各层外层语句「前面的兄弟语句」：控制流到了断点，它们一定执行完了。其中的 if、?:、switch、当语句用的 && / ||，
 *     条件的值在断点处重新求一次（只读，throwOnSideEffect），条件里用到的变量证明从分支执行到断点都没变过时，
 *     结果就是当时走的那一边（evaluable）；证明不了时只作推测（speculative）。
 * 条件取右栏的还原写法（解码调用已换成值、代理函数已内联），名字用原名（语义改名之前）。
 *
 * 「变量没变过」的证明：
 *   - 从未被重新赋值的绑定（Babel constant）。在断点所在函数里声明的，声明要在分支之前（否则可能被提升、当时还没赋值）；
 *     脚本顶层的变量是全局属性，别的脚本可能改，不算；
 *   - 否则：在断点所在函数里声明、没有被嵌套函数引用（别的函数改不了它）、不是 arguments 能改到的形参，
 *     并且从分支开始到断点之间没有任何对它的赋值；
 *   - 条件里有成员读取或调用（对象内容可能被改、调用可能每次结果不同）只作推测；函数里有 eval / with 时都只作推测。
 *   - 例外（短路）：条件是 a && b && … 时，其中任何一项本身可证明（无调用、变量没变过）且在断点处为假，整个条件就是假；
 *     || 同理（任何一项为真）。真实站点的 if (!_0x2e25c3 && 代理(…)) 走明文分支时，右边的调用这次根本没执行，靠这一条确定。
 * 其他分支在右栏原样保留，只把这次没走的块变暗（Phase 6：一次观测只覆盖当次路径）。
 *
 * 循环里的分支（2026-12-25 用户，mashangpa 第 9 题：断点上面三行都执行过，却变淡了）：断点停在 case "3"，前几轮已经走过 case "1"、"2"、"0"；
 * 普通的 if / else 也一样，上一轮可能走的是 else。变暗说的是「这次调用没执行过」，所以循环里的只在下面三种情况变暗，其余只写这一轮走了哪边：
 *   - 条件在整个循环里不会变（只读循环外声明、循环里没人赋值的变量）：每一轮都走同一边；
 *   - 外面的循环是控制流平坦化的 switch (顺序表[i++])，顺序表在断点处读出来没有重复：每个 case 只执行一遍，里面的分支和写在循环外一样。
 *   - 没走的那一块最后用 return、break 离开了循环：走过它就到不了断点。
 * 平坦化的 switch 自己不说明也不变暗：各个 case 是先后的步骤，不是几选一。编译成 switch (_a.label) 的 async 函数（TypeScript 的 __generator）
 * 没有写循环，由运行库一步一步反复调用，同样按循环算
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { parseExpression } from '@babel/parser';
import { traverse, generate } from './transforms/_common.js';
import type { CdpPosition } from './capture-plan.js';

export type RouteKind = 'if' | 'conditional' | 'switch' | 'logical';
export type Certainty = 'structural' | 'evaluable' | 'speculative';
type Range = [number, number];

export interface RouteNote {
  kind: RouteKind;
  /** 分支在原文里的起点（if 关键字、?: 的条件起点、switch、&& 表达式起点），面板把说明挂在这一行行尾 */
  start: number;
  /** 原文里的条件（截短，给人看） */
  condition: string;
  /** 条件里用到的变量名（面板配上断点处的值，作为「触发分支的输入」） */
  vars: string[];
  certainty: Certainty;
  /** structural 时已知走向：'consequent' | 'alternate' | 'right' | case 下标 */
  taken?: 'consequent' | 'alternate' | 'right' | number;
  /** 要在断点处求值的条件（还原写法、原名）；structural 时为 null */
  evalText: string | null;
  /** 推测的原因 */
  reasons: string[];
  /** 各分支块在原文里的区间：if/?: 为 [consequent, alternate]，logical 为 [right]，switch 为每个 case 的语句区间 */
  blocks: { consequent?: Range; alternate?: Range; right?: Range; cases?: { label: string; test: string | null; range: Range; fallsThrough: boolean }[] };
  operator?: string;
  /** 整个条件只能推测时：同一运算符串起来的各项里、本身可证明的那些（断点处求它们，可能靠短路确定整个条件） */
  deciders?: { op: '&&' | '||'; texts: string[]; /** 其中在整个循环里都不会变的（见 again） */ fixed?: string[] };
  /**
   * 2026-12-04 用户（易盾 JSONP：arg4 || (arg4 = {})）：条件读的值在分支执行之后、断点之前被这个函数自己改写过，断点处的值说明不了当时走了哪边。
   * branch：分支自己改写（|| 右边、if / else 块、case 里），断点时读到的可能正是分支写进去的值；
   * self：结果写回了条件读的地方（t = t || 6000、a.b = a.b || {}）；after：分支之后、断点之前的代码给条件里的变量赋过值
   */
  overwritten?: 'branch' | 'self' | 'after';
  /**
   * 分支在循环里，条件每一轮可能不同：没走的那一边前几轮可能走过。once：外面都是按顺序表执行的 switch，这些式子在断点处全为 true 时每段只执行一遍；
   * null：证明不了只执行一遍。leaves：执行完就离开循环的几块，走过就到不了断点，没走时一定没执行过
   */
  again?: { once: string[] | null; leaves?: Range[] };
}

export interface RouteReport {
  status: 'ok' | 'no-function';
  fnStart: number;
  fnEnd: number;
  pauseOffset: number;
  notes: RouteNote[];
}

const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n) + '…' : s);
const range = (n: t.Node | null | undefined): Range | undefined => (n && n.start != null && n.end != null ? [n.start, n.end] : undefined);
const compact = (n: t.Node) => generate(n as any, { compact: true }).code;
/** 与还原视图 conditionTexts 相同的键：节点类型:原文起点:原文终点 */
export const keyOf = (n: t.Node) => n.type + ':' + n.start + ':' + n.end;

function lineStarts(source: string): number[] {
  const out = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

/** 包含 offset 的最内层节点 */
function innermostAt(ast: File, offset: number): NodePath | null {
  let best: NodePath | null = null;
  traverse(ast, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || offset < n.start || offset >= n.end) { p.skip(); return; }
      best = p;
    },
  } as any);
  return best;
}

function hasDynamic(fn: NodePath): boolean {
  let found = false;
  fn.traverse({
    CallExpression(q: NodePath<t.CallExpression>) { if (t.isIdentifier(q.node.callee, { name: 'eval' })) { found = true; q.stop(); } },
    WithStatement(q: NodePath) { found = true; q.stop(); },
  } as any);
  for (let p = fn.parentPath; p && !found; p = p.parentPath) if (p.isWithStatement()) found = true;
  return found;
}

function usesArguments(fn: NodePath<t.Function>): boolean {
  let found = false;
  fn.traverse({
    Function(q: NodePath) { if (!q.isArrowFunctionExpression()) q.skip(); },
    Identifier(q: NodePath<t.Identifier>) { if (q.node.name === 'arguments' && q.isReferencedIdentifier()) { found = true; q.stop(); } },
  } as any);
  return found;
}

/** 当语句用、在断点之前一定执行完的分支结构：语句本身，或表达式语句 / 声明里顶层的 ?: 与 && / || */
function branchesOf(stmt: NodePath): NodePath[] {
  if (stmt.isIfStatement() || stmt.isSwitchStatement()) return [stmt];
  const out: NodePath[] = [];
  const topExpr = (e: NodePath) => {
    if (e.isSequenceExpression()) for (const x of e.get('expressions') as unknown as NodePath[]) topExpr(x);
    else if (e.isConditionalExpression() || e.isLogicalExpression()) out.push(e);
    else if (e.isAssignmentExpression()) topExpr(e.get('right') as unknown as NodePath);
  };
  if (stmt.isExpressionStatement()) topExpr(stmt.get('expression') as unknown as NodePath);
  if (stmt.isVariableDeclaration()) for (const d of stmt.get('declarations')) { const init = d.get('init'); if (init.node) topExpr(init as NodePath); }
  return out;
}

/** 式子里读到的名字；impure：有成员读取、调用之类，两次求值不一定一样。解析不了返回 null */
function readsOf(text: string): { names: Set<string>; impure: boolean } | null {
  let expr: t.Expression;
  try { expr = parseExpression(text); } catch { return null; }
  let impure = false;
  const names = new Set<string>();
  const walk = (n: t.Node): void => {
    if (t.isIdentifier(n)) { names.add(n.name); return; }
    if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n) || t.isBigIntLiteral(n)) return;
    if (t.isUnaryExpression(n) && n.operator !== 'delete') return walk(n.argument);
    if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) { walk(n.left as t.Node); walk(n.right); return; }
    if (t.isConditionalExpression(n)) { walk(n.test); walk(n.consequent); walk(n.alternate); return; }
    if (t.isParenthesizedExpression(n)) return walk(n.expression);
    if (t.isTemplateLiteral(n)) { n.expressions.forEach((e) => walk(e as t.Node)); return; }
    impure = true;
  };
  walk(expr);
  for (const x of ['undefined', 'NaN', 'Infinity']) names.delete(x);
  return { names, impure };
}

const within = (n: t.Node, r: Range) => n.start != null && n.end != null && n.start >= r[0] && n.end <= r[1];

/**
 * 控制流平坦化的循环：while (true) { switch (顺序表[i++]) { … } break; }。顺序表和 i 在循环里只有这一处用到，所以每一轮取下一个。
 * 返回在断点处求值的式子：为 true 说明顺序表没有重复，每个 case 最多执行一遍。不是这种写法返回 null
 */
function orderedOnce(loop: NodePath, at: NodePath): string | null {
  const body = loop.get('body') as unknown as NodePath;
  const sw = (body.isBlockStatement() ? body.get('body') : [body]).find((x) => x.isSwitchStatement()) as NodePath<t.SwitchStatement> | undefined;
  const d = sw?.node.discriminant, span = range(loop.node);
  if (!sw || !span || !t.isMemberExpression(d) || !d.computed || !t.isIdentifier(d.object) || !t.isUpdateExpression(d.property, { operator: '++' }) || !t.isIdentifier(d.property.argument)) return null;
  const list = sw.scope.getBinding(d.object.name), index = sw.scope.getBinding(d.property.argument.name);
  if (!list || !index || at.scope.getBinding(d.object.name) !== list || within(list.identifier, span) || within(index.identifier, span)) return null;
  const inside = (b: Binding) => [...b.referencePaths, ...b.constantViolations].filter((p) => within(p.node, span) || p.getFunctionParent() !== loop.getFunctionParent());
  if (inside(list).some((p) => p.node !== d.object) || inside(index).some((p) => p.node !== d.property && p.node !== (d.property as t.UpdateExpression).argument)) return null;
  return '(function (a) { for (var i = 0; i < a.length; i++) for (var j = 0; j < i; j++) if (a[i] === a[j]) return false; return true; })(' + d.object.name + ')';
}

/** TypeScript 编译出来的 async / 生成器的一步：function (_a) { switch (_a.label) { case 0: …; return [4, x]; case 1: … } } */
function isStepFunction(fn: NodePath<t.Function>): boolean {
  const p = fn.node.params[0], body = fn.node.body;
  if (!t.isIdentifier(p) || !t.isBlockStatement(body)) return false;
  if (!body.body.some((s) => t.isSwitchStatement(s) && t.isMemberExpression(s.discriminant) && t.isIdentifier(s.discriminant.object, { name: p.name }))) return false;
  let op = false;
  fn.traverse({
    Function(q: NodePath) { q.skip(); },
    ReturnStatement(q: NodePath<t.ReturnStatement>) {
      const a = q.node.argument, first = t.isArrayExpression(a) ? a.elements[0] : null;
      if (t.isNumericLiteral(first) && first.value >= 0 && first.value <= 7) { op = true; q.stop(); }
    },
  } as any);
  return op;
}

/**
 * conditionTexts：还原视图给出的条件还原写法（键见 keyOf）；没有时用原文写法。
 */
export function routeReport(ast: File, source: string, pos: CdpPosition, conditionTexts: Map<string, string> = new Map()): RouteReport {
  const pauseOffset = (lineStarts(source)[pos.lineNumber] ?? 0) + pos.columnNumber;
  const at = innermostAt(ast, pauseOffset);
  const fn = at ? ((at.isFunction() ? at : at.getFunctionParent()) as NodePath<t.Function> | null) : null;
  if (!at || !fn || fn.node.start == null || fn.node.end == null) return { status: 'no-function', fnStart: -1, fnEnd: -1, pauseOffset, notes: [] };
  const dynamic = hasDynamic(fn);
  const argsUsed = usesArguments(fn);
  const notes: RouteNote[] = [];
  const text = (n: t.Node | null | undefined) => (n && n.start != null && n.end != null ? source.slice(n.start, n.end) : '');
  const varsOf = (p: NodePath): string[] => {
    const out = new Set<string>();
    if (p.isIdentifier()) out.add(p.node.name);
    p.traverse({ Function(q: NodePath) { q.skip(); }, Identifier(q: NodePath<t.Identifier>) { if (q.isReferencedIdentifier()) out.add(q.node.name); } } as any);
    return [...out];
  };

  /**
   * 分支之后、断点之前可能执行过的代码到原文的哪里为止。断点在分支后面的循环里时，循环里写在断点后面的代码前几轮也执行过，算到循环结束
   */
  const reachFrom = (branch: Range): number => {
    let end = pauseOffset;
    for (let q: NodePath | null = at; q && q !== (fn as NodePath); q = q.parentPath) if (q.isLoop() && (q.node.start ?? 0) >= branch[1]) end = Math.max(end, q.node.end ?? end);
    return end;
  };
  /**
   * 条件里的变量从分支（branch：分支在原文里的整段）到断点都没变过？返回推测原因（空数组 = 证明成立）。subject：说明里怎么称呼条件（&& / || 的条件是左边）。
   * 包住分支的赋值（t = t || 6000）在分支算完之后才写回，也算改过
   */
  const stableSince = (testPath: NodePath, evalText: string, branch: Range, subject = '条件'): string[] => {
    const from = branch[0], until = reachFrom(branch);
    const reasons: string[] = [];
    if (dynamic) reasons.push('函数里有 eval 或 with');
    const reads = readsOf(evalText);
    if (!reads) reasons.push(subject + '写法解析不了');
    else {
      if (reads.impure) reasons.push((subject === '条件' ? '条件里' : subject) + '有成员读取或调用，断点时的结果不一定等于当时');
      for (const name of reads.names) {
        const b: Binding | undefined = testPath.scope.getBinding(name);
        if (!b) { reasons.push(name + ' 是全局变量'); continue; }
        if (b.scope.path.isProgram()) { reasons.push(name + ' 是脚本顶层变量（全局属性）'); continue; }
        const own = b.scope.getFunctionParent() === fn.scope || b.scope.getFunctionParent()?.path === fn;
        if (b.constant) {
          if (own && (b.identifier.start ?? 0) > from) reasons.push(name + ' 在分支之后才声明');
          continue;
        }
        if (!own) { reasons.push(name + ' 在外层函数里被重新赋值过，别的函数可能改它'); continue; }
        const captured = [...b.referencePaths, ...b.constantViolations].some((r) => r.getFunctionParent() !== fn);
        if (captured) { reasons.push(name + ' 被嵌套函数引用，可能被改'); continue; }
        if (b.kind === 'param' && argsUsed) { reasons.push(name + ' 是形参且函数用了 arguments'); continue; }
        const changed = b.constantViolations.some((v) => v.node.start != null && v.node.end != null &&
          ((v.node.start >= from && v.node.start < until) || (v.node.start <= branch[0] && v.node.end >= branch[1] && v.node.end <= pauseOffset)));
        if (changed) reasons.push(name + ' 在分支之后、断点之前被改过');
      }
    }
    return reasons;
  };

  /** 条件在整个循环里都不会变：只读循环外声明的变量，循环里没有谁给它们赋值 */
  const fixedIn = (testPath: NodePath, evalText: string, loop: Range): boolean => {
    const reads = dynamic ? null : readsOf(evalText);
    if (!reads || reads.impure) return false;
    return [...reads.names].every((name) => {
      const b = testPath.scope.getBinding(name);
      if (!b || b.scope.path.isProgram() || within(b.identifier, loop)) return false;
      if (b.constant) return true;
      if (b.scope.getFunctionParent()?.path !== fn || (b.kind === 'param' && argsUsed)) return false;
      return ![...b.referencePaths, ...b.constantViolations].some((r) => r.getFunctionParent() !== fn) && !b.constantViolations.some((v) => within(v.node, loop));
    });
  };
  const stepFn = isStepFunction(fn);
  /** 分支外面的循环（到断点所在函数为止）。outer：最外面那个会让同一段代码执行几遍的；once：平坦化的循环，见 orderedOnce */
  const loopsAround = (p: NodePath): { outer: Range | null; once: string[] } => {
    let outer: Range | null = stepFn ? range(fn.node) ?? null : null;
    const once: string[] = [];
    if (!outer) for (let q = p.parentPath; q && q !== (fn as NodePath); q = q.parentPath) {
      if (!q.isLoop()) continue;
      // do { … } while (false) 只走一遍
      if (q.isDoWhileStatement()) { const v = q.get('test').evaluate(); if (v.confident && !v.value) continue; }
      const text = orderedOnce(q, at);
      if (text) once.push(text); else outer = range(q.node) ?? outer;
    }
    return { outer, once };
  };

  /** if 的一块执行到最后就离开最外面的循环（return，或 break 到它外面），中途没有别的出路 */
  const leavesLoop = (block: NodePath, outer: Range): boolean => {
    if (stepFn || !block.node) return false;
    const last = block.isBlockStatement() ? block.get('body').at(-1) : block;
    if (!last?.node || !(last.isReturnStatement() || last.isBreakStatement())) return false;
    // 外面有 try：半路抛出的异常会被接住，执行了一半又回到循环里
    for (let q: NodePath | null = block; q && q !== (fn as NodePath); q = q.parentPath) if (q.isTryStatement() && within(q.node, outer)) return false;
    if (last.isBreakStatement()) {
      const label = last.node.label?.name;
      const to = last.findParent((q) => (label ? q.isLabeledStatement() && q.node.label.name === label : q.isLoop() || q.isSwitchStatement()));
      if (!to || (label ? (to.node.start ?? Infinity) > outer[0] : to.node.start !== outer[0] || to.node.end !== outer[1])) return false;
    }
    let other = false;
    block.traverse({ Function(q: NodePath) { q.skip(); }, 'BreakStatement|ContinueStatement'(q: NodePath) { if (q.node !== last.node) { other = true; q.stop(); } } } as any);
    return !other;
  };

  // 2026-12-04 用户（易盾 JSONP：arg4 || (arg4 = {})、"function" == typeof arg2 && (…, arg2 = null)）：条件读的值被改写过时，
  // 断点处的值说明不了当时走了哪边。写入只看断点所在函数自己的代码（嵌套函数里的写入当场不执行）。
  // 变量按绑定比（没有绑定的按全局名）；成员按「根 + 各级静态属性名」比，算出来的属性名（解码调用等）当作可能相同
  type Root = t.Node | string;
  type Seg = string | null;
  const rootAndSegs = (p: NodePath): { root: Root; segs: Seg[] } | null => {
    const segs: Seg[] = [];
    let q: NodePath = p;
    while (q.isMemberExpression() || q.isOptionalMemberExpression()) {
      const m = q.node as t.MemberExpression;
      segs.unshift(!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) || t.isNumericLiteral(m.property) ? String(m.property.value) : null);
      q = q.get('object') as unknown as NodePath;
    }
    if (q.isThisExpression()) return { root: 'this', segs };
    if (q.isIdentifier()) { const b = q.scope.getBinding(q.node.name); return { root: b ? b.identifier : 'global:' + q.node.name, segs }; }
    return null;
  };
  // 每处写入记整段 [start, end]：赋值在右边算完之后才写，包住分支的赋值（t = t || 6000）是在分支之后写的
  type Write = { start: number; end: number; root: Root; segs: Seg[] };
  let fnWrites: Write[] | null = null;
  const writesInFn = () => {
    if (fnWrites) return fnWrites;
    const out: Write[] = [];
    const target = (p: NodePath, at: t.Node) => {
      if (at.start == null || at.end == null) return;
      const span = { start: at.start, end: at.end };
      if (p.isArrayPattern() || p.isObjectPattern()) {
        for (const name of Object.keys(t.getBindingIdentifiers(p.node))) { const b = p.scope.getBinding(name); out.push({ ...span, root: b ? b.identifier : 'global:' + name, segs: [] }); }
        return;
      }
      const r = rootAndSegs(p);
      if (r && (p.isIdentifier() || r.segs.length)) out.push({ ...span, ...r });
    };
    fn.traverse({
      Function(q: NodePath) { q.skip(); },
      AssignmentExpression(q: NodePath<t.AssignmentExpression>) { target(q.get('left') as unknown as NodePath, q.node); },
      UpdateExpression(q: NodePath<t.UpdateExpression>) { target(q.get('argument') as unknown as NodePath, q.node); },
      UnaryExpression(q: NodePath<t.UnaryExpression>) { if (q.node.operator === 'delete') target(q.get('argument') as unknown as NodePath, q.node); },
      VariableDeclarator(q: NodePath<t.VariableDeclarator>) { if (q.node.init) target(q.get('id') as unknown as NodePath, q.node); },
      // for…in / for…of 每一轮在进循环体之前写左边
      'ForInStatement|ForOfStatement'(q: NodePath<t.ForInStatement>) {
        const l = q.get('left') as unknown as NodePath;
        target(l.isVariableDeclaration() ? (l.get('declarations.0.id') as unknown as NodePath) : l, q.node.left);
      },
    } as any);
    return (fnWrites = out);
  };
  /** 写 w 可能改了读 r：w 的路径是 r 的前缀（写 a.b 改了 a.b.c 的值；写 a.b.c 不改 a.b 本身），算出来的属性名当作可能相同 */
  const mayChange = (w: Seg[], r: Seg[]) => {
    if (w.length > r.length) return false;
    for (let i = 0; i < w.length; i++) { if (w[i] === null || r[i] === null) return true; if (w[i] !== r[i]) return false; }
    return true;
  };
  const overwrittenOf = (testPath: NodePath, blocks: RouteNote['blocks'], branch: Range): RouteNote['overwritten'] => {
    const lo = testPath.node.end, until = reachFrom(branch);
    if (lo == null) return undefined;
    const readVars = new Set<Root>();
    const readMembers: { root: Root; segs: Seg[] }[] = [];
    const visit = (q: NodePath) => {
      if (q.isIdentifier() && q.isReferencedIdentifier()) { const r = rootAndSegs(q); if (r) readVars.add(r.root); }
      else if (q.isMemberExpression() || q.isOptionalMemberExpression()) { const r = rootAndSegs(q); if (r) readMembers.push(r); }
    };
    visit(testPath);
    testPath.traverse({ Function(q: NodePath) { q.skip(); }, enter(q: NodePath) { visit(q); } } as any);
    const ranges = [blocks.consequent, blocks.alternate, blocks.right, ...(blocks.cases ?? []).map((c) => c.range)].filter((r): r is Range => !!r);
    let inBranch = false, writeBack = false, after = false;
    for (const w of writesInFn()) {
      if (w.end > until) continue; // 断点时还没写
      const inside = ranges.some(([s, e]) => w.start >= s && w.end <= e);
      const encloses = !inside && w.start <= branch[0] && w.end >= branch[1];
      const later = !inside && !encloses && w.start >= lo;
      if (!inside && !encloses && !later) continue;
      // 变量：都算。成员：分支自己写的（x.y || (x.y = {})）、写回的（a.b = a.b || 1）算；分支之后另写成员由「成员读取」那条推测原因交代
      const hit = w.segs.length === 0 ? readVars.has(w.root) : (inside || encloses) && readMembers.some((r) => r.root === w.root && mayChange(w.segs, r.segs));
      if (!hit) continue;
      if (inside) inBranch = true; else if (encloses) writeBack = true; else after = true;
    }
    return inBranch ? 'branch' : writeBack ? 'self' : after ? 'after' : undefined;
  };

  const add = (p: NodePath, structuralTaken?: RouteNote['taken']) => {
    const n = p.node;
    if (n.start == null) return;
    let kind: RouteKind;
    let testPath: NodePath;
    const blocks: RouteNote['blocks'] = {};
    let operator: string | undefined;
    if (p.isIfStatement()) { kind = 'if'; testPath = p.get('test'); blocks.consequent = range(p.node.consequent); blocks.alternate = range(p.node.alternate); }
    else if (p.isConditionalExpression()) { kind = 'conditional'; testPath = p.get('test'); blocks.consequent = range(p.node.consequent); blocks.alternate = range(p.node.alternate); }
    else if (p.isLogicalExpression()) { kind = 'logical'; testPath = p.get('left') as unknown as NodePath; blocks.right = range(p.node.right); operator = p.node.operator; }
    else if (p.isSwitchStatement()) {
      kind = 'switch'; testPath = p.get('discriminant');
      blocks.cases = p.node.cases.map((c) => ({
        label: c.test ? clip(text(c.test), 20) : 'default',
        test: c.test ? (conditionTexts.get(keyOf(c)) ?? text(c.test)) : null,
        range: [c.consequent[0]?.start ?? c.end!, c.end!] as Range,
        // 末尾不是 break / return / throw / continue 的 case 会贯穿到下一个 case（保守：其余写法都当作会贯穿）
        fallsThrough: !(c.consequent.length && ['BreakStatement', 'ReturnStatement', 'ThrowStatement', 'ContinueStatement'].includes(c.consequent[c.consequent.length - 1].type) && !(t.isBreakStatement(c.consequent[c.consequent.length - 1]) && (c.consequent[c.consequent.length - 1] as t.BreakStatement).label)),
      }));
    } else return;
    const evalText = structuralTaken === undefined ? (conditionTexts.get(keyOf(n)) ?? text(testPath.node)) : null;
    const whole: Range = [n.start, n.end ?? n.start];
    const loops = loopsAround(p);
    const repeats = !!loops.outer && !fixedIn(testPath, conditionTexts.get(keyOf(n)) ?? text(testPath.node), loops.outer);
    // 断点就在它的某个 case 里、每一轮进的 case 不同：各个 case 是先后的步骤，说「断点在 case 3 里」没有意义
    if (kind === 'switch' && structuralTaken !== undefined && (repeats || (t.isMemberExpression(testPath.node) && t.isUpdateExpression(testPath.node.property)))) return;
    const leaves = repeats && p.isIfStatement() ? (['consequent', 'alternate'] as const).filter((k) => leavesLoop(p.get(k) as unknown as NodePath, loops.outer!)).map((k) => blocks[k]!) : [];
    const again: RouteNote['again'] = repeats ? { once: null, ...(leaves.length ? { leaves } : {}) } : !loops.outer && loops.once.length ? { once: loops.once } : undefined;
    const reasons = evalText ? stableSince(testPath, evalText, whole, kind === 'logical' ? '左边' : '条件') : [];
    const overwritten = structuralTaken === undefined ? overwrittenOf(testPath, blocks, whole) : undefined;
    let deciders: RouteNote['deciders'];
    if (evalText && reasons.length) {
      let top: t.Expression | null = null;
      try { top = parseExpression(evalText); } catch { top = null; }
      while (top && t.isParenthesizedExpression(top)) top = top.expression;
      // (a && b) ?? c 不靠短路定（见 decideRoute）
      if (top && t.isLogicalExpression(top) && (top.operator === '&&' || top.operator === '||') && !(operator === '??' && top.operator === '&&')) {
        const op = top.operator;
        const parts: t.Expression[] = [];
        const flat = (e: t.Expression): void => { if (t.isLogicalExpression(e) && e.operator === op) { flat(e.left); flat(e.right); } else parts.push(e); };
        flat(top);
        const texts = parts.map((x) => compact(x)).filter((x) => stableSince(testPath, x, whole).length === 0);
        const fixed = loops.outer ? texts.filter((x) => fixedIn(testPath, x, loops.outer!)) : [];
        if (texts.length) deciders = { op, texts, ...(fixed.length ? { fixed } : {}) };
      }
    }
    notes.push({
      kind, start: n.start, condition: clip(text(testPath.node)), vars: varsOf(testPath),
      certainty: structuralTaken !== undefined ? 'structural' : reasons.length ? 'speculative' : 'evaluable',
      taken: structuralTaken, evalText, reasons, blocks, operator, deciders, ...(overwritten ? { overwritten } : {}), ...(again ? { again } : {}),
    });
  };

  // 从断点处向外走到函数为止
  for (let p: NodePath | null = at; p && p !== fn; p = p.parentPath) {
    const parent = p.parentPath;
    if (!parent) break;
    if ((parent.isIfStatement() || parent.isConditionalExpression()) && (p.key === 'consequent' || p.key === 'alternate')) add(parent, p.key as 'consequent' | 'alternate');
    else if (parent.isLogicalExpression() && p.key === 'right') add(parent, 'right');
    else if (parent.isSwitchCase() && p.listKey === 'consequent') {
      const sw = parent.parentPath;
      if (sw?.isSwitchStatement()) add(sw, sw.node.cases.indexOf(parent.node));
    }
    if (p.listKey && typeof p.key === 'number' && Array.isArray((parent.node as any)[p.listKey])) {
      for (let i = 0; i < p.key; i++) {
        const sib = parent.get(p.listKey + '.' + i) as unknown as NodePath;
        if (sib.node && sib.isStatement()) for (const b of branchesOf(sib)) add(b);
      }
    }
  }
  notes.sort((a, b) => a.start - b.start);
  return { status: 'ok', fnStart: fn.node.start, fnEnd: fn.node.end, pauseOffset, notes };
}

/** 断点处求值的结果（只要类型与值；对象只要知道是对象） */
export interface EvalValue { type: string; subtype?: string; value?: unknown; unserializable?: string }

function truthy(v: EvalValue): boolean {
  if (v.type === 'undefined' || v.subtype === 'null' || v.type === 'null') return false;
  if (v.type === 'boolean') return v.value === true;
  if (v.type === 'number') return v.unserializable ? !['NaN', '-0'].includes(v.unserializable) : v.value !== 0;
  if (v.type === 'bigint') return v.unserializable !== '0n';
  if (v.type === 'string') return v.value !== '';
  return true;
}

const nullish = (v: EvalValue) => v.type === 'undefined' || v.subtype === 'null' || v.type === 'null';

/** && / || 左边的值算真值还是假值（布尔值不用说；?? 只看是不是 null / undefined） */
function nature(op: string, v: EvalValue): string {
  if (op === '??') return nullish(v) ? '' : '，不是 null / undefined';
  if (v.type === 'boolean') return '';
  return truthy(v) ? '，是真值' : '，是假值';
}

/** 条件读的值被改写过时的说明（不写变量名：两栏同一句话，左栏是原名、右栏是改过的名字） */
function overwrittenText(note: RouteNote): string {
  const [where, subject] = note.kind === 'logical' ? [(note.operator ?? '&&') + ' 右边', '左边'] : note.kind === 'switch' ? ['case 里', 'switch'] : ['分支里', '条件'];
  if (note.overwritten === 'branch') return '这次走向不明（' + where + '会改写' + (note.kind === 'switch' ? ' switch ' : subject) + '读的值，断点时读到的可能是改写后的）';
  if (note.overwritten === 'self') return '这次走向不明（结果写回了' + subject + '读的地方，断点时读到的是写回之后的值）';
  return '这次走向不明（' + subject + (note.kind === 'switch' ? ' ' : '') + '用到的变量在这之后、断点之前又被赋过值，断点时读到的不一定是当时的）';
}

function show(v: EvalValue): string {
  if (v.unserializable) return v.unserializable;
  if (v.type === 'string') return JSON.stringify(v.value);
  if (v.type === 'undefined') return 'undefined';
  if (v.subtype === 'null' || v.type === 'null') return 'null';
  if (v.type === 'object' || v.type === 'function') return v.type;
  return String(v.value);
}

export interface RouteDecision {
  /** 行尾的一句话 */
  text: string;
  /** 这次没走、可以变暗的块（只在结构上确定或证明成立时给出） */
  dim: Range[];
}

/** 断点处某一项（deciders 里的）能否靠短路决定整个条件：&& 链里有一项为假、|| 链里有一项为真 */
export function decides(op: '&&' | '||', v: EvalValue): boolean {
  return op === '&&' ? !truthy(v) : truthy(v);
}

/**
 * 根据断点处条件的值（structural 时不需要）给出走向。value 为 null 表示没法求值（error 给原因）。
 * decider：deciders 里某一项在断点处的值，且它按短路决定了整个条件（见 decides）；这时走向确定。
 * once：note.again.once 里的式子在断点处全为 true
 */
export function decideRoute(note: RouteNote, value: EvalValue | null, error?: string, decider?: { text: string; value: EvalValue }, once = false): RouteDecision {
  const d = decideRound(note, value, error, decider);
  if (!note.again || (once && note.again.once) || (decider && note.deciders?.fixed?.includes(decider.text) && decides(note.deciders.op, decider.value))) return d;
  // 循环里：前几轮可能走过另一边，不变暗（走过就离开循环的除外），只说这一轮
  return { text: d.text.replace('：这次', '：这一轮').replace(/^这次|^(?=走了|没进|进入了|没有匹配|\?: 走了)/, '这一轮'), dim: d.dim.filter((r) => note.again!.leaves?.some((x) => x[0] === r[0] && x[1] === r[1])) };
}
/** 当前这一轮（不在循环里就是这一次调用）的走向 */
function decideRound(note: RouteNote, value: EvalValue | null, error?: string, decider?: { text: string; value: EvalValue }): RouteDecision {
  // (a && b) ?? c：可证明的一项为假时左边的结果是那个假值本身（0 / null …），是不是 null / undefined 定不下来，不能靠短路说 ?? 的走向
  const shortCircuit = !!(decider && note.deciders && decides(note.deciders.op, decider.value) && !(note.kind === 'logical' && note.operator === '??' && note.deciders.op === '&&'));
  if (shortCircuit && note.kind !== 'logical') {
    const whole: EvalValue = { type: 'boolean', value: note.deciders!.op === '||' };
    const proven: RouteNote = { ...note, certainty: 'evaluable', reasons: [], overwritten: undefined };
    const d = decideRound(proven, whole);
    const because = '（条件里的 ' + clip(decider!.text, 40) + ' 在断点处为 ' + show(decider!.value) + '，整个 ' + note.deciders!.op + ' 条件因此为 ' + String(note.deciders!.op === '||') + '；它用到的变量此后没变过）';
    return { text: d.text.replace(/（条件在断点处为 [^）]*）$/, '') + because, dim: d.dim };
  }
  // 条件读的值被改写过：断点处的值说明不了当时走了哪边，不拿它推（靠短路由可证明的一项定下来的除外）
  if (!shortCircuit && note.overwritten && note.certainty !== 'structural') return { text: overwrittenText(note), dim: [] };
  const b = note.blocks;
  const sure = note.certainty !== 'speculative';
  const pre = note.certainty === 'structural' ? '' : note.certainty === 'evaluable' ? '' : '推测';
  const why = note.certainty === 'evaluable' && value ? '（条件在断点处为 ' + show(value) + '，条件里的变量此后没变过）'
    : note.certainty === 'speculative' && value ? '（条件在断点处为 ' + show(value) + '；' + note.reasons.slice(0, 2).join('；') + '）' : '';
  const dimIf = (r?: Range) => (sure && r ? [r] : []);
  if (note.kind === 'if' || note.kind === 'conditional') {
    const words = note.kind === 'if' ? ['走了 if', '走了 else', '没进 if 块'] : ['?: 走了前一项', '?: 走了后一项', ''];
    let cons: boolean;
    if (note.certainty === 'structural') cons = note.taken === 'consequent';
    else if (value) cons = truthy(value);
    else return { text: '这次走向不明（条件没法在断点处求值：' + (error ?? '未知') + '）', dim: [] };
    if (note.certainty === 'structural') return { text: '断点在' + (cons ? (note.kind === 'if' ? ' if 块' : '前一项') : (note.kind === 'if' ? ' else 块' : '后一项')) + '里：这次' + (cons ? words[0] : words[1]), dim: dimIf(cons ? b.alternate : b.consequent) };
    const word = cons ? words[0] : (b.alternate ? words[1] : words[2]);
    return { text: pre + word + why, dim: dimIf(cons ? b.alternate : b.consequent) };
  }
  if (note.kind === 'logical') {
    // 2026-12-04 用户（val5 = arg4.timeout || 6000，「条件在断点处为 6000」被看成右边的 6000）：写明断点处的值是左边的、算真还是假，
    // 「执行」改成「求值」（右边是表达式）
    const op = note.operator ?? '&&';
    if (note.certainty === 'structural') return { text: '断点在 ' + op + ' 右边：这次求值了右边', dim: [] };
    let left: EvalValue;
    let basis: string;
    let certain = sure;
    if (shortCircuit) {
      const whole = note.deciders!.op === '||';
      left = { type: 'boolean', value: whole };
      certain = true;
      basis = '左边里的 ' + clip(decider!.text, 40) + ' 在断点处为 ' + show(decider!.value) + '，整个左边因此为 ' + String(whole) + '；它用到的变量此后没变过';
    } else if (value) {
      left = value;
      basis = '左边在断点处为 ' + show(value) + nature(op, value) +
        (note.certainty === 'evaluable' ? '，左边用到的变量此后没变过' : note.reasons.length ? '；' + note.reasons.slice(0, 2).join('；') : '');
    } else return { text: '这次走向不明（' + op + ' 左边没法在断点处求值：' + (error ?? '未知') + '）', dim: [] };
    const right = op === '&&' ? truthy(left) : op === '||' ? !truthy(left) : nullish(left);
    return { text: (certain ? '' : '推测 ') + op + (right ? ' 右边求值了' : ' 右边没求值（短路）') + '：' + basis, dim: right || !certain || !b.right ? [] : [b.right] };
  }
  // switch
  const cases = b.cases ?? [];
  let idx = -1;
  if (note.certainty === 'structural' && typeof note.taken === 'number') idx = note.taken;
  else if (value) {
    for (let i = 0; i < cases.length && idx < 0; i++) {
      const tx = cases[i].test;
      if (tx === null) continue;
      let lit: t.Expression | null = null;
      try { lit = parseExpression(tx); } catch { lit = null; }
      const lv = lit && (t.isStringLiteral(lit) || t.isNumericLiteral(lit) || t.isBooleanLiteral(lit)) ? lit.value : undefined;
      if (lv === undefined) return { text: '这次走向不明（case 的值不是字面量）', dim: [] };
      if (lv === value.value && typeof lv === value.type) idx = i;
    }
    if (idx < 0) idx = cases.findIndex((c) => c.test === null);
  } else return { text: '这次走向不明（switch 的值没法在断点处求值：' + (error ?? '未知') + '）', dim: [] };
  if (idx < 0) return { text: pre + '没有匹配的 case' + why, dim: dimIf(undefined) };
  // 按值进入：从匹配的 case 起执行（之后可能贯穿），它之前的 case 都没走。
  // 断点在某个 case 里（结构确定）：可能是从前面贯穿进来的——前面连续会贯穿的那几个 case 可能执行过，不变暗；
  // 再往前、隔着一个不会贯穿的 case 的，进去也走不到这里，这次没走（DeepSeek Y 复核 4518257）
  let first = idx;
  if (note.certainty === 'structural') while (first > 0 && cases[first - 1].fallsThrough) first--;
  const dim = sure ? cases.slice(0, first).map((c) => c.range) : [];
  return { text: (note.certainty === 'structural' ? '断点在 case ' + cases[idx].label + ' 里' : pre + '进入了 case ' + cases[idx].label + why), dim };
}

export { compact as compactCondition };
