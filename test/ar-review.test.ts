// AR 行独立复核：同起点嵌套调用定位 + 包装函数 return 前别名声明。
// 不改 src/；每个可执行用例都在 node:vm 里比较原文和替换后的结果。
//
// Run: npx vitest run test/ar-review.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { findCallPathsAt } from '../src/core/ast-locate.js';
import { inlineReadOnlyObjects } from '../src/core/transforms/read-only-objects.js';
import { applyVerifiedReplacements } from '../src/core/verified-replacer.js';
import { buildRestoredView } from '../src/core/restored-view.js';
import { computeScriptHash } from '../src/core/hash-utils.js';
import { DecoderAnalysisClient } from '../src/extension/devtools/decoder-analysis-client.js';
import { discoverDecoders } from '../src/core/decoder-discovery.js';
import type { ReplacementCandidate } from '../src/core/replacement-dryrun.js';

const NL = String.fromCharCode(10);
const posAt = (source: string, needle: string, nth = 0) => {
  let index = -1;
  for (let i = 0; i <= nth; i++) index = source.indexOf(needle, index + 1);
  if (index < 0) throw new Error('needle not found: ' + needle);
  const before = source.slice(0, index).split(NL);
  return { index, pos: { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length } };
};

const inline = (source: string) => {
  const ast = parseCode(source);
  const r = inlineReadOnlyObjects(ast);
  return { code: generateCode(ast), ...r };
};
const run = (code: string): string => {
  try { return 'ok:' + String(vm.runInNewContext(code, {}, { timeout: 500 })); }
  catch (e: any) { return 'throw:' + String(e && e.message ? e.message : e).replace(/\S+ is not a function/, 'X is not a function'); }
};
const wrap = (props: string, body: string) => [
  '(function (arg) {',
  '  var dec = function (n) { return "s" + n; }, O = { ' + props + ' };',
  '  var trace = [];',
  body,
  '  return trace.join(",");',
  '})("A")',
].join(NL);

async function candidate(source: string, start: number, end: number, callText: string, value: string, functionName = 'dec'): Promise<ReplacementCandidate> {
  return {
    groupId: 'g', functionName, scriptId: 's1', scriptUrl: 'http://test/s1.js', scriptHash: await computeScriptHash(source),
    position: posAt(source, callText).pos, start, end, callText, before: 'CallExpression', after: 'StringLiteral',
    replacement: JSON.stringify(value), value, parentType: 'VariableDeclarator', observations: 2, notes: [],
    textKeyConflicts: [], callLocationsTruncated: false,
  };
}
const dry = (c: ReplacementCandidate) => ({ candidates: [c], rejections: [], summary: { candidates: 1, rejections: 0, byReason: {} } });
const script = (source: string) => ({ scriptId: 's1', url: 'http://test/s1.js', source, startLine: 0, startColumn: 0 });

