/**
 * 2026-12-04 路线第 6 项：虚拟机运行时记录（不改页面）。
 * Skill：references/jsvmp-analysis-playbook.md「Four-technique methodology」第 1 条（I/O 边界）、第 3 条（日志分析：按值、往回追）、
 * 「Instruction-pointer-gated tracing」（按指令地址限定范围逐条记录）。
 *
 * Skill 在页面里改写原生函数（btoa、join…）来记录；插件不改页面（反爬虚拟机正是靠检查这些改写认出调试的），改用调试器：
 *   - 原生函数上的函数调用断点（Debugger.setBreakpointOnFunctionCall）：调用时停在调用方那一帧、正好在调用表达式的位置。
 *     原生函数自己没有帧，参数读不到；但调用表达式在源码里是确定的，它的各个部分在这一帧里只读地重新求值就是这次的参数
 *     （throwOnSideEffect：有副作用的部分 V8 拒绝；能求出来的部分都没有副作用，求值时的值就是调用时的值）。
 *   - 纯函数（fromCharCode、join、btoa……）的结果在扩展里用同样的输入算（不在页面里执行）；时间、随机数这类算不出的，
 *     单步越过这次调用，再读存结果的地方（赋值的变量、push 进去的栈顶）。
 *   - 按指令地址逐条记录：在取指语句下条件断点（pc 在范围里才停），读 pc、操作码、栈顶。条件每执行一次都要花时间（实测约 0.3 毫秒），
 *     所以范围要窄、要有上限。
 * 这里是与浏览器无关的部分：要盯的原生函数、读法表达式的生成、预览的解码、纯函数结果、按值往回追。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { VmInterpreterView } from './restored-view.js';
import { memoryText } from './wasm-inspect.js';

// ── 要盯的原生函数 ──

export type NativeGroup = 'string' | 'time' | 'crypto' | 'io';
export interface NativeSpec {
  label: string;
  /** 在页面里只读求值得到函数对象的写法 */
  expression: string;
  group: NativeGroup;
  /** compute：在扩展里用同样的输入算结果；step：单步越过调用后读结果；none：不读结果（参数就是要看的） */
  result: 'compute' | 'step' | 'none';
}

export const NATIVE_GROUP_TEXT: Record<NativeGroup, string> = { string: '字符串与编码', time: '时间与随机数', crypto: '加密与字节', io: '请求与存储' };

