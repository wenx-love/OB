/**
 * 2026-12-10 用户（mashangpa 第 4 题，sign = MD5("tuling" + timestamp + pageNumber)）：重算只看值，"tuling" + 两个参数的值
 * 和「参数按名字排序、只把值连起来」在这一个请求上拼出来一样，面板就写成了按名字排序——那不是页面的算法。
 * 这里从代码里读：写这个字段的函数里调用的摘要函数（md5、sha256……），它的实参是哪几段用 + 连起来的（或模板字符串），
 * 每一段是字面量、还是变量；变量是这个函数的参数、还是 new Date().getTime() 这类取时；它又作为请求里的哪个字段发出去
 * （同一个函数里 { page: pageNumber } 这样的对象属性、obj.page = x、params.append('page', x)、`?page=${x}`、'&page=' + x）。
 * 只读 AST，不执行页面的代码。认不出的段照实写 other，调用方不拿它写成能执行的管线
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';

export type DigestPart =
  | { kind: 'lit'; text: string; at: number }
  /**
   * 一个变量。field：它作为请求里的哪个字段发出去（没找到时 null）；fieldAt：那一处的位置。
   * source：param = 这个函数的参数；time = 取时（init 是取时的写法）；var = 别的变量（init 是它的初值写法）；other = 看不出来
   */
  | { kind: 'ref'; name: string; at: number; field: string | null; fieldAt?: number; source: 'param' | 'time' | 'var' | 'other'; init?: string; initAt?: number }
  | { kind: 'other'; text: string; at: number };

export interface DigestCall {
  /** 调用的位置（start、end）、被调用的写法（window.md5） */
  at: number;
  end: number;
  callee: string;
  /** 实参个数（md5(x, key) 这种第二个参数是 HMAC 的密钥、md5(x, null, true) 是原始字节：都不是单纯的摘要） */
  argc: number;
  /** 所在函数的名字和位置（匿名的 name 是 null） */
  fn: { name: string | null; at: number } | null;
  parts: DigestPart[];
}

const TIME_INIT = [
  /^new Date\(\)\.getTime\(\)$/, /^\(new Date\)\.getTime\(\)$/, /^new Date\(\)\.valueOf\(\)$/, /^Date\.now\(\)$/, /^\+new Date(\(\))?$/,
  /^\(?new Date\(\)\)?\.getTime\(\)$/,
];

/** 被调用的写法（a.b.md5 → "a.b.md5"；a["md5"] → "a.md5"）和最后那个名字 */
function calleeOf(n: t.Node): { text: string; name: string } | null {
  if (t.isIdentifier(n)) return { text: n.name, name: n.name };
  if (t.isMemberExpression(n)) {
    const p = n.property;
    const name = !n.computed && t.isIdentifier(p) ? p.name : t.isStringLiteral(p) ? p.value : null;
    if (!name) return null;
    const obj = calleeOf(n.object);
    return { text: (obj ? obj.text : t.isThisExpression(n.object) ? 'this' : '…') + '.' + name, name };
  }
  return null;
}

/** 一个表达式按 + 拆成几段（左结合的 a + b + c）；模板字符串拆成文字和表达式 */
function flatten(n: t.Node, out: t.Node[]): void {
  if (t.isBinaryExpression(n) && n.operator === '+') { flatten(n.left, out); flatten(n.right, out); return; }
  if (t.isParenthesizedExpression(n)) { flatten(n.expression, out); return; }
  if (t.isTemplateLiteral(n)) {
    n.quasis.forEach((q, i) => {
      const cooked = q.value.cooked ?? q.value.raw;
      if (cooked) out.push(t.stringLiteral(cooked));
      const e = n.expressions[i];
      if (e) out.push(e);
    });
    return;
  }
  out.push(n);
}

/** 一个 + 连起来的表达式最右边那段字面文字（不是文字时 null） */
function rightText(n: t.Node): string | null {
  if (t.isStringLiteral(n)) return n.value;
  if (t.isBinaryExpression(n) && n.operator === '+') return rightText(n.right);
  return null;
}

