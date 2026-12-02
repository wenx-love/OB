// 2026-12-02 DeepSeek 复核 weiling qrcode-custom-comp（用户：「不针对这个网站，用通用规则修」）：
//   1. 解码调用全部换成值以后，字符串数组、解码函数、旋转数组的代码一起删（只剩它们互相引用、执行时只碰自己才删）；
//      间接 eval（(0, eval)("this")）不再挡住没人用的别名删除；
//   2. 可读名字不在同一条作用域链上重名；XHR 叫 xhr，事件处理函数的参数叫 event，对象字面量按用法叫 api / state，立即调用函数的参数按实参起名；
//   3. 隐式全局（没有声明就赋值）在第一次赋值那一行末尾说明，不补声明。
// 都是合成用例（obfuscator.io 的写法），在 node:vm 里分别执行原文与右栏代码比对结果。
// Run: npx vitest run test/dead-decoder-and-names.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const view = (source: string, readableNames = false) => buildRestoredView({ scriptId: 's', url: '', source } as any, null, { readableNames });
const run = (code: string): string => {
  try { const c: any = { out: [] }; vm.createContext(c); vm.runInContext(code, c, { timeout: 1000 }); return 'ok:' + JSON.stringify(c.out); } catch (e: any) { return 'throw:' + (e?.constructor?.name ?? '') + ' ' + e?.message; }
};
const rules = (v: any, rule: string) => v.changes.filter((c: any) => c.rule === rule);

// obfuscator.io 的形状：字符串数组函数、自替换的解码函数、旋转数组的 IIFE；业务代码里的解码调用已经是字面量，只剩一个没人用的别名
const ARRAY = "function _0x226b(){var s=['1304395AfSHMe','hello','world','13233312ywbUAK'];_0x226b=function(){return s;};return _0x226b();}";
const DECODER = 'function _0x4ba6(i,j){var a=_0x226b();return _0x4ba6=function(i2,j2){i2=i2-0x1;var v=a[i2];return v;},_0x4ba6(i,j);}';
const ROTATE = "(function(f,t){var d=_0x4ba6,a=f();while(!![]){try{var v=parseInt(d(0x1))/1;if(v===t)break;else a['push'](a['shift']());}catch(e){a['push'](a['shift']());}}}(_0x226b,1304395))";
const machinery = (business: string, extra = { array: ARRAY, decoder: DECODER, rotate: ROTATE }) => [extra.array, extra.decoder, extra.rotate + ',' + business + ';'].join(NL);
const BUSINESS = "(function(){var d=_0x4ba6,g=function(){return this||(0,eval)('this');}();out.push('hello'+' '+'world', typeof g);}())";

