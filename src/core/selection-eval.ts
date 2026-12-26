/**
 * 左栏选中一段代码，鼠标停在上面显示它此刻的值（2026-12-01 用户：「左边源代码选中后鼠标悬停在上面就能显示值，
 * 比如 _0x27a7e9[_0x28b023(624, "rJMh")](_0x33c494, 0) 显示为 true」）。
 *
 * 这里只决定「求什么、在哪一帧求」；求值本身在暂停帧里只读进行（Debugger.evaluateOnCallFrame + throwOnSideEffect，见 manual-capture.ts），
 * 不重新执行页面代码之外的任何东西。适用于任何网站：
 *   1. 选中的文字要能单独解析成一个表达式。左栏常是格式化后的原文（空格、换行与原文不同），按「生成的紧凑写法相同、节点类型相同」
 *      在原文 AST 里找对应的节点：只在选中各行对应的原文范围里找，多个时取离估计位置最近的；
 *   2. 选哪一帧：从栈顶往下，第一个「表达式里的每个变量从这一帧所在的函数看过去都是同一个绑定」的帧（没有被遮蔽，
 *      也不是别的、此刻没在执行的函数的局部变量）；用到 this / arguments 时，还要求表达式就写在这一帧的函数里；
 *      只用到全局变量时取栈顶；
 *   3. 表达式里已解码的调用（右栏用的、已验证的替换）先换成解码出的值：解码函数常写私有缓存，V8 的只读求值会拒绝它；
 *      其余照原样求（代理对象的包装函数只做比较、运算，只读求值允许）；
 *   4. 赋值、自增、delete 不求（会改页面状态）；其余有副作用的由 V8 拒绝。
 * 结果是「断点此刻」的值：选中的代码在断点之后才执行的，变量可能还没赋值。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { parseExpression } from '@babel/parser';
import { traverse, generate } from './transforms/_common.js';
import type { PickedSpots } from './pos-map.js';

export interface SelectionRequest {
  /** 选中的文字（左栏显示的写法） */
  text: string;
  /** 选区起点在原文里的估计偏移（左栏显示原文时就是准确值） */
  approxStart: number;
  /** 在原文的这个范围里找对应的节点 */
  windowStart: number;
  windowEnd: number;
  /** 在还原后的代码（右栏）里选的，这里是它对应的原文 */
  restored?: boolean;
  /** 右栏里选的：选中的那些名字、值各在原文的哪里 */
  spots?: PickedSpots;
}

/** 暂停调用栈里的一帧：offset 为帧位置在这个脚本原文里的偏移，帧不在这个脚本里时为 null */
export interface FrameAt {
  index: number;
  offset: number | null;
}

/** 已验证的替换：原文 [start, end) 换成 text（源码写法的值） */
export interface DecodedSpan {
  start: number;
  end: number;
  text: string;
}

export type SelectionPlan =
  | { ok: true; start: number; end: number; frameIndex: number; expression: string; substituted: number }
  | { ok: false; reason: string };

const MAX_TEXT = 4000;
const MAX_NODES = 50000;

const compact = (n: t.Node): string => generate(n as any, { compact: true, comments: false }).code;

/** 选中的文字整理成一个表达式；去掉首尾空白和结尾的分号、逗号 */
function parseSelection(text: string): t.Expression | null {
  const s = text.trim().replace(/[;,]+$/, '').trim();
  if (!s || s.length > MAX_TEXT) return null;
  try {
    return parseExpression(s, { sourceType: 'script', allowReturnOutsideFunction: true }) as t.Expression;
  } catch {
    return null;
  }
}

