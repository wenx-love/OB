/**
 * 代入值之后的常量折叠（与静态规则 transforms 里的 fold-literals 不同：这里只从刚换成值的位置往外折。2026-12-01 用户：qccqcc 的 if (!_0x2e25c3 && _0x33c494 != 0)，行尾说条件里的变量没变过，
 * 「那能不能直接改成 if (true)」）。
 *
 * 只从「刚换成值的位置」往外折：外层是只含字面量的运算时算出结果换上去，一层层往外，直到遇到不能折的地方。
 * 这样不会去动代码里本来就有的字面量运算（那是别的规则的事），也不会越过任何还有变量的运算。
 *   - 一元 ! - + ~ typeof、二元比较与算术、位运算：两边（或唯一的操作数）都是字面量才算；
 *   - && || ??：左边是字面量时按 JS 规则选出整个表达式的值（false && f() → false，true && x → x）；被跳过的那边原本也不会执行；
 *   - 结果是字符串、有限数字、布尔或 null 才换（NaN、Infinity、-0、undefined 不换）；
 *   - 停在 if 的条件、?: 的条件等位置上：if (!false && 2 != 0) 折成 if (true)，分支本身保留（用户要的是 if (true)）。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';

/** 字面量的值（-5 这样的负数也算） */
export function literalValue(n: t.Node | null | undefined): { v: unknown } | null {
  if (!n) return null;
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return { v: n.value };
  if (t.isNullLiteral(n)) return { v: null };
  if (t.isUnaryExpression(n, { operator: '-' }) && t.isNumericLiteral(n.argument)) return { v: -n.argument.value };
  return null;
}

function toNode(v: unknown): t.Expression | null {
  if (typeof v === 'string') return t.stringLiteral(v);
  if (typeof v === 'boolean') return t.booleanLiteral(v);
  if (v === null) return t.nullLiteral();
  if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)) return t.valueToNode(v) as t.Expression;
  return null;
}

function unary(op: string, a: any): { v: unknown } | null {
  switch (op) {
    case '!': return { v: !a };
    case '-': return { v: -a };
    case '+': return { v: +a };
    case '~': return { v: ~a };
    case 'typeof': return { v: typeof a };
    default: return null;
  }
}

function binary(op: string, a: any, b: any): { v: unknown } | null {
  switch (op) {
    case '==': return { v: a == b };
    case '!=': return { v: a != b };
    case '===': return { v: a === b };
    case '!==': return { v: a !== b };
    case '<': return { v: a < b };
    case '<=': return { v: a <= b };
    case '>': return { v: a > b };
    case '>=': return { v: a >= b };
    case '+': return { v: a + b };
    case '-': return { v: a - b };
    case '*': return { v: a * b };
    case '/': return { v: a / b };
    case '%': return { v: a % b };
    case '&': return { v: a & b };
    case '|': return { v: a | b };
    case '^': return { v: a ^ b };
    case '<<': return { v: a << b };
    case '>>': return { v: a >> b };
    case '>>>': return { v: a >>> b };
    default: return null;
  }
}

/** 表达式的值只用来判断真假：if / ?: / while / do-while / for 的条件，或 ! 的操作数 */
function inTestPosition(p: NodePath): boolean {
  const up = p.parentPath;
  if (!up) return false;
  const un: any = up.node;
  if ((up.isIfStatement() || up.isConditionalExpression() || up.isWhileStatement() || up.isDoWhileStatement() || up.isForStatement()) && un.test === p.node) return true;
  return up.isUnaryExpression({ operator: '!' });
}

/** 路径还挂在树上（外层已被别的折叠换掉时不再处理） */
function attached(p: NodePath): boolean {
  for (let q: NodePath | null = p; q && q.parentPath; q = q.parentPath) {
    const c: any = q.container;
    const cur = Array.isArray(c) ? c[q.key as number] : c?.[q.key as string];
    if (cur !== q.node) return false;
  }
  return true;
}

export interface FoldRecord {
  /** 折叠前最外层那个表达式的原文起点（派生 AST 里的位置，调用方换成原文偏移） */
  start: number | null;
  before: string;
  after: string;
}

/**
 * 从 p（刚换成字面量的位置）往外折叠。返回折叠记录（没折就是 null）。
 * gen：把节点打印成文字（记录用）。
 */
export function foldAround(p: NodePath, gen: (n: t.Node) => string, onKeepLoc?: (start: number, end: number) => void): FoldRecord | null {
  if (!attached(p)) return null;
  // 折叠前先记下外层各级运算的写法（记录里给出折叠前最外层那一级）
  const chain: { start: number | null; text: string }[] = [];
  for (let q = p.parentPath; q && chain.length < 24 && (q.isUnaryExpression() || q.isBinaryExpression() || q.isLogicalExpression()); q = q.parentPath) {
    chain.push({ start: typeof q.node.start === 'number' ? q.node.start : null, text: gen(q.node) });
  }
  let cur = p;
  let depth = 0;
  for (;;) {
    const par = cur.parentPath;
    if (!par) break;
    const pn: any = par.node;
    let next: t.Expression | null = null;
    if (par.isUnaryExpression() && pn.argument === cur.node) {
      const a = literalValue(pn.argument);
      if (pn.operator === '-' && t.isNumericLiteral(pn.argument)) break; // -5 本身就是字面量写法
      const r = a ? unary(pn.operator, a.v) : null;
      next = r ? toNode(r.v) : null;
    } else if (par.isBinaryExpression()) {
      const a = literalValue(pn.left);
      const b = literalValue(pn.right);
      const r = a && b ? binary(pn.operator, a.v, b.v) : null;
      next = r ? toNode(r.v) : null;
    } else if (par.isLogicalExpression() && pn.left === cur.node) {
      const a = literalValue(pn.left);
      if (a) {
        const pickLeft = pn.operator === '&&' ? !a.v : pn.operator === '||' ? !!a.v : a.v !== null && a.v !== undefined;
        next = pickLeft ? pn.left : pn.right;
      }
    } else if (par.isLogicalExpression() && pn.right === cur.node) {
      const a = literalValue(pn.left);
      const b = literalValue(pn.right);
      if (a && b) {
        const pickLeft = pn.operator === '&&' ? !a.v : pn.operator === '||' ? !!a.v : a.v !== null && a.v !== undefined;
        next = pickLeft ? pn.left : pn.right;
      } else if (b && inTestPosition(par)) {
        // 只看真假的位置（if / ?: / 循环的条件、! 的操作数）：X && 真值、X || 假值 与 X 的真假相同（2026-12-01：
        // qccqcc 第一次加载时 _0x2e25c3 来自页面、还没换成值，_0x33c494 换成 2 后是 !_0x2e25c3 && true → !_0x2e25c3）
        if ((pn.operator === '&&' && b.v) || (pn.operator === '||' && !b.v)) next = pn.left;
      }
    }
    if (!next) break;
    depth++;
    // 折出来的新值沿用被折掉的整个表达式的位置（两栏互相定位按位置映射找）
    if (next.start == null && typeof pn.start === 'number') { next.start = pn.start; next.end = pn.end; next.loc = pn.loc; if (typeof pn.end === 'number') onKeepLoc?.(pn.start, pn.end); }
    const [np] = par.replaceWith(next) as NodePath[];
    cur = np;
    // 选出来的一边不是字面量（true && x → x）：再往外就有变量了，停
    if (!literalValue(cur.node)) break;
  }
  if (depth === 0) return null;
  const top = chain[Math.min(depth, chain.length) - 1];
  return { start: top ? top.start : null, before: top ? top.text : '', after: gen(cur.node) };
}
