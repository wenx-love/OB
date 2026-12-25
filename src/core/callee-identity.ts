/**
 * Phase 4.7 第 3 步 I2：调用点的被调用者是否就是被捕获的函数（含别名链与自替换包装）。
 *
 * 替换一个调用点需要两类证据：
 *   - 运行时：捕获记录的调用位置（调用方栈帧）就是这个调用点，说明这次调用确实进入了被捕获的函数。
 *     预检只对记录里的 callLocations 逐个检查，这一条由调用方保证。
 *   - 静态（本模块）：这个调用点的被调用者在任何一次执行中都只能指向被捕获的函数，或一个以相同参数委托给它的包装，
 *     并且这次调用的值就是被捕获函数的返回值。
 *
 * 接受的形状：
 *   1. 直接调用：标识符的绑定就是被捕获的函数（函数声明或 var f = function），且只在函数自身内部被重新赋值。
 *   2. 别名链：标识符经 `var X = Y`（每一层都在函数作用域内、没有被重新赋值或重复声明）解析到形状 1 或 3 的根绑定。
 *      全局（Program 作用域）的 var / let 别名静态上不接受：其他脚本可以改写同名的 window 属性。
 *      2026-12-25 mashangpa 第 10 题：obfuscator.io 给整份脚本用一个顶层别名（var a0_0xc92b52 = a0_0x554b），几乎每个函数都经它解码。
 *      调用方传 runtimeIdentity 时返回 ok，并在 runtimeNames 里列出这些别名：在页面里只读地取它们此刻指向的函数，
 *      [[FunctionLocation]] 就是这个解码函数才放行（与下面 eval 那一条同一个办法）；不传时仍按原规则拒绝。
 *   3. 自替换包装（jsjiami / OB 常见）：被捕获的是函数表达式 F，根绑定是函数声明 R，且
 *        - R 的唯一一次重新赋值就是 `R = F`，位于 R 自身体内；
 *        - R 的函数体以 `return R = F, R(p1, …, pn)` 结束，p1…pn 是 R 的全部形参、顺序不变；
 *        - 这条 return 之前只有变量声明，初值只能是字面量，或以字面量为参数调用一个「纯取值」的脚本函数（见 pureHelperProblem 的白名单）
 *          （第一次经 R 调用时会执行这些语句；替换后它们不再执行，所以不能有可观察的作用，也不能提前返回）；
 *        - R 的形参只在 F 内部被改写，R 自身（F 之外）不读 arguments（宽松模式下 arguments[i] 与形参联动），R 内没有 eval；
 *        - R 和 F 都不是 async 或生成器函数。
 *      这样，经 R 的调用要么直接进入 F 的某个实例，要么由 R 以相同参数委托给 F 的新实例。
 *      不同实例的返回值是否一致，属于验证层（同参数一致观测、静态特征）的判断，不在这里假设。
 *
 * 动态作用域（2026-11-28 DeepSeek 复核 K 行的反例）：链上每一处引用和它解析到的绑定都要通过
 *   - with：引用位于 with 语句内，名字可能解析到对象属性，拒绝；
 *   - 直接 eval：能看见该绑定的 eval，其代码必须是字面量字符串，并且不声明、不改写该名字，也不再含 eval、with、arguments。
 *     函数作用域的绑定：作用域内的任何 eval 都要满足。
 *     Program 作用域的根绑定：字面量 eval 一律检查；内容无法读取的 eval 只在包住该引用的函数里时拒绝（它可以声明同名局部变量遮蔽根绑定）。
 *     2026-12-04 易盾 core-optimi（整段包在 !function(){…}() 里，解码函数是这个函数里的局部函数，JSON 兼容代码里有 eval('('+text+')')）：
 *     内容无法读取、又遮蔽不到这个引用的 eval（不在引用所在的变量作用域里，或就在绑定自己的作用域里）最多给绑定重新赋值。
 *     调用方传 runtimeIdentity 时，直接调用（没有别名）这时返回 ok 并带上 runtimeIdentity：断点处在页面里只读地取这个名字此刻指向的函数，
 *     [[FunctionLocation]] 就是这个解码函数才放行（manual-capture-convert.ts 的 runtimeIdentityProblem）；不传时仍按原规则拒绝。
 *   - 块级函数声明：宽松模式下 `{ function a(){} }` 执行时会给同一函数作用域的 var a 赋值（Annex B），Babel 不记为改写，按改写处理。
 *
 * 已知局限（与 I2 之前直接调用的判定相同，没有放宽）：Program 作用域的根绑定可以被其他脚本、window 属性赋值、间接 eval
 *   或位于别处、内容无法读取的 eval 改写，静态检查只看得到本脚本里可见的改写。
 */
