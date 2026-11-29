// S 行（2026-11-29）：独立复核右栏的代理函数还原。
//
// 现有 test/proxy-functions-restored-view.test.ts 只比较表达式类型、运算符和操作数个数；
// 本文件把参考 expected 里的解码调用按 reference/call-sites.json 换成值，然后：
//   1. 可求值的调用在 node:vm 里比较参考表达式与右栏表达式的值；
//   2. 其余仍逐个比较操作数的递归形状和顺序，并用参考调用文本核对每个实参的来源位置。
//
// Run: npx vitest run test/proxy-functions-restored-view-review.test.ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import * as t from '@babel/types';
import { parseExpression } from '@babel/parser';
import traverseModule from '@babel/traverse';
import generateModule from '@babel/generator';
import { buildRestoredView } from '../src/core/restored-view.js';

const traverse = (traverseModule as any).default ?? traverseModule;
const generate = (generateModule as any).default ?? generateModule;
const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/';

const strip = (n: any): any => {
  while (n && (n.type === 'ParenthesizedExpression' || n.type === 'TSAsExpression')) n = n.expression;
  return n;
};

/** 递归比较操作数形状；不打印用户值，只保留类型、名字和字面量类型。 */
function signature(node: any): string {
  const n = strip(node);
  if (!n) return 'missing';
  if (t.isIdentifier(n)) return 'id:' + n.name;
  if (t.isStringLiteral(n)) return 'str:' + n.value.length + ':' + JSON.stringify(n.value.slice(0, 12));
  if (t.isNumericLiteral(n)) return 'num:' + String(n.value);
  if (t.isBooleanLiteral(n)) return 'bool:' + String(n.value);
  if (t.isNullLiteral(n)) return 'null';
  if (t.isMemberExpression(n)) {
    const key = n.computed
      ? t.isStringLiteral(n.property) ? 'prop:' + n.property.value : t.isNumericLiteral(n.property) ? 'prop:' + String(n.property.value) : signature(n.property)
      : t.isIdentifier(n.property) ? 'prop:' + n.property.name : signature(n.property);
    return 'member(' + signature(n.object) + ',' + key + ')';
  }
  if (t.isCallExpression(n) || t.isOptionalCallExpression(n)) {
    return 'call(' + signature(n.callee) + ';' + n.arguments.map(signature).join(',') + ')';
  }
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return 'op:' + n.operator + '(' + signature(n.left) + ',' + signature(n.right) + ')';
  if (t.isUnaryExpression(n) || t.isUpdateExpression(n)) return 'unary:' + n.operator + '(' + signature(n.argument) + ')';
  if (t.isSequenceExpression(n)) return 'seq(' + n.expressions.map(signature).join(',') + ')';
  if (t.isArrayExpression(n)) return 'array(' + n.elements.map((x: any) => signature(x)).join(',') + ')';
  if (t.isObjectExpression(n)) return 'object(' + n.properties.map((p: any) => t.isObjectProperty(p) ? signature(p.key) + ':' + signature(p.value) : p.type).join(',') + ')';
  if (t.isAssignmentExpression(n)) return 'assign:' + n.operator + '(' + signature(n.left) + ',' + signature(n.right) + ')';
  if (t.isConditionalExpression(n)) return 'cond(' + signature(n.test) + '?' + signature(n.consequent) + ':' + signature(n.alternate) + ')';
  return n.type;
}

function topOperands(node: any): string[] {
  const n = strip(node);
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return [signature(n.left), signature(n.right)];
  if (t.isCallExpression(n) || t.isOptionalCallExpression(n)) return [signature(n.callee), ...n.arguments.map(signature)];
  if (t.isSequenceExpression(n)) return n.expressions.map(signature);
  return [signature(n)];
}

function topLevelOperator(text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") { for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === '\\') i++; continue; }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (depth === 0) {
      const op = /^(===|!==|==|!=|<=|>=|&&|\|\||<<|>>>|>>|\*\*|[-+*/%<>&|^])/.exec(text.slice(i));
      if (op && i > 0) return op[1];
    }
  }
  return null;
}

function asFile(node: any): any {
  return t.file(t.program([t.expressionStatement(node)]));
}