export const NATIVES: NativeSpec[] = [
  { label: 'String.fromCharCode', expression: 'String.fromCharCode', group: 'string', result: 'compute' },
  { label: 'charCodeAt', expression: 'String.prototype.charCodeAt', group: 'string', result: 'compute' },
  { label: 'charAt', expression: 'String.prototype.charAt', group: 'string', result: 'compute' },
  { label: 'substring', expression: 'String.prototype.substring', group: 'string', result: 'compute' },
  { label: 'substr', expression: 'String.prototype.substr', group: 'string', result: 'compute' },
  { label: 'slice', expression: 'String.prototype.slice', group: 'string', result: 'compute' },
  { label: 'split', expression: 'String.prototype.split', group: 'string', result: 'compute' },
  { label: 'concat', expression: 'String.prototype.concat', group: 'string', result: 'compute' },
  { label: 'replace', expression: 'String.prototype.replace', group: 'string', result: 'compute' },
  { label: 'join', expression: 'Array.prototype.join', group: 'string', result: 'compute' },
  { label: 'btoa', expression: 'btoa', group: 'string', result: 'compute' },
  { label: 'atob', expression: 'atob', group: 'string', result: 'compute' },
  { label: 'encodeURIComponent', expression: 'encodeURIComponent', group: 'string', result: 'compute' },
  { label: 'decodeURIComponent', expression: 'decodeURIComponent', group: 'string', result: 'compute' },
  { label: 'encodeURI', expression: 'encodeURI', group: 'string', result: 'compute' },
  { label: 'escape', expression: 'escape', group: 'string', result: 'compute' },
  { label: 'unescape', expression: 'unescape', group: 'string', result: 'compute' },
  { label: 'parseInt', expression: 'parseInt', group: 'string', result: 'compute' },
  { label: 'Number#toString', expression: 'Number.prototype.toString', group: 'string', result: 'compute' },
  { label: 'JSON.stringify', expression: 'JSON.stringify', group: 'string', result: 'compute' },
  { label: 'JSON.parse', expression: 'JSON.parse', group: 'string', result: 'none' },
  { label: 'Date.now', expression: 'Date.now', group: 'time', result: 'step' },
  { label: 'Date#getTime', expression: 'Date.prototype.getTime', group: 'time', result: 'step' },
  { label: 'performance.now', expression: 'Performance.prototype.now', group: 'time', result: 'step' },
  { label: 'Math.random', expression: 'Math.random', group: 'time', result: 'step' },
  { label: 'crypto.getRandomValues', expression: 'Crypto.prototype.getRandomValues', group: 'crypto', result: 'none' },
  { label: 'crypto.subtle.digest', expression: 'SubtleCrypto.prototype.digest', group: 'crypto', result: 'none' },
  { label: 'TextEncoder#encode', expression: 'TextEncoder.prototype.encode', group: 'crypto', result: 'compute' },
  { label: 'TextDecoder#decode', expression: 'TextDecoder.prototype.decode', group: 'crypto', result: 'compute' },
  { label: 'XMLHttpRequest#open', expression: 'XMLHttpRequest.prototype.open', group: 'io', result: 'none' },
  { label: 'XMLHttpRequest#setRequestHeader', expression: 'XMLHttpRequest.prototype.setRequestHeader', group: 'io', result: 'none' },
  { label: 'XMLHttpRequest#send', expression: 'XMLHttpRequest.prototype.send', group: 'io', result: 'none' },
  { label: 'fetch', expression: 'fetch', group: 'io', result: 'none' },
  { label: 'sendBeacon', expression: 'Navigator.prototype.sendBeacon', group: 'io', result: 'none' },
  { label: 'document.cookie=', expression: 'Object.getOwnPropertyDescriptor(Document.prototype, "cookie").set', group: 'io', result: 'none' },
  { label: 'localStorage.setItem', expression: 'Storage.prototype.setItem', group: 'io', result: 'none' },
];

export { PREVIEW_SRC, readerExpression, ENTRY_READER, resultExpression, dispatchExpression, rangeCondition, type Preview, type VmTraceRow, type ReaderParts } from './vm-trace-page.js';
import { readerExpression, type Preview, type VmTraceRow, type ReaderParts } from './vm-trace-page.js';

// ── 调用点读法：按源码里调用表达式的形状 ──

export interface CallReader {
  expr: string;
  /** 各部分的写法：整个读法被 V8 拒绝（某一部分有副作用；这种拒绝在表达式里接不住）时，后台逐个部分再读 */
  parts: ReaderParts;
  /** 单步越过后读结果的写法；没有存结果的地方时为 null */
  resultExpr: string | null;
  shape: 'method' | 'plain' | 'call' | 'apply' | 'reflect' | 'new';
  /** 调用表达式在源码里的起点 */
  callStart: number;
}

/** 重新求值会变的写法（时间、随机数）：不读这一部分 */
const UNSTABLE = /\b(Date\.now|performance\.now|Math\.random|new Date|getRandomValues)\b/;

/**
 * 停在原生函数调用处（V8 给的位置：成员调用是属性名的起点，普通调用是被调用者的起点）：找到这个调用表达式，按形状给出读法。
 * interpreters：这个脚本里认出的解释器（调用点在解释器里时顺带读 pc）
 */
