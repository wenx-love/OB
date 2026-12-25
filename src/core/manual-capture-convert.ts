/**
 * Phase 4.5：手动断点模式 → Phase 3.2 / Phase 4 验证流程的转换层。
 *
 * 纯函数，不碰 DOM，也不碰 chrome API。把「用户在暂停帧里对某个调用点求值」变成一条
 * 可交给 validateCaptures 的 DecoderCapture；每一步都宁可拒绝也不放宽：
 * 1. 调用位置必须被 AST 唯一定位到对解码函数的直接调用，参数必须全是字面量；
 * 2. 求值表达式一律取自源码里该调用节点的原文，不接受用户手输表达式；
 * 3. 求值前要在同一帧确认该标识符绑定的函数就是静态分析的那一个（函数文本指纹），
 *    防止局部或闭包变量遮蔽同名解码函数；
 * 4. 返回值必须完整、可表示为字面量。
 * 手动求值最多算一次观测：同一调用点重复求值只覆盖同一条记录，不累加观测次数。
 * 注意：这是在暂停时重新执行一次调用，不是读取原调用当时的返回值，状态依赖由后续验证层判断。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { CdpPosition } from './capture-plan.js';
import type { DecoderCapture, RuntimeValue } from './capture-types.js';
import { findCallPathsAt, findFunctionPathsByEntry, resolveFunctionName } from './ast-locate.js';
import { getScriptAst, type ValidationScript } from './capture-validation.js';
import { resolveCalleeIdentity, isSelfReplacingWrapper, isSelfReplacementOf, resolveWrappedCall, wrapperInnerCallOf, callArgValues, hasConstMemberArgs, argsCallee, type WrapperArg, type CalleeIdentity } from './callee-identity.js';
import _traverseModule from '@babel/traverse';

const _traverse = (typeof _traverseModule === 'function' ? _traverseModule : (_traverseModule as any).default) as typeof _traverseModule;

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const MAX_STRING_ARG = 2000;
const MAX_EXPRESSION = 1000;
const FINGERPRINT_EDGE = 120;

/** 手动记录的序号起点：远大于引擎序号，避免干扰数组旋转阶段与稳定阶段的先后判断 */
export const MANUAL_SEQ_BASE = 1000000000;

export type ManualRejectCode =
  | 'invalid-input'
  | 'callee-identity'
  | 'root-not-global'
  | 'script-offset'
  | 'ast-unavailable'
  | 'function-not-found'
  | 'function-ambiguous'
  | 'function-name-mismatch'
  | 'call-not-found'
  | 'call-ambiguous'
  | 'not-direct-call'
  | 'binding-mismatch'
  | 'non-literal-argument'
  | 'argument-too-long'
  | 'expression-too-long'
  | 'probe-failed'
  | 'probe-mismatch'
  | 'return-missing'
  | 'return-truncated'
  | 'return-not-literal'
  | 'side-effect-blocked'
  | 'identity-unchecked'
  | 'identity-mismatch';

export interface ManualReject {
  ok: false;
  code: ManualRejectCode;
  message: string;
  /** 仅 side-effect-blocked：把「V8 拒绝了这次求值」记成一条手动来源的失败记录。验证层判为证据不足，不进入替换候选，也不会拖累同一组里已有的自动观测 */
  blocked?: DecoderCapture;
}

export interface ManualPlan {
  ok: true;
  scriptId: string;
  functionName: string;
  /** 解码函数入口（与 Phase 3 的 functionLocation 同一口径，行列均从 0 开始） */
  functionLocation: CdpPosition;
  /** 调用点位置（CallExpression 起点，行列均从 0 开始） */
  callLocation: CdpPosition;
  /** 要在暂停帧里求值的表达式：源码里该调用节点的原文 */
  expression: string;
  args: RuntimeValue[];
  /** 在同一帧先求值的绑定探针：返回解码函数文本的指纹 */
  bindingProbe: string;
  /** 静态分析得到的解码函数文本指纹，探针结果必须与它完全相等 */
  bindingFingerprint: string;
  /**
   * 2026-12-01 jianyu360：解码函数是可证明的自替换包装（function l(n,x){…return l=function(e,o){…},l(n,x)}）时，
   * 第一次调用之后 l 指向内层函数、之前指向外层函数。这里放另一层函数的指纹，探针结果与 bindingFingerprint 或它相等都算同一个解码函数。
   * 2026-12-02 政采云湖南站：条件放宽为 isSelfReplacementOf（l 唯一的一次改写就是外层里的 l = function …），不再要求外层先执行的语句
   * 没有副作用——指纹只用来认出页面上的函数是这两个之一；值来自页面帧里的求值或经运行时值核对的沙箱，不靠「外层等于内层」的推理
   */
  altFingerprints?: string[];
  /** 调用点怎样指向解码函数：direct 为直接调用；alias / self-replacing / alias+self-replacing 由 resolveCalleeIdentity 证明 */
  via: 'direct' | 'alias' | 'self-replacing' | 'alias+self-replacing' | 'wrapper';
  /** 调用点处的原调用文本（别名调用时与 expression 不同） */
  callText: string;
  /**
   * 2026-12-04 易盾：脚本里有内容无法读取、可能给解码函数的绑定重新赋值的 eval（见 callee-identity.ts「动态作用域」）。
   * 有这一项时，断点处还要只读地取根名字此刻指向的函数，[[FunctionLocation]] 落在 starts 里的某个函数上（解码函数本身，
   * 自替换包装时也可以是另一层）才组装记录。reason 写进记录，验证与预检据此对这个位置放行同一条 eval。
   * 2026-12-25：经典脚本顶层的 var / let 别名（别的脚本能改写）也这样核对。names 是要核对的名字，每一个都要通过
   */
  runtimeIdentity?: { reason: string; starts: number[]; names: string[] };
}

