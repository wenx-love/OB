/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来，继续改进」。
 * 用户的检查报告：虚拟机页记录 WASM 导出函数时卡在「正在设断点…」，30 秒后报 Runtime.queryObjects 超时（实测不装插件的 Chrome 里
 * 这个查堆的命令在这个页面上也一直不返回）；sign 是 Wasm.wasm 的导出函数 encrypt(offset, 秒级时间戳) 的返回值。
 *
 * 这里只读 WASM 模块的字节（不执行、不实例化）：
 *   - 每个导出函数第一条指令、每个 return 和最后那个 end 在模块里的字节位置。调试器里 WASM 脚本的列号就是字节位置，按这些位置下断点：
 *     停在入口时参数是前几个局部变量，停在出口时返回值在表达式栈顶（实测 V8 在 WASM 帧里不给 returnValue）。不用查堆找实例；
 *   - 函数体是一串不分支、不调用、不读写内存的整数运算（只用参数和常量）时，写成算式，并且能拿记录到的参数按 WASM 的规则重算（32、64 位回绕，
 *     除法向 0 取整），核对返回值。
 */

export interface WasmFunc {
  /** 导出的名字 */
  name: string;
  /** 函数下标（导入的函数在前） */
  index: number;
  params: string[];
  results: string[];
  /** 第一条指令的字节位置（局部变量声明之后） */
  entry: number;
  /** 每个 return 和最后那个 end 的字节位置（停在这里时返回值在表达式栈顶） */
  exits: number[];
  /** 函数体到哪里（最后那个 end 之后） */
  end: number;
  /** 指令没认全（有不认识的操作码）：出口只有最后的 end */
  partial?: boolean;
}

const MAX_EXPORTS = 256;
/** 一个函数体太大的不逐条看（出口只取最后的 end）：几百 KB 的函数逐条解码在后台要好一会儿 */
const MAX_SCAN_BODY = 2_000_000;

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

class R {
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
  /** 有符号 LEB128（i32、i64 常量） */
  sleb(bits: number): bigint {
    let result = 0n, shift = 0n, x = 0;
    for (let i = 0; i < Math.ceil(bits / 7); i++) {
      x = this.byte();
      result |= BigInt(x & 0x7f) << shift;
      shift += 7n;
      if ((x & 0x80) === 0) {
        if (x & 0x40) result -= 1n << shift;
        return BigInt.asIntN(bits, result);
      }
    }
    throw new Error('LEB128 太长');
  }
  skipLeb(): void { for (let i = 0; i < 10; i++) if ((this.byte() & 0x80) === 0) return; throw new Error('LEB128 太长'); }
  vec(): number { const n = this.u32(); if (n > 1_000_000) throw new Error('向量太长：' + n); return n; }
  name(): string {
    const n = this.vec();
    if (this.p + n > this.end) throw new Error('名字越界');
    const s = new TextDecoder('utf-8', { fatal: false }).decode(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  }
  limits(): void { const flag = this.byte(); this.u32(); if (flag & 1) this.u32(); }
  skipConstExpr(): void {
    for (let guard = 0; guard < 64; guard++) {
      const op = this.byte();
      if (op === 0x0b) return;
      if (op === 0x41 || op === 0x42 || op === 0x23 || op === 0xd2) this.skipLeb();
      else if (op === 0x43) this.p += 4;
      else if (op === 0x44) this.p += 8;
      else if (op === 0xd0) this.skipLeb();
      else if (op === 0xfd) { this.u32(); this.p += 16; }
    }
    throw new Error('常量表达式太长');
  }
}

/** 块类型：0x40（空）、一个字节的值类型、(ref null? 堆类型)、或类型下标（s33） */
function skipBlockType(r: R): void {
  const x = r.b[r.p];
  if (x === 0x63 || x === 0x64) { r.p++; r.skipLeb(); return; }
  if (x >= 0x40 && x <= 0x7f) { r.p++; return; }
  r.skipLeb();
}
/** 内存参数：对齐（第 6 位表示后面跟着内存下标）、偏移 */
function skipMemArg(r: R): void {
  const align = r.u32();
  if (align & 0x40) r.u32();
  r.skipLeb();
}

/** 跳过一条指令的立即数；不认识的操作码抛出 */
function skipImmediates(r: R, op: number): void {
  if ((op >= 0x45 && op <= 0xc4) || op === 0x00 || op === 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b || op === 0xd1 || op === 0xd3 || op === 0xd5 || op === 0x0a || op === 0x19) return;
  switch (op) {
    case 0x02: case 0x03: case 0x04: case 0x06: skipBlockType(r); return;
    case 0x07: case 0x08: case 0x09: case 0x18: case 0x0c: case 0x0d: case 0x10: case 0x12: case 0x14: case 0x15:
    case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0xd2: case 0xd4: case 0xd6:
      r.u32(); return;
    case 0x0e: { const n = r.vec(); for (let i = 0; i <= n; i++) r.u32(); return; }
    case 0x11: case 0x13: r.u32(); r.u32(); return;
    case 0x1c: { const n = r.vec(); for (let i = 0; i < n; i++) { const t = r.byte(); if (t === 0x63 || t === 0x64) r.skipLeb(); } return; }
    case 0x3f: case 0x40: r.u32(); return;
    case 0x41: case 0x42: r.skipLeb(); return;
    case 0x43: r.p += 4; return;
    case 0x44: r.p += 8; return;
    case 0xd0: r.skipLeb(); return;
    case 0xfc: {
      const sub = r.u32();
      if (sub <= 7) return;
      if (sub === 8) { r.u32(); r.u32(); return; }
      if (sub === 9 || sub === 13 || sub === 15 || sub === 16 || sub === 17) { r.u32(); return; }
      if (sub === 10 || sub === 12 || sub === 14) { r.u32(); r.u32(); return; }
      if (sub === 11) { r.u32(); return; }
      throw new Error('不认识的指令 0xfc ' + sub);
    }
    case 0xfd: {
      const sub = r.u32();
      if (sub <= 11 || sub === 92 || sub === 93) { skipMemArg(r); return; }
      if (sub === 12 || sub === 13) { r.p += 16; return; }
      if (sub >= 21 && sub <= 34) { r.p += 1; return; }
      if (sub >= 84 && sub <= 91) { skipMemArg(r); r.p += 1; return; }
      return;
    }
    case 0xfe: {
      const sub = r.u32();
      if (sub === 3) { r.p += 1; return; }
      skipMemArg(r);
      return;
    }
    default:
      if (op >= 0x28 && op <= 0x3e) { skipMemArg(r); return; }
      throw new Error('不认识的指令 0x' + op.toString(16));
  }
}

/** 一个函数体里的出口：每个 return，和最后的 end。认不全时只给最后的 end */
function scanExits(b: Uint8Array, entry: number, end: number): { exits: number[]; partial: boolean } {
  const last = end - 1;
  if (end - entry > MAX_SCAN_BODY) return { exits: [last], partial: true };
  const r = new R(b, entry, end);
  const exits: number[] = [];
  let depth = 0;
  try {
    while (r.p < end) {
      const at = r.p;
      const op = r.byte();
      if (op === 0x0b) { if (depth === 0) { exits.push(at); return { exits, partial: at !== last }; } depth--; continue; }
      if (op === 0x18) { depth--; r.u32(); continue; }
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) depth++;
      if (op === 0x1f) { depth++; skipBlockType(r); const n = r.vec(); for (let i = 0; i < n; i++) { const k = r.byte(); if (k < 2) r.u32(); r.u32(); } continue; }
      if (op === 0x0f) exits.push(at);
      skipImmediates(r, op);
    }
  } catch { /* 有不认识的指令：只用最后的 end */ }
  return { exits: [last], partial: true };
}