export function buildCallReader(source: string, ast: File, offset: number, interpreters: VmInterpreterView[]): CallReader | { error: string } {
  let best: t.CallExpression | t.NewExpression | null = null;
  const visit = (n: any) => {
    if (!n || typeof n.type !== 'string' || typeof n.start !== 'number' || n.start > offset || n.end <= offset) return;
    if (t.isCallExpression(n) || t.isNewExpression(n)) {
      const c: any = n.callee;
      const at = t.isMemberExpression(c) ? c.property.start : c.start;
      if (at === offset || n.start === offset) best = n;
    }
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(visit);
      else visit(v);
    }
  };
  visit(ast.program);
  const call = best as t.CallExpression | t.NewExpression | null;
  if (!call) return { error: '这个位置找不到调用表达式' };
  const src = (n: t.Node | null | undefined): string | null => (n && typeof n.start === 'number' && typeof n.end === 'number' ? source.slice(n.start, n.end) : null);
  const stable = (s: string | null): string => (s === null ? '' : UNSTABLE.test(s) ? '' : s);
  const argTexts = (list: t.Node[]): string[] | null => (list.some((a) => t.isSpreadElement(a)) ? null : list.map((a) => stable(src(a))));
  const callee = call.callee;
  const name = t.isMemberExpression(callee) ? (t.isIdentifier(callee.property) && !callee.computed ? callee.property.name : t.isStringLiteral(callee.property) ? callee.property.value : null) : null;
  let receiver: string | null = null, args: string[] | null = null, spread: string | null = null;
  let shape: CallReader['shape'];
  if (t.isNewExpression(call)) { shape = 'new'; args = argTexts(call.arguments); }
  else if (t.isMemberExpression(callee) && src(callee) === 'Reflect.apply' && call.arguments.length >= 3) {
    shape = 'reflect'; receiver = stable(src(call.arguments[1])) || null; spread = stable(src(call.arguments[2])) || null;
  } else if (name === 'apply' && call.arguments.length <= 2) {
    shape = 'apply'; receiver = call.arguments[0] ? stable(src(call.arguments[0])) || null : null; spread = call.arguments[1] ? stable(src(call.arguments[1])) || null : '[]';
  } else if (name === 'call') {
    shape = 'call'; receiver = call.arguments[0] ? stable(src(call.arguments[0])) || null : null; args = argTexts(call.arguments.slice(1));
  } else if (t.isMemberExpression(callee)) {
    shape = 'method'; receiver = stable(src(callee.object)) || null; args = argTexts(call.arguments);
  } else { shape = 'plain'; args = argTexts(call.arguments); }
  // 解释器里的调用：顺带读 pc（表分发时在处理函数里，用处理函数的参数代替状态对象）
  let pc: string | null = null;
  // 2026-12-08 用户（D）：解释器函数套着解释器函数（瑞数 _$lG 里有 _$_Y，_$_Y 里有 _$$$）：包着调用点的取最里面那个（起点最靠后的）
  let inner: VmInterpreterView | null = null;
  for (const v of interpreters) if (v.fn && offset >= v.fn.start && offset < v.fn.end && (!inner || v.fn.start >= inner.fn!.start)) inner = v;
  if (inner) pc = inner.pc;
  else for (const v of interpreters) {
    const h = v.dispatch === 'table' ? v.handlers.find((x) => x.start !== null && x.end !== null && offset >= x.start && offset < x.end) : null;
    if (h && h.stateParam && v.stateBase && v.pc.startsWith(v.stateBase + '.')) { pc = h.stateParam + v.pc.slice(v.stateBase.length); break; }
  }
  // 结果存在哪：x = 调用、var x = 调用、S.push(调用)
  let resultExpr: string | null = null;
  const parentOf = (target: t.Node): any => {
    let found: any = null;
    const walk = (n: any) => {
      if (found || !n || typeof n.type !== 'string' || typeof n.start !== 'number' || n.start > target.start! || n.end < target.end!) return;
      for (const k of t.VISITOR_KEYS[n.type] ?? []) {
        const v = n[k];
        const list = Array.isArray(v) ? v : [v];
        if (list.includes(target)) { found = n; return; }
        list.forEach(walk);
      }
    };
    walk(ast.program);
    return found;
  };
  const parent = parentOf(call);
  if (t.isAssignmentExpression(parent) && parent.right === call && parent.operator === '=') resultExpr = src(parent.left);
  else if (t.isVariableDeclarator(parent) && parent.init === call && t.isIdentifier(parent.id)) resultExpr = parent.id.name;
  else if (t.isCallExpression(parent) && t.isMemberExpression(parent.callee) && t.isIdentifier(parent.callee.property, { name: 'push' }) && parent.arguments[parent.arguments.length - 1] === call) {
    const s = src(parent.callee.object);
    if (s) resultExpr = s + '[' + s + '.length-1]';
  }
  const parts: ReaderParts = { receiver, args, spread, pc };
  return { expr: readerExpression(parts), parts, resultExpr, shape, callStart: call.start ?? offset };
}

