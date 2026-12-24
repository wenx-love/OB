/**
 * 2026-12-04 路线第 6 项（docs/ROADMAP.md）：认出 JSVMP 解释器——字节码虚拟机的分发循环与指令表。不反编译字节码。
 * Skill：references/jsvmp-analysis-playbook.md「Recognition signals」「Interpreter shape appendix」「Opcode classification hints」。
 *
 * 认的是「按指令指针从字节码里取操作码，再分发到处理代码」这个结构：
 *   - 循环（while / for / do）里有一处取指：P[pc]、P[pc++]、P.charCodeAt(pc++)，取到的值可以再经位运算、算术；pc 在循环里被改写；
 *   - 按操作码分发：switch、处理函数表 H[op](…)、对同一个变量比较数字的 if 树；
 *   - 处理代码里还从字节码读操作数、用操作数栈（push / pop）或寄存器数组，并有改写 pc 的跳转。
 * 排除：控制流平坦化（顺序来自 "3|1|0".split("|")、case 是字符串，路线第 5 项已展开）、生成器状态机（switch (ctx.prev = ctx.next)，没有取指）、
 * webpack 模块数组（不是在循环里按取指的值调用）、词法分析器（case 是零散的字符编码，也没有栈）。
 * 每个分支的类别按代码形状推测（调用、跳转、运算……），只是阅读提示。
 *
 * 给运行时用的写法（pc、opcode、stack）在取指语句处求值不改页面状态：opcode 里的 pc++ 换成 pc，++pc 换成 (pc + 1)。
 * 调用方在改名之前调用（写法里是页面里的原名），显示用的名字在改名之后从同一批节点重新生成。
 */
import * as t from '@babel/types';
import type { NodePath, Scope, Binding } from '@babel/traverse';
import { traverse, generate } from './transforms/_common.js';
import { someNode, traverseWhere, walk as walkNodes } from './quick-walk.js';

// 2026-12-07 用户（只修会误导结论的标签）：operand = 读操作数。双流解释器（瑞数 RS6）经同层取值函数读操作数的分支
// 原来归成「调用（_$gZ）」，取值调用不是分支真正做的事，见 classify
export type VmOpKind = 'push-const' | 'load' | 'store' | 'get-prop' | 'set-prop' | 'arith' | 'compare' | 'unary' | 'call' | 'new'
  | 'jump' | 'cond-jump' | 'return' | 'throw' | 'try' | 'alloc' | 'closure' | 'stack' | 'operand' | 'other';

export const VM_KIND_TEXT: Record<VmOpKind, string> = {
  'push-const': '压入常量', load: '读变量', store: '写变量', 'get-prop': '读属性', 'set-prop': '写属性', arith: '运算', compare: '比较',
  unary: '一元运算', call: '调用', new: '构造', jump: '跳转', 'cond-jump': '条件跳转', return: '返回', throw: '抛出', try: '异常处理',
  alloc: '新建数组或对象', closure: '造函数', stack: '栈操作', operand: '读操作数', other: '其他',
};

export interface VmHandler {
  /**
   * switch 的 case 值（几个 case 共用一段时都列出）、处理函数在表里的下标或键、if 树叶子实际处理的操作码
   * （按条件走下来能到这个叶子的值；连续的一段写成 "a–b"，最外层不知道上界的那一段写它的起点）
   */
  labels: (number | string)[];
  /** 行尾说明挂在这个节点上：case、处理函数、if 树的叶子语句 */
  node: t.Node;
  kind: VmOpKind;
  /** 运算符、调用方式（apply、call）、读的是什么等 */
  detail: string;
  /** detail 是变量名时的节点（显示时按改名后的名字重新生成） */
  detailNode: t.Node | null;
  /** 处理代码里另外从字节码读的操作数个数 */
  operands: number;
  /**
   * 2026-12-07 指令 A2：operands 里从另一条流读的那些（双流解释器，见 VmInterpreter.streams），每个一项：流的写法 Y[q]、
   * 经哪个同层取值函数读的（原名）；节点给说明文字用，还原视图里显示改名之后的名字。取指那条流的读取不在这里
   */
  operandFrom: { stream: string; helper: string | null; program: t.Node; pc: t.Node; helperNode: t.Node | null }[];
  /**
   * 2026-12-08 用户（报告 8.10 第 3 条）：operandFrom 里的取值函数不是这个解释器同层的，是同一组组长（这个名字）的同层取值函数
   * （瑞数 _$_Y、_$$$ 的分支调用 _$lG 的 _$gZ 读操作数）；同层的、没有的为 undefined
   */
  operandVia?: string;
  /** 表分发：处理函数里状态对象的参数名（在处理函数里读 pc 要用它）；其余为 null */
  stateParam: string | null;
  /** 处理代码在分析所用源码里的起止 */
  start: number | null;
  end: number | null;
  /**
   * 处理代码的语句（显示时看分支做了什么）：switch 几个 case 共用一段时是最后一个 case 的语句（node 是第一个 case，给说明文字定位用），
   * if 树是叶子语句，表分发是处理函数体的语句（箭头函数的表达式体就是那个表达式）
   */
  stmts: t.Node[];
}

export interface VmInterpreter {
  dispatch: 'switch' | 'table' | 'if-tree';
  confidence: 'high' | 'medium';
  fnName: string | null;
  fn: t.Function | null;
  loop: t.Node;
  /** 取指语句：这时 pc 还指着本条指令（逐条记录在这里停） */
  fetch: t.Statement;
  /** 在取指语句处求值、不改状态的写法（页面里的原名） */
  pc: string;
  program: string;
  opcode: string;
  stack: string | null;
  /** 显示用：改名之后从这些节点重新生成写法 */
  pcNode: t.Node;
  programNode: t.Node;
  stackNode: t.Node | null;
  /** 表分发：取指处状态对象的写法（处理函数里换成 VmHandler.stateParam） */
  stateBase: string | null;
  handlers: VmHandler[];
  histogram: Partial<Record<VmOpKind, number>>;
  /**
   * 字节码流，写成 program[pc]：第一条是取指的那条；其余是处理代码里另外读操作数的流，按用到它的分支数从多到少
   * （瑞数 RS6：操作码走 _$ll[_$cv++]，操作数走 _$as.charCodeAt(_$_d++)，见 factsOf；只在 64 个分支以上、有解释器式跳转的分发里认，见 evaluate）。
   * 只是标识，不是可以求值的写法：charCodeAt 的流在页面里求 _$as[_$_d] 得到的是字符，不是字符编码
   */
  streams: string[];
  /** 另一条流经哪些同层取值函数读（原名，瑞数是 _$gZ 这样的一个）；直接写在分支里读的不算 */
  operandHelpers: string[];
  evidence: string[];
  /** 字节码是字面量（数组、字符串）时的长度；运行时才组装出来的（瑞数）为 null，evidence 里写明 */
  programLength: number | null;
  /**
   * 2026-12-08 用户（D）：同一组——几个分发循环的字节码取自同一张表的不同格（瑞数：_$bl[1]、_$bl[2]、_$bl[3]）。
   * table：表的原名；slot：这一格；lead：门槛之外按同一组认的（companion）挂在哪个过了门槛的解释器后面，过了门槛的是 null。
   * 字节码不是「表[数字]」的、或者表的名字指向的不是同一个绑定的，是 null
   */
  family?: { table: string; slot: number; lead: string | null } | null;
  /**
   * 静态可证的调用（直接调用、.call、.apply，按作用域绑定认）：这个解释器函数的代码里调用了哪些解释器（自己也算）、各几处；
   * nested：其中在它里面定义的内层函数里的处数（那些要内层函数被调用才执行）
   */
  calls?: { name: string; sites: number; nested: number }[];
  /** 哪些别的解释器的代码里调用了它、各几处 */
  calledBy?: { name: string; sites: number; nested: number }[];
  /** 解释器以外的代码里调用它的处数 */
  outsideCalls?: number;
  /** 证不出调用关系的原因（函数没有名字、名字被重新赋值、函数被当作值传出去……）；同一组里没找到直接调用的，写「和 X：关系不明」 */
  unclear?: string[];
  /** 词法上套在哪个解释器函数里（最里面那个） */
  inside?: string | null;
  /** 2026-12-08 用户（报告 8.10 第 3 条）：经同一组组长（owner）的同层取值函数（helper）读操作数（原名） */
  operandVia?: { helper: string; owner: string }[];
}

// ── 写法与键 ──

/** 只由标识符、this、成员读取组成的写法的键（e.c 与 e["c"] 相同）；sub 把处理函数的参数名换成取指处的状态对象 */
function keyOf(n: t.Node | null | undefined, sub?: Map<string, string>): string | null {
  if (!n) return null;
  if (t.isIdentifier(n)) return sub?.get(n.name) ?? n.name;
  if (t.isThisExpression(n)) return 'this';
  if (t.isMemberExpression(n)) {
    const o = keyOf(n.object, sub);
    if (o === null) return null;
    const p = n.property;
    if (!n.computed && t.isIdentifier(p)) return o + '.' + p.name;
    if (n.computed && t.isStringLiteral(p)) return t.isValidIdentifier(p.value) ? o + '.' + p.value : o + '[' + JSON.stringify(p.value) + ']';
    if (n.computed && t.isNumericLiteral(p)) return o + '[' + p.value + ']';
    return null;
  }
  return null;
}

const text = (n: t.Node): string => generate(n as any, { compact: true, comments: false } as any).code;

function memberName(m: t.Node): string | null {
  if (!t.isMemberExpression(m)) return null;
  if (!m.computed && t.isIdentifier(m.property)) return m.property.name;
  if (m.computed && t.isStringLiteral(m.property)) return m.property.value;
  return null;
}

/** 把节点及子节点里的 pc++ 换成 pc、++pc 换成 (pc + 1)（不带位置信息的副本） */
function neutral(n: t.Node): t.Node {
  const c = t.cloneNode(n, true, true);
  const fix = (x: any): any => {
    if (t.isUpdateExpression(x)) {
      const a = fix(x.argument);
      return x.prefix ? t.binaryExpression(x.operator === '++' ? '+' : '-', a, t.numericLiteral(1)) : a;
    }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) x[k] = v.map((e: any) => (e ? fix(e) : e));
      else if (v && typeof v.type === 'string') x[k] = fix(v);
    }
    return x;
  };
  return fix(c);
}

/** 把表达式里名字为 name 的标识符换成 by（副本） */
function substitute(n: t.Node, name: string, by: t.Node): t.Node {
  const c = t.cloneNode(n, true, true);
  const fix = (x: any, parent: any, key: string): any => {
    if (t.isIdentifier(x) && x.name === name && !(t.isMemberExpression(parent) && key === 'property' && !parent.computed)) return t.cloneNode(by as any, true, true);
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) x[k] = v.map((e: any) => (e ? fix(e, x, k) : e));
      else if (v && typeof v.type === 'string') x[k] = fix(v, x, k);
    }
    return x;
  };
  return fix(c, null, '');
}

// ── 取指 ──

interface ProgramRead {
  program: t.Node;
  programKey: string;
  pc: t.Node;
  pcKey: string;
  node: t.Node;
}

/** 下标里的 pc：pc、pc++、++pc、pc + 1；返回 pc 节点 */
function pcOfIndex(i: t.Node): t.Node | null {
  if (t.isUpdateExpression(i)) return t.isIdentifier(i.argument) || t.isMemberExpression(i.argument) ? i.argument : null;
  if (t.isIdentifier(i) || (t.isMemberExpression(i) && keyOf(i) !== null)) return i;
  if (t.isBinaryExpression(i) && (i.operator === '+' || i.operator === '-')) {
    if (t.isNumericLiteral(i.right)) return pcOfIndex(i.left);
    if (t.isNumericLiteral(i.left)) return pcOfIndex(i.right);
  }
  return null;
}

/** 一个节点是不是从字节码读：P[pc…] 或 P.charCodeAt(pc…) */
function readAt(n: t.Node, sub?: Map<string, string>): ProgramRead | null {
  if (t.isMemberExpression(n) && n.computed) {
    const pc = pcOfIndex(n.property);
    const pk = pc ? keyOf(pc, sub) : null;
    const prk = keyOf(n.object, sub);
    if (pc && pk && prk && pk !== prk && !pk.startsWith(prk + '.') ) return { program: n.object, programKey: prk, pc, pcKey: pk, node: n };
  }
  if (t.isCallExpression(n) && n.arguments.length === 1 && ['charCodeAt', 'codePointAt', 'charAt'].includes(memberName(n.callee) ?? '')) {
    const callee = n.callee as t.MemberExpression;
    const pc = pcOfIndex(n.arguments[0] as t.Node);
    const pk = pc ? keyOf(pc, sub) : null;
    const prk = keyOf(callee.object, sub);
    if (pc && pk && prk && pk !== prk) return { program: callee.object, programKey: prk, pc, pcKey: pk, node: n };
  }
  return null;
}

