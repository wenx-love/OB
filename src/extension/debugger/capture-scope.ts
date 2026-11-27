/**
 * 任务 A：一次自动捕获只针对用户选中的那一份脚本。
 *
 * 面板在「开始捕获」时把所选脚本的运行时身份（scriptId）、URL 与源码指纹发给后台。
 * 后台初次布点与「新脚本执行前」的插桩布点共用本模块的判定：
 *   - URL 不同：直接跳过，不取源码、不做静态分析（尽早跳过昂贵工作）；
 *   - URL 相同但源码长度/指纹不同：跳过（同 URL 不同源码）；
 *   - 当前文档内已绑定目标：其他同源码副本一律不是目标；
 *   - 刷新/导航后：新文档里第一份同 URL 同源码的脚本重新绑定；
 *     同一新文档再出现一份同源码副本，则无法唯一辨认：状态改为 ambiguous，
 *     撤销临时绑定的断点、待处理观测与捕获记录，并停止追加布点；
 *   - 每次 await（读源码、布点应答）回来都核对文档代次：期间刷新过，迟到的结果不绑定、不布点，已布的撤销。
 *
 * 未携带 scope 的 capture-start（既有的显式多目标调用方）保持原语义，不经过本模块过滤。
 */
import type { CaptureTarget } from './capture-engine.js';

/** 面板随 capture-start 发出的捕获目标 */
export interface CaptureScope {
  /** 面板生成的本次捕获请求编号，用于关联面板、后台与验收脚本 */
  requestId: string;
  /** 开始时当前文档内的运行时脚本身份 */
  scriptId: string;
  scriptUrl: string;
  sourceLength: number;
  /** sourceFingerprint() 的结果 */
  sourceHash: string;
}

export type ScopeStatus =
  /** 已绑定到当前文档内唯一的运行时脚本 */
  | 'bound'
  /** 页面刷新/导航后旧 scriptId 失效，等待新文档中唯一的同源码脚本 */
  | 'awaiting-rebind'
  /** 新文档中出现多份同 URL 同源码的脚本，无法唯一辨认 */
  | 'ambiguous';

export type SkipReason =
  | 'url-mismatch'
  | 'source-mismatch'
  | 'duplicate-copy'
  | 'already-bound'
  | 'ambiguous'
  /** 判定跨越了页面刷新/导航：结果属于旧文档 */
  | 'stale-document';

export interface ScopeState {
  scope: CaptureScope;
  status: ScopeStatus;
  /** 当前绑定的 scriptId；awaiting-rebind / ambiguous 时为 null */
  boundScriptId: string | null;
  /** 最后一次有效绑定；停止或歧义后用于回显，不代表仍在捕获 */
  lastBoundScriptId: string | null;
  /** 文档代次：每次页面重置 +1，旧代次的证据不可再归属 */
  epoch: number;
  /** 跳过的非目标脚本数（按原因） */
  skipped: Record<SkipReason, number>;
  /** 因歧义或迟到而撤销了断点与证据的 scriptId：不得进入预检和应用 */
  revokedScriptIds: string[];
}

/** 插桩暂停时的判定结果 */
export type ScopeDecision =
  | { kind: 'arm'; rebind: boolean }
  | { kind: 'skip'; reason: SkipReason; detail: string; revoke?: string[] };

/**
 * 源码指纹：两个独立的 32 位哈希（FNV-1a 与 djb2 变体）拼接，加上长度一起比较。
 * 只用于区分「同 URL 不同源码」，不是安全用途；同步计算，Service Worker 与面板都能用。
 */
