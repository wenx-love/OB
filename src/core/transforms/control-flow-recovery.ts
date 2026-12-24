/**
 * 固定调度表的 while/switch 展开（N 行）。
 *
 * 识别 OB 常见的控制流平坦化：
 *
 *   var A = "2|0|1".split("|"), I = 0;          // 或写在 for 的初始化里：for (var A = …, I = 0; ; )
 *   while (true) {                              // true / !![] / !0 / 非零数字；for (;;) 同理
 *     switch (A[I++]) {
 *       case "0": …; continue;
 *       case "1": …; continue;
 *       case "2": …; continue;
 *     }
 *     break;
 *   }
 *
 * 按调度表从 I 的初值开始逐项模拟：读到的键选中唯一的 case，case 以 continue 结尾则读下一项；
 * 以 break 结尾则退出 switch，随后的 break 退出循环；以 return / throw 结尾则离开函数；
 * 键没有对应的 case（或读到表外的 undefined）时 switch 什么都不做，随后的 break 退出循环。
 * 模拟出的执行序列就是展开后的语句顺序。
 *
 * 只有能证明行为等价时才展开，否则保留原结构并给出拒绝码：
 *   - 顺序表只在声明处由固定字符串 split 得到（含能验证的局部旋转表），之后除调度处外没有任何读写；
 *   - 下标的初值是非负整数字面量，之后只在调度处自增；
 *   - 两者的声明在循环之前、同一语句列表里（或在 for 的初始化里），所以每次进入循环时都是初值；
 *     不在脚本顶层（全局变量可被别的脚本读写）；下标不是 const（原程序的 I++ 会抛 TypeError）；
 *   - 所在作用域里没有 with / 直接 eval（否则绑定分析不可信）；
 *   - 循环体正好是 switch 加一条不带标签的 break，循环没有标签、没有更新表达式，条件是无副作用的恒真字面量；
 *   - case 的判定值都是互不相同的字符串字面量，没有 default；
 *   - 被执行的每个 case 都以 continue / break / return / throw 结尾（不贯穿到下一项），
 *     其余语句里没有指向本循环或本 switch 的 break / continue（跳转效果无法确定）；
 *     顶层没有 let / const / class / 函数声明（移到外层会改变作用域）；
 *     每个 case 最多执行一次（展开后每条语句与原文一一对应）；
 *   - 没被执行到的 case 里没有 var / 函数声明（删掉会改变变量提升），顶层也没有 let / const / class
 *     （它们在整个 switch 块里建立绑定，会遮蔽外层同名变量）。
 *
 * 展开时移动的是原来的语句节点（不复制），每条语句都保留原文 start / end，
 * 记录里给出循环、每段 case 和每条语句的原文区间，供右栏把展开结果对回原文位置。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { traverse, generate, rec, type SourceRange, type TransformRecord } from './_common.js';
import { freshScopes, traverseWhere } from '../quick-walk.js';
import { DispatchOrders } from './dispatch-order.js';
import { OBJECT_ASSUMPTIONS } from './read-only-objects.js';

export type DispatchExit = 'exhausted' | 'unmatched' | 'break' | 'return' | 'throw';

export interface DispatchSegment {
  /** 调度表里的键，也就是 case 的判定值 */
  key: string;
  /** 整个 case 子句的原文区间 */
  caseRange: SourceRange;
  /** 展开后按顺序出现的语句（不含结尾的 continue / break）的原文区间 */
  statements: SourceRange[];
}

export interface DispatchUnflattenRecord {
  /** 被展开的循环语句的原文区间与起点（行从 1、列从 0） */
  loop: SourceRange;
  line: number;
  column: number;
  /** 完整调度表与下标初值 */
  orderTable: string[];
  startIndex: number;
  /** 实际执行到的键，按执行顺序 */
  executed: string[];
  /** 循环如何结束：表读完 / 键无对应 case / case 以 break 结束 / return / throw */
  exit: DispatchExit;
  segments: DispatchSegment[];
  /** 被删掉的调度表、下标声明的原文区间 */
  removedDeclarators: SourceRange[];
  /** 没被执行到、被删掉的 case 的键 */
  droppedCases: string[];
  assumptions: string[];
  /** 循环原文的紧凑文本（截断） */
  original: string;
}

