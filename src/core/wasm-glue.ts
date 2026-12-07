/**
 * 2026-12-07 gdtv.cn（用户：X-ITOUCHTV-Ca-Timestamp「写入位置：没找到」，「最好是所有类似的网站都能分析出来，比如另一个网站是TimeStamp，也能分析出来」）。
 * 请求头是 WASM 里生成的：JS 胶水（wasm-bindgen）调用导出函数 a，a 经导入 new Map()、Map.set 把请求头写进 Map 返回给 JS，
 * 经导入 new Date()、getTime() 取当前时间。字段名在 WASM 里是加密的，JS 里没有，按名字找写入位置找不到。
 *
 * 这里只读 JS 胶水的源码（不执行）：
 *   - 每个导入（按名字，例如 __wbg_new0_c0be7df4b6bd481f）在胶水里的函数体做什么：new Date()、Date.now()、getTime()、
 *     new Map()、Map.set、new Object()、给对象设属性、new Headers()、setRequestHeader；
 *   - 胶水里调用某个导出函数的地方（wasm-bindgen 的导出对象就是带 __wbindgen_* 成员的那个变量）、所在的函数（B.a = function …）、
 *     所在的 webpack 模块（265: function (…) {…}）；
 *   - 与 WASM 的调用图（wasm-code.ts）合起来：哪个导出函数沿直接调用会构造 Map / 对象、会读当前时间。
 */
import { reachedImports, type WasmCallGraph } from './wasm-code.js';

export type GlueUse = 'date-new' | 'date-now' | 'get-time' | 'map-new' | 'object-new' | 'headers-new' | 'pair-set' | 'prop-set' | 'xhr-header';

const ID = /^[A-Za-z_$][\w$]*$/;
const esc = (s: string): string => s.replace(/[$]/g, '\\$');

/**
 * 从 open（一个「{」的位置）配对到对应的「}」：跳过字符串、模板字符串、注释（正则字面量不认，胶水里很少见）。
 * 找不到（或超过 limit 个字符）给 -1
 */
export function matchBrace(src: string, open: number, limit = 4_000_000): number {
  let depth = 0;
  const end = Math.min(src.length, open + limit);
  for (let i = open; i < end; i++) {
    const c = src.charCodeAt(i);
    if (c === 123) depth++; // {
    else if (c === 125) { depth--; if (depth === 0) return i; } // }
    else if (c === 34 || c === 39 || c === 96) { // " ' `
      for (i++; i < end; i++) {
        const d = src.charCodeAt(i);
        if (d === 92) { i++; continue; }
        if (d === c) break;
      }
    } else if (c === 47 && src.charCodeAt(i + 1) === 47) { const n = src.indexOf('\n', i); if (n < 0) return -1; i = n; }
    else if (c === 47 && src.charCodeAt(i + 1) === 42) { const n = src.indexOf('*/', i + 2); if (n < 0) return -1; i = n + 1; }
  }
  return -1;
}

