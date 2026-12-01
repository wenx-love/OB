import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { applyVerifiedReplacements } from '../src/core/verified-replacer.js';
import { planManualCapture, buildManualCapture, fingerprintOf, collectDecoderCallSites, rankCallSitesForPause, type ManualPlan, type ManualEvalOutcome } from '../src/core/manual-capture-convert.js';

const NL = String.fromCharCode(10);

const DECODER = [
  `function _0xdec(i) {`,
  `  var a = ['x', 'y', 'z'];`,
  `  return a[i];`,
  `}`,
].join(NL);

const SRC = [DECODER, `var p = _0xdec(1);`, `var q = _0xdec(1);`, `console.log(p, q);`].join(NL);

function mk(source: string): ValidationScript {
  return { scriptId: '7', source, url: 'http://test/manual.js' };
}

function posOf(src: string, needle: string, nth = 0): CdpPosition {
  let idx = -1;
  for (let i = 0; i <= nth; i++) {
    idx = src.indexOf(needle, idx + 1);
    if (idx < 0) throw new Error('needle not found: ' + needle);
  }
  const lines = src.slice(0, idx).split(NL);
  return { lineNumber: lines.length - 1, columnNumber: lines[lines.length - 1].length };
}

function entryOf(src: string): CdpPosition {
  const plan = computeCapturePlan(src, src.indexOf('function _0xdec'));
  if (!plan.entry) throw new Error('no entry: ' + plan.reason);
  return plan.entry;
}

/** 在真实 V8 里对源码求值（node:vm），用来检查探针表达式与 Node 侧指纹是否一致 */
function evalIn(src: string, expr: string): string {
  return vm.runInNewContext(src + NL + ';' + expr, { console: { log() {} } }) as string;
}

function okPlan(src: string, call: CdpPosition): ManualPlan {
  const r = planManualCapture(mk(src), entryOf(src), '_0xdec', call);
  if (!r.ok) throw new Error(r.code + ': ' + r.message);
  return r;
}

function codeOf(src: string, call: CdpPosition, name = '_0xdec'): string {
  const r = planManualCapture(mk(src), entryOf(src), name, call);
  return r.ok ? 'ok' : r.code;
}

const probeOk = (p: ManualPlan): ManualEvalOutcome => ({ success: true, result: { type: 'string', value: p.bindingFingerprint } });
const META = { scriptUrl: 'http://test/manual.js', seq: 1000000001, timestamp: 1 };

