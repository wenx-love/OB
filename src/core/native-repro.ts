/**
 * 2026-12-24 用户：「悬停选中浏览器原生函数调用（如 btoa(time)）时也显示「复现代码」，点击后用断点这次调用的实参生成可运行的复现代码」。
 *
 * 浏览器自带的函数没有 [[FunctionLocation]]，也没有代码可以切，所以不走页面函数那条路（panel/function-export.ts 的 reproduceAt）：
 *   - 标准内置函数（btoa、encodeURIComponent、JSON.stringify……）：Node 里有等价的，写成能直接运行的代码，在本地算一次，和页面算出的比；
 *   - 别的（DOM 的方法、setRequestHeader……）：写成带这次实参的调用片段，页面返回的写在注释里，不说成等价。
 * 认的是函数自己，不看页面里叫什么：V8 给的说明（function btoa() { [native code] }，页面改不了）里的名字，加上在页面里核对它就是那个标准函数
 * （CSS.escape 和 escape、Number.isNaN 和 isNaN 名字一样，算出来不一样）
 */
import * as t from '@babel/types';
import { parseExpression } from '@babel/parser';
import { generate } from './transforms/_common.js';
import { BYTES_KEY, valueCode } from './function-export.js';
import { argNames, CONSTANT, cut, type ReproArg } from './repro-code.js';
import type { CallMoment } from './selection-eval.js';

export interface NativeFn {
  /** V8 里的名字；bind 过的没有名字，是空的 */
  name: string;
  /** 是哪一个标准内置函数（btoa、Number.isNaN）；不是、没法确定的 null */
  standard: string | null;
}

/** V8 给的函数说明是浏览器自带函数的，取里面的名字（bind 过的是空的）；页面自己的函数 null */
export function nativeName(description: string | undefined): string | null {
  const m = /^function ([^()]*)\(\) \{ \[native code\] \}$/.exec(description ?? '');
  return m ? m[1].trim() : null;
}

const MATH = 'abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor fround hypot imul log log10 log1p log2 max min pow round sign sin sinh sqrt tan tanh trunc';
/** Node 里有同一个、只看参数就定得下结果的 */
const STANDARD = [
  'btoa', 'atob', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'String', 'Number', 'Boolean', 'JSON.stringify', 'JSON.parse',
  'String.fromCharCode', 'String.fromCodePoint', 'Number.isNaN', 'Number.isFinite', 'Number.isInteger', 'Number.isSafeInteger',
  'Object.keys', 'Object.values', 'Object.entries', 'Array.isArray', 'Array.of', 'Date.UTC', ...MATH.split(' ').map((x) => 'Math.' + x),
];
/** 浏览器里叫这个名字的自带函数只有这一个：页面把全局的换掉了（留着原来的来用）、从 iframe 里取的，光看名字也认得出 */
const ONLY = new Set(['btoa', 'atob', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'unescape', 'parseInt', 'parseFloat']);

/** 名字是 name 的标准内置函数 */
export const standardsNamed = (name: string): string[] => STANDARD.filter((p) => p.slice(p.lastIndexOf('.') + 1) === name);
/** 在页面里只读地看 callee 是不是这几个标准函数：每个一个布尔 */
export const sameFunctionExpression = (callee: string, paths: string[]): string => '[' + paths.map((p) => callee + ' === globalThis.' + p).join(', ') + ']';
/** same：上面那段读到的；读不到时 null */
export function standardOf(name: string, paths: string[], same: unknown): string | null {
  const hit = Array.isArray(same) ? paths.find((_, i) => same[i] === true) : undefined;
  return hit ?? (ONLY.has(name) ? name : null);
}

