// S 行（2026-11-29）：右栏的代理函数还原与 DeepSeek 独立参考逐处核对。
// 参考：run-20261128T0454Z/reference/proxy-functions.json（148 处 _0x27a7e9 成员调用，独立 node:vm 核对，不经 OB-Recover）
// 证据：同一归档的 reference/call-sites.json（823 个解码调用点的页面值），作为「全部调用都有运行时证据」时的候选交给还原视图。
// 核对口径：同一原文位置上，右栏的还原结果与参考的预期在结构上相同——同一种表达式（二元 / 比较 / 逻辑 / 调用）、同一个运算符、同样多的操作数或实参。
// 参考的预期文本保留了原始实参（里面还有解码调用），右栏的实参已经被解码与化简，所以只比结构，不比实参文本。
// Run: npx vitest run test/proxy-functions-restored-view.test.ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as t from '@babel/types';
import { parseExpression } from '@babel/parser';
import { buildRestoredView } from '../src/core/restored-view.js';

const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/';

function shape(text: string): string {
  let n: t.Node;
  try { n = parseExpression(text); } catch { return 'UNPARSABLE'; }
  while (t.isParenthesizedExpression(n)) n = n.expression;
  if (t.isBinaryExpression(n) || t.isLogicalExpression(n)) return n.type + ' ' + n.operator;
  if (t.isCallExpression(n)) return 'CallExpression/' + n.arguments.length;
  return n.type;
}

/**
 * 变更记录里的文本最多 200 字符（报告显示用）。被截断的（这里是 3 处很长的字符串拼接）不能整体解析：
 * 跳过字符串与括号，看顶层出现的第一个二元运算符是不是参考的运算符
 */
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

describe('S 行：代理函数还原与独立参考逐处核对（hpailist-2 归档）', () => {
  it('148 处 _0x27a7e9 成员调用：全部在原位置还原，结构与参考一致', async () => {
    const source = readFileSync(DIR + 'script.js', 'utf8');
    const hash = createHash('sha256').update(source).digest('hex');
    const ref = JSON.parse(readFileSync(DIR + 'reference/proxy-functions.json', 'utf8'));
    expect(ref.source.sha256).toBe(hash);
    const sites = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8')).sites;
    const candidates = sites.map((s: any) => ({
      groupId: 'g' + s.callee, functionName: s.callee, scriptId: 's1', scriptUrl: 'u', scriptHash: hash,
      position: { lineNumber: 0, columnNumber: s.columnNumber }, start: s.columnNumber, end: s.columnNumber + s.callText.length,
      callText: s.callText, before: 'CallExpression', after: 'StringLiteral', replacement: JSON.stringify(s.returnValue.value), value: s.returnValue.value,
      parentType: 'x', observations: 1, notes: [], textKeyConflicts: [], callLocationsTruncated: false,
    }));
    const view = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, { candidates, rejections: [], summary: { candidates: candidates.length, rejections: 0, byReason: {} } } as any);
    // 823 个中 1 个因同一位置有两个调用（AST 定位不唯一）被安全拒绝，其余都应用
    expect(view.runtime.applied.length).toBe(822);
    expect(view.runtime.rejected.map((r: any) => r.reasons[0].code)).toEqual(['ast-position-ambiguous']);

    const proxyAt = new Map<number, any>();
    for (const c of view.changes) if (c.rule === 'object-proxy-call' && c.line === 1) proxyAt.set(c.column, c);
    const missing: string[] = [];
    const mismatch: string[] = [];
    let compared = 0;
    let truncated = 0;
    for (const call of ref.calls) {
      if (call.expected === null) continue;
      const c = proxyAt.get(call.columnNumber);
      if (!c) { missing.push(call.member + '@' + call.columnNumber); continue; }
      compared++;
      const want = shape(call.expected);
      let got = shape(c.replaced);
      if (got === 'UNPARSABLE' && c.replaced.length === 200) { truncated++; const op = topLevelOperator(c.replaced); got = op && want.endsWith(' ' + op) ? want : 'truncated ' + op; }
      // 只报结构，不打印还原后的文本（这 3 处是页面里的密钥字符串）
      if (want !== got) mismatch.push(call.member + '@' + call.columnNumber + ' 参考 ' + want + ' / 右栏 ' + got);
      // 原文位置上的文本就是参考记录的调用
      expect(c.exact).toBe(true);
    }
    expect(ref.calls.filter((c: any) => c.expected === null)).toEqual([]);
    expect(missing).toEqual([]);
    expect(mismatch).toEqual([]);
    expect(compared).toBe(148);
    expect(truncated).toBe(3);
  }, 60000);
});
