/**
 * T 行（2026-11-29）：在隔离沙箱里预先解码断点时还没执行到的调用。
 *
 * 断点命中时，页面只解码过已经执行的调用；还没执行到的代码里的解码调用没有运行时值，右栏只能保留原样。
 * 这里把脚本里的解码函数和它依赖的顶层代码（字符串数组、旋转数组的立即执行语句）单独切出来，
 * 在与页面隔离的沙箱里运行，算出这些调用的值。业务代码一行也不放进沙箱。
 *
 * 沙箱值不是页面这次运行亲自算出的，所以：
 *   - 只在切出的代码只引用这些顶层名字和确定性的内置函数时才运行（不碰 window、document、Date、Math.random 等）；
 *   - 所有循环插入计数上限，反调试的死循环会抛错而不是卡住面板；
 *   - 调用方必须用运行时值核对（crossCheckSandbox）：同一调用点的沙箱值与页面缓存里读到的值逐一比较，
 *     至少一致 MIN_CROSS_CHECK 个、不一致 0 个，才信任这个解码函数的沙箱结果；
 *   - 进入验证和替换时标为 manualSource: 'sandbox'，右栏单独标出。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { traverse, generate } from './transforms/_common.js';
import { parseCode } from './parser.js';
import type { RuntimeValue } from '../extension/debugger/capture-engine.js';

/** 沙箱里允许引用的全局名字：只有确定性的内置对象与函数（没有 Date、Math.random 以外的随机源也不行——Math 整体放行，但运行时核对会兜底） */
export const SANDBOX_SAFE_GLOBALS = new Set([
  'undefined', 'NaN', 'Infinity',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'String', 'Number', 'Boolean', 'Array', 'Object', 'Math', 'JSON', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'atob', 'btoa', 'escape', 'unescape', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'Uint8Array', 'ArrayBuffer',
]);

/** 循环计数上限：正常的解码与旋转远低于此；超过就当作死循环，抛错终止 */
export const SANDBOX_LOOP_LIMIT = 5_000_000;
/** 至少要有这么多个调用点的沙箱值与运行时值一致，才信任沙箱 */
export const MIN_CROSS_CHECK = 3;

export type SandboxRejectCode = 'parse-failed' | 'not-top-level' | 'unsafe-global' | 'eval-or-with';

export interface SandboxProgram {
  ok: true;
  /** 解码函数在顶层的名字（调用表达式用它） */
  rootName: string;
  /** 切出的顶层语句在原文里的区间（按原顺序） */
  statements: Array<{ start: number; end: number; kind: string; names: string[] }>;
  /** 插好循环保护、可以直接执行的程序文本 */
  program: string;
}

export interface SandboxReject {
  ok: false;
  code: SandboxRejectCode;
  message: string;
}

interface StmtRefs {
  top: Set<string>;
  globals: Set<string>;
  evalOrWith: boolean;
}

function refsOf(stmt: NodePath, programScope: any): StmtRefs {
  const out: StmtRefs = { top: new Set(), globals: new Set(), evalOrWith: false };
  const visit = (p: NodePath): void => {
    const name = (p.node as t.Identifier).name;
    // 普通函数里的 arguments 是隐式的局部变量，作用域分析里没有它的绑定
    if (name === 'arguments' && p.getFunctionParent()) return;
    const b = p.scope.getBinding(name);
    if (!b) out.globals.add(name);
    else if (b.scope === programScope) out.top.add(name);
  };
  stmt.traverse({
    ReferencedIdentifier(p: NodePath) {
      visit(p);
      // Math 整体放行（解码函数常用 Math.floor 等），但随机源与无法静态确定的成员访问不行（DeepSeek 复核问题 3）
      const name = (p.node as t.Identifier).name;
      const par = p.parentPath;
      if (name === 'Math' && !p.scope.getBinding('Math') && par?.isMemberExpression() && (par.node as t.MemberExpression).object === p.node) {
        const m = par.node as t.MemberExpression;
        const key = !m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null;
        if (key === null) out.globals.add('Math[…]');
        else if (key === 'random') out.globals.add('Math.random');
      }
    },
    // 赋值目标里的标识符（x = …、x++）也算引用
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      if (t.isIdentifier(p.node.left)) visit(p.get('left') as NodePath);
    },
    UpdateExpression(p: NodePath<t.UpdateExpression>) {
      if (t.isIdentifier(p.node.argument)) visit(p.get('argument') as NodePath);
    },
    WithStatement() { out.evalOrWith = true; },
    CallExpression(p: NodePath<t.CallExpression>) {
      if (t.isIdentifier(p.node.callee, { name: 'eval' })) out.evalOrWith = true;
    },
  } as any);
  // 语句本身是函数声明时，它的名字不是引用
  return out;
}