export interface ManualEvalOutcome {
  success: boolean;
  result?: RuntimeValue;
  error?: string;
  /** V8 的 throwOnSideEffect 拒绝了这次求值（EvalError: Possible side-effect in debug-evaluate） */
  sideEffectBlocked?: boolean;
}

function reject(code: ManualRejectCode, message: string): ManualReject {
  return { ok: false, code, message };
}

/** V8 拒绝求值时留下的记录：captureStatus 为 capture-failed，origin 为 manual；同一调用点重复被拒得到同一个 key，不累加 */
function blockedCapture(plan: ManualPlan, detail: string | undefined, meta: { scriptUrl: string; seq: number; timestamp: number }): DecoderCapture {
  const fl = plan.functionLocation;
  const cl = plan.callLocation;
  return {
    key: ['manual-blocked', plan.scriptId, fl.lineNumber, fl.columnNumber, cl.lineNumber, cl.columnNumber, JSON.stringify(plan.args)].join('|'),
    scriptId: plan.scriptId,
    scriptUrl: meta.scriptUrl,
    functionName: plan.functionName,
    functionLocation: { ...fl },
    callLocation: { ...cl },
    callLocations: [{ ...cl }],
    arguments: plan.args.map((a) => ({ ...a })),
    captureStatus: 'capture-failed',
    reason: 'side-effect-blocked: ' + (detail ?? 'V8 throwOnSideEffect rejected the evaluation'),
    origin: 'manual',
    count: 1,
    firstSeq: meta.seq,
    lastSeq: meta.seq,
    timestamp: meta.timestamp,
  };
}

/** 函数文本指纹：长度 + 头尾各 120 个字符。页面侧探针用同样的算法 */
export function fingerprintOf(text: string): string {
  return JSON.stringify([text.length, text.slice(0, FINGERPRINT_EDGE), text.slice(-FINGERPRINT_EDGE)]);
}

/**
 * 2026-12-01 政采云实测：页面改写了 Function.prototype.toString（常见于给 XHR 等挂钩子后伪装成原生函数），
 * 断点处调用它就是执行页面代码，V8 按副作用拒绝绑定探针。这时由面板只读地取函数对象的 [[FunctionLocation]]
 * （V8 给的是函数头里参数表的位置），在本脚本源码里找到函数头包含这个位置的函数，按它的源码文字算指纹——
 * Function.prototype.toString 原本返回的正是这段源码，指纹算法与探针相同，之后照常与 bindingFingerprint 比对。
 * 位置不在这个脚本里、找不到函数时返回 null（照旧当作探针失败）
 */
export function fingerprintAtFunctionLocation(script: ValidationScript, loc: { scriptId: string; lineNumber: number; columnNumber: number }): string | null {
  const off = offsetOfRuntimeLocation(script, loc);
  if (off === null) return null;
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fn = functionNodeAtOffset(ast, off);
  if (!fn || fn.start == null || fn.end == null) return null;
  return fingerprintOf(script.source.slice(fn.start, fn.end));
}

/** 函数头（从函数开头到函数体之前）包含 offset 的最内层函数 */
function functionNodeAtOffset(ast: t.File, offset: number): t.Function | null {
  let best: t.Function | null = null;
  _traverse(ast, {
    Function(p: any) {
      const n = p.node;
      if (n.start == null || n.end == null || n.body.start == null) return;
      if (n.start > offset || n.end <= offset) { p.skip(); return; }
      if (offset < n.body.start && (!best || n.start >= (best.start ?? 0))) best = n;
    },
  } as any);
  return best;
}

/** 运行时位置（CDP 坐标）在本脚本源码里的偏移；位置不在这个脚本里返回 null */
function offsetOfRuntimeLocation(script: ValidationScript, loc: { scriptId: string; lineNumber: number; columnNumber: number }): number | null {
  if (loc.scriptId !== script.scriptId) return null;
  const sl = script.startLine ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - (script.startColumn ?? 0) : loc.columnNumber;
  if (line < 0 || col < 0) return null;
  const src = script.source;
  let off = 0;
  for (let l = 0; l < line; l++) { const i = src.indexOf('\n', off); if (i < 0) return null; off = i + 1; }
  return off + col;
}

