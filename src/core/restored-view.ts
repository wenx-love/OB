/**
 * 同一份还原视图（Phase 4.7 第二阶段）。
 *
 * 右栏只由这一个函数产生，「还原」与「应用已验证替换」两个入口都重新从不可变原文计算，
 * 因此操作顺序不会互相覆盖。组合顺序固定：
 *
 *   1. 运行时证据：在不可变原文上按唯一调用位置应用已验证的替换（applyVerifiedReplacements，
 *      只取属于本脚本的候选；身份、版本、区间、AST 定位、字面量检查都沿用原实现）。
 *   2. 可证明的静态变换：在派生源码上反复运行，直到不再变化：
 *        - 纯函数解码（pure-decoder.ts）：字符串表写死、没有旋转和缓存的解码函数，证明是纯的以后按代码算出来；
 *        - 只含字面量的二元表达式折叠、对字面量取反（不读任何标识符，undefined、NaN 也不读）；
 *        - ![] / !![]、十六进制等进制数字、obj["a"] → obj.a；
 *        - 字面量条件的分支：if(true){…} 保留为原块（作用域不变），被删除的分支里只要有
 *          var 或函数声明（会提升）就不删；条件表达式取对应分支。
 *        - 只读数组表：作为实参传给立即调用函数的数组字面量，证明只被按下标读取后，读取换成那一项（array-tables.ts）；
 *        - 只读对象映射：证明对象建立前没有代码能看到它、之后只被读取后，字面量属性读取换成字面量，
 *          包装函数调用按求值顺序内联（O.gt(O.call(parseInt, x), 0) → parseInt(x) > 0）；
 *        - (0, x) 当普通值用时换成 x（value-sequence.ts）；标签模板、delete、typeof、eval、with 里的保留，
 *          被调用的位置要证明那个函数不看 this（callee-definition.ts）；
 *        - 固定调度表：经绑定、控制流与声明检查后按执行顺序移动 case 体，保留原文区间。
 *   3. 位置：每条变化记录节点在派生源码中的起止，换算回原文；original 是原文中对应的那段文本，
 *      line（从 1）/column（从 0）是它在原文中的起点。exact 为 false 表示节点起点落在
 *      运行时替换生成的字面量内部，或节点由前一步生成、没有自己的位置。
 *
 * 不进入本视图的规则（excludedRules）：按调用文本的静态解码、代理函数内联、未经证明的对象映射推断、
 * 死解码器删除、标识符重命名。它们要么按文本扩散到未观测的同文本调用，
 * 要么无法逐位置证明等价；完整静态流水线仍可在 CLI 中使用。
 */
import { applyVerifiedReplacements, type ApplyResult } from './verified-replacer.js';
import type { DryRunResult } from './replacement-dryrun.js';
import type { ValidationScript } from './capture-validation.js';
import { computeScriptHash } from './hash-utils.js';
import { parseCode } from './parser.js';
import { generateCodeWithLineOrigins } from './generator.js';
import { traverse, generate, t } from './transforms/_common.js';
import { freshScopes, someNode, trackScopes, walk, traverseWhere } from './quick-walk.js';
import {
  unflattenFixedDispatchers,
  type DispatchUnflattenRecord,
  type DispatchUnflattenRejection,
} from './transforms/control-flow-recovery.js';
import type { SourceRange } from './transforms/_common.js';
import { inlineReadOnlyObjects, type ObjectRejection } from './transforms/read-only-objects.js';
import { inlineNamespaceAlias, type AliasCheck } from './transforms/namespace-alias.js';
import { inlineFixedMaterial, materialPair } from './transforms/fixed-material.js';
import { inlineArrayConstants } from './transforms/array-constants.js';
import { inlineDecodedLocals, readsAfterDeclaration } from './transforms/decoded-locals.js';
import { inlinePureDecoders, newPureDecodeState } from './transforms/pure-decoders.js';
import { inlineLocalTableDecoders } from './transforms/local-table-decoder.js';
import { unwrapValueSequences, unwrapSafeCallees, shortText, type ValueSequenceRecord } from './transforms/value-sequence.js';
import type { File } from '@babel/types';
import type { NodePath, TraverseOptions } from '@babel/traverse';
import { annotateEvalStrings, attachEvalAnnotations, type EvalArgEvidence } from './eval-annotate.js';
import { applySemanticNames, moveNotesToLineEndMapped, addLineNote, type SemanticPlanItem } from './semantic-names.js';
import { removeDeadDecoders, implicitGlobalAssignments } from './dead-decoder.js';
import { detectCryptoConstants, findingNote, hashCandidates, STANDARD_VECTORS } from './crypto-detect.js';
import { detectInterpreters, interpreterNote, handlerNote, kindCounts, handlerKindText, type VmOpKind } from './jsvmp.js';
import { isDirectEvalCall } from './eval-scope.js';
import { apiRoleNames, isFixedBinding } from './api-roles.js';
import { applyReadableNames } from './readable-names.js';
import { saysNothing } from './digest-names.js';
import { fieldValueText, type ObservedField } from './observed-fields.js';
import { foldAround } from './substitute-fold.js';
import { aliasPairKey, readsFreeGlobal, writtenGlobals, type AliasPair, type GlobalValueKind } from './page-globals.js';
import { valueSourceOf, generatedName, looksLikeTime, type ValueSource } from './value-source.js';

/** 面板跨页面加载比较的结果：stable = 至少两次加载读到同一个值；differs = 读到过不同的值；unconfirmed = 还只在一次加载里读到 */
export type LoadStability = 'stable' | 'differs' | 'unconfirmed';
import { getScriptAst } from './capture-validation.js';

export type RestoredViewRule =
  | 'verified-call'
  | 'pure-decoder'
  | 'fold-literals'
  | 'boolean-literal'
  | 'hex-number'
  | 'static-member'
  | 'value-sequence'
  | 'constant-branch'
  | 'fixed-dispatch'
  | 'object-constant'
  | 'object-proxy-call'
  | 'object-assembly'
  | 'namespace-alias'
  | 'array-constant'
  | 'decoded-local'
  | 'eval-annotation'
  | 'semantic-name'
  | 'fixed-value'
  | 'unused-alias'
  | 'unused-object'
  | 'readable-name'
  | 'observed-constant'
  | 'constant-fold'
  | 'dead-decoder'
  | 'implicit-global'
  | 'crypto-algorithm'
  | 'jsvmp-interpreter';

export interface RestoredViewChange {
  kind: 'runtime' | 'static';
  rule: RestoredViewRule;
  /** 原文位置：行从 1 开始，列从 0 开始；无法定位时为 0 / -1 */
  line: number;
  column: number;
  /** true：original 就是原文在 (line, column) 处开始的那段文本 */
  exact: boolean;
  /** 原文中被改变的文本（exact 为 false 时可能是派生源码中的文本） */
  original: string;
  replaced: string;
  /** 仅 fixed-dispatch：循环、分支、移动的语句与移除的声明均以不可变原文为坐标。 */
  dispatch?: Omit<DispatchUnflattenRecord, 'line' | 'column' | 'original'>;
}

export interface RestoredView {
  code: string;
  /** 原文 SHA-256；视图只对这一版原文有效 */
  sourceHash: string;
  scriptId: string;
  /** 运行时证据的应用结果（applied / rejected 与「应用已验证替换」一致） */
  runtime: ApplyResult;
  changes: RestoredViewChange[];
  dispatchRejections: DispatchUnflattenRejection[];
  /** 证明不了只读、因而没有替换的对象（原文坐标） */
  objectRejections: ObjectRejection[];
  /** 证明为只读、做了替换的对象（原文坐标）与证明所依赖的前提 */
  provenObjects: { object: string; line: number; column: number; assumptions: string[] }[];
  /**
   * 还原代码每一行（下标 = 行号 - 1）对应的原文偏移：该行第一个有位置的片段在不可变原文中的起点；无法定位时为 -1。
   * 展开的调度语句保留原节点，所以被移动的语句也能对回原文。用于把断点等原文位置对到右栏的行。
   */
  lineOrigins: number[];
  /** 2026-12-01：位置映射，成对排列 [还原后代码偏移, 原文偏移, …]（按还原后代码的顺序；每个能准确对回原文的节点起点一对） */
  posMap: Int32Array;
  /** 代入的值（定值、断点字段、折叠结果）在原文里换掉的整段：[原文起点, 原文终点, …]；从右栏对回左栏时把这一段整个算进来 */
  posExtend: Int32Array;
  /** 2026-12-25：右栏里整段删掉的代码（用空了的代理对象、解码器）在原文里的范围 [起点, 终点, …]：调用栈里落在这里面的帧，右栏没有对应的行 */
  removed: Int32Array;
  excludedRules: { rule: string; reason: string }[];
  passes: number;
  /** Phase 5：右栏里实际改了名的变量（面板据此把右栏的新名字对回断点时读到的原名） */
  semanticRenames: { original: string; renamedTo: string; declStart: number }[];
  /**
   * Phase 6：分支条件的还原写法（解码调用已换成值、代理函数已内联，名字是原名），键是「节点类型:原文起点:原文终点」。
   * 断点时在暂停帧里求值，判断这次走了哪一边（见 branch-route.ts）
   */
  conditionTexts: Record<string, string>;
  /**
   * 2026-11-29 用户：「_0x528173 不是定值吗？哪些是定值显示出来」。按加密库参数约定认出的 key / iv / 密钥文本等里、从未重新赋值的变量
   * （原文声明位置、原名、阅读名）。面板在断点时读到它们的值后一直显示（定值在整个页面期间不变）
   */
  cryptoConstants: { declStart: number; original: string; name: string }[];
  /**
   * 2026-12-01：代码能证明整个页面期间不变的变量（只赋值一次、从未重新赋值、声明在只执行一次的 IIFE 里，见 isFixedBinding）的原文声明位置。
   * 面板把断点时读到的这些变量的值交回来（不再只限加密相关的），读取处直接换成值，再折叠常量（if (!false && 2 != 0) → if (true)）
   */
  fixedBindings: { declStart: number; source: 'code' | 'page'; input?: string }[];
  /**
   * 2026-12-02 路线第 3 项：名字像标准摘要的函数与 CryptoJS 的摘要（原文位置）。面板在页面里用 "abc" 只读调用一次，
   * 把结果（cryptoVectors）交回来重建视图，右栏那一行写明与标准相同还是改过
   */
  hashCandidates: { label: string; algo: string; at: number; fn: { start: number; end: number } | null; expression: string | null }[];
  /**
   * 2026-12-24 mashangpa 第 7 题：dd = {a: CryptoJS} 只差「脚本里有内容查不清的动态代码」就能展开。面板在页面里只读核对这几对（原文里的名字），
   * 相等的（aliasPairs）交回来重建视图，右栏才把 dd.a 换成 CryptoJS
   */
  aliasPairs: AliasPair[];
  /**
   * 2026-12-04 路线第 6 项：认出的 JSVMP 解释器（原文坐标；pc、opcode、stack 是页面里的原名写法，在取指语句处求值不改状态）。
   * 面板据此列出虚拟机、在取指语句下按指令地址记录；行号从 0 开始（与 CDP 相同）
   */
  interpreters: VmInterpreterView[];
}

export interface VmInterpreterView {
  dispatch: 'switch' | 'table' | 'if-tree';
  confidence: 'high' | 'medium';
  fnName: string | null;
  fn: { start: number; end: number } | null;
  /** 取指语句（原文偏移与 CDP 行列） */
  fetch: { offset: number; lineNumber: number; columnNumber: number };
  pc: string;
  program: string;
  opcode: string;
  stack: string | null;
  stateBase: string | null;
  programLength: number | null;
  /** 字节码流（原名，Y[q]）：第一条是取指的那条，其余是另外读操作数的流（双流解释器，瑞数）；见 VmInterpreter.streams */
  streams: string[];
  /** 另一条流经哪些同层取值函数读（原名） */
  operandHelpers: string[];
  /** 2026-12-08 用户（报告 8.10 第 3 条）：经同一组组长（owner）的同层取值函数（helper）读操作数（原名）；见 jsvmp VmInterpreter.operandVia */
  operandVia?: { helper: string; owner: string }[];
  /** kindText：逐条记录里写的类别（handlerKindText，和 note、kinds 一个口径） */
  handlers: { labels: (number | string)[]; kind: VmOpKind; detail: string; kindText: string; operands: number; stateParam: string | null; start: number | null; end: number | null; note: string }[];
  histogram: Partial<Record<VmOpKind, number>>;
  /** 分支类别的计数（显示用，多的在前），见 jsvmp kindCounts。经取值函数读操作数的分支由 classify 归成「读操作数」等，不算「调用」 */
  kinds: [string, number][];
  evidence: string[];
  /** 右栏那一行的说明（显示名） */
  note: string;
  /** 2026-12-08 用户（D）：同一组（同一张字节码表的不同格）、静态可证的调用关系、证不出来的原因；见 jsvmp VmInterpreter 同名字段（原名） */
  family?: { table: string; slot: number; lead: string | null } | null;
  calls?: { name: string; sites: number; nested: number }[];
  calledBy?: { name: string; sites: number; nested: number }[];
  outsideCalls?: number;
  unclear?: string[];
  inside?: string | null;
}

