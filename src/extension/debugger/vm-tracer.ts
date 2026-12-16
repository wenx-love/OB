/**
 * 2026-12-04 路线第 6 项：虚拟机记录（后台，每个标签页一个）。用户点「开始记录」才设断点，停止、时间到、条数到、页面刷新、面板关闭时全部撤掉。
 * 2026-12-02 用户去掉了自动捕获（「只响应用户自己下的断点」）；这里的断点只在用户开启的这一次记录里存在。
 *
 * 断点两种：
 *   - 原生函数上的函数调用断点：停在调用方那一帧的调用位置。按位置向面板要一次读法（面板有源码与语法树），在这一帧只读求值；
 *     需要结果的（时间、随机数）单步越过这次调用，再读存结果的地方。页面自己的函数（例如页面把 btoa 换成了包装）停在它的入口，
 *     直接读 this 与 arguments，调用方是下一帧。
 *   - 取指语句上的条件断点（指令地址范围）：读 pc、操作码、栈顶。
 * 每次暂停读完立刻继续，暂停不交给面板（面板看不到这些暂停）。用户自己的断点照常停下、照常交给面板。
 */
import { ENTRY_READER, resultExpression, readerExpression, type VmTraceRow, type ReaderParts } from '../../core/vm-trace-page.js';
import type { VmTracePlan, VmTraceReader } from './types.js';
import { wasmBreakpoints, wasmParams, wasmStackTop, wasmMemory, isWasmFrame, WasmLeftovers, type WasmModuleFuncs, type WasmValue } from './wasm-frames.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

export interface VmTracerHooks {
  emit(ev: { kind: 'vm-trace-rows'; rows: VmTraceRow[] } | { kind: 'vm-trace-need-reader'; key: string; scriptId: string; lineNumber: number; columnNumber: number; label: string } | { kind: 'vm-trace-stopped'; reason: string; total: number; skipped: number }): void;
  /** 继续运行 / 单步越过（resumed 事件不交给面板）。stop：对着哪一次暂停（暂停参数里的 obStop）；那一次已经不在了的不发，报错（见 cdp-client 的 stopNow） */
  quiet(method: 'Debugger.resume' | 'Debugger.stepOver' | 'Debugger.stepOut', stop?: number): Promise<void>;
  /** 面板还连着（要读法时没有面板就停止记录） */
  panelAlive(): boolean;
  /** 2026-12-06 spa14：页面里的 WASM 模块和它们导出的函数（后台按调试器报的 WASM 脚本取的字节） */
  wasm?(): WasmModuleFuncs[];
}

type Bp =
  | { kind: 'native'; label: string; result: 'compute' | 'step' | 'none'; entry: boolean }
  | { kind: 'op'; label: string; expr: string }
  /**
   * 2026-12-04 路线第 7 项：WASM 导出函数。2026-12-06 spa14：断点按字节位置下在函数的入口（参数是前几个局部变量，调用方 JS 是下一帧）
   * 和出口（return、最后的 end：返回值在表达式栈顶）；key：哪个模块的哪个函数（出口对上同一次调用）
   */
  | { kind: 'wasm'; label: string; role: 'entry' | 'exit' | 'both'; params: number; results: number; key: string; sid: string; col: number };

/** CDP 的 RemoteObject 写成预览（与页面里的预览同一格式） */
function remotePreview(o: any): unknown[] {
  if (!o) return ['u'];
  switch (o.type) {
    case 'string': return ['s', String(o.value)];
    case 'number': return ['n', o.unserializableValue ?? String(o.value)];
    case 'boolean': return ['b', !!o.value];
    case 'undefined': return ['u'];
    case 'bigint': return ['g', String(o.unserializableValue ?? o.value ?? '').replace(/n$/, '')];
    case 'symbol': return ['y'];
    case 'function': return ['f', String(o.description ?? '').slice(0, 40)];
    default: return o.subtype === 'null' ? ['z'] : ['o', String(o.className ?? 'Object')];
  }
}