/** 表达式里（不进入函数）所有的字节码读取 */
function readsIn(n: t.Node, sub?: Map<string, string>): ProgramRead[] {
  const out: ProgramRead[] = [];
  const walk = (x: any) => {
    if (!x || typeof x.type !== 'string' || t.isFunction(x)) return;
    const r = readAt(x, sub);
    if (r) out.push(r);
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(n);
  return out;
}

/** pc 在循环里（不进入函数；表分发时处理函数里的另算）有没有被改写 */
function pcUpdated(loop: t.Node, pcKey: string, read: ProgramRead): boolean {
  const idx = read.node;
  if (t.isMemberExpression(idx) && t.isUpdateExpression(idx.property)) return true;
  if (t.isCallExpression(idx) && t.isUpdateExpression(idx.arguments[0])) return true;
  let found = false;
  const walk = (x: any) => {
    if (found || !x || typeof x.type !== 'string' || t.isFunction(x)) return;
    if (t.isUpdateExpression(x) && keyOf(x.argument) === pcKey) { found = true; return; }
    if (t.isAssignmentExpression(x) && keyOf(x.left) === pcKey) { found = true; return; }
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(loop);
  return found;
}

/** 语句之前（同一语句列表里；在 try 块开头时再往外一层）给 name 赋值的表达式与所在语句 */
function definitionBefore(stmt: NodePath, name: string): { init: t.Expression; stmt: NodePath<t.Statement> } | null {
  let cur: NodePath | null = stmt;
  for (let up = 0; cur && up < 3; up++) {
    const prev = (cur.getAllPrevSiblings() as NodePath[]).reverse();
    for (const p of prev) {
      if (p.isVariableDeclaration()) {
        for (const d of p.node.declarations) if (t.isIdentifier(d.id, { name }) && d.init) return { init: d.init, stmt: p as NodePath<t.Statement> };
      } else if (p.isExpressionStatement()) {
        const e = p.node.expression;
        const list = t.isSequenceExpression(e) ? e.expressions : [e];
        for (const x of [...list].reverse()) if (t.isAssignmentExpression(x, { operator: '=' }) && t.isIdentifier(x.left, { name })) return { init: x.right, stmt: p as NodePath<t.Statement> };
      }
    }
    // 在块的开头：块是 try 的块时，往外看 try 语句前面
    const block: NodePath | null = cur.parentPath;
    if (!block?.isBlockStatement() || !block.parentPath?.isTryStatement()) break;
    cur = block.parentPath;
  }
  return null;
}

interface Resolved {
  read: ProgramRead;
  /** 取指语句 */
  fetchStmt: NodePath<t.Statement>;
  /** 在取指语句处求值的操作码写法（不改状态） */
  opcode: t.Node;
}

/** 分发用的值追到取指：值本身含字节码读取，或经变量（最多三层）追到含字节码读取的赋值 */
function resolveFetch(value: t.Node, stmt: NodePath<t.Statement>, loop: t.Node, depth = 0): Resolved | null {
  const direct = readsIn(value).find((r) => pcUpdated(loop, r.pcKey, r));
  if (direct) return { read: direct, fetchStmt: stmt, opcode: neutral(value) };
  if (depth >= 3) return null;
  const names = new Set<string>();
  const walk = (x: any, parent: any, key: string) => {
    if (!x || typeof x.type !== 'string' || t.isFunction(x)) return;
    if (t.isIdentifier(x) && !(t.isMemberExpression(parent) && key === 'property' && !parent.computed)) names.add(x.name);
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) v.forEach((e) => walk(e, x, k));
      else walk(v, x, k);
    }
  };
  walk(value, null, '');
  for (const name of names) {
    const def = definitionBefore(stmt, name);
    if (!def) continue;
    const r = resolveFetch(def.init, def.stmt, loop, depth + 1);
    if (r) return { ...r, opcode: t.isIdentifier(value, { name }) ? r.opcode : substitute(neutral(value), name, r.opcode) };
  }
  return null;
}

// ── 分发 ──

/** 循环体里「直接」的语句（进块、try 的块、标签；不进 if、内层循环、函数） */
function topStatements(body: NodePath): NodePath<t.Statement>[] {
  const out: NodePath<t.Statement>[] = [];
  const visit = (p: NodePath) => {
    if (p.isBlockStatement()) for (const s of p.get('body')) visit(s);
    else if (p.isTryStatement()) visit(p.get('block'));
    else if (p.isLabeledStatement()) visit(p.get('body'));
    else if (p.isStatement()) out.push(p as NodePath<t.Statement>);
  };
  visit(body);
  return out;
}

function labelValue(n: t.Node | null | undefined): number | string {
  if (!n) return 'default';
  if (t.isNumericLiteral(n)) return n.value;
  if (t.isUnaryExpression(n, { operator: '-' }) && t.isNumericLiteral(n.argument)) return -n.argument.value;
  if (t.isStringLiteral(n)) return n.value;
  return text(n);
}

interface RawHandler {
  labels: (number | string)[];
  /**
   * 2026-12-07：判定（density、字符串 case 的比例）用的标签。if 树的 labels 改成了叶子实际处理的操作码，判定仍按改前的标签算
   * （按 === 分出的 else 分支保留整个区间），判定结果不变。只有 if 树给；其余分发和 labels 相同
   */
  gateLabels?: (number | string)[];
  node: t.Node;
  /** 处理代码：语句（switch、if 树）或函数（表） */
  stmts: NodePath[];
  fn: NodePath<t.Function> | null;
  stateParam: string | null;
}

function switchHandlers(sw: NodePath<t.SwitchStatement>): RawHandler[] {
  const out: RawHandler[] = [];
  let labels: (number | string)[] = [];
  let first: t.Node | null = null;
  for (const c of sw.get('cases')) {
    labels.push(labelValue(c.node.test));
    first ??= c.node;
    if (c.node.consequent.length === 0) continue;
    out.push({ labels, node: first, stmts: c.get('consequent'), fn: null, stateParam: null });
    labels = [];
    first = null;
  }
  return out;
}

/** if 树：对变量 v 和数字比较的 if，按条件把操作码范围分到两边，叶子是处理代码 */
function ifTreeHandlers(root: NodePath<t.IfStatement>, v: string): RawHandler[] {
  const out: RawHandler[] = [];
  const cmp = (test: t.Node): { op: string; n: number } | null => {
    if (!t.isBinaryExpression(test) || !['<', '<=', '>', '>=', '===', '=='].includes(test.operator)) return null;
    const flip: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '===': '===', '==': '==' };
    if (t.isIdentifier(test.left, { name: v }) && t.isNumericLiteral(test.right)) return { op: test.operator, n: test.right.value };
    if (t.isIdentifier(test.right, { name: v }) && t.isNumericLiteral(test.left)) return { op: flip[test.operator], n: test.left.value };
    return null;
  };
  /**
   * 2026-12-07 用户（只修会误导结论的标签）：叶子实际处理的操作码 = [lo, hi] 去掉一路上按 === 比较过、走了 else 的值。
   * 原来 else 那边保留整个区间，瑞数每轮 23–25 个叶子标成「指令 84–87」，实际只处理 87（ob-recover-cf 的真值对照：
   * 13 轮和 vm-case 的 1326 个叶子各处理 1 个操作码），逐条记录按操作码也找不到这些分支。
   * 连续的一段写成 "a–b"；最外层上界不知道的那一段照原来的约定写它的起点
   */
  const exactLabels = (lo: number, hi: number, excl: number[]): (number | string)[] => {
    const res: (number | string)[] = [];
    const span = (a: number, b: number) => { if (a <= b) res.push(a === b ? a : a + '–' + b); };
    let from = lo;
    for (const x of [...new Set(excl)].filter((y) => y >= lo && y <= hi).sort((y, z) => y - z)) { span(from, x - 1); from = x + 1; }
    if (Number.isFinite(hi)) span(from, hi);
    else res.push(from);
    return res;
  };
  const visit = (p: NodePath, lo: number, hi: number, depth: number, excl: number[]) => {
    let s: NodePath = p;
    if (s.isBlockStatement() && s.node.body.length === 1) s = s.get('body')[0] as NodePath;
    const c = s.isIfStatement() ? cmp(s.node.test) : null;
    if (c && depth < 40) {
      const ifp = s as NodePath<t.IfStatement>;
      let a: [number, number], b: [number, number];
      switch (c.op) {
        case '<': a = [lo, Math.min(hi, c.n - 1)]; b = [Math.max(lo, c.n), hi]; break;
        case '<=': a = [lo, Math.min(hi, c.n)]; b = [Math.max(lo, c.n + 1), hi]; break;
        case '>': a = [Math.max(lo, c.n + 1), hi]; b = [lo, Math.min(hi, c.n)]; break;
        case '>=': a = [Math.max(lo, c.n), hi]; b = [lo, Math.min(hi, c.n - 1)]; break;
        default: a = [c.n, c.n]; b = [lo, hi];
      }
      const eq = c.op === '===' || c.op === '==';
      visit(ifp.get('consequent'), a[0], a[1], depth + 1, eq ? [] : excl);
      // === 走 else 的一边：比较过的这个值不在这一边
      if (ifp.node.alternate) visit(ifp.get('alternate') as unknown as NodePath, b[0], b[1], depth + 1, eq ? [...excl, c.n] : excl);
      return;
    }
    // 改前的标签（判定用，见 RawHandler.gateLabels）。最外层的上界不知道：比较的数里最大的那一段就是最后一个操作码
    const legacy: number | string = lo === hi || !Number.isFinite(hi) ? lo : lo + '–' + hi;
    const exact = exactLabels(lo, hi, excl);
    // 走不到的叶子（区间里的值都比较过了）：没有更准的写法，照旧
    out.push({ labels: exact.length ? exact : [legacy], gateLabels: [legacy], node: p.node, stmts: [p], fn: null, stateParam: null });
  };
  visit(root, 0, Infinity, 0, []);
  return out;
}

/** 表分发 H[op](state)：H 是函数组成的数组或对象字面量 */
function tableHandlers(call: NodePath<t.CallExpression>, stateBase: string | null): RawHandler[] | null {
  const callee = call.node.callee;
  if (!t.isMemberExpression(callee) || !callee.computed || !t.isIdentifier(callee.object)) return null;
  const b = call.scope.getBinding(callee.object.name);
  if (!b || !b.path.isVariableDeclarator() || b.constantViolations.length > 0) return null;
  const init = b.path.get('init') as unknown as NodePath;
  const stateIdx = stateBase === null ? -1 : call.node.arguments.findIndex((a) => keyOf(a) === stateBase);
  const out: RawHandler[] = [];
  const fnOf = (p: NodePath): NodePath<t.Function> | null => {
    if (p.isFunctionExpression() || p.isArrowFunctionExpression()) return p as NodePath<t.Function>;
    if (p.isIdentifier()) {
      const fb = p.scope.getBinding(p.node.name);
      if (fb?.path.isFunctionDeclaration()) return fb.path as NodePath<t.Function>;
    }
    return null;
  };
  const add = (p: NodePath, label: number | string) => {
    const fn = fnOf(p);
    if (!fn) return;
    const param = stateIdx >= 0 ? fn.node.params[stateIdx] : undefined;
    const body = fn.get('body') as unknown as NodePath;
    out.push({ labels: [label], node: fn.node, stmts: body.isBlockStatement() ? body.get('body') : [body], fn, stateParam: t.isIdentifier(param) ? param.name : null });
  };
  if (init.isArrayExpression()) init.get('elements').forEach((e, i) => { if (e.node) add(e as NodePath, i); });
  else if (init.isObjectExpression()) {
    for (const pr of init.get('properties')) {
      if (pr.isObjectProperty()) add(pr.get('value') as unknown as NodePath, labelValue(pr.node.key as t.Node));
      else if (pr.isObjectMethod()) {
        const fn = pr as unknown as NodePath<t.Function>;
        const param = stateIdx >= 0 ? pr.node.params[stateIdx] : undefined;
        out.push({ labels: [labelValue(pr.node.key as t.Node)], node: pr.node, stmts: pr.get('body').get('body'), fn, stateParam: t.isIdentifier(param) ? param.name : null });
      }
    }
  } else return null;
  return out;
}

// ── 处理代码的形状 ──

interface HandlerFacts {
  /** 取指那条流在处理代码里的直读次数（下标怎么写都算，和原来一样） */
  mainReads: number;
  /**
   * 另一条流的读取：另一个容器、指针自带 ++ 前进、是读不是写；直接写在分支里的，或经同层零参函数读的。按出现的先后。
   * 算不算操作数要等所有分支看完，在 evaluate 里定：分发够不够大、有没有解释器式的跳转、指针有没有被分支重新定位、
   * 容器有没有被写过、是不是取指那个容器换了个名字
   */
  otherReads: { programKey: string; pcKey: string; stream: string; helper: string | null; program: t.Node; pc: t.Node; helperNode: t.Node | null }[];
  /** 处理代码往里写的容器：X[…] = …、X[…] += …、X[…]++、X.push(…)/pop/shift/unshift/splice */
  writes: Set<string>;
  /**
   * 有没有解释器式的跳转：往回跳至少 2 格（pc -= k、pc += -k、pc = pc - k，k 不是常数或 ≥ 2），或跳到另一条流给的位置
   * （pc = 读取、pc += 读取：另一条流里带 ++ 的读取、取值函数的调用，或存了它们的临时变量）。只在分发够大时看（factsOf 的 level 不是 null）
   */
  vmJump: boolean;
  /**
   * 另一条流里接着上一条指令读的指针：这个分支读它之前没有重新定位过（先定位再读是按偏移查表，词法分析器逐字比关键字、码本解码是这样——ob-recover-41 的反例）。
   * 只在分发够大时看
   */
  carried: Set<string>;
  stackUses: Map<string, number>;
  /** 用字节码操作数当下标的容器：键 → 是否被写 */
  operandIndexed: Map<string, boolean>;
}

const STACK_METHODS = new Set(['push', 'pop', 'splice', 'shift', 'unshift']);

