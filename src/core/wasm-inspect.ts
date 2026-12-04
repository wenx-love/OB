/**
 * 2026-12-04 路线第 7 项（docs/ROADMAP.md）：WASM 模块的结构（Skill：references/wasm-static-analysis-playbook.md 第一层，
 * 对应 scripts/tools/wasm_module_inspect.py）。只读字节：段表、类型、导入、导出、函数 / 内存 / 表 / 全局的个数、起始函数、
 * 自定义段（name 段里的函数名、producers 段里的编译器）。不解码函数体（不反汇编），也不实例化（不执行模块）。
 * 有了导入（模块要页面提供什么）和导出（哪个像签名函数、参数与返回值类型），就能决定在页面里记录哪个导出的调用。
 */

export interface WasmFuncType { params: string[]; results: string[] }

export interface WasmImport { module: string; name: string; kind: 'func' | 'table' | 'memory' | 'global' | 'tag'; detail: string; type?: WasmFuncType }
export interface WasmExport { name: string; kind: 'func' | 'table' | 'memory' | 'global' | 'tag'; index: number; type?: WasmFuncType; /** name 段里的内部名字 */ internalName?: string }

export interface WasmModuleInfo {
  size: number;
  version: number;
  sections: { id: number; name: string; size: number }[];
  types: WasmFuncType[];
  imports: WasmImport[];
  exports: WasmExport[];
  /** 导入的函数个数、模块自己定义的函数个数 */
  functions: { imported: number; defined: number };
  memories: { min: number; max: number | null; shared: boolean; imported: boolean }[];
  tables: number;
  globals: number;
  start: number | null;
  dataSegments: number;
  customSections: string[];
  /** producers 段：编译器与语言（例如 rustc、clang、Emscripten） */
  producers: string[];
  /** 按导入的名字猜的工具链：wasm-bindgen、Emscripten、Go、WASI…… */
  toolchain: string | null;
  /** 名字像签名、加解密、摘要的导出函数 */
  signerLike: string[];
}

const SECTION_NAMES: Record<number, string> = { 0: 'custom', 1: 'type', 2: 'import', 3: 'function', 4: 'table', 5: 'memory', 6: 'global', 7: 'export', 8: 'start', 9: 'element', 10: 'code', 11: 'data', 12: 'datacount', 13: 'tag' };
const KINDS = ['func', 'table', 'memory', 'global', 'tag'] as const;
const MAX_VECTOR = 1_000_000;

function valType(b: number): string {
  switch (b) {
    case 0x7f: return 'i32';
    case 0x7e: return 'i64';
    case 0x7d: return 'f32';
    case 0x7c: return 'f64';
    case 0x7b: return 'v128';
    case 0x70: return 'funcref';
    case 0x6f: return 'externref';
    default: return '0x' + b.toString(16);
  }
}

