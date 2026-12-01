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

export interface SelectionRequest {
  /** 选中的文字（左栏显示的写法） */
  text: string;
  /** 选区起点在原文里的估计偏移（左栏显示原文时就是准确值） */
  approxStart: number;
  /** 在原文的这个范围里找对应的节点 */
  windowStart: number;
  windowEnd: number;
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
  const node = p.node;
  const start = node.start as number;
  const end = node.end as number;

  // 表达式用到的变量：选区里自己声明的（选中了一个函数表达式）不算
  const ids: NodePath<t.Identifier>[] = [];
  let usesThis = false;
  const visit = (q: NodePath) => {
    if (q.isIdentifier() && (q as any).isReferencedIdentifier()) ids.push(q as NodePath<t.Identifier>);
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
    if (bad) { lastWhy = '变量 ' + bad.node.name + ' 在暂停的帧里看不到（它属于此刻没在执行的函数，或被同名变量遮蔽）'; continue; }
    const frameFn = S.isFunction() ? S : S.getFunctionParent();
    if (usesThis && (exprFn ? exprFn.node : null) !== (frameFn ? frameFn.node : null)) { lastWhy = '用到了 this / arguments，只能在它所在的函数正暂停时求值'; continue; }
    return { ok: true, start, end, frameIndex: f.index, ...substitute(source, start, end, decoded) };
  }
  if (allGlobal && frames.length > 0) return { ok: true, start, end, frameIndex: frames[0].index, ...substitute(source, start, end, decoded) };
  if (!frames.some((f) => f.offset !== null)) return { ok: false, reason: '暂停的调用栈里没有这个脚本的帧（断点停在别的脚本里）' };
  return { ok: false, reason: lastWhy || '暂停的帧里看不到这段代码用到的变量' };
}

/** 原文 [start, end) 里已解码的调用换成值（只取最外层、不重叠的） */
function substitute(source: string, start: number, end: number, decoded: DecodedSpan[]): { expression: string; substituted: number } {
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
