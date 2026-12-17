/**
 * 只读数组表的读取换成读出的项（2026-12-06 同花顺 chameleon；证明见 ../array-tables.ts）。
 *
 *   !function (n, t, r, e) { … U(a, t[140], …) … var o, i, u; o = i = u = e; … o[44] … }([…], […], […], […])
 *   → … U(a, "open", …) … "…"
 *
 * 读出的是字面量：换成字面量。处在被调用、被 new 的位置时不换（原代码这样写会抛错，不会走到）。
 * 读出的是内置对象、函数的名字（t[32] 是 window、n[152] 是 encodeURIComponent）：读取处没有同名的局部变量才换。
 * 被调用的位置（n[152](x)，原来被调函数的 this 是数组）也换：这些内置函数不读 this。
 * 写入、解构、传出整个数组等情况在证明阶段就排除了（那张表整个不换）。
 * 换出来的节点不带位置；被换掉的原节点的区间由调用方记下，对回原文。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { traverse, generate } from './_common.js';
import { arrayTableReads, itemMayYield, reflectiveIn, type TableValue } from '../array-tables.js';
import { freshScopes, someNode } from '../quick-walk.js';
import type { SourceRange } from './control-flow-recovery.js';

export interface ArrayConstantRecord {
  /** 参数名与下标 */
  table: string;
  index: number;
  /** 被换掉的 X[k] 在输入源码中的区间 */
  range: SourceRange;
  original: string;
  replaced: string;
  /** 数组字面量在输入源码中的起点 */
  arrayStart: number | null;
}

/** 节点仍挂在语法树上 */
function attached(p: NodePath): boolean {
  const c: any = p.container;
  return !!c && (Array.isArray(c) ? c[p.key as number] === p.node : c[p.key as string] === p.node);
}

function valueNode(v: TableValue, scope: NodePath['scope']): t.Expression | null {
  if (typeof v === 'string') return t.stringLiteral(v);
  if (typeof v === 'boolean') return t.booleanLiteral(v);
  if (v === null) return t.nullLiteral();
  if (v === undefined) return scope.getBinding('undefined') ? t.unaryExpression('void', t.numericLiteral(0)) : t.identifier('undefined');
  if (Number.isNaN(v) || !Number.isFinite(v)) {
    const name = Number.isNaN(v) ? 'NaN' : 'Infinity';
    if (scope.getBinding(name)) return null;
    const id = t.identifier(name);
    return v === -Infinity ? t.unaryExpression('-', id) : id;
  }
  if (v < 0 || Object.is(v, -0)) return t.unaryExpression('-', t.numericLiteral(-v));
  return t.numericLiteral(v);
}

/**
 * 有实参是数组字面量、数组里有能读出值的项的立即调用（不建路径扫一遍）。
 * 每一轮都重新看，不记「换完了」：同一轮后面的变换会把 "a"+"b" 折成字面量、删掉死分支里对表的写入、
 * 把对象里的方法展开成立即调用、把 n[o] 变成 n[5]（2026-12-06 7c 审查 da4f8a6）
 */
function hasCandidate(ast: File): boolean {
  return someNode(ast.program, (n) => n.type === 'CallExpression' && (t.isFunctionExpression(n.callee) || t.isArrowFunctionExpression(n.callee))
    && (n as t.CallExpression).arguments.some((a) => t.isArrayExpression(a) && a.elements.some(itemMayYield)));
}

/**
 * 证明为只读的数组表，读取换成读出的项（原地修改语法树；每次都重新建立作用域信息、重新证明）。
 * 清遍历缓存会让同一轮后面的变换重新建作用域（大脚本要几百毫秒）：这一轮没有这种写法时不清、不证明
 */
export function inlineArrayConstants(ast: File): ArrayConstantRecord[] {
  if (!hasCandidate(ast) || reflectiveIn(ast.program)) return [];
  freshScopes(ast);
  let program: NodePath<t.Program> | null = null;
  traverse(ast, { Program(p) { program = p; p.stop(); } });
  if (!program) return [];
  const reads = arrayTableReads(program, true);
  if (reads.size === 0) return [];
  const out: ArrayConstantRecord[] = [];
  for (const r of reads.values()) {
    const m = r.path;
    if (!m.node || !attached(m)) continue;
    const parent = m.parentPath;
    const called = !!parent && (((parent.isCallExpression() || parent.isOptionalCallExpression() || parent.isNewExpression()) && (parent.node as t.CallExpression).callee === m.node)
      || (parent.isTaggedTemplateExpression() && parent.node.tag === m.node));
    let next: t.Expression | null;
    if (r.element.kind === 'literal') {
      if (called) continue;
      next = valueNode(r.element.value, m.scope);
    } else {
      next = m.scope.getBinding(r.element.name) ? null : t.identifier(r.element.name);
    }
    if (!next) continue;
    const range: SourceRange = { start: typeof m.node.start === 'number' ? m.node.start : null, end: typeof m.node.end === 'number' ? m.node.end : null };
    const original = generate(m.node as any, { compact: true }).code;
    m.replaceWith(next);
    out.push({ table: r.table, index: r.index, range, original, replaced: generate(next as any, { compact: true }).code, arrayStart: r.arrayStart });
  }
  return out;
}
