/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来，继续改进」。
 * 用户的检查报告：虚拟机页记录 WASM 导出函数时卡在「正在设断点…」，30 秒后报 Runtime.queryObjects 超时。实测不装插件的 Chrome 里，
 * 这个查堆找 WebAssembly.Instance 的命令在这个页面上一直不返回。
 *
 * 现在不查堆：后台已经按调试器报的 WASM 脚本取了模块的字节（core/wasm-code.ts 读出导出函数入口、出口的字节位置），
 * 断点按位置下在 WASM 脚本上（列号就是字节位置）。停下时只读：
 *   - 入口：参数是 local 作用域里的前几个局部变量；
 *   - 出口（return、最后的 end）：返回值在 wasm-expression-stack 作用域的栈顶（实测 V8 在 WASM 帧里不给 returnValue）；
 *   - 内存：module 作用域里的 memories。
 * 每个值是 V8 的 wasmvalue 对象，Runtime.getProperties 读它的 type、value（不执行页面代码）。
 */
import type { WasmFunc } from '../../core/wasm-code.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

/**
 * 一个 WASM 模块（调试器的脚本编号、地址）和它导出的函数。key：哪一份模块——有网址的是网址，别的是字节的长度和摘要
 * （刷新后同样的字节再编译一次，记录还认得是同一个模块；data: 地址就是整个模块的 Base64，几十万个字符，不拿它当名字）
 */
export interface WasmModuleFuncs { scriptId: string; url: string; funcs: WasmFunc[]; key?: string }

/** 读到的一个 WASM 值：type（i32、i64、f32、f64……），text：十进制写法（JS 拿到的就是这个数；i64 在 JS 里是 BigInt） */
export interface WasmValue { type: string; text: string }

/**
 * 模块的短名：网址最后一段（Wasm.wasm）。2026-12-07 gdtv.cn：页面把模块写成 data:application/wasm;base64,…（68 万个字符）再加载，
 * 原来取最后一个「/」之后的一段，名字成了 Base64 的末尾（M4ACwGAA…Mg==）。data: 地址写「内嵌的 WASM 模块」，其余没有网址的写 WASM 模块
 */
export function wasmModuleName(url: string): string {
  if (/^data:/i.test(url)) return '内嵌的 WASM 模块';
  if (!/^https?:/i.test(url)) return 'WASM 模块';
  const tail = url.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  try { return tail ? decodeURIComponent(tail) : 'WASM 模块'; } catch { return tail; }
}

/**
 * 调用栈里写的模块地址：data: 地址只写长度和摘要（整段 68 万个字符跟着每条记录发给面板太大）。
 * 面板按地址找模块的字节时，把自己手里模块的地址也这样写一遍再比（wasm-panel.ts 的 bytesOf）
 */
export function wasmFrameUrl(url: string): string {
  if (!/^data:/i.test(url) || url.length <= 120) return url;
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  // 不带「/」：面板有的地方只写地址最后一段
  return 'data:（内嵌的 WASM 模块，' + url.length + ' 个字符，' + (h >>> 0).toString(16) + '）';
}

/** 字节的长度和 FNV-1a 摘要：没有网址的模块拿它认是不是同一份 */
export function wasmBytesKey(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return 'bytes:' + bytes.length + ':' + (h >>> 0).toString(16);
}

/** 暂停的顶帧在 WASM 里的位置（脚本编号:字节位置）；不是 WASM 帧给 null */
export function wasmPauseAt(params: any): string | null {
  const top = params?.callFrames?.[0];
  if (!isWasmFrame(top)) return null;
  const loc = top.location ?? {};
  return String(loc.scriptId ?? '') + ':' + Number(loc.columnNumber ?? -1);
}

/** 这次暂停没有命中本会话的断点（hitBreakpoints 是空的） */
export const noHits = (params: any): boolean => !(Array.isArray(params?.hitBreakpoints) && params.hitBreakpoints.length > 0);

