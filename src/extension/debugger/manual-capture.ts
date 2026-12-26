/**
 * 手动断点捕获器
 *
 * 用户在 Sources 面板手动设置断点并触发暂停后，被动读取当前暂停上下文：
 * 调用栈（callFrames）、指定帧的 Local / Closure 作用域，以及在指定帧中求值表达式。
 *
 * 设计原则：
 * 1. 不自动设置任何断点
 * 2. 不自动 resume / step 用户的调试会话
 * 3. 只读取当前暂停状态；求值只通过 Debugger.evaluateOnCallFrame 在用户暂停的帧里进行，不重新执行目标代码
 * 4. 执行恢复或页面重置后立即丢弃保存的调用栈，绝不使用失效的 callFrameId
 */

import type { CaptureTransport } from './capture-types.js';
import type { RuntimeValue } from './capture-types.js';
import { FN_SOURCE_MAX } from './capture-types.js';

const NOT_PAUSED = '当前没有处于暂停状态的调用栈（未收到用户断点暂停，或执行已恢复）';
/** 请求指明的暂停已经结束（继续执行了，或已经停在下一处断点）：按帧序号会取到另一次暂停的帧，所以拒绝 */
const STALE_PAUSE = '请求针对的那次暂停已经结束（执行已恢复或停在了下一处断点），没有在新的暂停里求值';
/** 读取进行中暂停发生了变化：结果可能来自另一次暂停，作废 */
const PAUSE_CHANGED = '读取期间暂停发生了变化（执行已恢复或停在了下一处断点），结果作废';
const MAX_SCOPE_VARIABLES = 1000;
/** Phase 5：一次读作用域最多展开的对象变量个数、每个对象最多取的字段数 */
const MAX_EXPANDED_OBJECTS = 40;
const MAX_OBJECT_FIELDS = 60;
/** 从缓存里最多读这么多条字符串值 */
const MAX_CACHE_ENTRIES = 20000;
/** 悬停显示完整对象的上限：展开层数、总字数、读取的对象个数、单个对象或数组的项数（超出就用 V8 的预览） */
const FULL_DEPTH = 6;
const FULL_MAX_CHARS = 300_000;
const FULL_MAX_OBJECTS = 400;
const FULL_MAX_ITEMS = 5000;

export interface ManualCaptureRecord {
  /** 捕获时间戳 */
  timestamp: number;
  /** 脚本 ID */
  scriptId: string;
  /** 脚本 URL（Chrome 的 callFrame.url 可能为空，此时由 scriptId 反查） */
  scriptUrl: string;
  /** 暂停位置 */
  location: {
    lineNumber: number;
    columnNumber: number;
  };
  /** 调用栈顶部的函数名 */
  functionName: string;
  /** 在当前 frame 中求值的表达式 */
  expression: string;
  /** 求值结果 */
  result?: RuntimeValue;
  /** 求值失败原因 */
  error?: string;
  /** 调用栈深度 */
  stackDepth: number;
  /** 局部变量快照（可选） */
  localVariables?: Record<string, RuntimeValue>;
}

export interface ManualCaptureOptions {
  /** 是否启用 */
  enabled: boolean;
  /** 是否自动分析当前位置附近的 OB 调用 */
  autoDetectCalls: boolean;
  /** 是否捕获局部变量 */
  captureLocals: boolean;
}

export interface ManualFrameInfo {
  index: number;
  /** 这一帧所属的暂停编号：求值、读缓存时带上它，后台只在同一次暂停里执行 */
  pauseId: number;
  callFrameId: string;
  functionName: string;
  scriptId: string;
  scriptUrl: string;
  location: { lineNumber: number; columnNumber: number };
  scopeTypes: string[];
}

export interface ManualScopeInfo {
  type: string;
  name?: string;
  variables: Record<string, RuntimeValue>;
  /** Phase 5：对象变量自己的字段（只读取，不调用 getter；字符串、数字、布尔转成文本） */
  objectFields?: Record<string, Record<string, string>>;
  /** objectFields 里数字、布尔字段原来的类型（没标的是字符串） */
  objectFieldKinds?: Record<string, Record<string, 'number' | 'boolean'>>;
  truncated?: boolean;
  skipped?: string;
}

/** M 行：从暂停帧里某个函数的闭包读取私有缓存的结果（只读，不执行页面代码） */
export interface ClosureCacheResult {
  success: boolean;
  error?: string;
  /** 闭包里键规则用到的数组元素（recipe.e 为 array 时） */
  element?: RuntimeValue;
  /** 缓存对象自有的字符串值属性：键 -> 值 */
  entries?: Record<string, string>;
  /** 找到缓存变量的那个闭包的描述（例如 "Closure (_0x374d)"） */
  scope?: string;
  truncated?: boolean;
  /** 请求针对的暂停已结束，或读取期间暂停变了：结果不可用 */
  stalePause?: boolean;
}

/** closureEval 要找的函数：源码文字与它在脚本里的范围（CDP 的行列，内联脚本相对整个文档） */
export interface ClosureTarget {
  key: string;
  /** 函数的源码文字（与 Function.prototype.toString 的结果相同） */
  source: string;
  /** 函数对象的 length：第一个带默认值的参数、剩余参数之前有几个参数 */
  arity: number;
  /** 函数对象的 name 可能是什么（声明的名字、变量名、属性名；匿名的是空字符串） */
  names: string[];
  /** 按名字没找到时，再只按参数个数筛一遍（慢，只给最像的目标用） */
  deep?: boolean;
  scriptId: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}
export interface ClosureEvalRequest {
  id: string;
  /** 在哪个目标函数的闭包里求值 */
  target: string;
  /** 页面里没有这个目标函数、或它的闭包里没有 names 里的名字时，依次换这些目标（包着它的外层函数：看得到同一批闭包变量） */
  fallback?: string[];
  /** 表达式；可以用 __f（目标函数）和 __v（value） */
  expression: string;
  /** 表达式用到的闭包变量；有一个在闭包里没有就不求值 */
  names: string[];
  value?: unknown;
  /** function：结果是函数，要它的定义位置和源码（不按值返回） */
  want?: 'value' | 'function';
}
export interface ClosureEvalResult {
  success: boolean;
  error?: string;
  /** 每个目标：页面里有几个这样的函数对象（0 = 还没创建，或源码对不上）；第一个的闭包变量 */
  targets: Record<string, { found: number; vars: { name: string; type: string; preview?: string }[] }>;
  /** 各步用了多少毫秒：列出页面里的函数（reused：用的是刚列过的）、按源码找、读位置和闭包、求值；fns 是页面里函数的个数，compared 是取了源码文字来比的个数 */
  timing?: { query: number; filter: number; read: number; evals: number; fns: number; compared: number; reused: boolean };
  results: {
    id: string;
    ok: boolean;
    value?: unknown;
    type?: string;
    /** not-found：页面里没有这个函数；unbound：names 里有闭包里没有的名字；其余是页面抛出的错误 */
    error?: string;
    unbound?: string[];
    /** V8 的只读检查拒绝了 */
    sideEffect?: boolean;
    functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean };
    functionSource?: string;
  }[];
}