describe('AR 行：同一起点多层调用', () => {
  it('dec(0).toString()：只留被调用者是标识符的里层；外层候选按范围拒绝', async () => {
    const source = 'var s = dec(0).toString();';
    const ast = parseCode(source);
    const inner = posAt(source, 'dec(0)');
    const outer = posAt(source, 'dec(0).toString()');
    const hits = findCallPathsAt(ast, inner.pos);
    expect(hits).toHaveLength(1);
    expect(hits[0].path.node.callee).toMatchObject({ type: 'Identifier', name: 'dec' });
    expect(hits[0].path.node.start).toBe(inner.index);
    const c = await candidate(source, outer.index, outer.index + 'dec(0).toString()'.length, 'dec(0).toString()', 'A');
    // position 指向外层起点，但 start/end 也是外层；收窄后对应里层，范围不一致必须拒绝。
    const r = await applyVerifiedReplacements(dry({ ...c, position: inner.pos }), script(source));
    expect(r.code).toBe(source);
    expect(r.rejected.map((x) => x.reasons[0].code)).toEqual(['ast-range-mismatch']);
  });

  it('dec(0)[dec(1)]("|")：计算成员外层不抢先，内层两个解码调用各自可定位', () => {
    const source = 'var o = dec(0)[dec(1)]("|");';
    const ast = parseCode(source);
    const zero = posAt(source, 'dec(0)');
    const one = posAt(source, 'dec(1)');
    const h0 = findCallPathsAt(ast, zero.pos);
    const h1 = findCallPathsAt(ast, one.pos);
    expect(h0).toHaveLength(1);
    expect(h0[0].path.node.callee).toMatchObject({ type: 'Identifier', name: 'dec' });
    expect(h1).toHaveLength(1);
    expect(h1[0].path.node.arguments[0]).toMatchObject({ type: 'NumericLiteral', value: 1 });
  });

  it('(0, dec)(0)(1)：两层被调用者都不是标识符时仍保守返回全部，不挑一层', () => {
    const source = 'var s = (0, dec)(0)(1);';
    const ast = parseCode(source);
    const at = posAt(source, '(0, dec)(0)');
    const hits = findCallPathsAt(ast, at.pos);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.some((h) => h.path.node.callee.type === 'Identifier')).toBe(false);
  });
});

describe('AR 行：包装函数 return 前的别名声明', () => {
  it('正例：外层 var、函数声明、参数和局部 var 别名可去掉，内联后执行一致', () => {
    const source = [
      'function gdec(n) { return "g" + n; }',
      '(function (arg) {',
      '  var dec = gdec, O = {',
      '    compare: function (a, b) { var t = dec; return a !== b; },',
      '    add: function (a, b) { var t = gdec, u; return a + b; },',
      '    call: function (f, x) { var t = f, u = t; return f(x); },',
      '  };',
      '  return [O.compare("x", "y"), O.add(arg, 1), O.call(String, 2)].join(",");',
      '})("A")',
    ].join(NL);
    const r = inline(source);
    expect(r.applied.filter((a: any) => a.kind === 'object-proxy-call')).toHaveLength(3);
    expect(run(r.code)).toBe(run(source));
  });

  it('反例：别名读到未声明的全局名、let 暂时性死区或全局 getter 时不内联', () => {
    const cases = [
      ['f: function (a, b) { var t = notDeclared; return a + b; }', 'O.f(1, 2)', ''],
      ['f: function (a, b) { var t = late; return a + b; }', '(function () { try { return O.f(1, 2); } catch (e) { return e.name; } })()', 'let late = 1;'],
      ['f: function (a, b) { var t = sideEffect; return a + b; }', 'O.f(1, 2)', 'var hits = 0; Object.defineProperty(globalThis, "sideEffect", { get: function () { hits++; return 1; } });'],
    ];
    for (const [props, call, pre] of cases) {
      const source = [pre, '(function (arg) {', '  var dec = function (n) { return n; }, O = { ' + props + ' };', '  return String(' + call + ');', '})("A")'].join(NL);
      const r = inline(source);
      expect(r.applied.filter((a: any) => a.kind === 'object-proxy-call')).toHaveLength(0);
      expect(run(r.code)).toBe(run(source));
    }
  });

  it('反例：别名被 return 使用、别名与参数同名、初值是成员读取时不内联', () => {
    const cases = [
      'f: function (a, b) { var t = dec; return t(a) + b; }',
      'f: function (a, b) { var a = arg; return a + b; }',
      'f: function (a, b) { var t = dec.x; return a + b; }',
    ];
    for (const props of cases) {
      const source = ['(function (arg) {', '  var dec = function (n) { return n; }, O = { ' + props + ' };', '  return String(O.f(1, 2));', '})("A")'].join(NL);
      const r = inline(source);
      expect(r.applied.filter((a: any) => a.kind === 'object-proxy-call')).toHaveLength(0);
      expect(run(r.code)).toBe(run(source));
    }
  });
});