interface Body { start: number; entry: number; end: number; locals: string[] }

interface Parsed {
  types: { params: string[]; results: string[] }[]; funcType: number[]; imported: number; exports: { name: string; index: number }[]; bodies: Body[];
  /** 导入的函数的名字（按函数下标） */
  importNames: string[];
  /** 数据段：在模块里的字节范围、写到内存的地址（主动段的偏移是 i32 常量时） */
  data: { start: number; end: number; address: number | null }[];
}

function parseModule(b: Uint8Array): Parsed {
  if (b.length < 8 || b[0] !== 0x00 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) throw new Error('不是 WASM 模块（开头不是 \\0asm）');
  const out: Parsed = { types: [], funcType: [], imported: 0, exports: [], bodies: [], importNames: [], data: [] };
  const r = new R(b, 8);
  while (r.p < b.length) {
    const id = r.byte();
    const size = r.u32();
    const start = r.p;
    const end = start + size;
    if (end > b.length) throw new Error('段越界');
    const s = new R(b, start, end);
    if (id === 1) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const form = s.byte();
        if (form !== 0x60) { out.types.push({ params: [], results: [] }); break; }
        const params = Array.from({ length: s.vec() }, () => valType(s.byte()));
        const results = Array.from({ length: s.vec() }, () => valType(s.byte()));
        out.types.push({ params, results });
      }
    } else if (id === 2) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        s.name();
        const nm = s.name();
        const k = s.byte();
        if (k === 0) { out.funcType.push(s.u32()); out.imported++; out.importNames.push(nm); }
        else if (k === 1) { s.byte(); s.limits(); }
        else if (k === 2) s.limits();
        else if (k === 3) { s.byte(); s.byte(); }
        else if (k === 4) { s.byte(); s.u32(); }
        else throw new Error('不认识的导入种类 ' + k);
      }
    } else if (id === 3) {
      const n = s.vec();
      for (let i = 0; i < n; i++) out.funcType.push(s.u32());
    } else if (id === 7) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const name = s.name();
        const k = s.byte();
        const index = s.u32();
        if (k === 0 && out.exports.length < MAX_EXPORTS) out.exports.push({ name, index });
      }
    } else if (id === 10) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const sz = s.u32();
        const bodyStart = s.p;
        const bodyEnd = bodyStart + sz;
        const locals: string[] = [];
        const groups = s.vec();
        for (let g = 0; g < groups; g++) {
          const cnt = s.u32();
          const t = valType(s.byte());
          for (let k = 0; k < cnt && locals.length < 50_000; k++) locals.push(t);
        }
        out.bodies.push({ start: bodyStart, entry: s.p, end: bodyEnd, locals });
        s.p = bodyEnd;
      }
    } else if (id === 11) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const flag = s.u32();
        let address: number | null = null;
        if (flag === 0 || flag === 2) {
          if (flag === 2) s.u32();
          // 偏移是 i32.const N（再接 end）时记下地址；别的写法（global.get……）不知道地址
          if (s.b[s.p] === 0x41) {
            const save = s.p;
            s.p++;
            const v = Number(s.sleb(32));
            if (s.b[s.p] === 0x0b) { s.p++; address = v >>> 0; } else { s.p = save; s.skipConstExpr(); }
          } else s.skipConstExpr();
        } else if (flag !== 1) break;
        const len = s.u32();
        if (s.p + len > end) break;
        out.data.push({ start: s.p, end: s.p + len, address });
        s.p += len;
      }
    }
    r.p = end;
  }
  return out;
}