/**
 * 2026-12-04 易盾：计划带 runtimeIdentity 时，断点处根名字此刻指向的函数是不是静态分析的那一个。
 * loc 是面板只读地求值根名字、从函数对象的 [[FunctionLocation]] 取到的位置（viaBind：经 [[TargetFunction]] 找到的，即 bind 出来的函数）。
 * 文本指纹只说明「函数文字相同」，eval 可以造一个文字相同、闭包不同的函数；定义位置还要落在这个脚本里同一个函数上。
 * 通过返回 null，否则返回原因。计划没有 runtimeIdentity 时不用核对，返回 null
 */
export function runtimeIdentityProblem(
  script: ValidationScript,
  plan: ManualPlan,
  loc: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean } | null | undefined,
  /** 核对的是哪个名字（plan.runtimeIdentity.names 之一） */
  name = plan.runtimeIdentity?.names[0] ?? '',
): string | null {
  const ri = plan.runtimeIdentity;
  if (!ri) return null;
  if (!loc) return `读不到 ${name} 此刻指向的函数的定义位置`;
  if (loc.viaBind) return `${name} 此刻是 bind 出来的函数，不是解码函数本身`;
  if (plan.scriptId !== script.scriptId) return '计划与脚本不是同一个';
  const off = offsetOfRuntimeLocation(script, loc);
  if (off === null) return `${name} 此刻指向的函数定义在别的脚本或 eval 代码里（scriptId ${loc.scriptId}）`;
  const { ast } = getScriptAst(script);
  const fn = ast ? functionNodeAtOffset(ast, off) : null;
  if (!fn || fn.start == null || !ri.starts.includes(fn.start)) return `${name} 此刻指向的函数定义在 ${loc.lineNumber + 1}:${loc.columnNumber + 1}，不是静态分析的解码函数`;
  return null;
}

function bindsTo(declNode: t.Node, fn: t.Function): boolean {
  if (declNode === fn) return true;
  return t.isVariableDeclarator(declNode) && declNode.init === fn;
}

/**
 * 为「在暂停帧里对某个调用点求值」制定计划。任何一项对不上就拒绝，不做降级。
 * functionEntry 与 Phase 3 的 functionLocation 同一口径（computeCapturePlan 的 entry）。
 */
