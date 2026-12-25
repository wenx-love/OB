/**
 * 2026-12-25（zfcg.jxf.gov.cn 的请求头 sign，用户：「插件的地方让另一个会话解决」）：
 *   sign = MD5(SHA1(`${时间戳}_${路径}_字面量`) 的十六进制)
 * 盐写在有插值的模板字符串里，原来只收没有插值的，拿不到；三段之间的分隔符也不一样、又套了两层，按常见拼法重算不出来。
 * 这里从代码里读出「字面量和空位怎么交替」：模板字符串、用 + 连起来的、编译成 "".concat(a, "_", b) 的、x += … 的（前面还有一个空位）。
 * 空位里填什么由重算那边（field-verdict.ts 的 recomputeDigest）拿这次请求里的值试，算出来逐字相同的才算数
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import { walk } from './quick-walk.js';

/** texts：各个空位两边的字面量，比空位多一个（没有字的是空字符串）；at：写在代码的哪里 */
export interface StringShape { texts: string[]; at: number }

const HOLES_MAX = 5;
const SHAPES_MAX = 80;

const isConcat = (n: t.Node): n is t.CallExpression => t.isCallExpression(n) && t.isMemberExpression(n.callee) && !n.callee.computed && t.isIdentifier(n.callee.property, { name: 'concat' });
/** concat 是字符串的：最前面那个是字面量（数组的 concat 不要） */
const onString = (n: t.Node): boolean => (isConcat(n) ? onString((n.callee as t.MemberExpression).object) : t.isStringLiteral(n) || t.isTemplateLiteral(n));

/** 字面量是文字，空位是 null；inner：拆开过的里面的节点（不再单独算一个） */
function pieces(n: t.Node, out: (string | null)[], inner: Set<t.Node>): void {
  if (t.isStringLiteral(n)) { out.push(n.value); return; }
  if (t.isParenthesizedExpression(n)) { pieces(n.expression, out, inner); return; }
  if (t.isTemplateLiteral(n)) {
    inner.add(n);
    n.quasis.forEach((q, i) => { out.push(q.value.cooked ?? ''); if (i < n.expressions.length) pieces(n.expressions[i], out, inner); });
    return;
  }
  if (t.isBinaryExpression(n, { operator: '+' })) { inner.add(n); pieces(n.left, out, inner); pieces(n.right, out, inner); return; }
  if (isConcat(n) && onString(n) && n.arguments.every((a) => t.isExpression(a))) {
    inner.add(n);
    pieces((n.callee as t.MemberExpression).object, out, inner);
    for (const a of n.arguments) pieces(a, out, inner);
    return;
  }
  out.push(null);
}

/** 像给人看的话、HTML、网址的，不是签名用的 */
const PROSE = /[\s<>]|:\/\//;
const size = (s: StringShape): number => s.texts.reduce((k, x) => k + x.replace(/[^\p{L}\p{N}]/gu, '').length, 0);

/** near 里的拼接，字面量长的在前（更像盐） */
export function stringShapes(ast: File, near: { start: number; end: number }[]): StringShape[] {
  const out: StringShape[] = [], seen = new Set<string>(), inner = new Set<t.Node>();
  walk(ast, (n: t.Node) => {
    if (n.start == null || inner.has(n) || !near.some((r) => n.start! >= r.start && n.start! < r.end)) return;
    const plus = t.isAssignmentExpression(n, { operator: '+=' });
    const from = plus ? n.right : n;
    if (!plus && !t.isTemplateLiteral(n) && !t.isBinaryExpression(n, { operator: '+' }) && !isConcat(n)) return;
    const list: (string | null)[] = plus ? [null] : [];
    pieces(from, list, inner);
    const texts = [''];
    for (const x of list) { if (x === null) texts.push(''); else texts[texts.length - 1] += x; }
    const holes = texts.length - 1, key = JSON.stringify(texts);
    if (holes < 1 || holes > HOLES_MAX || seen.has(key) || texts.every((x) => !x) || texts.some((x) => x.length > 128 || PROSE.test(x))) return;
    seen.add(key);
    out.push({ texts, at: n.start });
  });
  return out.map((s, i) => ({ s, i, k: size(s) })).sort((a, b) => b.k - a.k || a.i - b.i).slice(0, SHAPES_MAX).map((x) => x.s);
}
