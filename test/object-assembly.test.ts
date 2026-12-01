// 2026-12-01 用户：jianyu360 还原后「e.tQHiX 的值是 "decrypt"，为什么没有解出来」。
// obfuscator.io 的 transformObjectKeys：const W = {}; W["k"] = v, …; const e = W; —— 原来只认对象字面量，整个对象都没内联。
// 并回对象字面量后走同一套只读证明；条件不满足（有副作用的值、重复的键、W 被别处用到）就原样保留。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';
import { parseCode } from '../src/core/parser.js';
import { foldObjectAssembly } from '../src/core/transforms/read-only-objects.js';
import { generate } from '../src/core/transforms/_common.js';

const view = async (src: string) => (await buildRestoredView({ scriptId: 's1', url: 'u', source: src } as any, null, {} as any)).code as string;
const fold = (src: string) => { const ast = parseCode(src) as any; const recs = foldObjectAssembly(ast); return { recs, code: generate(ast, { comments: false }).code }; };
/** 在 V8 里运行（handler 收到几种消息），比较原文与还原后的行为 */
function runHandler(code: string): string {
  const ctx = vm.createContext({ out: [] as string[], window: {} as any, IYRcUn: { OMvLO: 'x', VBGnn: 'y' } });
  vm.runInContext('var listeners = []; window.addEventListener = function (t, f) { listeners.push(f); };\n' + code, ctx);
  vm.runInContext(`
    var r = [];
    var h = listeners[0];
    r.push(String(h({ data: { type: 'decrypt' }, source: {} })));
    r.push(String(h({ data: { type: 'other' }, source: {} })));
    r.push(String(h({ data: { type: 'decrypt' }, source: window })));
    out = r.join('|');`, ctx);
  return (ctx as any).out;
}

const HANDLER = [
  'function _(i) { return i; }',
  'window.addEventListener("message", function (n) {',
  '  const x = _, W = {};',
  '  W["OMvLO"] = "while (tru" + "e) {}", W["VBGnn"] = "counter", W["xzWSE"] = function (d, a) { return d !== a; }, W["tQHiX"] = "decrypt", W["pKPDP"] = function (d, a) { return d !== a; }, W["yUKAb"] = "GQrhr", W["RZqgg"] = function (d, a) { return d === a; }, W["KuJcr"] = function (d, a) { return d !== a; }, W["liBff"] = "emxgV", W["FbnNk"] = "XaEif";',
  '  const e = W;',
  '  if (e["xzWSE"](n["data"]["type"], e["tQHiX"])) if (e["pKPDP"](e["yUKAb"], e["yUKAb"])) { return "dead"; } else return "not-decrypt";',
  '  if (e["RZqgg"](window, n["source"])) return e["KuJcr"](e["liBff"], e["FbnNk"]) ? "self" : "never";',
  '  return "ok:" + n.data.type;',
  '});',
].join('\n');

describe('并回对象字面量（obfuscator.io transformObjectKeys）', () => {
  it('jianyu360 的形状：对象并回字面量、只读内联、条件折叠，两条 if 还原成一行一句；V8 结果与原文一致', async () => {
    const code = await view(HANDLER);
    expect(code).toContain('if (n.data.type !== "decrypt") return "not-decrypt";');
    expect(code).toContain('if (window === n.source) return "self";');
    expect(code).not.toContain('e.tQHiX');
    expect(code).not.toContain('W["');
    expect(code).not.toContain('"dead"');
    expect(runHandler(code)).toBe(runHandler(HANDLER));
    expect(runHandler(HANDLER)).toBe('ok:decrypt|not-decrypt|self');
  });

  it('只在 const e = W 里用到 W：写成 const e = {…}，去掉中间变量 W', () => {
    const { recs, code } = fold(HANDLER);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ kind: 'object-assembly', object: 'e' });
    expect(code).toMatch(/const x = _;\s*const e = \{\s*OMvLO: "while \(tru" \+ "e\) \{\}"/);
    expect(code).not.toMatch(/\bW\b/);
  });

  it('值有副作用、重复的键、键是 __proto__：整段不并', () => {
    const base = (assign: string) => 'function f() { const W = {}; ' + assign + '; const e = W; return e.a; }';
    for (const a of ['W["a"] = g()', 'W["a"] = 1, W["a"] = 2', 'W["__proto__"] = 1', 'W["a"] = b']) {
      const { recs } = fold(base(a));
      expect(recs).toEqual([]);
    }
  });

  it('组装语句里的函数读 W、或 W 在别处还有用：并进 W 的字面量，但保留 W 这个名字', () => {
    const r1 = fold('function f() { const W = {}; W["a"] = function () { return W.b; }, W["b"] = 2; const e = W; return e.a(); }');
    expect(r1.recs).toHaveLength(1);
    expect(r1.code).toMatch(/const W = \{/);
    expect(r1.code).toContain('const e = W;');
    const r2 = fold('function f(o) { const W = {}; W["a"] = 1; o.keep = W; return W.a; }');
    expect(r2.recs).toHaveLength(1);
    expect(r2.code).toMatch(/const W = \{\s*a: 1\s*\};\s*o\.keep = W;/);
  });

  it('顶层（不在函数里）、W 不是声明里最后一个：不并', () => {
    expect(fold('const W = {}; W["a"] = 1; const e = W;').recs).toEqual([]);
    expect(fold('function f() { const W = {}, y = h(); W["a"] = 1; return W.a; }').recs).toEqual([]);
  });
});
