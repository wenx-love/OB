/**
 * 2026-12-06 同花顺 chameleon（d2 转来，用户同意用空闲的会话做）：断点所在的函数里
 *
 *   var o = Hn(e[133], t[141]);   // 运行时证据核对过，换成了 "all"
 *   … Wn[o + "ow"] …
 *
 * 解码调用换成了核对过的值以后，读取这个变量的地方仍是 o。这里把它们换成同一个值，后面的常量折叠再把 Wn["all" + "ow"] 写成 Wn.allow。
 *
 * 只认初值正是一处运行时替换（verified-call）的字面量的变量：解码函数对同样的字面量实参总是返回同样的值，所以不论这个函数执行多少次，
 * 声明处赋的都是这个值（定值规则要求只执行一次的 IIFE，是因为那里的值是断点时读到的某一次）。普通写着字面量的局部变量不动。
 * 条件：
 *   - var / let / const 声明，初值是这样的字面量；此后从不重新赋值（Babel 的 constantViolations 为空）；不是形参；不在脚本顶层
 *     （顶层的 var 是页面全局变量，别的脚本可能改写）；
 *   - 所在作用域里没有可能改写它的直接 eval、with（api-roles.ts 的 evalMayWrite，与定值规则同一个判断）；
 *   - 只换一定在赋值之后执行的读取（readsAfterDeclaration，与定值规则相同）：同一语句列表里声明之后的语句中、不在比声明更早开始的循环里；
 *     嵌套函数里的读取要求那个函数是写在声明之后的函数表达式（函数声明会被提升，可能在赋值前就被调用）；
 *   - typeof、delete 的操作数不换（delete 一个变量与 delete 一个字面量结果不同）。
 * 换出来的节点不带位置；被换掉的标识符的区间由调用方记下，对回原文。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { generate } from './_common.js';
import { freshScopes, traverseWhere } from '../quick-walk.js';
import { evalMayWrite } from '../api-roles.js';
import type { SourceRange } from './control-flow-recovery.js';

export interface DecodedLocalRecord {
  name: string;
  /** 被换掉的读取（标识符）在输入源码中的区间 */
  range: SourceRange;
  /** 声明处的变量名在输入源码中的起点 */
  declStart: number | null;
  replaced: string;
}

/**
 * 一定在变量赋值之后才执行的读取（定值规则与解码值局部变量共用）。
 * 写在后面不等于执行在后面（try 里抛错后 catch 读取、switch 跳到后面的 case）：要求读取位于声明语句所在语句列表里、
 * 声明语句之后的某条语句中（同一条 var 语句里写在后面的声明项也算：声明项从左到右执行）；不在比声明更早开始的循环里。
 * 嵌套函数里的读取：包着它、直接属于声明作用域的那个函数要是写在声明之后的函数表达式（函数声明会被提升，可能在赋值前就被调用）。
 * typeof 的操作数不算。
 */
export function readsAfterDeclaration(b: Binding): NodePath[] {
  const declFn = b.scope.getFunctionParent();
  const declEnd = ((b.path.parentPath?.node as any)?.end ?? b.path.node.end) as number;
  const declStmt = b.path.parentPath?.isVariableDeclaration() ? b.path.parentPath : null;
  const afterDecl = (p: NodePath): boolean => {
    if (!declStmt || typeof declStmt.listKey !== 'string') return false;
    const later = p.findParent((x) => x.parentPath === declStmt && x.listKey === 'declarations');
    if (later && typeof later.key === 'number' && later.key > (b.path.key as number)) return true;
    const holder = p.findParent((x) => x.parentPath === declStmt.parentPath && x.listKey === declStmt.listKey);
    return !!holder && typeof holder.key === 'number' && holder.key > (declStmt.key as number);
  };
  const out: NodePath[] = [];
  for (const r of b.referencePaths) {
    const rn = r.node;
    if (r.parentPath?.isUnaryExpression({ operator: 'typeof' }) || typeof rn.start !== 'number') continue;
    const fn = r.getFunctionParent();
    let safe = false;
    if (fn && fn.scope !== declFn) {
      let top: NodePath<t.Function> = fn;
      while (top.getFunctionParent() && top.getFunctionParent()!.scope !== declFn) top = top.getFunctionParent()!;
      safe = !top.isFunctionDeclaration() && afterDecl(top);
    } else safe = afterDecl(r) && !r.findParent((x) => x.isLoop() && (x.node.start as number) < declEnd);
    if (safe) out.push(r);
  }
  return out;
}

/** 节点仍挂在语法树上 */
function attached(p: NodePath): boolean {
  const c: any = p.container;
  return !!c && (Array.isArray(c) ? c[p.key as number] === p.node : c[p.key as string] === p.node);
}

const isValueLiteral = (n: t.Node | null | undefined): n is t.StringLiteral | t.NumericLiteral | t.BooleanLiteral =>
  t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n);

/**
 * 初值是运行时替换出的值（isDecoded 认得出的字面量节点）、此后从不重新赋值的局部变量：一定在赋值之后执行的读取换成这个值。
 * 原地修改语法树；每次都重新建立作用域信息
 */
export function inlineDecodedLocals(ast: File, isDecoded: (n: t.Node) => boolean): DecodedLocalRecord[] {
  freshScopes(ast);
  const out: DecodedLocalRecord[] = [];
  const decls: NodePath<t.VariableDeclarator>[] = [];
  const decoded = (n: any): boolean => n.type === 'VariableDeclarator' && t.isIdentifier(n.id) && isValueLiteral(n.init) && isDecoded(n.init);
  traverseWhere(ast, decoded, { VariableDeclarator(p: NodePath<t.VariableDeclarator>) { if (decoded(p.node)) decls.push(p); } });
  for (const p of decls) {
    const id = p.node.id as t.Identifier;
    const init = p.node.init as t.StringLiteral | t.NumericLiteral | t.BooleanLiteral;
    const b = p.scope.getBinding(id.name);
    if (!b || b.path !== p || !b.constant || !['var', 'let', 'const'].includes(b.kind) || b.scope.path.isProgram()) continue;
    if (evalMayWrite(b.scope.block, id.name)) continue;
    // 负数、NaN 这类不是单个字面量节点，上面已经排除；这里只剩字符串、非负数字、布尔
    for (const r of readsAfterDeclaration(b)) {
      if (!t.isIdentifier(r.node, { name: id.name }) || !attached(r)) continue;
      const parent = r.parentPath;
      if (parent?.isUnaryExpression({ operator: 'delete' })) continue;
      // 导出说明里的名字不是值（模块顶层已排除，这里只是保险）
      if (parent?.isExportSpecifier()) continue;
      const range: SourceRange = { start: typeof r.node.start === 'number' ? r.node.start : null, end: typeof r.node.end === 'number' ? r.node.end : null };
      // { o } 简写：换成值后要写成 { o: "all" }
      if (parent?.isObjectProperty() && parent.node.shorthand && parent.node.value === r.node) parent.node.shorthand = false;
      const lit = t.cloneNode(init, false, true) as t.Expression;
      lit.start = null; lit.end = null; lit.loc = null;
      r.replaceWith(lit);
      out.push({ name: id.name, range, declStart: typeof id.start === 'number' ? id.start : null, replaced: generate(lit as any, { compact: true }).code });
    }
  }
  return out;
}