/**
 * 在页面里只读执行（this 是 queryObjects 给的全部函数）：挑出「参数个数 + 名字」对得上的（any 为真的那几个参数个数不管名字；
 * all 为真时全都要，连 length、name 也不读），每 4000 个放一块；最后一项是页面里函数的总数。
 * 循环里不调用任何函数、也不取源码文字（2026-12-05 实测，qcc，7.5 万个函数）：只读检查下每调用一次内置函数要几十微秒——
 * 每个函数调一次 indexOf 2.8 秒，查表 15 毫秒；页面还可能换过 Function.prototype.toString（换过的过不了只读检查，整次都被拒绝）。
 * 源码文字由调试协议给：函数对象的 description 是 V8 自己取的，页面改不了
 */
/** CDP 返回的值 → callFunctionOn 的实参 */
function remoteArg(o: any): any {
  return o.objectId ? { objectId: o.objectId } : o.unserializableValue ? { unserializableValue: o.unserializableValue } : o.type === 'undefined' ? {} : { value: o.value };
}
const CLOSURE_PICK_FN = `function(arities, names, any, all){
  var out = [], byName = [], byArity = [], i, f, n, nm, m, c, total = this.length;
  for (i = 0; i < arities.length; i++) {
    if (any[i]) { byArity[arities[i]] = true; continue; }
    m = byName[arities[i]];
    if (m === undefined) m = byName[arities[i]] = { __proto__: null };
    m[names[i]] = true;
  }
  for (i = 0; i < total; i++) {
    f = this[i];
    // 2026-12-06：读 length、name 时抛错的（页面用 Proxy 包过的函数，get 里会抛错）跳过这一个，不让整次查找失败
    if (!all) {
      try {
        n = f.length;
        if (typeof n !== 'number') continue;
        if (byArity[n] !== true) {
          m = byName[n];
          if (m === undefined) continue;
          nm = f.name;
          if (typeof nm !== 'string' || m[nm] !== true) continue;
        }
      } catch (e) { continue; }
    }
    if (c === undefined || c.length >= 4000) { c = []; out[out.length] = c; }
    c[c.length] = f;
  }
  out[out.length] = total;
  return out;
}`;
/** 列出的全部函数留几毫秒：同一个执行上下文接着再要的直接用（列一次要遍历整个堆，大页面上 0.5～1 秒，这段时间页面不动） */
const FN_LIST_KEEP_MS = 3000;

export interface ManualFramesResult {
  success: boolean;
  frames?: ManualFrameInfo[];
  /** 这次暂停的编号（与每一帧的 pauseId 相同） */
  pauseId?: number;
  error?: string;
}

export interface ManualScopesResult {
  success: boolean;
  frameIndex?: number;
  functionName?: string;
  scopes?: ManualScopeInfo[];
  error?: string;
}

/**
 * 手动断点捕获器
 *
 * 不同于 CaptureEngine 的自动断点机制，这个类不设置任何断点，
 * 只在用户手动触发断点时被动响应，读取当前暂停状态，不干扰用户的调试流程。
 */
export class ManualCapture {
  private records: ManualCaptureRecord[] = [];
  private options: ManualCaptureOptions;
  /** 当前暂停的完整 callFrames；恢复执行或页面重置后为 null */
  private pausedFrames: any[] | null = null;
  /**
   * 暂停编号：每次暂停、恢复、重置都加 1。帧序号只在一次暂停之内有意义，
   * 用户连续按继续停到下一处断点时，同一个序号会指向另一次暂停的帧，所以求值和读缓存都核对这个编号。
   */
  private pauseSeq = 0;
  /** 这一次暂停里读到的变量对象（objectId → RemoteObject，带 V8 的预览）；暂停变了就清空 */
  private remoteById = new Map<string, any>();

  constructor(
    private send: CaptureTransport,
    options: Partial<ManualCaptureOptions> = {},
    private resolveScriptUrl: (scriptId: string) => string = () => '',
  ) {
    this.options = {
      enabled: true,
      autoDetectCalls: true,
      captureLocals: false,
      ...options,
    };
  }

  isEnabled(): boolean {
    return this.options.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.options.enabled = enabled;
  }

  getOptions(): ManualCaptureOptions {
    return { ...this.options };
  }

  setOptions(options: Partial<ManualCaptureOptions>): void {
    this.options = { ...this.options, ...options };
  }

  getRecords(): ManualCaptureRecord[] {
    return [...this.records];
  }

  clear(): void {
    this.records = [];
  }

  /** 当前是否持有一个有效的暂停调用栈 */
  isPaused(): boolean {
    return this.pausedFrames !== null;
  }

  /** Debugger.resumed：保存的调用栈失效 */
  onResumed(): void {
    this.pausedFrames = null;
    this.pauseSeq++;
    this.remoteById.clear();
  }

  /** 页面刷新 / 调试器断开：保存的调用栈失效 */
  onReset(): void {
    this.pausedFrames = null;
    this.pauseSeq++;
    this.remoteById.clear();
  }

  /**
   * 处理用户手动断点触发的暂停事件（不会 resume，不会 step）
   *
   * @param params Debugger.paused 事件参数
   */
  async onManualPause(params: any): Promise<{ handled: boolean; record?: ManualCaptureRecord }> {
    if (!this.options.enabled) {
      return { handled: false };
    }

    const callFrames = params.callFrames || [];
    this.pauseSeq++;
    this.remoteById.clear();
    if (callFrames.length === 0) {
      this.pausedFrames = null;
      return { handled: false };
    }

    // 保存完整调用栈，供 getFrames / getScopes / evaluateOnFrame 使用（恢复执行时清空）
    this.pausedFrames = callFrames;

    const topFrame = callFrames[0];
    const location = topFrame.location;
    const functionName = topFrame.functionName || '(anonymous)';
    const scriptId = location?.scriptId || '';
    const scriptUrl = this.urlOf(scriptId, topFrame.url);

    // 基础记录（先创建，即使后续读取失败也要保留）
    const record: ManualCaptureRecord = {
      timestamp: Date.now(),
      scriptId,
      scriptUrl,
      location: {
        lineNumber: location?.lineNumber ?? 0,
        columnNumber: location?.columnNumber ?? 0,
      },
      functionName,
      expression: '',
      stackDepth: callFrames.length,
    };

    // 可选：捕获局部变量
    if (this.options.captureLocals) {
      try {
        record.localVariables = await this.readLocals(topFrame);
      } catch (e: any) {
        // 忽略失败，不影响主流程
      }
    }

    // 可选：自动检测 OB 调用并求值
    if (this.options.autoDetectCalls) {
      // TODO: 实现简单的表达式检测逻辑（目前不实现，等后续需求明确）
    }

    this.records.push(record);

    return { handled: true, record };
  }

  /** 当前暂停的调用栈（按 frameIndex 编号，0 = 栈顶） */
  getFrames(): ManualFramesResult {
    if (!this.pausedFrames) return { success: false, error: NOT_PAUSED };
    return {
      success: true,
      pauseId: this.pauseSeq,
      frames: this.pausedFrames.map((cf, index) => this.frameInfo(cf, index)),
    };
  }