export function planManualCapture(
  script: ValidationScript,
  functionEntry: CdpPosition,
  functionName: string,
  callLocation: CdpPosition,
): ManualPlan | ManualReject {
  if (!IDENT.test(functionName)) return reject('invalid-input', '解码函数名不是合法标识符：' + functionName);
  if (!script || !script.scriptId || typeof script.source !== 'string') return reject('invalid-input', '脚本信息不完整（缺少 scriptId 或源码）');
  // 2026-12-04 DeepSeek 复核问题 4a：内联脚本（在文档里有起始行列）原来一律拒绝。手动计划的入口与调用位置都是按这段源码算的
  // （computeCapturePlan、collectDecoderCallSites 只看源码），与运行时位置比较的地方（offsetOfRuntimeLocation）已经减去起始行列，
  // 所以手动求值不需要换算；断点自动记录的位置来自运行时，那条路径仍然拒绝（capture-validation.ts）
  const { ast } = getScriptAst(script);
  if (!ast) return reject('ast-unavailable', '脚本源码无法解析为 AST');

  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length === 0) return reject('function-not-found', '源码里找不到入口位置对应的函数');
  if (fns.length > 1) return reject('function-ambiguous', '入口位置对应多个函数，无法确定是哪一个');
  const fn = fns[0];
  if (resolveFunctionName(fn) !== functionName) {
    return reject('function-name-mismatch', `入口位置的函数名是 ${resolveFunctionName(fn) ?? '(匿名)'}，不是 ${functionName}`);
  }

  const hits = findCallPathsAt(ast, callLocation);
  if (hits.length === 0) return reject('call-not-found', '该位置不是任何 CallExpression 的起点');
  if (hits.length > 1) return reject('call-ambiguous', `该位置对应 ${hits.length} 个 CallExpression，无法唯一确定`);
  const hit = hits[0];
  const call = hit.path.node;
  if (hit.kind !== 'call-start' || !t.isIdentifier(call.callee)) {
    return reject('not-direct-call', `该位置不是对 ${functionName} 的普通标识符调用（成员调用或其他形式）`);
  }
  // 2026-11-28：jsjiami 的业务调用全部经别名（_0x28f994(871, ")VuD")）。别名调用用与 dry-run 相同的被调用者身份证明；
  // 求值时改用全局的根名字加同样的字面量实参：用户的断点不一定落在别名可见的作用域里，而证明保证经别名调用与经根名字调用进入同一个函数
  let via: ManualPlan['via'] = 'direct';
  let evalName = functionName;
  let runtimeIdentity: ManualPlan['runtimeIdentity'];
  const toCheck = (id: CalleeIdentity): void => { if (id.ok && id.runtimeIdentity) runtimeIdentity = { reason: id.runtimeIdentity, starts: identityStarts(fn), names: id.runtimeNames ?? [] }; };
  /** 调用直接或经别名进入 fn（不是自替换）：fn 读不到的实参位置按 undefined 算 */
  let argsFn: NodePath<t.Function> | undefined;
  if (call.callee.name === functionName) {
    const binding = hit.path.scope.getBinding(functionName);
    if (!binding || !bindsTo(binding.path.node, fn.node)) {
      return reject('binding-mismatch', `该调用点处的 ${functionName} 没有绑定到已分析的解码函数（被局部或闭包变量遮蔽，或不是 function / var 声明）`);
    }
    // 2026-12-04 易盾：内容无法读取的 eval 可能给它重新赋值时，断点处还要核对它此刻指向的函数
    const id = resolveCalleeIdentity(hit.path as any, fn, { runtimeIdentity: true });
    toCheck(id);
    argsFn = argsCallee(id, fn);
  } else {
    let identity: CalleeIdentity = resolveCalleeIdentity(hit.path as any, fn, { runtimeIdentity: true });
    toCheck(identity);
    // 2026-12-01 chinabgao：经包装函数（function sU(a,b,d,e){return j(a- -0xb8,b);}）调用解码函数：按根名字和算出的实参求值
    let wrapped: WrapperArg[] | null = null;
    if (!identity.ok) {
      const w = resolveWrappedCall(hit.path as any, fn, { runtimeIdentity: true });
      if (!w.ok) return reject('callee-identity', `${call.callee.name} 不能证明指向 ${functionName}：${identity.message}；按包装函数也不成立：${w.message}`);
      identity = w.root;
      toCheck(identity);
      wrapped = w.args;
    }
    if (!identity.ok) return reject('callee-identity', identity.message);
    const rootName = identity.chain[identity.chain.length - 1];
    // 根名字在函数定义处的外层作用域里解析：函数声明、var f = function、自替换的 R = F 三种形状都适用
    // 2026-12-01 政采云：解码函数声明在函数体里（整段 OB 包在 (function(){…})() 里），根名字不在全局作用域。
    // 照样按根名字求值：暂停帧看不见它就求值失败（不会算错）；看得见同名的别的函数时，绑定指纹（bindingProbe）对不上会拒绝
    const rootBinding = fn.parentPath?.scope.getBinding(rootName);
    if (!rootBinding) return reject('root-not-global', `别名链的根 ${rootName} 在解码函数所在的作用域里找不到`);
    via = wrapped ? 'wrapper' : identity.via;
    evalName = rootName;
    if (wrapped) {
      const plan = wrapperPlan(script, functionEntry, functionName, callLocation, call, fn, rootName, wrapped);
      return plan.ok && runtimeIdentity ? { ...plan, runtimeIdentity } : plan;
    }
    argsFn = argsCallee(identity, fn);
  }
  // 实参里有只读常量对象的属性：按根名字和算出的值求值（暂停帧不一定看得见那个对象）
  // 2026-12-06 同花顺 chameleon：或只读数组表里的一项；解码函数读不到的位置上的陪衬实参按 undefined 算
  if (hasConstMemberArgs(hit.path as any, argsFn)) {
    const vals = callArgValues(hit.path as any, argsFn)!;
    const plan = wrapperPlan(script, functionEntry, functionName, callLocation, call, fn, evalName, vals);
    return plan.ok ? { ...plan, via, ...(runtimeIdentity ? { runtimeIdentity } : {}) } : plan;
  }

  const args: RuntimeValue[] = [];
  for (let i = 0; i < call.arguments.length; i++) {
    const a = call.arguments[i];
    if (t.isStringLiteral(a)) {
      if (a.value.length > MAX_STRING_ARG) return reject('argument-too-long', `参数[${i}] 超过 ${MAX_STRING_ARG} 个字符，运行时记录会被截断`);
      args.push({ type: 'string', value: a.value });
    } else if (t.isNumericLiteral(a)) {
      args.push({ type: 'number', value: a.value });
    } else if (t.isBooleanLiteral(a)) {
      args.push({ type: 'boolean', value: a.value });
    } else {
      return reject('non-literal-argument', `参数[${i}] 不是字符串、数字或布尔字面量，不能确定参数值`);
    }
  }

  if (call.start == null || call.end == null || fn.node.start == null || fn.node.end == null) {
    return reject('invalid-input', 'AST 节点缺少偏移信息');
  }
  const callText = script.source.slice(call.start, call.end);
  const expression = via === 'direct'
    ? callText
    : evalName + '(' + call.arguments.map((a) => script.source.slice(a.start!, a.end!)).join(', ') + ')';
  if (expression.length === 0 || expression.length > MAX_EXPRESSION) {
    return reject('expression-too-long', `调用表达式长度 ${expression.length} 超出允许范围`);
  }
  const fingerprint = fingerprintOf(script.source.slice(fn.node.start, fn.node.end));
  const probe = bindingProbeFor(evalName);
  const alt = wrapperPartnerFingerprints(script.source, fn);

  return {
    ok: true,
    scriptId: script.scriptId,
    functionName,
    functionLocation: { lineNumber: functionEntry.lineNumber, columnNumber: functionEntry.columnNumber },
    callLocation: { lineNumber: callLocation.lineNumber, columnNumber: callLocation.columnNumber },
    expression,
    args,
    bindingProbe: probe,
    bindingFingerprint: fingerprint,
    ...(alt.length ? { altFingerprints: alt } : {}),
    via,
    callText,
    ...(runtimeIdentity ? { runtimeIdentity } : {}),
  };
}