import type { NodePath, Binding, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import { functionOfBinding, reassignedOutside } from './replacement-safety.js';
import { tableReadAt, TABLE_GLOBALS, readsArgumentsReflectively } from './array-tables.js';

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;

export type CalleeIdentity =
  | {
    ok: true; via: 'direct' | 'alias' | 'self-replacing' | 'alias+self-replacing'; chain: string[];
    /** 只靠静态证明不了、要在断点处核对绑定此刻指向的函数：原因（内容无法读取的 eval 可能给绑定重新赋值） */
    runtimeIdentity?: string;
    /** 要核对的名字（有 runtimeIdentity 时）：内容无法读取的 eval 时是根名字，经典脚本顶层的 var / let 别名时是那几个别名 */
    runtimeNames?: string[];
  }
  | { ok: false; code: string; message: string };

type Problem = { code: string; message: string };

const MAX_ALIAS_DEPTH = 16;

// ── 每份 AST 只扫描一次：直接 eval 调用、按名字索引的函数声明 ──

export interface ProgramIndex {
  evals: NodePath<t.CallExpression>[];
  functionDecls: Map<string, NodePath<t.FunctionDeclaration>[]>;
  /**
   * 脚本里以明文写出的内置对象改写（`Array.prototype.concat = …`、`Object.defineProperty(Array.prototype, …)` 等）。
   * 解码器本身也依赖内置函数，整个产品都以内置对象未被改写为前提；这里只拦截本脚本里看得见的改写，
   * 其他脚本的改写或用计算属性名写出的改写属于已知局限。
   */
  builtinPatches: string[];
}
const indexCache = new WeakMap<t.Node, ProgramIndex>();

export function programIndex(anyPath: NodePath): ProgramIndex {
  const program = anyPath.scope.getProgramParent().path;
  let idx = indexCache.get(program.node);
  if (idx) return idx;
  const built: ProgramIndex = { evals: [], functionDecls: new Map(), builtinPatches: [] };
  const patch = (chain: string[] | null) => { if (touchesBuiltin(chain) && built.builtinPatches.length < 20) built.builtinPatches.push(chain!.join('.')); };
  program.traverse({
    // 可选调用 eval?.() 是间接 eval，只在全局作用域执行，归入已知局限
    CallExpression(p) {
      if (t.isIdentifier(p.node.callee, { name: 'eval' })) built.evals.push(p);
      const callee = globalChain(p.node.callee, p.scope);
      if (callee && DEFINE_CALLS.has(callee.join('.')) && p.node.arguments[0]) {
        const target = globalChain(p.node.arguments[0], p.scope);
        patch(target);
        // K 行第七轮：直接改写全局对象的属性（Object.defineProperty(window, "Array", …)、Object.assign(window, {Array: …})、Reflect.set(window, "Array", …)）。
        // 目标就是全局对象本身时一律按可能改写内置对象处理，不去分析属性名是否为字面量
        if (target && target.length === 1 && GLOBAL_ROOTS.has(target[0]) && built.builtinPatches.length < 20) built.builtinPatches.push(callee.join('.') + '(' + target[0] + ', …)');
      }
    },
    // Reflect.set?.(window, "Array", …)、Object.defineProperty?.(…)：可选调用同样检查
    OptionalCallExpression(p) {
      const callee = globalChain(p.node.callee, p.scope);
      if (!callee || !DEFINE_CALLS.has(callee.join('.')) || !p.node.arguments[0]) return;
      const target = globalChain(p.node.arguments[0], p.scope);
      patch(target);
      if (target && target.length === 1 && GLOBAL_ROOTS.has(target[0]) && built.builtinPatches.length < 20) built.builtinPatches.push(callee.join('.') + '?.(' + target[0] + ', …)');
    },
    AssignmentExpression(p) {
      const left = p.node.left;
      if (t.isMemberExpression(left)) patch(globalChain(left, p.scope));
      else if (t.isIdentifier(left)) patch(globalChain(left, p.scope)); // Array = … 这类直接改写全局名字
    },
    UpdateExpression(p) { if (t.isMemberExpression(p.node.argument)) patch(globalChain(p.node.argument, p.scope)); },
    UnaryExpression(p) { if (p.node.operator === 'delete' && t.isMemberExpression(p.node.argument)) patch(globalChain(p.node.argument, p.scope)); },
    // K 行第四轮：内置对象被当作值使用（`const A = Array`、`const d = Object.defineProperty`、作为实参传出），之后就能借别名改写，
    // 静态检查追不到。只放行不会把它交出去的用法：方法调用、直接调用、new、typeof、instanceof/in 的右侧、作为计算属性的键。
    Identifier(p) {
      const name = p.node.name;
      if (!(BUILTIN_ROOTS.has(name) || GLOBAL_ROOTS.has(name)) || !p.isReferencedIdentifier() || p.scope.getBinding(name)) return;
      valueUse(p);
    },
    ThisExpression(p) { if (thisIsGlobal(p.scope)) valueUse(p); },
    // g.Array、this.Object（g 可能是全局对象的别名）：以属性名触发同样的值使用检查（K 行第六轮）
    OptionalMemberExpression(p) {
      const pr = p.node.property;
      const name = !p.node.computed && t.isIdentifier(pr) ? pr.name : t.isStringLiteral(pr) ? pr.value : null;
      if (name && BUILTIN_ROOTS.has(name)) valueUse(p);
    },
    MemberExpression(p) {
      const pr = p.node.property;
      const name = !p.node.computed && t.isIdentifier(pr) ? pr.name : t.isStringLiteral(pr) ? pr.value : null;
      if (name && BUILTIN_ROOTS.has(name)) valueUse(p);
    },
    FunctionDeclaration(p) {
      const name = p.node.id?.name;
      if (!name) return;
      const list = built.functionDecls.get(name) ?? [];
      list.push(p);
      built.functionDecls.set(name, list);
    },
  });
  function valueUse(p: NodePath): void {
    {
      let top: NodePath = p;
      // 向外取完整的成员链；(0, globalThis).Array 这样的序列表达式，最后一段的值就是整个表达式的值
      for (;;) {
        const par = top.parentPath;
        if ((par?.isMemberExpression() || par?.isOptionalMemberExpression()) && (par.node as t.MemberExpression).object === top.node) top = par;
        else if (par?.isSequenceExpression() && par.node.expressions[par.node.expressions.length - 1] === top.node && par.parentPath?.isMemberExpression() && par.parentPath.node.object === par.node) top = par;
        else break;
      }
      const chain = globalChain(top.node, p.scope);
      if (!touchesBuiltin(chain)) return;
      // 只有能拿来改写内置对象的值才危险：内置对象本身、某个 .prototype、能改写别的对象的函数、写法不确定的计算属性链。
      // Array.isArray、Array.prototype.indexOf 这类具体方法当作值（特性检测 `Array.isArray || …`）不能借来改写 concat，放行。
      const rest = GLOBAL_ROOTS.has(chain![0]) ? chain!.slice(1) : chain!;
      // K 行第八轮：改写函数经 .call / .apply / .bind（或任何再往下的成员）间接调用，例如 Object.defineProperty.call(null, window, "Array", …)，
      // 直接调用的检查对不上实参位置。改写函数的链后面再接任何成员，一律按可能改写处理，不论它出现在什么位置
      for (let k = 2; k < rest.length; k++) {
        if (DEFINE_CALLS.has(rest.slice(0, k).join('.'))) {
          if (built.builtinPatches.length < 20) built.builtinPatches.push(chain!.join('.') + '（改写函数被间接调用）');
          return;
        }
      }
      const dangerous = rest.length === 1 || rest[rest.length - 1] === 'prototype' || DEFINE_CALLS.has(rest.join('.')) || rest.includes('[computed]');
      if (!dangerous) return;
      const parent = top.parentPath!;
      const n = parent.node;
      if ((t.isCallExpression(n) || t.isNewExpression(n)) && n.callee === top.node) return;
      if (t.isUnaryExpression(n, { operator: 'typeof' })) return;
      if (t.isBinaryExpression(n) && (n.operator === 'instanceof' || n.operator === 'in') && n.right === top.node) return;
      if (t.isMemberExpression(n) && n.computed && n.property === top.node) return;
      if (t.isAssignmentExpression(n) && n.left === top.node) return; // 写入已在 AssignmentExpression 里记录
      if (t.isUpdateExpression(n) || t.isUnaryExpression(n, { operator: 'delete' })) return;
      if (built.builtinPatches.length < 20) built.builtinPatches.push(chain!.join('.') + '（被当作值使用）');
    }
  }
  // 字面量 eval 里出现内置对象名，按可能改写处理；内容无法读取的 eval 与其他脚本一样属于已知局限
  for (const e of built.evals) {
    const arg = e.node.arguments[0];
    const src = t.isStringLiteral(arg) ? arg.value : t.isTemplateLiteral(arg) && arg.expressions.length === 0 ? arg.quasis[0]?.value.cooked ?? '' : null;
    if (src === null) continue;
    try {
      let hit: string | null = null;
      traverse(parse(src, { sourceType: 'script' }), {
        Identifier(q) { if (!hit && (BUILTIN_ROOTS.has(q.node.name) || GLOBAL_ROOTS.has(q.node.name)) && q.isReferencedIdentifier()) { hit = q.node.name; q.stop(); } },
      });
      if (hit && built.builtinPatches.length < 20) built.builtinPatches.push(`字面量 eval 里引用了 ${hit}`);
    } catch { /* 解析失败的 eval 在运行时会抛错，不会执行任何改写 */ }
  }
  indexCache.set(program.node, built);
  return built;
}

export function isWithin(p: NodePath, ancestor: NodePath): boolean {
  return p.node === ancestor.node || !!p.findParent((q) => q.node === ancestor.node);
}

function varScopeOf(scope: Scope): Scope {
  return scope.getFunctionParent() ?? scope.getProgramParent();
}

/** 字面量 eval 代码会声明或改写的名字；代码无法读取或含有无法静态分析的结构时返回 null */
const evalWritesCache = new WeakMap<t.Node, Set<string> | null>();
export function evalWrites(e: NodePath<t.CallExpression>): Set<string> | null {
  if (evalWritesCache.has(e.node)) return evalWritesCache.get(e.node)!;
  const result = computeEvalWrites(e.node);
  evalWritesCache.set(e.node, result);
  return result;
}

function computeEvalWrites(call: t.CallExpression): Set<string> | null {
  if (call.arguments.length === 0) return new Set();
  const arg = call.arguments[0];
  let source: string | null = null;
  if (t.isStringLiteral(arg)) source = arg.value;
  else if (t.isTemplateLiteral(arg) && arg.expressions.length === 0) source = arg.quasis[0]?.value.cooked ?? null;
  // 非字符串的字面量原样返回，不执行代码
  else if (t.isNumericLiteral(arg) || t.isBooleanLiteral(arg) || t.isNullLiteral(arg)) return new Set();
  if (source === null) return null;
  let ast: t.File;
  try {
    ast = parse(source, { sourceType: 'script' });
  } catch {
    return null;
  }
  const names = new Set<string>();
  let unknown = false;
  const addTargets = (node: t.Node) => {
    for (const id of Object.keys(t.getBindingIdentifiers(node))) names.add(id);
  };
  const addLoopTarget = (left: t.Node) => {
    if (!t.isVariableDeclaration(left) && !t.isMemberExpression(left)) addTargets(left);
  };
  traverse(ast, {
    WithStatement() { unknown = true; },
    Identifier(p) {
      if (p.node.name === 'eval' || p.node.name === 'arguments') unknown = true;
    },
    AssignmentExpression(p) {
      if (!t.isMemberExpression(p.node.left)) addTargets(p.node.left);
    },
    UpdateExpression(p) {
      if (t.isIdentifier(p.node.argument)) names.add(p.node.argument.name);
    },
    VariableDeclarator(p) { addTargets(p.node.id); },
    FunctionDeclaration(p) { if (p.node.id) names.add(p.node.id.name); },
    ClassDeclaration(p) { if (p.node.id) names.add(p.node.id.name); },
    ForInStatement(p) { addLoopTarget(p.node.left); },
    ForOfStatement(p) { addLoopTarget(p.node.left); },
    CatchClause(p) { if (p.node.param) addTargets(p.node.param); },
  });
  return unknown ? null : names;
}

/**
 * 引用 ref（名字 name）解析到 binding 时，动态作用域会不会让它在某次执行中指向别处。
 * reassignCode：被块级函数声明改写时使用的错误码（别名与根绑定沿用各自原有的错误码）。
 */
function dynamicScopeProblem(ref: NodePath, binding: Binding, name: string, reassignCode: string): Problem | null {
  return dynamicScope(ref, binding, name, reassignCode).problem;
}

interface DynamicScope {
  /** 原规则：第一处可能让引用在某次执行中指向别处的结构（含下面 runtime 那一类） */
  problem: Problem | null;
  /** 静态上就要拒绝的：with、字面量 eval 声明或改写这个名字、内容无法读取的 eval 能遮蔽这个引用、同一作用域的同名块级函数声明 */
  hard: Problem | null;
  /** 只剩内容无法读取、遮蔽不到这个引用的 eval（它最多给绑定重新赋值）：断点处核对绑定此刻指向的函数后可以放行 */
  runtime: string | null;
}

function dynamicScope(ref: NodePath, binding: Binding, name: string, reassignCode: string): DynamicScope {
  const stop = (p: Problem, first: Problem | null): DynamicScope => ({ problem: first ?? p, hard: p, runtime: null });
  if (ref.findParent((p) => p.isWithStatement())) {
    return stop({ code: 'callee-dynamic-scope', message: `${name} 位于 with 语句内，运行时可能解析到对象的同名属性，无法确认它指向被捕获的函数` }, null);
  }
  const idx = programIndex(ref);
  const scopeRoot = binding.scope.path;
  const global = scopeRoot.isProgram();
  let first: Problem | null = null;
  let runtime: string | null = null;
  for (const e of idx.evals) {
    if (!global && !isWithin(e, scopeRoot)) continue; // 看不见这个绑定
    const writes = evalWrites(e);
    if (writes && !writes.has(name)) continue;
    const at = e.node.loc ? `第 ${e.node.loc.start.line} 行的 ` : '';
    if (writes) return stop({ code: 'callee-dynamic-scope', message: `${at}eval 代码会声明或改写 ${name}，运行时指向的函数可能变化` }, first);
    // 宽松模式的直接 eval 把 var / function 声明放进它所在函数的变量作用域。那个函数包住这个引用、又不是绑定自己的作用域时，
    // 可以声明同名局部变量把绑定遮蔽掉；否则它最多给这个绑定重新赋值
    const v = e.getFunctionParent();
    const shadows = !!v && v.node !== scopeRoot.node && isWithin(ref, v);
    // 内容无法读取的 eval 改写全局绑定，与其他脚本改写 window 属性同属已知局限
    if (global && !shadows) continue;
    const p: Problem = { code: 'callee-dynamic-scope', message: `${at}eval 的代码无法静态读取（不是字面量字符串，或含有 eval、with、arguments），可能改写或遮蔽 ${name}` };
    if (shadows) return stop(p, first);
    first ??= p;
    runtime ??= `${at}eval 的代码无法静态读取，可能给 ${name} 重新赋值（它遮蔽不到这个调用点）`;
  }
  const own = varScopeOf(binding.scope);
  for (const fd of idx.functionDecls.get(name) ?? []) {
    if (fd.node === binding.path.node) continue;
    if (varScopeOf(fd.parentPath!.scope) !== own) continue;
    const at = fd.node.loc ? `第 ${fd.node.loc.start.line} 行` : '同一作用域';
    return stop({ code: reassignCode, message: `${at}还有同名的函数声明 ${name}（宽松模式下块内函数声明执行时会给外层同名变量赋值），运行时指向的函数可能变化` }, first);
  }
  return { problem: first, hard: null, runtime };
}

// ── 形状 3：自替换包装 ──

type WrapperCheck = { ok: true } | { ok: false; shape: false } | { ok: false; shape: true; reason: string };

/** 包装 return 之前的语句：只允许变量声明，初值为字面量或以字面量调用可分析、无阻塞特征的脚本函数 */
function wrapperPrefixProblem(outer: NodePath<t.FunctionDeclaration>, fn: NodePath<t.Function>, reserved: Set<string>): string | null {
  const body = outer.get('body').get('body');
  for (const stmt of body.slice(0, -1)) {
    if (!stmt.isVariableDeclaration()) return `委托之前有 ${stmt.node.type} 语句；替换后这些语句不再执行，也可能提前返回`;
    for (const decl of stmt.get('declarations')) {
      const id = decl.node.id;
      if (!t.isIdentifier(id)) return '委托之前的变量声明使用了解构';
      if (reserved.has(id.name)) return `委托之前重新声明了 ${id.name}`;
      const init = decl.get('init');
      const node = init.node;
      if (!node) continue;
      if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node) || t.isNullLiteral(node)) continue;
      if (!t.isCallExpression(node) || !t.isIdentifier(node.callee)) return `委托之前 ${id.name} 的初值不是字面量，也不是对脚本函数的直接调用`;
      const helperName = node.callee.name;
      if (!node.arguments.every((a) => t.isStringLiteral(a) || t.isNumericLiteral(a) || t.isBooleanLiteral(a) || t.isNullLiteral(a))) return `委托之前对 ${helperName} 的调用参数不全是字面量`;
      const hb = init.scope.getBinding(helperName);
      const hp = functionOfBinding(hb);
      if (!hb || !hp || hp.node === outer.node || hp.node === fn.node) return `委托之前调用的 ${helperName} 无法解析为另一个函数声明`;
      if (reassignedOutside(hb, hp)) return `委托之前调用的 ${helperName} 在函数外被重新赋值`;
      const dyn = dynamicScopeProblem((init as NodePath<t.CallExpression>).get('callee') as unknown as NodePath, hb, helperName, 'binding-reassigned');
      if (dyn) return `委托之前调用的 ${helperName}：${dyn.message}`;
      if (hp.node.async || hp.node.generator) return `委托之前调用的 ${helperName} 是 async 或生成器函数`;
      const impure = pureHelperProblem(hp, hb, helperName);
      if (impure) return `委托之前调用的 ${helperName} ${impure}`;
    }
  }
  return null;
}

