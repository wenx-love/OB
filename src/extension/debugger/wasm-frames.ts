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

/** 一个 WASM 模块（调试器的脚本编号、地址）和它导出的函数 */
export interface WasmModuleFuncs { scriptId: string; url: string; funcs: WasmFunc[] }

/** 读到的一个 WASM 值：type（i32、i64、f32、f64……），text：十进制写法（JS 拿到的就是这个数；i64 在 JS 里是 BigInt） */
export interface WasmValue { type: string; text: string }

/** 模块的短名：地址最后一段（Wasm.wasm）；没有地址的写 WASM 模块 */
export function wasmModuleName(url: string): string {
  const tail = url.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  return tail && !/^wasm:/.test(url) ? decodeURIComponent(tail) : 'WASM 模块';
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