/** 导出的函数：参数、返回值的类型，入口、出口的字节位置 */
export function exportedFunctions(bytes: Uint8Array): WasmFunc[] {
  const m = parseModule(bytes);
  const out: WasmFunc[] = [];
  for (const e of m.exports) {
    const body = m.bodies[e.index - m.imported];
    if (!body) continue; // 导出的是导入的函数（没有函数体）
    const t = m.types[m.funcType[e.index]] ?? { params: [], results: [] };
    const { exits, partial } = scanExits(bytes, body.entry, body.end);
    out.push({ name: e.name, index: e.index, params: t.params, results: t.results, entry: body.entry, exits, end: body.end, ...(partial ? { partial: true } : {}) });
  }
  return out;
}

// ── 调用图 ───────────────────────────────────────────────────────────
// 2026-12-07 gdtv.cn（用户：X-ITOUCHTV-Ca-Timestamp「写入位置：没找到」；实际是 WASM 导出函数 a 经导入 new Date()、getTime() 取当前时间，
// 经导入 new Map()、Map.set 把请求头写进 Map 返回给 JS。「最好是所有类似的网站都能分析出来」）：
// 每个函数直接调用了哪些函数（call、return_call），从一个导出函数沿直接调用能走到哪些导入。
// 间接调用（call_indirect、call_ref）不跟：走到的导入一定会被调用到（只要那条路径执行），走不到的不能说一定不调用

export interface WasmCallGraph {
  /** 导入的函数个数（函数下标里排在前面） */
  imported: number;
  /** 导入的函数的名字（按函数下标） */
  importNames: string[];
  /** 导出的函数 */
  exports: { name: string; index: number }[];
  /** 模块自己定义的函数（下标减去 imported）：直接调用的函数下标 */
  callees: number[][];
  /** 有间接调用、或指令没认全（直接调用可能没列全） */
  open: boolean[];
}

export function wasmCallGraph(bytes: Uint8Array): WasmCallGraph {
  const m = parseModule(bytes);
  const callees: number[][] = [];
  const open: boolean[] = [];
  for (const body of m.bodies) {
    const out = new Set<number>();
    let o = false;
    if (body.end - body.entry > MAX_SCAN_BODY) o = true;
    else {
      const r = new R(bytes, body.entry, body.end);
      try {
        while (r.p < body.end) {
          const op = r.byte();
          if (op === 0x10 || op === 0x12) { out.add(r.u32()); continue; }
          if (op === 0x11 || op === 0x13 || op === 0x14 || op === 0x15) o = true;
          if (op === 0x1f) { skipBlockType(r); const n = r.vec(); for (let i = 0; i < n; i++) { const k = r.byte(); if (k < 2) r.u32(); r.u32(); } continue; }
          skipImmediates(r, op);
        }
      } catch { o = true; }
    }
    callees.push([...out]);
    open.push(o);
  }
  return { imported: m.imported, importNames: m.importNames, exports: m.exports, callees, open };
}

/** 从函数 from 沿直接调用走到的导入（导入的函数下标）；open：路上有间接调用或没认全的函数（可能还调用了别的） */
export function reachedImports(g: WasmCallGraph, from: number): { imports: Set<number>; open: boolean } {
  const imports = new Set<number>();
  if (from < g.imported) { imports.add(from); return { imports, open: false }; }
  const seen = new Set<number>([from]);
  const todo = [from];
  let open = false;
  while (todo.length) {
    const f = todo.pop()!;
    const i = f - g.imported;
    if (g.open[i]) open = true;
    for (const c of g.callees[i] ?? []) {
      if (c < g.imported) { imports.add(c); continue; }
      if (seen.has(c)) continue;
      seen.add(c);
      todo.push(c);
    }
  }
  return { imports, open };
}

