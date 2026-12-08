/**
 * 2026-12-07 用户（七麦 analysis）：「请对 URL 拼接表达式做常量折叠/别名解析，找到写入点，不要只匹配 analysis 字面量」。
 * 信封解开之后，用解出来的东西回到脚本里找拼它的代码：
 *   - 时间那一段减去的写死的数（1661224081041）在代码里出现的地方（数字字面量，不算字符串、注释、对象的键里的）；
 *   - 字段名、分隔符在脚本里常常也是用同一个密钥异或过的 Base64（七麦的 "GRcbWUhEChc=" 解出来是 analysis），
 *     它（或它的别名）被用到的地方；字段名原样写着的字符串（"?analysis=" 这类）也算；
 * 写死的数和字段名落在同一个 webpack 模块（或一个包住另一个的函数）里的那几处才算；剩下的要正好在一个函数里，那就是写入点；
 * 落在不止一个函数里就不点名（2026-12-08 对抗审查：同一个数先出现在不相干的函数里时，原来取了第一处）。
 * 找到的函数把拼字别名换回字面量（char-table.ts），给人看拼接的表达式。只读源码，不执行。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { parseCode } from './parser.js';
import { aliasUses, restoreRange, type CharTable } from './char-table.js';
import { webpackModuleAt } from './wasm-glue.js';
import { hiddenStrings, type HiddenString, type XorEnvelope } from './xor-envelope.js';

export interface EnvelopeWriter {
  /** 拼这个值的函数在源码里的起止（fnEnd 是最后那个 } 的下标） */
  fnAt: number;
  fnEnd: number;
  /** 定位用的那一处（写死的数、字段名用到的地方） */
  at: number;
  /** 凭什么找到的：写死的数、用同一个密钥藏起来的字段名、原样写着的字段名 */
  anchors: { kind: 'number' | 'field' | 'name'; at: number; text: string }[];
  /** 函数是传给谁的（别名换回去之后的写法，如 o().interceptors.request.use） */
  callee: string | null;
  /** axios 的请求拦截器（interceptors.request.use 注册的函数） */
  interceptor: boolean;
  /** webpack 模块编号 */
  module: string | null;
  /** 这个函数的代码，拼字别名换回了字面量（太长的截掉） */
  code: string;
  /** 脚本里用同一个密钥藏起来的串；canon：脚本自己从第 1 个字符起用的那一圈密钥 */
  hidden: { canon: string; shift: number; found: HiddenString[] } | null;
}

const B64LIT = /^[A-Za-z0-9+/]{2,340}={0,2}$/;

/** field：字段名（地址参数名、请求头名……）。在这个脚本里找不到、或落在不止一个函数里时给 null。ast：Worker 里留着的语法树 */
export function envelopeWriter(src: string, env: XorEnvelope, field: string, ct: CharTable | null, ast?: File): EnvelopeWriter | null {
  let file: File;
  try { file = ast ?? parseCode(src); } catch { return null; }
  const lits = new Set(env.segs.flatMap((s) => (s.role.kind === 'time-offset' && s.role.literal !== null ? [s.role.literal] : [])));
  const fns: { start: number; end: number; node: t.Function; parent: t.Node | null }[] = [];
  const numbers: { at: number; text: string }[] = [];
  const names: { at: number; text: string }[] = [];
  const cands: { literal: string; alias: string | null; at: number }[] = [];
  // 别名赋值里直接写的（Ft="GRcb…"）按别名算，不再单列：用到的是别名
  const asAlias = new Set(ct ? [...ct.valueAt.values()] : []);
  const nameRe = new RegExp('(?:^|[?&])' + field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=');
  traverse(file, {
    noScope: true,
    Function(p) { const n = p.node; if (n.start != null && n.end != null) fns.push({ start: n.start, end: n.end, node: n, parent: p.parent }); },
    NumericLiteral(p) {
      const n = p.node;
      if (!lits.has(n.value) || (n.extra?.raw as string | undefined) !== String(n.value) || n.start == null) return;
      if ((t.isObjectProperty(p.parent) || t.isClassProperty(p.parent) || t.isObjectMethod(p.parent) || t.isClassMethod(p.parent)) && (p.parent as any).key === n && !(p.parent as any).computed) return;
      numbers.push({ at: n.start, text: String(n.value) });
    },
    StringLiteral(p) {
      const n = p.node;
      if (n.start == null) return;
      if (n.value === field || nameRe.test(n.value)) names.push({ at: n.start, text: n.value });
      if (B64LIT.test(n.value) && n.value.length % 4 === 0 && !asAlias.has(n.start) && cands.length < 20_000) cands.push({ literal: n.value, alias: null, at: n.start });
    },
  });
  if (ct && ct.src === src) for (const [name, v] of ct.aliases) if (v.length >= 4 && v.length % 4 === 0 && B64LIT.test(v)) cands.push({ literal: v, alias: name, at: ct.aliasAt.get(name) ?? -1 });
  const known = [field, ...(env.sep ? [env.sep] : [])];
  const hidden = hiddenStrings(env.key, cands, known);
  const anchors: EnvelopeWriter['anchors'] = numbers.map((n) => ({ kind: 'number' as const, ...n }));
  for (const h of hidden?.found ?? []) {
    if (h.text !== field) continue;
    const at = h.alias ? (ct && ct.src === src ? aliasUses(src, h.alias, ct) : []) : [h.at];
    for (const x of at) anchors.push({ kind: 'field', at: x, text: h.literal });
  }
  for (const n of names) anchors.push({ kind: 'name', ...n });
  if (!anchors.length) return null;
  // 包住一处的最里层函数、所在的 webpack 模块
  const fnOf = (at: number) => { let best: (typeof fns)[number] | null = null; for (const f of fns) if (f.start <= at && at < f.end && (!best || f.end - f.start < best.end - best.start)) best = f; return best; };
  const modOf = (at: number): string | null => webpackModuleAt(src, at)?.id ?? null;
  const nums = anchors.filter((a) => a.kind === 'number');
  const fields = anchors.filter((a) => a.kind !== 'number');
  const related = (n: number, f: number): boolean => {
    const mn = modOf(n);
    if (mn !== null && mn === modOf(f)) return true;
    const fa = fnOf(f);
    const na = fnOf(n);
    return (!!fa && fa.start <= n && n < fa.end) || (!!na && na.start <= f && f < na.end);
  };
  let picks = nums.length && fields.length ? nums.filter((n) => fields.some((f) => related(n.at, f.at))) : nums.length ? nums : fields;
  if (!picks.length) picks = fields;
  const chosen = new Set(picks.map((a) => fnOf(a.at)));
  if (chosen.size !== 1) return null;
  const fn = [...chosen][0];
  if (!fn) return null;
  const restore = (a: number, b: number): string => (ct ? restoreRange(src, a, b, ct) : src.slice(a, b));
  const restored = restore(fn.start, fn.end);
  const parent = fn.parent;
  const callee = t.isCallExpression(parent) && parent.arguments.includes(fn.node as any) && parent.callee.start != null && parent.callee.end != null
    ? restore(parent.callee.start, parent.callee.end) : null;
  return {
    fnAt: fn.start,
    fnEnd: fn.end - 1,
    at: picks[0].at,
    anchors,
    callee,
    interceptor: !!callee && /interceptors\.request\.use$/.test(callee),
    // 模块头的 { 在函数开头之后：按定位的那一处认模块
    module: modOf(picks[0].at),
    code: restored.length > 1600 ? restored.slice(0, 1600) + '…' : restored,
    hidden,
  };
}