describe('manual-capture-convert：手动求值转验证流程', () => {
  it('直接字面量调用得到计划：表达式取自源码原文，位置与参数正确', () => {
    const call = posOf(SRC, '_0xdec(1)', 0);
    const plan = okPlan(SRC, call);
    expect(plan.expression).toBe('_0xdec(1)');
    expect(plan.args).toEqual([{ type: 'number', value: 1 }]);
    expect(plan.callLocation).toEqual(call);
    expect(plan.functionLocation).toEqual(entryOf(SRC));
    expect(plan.bindingFingerprint).toBe(fingerprintOf(DECODER));
  });

  it('位置不是调用起点时拒绝', () => {
    expect(codeOf(SRC, posOf(SRC, 'var p'))).toBe('call-not-found');
  });

  it('参数不是字面量时拒绝', () => {
    const src = [DECODER, `var n = 1;`, `var r = _0xdec(n);`].join(NL);
    expect(codeOf(src, posOf(src, '_0xdec(n)'))).toBe('non-literal-argument');
  });

  it('成员调用不是对解码函数的直接调用，拒绝', () => {
    const src = [DECODER, `var o = {};`, `var r = o._0xdec(1);`].join(NL);
    expect(codeOf(src, posOf(src, '_0xdec(1)'))).toBe('not-direct-call');
  });

  it('同名局部函数遮蔽了解码函数时拒绝', () => {
    const src = [DECODER, `function outer() {`, `  function _0xdec(i) { return 'evil'; }`, `  return _0xdec(1);`, `}`].join(NL);
    expect(codeOf(src, posOf(src, '_0xdec(1)'))).toBe('binding-mismatch');
  });

  it('函数名与入口位置的函数对不上时拒绝', () => {
    expect(codeOf(SRC, posOf(SRC, '_0xdec(1)', 0), '_0xother')).toBe('function-name-mismatch');
  });

  it('内联脚本（有起始偏移）一律拒绝', () => {
    const r = planManualCapture({ ...mk(SRC), startLine: 3 }, entryOf(SRC), '_0xdec', posOf(SRC, '_0xdec(1)', 0));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('script-offset');
  });

  it('组装记录：字段齐全，key 带 manual 前缀，调用位置只有一个', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    const built = buildManualCapture(plan, probeOk(plan), { success: true, result: { type: 'string', value: 'y' } }, META);
    if (!built.ok) throw new Error(built.message);
    const c = built.capture;
    expect(c.key.startsWith('manual|7|')).toBe(true);
    expect(c.captureStatus).toBe('success');
    expect(c.count).toBe(1);
    expect(c.callLocations).toEqual([plan.callLocation]);
    expect(c.returnValue).toEqual({ type: 'string', value: 'y' });
    expect(c.arguments).toEqual(plan.args);
  });

  it('同一调用点同一结果重复求值得到同一个 key，不累加观测', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    const ev: ManualEvalOutcome = { success: true, result: { type: 'string', value: 'y' } };
    const a = buildManualCapture(plan, probeOk(plan), ev, META);
    const b = buildManualCapture(plan, probeOk(plan), ev, { ...META, seq: META.seq + 5 });
    if (!a.ok || !b.ok) throw new Error('build failed');
    expect(a.capture.key).toBe(b.capture.key);
  });

  it('探针指纹对不上时拒绝（运行时函数被重新赋值）', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    const probe = evalIn(SRC + NL + '_0xdec = function () { return 1; };', plan.bindingProbe);
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: probe } }, { success: true, result: { type: 'string', value: 'y' } }, META);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.code).toBe('probe-mismatch');
  });

  it('探针求值失败时拒绝', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    const built = buildManualCapture(plan, { success: false, error: 'ReferenceError' }, { success: true, result: { type: 'string', value: 'y' } }, META);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.code).toBe('probe-failed');
  });

  it('返回值缺失、截断、对象、NaN 一律拒绝', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    const run = (ev: ManualEvalOutcome) => {
      const r = buildManualCapture(plan, probeOk(plan), ev, META);
      return r.ok ? 'ok' : r.code;
    };
    expect(run({ success: false, error: 'boom' })).toBe('return-missing');
    expect(run({ success: true, result: { type: 'string', value: 'y', truncated: true } })).toBe('return-truncated');
    expect(run({ success: true, result: { type: 'object', subtype: 'array', description: 'Array(2)' } })).toBe('return-not-literal');
    expect(run({ success: true, result: { type: 'number', unserializable: 'NaN' } })).toBe('return-not-literal');
  });

  it('Node 侧指纹与页面侧探针表达式在真实 V8 里结果一致', () => {
    const plan = okPlan(SRC, posOf(SRC, '_0xdec(1)', 0));
    expect(evalIn(SRC, plan.bindingProbe)).toBe(plan.bindingFingerprint);
    expect(evalIn(SRC, plan.expression)).toBe('y');
  });

  // 2026-11-28：别名调用（jsjiami 的业务调用全经别名）。静态身份证明同 dry-run；求值改用全局根名字
  describe('别名调用', () => {
    const ALIAS_SRC = [DECODER, 'function biz() {', '  var al = _0xdec;', '  var al2 = al;', '  return al2(2) + al(1);', '}', 'function other() { return _0xdec(0); }'].join(NL);
    it('局部别名链：计划成立，按根名字求值，记录的调用点仍是别名调用的位置', () => {
      const plan = planManualCapture(mk(ALIAS_SRC), entryOf(ALIAS_SRC), '_0xdec', posOf(ALIAS_SRC, 'al2(2)')) as ManualPlan;
      expect(plan.ok).toBe(true);
      expect(plan.via).toBe('alias');
      expect(plan.callText).toBe('al2(2)');
      expect(plan.expression).toBe('_0xdec(2)');
      expect(plan.callLocation).toEqual(posOf(ALIAS_SRC, 'al2(2)'));
      expect(plan.bindingProbe).toContain('(_0xdec)');
    });

    it('反例：全局别名（其他脚本可改写）不能证明 → 拒绝', () => {
      const src = [DECODER, 'var g = _0xdec;', 'function biz() { return g(1); }'].join(NL);
      const r = planManualCapture(mk(src), entryOf(src), '_0xdec', posOf(src, 'g(1)'));
      expect(r).toMatchObject({ ok: false, code: 'callee-identity' });
    });

    it('反例：别名在别处被改写 → 拒绝', () => {
      const src = [DECODER, 'function biz(f) { var a = _0xdec; if (f) a = function () { return "x"; }; return a(1); }'].join(NL);
      const r = planManualCapture(mk(src), entryOf(src), '_0xdec', posOf(src, 'a(1)'));
      expect(r).toMatchObject({ ok: false, code: 'callee-identity' });
    });

    it('jsjiami 形状：经别名调用自替换包装的内层函数，按根名字求值，探针指纹取内层函数', () => {
      const src = [
        'function getArr() { return ["x", "y", "z"]; }',
        'function R(a, b) {',
        '  var arr = getArr();',
        '  return R = function (i, k) { return arr[i] + k; }, R(a, b);',
        '}',
        'function biz() { var al = R; return al(1, "!"); }',
      ].join(NL);
      const innerStart = src.indexOf('function (i, k)');
      const entryPlan = computeCapturePlan(src, innerStart);
      const plan = planManualCapture(mk(src), entryPlan.entry!, 'R', posOf(src, 'al(1, "!")')) as ManualPlan;
      expect(plan.ok).toBe(true);
      expect(plan.via).toBe('alias+self-replacing');
      expect(plan.expression).toBe('R(1, "!")');
      expect(plan.bindingFingerprint).toBe(fingerprintOf(src.slice(innerStart, src.indexOf(', R(a, b)'))));
      // 在真实 V8 里：第一次调用之后 R 就是内层函数，探针返回的指纹与静态指纹一致，求值结果正确
      const ctx = vm.createContext({});
      vm.runInContext(src + NL + 'biz();', ctx);
      expect(vm.runInContext(plan.bindingProbe, ctx)).toBe(plan.bindingFingerprint);
      expect(vm.runInContext(plan.expression, ctx)).toBe('y!');
    });
  });

  describe('列出调用点并按暂停位置排序', () => {
    const SRC2 = [DECODER, 'function biz() {', '  var al = _0xdec;', '  var x = al(2);', '  function nested() { return al(0); }', '  return x + _0xdec(1) + nested();', '}', 'function other() { return _0xdec(0); }', 'var g = _0xdec;', 'function viaGlobal() { return g(1); }'].join(NL);
    it('收集直接调用和局部别名调用；全局别名调用证明不了，不列出', () => {
      const sites = collectDecoderCallSites(mk(SRC2), entryOf(SRC2));
      expect(sites.map((s) => s.callText)).toEqual(['al(2)', 'al(0)', '_0xdec(1)', '_0xdec(0)']);
      expect(sites.map((s) => s.via)).toEqual(['alias', 'alias', 'direct', 'direct']);
    });
    it('暂停在 biz 里：biz 本身的调用点在前（按距离），嵌套函数里的其次，其他函数最后', () => {
      const sites = collectDecoderCallSites(mk(SRC2), entryOf(SRC2));
      const pause = posOf(SRC2, 'return x +');
      const ranked = rankCallSitesForPause(mk(SRC2), sites, pause);
      expect(ranked.map((s) => [s.callText, s.rank])).toEqual([['_0xdec(1)', 0], ['al(2)', 0], ['al(0)', 1], ['_0xdec(0)', 2]]);
    });
    it('单行脚本（jsjiami 常见）也按字符距离排序，不会因为都在第 1 行而失效', () => {
      const one = [DECODER.split(NL).join(' '), 'function a() { var al = _0xdec; return al(0) + al(1) + al(2); }'].join(' ');
      const sites = collectDecoderCallSites(mk(one), entryOf(one));
      const ranked = rankCallSitesForPause(mk(one), sites, posOf(one, 'al(2)'));
      expect(ranked.map((s) => s.callText)).toEqual(['al(2)', 'al(1)', 'al(0)']);
    });
  });

  it('端到端：只替换被手动求值的那个调用点，同文本的另一个调用保持不变', async () => {
    const script = mk(SRC);
    const callA = posOf(SRC, '_0xdec(1)', 0);
    const plan = okPlan(SRC, callA);
    const probeValue = evalIn(SRC, plan.bindingProbe);
    const value = evalIn(SRC, plan.expression);
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: probeValue } }, { success: true, result: { type: 'string', value } }, META);
    if (!built.ok) throw new Error(built.message);

    const report = validateCaptures([built.capture], [script]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).toBe('verified');

    const dry = await dryRunReplacements(report, [script]);
    expect(dry.candidates).toHaveLength(1);
    expect(dry.candidates[0].position).toEqual(callA);

    const applied = await applyVerifiedReplacements(dry, script);
    expect(applied.applied).toHaveLength(1);
    const lines = applied.code.split(NL);
    expect(lines[4]).toMatch(/^var p = .y.;$/);
    expect(lines[5]).toBe('var q = _0xdec(1);');
  });
});