/**
 * 2026-12-07 gdtv.cn（用户：「我点击插件的记录加密调用的时候一直断在这个位置了，如果不点记录加密调用就是正常的」，截图停在 WASM 函数入口 0x0f653）。
 * 实测（scratchpad 的 wasm-orphan-probe，真 Chrome，不装扩展，两个调试会话）：页面刷新后 V8 沿用同一个 WASM 脚本（脚本编号不变），
 * 刷新前按脚本编号下的断点还在模块里，每次调用照样停下，可调试器已经不认它了——停下时 hitBreakpoints 是空的，
 * removeBreakpoint 回答成功却撤不掉（刷新后又停了 19 次）；在同一处再下一个、再撤掉，就没有了（之后 0 次）。
 * 按网址（urlRegex）下的刷新后会重新放上、命中时报得出编号、撤得掉。
 *
 * 这里记着这样留在模块里的位置（脚本编号 → 字节位置）：停在其中一处、又没有命中本会话的断点 → 是我们留下的，直接继续；
 * 调试器把这个脚本重新报上来（刷新后同一个脚本会再报一次）时，在每一处再下一个、再撤掉。清的时候临时下的断点停下也认得
 */
export class WasmLeftovers {
  private at = new Map<string, Set<number>>();
  private temp = new Set<string>();

  add(scriptId: string, cols: Iterable<number>): void {
    let s = this.at.get(scriptId);
    if (!s) { s = new Set(); this.at.set(scriptId, s); }
    for (const c of cols) s.add(c);
  }

  /** 不再算留下的（记录又在这一处下好了自己的断点） */
  drop(scriptId: string, col: number): void {
    const s = this.at.get(scriptId);
    if (!s) return;
    s.delete(col);
    if (!s.size) this.at.delete(scriptId);
  }

  get size(): number { let n = 0; for (const s of this.at.values()) n += s.size; return n; }

  has(scriptId: string): boolean { return this.at.has(scriptId); }

  /** 停在留下的某一处（没有命中本会话的断点，或命中的只是清的时候临时下的） */
  matches(params: any): boolean {
    const at = wasmPauseAt(params);
    if (!at) return false;
    const hits: string[] = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    if (!hits.every((h) => this.temp.has(h))) return false;
    const i = at.lastIndexOf(':');
    return this.at.get(at.slice(0, i))?.has(Number(at.slice(i + 1))) ?? false;
  }

  /** 调试器重新报上了这个脚本：每一处再下一个、再撤掉（撤完才从记着的里去掉，清的过程中停下也认得） */
  async sweep(send: (method: string, params?: Record<string, unknown>) => Promise<any>, scriptId: string): Promise<void> {
    const cols = this.at.get(scriptId);
    if (!cols) return;
    for (const col of [...cols]) {
      let id = '';
      try {
        const r = await send('Debugger.setBreakpoint', { location: { scriptId, lineNumber: 0, columnNumber: col } });
        id = String(r?.breakpointId ?? '');
        if (id) { this.temp.add(id); await send('Debugger.removeBreakpoint', { breakpointId: id }); }
      } catch { /* 这一处已经有本会话的断点（记录又下上了），或脚本没了：都不用清 */ }
      if (id) this.temp.delete(id);
      this.drop(scriptId, col);
    }
  }

  clear(): void { this.at.clear(); this.temp.clear(); }
}

/** 这一帧是不是 WASM 的（作用域里有表达式栈） */
export const isWasmFrame = (f: any): boolean => Array.isArray(f?.scopeChain) && f.scopeChain.some((s: any) => s?.type === 'wasm-expression-stack');

async function valueOf(send: Send, o: any): Promise<WasmValue | null> {
  if (!o) return null;
  if (o.type === 'number') return { type: 'f64', text: String(o.unserializableValue ?? o.value) };
  if (o.type === 'bigint') return { type: 'i64', text: String(o.unserializableValue ?? o.description ?? '').replace(/n$/, '') };
  if (o.subtype !== 'wasmvalue' || !o.objectId) return null;
  const pr = await send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true });
  const list: any[] = Array.isArray(pr?.result) ? pr.result : [];
  const type = String(list.find((x) => x?.name === 'type')?.value?.value ?? o.description ?? '');
  const v = list.find((x) => x?.name === 'value')?.value;
  if (!v) return null;
  if (v.type === 'number') return { type, text: String(v.unserializableValue ?? v.value) };
  if (v.type === 'bigint') return { type, text: String(v.unserializableValue ?? v.description ?? '').replace(/n$/, '') };
  if (v.type === 'string') return { type, text: String(v.value) };
  return { type, text: String(v.description ?? v.type) };
}