/**
 * 数据段里有没有这串字（ASCII；caseless：不分大小写，请求头的名字不分大小写）。
 * 字符串被模块加密、运行时才解出来的（gdtv 的 lizhi.wasm 就是），这里找不到
 */
export function dataHasText(bytes: Uint8Array, text: string, caseless: boolean): boolean {
  if (!text || /[^\x20-\x7e]/.test(text)) return false;
  const m = parseModule(bytes);
  const low = (c: number): number => (caseless && c >= 0x41 && c <= 0x5a ? c + 32 : c);
  const want = Array.from(caseless ? text.toLowerCase() : text, (c) => c.charCodeAt(0));
  for (const d of m.data) {
    for (let i = d.start; i + want.length <= d.end; i++) {
      if (low(bytes[i]) !== want[0]) continue;
      let k = 1;
      while (k < want.length && low(bytes[i + k]) === want[k]) k++;
      if (k === want.length) return true;
    }
  }
  return false;
}

/**
 * 2026-12-23 waimaoxia 登录接口 sign：sign 是 Go 编译的 WASM 在运行时挂到 window 上的函数，
 * HMAC-SHA256 的密钥是 "waimaoxia.net-" + 请求字段...，消息是 "waimaoxia"。这些常量都在 WASM 数据段里，
 * 但 Go 会把相邻字符串常量紧挨着放（十六进制表 0123456789abcdef 后面直接粘着 waimaoxia.net），
 * 所以除了整段可打印串，还按常见形态拆出：格式模板（%s-%s-…）、域名/主机名、去掉前面粘着的十六进制字符后的域名、
 * 域名的首段（Go 链接器会把相同前缀共享成同一个字符串，如 waimaoxia 与 waimaoxia.net）。
 * 只读字节，不实例化；运行时加密/解出来的字符串这里找不到。
 */
export function wasmStringTokens(bytes: Uint8Array): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string): void => {
    if (s.length < 3 || s.length > 80 || seen.has(s) || /[^\x20-\x7e]/.test(s)) return;
    seen.add(s);
    out.push(s);
  };
  let mod: Parsed;
  try { mod = parseModule(bytes); } catch { return out; }
  const scan = (run: string): void => {
    // 格式模板：%s-%s-%s-%s-%s-%s-%s
    for (const mt of run.matchAll(/%[sdvq](?:[-_.:/]%[sdvq])+/g)) add(mt[0]);
    // 域名/主机名（及其去掉前置十六进制表、首段后的形态）
    for (const mt of run.matchAll(/[A-Za-z0-9][A-Za-z0-9.-]{2,60}\.[A-Za-z]{2,10}/g)) {
      const raw = mt[0];
      const cleaned = raw.replace(/^[0-9a-f]+/, '');
      const forms = cleaned !== raw && cleaned.length >= 4 ? [raw, cleaned] : [raw];
      for (const form of forms) {
        add(form);
        const host = form.split('.')[0];
        if (host.length >= 3 && /^[a-z][a-z0-9_-]*$/i.test(host)) add(host);
      }
    }
  };
  for (const d of mod.data) {
    let run = '';
    const flush = (): void => { if (run.length >= 4) scan(run); run = ''; };
    for (let i = d.start; i < d.end; i++) {
      const c = bytes[i];
      if (c >= 0x20 && c <= 0x7e) run += String.fromCharCode(c);
      else flush();
    }
    flush();
  }
  return out.slice(0, 160);
}

// ── 算式 ──────────────────────────────────────────────────────────────

export type IntType = 'i32' | 'i64';
export type WExpr =
  | { k: 'param'; i: number; t: IntType }
  | { k: 'const'; v: bigint; t: IntType }
  | { k: 'un'; op: string; a: WExpr; t: IntType }
  | { k: 'bin'; op: string; a: WExpr; b: WExpr; t: IntType }
  | { k: 'sel'; c: WExpr; a: WExpr; b: WExpr; t: IntType };

const BIN32: Record<number, string> = {
  0x6a: 'add', 0x6b: 'sub', 0x6c: 'mul', 0x6d: 'div_s', 0x6e: 'div_u', 0x6f: 'rem_s', 0x70: 'rem_u', 0x71: 'and', 0x72: 'or', 0x73: 'xor',
  0x74: 'shl', 0x75: 'shr_s', 0x76: 'shr_u', 0x77: 'rotl', 0x78: 'rotr',
};
const CMP: string[] = ['eq', 'ne', 'lt_s', 'lt_u', 'gt_s', 'gt_u', 'le_s', 'le_u', 'ge_s', 'ge_u'];
const MAX_NODES = 200;

function size(e: WExpr): number {
  switch (e.k) {
    case 'param': case 'const': return 1;
    case 'un': return 1 + size(e.a);
    case 'bin': return 1 + size(e.a) + size(e.b);
    case 'sel': return 1 + size(e.c) + size(e.a) + size(e.b);
  }
}

