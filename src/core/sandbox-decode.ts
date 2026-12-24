/**
 * T 行（2026-11-29）：在隔离沙箱里预先解码断点时还没执行到的调用。
 *
 * 断点命中时，页面只解码过已经执行的调用；还没执行到的代码里的解码调用没有运行时值，右栏只能保留原样。
 * 这里把脚本里的解码函数和它依赖的顶层代码（字符串数组、旋转数组的立即执行语句）单独切出来，
 * 在与页面隔离的沙箱里运行，算出这些调用的值。业务代码一行也不放进沙箱。
 *
 * 沙箱值不是页面这次运行亲自算出的，所以：
 *   - 只在切出的代码只引用这些顶层名字和确定性的内置函数时才运行（不碰 window、document、Date 等）；
 *     Math.random 不再按「代码里出现过」拒绝（2026-12-01 jianyu360：obfuscator.io 的 self-defending 把它写在解码函数里，
 *     只有代码被改过格式时才会走到），改为沙箱里一调用就抛错：算出的值不可能来自随机数；
 *   - 切出的代码按原文逐字运行（只在循环体开头插计数保护，不重排格式）：self-defending 会用 toString() 检查函数原文的格式，
 *     重排格式后会掉进它的死循环（Skill：web-protocol-recovery obfuscation-guide「Run the three surfaces verbatim」）；
 *   - 所有循环插入计数上限，反调试的死循环会抛错而不是卡住面板；
 *   - 调用方必须用运行时值核对（crossCheckSandbox）：同一调用点的沙箱值与页面缓存里读到的值逐一比较，
 *     至少一致 MIN_CROSS_CHECK 个、不一致 0 个，才信任这个解码函数的沙箱结果；
 *     页面里一个解码值也读不到时（2026-12-01 jianyu360：调用解码函数会重新赋值它自己，V8 一律按副作用拒绝），
 *     改用状态核对（buildSandboxCheck + stateDigestExpression）：同样的调用正序、倒序在两个全新实例里算出的值必须相同，
 *     并且断点处页面的字符串数组（只读地取摘要）与沙箱旋转后的数组完全相同；
 *   - 进入验证和替换时标为 manualSource: 'sandbox'，右栏单独标出。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { traverse } from './transforms/_common.js';
import { parseCode } from './parser.js';
import type { RuntimeValue } from './capture-types.js';
import { arrayTables, arrayTableReads, tableElementText, type ArrayTable, type TableRead } from './array-tables.js';
import { GLOBAL_IDIOM_NAMES, globalIdiomRefs } from './global-object-idiom.js';
import { rotatedTable } from './string-rotation.js';

/** 沙箱里允许引用的全局名字：只有确定性的内置对象与函数（没有 Date、Math.random 以外的随机源也不行——Math 整体放行，但运行时核对会兜底） */
export const SANDBOX_SAFE_GLOBALS = new Set([
  'undefined', 'NaN', 'Infinity',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'String', 'Number', 'Boolean', 'Array', 'Object', 'Math', 'JSON', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'atob', 'btoa', 'escape', 'unescape', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'Uint8Array', 'ArrayBuffer',
]);

/**
 * 循环计数上限（每个沙箱实例）：正常的解码与旋转远低于此；超过就当作死循环，抛错终止。
 * 2026-12-01 jianyu360：obfuscator.io 的旋转每一圈解码 10 次（每次约 600 次循环），543 项的数组最坏约 330 万次，原来的 500 万太紧
 */
export const SANDBOX_LOOP_LIMIT = 20_000_000;
/** 至少要有这么多个调用点的沙箱值与运行时值一致，才信任沙箱 */
export const MIN_CROSS_CHECK = 3;

export type SandboxRejectCode = 'parse-failed' | 'not-top-level' | 'unsafe-global' | 'eval-or-with';

export interface SandboxProgram {
  ok: true;
  /** 解码函数在顶层的名字（调用表达式用它） */
  rootName: string;
  /** 切出的顶层语句在原文里的区间（按原顺序） */
  statements: Array<{ start: number; end: number; kind: string; names: string[] }>;
  /** 插好循环保护、可以直接执行的程序文本（原文逐字，只在循环体开头多了计数保护） */
  program: string;
  /**
   * 取字符串数组的表达式（例如 C() 或 _0xarr）：页面与沙箱各算一次摘要（stateDigestExpression），相同才说明沙箱复现了页面此刻的数组。
   * 找不到唯一的字符串数组时为 null
   */
  stateExpr: string | null;
  /** 原脚本是 ES module 或顶层写了 "use strict"：沙箱里也按严格模式运行 */
  strict: boolean;
  /** 原脚本是 ES module：顶层 this 是 undefined */
  module: boolean;
  /** 2026-12-02：字符串数组和外层变量用的是页面断点此刻的值（planSandboxFromPage）；只能靠运行时值核对信任 */
  pageInputs?: { arrayFn: string; vars: string[]; arrayLength: number };
  /**
   * 2026-12-06 jianyu360 main-cabdead5.js（用户：「显示的是没有解密过的」）：ES module 顶层的名字不是页面的全局变量，没有暂停时从全局读不到解码函数。
   * 模块顶层声明、此后从不重新赋值的函数（模块一直引用着它，页面里一定还在）：按定义位置找到页面里的它，它的闭包就是模块作用域。
   * 解码函数自己多半会把自己换掉（OB 的写法），不能拿来定位。只在 module 为真时给出
   */
  scopeAnchors?: ScopeAnchor[];
}

/** 脚本顶层声明的一个函数：原文里的范围、函数对象的 length 与 name */
export interface ScopeAnchor { start: number; end: number; arity: number; names: string[] }
/** 最多给几个：页面里按源码文字逐个比，短的先比 */
const MAX_SCOPE_ANCHORS = 4;