/** 面板在页面里用 "abc" 核对名字像标准摘要的函数的结果（at 为原文位置） */
export interface CryptoVectorResult {
  at: number;
  label: string;
  algo: string;
  result: 'standard' | 'different' | 'failed';
  /** 页面算出的值（截到 130 个字符） */
  got?: string;
  reason?: string;
}

export const EXCLUDED_RULES: { rule: string; reason: string }[] = [
  { rule: 'string-decoder', reason: '按调用文本静态求值并替换，会扩散到未观测的同文本调用和被遮蔽的同名函数（本视图只换断点核对过的，和证明了是纯函数的：pure-decoder）' },
  { rule: 'inline-proxy', reason: '代理函数内联改变调用形态，无法逐位置证明与原调用等价' },
  { rule: 'object-mapping', reason: 'CLI 的对象映射推断不检查对象是否被改写；本视图只替换证明为只读的对象（object-constant / object-proxy-call）' },
  { rule: 'dead-decoder-removal', reason: 'CLI 按名字删解码函数，未观测的调用仍需要它；本视图只在解码调用全部换成值、字符串数组与解码函数别处已没有引用时删（dead-decoder）' },
  { rule: 'identifier-rename', reason: '按 _0x 形状批量改名属于推测，会破坏与原文的对应（只有线上请求证据支持的变量按 semantic-name 改名，声明处注明原名）；设置里打开「可读名字」时改由 readable-name 按用法起名，原名记在转换报告里' },
];

const MAX_PASSES = 10;


/** 静态变换的原始记录：派生源码中的起止偏移（节点由前一步生成时取最近有位置的祖先，并标记 inexact） */
interface RawChange {
  rule: RestoredViewRule;
  start: number | null;
  end: number | null;
  inexact: boolean;
  /** 派生源码中的文本（只在无法换算回原文时使用） */
  derivedText: string;
  replaced: string;
}