const isPlainLiteral = (n: t.Node | null | undefined): boolean =>
  t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n);

/** 表达式的值可证明是新建的数组：数组字面量、数组字面量的 .concat(可证明数组…)，或每条 return 都返回可证明数组的 IIFE */
function provablyArray(n: t.Node | null | undefined): boolean {
  if (t.isArrayExpression(n)) return true;
  if (!t.isCallExpression(n)) return false;
  const c = n.callee;
  if (t.isMemberExpression(c)) return !c.computed && t.isIdentifier(c.property, { name: 'concat' }) && t.isArrayExpression(c.object) && n.arguments.every((a) => provablyArray(a));
  if (!t.isFunctionExpression(c) || n.arguments.length > 0) return false;
  const body = c.body.body;
  if (body.length === 0 || !t.isReturnStatement(body[body.length - 1])) return false;
  let ok = true;
  const visit = (node: t.Node): void => {
    if (!ok) return;
    if (t.isFunction(node)) return; // 嵌套函数里的 return 不属于这个 IIFE
    if (t.isReturnStatement(node) && !provablyArray(node.argument)) { ok = false; return; }
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const v = (node as any)[key];
      if (Array.isArray(v)) v.forEach((x) => x && visit(x));
      else if (v && typeof v.type === 'string') visit(v);
    }
  };
  body.forEach(visit);
  return ok;
}