/** 原文 AST 里与选中的表达式对应的节点 */
function findNode(ast: File, req: SelectionRequest, type: string, want: string): NodePath | null {
  let best: NodePath | null = null;
  let bestD = Infinity;
  let budget = MAX_NODES;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      if (n.end <= req.windowStart || n.start >= req.windowEnd) { p.skip(); return; }
      if (--budget < 0) { p.stop(); return; }
      if (n.type !== type || n.start < req.windowStart || n.end > req.windowEnd) return;
      if (compact(n) !== want) return;
      const d = Math.abs(n.start - req.approxStart);
      if (d < bestD) { bestD = d; best = p; }
    },
  } as any);
  return best;
}

/** 包含 offset 的最内层作用域（块、循环、catch、函数；没有就是整个脚本）：断点处看得到的变量从这里往外找 */
function scopeAt(ast: File, offset: number): NodePath | null {
  let found: NodePath | null = null;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || offset < n.start || offset >= n.end) { p.skip(); return; }
      if (p.isScopable() || p.isProgram()) found = p;
    },
  } as any);
  return found;
}

export function planSelectionEval(ast: File, source: string, req: SelectionRequest, frames: FrameAt[], decoded: DecodedSpan[]): SelectionPlan {
  const expr = parseSelection(req.text);
  if (!expr) return { ok: false, reason: req.text.trim().length > MAX_TEXT ? '选中的太长了' : '选中的不是一个完整的表达式（例如少了括号，或选到了半个名字）' };
  if (t.isAssignmentExpression(expr) || t.isUpdateExpression(expr) || (t.isUnaryExpression(expr) && expr.operator === 'delete')) {
    return { ok: false, reason: '选中的是赋值、自增或 delete，求值会改变页面状态，不求' };
  }
  const p = findNode(ast, req, expr.type, compact(expr));
  if (!p) return { ok: false, reason: '在原文里没找到选中的这段（请选中一个完整的表达式）' };
  const start = p.node.start as number;
  const end = p.node.end as number;
  const pick = pickFrame(ast, p, frames);
  if (!pick.ok) return pick;
  return { ok: true, start, end, frameIndex: pick.frameIndex, ...substitute(source, start, end, decoded) };
}

/**
 * 2026-12-09 用户（知网登录：断点停在 var signature = md5(signatureold) 这一行，选中 md5 悬停，函数代码下面要一个「复现代码」）：
 * 复现要这次调用的输入和页面算出的结果。选中的是一个调用里的被调函数（md5(x) 里的 md5），或者选中了整个调用：
 * 和悬停求值一样挑帧（整个调用里的变量都要看得到），每个参数、整个调用都在那一帧里只读求（已解码的调用先换成值）
 */
export type CallPlan =
  | {
    ok: true; frameIndex: number; start: number; end: number; callee: string; args: { text: string; expression: string }[]; call: string;
    /** 被调的是对象的方法（sm2.doEncrypt）时，那个对象的写法（已解码的换成值）：读它有哪些方法，认库自己的函数；不是方法时 null */
    calleeObject: string | null;
    /** 被调函数的写法（已解码的换成值） */
    calleeExpression: string;
  }
  | { ok: false; reason: string };

export function planCallEval(ast: File, source: string, req: SelectionRequest, frames: FrameAt[], decoded: DecodedSpan[]): CallPlan {
  const expr = parseSelection(req.text);
  if (!expr) return { ok: false, reason: '选中的不是一个完整的表达式' };
  const p = findNode(ast, req, expr.type, compact(expr));
  if (!p) return { ok: false, reason: '在原文里没找到选中的这段' };
  const parent = p.parentPath;
  const call: NodePath | null = p.isCallExpression() || p.isOptionalCallExpression() ? p
    : parent && (parent.isCallExpression() || parent.isOptionalCallExpression()) && (parent.node as t.CallExpression).callee === p.node ? parent : null;
  if (!call) return { ok: false, reason: '选中的函数不是在这里被调用（例如 md5(x) 里的 md5），读不到这次调用的输入' };
  const n = call.node as t.CallExpression;
  if (n.arguments.some((a) => !t.isExpression(a))) return { ok: false, reason: '调用里有展开的参数（...x），读不了这次调用的输入' };
  const pick = pickFrame(ast, call, frames);
  if (!pick.ok) return pick;
  const sub = (x: t.Node): string => substitute(source, x.start as number, x.end as number, decoded).expression;
  return {
    ok: true,
    frameIndex: pick.frameIndex,
    start: n.start as number,
    end: n.end as number,
    callee: source.slice(n.callee.start as number, n.callee.end as number),
    args: n.arguments.map((a) => ({ text: source.slice(a.start as number, a.end as number), expression: sub(a) })),
    call: sub(n),
    calleeObject: t.isMemberExpression(n.callee) || t.isOptionalMemberExpression(n.callee) ? sub(n.callee.object) : null,
    calleeExpression: sub(n.callee),
  };
}