export type DispatchRejectCode =
  | 'loop-shape'
  | 'labeled-loop'
  | 'not-in-statement-list'
  | 'dispatcher-shape'
  | 'order-not-literal'
  | 'order-rewritten'
  | 'index-rewritten'
  | 'declaration-not-before'
  | 'eval-or-with'
  | 'case-test-not-string'
  | 'default-case'
  | 'duplicate-case'
  | 'fallthrough'
  | 'jump-unknown'
  | 'lexical-declaration'
  | 'case-repeated'
  | 'dead-case-declaration'
  | 'global-binding'
  | 'directive-like';

export interface DispatchUnflattenRejection {
  loop: SourceRange;
  line: number;
  column: number;
  code: DispatchRejectCode;
  message: string;
}

export interface DispatchUnflattenResult {
  applied: DispatchUnflattenRecord[];
  rejected: DispatchUnflattenRejection[];
}

export const DISPATCH_ASSUMPTIONS = [
  '页面没有改写 String.prototype.split 与数组下标读取：字面量 split 得到按分隔符切开的普通数组，越界下标读到 undefined',
];

const range = (n: t.Node | null | undefined): SourceRange => ({
  start: n && typeof n.start === 'number' ? n.start : null,
  end: n && typeof n.end === 'number' ? n.end : null,
});

class Reject extends Error {
  constructor(public code: DispatchRejectCode, message: string) {
    super(message);
  }
}

/** 循环条件恒为真：true、!![]、!0、非零数字、!""；for 也可以省略条件 */
function isTruthyConstant(test: t.Expression | null | undefined): boolean {
  if (!test) return true;
  if (t.isBooleanLiteral(test)) return test.value;
  if (t.isNumericLiteral(test)) return test.value !== 0 && !Number.isNaN(test.value);
  if (t.isUnaryExpression(test, { operator: '!' })) {
    const a = test.argument;
    if (t.isNumericLiteral(a)) return a.value === 0 || Number.isNaN(a.value);
    if (t.isStringLiteral(a)) return a.value === '';
    if (t.isBooleanLiteral(a)) return !a.value;
    // !![]：只接受空数组；!![f()] 每轮都会求值数组元素，有副作用
    if (t.isUnaryExpression(a, { operator: '!' }) && t.isArrayExpression(a.argument) && a.argument.elements.length === 0) return true;
  }
  return false;
}

const isFunctionLike = (n: t.Node): boolean =>
  t.isFunction(n) || t.isClass(n);

/**
 * 遍历子节点，不进入嵌套函数 / 类的内部；但函数 / 类节点本身仍会被访问
 * （块内的函数声明在非严格模式下按 Annex B 在函数作用域建立 var 绑定，检测声明时必须看到它）。
 */
function walk(node: t.Node, visit: (n: t.Node, loopDepth: number, breakDepth: number) => void, loopDepth = 0, breakDepth = 0): void {
  visit(node, loopDepth, breakDepth);
  const isLoop = t.isLoop(node);
  const isSwitch = t.isSwitchStatement(node);
  const keys = t.VISITOR_KEYS[node.type] || [];
  for (const k of keys) {
    const v = (node as any)[k];
    const kids: any[] = Array.isArray(v) ? v : v ? [v] : [];
    for (const c of kids) {
      if (!c || typeof c.type !== 'string') continue;
      const ld = loopDepth + (isLoop ? 1 : 0);
      const bd = breakDepth + (isLoop || isSwitch ? 1 : 0);
      if (isFunctionLike(c)) { visit(c, ld, bd); continue; }
      walk(c, visit, ld, bd);
    }
  }
}

/** 语句里有没有会跳到本循环或本 switch 的不带标签 break / continue */
function hasEscapingJump(stmt: t.Statement): boolean {
  let found = false;
  walk(stmt, (n, loopDepth, breakDepth) => {
    if (t.isBreakStatement(n) && !n.label && breakDepth === 0) found = true;
    if (t.isContinueStatement(n) && !n.label && loopDepth === 0) found = true;
  });
  return found;
}

/** 有没有会提升到函数作用域的声明（var、块内函数声明） */
function hasHoistedDeclaration(stmt: t.Statement): boolean {
  if (t.isFunctionDeclaration(stmt)) return true;
  let found = false;
  walk(stmt, (n) => {
    if (t.isVariableDeclaration(n) && n.kind === 'var') found = true;
    if (t.isFunctionDeclaration(n)) found = true;
  });
  return found;
}

