/**
 * 定值的来源：能不能直接写成字面量（2026-12-01 用户：「像 TimeStamp 这种时间戳，虽然可能第二次请求不变，但要拿这个页面的数据
 * 肯定要还原它的算法，所以不能变成定值；像 key、iv 这种是固定的，就可以」）。
 *
 * qccqcc 的经验（scripts/p47-qcc-field-stability.ts 实测，不记值）：请求体的 key、IV、TimesTamp 都来自页面给的 qccppm.split("|")，
 * KM、Ver 来自 window.qccrkeys；同一次加载里它们不变，但不是代码里写死的——TimesTamp 是 32 位十六进制（不像时间戳），
 * 每次加载页面由服务器给；RsaPubAes 是对 key 的 RSA 加密（带随机填充）。只看「这次读到什么」分不出哪些能写死。
 *
 * 规则（与网站无关）：
 *   - code：值只由代码里的字面量（含已解码的字符串）经纯运算得到——字面量、只读的定值变量、一元/二元/逻辑/条件运算、
 *     数组/对象字面量、成员读取、字符串的纯方法（split、slice、join、replace……）、parseInt、Number、JSON、Math（random 除外）等。
 *     这种值每次加载都一样，可以直接写成字面量；
 *   - page：其余都算运行时输入——页面给的全局变量（qccppm、window.xxx）、cookie、存储、时间、随机数、eval、
 *     调用页面里的函数、形参、会被重新赋值的变量……要重新加载页面也读到同一个值，才写成字面量；
 *   - generated：名字或值的样子像每次生成的（时间戳、随机数、签名、token……），即使两次加载碰巧相同（页面被缓存）也不写成字面量。
 */
import * as t from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';

export type ValueSource = { kind: 'code' } | { kind: 'page'; input: string };