/** 被调函数的写法 a.b、a["b"] → 它所在的对象、属性名；别的写法两样都是 null */
export function ownerOf(callee: string): { callee: string; self: string | null; key: string | null } {
  const n = parseSelection(callee), none = { callee, self: null, key: null };
  if (!n || !(t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) || t.isSuper(n.object)) return none;
  const key = !n.computed && t.isIdentifier(n.property) ? n.property.name : t.isStringLiteral(n.property) ? n.property.value : null;
  return key === null ? none : { callee, self: generate(n.object as any).code, key };
}

/** 原文里的一段：expression 是已解码的换成值以后的写法；object：它是 a.b 这样的时，前面那个对象的写法 */
export interface SourcePiece { start: number; end: number; expression: string; object: string | null }
export interface CallAt extends SourcePiece {
  callee: SourcePiece;
  args: SourcePiece[];
  /** 选中的是哪一段：整个调用、被调的函数、第几个参数 */
  picked: 'call' | 'callee' | number;
}
/**
 * 选中的那一次调用；选中的和调用没有关系时 null。选中的是参数也给出来：混淆后的 O.f(btoa, t) 在右栏里是 btoa(t)，
 * 是不是真的转发给它，要看页面里的 O.f（forwardOf）
 */
export function callAt(ast: File, source: string, req: SelectionRequest, decoded: DecodedSpan[]): CallAt | null {
  const expr = parseSelection(req.text), p = expr && findNode(ast, req, expr.type, compact(expr));
  if (!p) return null;
  const isCall = (q: NodePath | null): q is NodePath<t.CallExpression> => !!q && (q.isCallExpression() || q.isOptionalCallExpression());
  const sub = (n: t.Node): string => substitute(source, n.start as number, n.end as number, decoded).expression;
  const piece = (n: t.Node): SourcePiece => ({ start: n.start as number, end: n.end as number, expression: sub(n), object: t.isMemberExpression(n) || t.isOptionalMemberExpression(n) ? sub(n.object) : null });
  const of = (n: t.CallExpression, picked: CallAt['picked']): CallAt => ({ ...piece(n), callee: piece(n.callee), args: n.arguments.map(piece), picked });
  if (isCall(p.parentPath)) {
    const n = p.parentPath.node, i = n.arguments.indexOf(p.node as t.Expression);
    if (n.callee === p.node) return of(n, 'callee');
    if (i >= 0 && !isCall(p)) return of(n, i);
  }
  return isCall(p) ? of(p.node, 'call') : null;
}
/**
 * 右栏里选中的，原文经混淆器的代理函数转了一道，截出来的不是一个完整的表达式，换成原文里的那一整段：
 *   btoa(t)，原文 O.f(btoa, t)，截到的是 btoa, t)；a + b，原文 O.g(a, b)，截到的是 a, b
 * 找包着选中的第一处、最后一处的最小的表达式，里面不能有没选中的。左栏里真的选成这样的不管
 */