/**
 * 函数体写成算式：只有参数、局部变量、整数常量和整数运算（不分支、不调用、不读写内存、不用全局变量、没有浮点）时给出 expr，
 * 否则给出原因。只认一个返回值的
 */
export function functionExpr(bytes: Uint8Array, f: WasmFunc): { expr: WExpr } | { why: string } {
  if (f.results.length !== 1 || (f.results[0] !== 'i32' && f.results[0] !== 'i64')) return { why: f.results.length ? '返回的不是整数' : '没有返回值' };
  if (f.params.some((p) => p !== 'i32' && p !== 'i64')) return { why: '参数里有不是整数的' };
  const m = parseModule(bytes);
  const body = m.bodies[f.index - m.imported];
  if (!body) return { why: '没有函数体' };
  if (body.end - body.entry > 4096) return { why: '函数体太长' };
  if (body.locals.some((t) => t !== 'i32' && t !== 'i64')) return { why: '局部变量里有不是整数的' };
  const types: IntType[] = [...f.params, ...body.locals] as IntType[];
  const env: WExpr[] = types.map((t, i) => (i < f.params.length ? { k: 'param', i, t } : { k: 'const', v: 0n, t }));
  const stack: WExpr[] = [];
  const r = new R(bytes, body.entry, body.end);
  const pop = (): WExpr => { const x = stack.pop(); if (!x) throw new Error('栈空了'); return x; };
  const push = (e: WExpr): void => { if (size(e) > MAX_NODES) throw new Error('算式太长'); stack.push(e); };
  try {
    while (r.p < body.end) {
      const op = r.byte();
      if (op === 0x0b || op === 0x0f) {
        // 最后的 end，或者 return（之后的指令走不到）
        if (op === 0x0b && r.p !== body.end) return { why: '有分支或循环' };
        const res = pop();
        return { expr: res };
      }
      if (op === 0x01) continue;
      if (op === 0x1a) { pop(); continue; }
      if (op === 0x1b) { const c = pop(); const b = pop(); const a = pop(); push({ k: 'sel', c, a, b, t: a.t }); continue; }
      if (op === 0x20) { const i = r.u32(); const e = env[i]; if (!e) return { why: '读了不存在的局部变量' }; push(e); continue; }
      if (op === 0x21 || op === 0x22) { const i = r.u32(); if (i >= env.length) return { why: '写了不存在的局部变量' }; const v = pop(); env[i] = v; if (op === 0x22) push(v); continue; }
      if (op === 0x41) { push({ k: 'const', v: r.sleb(32), t: 'i32' }); continue; }
      if (op === 0x42) { push({ k: 'const', v: r.sleb(64), t: 'i64' }); continue; }
      if (op === 0x45 || op === 0x50) { push({ k: 'un', op: 'eqz', a: pop(), t: 'i32' }); continue; }
      if (op >= 0x46 && op <= 0x4f) { const b = pop(); const a = pop(); push({ k: 'bin', op: CMP[op - 0x46], a, b, t: 'i32' }); continue; }
      if (op >= 0x51 && op <= 0x5a) { const b = pop(); const a = pop(); push({ k: 'bin', op: CMP[op - 0x51], a, b, t: 'i32' }); continue; }
      if (op >= 0x67 && op <= 0x69) { push({ k: 'un', op: ['clz', 'ctz', 'popcnt'][op - 0x67], a: pop(), t: 'i32' }); continue; }
      if (op >= 0x6a && op <= 0x78) { const b = pop(); const a = pop(); push({ k: 'bin', op: BIN32[op], a, b, t: 'i32' }); continue; }
      if (op >= 0x79 && op <= 0x7b) { push({ k: 'un', op: ['clz', 'ctz', 'popcnt'][op - 0x79], a: pop(), t: 'i64' }); continue; }
      if (op >= 0x7c && op <= 0x8a) { const b = pop(); const a = pop(); push({ k: 'bin', op: BIN32[op - 0x7c + 0x6a], a, b, t: 'i64' }); continue; }
      if (op === 0xa7) { push({ k: 'un', op: 'wrap', a: pop(), t: 'i32' }); continue; }
      if (op === 0xac || op === 0xad) { push({ k: 'un', op: op === 0xac ? 'extend_s' : 'extend_u', a: pop(), t: 'i64' }); continue; }
      if (op >= 0xc0 && op <= 0xc4) { const a = pop(); push({ k: 'un', op: ['extend8_s', 'extend16_s', 'extend8_s', 'extend16_s', 'extend32_s'][op - 0xc0], a, t: op <= 0xc1 ? 'i32' : 'i64' }); continue; }
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x05 || op === 0x0c || op === 0x0d || op === 0x0e) return { why: '有分支或循环' };
      if (op === 0x10 || op === 0x11 || op === 0x12 || op === 0x13 || op === 0x14 || op === 0x15) return { why: '调用了别的函数' };
      if ((op >= 0x28 && op <= 0x40) || op === 0xfc) return { why: '读写内存' };
      if (op === 0x23 || op === 0x24) return { why: '用了全局变量' };
      if ((op >= 0x43 && op <= 0x44) || (op >= 0x5b && op <= 0x66) || (op >= 0x8b && op <= 0xbf)) return { why: '有浮点运算' };
      return { why: '有不认识的指令 0x' + op.toString(16) };
    }
  } catch (e: any) {
    return { why: String(e?.message ?? e) };
  }
  return { why: '函数体没有结束' };
}