  /** 读取指定帧的作用域链（Local / Closure / Block 等逐层展开，global 不展开） */
  async getScopes(frameIndex: number, pauseId?: number, expandObjects = false): Promise<ManualScopesResult> {
    // Phase 5：带 pauseId 时只在那一次暂停里读；读取期间暂停变了，结果作废（变量值要对到这次暂停的位置上）
    const seq = this.pauseSeq;
    if (pauseId !== undefined && pauseId !== null && pauseId !== seq) return { success: false, error: STALE_PAUSE };
    const out = await this.getScopesNow(frameIndex, expandObjects);
    if (pauseId !== undefined && pauseId !== null && this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED };
    return out;
  }

  private async getScopesNow(frameIndex: number, expandObjects = false): Promise<ManualScopesResult> {
    const p = this.pick(frameIndex);
    if (!p.frame) return { success: false, error: p.error };
    const frame = p.frame;
    const scopes: ManualScopeInfo[] = [];
    for (const s of frame.scopeChain ?? []) {
      const info: ManualScopeInfo = { type: s.type, variables: {} };
      if (s.name) info.name = s.name;
      if (s.type === 'global') {
        info.skipped = 'global 作用域不展开';
      } else if (s.object && s.object.objectId) {
        try {
          const r = await this.readObject(s.object.objectId, expandObjects);
          info.variables = r.variables;
          if (r.objectFields) info.objectFields = r.objectFields;
          if (r.objectFieldKinds) info.objectFieldKinds = r.objectFieldKinds;
          if (r.truncated) info.truncated = true;
        } catch (e: any) {
          info.skipped = '读取失败: ' + (e && e.message ? e.message : String(e));
        }
      }
      scopes.push(info);
    }
    return { success: true, frameIndex, functionName: frame.functionName || '(anonymous)', scopes };
  }