export async function buildRestoredView(script: ValidationScript, dry: DryRunResult | null, opts: { evalEvidence?: EvalArgEvidence[]; semanticPlan?: SemanticPlanItem[]; fixedValues?: { declStart: number; value: string; kind: 'string' | 'number' | 'boolean'; loads?: LoadStability }[]; fixedGlobals?: { name: string; value: string; kind: GlobalValueKind; truncated?: boolean; loads?: LoadStability; changed?: boolean; from?: 'script' }[]; readableNames?: boolean; observedFields?: ObservedField[]; cryptoVectors?: CryptoVectorResult[]; aliasPairs?: string[] } = {}): Promise<RestoredView> {
  const source = script.source;
  const sourceHash = await computeScriptHash(source);

  // 1. 运行时证据：只取属于本脚本的候选
  const own: DryRunResult = dry
    ? { ...dry, candidates: dry.candidates.filter((c) => c.scriptId === script.scriptId) }
    : { candidates: [], rejections: [], summary: { candidates: 0, rejections: 0, byReason: {} } };
  const runtime = await applyVerifiedReplacements(own, script);
  const derived = runtime.code;

  const origLines = lineStarts(source);
  const splices = [...runtime.applied].sort((a, b) => a.start - b.start);
  const changes: RestoredViewChange[] = [];
  for (const a of splices) {
    const pos = toLineCol(origLines, a.start);
    changes.push({ kind: 'runtime', rule: 'verified-call', line: pos.line, column: pos.column, exact: true, original: a.original, replaced: a.replaced });
  }

  // 派生源码偏移 → 原文偏移。起点落在生成的字面量内部时取该调用的起点（不精确）；终点落在内部时取调用的终点
  // 2026-11-30 nhsa：6 万处替换时原来每次换算都从头扫一遍全部替换（平方级）。改为预先算好每处替换在派生源码里的起点与之后的累计偏移，二分查找，结果相同
  const dStarts = new Array<number>(splices.length);
  const deltaAfter = new Array<number>(splices.length);
  {
    let delta = 0;
    splices.forEach((a, i) => { dStarts[i] = a.start + delta; delta += a.replaced.length - (a.end - a.start); deltaAfter[i] = delta; });
  }
  /** 派生起点 <= d（strict 为 false）或 < d（strict 为 true）的最后一处替换；没有时为 -1 */
  const lastSpliceBefore = (d: number, strict: boolean): number => {
    let lo = 0, hi = splices.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (strict ? dStarts[mid] < d : dStarts[mid] <= d) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  };
  const mapStart = (d: number): { offset: number; exact: boolean } => {
    const i = lastSpliceBefore(d, false);
    if (i < 0) return { offset: d, exact: true };
    const a = splices[i];
    if (d === dStarts[i]) return { offset: a.start, exact: true };
    if (d < dStarts[i] + a.replaced.length) return { offset: a.start, exact: false };
    return { offset: d - deltaAfter[i], exact: true };
  };
  const mapEnd = (d: number): number => {
    const i = lastSpliceBefore(d, true);
    if (i < 0) return d;
    const a = splices[i];
    if (d <= dStarts[i] + a.replaced.length) return a.end;
    return d - deltaAfter[i];
  };
  const originalRange = ({ start, end }: SourceRange): SourceRange => ({
    start: start === null ? null : mapStart(start).offset,
    end: end === null ? null : mapEnd(end),
  });
  const originalLoop = (range: SourceRange) => {
    const loop = originalRange(range);
    const pos = loop.start === null ? { line: 0, column: -1 } : toLineCol(origLines, loop.start);
    return { loop, ...pos };
  };

  // 2. 可证明的静态变换（在派生源码的 AST 上；节点的 start/end 是派生源码偏移）
  const ast = parseCode(derived);
  const scopes = trackScopes(ast);
  // 运行时替换写进派生源码的字面量（区间正好是一处替换）：初值是它的局部变量，读取处也能换成值（decoded-locals.ts）
  const verifiedSpans = new Set<string>();
  splices.forEach((a, i) => verifiedSpans.add(dStarts[i] + ':' + (dStarts[i] + a.replaced.length)));
  const isVerifiedLiteral = (n: t.Node): boolean => typeof n.start === 'number' && typeof n.end === 'number' && verifiedSpans.has(n.start + ':' + n.end);
  const raws: RawChange[] = [];
  /** 去掉了 (0, …) 的：换上去的节点，代入断点读到的值以后再写进报告 */
  const unwrapped: { raw: RawChange; node: t.Expression }[] = [];
  let dispatchRejections: DispatchUnflattenRejection[] = [];
  let objectRejections: ObjectRejection[] = [];
  const provenObjects = new Map<string, { object: string; start: number | null; assumptions: string[] }>();
  // 2026-12-17 用户（七麦 4072.*.js）：Jt = n(8, 21) → "cv"，i[Jt] → i.cv
  const pureDecoders = newPureDecodeState();
  const decodedSpans: number[] = [];
  const unwrap = (a: ValueSequenceRecord): void => {
    const raw: RawChange = { rule: 'value-sequence', start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced };
    raws.push(raw);
    unwrapped.push({ raw, node: a.node });
  };
  // 每一步改了树都记进 raws 或 changes：记的条数变了，作用域要重新建（quick-walk.ts 的 trackScopes）
  // 只把字面量换成字面量、o["k"] 写成 o.k 的（sameNames），变量的声明和引用一处没动，不用重新建
  let noted = raws.length + changes.length;
  const stepDone = (sameNames = false): void => { const n = raws.length + changes.length; if (n !== noted) { noted = n; if (!sameNames) scopes.changed(); } };
  const usedBefore = declaredAndUsed(ast);
  let passes = 0;
  for (let i = 0; i < MAX_PASSES; i++) {
    const before = raws.length;
    for (const a of inlinePureDecoders(ast, pureDecoders)) {
      raws.push({ rule: a.rule, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
      if (a.range.start !== null && a.range.end !== null) decodedSpans.push(a.range.start, a.range.end);
    }
    stepDone();
    // 2026-12-06 同花顺 chameleon：只读数组表的读取换成读出的项（t[140] → "open"，t[32] → window）。
    // 放在 staticMembers 之前：window["currentScript"] 同一轮就写成 window.currentScript
    for (const a of inlineArrayConstants(ast)) {
      raws.push({ rule: 'array-constant', start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
    }
    stepDone();
    // 2026-12-06 同花顺 chameleon（d2 转来）：初值是运行时替换出的值、此后从不重新赋值的局部变量（var o = "all"），
    // 一定在赋值之后执行的读取换成这个值。放在 foldLiterals 之前：Wn[o + "ow"] 同一轮就折成 Wn.allow
    if (verifiedSpans.size) {
      for (const a of inlineDecodedLocals(ast, isVerifiedLiteral)) {
        raws.push({ rule: 'decoded-local', start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.name, replaced: a.replaced });
      }
    }
    stepDone();
    foldLiterals(ast, raws);
    staticMembers(ast, raws);
    stepDone(true);
    // 只读对象：放在 staticMembers 之后（O["k"] 已是 O.k）、调度展开之前（O.k.split 变成字面量 split 后同一轮即可展开）
    const objects = inlineReadOnlyObjects(ast);
    for (const a of objects.applied) {
      raws.push({ rule: a.kind, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
    }
    objectRejections = objects.rejected;
    for (const p of objects.proven) {
      if (!objects.applied.some((a) => a.object === p.object)) continue;
      const start = p.objectRange.start === null ? null : mapStart(p.objectRange.start).offset;
      provenObjects.set(p.object + '@' + start, { object: p.object, start, assumptions: p.assumptions });
    }
    // 放在成员还原之后：看到的是解码后的属性名（(0, i[Jt]) → (0, i.open) → i.open）
    for (const a of unwrapValueSequences(ast)) unwrap(a);
    stepDone();
    radixNumbers(ast, raws);
    stepDone(true);
    plainStrings(ast);
    constantBranches(ast, raws);
    stepDone();
    const dispatches = unflattenFixedDispatchers(ast);
    for (const record of dispatches.applied) {
      const { loop, line, column } = originalLoop(record.loop);
      const exact = record.loop.start !== null && loop.end !== null && mapStart(record.loop.start).exact;
      changes.push({
        kind: 'static', rule: 'fixed-dispatch', line, column, exact,
        original: exact ? source.slice(loop.start!, loop.end!) : record.original,
        replaced: record.executed.length ? '按执行顺序展开：' + record.executed.join(' → ') : '调度表未命中分支，移除空循环',
        dispatch: {
          loop, orderTable: record.orderTable, startIndex: record.startIndex, executed: record.executed, exit: record.exit,
          segments: record.segments.map(({ key, caseRange, statements }) => ({
            key, caseRange: originalRange(caseRange), statements: statements.map(originalRange),
          })),
          removedDeclarators: record.removedDeclarators.map(originalRange),
          droppedCases: record.droppedCases, assumptions: record.assumptions,
        },
      });
    }
    // A later pass can prove a previously rejected loop; report only the final pass.
    dispatchRejections = dispatches.rejected;
    stepDone();
    // 模块闭包里自替换的字符串查表解码器：放在固定调度和只读对象之后。
    // 先保留原调用让调度/对象证明看到原结构，再把经声明或局部别名发出的调用换成查表结果。
    for (const a of inlineLocalTableDecoders(ast)) {
      raws.push({ rule: a.rule, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
      if (a.range.start !== null && a.range.end !== null) decodedSpans.push(a.range.start, a.range.end);
    }
    stepDone();
    passes++;
    if (raws.length === before && dispatches.applied.length === 0) break;
  }
  removeUnusedAliases(ast, raws, usedBefore);
  stepDone();
  // 2026-12-02（DeepSeek 复核 weiling）：解码调用全部换成值以后，只剩互相引用的字符串数组、解码函数与旋转代码一起删（dead-decoder.ts）
  for (const d of removeDeadDecoders(ast)) {
    for (const x of d.removed) raws.push({ rule: 'dead-decoder', start: x.start, end: x.end, inexact: false, derivedText: d.names.join('、'), replaced: x.text + (d.global ? '（在脚本顶层：页面上别的脚本若按名字调用它，以原文为准）' : '') });
  }
  stepDone();
  guardDirectivePrologues(ast);

  // 3. eval("…") 字符串里的代码：在 eval 后面加注释显示，能证明的解码调用换成已验证的值（eval 本身不动）
  // 源码里没有 eval( 的（也没有用 \u 写的 e、v、a、l）不用再解析一遍原文
  const orig = /\beval\b\s*(?:\(|\/[/*])|\\u(?:\{0*(?:65|76|61|6c)\}|00(?:65|76|61|6c))/i.test(source) ? getScriptAst(script).ast : null;
  if (orig) {
    const notes = annotateEvalStrings(orig as any, own.candidates, opts.evalEvidence ?? []);
    attachEvalAnnotations(ast as any, notes);
    for (const a of notes) {
      const pos = toLineCol(origLines, a.start);
      changes.push({ kind: 'static', rule: 'eval-annotation', line: pos.line, column: pos.column, exact: true, original: 'eval(' + JSON.stringify(a.code).slice(0, 120) + ')', replaced: '注释里显示 eval 执行的代码：还原 ' + a.decoded + ' 处' + (a.kept ? '，保留 ' + a.kept + ' 处' : '') });
    }
  }

  // 到页面里核对用的是原文里的名字（右栏可能改了名）
  const nameInPage = (n: t.Identifier): string | null => {
    const o = typeof n.start === 'number' ? mapStart(n.start) : null;
    return o && o.exact ? /^[\p{ID_Start}$_][\p{ID_Continue}$]*/u.exec(source.slice(o.offset, o.offset + 200))?.[0] ?? null : null;
  };
  const heldPairs = new Set(opts.aliasPairs ?? []);
  const pairList = new Map<string, AliasPair>();
  /** 这一对记进要核对的名单；页面里核对过、相等的返回 true */
  const heldPair = (p: AliasPair | null): boolean => {
    if (!p) return false;
    pairList.set(aliasPairKey(p), p);
    return heldPairs.has(aliasPairKey(p));
  };
  // 全局、局部的命名空间别名（dd.a → CryptoJS）。放在认 key / iv 之前：认的是 CryptoJS.AES.encrypt 这样的写法
  const aliases: Pick<ReturnType<typeof inlineNamespaceAlias>, 'applied' | 'rejected'> = { applied: [], rejected: [] };
  const expandAliases = (): void => {
    const r = inlineNamespaceAlias(ast, implicitGlobalAssignments(ast), (c: AliasCheck) => {
      const object = nameInPage(c.object), right = nameInPage(c.target);
      return heldPair(object && right ? { left: object + (t.isValidIdentifier(c.key) ? '.' + c.key : '[' + JSON.stringify(c.key) + ']'), right } : null);
    });
    aliases.applied.push(...r.applied);
    aliases.rejected = r.rejected;
    if (r.applied.length) scopes.changed();
  };
  expandAliases();

  // 按加密库参数约定起名要在定值替换之前算（替换后 parse("值") 就看不出它来自哪个变量）
  let apiItems: ReturnType<typeof apiRoleNames> = [];
  // 算法常量认一次要把整份代码走一遍（3.3 MB 约 1.2 秒）：写说明时接着用这一次的
  let constants: ReturnType<typeof detectCryptoConstants> | null = null;
  try { constants = detectCryptoConstants(ast as any); apiItems = apiRoleNames(ast as any, mapStart, constants); } catch { apiItems = []; }
  // 3a. 2026-11-29 用户：「_0x528173 这些定值能直接替换掉吗」。断点时读到值的定值（从未重新赋值、不是形参、声明在只执行一次的 IIFE 里），
  // 把读取它的地方换成值；声明保留（面板在行尾显示值）。只换不会早于赋值执行的位置：嵌套函数里的（IIFE 赋完值后才会被调用——
  // 函数声明会被提升、可能在赋值前就被调用，里面的读取不换），以及同一函数里声明语句之后的。值过长（>120 字符）不换
  // 2026-11-30 用户：「跟之前 key 的值和 iv 的值一样，就直接替换，如果太长就省略号」。长值也直接写成字面量，不再单独声明 const；
  // 右栏显示时太长的字符串用省略号收起（点一下展开，复制仍是完整的值，见 highlight.ts 的 tk-long）
  // 2026-12-01：代入的值沿用被换掉的节点在派生源码里的位置（生成代码的位置映射里能对回原文），并记下被换掉的整段（只有起点的映射不知道它多长）
  const locSpans: number[] = decodedSpans;
  const keepLoc = <T extends t.Node>(n: T, from: t.Node): T => {
    if (typeof from.start === 'number' && typeof from.end === 'number' && n.start == null) { n.start = from.start; n.end = from.end; n.loc = from.loc; locSpans.push(from.start, from.end); }
    return n;
  };
  const fixedApplied: { declStart: number; name: string; count: number }[] = [];
  /** 读到了值、但按来源不换的定值（原因写在声明后面与转换报告里） */
  const fixedHeld: { declStart: number; name: string; why: string }[] = [];
  const sourceCache = new Map<any, ValueSource>();
  /** 这个变量的值被放进了哪些对象字段（{ TimesTamp: x }） */
  const fieldKeysOf = (b: any): string[] => {
    const out: string[] = [];
    for (const r of b.referencePaths) {
      const q = r.parentPath;
      if (q?.isObjectProperty() && q.node.value === r.node) {
        const k = t.isIdentifier(q.node.key) && !q.node.computed ? q.node.key.name : t.isStringLiteral(q.node.key) ? q.node.key.value : null;
        if (k) out.push(k);
      }
    }
    return out;
  };
  /** 线上请求证据里与这个变量对上的字段名（例如 _0x23f8ec → TimesTamp），用来判断「像每次生成的」 */
  const evidenceNamesAt = new Map<number, string[]>();
  for (const it of opts.semanticPlan ?? []) {
    const names = [...(it.name ? [it.name] : []), ...it.facts.flatMap((x) => [...x.matchAll(/(?:字段|请求头|参数) ([A-Za-z0-9_.-]+)/g)].map((m) => m[1]))];
    if (names.length) evidenceNamesAt.set(it.declStart, names);
  }
  /** 声明在原文这些位置上的变量名：只进声明它们的那几个作用域 */
  const declaredAt = (has: (offset: number) => boolean) => (n: any): boolean => {
    if (n.type !== 'Identifier' || typeof n.start !== 'number') return false;
    const o = mapStart(n.start);
    return o.exact && has(o.offset);
  };
  /** 刚换成值的位置：替换完之后从这里往外折叠常量（substitute-fold.ts） */
  const replacedLiterals: any[] = [];
  const foldReplaced = () => {
    const recs: NonNullable<ReturnType<typeof foldAround>>[] = [];
    for (const np of replacedLiterals.splice(0)) {
      const rec = foldAround(np, (n) => generate(n as any, { compact: false, comments: false }).code, (a, b) => locSpans.push(a, b));
      if (!rec) continue;
      // 同一个条件分几次折完（!false && 2 != 0 → 2 != 0，再 2 != 0 → true）：并成一条
      const prev = recs.find((x) => x.after === rec.before);
      if (prev) prev.after = rec.after;
      else recs.push(rec);
    }
    for (const rec of recs) {
      const o = rec.start === null ? null : mapStart(rec.start);
      const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
      changes.push({ kind: 'static', rule: 'constant-fold', line: pos.line, column: pos.column, exact: !!(o && o.exact), original: rec.before, replaced: '代入断点读到的定值后化简为 ' + rec.after });
    }
  };
  if (opts.fixedValues && opts.fixedValues.length) {
    const want = new Map<number, { value: string; kind: 'string' | 'number' | 'boolean'; loads?: LoadStability }>();
    for (const f of opts.fixedValues) want.set(f.declStart, f);
    if (want.size) {
      traverseWhere(ast, declaredAt((o) => want.has(o)), {
        Scope(q: any) {
          for (const b of Object.values(q.scope.bindings) as any[]) {
            const st = b.identifier.start;
            if (typeof st !== 'number') continue;
            const o = mapStart(st);
            const f = o.exact ? want.get(o.offset) : undefined;
            if (!f || !isFixedBinding(b)) continue;
            want.delete(o.offset);
            // 2026-12-01 用户：「TimeStamp 要还原算法，不能变成定值；key、iv 这种固定的可以」。来源决定能不能写成字面量（value-source.ts）：
            // 只由代码里的字面量算出的直接换；来自页面或运行环境的（qccppm、window.xxx、cookie、时间、随机……）要面板报告「重新加载页面也读到同一个值」才换；
            // 名字或值像每次生成的（时间戳、签名、token……，含请求证据里的字段名）不换。没换的在声明后面写明原因
            const src = valueSourceOf(b, sourceCache);
            const evidenceNames = evidenceNamesAt.get(o.offset) ?? [];
            // 2026-12-01：第一次断点时还没有请求证据、变量也还是 _0x… 原名——再看值被放进了哪个对象字段（TimesTamp: x 的字段名就说明它像每次生成的）
            const genName = [b.identifier.name, ...evidenceNames, ...fieldKeysOf(b)].find((x) => generatedName(x));
            const genValue = (f.kind === 'string' || f.kind === 'number') && looksLikeTime(f.value);
            // 2026-12-01 用户选「第一次命中就直接替换，错了再撤回」：来自页面的值（km、ver、iv……）第一次断点就换；
            // 名字或值像每次生成的（TimesTamp、Sign、token……）不换；重新加载页面读到不同的值（loads: differs）撤回、不再换
            if (src.kind === 'page' && (genName || genValue || f.loads === 'differs')) {
              const why = genName || genValue
                ? '看起来是每次生成的值（' + (genName ? '名字 ' + genName : '值像时间') + '），来自 ' + src.input + '，不换成值：要拿数据得按来源重新取'
                : '每次加载页面都不同（来自 ' + src.input + '），不换成值：要拿数据得按来源重新取';
              fixedHeld.push({ declStart: o.offset, name: b.identifier.name, why });
              if (b.path.isVariableDeclarator()) t.addComment(b.path.node, 'trailing', ' ' + why, true);
              continue;
            }
            if (src.kind === 'page' && f.loads !== 'stable' && b.path.isVariableDeclarator()) {
              t.addComment(b.path.node, 'trailing', ' 来自页面提供的 ' + src.input + '：按断点读到的值直接替换（重新加载页面读到不同的值会撤回）', true);
            }
            // 只换一定在赋值之后执行的读取（decoded-locals.ts 的 readsAfterDeclaration，与解码值局部变量同一个判断）：
            // 写在后面不等于执行在后面（try 里抛错后 catch 读取、switch 跳到后面的 case；DeepSeek 复核 d765fa0 的 try/catch 反例）；
            // 同一条 var 语句里写在后面的声明项算（2026-11-30 用户：qccqcc 的 var _0x528173 = …, …, _0x5c446b = function () { …_0x528173… } 没有替换）；
            // 嵌套函数里的要写在声明之后、不能是函数声明（会被提升）
            let count = 0;
            const literal = (): t.Expression => (f.kind === 'number' ? (t.valueToNode(Number(f.value)) as t.Expression) : f.kind === 'boolean' ? t.booleanLiteral(f.value === 'true') : t.stringLiteral(f.value));
            for (const r of readsAfterDeclaration(b as any)) {
              const rn = r.node;
              const lit = literal();
              keepLoc(lit, rn);
              const [np] = r.replaceWith(lit) as any[];
              if (np) replacedLiterals.push(np);
              count++;
            }
            if (count) fixedApplied.push({ declStart: o.offset, name: b.identifier.name, count });
          }
        },
      } as any);
      foldReplaced();
      for (const a of fixedApplied) {
        const pos = toLineCol(origLines, a.declStart);
        changes.push({ kind: 'runtime', rule: 'fixed-value', line: pos.line, column: pos.column, exact: true, original: a.name, replaced: '定值（断点时读到），' + a.count + ' 处读取换成了值' });
      }
      for (const a of fixedHeld) {
        const pos = toLineCol(origLines, a.declStart);
        changes.push({ kind: 'runtime', rule: 'fixed-value', line: pos.line, column: pos.column, exact: true, original: a.name, replaced: '没有换成值：' + a.why });
      }
    }
  }

  // 3a-g. 2026-12-04 用户（mashangpa 第 8 题）：「Gas 的值是 "headers"，为什么没有解出来？」页面运行时用算出来的名字挂到 window 上的常量，
  // 脚本里只有读取、没有声明（page-globals.ts）。断点时（或不下断点时）只读读到的值，读取处换成值：obj[Gas] → obj.headers。
  // 规则与来自页面的定值相同：第一次读到就换；名字或值像每次生成的不换；重新加载页面、或同一次加载里两次读到不同的值，撤回、不再换
  if (opts.fixedGlobals && opts.fixedGlobals.length) {
    const written = writtenGlobals(ast as any);
    const want = new Map<string, NonNullable<typeof opts.fixedGlobals>[number]>();
    const heldG: { name: string; why: string }[] = [];
    for (const g of opts.fixedGlobals) {
      if (written.has(g.name)) continue;
      const genName = generatedName(g.name);
      const genValue = (g.kind === 'string' || g.kind === 'number') && looksLikeTime(g.value);
      if (genName || genValue) { heldG.push({ name: g.name, why: '看起来是每次生成的值（' + (genName ? '名字 ' + g.name : '值像时间') + '），不换成值' }); continue; }
      if (g.loads === 'differs' || g.changed) { heldG.push({ name: g.name, why: g.changed ? '同一次页面加载里两次读到的值不同，不换成值' : '每次加载页面读到的值不同，不换成值' }); continue; }
      if (g.truncated) continue;
      want.set(g.name, g);
    }
    const appliedG = new Map<string, number>();
    if (want.size) {
      const cache = new WeakMap<t.Node, boolean>();
      traverseWhere(ast, (n) => n.type === 'Identifier' && want.has(n.name), {
        Identifier(p: any) {
          const g = want.get(p.node.name);
          if (!g || typeof p.node.start !== 'number' || !readsFreeGlobal(p, cache)) return;
          const up = p.parentPath;
          if (g.kind === 'string' && up?.isMemberExpression() && up.node.computed && up.node.property === p.node && t.isValidIdentifier(g.value, false)) {
            // obj[Gas] → obj.headers（值是合法的标识符时写成点号形式）
            up.node.computed = false;
            up.node.property = t.identifier(g.value);
          } else {
            if (up?.isObjectProperty() && up.node.shorthand) up.node.shorthand = false;
            const lit = g.kind === 'number' ? (t.valueToNode(Number(g.value)) as t.Expression) : g.kind === 'boolean' ? t.booleanLiteral(g.value === 'true') : t.stringLiteral(g.value);
            keepLoc(lit, p.node);
            const [np] = p.replaceWith(lit) as any[];
            if (np) replacedLiterals.push(np);
          }
          appliedG.set(g.name, (appliedG.get(g.name) ?? 0) + 1);
        },
      } as any);
      foldReplaced();
    }
    if (appliedG.size) {
      // 2026-12-04 DeepSeek 复核问题 1：别的脚本顶层的 let / const 不在 window 上，两种来源分开写
      const textOf = (names: string[]): string => {
        const list = names.map((n) => {
          const g = want.get(n)!;
          const v = g.kind === 'string' ? JSON.stringify(g.value.length > 40 ? g.value.slice(0, 40) + '…' : g.value) : g.value;
          return n + ' = ' + v;
        });
        return list.length > 12 ? list.slice(0, 12).join('、') + ' 等 ' + list.length + ' 个' : list.join('、');
      };
      const onWindow = [...appliedG.keys()].filter((n) => want.get(n)!.from !== 'script');
      const inScripts = [...appliedG.keys()].filter((n) => want.get(n)!.from === 'script');
      const parts: string[] = [];
      if (onWindow.length) parts.push('运行时挂在 window 上：' + textOf(onWindow));
      if (inScripts.length) parts.push('别的脚本顶层用 let / const 声明：' + textOf(inScripts));
      const first = ast.program.body[0];
      if (first) t.addComment(first, 'leading', ' 页面全局变量（这个脚本里没有声明，' + parts.join('；') + '）。断点时在页面里读到，读取处已换成值（重新加载页面、或再次断点读到不同的值会撤回）', true);
      for (const [n, count] of appliedG) changes.push({ kind: 'runtime', rule: 'fixed-value', line: 0, column: -1, exact: false, original: n, replaced: '页面全局变量（断点时读到），' + count + ' 处读取换成了值' });
    }
    for (const h of heldG) changes.push({ kind: 'runtime', rule: 'fixed-value', line: 0, column: -1, exact: false, original: h.name, replaced: '页面全局变量没有换成值：' + h.why });
  }
  // 2026-12-06 同花顺 chameleon：定值、页面全局变量换成值并折叠以后才出现的 obj["名字"]（Wn[o + In] → Wn["allow"]，
  // In 是断点时读到的定值）：静态化简那几轮已经过去了，这里再写成 obj.名字。没有代入过值就不用再走一遍
  if (locSpans.length) staticMembers(ast, raws);
  if (opts.fixedValues?.length || opts.fixedGlobals?.length) scopes.changed();
  stepDone();
  for (const a of unwrapSafeCallees(ast)) unwrap(a);
  stepDone();
  // (0, i[Jt])：Jt 的值是断点时读到、刚刚才代入的，报告里写 i.open 而不是 i[Jt]
  if (locSpans.length) for (const u of unwrapped) u.raw.replaced = shortText(u.node);

  // 3a'. 代码能证明不变的变量（面板据此把断点时读到的值交回来）
  const fixedBindings: RestoredView['fixedBindings'] = [];
  traverseWhere(ast, hasOwnScope, {
    Scope(q: any) {
      for (const b of Object.values(q.scope.bindings) as any[]) {
        const st = b.identifier.start;
        if (typeof st !== 'number' || b.kind === 'param') continue;
        let fixed = false;
        try { fixed = isFixedBinding(b); } catch { fixed = false; }
        if (!fixed) continue;
        const o = mapStart(st);
        if (!o.exact) continue;
        const src = valueSourceOf(b, sourceCache);
        fixedBindings.push(src.kind === 'code' ? { declStart: o.offset, source: 'code' } : { declStart: o.offset, source: 'page', input: src.input });
      }
    },
  } as any);

  // 3b. Phase 6：分支条件的还原写法（在语义改名之前取，名字还是原名）
  const conditionTexts: Record<string, string> = {};
  walk(ast, (n: any) => {
      if (n.type !== 'IfStatement' && n.type !== 'ConditionalExpression' && n.type !== 'LogicalExpression' && n.type !== 'SwitchStatement' && n.type !== 'SwitchCase') return;
      const part = t.isIfStatement(n) || t.isConditionalExpression(n) ? n.test : t.isLogicalExpression(n) ? n.left : t.isSwitchStatement(n) ? n.discriminant : n.test;
      if (!part || n.start == null || n.end == null) return;
      const s0 = mapStart(n.start);
      if (!s0.exact) return;
      conditionTexts[n.type + ':' + s0.offset + ':' + mapEnd(n.end)] = generate(part as any, { compact: true }).code;
  });

  // 3c. 2026-12-04 路线第 6 项：JSVMP 解释器。在改名之前认（运行时写法用页面里的原名），说明在改名之后按显示名写
  let vmRaw: ReturnType<typeof detectInterpreters> = [];
  try { vmRaw = detectInterpreters(ast as any); } catch { vmRaw = []; }

  // 4. Phase 5：线上请求证据支持的变量改成字段名，声明处注明原名与证据；证据不足的只加注释（见 semantic-names.ts）
  const semanticRenames: RestoredView['semanticRenames'] = [];
  // 语义还原：按加密库的参数约定起名（整份脚本，不需要断点）。线上证据优先；同一个变量上的「按代码结构」推测让位给它
  const plan0 = opts.semanticPlan ?? [];
  const wireAt = new Set(plan0.filter((p) => p.status !== 'structural').map((p) => p.declStart));
  const apiAt = new Set(apiItems.map((a) => a.declStart));
  const plan: SemanticPlanItem[] = [
    ...plan0.filter((p) => !(p.status === 'structural' && apiAt.has(p.declStart))),
    ...apiItems.filter((a) => !wireAt.has(a.declStart)).map((a) => ({ declStart: a.declStart, original: a.original, status: 'structural' as const, name: a.name, facts: a.facts, basis: a.digest ? '按代码结构推测' : '按加密库的参数约定',
      ...(a.fn && opts.readableNames && saysNothing(a.original) ? { topLevel: true as const } : {}) })),
  ].sort((a, b) => a.declStart - b.declStart);
  const semanticRecords = applySemanticNames(ast as any, plan, mapStart);
  for (const rec of semanticRecords) {
    if (rec.renamedTo) semanticRenames.push({ original: rec.item.original, renamedTo: rec.renamedTo, declStart: rec.item.declStart });
    const pos = toLineCol(origLines, rec.item.declStart);
    changes.push({
      kind: 'static', rule: 'semantic-name', line: pos.line, column: pos.column, exact: rec.derivedStart !== null,
      original: rec.item.original,
      replaced: (rec.renamedTo ? (rec.item.status === 'structural' ? '按代码结构推测，改名为 ' : '改名为 ') + rec.renamedTo : rec.item.status === 'named' || rec.item.status === 'structural' ? '未改名（' + rec.reason + '）' : rec.item.status === 'conflict' ? '不改名（多个字段）' : '推测，不改名') + '：' + rec.item.facts.join('；'),
    });
  }

  // 4b. 2026-11-30 用户：「尽量少出现 _0x… 这种，变成能看懂的，看不懂的就换个英文」。设置里「可读名字」打开时（面板默认打开），
  // 把剩下的 _0x… 局部变量按用法起英文名（readable-names.ts；是推测，不是证据）。原名记在转换报告里（readable-name），
  // 也并入 semanticRenames：面板按它把右栏的新名字对回断点时读到的原名
  if (opts.readableNames) {
    // 断点读到的对象字段名（按原文声明位置）：给按属性猜角色补上证据（请求配置有 url、method）
    const keysByDecl = new Map<number, Set<string>>();
    for (const f of opts.observedFields ?? []) { let k = keysByDecl.get(f.declStart); if (!k) { k = new Set(); keysByDecl.set(f.declStart, k); } k.add(f.field); }
    const observedKeys = keysByDecl.size ? (ds: number) => { const o = mapStart(ds); return o.exact ? keysByDecl.get(o.offset) : undefined; } : undefined;
    if (semanticRecords.some((r) => r.renamedTo)) scopes.changed();
    for (const r of applyReadableNames(ast as any, { observedKeys })) {
      const o = r.derivedStart === null ? null : mapStart(r.derivedStart);
      if (o && o.exact) semanticRenames.push({ original: r.original, renamedTo: r.renamedTo, declStart: o.offset });
      const pos = o ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
      changes.push({ kind: 'static', rule: 'readable-name', line: pos.line, column: pos.column, exact: !!o?.exact, original: r.original, replaced: '可读名字（按用法推测）：' + r.renamedTo });
    }
  }

  // 4c. 断点读到的对象字段值，读取处直接换成值（observed-fields.ts）。2026-11-30 用户：「config.method 的值是 post，第一次就能定下来，
  // 跟之前 key、iv 的值一样直接替换，太长就省略号」「我要的是对所有网站都适用的插件」。
  // 放在可读名字之后：名字先按全部属性起好（config 不会因为字段换成值、只剩一个属性而变成 arg1）。
  // 只看代码结构与断点证据，与网站无关。不替换的情况（转换报告写明原因）：
  //   - 变量在脚本顶层（别的脚本能改）、被重新赋值，或所在作用域里有 with / 直接 eval（看不到的代码可能改写）；
  //     形参所在函数里用到 arguments（可经 arguments[0] 换掉或改写这个对象）；
  //   - 这个字段在任何地方被写（赋值、复合赋值、自增、delete、解构目标、for-in/of 目标），或者有动态键写入 X[k] = …；
  //   - 变量交给了 Object.assign / defineProperty / extend / merge 这类会改写参数的函数，或调用了它自己的方法 X.f()（方法可经 this 改写字段）；
  //     直接把它赋给另一个变量时，同样检查那个变量（一层）；
  //   - 作为方法调用的读取 X.f() / new X.f() / X.f`…` 不换。
  // 读取处直接写成字面量（长值也一样，右栏显示时太长的字符串用省略号收起）；所在函数开头加一行注释，列出按断点读到替换的字段。
  // 一次断点只说明「这次读到的是这个值」：以后某次暂停读到不同的值，面板会撤回、右栏恢复成读取。
  if (opts.observedFields && opts.observedFields.length) {
    (traverse as any).cache?.clear?.();
    const byDecl = new Map<number, ObservedField[]>();
    for (const f of opts.observedFields) { const l = byDecl.get(f.declStart) ?? []; l.push(f); byDecl.set(f.declStart, l); }
    const MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties', 'deleteProperty', 'set', 'extend', 'merge', 'mergeWith', 'mixin', 'setPrototypeOf', 'defaults', 'defaultsDeep']);
    const dynamicCache = new WeakMap<t.Node, boolean>();
    const hasDynamicCode = (block: t.Node): boolean => {
      let r = dynamicCache.get(block);
      if (r === undefined) {
        r = false;
        t.traverseFast(block, (n: any) => { if (t.isWithStatement(n) || (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' }))) r = true; });
        dynamicCache.set(block, r);
      }
      return r;
    };
    const usesArguments = (fn: t.Node): boolean => {
      let r = false;
      t.traverseFast(fn, (n: any) => { if (t.isIdentifier(n, { name: 'arguments' })) r = true; });
      return r;
    };
    const keyOf = (m: any): string | null => (!m.node.computed && t.isIdentifier(m.node.property) ? m.node.property.name : m.node.computed && t.isStringLiteral(m.node.property) ? m.node.property.value : m.node.computed && t.isNumericLiteral(m.node.property) ? String(m.node.property.value) : null);
    /** 成员表达式处在被写的位置 */
    const isWriteTarget = (m: any): boolean => {
      const up = m.parentPath;
      if (!up) return false;
      if (up.isAssignmentExpression() && up.node.left === m.node) return true;
      if (up.isUpdateExpression() || up.isUnaryExpression({ operator: 'delete' })) return true;
      if (up.isForXStatement() && up.node.left === m.node) return true;
      // 解构赋值的目标：({ a: X.f } = o)、[X.f] = a、[X.f = 1] = a、[...X.f] = a
      if (up.isObjectProperty() && up.node.value === m.node && up.parentPath?.isObjectPattern()) return true;
      if (up.isArrayPattern() || up.isRestElement() || (up.isAssignmentPattern() && up.node.left === m.node)) return true;
      return false;
    };
    /** 一个变量的所有引用：哪些字段被写、有没有动态键写入或可能整体被改写、每个字段可替换的读取 */
    const scanRefs = (b: any) => {
      const written = new Set<string>();
      let anyField = '';
      const reads = new Map<string, any[]>();
      const kept = new Map<string, number>();
      const aliases: any[] = [];
      for (const r of b.referencePaths) {
        const m = r.parentPath;
        if (m && (m.isMemberExpression() || m.isOptionalMemberExpression()) && m.node.object === r.node) {
          const key = keyOf(m);
          if (key === null) { if (isWriteTarget(m)) anyField ||= '有动态键写入（' + b.identifier.name + '[…] = …）'; continue; }
          if (isWriteTarget(m)) { written.add(key); continue; }
          const up = m.parentPath;
          if ((up?.isCallExpression() || up?.isOptionalCallExpression() || up?.isNewExpression()) && up.node.callee === m.node) { anyField ||= '调用了它自己的方法 ' + b.identifier.name + '.' + key + '()（方法可经 this 改写字段）'; continue; }
          if (up?.isTaggedTemplateExpression() && up.node.tag === m.node) { kept.set(key, (kept.get(key) ?? 0) + 1); continue; }
          if (m.isOptionalMemberExpression()) { kept.set(key, (kept.get(key) ?? 0) + 1); continue; }
          const l = reads.get(key) ?? [];
          l.push(m);
          reads.set(key, l);
          continue;
        }
        const up = r.parentPath;
        if ((up?.isCallExpression() || up?.isNewExpression()) && up.node.arguments.includes(r.node)) {
          const c = up.node.callee;
          const name = t.isIdentifier(c) ? c.name : t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property) ? c.property.name : t.isMemberExpression(c) && t.isStringLiteral(c.property) ? c.property.value : '';
          if (MUTATORS.has(name)) anyField ||= '交给了 ' + name + '()，可能被改写';
          continue;
        }
        // 存进了别的对象或数组（a.b = X、{ k: X }、[X]、module.exports = X）：别处的代码拿得到它、可能改写
        if ((up?.isAssignmentExpression() && up.node.right === r.node && !t.isIdentifier(up.node.left)) || (up?.isObjectProperty() && up.node.value === r.node && up.parentPath?.isObjectExpression()) || up?.isArrayExpression()) { anyField ||= '存进了别的对象或数组，别处可能改写'; continue; }
        if (up?.isVariableDeclarator() && up.node.init === r.node && t.isIdentifier(up.node.id)) { const ab = up.scope.getBinding(up.node.id.name); if (ab) aliases.push(ab); continue; }
        if (up?.isAssignmentExpression({ operator: '=' }) && up.node.right === r.node && t.isIdentifier(up.node.left)) { const ab = up.scope.getBinding(up.node.left.name); if (ab) aliases.push(ab); continue; }
      }
      return { written, anyField, reads, kept, aliases };
    };
    const literalOf = (f: ObservedField): t.Expression => (f.kind === 'string' ? t.stringLiteral(f.value) : f.kind === 'boolean' ? t.booleanLiteral(f.value === 'true') : (t.valueToNode(Number(f.value)) as t.Expression));
    const applied: { declStart: number; name: string; field: string; value: string; kind: ObservedField['kind']; count: number; pauses: number }[] = [];
    const skipped: { declStart: number; name: string; field: string; reason: string }[] = [];
    const notes = new Map<any, string[]>();
    traverseWhere(ast, declaredAt((o) => byDecl.has(o)), {
      Scope(q: any) {
        for (const b of Object.values(q.scope.bindings) as any[]) {
          const st = b.identifier.start;
          if (typeof st !== 'number') continue;
          const o = mapStart(st);
          const fields = o.exact ? byDecl.get(o.offset) : undefined;
          if (!fields) continue;
          byDecl.delete(o.offset);
          const name = b.identifier.name;
          const skipAll = (reason: string) => { for (const f of fields) skipped.push({ declStart: o.offset, name, field: f.field, reason }); };
          const fnPath = b.scope.getFunctionParent()?.path;
          if (!fnPath || b.scope.path.isProgram()) { skipAll('变量在脚本顶层，别的脚本也能改写'); continue; }
          if (b.constantViolations.length > 0) { skipAll('变量被重新赋值'); continue; }
          if (hasDynamicCode(b.scope.block)) { skipAll('所在作用域里有 with 或直接 eval'); continue; }
          if (b.kind === 'param' && usesArguments(fnPath.node)) { skipAll('所在函数用到 arguments，可能经它换掉或改写这个对象'); continue; }
          const own = scanRefs(b);
          let anyField = own.anyField;
          const written = new Set(own.written);
          for (const ab of own.aliases) {
            if (ab === b) continue;
            const ar = scanRefs(ab);
            if (ar.anyField) anyField ||= '经变量 ' + ab.identifier.name + '：' + ar.anyField;
            for (const k of ar.written) written.add(k);
            if (ab.scope.path.isProgram() || hasDynamicCode(ab.scope.block)) anyField ||= '赋给了变量 ' + ab.identifier.name + '（看不全它的用法）';
          }
          if (anyField) { skipAll(anyField); continue; }
          for (const f of fields) {
            if (written.has(f.field)) { skipped.push({ declStart: o.offset, name, field: f.field, reason: '这个字段在代码里被写过' }); continue; }
            // 2026-12-01 用户：时间戳这类要还原算法的值不能变成定值。字段名或值像每次生成的（时间戳、签名、token……）不换
            if (generatedName(f.field) || ((f.kind === 'string' || f.kind === 'number') && looksLikeTime(f.value))) {
              skipped.push({ declStart: o.offset, name, field: f.field, reason: '看起来是每次生成的值（' + (generatedName(f.field) ? '字段名 ' + f.field : '值像时间') + '），要拿数据得按来源重新取' });
              continue;
            }
            const reads = own.reads.get(f.field) ?? [];
            if (reads.length === 0) continue;
            for (const m of reads) {
              const up = m.parentPath;
              // X.headers[X.method] → X.headers.post（值是合法的标识符时写成点号形式）
              if (f.kind === 'string' && up?.isMemberExpression() && up.node.computed && up.node.property === m.node && t.isValidIdentifier(f.value, false)) {
                up.node.computed = false;
                up.node.property = t.identifier(f.value);
              } else {
                const lit = literalOf(f);
                keepLoc(lit, m.node);
                const [np] = m.replaceWith(lit) as any[];
                if (np) replacedLiterals.push(np);
              }
            }
            applied.push({ declStart: o.offset, name, field: f.field, value: f.value, kind: f.kind, count: reads.length, pauses: f.pauses });
            const body = fnPath.get('body');
            if (body && !Array.isArray(body) && body.isBlockStatement()) {
              const l = notes.get(body.node) ?? [];
              l.push(name + (t.isValidIdentifier(f.field, false) ? '.' + f.field : '[' + JSON.stringify(f.field) + ']') + ' = ' + fieldValueText(f.value, f.kind));
              notes.set(body.node, l);
            }
          }
        }
      },
    } as any);
    foldReplaced();
    for (const [body, items] of notes) {
      const text = ' 断点读到的值，已直接替换：' + items.join('、') + '（以后读到不同的值会自动撤回）';
      if (body.body.length > 0) t.addComment(body.body[0], 'leading', text, true);
      else t.addComment(body, 'inner', text, true);
    }
    for (const a of applied) {
      const pos = toLineCol(origLines, a.declStart);
      changes.push({ kind: 'runtime', rule: 'observed-constant', line: pos.line, column: pos.column, exact: true, original: a.name + '.' + a.field, replaced: '断点读到的值 ' + fieldValueText(a.value, a.kind) + '（读到 ' + a.pauses + ' 次，以后读到不同的值会撤回），' + a.count + ' 处读取直接替换' });
    }
    for (const k of skipped) {
      const pos = toLineCol(origLines, k.declStart);
      changes.push({ kind: 'runtime', rule: 'observed-constant', line: pos.line, column: pos.column, exact: true, original: k.name + '.' + k.field, replaced: '不替换：' + k.reason });
    }
  }


  // 2026-12-02（DeepSeek 复核 weiling：weilingURL = … 没有 var）：隐式全局只在第一次赋值那一行末尾说明，不替它补声明
  // （补了以后「名字 in window」在赋值前就为真，别的脚本用 let 声明的同名全局也不再被赋值，行为就变了）
  const lineNotes = semanticRecords.map((r) => r.note ?? '');
  const globals = implicitGlobalAssignments(ast);
  // 中间代入过断点读到的值：可能又露出了 dd["a"] 这样的读取，再看一遍
  if (fixedApplied.length || opts.fixedGlobals?.length) expandAliases();
  const expanded = new Map<t.Identifier, string>();
  const checkedAliases = new Set<t.Identifier>();
  objectRejections.push(...aliases.rejected);
  for (const alias of aliases.applied) {
    expanded.set(alias.id, [...new Set([...(expanded.get(alias.id)?.split('、') ?? []), ...alias.reads.map((r) => r.node.name)])].join('、'));
    const checked = [...new Set(alias.reads.flatMap((r) => (r.check ? [alias.id.name + '.' + r.check.key + ' === ' + r.node.name] : [])))];
    if (checked.length) checkedAliases.add(alias.id);
    addLineNote(alias.init, lineNotes, checked.length ? '全局别名（页面里核对过：' + checked.join('，') + '）' : alias.global ? '全局别名（假定引用不变）' : '局部别名');
    for (const { member, node } of alias.reads) {
      raws.push({ rule: 'namespace-alias', start: member.start ?? null, end: member.end ?? null, inexact: false, derivedText: compactCode(member), replaced: node.name });
    }
  }
  // 2026-12-24 用户（mashangpa 第 7 题 AES.decrypt(x, kkkk, {iv: iiii})）：「iv 和 key 不是不变的吗？为什么没有直接显示？」——写死的直接写到使用的地方
  const material = inlineFixedMaterial(ast, globals, (c) => { const n = nameInPage(c.id); return heldPair(n ? materialPair(c, n) : null); });
  for (const m of material.applied) {
    if (m.global) addLineNote(m.init, lineNotes, '写死的值，使用的地方直接写出（' + (m.checked ? '页面里核对过，现在还是这个值' : '假定别的脚本不改写它') + '）');
    for (const r of m.reads) raws.push({ rule: 'fixed-value', start: r.node.start ?? null, end: r.node.end ?? null, inexact: false, derivedText: r.node.name, replaced: shortText(r.value) });
  }
  for (const h of material.held) {
    const o = typeof h.id.start === 'number' ? mapStart(h.id.start) : null;
    const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: 'static', rule: 'fixed-value', line: pos.line, column: pos.column, exact: !!(o && o.exact), original: h.id.name, replaced: '写死的值没有写到使用的地方：' + h.why });
  }
  if (material.applied.length) scopes.changed();
  for (const g of globals) {
    let text = '隐式全局：' + g.name + ' 在本脚本里没有声明，这里的赋值写到全局对象上（原文如此；严格模式下若没有这个全局变量会报错）';
    if (expanded.has(g.id)) {
      text += '。成员读取按 ' + expanded.get(g.id) + ' 显示，' + (checkedAliases.has(g.id) ? '在页面里核对过两边相等' : '假设全局名称是普通数据属性且其他脚本不改写引用');
    } else addLineNote(g.id, lineNotes, text);
    const o = typeof g.id.start === 'number' ? mapStart(g.id.start) : null;
    const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: 'static', rule: 'implicit-global', line: pos.line, column: pos.column, exact: !!(o && o.exact), original: g.name, replaced: text });
  }

  // 2026-12-02 路线第 3 项：加密算法的魔数（Skill：crypto-patterns.md「Modified standard algorithms」）——标准的、改过的、只找到一部分的，都在那一行末尾说明
  let anchors: Map<number, t.Node> | null = null;
  const nodeAt = (at: number): t.Node | undefined => {
    if (!anchors) {
      const m = anchors = new Map<number, t.Node>();
      walk(ast, (n: any) => { if (typeof n.start === 'number' && (t.isNumericLiteral(n) || t.isUnaryExpression(n) || t.isArrayExpression(n) || t.isStringLiteral(n) || t.isIdentifier(n) || t.isMemberExpression(n)) && !m.has(n.start)) m.set(n.start, n); });
    }
    return anchors.get(at);
  };
  // 中间代入过值的（断点读到的定值、字段，写死的材料）重新认
  if (!constants || opts.fixedValues?.length || opts.observedFields?.length || material.applied.length) constants = detectCryptoConstants(ast as any);
  for (const f of constants) {
    const text = findingNote(f);
    const node = nodeAt(f.anchor);
    if (node) addLineNote(node, lineNotes, text);
    const o = mapStart(f.anchor);
    const pos = o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: 'static', rule: 'crypto-algorithm', line: pos.line, column: pos.column, exact: o.exact, original: f.algo + ' · ' + f.part, replaced: text });
  }
  // 2026-12-04 路线第 6 项：解释器的取指那一行写总的说明，每个处理分支写类别（按代码形状推测）
  const interpreters: VmInterpreterView[] = [];
  for (const v of vmRaw) {
    const fo = typeof v.fetch.start === 'number' ? mapStart(v.fetch.start) : null;
    if (!fo || !fo.exact) continue;
    const show = (n: t.Node): string => generate(n as any, { compact: true, comments: false } as any).code;
    const note = interpreterNote(v, show);
    // 挂说明的节点：switch / if 的条件（挂在语句上会落到整个块的末尾），其余挂在语句上
    // 挂在语句上的尾注释会印到下一行：挂在语句里的表达式上（switch / if 挂在条件上，挂在语句上会落到整个块的末尾）
    const anchorOf = (st: t.Node | null | undefined): t.Node | null => !st ? null
      : t.isSwitchStatement(st) ? st.discriminant : t.isIfStatement(st) ? st.test
      : t.isExpressionStatement(st) ? st.expression
      : t.isVariableDeclaration(st) ? st.declarations[st.declarations.length - 1]
      : t.isReturnStatement(st) || t.isThrowStatement(st) ? (st.argument ?? st) : st;
    addLineNote(anchorOf(v.fetch)!, lineNotes, note);
    const handlers: VmInterpreterView['handlers'] = [];
    for (const h of v.handlers) {
      const hn = handlerNote(h, show);
      const node: any = h.node;
      const anchor: t.Node | null = t.isSwitchCase(node) ? (node.test ?? anchorOf(node.consequent[0]))
        : t.isFunction(node) ? (node.params[0] ?? (t.isBlockStatement(node.body) ? anchorOf(node.body.body[0]) : node.body) ?? null)
        : t.isBlockStatement(node) ? anchorOf(node.body[0]) : anchorOf(node);
      if (anchor) addLineNote(anchor, lineNotes, hn);
      const hs = typeof h.start === 'number' ? mapStart(h.start) : null;
      handlers.push({ labels: h.labels, kind: h.kind, detail: h.detail, kindText: handlerKindText(h), operands: h.operands, stateParam: h.stateParam,
        start: hs && hs.exact ? hs.offset : null, end: hs && hs.exact && typeof h.end === 'number' ? Math.max(hs.offset, mapEnd(h.end)) : null, note: hn });
    }
    const pos = toLineCol(origLines, fo.offset);
    const fs0 = v.fn && typeof v.fn.start === 'number' ? mapStart(v.fn.start) : null;
    interpreters.push({
      dispatch: v.dispatch, confidence: v.confidence, fnName: v.fnName,
      fn: fs0 && fs0.exact && typeof v.fn!.end === 'number' ? { start: fs0.offset, end: Math.max(fs0.offset, mapEnd(v.fn!.end)) } : null,
      fetch: { offset: fo.offset, lineNumber: pos.line - 1, columnNumber: pos.column },
      pc: v.pc, program: v.program, opcode: v.opcode, stack: v.stack, stateBase: v.stateBase, programLength: v.programLength,
      streams: v.streams, operandHelpers: v.operandHelpers, operandVia: v.operandVia, handlers, histogram: v.histogram, kinds: kindCounts(v), evidence: v.evidence, note,
      family: v.family ?? null, calls: v.calls, calledBy: v.calledBy, outsideCalls: v.outsideCalls, unclear: v.unclear, inside: v.inside ?? null,
    });
    changes.push({ kind: 'static', rule: 'jsvmp-interpreter', line: pos.line, column: pos.column, exact: true, original: v.evidence[0], replaced: note });
  }

  // 名字像标准摘要的函数：交给面板在页面里核对；已经核对过的写明结果（Skill：crypto-patterns.md「Fixed-input validation loop」）
  const hashCands: RestoredView['hashCandidates'] = [];
  for (const c of hashCandidates(ast as any)) {
    const o = mapStart(c.at);
    if (!o.exact) continue;
    const fn = c.fn ? (() => { const s0 = mapStart(c.fn!.start); return s0.exact ? { start: s0.offset, end: Math.max(s0.offset, mapEnd(c.fn!.end)) } : null; })() : null;
    if (c.fn && !fn) continue;
    hashCands.push({ label: c.label, algo: c.algo, at: o.offset, fn, expression: c.expression });
    const v = (opts.cryptoVectors ?? []).find((x) => x.at === o.offset && x.label === c.label);
    const node = nodeAt(c.at);
    if (!v || !node) continue;
    const call = c.label + '("abc")';
    const text = v.result === 'standard' ? '页面里核对：' + call + ' 与标准 ' + c.algo + ' 相同（' + STANDARD_VECTORS[c.algo].slice(0, 12) + '…），可以用标准库'
      : v.result === 'different' ? '页面里核对：' + call + ' = ' + (v.got ?? '') + '，与标准 ' + c.algo + ' 不同——名字是 ' + c.algo + '，实际改过或另有处理，不能直接用标准库'
      : '页面里核对 ' + call + ' 没做成：' + (v.reason ?? '');
    addLineNote(node, lineNotes, text);
    const pos = toLineCol(origLines, o.offset);
    changes.push({ kind: 'runtime', rule: 'crypto-algorithm', line: pos.line, column: pos.column, exact: true, original: c.label, replaced: text });
  }

  for (const r of raws) {
    if (r.start === null || r.end === null) {
      changes.push({ kind: 'static', rule: r.rule, line: 0, column: -1, exact: false, original: r.derivedText, replaced: r.replaced });
      continue;
    }
    const s = mapStart(r.start);
    const e = Math.max(s.offset, mapEnd(r.end));
    const pos = toLineCol(origLines, s.offset);
    const exact = s.exact && !r.inexact;
    // 删掉的整段（字符串数组可能有几十万字）：转换报告里只留开头
    const text = exact ? source.slice(s.offset, e) : r.derivedText;
    changes.push({ kind: 'static', rule: r.rule, line: pos.line, column: pos.column, exact, original: r.rule === 'dead-decoder' && text.length > 200 ? text.slice(0, 200) + '…' : text, replaced: r.replaced });
  }

  headerKeysAsStrings(ast as any);
  const generated = generateCodeWithLineOrigins(ast, derived);
  const moved = moveNotesToLineEndMapped(generated.code, lineNotes);
  generated.code = moved.code;
  // 2026-12-01：两栏互相定位用的位置映射 [还原后代码偏移, 原文偏移, …]：只留能准确对回原文的（解码出的值对回原来调用的起点）
  const gp = generated.positions;
  const posMap = new Int32Array(gp.length);
  let pn = 0;
  for (let i = 0; i < gp.length; i += 2) {
    const o = mapStart(gp[i + 1]);
    if (!o.exact) continue;
    posMap[pn++] = moved.mapOffset(gp[i]);
    posMap[pn++] = o.offset;
  }
  changes.sort((a, b) => a.line - b.line || a.column - b.column || (a.kind === b.kind ? 0 : a.kind === 'runtime' ? -1 : 1));
  return {
    code: generated.code,
    lineOrigins: generated.lineOrigins.map((d) => (d < 0 ? -1 : mapStart(d).offset)),
    posMap: posMap.slice(0, pn),
    posExtend: (() => {
      const out: number[] = [];
      for (let i = 0; i < locSpans.length; i += 2) { const o = mapStart(locSpans[i]); if (o.exact) out.push(o.offset, Math.max(o.offset, mapEnd(locSpans[i + 1]))); }
      return Int32Array.from(out);
    })(),
    removed: Int32Array.from(raws.flatMap((r) => {
      if ((r.rule !== 'unused-object' && r.rule !== 'dead-decoder') || r.start === null || r.end === null || r.inexact) return [];
      const s = mapStart(r.start);
      return s.exact ? [s.offset, Math.max(s.offset, mapEnd(r.end))] : [];
    })),
    sourceHash,
    scriptId: script.scriptId,
    runtime,
    changes,
    dispatchRejections: dispatchRejections.map((r) => ({ ...r, ...originalLoop(r.loop) })),
    provenObjects: [...provenObjects.values()].map((p) => ({
      object: p.object,
      ...(p.start === null ? { line: 0, column: -1 } : toLineCol(origLines, p.start)),
      assumptions: p.assumptions,
    })),
    objectRejections: objectRejections.map((r) => {
      const objectRange = originalRange(r.objectRange);
      const pos = objectRange.start === null ? { line: 0, column: -1 } : toLineCol(origLines, objectRange.start);
      return { ...r, objectRange, ...pos };
    }),
    excludedRules: opts.readableNames ? EXCLUDED_RULES.filter((r) => r.rule !== 'identifier-rename') : EXCLUDED_RULES,
    passes,
    semanticRenames,
    conditionTexts,
    cryptoConstants: apiItems.filter((a) => a.constant).map((a) => ({ declStart: a.declStart, original: a.original, name: a.name })),
    fixedBindings,
    hashCandidates: hashCands,
    aliasPairs: [...pairList.values()],
    interpreters,
  };
}

// ── 位置工具 ──

/** 行首偏移。按 ECMAScript 行终止符分行（LF、CRLF、单独的 CR、U+2028、U+2029），与 Babel loc 和 V8 / CDP 的行号一致 */
function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue; // CRLF 在 LF 处换行
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) out.push(i + 1);
  }
  return out;
}

function toLineCol(starts: number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] };
}

/** 可能有自己的作用域的节点（Babel 的 Scope：Scopable，和作形参、catch 参数的解构） */
const hasOwnScope = (n: any): boolean => t.isScopable(n) || t.isPattern(n);
const compactCode = (node: t.Node) => generate(node as any, { compact: true }).code;

/** 在替换前记下节点（或最近有位置的祖先）的派生源码区间 */
/**
 * 2026-11-30 用户：「var _0xfa76e0 = _0x28f994 好像没有用了」。解码调用全部换成值以后，函数里的解码函数别名声明不再被用到，删掉。
 * 只删能证明删掉不改变行为的：函数作用域里的 var（全局 var 是 window 的属性，别的脚本可能读）；
 * 删之前已没有任何引用，也没有重新赋值；初值缺省或是一个名字，这个名字是参数或解析到 var / 函数声明 / 参数绑定
 * （读取不抛错、不触发 getter；let / const / class 有暂时性死区，未声明的名字会抛错，都不删）；
 * 所在函数里没有直接 eval、with（eval 字符串里的代码可能用到这个名字，作用域分析看不到；(0, eval)(…) 这类间接 eval 在全局执行，不算）；声明在语句列表里（for 头部的不动）。
 * 删掉一个后，它的初值名字可能也没人用了，所以重复到没有可删的为止。
 *
 * 2026-12-25 用户（mashangpa 第 10 题）：「好像还是没有完全解混淆」。混淆器的代理对象（{ inMwj: function (a, b) { return a < b; }, … }）全部内联完以后
 * 还留在每个函数的开头，占了右栏一大半。条件和别名相同，另外要：里面只有字面量和函数，求值没有副作用；是混淆器造的样子（madeByObfuscator）——
 * 键全是随机字母的直接删；键有意思、只是有代理函数的，原来有人用、我们换完以后才没人用（used）才删。作者自己起了名字的常量表留着
 */
function removeUnusedAliases(ast: File, out: RawChange[], used: WeakSet<t.Node>): void {
  // 2026-11-30 nhsa（3.4 MB，几千条别名声明）：原来每条声明都把所在函数整个扫一遍找 eval / with（最外层的 webpack 函数几乎是整个应用，近似平方级），
  // 链式别名还要整份重新遍历、重建作用域，最多 10 轮，这一步就要 8 秒。现在只遍历一次：顺带按函数栈标出含 eval / with 的函数；
  // 链式别名用工作队列：删掉 var X = Y 之后把 Y 的绑定引用数减一，减到 0 且 Y 也是可删的别名就接着删。删除条件不变
  freshScopes(ast);
  const dynamicFns = new Set<t.Node>();
  const fnStack: t.Node[] = [];
  const markDynamic = (): void => { for (const f of fnStack) dynamicFns.add(f); };
  const candidates: any[] = [];
  const spent = (n: any): boolean => { const made = n.init?.type === 'ObjectExpression' ? madeByObfuscator(n.init) : null; return made === 'random' || (made === 'proxy' && used.has(n)); };
  const alias = (n: any): boolean => n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && (n.init == null || n.init.type === 'Identifier' || spent(n));
  traverseWhere(ast, (n) => alias(n) || n.type === 'WithStatement' || isDirectEvalCall(n), {
    Function: {
      enter(path: any) { fnStack.push(path.node); },
      exit() { fnStack.pop(); },
    },
    WithStatement() { markDynamic(); },
    // 2026-12-02（weiling）：原来出现 eval 这个名字就不删，(0, eval)("this") 这类间接 eval 也算上了。间接 eval 在全局执行，看不到局部变量；只有直接 eval 算
    CallExpression(path: any) { if (isDirectEvalCall(path.node) && !path.scope.getBinding('eval')) markDynamic(); },
    VariableDeclarator(path: any) {
      const id = path.node.id;
      const init = path.node.init;
      const decl = path.parentPath;
      if (!t.isIdentifier(id) || !decl?.isVariableDeclaration() || typeof decl.listKey !== 'string') return;
      if (!spent(path.node) && (decl.node.kind !== 'var' || (init != null && !t.isIdentifier(init)))) return;
      candidates.push(path);
    },
  } as any);
  const removable = (path: any): boolean => {
    if (!path.node || !path.parentPath?.node) return false;
    const id = path.node.id;
    const init = path.node.init;
    const b = path.scope.getBinding(id.name);
    if (!b || b.path !== path || b.referenced || b.constantViolations.length > 0) return false;
    const object = t.isObjectExpression(init);
    if (object ? !['var', 'let', 'const'].includes(b.kind) : b.kind !== 'var') return false;
    // let / const 的对象可能声明在块里：看包着它的函数
    const fnScope = object ? b.scope.getFunctionParent() : b.scope;
    if (!fnScope || fnScope.path.isProgram() || !fnScope.path.isFunction()) return false;
    if (dynamicFns.has(fnScope.block)) return false;
    if (t.isIdentifier(init)) {
      if (init.name === id.name || init.name === 'arguments') return false;
      const src = path.scope.getBinding(init.name);
      if (!src || !(src.kind === 'var' || src.kind === 'hoisted' || src.kind === 'param')) return false;
    }
    return true;
  };
  const byPath = new Set<any>(candidates);
  const queue: any[] = candidates.filter(removable);
  const done = new Set<any>();
  while (queue.length) {
    const path = queue.shift();
    // 已经随外面的对象一起删掉的：它读的名字在删那个对象时减过一次了，不能再减
    if (done.has(path) || path.findParent((x: any) => done.has(x)) || !removable(path)) continue;
    done.add(path);
    const init = path.node.init;
    // 初值里读到的名字（别名是一个；代理对象是没内联的那几个函数里读的，声明在对象外面的）
    const reads: any[] = [];
    if (t.isIdentifier(init)) reads.push(path.scope.getBinding(init.name));
    else if (init) path.get('init').traverse({ ReferencedIdentifier(q: any) { const b = q.scope.getBinding(q.node.name); if (b && !b.path.findParent((x: any) => x === path)) reads.push(b); } });
    record(path, init && !t.isIdentifier(init) ? 'unused-object' : 'unused-alias', '（删除：' + path.node.id.name + ' 已没有引用）', out);
    path.remove();
    // 这些名字少了一处引用；减到没有引用、而且它本身也是候选的声明，就接着检查
    for (const src of reads) {
      if (!src || !(src.references > 0)) continue;
      src.dereference();
      if (!src.referenced && byPath.has(src.path)) queue.push(src.path);
    }
  }
}

/** 原文里有人用的变量声明：代理对象换完以后没人用了才删，本来就没人用的不动 */
function declaredAndUsed(ast: File): WeakSet<t.Node> {
  const out = new WeakSet<t.Node>();
  freshScopes(ast);
  traverseWhere(ast, (n) => n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && (n.init?.type === 'ObjectExpression' || n.init?.type === 'Identifier'), {
    VariableDeclarator(p: any) { if (t.isIdentifier(p.node.id) && p.scope.getBinding(p.node.id.name)?.referenced) out.add(p.node); },
  } as any);
  return out;
}

/**
 * 混淆器造的对象：每一项都是普通属性，值是字面量或函数（求值没有副作用）。random：键全是五个随机字母（vcXIS，一半以上中间有大写）或 _0x59eb48 这种；
 * proxy：键看不出来，但有只写了一句 return 的代理函数。都不是返回 null：作者自己写的常量表（{ KEY: "abc"、{ title: 1, width: 2 }）键是有意思的词
 */
function madeByObfuscator(o: t.ObjectExpression): 'random' | 'proxy' | null {
  let proxy = false, random = o.properties.length > 0, odd = 0;
  for (const p of o.properties) {
    if (!t.isObjectProperty(p) || p.computed) return null;
    const key = t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) ? p.key.value : null;
    if (key === null || key === '__proto__') return null;
    if (t.isFunctionExpression(p.value) || t.isArrowFunctionExpression(p.value)) {
      const body = p.value.body;
      if (t.isBlockStatement(body) ? body.body.length === 1 && t.isReturnStatement(body.body[0]) : true) proxy = true;
    } else if (!literalOnly(p.value)) return null;
    if (!/^(?:[A-Za-z]{5}|_0x[0-9a-f]+)$/.test(key)) random = false;
    if (/^_0x|^.+[A-Z]/.test(key)) odd++;
  }
  return random && odd * 2 >= o.properties.length ? 'random' : proxy ? 'proxy' : null;
}

function record(path: any, rule: RestoredViewRule, replaced: string, out: RawChange[]): void {
  const n = path.node;
  if (typeof n.start === 'number' && typeof n.end === 'number') {
    out.push({ rule, start: n.start, end: n.end, inexact: false, derivedText: compactCode(n), replaced });
    return;
  }
  const anc = path.findParent((p: any) => typeof p.node.start === 'number');
  out.push({ rule, start: anc?.node.start ?? null, end: anc?.node.end ?? null, inexact: true, derivedText: compactCode(n), replaced });
}

// ── 只含字面量的判定（不读任何标识符：undefined、NaN 等都可能被遮蔽）──

const FOLDABLE_BINARY = new Set(['+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '<=', '>', '>=', '<<', '>>', '>>>', '&', '|', '^']);

function literalOnly(node: t.Node | null | undefined): boolean {
  if (!node) return false;
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node) || t.isNullLiteral(node)) return true;
  if (t.isUnaryExpression(node)) return ['-', '+', '!', '~'].includes(node.operator) && literalOnly(node.argument);
  if (t.isBinaryExpression(node)) return FOLDABLE_BINARY.has(node.operator) && !t.isPrivateName(node.left) && literalOnly(node.left) && literalOnly(node.right);
  return false;
}

/** 只含字面量的表达式求值：literalOnly 保证子树没有标识符后，交给 Babel evaluate；不使用 eval / Function */
function evalLiteral(path: any): { ok: true; value: unknown } | { ok: false } {
  if (!literalOnly(path.node)) return { ok: false };
  const r = path.evaluate();
  return r.confident ? { ok: true, value: r.value } : { ok: false };
}

function literalTruth(path: any): boolean | undefined {
  const v = evalLiteral(path);
  return v.ok ? !!v.value : undefined;
}

function literalNode(value: unknown): t.Expression | null {
  if (typeof value === 'string') return t.stringLiteral(value);
  if (typeof value === 'boolean') return t.booleanLiteral(value);
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) {
    return value < 0 ? t.unaryExpression('-', t.numericLiteral(-value)) : t.numericLiteral(value);
  }
  return null;
}

