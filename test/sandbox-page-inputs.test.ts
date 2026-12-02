// 2026-12-02 用户：政采云湖南站（o.alicdn.com …/common-lib/jquery.min.js）断点处「没有能证明指向候选解码函数、且实参全是字面量的调用点」。
// ① 自替换解码函数 function d(){…return d=function(){…},d(…)} 的调用全经局部别名，外层评不上候选：内层是候选时把外层也列为候选。
// ② 字符串数组里夹着完整性校验（依赖 window），解码函数又读外层变量 zu：整套切出被拒；改为只切解码函数，数组与变量用页面此刻的值。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { discoverDecoders } from '../src/core/decoder-discovery.js';
import { computeCapturePlan } from '../src/core/capture-plan.js';
import { collectDecoderCallSites } from '../src/core/manual-capture-convert.js';
import { planSandboxProgram, planSandboxFromPage, bindPageInputs, buildSandboxEval, buildSandboxCheck } from '../src/core/sandbox-decode.js';

const STRS = Array.from({ length: 30 }, (_, i) => 's' + i);
const SRC = [
  '(function Z(){',
  "function E(){var a=" + JSON.stringify(STRS).slice(0, -1) + ",typeof Q==='undefined'?'q':Q()];E=function(){return a;};return E();}",
  'var k;',
  'function Q(){k=window.flag?0:3;return "q";}',
  'function d(i){var B=E();return d=function(x){x=x-0x10;var v=B[x];return v+":"+(1+k);},d(i);}',
  '(function(arr,n){var A=arr();while(--n){A.push(A.shift());}})(E,5),',
  '(function(){var w=d;globalThis.r=[w(0x11),w(0x12),w(0x2d)];})();',
  'globalThis.st={arr:E(),k:k};',
  '})();',
].join('\n');
const vs = { scriptId: '9', source: SRC, url: '' };
const run = (code: string): unknown[] => JSON.parse(vm.runInContext(code, vm.createContext({}), { timeout: 5000 }) as string);

describe('自替换解码函数的外层成为候选；页面输入沙箱', () => {
  it('discovery：调用全经局部别名时，外层声明也是候选，从它能收集到别名调用', () => {
    const res = discoverDecoders(SRC, '9', '');
    const outer = res.candidates.find((c) => c.name === 'd' && c.kind === 'FunctionDeclaration');
    expect(outer).toBeTruthy();
    expect(outer!.evidence.join('')).toContain('自替换解码函数');
    const entry = computeCapturePlan(SRC, outer!.location.start).entry!;
    expect(collectDecoderCallSites(vs, entry).map((s) => s.callText)).toEqual(['w(0x11)', 'w(0x12)', 'w(0x2d)']);
  });

  it('整套切出因为完整性校验引用 window 被拒；只切解码函数、数组与变量用页面此刻的值，算出的值与页面一致', () => {
    const at = SRC.indexOf('function d(');
    expect(planSandboxProgram(SRC, 'd', at)).toMatchObject({ ok: false, code: 'unsafe-global' });
    const pp = planSandboxFromPage(SRC, 'd', at);
    if (!pp.ok) throw new Error(pp.message);
    expect(pp.arrayFn).toBe('E');
    expect(pp.vars).toEqual(['k']);
    // 旋转语句不执行，但记在 statements 里（其中的调用算解码代码本身，不补）
    expect(pp.statements.map((s) => s.kind)).toEqual(['FunctionDeclaration', 'RotationNotRun']);
    const ctx = vm.createContext({ window: { flag: true } });
    vm.runInContext(SRC, ctx);
    const page = vm.runInContext('({r: r, st: st})', ctx) as { r: string[]; st: { arr: string[]; k: number } };
    expect(page.st.k).toBe(0);
    const prog = bindPageInputs(pp, page.st.arr, { k: page.st.k });
    expect(prog.stateExpr).toBeNull();
    expect(prog.pageInputs).toEqual({ arrayFn: 'E', vars: ['k'], arrayLength: 31 });
    expect(run(buildSandboxEval(prog, ['d(17)', 'd(18)', 'd(45)']))).toEqual(page.r);
    const chk = JSON.parse(vm.runInContext(buildSandboxCheck(prog, ['d(17)', 'd(18)']), vm.createContext({}), { timeout: 5000 }) as string);
    expect(chk).toMatchObject({ orderDependent: 0, state: null });
    // 变量值不对（例如页面的校验结果不同）：算出的值跟着不同，由运行时值核对拦下
    expect(run(buildSandboxEval(bindPageInputs(pp, page.st.arr, { k: 3 }), ['d(17)']))).not.toEqual([page.r[0]]);
  });

  it('解码函数依赖的外层变量初值不是字面量、或找不到唯一的数组函数：拒绝', () => {
    const at = SRC.indexOf('function d(');
    const nonLit = SRC.replace('var k;', 'var k=Q2();function Q2(){return window.x;}');
    expect(planSandboxFromPage(nonLit, 'd', nonLit.indexOf('function d('))).toMatchObject({ ok: false });
    const noArr = SRC.replace('var B=E();', 'var B=["a"];');
    expect(planSandboxFromPage(noArr, 'd', noArr.indexOf('function d('))).toMatchObject({ ok: false });
    expect(planSandboxFromPage(SRC, 'd', at)).toMatchObject({ ok: true });
  });
});