const BUILTIN_ROOTS = new Set(['Array', 'Object', 'Symbol', 'Function', 'Reflect']);
const GLOBAL_ROOTS = new Set(['window', 'globalThis', 'self', 'this', 'top', 'parent', 'frames']);
const DEFINE_CALLS = new Set(['Object.defineProperty', 'Object.defineProperties', 'Object.setPrototypeOf', 'Object.assign', 'Reflect.defineProperty', 'Reflect.set', 'Reflect.setPrototypeOf']);

/** 成员链的文本形式（计算属性记为 [computed]）；根是未声明的全局名字时返回链，否则 null */
/** 作用域链上没有普通函数（箭头函数不改变 this）时，this 就是全局对象 */
function thisIsGlobal(scope: Scope): boolean {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    if (s.path.isFunction() && !s.path.isArrowFunctionExpression()) return false;
  }
  return true;
}

function globalChain(n: t.Node, scope: Scope): string[] | null {
  const chain: string[] = [];
  let cur: t.Node = n;
  for (;;) {
    if (t.isMemberExpression(cur) || t.isOptionalMemberExpression(cur)) { // window?.Array（K 行第七轮）
      chain.unshift(!cur.computed && t.isIdentifier(cur.property) ? cur.property.name : t.isStringLiteral(cur.property) ? cur.property.value : '[computed]');
      cur = cur.object;
    } else if (t.isSequenceExpression(cur)) {
      cur = cur.expressions[cur.expressions.length - 1]; // (0, globalThis).Array 的值就是最后一段（K 行第五轮）
    } else break;
  }
  if (t.isThisExpression(cur) && thisIsGlobal(scope)) chain.unshift('this'); // 顶层的 this 就是全局对象：this.Array（K 行第五轮）
  else if (t.isIdentifier(cur) && !scope.getBinding(cur.name)) chain.unshift(cur.name);
  else {
    // K 行第六轮：全局对象可以先存进别名（const g = window / this / globalThis，或宽松模式普通函数里的 this），再 g.Array.prototype…。
    // 不追踪别名：根不是可识别的全局对象时，只要链上出现内置对象名（.Array、.Object …），就从那一段起按内置对象处理。
    // 用户对象恰好有名为 Array 的属性会被误判为可能改写，宁可少替换；用计算属性名拼出的访问仍属已知局限。
    const i = chain.findIndex((seg) => BUILTIN_ROOTS.has(seg));
    return i >= 0 ? chain.slice(i) : null;
  }
  // window.window.Array、self.globalThis.Array：连续的全局对象段折叠成一段（K 行第五轮）
  while (chain.length > 1 && GLOBAL_ROOTS.has(chain[0]) && GLOBAL_ROOTS.has(chain[1])) chain.shift();
  return chain;
}
const touchesBuiltin = (chain: string[] | null): boolean =>
  !!chain && (BUILTIN_ROOTS.has(chain[0]) || (GLOBAL_ROOTS.has(chain[0]) && BUILTIN_ROOTS.has(chain[1] ?? '')));

/**
 * 包装委托之前调用的辅助函数（jsjiami 的字符串数组函数 `_0x3a3a`）只能是「纯取值」的形状（2026-11-28 K 行第二轮反例）：
 *   - 用字面量和已声明的变量构造数组，可用 `[…].concat(…)` 拼接；
 *   - 可以定义并立即调用函数表达式（IIFE），只能给自己内部声明的变量赋值；
 *   - 可以自替换一次：在函数体顶层先 `H = function…`，然后在最后一条语句 `return H()`（或 `return H = function…, H()`）。
 * 其余一律拒绝：调用其他函数或方法、new、throw、with、try、this、arguments、eval、读取未声明的全局名字（可能触发 getter 或抛错）、
 * 计算属性、展开语法、对象字面量等。白名单只覆盖实际需要的写法，宁可少接受。
 */
function pureHelperProblem(hp: NodePath<t.Function>, hb: Binding, name: string): string | null {
  if (!hp.node.params.every((p) => t.isIdentifier(p))) return '的形参不全是普通标识符';
  const body = hp.get('body');
  if (!body.isBlockStatement()) return '不是块语句函数体';
  const top = body.get('body');
  const last = top[top.length - 1];
  const isSelfAssign = (n: t.Node | null | undefined): boolean =>
    t.isAssignmentExpression(n, { operator: '=' }) && t.isIdentifier(n.left, { name }) && t.isFunctionExpression(n.right);
  // 允许的自替换位置：顶层表达式语句，或最后一条 return 的序列表达式第一段
  const selfAssignNodes = new Set<t.Node>();
  top.forEach((st, i) => { if (i < top.length - 1 && st.isExpressionStatement() && isSelfAssign(st.node.expression)) selfAssignNodes.add(st.node.expression); });
  const lastArg = last?.isReturnStatement() ? last.node.argument : null;
  if (t.isSequenceExpression(lastArg) && isSelfAssign(lastArg.expressions[0])) selfAssignNodes.add(lastArg.expressions[0]);
  const selfCall = t.isSequenceExpression(lastArg) ? lastArg.expressions[lastArg.expressions.length - 1] : lastArg;
  const selfCallOk = selfAssignNodes.size === 1 && t.isCallExpression(selfCall) && t.isIdentifier(selfCall.callee, { name }) && selfCall.arguments.every(isPlainLiteral);
  if (hb.constantViolations.some((v) => !selfAssignNodes.has(v.node))) return `除了一次自替换之外还有对 ${name} 的赋值`;

  let problem: string | null = null;
  const fail = (p: NodePath, why: string) => { if (!problem) problem = `${why}（第 ${p.node.loc?.start.line ?? '?'} 行），不能确认它没有可观察的作用`; p.stop(); };
  const declaredInside = (b: Binding | undefined): boolean => !!b && isWithin(b.scope.path, hp);
  body.traverse({
    enter(p) {
      const n = p.node;
      if (t.isBlockStatement(n) || t.isEmptyStatement(n) || t.isReturnStatement(n) || isPlainLiteral(n) || t.isSequenceExpression(n)) return;
      if (t.isVariableDeclaration(n)) return;
      if (t.isVariableDeclarator(n)) { if (!t.isIdentifier(n.id)) fail(p, '使用了解构声明'); return; }
      if (t.isExpressionStatement(n)) { if (!isSelfAssign(n.expression) && !t.isAssignmentExpression(n.expression)) fail(p, '有单独执行的表达式语句'); return; }
      if (t.isArrayExpression(n)) { if (n.elements.some((e) => !e || t.isSpreadElement(e))) fail(p, '数组含空位或展开语法'); return; }
      if (t.isFunctionExpression(n)) {
        if (n.async || n.generator || !n.params.every((x) => t.isIdentifier(x))) fail(p, '定义了 async、生成器或非简单形参的函数');
        return;
      }
      if (t.isIdentifier(n)) {
        if (!p.isReferencedIdentifier()) return;
        if (n.name === 'arguments' || n.name === 'eval') { fail(p, `读取了 ${n.name}`); return; }
        if (!p.scope.getBinding(n.name)) fail(p, `读取了未声明的全局名字 ${n.name}`);
        return;
      }
      if (t.isAssignmentExpression(n)) {
        if (selfAssignNodes.has(n)) return;
        if (n.operator !== '=' || !t.isIdentifier(n.left) || !declaredInside(p.scope.getBinding(n.left.name))) fail(p, '给函数外部的变量、属性赋值，或使用了复合赋值');
        return;
      }
      if (t.isMemberExpression(n)) {
        const parent = p.parent;
        if (n.computed || !t.isIdentifier(n.property, { name: 'concat' }) || !t.isArrayExpression(n.object) || !t.isCallExpression(parent) || parent.callee !== n) fail(p, '访问了属性（可能触发 getter），只允许数组字面量的 .concat');
        return;
      }
      if (t.isCallExpression(n)) {
        const callee = n.callee;
        if (t.isFunctionExpression(callee)) { if (!n.arguments.every(isPlainLiteral)) fail(p, '立即调用的函数参数不全是字面量'); return; }
        if (t.isMemberExpression(callee)) {
          // concat 会读取每个参数的 Symbol.isConcatSpreadable：参数必须可证明是数组，用户对象上的 getter 才进不来（K 行第三轮反例）
          if (!n.arguments.every((a) => provablyArray(a))) { fail(p, 'concat 的参数不能证明是数组（对象参数的 Symbol.isConcatSpreadable getter 会被执行）'); return; }
          const patches = programIndex(p).builtinPatches;
          if (patches.length > 0) { fail(p, `脚本里改写了内置对象（${patches[0]}），不能确认 concat 没有被替换`); return; }
          return;
        }
        if (t.isIdentifier(callee, { name }) && n === selfCall && selfCallOk && p.scope.getBinding(name) === hb) return;
        fail(p, '调用了其他函数或方法');
        return;
      }
      fail(p, `含有 ${n.type}`);
    },
  });
  return problem;
}