  /**
   * 在指定帧中求值表达式。
   * frameIndex 优先（按当前暂停调用栈解析出 callFrameId）；只给 callFrameId 时直接使用。
   * 同时给出且互相矛盾时拒绝。给了 pauseId 时只在那一次暂停里求值；求值期间暂停变了，结果作废。
   */
  async evaluateOnFrame(
    target: { callFrameId?: string; frameIndex?: number; pauseId?: number },
    expression: string,
    opts: { full?: boolean } = {},
  ): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; stalePause?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    if (typeof expression !== 'string' || expression.trim() === '') {
      return { success: false, error: '表达式不能为空' };
    }
    const seq = this.pauseSeq;
    if (target.pauseId !== undefined && target.pauseId !== null && target.pauseId !== seq) {
      return { success: false, error: STALE_PAUSE, stalePause: true };
    }
    let callFrameId = target.callFrameId;
    if (target.frameIndex !== undefined && target.frameIndex !== null) {
      const p = this.pick(target.frameIndex);
      if (!p.frame) return { success: false, error: p.error };
      if (callFrameId && callFrameId !== p.frame.callFrameId) {
        return { success: false, error: 'callFrameId 与 frameIndex 指向的帧不一致' };
      }
      callFrameId = p.frame.callFrameId;
    }
    if (!callFrameId) {
      return { success: false, error: '必须提供 callFrameId 或 frameIndex' };
    }
    const out = await this.evaluateOnCallFrame(callFrameId, expression, opts);
    if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
    return out;
  }

  /** 这次暂停的第 frameIndex 帧；alive：还停在这一次上 */
  frameAt(frameIndex: number, pauseId: number): { callFrameId: string; alive(): boolean } | { error: string } {
    if (pauseId !== this.pauseSeq) return { error: STALE_PAUSE };
    const p = this.pick(frameIndex);
    return p.frame ? { callFrameId: p.frame.callFrameId, alive: () => this.pauseSeq === pauseId } : { error: p.error ?? NOT_PAUSED };
  }

  /**
   * 在指定 callFrameId 中求值表达式（不 resume，不 step）
   */
  async evaluateOnCallFrame(
    callFrameId: string,
    expression: string,
    opts: { full?: boolean } = {},
  ): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    try {
      // throwOnSideEffect 固定为 true，没有任何降级为 false 的路径：V8 拒绝就是拒绝，调用方把它当作无法安全求值（insufficient），不得绕过
      const res = await this.send('Debugger.evaluateOnCallFrame', {
        callFrameId,
        expression,
        silent: true,
        throwOnSideEffect: true,
        generatePreview: true,
      });
      return await this.evalResult(res, opts);
    } catch (e: any) {
      return {
        success: false,
        error: e && e.message ? e.message : String(e),
      };
    }
  }

  /**
   * 2026-12-02 不下断点也能解码（解码函数和字符串数组声明在脚本顶层时）：在脚本所在的执行上下文里求值，不需要暂停。
   * 与帧里求值一样 throwOnSideEffect 固定为 true（V8 同时不会停在断点上），结果处理相同；用完释放这次求值留下的对象句柄
   */
  async evaluateGlobal(
    contextId: number,
    expression: string,
    opts: { full?: boolean } = {},
  ): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    if (typeof expression !== 'string' || expression.trim() === '') return { success: false, error: '表达式不能为空' };
    if (typeof contextId !== 'number') return { success: false, error: '没有执行上下文' };
    const objectGroup = 'ob-recover-global';
    try {
      const res = await this.send('Runtime.evaluate', {
        expression,
        contextId,
        objectGroup,
        silent: true,
        throwOnSideEffect: true,
        generatePreview: true,
      });
      return await this.evalResult(res, opts);
    } catch (e: any) {
      return { success: false, error: e && e.message ? e.message : String(e) };
    } finally {
      try { await this.send('Runtime.releaseObjectGroup', { objectGroup }); } catch { /* 上下文已没了 */ }
    }
  }

  /**
   * 2026-12-05 用户（swguancha 的返回内容）：解密函数是 webpack 模块里的局部函数，没有暂停时「从函数外面取不到它」。
   *
   * 不靠名字，按定义的位置找到页面里活着的函数对象，在它的闭包里只读求值：
   *   1. Runtime.queryObjects 列出这个执行上下文里所有的函数（原型链上有 Function.prototype 的对象；V8 遍历堆，不执行页面代码）；
   *   2. 在页面里只读地按源码文字筛（Function.prototype.toString 是内置函数；页面把它换成有副作用的版本时 V8 拒绝，这里就说找不到）；
   *   3. 筛出来的再看内部属性 [[FunctionLocation]]：必须落在目标函数的范围里（Runtime.getProperties 只读，页面改不了它）；
   *   4. 函数的 [[Scopes]] 里是它闭包里的变量（只读地读出来）。表达式包成一个函数，用到的闭包变量按名字作参数传进去，
   *      Runtime.callFunctionOn 执行，throwOnSideEffect 固定为 true。
   * 表达式里可以用 __f（目标函数自己）和 __v（面板给的值，例如密文）。names 里的名字在闭包里没有时不求值（否则会读到同名的全局，读错）
   */
  async closureEval(contextId: number, targets: ClosureTarget[], evals: ClosureEvalRequest[]): Promise<ClosureEvalResult> {
    const out: ClosureEvalResult = { success: true, targets: {}, results: [] };
    if (typeof contextId !== 'number') return { ...out, success: false, error: '没有执行上下文' };
    const objectGroup = 'ob-recover-closure';
    const timing = { query: 0, filter: 0, read: 0, evals: 0, fns: 0, compared: 0, reused: false };
    out.timing = timing;
    let mark = Date.now();
    const lap = (k: 'query' | 'filter' | 'read' | 'evals'): void => { const now = Date.now(); timing[k] += now - mark; mark = now; };
    try {
      const got = await this.liveClosures(contextId, targets, objectGroup, timing, lap, out.targets, false);
      if ('error' in got) return { ...out, success: false, error: got.error };
      const live = got.live;
      for (const e of evals) {
        const cands = [e.target, ...(e.fallback ?? [])].map((k) => live.get(k)).filter((x): x is { fnId: string; vars: Map<string, any> } => !!x);
        if (!cands.length) { out.results.push({ id: e.id, ok: false, error: 'not-found' }); continue; }
        const t = cands.find((c) => e.names.every((n) => c.vars.has(n))) ?? cands[0];
        const missing = e.names.filter((n) => !t.vars.has(n));
        if (missing.length) { out.results.push({ id: e.id, ok: false, error: 'unbound', unbound: missing }); continue; }
        const names = e.names.filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== '__f' && n !== '__v');
        const decl = 'function(' + [...names, '__f', '__v'].join(',') + '){ return (' + e.expression + '\n); }';
        const wantFn = e.want === 'function';
        let r: any;
        try {
          r = await this.send('Runtime.callFunctionOn', {
            objectId: t.fnId, functionDeclaration: decl, arguments: [...names.map((n) => remoteArg(t.vars.get(n))), { objectId: t.fnId }, e.value === undefined ? {} : { value: e.value }],
            returnByValue: !wantFn, objectGroup, silent: true, throwOnSideEffect: true,
          });
        } catch (err: any) {
          out.results.push({ id: e.id, ok: false, error: String(err?.message ?? err).slice(0, 200) });
          continue;
        }
        if (r.exceptionDetails) {
          const d = String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluation threw');
          out.results.push({ id: e.id, ok: false, error: d.split('\n')[0].slice(0, 200), ...(d.includes('Possible side-effect in debug-evaluate') ? { sideEffect: true } : {}) });
          continue;
        }
        if (wantFn) {
          if (r.result?.type !== 'function' || !r.result.objectId) { out.results.push({ id: e.id, ok: false, error: 'not-a-function' }); continue; }
          let loc: Awaited<ReturnType<ManualCapture['functionLocationOf']>> = null;
          try { loc = await this.functionLocationOf(r.result.objectId, 0); } catch { /* 原生函数没有位置 */ }
          out.results.push({ id: e.id, ok: true, functionSource: String(r.result.description ?? '').slice(0, FN_SOURCE_MAX), ...(loc ? { functionLocation: loc } : {}) });
          continue;
        }
        out.results.push({ id: e.id, ok: true, value: r.result?.type === 'undefined' ? undefined : r.result?.value, type: String(r.result?.subtype ?? r.result?.type ?? '') });
      }
      lap('evals');
      return out;
    } catch (e: any) {
      return { ...out, success: false, error: e && e.message ? String(e.message).slice(0, 200) : String(e) };
    } finally {
      try { await this.send('Runtime.releaseObjectGroup', { objectGroup }); } catch { /* 上下文已没了 */ }
    }
  }

  /**
   * 按源码文字与定义位置找到页面里活着的这些函数，读出它们闭包里的变量（全局的不读）。函数对象放在 objectGroup 里，调用方用完放掉。
   * moduleOnly（2026-12-06 jianyu360）：只要最外层作用域就是模块作用域的函数，只读模块作用域里的名字（别的作用域里同名的变量不会混进来）
   */
  private async liveClosures(contextId: number, targets: ClosureTarget[], objectGroup: string, timing: NonNullable<ClosureEvalResult['timing']>, lap: (k: 'query' | 'filter' | 'read' | 'evals') => void, infoOut: ClosureEvalResult['targets'], moduleOnly: boolean): Promise<{ live: Map<string, { fnId: string; vars: Map<string, any> }> } | { error: string }> {
    const items = async (objectId: string): Promise<any[]> => {
      const r = await this.send('Runtime.getProperties', { objectId, ownProperties: true });
      return (r.result ?? []).filter((p: any) => /^\d+$/.test(p.name) && p.value).sort((a: any, b: any) => Number(a.name) - Number(b.name)).map((p: any) => p.value);
    };
    // 源码文字 → 哪几个目标；每个目标：源码对得上的函数对象（最多 6 个）
    const bySource = new Map<string, number[]>();
    targets.forEach((t, i) => { const l = bySource.get(t.source); if (l) l.push(i); else bySource.set(t.source, [i]); });
    const found: any[][] = targets.map(() => []);
    /** 挑一遍、把挑出来的逐块取回来比源码文字。refused：只读检查没让过（读 length、name 时执行了页面代码） */
    const pick = async (listId: string, want: number[], any: boolean, all: boolean): Promise<'ok' | 'refused' | string> => {
      const pairs = new Map<string, { arity: number; name: string }>();
      for (const i of want) for (const name of any ? [''] : targets[i].names) pairs.set(targets[i].arity + ':' + name, { arity: targets[i].arity, name });
      const list = [...pairs.values()];
      const r = await this.send('Runtime.callFunctionOn', {
        objectId: listId, functionDeclaration: CLOSURE_PICK_FN, arguments: [{ value: list.map((x) => x.arity) }, { value: list.map((x) => x.name) }, { value: list.map(() => any) }, { value: all }], objectGroup, silent: true, throwOnSideEffect: true,
      });
      if (r.exceptionDetails || !r.result?.objectId) {
        const d = String(r.exceptionDetails?.exception?.description || r.exceptionDetails?.text || '');
        return d.includes('Possible side-effect') ? 'refused' : d.split('\n')[0].slice(0, 160) || '在页面里找函数失败';
      }
      const wanted = new Set(want);
      for (const chunk of await items(r.result.objectId)) {
        if (chunk.type === 'number') { timing.fns = Number(chunk.value) || 0; continue; }
        if (!chunk.objectId || want.every((i) => found[i].length >= 6)) continue;
        for (const fn of await items(chunk.objectId)) {
          if (fn.type !== 'function' || !fn.objectId || typeof fn.description !== 'string') continue;
          timing.compared++;
          for (const i of bySource.get(fn.description) ?? []) if (wanted.has(i) && found[i].length < 6) found[i].push(fn);
        }
      }
      return 'ok';
    };
    const everyone = targets.map((_, i) => i);
    /** 在这份函数清单里找全部目标：先按参数个数和名字，名字推断不出来的（deep）再只按参数个数；被拒绝时全部函数都比 */
    const search = async (listId: string): Promise<string | null> => {
      let state = await pick(listId, everyone, false, false);
      if (state === 'ok') {
        const miss = everyone.filter((i) => targets[i].deep && found[i].length === 0);
        if (miss.length) state = await pick(listId, miss, true, false);
      }
      if (state === 'refused') state = await pick(listId, everyone, false, true);
      return state === 'ok' ? null : state === 'refused' ? 'V8 没让在页面里列出函数' : state;
    };
    let listed = await this.listFunctions(contextId, false);
    if (!listed) return { error: '读不到 Function.prototype' };
    timing.reused = listed.reused;
    lap('query');
    let failed: string | null;
    try { failed = await search(listed.objectId); } catch (e) {
      // 刚列过的那份已经没了（页面跳转、刷新）：重新列一次
      if (!listed.reused) throw e;
      for (const l of found) l.length = 0;
      listed = await this.listFunctions(contextId, true);
      if (!listed) return { error: '读不到 Function.prototype' };
      timing.reused = false;
      lap('query');
      failed = await search(listed.objectId);
    }
    if (failed) return { error: failed };
    lap('filter');
    const live = new Map<string, { fnId: string; vars: Map<string, any> }>();
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const info: ClosureEvalResult['targets'][string] = { found: 0, vars: [] };
      infoOut[t.key] = info;
      for (const fn of found[i]) {
        const props = await this.send('Runtime.getProperties', { objectId: fn.objectId, ownProperties: true });
        const internal: any[] = props.internalProperties ?? [];
        const loc = internal.find((p) => p.name === '[[FunctionLocation]]')?.value?.value;
        if (!loc || loc.scriptId !== t.scriptId) continue;
        const after = loc.lineNumber > t.startLine || (loc.lineNumber === t.startLine && loc.columnNumber >= t.startColumn);
        const before = loc.lineNumber < t.endLine || (loc.lineNumber === t.endLine && loc.columnNumber < t.endColumn);
        if (!after || !before) continue;
        info.found++;
        if (live.has(t.key)) continue;
        const vars = new Map<string, any>();
        const scopes = internal.find((p) => p.name === '[[Scopes]]')?.value;
        const chain = scopes?.objectId ? await items(scopes.objectId) : [];
        // moduleOnly：只要最外层就是模块作用域的函数（模块顶层声明的），只读模块（与 Script）作用域里的名字
        if (moduleOnly && !/^Module/.test(String(chain[0]?.description ?? ''))) continue;
        for (const s of chain) {
          // 全局的名字表达式里本来就读得到，不用传
          if (!s.objectId || /^Global/.test(String(s.description ?? ''))) continue;
          if (moduleOnly && !/^(Module|Script)/.test(String(s.description ?? ''))) continue;
          const vr = await this.send('Runtime.getProperties', { objectId: s.objectId, ownProperties: true });
          for (const v of vr.result ?? []) if (v.value && typeof v.name === 'string' && !vars.has(v.name)) vars.set(v.name, v.value);
        }
        live.set(t.key, { fnId: fn.objectId, vars });
        info.vars = [...vars].map(([name, v]) => ({ name, type: String(v.subtype ?? v.type), ...(v.type === 'function' ? {} : { preview: String(v.type === 'string' ? v.value : v.description ?? v.value).slice(0, 80) }) }));
      }
    }
    lap('read');
    return { live };
  }

  /**
   * 2026-12-06 jianyu360 main-cabdead5.js（用户：「显示的是没有解密过的」）：ES module 顶层的名字不是页面的全局变量，没有暂停时 Runtime.evaluate 读不到解码函数。
   * 在模块作用域里只读求值：anchors 是模块顶层声明、从不重新赋值的函数，按定义位置找到页面里的其中一个（最外层作用域是模块作用域的），
   * 把表达式里出现的、模块作用域里有的名字当参数传进去，在它上面 callFunctionOn（throwOnSideEffect 固定为 true）。结果与 evaluateGlobal 相同的格式
   */
  async evaluateInModule(
    contextId: number,
    anchors: ClosureTarget[],
    expression: string,
    opts: { full?: boolean } = {},
  ): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    if (typeof expression !== 'string' || expression.trim() === '') return { success: false, error: '表达式不能为空' };
    if (typeof contextId !== 'number') return { success: false, error: '没有执行上下文' };
    if (!Array.isArray(anchors) || anchors.length === 0) return { success: false, error: '没有可用来找模块作用域的函数' };
    const objectGroup = 'ob-recover-module';
    const timing = { query: 0, filter: 0, read: 0, evals: 0, fns: 0, compared: 0, reused: false };
    try {
      const got = await this.liveClosures(contextId, anchors, objectGroup, timing, () => undefined, {}, true);
      if ('error' in got) return { success: false, error: got.error };
      const t = anchors.map((a) => got.live.get(a.key)).find((x) => !!x);
      if (!t) return { success: false, error: '页面里找不到这个模块顶层的函数（模块还没执行，或源码对不上）' };
      const names = [...t.vars.keys()].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && new RegExp('(^|[^\\w$])' + n.replace(/\$/g, '\\$') + '(?![\\w$])').test(expression));
      const res = await this.send('Runtime.callFunctionOn', {
        objectId: t.fnId, functionDeclaration: 'function(' + names.join(',') + '){ return (' + expression + '\n); }', arguments: names.map((n) => remoteArg(t.vars.get(n))),
        objectGroup, silent: true, throwOnSideEffect: true, generatePreview: true,
      });
      return await this.evalResult(res, opts);
    } catch (e: any) {
      return { success: false, error: e && e.message ? String(e.message).slice(0, 200) : String(e) };
    } finally {
      try { await this.send('Runtime.releaseObjectGroup', { objectGroup }); } catch { /* 上下文已没了 */ }
    }
  }

  /** 刚列出的全部函数（一个数组的句柄），各用各的对象组，过期或换掉时放掉 */
  private fnList: { contextId: number; objectId: string; group: string; at: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private fnListSeq = 0;

  /** 页面里这个执行上下文的全部函数对象。fresh 为假时，几秒内列过的直接用 */
  private async listFunctions(contextId: number, fresh: boolean): Promise<{ objectId: string; reused: boolean } | null> {
    const have = this.fnList;
    if (!fresh && have && have.contextId === contextId && Date.now() - have.at < FN_LIST_KEEP_MS) return { objectId: have.objectId, reused: true };
    this.dropFnList();
    const group = 'ob-recover-closure-all-' + ++this.fnListSeq;
    const release = (): void => { this.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => { /* 上下文已没了 */ }); };
    try {
      const proto = await this.send('Runtime.evaluate', { expression: 'Function.prototype', contextId, objectGroup: group, silent: true, throwOnSideEffect: true });
      if (proto.exceptionDetails || !proto.result?.objectId) { release(); return null; }
      const all = await this.send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup: group });
      const objectId: string | undefined = all.objects?.objectId;
      if (!objectId) { release(); return null; }
      this.dropFnList();
      const timer = setTimeout(() => { if (this.fnList?.group === group) this.dropFnList(); }, FN_LIST_KEEP_MS);
      this.fnList = { contextId, objectId, group, at: Date.now(), timer };
      return { objectId, reused: false };
    } catch (e) { release(); throw e; }
  }

  private dropFnList(): void {
    const have = this.fnList;
    if (!have) return;
    this.fnList = null;
    clearTimeout(have.timer);
    this.send('Runtime.releaseObjectGroup', { objectGroup: have.group }).catch(() => { /* 上下文已没了 */ });
  }

  /** 求值结果（Debugger.evaluateOnCallFrame 或 Runtime.evaluate 的返回）→ 内部格式：副作用拒绝、函数位置与源码、完整写法 */
  private async evalResult(res: any, opts: { full?: boolean }): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    {
      if (res.exceptionDetails) {
        const description: string = String(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluation threw');
        // V8 的拒绝信息是 EvalError: Possible side-effect in debug-evaluate；以 V8 实际返回为准，不靠静态猜测
        if (description.includes('Possible side-effect in debug-evaluate')) {
          return { success: false, sideEffectBlocked: true, error: 'V8 的 throwOnSideEffect 拒绝了这次求值（可能有副作用）：' + description };
        }
        return { success: false, error: description };
      }

      const out: { success: boolean; result?: RuntimeValue; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string } = {
        success: true,
        result: this.toValue(res.result),
      };
      // 2026-12-01 用户：悬停发现是个函数，点一下定位到它。只读地取函数对象的内部属性 [[FunctionLocation]]（bind 出来的跟着 [[TargetFunction]] 找）
      // 函数的源码文字（悬停时按代码栏的配色显示；CDP 给的 description 就是函数源码），最多 FN_SOURCE_MAX 个字符。
      // 2026-12-02 用户（qccqcc）：别的脚本里的长函数（jsrsasign 的 KJUR.crypto.Signature）原来只给前 4000 个字符，截断的代码格式化不了，挤在一行
      if (res.result && res.result.type === 'function' && typeof res.result.description === 'string') out.functionSource = res.result.description.slice(0, FN_SOURCE_MAX);
      // 2026-12-02 用户：悬停时对象显示完整、不用省略号（V8 的预览会截断长字符串、只列前几个属性、嵌套对象写成 {…}）
      if (opts.full && out.result) {
        try {
          if (res.result && res.result.type === 'object' && res.result.objectId) {
            const full = await this.fullText(res.result, 0, { chars: FULL_MAX_CHARS, objects: FULL_MAX_OBJECTS });
            if (full !== null) out.result.full = full;
          } else if (res.result && res.result.type === 'string' && typeof res.result.value === 'string' && res.result.value.length > 2000 && res.result.value.length <= FULL_MAX_CHARS) {
            out.result.full = JSON.stringify(res.result.value);
          }
        } catch { /* 读不完整就用预览 */ }
      }
      if (res.result && res.result.type === 'function' && res.result.objectId) {
        try { const loc = await this.functionLocationOf(res.result.objectId, 0); if (loc) out.functionLocation = loc; } catch { /* 取不到就不给位置 */ }
      }
      return out;
    }
  }

  /**
   * 对象的完整写法：只用 Runtime.getProperties 读自己的可枚举属性（访问器写成 (…)，不调用 getter），字符串完整，
   * 普通对象与数组最多展开 FULL_DEPTH 层（更深的写成类名或 Array(n)）；Date、正则、节点、Map/Set 等用 V8 的说明或预览。
   * 写法与 previewText 相同（{key: value, …}、(n) [a, b]），面板再排成一行一个键。超过字数或对象个数上限返回 null（改用预览）
   */
  private async fullText(o: any, depth: number, budget: { chars: number; objects: number }): Promise<string | null> {
    if (o.subtype === 'null') return 'null';
    const isArr = o.subtype === 'array' || o.subtype === 'typedarray';
    const desc = String(o.description ?? '');
    if (o.subtype && !isArr) return o.preview ? (previewText(o.preview, desc) ?? desc) : desc;
    if (depth >= FULL_DEPTH) return isArr ? desc : (desc && desc !== 'Object' ? desc + ' {…}' : '{…}');
    if (--budget.objects < 0 || !o.objectId) return null;
    // generatePreview：下一层的对象带上 V8 的预览（用来判断它是不是平铺的数据对象）
    const r = await this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true, generatePreview: true });
    const props: any[] = (r.result ?? []).filter((p: any) => !p.symbol && typeof p.name === 'string');
    // 节点、事件等平台对象的字段大多来自原型上的访问器（V8 的预览里有、自己的属性里没有）：只展开预览里的字段全是自己数据属性的对象，其余用预览
    if (!isArr && o.preview && Array.isArray(o.preview.properties)) {
      const ownData = new Set(props.filter((p) => p.enumerable !== false && 'value' in p).map((p) => p.name));
      if (!o.preview.properties.every((pp: any) => ownData.has(String(pp.name)))) return previewText(o.preview, desc) ?? desc;
    }
    const one = async (p: any): Promise<string | null> => {
      if (!p.value) return p.get || p.set ? '(…)' : 'undefined';
      const v = p.value;
      if (v.type === 'string') return JSON.stringify(String(v.value ?? ''));
      if (v.type === 'object') return this.fullText(v, depth + 1, budget);
      if (v.type === 'function') return 'ƒ';
      if (v.type === 'undefined') return 'undefined';
      if (v.unserializableValue) return String(v.unserializableValue);
      if (v.type === 'symbol') return String(v.description ?? 'Symbol()');
      return String(v.value);
    };
    const parts: string[] = [];
    const spend = (s: string): boolean => { budget.chars -= s.length + 2; return budget.chars >= 0; };
    if (isArr) {
      const lenM = /\((\d+)\)$/.exec(desc);
      const len = lenM ? Number(lenM[1]) : props.filter((p) => /^\d+$/.test(p.name)).length;
      if (len > FULL_MAX_ITEMS) return null;
      const byIndex = new Map(props.filter((p) => /^\d+$/.test(p.name)).map((p) => [Number(p.name), p] as const));
      for (let i = 0; i < len; i++) {
        const p = byIndex.get(i);
        const s = p ? await one(p) : 'empty';
        if (s === null || !spend(s)) return null;
        parts.push(s);
      }
      return '(' + len + ') [' + parts.join(', ') + ']';
    }
    const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
    const own = props.filter((p) => p.enumerable !== false);
    if (own.length > FULL_MAX_ITEMS) return null;
    for (const p of own) {
      const s = await one(p);
      if (s === null) return null;
      const kv = key(p.name) + ': ' + s;
      if (!spend(kv)) return null;
      parts.push(kv);
    }
    const head = desc && desc !== 'Object' ? desc + ' ' : '';
    return head + '{' + parts.join(', ') + '}';
  }

  /** 这一次暂停里读到的变量对象的完整写法（与悬停相同的 fullText）；暂停变了、句柄不是这次读到的就不给 */
  async fullObject(objectId: string, pauseId: number): Promise<{ success: boolean; text?: string; error?: string; stalePause?: boolean }> {
    if (pauseId !== this.pauseSeq) return { success: false, error: STALE_PAUSE, stalePause: true };
    const o = this.remoteById.get(objectId);
    if (!o) return { success: false, error: '这个对象不是本次暂停读到的变量' };
    const seq = this.pauseSeq;
    try {
      const text = await this.fullText(o, 0, { chars: FULL_MAX_CHARS, objects: FULL_MAX_OBJECTS });
      if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
      return text === null ? { success: false, error: '对象太大，只显示预览' } : { success: true, text };
    } catch (e: any) {
      return { success: false, error: e && e.message ? e.message : String(e) };
    }
  }

  /** 函数定义的位置（CDP 坐标）；原生函数没有。只读：Runtime.getProperties 不执行页面代码 */
  private async functionLocationOf(objectId: string, depth: number): Promise<{ scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean } | null> {
    if (depth > 3) return null;
    const r = await this.send('Runtime.getProperties', { objectId, ownProperties: true });
    const internal: any[] = r.internalProperties ?? [];
    const loc = internal.find((p) => p.name === '[[FunctionLocation]]')?.value?.value;
    // viaBind：经 [[TargetFunction]] 找到的位置（bind 出来的函数）。悬停跳转照样用；核对解码函数身份时不认（2026-12-04 易盾）
    if (loc && typeof loc.scriptId === 'string') return { scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber, ...(depth > 0 ? { viaBind: true } : {}) };
    const target = internal.find((p) => p.name === '[[TargetFunction]]')?.value;
    if (target && target.objectId) return this.functionLocationOf(target.objectId, depth + 1);
    return null;
  }

  private pick(frameIndex: unknown): { frame?: any; error?: string } {
    if (!this.pausedFrames) return { error: NOT_PAUSED };
    if (typeof frameIndex !== 'number' || !Number.isInteger(frameIndex)) {
      return { error: 'frameIndex 必须是整数' };
    }
    if (frameIndex < 0 || frameIndex >= this.pausedFrames.length) {
      return { error: `frameIndex 越界：${frameIndex}（当前共 ${this.pausedFrames.length} 帧）` };
    }
    return { frame: this.pausedFrames[frameIndex] };
  }

  private frameInfo(cf: any, index: number): ManualFrameInfo {
    const scriptId = cf.location?.scriptId || '';
    return {
      index,
      pauseId: this.pauseSeq,
      callFrameId: cf.callFrameId,
      functionName: cf.functionName || '(anonymous)',
      scriptId,
      scriptUrl: this.urlOf(scriptId, cf.url),
      location: {
        lineNumber: cf.location?.lineNumber ?? 0,
        columnNumber: cf.location?.columnNumber ?? 0,
      },
      scopeTypes: (cf.scopeChain ?? []).map((s: any) => s.type),
    };
  }

  /** Chrome 的 callFrame.url 可能为空，此时用 scriptId 向脚本收集器反查 */
  private urlOf(scriptId: string, fromFrame?: string): string {
    if (fromFrame) return fromFrame;
    if (!scriptId) return '';
    try {
      return this.resolveScriptUrl(scriptId) || '';
    } catch {
      return '';
    }
  }

  /** 读取指定 frame 的局部变量 */
  private async readLocals(frame: any): Promise<Record<string, RuntimeValue>> {
    const scope = (frame.scopeChain ?? []).find((s: any) => s.type === 'local');
    if (!scope || !scope.object || !scope.object.objectId) {
      return {};
    }
    return (await this.readObject(scope.object.objectId)).variables;
  }

  /**
   * M 行：在暂停帧里取到 fnExpression 指向的函数（只允许普通标识符，按禁止副作用的方式求值），
   * 读它的 [[Scopes]]，在闭包里找到缓存变量 cacheName 与（可选）数组变量 arrayName，读出 arrayName[arrayIndex] 与缓存的全部字符串值。
   * 全程只用 Runtime.getProperties 读属性：不调用 getter（访问器属性只返回描述），不执行页面任何代码。
   */
  async readClosureCache(frameIndex: number, fnExpression: string, cacheName: string, arrayName?: string, arrayIndex?: number, pauseId?: number): Promise<ClosureCacheResult> {
    // 帧序号只在一次暂停之内有意义：请求指明的暂停已结束就不读；读取期间暂停变了，结果作废
    const seq = this.pauseSeq;
    if (pauseId !== undefined && pauseId !== null && pauseId !== seq) return { success: false, error: STALE_PAUSE, stalePause: true };
    const out = await this.readClosureCacheNow(frameIndex, fnExpression, cacheName, arrayName, arrayIndex);
    if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
    return out;
  }

  private async readClosureCacheNow(frameIndex: number, fnExpression: string, cacheName: string, arrayName?: string, arrayIndex?: number): Promise<ClosureCacheResult> {
    if (!/^[A-Za-z_$][\w$]*$/.test(fnExpression) || !/^[A-Za-z_$][\w$]*$/.test(cacheName) || (arrayName !== undefined && !/^[A-Za-z_$][\w$]*$/.test(arrayName))) {
      return { success: false, error: '函数、缓存或数组名不是普通标识符' };
    }
    const p = this.pick(frameIndex);
    if (!p.frame) return { success: false, error: p.error };
    try {
      const fn = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: p.frame.callFrameId, expression: fnExpression, silent: true, throwOnSideEffect: true });
      if (fn.exceptionDetails || !fn.result || fn.result.type !== 'function' || !fn.result.objectId) {
        return { success: false, error: fnExpression + ' 在这一帧里不是函数：' + String(fn.exceptionDetails?.exception?.description ?? fn.result?.type ?? '无结果').split('\n')[0] };
      }
      const props = await this.send('Runtime.getProperties', { objectId: fn.result.objectId, ownProperties: true });
      const scopesProp = (props.internalProperties ?? []).find((x: any) => x.name === '[[Scopes]]');
      if (!scopesProp || !scopesProp.value || !scopesProp.value.objectId) return { success: false, error: '读不到函数的 [[Scopes]]' };
      const scopes = await this.send('Runtime.getProperties', { objectId: scopesProp.value.objectId, ownProperties: true });
      for (const s of scopes.result ?? []) {
        const desc = String(s.value?.description ?? '');
        if (!s.value || !s.value.objectId || /^Global/.test(desc)) continue;
        const vars = await this.send('Runtime.getProperties', { objectId: s.value.objectId, ownProperties: true });
        const cache = (vars.result ?? []).find((v: any) => v.name === cacheName);
        if (!cache || !cache.value) continue;
        if (!cache.value.objectId) return { success: false, error: '缓存变量 ' + cacheName + ' 不是对象', scope: desc };
        const out: ClosureCacheResult = { success: true, scope: desc, entries: {} };
        if (arrayName !== undefined) {
          const arr = (vars.result ?? []).find((v: any) => v.name === arrayName);
          if (!arr || !arr.value || !arr.value.objectId) return { success: false, error: '同一闭包里没有数组变量 ' + arrayName, scope: desc };
          const items = await this.send('Runtime.getProperties', { objectId: arr.value.objectId, ownProperties: true });
          const el = (items.result ?? []).find((x: any) => x.name === String(arrayIndex ?? 0));
          if (!el || !el.value) return { success: false, error: arrayName + '[' + (arrayIndex ?? 0) + '] 不存在或是访问器', scope: desc };
          out.element = this.toValue(el.value);
        }
        const entries = await this.send('Runtime.getProperties', { objectId: cache.value.objectId, ownProperties: true });
        let n = 0;
        for (const e of entries.result ?? []) {
          if (!e.value || e.value.type !== 'string' || typeof e.name !== 'string') continue;
          if (n >= MAX_CACHE_ENTRIES) { out.truncated = true; break; }
          out.entries![e.name] = String(e.value.value ?? '');
          n++;
        }
        return out;
      }
      return { success: false, error: '函数的闭包里找不到缓存变量 ' + cacheName };
    } catch (e: any) {
      return { success: false, error: '读取闭包失败：' + (e && e.message ? e.message : String(e)) };
    }
  }

  private async readObject(objectId: string, expandObjects = false): Promise<{ variables: Record<string, RuntimeValue>; truncated: boolean; objectFields?: Record<string, Record<string, string>>; objectFieldKinds?: Record<string, Record<string, 'number' | 'boolean'>> }> {
    // generatePreview：数组、对象带上 V8 的内容预览（行尾、点开、悬停显示内容；预览不调用 getter）
    const res = await this.send('Runtime.getProperties', {
      objectId,
      ownProperties: true,
      generatePreview: true,
    });
    const variables: Record<string, RuntimeValue> = {};
    let objectFields: Record<string, Record<string, string>> | undefined;
    let objectFieldKinds: Record<string, Record<string, 'number' | 'boolean'>> | undefined;
    let n = 0;
    let expanded = 0;
    let truncated = false;
    for (const prop of res.result ?? []) {
      if (!prop.name || !prop.value) continue;
      if (n >= MAX_SCOPE_VARIABLES) {
        truncated = true;
        break;
      }
      variables[prop.name] = this.toValue(prop.value);
      n++;
      // 2026-12-02：对象记下句柄（点开行尾的值时取完整写法）；超过 2000 字的字符串给全文（点开时显示完整）
      if (prop.value.type === 'object' && prop.value.objectId && prop.value.subtype !== 'null') {
        this.remoteById.set(prop.value.objectId, prop.value);
        variables[prop.name].objectId = prop.value.objectId;
      } else if (prop.value.type === 'string' && typeof prop.value.value === 'string' && prop.value.value.length > 2000 && prop.value.value.length <= FULL_MAX_CHARS) {
        variables[prop.name].full = JSON.stringify(prop.value.value);
      }
      // Phase 5：普通对象（不含数组、函数、null）再读一层自有字段，只取数据属性的原始值；访问器属性没有 value，不调用 getter
      const v = prop.value;
      if (expandObjects && expanded < MAX_EXPANDED_OBJECTS && v.type === 'object' && v.objectId && !v.subtype) {
        expanded++;
        try {
          const inner = await this.send('Runtime.getProperties', { objectId: v.objectId, ownProperties: true });
          const fields: Record<string, string> = {};
          const kinds: Record<string, 'number' | 'boolean'> = {};
          let k = 0;
          for (const f of inner.result ?? []) {
            if (k >= MAX_OBJECT_FIELDS) break;
            const fv = f.value;
            if (!f.name || !fv || !f.enumerable) continue;
            if ((fv.type === 'string' || fv.type === 'number' || fv.type === 'boolean') && 'value' in fv) {
              fields[f.name] = String(fv.value);
              if (fv.type !== 'string') kinds[f.name] = fv.type;
              k++;
            }
          }
          (objectFields ??= {})[prop.name] = fields;
          if (Object.keys(kinds).length) (objectFieldKinds ??= {})[prop.name] = kinds;
        } catch { /* 读不到就不比较这个对象 */ }
      }
    }
    return { variables, truncated, objectFields, objectFieldKinds };
  }

  /** 将 CDP RemoteObject 转换为内部格式（与 CaptureEngine 一致） */
  private toValue(r: any): RuntimeValue {
    if (!r || r.type === 'undefined') return { type: 'undefined' };
    if (r.subtype === 'null') return { type: 'null', value: null };
    if (r.type === 'string') {
      const s = String(r.value ?? '');
      const MAX_LEN = 2000;
      if (s.length > MAX_LEN) {
        return { type: 'string', value: s.slice(0, MAX_LEN), truncated: true };
      }
      return { type: 'string', value: s };
    }
    if ('value' in r) return { type: r.type, value: r.value };
    if (r.unserializableValue) return { type: r.type, unserializable: r.unserializableValue };
    const d = r.description ? String(r.description) : undefined;
    const pv = r.type === 'object' && r.preview ? previewText(r.preview, d) : null;
    return {
      type: r.type,
      subtype: r.subtype,
      description: d && d.length > 200 ? d.slice(0, 200) : d,
      ...(d && d.length > 200 ? { truncated: true } : {}),
      ...(pv ? { preview: pv } : {}),
    };
  }
}