/** 顶层声明、绑定此后从不重新赋值的函数（function f(){}、const f = function(){} / () => {}） */
function scopeAnchorsOf(body: NodePath<t.Statement>[], scope: any): ScopeAnchor[] {
  const out: ScopeAnchor[] = [];
  const add = (fn: t.Function, name: string): void => {
    const b = scope.getBinding(name);
    if (!b || b.constantViolations.length > 0 || fn.start == null || fn.end == null) return;
    let arity = 0;
    for (const p of fn.params) { if (t.isAssignmentPattern(p) || t.isRestElement(p)) break; arity++; }
    out.push({ start: fn.start, end: fn.end, arity, names: [name] });
  };
  for (const st of body) {
    const n = st.node;
    if (t.isFunctionDeclaration(n) && n.id) add(n, n.id.name);
    else if (t.isVariableDeclaration(n) && n.kind === 'const') {
      for (const d of n.declarations) if (t.isIdentifier(d.id) && (t.isFunctionExpression(d.init) || t.isArrowFunctionExpression(d.init)) && !(t.isFunctionExpression(d.init) && d.init.id)) add(d.init, d.id.name);
    }
  }
  return out.sort((a, b) => (a.end - a.start) - (b.end - b.start)).slice(0, MAX_SCOPE_ANCHORS);
}

export interface SandboxReject {
  ok: false;
  code: SandboxRejectCode;
  message: string;
}

interface StmtRefs {
  top: Set<string>;
  globals: Set<string>;
  /** globals 里其实有绑定的名字（所在函数的参数、外层函数的变量）→ 那个绑定 */
  bound: Map<string, any>;
  evalOrWith: boolean;
}

function refsOf(stmt: NodePath, programScope: any): StmtRefs {
  const inside = (p: NodePath | null | undefined): boolean => { for (let q: NodePath | null | undefined = p; q; q = q.parentPath) if (q.node === stmt.node) return true; return false; };
  const out: StmtRefs = { top: new Set(), globals: new Set(), bound: new Map(), evalOrWith: false };
  const special: NodePath[] = [];
  const visit = (p: NodePath): void => {
    const name = (p.node as t.Identifier).name;
    // 普通函数里的 arguments 是隐式的局部变量，作用域分析里没有它的绑定
    if (name === 'arguments' && p.getFunctionParent()) return;
    const b = p.scope.getBinding(name);
    if (!b) { if (GLOBAL_IDIOM_NAMES.has(name)) special.push(p); else out.globals.add(name); }
    // 切出的是函数体时：那个函数的参数、函数表达式自己的名字不是函数体里的声明，沙箱里没有
    else if (b.scope === programScope) { if (b.kind === 'param' || b.kind === 'local') { out.globals.add(name); out.bound.set(name, b); } else out.top.add(name); }
    // 2026-12-01：解码函数在函数体里（政采云：整段 OB 包在 (function(){…})() 里）时，外层函数的变量不在沙箱里，按外部引用处理
    else if (!inside(b.scope.path)) { out.globals.add(name); out.bound.set(name, b); }
  };
  stmt.traverse({
    ReferencedIdentifier(p: NodePath) {
      visit(p);
      // Math 整体放行（解码函数常用 Math.floor 等）。随机源（DeepSeek 复核问题 3）原来在这里按「代码里出现过 Math.random」拒绝；
      // 2026-12-01 jianyu360 起改为运行时拦截：沙箱里的 Math.random（包括 Math["ran"+"dom"]）一调用就抛错（buildSandboxEval），
      // 只出现在 self-defending 死循环分支里、正常解码根本不走到的写法不再连累整个解码函数
    },
    // 赋值目标里的标识符（x = …、x++）也算引用
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      if (t.isIdentifier(p.node.left)) visit(p.get('left') as unknown as NodePath);
    },
    UpdateExpression(p: NodePath<t.UpdateExpression>) {
      if (t.isIdentifier(p.node.argument)) visit(p.get('argument') as unknown as NodePath);
    },
    WithStatement() { out.evalOrWith = true; },
    CallExpression(p: NodePath<t.CallExpression>) {
      if (t.isIdentifier(p.node.callee, { name: 'eval' })) out.evalOrWith = true;
    },
  } as any);
  // 「取全局对象」写法里的 Function、window 不算页面环境（见 globalIdiomRefs）；其余的照旧。
  // 沙箱里读写都放行：写进去的只留在沙箱自己的全局对象里，算出的值与页面相同
  if (special.length > 0) {
    const ok = globalIdiomRefs(special, (k) => SANDBOX_SAFE_GLOBALS.has(k)).excused;
    for (const p of special) if (!ok.has(p.node)) out.globals.add((p.node as t.Identifier).name);
  }
  // 语句本身是函数声明时，它的名字不是引用
  return out;
}

function declaredNames(n: t.Statement): string[] {
  if (t.isFunctionDeclaration(n) && n.id) return [n.id.name];
  if (t.isVariableDeclaration(n)) return n.declarations.flatMap((d) => (t.isIdentifier(d.id) ? [d.id.name] : []));
  return [];
}

/** 旋转语句可能同时调用多个入口。只补同一作用域内的函数声明（可自替换），
 * 并反向检查每个新增函数都能到达正在旋转的表；只有自引用或互相引用不算。 */
function rotationSiblings(table: string, refs: StmtRefs, names: Set<string>, body: NodePath<t.Statement>[],
  owner: Map<string, number>, refsAt: (i: number) => StmtRefs): Set<number> | SandboxReject {
  const extra = new Set<number>();
  const pending = new Set([...refs.top].filter(n => !names.has(n)));
  if (!pending.size) return extra;
  const users = new Map<string, string[]>();
  const reject = (name: string): SandboxReject => ({ ok: false, code: 'unsafe-global',
    message: `不能证明旋转语句引用的 ${name} 只依赖同一张字符串表 ${table}` });
  // Set 迭代会访问新加的项，重复声明和依赖环不会造成无限递归。
  for (const name of pending) {
    const i = owner.get(name);
    if (i === undefined || !body[i].isFunctionDeclaration()) return reject(name);
    const binding = body[i].parentPath?.scope.getBinding(name);
    if (!binding || binding.path.node !== body[i].node || binding.constantViolations.some(v =>
      !v.isAssignmentExpression({ operator: '=' }) || !t.isFunction(v.node.right) || v.getFunctionParent()?.node !== body[i].node)) return reject(name);
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: 'eval-or-with', message: `旋转依赖 ${name} 里有 eval 或 with` };
    for (const g of r.globals) if (r.bound.has(g) || !SANDBOX_SAFE_GLOBALS.has(g)) {
      return { ok: false, code: 'unsafe-global', message: `旋转依赖 ${name} 引用了页面环境：${g}` };
    }
    if (!names.has(name)) {
      // 只写表、调用解码器而不返回结果的业务函数不是兄弟入口。嵌套函数的 return 不算。
      let returnsValue = false;
      body[i].traverse({
        Function(p) { p.skip(); },
        ReturnStatement(p) { if (p.node.argument) { returnsValue = true; p.stop(); } },
      });
      if (!returnsValue) return reject(name);
      extra.add(i);
    }
    for (const dep of r.top) {
      if (dep !== table) pending.add(dep);
      const list = users.get(dep) ?? [];
      list.push(name);
      users.set(dep, list);
    }
  }
  const linked = new Set([table]);
  for (const name of linked) for (const user of users.get(name) ?? []) linked.add(user);
  for (const name of pending) if (!linked.has(name)) return reject(name);
  return extra;
}