/**
 * 自替换包装的另一层函数的指纹：fn 是外层函数声明 R 时，找它里面 R = function… 且能证明是自替换包装的内层函数；
 * fn 是内层函数时，取外层 R 的声明。证明不成立时返回空数组（探针仍只认 fn 本身）
 */
function wrapperPartnerFingerprints(source: string, fn: any): string[] {
  const out: string[] = [];
  for (const n of wrapperPartners(fn)) if (n.start != null && n.end != null) out.push(fingerprintOf(source.slice(n.start, n.end)));
  return out;
}

/** 自替换包装的另一层函数节点（见 wrapperPartnerFingerprints） */
function wrapperPartners(fn: any): t.Function[] {
  const out: t.Function[] = [];
  if (t.isFunctionDeclaration(fn.node) && fn.node.id) {
    const name = fn.node.id.name;
    const root = fn.parentPath?.scope.getBinding(name);
    if (!root || root.path.node !== fn.node) return out;
    for (const v of root.constantViolations) {
      if (!v.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(v.node.left, { name })) continue;
      const inner = v.get('right');
      if (!inner.isFunctionExpression() || !isSelfReplacementOf(root, inner as any)) continue;
      out.push(inner.node);
    }
  } else {
    const assign = fn.parentPath;
    if (assign?.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(assign.node.left)) {
      const root = assign.scope.getBinding(assign.node.left.name);
      if (root && root.path.isFunctionDeclaration() && isSelfReplacementOf(root, fn)) out.push(root.path.node);
    }
  }
  return out;
}

/** 断点处核对身份时认的函数起点：解码函数本身，以及自替换包装的另一层 */
function identityStarts(fn: any): number[] {
  return [fn.node, ...wrapperPartners(fn)].map((n: t.Function) => n.start).filter((x): x is number => typeof x === 'number');
}

/** 字面量值写回成源码 */
function literalText(v: WrapperArg): string {
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' && Object.is(v, -0)) return '-0';
  return String(v);
}

/** 经包装函数的调用：表达式是根名字加算出的实参，记录的实参也是算出的（解码函数实际收到的） */
function wrapperPlan(script: ValidationScript, functionEntry: CdpPosition, functionName: string, callLocation: CdpPosition, call: t.CallExpression, fn: any, rootName: string, values: WrapperArg[]): ManualPlan | ManualReject {
  const args: RuntimeValue[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'string') {
      if (v.length > MAX_STRING_ARG) return reject('argument-too-long', `参数[${i}] 超过 ${MAX_STRING_ARG} 个字符`);
      args.push({ type: 'string', value: v });
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return reject('non-literal-argument', `参数[${i}] 算出 ${v}，不能表示为普通数字字面量`);
      args.push({ type: 'number', value: v });
    } else if (typeof v === 'boolean') args.push({ type: 'boolean', value: v });
    else if (v === null) args.push({ type: 'null', value: null } as RuntimeValue);
    else args.push({ type: 'undefined' } as RuntimeValue);
  }
  if (call.start == null || call.end == null || fn.node.start == null || fn.node.end == null) return reject('invalid-input', 'AST 节点缺少偏移信息');
  const expression = rootName + '(' + values.map(literalText).join(', ') + ')';
  if (expression.length > MAX_EXPRESSION) return reject('expression-too-long', `调用表达式长度 ${expression.length} 超出允许范围`);
  const alt = wrapperPartnerFingerprints(script.source, fn);
  return {
    ok: true,
    scriptId: script.scriptId,
    functionName,
    functionLocation: { lineNumber: functionEntry.lineNumber, columnNumber: functionEntry.columnNumber },
    callLocation: { lineNumber: callLocation.lineNumber, columnNumber: callLocation.columnNumber },
    expression,
    args,
    bindingProbe: bindingProbeFor(rootName),
    bindingFingerprint: fingerprintOf(script.source.slice(fn.node.start, fn.node.end)),
    ...(alt.length ? { altFingerprints: alt } : {}),
    via: 'wrapper',
    callText: script.source.slice(call.start, call.end),
  };
}