function declaredNames(n: t.Statement): string[] {
  if (t.isFunctionDeclaration(n) && n.id) return [n.id.name];
  if (t.isVariableDeclaration(n)) return n.declarations.flatMap((d) => (t.isIdentifier(d.id) ? [d.id.name] : []));
  return [];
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

export function planSandboxProgram(source: string, rootName: string): SandboxProgram | SandboxReject {
  let ast: t.File;
  try {
    ast = parseCached(source);
  } catch (e: any) {
    return { ok: false, code: 'parse-failed', message: '脚本无法解析：' + String(e?.message ?? e) };
  }
  let prog: NodePath<t.Program> | null = null;
  traverse(ast, { Program(p: NodePath<t.Program>) { prog = p; p.stop(); } } as any);
  if (!prog) return { ok: false, code: 'parse-failed', message: '找不到程序节点' };
  const programPath = prog as NodePath<t.Program>;
  const body = programPath.get('body') as NodePath<t.Statement>[];
  const owner = new Map<string, number>();
  body.forEach((s, i) => { for (const n of declaredNames(s.node)) if (!owner.has(n)) owner.set(n, i); });
  const rootIdx = owner.get(rootName);
  if (rootIdx === undefined) return { ok: false, code: 'not-top-level', message: `解码函数 ${rootName} 不是脚本顶层声明，沙箱里没法按名字调用它` };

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
  for (const i of closure) {
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: 'eval-or-with', message: `解码函数依赖的代码里有 eval 或 with（第 ${body[i].node.loc?.start.line ?? '?'} 行），执行的代码未知` };
    const bad = [...r.globals].filter((g) => !SANDBOX_SAFE_GLOBALS.has(g));
    if (bad.length > 0) return { ok: false, code: 'unsafe-global', message: `解码函数依赖的代码引用了页面环境：${bad.slice(0, 5).join('、')}。沙箱里没有这些，算出的值不可信` };
  }
  // ② 只操作这些名字的顶层表达式语句（旋转数组等），而且只在解码代码这一段里找：
  // 从第一条依赖声明往后扫，过了最后一条依赖声明之后，遇到第一条既不是依赖、也不是这种语句的顶层语句，就是业务代码开始的地方，到此为止。
  // 否则业务代码里「只引用这些名字」的语句（例如 arr[0] = "X"，DeepSeek 复核问题 1）会被切进沙箱，算出页面断点时并不存在的状态。
  // 依赖声明之前的语句（例如页面配置 window.xxx = …）不在这一段里，跳过但不终止
  const included = new Set(closure);
  const refsQualify = (r: StmtRefs): boolean => {
    if (r.evalOrWith || r.top.size === 0) return false;
    if (![...r.top].every((n) => closureNames.has(n))) return false;
    return [...r.globals].every((g) => SANDBOX_SAFE_GLOBALS.has(g));
  };
  const qualifies = (i: number): boolean => t.isExpressionStatement(body[i].node) && refsQualify(refsAt(i));
  // 2026-11-30 nhsa：旋转数组的立即执行函数与业务代码（webpack 启动代码）写在同一条逗号表达式里：
  // (function(arr, n){ …旋转… }(a4_0x3c18, 0xe0555)), !function(e){ …webpack… }(…)。整条语句引用了页面环境而被拒，
  // 旋转跟着丢了，沙箱用没旋转的数组算出的值全错（被运行时核对拦下，沙箱值作废）。逗号表达式改为逐项看：
  // 开头只碰解码函数与数组的几项算解码代码（单独切进沙箱，也只有这几项算「解码代码本身」），遇到第一项不满足的就是业务代码开始
  const partial: Array<{ start: number; end: number }> = [];
  const leadingItems = (i: number): boolean => {
    const st = body[i];
    if (!st.isExpressionStatement() || !t.isSequenceExpression(st.node.expression)) return false;
    const items = (st.get('expression') as NodePath<t.SequenceExpression>).get('expressions') as NodePath[];
    let n = 0;
    for (const it of items) {
      if (!refsQualify(refsOf(it, programPath.scope))) break;
      partial.push({ start: it.node.start!, end: it.node.end! });
      n++;
    }
    return n > 0;
  };
  const first = Math.min(...closure);
  const lastDecl = Math.max(...closure);
  for (let i = first; i < body.length; i++) {
    if (closure.has(i)) continue;
    if (qualifies(i)) { included.add(i); continue; }
    // 逗号表达式开头的几项是旋转：切进来，然后业务代码从这里开始
    if (leadingItems(i)) break;
    if (i > lastDecl) break;
  }

  const order = [...included].sort((a, b) => a - b);
  const statements = [
    ...order.map((i) => ({ start: body[i].node.start!, end: body[i].node.end!, kind: body[i].node.type, names: declaredNames(body[i].node) })),
    ...partial.map((x) => ({ start: x.start, end: x.end, kind: 'SequenceExpressionItem', names: [] as string[] })),
  ].sort((a, b) => a.start - b.start);
  const text = statements.map((s) => (s.kind === 'SequenceExpressionItem' ? '(' + source.slice(s.start, s.end) + ')' : source.slice(s.start, s.end))).join(';\n');
  return { ok: true, rootName, statements, program: instrumentLoops(text) };
}

/** 给每个循环体开头插入计数保护：超过上限抛错 */
export function instrumentLoops(code: string): string {
  const ast = parseCode(code) as t.File;
  const guard = (): t.Statement => (parseCode(`if (++__ob_guard > ${SANDBOX_LOOP_LIMIT}) throw new Error("__ob_sandbox_loop_limit");`) as t.File).program.body[0];
  traverse(ast, {
    Loop(p: NodePath<t.Loop>) {
      const n = p.node as any;
      if (t.isBlockStatement(n.body)) n.body.body.unshift(guard());
      else n.body = t.blockStatement([guard(), n.body]);
    },
  } as any);
  return 'var __ob_guard = 0;\n' + generate(ast as any, { compact: false }).code;
}

/**
 * 组装在沙箱里执行的完整代码：程序 + 对每个表达式求值，返回 JSON 数组（字符串或数字，其余为 null）。
 * 表达式来自 planManualCapture（根名字加原文字面量实参），不含页面的任何其他代码。
 */
export function buildSandboxEval(plan: SandboxProgram, expressions: string[]): string {
  const lines = expressions.map((e, i) => `try{__ob_r[${i}]=${e};}catch(__ob_e){__ob_r[${i}]=null;}`);
  return plan.program + '\n;(function(){var __ob_r=[];\n' + lines.join('\n') +
    '\nreturn JSON.stringify(__ob_r.map(function(v){return typeof v==="string"||typeof v==="number"?v:null;}));})()';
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