/**
 * 从脚本里切出解码函数 rootName 及其依赖：
 *   ①rootName 的顶层声明，以及它（传递地）引用到的顶层声明；
 *   ②只引用这些名字和安全内置函数的顶层表达式语句（例如旋转字符串数组的立即执行函数）。
 * 切出的代码引用了其他全局名字（window、document、Date……）时拒绝。
 */
/** 同一份源码的解析结果（只读使用）。断点时每个候选解码函数各做一次计划，大脚本（nhsa 3.4 MB）每次重新解析要几百毫秒 */
const parsedRecently: { source: string; ast: t.File }[] = [];
function parseCached(source: string): t.File {
  const hit = parsedRecently.find((x) => x.source === source);
  if (hit) return hit.ast;
  const ast = parseCode(source) as t.File;
  parsedRecently.unshift({ source, ast });
  if (parsedRecently.length > 2) parsedRecently.pop();
  return ast;
}

interface DecoderContainer {
  ok: true;
  programPath0: NodePath<t.Program>;
  body: NodePath<t.Statement>[];
  scope: any;
  strict: boolean;
  owner: Map<string, number>;
  rootIdx: number;
}

export function planSandboxProgram(source: string, rootName: string, at?: number): SandboxProgram | SandboxReject {
  const loc = locateDecoder(source, rootName, at);
  if (!loc.ok) return loc;
  const { programPath0, body, owner, rootIdx } = loc;
  const container = { strict: loc.strict };
  const programPath = { scope: loc.scope } as unknown as NodePath<t.Program>;
  return planFromContainer(source, rootName, programPath0, body, owner, rootIdx, container, programPath);
}

/** 解码函数所在的「程序」：脚本顶层，或（解码函数声明在函数体里时）按位置 at 找到的那个函数体 */
function locateDecoder(source: string, rootName: string, at?: number): DecoderContainer | SandboxReject {
  let ast: t.File;
  try {
    ast = parseCached(source);
  } catch (e: any) {
    return { ok: false, code: 'parse-failed', message: '脚本无法解析：' + String(e?.message ?? e) };
  }
  let prog: NodePath<t.Program> | null = null;
  traverse(ast, { Program(p: NodePath<t.Program>) { prog = p; p.stop(); } } as any);
  if (!prog) return { ok: false, code: 'parse-failed', message: '找不到程序节点' };
  const programPath0 = prog as NodePath<t.Program>;
  // 2026-12-01 政采云：解码函数声明在函数体里（整段 OB 包在 (function(){ … })() 里）。不在脚本顶层时，按解码函数的位置 at
  // 找到它所在的函数体，把那个函数体当作「程序」切出依赖（外层函数的变量算外部引用，照样拒绝）
  let container: { body: NodePath<t.Statement>[]; scope: any; strict: boolean } = {
    body: programPath0.get('body') as unknown as NodePath<t.Statement>[], scope: programPath0.scope,
    strict: programPath0.node.sourceType === 'module' || (programPath0.node.directives ?? []).some((d) => d.value.value === 'use strict'),
  };
  const ownerOf = (body: NodePath<t.Statement>[]) => { const m = new Map<string, number>(); body.forEach((s, i) => { for (const n of declaredNames(s.node)) if (!m.has(n)) m.set(n, i); }); return m; };
  let owner = ownerOf(container.body);
  if (!owner.has(rootName) && typeof at === 'number') {
    let found: NodePath | null = null;
    traverse(ast, {
      FunctionDeclaration(p: NodePath<t.FunctionDeclaration>) {
        if (found || p.node.id?.name !== rootName || p.node.start == null || p.node.end == null || at < p.node.start || at > p.node.end) return;
        found = p;
      },
    } as any);
    const decl = found as NodePath | null;
    const block = decl?.parentPath;
    if (decl && block?.isBlockStatement() && block.parentPath?.isFunction()) {
      const fnBlock = block as NodePath<t.BlockStatement>;
      const strictHere = (fnBlock.node.directives ?? []).some((d) => d.value.value === 'use strict')
        || !!fnBlock.findParent((q) => (q.isFunction() && t.isBlockStatement((q.node as any).body) && ((q.node as any).body.directives ?? []).some((d: t.Directive) => d.value.value === 'use strict')) || (q.isProgram() && container.strict));
      container = { body: fnBlock.get('body') as unknown as NodePath<t.Statement>[], scope: fnBlock.parentPath!.scope, strict: strictHere };
      owner = ownerOf(container.body);
    }
  }
  const rootIdx = owner.get(rootName);
  if (rootIdx === undefined) return { ok: false, code: 'not-top-level', message: `解码函数 ${rootName} 不是脚本顶层声明，也找不到它所在的函数体，沙箱里没法按名字调用它` };
  return { ok: true, programPath0, body: container.body, scope: container.scope, strict: container.strict, owner, rootIdx };
}