/**
 * 用帧里的真实求值结果组装 DecoderCapture。绑定探针对不上、返回值不完整或不是字面量就拒绝。
 * key 带 manual 前缀；同一调用点同一结果的重复求值得到同一个 key，不会累加观测次数。
 * identity：计划带 runtimeIdentity 时，面板在同一帧里用 runtimeIdentityProblem 核对的结果（null 为通过）；没有核对（undefined）也拒绝。
 */
export function buildManualCapture(
  plan: ManualPlan,
  probe: ManualEvalOutcome,
  evaluated: ManualEvalOutcome,
  meta: { scriptUrl: string; seq: number; timestamp: number },
  identity?: string | null,
): { ok: true; capture: DecoderCapture } | ManualReject {
  const pv = probe.success ? probe.result : undefined;
  if (!pv || pv.type !== 'string' || typeof pv.value !== 'string') {
    return reject('probe-failed', `无法在该帧确认 ${plan.functionName} 的绑定：${probe.error ?? '没有返回值'}`);
  }
  if (pv.truncated || (pv.value !== plan.bindingFingerprint && !(plan.altFingerprints ?? []).includes(pv.value))) {
    return reject('probe-mismatch', `该帧里的 ${plan.functionName} 与静态分析的解码函数不是同一个（函数文本指纹不一致）：可能被遮蔽、被重新赋值，或脚本已变化`);
  }
  if (plan.runtimeIdentity) {
    if (identity === undefined) return reject('identity-unchecked', `${plan.runtimeIdentity.reason}；断点处没有核对它此刻指向的函数`);
    if (identity !== null) return reject('identity-mismatch', `${plan.runtimeIdentity.reason}；断点处核对：${identity}`);
  }
  if (evaluated.sideEffectBlocked === true) {
    return {
      ...reject('side-effect-blocked', `V8 的 throwOnSideEffect 拒绝了 ${plan.expression} 的求值（可能有副作用）：${evaluated.error ?? ''}。已记为证据不足，不会自动降级重试，也不会被替换`),
      blocked: blockedCapture(plan, evaluated.error, meta),
    };
  }
  const rv = evaluated.success ? evaluated.result : undefined;
  if (!rv) return reject('return-missing', `在帧中求值 ${plan.expression} 失败：${evaluated.error ?? '没有返回值'}`);
  if (rv.truncated) return reject('return-truncated', '返回值被截断，不是完整值');
  const literalType = rv.type === 'string' || rv.type === 'number' || rv.type === 'boolean' || rv.type === 'null';
  if (!literalType || rv.unserializable !== undefined || (rv.type !== 'null' && rv.value === undefined)) {
    return reject('return-not-literal', `返回值类型 ${rv.type} 不能表示为字面量`);
  }

  const returnValue: RuntimeValue = { ...rv };
  const fl = plan.functionLocation;
  const cl = plan.callLocation;
  const key = ['manual', plan.scriptId, fl.lineNumber, fl.columnNumber, cl.lineNumber, cl.columnNumber, JSON.stringify(plan.args), JSON.stringify(returnValue)].join('|');
  return {
    ok: true,
    capture: {
      key,
      scriptId: plan.scriptId,
      scriptUrl: meta.scriptUrl,
      functionName: plan.functionName,
      functionLocation: { ...fl },
      callLocation: { ...cl },
      callLocations: [{ ...cl }],
      arguments: plan.args.map((a) => ({ ...a })),
      returnValue,
      captureStatus: 'success',
      origin: 'manual',
      count: 1,
      firstSeq: meta.seq,
      lastSeq: meta.seq,
      timestamp: meta.timestamp,
      ...(plan.runtimeIdentity ? { runtimeIdentity: plan.runtimeIdentity.reason } : {}),
    },
  };
}

// ── 2026-11-28：手动断点模式列出调用点（含别名调用），并按暂停位置排序 ──

/** 在暂停帧里求值的函数文本指纹探针：返回 name 指向的函数文本的长度与首尾片段（只读，不调用该函数） */
export function bindingProbeFor(name: string): string {
  return `(function(f){var s=Function.prototype.toString.call(f);return JSON.stringify([s.length,s.slice(0,${FINGERPRINT_EDGE}),s.slice(-${FINGERPRINT_EDGE})])})(${name})`;
}

export interface DecoderCallSite {
  /** 调用表达式起点（行列从 0 开始，与 CDP 同口径） */
  call: CdpPosition;
  /** 调用表达式在源码里的起止偏移 */
  start: number;
  end: number;
  callText: string;
  via: ManualPlan['via'];
  /** 断点处还要核对解码函数的绑定（见 ManualPlan.runtimeIdentity）：原因 */
  runtimeIdentity?: string;
}