const isLexicalTopLevel = (s: t.Statement): boolean =>
  (t.isVariableDeclaration(s) && s.kind !== 'var') || t.isClassDeclaration(s) || t.isFunctionDeclaration(s);

/** 作用域块里有没有 with 或直接 eval（含嵌套函数：直接 eval 能读写外层变量） */
const evalCache = new WeakMap<t.Node, boolean>();
function scopeHasEvalOrWith(block: t.Node): boolean {
  const hit = evalCache.get(block);
  if (hit !== undefined) return hit;
  let found = false;
  const visit = (n: t.Node): void => {
    if (found) return;
    if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' }))) {
      found = true;
      return;
    }
    for (const k of t.VISITOR_KEYS[n.type] || []) {
      const v = (n as any)[k];
      const kids: any[] = Array.isArray(v) ? v : v ? [v] : [];
      for (const c of kids) if (c && typeof c.type === 'string') visit(c);
    }
  };
  visit(block);
  evalCache.set(block, found);
  return found;
}

/** "…".split("…") 或 "…"["split"]("…")：返回切开后的表 */
function literalSplit(init: t.Node | null | undefined): string[] | null {
  if (!t.isCallExpression(init) || init.arguments.length !== 1) return null;
  const callee = init.callee;
  if (!t.isMemberExpression(callee) || !t.isStringLiteral(callee.object)) return null;
  const prop = callee.property;
  const isSplit = callee.computed ? t.isStringLiteral(prop, { value: 'split' }) : t.isIdentifier(prop, { name: 'split' });
  if (!isSplit) return null;
  const sep = init.arguments[0];
  if (!t.isStringLiteral(sep)) return null;
  return callee.object.value.split(sep.value);
}

interface Plan {
  indirect: boolean;
  loopPath: NodePath<t.WhileStatement | t.ForStatement>;
  orderTable: string[];
  startIndex: number;
  executed: string[];
  exit: DispatchExit;
  segments: { key: string; clause: t.SwitchCase; stmts: t.Statement[] }[];
  dropped: t.SwitchCase[];
  orderBinding: Binding;
  indexBinding: Binding;
  /** 循环是 if / 循环的语句体（不在语句列表里）：展开成一个块 */
  asBlock: boolean;
}

