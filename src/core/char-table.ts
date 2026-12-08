/**
 * 2026-12-07 用户（七麦 analysis）：「analysis 是在 axios 拦截器里拼到 URL 上的，字段名是混淆别名；请对 URL 拼接表达式做常量折叠/别名解析，
 * 找到写入点，不要只匹配 analysis 字面量」。
 *
 * 这一类混淆把整个脚本包在 !function(n){var qt,Tt,…;qt=n(1,…),Tt=n(…);…}(function(a){return function(){
 *   for(var n=arguments,t="",e=0,r=n.length;e<r;e++)t+=a[n[e]];return t}}(["p","u","s",…])) 里：
 * 每个名字、字符串都写成「按下标从一张单字符表里拼」的调用（qt = n(1,…) 是 "url"），再用 t[qt] 这样的别名去取属性。
 * 这里只读源码：认出拼字函数和那张表，算出每个别名是什么字，把一段代码里的 [别名]、n(…) 换回字面量，给人看、给后面找字面量用。不执行页面的代码。
 *
 * 2026-12-08 对抗审查：按正则认声明、按字面替换会把局部变量（箭头函数、方法、解构的参数……）、字符串、正则、注释里的字也换掉，
 * 后来又改过的别名（H++、qt+="2"）还当常量，别的模块里同名的局部变量也算「用到」。现在都按 Babel 的作用域：
 * 别名是拼字函数所在的那个函数作用域里声明的、只写过一次（var 的初始值或一次 =）的名字；换的、算「用到」的，
 * 只是真引用这个绑定的地方。解析不了的代码整段不换。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { parseCode } from './parser.js';

export interface CharTable {
  /** 拼字函数的名字（上例的 n） */
  fn: string;
  table: string[];
  /** 别名 → 拼出来的字（拼字调用、直接写的字符串，只写过一次的） */
  aliases: Map<string, string>;
  /** 别名赋值的位置（别名 → 源码下标） */
  aliasAt: Map<string, number>;
  /** 别名的值（拼字调用、字符串）在源码里的位置 */
  valueAt: Map<string, number>;
  /** 写死的数的别名（只写过一次的 B=1、H=0） */
  numbers: Map<string, number>;
  /** 别名被真正用到（引用的是这个绑定）的位置 */
  uses: Map<string, number[]>;
  /** 外层声明这些别名的 var 语句的起止 */
  decl: { start: number; end: number } | null;
  /** 整个脚本里要换的地方（按起点排好）：拼字调用、[别名]、当值用的别名 */
  edits: Edit[];
  /** 认的是哪段源码（restoreRange 只在同一段上用 edits） */
  src: string;
}

interface Edit { start: number; end: number; text: string }

const BUILDER =
  /function\s*\(\s*([\w$]+)\s*\)\s*\{\s*return\s+function\s*\(\s*\)\s*\{\s*for\s*\(\s*var\s+([\w$]+)\s*=\s*arguments\s*,\s*([\w$]+)\s*=\s*(?:""|'')\s*,\s*([\w$]+)\s*=\s*0\s*,\s*([\w$]+)\s*=\s*\2\s*\.\s*length\s*;\s*\4\s*<\s*\5\s*;\s*\4\s*\+\+\s*\)\s*\3\s*\+=\s*\1\s*\[\s*\2\s*\[\s*\4\s*\]\s*\]\s*;?\s*return\s+\3\s*;?\s*\}\s*\}\s*\(\s*\[/g;

/** 从 [ 后面读一个字符串数组字面量（只有字符串，单双引号、常见转义）；读不了给 null */
function readStringArray(src: string, from: number, max = 200_000): string[] | null {
  const out: string[] = [];
  let i = from;
  const end = Math.min(src.length, from + max);
  for (;;) {
    while (i < end && /[\s,]/.test(src[i])) i++;
    if (i >= end) return null;
    if (src[i] === ']') return out;
    const q = src[i];
    if (q !== '"' && q !== "'") return null;
    i++;
    let s = '';
    while (i < end && src[i] !== q) {
      const c = src[i];
      if (c === '\n') return null;
      if (c !== '\\') { s += c; i++; continue; }
      const d = src[i + 1];
      if (d === 'u') {
        if (src[i + 2] === '{') { const close = src.indexOf('}', i + 3); if (close < 0) return null; s += String.fromCodePoint(parseInt(src.slice(i + 3, close), 16)); i = close + 1; continue; }
        const h = src.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(h)) return null;
        s += String.fromCharCode(parseInt(h, 16)); i += 6; continue;
      }
      if (d === 'x') { const h = src.slice(i + 2, i + 4); if (!/^[0-9a-fA-F]{2}$/.test(h)) return null; s += String.fromCharCode(parseInt(h, 16)); i += 4; continue; }
      const esc: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };
      s += esc[d] ?? d;
      i += 2;
    }
    if (i >= end) return null;
    out.push(s);
    i++;
  }
}