// 2026-12-01 jianyu360：自替换包装的解码函数（function l(n,x){…return l=function(e,o){…},l(n,x)}）。第一次调用之后 l 指向内层函数，
// 断点时绑定探针读到的是内层函数的文本；原来只认外层声明的指纹，47 个调用全部 probe-mismatch，沙箱补出的 545 个值也全被拒
describe('自替换包装：探针读到内层或外层函数都算同一个解码函数', () => {
  // 与 obfuscator.io / jianyu360 同形：委托之前只调用自替换的字符串数组函数 C
  const WRAP = [
    'function C() { const n = ["a", "b", "c"]; return C = function () { return n; }, C(); }',
    'function l(n, x) {',
    '  const W = C();',
    '  return l = function (e, o) { e = e - 1; return W[e] + o; }, l(n, x);',
    '}',
    'const _ = l;',
    'function run() { const x = _; return x(2, "k"); }',
    'run();',
  ].join(NL);
  const wrapEntry = (): CdpPosition => { const p = computeCapturePlan(WRAP, WRAP.indexOf('function l')); if (!p.entry) throw new Error(String(p.reason)); return p.entry; };

  it('外层声明的计划带上内层函数的指纹；两种探针结果都通过，别的函数文本不通过', () => {
    const plan = planManualCapture(mk(WRAP), wrapEntry(), 'l', posOf(WRAP, 'x(2, "k")'));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.expression).toBe('l(2, "k")');
    // 页面里真实的探针结果：调用之前是外层，调用之后是内层
    const before = vm.runInNewContext(WRAP.replace('run();', '') + NL + ';' + plan.bindingProbe) as string;
    const after = evalIn(WRAP, plan.bindingProbe);
    expect(before).toBe(plan.bindingFingerprint);
    expect(after).not.toBe(plan.bindingFingerprint);
    expect(plan.altFingerprints).toEqual([after]);
    const val: ManualEvalOutcome = { success: true, result: { type: 'string', value: 'bk' } };
    for (const v of [before, after]) expect(buildManualCapture(plan, { success: true, result: { type: 'string', value: v } }, val, META).ok).toBe(true);
    const other = buildManualCapture(plan, { success: true, result: { type: 'string', value: fingerprintOf('function (e, o) { return "x"; }') } }, val, META);
    expect(other).toMatchObject({ ok: false, code: 'probe-mismatch' });
  });

  it('不是可证明的自替换包装（l 在别处也被改写）：不加另一层的指纹', () => {
    const src = WRAP + NL + 'l = function (e, o) { return "z"; };';
    const plan = planManualCapture(mk(src), (() => { const p = computeCapturePlan(src, src.indexOf('function l')); return p.entry!; })(), 'l', posOf(src, 'x(2, "k")'));
    if (plan.ok) expect(plan.altFingerprints ?? []).toEqual([]);
    else expect(plan.code).toBe('callee-identity');
  });
});