function analyse(loopPath: NodePath<t.WhileStatement | t.ForStatement>, sw: t.SwitchStatement, disc: t.MemberExpression, orders: DispatchOrders): Plan {
  const loop = loopPath.node;
  if (t.isForStatement(loop) && loop.update) throw new Reject('loop-shape', 'for 循环带更新表达式');
  if (!isTruthyConstant(loop.test)) throw new Reject('loop-shape', '循环条件不是恒真的字面量');
  const body = loop.body as t.BlockStatement;
  if (body.body.length !== 2 || body.body[0] !== sw || !t.isBreakStatement(body.body[1]) || body.body[1].label) {
    throw new Reject('loop-shape', '循环体不是「switch + 一条 break」：调度表读完后的行为无法确定');
  }
  if (loopPath.parentPath && loopPath.parentPath.isLabeledStatement()) throw new Reject('labeled-loop', '循环带标签，可能被内部的带标签跳转引用');
  const container = loopPath.parentPath?.node;
  // 在语句列表里：展开成多条语句。否则（例如 else for (…) 没有花括号）展开成一个块，
  // 这时调度表与下标必须都声明在 for 的初始化里（见下方声明位置检查）
  const inList = loopPath.inList && (t.isBlockStatement(container) || t.isProgram(container) || t.isSwitchCase(container));
  const statementSlot = !loopPath.inList && (
    ((t.isIfStatement(container)) && (loopPath.key === 'consequent' || loopPath.key === 'alternate'))
    || (t.isLoop(container) && loopPath.key === 'body'));
  if (!inList && !statementSlot) throw new Reject('not-in-statement-list', '循环不在语句列表里，也不是 if / 循环的语句体，无法展开');

  const prop = disc.property as t.UpdateExpression;
  if (prop.operator !== '++' || prop.prefix || !t.isIdentifier(prop.argument)) throw new Reject('dispatcher-shape', '调度下标不是后置自增 I++');
  const orderName = (disc.object as t.Identifier).name;
  const indexName = (prop.argument as t.Identifier).name;
  if (orderName === indexName) throw new Reject('dispatcher-shape', '调度表与下标是同一个变量');

  const orderBinding = loopPath.scope.getBinding(orderName);
  const indexBinding = loopPath.scope.getBinding(indexName);
  if (!orderBinding || !orderBinding.path.isVariableDeclarator()) throw new Reject('order-not-literal', '调度表 ' + orderName + ' 不是变量声明');
  if (!indexBinding || !indexBinding.path.isVariableDeclarator()) throw new Reject('index-rewritten', '下标 ' + indexName + ' 不是变量声明');

  const orderDecl = orderBinding.path.node as t.VariableDeclarator;
  const literal = literalSplit(orderDecl.init);
  const orderTable = literal ?? orders.resolve(orderBinding.path, sw);
  if (!orderTable) throw new Reject('order-not-literal', '调度表 ' + orderName + ' 的初值不是字符串字面量的 split');
  // 下标是 const 时，原程序第一次执行 I++ 就抛 TypeError；展开后不再抛
  if (indexBinding.kind === 'const') throw new Reject('index-rewritten', '下标 ' + indexName + ' 是 const：原程序的 ' + indexName + '++ 会抛 TypeError');
  const indexDecl = indexBinding.path.node as t.VariableDeclarator;
  const idx = indexDecl.init;
  if (!t.isNumericLiteral(idx) || !Number.isInteger(idx.value) || idx.value < 0) throw new Reject('index-rewritten', '下标 ' + indexName + ' 的初值不是非负整数字面量');

  // 调度表：只在调度处读一次，没有任何写入。
  // 声明写在循环体里时（例如嵌套在外层 case 里），Babel 把声明本身也记成一次写入：那就是初值，不算改写
  const orderWrites = orderBinding.constantViolations.filter((p) => p.node !== orderDecl);
  if (orderWrites.length > 0) throw new Reject('order-rewritten', '调度表 ' + orderName + ' 在别处被重新赋值');
  if (orderBinding.referencePaths.length !== 1 || orderBinding.referencePaths[0].node !== disc.object) {
    throw new Reject('order-rewritten', '调度表 ' + orderName + ' 在调度处之外还被读取（可能被改写或外泄）');
  }
  // 下标：只在调度处自增
  const indexWrites = indexBinding.constantViolations.filter((p) => p.node !== prop && p.node !== indexDecl);
  const indexReads = indexBinding.referencePaths.filter((p) => p.node !== prop.argument);
  if (indexWrites.length > 0 || indexReads.length > 0 || !indexBinding.constantViolations.some((p) => p.node === prop)) {
    throw new Reject('index-rewritten', '下标 ' + indexName + ' 在调度处之外还被读写');
  }

  // 声明位置：for 的初始化里，或同一语句列表里、循环之前
  for (const b of [orderBinding, indexBinding]) {
    // 脚本顶层的绑定是全局的：别的脚本、window.X 都能读写，本文件的引用分析看不到；删掉声明还会改变全局对象
    if (t.isProgram(b.scope.block) && (b.scope.block as t.Program).sourceType !== 'module') {
      throw new Reject('global-binding', b.identifier.name + ' 声明在脚本顶层，是全局变量，别的脚本可能读写');
    }
    const declStmt = b.path.parentPath;
    if (!declStmt || !declStmt.isVariableDeclaration()) throw new Reject('declaration-not-before', '找不到 ' + b.identifier.name + ' 的声明语句');
    const inForInit = t.isForStatement(loop) && loop.init === declStmt.node;
    const earlierSibling = !!inList && declStmt.parentPath === loopPath.parentPath && declStmt.listKey === loopPath.listKey
      && typeof declStmt.key === 'number' && typeof loopPath.key === 'number' && declStmt.key < loopPath.key;
    if (!inForInit && !earlierSibling) {
      throw new Reject('declaration-not-before', b.identifier.name + ' 的声明不在循环之前的同一语句列表里，进入循环时不一定是初值');
    }
    if (scopeHasEvalOrWith(b.scope.block)) throw new Reject('eval-or-with', '所在作用域里有 with 或直接 eval，绑定分析不可信');
  }

  // case：互不相同的字符串字面量，没有 default
  const keyIndex = new Map<string, number>();
  sw.cases.forEach((c, i) => {
    if (!c.test) throw new Reject('default-case', 'switch 有 default：读完调度表后会进入 default');
    if (!t.isStringLiteral(c.test)) throw new Reject('case-test-not-string', 'case 的判定值不是字符串字面量');
    if (keyIndex.has(c.test.value)) throw new Reject('duplicate-case', 'case "' + c.test.value + '" 出现了两次');
    keyIndex.set(c.test.value, i);
  });

  // 逐项模拟
  const executed: string[] = [];
  const segments: Plan['segments'] = [];
  const visited = new Set<number>();
  let exit: DispatchExit = 'exhausted';
  for (let k = idx.value; ; k++) {
    if (k >= orderTable.length) { exit = 'exhausted'; break; }
    const key = orderTable[k];
    const ci = keyIndex.get(key);
    if (ci === undefined) { exit = 'unmatched'; break; }
    if (visited.has(ci)) throw new Reject('case-repeated', 'case "' + key + '" 被执行了不止一次');
    visited.add(ci);
    const clause = sw.cases[ci];
    let cons = clause.consequent;
    if (cons.length === 1 && t.isBlockStatement(cons[0])) cons = cons[0].body;
    const last = cons[cons.length - 1];
    let term: 'continue' | 'break' | 'return' | 'throw';
    if (t.isContinueStatement(last) && !last.label) term = 'continue';
    else if (t.isBreakStatement(last) && !last.label) term = 'break';
    else if (t.isReturnStatement(last)) term = 'return';
    else if (t.isThrowStatement(last)) term = 'throw';
    else throw new Reject('fallthrough', 'case "' + key + '" 没有以 continue / break / return / throw 结尾，会贯穿到下一项');
    const keep = term === 'continue' || term === 'break' ? cons.slice(0, -1) : cons;
    for (const s of keep) {
      if (isLexicalTopLevel(s)) throw new Reject('lexical-declaration', 'case "' + key + '" 顶层有 let / const / class / 函数声明，移到外层会改变作用域');
      // 单独的字符串语句移到函数体开头会变成指令（例如 "use strict"），改变整个函数的严格模式
      if (t.isExpressionStatement(s) && t.isStringLiteral(s.expression)) throw new Reject('directive-like', 'case "' + key + '" 里有单独的字符串语句，展开后可能成为指令序言');
      if (hasEscapingJump(s)) throw new Reject('jump-unknown', 'case "' + key + '" 里有指向本循环或本 switch 的 break / continue，跳转效果无法确定');
    }
    executed.push(key);
    segments.push({ key, clause, stmts: keep });
    if (term === 'break') { exit = 'break'; break; }
    if (term === 'return') { exit = 'return'; break; }
    if (term === 'throw') { exit = 'throw'; break; }
  }

  const dropped = sw.cases.filter((_, i) => !visited.has(i));
  for (const c of dropped) {
    if (c.consequent.some(isLexicalTopLevel)) {
      throw new Reject('dead-case-declaration', 'case "' + (c.test as t.StringLiteral).value + '" 没被执行，但顶层有 let / const / class 声明：它在整个 switch 块里遮蔽外层同名变量，删掉会改变名字解析');
    }
    if (c.consequent.some(hasHoistedDeclaration)) {
      throw new Reject('dead-case-declaration', 'case "' + (c.test as t.StringLiteral).value + '" 没被执行，但里面有 var / 函数声明，删掉会改变变量提升');
    }
  }
  if (!literal && dropped.length) throw new Reject('order-not-literal', '间接顺序表没有执行到所有分支');
  return { loopPath, indirect: !literal, orderTable, startIndex: idx.value, executed, exit, segments, dropped, orderBinding, indexBinding, asBlock: !inList };
}