// ── 重算（按 WASM 的规则）──────────────────────────────────────────────

const bitsOf = (t: IntType): number => (t === 'i32' ? 32 : 64);
const wrapTo = (t: IntType, v: bigint): bigint => BigInt.asIntN(bitsOf(t), v);
const unsigned = (t: IntType, v: bigint): bigint => BigInt.asUintN(bitsOf(t), v);

/** 按 WASM 的规则算（有符号的结果）；除以 0、溢出的除法和 WASM 一样抛出 */
export function evalExpr(e: WExpr, args: readonly bigint[]): bigint {
  switch (e.k) {
    case 'param': return wrapTo(e.t, args[e.i] ?? 0n);
    case 'const': return wrapTo(e.t, e.v);
    case 'sel': return evalExpr(e.c, args) !== 0n ? evalExpr(e.a, args) : evalExpr(e.b, args);
    case 'un': {
      const a = evalExpr(e.a, args);
      const at = e.a.t;
      const n = bitsOf(at);
      switch (e.op) {
        case 'eqz': return a === 0n ? 1n : 0n;
        case 'clz': { const u = unsigned(at, a); let k = 0; for (let i = n - 1; i >= 0 && !((u >> BigInt(i)) & 1n); i--) k++; return BigInt(k); }
        case 'ctz': { const u = unsigned(at, a); let k = 0; for (let i = 0; i < n && !((u >> BigInt(i)) & 1n); i++) k++; return BigInt(k); }
        case 'popcnt': { let u = unsigned(at, a), k = 0n; while (u) { k += u & 1n; u >>= 1n; } return k; }
        case 'wrap': return BigInt.asIntN(32, a);
        case 'extend_s': return BigInt.asIntN(32, a);
        case 'extend_u': return BigInt.asUintN(32, a);
        case 'extend8_s': return wrapTo(e.t, BigInt.asIntN(8, a));
        case 'extend16_s': return wrapTo(e.t, BigInt.asIntN(16, a));
        case 'extend32_s': return wrapTo(e.t, BigInt.asIntN(32, a));
      }
      throw new Error('不认识的运算 ' + e.op);
    }
    case 'bin': {
      const a = evalExpr(e.a, args), b = evalExpr(e.b, args);
      const t = e.a.t;
      const n = bitsOf(t);
      const sh = BigInt(Number(unsigned(t, b) % BigInt(n)));
      const ua = unsigned(t, a), ub = unsigned(t, b);
      switch (e.op) {
        case 'add': return wrapTo(t, a + b);
        case 'sub': return wrapTo(t, a - b);
        case 'mul': return wrapTo(t, a * b);
        case 'div_s': if (b === 0n) throw new Error('除以 0'); if (a === -(1n << BigInt(n - 1)) && b === -1n) throw new Error('除法溢出'); return wrapTo(t, a / b);
        case 'div_u': if (b === 0n) throw new Error('除以 0'); return wrapTo(t, ua / ub);
        case 'rem_s': if (b === 0n) throw new Error('除以 0'); return wrapTo(t, a % b);
        case 'rem_u': if (b === 0n) throw new Error('除以 0'); return wrapTo(t, ua % ub);
        case 'and': return wrapTo(t, a & b);
        case 'or': return wrapTo(t, a | b);
        case 'xor': return wrapTo(t, a ^ b);
        case 'shl': return wrapTo(t, a << sh);
        case 'shr_s': return wrapTo(t, a >> sh);
        case 'shr_u': return wrapTo(t, ua >> sh);
        case 'rotl': return wrapTo(t, (ua << sh) | (ua >> ((BigInt(n) - sh) % BigInt(n))));
        case 'rotr': return wrapTo(t, (ua >> sh) | (ua << ((BigInt(n) - sh) % BigInt(n))));
        case 'eq': return a === b ? 1n : 0n;
        case 'ne': return a !== b ? 1n : 0n;
        case 'lt_s': return a < b ? 1n : 0n;
        case 'lt_u': return ua < ub ? 1n : 0n;
        case 'gt_s': return a > b ? 1n : 0n;
        case 'gt_u': return ua > ub ? 1n : 0n;
        case 'le_s': return a <= b ? 1n : 0n;
        case 'le_u': return ua <= ub ? 1n : 0n;
        case 'ge_s': return a >= b ? 1n : 0n;
        case 'ge_u': return ua >= ub ? 1n : 0n;
      }
      throw new Error('不认识的运算 ' + e.op);
    }
  }
}

// ── 写给人看的算式、可以直接运行的 JS ──────────────────────────────────