/**
 * 二元表达式折叠；! 作用于字面量、空数组、空对象时化为布尔值。
 * 2026-12-26 用户（mashangpa 第 10 题）：x + "&t" + "=" 合成 x + "&t="。x + 文字 一定是文字，后面再接两段还是一段都一样
 */
function foldLiterals(ast: File, out: RawChange[]): void {
  const empty = (n: t.Node): boolean => (n.type === 'ArrayExpression' && n.elements.length === 0) || (n.type === 'ObjectExpression' && n.properties.length === 0);
  const tail = (n: any): boolean => n.type === 'BinaryExpression' && n.operator === '+' && n.left.type === 'BinaryExpression' && n.left.operator === '+' && literalOnly(n.right) && literalOnly(n.left.right);
  const foldable = (n: any): boolean => n.type === 'BinaryExpression' ? literalOnly(n) || tail(n)
    : n.type === 'UnaryExpression' && n.operator === '!' && (empty(n.argument) || literalOnly(n.argument) || (n.argument.type === 'UnaryExpression' && empty(n.argument.argument)));
  const visitor: TraverseOptions = {
    noScope: true,
    BinaryExpression: {
      enter(path) {
        const v = evalLiteral(path);
        if (!v.ok) return;
        const next = literalNode(v.value);
        if (!next) return;
        record(path, 'fold-literals', compactCode(next), out);
        path.replaceWith(next);
        path.skip();
      },
      // 里面的先折好
      exit(path) {
        const n = path.node, l = n.left;
        if (n.operator !== '+' || !t.isStringLiteral(n.right) || !t.isBinaryExpression(l, { operator: '+' }) || !t.isStringLiteral(l.right) || t.isPrivateName(l.left)) return;
        const text = t.stringLiteral(l.right.value + n.right.value);
        text.start = l.right.start; text.end = n.right.end; text.loc = l.right.loc;
        const next = t.binaryExpression('+', l.left, text);
        next.start = n.start; next.end = n.end; next.loc = n.loc;
        record(path, 'fold-literals', compactCode(next), out);
        path.replaceWith(next);
        path.skip();
      },
    },
    UnaryExpression(path) {
      if (path.node.operator !== '!') return;
      let value: boolean | undefined;
      const arg = path.node.argument;
      if ((t.isArrayExpression(arg) && arg.elements.length === 0) || (t.isObjectExpression(arg) && arg.properties.length === 0)) value = false;
      else if (literalOnly(arg) && !t.isBooleanLiteral(arg)) value = literalTruth(path);
      else if (t.isUnaryExpression(arg, { operator: '!' }) && t.isArrayExpression(arg.argument) && arg.argument.elements.length === 0) value = true;
      if (value === undefined) return;
      const next = t.booleanLiteral(value);
      record(path, 'boolean-literal', String(value), out);
      path.replaceWith(next);
      path.skip();
    },
  };
  traverseWhere(ast, foldable, visitor);
}