export function wholePiece(ast: File, source: string, req: SelectionRequest): SelectionRequest {
  if (!req.restored) return req;
  const got = parseSelection(req.text);
  if (got && !t.isSequenceExpression(got)) return req;
  if (req.spots) {
    const { first, last, only } = req.spots;
    let least: t.Node | null = null;
    traverse(ast as any, {
      enter(p: NodePath) {
        const n = p.node;
        if (n.start == null || n.end == null || n.end <= last || n.start > first) { p.skip(); return; }
        if (t.isExpression(n)) least = n;
      },
    } as any);
    const n = least as t.Node | null;
    return n && only(n.start as number, n.end as number) ? { ...pieceRequest(source, { start: n.start as number, end: n.end as number }), restored: true } : req;
  }
  if (got || !/\)\s*$/.test(req.text)) return req;
  const s = req.windowStart + req.text.length - req.text.trimStart().length, e = req.windowStart + req.text.trimEnd().length;
  let hit: t.Node | null = null;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || n.end < e || n.start > s) { p.skip(); return; }
      if (n.end === e && t.isCallExpression(n) && n.arguments.some((a) => a.start === s)) hit = n;
    },
  } as any);
  const n = hit as t.Node | null;
  return n ? { ...pieceRequest(source, { start: n.start as number, end: n.end as number }), restored: true } : req;
}
/** 正好选中原文 [start, end) 这一段 */
export const pieceRequest = (source: string, p: { start: number; end: number }): SelectionRequest => ({ text: source.slice(p.start, p.end), approxStart: p.start, windowStart: p.start, windowEnd: p.end });

/**
 * 混淆器的代理函数 function (f, a) { return f(a); }：只把参数原样传下去。callee：第几个形参当函数调；调的是外面的函数（代理套着代理）时，
 * 是它在 source 里的位置。args：传给它的依次是第几个形参。多做了一点别的（写死的参数、拼接、this）都不算，null
 */
export function forwardOf(source: string): { callee: number | { start: number; end: number }; args: number[] } | null {
  if (source.length > 2000) return null;
  let fn: t.Node | null = null, shift = 0;
  for (const [a, b] of [['(', ')'], ['({', '})']]) {
    try { const e = parseExpression(a + source + b); fn = t.isObjectExpression(e) && a === '({' ? e.properties[0] ?? null : e; shift = a.length; break; } catch { /* 换一种写法 */ }
  }
  if (!fn || !(t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn) || t.isObjectMethod(fn, { kind: 'method' })) || fn.async || fn.generator) return null;
  const params = fn.params.map((x) => (t.isIdentifier(x) ? x.name : '')), body = t.isBlockStatement(fn.body) ? fn.body.body : null;
  if (params.includes('') || new Set(params).size !== params.length || (body && body.length !== 1)) return null;
  const c = body ? (t.isReturnStatement(body[0]) ? body[0].argument : null) : fn.body;
  if (!t.isCallExpression(c)) return null;
  const at = (n: t.Node): number => (t.isIdentifier(n) ? params.indexOf(n.name) : -1), args = c.arguments.map(at);
  if (args.includes(-1)) return null;
  if (at(c.callee) >= 0) return { callee: at(c.callee), args };
  let own = false;
  t.traverseFast(c.callee, (n) => { if (at(n) >= 0 || t.isThisExpression(n) || t.isIdentifier(n, { name: 'arguments' })) own = true; });
  return own ? null : { callee: { start: (c.callee.start as number) - shift, end: (c.callee.end as number) - shift }, args };
}

/** 读实参的时候，断点停在这次调用的什么地方 */
export interface CallMoment {
  /** here：停在这次调用所在的那一句上；near：同一个函数里别的语句；elsewhere：别的函数、别的脚本里 */
  at: 'here' | 'near' | 'elsewhere';
  /** 已经过了这次调用 */
  past: boolean;
  /** 从断点到这次调用（过了的：从这次调用到断点）之间，代码里还会改的、参数用到的变量 */
  writes: string[];
  /** 断点停在第几行；不在这个脚本里 0 */
  line: number;
}