// ── 读值：undefined、NaN 写成 JSON 会变成 null，btoa(undefined) 就算错了。最外层的记下来，里层有的、Date 这类会被悄悄换掉的按「不是纯数据」算 ──
const SPECIAL_KEY = '\u0000ob-value';
/** 几个表达式的值写成的数组（交给 pageJsonExpression）；special、revived 再读回来 */
export function exactValues(exprs: string[]): string {
  const odd = (v: string): string => v + ' === void 0 || typeof ' + v + ' === "number" && (' + v + ' !== ' + v + ' || ' + v + ' === 1 / 0 || ' + v + ' === -1 / 0 || ' + v + ' === 0 && 1 / ' + v + ' < 0)';
  return '(function (a) { JSON.stringify(a, function (k, v) { var o = this[k]; if (ArrayBuffer.isView(o)) return 0; if (o && typeof o === "object" && !Array.isArray(o) && typeof o.toJSON === "function" || ' + odd('v') + ') throw new Error("ob-not-data"); return v; }); return a; })(['
    + exprs.map((x) => '(function (v) { if (!(' + odd('v') + ')) return v; var o = {}; o[' + JSON.stringify(SPECIAL_KEY) + '] = v === 0 ? "-0" : "" + v; return o; })(' + x + ')').join(', ') + '])';
}
const special = (v: unknown): string | null => (v && typeof v === 'object' && typeof (v as any)[SPECIAL_KEY] === 'string' ? (v as any)[SPECIAL_KEY] : null);
const code = (v: unknown): string => special(v) ?? valueCode(JSON.stringify(v));
function revived(v: any): unknown {
  const s = special(v);
  if (s !== null) return s === 'undefined' ? undefined : s === '-0' ? -0 : Number(s);
  if (Array.isArray(v)) return v.map(revived);
  if (!v || typeof v !== 'object') return v;
  const type = v[BYTES_KEY];
  if (typeof type === 'string' && Array.isArray(v.v)) return type === 'ArrayBuffer' ? new Uint8Array(v.v).buffer : new (globalThis as any)[type](v.v);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revived(x)]));
}
const listOf = (json: string | null): unknown[] | null => { try { const v = json === null ? null : JSON.parse(json); return Array.isArray(v) ? v : null; } catch { return null; } };

/** 用本地（面板里）没被页面动过的同一个标准函数算 */
function runStandard(path: string, args: unknown[]): { value: unknown } | { threw: string } {
  let self: any, f: any = globalThis;
  for (const k of path.split('.')) { self = f; f = f[k]; }
  try { return { value: f.apply(self === globalThis ? undefined : self, args.map(revived)) }; } catch (e: any) { return { threw: String(e?.name ?? 'Error') + '：' + String(e?.message ?? e) }; }
}
const same = (a: unknown, b: unknown): boolean => Object.is(a, b) || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));
/** 本地算出的值在代码里的写法 */
const shownValue = (v: unknown): string => (v === undefined || typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : JSON.stringify(v) ?? String(v));

/** Node 里的写法。页面里这次会抛异常的不用它：Buffer 遇到不合法的输入不抛，会算出别的 */
export const NODE_FORM: Record<string, (x: string) => string> = {
  btoa: (x) => 'Buffer.from(String(' + x + "), 'latin1').toString('base64')",
  atob: (x) => 'Buffer.from(String(' + x + "), 'base64').toString('latin1')",
};
const NODE_WHY: Record<string, string> = { btoa: '每个字符当一个字节，编码成 Base64', atob: '解开 Base64，每个字节当一个字符' };

/** 被调函数的写法拆开：object 是它前面的对象，prop 是方法名（算出来的名字、不是方法的 null） */
export function calleeParts(text: string): { text: string; object: string | null; prop: string | null; root: string } | null {
  let e: t.Expression;
  try { e = parseExpression(text); } catch { return null; }
  // 选中的是整个调用：取里面的被调函数
  if (t.isCallExpression(e) || t.isOptionalCallExpression(e)) { if (!t.isExpression(e.callee)) return null; e = e.callee; }
  // (0, a.b)(x)：打包工具的写法，调用的就是 a.b
  if (t.isSequenceExpression(e) && e.expressions.slice(0, -1).every((x) => t.isLiteral(x))) e = e.expressions[e.expressions.length - 1];
  const gen = (n: t.Node): string => generate(n as any, { compact: false, comments: false }).code;
  let prop: string | null = null, object: string | null = null;
  if (t.isMemberExpression(e) || t.isOptionalMemberExpression(e)) {
    object = gen(e.object);
    if (!e.computed && t.isIdentifier(e.property)) prop = e.property.name;
    else if (t.isStringLiteral(e.property) && t.isValidIdentifier(e.property.value, false)) { prop = e.property.value; e.property = t.identifier(prop); e.computed = false; }
  }
  let root: t.Node = e;
  while (t.isMemberExpression(root) || t.isOptionalMemberExpression(root)) root = root.object;
  return { text: t.isIdentifier(e) || object !== null ? gen(e) : '(' + gen(e) + ')', object, prop, root: t.isIdentifier(root) ? root.name : '' };
}