function planFromContainer(source: string, rootName: string, programPath0: NodePath<t.Program>, body: NodePath<t.Statement>[], owner: Map<string, number>, rootIdx: number,
  container: { strict: boolean }, programPath: NodePath<t.Program>): SandboxProgram | SandboxReject {

  const refs = new Map<number, StmtRefs>();
  const refsAt = (i: number): StmtRefs => {
    let r = refs.get(i);
    if (!r) { r = refsOf(body[i], programPath.scope); refs.set(i, r); }
    return r;
  };
  // ① 依赖闭包
  const closure = new Set<number>([rootIdx]);
  const queue = [rootIdx];
  while (queue.length > 0) {
    const i = queue.shift()!;
    for (const name of refsAt(i).top) {
      const j = owner.get(name);
      if (j !== undefined && !closure.has(j)) { closure.add(j); queue.push(j); }
    }
  }
  const closureNames = new Set<string>();
  for (const i of closure) for (const n of declaredNames(body[i].node)) closureNames.add(n);
  // 2026-12-06 同花顺 chameleon：解码函数读的是外层立即调用函数的参数，而参数是证明只读的数组表（array-tables.ts）：
  // 表的内容就是源码里那个数组字面量。切出的代码读到的项都是字面量或沙箱里有的内置对象时，在切出的代码前面照原样声明这张表
  const tableParams = new Map<string, t.Identifier>();
  for (const i of closure) {
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: 'eval-or-with', message: `解码函数依赖的代码里有 eval 或 with（第 ${body[i].node.loc?.start.line ?? '?'} 行），执行的代码未知` };
    const bad = [...r.globals].filter((g) => {
      if (SANDBOX_SAFE_GLOBALS.has(g)) return false;
      const b = r.bound.get(g);
      if (!b || b.kind !== 'param' || !t.isIdentifier(b.identifier)) return true;
      const prev = tableParams.get(g);
      if (prev && prev !== b.identifier) return true;
      tableParams.set(g, b.identifier);
      return false;
    });
    if (bad.length > 0) return { ok: false, code: 'unsafe-global', message: `解码函数依赖的代码引用了页面环境：${bad.slice(0, 5).join('、')}。沙箱里没有这些，算出的值不可信` };
  }
  let tablePrelude = '';
  if (tableParams.size > 0) {
    const tp = tableInputs(source, programPath0, [...closure].map((i) => ({ start: body[i].node.start!, end: body[i].node.end! })), tableParams);
    if (!tp.ok) return { ok: false, code: 'unsafe-global', message: `解码函数依赖的代码引用了页面环境：${tp.names.slice(0, 5).join('、')}${tp.why ? '（' + tp.why + '）' : ''}。沙箱里没有这些，算出的值不可信` };
    tablePrelude = tp.text;
  }
  // ② 只操作这些名字的顶层表达式语句（旋转数组等），而且只在解码代码这一段里找：
  // 从第一条依赖声明往后扫，过了最后一条依赖声明之后，遇到第一条既不是依赖、也不是这种语句的顶层语句，就是业务代码开始的地方，到此为止。
  // 否则业务代码里「只引用这些名字」的语句（例如 arr[0] = "X"，DeepSeek 复核问题 1）会被切进沙箱，算出页面断点时并不存在的状态。
  // 依赖声明之前的语句（例如页面配置 window.xxx = …）不在这一段里，跳过但不终止
  // 扩展闭包只为旋转服务。普通表达式仍按原来的名字和声明区间判断，避免把后面的业务调用带进来。
  const included = new Set(closure);
  const refsQualify = (r: StmtRefs): boolean => {
    if (r.evalOrWith || r.top.size === 0) return false;
    if (![...r.top].every((n) => closureNames.has(n))) return false;
    return [...r.globals].every((g) => SANDBOX_SAFE_GLOBALS.has(g));
  };
  const qualifyRotation = (expr: NodePath<t.Expression>, r: StmtRefs): boolean | SandboxReject => {
    let call: NodePath = expr;
    while (call.isUnaryExpression() || call.isParenthesizedExpression()) call = call.isUnaryExpression() ? call.get('argument') : call.get('expression');
    if (!call.isCallExpression()) return false;
    const table = rotatedTable(call);
    if (!table || table.scope !== programPath.scope || !closureNames.has(table.identifier.name)) return false;
    if (r.evalOrWith) return { ok: false, code: 'eval-or-with', message: '旋转字符串数组的代码里有 eval 或 with' };
    for (const g of r.globals) if (r.bound.has(g) || !SANDBOX_SAFE_GLOBALS.has(g)) {
      return { ok: false, code: 'unsafe-global', message: `旋转字符串数组的代码引用了页面环境：${g}` };
    }
    const add = rotationSiblings(table.identifier.name, r, closureNames, body, owner, refsAt);
    if (!(add instanceof Set)) return add;
    for (const i of add) included.add(i);
    return true;
  };
  // 2026-11-30 nhsa：旋转数组的立即执行函数与业务代码（webpack 启动代码）写在同一条逗号表达式里：
  // (function(arr, n){ …旋转… }(a4_0x3c18, 0xe0555)), !function(e){ …webpack… }(…)。整条语句引用了页面环境而被拒，
  // 旋转跟着丢了，沙箱用没旋转的数组算出的值全错（被运行时核对拦下，沙箱值作废）。逗号表达式改为逐项看：
  // 开头只碰解码函数与数组的几项算解码代码（单独切进沙箱，也只有这几项算「解码代码本身」），遇到第一项不满足的就是业务代码开始
  const partial: Array<{ start: number; end: number }> = [];
  const first = Math.min(...closure);
  const lastDecl = Math.max(...closure);
  // 2026-12-01 jianyu360：函数声明会提升，obfuscator.io 把旋转数组的立即执行函数写在字符串数组函数、解码函数的声明之前：
  // (function(n,x){const W=l,e=n();for(;[];)…})(C,862971); … function C(){…} … function l(n,x){…}。
  // 原来只从第一条依赖声明往后找，旋转丢了，沙箱用没旋转的数组。声明之前的语句只收「旋转」形状的：
  // 立即调用的函数表达式、实参里有依赖声明的名字、函数体里有循环（与 Skill 的 string_table_recover.js 相同）
  let rotationsOnly = false;
  for (let i = 0; i < body.length; i++) {
    if (included.has(i)) continue;
    const st = body[i];
    if (!st.isExpressionStatement()) {
      if (i <= lastDecl) continue;
      // 声明提升：最后一个已知依赖和旋转之间还可能有兄弟函数。越过它们只找确实转表的语句。
      if (st.isFunctionDeclaration()) { rotationsOnly = true; continue; }
      break;
    }
    const expr = st.get('expression');
    const sequence = expr.isSequenceExpression();
    const items = sequence ? expr.get('expressions') : [expr];
    let count = 0;
    for (const it of items) {
      const rotation = rotationLike(it.node, closureNames);
      if (!rotation && (i < first || rotationsOnly)) break;
      const r = sequence ? refsOf(it, programPath.scope) : refsAt(i);
      if (!refsQualify(r) || rotationsOnly) {
        if (!rotation) break;
        const ok = qualifyRotation(it, r);
        if (typeof ok !== 'boolean') return ok;
        if (!ok) break;
        // 共享表初始化之后，即使后面的普通调用只用了原来的名字，也不应切入沙箱。
        rotationsOnly = true;
      }
      count++;
    }
    if (count === items.length && (!sequence || (i >= first && !rotationsOnly))) included.add(i);
    else if (count) {
      for (const { node } of items.slice(0, count)) partial.push({ start: node.start!, end: node.end! });
      if (i >= first && count < items.length) break;
    } else if (i > lastDecl) break;
  }

  const order = [...included].sort((a, b) => a - b);
  const statements = [
    ...order.map((i) => ({ start: body[i].node.start!, end: body[i].node.end!, kind: body[i].node.type, names: declaredNames(body[i].node) })),
    ...partial.map((x) => ({ start: x.start, end: x.end, kind: 'SequenceExpressionItem', names: [] as string[] })),
  ].sort((a, b) => a.start - b.start);
  const text = tablePrelude + statements.map((s) => (s.kind === 'SequenceExpressionItem' ? '(' + source.slice(s.start, s.end) + ')' : source.slice(s.start, s.end))).join(';\n');
  const module = programPath0.node.sourceType === 'module';
  const strict = container.strict;
  // 解码函数声明在函数体里时 body 是那个函数体：模块作用域的函数要从程序顶层找
  const scopeAnchors = module ? scopeAnchorsOf(programPath0.get('body') as unknown as NodePath<t.Statement>[], programPath0.scope) : [];
  return { ok: true, rootName, statements, program: instrumentLoops(text), stateExpr: arrayStateExpr(body, closure), strict, module, ...(scopeAnchors.length ? { scopeAnchors } : {}) };
}