const SYM: Record<string, [string, number]> = {
  add: ['+', 9], sub: ['-', 9], mul: ['*', 10], div_s: ['/', 10], div_u: ['/', 10], rem_s: ['%', 10], rem_u: ['%', 10],
  and: ['&', 5], or: ['|', 3], xor: ['^', 4], shl: ['<<', 8], shr_s: ['>>', 8], shr_u: ['>>>', 8],
  eq: ['==', 6], ne: ['!=', 6], lt_s: ['<', 7], lt_u: ['<', 7], gt_s: ['>', 7], gt_u: ['>', 7], le_s: ['<=', 7], le_u: ['<=', 7], ge_s: ['>=', 7], ge_u: ['>=', 7],
};
const UNSIGNED = new Set(['div_u', 'rem_u', 'lt_u', 'gt_u', 'le_u', 'ge_u']);

/**
 * 写给人看的算式（JS 的写法，不写回绕）：names 是各个参数的名字。notes：要补充说明的地方（整数除法、无符号、回绕）
 */
export function exprText(e: WExpr, names: readonly string[]): { text: string; notes: string[] } {
  const notes = new Set<string>();
  const go = (x: WExpr, outer: number, right: boolean): string => {
    switch (x.k) {
      case 'param': return names[x.i] ?? '参数 ' + (x.i + 1);
      case 'const': return String(x.v);
      case 'sel': return wrapIf('(' + go(x.c, 0, false) + ' ? ' + go(x.a, 0, false) + ' : ' + go(x.b, 0, false) + ')', false);
      case 'un': {
        if (x.op === 'eqz') return wrapIf(go(x.a, 6, false) + ' == 0', 6 < outer || (right && 6 === outer));
        if (x.op === 'wrap') { notes.add('wrap32：只留低 32 位'); return 'wrap32(' + go(x.a, 0, false) + ')'; }
        if (x.op === 'extend_s' || x.op === 'extend_u') { if (x.op === 'extend_u') notes.add('当作无符号数'); return go(x.a, outer, right); }
        notes.add(x.op + '：WASM 的同名运算');
        return x.op + '(' + go(x.a, 0, false) + ')';
      }
      case 'bin': {
        if (x.op === 'rotl' || x.op === 'rotr') { notes.add(x.op + '：循环' + (x.op === 'rotl' ? '左' : '右') + '移'); return x.op + '(' + go(x.a, 0, false) + ', ' + go(x.b, 0, false) + ')'; }
        const [sym, prec] = SYM[x.op];
        if (x.op === 'div_s' || x.op === 'div_u') notes.add('/ 是整数除法，舍去小数部分');
        if (UNSIGNED.has(x.op)) notes.add('按无符号数算');
        return wrapIf(go(x.a, prec, false) + ' ' + sym + ' ' + go(x.b, prec, true), prec < outer || (right && prec === outer));
      }
    }
  };
  const wrapIf = (s: string, yes: boolean): string => (yes ? '(' + s + ')' : s);
  const text = go(e, 0, false);
  if (hasArith(e)) notes.add('按 ' + (e.t === 'i64' ? 64 : 32) + ' 位整数算，超出时回绕');
  return { text, notes: [...notes] };
}
function hasArith(e: WExpr): boolean {
  if (e.k === 'bin') return ['add', 'sub', 'mul', 'shl'].includes(e.op) || hasArith(e.a) || hasArith(e.b);
  if (e.k === 'un') return hasArith(e.a);
  if (e.k === 'sel') return hasArith(e.a) || hasArith(e.b);
  return false;
}

/**
 * 可以直接运行、结果与 WASM 完全一样的 JS 表达式（只写 32 位的；用到 64 位的给 null）。参数已经是 32 位整数（见 functionJs）
 */