describe('自替换解码函数外层先执行的语句有副作用时：探针看到内层函数也算同一个解码函数', () => {
  it('altFingerprints 含内层函数的指纹（外层 var B = E() 里夹着改写外层变量的完整性校验）', async () => {
    const { planManualCapture, buildManualCapture, fingerprintOf } = await import('../src/core/manual-capture-convert.js');
    const outer = discoverDecoders(SRC, '9', '').candidates.find((c) => c.name === 'd' && c.kind === 'FunctionDeclaration')!;
    const entry = computeCapturePlan(SRC, outer.location.start).entry!;
    const site = collectDecoderCallSites(vs, entry)[0];
    const plan = planManualCapture(vs, entry, 'd', site.call);
    if (!plan.ok) throw new Error(plan.message);
    const innerStart = SRC.indexOf('d=function(x)') + 2;
    const innerEnd = SRC.indexOf(',d(i);}', innerStart);
    const innerFp = fingerprintOf(SRC.slice(innerStart, innerEnd));
    expect(plan.altFingerprints).toEqual([innerFp]);
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: innerFp } }, { success: true, result: { type: 'string', value: 's5:1' } }, { scriptUrl: '', seq: 2000000005, timestamp: 1 });
    expect(built.ok).toBe(true);
  });
});

describe('只作核对的缓存键规则（cacheShapeRecipe）', () => {
  it('I = arguments 缓存、键 F + B[常量表达式]、偏移写成常量表达式：推出键规则', async () => {
    const { cacheEvidenceRecipeFor } = await import('../src/core/cache-read.js');
    const src = SRC.replace('function d(i){var B=E();return d=function(x){x=x-0x10;var v=B[x];return v+":"+(1+k);},d(i);}',
      'function d(I,a){var B=E();return d=function(F,y){F=F-(0x8+0x2*0x4);var p=B[F];if(d.init===undefined){I=arguments;d.init=true;}var Y=B[0x2*0x3-0x6],e=F+Y,w=I[e];return!w?(p=p+":"+(1+k),I[e]=p):p=w,p;},d(I,a);}');
    const outer = discoverDecoders(src, '9', '').candidates.find((c) => c.name === 'd' && c.kind === 'FunctionDeclaration')!;
    const entry = computeCapturePlan(src, outer.location.start).entry!;
    expect(cacheEvidenceRecipeFor({ scriptId: '9', source: src, url: '' }, entry)).toEqual({ cacheName: 'I', paramIndex: 0, delta: -16, side: 'P+E', e: { kind: 'array', arrayName: 'B', index: 0 } });
    // 没有缓存的解码函数：没有规则
    expect(cacheEvidenceRecipeFor(vs, computeCapturePlan(SRC, SRC.indexOf('function d(')).entry!)).toBeNull();
  });
});

describe('只在字符串数组函数第一次调用时执行的完整性校验（initOnlyHost）', () => {
  const fnAt = async (src: string, needle: string) => {
    const { getScriptAst } = await import('../src/core/capture-validation.js');
    const { findFunctionPathsByEntry } = await import('../src/core/ast-locate.js');
    const { ast } = getScriptAst({ scriptId: 'x' + src.length, source: src, url: '' });
    const entry = computeCapturePlan(src, src.indexOf(needle)).entry!;
    return findFunctionPathsByEntry(ast!, entry)[0];
  };
  it('k 只在 E 第一次调用时由 Q 写一次：不算可变外部状态，Q 不算解码的副作用', async () => {
    const { outerMutableReadsFor, helperReportFor } = await import('../src/core/replacement-safety.js');
    const fn = await fnAt(SRC, 'function d(');
    expect(outerMutableReadsFor(fn)).toEqual([]);
    const h = helperReportFor(fn, 4);
    expect(h.blocking).toEqual([]);
    expect(h.analyzed).toContain('Q（只在 E 第一次调用时执行一次）');
  });
  it('Q 在别处也被调用、或 E 不换掉自己：照旧拦截', async () => {
    const { outerMutableReadsFor, helperReportFor } = await import('../src/core/replacement-safety.js');
    const again = SRC.replace('globalThis.st=', 'Q();globalThis.st=');
    const f1 = await fnAt(again, 'function d(');
    expect(outerMutableReadsFor(f1).join('')).toContain('k');
    expect(helperReportFor(f1, 4).blocking.length).toBeGreaterThan(0);
    const noSelf = SRC.replace('E=function(){return a;};return E();', 'return a;');
    const f2 = await fnAt(noSelf, 'function d(');
    expect(outerMutableReadsFor(f2).join('')).toContain('k');
  });
});