/**
 * 从解码函数的根绑定出发，沿 `var X = Y` 别名链收集所有调用；只保留实参全是字面量、
 * 并且 resolveCalleeIdentity 能证明只指向这个函数的调用点（与 dry-run 同一判定）。
 * 2026-12-04 易盾：只差一条内容无法读取、遮蔽不到调用点的 eval 的直接调用也列出（带 runtimeIdentity），断点处核对绑定后才取值。
 */
export function collectDecoderCallSites(script: ValidationScript, functionEntry: CdpPosition): DecoderCallSite[] {
  const { ast } = getScriptAst(script);
  if (!ast) return [];
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length !== 1) return [];
  const fn = fns[0];
  const parent = fn.parentPath;
  const rootName = t.isFunctionDeclaration(fn.node) && fn.node.id ? fn.node.id.name
    : parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id) ? parent.node.id.name
    : parent?.isAssignmentExpression() && t.isIdentifier(parent.node.left) ? parent.node.left.name
    : null;
  if (!rootName) return [];
  const root = parent!.scope.getBinding(rootName);
  if (!root) return [];
  const family = new Set([root]);
  const queue = [root];
  const out: DecoderCallSite[] = [];
  const seen = new Set<t.Node>();
  const literal = (a: t.Node) => t.isStringLiteral(a) || t.isNumericLiteral(a) || t.isBooleanLiteral(a)
    || (t.isUnaryExpression(a, { operator: '-' }) && t.isNumericLiteral(a.argument));
  while (queue.length) {
    const b = queue.shift()!;
    for (const ref of b.referencePaths) {
      const par = ref.parentPath!;
      if (par.isVariableDeclarator() && par.node.init === ref.node && t.isIdentifier(par.node.id)) {
        const nb = par.scope.getBinding(par.node.id.name);
        if (nb && !family.has(nb)) { family.add(nb); queue.push(nb); }
        continue;
      }
      if (!par.isCallExpression() || par.node.callee !== ref.node || seen.has(par.node)) continue;
      // 2026-12-01 chinabgao：这个调用是包装函数（函数体只有 return F(参数的算术)）的全部内容：包装函数的调用也通往解码函数，沿它往外找
      const owner = par.parentPath?.isReturnStatement() ? par.getFunctionParent() : null;
      if (owner && wrapperInnerCallOf(owner as any)?.node === par.node) {
        const wb = owner.isFunctionDeclaration() && owner.node.id ? owner.parentPath?.scope.getBinding(owner.node.id.name)
          : owner.parentPath?.isVariableDeclarator() && t.isIdentifier(owner.parentPath.node.id) ? owner.parentPath.scope.getBinding(owner.parentPath.node.id.name) : undefined;
        if (wb && wb.path.node === (owner.isFunctionDeclaration() ? owner.node : owner.parentPath!.node) && !family.has(wb)) { family.add(wb); queue.push(wb); }
        // 内层调用本身实参全是字面量时，它也是一个调用点（下面照常判断）
      }
      seen.add(par.node);
      const call = par.node;
      // 2026-12-01 政采云：实参也可以是只读常量对象的属性（_0x4050d5(_0x2f5ce2._0x59eb48)）
      // 2026-12-06 同花顺 chameleon：或只读数组表里的一项；解码函数读不到的位置上是什么都行（只在调用直接或经别名进入它时）
      const plain = call.arguments.every((x) => literal(x)) || !!callArgValues(par as any);
      if (!plain && !callArgValues(par as any, fn)) continue;
      let via: ManualPlan['via'];
      let identity = resolveCalleeIdentity(par as any, fn, { runtimeIdentity: true });
      if (identity.ok) {
        if (!plain && !argsCallee(identity, fn)) continue;
        via = identity.via;
      } else {
        if (!plain) continue;
        const w = resolveWrappedCall(par as any, fn, { runtimeIdentity: true });
        if (!w.ok) continue;
        identity = w.root;
        via = 'wrapper';
      }
      if (call.loc == null || call.start == null || call.end == null) continue;
      out.push({
        call: { lineNumber: call.loc.start.line - 1, columnNumber: call.loc.start.column },
        start: call.start,
        end: call.end,
        callText: script.source.slice(call.start, call.end),
        via,
        ...(identity.ok && identity.runtimeIdentity ? { runtimeIdentity: identity.runtimeIdentity } : {}),
      });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

/** 与 V8 一致的行终止符（\r\n、\n、\r、 、 ）下，每一行的起始偏移 */
function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 13 && source.charCodeAt(i + 1) === 10) { starts.push(i + 2); i++; }
    else if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) starts.push(i + 1);
  }
  return starts;
}

export interface RankedCallSite extends DecoderCallSite {
  /** 0：与暂停位置在同一个函数里；1：在暂停所在函数里嵌套的函数中；2：其他位置 */
  rank: 0 | 1 | 2;
  /** 与暂停位置的字符距离 */
  distance: number;
}