/**
 * 2026-12-01 用户：「像数组、对象这些能不能也显示出来……只要值就行」。V8 的 ObjectPreview 拼成一行文字：
 * 数组 (7) ["0", "2", …]，对象 {url: "/a", method: "post", …}（类实例前面带类名）；超出预览的部分用 …；最多 2000 个字符
 */
function previewText(p: any, description: string | undefined): string | null {
  if (!p || !Array.isArray(p.properties)) return null;
  const isArr = p.subtype === 'array' || p.subtype === 'typedarray';
  // Date、RegExp、Error、Promise、节点……：说明本身就够；数组、类型化数组、Map / Set、普通对象（没有 subtype）才拼内容
  if (p.subtype && !isArr && !['map', 'set', 'weakmap', 'weakset'].includes(p.subtype)) return null;
  const one = (x: any): string => {
    if (x.type === 'string') return JSON.stringify(String(x.value ?? ''));
    if (x.type === 'function') return 'ƒ';
    if (x.type === 'accessor') return '(…)';
    if (x.type === 'object') return x.subtype === 'null' ? 'null' : String(x.value || x.subtype || 'Object');
    if (x.type === 'undefined') return 'undefined';
    return String(x.value);
  };
  let body: string;
  if (Array.isArray(p.entries) && p.entries.length) {
    body = '{' + p.entries.map((e: any) => (e.key ? one(e.key.properties ? { type: 'object', value: e.key.description } : e.key) + ' => ' : '') + one(e.value?.properties ? { type: 'object', value: e.value.description } : e.value ?? {})).join(', ') + (p.overflow ? ', …' : '') + '}';
  } else if (isArr) {
    body = '[' + p.properties.map(one).join(', ') + (p.overflow ? ', …' : '') + ']';
  } else {
    const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
    body = '{' + p.properties.map((x: any) => key(String(x.name)) + ': ' + one(x)).join(', ') + (p.overflow ? ', …' : '') + '}';
  }
  const d = String(description ?? '');
  const lenM = /^\w*Array\((\d+)\)$/.exec(d);
  const head = isArr ? (lenM ? '(' + lenM[1] + ') ' : '') : d && d !== 'Object' ? d + ' ' : '';
  const out = head + body;
  return out.length > 2000 ? out.slice(0, 2000) + '…' : out;
}