/** 遍历处理代码（不进入嵌套函数），对每个节点调用 fn（带父节点与所在属性名） */
function eachNode(h: RawHandler, fn: (x: any, parent: any, key: string, ancestors: any[]) => void): void {
  const walk = (x: any, parent: any, key: string, anc: any[]) => {
    if (!x || typeof x.type !== 'string') return;
    fn(x, parent, key, anc);
    if (t.isFunction(x)) return;
    const next = [...anc, x];
    for (const k of t.VISITOR_KEYS[x.type] ?? []) {
      const v = x[k];
      if (Array.isArray(v)) v.forEach((e) => walk(e, x, k, next));
      else walk(v, x, k, next);
    }
  };
  for (const s of h.stmts) walk(s.node, null, '', []);
}

/**
 * 另一条流的读取算操作数要求的最少处理分支数（evaluate）。混淆器的解释器指令多（瑞数 RS6 的 13 轮是 92–102 个分支）；
 * 按另一个数组读参数的手写程序——printf、事件回放、调度场解析器、数字顺序的控制流平坦化——按几十个符号分发
 * （2026-12-07 ob-recover-41 的 11 个能跑的反例都不超过 32 个分支）
 */
const DUAL_STREAM_MIN_HANDLERS = 64;

/**
 * 另一条流算操作数要求的最少「有解释器式跳转的分支」数。解释器的跳转指令不止一种（无条件、条件、往回）：瑞数 13 轮每轮 5–7 个；
 * 解码器跳过一段、退回重读头部，回放的循环结束往回跳，都只有一处（2026-12-07 ob-recover-cf 的反例）
 */
const DUAL_STREAM_MIN_JUMP_BRANCHES = 2;

/**
 * 读取自己把指针往前推：P[q++]、P[++q]、P.charCodeAt(q++)。只写 P[q] 的分不清是一条流还是按下标查表，不算；
 * -- 也不算：数组栈的出栈 S[--sp]、S[sp--] 是这个样子（2026-12-07 ob-recover-cf 的反例）
 */
function advances(r: ProgramRead): boolean {
  const i = t.isMemberExpression(r.node) ? r.node.property : t.isCallExpression(r.node) ? r.node.arguments[0] : null;
  return t.isUpdateExpression(i) && i.operator === '++';
}

/** 写进去的（a[i++] = …、a[i++] += …、a[i++]++）不是读取 */
const isWriteTarget = (parent: any, key: string): boolean => (t.isAssignmentExpression(parent) && key === 'left') || t.isUpdateExpression(parent);

/** 改动容器内容的方法 */
const WRITE_METHODS = new Set([...STACK_METHODS, 'set', 'fill', 'copyWithin', 'reverse', 'sort']);

/**
 * 容器（写成标识符的）在解释时被写过：X[…] = …、X[…]++、X.push(…)/pop/…/set/fill、Array.prototype.push.apply(X, …)，
 * 写在解释器循环里，或写在别的函数里——往下长的栈 function push(v){ S[--sp] = v } 带形参、不展开，出栈 S[sp++] 却是 ++（2026-12-07 ob-recover-cf 的反例）。
 * 解释器函数自己在循环之前写的不算：那是开头把字节码解码进数组（ops.push(…)、ops[i] = …），解释时照样只读；循环之前调一次的同层具名函数里写的也不算。
 * 字节码流在解释时只读。成员链（st.b）不在这里查，只看处理代码里的写（factsOf）
 */
function writtenInScope(key: string, level: Scope, loop: t.Node): boolean {
  if (!t.isValidIdentifier(key)) return false;
  const b = level.getBinding(key);
  if (!b) return false;
  return b.referencePaths.some((p) => {
    const m = p.parentPath;
    if (!m) return false;
    const fp = p.getFunctionParent();
    const levelNode = level.path.isProgram() ? null : level.path.node;
    if ((fp ? fp.node : null) === levelNode) {
      if (!p.findParent((q) => q.node === loop)) return false;
    } else {
      // 写在别的函数里：同层的具名函数只在解释器函数自己、循环之外被调用（循环前调一次 load() 解码），解释时不会写。
      // 别的情况（在循环里被引用、经别的函数调用、匿名函数）照算写入（ob-recover-cf 的反例）
      let top: NodePath | null = fp;
      while (top) { const up: NodePath | null = top.parentPath?.getFunctionParent() ?? null; if ((up ? up.node : null) === levelNode) break; top = up; }
      const fb = top && top.isFunctionDeclaration() && top.node.id ? level.getBinding(top.node.id.name) : null;
      if (fb && fb.constantViolations.length === 0 && fb.referencePaths.every((r) => ((r.getFunctionParent()?.node ?? null) === levelNode) && !r.findParent((q) => q.node === loop))) return false;
    }
    if (m.isMemberExpression() && m.node.object === p.node) {
      if (m.node.computed) return isWriteTarget(m.parent, m.parentKey as string);
      return WRITE_METHODS.has(memberName(m.node) ?? '') && t.isCallExpression(m.parent) && m.parent.callee === m.node;
    }
    if (m.isCallExpression() && p.listKey === 'arguments' && p.key === 0 && t.isMemberExpression(m.node.callee) && ['apply', 'call'].includes(memberName(m.node.callee) ?? '')) {
      return WRITE_METHODS.has(memberName(m.node.callee.object) ?? '');
    }
    return false;
  });
}

/**
 * 容器的来源：自己，加上沿 var a = b、a = b 往回追（最多 3 层）到的名字。两条流的来源有交集，就是同一个容器换了名字
 * （var c2 = code; var ops = c2、var cs = enc.c, ops = enc.c——ob-recover-cf 的反例）。
 * 解构出来的（var { c: code, o: ops } = blob）不追：两个名字取的是 blob 的不同部分；被赋值不止一次的名字（复用的临时变量）
 * 既不算来源也不往回追，不然会把它先后装过的不相干容器连在一起（ob-recover-cf 的反例）
 */