/** 参数的写法：解码以后是写死的值（d(1) → "x-sign"）时用那个值，别的照原文。expression：已解码的换成值以后的写法 */
export function argText(text: string, expression: string): string {
  try { const out = generate(parseExpression(expression) as any, { compact: false, comments: false }).code; return CONSTANT.test(out) ? out : text; } catch { return text; }
}

export interface NativeCallInput {
  fn: NativeFn;
  /** 被调函数的写法（已解码的换成了值，还原后的名字优先） */
  callee: string;
  argTexts: string[];
  /** 这次调用的实参（exactValues 读的）；读不了 null */
  args: string | null;
  argsReason?: string;
  /** 被调的是对象的方法、那个对象是纯数据时，它的值（exactValues 读的一个） */
  self: string | null;
  /** 在页面里只读调用一次得到的（exactValues 读的一个）；没有 null */
  result: string | null;
  resultReason?: string;
  /** 返回的是 Promise */
  promise?: boolean;
  moment: CallMoment | null;
  callAt: string;
}
export interface NativeRepro { lines: { kind: 'ok' | 'bad' | 'warn' | 'info'; text: string }[]; file: { name: string; text: string } | null }

/** 断点没有停在这次调用上的，读到的不一定是调用时的值 */
export function momentNote(m: CallMoment | null): string {
  if (!m || (m.at === 'here' && !m.writes.length)) return '';
  const line = m.line ? '断点停在第 ' + m.line + ' 行' : '断点停在别的脚本里', w = m.writes.join('、');
  const why = m.writes.length ? line + (m.past ? '，已经过了这次调用，后来又改过 ' + w : '，到这次调用之前还会改 ' + w)
    : line + (m.at === 'elsewhere' ? '，不在调用它的那个函数里' : m.past ? '，已经过了这次调用' : '，还没有走到这次调用');
  return why + '：输入是此刻读到的，' + (m.writes.length ? '不是调用时的' : '调用时可能不一样') + '。让断点停在这次调用上，再点一次';
}