const PURE_STRING_METHODS = new Set(['split', 'slice', 'substr', 'substring', 'join', 'concat', 'toUpperCase', 'toLowerCase', 'replace', 'charAt', 'charCodeAt', 'trim', 'padStart', 'padEnd', 'repeat', 'indexOf', 'lastIndexOf', 'reverse', 'toString', 'toFixed', 'at', 'startsWith', 'endsWith', 'includes']);
const PURE_GLOBAL_FUNCTIONS = new Set(['parseInt', 'parseFloat', 'Number', 'String', 'Boolean', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape', 'atob', 'btoa', 'isNaN', 'isFinite']);
const PURE_STATIC: Record<string, Set<string>> = {
  Math: new Set(['abs', 'ceil', 'floor', 'round', 'max', 'min', 'pow', 'sqrt', 'trunc', 'sign', 'log', 'exp']),
  JSON: new Set(['parse', 'stringify']),
  String: new Set(['fromCharCode']),
  Number: new Set(['parseInt', 'parseFloat']),
};
const PURE_GLOBAL_VALUES = new Set(['undefined', 'NaN', 'Infinity']);

/** 简短地说出运行时输入是什么（注释里用） */
function describe(n: t.Node): string {
  if (t.isIdentifier(n)) return n.name;
  if (t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property)) return describe(n.object) + '.' + n.property.name;
  if (t.isMemberExpression(n)) return describe(n.object) + '[…]';
  if (t.isCallExpression(n) || t.isNewExpression(n)) return (t.isNewExpression(n) ? 'new ' : '') + describe(n.callee as t.Node) + '()';
  if (t.isThisExpression(n)) return 'this';
  return n.type;
}

export function valueSourceOf(b: Binding, cache = new Map<Binding, ValueSource>()): ValueSource {
  const hit = cache.get(b);
  if (hit) return hit;
  // 递归时先占位：循环引用算运行时输入
  cache.set(b, { kind: 'page', input: b.identifier.name });
  let r: ValueSource;
  if (!b.constant || b.kind === 'param' || !b.path.isVariableDeclarator()) r = { kind: 'page', input: b.kind === 'param' ? '形参 ' + b.identifier.name : b.identifier.name };
  else {
    const init = (b.path as NodePath<t.VariableDeclarator>).get('init');
    r = init.node ? exprSource(init as NodePath<t.Expression>, cache) : { kind: 'page', input: b.identifier.name };
  }
  cache.set(b, r);
  return r;
}

function exprSource(p: NodePath, cache: Map<Binding, ValueSource>): ValueSource {
  const n = p.node as t.Node;
  const page = (x: t.Node): ValueSource => ({ kind: 'page', input: describe(x) });
  const all = (ps: NodePath[]): ValueSource => {
    for (const q of ps) { const s = exprSource(q, cache); if (s.kind === 'page') return s; }
    return { kind: 'code' };
  };
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n) || t.isRegExpLiteral(n)) return { kind: 'code' };
  if (t.isTemplateLiteral(n)) return all((p as any).get('expressions'));
  if (t.isIdentifier(n)) {
    const b = p.scope.getBinding(n.name);
    if (!b) return PURE_GLOBAL_VALUES.has(n.name) ? { kind: 'code' } : page(n);
    return valueSourceOf(b, cache);
  }
  if (t.isUnaryExpression(n)) return n.operator === 'delete' ? page(n) : exprSource(p.get('argument') as unknown as NodePath, cache);
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return all([p.get('left') as unknown as NodePath, p.get('right') as unknown as NodePath]);
  if (t.isConditionalExpression(n)) return all([p.get('test') as unknown as NodePath, p.get('consequent') as unknown as NodePath, p.get('alternate') as unknown as NodePath]);
  if (t.isSequenceExpression(n)) return all((p as any).get('expressions'));
  if (t.isParenthesizedExpression(n)) return exprSource(p.get('expression') as unknown as NodePath, cache);
  if (t.isArrayExpression(n)) return all(((p as any).get('elements') as unknown as NodePath[]).filter((q) => q.node));
  if (t.isObjectExpression(n)) {
    const parts: NodePath[] = [];
    for (const q of (p as any).get('properties') as unknown as NodePath[]) {
      if (!q.isObjectProperty() || (q.node.computed && !t.isStringLiteral(q.node.key))) return page(n);
      parts.push(q.get('value') as unknown as NodePath);
    }
    return all(parts);
  }
  if (t.isMemberExpression(n)) {
    // 读代码值的成员（"a|b".split("|")[1]、[…][0]、"s".length）；读全局对象（window.x、document.cookie、location）是运行时输入
    const obj = exprSource(p.get('object') as unknown as NodePath, cache);
    if (obj.kind === 'page') return t.isIdentifier(n.object) && !p.scope.getBinding(n.object.name) ? page(n) : obj;
    return n.computed ? exprSource(p.get('property') as unknown as NodePath, cache) : { kind: 'code' };
  }
  if (t.isCallExpression(n)) {
    const callee = n.callee;
    const args = (p as any).get('arguments') as unknown as NodePath[];
    if (t.isIdentifier(callee) && !p.scope.getBinding(callee.name) && PURE_GLOBAL_FUNCTIONS.has(callee.name)) return all(args);
    if (t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.property)) {
      const m = callee.property.name;
      if (t.isIdentifier(callee.object) && !p.scope.getBinding(callee.object.name) && PURE_STATIC[callee.object.name]?.has(m)) return all(args);
      if (PURE_STRING_METHODS.has(m)) return all([p.get('callee.object') as unknown as NodePath, ...args]);
    }
    return page(n);
  }
  return page(n);
}

/** 名字像每次生成的值（时间戳、随机数、签名、token、会话……） */
export function generatedName(name: string | undefined | null): boolean {
  if (!name) return false;
  const lower = name.toLowerCase();
  // 整个名字里出现（TimesTamp 拆词后是 Times + Tamp，要看整体）
  if (/timestamp|nonce|captcha|uuid|guid|traceid|signature|csrf|xsrf/.test(lower)) return true;
  // 按驼峰、下划线拆成词再比：timeout、design、assign 不算
  const words = name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).map((w) => w.toLowerCase()).filter(Boolean);
  const GEN = new Set(['time', 'ts', 't', 'stamp', 'sign', 'sig', 'token', 'ticket', 'session', 'sid', 'rand', 'random', 'expire', 'expires', 'nonce', 'salt', 'now', 'date']);
  return words.some((w) => GEN.has(w));
}

/** 值的样子像时间（10 位秒、13 位毫秒，离现在不到一年；或 ISO 日期） */
export function looksLikeTime(value: string): boolean {
  if (/^\d{10}$|^\d{13}$/.test(value)) {
    const ms = value.length === 10 ? Number(value) * 1000 : Number(value);
    return Math.abs(ms - Date.now()) < 366 * 86400 * 1000;
  }
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value);
}