/**
 * 切出的代码读到的只读数组表（参数标识符 → 表）：每张表声明成与源码相同的数组。切出的代码（ranges）读到的项必须写得出来
 * （字面量、正则、沙箱里有的内置对象）；没读到的、写不出来的项（window、函数……）写成 void 0，下标不变。
 * 有读不出下标的读取（X[i]）时每一项都要写得出来
 */
function tableInputs(source: string, programPath0: NodePath<t.Program>, ranges: Array<{ start: number; end: number }>, params: Map<string, t.Identifier>):
  { ok: true; text: string } | { ok: false; names: string[]; why: string } {
  let tables: ArrayTable[];
  let reads: Map<t.Node, TableRead>;
  try { tables = arrayTables(programPath0); reads = arrayTableReads(programPath0); } catch { return { ok: false, names: [...params.keys()], why: '' }; }
  const inRanges = (n: t.Node): boolean => typeof n.start === 'number' && ranges.some((r) => n.start! >= r.start && n.start! < r.end);
  const decls: string[] = [];
  const missing: string[] = [];
  let why = '';
  for (const [name, id] of params) {
    const tb = tables.find((x) => x.param === id);
    if (!tb) { missing.push(name); continue; }
    const needed = new Set<number>();
    let every = false;
    for (const rp of tb.reads) {
      if (!inRanges(rp.node)) continue;
      const tr = reads.get(rp.node);
      if (tr) needed.add(tr.index);
      else every = true;
    }
    const items: string[] = [];
    let ok = true;
    for (let k = 0; k < tb.arr.elements.length && ok; k++) {
      const text = tableElementText(tb, k, source, (g) => SANDBOX_SAFE_GLOBALS.has(g));
      if (text !== null) items.push(text);
      else if (every || needed.has(k)) {
        ok = false;
        const e = tb.arr.elements[k];
        if (!why && e && e.start != null && e.end != null) why = name + '[' + k + '] 是 ' + source.slice(e.start, Math.min(e.end, e.start + 40));
      } else items.push('void 0');
    }
    if (ok) decls.push(name + '=[' + items.join(',') + ']');
    else missing.push(name);
  }
  if (missing.length) return { ok: false, names: missing, why };
  return { ok: true, text: 'var ' + decls.join(',') + ';\n' };
}

/**
 * 2026-12-02 政采云湖南站（o.alicdn.com …/common-lib/jquery.min.js）：字符串数组函数的数组字面量里夹着完整性校验
 * （typeof zQ===[]+[][[]]?'…':zQ()，zQ 用脚本自身的 toString 和 window 算出 zu），解码函数的 base64 循环又用到 zu。
 * 这段校验在沙箱里没法复现（切出的代码与原文不同、沙箱里没有 window），整套切出被拒（unsafe-global）。
 * 这时只切解码函数本身（和它调用的、能在沙箱里运行的辅助函数），它依赖的两样东西改用页面断点此刻的值：
 *   字符串数组函数 → 返回页面此刻（已经旋转好）的数组；外层的普通变量（如 zu）→ 页面此刻的值（只接受有限数字、字符串、布尔、null、undefined）。
 * 这些值读自页面、无法自证，所以只能靠与页面这次算出的值核对才信任（stateExpr 为 null，不做数组摘要核对）
 */
export interface SandboxPagePlan {
  ok: true;
  rootName: string;
  /** 解码函数直接调用的字符串数组函数 */
  arrayFn: string;
  /** 从页面读值的外层变量 */
  vars: string[];
  /** 切出的语句，加上旋转数组的语句（不执行，只用来认出「解码代码本身」里的调用、不补它们） */
  statements: SandboxProgram['statements'];
  /** 切出的程序原文（未插循环保护） */
  text: string;
  strict: boolean;
  module: boolean;
}

/** 字符串数组函数：无参函数声明，里面有至少 16 个字符串字面量的数组（允许夹几个别的元素），并把自己换成别的函数 */
function isArrayFunction(n: t.Node, name: string): boolean {
  if (!t.isFunctionDeclaration(n) || n.id?.name !== name || n.params.length !== 0) return false;
  let big = false;
  let selfAssign = false;
  t.traverseFast(n.body as any, (x: any) => {
    if (!big && t.isArrayExpression(x) && x.elements.filter((e) => t.isStringLiteral(e)).length >= 16) big = true;
    if (t.isAssignmentExpression(x) && t.isIdentifier(x.left, { name }) && t.isFunction(x.right)) selfAssign = true;
  });
  return big && selfAssign;
}