function apply(plan: Plan): DispatchUnflattenRecord {
  const { loopPath } = plan;
  const loop = loopPath.node;
  const record: DispatchUnflattenRecord = {
    loop: range(loop),
    line: loop.loc?.start.line ?? 0,
    column: loop.loc?.start.column ?? -1,
    orderTable: plan.orderTable,
    startIndex: plan.startIndex,
    executed: plan.executed,
    exit: plan.exit,
    segments: plan.segments.map((s) => ({ key: s.key, caseRange: range(s.clause), statements: s.stmts.map(range) })),
    removedDeclarators: [range(plan.orderBinding.path.node), range(plan.indexBinding.path.node)],
    droppedCases: plan.dropped.map((c) => (c.test as t.StringLiteral).value),
    assumptions: plan.indirect ? [...DISPATCH_ASSUMPTIONS, ...OBJECT_ASSUMPTIONS, '局部顺序表使用标准的 parseInt、数组 push 和 shift'] : DISPATCH_ASSUMPTIONS,
    original: generate(loop as any, { compact: true }).code.slice(0, 160),
  };

  const out: t.Statement[] = [];
  // for (let / const …) 里还有其他声明：移到外层会改变作用域，展开结果包进一个块
  let wrap = plan.asBlock;
  const dispatchDecls = new Set<t.Node>([plan.orderBinding.path.node, plan.indexBinding.path.node]);
  // for 的初始化：保留其余声明（var）或表达式，放在展开语句之前
  if (t.isForStatement(loop) && loop.init) {
    if (t.isVariableDeclaration(loop.init)) {
      const rest = loop.init.declarations.filter((d) => !dispatchDecls.has(d));
      if (rest.length > 0) {
        if (loop.init.kind !== 'var') wrap = true;
        loop.init.declarations = rest;
        out.push(loop.init);
      }
    } else {
      out.push(t.expressionStatement(loop.init));
    }
  }
  for (const s of plan.segments) out.push(...s.stmts);

  // 先记下循环之外的声明，再替换循环
  const outside = [plan.orderBinding, plan.indexBinding]
    .map((b) => b.path)
    .filter((p) => !(t.isForStatement(loop) && loop.init === p.parentPath?.node));
  if (wrap) loopPath.replaceWith(t.blockStatement(out));
  else if (out.length > 0) loopPath.replaceWithMultiple(out);
  else loopPath.remove();
  for (const p of outside) {
    const decl = p.parentPath;
    if (!decl || !decl.isVariableDeclaration() || decl.removed) continue;
    decl.node.declarations = decl.node.declarations.filter((d) => !dispatchDecls.has(d));
    if (decl.node.declarations.length === 0) decl.remove();
  }
  return record;
}

