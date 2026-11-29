// Phase 6：断点处说明这一次调用走了哪个分支（不改页面、不多暂停：结构确定，或在断点处重新求条件且证明变量没变过）。
// 「断点」用 node:vm 模拟：在原文的断点行插入一句直接 eval，在函数自己的作用域里求条件（相当于 evaluateOnCallFrame）；
// routeReport 始终在没插桩的原文上运行。
// Run: npx vitest run test/branch-route.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { routeReport, decideRoute, keyOf, type RouteNote, type EvalValue } from '../src/core/branch-route.js';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const PAUSE = '/*PAUSE*/';

/** 原文里 PAUSE 标记处（标记本身去掉）是断点；返回去掉标记的原文与断点位置 */
function prep(src: string) {
  const off = src.indexOf(PAUSE);
  const clean = src.replace(PAUSE, '');
  const before = clean.slice(0, off).split(NL);
  return { src: clean, pos: { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length }, off };
}

/** 在断点处求各条件的值：把直接 eval 插到断点位置运行一遍 */
function valuesAtPause(src: string, off: number, notes: RouteNote[], run: string): (EvalValue | null)[] {
  const ctx: any = { __texts: notes.map((n) => n.evalText), __vals: null, window: {} };
  vm.createContext(ctx);
  const inst = src.slice(0, off) + '__vals = __texts.map(function (t) { if (t === null) return null; var v = eval(t); return { type: v === null ? "object" : typeof v, subtype: v === null ? "null" : undefined, value: v }; });' + src.slice(off);
  vm.runInContext(inst, ctx);
  vm.runInContext(run, ctx);
  return ctx.__vals;
}

function route(srcWithMark: string, run: string, conditionTexts?: Map<string, string>) {
  const { src, pos, off } = prep(srcWithMark);
  const r = routeReport(parseCode(src) as any, src, pos, conditionTexts);
  const vals = valuesAtPause(src, off, r.notes, run);
  return { src, r, out: r.notes.map((n, i) => ({ note: n, d: decideRoute(n, vals[i]) })) };
}

// 仿 qccqcc _0x45d93a：_0x2e25c3、_0x33c494 是外层 IIFE 里从未重新赋值的变量
const CASE = (flag: string) => [
  '(function () {',
  '  var _0x2e25c3 = ' + flag + ', _0x33c494 = 2;',
  '  globalThis.send = function (_0x35f4f4) {',
  '    var _0x500e87, _0x1c0044 = null;',
  '    if (!_0x2e25c3 && _0x33c494 > 0) {',
  '      _0x500e87 = "enc:" + _0x35f4f4.q;',
  '      _0x1c0044 = { Content: _0x500e87 };',
  '    } else {',
  '      _0x35f4f4.Ver = "v", _0x1c0044 = _0x35f4f4;',
  '    }',
  '    _0x2e25c3 && (globalThis.flagSeen = 1);',
  '    var _0x9a = _0x33c494 > 1 ? "many" : "one";',
  '    ' + PAUSE + 'var _0x3c30f0 = !![];',
  '    if (_0x3c30f0) { _0x1c0044.after = 1; }',
  '    return _0x1c0044;',
  '  };',
  '})();',
].join(NL);