export function nativeRepro(c: NativeCallInput): NativeRepro {
  const { fn } = c, args = listOf(c.args), note = momentNote(c.moment);
  const lines: NativeRepro['lines'] = note ? [{ kind: 'warn', text: note }] : [];
  const what = fn.standard ?? (fn.name || 'bind 过的函数');
  if (!args) return { lines: [...lines, { kind: 'bad', text: '浏览器自带的 ' + what + '：这次调用的输入读不成纯数据，没有生成代码' + (c.argsReason ? '。' + c.argsReason : '') }], file: null };

  const page = listOf(c.result), threw = !page && !c.promise && /^\w*(?:Error|Exception)\b/.test(c.resultReason ?? '') ? c.resultReason! : '';
  const unread = c.promise ? '返回的是 Promise，页面停着时拿不到结果' : /副作用/.test(c.resultReason ?? '') ? 'V8 的只读检查没让调用它，插件不替页面再调用一次'
    : /不是纯数据/.test(c.resultReason ?? '') ? '返回的不是纯数据（页面对象、函数）' : c.resultReason || '没有读到';
  const texts: ReproArg[] = args.map((value, i) => ({ text: (c.argTexts[i] ?? '').trim(), value }));
  const at = '// ' + (note ? '读到的输入' : '断点时这次调用的输入') + '：' + cut(c.callee.replace(/\s+/g, ' ') + '(' + texts.map((a) => a.text.replace(/\s+/g, ' ')).join(', ') + ')', 120) + (c.callAt ? '（' + c.callAt + '）' : '');
  /** 写死的参数照值写在调用里，别的起一个常量；返回声明、调用里的写法 */
  const inputs = (list: ReproArg[], taken: string): { decl: string[]; use: string[] } => {
    const fixed = list.map((a) => CONSTANT.test(a.text) || special(a.value) !== null), names = argNames(list.map((a, i) => (fixed[i] ? { ...a, text: '' } : a)), taken);
    return {
      decl: list.flatMap((a, i) => (fixed[i] ? [] : ['const ' + names[i] + ' = ' + code(a.value) + ';' + (names[i] !== a.text ? ' // 参数：' + cut(a.text.replace(/\s+/g, ' '), 80) : '')])),
      use: list.map((a, i) => (fixed[i] ? code(a.value) : names[i])),
    };
  };
  const file = (head: string[], decl: string[], tail: string[]): NativeRepro['file'] => ({
    name: (what.split('.').pop()!.replace(/[^\w$-]+/g, '') || 'native') + '.js',
    text: [...head.map((x) => '// ' + x), ...(note ? ['// 注意：' + note] : []), at, ...decl, ...(decl.length ? [''] : []), ...tail].join('\n') + '\n',
  });

  if (fn.standard) {
    const path = fn.standard, local = runStandard(path, args), bad = 'threw' in local;
    // 页面算出的和标准的不一样（页面动过它用到的东西）：不说成等价，下面按调用片段写
    if (bad ? !page : !threw && (!page || same(local.value, revived(page[0])))) {
      const { decl, use } = inputs(texts, path.split('.')[0]);
      const form = !bad && NODE_FORM[path], body = form ? form(use[0]) : path + '(' + use.join(', ') + ')';
      const head = [path + '：浏览器自带的标准函数，' + (form ? 'Node 里用 Buffer 写：' + NODE_WHY[path] : 'Node 里也有同一个')];
      if (bad) {
        lines.push({ kind: 'warn', text: '标准内置函数 ' + path + '：这次的输入会让它抛异常（' + local.threw + '）' + (threw ? '，页面里也一样' : '') });
        return { lines, file: file(head, decl, ['console.log(' + body + ');', '// 这次的输入会抛异常：' + local.threw]) };
      }
      lines.push(page ? { kind: 'ok', text: '✅ 标准内置函数 ' + path + '：' + (note ? '读到的输入' : '断点时这次调用的输入') + '，在本地算出的和页面算出的一样' }
        : { kind: 'info', text: '标准内置函数 ' + path + '：用' + (note ? '读到的输入' : '断点时这次调用的输入') + '，在本地按标准算出 ' + cut(shownValue(local.value), 200) + '。没有和页面核对：' + unread });
      return { lines, file: file(head, decl, ['console.log(' + body + ');', (page ? '// 页面算出的：' : '// 本地按标准算出的（没有和页面核对）：') + cut(shownValue(local.value), 2000)]) };
    }
    lines.push({ kind: 'bad', text: '❌ 按标准的 ' + path + ' 在本地' + (bad ? '会抛异常（' + local.threw + '）' : '算出 ' + cut(shownValue(local.value), 120)) + '，页面里' + (page ? '是 ' + cut(code(page[0]), 120) : '抛了 ' + threw) + '：页面动过它用到的东西，不能当成等价的' });
  }

  // 别的：照页面的写法调用。方法所在的对象是纯数据（字符串、数组）的，一起写进去
  const parts = calleeParts(c.callee), self = parts?.object ? listOf(c.self) : null;
  const root = parts?.root || what.split('.')[0];
  const { decl, use } = inputs(self ? [{ text: parts!.object!, value: self[0] }, ...texts] : texts, self ? '' : root);
  const method = parts?.prop ?? (t.isValidIdentifier(fn.name, false) ? fn.name : null);
  // 数字写在 . 前面会当成小数点
  const on = self && method ? (/^-?\d/.test(use[0]) ? '(' + use[0] + ')' : use[0]) + '.' + method : parts?.text ?? c.callee;
  const call = on + '(' + (self && method ? use.slice(1) : self ? use.slice(1) : use).join(', ') + ')';
  const alone = !!self && !!method;
  lines.push({ kind: 'info', text: '浏览器自带的 ' + what + '：没有确认 Node 里有等价的写法，给的是带这次输入的调用片段' + (alone ? '' : '，Node 里没有它时在页面的控制台里运行') });
  const got = page ? '断点时在页面里只读调用一次，返回：' + cut(code(page[0]), 2000) : threw ? '断点时在页面里只读调用一次，抛了异常：' + threw : '页面返回的没有读到：' + unread;
  lines.push({ kind: page ? 'info' : 'warn', text: cut(got, 300) });
  return { lines, file: file(['浏览器自带的 ' + what + '：没有确认 Node 里有等价的写法' + (alone ? '' : '；Node 里没有它时，在页面的控制台里运行')], decl, ['console.log(' + call + ');', '// ' + got]) };
}