/** 按暂停位置排序：先是暂停所在函数本身的调用点，再是它嵌套的函数里的，其余按字符距离由近到远 */
/**
 * 包住暂停位置的最内层函数，以及它里面嵌套的函数（同一份 AST、同一个暂停位置只算一次）。
 * 2026-11-30 nhsa（3.4 MB）实测：原来每个候选解码函数都把整棵 AST 遍历两遍（第二遍本该只看暂停所在的函数），
 * 一次断点 80 个候选就是 160 遍，面板主线程卡 6 秒。现在从根往下只进包住暂停位置的那个子节点（代价与深度成正比），
 * 嵌套函数只在暂停所在函数里面找
 */
const pauseScopeCache = new WeakMap<object, Map<number, { inner: t.Function | null; nested: t.Function[] }>>();
function pauseScope(ast: t.File, pauseOffset: number): { inner: t.Function | null; nested: t.Function[] } {
  let m = pauseScopeCache.get(ast);
  if (!m) { m = new Map(); pauseScopeCache.set(ast, m); }
  const hit = m.get(pauseOffset);
  if (hit) return hit;
  let inner: t.Function | null = null;
  let node: any = ast.program;
  while (node) {
    if (t.isFunction(node)) inner = node;
    let next: any = null;
    for (const key of (t.VISITOR_KEYS as any)[node.type] ?? []) {
      const v = node[key];
      const kids = Array.isArray(v) ? v : v ? [v] : [];
      for (const k of kids) {
        if (k && typeof k.start === 'number' && typeof k.end === 'number' && pauseOffset >= k.start && pauseOffset < k.end) { next = k; break; }
      }
      if (next) break;
    }
    node = next;
  }
  const nested: t.Function[] = [];
  if (inner) {
    const fnNode = inner as t.Function;
    t.traverseFast(fnNode as any, (n: any) => { if (n !== fnNode && t.isFunction(n)) nested.push(n); });
  }
  const r = { inner, nested };
  m.set(pauseOffset, r);
  return r;
}

export function rankCallSitesForPause(script: ValidationScript, sites: DecoderCallSite[], pause: CdpPosition): RankedCallSite[] {
  const starts = lineStartsOf(script.source);
  const pauseOffset = (starts[pause.lineNumber] ?? 0) + pause.columnNumber;
  const { ast } = getScriptAst(script);
  const { inner: innerFn, nested: fnRanges } = ast ? pauseScope(ast as t.File, pauseOffset) : { inner: null, nested: [] as t.Function[] };
  return sites.map((s) => {
    let rank: 0 | 1 | 2 = 2;
    if (innerFn && s.start >= innerFn.start! && s.end <= innerFn.end!) {
      // 落在嵌套函数里就是 1，否则就是暂停所在函数本身
      rank = fnRanges.some((n) => s.start >= n.start! && s.end <= n.end!) ? 1 : 0;
    }
    return { ...s, rank, distance: Math.abs(s.start - pauseOffset) };
  }).sort((a, b) => a.rank - b.rank || a.distance - b.distance);
}

/**
 * O 行：暂停所在的最内层函数引用到的对象字面量（var X = { … }，且声明在该函数之外）在源码里的区间。
 * 这些对象字面量里的解码调用在建立对象时已经执行过（例如 OB 外层 IIFE 开头的对象映射），
 * 断点命中时可以只读地从解码函数缓存取值，作为这些调用点的运行时证据；右栏的只读对象证明再据此把属性读取换成字面量。
 */
export function objectLiteralRangesForPause(script: ValidationScript, pause: CdpPosition): { name: string; start: number; end: number }[] {
  const { ast } = getScriptAst(script);
  if (!ast) return [];
  const starts = lineStartsOf(script.source);
  const pauseOffset = (starts[pause.lineNumber] ?? 0) + pause.columnNumber;
  let inner: any = null;
  _traverse(ast, {
    Function(p) {
      const n = p.node;
      if (n.start == null || n.end == null || pauseOffset < n.start || pauseOffset >= n.end) { p.skip(); return; }
      inner = p;
    },
  });
  if (!inner) return [];
  const fnNode = inner.node as t.Function;
  const out = new Map<t.Node, { name: string; start: number; end: number }>();
  inner.traverse({
    Identifier(p: any) {
      if (!p.isReferencedIdentifier()) return;
      const m = p.parentPath;
      if (!m || !m.isMemberExpression() || m.node.object !== p.node) return;
      const b = p.scope.getBinding(p.node.name);
      if (!b || !b.path.isVariableDeclarator()) return;
      const init = b.path.node.init;
      if (!t.isObjectExpression(init) || init.start == null || init.end == null) return;
      if (init.start >= fnNode.start! && init.end <= fnNode.end!) return; // 在暂停所在函数里：已按 ★ 调用点处理
      out.set(init, { name: p.node.name, start: init.start, end: init.end });
    },
  });
  return [...out.values()];
}