// ── 解码与纯函数结果 ──

export type Decoded = { ok: true; value: unknown } | { ok: false };

/** 预览还原成值；截断、对象、读不到的为 ok: false */
export function decodePreview(p: unknown): Decoded {
  if (!Array.isArray(p)) return { ok: false };
  switch (p[0]) {
    case 's': return p.length > 2 ? { ok: false } : { ok: true, value: String(p[1]) };
    case 'n': return { ok: true, value: Number(p[1]) };
    case 'b': return { ok: true, value: !!p[1] };
    case 'u': return { ok: true, value: undefined };
    case 'z': return { ok: true, value: null };
    case 't': {
      // 类型数组：各项都读到了才算（读的是数字）
      const len = Number(p[2]);
      const items = Array.isArray(p[3]) ? (p[3] as unknown[]) : null;
      return items && items.length === len && items.every((x) => typeof x === 'number') ? { ok: true, value: items } : { ok: false };
    }
    case 'a': {
      const len = Number(p[1]);
      const items = Array.isArray(p[2]) ? p[2] : null;
      if (!items || items.length !== len) return { ok: false };
      const out: unknown[] = [];
      for (const x of items) { const d = decodePreview(x); if (!d.ok) return { ok: false }; out.push(d.value); }
      return { ok: true, value: out };
    }
    default: return { ok: false };
  }
}

/** 预览写成一小段文字（表格里显示） */
export function previewText(p: unknown, max = 160): string {
  if (!Array.isArray(p)) return '?';
  const cut = (s: string) => (s.length > max ? s.slice(0, max) + '…' : s);
  switch (p[0]) {
    case 's': return cut(JSON.stringify(String(p[1]))) + (p.length > 2 ? '（共 ' + p[2] + ' 字）' : '');
    case 'n': return String(p[1]);
    case 'b': return String(p[1]);
    case 'u': return 'undefined';
    case 'z': return 'null';
    case 'g': return String(p[1]) + 'n';
    case 'y': return 'Symbol';
    case 'f': return 'ƒ ' + (p[1] || '(匿名)');
    case 'a': return Array.isArray(p[2]) ? cut('[' + (p[2] as unknown[]).map((x) => previewText(x, 40)).join(', ') + ']') + (Number(p[1]) > (p[2] as unknown[]).length ? '…（共 ' + p[1] + ' 项）' : '') : 'Array(' + p[1] + ')';
    case 't': return String(p[1]).replace(/^\[object |\]$/g, '') + '(' + p[2] + ') [' + (p[3] as unknown[]).join(', ') + (Number(p[2]) > (p[3] as unknown[]).length ? ', …' : '') + ']';
    case 'o': return String(p[1]).replace(/^\[object |\]$/g, '');
    case 'x': return '（读不到：' + String(p[1]) + '）';
    default: return '?';
  }
}

/** 预览里能拿来查找、往回追的文字：字符串本身，数字写成十进制 */
export function previewStrings(p: unknown): string[] {
  if (!Array.isArray(p)) return [];
  if (p[0] === 's') return [String(p[1])];
  if (p[0] === 'n') return [String(p[1])];
  if (p[0] === 'a' && Array.isArray(p[2])) return (p[2] as unknown[]).flatMap(previewStrings);
  if (p[0] === 't' && Array.isArray(p[3])) return [(p[3] as unknown[]).join(',')];
  return [];
}

