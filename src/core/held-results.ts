/**
 * 断点处变量里存着的解码结果（2026-12-06 同花顺 chameleon）。
 *
 * 解码函数用了宽松模式的 arguments（或 Array.prototype.reverse）时，在暂停帧里调用它会被 V8 当作有副作用拒绝；
 * 可页面多半已经把解码结果存进了变量：暂停所在函数里的 var o = Hn(e[133], t[141])，外层函数里的 Pn = Kn(n[22], e[24], n[23])。
 * 断点时作用域里的变量本来就只读地读出来了（不执行页面代码）。变量唯一的一次赋值就是某个解码调用时，读到的值就是页面在那个调用点算出的值。
 *
 * 条件：
 *   - 变量按名字解析到暂停位置能看到的那个声明（与 semantic-names.ts 的 resolvePauseBindings 相同：内层遮蔽外层；
 *     local / block 作用域里的在暂停所在的函数里，closure 作用域里的在外层函数里）；
 *   - var / let / const 声明的普通标识符，定义唯一：声明的初值就是这个调用、此后从未赋值；或者没有初值、只有一处 = 赋值、右边就是这个调用；
 *   - 声明所在的作用域里（含嵌套函数）没有 with、直接 eval（字符串里的代码可能改写它）；
 *   - 读到的是字符串（没有被截断）或有限数字。还没执行到时是 undefined，不算；
 *   - 闭包作用域里的值：名字解析到的声明要被某个内层函数用到。V8 只在闭包作用域里列出放进上下文的变量（被内层函数用到的），
 *     没被用到的同名内层变量不列，这时列出的是更外层的那个（2026-12-06 7c 审查）；
 *   - 变量的定义就是那个调用本身（起点、终点都对上）：dec(1).toUpperCase() 的起点与 dec(1) 相同，值却是整个表达式的。
 * 实参是按位置算出的常量（manual-capture-convert.ts 的求值计划），所以这个调用点每次算出的都是这个值。
 */
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import type { CdpPosition } from './capture-plan.js';
import type { PauseValue } from './semantic-names.js';

export interface HeldResult {
  /** 解码调用表达式在原文里的起点 */
  callStart: number;
  /** 存着结果的变量 */
  name: string;
  /** 变量声明的标识符在原文里的起点 */
  declStart: number;
  value: string | number;
}

const fnScope = (s: Scope): Scope => s.getFunctionParent() ?? s.getProgramParent();

/** 原文 AST 中包含 pos（CDP 行列，从 0 开始）的最内层节点的路径（与 semantic-names.ts 的同名函数相同） */
function innermostAt(ast: File, pos: CdpPosition): NodePath | null {
  const line = pos.lineNumber + 1;
  const col = pos.columnNumber;
  const inside = (n: t.Node): boolean => {
    const l = n.loc;
    if (!l) return false;
    const afterStart = line > l.start.line || (line === l.start.line && col >= l.start.column);
    const beforeEnd = line < l.end.line || (line === l.end.line && col < l.end.column);
    return afterStart && beforeEnd;
  };
  let best: NodePath | null = null;
  traverse(ast, {
    enter(p: NodePath) {
      if (!inside(p.node)) { p.skip(); return; }
      best = p;
    },
  } as any);
  return best;
}

/** 绑定唯一的定义就是一个调用时，那个调用 */
export function definingCall(b: Binding): t.CallExpression | null {
  if (b.kind !== 'var' && b.kind !== 'let' && b.kind !== 'const') return null;
  if (!b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id)) return null;
  const init = b.path.node.init;
  if (init) return b.constantViolations.length === 0 && t.isCallExpression(init) ? init : null;
  if (b.constantViolations.length !== 1) return null;
  const v = b.constantViolations[0];
  if (!v.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(v.node.left, { name: b.identifier.name })) return null;
  return t.isCallExpression(v.node.right) ? v.node.right : null;
}

/** 有内层函数（含箭头函数）读写这个变量：V8 把它放进上下文，断点时出现在闭包作用域里 */
function captured(b: Binding): boolean {
  const own = b.scope.getFunctionParent();
  return [...b.referencePaths, ...b.constantViolations].some((r) => r.scope.getFunctionParent() !== own);
}

const dynamicScan = new WeakMap<t.Node, boolean>();
/** 作用域里（含嵌套函数）有 with 或直接 eval */
function dynamicWritesPossible(block: t.Node): boolean {
  let r = dynamicScan.get(block);
  if (r === undefined) {
    let found = false;
    t.traverseFast(block, (n) => {
      if (found) return;
      if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' }))) found = true;
    });
    r = found;
    dynamicScan.set(block, r);
  }
  return r;
}

/**
 * values：断点处读到的作用域变量（按 CDP 作用域链的顺序，内层在前）。calls：要找的解码调用（起点 → 终点）。
 * 返回其中结果存在变量里、此刻读得到的调用
 */
export function heldDecoderResults(ast: File, pos: CdpPosition, values: PauseValue[], calls: Map<number, number>): HeldResult[] {
  if (calls.size === 0 || values.length === 0) return [];
  const at = innermostAt(ast, pos);
  if (!at) return [];
  const here = fnScope(at.scope);
  const seen = new Set<string>();
  const out: HeldResult[] = [];
  for (const v of values) {
    if (seen.has(v.name)) continue;
    seen.add(v.name);
    if (v.scope === 'global' || v.scope === 'script' || v.scope === 'with') continue;
    let value: string | number;
    if (v.kind === 'string' && !v.truncated) value = v.value;
    else if (v.kind === 'number' && Number.isFinite(Number(v.value))) value = Number(v.value);
    else continue;
    const b = at.scope.getBinding(v.name);
    if (!b || typeof b.identifier.start !== 'number') continue;
    const own = fnScope(b.scope);
    if (v.scope === 'closure' ? own === here || !captured(b) : own !== here) continue;
    const call = definingCall(b);
    if (!call || typeof call.start !== 'number' || calls.get(call.start) !== call.end) continue;
    if (dynamicWritesPossible(b.scope.block)) continue;
    out.push({ callStart: call.start, name: v.name, declStart: b.identifier.start, value });
  }
  return out;
}