function checkWrapper(root: Binding, fn: NodePath<t.Function>): WrapperCheck {
  const outer = root.path;
  if (!outer.isFunctionDeclaration() || !outer.node.id) return { ok: false, shape: false };
  const name = outer.node.id.name;
  const assign = fn.parentPath;
  if (!assign || !assign.isAssignmentExpression({ operator: '=' })) return { ok: false, shape: false };
  const left = assign.node.left;
  if (!t.isIdentifier(left, { name }) || assign.scope.getBinding(name) !== root) return { ok: false, shape: false };
  if (!assign.findParent((p) => p.node === outer.node)) return { ok: false, shape: false };
  // 从这里起，形状已经像自替换包装：不满足的条件给出具体原因
  const bad = (reason: string): WrapperCheck => ({ ok: false, shape: true, reason });
  if (root.constantViolations.length !== 1 || root.constantViolations[0].node !== assign.node) return bad(`${name} 除了 ${name} = function… 之外还有别的赋值或重复声明`);
  if (outer.node.async || outer.node.generator || fn.node.async || fn.node.generator) return bad(`${name} 或被捕获的函数是 async 或生成器函数，调用的值不是解码结果`);

  // return R = F, R(p1, …, pn) 是外层函数体的最后一条语句
  const body = outer.node.body.body;
  const last = body[body.length - 1];
  if (!t.isReturnStatement(last) || !t.isSequenceExpression(last.argument)) return bad(`${name} 的最后一条语句不是 return ${name} = function…, ${name}(…)`);
  const seq = last.argument.expressions;
  if (seq.length !== 2 || seq[0] !== assign.node) return bad(`${name} 的最后一条 return 不是 ${name} = function…, ${name}(…) 两段`);
  const call = seq[1];
  if (!t.isCallExpression(call) || !t.isIdentifier(call.callee, { name })) return bad(`${name} 的最后一条 return 没有调用 ${name}`);
  const params = outer.node.params;
  if (!params.every((p) => t.isIdentifier(p))) return bad(`${name} 的形参不全是普通标识符`);
  if (call.arguments.length !== params.length) return bad(`${name} 委托时传入的参数个数与形参不同`);
  const reserved = new Set<string>([name, 'arguments']);
  for (let i = 0; i < params.length; i++) {
    const a = call.arguments[i];
    const pname = (params[i] as t.Identifier).name;
    reserved.add(pname);
    if (!t.isIdentifier(a, { name: pname })) return bad(`${name} 委托时第 ${i + 1} 个参数不是形参 ${pname}`);
    const pb = outer.scope.getBinding(pname);
    if (!pb || pb.kind !== 'param') return bad(`${name} 的形参 ${pname} 被重复声明`);
    // 形参只能在 F 内部被改写：F 只有在被调用之后才执行，委托时传入的仍是原参数
    if (pb.constantViolations.some((v) => !v.findParent((p) => p.node === fn.node))) return bad(`${name} 的形参 ${pname} 在委托之前可能被改写`);
  }
  // R 自身（F 等普通函数之外，箭头函数共用 R 的 arguments）读取 arguments：宽松模式下 arguments[i] = v 会改写形参
  let readsArguments = false;
  outer.get('body').traverse({
    Function(p) { if (!p.isArrowFunctionExpression()) p.skip(); },
    Identifier(p) { if (p.node.name === 'arguments') { readsArguments = true; p.stop(); } },
  });
  if (readsArguments) return bad(`${name} 在委托之前读取了 arguments，可能借它改写形参`);
  const idx = programIndex(outer);
  if (idx.evals.some((e) => isWithin(e, outer))) return bad(`${name} 内有 eval，可能改写形参或 ${name} 本身`);
  const prefix = wrapperPrefixProblem(outer, fn, reserved);
  if (prefix) return bad(prefix);
  return { ok: true };
}

/** 形状 3：root 是 fn 的自替换包装 */
export function isSelfReplacingWrapper(root: Binding, fn: NodePath<t.Function>): boolean {
  return checkWrapper(root, fn).ok;
}

/**
 * 2026-12-02 政采云湖南站：只回答「运行时这个名字指向的，是外层声明本身，或是它在第一次调用时换上的这个内层函数」——绑定指纹比对用。
 * 条件：外层是函数声明，内层是外层里 name = function … 的赋值，而且这是这个绑定唯一的一次改写。
 * 不像 isSelfReplacingWrapper 那样要求外层先执行的语句没有副作用（湖南站外层的 var B = E() 里夹着完整性校验）：
 * 那些条件关乎「调用外层等于调用内层」，这里只问页面上的函数是不是这两个之一
 */
export function isSelfReplacementOf(root: Binding, fn: NodePath<t.Function>): boolean {
  const outer = root.path;
  if (!outer.isFunctionDeclaration() || !outer.node.id) return false;
  const name = outer.node.id.name;
  const assign = fn.parentPath;
  if (!assign || !assign.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(assign.node.left, { name }) || assign.scope.getBinding(name) !== root) return false;
  if (!assign.findParent((p) => p.node === outer.node)) return false;
  return root.constantViolations.length === 1 && root.constantViolations[0].node === assign.node;
}

/** 根绑定是否指向 fn（形状 1 或 3）；形状像自替换包装但条件不满足时给出原因 */
/**
 * 2026-11-30 nhsa 实测：63402 个调用点经别名指向同一个自替换包装，每个调用点都重做一次包装证明
 * （pureHelperProblem 遍历 295 KB 的字符串数组函数），收集调用点用了 240 秒。证明只取决于根绑定和被捕获的函数，
 * 与调用点无关，按（绑定，函数节点）缓存。绑定对象来自一次作用域分析，AST 改动后重新分析会得到新的绑定对象，不会命中旧结果。
 */
const rootMatchCache = new WeakMap<Binding, WeakMap<t.Node, ReturnType<typeof rootMatchesUncached>>>();
function rootMatches(root: Binding, fn: NodePath<t.Function>): 'direct' | 'self-replacing' | Problem | null {
  let m = rootMatchCache.get(root);
  if (!m) { m = new WeakMap(); rootMatchCache.set(root, m); }
  if (m.has(fn.node)) return m.get(fn.node)!;
  const r = rootMatchesUncached(root, fn);
  m.set(fn.node, r);
  return r;
}

function rootMatchesUncached(root: Binding, fn: NodePath<t.Function>): 'direct' | 'self-replacing' | Problem | null {
  const target = functionOfBinding(root);
  if (target && target.node === fn.node) return reassignedOutside(root, target) ? null : 'direct';
  const w = checkWrapper(root, fn);
  if (w.ok) return 'self-replacing';
  if (w.shape) return { code: 'callee-wrapper-unsafe', message: `自替换包装不成立：${w.reason}` };
  return null;
}

/**
 * 判断 callPath 的被调用者（必须是普通标识符）是否只能指向 fn。
 * fn 是按捕获记录的入口位置在同一份 AST 中唯一定位到的函数。
 */