export function planSandboxFromPage(source: string, rootName: string, at?: number): SandboxPagePlan | SandboxReject {
  const loc = locateDecoder(source, rootName, at);
  if (!loc.ok) return loc;
  const { body, owner, rootIdx } = loc;
  const refs = new Map<number, StmtRefs>();
  const refsAt = (i: number): StmtRefs => { let r = refs.get(i); if (!r) { r = refsOf(body[i], loc.scope); refs.set(i, r); } return r; };
  const arrays = [...refsAt(rootIdx).top].filter((n) => { const j = owner.get(n); return j !== undefined && isArrayFunction(body[j].node, n); });
  if (arrays.length !== 1) return { ok: false, code: 'unsafe-global', message: `解码函数 ${rootName} 没有直接调用唯一的字符串数组函数，不能改用页面此刻的数组` };
  const arrayFn = arrays[0];
  const included = new Set<number>([rootIdx]);
  const vars = new Set<string>();
  const queue = [rootIdx];
  while (queue.length > 0) {
    const i = queue.shift()!;
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: 'eval-or-with', message: `解码函数依赖的代码里有 eval 或 with（第 ${body[i].node.loc?.start.line ?? '?'} 行），执行的代码未知` };
    const bad = [...r.globals].filter((g) => !SANDBOX_SAFE_GLOBALS.has(g));
    if (bad.length > 0) return { ok: false, code: 'unsafe-global', message: `解码函数本身引用了页面环境：${bad.slice(0, 5).join('、')}` };
    for (const name of r.top) {
      if (name === arrayFn || vars.has(name)) continue;
      const j = owner.get(name);
      if (j === undefined || included.has(j)) continue;
      const decl = body[j].node;
      if (t.isFunctionDeclaration(decl)) { included.add(j); queue.push(j); continue; }
      // 只声明、不带初值（或初值是字面量）的变量：用页面此刻的值
      const d = t.isVariableDeclaration(decl) ? decl.declarations.find((x) => t.isIdentifier(x.id, { name })) : undefined;
      if (d && (!d.init || t.isNumericLiteral(d.init) || t.isStringLiteral(d.init) || t.isBooleanLiteral(d.init) || t.isNullLiteral(d.init))) { vars.add(name); continue; }
      return { ok: false, code: 'unsafe-global', message: `解码函数依赖的 ${name} 既不是函数声明、也不是普通变量，不能改用页面此刻的值` };
    }
  }
  // 旋转数组的语句（实参里有字符串数组函数、函数体里有循环）：不执行，但其中的调用算「解码代码本身」，不补
  const arrNames = new Set([arrayFn]);
  const rotation: SandboxProgram['statements'] = [];
  body.forEach((st, i) => {
    if (included.has(i) || !st.isExpressionStatement()) return;
    const e = st.node.expression;
    const items = t.isSequenceExpression(e) ? e.expressions : [e];
    for (const it of items) if (rotationLike(it, arrNames)) rotation.push({ start: it.start!, end: it.end!, kind: 'RotationNotRun', names: [] });
  });
  const order = [...included].sort((a, b) => a - b);
  const statements = order.map((i) => ({ start: body[i].node.start!, end: body[i].node.end!, kind: body[i].node.type, names: declaredNames(body[i].node) }));
  const text = statements.map((x) => source.slice(x.start, x.end)).join(';\n');
  return {
    ok: true, rootName, arrayFn, vars: [...vars], statements: [...statements, ...rotation].sort((a, b) => a.start - b.start), text,
    strict: loc.strict, module: loc.programPath0.node.sourceType === 'module',
  };
}

/** 断点帧里读字符串数组（只读调用已经换成 return 数组 的数组函数；不是全由字符串组成就返回 null） */
export function pageArrayExpression(arrayFn: string): string {
  return '(function(a){if(!Array.isArray(a))return null;for(var i=0;i<a.length;i++)if(typeof a[i]!=="string")return null;return JSON.stringify(a)})(' + arrayFn + '())';
}
/** 断点帧里读一个外层变量：有限数字、字符串、布尔、null、undefined 才给值 */
export function pageVarExpression(name: string): string {
  return '(function(v){var t=typeof v;if(t==="number"&&!isFinite(v))return null;return t==="number"||t==="string"||t==="boolean"||v===null||t==="undefined"?JSON.stringify({t:t,v:t==="undefined"?null:v}):null})(' + name + ')';
}
export type PagePrimitive = string | number | boolean | null | undefined;

/** 用页面此刻的数组与变量值组装沙箱程序：数组函数换成返回这份数组，变量换成这些值；解码函数等原文逐字不变 */
export function bindPageInputs(pp: SandboxPagePlan, arr: string[], values: Record<string, PagePrimitive>): SandboxProgram {
  const lit = (v: PagePrimitive): string => (v === undefined ? 'void 0' : JSON.stringify(v));
  const prelude = (pp.vars.length ? 'var ' + pp.vars.map((v) => v + '=' + lit(values[v])).join(',') + ';\n' : '') +
    'var __ob_page_arr=' + JSON.stringify(arr) + ';\nfunction ' + pp.arrayFn + '(){return __ob_page_arr;}\n';
  return {
    ok: true, rootName: pp.rootName, statements: pp.statements, program: instrumentLoops(prelude + pp.text), stateExpr: null,
    strict: pp.strict, module: pp.module, pageInputs: { arrayFn: pp.arrayFn, vars: pp.vars, arrayLength: arr.length },
  };
}

/** 立即调用的函数表达式（可带 ! 等一元运算），实参里有 names 里的名字，函数体里有循环：旋转字符串数组的写法 */
function rotationLike(expr: t.Expression | null | undefined, names: Set<string>): boolean {
  let e: any = expr;
  while (e && (t.isUnaryExpression(e) || t.isParenthesizedExpression(e))) e = t.isUnaryExpression(e) ? e.argument : e.expression;
  if (!t.isCallExpression(e)) return false;
  const callee: any = e.callee;
  if (!t.isFunctionExpression(callee) && !t.isArrowFunctionExpression(callee)) return false;
  if (!e.arguments.some((a) => t.isIdentifier(a) && names.has(a.name))) return false;
  let loop = false;
  t.traverseFast(callee.body as any, (n: any) => { if (t.isLoop(n)) loop = true; });
  return loop;
}

/**
 * 依赖声明里唯一的字符串数组：自替换的数组函数（function C(){const n=[…];return C=function(){return n},C()}，jsjiami 的 _0x3a3a 同形）
 * 取 C()，顶层数组变量（var _0xarr=[…]）取变量名。至少 16 个字符串字面量才算；找到多个或没有就是 null（不做状态核对）
 */