/** 纯函数的结果：在扩展里用同样的输入算（输入不完整、函数不在表里时返回 null）。抛错的写成 { error } */
export function computeNativeResult(label: string, recv: unknown, args: unknown[]): { value: unknown } | { error: string } | null {
  const str = (v: unknown): v is string => typeof v === 'string';
  try {
    switch (label) {
      case 'String.fromCharCode': return args.every((a) => typeof a === 'number') ? { value: String.fromCharCode(...(args as number[])) } : null;
      case 'charCodeAt': return str(recv) ? { value: recv.charCodeAt(args[0] as number) } : null;
      case 'charAt': return str(recv) ? { value: recv.charAt(args[0] as number) } : null;
      case 'substring': return str(recv) ? { value: recv.substring(args[0] as number, args[1] as number | undefined) } : null;
      case 'substr': return str(recv) ? { value: recv.substr(args[0] as number, args[1] as number | undefined) } : null;
      case 'slice': return str(recv) ? { value: recv.slice(args[0] as number, args[1] as number | undefined) } : null;
      case 'split': return str(recv) && (args[0] === undefined || str(args[0])) ? { value: recv.split(args[0] as string, args[1] as number | undefined) } : null;
      case 'concat': return str(recv) && args.every((a) => a === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof a)) ? { value: recv.concat(...(args as string[])) } : null;
      case 'replace': return str(recv) && str(args[0]) && str(args[1]) ? { value: recv.replace(args[0], args[1]) } : null;
      case 'join': return Array.isArray(recv) && recv.every((x) => x === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof x)) && (args[0] === undefined || str(args[0])) ? { value: recv.join(args[0] as string | undefined) } : null;
      case 'btoa': return str(args[0]) ? { value: btoa(args[0]) } : null;
      case 'atob': return str(args[0]) ? { value: atob(args[0]) } : null;
      case 'encodeURIComponent': return args.length ? { value: encodeURIComponent(args[0] as string) } : null;
      case 'decodeURIComponent': return str(args[0]) ? { value: decodeURIComponent(args[0]) } : null;
      case 'encodeURI': return args.length ? { value: encodeURI(args[0] as string) } : null;
      case 'escape': return str(args[0]) ? { value: escape(args[0]) } : null;
      case 'unescape': return str(args[0]) ? { value: unescape(args[0]) } : null;
      case 'parseInt': return str(args[0]) || typeof args[0] === 'number' ? { value: parseInt(String(args[0]), args[1] as number | undefined) } : null;
      case 'Number#toString': return typeof recv === 'number' ? { value: recv.toString(args[0] as number | undefined) } : null;
      case 'JSON.stringify': return args.length === 1 ? { value: JSON.stringify(args[0]) } : null;
      case 'TextEncoder#encode': return str(args[0]) ? { value: Array.from(new TextEncoder().encode(args[0])) } : null;
      case 'TextDecoder#decode': return Array.isArray(args[0]) && args[0].every((x) => typeof x === 'number') ? { value: new TextDecoder().decode(Uint8Array.from(args[0] as number[])) } : null;
      default: return null;
    }
  } catch (e: any) {
    return { error: String(e?.message ?? e) };
  }
}

// ── 记录 ──


/** 一条记录的输入与输出（预览），按记录种类解析 */
export interface RowValues {
  receiver: Preview | null;
  args: Preview[];
  result: Preview | null;
  pc: number | null;
  /** 结果的来源：page（单步后在页面里读）、computed（扩展里按同样的输入算）、none */
  resultFrom: 'page' | 'computed' | 'none';
  error: string | null;
  /** 2026-12-04 路线第 7 项（wasm）：数字参数、返回值当作内存地址读到的内容（可打印的按文字） */
  memory: { where: string; address: number; text: string; printable: boolean }[];
}

const toPreview = (v: unknown): Preview => {
  if (typeof v === 'string') return ['s', v];
  if (typeof v === 'number') return ['n', String(v)];
  if (typeof v === 'boolean') return ['b', v];
  if (v === undefined) return ['u'];
  if (v === null) return ['z'];
  if (Array.isArray(v)) return ['a', v.length, v.slice(0, 64).map(toPreview)];
  return ['o', Object.prototype.toString.call(v)];
};

const USES_RECEIVER = new Set(['charCodeAt', 'charAt', 'substring', 'substr', 'slice', 'split', 'concat', 'replace', 'join', 'Number#toString']);