function freeIdentifiers(node: any): string[] {
  const out = new Set<string>();
  traverse(asFile(node), { Identifier(p: any) { if (p.isReferencedIdentifier()) out.add(p.node.name); } } as any);
  return [...out];
}

/**
 * 把 expected 里由 call-sites 记录的解码调用换成返回值。
 * 只用调用文本查表，不执行页面代码，也不依赖 OB-Recover。
 */
function canonicalCallText(text: string): string {
  try { return generate(parseExpression(text)).code; } catch { return text; }
}

function substituteDecoderCalls(expected: string, sitesByText: Map<string, any>): { text: string; replaced: number } {
  let expr: any;
  try { expr = parseExpression(expected); } catch { return { text: expected, replaced: 0 }; }
  const file = asFile(expr);
  let replaced = 0;
  traverse(file, {
    CallExpression(p: any) {
      const text = expected.slice(p.node.start, p.node.end);
      const site = sitesByText.get(canonicalCallText(text)) ?? sitesByText.get(text);
      if (site) {
        p.replaceWith(t.valueToNode(site.returnValue.value));
        replaced++;
      }
    },
  } as any);
  return { text: generate(file.program.body[0].expression).code, replaced };
}

/** 递归展开 expected 里嵌套的代理调用；映射来自独立参考的 calls。 */
function expandProxyCalls(text: string, inlineByText: Map<string, string>): string {
  let current = text;
  for (let pass = 0; pass < 12; pass++) {
    let expr: any;
    try { expr = parseExpression(current); } catch { return current; }
    const file = asFile(expr);
    let changed = 0;
    traverse(file, {
      CallExpression(p: any) {
        const original = current.slice(p.node.start, p.node.end);
        const expected = inlineByText.get(canonicalCallText(original)) ?? inlineByText.get(original);
        if (expected && expected !== original) {
          try {
            p.replaceWith(parseExpression(expected));
            changed++;
          } catch { /* 保留原调用 */ }
        }
      },
    } as any);
    if (changed === 0) return current;
    current = generate(file.program.body[0].expression).code;
  }
  return current;
}

/** 把参考里的 _0x27a7e9 非函数成员换成独立参考记录的值。 */
function substituteObjectConstants(text: string, byName: Map<string, any>, sitesByText: Map<string, any>): string {
  let expr: any;
  try { expr = parseExpression(text); } catch { return text; }
  const file = asFile(expr);
  traverse(file, {
    MemberExpression(p: any) {
      const n = p.node;
      if (!t.isIdentifier(n.object, { name: '_0x27a7e9' })) return;
      let key: string | null = null;
      if (!n.computed && t.isIdentifier(n.property)) key = n.property.name;
      else if (t.isStringLiteral(n.property)) key = n.property.value;
      else if (t.isNumericLiteral(n.property)) key = String(n.property.value);
      if (!key) return;
      const member = byName.get(key);
      if (!member) return;
      try {
        const valueText = substituteDecoderCalls(member.valueSource, sitesByText).text;
        p.replaceWith(parseExpression(valueText));
      } catch { /* 不是可独立注入的值，保留 */ }
    },
  } as any);
  return generate(file.program.body[0].expression).code;
}

/** 只折叠可确定真假的 ![] / !![] 等，和右栏的 boolean-literal 规则对齐。 */
function foldSimpleBooleans(text: string): string {
  let expr: any;
  try { expr = parseExpression(text); } catch { return text; }
  const fold = (n: any): any => {
    if (!n || typeof n !== 'object') return n;
    if (Array.isArray(n)) return n.map(fold);
    for (const key of t.VISITOR_KEYS[n.type] ?? []) {
      const v = n[key];
      if (Array.isArray(v)) v.forEach((x, i) => { if (x && typeof x.type === 'string') v[i] = fold(x); });
      else if (v && typeof v.type === 'string') n[key] = fold(v);
    }
    if (t.isUnaryExpression(n, { operator: '!' })) {
      const a = strip(n.argument);
      if (t.isArrayExpression(a) || t.isObjectExpression(a) || t.isStringLiteral(a) || t.isNumericLiteral(a) || t.isBooleanLiteral(a) || t.isNullLiteral(a)) {
        const truthy = !(t.isNullLiteral(a) || (t.isStringLiteral(a) && a.value === '') || (t.isNumericLiteral(a) && a.value === 0) || (t.isBooleanLiteral(a) && a.value === false));
        return t.booleanLiteral(!truthy);
      }
    }
    return n;
  };
  return generate(fold(expr)).code;
}