/** 导入在胶水里的函数体做什么（只看这几种：当前时间、构造 Map / 对象 / Headers、往里写键值、setRequestHeader） */
export function classifyGlueBody(body: string): GlueUse[] {
  const out: GlueUse[] = [];
  // new Date / new Date()：当前时间；new Date(x) 是按 x 构造，不算
  if (/\bnew\s+Date\b(?!\s*\(\s*[^\s)])/.test(body)) out.push('date-new');
  if (/\bDate\.now\s*\(\s*\)/.test(body)) out.push('date-now');
  if (/\.getTime\s*\(\s*\)/.test(body)) out.push('get-time');
  if (/\bnew\s+Map\b(?!\s*\(\s*[^\s)])/.test(body)) out.push('map-new');
  if (/\bnew\s+Object\b(?!\s*\(\s*[^\s)])|\breturn\s+[\w$]+\(\s*\{\s*\}\s*\)/.test(body)) out.push('object-new');
  if (/\bnew\s+Headers\b(?!\s*\(\s*[^\s)])/.test(body)) out.push('headers-new');
  // x.set(f(…), f(…))：Map.set、Headers.set（两个都是从堆里取的值或从内存读的串）；Uint8Array 的 set(数组, 偏移 >>> 0) 第二个不是调用，不算
  if (/\.(?:set|append)\s*\(\s*[\w$]+\([^()]*\)\s*,\s*[\w$]+\([^()]*\)\s*\)/.test(body)) out.push('pair-set');
  // f(a)[f(b)] = f(c)、Reflect.set(…)：给对象设属性
  if (/[\w$]+\([^()]*\)\s*\[\s*[\w$]+\([^()]*\)\s*\]\s*=\s*[\w$]+\([^()]*\)|\bReflect\.set\s*\(/.test(body)) out.push('prop-set');
  if (/\.setRequestHeader\s*\(/.test(body)) out.push('xhr-header');
  return out;
}

/** 箭头函数不带花括号的函数体：到同一层的「,」「;」或多出来的「)」「}」为止 */
function exprEnd(src: string, from: number, limit = 600): number {
  let depth = 0;
  const end = Math.min(src.length, from + limit);
  for (let i = from; i < end; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth--; }
    else if ((c === ',' || c === ';') && depth === 0) return i;
  }
  return end;
}

/**
 * 胶水里每个导入的定义（imports.wbg.NAME = function (…) {…}、NAME: function、NAME(…) {…}、NAME: (…) => …）：位置、做什么。
 * 只看名字足够长、不会撞上别的标识符的（wasm-bindgen 的导入名带哈希）
 */
export function glueImportUses(src: string, names: readonly string[]): Map<string, { at: number; uses: GlueUse[] }> {
  const out = new Map<string, { at: number; uses: GlueUse[] }>();
  for (const name of new Set(names)) {
    if (name.length < 8 || !ID.test(name)) continue;
    const re = new RegExp('(?:^|[^\\w$])["\']?' + esc(name) + '["\']?\\s*(?:[:=]\\s*(?:function\\b[^(]*\\([^()]*\\)\\s*(\\{)|(?:\\([^()]*\\)|[\\w$]+)\\s*=>\\s*)|\\([^()]*\\)\\s*(\\{))', 'g');
    const m = re.exec(src);
    if (!m) continue;
    const after = m.index + m[0].length;
    let body: string;
    if (m[1] || m[2]) { const e = matchBrace(src, after - 1, 20_000); if (e < 0) continue; body = src.slice(after, e); }
    else if (src[after] === '{') { const e = matchBrace(src, after, 20_000); if (e < 0) continue; body = src.slice(after + 1, e); }
    else body = src.slice(after, exprEnd(src, after));
    out.set(name, { at: m.index + m[0].indexOf(name), uses: classifyGlueBody(body) });
  }
  return out;
}

/** 一处 function 头：赋给谁（B.a、encrypt）、在哪里、几个参数 */
export interface EnclosingFn { label: string | null; at: number; params: number }

const FN_HEAD = /(?:([\w$][\w$.]*)\s*(?:=|:)\s*)?(?:function\b\s*([\w$]*)\s*\(([^()]*)\)|\(([^()]*)\)\s*=>)\s*\{/g;

/** pos 所在的最里层函数（往前 window 个字符里找函数头，配对花括号看包不包住 pos） */
export function enclosingFunction(src: string, pos: number, window = 60_000): EnclosingFn | null {
  const from = Math.max(0, pos - window);
  const heads: { at: number; brace: number; label: string | null; params: number }[] = [];
  FN_HEAD.lastIndex = 0;
  const part = src.slice(from, pos);
  let m: RegExpExecArray | null;
  while ((m = FN_HEAD.exec(part))) {
    const params = (m[3] ?? m[4] ?? '').trim();
    heads.push({ at: from + m.index, brace: from + m.index + m[0].length - 1, label: m[1] ?? (m[2] || null), params: params ? params.split(',').length : 0 });
  }
  for (let i = heads.length - 1, tries = 0; i >= 0 && tries < 400; i--, tries++) {
    const h = heads[i];
    const e = matchBrace(src, h.brace, pos - h.brace + 2_000_000);
    if (e > pos) return { label: h.label, at: h.at, params: h.params };
  }
  return null;
}

/** pos 所在的 webpack 模块（{ 265: function (A, g, I) {…} } 或 265: (…) => {…}）：模块编号 */
export function webpackModuleAt(src: string, pos: number): { id: string; at: number } | null {
  const re = /[{,]\s*(\d+)\s*:\s*(?:function\s*\([^()]*\)|\([^()]*\)\s*=>)\s*\{/g;
  const heads: { id: string; at: number; brace: number }[] = [];
  let m: RegExpExecArray | null;
  const part = src.slice(0, pos);
  while ((m = re.exec(part))) heads.push({ id: m[1], at: m.index + 1, brace: m.index + m[0].length - 1 });
  // 模块不嵌套：离 pos 最近的几个模块头里，包住 pos 的那个
  for (let i = heads.length - 1, tries = 0; i >= 0 && tries < 3; i--, tries++) {
    const e = matchBrace(src, heads[i].brace);
    if (e > pos) return { id: heads[i].id, at: heads[i].at };
  }
  return null;
}

/** 胶水里调用一个导出函数的地方 */
export interface GlueCall { exportName: string; at: number; fn: EnclosingFn | null; module: string | null }

/**
 * 胶水里调用导出函数的地方。wasm-bindgen 的导出对象（wasm、压缩后的 w……）一定会用到 __wbindgen_* 的导出（分配内存、栈指针）：
 * 带这种成员最多的那个变量当导出对象，找「变量.导出名(」
 */
export function glueExportCalls(src: string, exportNames: readonly string[]): GlueCall[] {
  const count = new Map<string, number>();
  const re = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\.__wbindgen_[\w$]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) count.set(m[1], (count.get(m[1]) ?? 0) + 1);
  const recv = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!recv) return [];
  const out: GlueCall[] = [];
  for (const name of new Set(exportNames)) {
    if (!ID.test(name) || /^__wbindgen|^__wbg_/.test(name)) continue;
    const cr = new RegExp('(?:^|[^\\w$.])' + esc(recv) + '\\.' + esc(name) + '\\s*\\(', 'g');
    let k = 0;
    while ((m = cr.exec(src)) && k++ < 5) {
      const at = m.index + m[0].indexOf(recv);
      out.push({ exportName: name, at, fn: enclosingFunction(src, at), module: webpackModuleAt(src, at)?.id ?? null });
    }
  }
  return out;
}

/** 构造请求头容器的导出函数 */
export interface WasmBuilder {
  exportName: string;
  index: number;
  /** 构造什么、往里写键值：Map、对象、Headers；或直接 setRequestHeader */
  container: 'Map' | '对象' | 'Headers' | 'setRequestHeader';
  /** 沿直接调用会读当前时间：怎么读的 */
  clock: 'new Date().getTime()' | 'Date.now()' | null;
  /** 路上有间接调用（可能还调用了别的导入） */
  open: boolean;
}

/** 沿直接调用会构造 Map / 对象 / Headers 并往里写键值（或直接 setRequestHeader）的导出函数 */
export function wasmBuilders(g: WasmCallGraph, uses: ReadonlyMap<string, { uses: GlueUse[] }>): WasmBuilder[] {
  const out: WasmBuilder[] = [];
  for (const e of g.exports) {
    if (e.index < g.imported || /^__wbindgen|^__wbg_/.test(e.name)) continue;
    const { imports, open } = reachedImports(g, e.index);
    const all = new Set<GlueUse>();
    for (const i of imports) for (const u of uses.get(g.importNames[i])?.uses ?? []) all.add(u);
    const container = all.has('xhr-header') ? 'setRequestHeader'
      : all.has('map-new') && all.has('pair-set') ? 'Map'
      : all.has('headers-new') && all.has('pair-set') ? 'Headers'
      : all.has('object-new') && all.has('prop-set') ? '对象' : null;
    if (!container) continue;
    const clock = all.has('date-new') && all.has('get-time') ? 'new Date().getTime()' : all.has('date-now') ? 'Date.now()' : null;
    out.push({ exportName: e.name, index: e.index, container, clock, open });
  }
  return out;
}