/** 这个变量作为请求里的哪个字段发出去：它被用作对象属性的值、赋给某个属性、append/set 的第二个参数、地址模板里 name= 后面的值 */
function fieldOf(binding: any, skip: { start: number; end: number }): { field: string; at: number } | null {
  for (const ref of binding.referencePaths as any[]) {
    // 摘要调用自己的实参里的不算（md5("ts=" + t) 里的 ts= 是拼进签名的文字，不是它作为哪个字段发出去）
    const rs = ref.node.start ?? -1;
    if (rs >= skip.start && rs < skip.end) continue;
    const parent = ref.parent as t.Node;
    if (t.isObjectProperty(parent) && parent.value === ref.node) {
      const k = parent.key;
      const name = !parent.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null;
      if (name) return { field: name, at: parent.start ?? 0 };
    }
    if (t.isAssignmentExpression(parent) && parent.right === ref.node && t.isMemberExpression(parent.left)) {
      const p = parent.left.property;
      const name = !parent.left.computed && t.isIdentifier(p) ? p.name : t.isStringLiteral(p) ? p.value : null;
      if (name) return { field: name, at: parent.start ?? 0 };
    }
    if (t.isCallExpression(parent) && parent.arguments[1] === ref.node && t.isStringLiteral(parent.arguments[0])) {
      const c = calleeOf(parent.callee);
      if (c && /^(append|set)$/.test(c.name)) return { field: parent.arguments[0].value, at: parent.start ?? 0 };
    }
    if (t.isTemplateLiteral(parent)) {
      const i = parent.expressions.indexOf(ref.node);
      const before = i >= 0 ? parent.quasis[i]?.value.cooked ?? '' : '';
      const m = /(?:^|[?&])([\w.\-[\]]+)=$/.exec(before);
      if (m) return { field: m[1], at: parent.start ?? 0 };
    }
    if (t.isBinaryExpression(parent) && parent.operator === '+' && parent.right === ref.node) {
      // "/x?page=" + p + "&_ts=" + t：+ 从左往右结合，t 左边是 (("/x?page=" + p) + "&_ts=")，取它最右边的那段文字
      const m = /(?:^|[?&])([\w.\-[\]]+)=$/.exec(rightText(parent.left) ?? '');
      if (m) return { field: m[1], at: parent.start ?? 0 };
    }
  }
  return null;
}

/**
 * offsets：这个字段的写入位置（在 code 里）。只看和写入位置在同一个函数里的摘要调用；
 * hashCall：摘要函数的名字（md5、sha256、sign……，和面板找字面量时用的同一个）
 */
export function digestCalls(ast: File, code: string, offsets: number[], hashCall: RegExp): DigestCall[] {
  const out: DigestCall[] = [];
  const text = (n: t.Node): string => code.slice(n.start ?? 0, n.end ?? 0).replace(/\s+/g, ' ');
  traverse(ast, {
    CallExpression(path: any) {
      const node = path.node as t.CallExpression;
      const c = calleeOf(node.callee);
      if (!c || !hashCall.test(c.name) || node.arguments.length < 1 || out.length >= 12) return;
      const fnPath = path.getFunctionParent();
      if (!fnPath) return;
      const fs = fnPath.node.start ?? 0, fe = fnPath.node.end ?? 0;
      // 写入位置在这个函数里（不在它里面的别的函数里也算：写字段的那一行常在回调、对象字面量里，和摘要调用同属一个函数）
      if (!offsets.some((o) => o >= fs && o <= fe)) return;
      const arg = node.arguments[0];
      if (!t.isExpression(arg)) return;
      const pieces: t.Node[] = [];
      flatten(arg, pieces);
      const parts: DigestPart[] = pieces.map((p): DigestPart => {
        const at = p.start ?? node.start ?? 0;
        if (t.isStringLiteral(p)) return { kind: 'lit', text: p.value, at };
        if (t.isNumericLiteral(p)) return { kind: 'lit', text: String(p.value), at };
        if (t.isIdentifier(p)) {
          const binding = path.scope.getBinding(p.name);
          if (!binding) return { kind: 'ref', name: p.name, at, field: null, source: 'other' };
          const fld = fieldOf(binding, { start: node.start ?? 0, end: node.end ?? 0 });
          const base = { kind: 'ref' as const, name: p.name, at, field: fld?.field ?? null, ...(fld ? { fieldAt: fld.at } : {}) };
          if (binding.kind === 'param') return { ...base, source: 'param' };
          const decl = binding.path.node;
          if (t.isVariableDeclarator(decl) && decl.init) {
            const init = text(decl.init);
            return { ...base, source: TIME_INIT.some((re) => re.test(init)) ? 'time' : 'var', init, initAt: decl.init.start ?? 0 };
          }
          return { ...base, source: 'other' };
        }
        return { kind: 'other', text: text(p).slice(0, 120), at };
      });
      const fnNode = fnPath.node;
      const fnName = t.isFunctionDeclaration(fnNode) && fnNode.id ? fnNode.id.name
        : t.isVariableDeclarator(fnPath.parent) && t.isIdentifier(fnPath.parent.id) ? fnPath.parent.id.name
          : t.isObjectProperty(fnPath.parent) && t.isIdentifier(fnPath.parent.key) ? fnPath.parent.key.name : null;
      out.push({ at: node.start ?? 0, end: node.end ?? 0, callee: c.text, argc: node.arguments.length, fn: { name: fnName, at: fs }, parts });
    },
  });
  return out;
}