async function scopeProps(send: Send, frame: any, type: string): Promise<any[] | null> {
  const s = (frame?.scopeChain ?? []).find((x: any) => x?.type === type);
  if (!s?.object?.objectId) return null;
  const pr = await send('Runtime.getProperties', { objectId: s.object.objectId, ownProperties: true });
  return Array.isArray(pr?.result) ? pr.result : null;
}

/** 停在 WASM 函数入口时的参数：局部变量的前 n 个（参数在局部变量的最前面） */
export async function wasmParams(send: Send, frame: any, n: number): Promise<(WasmValue | null)[]> {
  if (n <= 0) return [];
  const list = await scopeProps(send, frame, 'local');
  if (!list) return [];
  return Promise.all(list.slice(0, n).map((x) => valueOf(send, x?.value).catch(() => null)));
}

/** 停在 return、最后的 end 上时表达式栈顶的 n 个值（返回值，先返回的在前） */
export async function wasmStackTop(send: Send, frame: any, n: number): Promise<(WasmValue | null)[]> {
  if (n <= 0) return [];
  const list = await scopeProps(send, frame, 'wasm-expression-stack');
  const st = list?.find((x) => x?.name === 'stack')?.value;
  if (!st?.objectId) return [];
  const pr = await send('Runtime.getProperties', { objectId: st.objectId, ownProperties: true });
  const items = (Array.isArray(pr?.result) ? pr.result : []).filter((x: any) => /^\d+$/.test(String(x?.name))).sort((a: any, b: any) => Number(a.name) - Number(b.name));
  return Promise.all(items.slice(Math.max(0, items.length - n)).map((x: any) => valueOf(send, x?.value).catch(() => null)));
}

/** 这个实例的第一块内存（暂停期间有效的对象编号）；没有内存给 null */
export async function wasmMemory(send: Send, frame: any): Promise<string | null> {
  const list = await scopeProps(send, frame, 'module');
  const mems = list?.find((x) => x?.name === 'memories')?.value;
  if (!mems?.objectId) return null;
  const pr = await send('Runtime.getProperties', { objectId: mems.objectId, ownProperties: true });
  const first = (Array.isArray(pr?.result) ? pr.result : []).find((x: any) => x?.value?.objectId && x.value.className === 'Memory');
  return first?.value?.objectId ?? null;
}

/**
 * 一个模块的导出函数上要下的断点：入口一个，出口（return、最后的 end）各一个。同一个函数导出了几个名字的只下一次；
 * 入口就是出口的（函数体只有一个 end）只下一个，按「两样都是」读
 */
export function wasmBreakpoints(m: WasmModuleFuncs, keep: (f: WasmFunc) => boolean): { f: WasmFunc; at: number; role: 'entry' | 'exit' | 'both' }[] {
  const out: { f: WasmFunc; at: number; role: 'entry' | 'exit' | 'both' }[] = [];
  const seen = new Set<number>();
  for (const f of m.funcs) {
    if (seen.has(f.index) || !keep(f)) continue;
    seen.add(f.index);
    const exits = f.exits.filter((x) => x !== f.entry);
    out.push({ f, at: f.entry, role: exits.length === f.exits.length ? 'entry' : 'both' });
    for (const x of exits) out.push({ f, at: x, role: 'exit' });
  }
  return out;
}

/** Emscripten、wasm-bindgen、Go 的运行时函数（栈、分配内存、初始化）：记录加密调用不记它们（频繁，返回的是地址） */
export const WASM_RUNTIME = /^(?:_?_?wbindgen|__wbg_|__externref|stack(?:Save|Restore|Alloc)$|_?initialize$|__wasm_call_ctors$|_?malloc$|_?free$|_?realloc$|_?calloc$|_?emscripten_|__errno_location$|_?fflush$|setThrew$|dynCall_|__getTypeName$|__embind_|_start$|__cxa_|__funcs_on_exit$|__stdio_exit$|__set_stack_limits$|run$|resume$|getsp$)/;