const VALID_IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export',
  'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

/**
 * 2026-12-04 用户（mashangpa）：「'm' 的值是 "m"，是字符串，你都把 Content-Type 写成 config.headers["Content-Type"] 了，m、t 也是请求头里的」。
 * 请求头的名字统一写成字符串：对象是 X.headers（或叫 headers 的变量）时 X.headers.m → X.headers["m"]；
 * headers: { m: … } 的键同样写成 "m"。只改写法、不改行为；调用的方法（headers.append(…)、headers.get(…)）不动
 */
function headerKeysAsStrings(ast: File): void {
  const isHeaders = (o: t.Node): boolean =>
    t.isIdentifier(o, { name: 'headers' })
    || (t.isMemberExpression(o) && ((!o.computed && t.isIdentifier(o.property, { name: 'headers' })) || (o.computed && t.isStringLiteral(o.property, { value: 'headers' }))));
  const callees = new Set<t.Node>();
  walk(ast.program, (n: any) => { if (n.type === 'CallExpression' || n.type === 'NewExpression' || n.type === 'OptionalCallExpression') callees.add(n.callee); });
  const asString = (id: t.Identifier): t.StringLiteral => {
    const s = t.stringLiteral(id.name);
    s.start = id.start; s.end = id.end; s.loc = id.loc;
    return s;
  };
  walk(ast.program, (n: any) => {
    if ((n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') && !n.computed && t.isIdentifier(n.property) && !callees.has(n) && isHeaders(n.object)) {
      n.property = asString(n.property);
      n.computed = true;
    } else if (n.type === 'ObjectProperty' && !n.computed && (t.isIdentifier(n.key, { name: 'headers' }) || t.isStringLiteral(n.key, { value: 'headers' })) && t.isObjectExpression(n.value)) {
      for (const p of n.value.properties) {
        if (!t.isObjectProperty(p) || p.computed || !t.isIdentifier(p.key)) continue;
        p.key = asString(p.key);
        p.shorthand = false;
      }
    }
  });
}

/** obj["a"] → obj.a（对合法标识符完全等价） */
function staticMembers(ast: File, out: RawChange[]): void {
  const plain = (n: t.MemberExpression): boolean => n.computed && t.isStringLiteral(n.property) && VALID_IDENT.test(n.property.value) && !RESERVED.has(n.property.value);
  traverseWhere(ast, (n) => n.type === 'MemberExpression' && plain(n), {
    noScope: true,
    MemberExpression(path: NodePath<t.MemberExpression>) {
      const prop = path.node.property;
      if (!plain(path.node) || !t.isStringLiteral(prop)) return;
      const next = t.memberExpression(path.node.object, t.identifier(prop.value), false);
      record(path, 'static-member', compactCode(next), out);
      path.node.computed = false;
      path.node.property = t.identifier(prop.value);
    },
  });
}

/** 0x / 0o / 0b 数字写成十进制 */
/**
 * 2026-12-01 chinabgao：obfuscator.io 把字符串写成 '='、'iaVUN' 这种转义。右栏按值重新写出（"="、"iaVUN"），
 * 与 0x 数字改十进制同理；值里有控制字符、不可见字符时保留原写法。只改写法不改值，不进转换报告（几千个数组元素会淹没报告）
 */
function plainStrings(ast: File): void {
  walk(ast.program, (n: any) => {
    if (n.type !== 'StringLiteral') return;
    const raw = n.extra?.raw;
    if (!raw || !/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\})/.test(raw)) return;
    if (/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\ufeff]/.test(String(n.value))) return;
    delete n.extra;
  });
}