/** 拼字调用的参数（都是表里的下标）拼出来的字；不是给 null */
function decodeCall(call: t.CallExpression, table: string[]): string | null {
  let s = '';
  for (const a of call.arguments) {
    if (!t.isNumericLiteral(a) || !Number.isInteger(a.value) || a.value < 0 || a.value >= table.length) return null;
    s += table[a.value];
  }
  return s;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const numText = (n: number): string => (n < 0 || Object.is(n, -0) ? '(' + String(n) + ')' : String(n));

/**
 * 一处引用换成什么：取属性的 [别名] 换成 .名字 或 ["…"]；当值用的换成字面量；被调用的、对象简写属性里的不换。text：位置所在的那段源码。
 * 2026-12-08 54（第二轮）：(e||{})[qt] 原来从 object.end 换起，Babel 里带括号的表达式 object.end 在右括号之前，换完成了 (e||{}.url。
 * 现在从 [ 换起；[ 前面不是只有空白（夹着注释）时只换名字本身；换出来的 .名字 后面紧跟字母数字的补一个空格；
 * 整数后面不接 .名字（1.toFixed 不合法），数当对象用时加括号
 */
function editFor(p: NodePath<t.Identifier>, v: string | number, text: string): Edit | null {
  const node = p.node;
  const parent = p.parent;
  if ((t.isCallExpression(parent) || t.isNewExpression(parent)) && parent.callee === node) return null;
  if (t.isObjectProperty(parent) && parent.shorthand) return null;
  if (node.start == null || node.end == null) return null;
  if ((t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) && parent.computed && parent.property === node) {
    if (typeof v === 'string' && !parent.optional && parent.end != null) {
      let lb = node.start - 1;
      while (lb >= 0 && /\s/.test(text[lb])) lb--;
      const obj = parent.object;
      const intObj = t.isNumericLiteral(obj) && /^\d+$/.test(String(obj.extra?.raw ?? ''));
      if (lb >= 0 && text[lb] === '[' && text[parent.end - 1] === ']') {
        const dot = IDENT.test(v) && !intObj;
        const after = /[\w$]/.test(text[parent.end] ?? '') ? ' ' : '';
        return { start: lb, end: parent.end, text: dot ? '.' + v + after : '[' + JSON.stringify(v) + ']' };
      }
    }
    return { start: node.start, end: node.end, text: typeof v === 'string' ? JSON.stringify(v) : numText(v) };
  }
  const asObject = (t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) && parent.object === node;
  const lit = typeof v === 'string' ? JSON.stringify(v) : asObject ? '(' + String(v) + ')' : numText(v);
  return { start: node.start, end: node.end, text: lit };
}

/** 认出拼字函数和字符表；没有给 null。ast：已经解析好的语法树或取它的函数（Worker 里留着的；先用正则认出拼字函数才取），没有就现解析 */
export function charTableOf(src: string, ast?: File | (() => File)): CharTable | null {
  BUILDER.lastIndex = 0;
  let m: RegExpExecArray | null;
  let table: string[] | null = null;
  while ((m = BUILDER.exec(src))) {
    const tb = readStringArray(src, BUILDER.lastIndex);
    // 单字符表：几乎每一项都只有一个字符
    if (tb && tb.length >= 16 && tb.filter((x) => x.length === 1).length >= tb.length * 0.9) { table = tb; break; }
  }
  if (!table) return null;
  const tbl = table;
  let file: File;
  try { file = typeof ast === 'function' ? ast() : ast ?? parseCode(src); } catch { return null; }
  // 拼字函数：「名字(整数,整数,…)」调用最多的那个绑定（下标都在表里）
  const calls = new Map<Binding, number>();
  traverse(file, {
    CallExpression(p) {
      const c = p.node.callee;
      if (!t.isIdentifier(c) || !p.node.arguments.length || decodeCall(p.node, tbl) === null) return;
      const b = p.scope.getBinding(c.name);
      if (b) calls.set(b, (calls.get(b) ?? 0) + 1);
    },
  });
  let fnB: Binding | null = null;
  let best = 0;
  for (const [b, n] of calls) if (n > best) { fnB = b; best = n; }
  if (!fnB || best < 10) return null;
  const fnBinding = fnB;
  const fn = fnBinding.identifier.name;
  const isBuilderCall = (n: t.Node | null | undefined, scope: NodePath['scope']): n is t.CallExpression =>
    t.isCallExpression(n) && t.isIdentifier(n.callee) && scope.getBinding(n.callee.name) === fnBinding;
  const aliases = new Map<string, string>();
  const aliasAt = new Map<string, number>();
  const valueAt = new Map<string, number>();
  const numbers = new Map<string, number>();
  const uses = new Map<string, number[]>();
  const bindings = new Map<string, Binding>();
  // 别名：拼字函数所在的那个作用域里声明的名字，只写过一次（var 的初始值，或一次 =），写的是拼字调用、字符串、数
  for (const [name, b] of Object.entries(fnBinding.scope.bindings)) {
    if (b === fnBinding || !['var', 'let', 'const'].includes(b.kind) || !b.path.isVariableDeclarator()) continue;
    const init = b.path.node.init;
    const writes: { at: number; value: t.Node }[] = [];
    if (init) writes.push({ at: b.path.node.start ?? -1, value: init });
    let bad = false;
    for (const v of b.constantViolations) {
      const n = v.node;
      if (t.isAssignmentExpression(n) && n.operator === '=' && t.isIdentifier(n.left, { name })) writes.push({ at: n.start ?? -1, value: n.right });
      else bad = true;
    }
    if (bad || writes.length !== 1) continue;
    const { at, value } = writes[0];
    const scope = b.path.scope;
    if (isBuilderCall(value, scope)) {
      const s = decodeCall(value, tbl);
      if (s === null) continue;
      aliases.set(name, s);
    } else if (t.isStringLiteral(value)) aliases.set(name, value.value);
    else if (t.isNumericLiteral(value)) numbers.set(name, value.value);
    else if (t.isUnaryExpression(value, { operator: '-' }) && t.isNumericLiteral(value.argument)) numbers.set(name, -value.argument.value);
    else continue;
    aliasAt.set(name, at);
    valueAt.set(name, value.start ?? -1);
    uses.set(name, b.referencePaths.map((r) => r.node.start ?? -1).filter((x) => x >= 0));
    bindings.set(name, b);
  }
  // 要换的地方：拼字调用，别名的每一处引用
  const edits: Edit[] = [];
  for (const r of fnBinding.referencePaths) {
    const call = r.parent;
    if (!t.isCallExpression(call) || call.callee !== r.node || call.start == null || call.end == null) continue;
    const s = decodeCall(call, tbl);
    if (s !== null) edits.push({ start: call.start, end: call.end, text: JSON.stringify(s) });
  }
  for (const [name, b] of bindings) {
    const v = aliases.has(name) ? aliases.get(name)! : numbers.get(name)!;
    for (const r of b.referencePaths) if (r.isIdentifier()) { const e = editFor(r, v, src); if (e) edits.push(e); }
  }
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  // 外层那条声明了这些别名的 var 语句（声明的别名最多的那条）
  const per = new Map<t.Node, number>();
  for (const b of bindings.values()) { const d = b.path.parent; per.set(d, (per.get(d) ?? 0) + 1); }
  let decl: { start: number; end: number } | null = null;
  let most = 0;
  for (const [d, n] of per) if (n > most && d.start != null && d.end != null) { decl = { start: d.start, end: d.end }; most = n; }
  return { fn, table: tbl, aliases, aliasAt, valueAt, numbers, uses, decl, edits, src };
}

/** 把 edits 里落在 [start, end) 里的换上（重叠的取先出现、范围大的那个） */
function applyEdits(text: string, base: number, edits: readonly Edit[]): string {
  let out = '';
  let at = 0;
  for (const e of edits) {
    const s = e.start - base;
    const en = e.end - base;
    if (s < at || en > text.length || s < 0) continue;
    out += text.slice(at, s) + e.text;
    at = en;
  }
  return out + text.slice(at);
}

/** 源码 src 里 [start, end) 这一段换回字面量（按整个脚本的作用域认的；ct 不是从这段源码认的就照原样） */
export function restoreRange(src: string, start: number, end: number, ct: CharTable): string {
  const text = src.slice(start, end);
  if (ct.src !== src) return text;
  let lo = 0;
  let hi = ct.edits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ct.edits[mid].start < start) lo = mid + 1; else hi = mid; }
  const inside: Edit[] = [];
  for (let i = lo; i < ct.edits.length && ct.edits[i].start < end; i++) if (ct.edits[i].end <= end) inside.push(ct.edits[i]);
  return applyEdits(text, start, inside);
}