/** 一个只用于求值的上下文：真实代理成员 + 未解析的页面变量用同一个惰性值代替。 */
function makeEvalContext(members: any[]): any {
  const ctx: any = {
    Math, JSON, String, Number, Boolean, Object, Array, Date, RegExp, parseInt, parseFloat,
    encodeURIComponent, decodeURIComponent, isNaN, isFinite, undefined, NaN, Infinity,
  };
  let universal: any;
  universal = new Proxy(function () { return universal; }, {
    get(_target, property) {
      if (property === Symbol.toPrimitive) return () => 1;
      if (property === 'toString') return () => '1';
      if (property === 'valueOf') return () => 1;
      return universal;
    },
    apply() { return universal; },
    construct() { return universal; },
  });
  const proxyObject: any = {};
  ctx._0x27a7e9 = proxyObject;
  vm.createContext(ctx);
  for (const m of members) {
    try {
      const fn = vm.runInContext('(' + m.valueSource + ')', ctx);
      if (typeof fn === 'function') proxyObject[m.name] = fn;
    } catch { /* 这个成员不能独立求值；外层求值会跳过 */ }
  }
  return { ctx, universal };
}

function evalExpr(expr: string, ctx: any, universal: any): { ok: boolean; value?: any; error?: string } {
  let ast: any;
  try { ast = parseExpression(expr); } catch (e: any) { return { ok: false, error: 'parse: ' + e.message }; }
  for (const name of freeIdentifiers(ast)) {
    if (!(name in ctx)) ctx[name] = universal;
  }
  try {
    return { ok: true, value: vm.runInContext(expr, ctx) };
  } catch (e: any) {
    return { ok: false, error: 'eval: ' + e.message };
  }
}

