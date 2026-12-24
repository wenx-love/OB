/**
 * 2026-12-06 用户（spa14.scrape.center/page/1，截图里翻到了第 2 页 offset=10）：「这里没有记录加密调用这个按钮我怎么点？」
 * 按钮补上之后照这个流程实测：第 2 页记录到 encrypt(10, 时间戳)，这次请求里 limit、offset 都是 10，算式原来写成了 limit + …（错的）。
 *
 * 值分不出是哪个字段时，看调用处的代码：传进去的实参在同一个函数里写进了哪个字段。
 *   encrypt(n, …); this.$axios.get(url, { params: { limit: this.limit, offset: n, sign: e } })  → 第 1 个实参 n 写进了 offset
 * 认这几种写法：
 *   - 实参本身读这个名字：this.offset、p.offset、p["offset"]；
 *   - 同一个变量（作用域里的同一个绑定），或同样写法的成员表达式，写进了对象字面量的属性（offset: n）、赋值给属性（p.offset = n）、
 *     拼进地址（"&offset=" + n、`offset=${n}`）、append / set("offset", n)。
 * 只有一个名字对上才给；对上几个、一个都没有给 null（面板照样写分不出）
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';

/** 第 index 个实参（从 0 数），names：值和它相同的那几个字段的名字 */
export interface ArgAsk { index: number; names: string[] }

const keyName = (n: t.Node | null | undefined, computed: boolean): string | null => {
  if (!n) return null;
  if (t.isIdentifier(n) && !computed) return n.name;
  if (t.isStringLiteral(n)) return n.value;
  return null;
};

/** 拼地址时左边最后一段文字（"…&offset=" + n 的 "…&offset="） */
function tailText(n: t.Node): string | null {
  if (t.isStringLiteral(n)) return n.value;
  if (t.isTemplateLiteral(n)) return n.quasis[n.quasis.length - 1]?.value.cooked ?? null;
  if (t.isBinaryExpression(n) && n.operator === '+') return tailText(n.right);
  return null;
}
/** 文字结尾是「名字=」（地址参数、表单）：给这个名字 */
const nameBeforeEq = (s: string | null | undefined): string | null => (s ? /(?:^|[?&])([^?&=#\s]+)=$/.exec(s)?.[1] ?? null : null);

function hasCall(n: t.Node): boolean {
  if (t.isCallExpression(n) || t.isNewExpression(n) || t.isOptionalCallExpression(n)) return true;
  if (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) return hasCall(n.object) || (n.computed && hasCall(n.property));
  return false;
}

/**
 * at：调用处的位置（调试器给的调用帧位置：在被调函数那一段，实参之前）。asks：要看的实参。
 * argc：被调函数收的参数个数（记录到几个）：实参比它少的调用不是这一个。
 * 返回每一个要看的实参写进了哪个字段（names 里的一个），分不出给 null
 */
export function argFields(ast: File, code: string, at: number, asks: ArgAsk[], argc = 0): (string | null)[] {
  const need = asks.reduce((m, a) => Math.max(m, a.index + 1), argc);
  // 这个位置上的调用：at 在被调函数那一段（实参之前）、实参够数的里面最小的那个
  let call: NodePath<t.CallExpression | t.NewExpression> | null = null;
  let size = Infinity;
  traverse(ast, {
    'CallExpression|NewExpression'(p: NodePath<t.CallExpression | t.NewExpression>) {
      const n = p.node;
      if (n.start == null || n.end == null || at < n.start || at >= n.end) return;
      const argsAt = n.arguments.length ? n.arguments[0].start ?? n.end : n.end;
      if (at >= argsAt || n.arguments.length < need) return;
      if (n.end - n.start < size) { call = p; size = n.end - n.start; }
    },
  } as any);
  const found = call as NodePath<t.CallExpression | t.NewExpression> | null;
  if (!found) return asks.map(() => null);
  const scopeAt = found.getFunctionParent() ?? found.findParent((x) => x.isProgram());
  if (!scopeAt) return asks.map(() => null);
  return asks.map((ask) => {
    const arg = found.node.arguments[ask.index];
    const names = new Set(ask.names);
    if (!arg || !names.size) return null;
    // 实参本身读这个名字
    if ((t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg)) && !hasCall(arg)) {
      const k = keyName(arg.property, arg.computed);
      if (k && names.has(k)) return k;
    }
    // 同一个值：同一个绑定的变量，或同样写法（不含调用）的成员表达式
    let same: (n: t.Node | null | undefined, p: NodePath) => boolean;
    if (t.isIdentifier(arg)) {
      const b = found.scope.getBinding(arg.name);
      same = (n, p) => !!n && t.isIdentifier(n) && n.name === arg.name && p.scope.getBinding(arg.name) === b;
    } else if ((t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg)) && !hasCall(arg) && arg.start != null && arg.end != null) {
      const text = code.slice(arg.start, arg.end);
      same = (n) => !!n && (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) && n.start != null && n.end != null && code.slice(n.start, n.end) === text;
    } else return null;
    const hit = new Set<string>();
    const take = (k: string | null, n: t.Node | null | undefined, p: NodePath): void => { if (k && names.has(k) && same(n, p)) hit.add(k); };
    scopeAt.traverse({
      ObjectProperty(p: NodePath<t.ObjectProperty>) { take(keyName(p.node.key, p.node.computed), p.node.value, p.get('value') as unknown as NodePath); },
      AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
        const l = p.node.left;
        if (p.node.operator === '=' && (t.isMemberExpression(l) || t.isOptionalMemberExpression(l))) take(keyName(l.property, l.computed), p.node.right, p.get('right') as unknown as NodePath);
      },
      CallExpression(p: NodePath<t.CallExpression>) {
        const cal = p.node.callee;
        if (!t.isMemberExpression(cal) || !/^(?:append|set)$/.test(keyName(cal.property, cal.computed) ?? '')) return;
        const [a0, a1] = p.node.arguments;
        if (t.isStringLiteral(a0) && a1) take(a0.value, a1, p.get('arguments.1') as unknown as NodePath);
      },
      BinaryExpression(p: NodePath<t.BinaryExpression>) {
        if (p.node.operator === '+') take(nameBeforeEq(tailText(p.node.left)), p.node.right, p.get('right') as unknown as NodePath);
      },
      TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
        p.node.expressions.forEach((e, i) => take(nameBeforeEq(p.node.quasis[i]?.value.cooked), e, p.get('expressions.' + i) as unknown as NodePath));
      },
    } as any);
    return hit.size === 1 ? [...hit][0] : null;
  });
}