function radixNumbers(ast: File, out: RawChange[]): void {
  const radix = (n: any): boolean => { const raw = n.extra?.raw; return !!raw && /^0[xXoObB]/.test(raw); };
  traverseWhere(ast, (n) => n.type === 'NumericLiteral' && radix(n), {
    noScope: true,
    NumericLiteral(path: NodePath<t.NumericLiteral>) {
      if (!radix(path.node)) return;
      record(path, 'hex-number', String(path.node.value), out);
      delete (path.node as any).extra;
    },
  });
}

/**
 * 指令序言守卫。原文中的指令已在 AST 的 directives 里；body 开头的「字符串字面量表达式语句」都不是指令，
 * 但折叠（"use " + "strict" → "use strict"）或删除前面的语句后，生成的文本会被重新解析成指令，
 * 例如让函数进入严格模式。给这些语句加括号：("use strict"); 不是指令，求值结果不变。
 */
function guardDirectivePrologues(ast: File): void {
  const guard = (body: t.Statement[]) => {
    for (const stmt of body) {
      if (!t.isExpressionStatement(stmt) || !t.isStringLiteral(stmt.expression)) break;
      stmt.expression = t.parenthesizedExpression(stmt.expression);
    }
  };
  guard(ast.program.body);
  walk(ast.program, (n) => {
    if (t.isFunction(n) && t.isBlockStatement(n.body)) guard(n.body.body);
  });
}