export function rowValues(row: VmTraceRow): RowValues {
  const out: RowValues = { receiver: null, args: [], result: null, pc: null, resultFrom: 'none', error: row.error ?? null, memory: [] };
  if (!row.data) return out;
  let d: any;
  try { d = JSON.parse(row.data); } catch { return { ...out, error: '读到的数据无法解析' }; }
  if (row.kind === 'op') {
    const [pc, op, top, second, depth] = d as Preview[];
    out.pc = pc && pc[0] === 'n' ? Number(pc[1]) : null;
    out.args = [op, top, second, depth].filter(Boolean);
    return out;
  }
  if (row.kind === 'wasm') {
    out.args = Array.isArray(d.a) ? d.a : [];
    try {
      const m = row.mem ? JSON.parse(row.mem) : {};
      for (const [k, bytes] of Object.entries(m)) { const a = out.args[Number(k)]; out.memory.push({ where: '参数 ' + (Number(k) + 1), address: a && a[0] === 'n' ? Number(a[1]) : -1, ...memoryText(bytes as number[]) }); }
    } catch { /* 不显示 */ }
    if (row.result) {
      try { out.result = JSON.parse(row.result); out.resultFrom = 'page'; } catch { /* 留空 */ }
      try { if (row.memResult && out.result && out.result[0] === 'n') out.memory.push({ where: '返回值', address: Number(out.result[1]), ...memoryText(JSON.parse(row.memResult)) }); } catch { /* 不显示 */ }
    }
    return out;
  }
  out.receiver = Array.isArray(d.r) ? d.r : null;
  out.args = Array.isArray(d.a) ? d.a : [];
  out.pc = Array.isArray(d.pc) && d.pc[0] === 'n' ? Number(d.pc[1]) : null;
  if (row.result) {
    try { out.result = JSON.parse(row.result); out.resultFrom = 'page'; } catch { /* 留空 */ }
    return out;
  }
  // 不用接收者的函数（fromCharCode、btoa……），接收者是什么都不影响结果
  const recv = !USES_RECEIVER.has(row.label) ? { ok: true as const, value: undefined } : out.receiver ? decodePreview(out.receiver) : { ok: true as const, value: undefined };
  const args = out.args.map(decodePreview);
  if (recv.ok && args.every((a) => a.ok)) {
    const r = computeNativeResult(row.label, (recv as any).value, args.map((a) => (a as any).value));
    if (r && 'value' in r) { out.result = toPreview(r.value); out.resultFrom = 'computed'; }
    else if (r && 'error' in r) { out.result = ['x', '抛错：' + r.error]; out.resultFrom = 'computed'; }
  }
  return out;
}

/** 查找：记录里任何一个输入或输出含有这段文字 */
export function rowMatches(v: RowValues, needle: string): boolean {
  if (!needle) return false;
  const all = [v.receiver, ...v.args, v.result].flatMap(previewStrings);
  return all.some((s) => s.includes(needle)) || v.memory.some((m) => m.printable && m.text.includes(needle));
}

/**
 * 往回追（Skill：reverse-tracing，从签名值一步步追到输入）：第 i 条记录的输入里，哪些来自更早记录的输出。
 * 字符串输出至少 2 个字、是这条记录某个字符串输入的一部分；数字输出与某个数字输入相等（只看最近的 200 条，免得把常见的小数字都连上）
 */
export function inputsOf(values: RowValues[], i: number): number[] {
  const me = values[i];
  const ins = [me.receiver, ...me.args];
  const strs = ins.flatMap((p) => (p && p[0] === 's' ? [String(p[1])] : p && p[0] === 'a' && Array.isArray(p[2]) ? (p[2] as unknown[]).filter((x: any) => x && x[0] === 's').map((x: any) => String(x[1])) : []))
    .concat(me.memory.filter((m) => m.printable && m.where !== '返回值').map((m) => m.text));
  const nums = new Set(ins.flatMap((p) => (p && p[0] === 'n' ? [String(p[1])] : p && p[0] === 'a' && Array.isArray(p[2]) ? (p[2] as unknown[]).filter((x: any) => x && x[0] === 'n').map((x: any) => String(x[1])) : [])));
  const out: number[] = [];
  for (let j = i - 1; j >= 0 && j >= i - 200; j--) {
    const r = values[j].result;
    if (!r) continue;
    if (r[0] === 's' && String(r[1]).length >= 2 && strs.some((s) => s.includes(String(r[1])))) out.push(j);
    else if (r[0] === 'n' && nums.has(String(r[1]))) out.push(j);
  }
  return out;
}