describe('Phase 6 分支走向', () => {
  it('明文分支：条件在断点处为 false、变量从未被改 → 走了 else（确定），if 块变暗；&& 右边执行了；?: 走了前一项；断点之后的 if 不说', () => {
    const { src, out } = route(CASE('true'), 'send({ q: "a" })');
    const ifo = out.find((x) => x.note.kind === 'if')!;
    expect(ifo.note).toMatchObject({ certainty: 'evaluable', evalText: '!_0x2e25c3 && _0x33c494 > 0', condition: '!_0x2e25c3 && _0x33c494 > 0' });
    expect(ifo.note.vars.sort()).toEqual(['_0x2e25c3', '_0x33c494']);
    expect(ifo.d.text).toBe('走了 else（条件在断点处为 false，条件里的变量此后没变过）');
    expect(ifo.d.dim).toEqual([ifo.note.blocks.consequent]);
    expect(src.slice(...ifo.d.dim[0])).toMatch(/^\{\s+_0x500e87 = "enc:"/);
    expect(out.find((x) => x.note.kind === 'logical')!.d.text).toBe('&& 右边执行了（条件在断点处为 true，条件里的变量此后没变过）');
    expect(out.find((x) => x.note.kind === 'conditional')!.d.text).toMatch(/^\?: 走了前一项/);
    expect(out.some((x) => src.slice(x.note.start).startsWith('if (_0x3c30f0)'))).toBe(false);
  });

  it('另一个输入：走了 if，else 块变暗；&& 右边短路、右边变暗', () => {
    const { src, out } = route(CASE('false'), 'send({ q: "a" })');
    const ifo = out.find((x) => x.note.kind === 'if')!;
    expect(ifo.d.text).toBe('走了 if（条件在断点处为 true，条件里的变量此后没变过）');
    expect(src.slice(...ifo.d.dim[0])).toMatch(/^\{\s+_0x35f4f4\.Ver/);
    const lg = out.find((x) => x.note.kind === 'logical')!;
    expect(lg.d.text).toBe('&& 右边没执行（短路）（条件在断点处为 false，条件里的变量此后没变过）');
    expect(lg.d.dim).toEqual([lg.note.blocks.right]);
  });

  it('条件经代理函数、解码：用还原视图给的写法求值（原文写法里有调用，只能推测）', async () => {
    const src0 = CASE('true').replace("var _0x2e25c3 = true, _0x33c494 = 2;", "var _0x2e25c3 = true, _0x33c494 = 2;" + NL + "  var _0x27a7e9 = { rJMh: function (a, b) { return a > b; } };").replace('if (!_0x2e25c3 && _0x33c494 > 0)', 'if (!_0x2e25c3 && _0x27a7e9.rJMh(_0x33c494, 0))');
    const plain = route(src0, 'send({ q: "a" })');
    const ifPlain = plain.out.find((x) => x.note.kind === 'if')!;
    expect(ifPlain.note.certainty).toBe('speculative');
    expect(ifPlain.d.text).toMatch(/^推测走了 else（条件在断点处为 false；条件里有成员读取或调用/);
    expect(ifPlain.d.dim).toEqual([]);
    const view = await buildRestoredView({ scriptId: 's', url: '', source: prep(src0).src } as any, null);
    const texts = new Map(Object.entries(view.conditionTexts));
    const withView = route(src0, 'send({ q: "a" })', texts);
    const ifo = withView.out.find((x) => x.note.kind === 'if')!;
    expect(ifo.note.evalText).toBe('!_0x2e25c3&&_0x33c494>0');
    expect(ifo.note.certainty).toBe('evaluable');
    expect(ifo.d.text).toMatch(/^走了 else/);
    expect(view.conditionTexts[keyOf(parseCode(prep(src0).src).program.body[0] as any)]).toBeUndefined();
  });

  it('断点在 else 块里：结构上确定走了 else，不用求值', () => {
    const { out } = route(['function f(a) {', '  if (a > 0) {', '    return 1;', '  } else {', '    ' + PAUSE + 'return 2;', '  }', '}', 'f(-1);'].join(NL), 'f(-1)');
    expect(out[0].note).toMatchObject({ kind: 'if', certainty: 'structural', taken: 'alternate', evalText: null });
    expect(out[0].d.text).toBe('断点在 else 块里：这次走了 else');
    expect(out[0].d.dim).toEqual([out[0].note.blocks.consequent]);
  });

  it('switch：按值找到 case；断点在某个 case 里时结构上确定', () => {
    const sw = (inside: boolean) => ['function f(k) {', '  var r;', '  switch (k) {', '    case "a": r = 1; break;', '    case "b": ' + (inside ? PAUSE : '') + 'r = 2; break;', '    default: r = 3;', '  }', '  ' + (inside ? '' : PAUSE) + 'return r;', '}'].join(NL);
    const a = route(sw(false), 'f("b")');
    expect(a.out[0].note.certainty).toBe('evaluable');
    expect(a.out[0].d.text).toMatch(/^进入了 case "b"（条件在断点处为 "b"/);
    const b = route(sw(true), 'f("b")');
    expect(b.out[0].note).toMatchObject({ certainty: 'structural', taken: 1 });
    expect(b.out[0].d.text).toBe('断点在 case "b" 里');
  });

  it('反例：分支之后、断点之前改过条件里的局部变量 → 只推测，不变暗', () => {
    const { out } = route(['function f() {', '  var c = 1;', '  if (c) { c = 5; }', '  c = 0;', '  ' + PAUSE + 'return c;', '}', 'f();'].join(NL), 'f()');
    expect(out[0].note.certainty).toBe('speculative');
    expect(out[0].note.reasons).toContain('c 在分支之后、断点之前被改过');
    expect(out[0].d.text).toMatch(/^推测没进 if 块/);
    expect(out[0].d.dim).toEqual([]);
  });

  it('反例：局部变量被嵌套函数引用、外层变量被重新赋值过、脚本顶层变量、函数里有 eval → 都只推测', () => {
    const cases = [
      ['function f() {', '  var c = 1;', '  var g = function () { c = 0; };', '  if (c) { g(); }', '  ' + PAUSE + 'return c;', '}', 'f();'].join(NL),
      ['(function () {', '  var c = 1;', '  globalThis.flip = function () { c = 0; };', '  globalThis.f = function () {', '    if (c) { flip(); }', '    ' + PAUSE + 'return c;', '  };', '})();', 'f();'].join(NL),
      ['var c = 1;', 'function f() {', '  if (c) { c = 0; }', '  ' + PAUSE + 'return c;', '}', 'f();'].join(NL),
      ['function f(c) {', '  if (c) { eval("c = 0"); }', '  ' + PAUSE + 'return c;', '}', 'f(1);'].join(NL),
    ];
    const want = ['被嵌套函数引用', '在外层函数里被重新赋值过', '脚本顶层变量', '函数里有 eval 或 with'];
    cases.forEach((c, i) => {
      const { src, pos } = prep(c);
      const r = routeReport(parseCode(src) as any, src, pos);
      expect(r.notes[0].certainty).toBe('speculative');
      expect(r.notes[0].reasons.join('；')).toContain(want[i]);
      // 真实值说明了为什么不能当真：断点时条件已经是假的，但当时走了 if
      expect(decideRoute(r.notes[0], { type: 'number', value: 0 }).dim).toEqual([]);
    });
  });

  it('没法求值：说走向不明，不变暗', () => {
    const { src, pos } = prep(CASE('true'));
    const r = routeReport(parseCode(src) as any, src, pos);
    const d = decideRoute(r.notes.find((n) => n.kind === 'if')!, null, 'V8 拒绝了这次求值');
    expect(d).toEqual({ text: '这次走向不明（条件没法在断点处求值：V8 拒绝了这次求值）', dim: [] });
  });
});

describe('Phase 6 短路：&& / || 链里可证明的一项决定整个条件', () => {
  /** 在断点处求任意几段文本 */
  function evalAt(srcWithMark: string, texts: string[], run: string): EvalValue[] {
    const { src, off } = prep(srcWithMark);
    const notes = texts.map((x) => ({ evalText: x })) as any;
    return valuesAtPause(src, off, notes, run) as EvalValue[];
  }
  // 仿真实站点：右边是成员名为解码调用的代理调用，这次 && 短路、右边根本没执行，右栏也就没法把它还原
  const REAL = (flag: string) => [
    '(function () {',
    '  var _0x2e25c3 = ' + flag + ', _0x33c494 = 2;',
    '  var _0x27a7e9 = { gt: function (a, b) { return a > b; } };',
    '  var dec = function (n) { return n === 624 ? "gt" : "x"; };',
    '  globalThis.send = function (_0x35f4f4) {',
    '    var _0x1c0044;',
    '    if (!_0x2e25c3 && _0x27a7e9[dec(624)](_0x33c494, 0)) {',
    '      _0x1c0044 = { Content: "enc" };',
    '    } else {',
    '      _0x1c0044 = _0x35f4f4;',
    '    }',
    '    ' + PAUSE + 'return _0x1c0044;',
    '  };',
    '})();',
  ].join(NL);

  it('左边 !_0x2e25c3 可证明且为 false：整个 && 为假 → 确定走了 else，if 块变暗', () => {
    const { src, pos } = prep(REAL('true'));
    const n = routeReport(parseCode(src) as any, src, pos).notes.find((x) => x.kind === 'if')!;
    expect(n.certainty).toBe('speculative');
    expect(n.deciders).toEqual({ op: '&&', texts: ['!_0x2e25c3'] });
    const [v] = evalAt(REAL('true'), n.deciders!.texts, 'send({})');
    const d = decideRoute(n, null, undefined, { text: n.deciders!.texts[0], value: v });
    expect(d.text).toBe('走了 else（条件里的 !_0x2e25c3 在断点处为 false，整个 && 条件因此为 false；它用到的变量此后没变过）');
    expect(d.dim).toEqual([n.blocks.consequent]);
  });

  it('可证明的那一项为 true 时决定不了（右边的调用说了算）：仍只推测，不变暗', () => {
    const { src, pos } = prep(REAL('false'));
    const n = routeReport(parseCode(src) as any, src, pos).notes.find((x) => x.kind === 'if')!;
    const [v] = evalAt(REAL('false'), n.deciders!.texts, 'send({})');
    expect(v.value).toBe(true);
    const d = decideRoute(n, null, undefined, { text: n.deciders!.texts[0], value: v });
    expect(d.text).toMatch(/^这次走向不明/);
    expect(d.dim).toEqual([]);
  });

  it('|| 链：可证明的一项为 true → 整个条件为真', () => {
    const src0 = ['(function () {', '  var k = 1;', '  var o = { f: function () { return 0; } };', '  globalThis.g = function () {', '    var r;', '    if (o.f() || k) { r = 1; } else { r = 2; }', '    ' + PAUSE + 'return r;', '  };', '})();'].join(NL);
    const { src, pos } = prep(src0);
    const n = routeReport(parseCode(src) as any, src, pos).notes[0];
    expect(n.deciders).toEqual({ op: '||', texts: ['k'] });
    const [v] = evalAt(src0, ['k'], 'g()');
    const d = decideRoute(n, null, undefined, { text: 'k', value: v });
    expect(d.text).toBe('走了 if（条件里的 k 在断点处为 1，整个 || 条件因此为 true；它用到的变量此后没变过）');
    expect(d.dim).toEqual([n.blocks.alternate]);
  });
});

describe('Phase 6 switch 贯穿（DeepSeek Y 复核 4518257 后补的对照）', () => {
  it('断点在 case "b" 里：前面的 case "a" 以 break 结尾、不会贯穿进来 → 变暗；以贯穿结尾时不变暗', () => {
    const mk = (aEnd: string) => ['function f(k) {', '  var r = "";', '  switch (k) {', '    case "a": r += "a";' + aEnd, '    case "b": ' + PAUSE + 'r += "b"; break;', '    default: r += "d";', '  }', '  return r;', '}'].join(NL);
    const withBreak = route(mk(' break;'), 'f("b")');
    const n1 = withBreak.out[0];
    expect(n1.d.dim).toEqual([n1.note.blocks.cases![0].range]);
    const through = route(mk(''), 'f("a")');
    expect(through.out[0].d.dim).toEqual([]);
  });
});