/** var a, b;（只留声明） */
const declareOnly = (names: string[]): t.VariableDeclaration => t.variableDeclaration('var', names.map((n) => t.variableDeclarator(t.identifier(n))));

/**
 * 条件表达式取分支后是否要写成 (0, x)。`c ? o.m : 0` 的结果是值而不是引用，直接换成 `o.m` 会在这些位置改变语义：
 *   - 调用 / 可选调用的被调用者、标签模板的标签：o.m() 的 this 变成 o；eval(...) 变成直接 eval；
 *     with 语句里的标识符调用会以 with 对象为 this；
 *   - delete 的操作数：delete o.x 真的删除属性，delete name 会删除全局绑定；
 *   - typeof 的操作数：未声明的标识符从抛 ReferenceError 变成返回 "undefined"。
 */
function needsValueWrap(path: any, kept: t.Expression, withPresent: boolean): boolean {
  const parent = path.parent;
  const member = t.isMemberExpression(kept) || t.isOptionalMemberExpression(kept);
  const ident = t.isIdentifier(kept);
  if (((t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) && path.key === 'callee') ||
      (t.isTaggedTemplateExpression(parent) && path.key === 'tag')) {
    return member || (ident && ((kept as t.Identifier).name === 'eval' || withPresent));
  }
  if (t.isUnaryExpression(parent) && path.key === 'argument') {
    if (parent.operator === 'delete') return member || ident;
    if (parent.operator === 'typeof') return ident;
  }
  return false;
}