/**
 * 2026-12-24：实参是断点此刻读的，断点没停在这次调用上时不一定是调用时的值。offset：求值的那一帧停在原文哪里（不在这个脚本里 null）。
 * 参数、方法所在的对象都没有用到变量的（btoa("abc")），什么时候读都一样，算 here
 */
export function callMoment(ast: File, source: string, start: number, end: number, offset: number | null): CallMoment | null {
  let call: NodePath<t.CallExpression> | null = null;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || n.end < end || n.start > start) { p.skip(); return; }
      if (n.start === start && n.end === end && (p.isCallExpression() || p.isOptionalCallExpression())) { call = p as NodePath<t.CallExpression>; p.stop(); }
    },
  } as any);
  if (!call) return null;
  const c = call as NodePath<t.CallExpression>, used = new Map<string, unknown>(), f = c.node.callee;
  let fromFrame = false;
  const see = (q: NodePath): void => {
    if (q.isThisExpression() || q.isIdentifier({ name: 'arguments' })) fromFrame = true;
    else if (q.isIdentifier() && (q as any).isReferencedIdentifier()) used.set(q.node.name, q.scope.getBinding(q.node.name));
  };
  for (const r of c.get('arguments') as unknown as NodePath[]) { see(r); r.traverse({ enter: see } as any); }
  // 方法所在的对象：window、document、Math 这些全局的一直是它，不算
  const owner = t.isMemberExpression(f) || t.isOptionalMemberExpression(f) ? c.get('callee.object') as unknown as NodePath : null;
  const local = (q: NodePath): void => { if (!q.isIdentifier() || q.scope.getBinding(q.node.name)) see(q); };
  if (owner) { local(owner); owner.traverse({ enter: local } as any); }
  const line = offset === null ? 0 : source.slice(0, offset).split('\n').length;
  if (!used.size && !fromFrame) return { at: 'here', past: false, writes: [], line };
  const S = offset === null ? null : scopeAt(ast, offset), fnOf = (p: NodePath): t.Node | null => (p.isFunction() ? p : p.getFunctionParent())?.node ?? null;
  const past = offset !== null && offset >= end;
  if (offset === null || !S || fnOf(S) !== (c.getFunctionParent()?.node ?? null)) return { at: 'elsewhere', past: false, writes: [], line };
  // 断点停在的那一句：包含它的最里层的语句
  let stmt: t.Node | null = null;
  const writes = new Set<string>(), lo = past ? end : offset, hi = past ? offset : start;
  const wrote = (p: NodePath, target: t.Node): void => {
    const names = t.isMemberExpression(target) ? [] : Object.keys(t.getBindingIdentifiers(target as any));
    let o: t.Node = target;
    while (t.isMemberExpression(o)) o = o.object;
    if (o !== target && t.isIdentifier(o)) names.push(o.name);
    for (const x of names) if (used.has(x) && used.get(x) === p.scope.getBinding(x)) writes.add(x);
  };
  (S.isProgram() ? S : S.findParent((p) => p.isProgram()) as NodePath).traverse({
    enter(p: NodePath) {
      const n = p.node, s = n.start as number, e = n.end as number;
      if (n.start == null || n.end == null) return;
      const holds = s <= offset && offset < e;
      // 赋值和这次调用在同一处结束（x = btoa(x)），不能跳过
      if (!holds && (e < lo || s >= hi)) { p.skip(); return; }
      if (p.isFunction() && !holds) { p.skip(); return; }
      if (holds && p.isStatement() && !p.isBlockStatement()) stmt = n;
      const target = p.isAssignmentExpression() ? n as t.AssignmentExpression : p.isUpdateExpression() ? n as t.UpdateExpression : p.isVariableDeclarator() && (n as t.VariableDeclarator).init ? n as t.VariableDeclarator : null;
      if (!target) return;
      // 包着这次调用的赋值（x = btoa(x)）：调用完才写进去；断点停在赋值中间的（t = now() 里的 now 里面）：还没写进去
      const around = s <= start && e >= end;
      if (past ? (around || s >= end) && e <= offset : !around && e > offset && s < start) wrote(p, t.isAssignmentExpression(target) ? target.left : t.isUpdateExpression(target) ? target.argument : target.id);
    },
  } as any);
  return { at: stmt === c.getStatementParent()?.node ? 'here' : 'near', past, writes: [...writes], line };
}