describe('AR ????????????', () => {
  const view = (source: string) => buildRestoredView({ scriptId: 's', url: '', source } as any, null);

  it('??????????????????????????', async () => {
    const source = [
      'function dec(n) { return "v" + n; }',
      'var f = function (p) {',
      '  var a = dec, b = a, keep = 2;',
      '  return keep + p;',
      '};',
      'out = f(3);',
    ].join(NL);
    const v = await view(source);
    expect(v.code).not.toMatch(/var a = dec|var b = a/);
    expect(v.code).toContain('var keep = 2');
    expect(run(v.code)).toBe(run(source));
  });

  it('????? var?eval ??????????????????', async () => {
    const cases = [
      ['function dec() {}', 'var alias = dec;', 'out = typeof globalThis.alias;'],
      ['function dec() { return 7; }', 'out = (function () { var x = dec; return eval("x()"); })();'],
      ['function dec() { return 7; }', 'out = (function () { var x = dec; return x(); })();'],
      ['out = (function () { try { (function () { var x = notDeclared; })(); return "no"; } catch (e) { return e.name; } })();'],
    ];
    for (const lines of cases) {
      const source = lines.join(NL);
      const v = await view(source);
      expect(v.changes.some((c: any) => c.rule === 'unused-alias')).toBe(false);
      expect(run(v.code)).toBe(run(source));
    }
  });
});

class FakeAnalysisWorker {
  static instances: FakeAnalysisWorker[] = [];
  onmessage: ((ev: { data: any }) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  onmessageerror: ((ev: any) => void) | null = null;
  received: string[] = [];
  terminated = false;
  constructor() { FakeAnalysisWorker.instances.push(this); }
  postMessage(msg: any): void {
    this.received.push(msg.scriptId);
    setTimeout(() => {
      if (!this.terminated) {
        this.onmessage?.({ data: { id: msg.id, ok: true, result: discoverDecoders(msg.source, msg.scriptId, msg.scriptUrl) } });
      }
    }, 0);
  }
  terminate(): void { this.terminated = true; }
}

describe('AR priority and fixed declarators', () => {
  it('prioritize moves only queued scripts, keeps the running one and reports completed/unknown as false', async () => {
    FakeAnalysisWorker.instances = [];
    const client = new DecoderAnalysisClient({ createWorker: () => new FakeAnalysisWorker() as any });
    const ps = ['a', 'b', 'c', 'd'].map((id) => client.analyze({ scriptId: id, source: 'var x = 1;' }));
    expect(client.prioritize('d')).toBe(true);
    expect(client.prioritize('a')).toBe(false);
    expect(client.prioritize('missing')).toBe(false);
    await Promise.all(ps);
    expect(FakeAnalysisWorker.instances[0].received).toEqual(['a', 'd', 'b', 'c']);
    expect(client.prioritize('a')).toBe(false);
    client.dispose();
  });

  it('fixed value in a later declarator can be replaced, but an earlier function is not', async () => {
    const src = [
      '(function () {',
      '  var key = "K", later = function () { return CryptoJS.enc.Utf8.parse(key); };',
      '  globalThis.out = later();',
      '})();',
    ].join(NL);
    const declStart = src.indexOf('key = "');
    const stub = 'var CryptoJS = { enc: { Utf8: { parse: function (s) { return "U<" + s + ">"; } } } };';
    const runner = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(stub + NL + code, c); return c.out; };
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { fixedValues: [{ declStart, value: 'K', kind: 'string' }] });
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("K")');
    expect(runner(v.code)).toBe(runner(src));

    const early = [
      '(function () {',
      '  var early = function () { return CryptoJS.enc.Utf8.parse(key); }, snap = early(), key = "K";',
      '  globalThis.out = snap + "|" + early();',
      '})();',
    ].join(NL);
    const ev = await buildRestoredView({ scriptId: 's', url: '', source: early } as any, null, { fixedValues: [{ declStart: early.indexOf('key = "'), value: 'K', kind: 'string' }] });
    expect(ev.code).not.toContain('parse("K")');
    expect(runner(ev.code)).toBe(runner(early));
  });
});