/**
 * 2026-12-25 mashangpa 第 10 题：混淆器插的假分支里常有 var（if (false) { for (var i = 0, s = ''; …) … }）。原来有 var 就整个不动，剩下一地 if (false)。
 * var 的声明会提到函数开头，丢掉它只影响在别处用到的同名变量：那样的留一句 var x;，效果和原来一样；只在丢掉的这一段里用的，一起丢。
 * 返回要留下的名字；null：不能丢（块里的函数声明在非严格模式下会给外面的同名变量赋值，别处还用到这个名字）
 */
function hoistedNeeded(path: any, dropped: t.Node | null | undefined, gone: Set<t.Node>, dynamic: boolean): string[] | null {
  if (!dropped) return [];
  const vars = new Set<string>(), fns = new Set<string>();
  const look = (n: any): void => {
    if (t.isFunctionDeclaration(n)) { if (n.id) fns.add(n.id.name); return; }
    if (t.isFunction(n) || t.isClass(n)) return;
    if (t.isVariableDeclaration(n) && n.kind === 'var') for (const k of Object.keys(t.getBindingIdentifiers(n))) vars.add(k);
    for (const key of t.VISITOR_KEYS[n.type] ?? []) for (const c of Array.isArray(n[key]) ? n[key] : [n[key]]) if (c) look(c);
  };
  look(dropped);
  if (!vars.size && !fns.size) return [];
  const home = path.scope.getFunctionParent() ?? path.scope.getProgramParent();
  // eval、with 里可能按名字用到，脚本顶层的 var 是 window 的属性：都当作用到了
  const seen = dynamic || home.path.isProgram();
  if (fns.size) {
    if (seen) return null;
    let used = false;
    const find = (n: any): void => {
      if (used || n === dropped || gone.has(n)) return;
      if (n.type === 'Identifier' && fns.has(n.name)) { used = true; return; }
      for (const key of t.VISITOR_KEYS[n.type] ?? []) for (const c of Array.isArray(n[key]) ? n[key] : [n[key]]) if (c) find(c);
    };
    find(home.block);
    if (used) return null;
  }
  const outside = (p: any): boolean => !p.findParent((q: any) => q.node === dropped || gone.has(q.node)) && p.node !== dropped;
  const keep: string[] = [];
  for (const name of vars) {
    const b = home.getOwnBinding(name);
    if (!b) return null; // 绑定对不上（同名的参数、函数名）：不动
    if (b.kind === 'param' || outside(b.path) || b.constantViolations.some((v: any) => v.isVariableDeclarator() && outside(v))) continue; // 别处也声明了它
    if (seen || b.referencePaths.some(outside) || b.constantViolations.some(outside)) keep.push(name);
  }
  return keep;
}

/** 留下的那一边放回语句列表里：块里没有只在块里有效的声明，或者它们的名字外面没人用，就不再多套一层花括号。freed：每个块里已经这样放出来的名字（作用域表里还没有它们） */
function keptStatements(path: any, kept: t.Statement, freed: WeakMap<t.Node, Set<string>>): t.Statement[] {
  if (!t.isBlockStatement(kept) || kept.directives.length) return [kept];
  const names: string[] = [];
  for (const s of kept.body) {
    if (t.isFunctionDeclaration(s)) return [kept];
    if (t.isClassDeclaration(s) || (t.isVariableDeclaration(s) && s.kind !== 'var')) names.push(...Object.keys(t.getBindingIdentifiers(s)));
  }
  if (names.length) {
    if (!path.parentPath?.isBlockStatement()) return [kept];
    const program = path.scope.getProgramParent();
    const had = freed.get(path.parent) ?? new Set<string>();
    if (names.some((n) => had.has(n) || path.scope.getBinding(n) || n in program.globals)) return [kept];
    freed.set(path.parent, new Set([...had, ...names]));
  }
  return kept.body;
}

function constantBranches(ast: File, out: RawChange[]): void {
  let withPresent = false, evalPresent = false;
  const gone = new Set<t.Node>();
  const freed = new WeakMap<t.Node, Set<string>>();
  const fixedTest = (n: any): boolean => {
    if (n.type === 'WithStatement') withPresent = true;
    if (isDirectEvalCall(n)) evalPresent = true;
    return (n.type === 'IfStatement' || n.type === 'ConditionalExpression' || n.type === 'WhileStatement') && literalOnly(n.test);
  };
  const visitor: TraverseOptions = {
    IfStatement(path) {
      const truth = literalTruth(path.get('test'));
      if (truth === undefined) return;
      const kept = truth ? path.node.consequent : path.node.alternate;
      const dropped = truth ? path.node.alternate : path.node.consequent;
      const vars = hoistedNeeded(path, dropped, gone, withPresent || evalPresent);
      if (!vars) return;
      // if (true) function f(){}（非严格模式附录 B）提到外层会改变提升方式，保留原样
      if (kept && !t.isBlockStatement(kept) && t.isDeclaration(kept)) return;
      record(path, 'constant-branch', kept ? compactCode(kept) : '（删除）', out);
      if (dropped) gone.add(dropped);
      const next = [...(vars.length ? [declareOnly(vars)] : []), ...(kept ? (path.inList ? keptStatements(path, kept, freed) : [kept]) : [])];
      if (next.length === 0) path.remove();
      else if (next.length === 1) path.replaceWith(next[0]);
      else if (path.inList) path.replaceWithMultiple(next);
      else path.replaceWith(t.blockStatement(next));
    },
    ConditionalExpression(path) {
      const truth = literalTruth(path.get('test'));
      if (truth === undefined) return;
      const kept = truth ? path.node.consequent : path.node.alternate;
      // 条件表达式的结果是值，不是引用。保留分支若在引用敏感的位置，用 (0, x) 保持「取值」语义
      const next = needsValueWrap(path, kept, withPresent) ? t.sequenceExpression([t.numericLiteral(0), kept]) : kept;
      record(path, 'constant-branch', compactCode(next), out);
      path.replaceWith(next);
    },
    WhileStatement(path) {
      if (literalTruth(path.get('test')) !== false) return;
      const vars = hoistedNeeded(path, path.node.body, gone, withPresent || evalPresent);
      if (!vars) return;
      record(path, 'constant-branch', '（删除）', out);
      gone.add(path.node.body);
      if (vars.length) path.replaceWith(declareOnly(vars));
      else path.remove();
    },
  };
  if (!someNode(ast, fixedTest)) return;
  freshScopes(ast);
  traverseWhere(ast, fixedTest, visitor);
}

/**
 * 按消息里的参数生成还原视图。沙箱页和 Worker 走的是这同一个入口，两边算出的结果才会一样
 * （2026-12-05：一次要好几个脚本的还原视图时，面板开几个 Worker 同时算，见 panel.ts 的 restoreViewInPool）。
 */
export function buildRestoredViewFromParams(params: any): Promise<RestoredView> {
  return buildRestoredView(params.script as ValidationScript, (params.dryRunResult ?? null) as DryRunResult | null, {
    evalEvidence: Array.isArray(params.evalEvidence) ? params.evalEvidence : [],
    semanticPlan: Array.isArray(params.semanticPlan) ? params.semanticPlan : [],
    fixedValues: Array.isArray(params.fixedValues) ? params.fixedValues : [],
    fixedGlobals: Array.isArray(params.fixedGlobals) ? params.fixedGlobals : [],
    readableNames: params.readableNames === true,
    observedFields: Array.isArray(params.observedFields) ? params.observedFields : [],
    cryptoVectors: Array.isArray(params.cryptoVectors) ? params.cryptoVectors : [],
    aliasPairs: Array.isArray(params.aliasPairs) ? params.aliasPairs : [],
  });
}