function sameValue(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

describe('S 行：代理函数还原的参考逐处复核（加强操作数与值）', () => {
  it('148 处右栏还原：解码参考 expected，能求值的用 node:vm 比较，其余逐个比较操作数来源', async () => {
    const source = readFileSync(DIR + 'script.js', 'utf8');
    const hash = createHash('sha256').update(source).digest('hex');
    const ref = JSON.parse(readFileSync(DIR + 'reference/proxy-functions.json', 'utf8'));
    const sitesFile = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8'));
    expect(ref.source.sha256).toBe(hash);
    const sitesByText = new Map<string, any>();
    for (const s of sitesFile.sites) sitesByText.set(canonicalCallText(s.callText), s);
    const inlineByText = new Map<string, string>();
    for (const c of ref.calls) if (c.expected) inlineByText.set(canonicalCallText(c.callText), c.expected);
    const nonFunctionByName = new Map<string, any>();
    for (const m of ref.nonFunctionMembers) nonFunctionByName.set(m.name, m);

    const candidates = sitesFile.sites.map((s: any) => ({
      groupId: 'g' + s.callee, functionName: s.callee, scriptId: 's1', scriptUrl: 'u', scriptHash: hash,
      position: { lineNumber: 0, columnNumber: s.columnNumber }, start: s.columnNumber, end: s.columnNumber + s.callText.length,
      callText: s.callText, before: 'CallExpression', after: 'StringLiteral', replacement: JSON.stringify(s.returnValue.value), value: s.returnValue.value,
      parentType: 'x', observations: 1, notes: [], textKeyConflicts: [], callLocationsTruncated: false,
    }));
    const view = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, { candidates, rejections: [], summary: { candidates: candidates.length, rejections: 0, byReason: {} } } as any);
    expect(view.runtime.applied.length).toBe(822);
    expect(view.runtime.rejected.map((r: any) => r.reasons[0].code)).toEqual(['ast-position-ambiguous']);

    const proxyAt = new Map<number, any>();
    for (const c of view.changes) if (c.rule === 'object-proxy-call' && c.line === 1) proxyAt.set(c.column, c);
    const evalMembers = ref.members;
    const { ctx, universal } = makeEvalContext(evalMembers);
    const missing: string[] = [];
    const structuralMismatch: string[] = [];
    const evalMismatch: string[] = [];
    const referencePositionMismatch: string[] = [];
    let compared = 0;
    let operandCompared = 0;
    let truncated = 0;
    let evaluated = 0;
    let evalSkipped = 0;
    let decoderReplaced = 0;
    for (const call of ref.calls) {
      const c = proxyAt.get(call.columnNumber);
      if (!c) { missing.push(call.member + '@' + call.columnNumber); continue; }
      expect(c.exact).toBe(true);
      compared++;
      // 参考 expected 里的嵌套代理调用先展开，再替换解码调用和对象常量。
      const expanded = expandProxyCalls(call.expected, inlineByText);
      const decoded = substituteDecoderCalls(expanded, sitesByText);
      decoderReplaced += decoded.replaced;
      const normalized = foldSimpleBooleans(substituteObjectConstants(decoded.text, nonFunctionByName, sitesByText));
      // 参考调用文本的实参位置必须和 ref.calls 的 args 顺序、内容一致。
      try {
        const parsed = parseExpression(call.callText);
        if (!t.isCallExpression(parsed)) throw new Error('not call');
        for (let i = 0; i < parsed.arguments.length; i++) {
          const a = parsed.arguments[i] as any;
          const text = call.callText.slice(a.start, a.end);
          if (text !== call.args[i]) referencePositionMismatch.push(call.member + '@' + call.columnNumber + ' arg' + i);
        }
      } catch {
        referencePositionMismatch.push(call.member + '@' + call.columnNumber + ' unparsable reference call');
      }

      let wantNode: any;
      let gotNode: any;
      try { wantNode = parseExpression(normalized); } catch { structuralMismatch.push(call.member + '@' + call.columnNumber + ' expected unparsable'); continue; }
      try { gotNode = parseExpression(c.replaced); } catch {
        if (c.replaced.length === 200) {
          truncated++;
          const op = topLevelOperator(c.replaced);
          const wantTop = topLevelOperator(normalized);
          if (!op || op !== wantTop) structuralMismatch.push(call.member + '@' + call.columnNumber + ' truncated operator');
        } else {
          structuralMismatch.push(call.member + '@' + call.columnNumber + ' right unparsable');
        }
        continue;
      }

      // 逐个操作数（含顺序）比较；这正是旧测试缺少的部分。
      const wantOperands = topOperands(wantNode);
      const gotOperands = topOperands(gotNode);
      operandCompared += Math.max(wantOperands.length, gotOperands.length);
      if (wantOperands.length !== gotOperands.length || wantOperands.some((x, i) => x !== gotOperands[i])) {
        structuralMismatch.push(call.member + '@' + call.columnNumber + ' operands ' + wantOperands.join(' / ') + ' != ' + gotOperands.join(' / '));
        continue;
      }

      // 能求值的调用：同一个上下文、同一组惰性自由变量，比较结果。
      const a = evalExpr(normalized, ctx, universal);
      const b = evalExpr(c.replaced, ctx, universal);
      if (a.ok && b.ok) {
        evaluated++;
        if (!sameValue(a.value, b.value)) evalMismatch.push(call.member + '@' + call.columnNumber + ' value');
      } else {
        evalSkipped++;
      }
    }
    expect(ref.calls.filter((c: any) => c.expected === null)).toEqual([]);
    expect(missing).toEqual([]);
    expect(referencePositionMismatch).toEqual([]);
    expect(structuralMismatch).toEqual([]);
    expect(evalMismatch).toEqual([]);
    expect(compared).toBe(148);
    expect(operandCompared).toBeGreaterThan(0);
    expect(decoderReplaced).toBeGreaterThan(0);
    expect(truncated).toBe(3);
    // 至少应有相当一部分调用能在自洽的 VM 上下文里求值；不能求值的已逐个比较操作数。
    expect(evaluated).toBeGreaterThan(100);
    expect(evalSkipped).toBe(148 - evaluated - truncated);
  }, 90000);
});