export function resolveCalleeIdentity(
  callPath: NodePath<t.CallExpression>,
  fn: NodePath<t.Function>,
  /** runtimeIdentity：调用方会在断点处核对绑定此刻指向的函数（见文件头「动态作用域」），只对没有别名的直接调用生效 */
  opts?: { runtimeIdentity?: boolean },
): CalleeIdentity {
  const callee = callPath.node.callee;
  if (!t.isIdentifier(callee)) return { ok: false, code: 'callee-not-identifier', message: `被调用者是 ${callee.type}，不是普通标识符，不进入替换候选` };
  if (fn.node.async || fn.node.generator) return { ok: false, code: 'callee-async-or-generator', message: '被捕获的函数是 async 或生成器函数，调用的值是 Promise 或迭代器，不是记录到的返回值' };
  const first = callPath.scope.getBinding(callee.name);
  if (!first) return { ok: false, code: 'callee-binding-unresolved', message: `${callee.name} 在该调用点的作用域里无法解析` };
  let binding: Binding = first;
  let ref: NodePath = callPath.get('callee') as unknown as NodePath;
  const chain = [callee.name];
  const seen = new Set<Binding>();
  let runtime: string | null = null;
  /** 链上声明在经典脚本顶层的 var / let 别名：别的脚本能改写，在页面里核对 */
  const globals: string[] = [];
  for (let depth = 0; depth <= MAX_ALIAS_DEPTH; depth++) {
    const name = chain[chain.length - 1];
    const direct = functionOfBinding(binding);
    const isRoot = !!direct && direct.node === fn.node;
    const dyn = dynamicScope(ref, binding, name, isRoot || binding.path.isFunctionDeclaration() ? 'binding-reassigned' : 'callee-alias-reassigned');
    // 断点处只核对调用点自己的名字（根名字），别名链上的每一层没法逐个核对
    const blocking = opts?.runtimeIdentity && chain.length === 1 ? dyn.hard : dyn.problem;
    if (blocking) return { ok: false, ...blocking };
    if (dyn.runtime) runtime = dyn.runtime;
    if (isRoot && reassignedOutside(binding, direct!)) {
      return { ok: false, code: 'binding-reassigned', message: `${name} 在函数外部被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const m = rootMatches(binding, fn);
    if (m && typeof m === 'object') return { ok: false, ...m };
    if (m) {
      const via = chain.length === 1 ? m : m === 'direct' ? 'alias' : 'alias+self-replacing';
      if (runtime) return { ok: true, via, chain, runtimeIdentity: runtime, runtimeNames: [name] };
      if (globals.length) return { ok: true, via, chain, runtimeIdentity: `${globals.join('、')} 是经典脚本顶层的别名，其他脚本可以改写它`, runtimeNames: globals };
      return { ok: true, via, chain };
    }
    // 调用点的名字是别名：eval 可能改写的是它，断点处按根名字核对看不到
    if (runtime) return { ok: false, code: 'callee-dynamic-scope', message: dyn.problem?.message ?? runtime };
    // 不是根：只接受函数作用域内、未被改写的 var X = Y
    if (seen.has(binding)) return { ok: false, code: 'callee-alias-cycle', message: `别名链 ${chain.join(' → ')} 出现循环` };
    seen.add(binding);
    const p: NodePath = binding.path;
    if (p.isVariableDeclarator() && binding.scope.path.isProgram()) {
      // 2026-12-01 jianyu360：ES module 里顶层的 const _=l 是模块私有的，别的脚本碰不到；经典脚本的顶层 const 也不能被任何脚本重新赋值
      // （同名的 window 属性遮不住它）。只有经典脚本的顶层 var（window 属性）和 let（各脚本共享的全局绑定）可能被别的脚本改写
      const kind = (p.parentPath?.node as t.VariableDeclaration | undefined)?.kind ?? 'var';
      const isModule = (binding.scope.path.node as t.Program).sourceType === 'module';
      if (!isModule && kind !== 'const') {
        if (opts?.runtimeIdentity) globals.push(name);
        else return { ok: false, code: 'callee-alias-global', message: `别名 ${name} 用 ${kind} 声明在经典脚本的全局作用域：其他脚本可以改写它（var 是 window 属性，let 是各脚本共享的全局绑定），无法确认它指向被捕获的函数` };
      }
    }
    if (!p.isVariableDeclarator() || !t.isIdentifier(p.node.init)) {
      return { ok: false, code: functionOfBinding(binding) ? 'callee-binding-mismatch' : 'callee-binding-unresolved',
        message: chain.length === 1
          ? `${name} 不是被捕获函数的绑定，也不是 var ${name} = <标识符> 形式的别名，无法确认它指向被捕获的函数`
          : `别名链 ${chain.join(' → ')} 的末端 ${name} 既不是被捕获的函数，也不是可证明的自替换包装` };
    }
    if (binding.constantViolations.length > 0) {
      return { ok: false, code: 'callee-alias-reassigned', message: `别名 ${name} 被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const next = p.node.init.name;
    const nb: Binding | undefined = p.scope.getBinding(next);
    if (!nb) return { ok: false, code: 'callee-binding-unresolved', message: `别名链 ${chain.join(' → ')} → ${next}：${next} 无法解析` };
    chain.push(next);
    ref = p.get('init') as unknown as NodePath;
    binding = nb;
  }
  return { ok: false, code: 'callee-alias-too-deep', message: `别名链超过 ${MAX_ALIAS_DEPTH} 层：${chain.slice(0, 5).join(' → ')} …` };
}

// ── 2026-12-01 chinabgao：解码包装函数（obfuscator.io 4.x 的 stringArrayWrappersType: 'function'）──

export type WrapperArg = string | number | boolean | null | undefined;
export type WrappedCall =
  | { ok: true; args: WrapperArg[]; chain: string[]; root: CalleeIdentity & { ok: true } }
  | { ok: false; code: string; message: string };

const MAX_WRAPPER_DEPTH = 8;
const BINARY_OPS = new Set(['+', '-', '*', '/', '%', '|', '&', '^', '<<', '>>', '>>>']);

/** 包装函数里的实参表达式：只含它自己的参数、数字 / 字符串字面量和算术运算；按调用点的字面量代入求值，不能求值返回 undefined 标记 */
const NOT_STATIC = Symbol('not-static');
function evalWrapperExpr(n: t.Node, params: Map<string, WrapperArg>): WrapperArg | typeof NOT_STATIC {
  if (t.isNumericLiteral(n) || t.isStringLiteral(n) || t.isBooleanLiteral(n)) return n.value;
  if (t.isNullLiteral(n)) return null;
  if (t.isIdentifier(n)) return params.has(n.name) ? params.get(n.name) : NOT_STATIC;
  if (t.isUnaryExpression(n) && (n.operator === '-' || n.operator === '+' || n.operator === '~' || n.operator === '!')) {
    const v = evalWrapperExpr(n.argument, params);
    if (v === NOT_STATIC) return NOT_STATIC;
    const x: any = v;
    return n.operator === '-' ? -x : n.operator === '+' ? +x : n.operator === '~' ? ~x : !x;
  }
  if (t.isBinaryExpression(n) && BINARY_OPS.has(n.operator) && !t.isPrivateName(n.left)) {
    const a: any = evalWrapperExpr(n.left, params);
    const b: any = evalWrapperExpr(n.right, params);
    if (a === NOT_STATIC || b === NOT_STATIC) return NOT_STATIC;
    switch (n.operator) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return a / b;
      case '%': return a % b;
      case '|': return a | b;
      case '&': return a & b;
      case '^': return a ^ b;
      case '<<': return a << b;
      case '>>': return a >> b;
      case '>>>': return a >>> b;
    }
  }
  return NOT_STATIC;
}

/** 字面量实参的值；不是字面量返回 NOT_STATIC */
function literalArg(n: t.Node): WrapperArg | typeof NOT_STATIC {
  return evalWrapperExpr(n, new Map());
}

/**
 * 包装函数的形状：参数都是普通标识符（函数里没有被改写），函数体只有一句 return F(…)，实参只由参数、字面量和算术组成；
 * 不是 async / 生成器，不读 arguments、this。符合时返回内层调用的路径
 */
function wrapperInnerCall(fnPath: NodePath<t.Function>): NodePath<t.CallExpression> | null {
  const f = fnPath.node;
  if (f.async || f.generator || !f.params.every((p) => t.isIdentifier(p))) return null;
  if (!t.isBlockStatement(f.body) || f.body.body.length !== 1) return null;
  const ret = f.body.body[0];
  if (!t.isReturnStatement(ret) || !t.isCallExpression(ret.argument) || !t.isIdentifier(ret.argument.callee)) return null;
  const names = new Set(f.params.map((p) => (p as t.Identifier).name));
  for (const name of names) {
    const b = fnPath.scope.getBinding(name);
    if (!b || b.kind !== 'param' || b.constantViolations.length > 0) return null;
  }
  const okArg = (a: t.Node): boolean => {
    if (t.isNumericLiteral(a) || t.isStringLiteral(a) || t.isBooleanLiteral(a) || t.isNullLiteral(a)) return true;
    if (t.isIdentifier(a)) return names.has(a.name);
    if (t.isUnaryExpression(a)) return ['-', '+', '~', '!'].includes(a.operator) && okArg(a.argument);
    if (t.isBinaryExpression(a)) return BINARY_OPS.has(a.operator) && !t.isPrivateName(a.left) && okArg(a.left) && okArg(a.right);
    return false;
  };
  if (!ret.argument.arguments.every((a) => okArg(a))) return null;
  // 混淆器的包装函数至少转发一个参数（function sU(a,b,d,e){return j(a- -0xb8,b);}）；不用参数的 function f(){return j(1);} 是普通函数，不当包装函数
  let usesParam = false;
  for (const a of ret.argument.arguments) t.traverseFast(a, (n) => { if (t.isIdentifier(n) && names.has(n.name)) usesParam = true; });
  if (!usesParam) return null;
  return (fnPath.get('body.body.0.argument') as unknown) as NodePath<t.CallExpression>;
}

/** 调用点的被调用者若是包装函数，返回它的函数路径（函数声明，或 const/let/var 声明的函数表达式；绑定没有被改写） */
function wrapperFunctionOf(callPath: NodePath<t.CallExpression>): { fn: NodePath<t.Function>; name: string; binding: Binding } | null {
  const callee = callPath.node.callee;
  if (!t.isIdentifier(callee)) return null;
  const b = callPath.scope.getBinding(callee.name);
  if (!b || b.constantViolations.length > 0) return null;
  let fn: NodePath | null = null;
  if (b.path.isFunctionDeclaration()) fn = b.path;
  else if (b.path.isVariableDeclarator() && t.isFunctionExpression(b.path.node.init)) fn = b.path.get('init') as unknown as NodePath;
  if (!fn || !fn.isFunction()) return null;
  return { fn: fn as NodePath<t.Function>, name: callee.name, binding: b };
}

/**
 * 调用 W(字面量…) 经过一个或多个包装函数最终调用 fn 时，算出 fn 实际收到的实参（都是字面量值）。
 * 每一层都要能证明：包装函数的绑定没被改写、不在 with / 直接 eval 能改写它的作用域里、函数体只有 return F(算术…)；
 * 最内层的 F 由 resolveCalleeIdentity 证明指向 fn。证明不了返回原因
 */
export function resolveWrappedCall(callPath: NodePath<t.CallExpression>, fn: NodePath<t.Function>, opts?: { runtimeIdentity?: boolean }): WrappedCall {
  let call = callPath;
  const first = callArgValues(call);
  if (!first) return { ok: false, code: 'wrapper-dynamic-arguments', message: '包装函数的调用实参不全是字面量（或只读常量对象的属性）' };
  let values: WrapperArg[] = first;
  const chain: string[] = [];
  for (let depth = 0; depth < MAX_WRAPPER_DEPTH; depth++) {
    const w = wrapperFunctionOf(call);
    if (!w) return { ok: false, code: 'wrapper-not-function', message: '被调用者不是可证明的包装函数（函数声明或未改写的函数表达式变量）' };
    const dyn = dynamicScopeProblem(call.get('callee') as unknown as NodePath, w.binding, w.name, 'callee-alias-reassigned');
    if (dyn) return { ok: false, ...dyn };
    if (w.fn.node === fn.node) return { ok: false, code: 'wrapper-is-root', message: '被调用者就是解码函数本身' };
    const inner = wrapperInnerCall(w.fn);
    if (!inner) return { ok: false, code: 'wrapper-shape', message: `${w.name} 的函数体不是只有一句 return F(参数的算术运算)` };
    chain.push(w.name);
    const params = new Map<string, WrapperArg>();
    (w.fn.node.params as t.Identifier[]).forEach((p, i) => params.set(p.name, values[i]));
    const next: WrapperArg[] = [];
    for (const a of inner.node.arguments) {
      const v = evalWrapperExpr(a, params);
      if (v === NOT_STATIC) return { ok: false, code: 'wrapper-shape', message: `${w.name} 的内层实参不能按字面量求值` };
      next.push(v);
    }
    values = next;
    const id = resolveCalleeIdentity(inner, fn, opts);
    if (id.ok) return { ok: true, args: values, chain: [...chain, ...id.chain], root: id };
    call = inner;
  }
  return { ok: false, code: 'wrapper-too-deep', message: `包装函数超过 ${MAX_WRAPPER_DEPTH} 层` };
}

/** 函数是不是包装函数（函数体只有一句 return F(参数的算术运算)），是则返回内层调用（收集调用点时沿包装函数往外找用） */
export function wrapperInnerCallOf(fnPath: NodePath<t.Function>): NodePath<t.CallExpression> | null {
  return wrapperInnerCall(fnPath);
}

// ── 2026-12-01 政采云：实参是只读常量对象的属性（obfuscator.io 4.x 的 stringArrayCallsTransform）──
// var _0x2f5ce2 = { _0x59eb48: 0x2e4, … }, _0x4050d5 = _0x4967; … _0x4050d5(_0x2f5ce2._0x59eb48)

const constObjectCache = new WeakMap<Binding, Map<string, WrapperArg> | null>();

/** 只读常量对象：对象字面量初值、值全是数字 / 字符串 / 布尔 / null 字面量（可带负号）、绑定没被改写、每处引用都是按固定键的读取 */
function constObjectOf(b: Binding): Map<string, WrapperArg> | null {
  if (constObjectCache.has(b)) return constObjectCache.get(b)!;
  const result = ((): Map<string, WrapperArg> | null => {
    if (!b.path.isVariableDeclarator() || !t.isObjectExpression(b.path.node.init) || b.constantViolations.length > 0) return null;
    const map = new Map<string, WrapperArg>();
    for (const p of b.path.node.init.properties) {
      if (!t.isObjectProperty(p) || p.computed) return null;
      const k = t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) ? p.key.value : null;
      if (k === null || k === '__proto__' || map.has(k)) return null;
      const v = literalArg(p.value as t.Node);
      if (v === NOT_STATIC) return null;
      map.set(k, v);
    }
    for (const r of b.referencePaths) {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return null;
      const key = !m.node.computed && t.isIdentifier(m.node.property) ? m.node.property.name : m.node.computed && t.isStringLiteral(m.node.property) ? m.node.property.value : null;
      if (key === null) return null;
      const mp = m.parentPath;
      if (mp?.isAssignmentExpression() && mp.node.left === m.node) return null;
      if (mp?.isUpdateExpression() || mp?.isUnaryExpression({ operator: 'delete' })) return null;
      if ((mp?.isCallExpression() || mp?.isNewExpression()) && (mp.node as any).callee === m.node) return null;
      if (mp?.isForXStatement() && mp.node.left === m.node) return null;
    }
    return map;
  })();
  constObjectCache.set(b, result);
  return result;
}