/** WASM 的值写成预览（i64 在 JS 里是 BigInt） */
function wasmPreview(v: WasmValue | null): unknown[] {
  if (!v) return ['x', '读不到'];
  if (v.type === 'i64') return ['g', v.text];
  return /^(?:-?[\d.]+(?:e[-+]?\d+)?|NaN|-?Infinity)$/i.test(v.text) ? ['n', v.text] : ['s', v.text];
}

/** 在内存里读一段字节（只读：建一个视图、读出来） */
const PEEK = 'function(p){var b=new Uint8Array(this.buffer);if(!(p>=0&&p<b.length))return null;var n=Math.min(256,b.length-p),o=[];for(var i=0;i<n;i++)o.push(b[p+i]);return o}';

const OBJECT_GROUP = 'ob-recover-vm-trace';
const READER_TIMEOUT_MS = 10_000;

export class VmTracer {
  private active = false;
  private plan: VmTracePlan | null = null;
  private bps = new Map<string, Bp>();
  private readers = new Map<string, VmTraceReader>();
  private waiting = new Map<string, (r: VmTraceReader | null) => void>();
  private seq = 0;
  private t0 = 0;
  private skipped = 0;
  private outbox: VmTraceRow[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  /** 单步越过调用后要读结果的那条记录 */
  private pendingStep: { row: VmTraceRow; expr: string | null; memory?: string | null } | null = null;
  /** 正在处理的暂停（停止时等它处理完再撤断点） */
  private busy: Promise<void> = Promise.resolve();
  /** 进了还没返回的 WASM 调用（出口对上同一个函数、调用栈一样深的那一次） */
  private wasmOpen: { key: string; depth: number; row: VmTraceRow }[] = [];
  /**
   * 2026-12-07 gdtv.cn：页面刷新时记录随之结束，可 V8 沿用同一个 WASM 脚本，按脚本编号下的断点还在模块里、调试器却不认了
   * （停下时 hitBreakpoints 是空的，撤不掉；见 wasm-frames.ts 的 WasmLeftovers）。记下这些位置：停在那里直接继续，脚本再报上来时清掉
   */
  private leftovers = new WasmLeftovers();

  constructor(private send: Send, private hooks: VmTracerHooks) {}

  isActive(): boolean { return this.active; }

  async start(plan: VmTracePlan): Promise<{ natives: { label: string; ok: boolean; entry?: boolean; error?: string }[]; ops: { label: string; ok: boolean; error?: string }[]; wasm: { label: string; ok: boolean; error?: string }[] }> {
    if (this.active) await this.stop('重新开始');
    this.plan = plan;
    this.bps.clear();
    this.readers.clear();
    this.seq = 0;
    this.skipped = 0;
    this.t0 = Date.now();
    this.pendingStep = null;
    this.wasmOpen = [];
    const natives: { label: string; ok: boolean; entry?: boolean; error?: string }[] = [];
    for (const n of plan.natives) {
      try {
        // 只读地取函数对象（不调用）
        const r = await this.send('Runtime.evaluate', { expression: n.expression, throwOnSideEffect: true, objectGroup: OBJECT_GROUP });
        const o = r?.result;
        if (r?.exceptionDetails || !o || o.type !== 'function' || !o.objectId) { natives.push({ label: n.label, ok: false, error: '页面里没有这个函数' }); continue; }
        const props = await this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true });
        const entry = !!(props?.internalProperties ?? []).find((p: any) => p.name === '[[FunctionLocation]]');
        const bp = await this.send('Debugger.setBreakpointOnFunctionCall', { objectId: o.objectId });
        if (!bp?.breakpointId) { natives.push({ label: n.label, ok: false, error: '设不上断点' }); continue; }
        this.bps.set(bp.breakpointId, { kind: 'native', label: n.label, result: n.result, entry });
        natives.push({ label: n.label, ok: true, ...(entry ? { entry: true } : {}) });
      } catch (e: any) {
        natives.push({ label: n.label, ok: false, error: String(e?.message ?? e) });
      }
    }
    const ops: { label: string; ok: boolean; error?: string }[] = [];
    for (const op of plan.ops) {
      try {
        const bp = await this.send('Debugger.setBreakpoint', { location: { scriptId: op.scriptId, lineNumber: op.lineNumber, columnNumber: op.columnNumber }, ...(op.condition ? { condition: op.condition } : {}) });
        if (!bp?.breakpointId) { ops.push({ label: op.label, ok: false, error: '设不上断点' }); continue; }
        this.bps.set(bp.breakpointId, { kind: 'op', label: op.label, expr: op.expr });
        ops.push({ label: op.label, ok: true });
      } catch (e: any) {
        ops.push({ label: op.label, ok: false, error: String(e?.message ?? e) });
      }
    }
    const wasm = plan.wasm ? await this.watchWasm() : [];
    this.active = this.bps.size > 0;
    if (this.active) this.stopTimer = setTimeout(() => { void this.stop('到了时间上限（' + Math.round(plan.maxMs / 1000) + ' 秒）'); }, plan.maxMs);
    return { natives, ops, wasm };
  }

  /**
   * 页面里 WASM 模块的导出函数：按字节位置在入口、出口下断点。2026-12-06 spa14：原来查堆找 WebAssembly.Instance（Runtime.queryObjects），
   * 这个命令在 spa14 上一直不返回（不装插件的 Chrome 里也一样），用户看到的是「正在设断点…」卡住、30 秒后报超时。
   * 现在用后台按调试器报的 WASM 脚本取到的字节（core/wasm-code.ts），不查堆
   */
  private async watchWasm(): Promise<{ label: string; ok: boolean; error?: string }[]> {
    let mods: WasmModuleFuncs[] = [];
    try { mods = this.hooks.wasm?.() ?? []; } catch { mods = []; }
    if (!mods.length) return [{ label: 'WebAssembly', ok: false, error: '页面里还没有 WASM 模块（模块加载之后再开始记录）' }];
    const out: { label: string; ok: boolean; error?: string }[] = [];
    for (const m of mods) {
      const state = new Map<number, { label: string; ok: boolean; error?: string }>();
      for (const b of wasmBreakpoints(m, () => true)) {
        const label = 'wasm#' + m.scriptId + '.' + b.f.name;
        const st = state.get(b.f.index) ?? { label, ok: false };
        state.set(b.f.index, st);
        try {
          const r = await this.send('Debugger.setBreakpoint', { location: { scriptId: m.scriptId, lineNumber: 0, columnNumber: b.at } });
          if (!r?.breakpointId) continue;
          this.bps.set(r.breakpointId, { kind: 'wasm', label, role: b.role, params: b.f.params.length, results: b.f.results.length, key: m.scriptId + '#' + b.f.index, sid: String(m.scriptId), col: b.at });
          this.leftovers.drop(String(m.scriptId), b.at);
          if (b.role !== 'exit') st.ok = true;
        } catch (e: any) { st.error ??= String(e?.message ?? e).slice(0, 160); }
      }
      for (const st of state.values()) out.push(st.ok ? { label: st.label, ok: true } : { label: st.label, ok: false, error: st.error ?? '设不上断点' });
    }
    return out;
  }

  /**
   * 在一帧里按读法求值；整个读法被 V8 按副作用拒绝时（这种拒绝在表达式里接不住，一部分有副作用整条就读不到），
   * 接收者、每个参数、pc 分开再读，读不到的部分写明原因
   */
  private async readCall(callFrameId: string, reader: { expr: string; parts?: ReaderParts }): Promise<{ data?: string; error?: string }> {
    const ev = (expression: string) => this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression, returnByValue: true, throwOnSideEffect: true, silent: true });
    const r = await ev(reader.expr);
    if (r?.result?.type === 'string') return { data: r.result.value };
    const why = String(r?.exceptionDetails?.exception?.description ?? r?.exceptionDetails?.text ?? '读不到').split('\n')[0].slice(0, 120);
    const p = reader.parts;
    if (!p) return { error: why };
    const one = async (q: ReaderParts): Promise<any> => {
      const x = await ev(readerExpression(q));
      if (x?.result?.type === 'string') { try { return JSON.parse(x.result.value); } catch { return null; } }
      return null;
    };
    const blocked = ['x', '这一部分有副作用，V8 不让只读求值'];
    const recv = p.receiver === null ? ['u'] : (await one({ receiver: p.receiver, args: [], spread: null, pc: null }))?.r ?? blocked;
    let args: unknown[] = [];
    if (p.spread !== null) args = (await one({ receiver: null, args: null, spread: p.spread, pc: null }))?.a ?? [blocked];
    else if (p.args) for (const a of p.args) args.push((await one({ receiver: null, args: [a], spread: null, pc: null }))?.a?.[0] ?? blocked);
    const pc = p.pc ? (await one({ receiver: null, args: [], spread: null, pc: p.pc }))?.pc : undefined;
    return { data: JSON.stringify({ r: recv, a: args, ...(pc ? { pc } : {}) }) };
  }

  /** 数字参数（或返回值）当作内存地址，读那里的字节 */
  private async peek(memory: string, values: unknown[]): Promise<Record<string, number[]>> {
    const out: Record<string, number[]> = {};
    for (let i = 0; i < values.length && i < 6; i++) {
      const v = values[i];
      if (!Array.isArray(v) || v[0] !== 'n') continue;
      const p = Number(v[1]);
      if (!Number.isInteger(p) || p < 8) continue;
      try {
        const r = await this.send('Runtime.callFunctionOn', { objectId: memory, functionDeclaration: PEEK, arguments: [{ value: p }], returnByValue: true, throwOnSideEffect: true });
        // 全是 0 的不要（多半不是地址）
        if (Array.isArray(r?.result?.value) && r.result.value.some((x: number) => x !== 0)) out[String(i)] = r.result.value;
      } catch { /* 读不到 */ }
    }
    return out;
  }

  /** 返回 true：这次暂停是记录用的，已处理（不交给面板） */
  onPaused(params: any): boolean {
    // 记录结束前页面刷新过、还留在 WASM 模块里的断点：直接继续，不交给面板
    if (this.leftovers.matches(params)) {
      this.busy = this.busy.then(() => this.hooks.quiet('Debugger.resume', params?.obStop).catch(() => undefined));
      return true;
    }
    const hits: string[] = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints : [];
    const ours = hits.filter((h) => this.bps.has(h));
    if (this.pendingStep) {
      const p = this.pendingStep;
      this.pendingStep = null;
      if (params?.reason === 'step' && ours.length === 0) {
        this.busy = this.busy.then(() => this.readStepResult(params, p));
        return true;
      }
      // 越过调用时先停在了别处（被调用的函数里又有断点）：这次调用的结果不读了
      p.row.error = (p.row.error ? p.row.error + '；' : '') + '单步越过调用时在别处停下，结果没读到';
    }
    if (!this.active || ours.length === 0) return false;
    const bp = this.bps.get(ours[0])!;
    this.busy = this.busy.then(() => this.handle(params, bp));
    return true;
  }

  private async handle(params: any, bp: Bp): Promise<void> {
    const plan = this.plan!;
    const top = params.callFrames?.[0];
    let step: 'Debugger.stepOver' | 'Debugger.stepOut' | null = null;
    try {
      if (!top) return;
      if (bp.kind === 'wasm') {
        const frames: any[] = params.callFrames ?? [];
        if (bp.role !== 'exit') {
          // 停在 WASM 函数的入口：参数是前几个局部变量，调用方（JS）是下一帧。WASM 里面互相调用的不记（要的是页面脚本交给 WASM 的值）
          const caller = frames[1];
          if (!caller || isWasmFrame(caller)) return;
          const loc = caller.location;
          const row: VmTraceRow = { seq: ++this.seq, t: Date.now() - this.t0, kind: 'wasm', label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: caller.functionName || '' };
          const args = (await wasmParams(this.send, top, bp.params)).map(wasmPreview);
          row.data = JSON.stringify({ r: ['u'], a: args });
          const mem = await wasmMemory(this.send, top).catch(() => null);
          if (mem) { try { const m = await this.peek(mem, args); if (Object.keys(m).length) row.mem = JSON.stringify(m); } catch { /* 不读 */ } }
          this.push(row);
          if (bp.role === 'entry') {
            this.wasmOpen.push({ key: bp.key, depth: frames.length, row });
            if (this.wasmOpen.length > 64) this.wasmOpen.shift();
          }
        } else {
          // 停在出口：返回值在表达式栈顶。补在入口时发出去的那条记录上（面板按 seq 覆盖）
          let k = -1;
          for (let i = this.wasmOpen.length - 1; i >= 0; i--) if (this.wasmOpen[i].key === bp.key && this.wasmOpen[i].depth === frames.length) { k = i; break; }
          if (k < 0) return;
          const [o] = this.wasmOpen.splice(k, 1);
          const v = (await wasmStackTop(this.send, top, bp.results))[0] ?? null;
          if (v) {
            const pv = wasmPreview(v);
            o.row.result = JSON.stringify(pv);
            const mem = await wasmMemory(this.send, top).catch(() => null);
            if (mem) { try { const m = await this.peek(mem, [pv]); if (m['0']) o.row.memResult = JSON.stringify(m['0']); } catch { /* 不读 */ } }
          } else o.row.error = '没读到返回值';
          if (!this.outbox.includes(o.row)) this.outbox.push(o.row);
          this.scheduleFlush();
        }
      } else if (bp.kind === 'native') {
        // 页面自己的函数：停在它的入口，调用方是下一帧
        const caller = bp.entry ? params.callFrames?.[1] ?? top : top;
        const loc = caller.location;
        if (plan.scriptIds.length && !plan.scriptIds.includes(loc.scriptId)) { this.skipped++; return; }
        const row: VmTraceRow = { seq: ++this.seq, t: Date.now() - this.t0, kind: 'native', label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: caller.functionName || '' };
        let expr: string | null = ENTRY_READER;
        let resultExpr: string | null = null;
        if (!bp.entry) {
          const key = loc.scriptId + ':' + loc.lineNumber + ':' + (loc.columnNumber ?? 0);
          let reader = this.readers.get(key) ?? null;
          if (!reader) {
            reader = await this.askReader(key, loc, bp.label);
            if (reader) this.readers.set(key, reader);
          }
          if (!reader) { expr = null; row.error = '面板没有给出这个调用点的读法'; }
          else if ('error' in reader) { expr = null; row.error = reader.error; }
          else { expr = reader.expr; resultExpr = reader.resultExpr; }
        }
        if (expr) {
          const r = await this.readCall(top.callFrameId, { expr, parts: bp.entry ? undefined : (this.readers.get(row.scriptId + ':' + row.lineNumber + ':' + row.columnNumber) as any)?.parts });
          if (r.data) row.data = r.data;
          else row.error = r.error;
        }
        this.push(row);
        if (bp.result === 'step' && resultExpr) { this.pendingStep = { row, expr: resultExpression(resultExpr) }; step = 'Debugger.stepOver'; }
      } else {
        const loc = top.location;
        const row: VmTraceRow = { seq: ++this.seq, t: Date.now() - this.t0, kind: 'op', label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: top.functionName || '' };
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: top.callFrameId, expression: bp.expr, returnByValue: true, throwOnSideEffect: true, silent: true });
        if (r?.result?.type === 'string') row.data = r.result.value;
        else row.error = String(r?.exceptionDetails?.exception?.description ?? r?.exceptionDetails?.text ?? '读不到').slice(0, 200);
        this.push(row);
      }
    } catch (e: any) {
      // 暂停已失效（别人已经恢复）等：不再继续
      if (this.seq > 0 && this.outbox.length) this.outbox[this.outbox.length - 1].error ??= String(e?.message ?? e).slice(0, 200);
    } finally {
      try {
        if (step) await this.hooks.quiet(step, params.obStop);
        else await this.hooks.quiet('Debugger.resume', params.obStop);
      } catch {
        if (step) this.pendingStep = null;
      }
      if (this.active && this.seq >= plan.maxRows) void this.stop('到了条数上限（' + plan.maxRows + ' 条）');
    }
  }

  private async readStepResult(params: any, p: { row: VmTraceRow; expr: string | null; memory?: string | null }): Promise<void> {
    try {
      const top = params.callFrames?.[0];
      if (top) {
        // 没有存结果的地方（return 调用(…)）：跳出后停在返回的位置，V8 在这一帧给出返回值
        const r = p.expr ? await this.send('Debugger.evaluateOnCallFrame', { callFrameId: top.callFrameId, expression: p.expr, returnByValue: true, throwOnSideEffect: true, silent: true })
          : top.returnValue ? { result: { type: 'string', value: JSON.stringify(remotePreview(top.returnValue)) } } : null;
        if (r?.result?.type === 'string') {
          p.row.result = r.result.value;
          if (p.memory) {
            try { const m = await this.peek(p.memory, [JSON.parse(p.row.result!)]); if (m['0']) p.row.memResult = JSON.stringify(m['0']); } catch { /* 不读 */ }
          }
          // 结果补在已经发出去的记录上：再发一次（面板按 seq 覆盖）
          if (!this.outbox.includes(p.row)) this.outbox.push(p.row);
          this.scheduleFlush();
        }
      }
    } finally {
      try { await this.hooks.quiet('Debugger.resume', params.obStop); } catch { /* 已恢复 */ }
    }
  }

  private askReader(key: string, loc: any, label: string): Promise<VmTraceReader | null> {
    if (!this.hooks.panelAlive()) { void this.stop('面板已关闭'); return Promise.resolve(null); }
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(key); resolve(null); }, READER_TIMEOUT_MS);
      this.waiting.set(key, (r) => { clearTimeout(timer); resolve(r); });
      this.hooks.emit({ kind: 'vm-trace-need-reader', key, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, label });
    });
  }

  /** 面板回复读法 */
  onReader(key: string, reader: VmTraceReader): void {
    const w = this.waiting.get(key);
    if (!w) return;
    this.waiting.delete(key);
    w(reader);
  }

  private push(row: VmTraceRow): void {
    this.outbox.push(row);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.outbox.length >= 100) { this.flush(); return; }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), 250);
  }

  private flush(): void {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (this.outbox.length === 0) return;
    const rows = this.outbox;
    this.outbox = [];
    this.hooks.emit({ kind: 'vm-trace-rows', rows });
  }

  async stop(reason: string): Promise<void> {
    if (!this.active) return;
    this.active = false;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    for (const w of this.waiting.values()) w(null);
    this.waiting.clear();
    // 正在处理的暂停先处理完（它会继续运行）
    try { await this.busy; } catch { /* 忽略 */ }
    for (const id of this.bps.keys()) {
      try { await this.send('Debugger.removeBreakpoint', { breakpointId: id }); } catch { /* 调试器已断开 */ }
    }
    this.bps.clear();
    this.wasmOpen = [];
    try { await this.send('Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }); } catch { /* 忽略 */ }
    this.flush();
    this.hooks.emit({ kind: 'vm-trace-stopped', reason, total: this.seq, skipped: this.skipped });
  }

  /**
   * 后台：调试器报了一个 WASM 脚本。页面刷新后 V8 沿用同一个脚本时会用同一个编号再报一次：留在里面的旧断点在同一处再下、再撤，清掉
   */
  onWasmScript(scriptId: string): void {
    const sid = String(scriptId);
    if (!this.leftovers.has(sid)) return;
    this.busy = this.busy.then(() => this.leftovers.sweep(this.send, sid)).catch(() => undefined);
  }

  /**
   * 页面刷新、调试器断开：JS 的断点随旧文档失效，不用撤。2026-12-07 gdtv.cn：WASM 的不一定——V8 沿用同一个脚本时还在模块里，
   * 记成留下的（页面刷新时；调试器断开了就管不了了）
   */
  reset(reason: string): void {
    if (!reason.startsWith('页面')) this.leftovers.clear();
    if (!this.active) return;
    if (reason.startsWith('页面')) for (const bp of this.bps.values()) if (bp.kind === 'wasm') this.leftovers.add(bp.sid, [bp.col]);
    this.active = false;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    for (const w of this.waiting.values()) w(null);
    this.waiting.clear();
    this.pendingStep = null;
    this.bps.clear();
    this.wasmOpen = [];
    this.flush();
    this.hooks.emit({ kind: 'vm-trace-stopped', reason, total: this.seq, skipped: this.skipped });
  }
}