function rootsOf(key: string, level: Scope): Set<string> {
  const bindingOf = (k: string) => (t.isValidIdentifier(k) ? level.getBinding(k) : undefined);
  const reused = (k: string): boolean => {
    const b = bindingOf(k);
    return !!b && (b.path.isVariableDeclarator() && b.path.node.init ? 1 : 0) + (b.kind === 'param' ? 1 : 0) + b.constantViolations.length > 1;
  };
  const out = new Set([key]);
  let frontier = [key];
  for (let hop = 0; hop < 3 && frontier.length; hop++) {
    const next: string[] = [];
    for (const k of frontier) {
      const b = bindingOf(k);
      // 起点自己被赋值不止一次也照追它的赋值（var ops = code; … ops = code 还是同一个容器）；被复用的中间名字不追（加入时已排除）
      if (!b || (hop > 0 && reused(k))) continue;
      const from: (t.Node | null | undefined)[] = [];
      if (b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id, { name: k })) from.push(b.path.node.init);
      for (const v of b.constantViolations) if (v.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(v.node.left, { name: k })) from.push(v.node.right);
      for (const n of from) {
        const s = n ? keyOf(n) : null;
        if (s && !out.has(s) && !reused(s)) { out.add(s); next.push(s); }
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * 把指针重新定位的赋值，返回指针的键：q = …、q += x、q -= x（x 不是常数）。按常数步进的不算：q += 2、q -= 1、q = q + 2、q = (2 + q) | 0；q++、q-- 也不是赋值。
 * 瑞数每轮有两处：_$_d = 0、_$_d += _$_G（ob-recover-41 逐轮核过）
 */
function relocated(x: t.Node, sub: Map<string, string>): string | null {
  if (!t.isAssignmentExpression(x)) return null;
  const k = keyOf(x.left, sub);
  if (!k) return null;
  const v = x.right;
  const lit = (n: t.Node): boolean => t.isNumericLiteral(n) || (t.isUnaryExpression(n, { operator: '-' }) && t.isNumericLiteral(n.argument));
  if ((x.operator === '+=' || x.operator === '-=') && lit(v)) return null;
  // q = q ± 2、q = 2 + q，外面再套 | 0、>>> 0 的，也是按常数步进（ob-recover-cf）
  const step = (n: t.Node): boolean => (t.isBinaryExpression(n) && (n.operator === '|' || n.operator === '>>>') && t.isNumericLiteral(n.right, { value: 0 }) ? step(n.left)
    : t.isBinaryExpression(n) && (n.operator === '+' || n.operator === '-') && ((keyOf(n.left, sub) === k && lit(n.right)) || (n.operator === '+' && lit(n.left) && keyOf(n.right, sub) === k)));
  if (x.operator === '=' && step(v)) return null;
  return k;
}

/**
 * 2026-12-07 瑞数 RS6（docs/P47-RUISHU-ROUNDS-GAP-REPORT.md 3.3）：操作数藏在同层的零参函数里（function _$gZ(){ return _$as.charCodeAt(_$_d++); }）。
 * 处理代码里零实参调用的这种函数，它的字节码读取算这个分支的。要求它是取值函数：和解释器循环在同一个函数里声明（循环在顶层时是整个脚本）、
 * 没有形参、名字没被改写、函数体只有一句 return，读取就在 return 的值里（别的零参函数，比如做初始化的，不算——ob-recover-cf 的反例）。
 * 只展开一层：不进它里面的嵌套函数，它再调用的函数也不展开。每处调用各算一遍（调用两次就读两个操作数）
 */
function helperReads(h: RawHandler, level: Scope | null, accept?: (b: Binding) => boolean): { name: string; reads: ProgramRead[]; call: t.CallExpression }[] {
  const out: { name: string; reads: ProgramRead[]; call: t.CallExpression }[] = [];
  const cache = new Map<t.Node, ProgramRead[]>();
  const check = (p: NodePath<t.CallExpression>) => {
    const c = p.node;
    if (!t.isIdentifier(c.callee) || c.arguments.length !== 0) return;
    const b = p.scope.getBinding(c.callee.name);
    // accept：同一组的解释器认组长的同层取值函数（按绑定认，见 adoptLeadHelpers）；不给时只认这个解释器同层的
    if (!b || (accept ? !accept(b) : b.scope !== level) || b.constantViolations.length > 0 || !b.path.isFunctionDeclaration() || b.path.node.params.length !== 0) return;
    const body = b.path.node.body.body;
    const ret = body.length === 1 && t.isReturnStatement(body[0]) ? body[0].argument : null;
    if (!ret) return;
    let reads = cache.get(ret);
    if (!reads) {
      const got: ProgramRead[] = [];
      const walk = (x: any, parent: any, key: string) => {
        if (!x || typeof x.type !== 'string' || t.isFunction(x)) return;
        const r = readAt(x);
        if (r && !isWriteTarget(parent, key)) got.push(r);
        for (const k of t.VISITOR_KEYS[x.type] ?? []) { const v = x[k]; if (Array.isArray(v)) v.forEach((e) => walk(e, x, k)); else walk(v, x, k); }
      };
      walk(ret, null, '');
      cache.set(ret, reads = got);
    }
    if (reads.length) out.push({ name: c.callee.name, reads, call: c });
  };
  for (const s of h.stmts) {
    if (s.isCallExpression()) check(s as NodePath<t.CallExpression>);
    s.traverse({ Function(q: NodePath) { q.skip(); }, CallExpression(q: NodePath<t.CallExpression>) { check(q); } } as any);
  }
  return out;
}

/** LEVEL：解释器循环所在的作用域，用来找同层的取值函数；分发不够大（另一条流反正不算）时给 null，不展开 */
function factsOf(h: RawHandler, programKey: string, pcKey: string, sub: Map<string, string>, level: Scope | null): HandlerFacts {
  const f: HandlerFacts = { mainReads: 0, otherReads: [], writes: new Set(), vmJump: false, carried: new Set(), stackUses: new Map(), operandIndexed: new Map() };
  const getters = level ? helperReads(h, level) : [];
  // 操作数：取指那条流在分支里的直读（和原来一样）；另一条流（双流解释器，瑞数 RS6）见 HandlerFacts.otherReads
  const take = (r: ProgramRead, written: boolean, helper: string | null, helperNode: t.Node | null = null): void => {
    if (r.programKey === programKey) {
      // 取指的容器只认分支里用取指的指针直读。经函数读的不算：peek()、next()、u8() 是词法分析、二进制解码的读取接口；
      // 同一个容器换个指针读（s.charCodeAt(j++) 向前看）也不是另一条流（2026-12-07 ob-recover-41 的反例）
      if (r.pcKey === pcKey && !helper) f.mainReads++;
      return;
    }
    if (!written && advances(r)) f.otherReads.push({ programKey: r.programKey, pcKey: r.pcKey, stream: r.programKey + '[' + r.pcKey + ']', helper, program: r.program, pc: r.pc, helperNode });
  };
  // 直接存了操作数的临时变量（a = C[pc++]）
  const operandTemps = new Set<string>();
  eachNode(h, (x) => {
    const own = (r: ProgramRead | null) => !!r && r.programKey === programKey && r.pcKey === pcKey;
    if (t.isVariableDeclarator(x) && t.isIdentifier(x.id) && x.init && own(readAt(x.init, sub))) operandTemps.add(x.id.name);
    if (t.isAssignmentExpression(x, { operator: '=' }) && t.isIdentifier(x.left) && own(readAt(x.right, sub))) operandTemps.add(x.left.name);
  });
  const isOperand = (p: t.Node): boolean => readAt(p, sub)?.programKey === programKey || (t.isIdentifier(p) && operandTemps.has(p.name));
  // 另一条流给的数（看解释器式的跳转用）：另一条流里指针自带 ++ 的读取、取值函数的调用，和存了它们的临时变量。
  // 取指那条流读出的长度不算：pos += buf[pos++] 是解码器跳过负载（2026-12-07 ob-recover-cf 的反例）
  // 取值函数读的是取指那条流（u8()、peek()）时，它给的数也不算：那是解码器读长度（ob-recover-41 的反例）
  const getterCalls = new Set<t.Node>(getters.filter((g) => g.reads.some((r) => r.programKey !== programKey && advances(r))).map((g) => g.call));
  const dataTemps = new Set<string>();
  const fromData = (v: t.Node): boolean => {
    let hit = false;
    const walk = (y: any) => {
      if (hit || !y || typeof y.type !== 'string' || t.isFunction(y)) return;
      const r = readAt(y, sub);
      if ((r && r.programKey !== programKey && advances(r)) || getterCalls.has(y) || (t.isIdentifier(y) && dataTemps.has(y.name))) { hit = true; return; }
      for (const k of t.VISITOR_KEYS[y.type] ?? []) { const c = y[k]; if (Array.isArray(c)) c.forEach(walk); else walk(c); }
    };
    walk(v);
    return hit;
  };
  if (level) {
    for (let round = 0; round < 2; round++) {
      eachNode(h, (x) => {
        if (t.isVariableDeclarator(x) && t.isIdentifier(x.id) && x.init && fromData(x.init)) dataTemps.add(x.id.name);
        if (t.isAssignmentExpression(x, { operator: '=' }) && t.isIdentifier(x.left) && keyOf(x.left, sub) !== pcKey && fromData(x.right)) dataTemps.add(x.left.name);
      });
    }
  }
  eachNode(h, (x, parent, key) => {
    if (t.isFunction(x) && x !== h.fn?.node) return;
    const r = readAt(x, sub);
    if (r) take(r, isWriteTarget(parent, key), null);
    // 解释器式的跳转：往回跳至少 2 格，或跳到另一条流给的位置。跳到末尾（i = n）、跳到另一个游标（i = j）不算——回放、打印、词法分析都这样（ob-recover-41 的反例）；
    // 退一格（pc--、pc -= 1）也不算，那是词法分析器、解码器把多读的一个字符退回去（ob-recover-41、ob-recover-cf 的反例）。瑞数的跳转都是 _$cv += -k，k ≥ 5
    if (level && t.isAssignmentExpression(x) && keyOf(x.left, sub) === pcKey) {
      const v = x.right;
      const far = (n: t.Node): boolean => !(t.isNumericLiteral(n) && n.value < 2);
      const back = (x.operator === '-=' && far(v)) || (x.operator === '+=' && t.isUnaryExpression(v, { operator: '-' }) && far(v.argument))
        || (x.operator === '=' && t.isBinaryExpression(v, { operator: '-' }) && keyOf(v.left, sub) === pcKey && far(v.right));
      if (back || ((x.operator === '=' || x.operator === '+=') && fromData(v))) f.vmJump = true;
    }
    if (t.isMemberExpression(x) && x.computed && isWriteTarget(parent, key)) {
      const k = keyOf(x.object, sub);
      if (k) f.writes.add(k);
    }
    if (t.isCallExpression(x) && t.isMemberExpression(x.callee) && STACK_METHODS.has(memberName(x.callee) ?? '')) {
      const k = keyOf(x.callee.object, sub);
      if (k) f.writes.add(k);
      if (k && k !== programKey) f.stackUses.set(k, (f.stackUses.get(k) ?? 0) + 1);
    }
    if (t.isMemberExpression(x) && x.computed && isOperand(x.property)) {
      const k = keyOf(x.object, sub);
      if (k && k !== programKey) {
        const written = t.isAssignmentExpression(parent) && key === 'left';
        f.operandIndexed.set(k, (f.operandIndexed.get(k) ?? false) || written);
      }
    }
  });
  for (const { name, reads, call } of getters) for (const r of reads) take(r, false, name, call.callee);
  if (level) {
    // 每个指针在这个分支里最早一次重新定位在哪结束；读取（经取值函数的按调用处）在它之后开始的，是定位之后再读
    const relocEnd = new Map<string, number>();
    eachNode(h, (x) => { const k = relocated(x, sub); if (k) relocEnd.set(k, Math.min(relocEnd.get(k) ?? Infinity, x.end ?? 0)); });
    const carry = (pcKey: string, at: number | null | undefined): void => { if (!((relocEnd.get(pcKey) ?? Infinity) < (at ?? 0))) f.carried.add(pcKey); };
    eachNode(h, (x, parent, key) => {
      if (t.isFunction(x) && x !== h.fn?.node) return;
      const r = readAt(x, sub);
      if (r && r.programKey !== programKey && advances(r) && !isWriteTarget(parent, key)) carry(r.pcKey, x.start);
    });
    for (const g of getters) for (const r of g.reads) if (r.programKey !== programKey && advances(r)) carry(r.pcKey, g.call.start);
  }
  return f;
}

interface ClassifyCtx {
  programKey: string;
  pcKey: string;
  stackKey: string | null;
  registers: Set<string>;
  consts: Set<string>;
  sub: Map<string, string>;
  functionHandlers: boolean;
  /**
   * 2026-12-07 用户（读操作数分类）：这个分支经哪些同层零参取值函数读另一条流的操作数（瑞数的 _$gZ）。
   * 调用它们是读操作数，不是「调用」。判定用的类别传空集合（照改前的口径），见 evaluate
   */
  getters: Set<string>;
}

const ARITH = new Set(['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>']);
const COMPARE = new Set(['<', '>', '<=', '>=', '==', '===', '!=', '!==', 'in', 'instanceof']);

function classify(h: RawHandler, ctx: ClassifyCtx): { kind: VmOpKind; detail: string; detailNode?: t.Node } {
  const { sub } = ctx;
  const isStackExpr = (x: any): boolean => {
    if (!ctx.stackKey || !x) return false;
    if (t.isCallExpression(x) && t.isMemberExpression(x.callee) && keyOf(x.callee.object, sub) === ctx.stackKey && ['pop', 'shift', 'splice'].includes(memberName(x.callee) ?? '')) return true;
    if (t.isMemberExpression(x) && x.computed && keyOf(x.object, sub) === ctx.stackKey) return true;
    return false;
  };
  const isRegRead = (y: any): boolean => t.isMemberExpression(y) && y.computed && ctx.registers.has(keyOf(y.object, sub) ?? '');
  // 从栈上（或寄存器里）取出的值存进的临时变量（按出现顺序传递：b = s.pop(); a = b）
  const temps = new Set<string>();
  const fromStack = (x: any): boolean => {
    let hit = false;
    const walk = (y: any) => {
      if (hit || !y || typeof y.type !== 'string' || t.isFunction(y)) return;
      if (isStackExpr(y) || isRegRead(y) || (t.isIdentifier(y) && temps.has(y.name))) { hit = true; return; }
      for (const k of t.VISITOR_KEYS[y.type] ?? []) { const v = y[k]; if (Array.isArray(v)) v.forEach(walk); else walk(v); }
    };
    walk(x);
    return hit;
  };
  for (let round = 0; round < 2; round++) {
    eachNode(h, (x) => {
      if (t.isVariableDeclarator(x) && t.isIdentifier(x.id) && x.init && fromStack(x.init)) temps.add(x.id.name);
      if (t.isAssignmentExpression(x) && t.isIdentifier(x.left) && fromStack(x.right)) temps.add(x.left.name);
    });
  }
  const isValue = (x: any): boolean => fromStack(x);
  // 经同层取值函数读操作数（_$gZ()）：不算调用；分支没做别的事就归「读操作数」，压进栈的算「压入常量（字节码里的数）」
  const isGetterCall = (x: any): boolean => t.isCallExpression(x) && t.isIdentifier(x.callee) && ctx.getters.has(x.callee.name) && x.arguments.length === 0;
  // 下标里有取值调用（input[next()]）：和下标里直接读字节码（input[code[pc++]]）一样，是按操作数读变量表
  const hasGetterCall = (y: any): boolean => {
    if (!ctx.getters.size) return false;
    let hit = false;
    const walk = (z: any) => {
      if (hit || !z || typeof z.type !== 'string' || t.isFunction(z)) return;
      if (isGetterCall(z)) { hit = true; return; }
      for (const k of t.VISITOR_KEYS[z.type] ?? []) { const v = z[k]; if (Array.isArray(v)) v.forEach(walk); else walk(v); }
    };
    walk(y);
    return hit;
  };
  let operandRead = false;
  let ret = false, thr = false, tryS = false, closure = false;
  let jump: 'cond' | 'plain' | null = null;
  let call: string | null = null, nw = false;
  let loadNode: t.Node | null = null;
  let setProp = false, getProp = false, store = false, load: string | null = null, pushConst: string | null = null, alloc = false;
  let arith: string | null = null, compare: string | null = null, unary: string | null = null;
  let stackOps = 0;
  eachNode(h, (x, parent, key, anc) => {
    if (t.isFunction(x) && x !== h.fn?.node) { closure = true; return; }
    if (t.isReturnStatement(x) && (!ctx.functionHandlers || x.argument)) ret = true;
    if (t.isThrowStatement(x)) thr = true;
    if (t.isTryStatement(x)) tryS = true;
    if (t.isAssignmentExpression(x) && keyOf(x.left, sub) === ctx.pcKey && !(x.operator === '+=' && t.isNumericLiteral(x.right))) {
      const cond = t.isConditionalExpression(x.right) || anc.some((a) => t.isIfStatement(a) || t.isConditionalExpression(a) || t.isLogicalExpression(a));
      jump = cond ? 'cond' : jump ?? 'plain';
    }
    if (isGetterCall(x)) operandRead = true;
    else if (t.isCallExpression(x)) {
      const name = memberName(x.callee);
      const objKey = t.isMemberExpression(x.callee) ? keyOf(x.callee.object, sub) : null;
      if (objKey === ctx.stackKey || objKey === ctx.programKey) stackOps++;
      else if (name === 'apply' || name === 'call') call ??= name;
      else if (t.isMemberExpression(x.callee) && keyOf(x.callee) === 'Reflect.apply') call ??= 'Reflect.apply';
      else if (t.isMemberExpression(x.callee) && keyOf(x.callee) === 'Reflect.construct') nw = true;
      else if (isValue(x.callee)) call ??= '栈上的函数';
      else if (!readAt(x, sub)) call ??= keyOf(x.callee) ?? text(x.callee).slice(0, 40);
    }
    if (t.isNewExpression(x)) nw = true;
    if (t.isAssignmentExpression(x) && t.isMemberExpression(x.left)) {
      const ok = keyOf(x.left.object, sub);
      if (ok && ctx.registers.has(ok) && x.left.computed) store = true;
      else if (isValue(x.left.object)) setProp = true;
    }
    if (t.isMemberExpression(x) && !(t.isAssignmentExpression(parent) && key === 'left') && !(t.isCallExpression(parent) && key === 'callee')) {
      const ok = keyOf(x.object, sub);
      if (x.computed && ok && ctx.registers.has(ok)) load ??= '寄存器';
      else if (x.computed && ok && ctx.consts.has(ok)) pushConst ??= '常量表';
      else if (isValue(x.object) && !isStackExpr(x)) getProp = true;
      else if (x.computed && ok && ok !== ctx.stackKey && ok !== ctx.programKey && !ctx.consts.has(ok) && (readsIn(x.property, sub).length + (t.isMemberExpression(x.property) && ctx.consts.has(keyOf((x.property as any).object, sub) ?? '') ? 1 : 0) > 0 || hasGetterCall(x.property))) { load ??= ok; loadNode ??= x.object; }
    }
    if (t.isBinaryExpression(x) && (isValue(x.left) || isValue(x.right))) {
      if (ARITH.has(x.operator)) arith ??= x.operator;
      else if (COMPARE.has(x.operator)) compare ??= x.operator;
    }
    if (t.isUnaryExpression(x) && isValue(x.argument)) unary ??= x.operator;
    if (t.isCallExpression(parent) && key === 'arguments' && t.isMemberExpression(parent.callee) && memberName(parent.callee) === 'push' && keyOf(parent.callee.object, sub) === ctx.stackKey) {
      if (t.isArrayExpression(x) || t.isObjectExpression(x)) alloc = true;
      else if (readAt(x, sub) || isGetterCall(x)) pushConst ??= '字节码里的数';
      else if (t.isLiteral(x) || t.isUnaryExpression(x, { operator: 'void' }) || t.isIdentifier(x, { name: 'undefined' })) pushConst ??= '字面量';
    }
  });
  if (ret) return { kind: 'return', detail: '' };
  if (thr) return { kind: 'throw', detail: '' };
  if (tryS) return { kind: 'try', detail: '' };
  if (jump === 'cond') return { kind: 'cond-jump', detail: '' };
  if (jump === 'plain') return { kind: 'jump', detail: '' };
  if (nw) return { kind: 'new', detail: '' };
  if (call) return { kind: 'call', detail: call };
  if (closure) return { kind: 'closure', detail: '' };
  if (setProp) return { kind: 'set-prop', detail: '' };
  if (getProp) return { kind: 'get-prop', detail: '' };
  if (arith) return { kind: 'arith', detail: arith };
  if (compare) return { kind: 'compare', detail: compare };
  if (unary) return { kind: 'unary', detail: unary };
  if (store) return { kind: 'store', detail: '' };
  if (alloc) return { kind: 'alloc', detail: '' };
  if (load) return { kind: 'load', detail: load, ...(loadNode && load !== '寄存器' ? { detailNode: loadNode } : {}) };
  if (pushConst) return { kind: 'push-const', detail: pushConst };
  if (stackOps > 0) return { kind: 'stack', detail: '' };
  // 只是把读到的操作数存进变量的才归「读操作数」；读了操作数又做了上面认不出的事（写属性、删属性……）的归「其他」
  if (operandRead && pureOperandReads(unwrapBlock(h.stmts.map((s) => s.node)), ctx.getters)) return { kind: 'operand', detail: '' };
  return { kind: 'other', detail: '' };
}

// ── 主入口 ──

function fnNameOf(fn: NodePath<t.Function> | null): string | null {
  if (!fn) return null;
  if ((t.isFunctionDeclaration(fn.node) || t.isFunctionExpression(fn.node)) && fn.node.id) return fn.node.id.name;
  const p = fn.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) return keyOf(p.node.left);
  if (p?.isObjectProperty()) return text(p.node.key as t.Node);
  return null;
}

/** 字节码是字面量（或解释器函数的参数、调用处传的是字面量变量）时的长度 */
function programLengthOf(read: ProgramRead, at: NodePath, fn: NodePath<t.Function> | null): number | null {
  return programLiteralOf(read, at, fn)?.length ?? null;
}

/**
 * 字节码的字面量（数组、字符串）：长度，和是不是一个个数字（数组的元素全是数字字面量，负数也算）。
 * 2026-12-07 京东 js_security_v3_main：每个解释器函数先 var b = _2xdwe 换个短名，再从自己的入口（var e = 5136）读全局的那一份字节码——
 * 沿 var x = y 这样的别名往回追，最多 3 层
 */
function programLiteralOf(read: ProgramRead, at: NodePath, fn: NodePath<t.Function> | null): { length: number; numeric: boolean } | null {
  const lit = (n: t.Node | null | undefined): { length: number; numeric: boolean } | null => (t.isArrayExpression(n)
    ? { length: n.elements.length, numeric: n.elements.length > 0 && n.elements.every((e) => t.isNumericLiteral(e) || (t.isUnaryExpression(e) && e.operator === '-' && t.isNumericLiteral(e.argument))) }
    : t.isStringLiteral(n) ? { length: n.value.length, numeric: false } : null);
  const ofIdentifier = (scope: NodePath, name: string, depth = 0): { length: number; numeric: boolean } | null => {
    const b = scope.scope.getBinding(name);
    if (!b) return null;
    if (b.path.isVariableDeclarator() && b.constantViolations.length === 0) {
      const init = b.path.node.init;
      return t.isIdentifier(init) && depth < 3 ? ofIdentifier(b.path as NodePath, init.name, depth + 1) : lit(init);
    }
    if (b.kind === 'param' && fn) {
      const idx = fn.node.params.findIndex((p) => t.isIdentifier(p, { name }));
      const fb = fn.isFunctionDeclaration() && fn.node.id ? fn.parentPath?.scope.getBinding(fn.node.id.name) : null;
      if (idx < 0 || !fb) return null;
      for (const ref of fb.referencePaths) {
        const c = ref.parentPath;
        if (!c?.isCallExpression() || c.node.callee !== ref.node) continue;
        const a = c.node.arguments[idx];
        const n = t.isIdentifier(a) ? ofIdentifier(c as NodePath, a.name) : lit(a as t.Node);
        if (n !== null) return n;
      }
    }
    return null;
  };
  if (t.isIdentifier(read.program)) return ofIdentifier(at, read.program.name);
  // 状态对象的属性：{ c: code, … } 里 c 的值
  const p = read.program;
  if (t.isMemberExpression(p) && t.isIdentifier(p.object)) {
    const b = at.scope.getBinding(p.object.name);
    const name = memberName(p);
    const init = b?.path.isVariableDeclarator() ? b.path.node.init : null;
    if (name && t.isObjectExpression(init)) {
      const prop = init.properties.find((q) => t.isObjectProperty(q) && !q.computed && (t.isIdentifier(q.key, { name }) || t.isStringLiteral(q.key, { value: name }))) as t.ObjectProperty | undefined;
      const v = prop?.value;
      if (t.isIdentifier(v)) return ofIdentifier(b!.path as NodePath, v.name);
      return lit(v as t.Node);
    }
  }
  return null;
}

/** 指令指针的初值是大于 0 的数字字面量（var e = 5136）：这个解释器从字节码的这里开始执行（几个函数共用一份字节码时各有各的入口） */
function entryOf(read: ProgramRead, at: NodePath): number | null {
  if (!t.isIdentifier(read.pc)) return null;
  const b = at.scope.getBinding(read.pc.name);
  const init = b?.path.isVariableDeclarator() ? b.path.node.init : null;
  return t.isNumericLiteral(init) && init.value > 0 ? init.value : null;
}

/**
 * 2026-12-08 用户（D）：字节码是 var P = T[数字] 取出来的（瑞数：var _$fN = _$bl[2]）——表 T 的绑定和这一格。
 * P 只在声明处赋值一次（之后没被改写）才算；T 按作用域绑定认，几个循环的 T 是同一个绑定才算同一组
 */
function tableSlotOf(read: ProgramRead, lp: NodePath<t.Loop>): { table: string; slot: number; binding: Binding } | null {
  if (!t.isIdentifier(read.program)) return null;
  const b = lp.scope.getBinding(read.program.name);
  if (!b || b.constantViolations.length > 0 || !b.path.isVariableDeclarator()) return null;
  const init = b.path.node.init;
  if (!t.isMemberExpression(init) || !init.computed || !t.isIdentifier(init.object) || !t.isNumericLiteral(init.property)) return null;
  const tb = b.path.scope.getBinding(init.object.name);
  return tb ? { table: init.object.name, slot: init.property.value, binding: tb } : null;
}

/** 指令指针的初值是解释器函数自己的参数（var pc = 参数）：从哪里开始执行由调用方给（瑞数 _$_Y(_$da, …) 里 var _$jR = _$da） */
function pcFromParam(read: ProgramRead, lp: NodePath<t.Loop>, fn: NodePath<t.Function> | null): boolean {
  if (!fn || !t.isIdentifier(read.pc)) return false;
  const b = lp.scope.getBinding(read.pc.name);
  if (!b || b.scope !== fn.scope || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.init)) return false;
  const pb = b.path.scope.getBinding(b.path.node.init.name);
  return !!pb && pb.kind === 'param' && pb.scope === fn.scope;
}

/** evaluate 留给 detectInterpreters 的：所在函数、字节码表的绑定、是不是门槛之外按同一组认的候选 */
const evalExtra = new WeakMap<VmInterpreter, {
  fn: NodePath<t.Function> | null; table: Binding | null; companion: boolean;
  /** 处理分支（带路径）、给它分类用的上下文、解释器循环所在的作用域（找同层取值函数） */
  raw: RawHandler[]; ctxOf: (h: RawHandler) => ClassifyCtx; level: Scope;
  /** 门槛用的计数：读操作数的分支、跳转分支 */
  operandHandlers: number; jumpHandlers: number;
}>();

/** 解释器函数名字的绑定：函数声明、var f = function…（名字没被改写过才认） */
function nameBindingOf(fn: NodePath<t.Function>): { name: string; binding: Binding | null; why: string | null } | null {
  const n = fn.node;
  let name: string | null = null, binding: Binding | undefined;
  if (t.isFunctionDeclaration(n) && n.id) { name = n.id.name; binding = fn.parentPath?.scope.getBinding(name); }
  else if (fn.parentPath?.isVariableDeclarator() && t.isIdentifier(fn.parentPath.node.id) && fn.parentPath.node.init === n) { name = fn.parentPath.node.id.name; binding = fn.parentPath.scope.getBinding(name); }
  if (!name) return null;
  if (!binding || (binding.path.node !== n && binding.path.node !== fn.parentPath?.node)) return { name, binding: null, why: '名字 ' + name + ' 绑定不到这个函数' };
  if (binding.constantViolations.length > 0) return { name, binding: null, why: '名字 ' + name + ' 被重新赋值或重复声明过' };
  return { name, binding, why: null };
}

/**
 * 2026-12-08 用户（D）：谁调用谁只认静态可证的。按名字的作用域绑定找调用：f(…)、f.call(…)、f.apply(…)；
 * 调用处算在包着它的最里面那个解释器函数名下（在它里面定义的内层函数里的，nested 另计）。
 * 名字当作值用的（传参、赋给别的变量）经那里的调用看不出来，写明；同一组里两边都找不到对方直接调用的，写「关系不明」
 */
function linkInterpreters(vms: VmInterpreter[]): void {
  const fnOf = (v: VmInterpreter) => evalExtra.get(v)?.fn ?? null;
  const label = (v: VmInterpreter) => v.fnName ?? '(匿名函数，第 ' + (v.fn?.start ?? 0) + ' 字符起)';
  // except：算「写在谁里面」时排除它自己，和同一个函数里的别的循环
  const innermost = (at: number, except: VmInterpreter | null): VmInterpreter | null => {
    let best: VmInterpreter | null = null;
    for (const v of vms) {
      if (v === except || (except && v.fn === except.fn) || !v.fn || v.fn.start == null || v.fn.end == null || at < v.fn.start || at >= v.fn.end) continue;
      if (!best || v.fn.start >= best.fn!.start!) best = v;
    }
    return best;
  };
  const calls = new Map<VmInterpreter, Map<VmInterpreter, { sites: number; nested: number }>>();
  for (const v of vms) {
    v.calls = []; v.calledBy = []; v.outsideCalls = 0; v.unclear = [];
    v.inside = v.fn && v.fn.start != null ? (() => { const o = innermost(v.fn.start, v); return o ? label(o) : null; })() : null;
  }
  for (const v of vms) {
    const fn = fnOf(v);
    if (!fn) continue;
    const nb = nameBindingOf(fn);
    if (!nb) { v.unclear!.push('函数没有名字，谁调用它关系不明'); continue; }
    if (!nb.binding) { v.unclear!.push(nb.why + '，谁调用它关系不明'); continue; }
    let asValue = 0;
    for (const ref of nb.binding.referencePaths) {
      const p = ref.parentPath;
      let call: NodePath | null = null;
      if (p?.isCallExpression() && p.node.callee === ref.node) call = p;
      else if (p?.isMemberExpression() && p.node.object === ref.node && (memberName(p.node) === 'call' || memberName(p.node) === 'apply')
        && p.parentPath?.isCallExpression() && p.parentPath.node.callee === p.node) call = p.parentPath;
      if (!call) { asValue++; continue; }
      const caller = innermost(call.node.start ?? -1, null);
      if (!caller) { v.outsideCalls!++; continue; }
      let m = calls.get(caller);
      if (!m) calls.set(caller, m = new Map());
      const e = m.get(v) ?? { sites: 0, nested: 0 };
      e.sites++;
      if (call.getFunctionParent()?.node !== caller.fn) e.nested++;
      m.set(v, e);
    }
    if (asValue) v.unclear!.push(nb.name + ' 另有 ' + asValue + ' 处被当作值用（传参、赋值），经那里的调用关系不明');
  }
  for (const [caller, m] of calls) for (const [callee, e] of m) {
    caller.calls!.push({ name: label(callee), sites: e.sites, nested: e.nested });
    if (callee !== caller) callee.calledBy!.push({ name: label(caller), sites: e.sites, nested: e.nested });
  }
  // 同一组（同一张字节码表）里两两看：哪边都没有对方的直接调用，写「关系不明」
  for (let i = 0; i < vms.length; i++) for (let j = i + 1; j < vms.length; j++) {
    const a = vms[i], b = vms[j];
    const ta = evalExtra.get(a)?.table, tb = evalExtra.get(b)?.table;
    if (!ta || ta !== tb) continue;
    if (calls.get(a)?.has(b) || calls.get(b)?.has(a)) continue;
    a.unclear!.push('和 ' + label(b) + '：两边的代码里都没有对方的直接调用，关系不明');
    b.unclear!.push('和 ' + label(a) + '：两边的代码里都没有对方的直接调用，关系不明');
  }
}

/** 控制流平坦化的顺序数组：来自 "…".split(…) 或全是字符串的数组 */
function looksLikeFlatteningOrder(read: ProgramRead, at: NodePath): boolean {
  if (!t.isIdentifier(read.program)) return false;
  const b = at.scope.getBinding(read.program.name);
  const init = b?.path.isVariableDeclarator() ? b.path.node.init : null;
  if (t.isCallExpression(init) && memberName(init.callee) === 'split') return true;
  if (t.isArrayExpression(init) && init.elements.length > 0 && init.elements.every((e) => t.isStringLiteral(e))) return true;
  return false;
}

const countedLoop = (n: any): boolean => n.type === 'WhileStatement' || n.type === 'ForStatement' || n.type === 'DoWhileStatement';

/**
 * 不建路径的快速预查（几 MB 的脚本完整遍历要一秒左右，还原视图每次生成都要跑）：有没有可能是解释器的循环——
 * 循环体里直接有 10 个 case 以上的 switch、两层以上对同一个变量比较数字的 if、或者调用「10 个以上函数组成的数组 / 对象字面量」里的成员
 */
function mightHaveInterpreter(ast: t.File): boolean {
  const tables = new Set<string>();
  walkNodes(ast, (n: any) => {
    if (!t.isVariableDeclarator(n) || !t.isIdentifier(n.id)) return;
    const init = n.init;
    const fns = t.isArrayExpression(init) ? init.elements.filter((e) => t.isFunction(e) || t.isIdentifier(e)).length
      : t.isObjectExpression(init) ? init.properties.filter((p) => t.isObjectMethod(p) || (t.isObjectProperty(p) && (t.isFunction(p.value) || t.isIdentifier(p.value)))).length : 0;
    if (fns >= 10) tables.add(n.id.name);
  });
  const tops = (b: t.Node, out: t.Node[]) => {
    if (t.isBlockStatement(b)) b.body.forEach((x) => tops(x, out));
    else if (t.isTryStatement(b)) tops(b.block, out);
    else if (t.isLabeledStatement(b)) tops(b.body, out);
    else out.push(b);
    return out;
  };
  const cmpVar = (x: t.Node | null | undefined): string | null => {
    const y = t.isBlockStatement(x) && x.body.length === 1 ? x.body[0] : x;
    if (!t.isIfStatement(y) || !t.isBinaryExpression(y.test)) return null;
    const { left, right } = y.test;
    return t.isIdentifier(left) && t.isNumericLiteral(right) ? left.name : t.isIdentifier(right) && t.isNumericLiteral(left) ? right.name : null;
  };
  // 表的下标像操作码：变量、按下标读、charCodeAt、位运算或算术（对象代理调用的键是字符串或解码调用，不算）
  const opcodeLike = (k: t.Node): boolean => t.isIdentifier(k) || (t.isMemberExpression(k) && k.computed) || t.isBinaryExpression(k)
    || (t.isCallExpression(k) && t.isMemberExpression(k.callee) && t.isIdentifier(k.callee.property) && /^(charCodeAt|codePointAt)$/.test(k.callee.property.name));
  const callsTable = (s: t.Node): boolean => {
    let hit = false;
    const walk = (x: any) => {
      if (hit || !x || typeof x.type !== 'string' || t.isFunction(x)) return;
      if (t.isCallExpression(x) && t.isMemberExpression(x.callee) && x.callee.computed && t.isIdentifier(x.callee.object) && tables.has(x.callee.object.name) && opcodeLike(x.callee.property)) { hit = true; return; }
      for (const k of t.VISITOR_KEYS[x.type] ?? []) { const v = x[k]; if (Array.isArray(v)) v.forEach(walk); else walk(v); }
    };
    walk(s);
    return hit;
  };
  return someNode(ast, (n: any) => {
    if (!countedLoop(n)) return false;
    for (const s of tops(n.body, [])) {
      // 字符串 case 是控制流平坦化，不算
      // 生成器状态机的 switch (ctx.prev = ctx.next) 也不算：取指不会是赋值
      if (t.isSwitchStatement(s) && s.cases.length >= 10 && !t.isAssignmentExpression(s.discriminant) && s.cases.filter((c) => t.isNumericLiteral(c.test) || t.isUnaryExpression(c.test)).length * 2 > s.cases.length) return true;
      if (t.isIfStatement(s)) { const v = cmpVar(s); if (v && (cmpVar(s.consequent) === v || cmpVar(s.alternate) === v)) return true; }
      if (tables.size && callsTable(s)) return true;
    }
    return false;
  });
}

export function detectInterpreters(ast: t.File): VmInterpreter[] {
  const out: VmInterpreter[] = [];
  if (!mightHaveInterpreter(ast)) return out;
  const seenFetch = new Set<t.Node>();
  traverseWhere(ast, countedLoop, {
    Loop(lp: NodePath<t.Loop>) {
      if (lp.isForInStatement() || lp.isForOfStatement()) return;
      const loop = lp.node;
      const body = lp.get('body') as unknown as NodePath;
      for (const s of topStatements(body)) {
        const cands: { kind: VmInterpreter['dispatch']; value: t.Node; stmt: NodePath<t.Statement>; build: (r: Resolved, stateBase: string | null) => RawHandler[] | null }[] = [];
        // 先用便宜的条件筛（3.4 MB 的脚本里有几千个循环）：switch 至少 10 个 case、if 的两边至少还有一层对同一个变量的比较、
        // 表分发的 H 是至少 10 个函数组成的字面量
        if (s.isSwitchStatement()) {
          const sw = s as NodePath<t.SwitchStatement>;
          if (sw.node.cases.length >= 10) cands.push({ kind: 'switch', value: sw.node.discriminant, stmt: s, build: () => switchHandlers(sw) });
        } else if (s.isIfStatement() && t.isBinaryExpression(s.node.test)) {
          const tst = s.node.test;
          const v = t.isIdentifier(tst.left) && t.isNumericLiteral(tst.right) ? tst.left : t.isIdentifier(tst.right) && t.isNumericLiteral(tst.left) ? tst.right : null;
          const nested = (b: t.Node | null | undefined): boolean => {
            const x = t.isBlockStatement(b) && b.body.length === 1 ? b.body[0] : b;
            return t.isIfStatement(x) && t.isBinaryExpression(x.test) && (t.isIdentifier(x.test.left, { name: v?.name }) || t.isIdentifier(x.test.right, { name: v?.name }));
          };
          if (v && (nested(s.node.consequent) || nested(s.node.alternate))) cands.push({ kind: 'if-tree', value: v, stmt: s, build: () => ifTreeHandlers(s as NodePath<t.IfStatement>, v.name) });
        }
        // 表分发：语句里（不进函数）callee 是 H[…] 的调用，H 绑定到函数组成的字面量
        let tableHit = false;
        const walk = (x: any) => {
          if (tableHit || !x || typeof x.type !== 'string' || t.isFunction(x) || (t.isLoop(x) && x !== s.node)) return;
          if (t.isCallExpression(x) && t.isMemberExpression(x.callee) && x.callee.computed && t.isIdentifier(x.callee.object)) {
            const b = lp.scope.getBinding(x.callee.object.name);
            const init = b?.path.isVariableDeclarator() ? b.path.node.init : null;
            const fns = t.isArrayExpression(init) ? init.elements.filter((e) => t.isFunction(e) || t.isIdentifier(e)).length
              : t.isObjectExpression(init) ? init.properties.filter((p) => t.isObjectMethod(p) || (t.isObjectProperty(p) && (t.isFunction(p.value) || t.isIdentifier(p.value)))).length : 0;
            if (fns >= 10) tableHit = true;
          }
          for (const k of t.VISITOR_KEYS[x.type] ?? []) { const v = x[k]; if (Array.isArray(v)) v.forEach(walk); else walk(v); }
        };
        walk(s.node);
        if (tableHit) s.traverse({
          Function(p: NodePath) { p.skip(); },
          Loop(p: NodePath) { p.skip(); },
          CallExpression(p: NodePath<t.CallExpression>) {
            const c = p.node.callee;
            if (t.isMemberExpression(c) && c.computed && t.isIdentifier(c.object)) cands.push({ kind: 'table', value: c.property, stmt: s, build: (_r, base) => tableHandlers(p, base) });
          },
        } as any);
        for (const cand of cands) {
          const r = resolveFetch(cand.value, cand.stmt, loop);
          if (!r || seenFetch.has(r.fetchStmt.node)) continue;
          if (looksLikeFlatteningOrder(r.read, r.fetchStmt)) continue;
          const pcBase = t.isMemberExpression(r.read.pc) ? keyOf(r.read.pc.object) : null;
          const progBase = t.isMemberExpression(r.read.program) ? keyOf(r.read.program.object) : null;
          const stateBase = cand.kind === 'table' && pcBase !== null && pcBase === progBase ? pcBase : null;
          const raw = cand.build(r, stateBase);
          if (!raw || raw.length < 10) continue;
          const vm = evaluate(cand.kind, raw, r, lp, stateBase);
          if (!vm) continue;
          // 同一组的候选：先占位，不记 seenFetch（最后没留下的，和原来一样什么都不算）
          if (!evalExtra.get(vm)!.companion) seenFetch.add(r.fetchStmt.node);
          out.push(vm);
        }
      }
    },
  } as any);
  return withFamilies(out);
}

/**
 * 2026-12-08 用户（D）：门槛之外按同一组认的候选，只在同一张字节码表（同一个绑定、另一格）里有过了门槛的解释器时留下，lead 写那个解释器；
 * 没有就去掉——没有过门槛的解释器的脚本，结果和原来一样。留下的再算静态可证的调用关系
 */
/**
 * 2026-12-08 用户（报告 8.10 第 3 条）：同一组的解释器（瑞数 _$_Y、_$$$）的分支调用组长 _$lG 的同层取值函数 _$gZ 读操作数
 * （_$gZ 读 _$as[_$_d]）。按绑定认：调用处的名字解析到组长那个取值函数（没被遮住、没被改写）才算。认到的：
 * 分支的 operands、operandFrom 加上，operandVia 写组长；分支类别按「调用取值函数是读操作数」重新归；依据第 3 条照实写。
 * 门槛在这之前已经判完，不受影响。返回组长名、取值函数名、这样读的分支数；一个都没有时 null
 */
function adoptLeadHelpers(v: VmInterpreter, lead: VmInterpreter): { owner: string; helpers: string[]; handlers: number } | null {
  const xl = evalExtra.get(lead)!, xv = evalExtra.get(v)!;
  const owner = lead.fnName ?? lead.program;
  // 组长的同层取值函数：绑定 → 名字、它读的那条流
  const helpers = new Map<Binding, { name: string; programKey: string }>();
  for (const h of lead.handlers) for (const o of h.operandFrom) {
    if (!o.helper) continue;
    const b = xl.level.getBinding(o.helper);
    const pk = keyOf(o.program);
    if (b && pk && !helpers.has(b)) helpers.set(b, { name: o.helper, programKey: pk });
  }
  if (!helpers.size) return null;
  const used = new Set<string>(), streams = new Set<string>();
  let n = 0;
  xv.raw.forEach((rh, i) => {
    const got = helperReads(rh, null, (b) => helpers.has(b));
    const from: VmHandler['operandFrom'] = [];
    for (const g of got) {
      const pk = [...helpers.values()].find((x) => x.name === g.name)?.programKey;
      for (const r of g.reads) {
        if (r.programKey !== pk || !advances(r)) continue;
        from.push({ stream: r.programKey + '[' + r.pcKey + ']', helper: g.name, program: r.program, pc: r.pc, helperNode: g.call.callee });
      }
    }
    if (!from.length) return;
    const vh = v.handlers[i];
    vh.operands += from.length;
    vh.operandFrom = [...vh.operandFrom, ...from];
    vh.operandVia = owner;
    const c = classify(rh, { ...xv.ctxOf(rh), getters: new Set(from.map((o) => o.helper!)) });
    vh.kind = c.kind; vh.detail = c.detail; vh.detailNode = c.detailNode ?? null;
    for (const o of from) { used.add(o.helper!); streams.add(o.stream); }
    n++;
  });
  if (!n) return null;
  // 类别计数、流、依据第 3 条（读操作数那条）跟着改
  const histogram: Partial<Record<VmOpKind, number>> = {};
  for (const h of v.handlers) histogram[h.kind] = (histogram[h.kind] ?? 0) + 1;
  v.histogram = histogram;
  for (const st of streams) if (!v.streams.includes(st)) v.streams.push(st);
  v.operandVia = [...used].map((helper) => ({ helper, owner }));
  // 依据第 1 条：取指那条之外另有操作数流时，和过了门槛的双流解释器一样写「取指 X / 操作数 Y」
  if (v.evidence[0]?.startsWith('取指 ') && !v.evidence[0].includes(' / 操作数 ')) v.evidence[0] = '取指 ' + v.streams[0] + ' / 操作数 ' + v.streams.slice(1).join('、');
  const line = n + ' 个分支经 ' + owner + ' 的同层 ' + [...used].join('、') + ' 从 ' + [...streams].join('、') + ' 读操作数';
  const at = v.evidence.findIndex((e) => / 个分支从字节码读操作数/.test(e));
  if (at >= 0) v.evidence[at] = xv.operandHandlers === 0 ? line : v.evidence[at] + '；另有 ' + line;
  else v.evidence.push(line);
  return { owner, helpers: [...used], handlers: n };
}

function withFamilies(all: VmInterpreter[]): VmInterpreter[] {
  const gated = all.filter((v) => !evalExtra.get(v)!.companion);
  // 同一处取指只算一次（候选没记 seenFetch，别的分发写法可能又认到它）
  const fetched = new Set<t.Node>(gated.map((v) => v.fetch));
  const out = all.filter((v) => {
    const x = evalExtra.get(v)!;
    if (!x.companion) return true;
    if (fetched.has(v.fetch)) return false;
    const lead = gated.find((g) => evalExtra.get(g)!.table === x.table && g.family!.slot !== v.family!.slot);
    if (!lead) return false;
    v.family!.lead = lead.fnName ?? lead.program;
    fetched.add(v.fetch);
    const via = adoptLeadHelpers(v, lead);
    const x2 = evalExtra.get(v)!;
    const where = '字节码取自 ' + v.family!.table + '[' + v.family!.slot + ']，指令指针的初值是函数的参数，和过了门槛的解释器用同一张表 ' + v.family!.table + '，按同一组认';
    v.evidence.push(via
      ? '单独看没过门槛（门槛只数直接读字节码、或经本函数同层取值函数读操作数的分支，这里的 ' + via.handlers + ' 个分支经外层 ' + via.owner + ' 的 ' + via.helpers.join('、') + ' 读，不算进去；' + x2.jumpHandlers + ' 个跳转）；' + where
      : '单独看没过门槛（' + x2.operandHandlers + ' 个分支从字节码读操作数、' + x2.jumpHandlers + ' 个跳转）；' + where);
    return true;
  });
  if (out.length > 1) linkInterpreters(out);
  return out;
}

function evaluate(kind: VmInterpreter['dispatch'], raw: RawHandler[], r: Resolved, lp: NodePath<t.Loop>, stateBase: string | null): VmInterpreter | null {
  const { programKey, pcKey } = r.read;
  // 字符串 case：控制流平坦化。判定用改前的标签（RawHandler.gateLabels：if 树叶子改成实际操作码之前的写法），判定结果不变
  const allLabels = raw.flatMap((h) => h.gateLabels ?? h.labels).filter((l) => l !== 'default');
  const strings = allLabels.filter((l) => typeof l === 'string' && !/^-?\d+–/.test(l) && !l.includes('…')).length;
  if (kind === 'switch' && strings > allLabels.length / 2) return null;
  const subOf = (h: RawHandler): Map<string, string> => {
    const m = new Map<string, string>();
    if (stateBase && h.stateParam) m.set(h.stateParam, stateBase);
    return m;
  };
  // 同层：解释器循环所在的函数（在顶层时是整个脚本）
  const level = lp.scope.getFunctionParent() ?? lp.scope.getProgramParent();
  const big = raw.length >= DUAL_STREAM_MIN_HANDLERS;
  const facts = raw.map((h) => factsOf(h, programKey, pcKey, subOf(h), big ? level : null));
  // 另一条流（双流解释器，瑞数 RS6）的读取算操作数，要满足：
  // - 分发够大（DUAL_STREAM_MIN_HANDLERS），而且至少 DUAL_STREAM_MIN_JUMP_BRANCHES 个分支有解释器式的跳转（HandlerFacts.vmJump）——解释的是带循环、分支的程序。
  //   瑞数的跳转都是 _$cv += -65 这样往回跳；画布回放、代码打印、数字顺序的平坦化只往前走，最多跳到末尾 i = n（ob-recover-cf、ob-recover-41 的反例）；
  // - 这条流的指针被某个分支重新定位过（relocated）：程序跳回去、调用、返回时，操作数也得跟着回去。
  //   只按顺序读一遍的旁表——解码器的字符串表、词法分析器的插值、回放的参数——指针只往前走（ob-recover-41 的反例）；
  //   而且至少有一处读取接着上一条指令留下的指针读（HandlerFacts.carried），处处先定位再读的是查表；
  // - 容器在处理代码里没被写过，解释时也没被写过（数组栈、缓冲区不是字节码流）；不是取指那个容器换了个名字（沿赋值往回追 3 层）。
  // 不满足时和原来一样，只认取指那条流
  const dual = big && facts.filter((f) => f.vmJump).length >= DUAL_STREAM_MIN_JUMP_BRANCHES;
  const moved = new Set<string>();
  if (dual) raw.forEach((h) => eachNode(h, (x) => { const k = relocated(x, subOf(h)); if (k) moved.add(k); }));
  const writtenTo = new Set(facts.flatMap((f) => [...f.writes]));
  const mainRoots = dual ? rootsOf(programKey, level) : new Set<string>();
  const streamOk = new Map<string, boolean>();
  const isStream = (key: string): boolean => {
    let ok = streamOk.get(key);
    if (ok === undefined) streamOk.set(key, ok = !writtenTo.has(key) && !writtenInScope(key, level, lp.node) && ![...rootsOf(key, level)].some((x) => mainRoots.has(x)));
    return ok;
  };
  // 有一处接着上一条指令读（HandlerFacts.carried），才是解释器的操作数流；处处先定位再读的是查表
  const carried = new Set(facts.flatMap((f) => [...f.carried]));
  const kept = facts.map((f) => (dual ? f.otherReads.filter((o) => moved.has(o.pcKey) && carried.has(o.pcKey) && isStream(o.programKey)) : []));
  // 每个分支从字节码读的操作数：取指那条流的，加上另一条流的
  const reads = facts.map((f, i) => f.mainReads + kept[i].length);
  // 操作数栈：push / pop 用得最多的那个
  const stackCount = new Map<string, number>();
  for (const f of facts) for (const k of f.stackUses.keys()) stackCount.set(k, (stackCount.get(k) ?? 0) + 1);
  let stackKey: string | null = null;
  for (const [k, n] of stackCount) if (n >= 2 && (!stackKey || n > stackCount.get(stackKey)!)) stackKey = k;
  const registers = new Set<string>(), consts = new Set<string>();
  const written = new Map<string, boolean>();
  for (const f of facts) for (const [k, w] of f.operandIndexed) written.set(k, (written.get(k) ?? false) || w);
  for (const [k, w] of written) if (k !== stackKey) (w ? registers : consts).add(k);
  const handlers: VmHandler[] = [];
  const histogram: Partial<Record<VmOpKind, number>> = {};
  // 判定（regHandlers、jumpHandlers 的门槛）用的类别：照改前的口径，取值函数的调用也算「调用」（2026-12-07 用户：classify 的类别
  // 喂进门槛，改了读操作数的分类之后判定必须不变）。只有经取值函数读操作数的分支（双流解释器）两种口径可能不同，才另算一次
  const gateKinds: VmOpKind[] = [];
  raw.forEach((h, i) => {
    const ctx: ClassifyCtx = { programKey, pcKey, stackKey, registers, consts, sub: subOf(h), functionHandlers: kind === 'table', getters: new Set() };
    const getters = new Set(kept[i].map((o) => o.helper).filter((x): x is string => !!x));
    const c = classify(h, getters.size ? { ...ctx, getters } : ctx);
    gateKinds.push(getters.size ? classify(h, ctx).kind : c.kind);
    histogram[c.kind] = (histogram[c.kind] ?? 0) + 1;
    const first = h.stmts[0]?.node, last = h.stmts[h.stmts.length - 1]?.node;
    handlers.push({ labels: h.labels, node: h.node, kind: c.kind, detail: c.detail, detailNode: c.detailNode ?? null, operands: reads[i],
      operandFrom: kept[i].map((o) => ({ stream: o.stream, helper: o.helper, program: o.program, pc: o.pc, helperNode: o.helperNode })), stateParam: h.stateParam,
      start: h.fn ? h.fn.node.start ?? null : first?.start ?? null, end: h.fn ? h.fn.node.end ?? null : last?.end ?? null, stmts: h.stmts.map((s) => s.node) });
  });
  const n = handlers.length;
  const operandHandlers = reads.filter((x) => x > 0).length;
  const stackHandlers = stackKey ? facts.filter((f) => f.stackUses.has(stackKey!)).length : 0;
  const regHandlers = gateKinds.filter((k) => k === 'load' || k === 'store').length;
  const jumpHandlers = gateKinds.filter((k) => k === 'jump' || k === 'cond-jump').length;
  const nums = allLabels.filter((l): l is number => typeof l === 'number');
  const density = kind === 'table' ? 1 : nums.length ? new Set(nums).size / (Math.max(...nums) - Math.min(...nums) + 1) : 0;
  const fn = lp.getFunctionParent() as NodePath<t.Function> | null;
  const literal = programLiteralOf(r.read, r.fetchStmt, fn);
  // 字节码是源码里写死的一长串数字（至少 256 个、至少是分支数的 8 倍）：按下标一个个取出来分发的就是字节码。
  // 2026-12-07 京东 js_security_v3_main：几十个解释器函数共用一份字节码和同一套操作码，每个函数的 switch 只放自己用到的那些
  // （case 1、2、5、7、11、14、18、23、32…），标签密度只有 0.11～0.26——这时不看密度，其余门槛照旧。
  // 控制流平坦化的顺序数组和分支数差不多长，查表的下标不是 pc++，都到不了这里
  const literalBytecode = !!literal && literal.numeric && literal.length >= Math.max(256, 8 * raw.length);
  const high = n >= 16 && operandHandlers >= 3 && (stackHandlers >= 4 || regHandlers >= 4) && jumpHandlers >= 1 && density >= 0.5;
  const medium = n >= 10 && operandHandlers >= 2 && (stackHandlers >= 3 || regHandlers >= 3 || jumpHandlers >= 1) && (density >= 0.3 || literalBytecode);
  // 2026-12-08 用户（D）：门槛不动。没过门槛的，满足四条先记成「同一组」的候选：字节码是「表[数字]」、指针初值是所在函数的参数、
  // 有跳转、编号密度 ≥0.3。detectInterpreters 里还要有过了门槛、字节码取自同一张表另一格的解释器才留下（没有过门槛的就一个都不留，fp-scan 不变）。
  // 瑞数第 0 格那个只跑一次的引导循环没有跳转，不算
  const slot = tableSlotOf(r.read, lp);
  const companion = !high && !medium && !!slot && jumpHandlers >= 1 && density >= 0.3 && pcFromParam(r.read, lp, fn);
  if (!high && !medium && !companion) return null;
  const programLength = literal?.length ?? null;
  // 字节码流：取指的那条在前，其余按用到它的分支数从多到少
  const main = programKey + '[' + pcKey + ']';
  const others = new Map<string, number>();
  for (const k of kept) for (const s of new Set(k.map((o) => o.stream))) others.set(s, (others.get(s) ?? 0) + 1);
  const second = [...others].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const helpersOf = (i: number): string[] => kept[i].flatMap((o) => (o.helper ? [o.helper] : []));
  const helperNames = [...new Set(facts.flatMap((_f, i) => helpersOf(i)))];
  const viaHelper = facts.filter((_f, i) => helpersOf(i).length > 0).length;
  const evidence = [
    second.length ? '取指 ' + main + ' / 操作数 ' + second.join('、') : '取指 ' + text(r.read.node),
    n + ' 个处理分支',
    operandHandlers + ' 个分支从字节码读操作数' + (viaHelper ? '（其中 ' + viaHelper + ' 个经同层零参函数 ' + helperNames.join('、') + ' 读）' : ''),
    ...(stackKey ? [stackHandlers + ' 个分支用操作数栈 ' + stackKey] : []),
    ...(regHandlers ? [regHandlers + ' 个分支读写寄存器'] : []),
    jumpHandlers + ' 个分支改写指令指针（跳转）',
    // 2026-12-07 指令 A2：源码里不是字面量（瑞数的字节码运行时才组装出来），写明，不留空
    ...(programLength === null ? ['字节码运行时组装，长度未知'] : []),
    ...(literal?.numeric ? ['字节码是源码里写死的 ' + literal.length + ' 个数字'] : []),
    ...(entryOf(r.read, r.fetchStmt) !== null ? ['从字节码的第 ' + entryOf(r.read, r.fetchStmt) + ' 个开始执行'] : []),
  ];
  let stackNode = stackKey ? findKeyNode(raw, stackKey, (h) => subOf(h)) : null;
  // 表分发：栈是状态对象的属性，显示时接在取指处的状态对象节点后面（改名后跟着变）
  if (!stackNode && stackKey && stateBase && stackKey.startsWith(stateBase + '.') && t.isMemberExpression(r.read.pc)) {
    stackNode = t.memberExpression(r.read.pc.object as t.Expression, t.identifier(stackKey.slice(stateBase.length + 1)));
  }
  const vm: VmInterpreter = {
    dispatch: kind,
    confidence: high ? 'high' : 'medium',
    fnName: fnNameOf(fn),
    fn: fn?.node ?? null,
    loop: lp.node,
    fetch: r.fetchStmt.node,
    pc: keyOf(r.read.pc) ?? text(r.read.pc),
    program: keyOf(r.read.program) ?? text(r.read.program),
    opcode: text(r.opcode),
    stack: stackKey,
    pcNode: r.read.pc,
    programNode: r.read.program,
    stackNode,
    stateBase,
    handlers,
    histogram,
    streams: [main, ...second],
    operandHelpers: helperNames,
    evidence,
    programLength,
    family: slot ? { table: slot.table, slot: slot.slot, lead: null } : null,
  };
  evalExtra.set(vm, { fn, table: slot?.binding ?? null, companion, raw, level,
    ctxOf: (h) => ({ programKey, pcKey, stackKey, registers, consts, sub: subOf(h), functionHandlers: kind === 'table', getters: new Set() }),
    operandHandlers, jumpHandlers });
  return vm;
}

/** 显示用：处理代码里写法等于 key 的第一个节点（表分发时取指处的状态对象没有对应节点，就不给） */
function findKeyNode(raw: RawHandler[], key: string, subOf: (h: RawHandler) => Map<string, string>): t.Node | null {
  for (const h of raw) {
    let hit: t.Node | null = null;
    const sub = subOf(h);
    if (sub.size) continue;
    eachNode(h, (x) => { if (!hit && (t.isIdentifier(x) || t.isMemberExpression(x)) && keyOf(x, sub) === key) hit = x; });
    if (hit) return hit;
  }
  return null;
}

// ── 说明文字 ──

/** 解释器那一行的说明；show 把节点写成右栏里显示的样子（改名之后） */
export function interpreterNote(vm: VmInterpreter, show: (n: t.Node) => string): string {
  const how = vm.dispatch === 'switch' ? 'switch 分发' : vm.dispatch === 'table' ? '处理函数表分发' : 'if 树分发';
  const top = kindCounts(vm).slice(0, 6).map(([k, v]) => k + ' ' + v).join('、');
  return 'JSVMP 解释器（' + how + '，' + vm.handlers.length + ' 个分支，' + (vm.confidence === 'high' ? '把握大' : '把握一般') + '）：指令指针 ' + show(vm.pcNode)
    + '，字节码 ' + show(vm.programNode) + (vm.programLength !== null ? '（' + vm.programLength + ' 项）' : '（运行时组装，长度未知）')
    + (vm.stackNode ? '，操作数栈 ' + show(vm.stackNode) : '')
    + '。分支类别按代码形状推测：' + top + '。不反编译；运行时记录见「虚拟机」页';
}

/**
 * 分支的语句（h.stmts：case 里的、if 树的叶子、处理函数体里的），只有一个块时展开。
 * 不用 h.node：switch 几个 case 共用一段时它是第一个 case，语句在最后一个 case 里（ob-recover-cf 的 P24）
 */
function branchStatements(h: VmHandler): t.Node[] {
  return unwrapBlock(h.stmts ?? []);
}

function unwrapBlock(list: t.Node[]): t.Node[] {
  return list.length === 1 && t.isBlockStatement(list[0]) ? list[0].body : list;
}

/** 「读操作数」的分支存进了哪些变量（显示用，见 pureOperandReads） */
function getterOnlyTargets(h: VmHandler): { targets: t.Identifier[]; plain: boolean } | null {
  if (h.kind !== 'operand') return null;
  return pureOperandReads(branchStatements(h), new Set((h.operandFrom ?? []).map((o) => o.helper).filter((x): x is string => !!x)));
}

/**
 * 2026-12-07（ob-recover-cf 审查 A2 标签）：分支只是把取值函数（helpers）读到的操作数存进变量时（瑞数每轮 7 个：_$_W = _$gZ()、
 * _$_G = _$gZ() * 55295 + _$gZ()），给出存进的变量；plain 表示每句右边就是一次取值调用。
 * 每一句都得是「变量 = 表达式」（或 var 声明、break、continue），表达式里只有取值函数调用、字面量和运算符。
 * classify 只把这样的分支归「读操作数」（ob-recover-cf 复核 163a179：x = rd(); env.key = x 这类读了操作数又做了别的事的，
 * 只写「读操作数」就藏掉了写属性、删属性，归「其他」）
 */
function pureOperandReads(stmts: t.Node[], helpers: Set<string>): { targets: t.Identifier[]; plain: boolean } | null {
  let calls = 0;
  const ok = (x: t.Node | null | undefined): boolean => {
    if (!x) return false;
    if (t.isCallExpression(x)) {
      if (!t.isIdentifier(x.callee) || !helpers.has(x.callee.name) || x.arguments.length) return false;
      calls++;
      return true;
    }
    if (t.isNumericLiteral(x) || t.isStringLiteral(x)) return true;
    if (t.isBinaryExpression(x)) return !t.isPrivateName(x.left) && ok(x.left) && ok(x.right);
    if (t.isUnaryExpression(x)) return ['-', '+', '~', '!'].includes(x.operator) && ok(x.argument);
    if (t.isParenthesizedExpression(x)) return ok(x.expression);
    return false;
  };
  const targets: t.Identifier[] = [];
  let plain = true;
  const assign = (left: t.Node, right: t.Node | null | undefined): boolean => {
    const before = calls;
    if (!t.isIdentifier(left) || !ok(right)) return false;
    if (!t.isCallExpression(right) || calls !== before + 1) plain = false;
    targets.push(left);
    return true;
  };
  for (const st of stmts) {
    if (t.isBreakStatement(st) || t.isContinueStatement(st)) { if (st.label) return null; continue; }
    if (t.isEmptyStatement(st)) continue;
    if (t.isVariableDeclaration(st)) { for (const d of st.declarations) if (!assign(d.id, d.init)) return null; continue; }
    // 箭头函数处理代码的表达式体：x => (r = rd())
    const ex = t.isExpressionStatement(st) ? st.expression : t.isExpression(st) ? st : null;
    if (!ex) return null;
    const list = t.isSequenceExpression(ex) ? ex.expressions : [ex];
    for (const e of list) if (!t.isAssignmentExpression(e, { operator: '=' }) || !assign(e.left, e.right)) return null;
  }
  return targets.length && calls ? { targets, plain } : null;
}

/** 逐条记录里写的分支类别：和 handlerNote、kindCounts 一个口径（读操作数的分类在 classify 里，2026-12-07） */
export function handlerKindText(h: VmHandler): string {
  // 2026-12-08 用户（报告 8.10 第 3 条）：经同一组组长的取值函数读的，标「读操作数（经 _$gZ）」
  if (h.operandVia && h.kind === 'operand') return VM_KIND_TEXT.operand + '（经 ' + viaHelpers(h).join('、') + '）';
  return VM_KIND_TEXT[h.kind] + (h.detail ? ' ' + h.detail : '');
}

/** 分支经组长的哪些取值函数读操作数（原名） */
function viaHelpers(h: VmHandler): string[] {
  return [...new Set((h.operandFrom ?? []).map((o) => o.helper).filter((x): x is string => !!x))];
}

/** 分支类别的计数（显示用，多的在前） */
export function kindCounts(vm: Pick<VmInterpreter, 'handlers' | 'histogram'>): [string, number][] {
  return Object.entries(vm.histogram).map(([k, n]) => [VM_KIND_TEXT[k as VmOpKind], n ?? 0] as [string, number]).sort((a, b) => b[1] - a[1]);
}

export function handlerNote(h: VmHandler, show?: (n: t.Node) => string): string {
  const labels = h.labels.filter((l) => l !== 'default');
  const head = labels.length ? '指令 ' + labels.join('、') : '其余指令';
  const detail = h.detailNode && show ? show(h.detailNode) : h.detail;
  const kind = VM_KIND_TEXT[h.kind] + (detail ? '（' + detail + '）' : '');
  const from = h.operandFrom ?? [];
  if (!from.length) return head + '：' + kind + (h.operands ? '，读 ' + h.operands + ' 个操作数' : '');
  // 2026-12-07 指令 A2：操作数来自另一条流（瑞数 RS6）时写明来自哪条流、经哪个取值函数读。
  // 类别是「读操作数」时不再重复写类别：只是存进变量的写「读 N 个操作数存入 _$_W」
  const name = (n: t.Node | null, raw: string): string => (n && show ? show(n) : raw);
  const streams: string[] = [], helpers: string[] = [];
  for (const o of from) {
    const st = show ? show(o.program) + '[' + show(o.pc) + ']' : o.stream;
    if (!streams.includes(st)) streams.push(st);
    if (o.helper) { const hn = name(o.helperNode, o.helper); if (!helpers.includes(hn)) helpers.push(hn); }
  }
  const main = h.operands - from.length;
  const operand = h.kind === 'operand';
  const only = getterOnlyTargets(h);
  const into = only ? (only.plain ? '存入 ' : '，算出的值存入 ') + only.targets.map((id) => name(id, id.name)).join('、') : '';
  // 2026-12-08 用户（报告 8.10 第 3 条）：经同一组组长的同层取值函数读的（瑞数 _$_Y、_$$$ 经 _$lG 的 _$gZ）
  if (h.operandVia) {
    return head + '：读操作数（经 ' + helpers.join('、') + '）' + (operand ? '' : '，' + kind) + '，读 ' + h.operands + ' 个操作数' + into + '，'
      + (main ? main + ' 个来自取指那条流，' + from.length + ' 个' : '') + '来自 ' + streams.join('、') + '，' + helpers.join('、') + ' 是 ' + h.operandVia + ' 的同层取值函数';
  }
  return head + '：' + (operand ? '' : kind + '，') + '读 ' + h.operands + ' 个操作数' + into + '，' + (main ? main + ' 个来自取指那条流，' + from.length + ' 个' : '')
    + '来自 ' + streams.join('、') + (helpers.length ? '，经同层 ' + helpers.join('、') + ' 读取' : '');
}

// ── 返回值是解释器算的（vmReturnChain）──

/** vmReturnChain 的一步：函数的显示名和在原文里的起止 */
export interface VmChainStep {
  name: string;
  start: number;
  end: number;
}

/** 从起点函数到字节码解释器所在的函数：一路上每一步，和那个解释器 */
export interface VmReturnChain {
  steps: VmChainStep[];
  vm: VmInterpreter;
}

/** 方法定义的名字：X.prototype.m = function、X.m = function、{ m: function }、{ m() {} }、class 的 m() {} */
function methodNameOf(p: NodePath<t.Function>): string | null {
  const n = p.node;
  if (t.isObjectMethod(n) || t.isClassMethod(n)) return !n.computed && t.isIdentifier(n.key) ? n.key.name : t.isStringLiteral(n.key) ? n.key.value : null;
  const up = p.parentPath;
  if (up?.isObjectProperty() && up.node.value === n) { const k = up.node.key; return !up.node.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null; }
  if (up?.isAssignmentExpression() && up.node.right === n) return memberName(up.node.left);
  return null;
}

/**
 * 2026-12-07 用户报告（请求页四站实测，P1-4）：一种 SDK 的 sign(x) 是 return Promise.resolve(this.signSync(x))，signSync 是 return this.X(x)，
 * X 就是字节码解释器（for(;;) switch(b[e++]) {… case 23: return m.pop(); …}）——签名是解释器一条条执行字节码算出来的。
 * 从 fnStart 处的函数（起点正好在 fnStart 的；没有就取包着 fnStart 的最里层）出发，沿「return 一个调用」往下追，最多 4 层，追到解释器所在的函数就停。
 * 认得的写法：return f(…)（f 是函数声明，或只赋值一次、初值是函数的变量）；return this.m(…) / x.m(…)（同一份脚本里叫 m 的方法定义只有一个）；
 * 外面包着 await、X.resolve(…)、逗号表达式的最后一项、条件表达式和 && / || 的两边；在 try 里的 return 也算。名字不唯一、求不出来的调用不跟
 */
export function vmReturnChain(ast: t.File, fnStart: number, vms: VmInterpreter[] = detectInterpreters(ast)): VmReturnChain | null {
  const hostOf = new Map<t.Node, VmInterpreter>();
  for (const v of vms) if (v.fn && !hostOf.has(v.fn)) hostOf.set(v.fn, v);
  if (!hostOf.size) return null;
  const byMethod = new Map<string, NodePath<t.Function>[]>();
  let exact: NodePath<t.Function> | null = null;
  let inner: NodePath<t.Function> | null = null;
  traverse(ast as any, {
    Function(p: NodePath<t.Function>) {
      const { start, end } = p.node;
      if (start === fnStart && !exact) exact = p;
      else if (start != null && end != null && start <= fnStart && fnStart < end && (!inner || inner.node.start! < start)) inner = p;
      const m = methodNameOf(p);
      if (m) { const l = byMethod.get(m); if (l) l.push(p); else byMethod.set(m, [p]); }
    },
  } as any);
  const from = (exact ?? inner) as NodePath<t.Function> | null;
  if (!from) return null;

  // 这个函数自己（不进里面的函数）return 出去的调用
  const returnedCalls = (f: NodePath<t.Function>): t.CallExpression[] => {
    const out: t.CallExpression[] = [];
    const unwrap = (e: t.Node | null | undefined, depth = 0): void => {
      if (!e || depth > 8) return;
      if (t.isAwaitExpression(e) || t.isParenthesizedExpression(e)) { unwrap(t.isAwaitExpression(e) ? e.argument : e.expression, depth + 1); return; }
      if (t.isSequenceExpression(e)) { unwrap(e.expressions[e.expressions.length - 1], depth + 1); return; }
      if (t.isConditionalExpression(e)) { unwrap(e.consequent, depth + 1); unwrap(e.alternate, depth + 1); return; }
      if (t.isLogicalExpression(e)) { unwrap(e.left, depth + 1); unwrap(e.right, depth + 1); return; }
      if (t.isCallExpression(e)) {
        // Promise.resolve(x)：返回值就是 x 的
        if (t.isMemberExpression(e.callee) && memberName(e.callee) === 'resolve' && e.arguments.length === 1) { unwrap(e.arguments[0] as t.Node, depth + 1); return; }
        out.push(e);
      }
    };
    if (t.isArrowFunctionExpression(f.node) && !t.isBlockStatement(f.node.body)) unwrap(f.node.body);
    f.traverse({
      Function(p: NodePath) { p.skip(); },
      ReturnStatement(p: NodePath<t.ReturnStatement>) { unwrap(p.node.argument); },
    } as any);
    return out;
  };
  // 调用的是哪个函数
  const targetsOf = (c: t.CallExpression, f: NodePath<t.Function>): NodePath<t.Function>[] => {
    const callee = c.callee;
    if (t.isIdentifier(callee)) {
      const b = f.scope.getBinding(callee.name);
      if (!b) return [];
      if (b.path.isFunctionDeclaration()) return [b.path as NodePath<t.Function>];
      if (b.path.isVariableDeclarator() && b.constant) { const init = b.path.get('init') as unknown as NodePath; return init.isFunction() ? [init as NodePath<t.Function>] : []; }
      return [];
    }
    const m = t.isMemberExpression(callee) ? memberName(callee) : null;
    const defs = m ? byMethod.get(m) : undefined;
    return defs && defs.length === 1 ? defs : [];
  };

  const seen = new Set<t.Node>();
  const walk = (f: NodePath<t.Function>, path: VmChainStep[]): VmReturnChain | null => {
    if (seen.has(f.node)) return null;
    seen.add(f.node);
    const steps = [...path, { name: fnNameOf(f) ?? methodNameOf(f) ?? '(匿名函数)', start: f.node.start ?? 0, end: f.node.end ?? 0 }];
    const vm = hostOf.get(f.node);
    if (vm) return { steps, vm };
    if (steps.length > 4) return null;
    for (const c of returnedCalls(f)) for (const g of targetsOf(c, f)) { const r = walk(g, steps); if (r) return r; }
    return null;
  };
  return walk(from, []);
}