/** 只把「switch (A[I±±])」当作调度循环；其它循环不报告 */
function dispatchOf(loop: t.WhileStatement | t.ForStatement): { sw: t.SwitchStatement; disc: t.MemberExpression } | null {
  if (!t.isBlockStatement(loop.body)) return null;
  const sw = loop.body.body.find((s): s is t.SwitchStatement => t.isSwitchStatement(s));
  const disc = sw?.discriminant;
  if (!sw || !t.isMemberExpression(disc) || !disc.computed || !t.isIdentifier(disc.object) || !t.isUpdateExpression(disc.property)) return null;
  return { sw, disc };
}

/**
 * 展开 AST 里所有能证明等价的固定调度 while/switch（原地修改）。
 * 内层先于外层处理；已展开的语句保留原节点（含原文 start / end）。
 */
export function unflattenFixedDispatchers(ast: File): DispatchUnflattenResult {
  // 之前的变换（例如只读对象替换）可能改动过 AST：丢掉缓存的路径与作用域，按当前 AST 重新建立绑定信息
  freshScopes(ast);
  const applied: DispatchUnflattenRecord[] = [];
  const rejected: DispatchUnflattenRejection[] = [];
  const orders = new DispatchOrders();
  const seen = new WeakSet<t.Node>();
  const onLoop = (path: NodePath<t.WhileStatement | t.ForStatement>): void => {
    const loop = path.node;
    if (seen.has(loop)) return;
    seen.add(loop);
    const d = dispatchOf(loop);
    if (!d) return;
    try {
      applied.push(apply(analyse(path, d.sw, d.disc, orders)));
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      rejected.push({ loop: range(loop), line: loop.loc?.start.line ?? 0, column: loop.loc?.start.column ?? -1, code: e.code, message: e.message });
    }
  };
  traverseWhere(ast, (n) => (n.type === 'WhileStatement' || n.type === 'ForStatement') && dispatchOf(n) !== null, {
    WhileStatement: { exit: onLoop as any },
    ForStatement: { exit: onLoop as any },
  });
  return { applied, rejected };
}

/** 静态流水线入口：只做可证明等价的展开（与还原视图同一实现） */
export function controlFlowRecovery(ast: File): { count: number; transforms: TransformRecord[]; rejected: DispatchUnflattenRejection[] } {
  const { applied, rejected } = unflattenFixedDispatchers(ast);
  const transforms = applied.map((r) => {
    const fake = { loc: { start: { line: r.line, column: Math.max(0, r.column) } } } as unknown as t.Node;
    return rec(fake, r.original, `按调度顺序 ${r.executed.join('|')} 展开为 ${r.segments.reduce((n, s) => n + s.statements.length, 0)} 条语句`);
  });
  return { count: applied.length, transforms, rejected };
}