class Reader {
  constructor(public b: Uint8Array, public p = 0, public end = b.length) {}
  byte(): number { if (this.p >= this.end) throw new Error('字节不够（位置 ' + this.p + '）'); return this.b[this.p++]; }
  u32(): number {
    let result = 0, shift = 0;
    for (let i = 0; i < 5; i++) {
      const x = this.byte();
      result += (x & 0x7f) * 2 ** shift;
      if ((x & 0x80) === 0) return result;
      shift += 7;
    }
    throw new Error('LEB128 太长');
  }
  /** 有符号 LEB128（只用来跳过，例如 i64 常量） */
  skipLeb(): void { for (let i = 0; i < 10; i++) if ((this.byte() & 0x80) === 0) return; throw new Error('LEB128 太长'); }
  vec(): number { const n = this.u32(); if (n > MAX_VECTOR) throw new Error('向量太长：' + n); return n; }
  name(): string {
    const n = this.vec();
    if (this.p + n > this.end) throw new Error('名字越界');
    const s = new TextDecoder('utf-8', { fatal: false }).decode(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  }
  limits(): { min: number; max: number | null; shared: boolean } {
    const flag = this.byte();
    const min = this.u32();
    const max = flag & 1 ? this.u32() : null;
    return { min, max, shared: (flag & 2) !== 0 };
  }
  /** 常量表达式（全局的初值、数据段的偏移）：跳到 end */
  skipConstExpr(): void {
    for (let guard = 0; guard < 64; guard++) {
      const op = this.byte();
      if (op === 0x0b) return;
      if (op === 0x41 || op === 0x42 || op === 0x23 || op === 0xd2) this.skipLeb();
      else if (op === 0x43) this.p += 4;
      else if (op === 0x44) this.p += 8;
      else if (op === 0xd0) this.byte();
      else if (op === 0xfd) { this.u32(); this.p += 16; }
    }
    throw new Error('常量表达式太长');
  }
}

export function sigText(t: WasmFuncType | undefined): string {
  if (!t) return '';
  return '(' + t.params.join(', ') + ') → ' + (t.results.length === 0 ? 'void' : t.results.join(', '));
}

const SIGNER = /sign|encrypt|decrypt|crypt|hash|md5|sha|hmac|aes|sm[234]|token|encode|decode|digest|nonce|cipher|verify|key/i;

export function inspectWasm(bytes: Uint8Array): WasmModuleInfo {
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('不是 WASM 模块（开头不是 \\0asm）');
  const version = bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24);
  const info: WasmModuleInfo = {
    size: bytes.length, version, sections: [], types: [], imports: [], exports: [], functions: { imported: 0, defined: 0 },
    memories: [], tables: 0, globals: 0, start: null, dataSegments: 0, customSections: [], producers: [], toolchain: null, signerLike: [],
  };
  const funcTypeIdx: number[] = []; // 全部函数（先导入、后定义）的类型下标
  const names = new Map<number, string>();
  const r = new Reader(bytes, 8);
  let sections = 0;
  while (r.p < bytes.length) {
    if (++sections > 4096) throw new Error('段太多');
    const id = r.byte();
    const size = r.u32();
    const start = r.p;
    const end = start + size;
    if (end > bytes.length) throw new Error('第 ' + sections + ' 段越界');
    const s = new Reader(bytes, start, end);
    let name = SECTION_NAMES[id] ?? 'unknown-' + id;
    try {
      switch (id) {
        case 0: {
          const cname = s.name();
          name = 'custom:' + cname;
          info.customSections.push(cname);
          if (cname === 'name') {
            // 子段 1：函数名
            while (s.p < end) {
              const sub = s.byte();
              const subSize = s.u32();
              const subEnd = s.p + subSize;
              if (sub === 1) {
                const n = s.vec();
                for (let i = 0; i < n; i++) { const idx = s.u32(); names.set(idx, s.name()); }
              }
              s.p = subEnd;
            }
          } else if (cname === 'producers') {
            const n = s.vec();
            for (let i = 0; i < n; i++) {
              const field = s.name();
              const m = s.vec();
              for (let j = 0; j < m; j++) { const v = s.name(); const ver = s.name(); info.producers.push(field + ': ' + v + (ver ? ' ' + ver : '')); }
            }
          }
          break;
        }
        case 1: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const form = s.byte();
            if (form !== 0x60) throw new Error('不认识的类型 0x' + form.toString(16));
            const params = Array.from({ length: s.vec() }, () => valType(s.byte()));
            const results = Array.from({ length: s.vec() }, () => valType(s.byte()));
            info.types.push({ params, results });
          }
          break;
        }
        case 2: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const module = s.name();
            const nm = s.name();
            const k = s.byte();
            const kind = KINDS[k] ?? 'func';
            if (k === 0) {
              const ti = s.u32();
              funcTypeIdx.push(ti);
              info.functions.imported++;
              info.imports.push({ module, name: nm, kind, detail: sigText(info.types[ti]), type: info.types[ti] });
            } else if (k === 1) {
              const et = valType(s.byte());
              const l = s.limits();
              info.tables++;
              info.imports.push({ module, name: nm, kind, detail: et + ' ' + l.min + (l.max !== null ? '–' + l.max : '') });
            } else if (k === 2) {
              const l = s.limits();
              info.memories.push({ ...l, imported: true });
              info.imports.push({ module, name: nm, kind, detail: l.min + (l.max !== null ? '–' + l.max : '') + ' 页' + (l.shared ? '（共享）' : '') });
            } else if (k === 3) {
              const vt = valType(s.byte());
              const mut = s.byte();
              info.globals++;
              info.imports.push({ module, name: nm, kind, detail: (mut ? 'mut ' : '') + vt });
            } else if (k === 4) {
              s.byte(); s.u32();
              info.imports.push({ module, name: nm, kind, detail: '' });
            } else throw new Error('不认识的导入种类 ' + k);
          }
          break;
        }
        case 3: {
          const n = s.vec();
          for (let i = 0; i < n; i++) funcTypeIdx.push(s.u32());
          info.functions.defined = n;
          break;
        }
        case 4: { const n = s.vec(); for (let i = 0; i < n; i++) { s.byte(); s.limits(); } info.tables += n; break; }
        case 5: { const n = s.vec(); for (let i = 0; i < n; i++) info.memories.push({ ...s.limits(), imported: false }); break; }
        case 6: { const n = s.vec(); for (let i = 0; i < n; i++) { s.byte(); s.byte(); s.skipConstExpr(); } info.globals += n; break; }
        case 7: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const nm = s.name();
            const k = s.byte();
            const index = s.u32();
            const kind = KINDS[k] ?? 'func';
            const ex: WasmExport = { name: nm, kind, index };
            if (k === 0) ex.type = info.types[funcTypeIdx[index]];
            info.exports.push(ex);
          }
          break;
        }
        case 8: info.start = s.u32(); break;
        case 11: info.dataSegments = s.vec(); break;
        default: break;
      }
    } catch (e: any) {
      throw new Error((SECTION_NAMES[id] ?? id) + ' 段：' + String(e?.message ?? e));
    }
    info.sections.push({ id, name, size });
    r.p = end;
  }
  // export 段在 function 段之后：类型下标那时已经齐了；name 段在最后
  for (const ex of info.exports) {
    if (ex.kind !== 'func') continue;
    ex.type ??= info.types[funcTypeIdx[ex.index]];
    const nm = names.get(ex.index);
    if (nm && nm !== ex.name) ex.internalName = nm;
  }
  const modules = new Set(info.imports.map((i) => i.module));
  const importNames = info.imports.map((i) => i.name).join(' ');
  info.toolchain = /__wbindgen|__wbg_/.test(importNames) ? 'wasm-bindgen（Rust）'
    : modules.has('wasi_snapshot_preview1') || modules.has('wasi_unstable') ? 'WASI'
    : modules.has('go') || modules.has('gojs') ? 'Go'
    : /emscripten|_emscripten_|__syscall|invoke_/.test(importNames) || (modules.has('env') && modules.has('wasi_snapshot_preview1')) ? 'Emscripten'
    : info.producers.some((p) => /rustc/.test(p)) ? 'Rust'
    : info.producers.some((p) => /clang|C\b|C\+\+/.test(p)) ? 'C/C++'
    : null;
  info.signerLike = info.exports.filter((e) => e.kind === 'func' && (SIGNER.test(e.name) || SIGNER.test(e.internalName ?? ''))).map((e) => e.name);
  return info;
}

/** 字节在内存里的预览：可打印的按文字（到 0 字节为止），否则十六进制 */
export function memoryText(bytes: number[]): { text: string; printable: boolean } {
  let n = bytes.indexOf(0);
  if (n < 0) n = bytes.length;
  const head = bytes.slice(0, n);
  const printable = head.length >= 2 && head.every((b) => (b >= 0x20 && b < 0x7f) || b === 9 || b === 10 || b === 13 || b >= 0x80);
  if (printable) {
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(head)), printable: true }; } catch { /* 不是 UTF-8 */ }
  }
  return { text: bytes.slice(0, 64).map((b) => b.toString(16).padStart(2, '0')).join(' '), printable: false };
}
