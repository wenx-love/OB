/**
 * 2026-12-17 用户（剑鱼标讯 searchList）：返回 { antiEncrypt, data, secretKey }，页面先 t = J.rsaDecrypt(o, q.privateKey) 解出密钥，再 await J.AESDecrypt(c, t) 解出 data。
 * 没有记录到拿着密文的那次调用时，原来把解密钥的那一处写成了「解密位置」。「如果只能静态找到 J.AESDecrypt(c, t) 的调用就先列它」。
 *
 * 算出密钥的那次调用停在代码的哪里是知道的（记录到的调用栈）。从那里顺着它的结果往后看：存进了哪个变量、换了写法（Utf8.parse(t)、importKey）以后又存进了哪里，
 * 一直到它和别的东西一起当参数交给了谁。只看代码里写着的，不看函数叫什么名字（混淆过的 J[x(724, "…")](c, t) 一样认）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { fnLabel } from './decrypt-sites.js';

/** 拿着密钥的一处调用 */
export interface KeyUse {
  start: number;
  end: number;
  /** 包着它的函数叫什么；null：不在函数里 */
  fn: string | null;
  /** 有一个参数用到了已知拿着密文的变量（holds） */
  data: boolean;
}
export interface KeyUses {
  uses: KeyUse[];
  /** 算出来的密钥由这个函数返回出去了：要到调用它的那一层接着找 */
  returned: boolean;
  /** 存进了哪些变量、属性（只写最后那个名字：q.plainKey 写 plainKey） */
  stored: string[];
}

type Call = NodePath<t.CallExpression | t.NewExpression | t.OptionalCallExpression>;
const isCall = (p: NodePath | null | undefined): p is Call => !!p && (p.isCallExpression() || p.isNewExpression() || p.isOptionalCallExpression());
const isMember = (p: NodePath | null | undefined): p is NodePath<t.MemberExpression | t.OptionalMemberExpression> => !!p && (p.isMemberExpression() || p.isOptionalMemberExpression());
const propName = (m: t.MemberExpression | t.OptionalMemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);

/** 写死的：字面量、只有字面量的对象和数组、只收字面量的调用（混淆器的取字符串函数）、CryptoJS.mode.ECB 这种一路点下来的常量 */
function fixed(n: t.Node | null | undefined, depth = 0): boolean {
  if (!n || depth > 6) return false;
  const of = (x: t.Node | null | undefined): boolean => fixed(x, depth + 1);
  if (t.isLiteral(n)) return !t.isTemplateLiteral(n) || n.expressions.every((x) => of(x));
  if (t.isUnaryExpression(n)) return of(n.argument);
  if (t.isBinaryExpression(n)) return of(n.left) && of(n.right);
  if (t.isArrayExpression(n)) return n.elements.every((x) => of(x));
  if (t.isObjectExpression(n)) return n.properties.every((x) => t.isObjectProperty(x) && of(x.value));
  if (t.isCallExpression(n)) return n.arguments.length > 0 && n.arguments.every((x) => of(x));
  if (t.isMemberExpression(n)) { const root = rootOf(n); return t.isIdentifier(root) && /^[A-Z]/.test(root.name) && /^(?:mode|pad|enc|algo)$/.test(propName(firstMember(n)) ?? ''); }
  return false;
}
/** a.b.c：最里面的 a；firstMember：a.b */
function rootOf(n: t.Node): t.Node { let x = n; while (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) x = x.object; return x; }
function firstMember(n: t.MemberExpression): t.MemberExpression { let x = n; while (t.isMemberExpression(x.object)) x = x.object; return x; }

/** 只是存起来、打印、发消息的：不是拿它解密 */
const ASIDE_ROOT = /^(?:console|localStorage|sessionStorage|JSON|Object|Reflect|Math|Promise|document|history)$/;
const ASIDE_METHOD = /^(?:log|info|warn|error|debug|setItem|setRequestHeader|append|set|push|unshift|assign|postMessage|emit|\$emit|dispatch|commit|addEventListener|setTimeout|setInterval)$/;
function aside(callee: t.Node): boolean {
  const root = rootOf(callee), name = t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee) ? propName(callee) : t.isIdentifier(callee) ? callee.name : null;
  return (t.isIdentifier(root) && ASIDE_ROOT.test(root.name)) || (!!name && ASIDE_METHOD.test(name));
}

const MAX_USES = 4;
/**
 * at：算出密钥的那次调用在源码里的位置（V8 给的：被调用的名字、属性名，a[x](…) 的是左括号）。holds：那一层里已知拿着密文的变量。
 * 用到了 holds 的那几处在前面，有这样的就只给这样的；别的按在代码里的先后
 */