/**
 * 2026-12-16：原文 [start, end) 这次调用执行着的时候，V8 给的调用者的位置落在哪一段（[from, to)）：函数名、方法名，或者它后面的左括号
 * （写成 a['b'](x)、(0, a.b)(x) 的；Chrome 159 里核对了 31 处）。到第一个参数为止，参数里的、前面连着的别的调用都不在这一段里
 */
export function callSite(ast: File, start: number, end: number): { from: number; to: number } | null {
  let site: { from: number; to: number } | null = null;
  traverse(ast as any, {
    'CallExpression|OptionalCallExpression'(p: NodePath<t.CallExpression>) {
      const n = p.node, f = n.callee;
      if (n.start !== start || n.end !== end) return;
      const name = t.isIdentifier(f) ? f : (t.isMemberExpression(f) || t.isOptionalMemberExpression(f)) && !f.computed ? f.property : null;
      site = { from: (name ? name.start : f.end) as number, to: (n.arguments[0]?.start ?? n.end) as number };
      p.stop();
    },
  } as any);
  return site;
}

/** 原文 [start, end) 这次调用的节点 */
export function callNodeAt(ast: File, start: number, end: number): t.CallExpression | null {
  let hit: t.Node | null = null;
  traverse(ast as any, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null || n.end < end || n.start > start) { p.skip(); return; }
      if (n.start === start && n.end === end && (t.isCallExpression(n) || t.isOptionalCallExpression(n))) { hit = n; p.stop(); }
    },
  } as any);
  return hit;
}

/** 在哪一帧求 p 这一段：见文件开头第 2 条 */
function pickFrame(ast: File, p: NodePath, frames: FrameAt[]): { ok: true; frameIndex: number } | { ok: false; reason: string } {
  const start = p.node.start as number;
  const end = p.node.end as number;

  // 表达式用到的变量：选区里自己声明的（选中了一个函数表达式）不算
  const ids: NodePath<t.Identifier>[] = [];
  let usesThis = false;
  const visit = (q: NodePath) => {
    // 2026-12-02 用户：选中 function aY(BS, BH) 里的形参 BS 悬停，显示的却是断点处另一个同名的 BS。
    // 选中的就是声明处的名字（形参、var 的名字、函数名）时，按它自己的绑定检查，与选中函数体里的 BS 同一判定
    if (q.isIdentifier() && ((q as any).isReferencedIdentifier() || (q === p && (q as any).isBindingIdentifier()))) ids.push(q as NodePath<t.Identifier>);
    if (q.isThisExpression() || q.isIdentifier({ name: 'arguments' })) usesThis = true;
  };
  visit(p);
  p.traverse({
    enter(q: NodePath) { visit(q); },
    Function(q: NodePath) {
      // 选区里的普通函数有自己的 this / arguments；箭头函数沿用外面的
      if (!q.isArrowFunctionExpression()) {
        q.traverse({ enter(r: NodePath) { if (r.isIdentifier() && (r as any).isReferencedIdentifier() && r.node.name !== 'arguments') ids.push(r as NodePath<t.Identifier>); } } as any);
        q.skip();
      }
    },
  } as any);
  const outer = ids.filter((q) => {
    const b = q.scope.getBinding(q.node.name);
    return !(b && (b.scope.block.start as number) >= start && (b.scope.block.end as number) <= end);
  });
  const allGlobal = !usesThis && outer.every((q) => !q.scope.getBinding(q.node.name));
  const exprFn = p.getFunctionParent();

  let lastWhy = '';
  for (const f of frames) {
    if (f.offset === null) continue;
    const S = scopeAt(ast, f.offset);
    if (!S) continue;
    const bad = outer.find((q) => S.scope.getBinding(q.node.name) !== q.scope.getBinding(q.node.name));
    if (bad) { lastWhy = invisibleWhy(bad, S, f.offset); continue; }
    const frameFn = S.isFunction() ? S : S.getFunctionParent();
    if (usesThis && (exprFn ? exprFn.node : null) !== (frameFn ? frameFn.node : null)) { lastWhy = '用到了 this / arguments，只能在它所在的函数正暂停时求值'; continue; }
    return { ok: true, frameIndex: f.index };
  }
  if (allGlobal && frames.length > 0) return { ok: true, frameIndex: frames[0].index };
  if (!frames.some((f) => f.offset !== null)) return { ok: false, reason: '暂停的调用栈里没有这个脚本的帧（断点停在别的脚本里）' };
  return { ok: false, reason: lastWhy || '暂停的帧里看不到这段代码用到的变量' };
}