describe('解码调用全部换成值以后：字符串数组、解码函数、旋转代码一起删', () => {
  it('正例：间接 eval 不挡别名删除；别名删掉后三样只剩互相引用，一起删；执行结果不变', async () => {
    const src = machinery(BUSINESS);
    const v = await view(src);
    expect(v.code).not.toMatch(/_0x226b|_0x4ba6|\.shift\(|1304395AfSHMe/);
    expect(rules(v, 'unused-alias').map((c: any) => c.original)).toContain('d=_0x4ba6');
    expect(rules(v, 'dead-decoder')).toHaveLength(3);
    expect(rules(v, 'dead-decoder').map((c: any) => c.replaced).join('|')).toMatch(/脚本顶层/);
    expect(run(v.code)).toBe(run(src));
    expect(run(src)).toBe('ok:["hello world","object"]');
  });

  const kept = async (src: string) => {
    const v = await view(src);
    expect(rules(v, 'dead-decoder')).toHaveLength(0);
    expect(v.code).toMatch(/_0x226b/);
    expect(v.code).toMatch(/_0x4ba6/);
    expect(run(v.code)).toBe(run(src));
  };
  it('反例：还有解码调用没换成值（别名还在用）→ 不删', async () => {
    await kept(machinery("(function(){var d=_0x4ba6;out.push(d(0x2));}())"));
  });
  it('反例：解码函数的名字出现在字符串里（eval 字符串可能按名字调用）→ 不删', async () => {
    await kept(machinery("(function(){out.push('_0x4ba6(0x2)'.length);}())"));
  });
  it('反例：有参数不是字面量的 eval（运行时拼出的代码看不到）→ 不删', async () => {
    await kept(machinery("(function(){var c='1+1';out.push((0,eval)(c));}())"));
  });
  it('反例：字符串数组函数读了外部变量（完整性校验之类）→ 不删', async () => {
    await kept(['var zu=1;', machinery("(function(){out.push('x');}())", { array: "function _0x226b(){var s=['1304395AfSHMe','hello','world'];if(zu===1){s[0]=s[0];}_0x226b=function(){return s;};return _0x226b();}", decoder: DECODER, rotate: ROTATE })].join(NL));
  });
  it('反例：旋转代码改了全局（window.x = …）或用到 this → 不删', async () => {
    const writes = "(function(f,t){var d=_0x4ba6,a=f();globalThis.seen=1;while(!![]){try{var v=parseInt(d(0x1))/1;if(v===t)break;else a['push'](a['shift']());}catch(e){a['push'](a['shift']());}}}(_0x226b,1304395))";
    await kept(machinery("(function(){out.push(typeof seen);}())", { array: ARRAY, decoder: DECODER, rotate: writes }));
    const usesThis = "(function(f,t){var d=_0x4ba6,a=f(),w=this;while(!![]){try{var v=parseInt(d(0x1))/1;if(v===t)break;else a['push'](a['shift']());}catch(e){a['push'](a['shift']());}}}(_0x226b,1304395))";
    await kept(machinery("(function(){out.push(1);}())", { array: ARRAY, decoder: DECODER, rotate: usesThis }));
  });
  it('直接 eval 仍然挡住别名删除（它看得到局部变量）', async () => {
    const v = await view(machinery("(function(){var d=_0x4ba6;out.push(eval('typeof d'));}())"));
    expect(v.code).toMatch(/var d = _0x4ba6/);
    expect(rules(v, 'dead-decoder')).toHaveLength(0);
  });
});

describe('可读名字', () => {
  it('同一条作用域链上不重名：内层参数不再与外层参数同名（原来外层没在内层用到时允许遮蔽）', async () => {
    const src = '(function (_0xa1) {' + NL + '  var _0xb1 = function (_0xc1) { return _0xc1 + 1; };' + NL + '  var _0xd1 = [];' + NL + '  var _0xf1 = function () { var _0xe1 = []; return _0xe1.length; };' + NL + '  out.push(_0xb1(_0xa1), _0xd1.length, _0xf1());' + NL + '})(5);';
    const v = await view(src, true);
    const names = rules(v, 'readable-name').map((c: any) => c.replaced.replace(/^.*：/, ''));
    expect(new Set(names).size).toBe(names.length);
    expect(v.code).toMatch(/function \(arg1\)/);
    expect(v.code).toMatch(/function \(arg1_2\)/);
    expect(v.code).toMatch(/var list = \[\]/);
    expect(v.code).toMatch(/var list2 = \[\]/);
    expect(run(v.code)).toBe(run(src));
  });

  it('XMLHttpRequest 叫 xhr（原来读 .response 被当成错误对象叫 error），onload / onerror 的参数叫 event，window.history 实参的参数叫 history', async () => {
    const src = [
      '(function () {',
      '  var _0x5e = new XMLHttpRequest();',
      "  _0x5e.open('GET', '/x');",
      '  _0x5e.onload = function (_0x6f) { out.push(_0x5e.response, _0x6f.type); };',
      '  _0x5e.onerror = function (_0x70) { out.push(_0x70.type); };',
      '  _0x5e.send();',
      '  (function (_0x7a) { out.push(typeof _0x7a.pushState); })(window.history);',
      '})();',
    ].join(NL);
    const v = await view(src, true);
    expect(v.code).toMatch(/var xhr = new XMLHttpRequest\(\)/);
    expect(v.code).toMatch(/xhr\.onload = function \(event\)/);
    expect(v.code).toMatch(/xhr\.onerror = function \(event\)/);
    expect(v.code).toMatch(/function \(history\)/);
    expect(v.code).not.toMatch(/\berror\b/);
  });

  it('对象字面量：属性全是函数的叫 api，之后改写字段的叫 state，其余 obj；嵌套的不重名', async () => {
    const src = [
      '(function () {',
      '  var _0x1a = {',
      '    init: function () {',
      "      var _0x3c = { stay: 0, timer: '' };",
      '      _0x3c.stay = 1;',
      '      _0x3c.stay += 2;',
      "      var _0x4d = { title: 't', go: function () { return _0x3c.stay; } };",
      '      return _0x4d.go() + _0x4d.title;',
      '    },',
      '    other: function () { var _0x9 = {}; return typeof _0x9; }',
      '  };',
      '  var _0x2b = {};',
      '  out.push(_0x1a.init(), _0x1a.other(), typeof _0x2b);',
      '})();',
    ].join(NL);
    const v = await view(src, true);
    expect(v.code).toMatch(/var api = \{/);
    expect(v.code).toMatch(/var state = \{/);
    expect(v.code).toMatch(/var obj = \{\}/);
    expect(v.code).toMatch(/var obj2 = \{/);
    expect(run(v.code)).toBe(run(src));
  });
});

describe('隐式全局', () => {
  it('没有声明就赋值的名字：第一次赋值那一行末尾说明（只说一次）；on 开头的事件属性、location / name 这类浏览器全局不算；不补声明', async () => {
    const src = [
      '(function () {',
      '  function _0xf() {',
      "    weilingURL = 'a';",
      "    weilingURL = 'b';",
      '    onload = null;',
      "    name = 'n';",
      '    var bar;',
      '    bar = 1;',
      '  }',
      '  _0xf();',
      '  out.push(weilingURL);',
      '})();',
    ].join(NL);
    const v = await view(src, true);
    const notes = rules(v, 'implicit-global');
    expect(notes.map((c: any) => c.original)).toEqual(['weilingURL']);
    const line = v.code.split(NL).find((l: string) => l.includes("weilingURL = 'a'"))!;
    expect(line).toMatch(/\/\/ 隐式全局：weilingURL 在本脚本里没有声明/);
    expect(v.code).not.toMatch(/var weilingURL/);
    expect(run(v.code)).toBe(run(src));
  });
});