export function keyUses(ast: File, at: number, holds: string[] = []): KeyUses {
  let call: Call | null = null;
  const size = (p: NodePath): number => (p.node.end ?? 0) - (p.node.start ?? 0);
  traverse(ast, {
    'CallExpression|OptionalCallExpression|NewExpression'(p: NodePath) {
      const n = p.node as t.CallExpression;
      const from = (p.isNewExpression() ? n.start : n.callee.start) ?? -1, to = n.arguments[0]?.start ?? n.end ?? -1;
      if (from < 0 || at < from || at >= to || (call && size(p) >= size(call))) return;
      call = p as Call;
    },
  } as any);
  if (!call) return { uses: [], returned: false, stored: [] };
  const origin: Call = call, home = origin.getFunctionParent();
  const data = holds.map((x) => origin.scope.getBinding(x)).filter((x): x is Binding => !!x);
  const uses = new Map<number, KeyUse>(), vars = new Set<Binding>(), places = new Set<string>(), names = new Set<string>();
  let returned = false, steps = 0;

  /** 这个参数里用到了拿着密文的变量 */
  const usesData = (arg: NodePath): boolean => data.some((b) => b.referencePaths.some((r) => r === arg || r.isDescendant(arg)));
  const record = (p: Call): void => {
    if (p.node === origin.node || uses.has(p.node.start ?? -1)) return;
    const args = p.get('arguments') as unknown as NodePath[], fn = p.getFunctionParent();
    uses.set(p.node.start ?? -1, { start: p.node.start ?? 0, end: p.node.end ?? 0, fn: fn ? fnLabel(fn) : null, data: args.some(usesData) });
  };
  /** 存进了一个变量、一个属性：看后面谁用到它 */
  const stored = (target: t.Node, p: NodePath, boxed: boolean): void => {
    if (t.isIdentifier(target)) {
      const b = p.scope.getBinding(target.name);
      if (!b || vars.has(b)) return;
      vars.add(b);
      names.add(target.name);
      for (const r of b.referencePaths) if ((r.node.start ?? 0) > (origin.node.start ?? 0) || r.getFunctionParent() !== home) flow(r, boxed);
      return;
    }
    if (!t.isMemberExpression(target)) return;
    // q.plainKey：别处写成同样的 q.plainKey 的。存的地方在后面读它的前面才算（读的在别的函数里的也算）
    const name = propName(target), root = t.isIdentifier(target.object) ? target.object.name : t.isThisExpression(target.object) ? 'this' : null;
    if (!name || !root || places.has(root + '.' + name)) return;
    places.add(root + '.' + name);
    names.add(name);
    const own = root === 'this' ? null : p.scope.getBinding(root);
    traverse(ast, {
      'MemberExpression|OptionalMemberExpression'(m: NodePath) {
        const n = m.node as t.MemberExpression;
        if (n === target || propName(n) !== name || (n.start ?? 0) <= (origin.node.start ?? 0)) return;
        if (root === 'this' ? !t.isThisExpression(n.object) : !t.isIdentifier(n.object, { name: root }) || m.scope.getBinding(root) !== own) return;
        if (m.parentPath?.isAssignmentExpression() && m.parentPath.node.left === n) return;
        flow(m, boxed);
      },
    } as any);
  };
  /** 一个值（密钥，或者装着它的对象、拿它造出来的东西：boxed）交给了谁 */
  function flow(from: NodePath, inBox = false): void {
    let p = from, boxed = inBox;
    while (++steps < 4000) {
      const q = p.parentPath;
      if (!q) return;
      const n = q.node as any;
      if (q.isAwaitExpression() || q.isParenthesizedExpression() || q.isLogicalExpression() || (q.isConditionalExpression() && n.test !== p.node)
        || (q.isSequenceExpression() && n.expressions[n.expressions.length - 1] === p.node) || q.isTemplateLiteral() || q.isBinaryExpression({ operator: '+' })) { p = q; continue; }
      if (q.isVariableDeclarator() && n.init === p.node) { stored(n.id, q, boxed); return; }
      if (q.isAssignmentExpression() && n.right === p.node) { stored(n.left, q, boxed); p = q; continue; }
      if (q.isReturnStatement() || (q.isArrowFunctionExpression() && n.body === p.node)) {
        if ((q.isReturnStatement() ? q.getFunctionParent() : q)?.node === home?.node) returned = true;
        return;
      }
      if (q.isObjectProperty() && n.value === p.node && q.parentPath?.isObjectExpression()) { p = q.parentPath; boxed = true; continue; }
      if (q.isArrayExpression() || q.isSpreadElement()) { p = q; boxed = true; continue; }
      if (isMember(q) && n.object === p.node) {
        const c = q.parentPath;
        if (isCall(c) && c.node.callee === q.node) {
          const args = c.get('arguments') as unknown as NodePath[];
          // rsaDecrypt(o).then(t => …)：回调的第一个参数
          if (propName(n) === 'then') { const cb = args[0]; if (cb?.isFunction() && cb.node.params[0]) { const id = cb.node.params[0]; if (t.isIdentifier(id)) { const b = cb.scope.getBinding(id.name); if (b && !vars.has(b)) { vars.add(b); b.referencePaths.forEach((r) => flow(r)); } } } return; }
          // 拿密钥造出来的对象解密文：cipher.decrypt(c)
          if (args.some(usesData)) { record(c); return; }
          // t.toString()、t.slice(0, 16)：结果还是它
          p = c; continue;
        }
        if (!boxed) return;
        p = q; continue;
      }
      if (isCall(q) && n.callee !== p.node) {
        const args = q.get('arguments') as unknown as NodePath[], others = args.filter((x) => x.node !== p.node);
        if (args.some(usesData)) { record(q); return; }
        // 装着密钥的对象里还有别的、写死以外的东西：和密钥一起交出去的
        const inside = p.isObjectExpression() && p.node.properties.some((x) => !t.isObjectProperty(x) || (!fixed(x.value) && !(from.node.start! >= x.start! && from.node.end! <= x.end!)));
        // 别的参数都是写死的（Utf8.parse(t)、importKey("raw", t, {…}, false, […])）：换了写法，结果还是它
        if (others.every((x) => fixed(x.node)) && !inside) { p = q; continue; }
        if (!aside(n.callee)) record(q);
        return;
      }
      return;
    }
  }
  flow(origin);
  const all = [...uses.values()].sort((a, b) => a.start - b.start), sure = all.filter((x) => x.data);
  return { uses: (sure.length ? sure : all).slice(0, MAX_USES), returned, stored: [...names] };
}