/**
 * 实参的静态值：字面量，或只读常量对象的属性（读的时候对象已经建好：同一函数里在声明之后，或在内层函数里）；
 * 2026-12-06 同花顺 chameleon：或只读数组表里的一项（t[3]、别名 o[44]，见 array-tables.ts）。求不出返回 NOT_STATIC
 */
function staticArg(argPath: NodePath): WrapperArg | typeof NOT_STATIC {
  const n = argPath.node;
  const lit = literalArg(n);
  if (lit !== NOT_STATIC) return lit;
  if (t.isMemberExpression(n) && n.computed && !t.isStringLiteral(n.property)) {
    const r = tableReadAt(argPath);
    return r && r.element.kind === 'literal' ? r.element.value : NOT_STATIC;
  }
  if (!t.isMemberExpression(n) || !t.isIdentifier(n.object)) return NOT_STATIC;
  const key = !n.computed && t.isIdentifier(n.property) ? n.property.name : n.computed && t.isStringLiteral(n.property) ? n.property.value : null;
  if (key === null) return NOT_STATIC;
  const b = argPath.scope.getBinding(n.object.name);
  if (!b) return NOT_STATIC;
  const map = constObjectOf(b);
  if (!map || !map.has(key)) return NOT_STATIC;
  const decl = b.path.node;
  const sameFn = argPath.getFunctionParent()?.node === b.path.getFunctionParent()?.node;
  if (sameFn && (n.start == null || decl.end == null || n.start < decl.end)) return NOT_STATIC;
  return map.get(key)!;
}