function arrayStateExpr(body: NodePath<t.Statement>[], closure: Set<number>): string | null {
  const bigArray = (n: t.Node): boolean => {
    let big = false;
    t.traverseFast(n as any, (x: any) => { if (!big && t.isArrayExpression(x) && x.elements.filter((e) => t.isStringLiteral(e)).length >= 16) big = true; });
    return big;
  };
  const found: string[] = [];
  for (const i of closure) {
    const n = body[i].node;
    if (t.isFunctionDeclaration(n) && n.id && n.params.length === 0 && bigArray(n.body)) {
      const name = n.id.name;
      let selfAssign = false;
      t.traverseFast(n.body as any, (x: any) => { if (t.isAssignmentExpression(x) && t.isIdentifier(x.left, { name }) && t.isFunction(x.right)) selfAssign = true; });
      if (selfAssign) found.push(name + '()');
    } else if (t.isVariableDeclaration(n)) {
      for (const d of n.declarations) if (t.isIdentifier(d.id) && t.isArrayExpression(d.init) && bigArray(d.init)) found.push(d.id.name);
    }
  }
  return found.length === 1 ? found[0] : null;
}

/**
 * 字符串数组的摘要：页面里（断点处只读求值）和沙箱里用同一段代码算，相同才说明两边的数组逐项相同。
 * 只用 Array.isArray、Math.imul、charCodeAt 和局部变量：V8 的 throwOnSideEffect 允许；不是全由字符串组成的数组返回 null
 */
export const STATE_DIGEST_FN = 'function(a){if(!Array.isArray(a))return null;var h=0,g=7;for(var i=0;i<a.length;i++){var s=a[i];if(typeof s!=="string")return null;for(var j=0;j<s.length;j++){var c=s.charCodeAt(j);h=(Math.imul(h,31)+c)|0;g=(Math.imul(g,131)+c)|0}h=(Math.imul(h,31)+1)|0;g=(Math.imul(g,131)+1)|0}return a.length+":"+(h>>>0).toString(16)+":"+(g>>>0).toString(16)}';

/** 在断点帧里求值的摘要表达式 */
export function stateDigestExpression(stateExpr: string): string {
  return '(' + STATE_DIGEST_FN + ')(' + stateExpr + ')';
}

/**
 * 2026-12-02 3conline plugin-locate（用户在解码函数里下断点，第一次停下时旋转数组还没做完）：每一项字符串的 32 位哈希（36 进制）用逗号连起来，
 * 用来判断页面此刻的数组是不是沙箱旋转结果的循环移位。同样只用局部变量（push 的是这次求值里新建的数组），V8 的 throwOnSideEffect 允许
 */
export const STATE_HASHES_FN = 'function(a){if(!Array.isArray(a))return null;var o=[];for(var i=0;i<a.length;i++){var s=a[i];if(typeof s!=="string")return null;var h=0;for(var j=0;j<s.length;j++)h=(Math.imul(h,31)+s.charCodeAt(j))|0;o.push((h>>>0).toString(36));}return o.join(",");}';

export function stateHashesExpression(stateExpr: string): string {
  return '(' + STATE_HASHES_FN + ')(' + stateExpr + ')';
}