export function exprJs(e: WExpr, names: readonly string[]): string | null {
  if (uses64(e)) return null;
  /** 返回的代码求出来已经是 32 位有符号整数 */
  const exact = (x: WExpr): string => {
    switch (x.k) {
      case 'param': return names[x.i];
      case 'const': return String(x.v);
      case 'sel': return '(' + truthy(x.c) + ' ? ' + exact(x.a) + ' : ' + exact(x.b) + ')';
      case 'un':
        if (x.op === 'eqz') return '+(' + p(exact(x.a)) + ' === 0)';
        if (x.op === 'clz') return 'Math.clz32(' + exact(x.a) + ')';
        if (x.op === 'ctz') return '(' + p(exact(x.a)) + ' === 0 ? 32 : 31 - Math.clz32(' + p(exact(x.a)) + ' & -' + p(exact(x.a)) + '))';
        if (x.op === 'popcnt') return 'popcnt32(' + exact(x.a) + ')';
        if (x.op === 'extend8_s') return '(' + p(exact(x.a)) + ' << 24 >> 24)';
        if (x.op === 'extend16_s') return '(' + p(exact(x.a)) + ' << 16 >> 16)';
        return 'null';
      case 'bin': {
        // 加减连在一起的：先在 JS 的数里算（几十个 32 位整数相加不会丢精度），最后回绕一次
        if (x.op === 'add' || x.op === 'sub') return '(' + sum(x) + ') | 0';
        const a = p(exact(x.a)), b = p(exact(x.b));
        const ua = '(' + a + ' >>> 0)', ub = '(' + b + ' >>> 0)';
        switch (x.op) {
          case 'mul': return 'Math.imul(' + exact(x.a) + ', ' + exact(x.b) + ')';
          case 'div_s': return '(' + a + ' / ' + b + ' | 0)';
          case 'div_u': return '(' + ua + ' / ' + ub + ' | 0)';
          case 'rem_s': return '(' + a + ' % ' + b + ' | 0)';
          case 'rem_u': return '(' + ua + ' % ' + ub + ' | 0)';
          case 'and': return '(' + a + ' & ' + b + ')';
          case 'or': return '(' + a + ' | ' + b + ')';
          case 'xor': return '(' + a + ' ^ ' + b + ')';
          case 'shl': return '(' + a + ' << ' + b + ')';
          case 'shr_s': return '(' + a + ' >> ' + b + ')';
          case 'shr_u': return '(' + a + ' >>> ' + b + ' | 0)';
          case 'rotl': return '(' + a + ' << (' + b + ' & 31) | ' + a + ' >>> (32 - (' + b + ' & 31)))';
          case 'rotr': return '(' + a + ' >>> (' + b + ' & 31) | ' + a + ' << (32 - (' + b + ' & 31)))';
          case 'eq': return '+(' + a + ' === ' + b + ')';
          case 'ne': return '+(' + a + ' !== ' + b + ')';
          case 'lt_s': return '+(' + a + ' < ' + b + ')';
          case 'gt_s': return '+(' + a + ' > ' + b + ')';
          case 'le_s': return '+(' + a + ' <= ' + b + ')';
          case 'ge_s': return '+(' + a + ' >= ' + b + ')';
          case 'lt_u': return '+(' + ua + ' < ' + ub + ')';
          case 'gt_u': return '+(' + ua + ' > ' + ub + ')';
          case 'le_u': return '+(' + ua + ' <= ' + ub + ')';
          case 'ge_u': return '+(' + ua + ' >= ' + ub + ')';
        }
        return 'null';
      }
    }
  };
  /** 一串加减：每一项是 32 位整数，JS 里直接加减 */
  const sum = (x: WExpr): string => {
    if (x.k === 'bin' && (x.op === 'add' || x.op === 'sub')) {
      const right = x.b.k === 'bin' && (x.b.op === 'add' || x.b.op === 'sub') ? '(' + sum(x.b) + ')' : term(x.b);
      return sum(x.a) + ' ' + (x.op === 'add' ? '+' : '-') + ' ' + right;
    }
    return term(x);
  };
  const term = (x: WExpr): string => (x.k === 'param' ? names[x.i] : x.k === 'const' ? (x.v < 0n ? '(' + x.v + ')' : String(x.v)) : p(exact(x)));
  const truthy = (x: WExpr): string => p(exact(x)) + ' !== 0';
  const p = (s: string): string => (/^[\w$.]+$/.test(s) || /^\(.*\)$/.test(s) && balanced(s.slice(1, -1)) ? s : '(' + s + ')');
  const code = exact(e);
  if (code.includes('null')) return null;
  return code;
}

/**
 * 整个函数的 JS：参数先按 WASM 的规则变成 32 位整数（JS 调用 WASM 导出函数时就是这样转的），再按算式算。
 * names：参数名（要是合法的 JS 名字）
 */
export function functionJs(name: string, e: WExpr, names: readonly string[]): string | null {
  const body = exprJs(e, names);
  if (body === null) return null;
  const fn = /^[A-Za-z_$][\w$]*$/.test(name) ? name : 'wasmExport';
  const used = names.filter((_, i) => mentions(e, i));
  return 'function ' + fn + '(' + names.join(', ') + ') {\n'
    + (used.length ? '  ' + used.map((n) => n + ' |= 0;').join(' ') + '\n' : '')
    + (body.includes('popcnt32(') ? '  const popcnt32 = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };\n' : '')
    + '  return ' + body + ';\n}';
}
function mentions(e: WExpr, i: number): boolean {
  switch (e.k) {
    case 'param': return e.i === i;
    case 'const': return false;
    case 'un': return mentions(e.a, i);
    case 'bin': return mentions(e.a, i) || mentions(e.b, i);
    case 'sel': return mentions(e.c, i) || mentions(e.a, i) || mentions(e.b, i);
  }
}
function balanced(s: string): boolean {
  let d = 0;
  for (const ch of s) { if (ch === '(') d++; else if (ch === ')') { d--; if (d < 0) return false; } }
  return d === 0;
}
function uses64(e: WExpr): boolean {
  if (e.t === 'i64') return true;
  if (e.k === 'un') return e.a.t === 'i64' || uses64(e.a);
  if (e.k === 'bin') return e.a.t === 'i64' || uses64(e.a) || uses64(e.b);
  if (e.k === 'sel') return uses64(e.c) || uses64(e.a) || uses64(e.b);
  return false;
}