export function sourceFingerprint(source: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 = (Math.imul(h2, 33) + c) | 0;
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function makeScope(requestId: string, scriptId: string, scriptUrl: string, source: string): CaptureScope {
  return { requestId, scriptId, scriptUrl, sourceLength: source.length, sourceHash: sourceFingerprint(source) };
}

export function sourceMatchesScope(scope: CaptureScope, source: string): boolean {
  return source.length === scope.sourceLength && sourceFingerprint(source) === scope.sourceHash;
}

export function createScopeState(scope: CaptureScope): ScopeState {
  return {
    scope,
    status: 'bound',
    boundScriptId: scope.scriptId,
    lastBoundScriptId: scope.scriptId,
    epoch: 0,
    skipped: { 'url-mismatch': 0, 'source-mismatch': 0, 'duplicate-copy': 0, 'already-bound': 0, ambiguous: 0, 'stale-document': 0 },
    revokedScriptIds: [],
  };
}

/** 只保留属于目标脚本的初始布点目标 */
export function filterTargetsToScope(targets: CaptureTarget[], scope: CaptureScope): { kept: CaptureTarget[]; dropped: CaptureTarget[] } {
  const kept: CaptureTarget[] = [];
  const dropped: CaptureTarget[] = [];
  for (const t of targets) (t.scriptId === scope.scriptId && t.scriptUrl === scope.scriptUrl ? kept : dropped).push(t);
  return { kept, dropped };
}

/** 页面刷新/导航：旧 scriptId 与旧位置证据全部失效；新文档重新开始判定（歧义状态也随旧文档结束） */
export function onScopePageReset(state: ScopeState): void {
  state.status = 'awaiting-rebind';
  state.boundScriptId = null;
  state.epoch++;
}

/**
 * 第一步（不取源码）：仅凭 scriptId 与 URL 能否直接跳过。返回 null 表示需要源码再判定。
 */
export function precheckInstrumentation(state: ScopeState, scriptId: string, url: string): ScopeDecision | null {
  if (state.status === 'ambiguous') return skip(state, 'ambiguous', '目标脚本在当前文档中无法唯一辨认，已停止追加布点');
  if (scriptId === state.boundScriptId) return skip(state, 'already-bound', `脚本 ${scriptId} 已是本次目标`);
  if (url !== state.scope.scriptUrl) return skip(state, 'url-mismatch', `脚本 ${scriptId} 不是本次目标（URL 不同）`);
  return null;
}

/** 第二步：URL 相同，用源码判定是否为目标，并在需要时重新绑定 */
export function decideWithSource(state: ScopeState, scriptId: string, source: string): ScopeDecision {
  if (!sourceMatchesScope(state.scope, source)) {
    return skip(state, 'source-mismatch', `脚本 ${scriptId} 与目标同 URL 但源码不同，不是本次目标`);
  }
  if (state.status === 'awaiting-rebind') {
    state.status = 'bound';
    state.boundScriptId = scriptId;
    state.lastBoundScriptId = scriptId;
    return { kind: 'arm', rebind: true };
  }
  // 已绑定：同一文档里又出现一份同源码副本
  if (state.epoch === 0) {
    // 开始捕获时用户选的是确定的 scriptId，其他副本不是目标
    return skip(state, 'duplicate-copy', `脚本 ${scriptId} 是目标的同源码副本，不属于本次目标 ${state.boundScriptId}`);
  }
  // 刷新后重新绑定的文档里出现第二份：先绑定的那份无法确认就是用户要的，临时绑定连同它的证据一起撤销
  const prev = state.boundScriptId as string;
  state.status = 'ambiguous';
  state.boundScriptId = null;
  markRevoked(state, prev);
  markRevoked(state, scriptId);
  const d = skip(state, 'ambiguous', `新文档中出现多份同 URL 同源码的脚本（${prev}、${scriptId}），无法唯一辨认：已撤销 ${prev} 的断点与证据，停止追加布点`);
  return { ...d, revoke: [prev] } as ScopeDecision;
}

function markRevoked(state: ScopeState, scriptId: string): void {
  if (!state.revokedScriptIds.includes(scriptId)) state.revokedScriptIds.push(scriptId);
}

function skip(state: ScopeState, reason: SkipReason, detail: string): ScopeDecision {
  state.skipped[reason]++;
  return { kind: 'skip', reason, detail };
}

/** 面板与验收脚本可见的摘要 */
export interface ScopeSummary {
  requestId: string;
  scriptId: string | null;
  lastBoundScriptId: string | null;
  originalScriptId: string;
  scriptUrl: string;
  sourceHash: string;
  sourceLength: number;
  status: ScopeStatus;
  epoch: number;
  skipped: Record<SkipReason, number>;
  revokedScriptIds: string[];
}

export function summarizeScope(state: ScopeState): ScopeSummary {
  return {
    requestId: state.scope.requestId,
    scriptId: state.boundScriptId,
    lastBoundScriptId: state.lastBoundScriptId,
    originalScriptId: state.scope.scriptId,
    scriptUrl: state.scope.scriptUrl,
    sourceHash: state.scope.sourceHash,
    sourceLength: state.scope.sourceLength,
    status: state.status,
    epoch: state.epoch,
    skipped: { ...state.skipped },
    revokedScriptIds: [...state.revokedScriptIds],
  };
}

// ── 插桩暂停的完整处理（从 background 抽出，便于用桩依赖测试）──

export interface InstrumentationDeps {
  getUrl(scriptId: string): string;
  getSource(scriptId: string): Promise<string>;
  /** 返回该脚本应布点的目标（静态分析 + 置信度筛选）；分析失败时抛错 */
  buildTargets(scriptId: string, url: string, source: string): CaptureTarget[];
  arm(targets: CaptureTarget[]): Promise<{ set: number; skipped: unknown[]; errors: string[] }>;
  /**
   * 撤销一份脚本的断点、待处理观测与捕获记录（CaptureEngine.revokeScript）。
   * 限定目标时必须提供：歧义与迟到结果都靠它让临时证据退出预检和应用。
   */
  disarm(scriptId: string): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

export type InstrumentationOutcome =
  | {
      kind: 'skipped';
      reason: SkipReason | 'no-source' | 'no-candidates' | 'analysis-failed';
      detail: string;
      sourceFetched: boolean;
      analyzed: boolean;
      /** 本次撤销了证据的 scriptId */
      revoked?: string[];
    }
  | { kind: 'armed'; set: number; targets: number; rebind: boolean };

/**
 * state 为 null：未限定目标的旧语义（所有新脚本都分析并布点）。
 * state 非 null：非目标在取源码之前（URL 不同）或分析之前（源码不同）就跳过；
 * 读源码与布点应答之后都核对文档代次，跨越刷新的结果作废。
 */
export async function handleInstrumentation(
  state: ScopeState | null,
  scriptId: string,
  deps: InstrumentationDeps,
): Promise<InstrumentationOutcome> {
  // 类型上 disarm 必填；旧调用方运行时漏传时不抛错（不能打断插桩恢复），但明确报错：此时歧义证据无法撤销
  const disarm = (id: string) => {
    if (typeof deps.disarm === 'function') deps.disarm(id);
    else deps.log('error', `插桩：调用方未提供 disarm，无法撤销脚本 ${id} 的断点与证据`);
  };
  const url = deps.getUrl(scriptId);
  // 本次判定所属的文档代次：之后每个 await 回来都要核对，期间刷新过就作废
  const epoch = state?.epoch;
  const stale = () => state !== null && state.epoch !== epoch;
  const staleOutcome = (analyzed: boolean, revoked?: string[]): InstrumentationOutcome => {
    state!.skipped['stale-document']++;
    const detail = `插桩：脚本 ${scriptId} 的判定跨越了页面刷新/导航，属于旧文档，结果已作废${revoked?.length ? '，已撤销其断点' : ''}`;
    deps.log('info', detail);
    return { kind: 'skipped', reason: 'stale-document', detail, sourceFetched: true, analyzed, revoked };
  };

  if (state) {
    const pre = precheckInstrumentation(state, scriptId, url);
    if (pre && pre.kind === 'skip') return { kind: 'skipped', reason: pre.reason, detail: pre.detail, sourceFetched: false, analyzed: false };
  }
  const source = await deps.getSource(scriptId);
  if (stale()) return staleOutcome(false);
  if (!source) {
    deps.log('warn', `插桩：脚本 ${scriptId} 源码为空，已跳过`);
    return { kind: 'skipped', reason: 'no-source', detail: '源码为空', sourceFetched: true, analyzed: false };
  }

  let rebind = false;
  if (state) {
    // 读源码期间同一文档的另一次判定可能已改变状态（绑定或歧义）：不取源码的判定再走一遍
    const pre = precheckInstrumentation(state, scriptId, url);
    if (pre && pre.kind === 'skip') return { kind: 'skipped', reason: pre.reason, detail: pre.detail, sourceFetched: true, analyzed: false };
    const d = decideWithSource(state, scriptId, source);
    if (d.kind === 'skip') {
      for (const id of d.revoke ?? []) disarm(id);
      if (d.reason === 'ambiguous') deps.log('warn', d.detail);
      return { kind: 'skipped', reason: d.reason, detail: d.detail, sourceFetched: true, analyzed: false, revoked: d.revoke };
    }
    rebind = d.rebind;
    if (rebind) deps.log('info', `插桩：新文档中的脚本 ${scriptId} 与目标源码一致，已重新绑定（请求 ${state.scope.requestId}）`);
  }

  let targets: CaptureTarget[];
  try {
    targets = deps.buildTargets(scriptId, url, source);
  } catch (e: any) {
    const detail = `插桩：脚本 ${scriptId} 分析失败：${e?.message ?? e}`;
    deps.log('error', detail);
    return { kind: 'skipped', reason: 'analysis-failed', detail, sourceFetched: true, analyzed: true };
  }
  if (targets.length === 0) {
    if (state) deps.log('warn', `插桩：目标脚本 ${scriptId} 没有达到门槛的候选解码函数`);
    return { kind: 'skipped', reason: 'no-candidates', detail: '没有候选', sourceFetched: true, analyzed: true };
  }

  const r = await deps.arm(targets);
  // 布点应答期间刷新，或期间变成了歧义：刚布下的断点不属于有效目标，撤销
  if (state && (stale() || state.boundScriptId !== scriptId)) {
    disarm(scriptId);
    markRevoked(state, scriptId);
    if (stale()) return staleOutcome(true, [scriptId]);
    return { kind: 'skipped', reason: 'ambiguous', detail: `脚本 ${scriptId} 布点期间目标变为无法唯一辨认，已撤销`, sourceFetched: true, analyzed: true, revoked: [scriptId] };
  }
  deps.log('info', `插桩：脚本 ${scriptId} 执行前布置了 ${r.set} 个断点（${targets.length} 个候选，${r.skipped.length} 个跳过，${r.errors.length} 个错误）`);
  return { kind: 'armed', set: r.set, targets: targets.length, rebind };
}