/**
 * 一段单独拿出来的代码换回字面量：scope（code 所在的整段，默认就是 code）解析出来，
 * 在它里面没有声明过（引用的是外面的）的拼字函数、别名才换。解析不了就照原样
 */
export function restoreAliases(code: string, ct: CharTable, scope: string = code): string {
  const off = scope === code ? 0 : scope.indexOf(code);
  if (off < 0) return code;
  let file: File | null = null;
  let shift = 0;
  let text = scope;
  for (const [pre, post] of [['', ''], ['(', ')']] as const) {
    try { text = pre + scope + post; file = parseCode(text, { errorRecovery: false }); shift = pre.length; break; } catch { /* 再包一层括号试 */ }
  }
  if (!file) return code;
  const edits: Edit[] = [];
  const free = (p: NodePath, name: string): boolean => !p.scope.getBinding(name);
  traverse(file, {
    CallExpression(p) {
      const c = p.node.callee;
      if (!t.isIdentifier(c, { name: ct.fn }) || !free(p, ct.fn) || p.node.start == null || p.node.end == null) return;
      const s = decodeCall(p.node, ct.table);
      if (s !== null) edits.push({ start: p.node.start, end: p.node.end, text: JSON.stringify(s) });
    },
    Identifier(p) {
      const name = p.node.name;
      const v = ct.aliases.has(name) ? ct.aliases.get(name)! : ct.numbers.get(name);
      if (v === undefined || !p.isReferencedIdentifier() || !free(p, name)) return;
      const e = editFor(p, v, text);
      if (e) edits.push(e);
    },
  });
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  const base = off + shift;
  return applyEdits(code, base, edits.filter((e) => e.start >= base && e.end <= base + code.length));
}

/** 别名在源码里被用到的位置（引用的是外层那个绑定的地方；不含赋值那一处） */
export function aliasUses(_src: string, name: string, ct: CharTable, max = 50): number[] {
  return (ct.uses.get(name) ?? []).slice(0, max);
}