// ── 2026-12-06 同花顺 chameleon：被调函数读不到的实参位置 ──
// function Kn(){var r=arguments[t[31]];…}（t[31] 是 1）只读第 2 个实参；调用处 Kn(RegExp, "═┤╌", cn) 的第 1、3 个实参是陪衬，
// 可能是内置对象，也可能是另一次解码的结果。它们传什么都不影响结果：按 undefined 求值与核对，结果相同

const readArgsCache = new WeakMap<t.Node, Set<number> | 'all'>();
/**
 * 脚本里有没有 f.arguments / f.caller 这样的读法（宽松模式下能从外面拿到正在执行的函数的实参）。
 * 2026-12-06 7c 审查：属性名也可能是只读数组表里读出的字符串（Dec[t[0]]，t[0] 是 "arguments"）、变量或 Reflect.get 的实参。
 * 与表的证明用同一个判断（array-tables.ts scanReflective：出现 "arguments" / "caller" 字符串、with 语句也算）
 */
function readsArgumentsProperty(anyPath: NodePath): boolean {
  return readsArgumentsReflectively(anyPath);
}

/**
 * 函数读得到的实参位置：形参（没有剩余参数）的位置，加上经 arguments[常量下标] 读的位置（下标是整数字面量，或只读数组表里读出的整数）。
 * 用 arguments 的方式不全是这样（arguments.length、传出去、动态下标）、函数里有 eval / with、脚本里有 f.arguments 时返回 'all'
 */
function readArgPositions(fn: NodePath<t.Function>): Set<number> | 'all' {
  const hit = readArgsCache.get(fn.node);
  if (hit) return hit;
  const result = ((): Set<number> | 'all' => {
    const f = fn.node;
    if (f.params.some((p) => t.isRestElement(p))) return 'all';
    const read = new Set<number>(f.params.map((_, i) => i));
    if (t.isArrowFunctionExpression(f)) return read;
    let all = false;
    fn.traverse({
      Function(p) { if (!p.isArrowFunctionExpression()) p.skip(); },
      WithStatement() { all = true; },
      CallExpression(p) { if (t.isIdentifier(p.node.callee, { name: 'eval' })) all = true; },
      Identifier(p) {
        if (all || p.node.name !== 'arguments' || !p.isReferencedIdentifier()) return;
        const m = p.parentPath;
        if (!m?.isMemberExpression() || m.node.object !== p.node || !m.node.computed) { all = true; return; }
        const q = m.parentPath;
        if (q && ((q.isAssignmentExpression() && q.node.left === m.node) || q.isUpdateExpression() || q.isUnaryExpression({ operator: 'delete' }))) { all = true; return; }
        const prop = m.node.property;
        let k: unknown = t.isNumericLiteral(prop) ? prop.value : undefined;
        if (k === undefined) {
          const r = tableReadAt(m.get('property') as unknown as NodePath);
          if (r && r.element.kind === 'literal') k = r.element.value;
        }
        if (typeof k !== 'number' || !Number.isInteger(k) || k < 0) { all = true; return; }
        read.add(k);
      },
    });
    if (all || readsArgumentsProperty(fn)) return 'all';
    return read;
  })();
  readArgsCache.set(fn.node, result);
  return result;
}

/** 形参 b 在节点 n 处还没初始化：n 在同一个函数的某个形参（默认值、解构）里，而 b 是那个形参自己或后面的形参 */
function paramInTdz(b: Binding, n: t.Node): boolean {
  const fn = b.scope.block;
  if (!t.isFunction(fn) || typeof n.start !== 'number' || typeof n.end !== 'number') return false;
  const within = (p: t.Node, s: number | null | undefined, e: number | null | undefined): boolean =>
    typeof p.start === 'number' && typeof p.end === 'number' && typeof s === 'number' && typeof e === 'number' && p.start <= s && e <= p.end;
  const at = fn.params.findIndex((x) => within(x, n.start, n.end));
  if (at === -1) return false;
  const own = fn.params.findIndex((x) => within(x, b.identifier.start, b.identifier.end));
  return own === -1 || own >= at;
}

/** 求值实参本身没有副作用：字面量、只读数组表的读取、变量、内置对象的名字、this、函数表达式（with 语句里的名字可能落到对象的 getter 上，不算） */
function inertArg(a: NodePath): boolean {
  const n = a.node;
  if (literalArg(n) !== NOT_STATIC || t.isThisExpression(n) || t.isFunctionExpression(n) || t.isArrowFunctionExpression(n)) return true;
  if (a.findParent((p) => p.isWithStatement())) return false;
  if (t.isMemberExpression(n)) return !!tableReadAt(a);
  if (t.isIdentifier(n)) {
    const b = a.scope.getBinding(n.name);
    if (!b) return TABLE_GLOBALS.has(n.name);
    // 2026-12-06 7c 审查第二轮：形参的默认值里读自己或后面的形参，那时它还在暂时性死区里
    if (b.kind === 'param') return !paramInTdz(b, n);
    // catch 的参数在 Babel 里也记成 let（绑定的路径是整个 catch 子句）：进入 catch 体时已经有值
    if ((b.kind !== 'let' && b.kind !== 'const') || b.path.isCatchClause()) return true;
    // 2026-12-06 7c 审查：let / const 在声明执行之前读会抛错（暂时性死区）。只认同一个函数里、写在调用之前的声明
    // （switch 的各个 case 共用一个块，跳到后面的 case 会跳过前面的声明：不认）
    const declEnd = b.path.node.end;
    return typeof declEnd === 'number' && typeof n.start === 'number' && declEnd <= n.start
      && b.scope.getFunctionParent() === a.scope.getFunctionParent() && !b.scope.path.isSwitchStatement();
  }
  return false;
}

/**
 * 调用的实参是否都能静态求值（字面量，或只读常量对象的属性、只读数组表里的一项）。能则返回值列表，否则 null。
 * 收集调用点、求值计划、单次观测验证与预检共用。
 * fn：已经证明这个调用直接（或经别名）进入的函数。给出时，它读不到的位置上的实参只要本身没有副作用，就按 undefined 算
 * （自替换的解码函数第一次调用后执行的是换上去的函数，不要给）
 */
export function callArgValues(callPath: NodePath<t.CallExpression>, fn?: NodePath<t.Function>): WrapperArg[] | null {
  const out: WrapperArg[] = [];
  const args = callPath.get('arguments') as unknown as NodePath[];
  let read: Set<number> | 'all' | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.isSpreadElement() || a.isArgumentPlaceholder()) return null;
    const v = staticArg(a);
    if (v !== NOT_STATIC) { out.push(v); continue; }
    if (!fn) return null;
    read ??= readArgPositions(fn);
    if (read === 'all' || read.has(i) || !inertArg(a)) return null;
    out.push(undefined);
  }
  return out;
}

/** 实参不全是字面量、但能按上面的规则算出：求值与核对要按算出的值来。fn 同 callArgValues */
export function hasConstMemberArgs(callPath: NodePath<t.CallExpression>, fn?: NodePath<t.Function>): boolean {
  return callPath.node.arguments.some((a) => literalArg(a) === NOT_STATIC) && callArgValues(callPath, fn) !== null;
}

/** 证明了调用直接（或经别名）进入 fn、且 fn 不会把自己换掉时，读不到的实参位置才能按 undefined 算 */
export function argsCallee(identity: CalleeIdentity, fn: NodePath<t.Function>): NodePath<t.Function> | undefined {
  return identity.ok && (identity.via === 'direct' || identity.via === 'alias') ? fn : undefined;
}