/** 与 STATE_HASHES_FN 相同的单项哈希 */
function itemHash(str: string): string {
  let h = 0;
  for (let j = 0; j < str.length; j++) h = (Math.imul(h, 31) + str.charCodeAt(j)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * 原文里字符串数组旋转之前的内容（逐项哈希）：stateExpr 指向的数组函数 / 数组变量里唯一的大字符串数组字面量（全是字符串），
 * 并且脚本顶层有用 push(shift()) 旋转它的代码（每一圈向左转一格）。取不到、或旋转方向不是这样的返回 null
 */
export function initialArrayHashes(source: string, stateExpr: string): string[] | null {
  const name = stateExpr.replace(/\(\)$/, '');
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  let ast: t.File;
  try { ast = parseCode(source) as t.File; } catch { return null; }
  const arrays: t.ArrayExpression[] = [];
  let leftRotation = false;
  const isMember = (n: t.Node, prop: string): boolean => t.isCallExpression(n) && t.isMemberExpression(n.callee) &&
    ((!n.callee.computed && t.isIdentifier(n.callee.property, { name: prop })) || t.isStringLiteral(n.callee.property, { value: prop }));
  for (const st of ast.program.body) {
    if (t.isFunctionDeclaration(st) && st.id?.name === name) {
      t.traverseFast(st.body as any, (x: any) => { if (t.isArrayExpression(x) && x.elements.length >= 16) arrays.push(x); });
    } else if (t.isVariableDeclaration(st)) {
      for (const d of st.declarations) if (t.isIdentifier(d.id, { name }) && t.isArrayExpression(d.init)) arrays.push(d.init);
    } else if (t.isExpressionStatement(st)) {
      const items = t.isSequenceExpression(st.expression) ? st.expression.expressions : [st.expression];
      for (const it of items) {
        if (!rotationLike(it, new Set([name]))) continue;
        t.traverseFast(it as any, (x: any) => { if (isMember(x, 'push') && x.arguments.length === 1 && isMember(x.arguments[0], 'shift')) leftRotation = true; });
      }
    }
  }
  if (arrays.length !== 1 || !leftRotation) return null;
  const out: string[] = [];
  for (const e of arrays[0].elements) {
    if (!t.isStringLiteral(e)) return null;
    out.push(itemHash(e.value));
  }
  return out;
}

/**
 * 页面数组旋转到哪了（数组每一圈向左转一格：push(shift())）。沙箱从原文数组转 total 格停下；页面此刻是原文数组转了 done 格。
 * 三份都是同一组字符串的循环移位、并且 done ≤ total 时返回进度：页面接着转，结束条件只看数组内容，会停在与沙箱相同的位置。
 * 不是循环移位、或页面已经转过了沙箱停下的位置（说明两边算出的结束条件不同）都返回 null
 */
export function rotationProgress(initial: string[], final: string[], page: string[]): { done: number; total: number } | null {
  const L = initial.length;
  if (L === 0 || final.length !== L || page.length !== L) return null;
  /** to[i] = from[(i + k) % L] 的 k */
  const shiftOf = (from: string[], to: string[]): number | null => {
    for (let k = 0; k < L; k++) {
      if (from[k] !== to[0]) continue;
      let ok = true;
      for (let i = 1; i < L && ok; i++) if (from[(i + k) % L] !== to[i]) ok = false;
      if (ok) return k;
    }
    return null;
  };
  const total = shiftOf(initial, final);
  const done = shiftOf(initial, page);
  if (total === null || done === null || done > total) return null;
  return { done, total };
}

/**
 * 给每个循环体开头插入计数保护：超过上限抛错。
 * 2026-12-01：直接在原文里插（不经 Babel 重新生成），其余字符逐字不变、不加换行——obfuscator.io 的 self-defending
 * 用 toString() 检查函数原文的格式，重排格式后会掉进它的死循环（jianyu360 的解码函数就是这样）
 */
export function instrumentLoops(code: string): string {
  const ast = parseCode(code) as t.File;
  const guard = `if(++__ob_guard>${SANDBOX_LOOP_LIMIT})throw new Error("__ob_sandbox_loop_limit");`;
  const edits: Array<{ at: number; text: string }> = [];
  t.traverseFast(ast.program as any, (n: any) => {
    if (!t.isLoop(n)) return;
    const b: any = (n as any).body;
    if (t.isBlockStatement(b)) edits.push({ at: b.start! + 1, text: guard });
    else { edits.push({ at: b.start!, text: '{' + guard }); edits.push({ at: b.end!, text: '}' }); }
  });
  edits.sort((a, b) => b.at - a.at);
  let out = code;
  for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.at);
  return 'var __ob_guard = 0;\n' + out;
}

/**
 * 一个沙箱实例：切出的程序包在函数里（可以建出互不影响的两个实例），里面的 Math 是拦截了 random 的副本。
 * 返回 { f: 每个表达式一个求值函数, state: 字符串数组摘要 }
 */
function instanceSource(plan: SandboxProgram, expressions: string[]): string {
  const fns = expressions.map((e) => 'function(){return ' + e + ';}').join(',\n');
  const state = plan.stateExpr ? 'function(){return (' + STATE_DIGEST_FN + ')(' + plan.stateExpr + ');}' : 'null';
  const hashes = plan.stateExpr ? 'function(){return (' + STATE_HASHES_FN + ')(' + plan.stateExpr + ');}' : 'null';
  return 'var __ob_M=Object.create(Math,{random:{value:function(){throw new Error("__ob_sandbox_random");}}});\n' +
    'function __ob_inst(){' + (plan.strict ? '"use strict";' : '') + 'var Math=__ob_M;\n' + plan.program +
    '\n;return {f:[' + fns + '],state:' + state + ',hashes:' + hashes + '};}\n';
}

const PRIM = 'function(v){return typeof v==="string"||(typeof v==="number"&&isFinite(v))?v:null;}';

/**
 * 组装在沙箱里执行的完整代码：程序 + 对每个表达式求值，返回 JSON 数组（字符串或数字，其余为 null）。
 * 表达式来自 planManualCapture（根名字加原文字面量实参），不含页面的任何其他代码。
 */
export function buildSandboxEval(plan: SandboxProgram, expressions: string[]): string {
  return instanceSource(plan, expressions) +
    ';(function(){var A=__ob_inst.call(' + (plan.module ? 'void 0' : 'this') + '),r=[],p=' + PRIM + ';\n' +
    'for(var i=0;i<A.f.length;i++){try{r[i]=p(A.f[i]());}catch(e){r[i]=null;}}\n' +
    'return JSON.stringify(r);})()';
}

/**
 * 带核对信息的沙箱求值（Skill 的 string_table_recover 同样做法）：两个全新实例，一个按顺序、一个倒序求值，
 * 同一个调用两次的值不同就作废并计数（解码函数有内部状态）；另外返回旋转结束后字符串数组的摘要（与页面比对用）。
 * 结果：JSON { values, state, orderDependent }
 */
export function buildSandboxCheck(plan: SandboxProgram, expressions: string[]): string {
  const self = plan.module ? 'void 0' : 'this';
  return instanceSource(plan, expressions) +
    ';(function(){var A=__ob_inst.call(' + self + '),B=__ob_inst.call(' + self + '),p=' + PRIM + ',st=null;\n' +
    'var hs=null;try{st=A.state?A.state():null;hs=A.hashes?A.hashes():null;}catch(e){st=null;hs=null;}\n' +
    'var n=A.f.length,r=[],r2=[],out=[],od=0;\n' +
    'for(var i=0;i<n;i++){try{r[i]=p(A.f[i]());}catch(e){r[i]=null;}}\n' +
    'for(var j=n-1;j>=0;j--){try{r2[j]=p(B.f[j]());}catch(e){r2[j]=null;}}\n' +
    'for(var k=0;k<n;k++){if(r[k]!==r2[k]){od++;out[k]=null;}else out[k]=r[k];}\n' +
    'return JSON.stringify({values:out,state:st,hashes:hs,orderDependent:od});})()';
}

export interface CrossCheck {
  matched: number;
  mismatched: number;
  /** 不一致的样本（最多 3 个） */
  samples: Array<{ expression: string; sandbox: unknown; runtime: unknown }>;
  trusted: boolean;
}

/**
 * 同一调用点的沙箱值与运行时值逐一比较：至少 MIN_CROSS_CHECK 个不同的调用一致、0 个不一致才信任。
 * 同一个调用表达式（同样的实参）只算一次：重复三遍同一个调用证明不了别的实参（DeepSeek 复核问题 2）
 */
export function crossCheckSandbox(pairs: Array<{ expression: string; sandbox: unknown; runtime: RuntimeValue }>): CrossCheck {
  let matched = 0;
  let mismatched = 0;
  const samples: CrossCheck['samples'] = [];
  const seen = new Set<string>();
  for (const p of pairs) {
    if (seen.has(p.expression)) continue;
    seen.add(p.expression);
    const rv = p.runtime.type === 'string' || p.runtime.type === 'number' ? p.runtime.value : undefined;
    if (p.sandbox !== null && p.sandbox !== undefined && rv !== undefined && p.sandbox === rv) matched++;
    else {
      mismatched++;
      if (samples.length < 3) samples.push({ expression: p.expression, sandbox: p.sandbox, runtime: rv ?? p.runtime.type });
    }
  }
  return { matched, mismatched, samples, trusted: matched >= MIN_CROSS_CHECK && mismatched === 0 };
}