/** 函数的名字：函数声明或表达式自己的名字、赋给的变量名或属性名 */
function fnName(fp: NodePath | null): string {
  if (!fp) return '顶层代码';
  const n: any = fp.node;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const par: any = fp.parentPath?.node;
  if (t.isVariableDeclarator(par) && t.isIdentifier(par.id)) return par.id.name;
  if ((t.isObjectProperty(par) || t.isObjectMethod(n)) && t.isIdentifier((par ?? n).key)) return ((par ?? n).key as t.Identifier).name;
  if (t.isAssignmentExpression(par) && t.isIdentifier(par.left)) return par.left.name;
  return '匿名函数';
}

/**
 * 变量在暂停的帧里看不到的原因（2026-12-02 用户：「明明都是 BS 为什么那个就没有值，而且我在源代码面板看过都有值的」）：
 * 它属于此刻没在执行的函数时，说明是谁的什么、断点停在哪；断点处另有同名变量时说明 DevTools 悬停显示的是那一个
 */
function invisibleWhy(q: NodePath<t.Identifier>, S: NodePath, offset: number): string {
  const name = q.node.name;
  const b = q.scope.getBinding(name);
  const head = '变量 ' + name + ' 在暂停的帧里看不到';
  if (!b) return head;
  const owner = b.scope.path;
  const ownerFn = owner.isFunction() ? owner : owner.getFunctionParent();
  const ownerName = fnName(ownerFn);
  const kind = b.kind === 'param' ? '参数' : b.kind === 'hoisted' ? '函数' : '局部变量';
  const pausedFn = fnName(S.isFunction() ? S : S.getFunctionParent());
  const other = S.scope.getBinding(name) ? '；断点处能看到的 ' + name + ' 是另一个同名变量（Sources 面板悬停显示的是它）' : '';
  const ob = owner.node as any;
  const running = ob.start != null && ob.end != null && offset >= ob.start && offset < ob.end;
  if (running) return head + '：它是 ' + ownerName + ' 的' + kind + '，被断点处的同名变量遮蔽' + other;
  return head + '：它是 ' + ownerName + ' 的' + kind + '，' + ownerName + ' 此刻没在执行（断点停在 ' + pausedFn + ' 里），没有值' + other + '。要看它的值，在 ' + ownerName + ' 里下断点';
}

/** 原文 [start, end) 里已解码的调用换成值（只取最外层、不重叠的） */
export function substitute(source: string, start: number, end: number, decoded: DecodedSpan[]): { expression: string; substituted: number } {
  const inside = decoded.filter((d) => d.start >= start && d.end <= end).sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let at = start;
  let n = 0;
  for (const d of inside) {
    if (d.start < at) continue;
    out += source.slice(at, d.start) + '(' + d.text + ')';
    at = d.end;
    n++;
  }
  out += source.slice(at, end);
  return { expression: '(' + out + ')', substituted: n };
}
