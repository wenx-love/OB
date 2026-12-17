/**
 * 去掉没有副作用的 (0, x) 包装（2026-12-17 用户）。
 *
 *   var a = (0, i["open"]), b = [(0, t)];   →   var a = i["open"], b = [t];
 *   (0, i.open)(x)                          →   不动
 *
 * 前面的 0 不产生任何作用，(0, x) 当普通值用时就是 x。但它同时把「引用」变成「值」，下面这些位置有没有它结果不同，一律保留：
 *   - 被调用者（含可选调用）、标签模板的标签：i.open(x) 的 this 是 i，(0, i.open)(x) 的是 undefined；
 *   - delete、typeof 的操作数：delete (0, o.k) 什么也不删；typeof (0, 没声明的名字) 会抛错；
 *   - x 是 eval，或者外面有 with 语句（名字可能取自 with 的对象）；
 *   - 单独成句的字符串：(0, "use strict"); 写成 "use strict"; 会变成严格模式的指令。
 *
 * 被调用的位置还有一种能去掉的（2026-12-17 用户，七麦）：(0, i.cv)(x) → i.cv(x)。两种写法只差函数里的 this，
 * 所以要找得到 i.cv 是哪个函数（../callee-definition.ts），而且它整个函数里没有 this、直接 eval、with。找不到定义的照旧保留。
 * 可选调用、标签模板、eval、with 里面的不在此列。
 *
 * 换上的 x 还是原来的节点，保留自己的位置：两栏对照、跳到原文照旧。括号由生成代码时按需要补（(0, a?.b).c → (a?.b).c）。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { traverse, generate } from './_common.js';
import type { SourceRange } from './control-flow-recovery.js';
import { Definitions, ignoresThis } from '../callee-definition.js';
import { strip, subs } from '../run-order.js';

export interface ValueSequenceRecord {
  /** 被换掉的 (0, x) 在输入源码中的区间（不含外面的括号） */
  range: SourceRange;
  original: string;
  replaced: string;
  /** 换上去的 x（仍在语法树里）：后面几步还会把断点读到的值代进去，报告最后按它重新写一次 */
  node: t.Expression;
}

const isZeroPair = (n: t.Node | null | undefined): n is t.SequenceExpression =>
  t.isSequenceExpression(n) && n.expressions.length === 2 && t.isNumericLiteral(n.expressions[0], { value: 0 });

/** parent 的 key 这个位置上，引用和值的结果不同 */
function needsValue(parent: t.Node, key: unknown): boolean {
  if (t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) return key === 'callee';
  if (t.isTaggedTemplateExpression(parent)) return key === 'tag';
  return t.isUnaryExpression(parent) && (parent.operator === 'delete' || parent.operator === 'typeof');
}

/** 有没有可以去掉的：先不建路径扫一遍。打包过的脚本里 (0, r.x)(…) 有几千处，几乎都是调用，不必每一轮都完整遍历 */
function hasCandidate(ast: File): boolean {
  let found = false;
  t.traverseFast(ast.program, (n) => {
    if (found) return;
    for (const key of t.VISITOR_KEYS[n.type] ?? []) {
      const child = (n as any)[key];
      if (Array.isArray(child) ? child.some(isZeroPair) : isZeroPair(child) && !needsValue(n, key)) { found = true; return; }
    }
  });
  return found;
}

function insideWith(path: NodePath): boolean {
  return !!path.findParent((p) => !!p.parentPath?.isWithStatement() && p.key === 'body');
}

const bare = (n: t.Node): t.Node => (t.isParenthesizedExpression(n) ? bare(n.expression) : n);

/** 转换报告里的一段：太长的只留开头，也不去生成它（x 可以是一整个模块） */
export function shortText(n: t.Node): string {
  if (typeof n.start === 'number' && typeof n.end === 'number' && n.end - n.start > 5000) return '（很长的一段代码，原样保留）';
  const text = generate(n as any, { compact: true, comments: false }).code;
  return text.length > 400 ? text.slice(0, 400) + '…' : text;
}

/** x 不再被 (0, …) 包着：位置、注释照旧 */
function unwrapped(n: t.SequenceExpression): ValueSequenceRecord {
  const x = n.expressions[1], value = shortText(x);
  // x 是前面几步生成的、没有自己的位置：用这一处的，两栏还对得上
  if (typeof x.start !== 'number' && typeof n.start === 'number') { x.start = n.start; x.end = n.end; x.loc = n.loc; }
  t.inheritLeadingComments(x, n.expressions[0]);
  t.inheritTrailingComments(x, n.expressions[0]);
  return { range: { start: n.start ?? null, end: n.end ?? null }, original: '0,' + value, replaced: value, node: x };
}

export function unwrapValueSequences(ast: File): ValueSequenceRecord[] {
  const out: ValueSequenceRecord[] = [];
  if (!hasCandidate(ast)) return out;
  traverse(ast, {
    SequenceExpression: {
      // 从里往外：(0, (0, x)) 两层都去掉
      exit(path) {
        const n = path.node;
        if (!isZeroPair(n)) return;
        let top: NodePath = path;
        while (top.parentPath?.isParenthesizedExpression()) top = top.parentPath;
        if (!top.parent || needsValue(top.parent, top.key)) return;
        const x = n.expressions[1];
        if (t.isIdentifier(bare(x), { name: 'eval' }) || insideWith(path)) return;
        if (t.isExpressionStatement(top.parent) && t.isStringLiteral(bare(x))) return;
        out.push(unwrapped(n));
        path.replaceWith(x);
      },
    },
  });
  return out;
}

/** (0, i.cv)(x) → i.cv(x)：证明了被调用的函数不看 this 的才去掉。放在别的化简都做完以后，只做一次 */
export function unwrapSafeCallees(ast: File): ValueSequenceRecord[] {
  const out: ValueSequenceRecord[] = [];
  const target = (n: t.Node | null | undefined): t.Expression | null => {
    const c = n && bare(n);
    return isZeroPair(c) && (t.isMemberExpression(bare(c.expressions[1])) || t.isIdentifier(bare(c.expressions[1]))) ? bare(c.expressions[1]) as t.Expression : null;
  };
  let any = false;
  t.traverseFast(ast.program, (n) => { if (!any && t.isCallExpression(n) && target(n.callee)) any = true; });
  if (!any) return out;
  (traverse as any).cache?.clear?.();
  const todo: NodePath[] = [], defs = new Definitions(), known = new Map<t.Node, boolean>();
  traverse(ast, {
    CallExpression(p) {
      const x = target(p.node.callee);
      if (!x || t.isIdentifier(x, { name: 'eval' }) || insideWith(p)) return;
      const callee = strip(p.get('callee') as NodePath), fn = defs.resolve(subs(callee, 'expressions')[1]);
      if (!fn) return;
      let safe = known.get(fn.node);
      if (safe === undefined) { safe = ignoresThis(fn.node); known.set(fn.node, safe); }
      if (safe) todo.push(callee);
    },
  });
  for (const p of todo) { const n = p.node as t.SequenceExpression; out.push(unwrapped(n)); p.replaceWith(n.expressions[1]); }
  return out;
}
