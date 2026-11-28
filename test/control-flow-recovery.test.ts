// N 行（2026-11-28，Opus 实现）：固定调度表的 while/switch 按执行顺序展开，只在能证明等价时展开。
// 每个用例都在 V8（node:vm）里分别执行原文与展开结果，比对执行轨迹。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { unflattenFixedDispatchers, controlFlowRecovery } from '../src/core/transforms/control-flow-recovery.js';

function unflatten(source: string) {
  const ast = parseCode(source);
  const r = unflattenFixedDispatchers(ast);
  return { code: generateCode(ast), ...r };
}

/** 执行结果：返回值或抛出的消息（两者都要一致） */
function run(code: string, ctx: Record<string, unknown> = {}): string {
  try {
    return 'ok:' + String(vm.runInNewContext(code, { ...ctx }, { timeout: 200 }));
  } catch (e: any) {
    return 'throw:' + String(e && e.message ? e.message : e);
  }
}

function dispatcher(order: string, cases: string, opts: { pre?: string; post?: string; start?: number; loop?: string } = {}): string {
  return [
    '(function () {',
    '  var trace = [];',
    opts.pre ?? '',
    `  var order = ${order}.split("|"), index = ${opts.start ?? 0};`,
    `  ${opts.loop ?? 'while (!![])'} {`,
    '    switch (order[index++]) {',
    cases,
    '    }',
    '    break;',
    '  }',
    opts.post ?? '  trace.push("after");',
    '  return trace.join(",");',
    '})()',
  ].join('\n');
}

const cont = (k: string) => `      case "${k}":\n        trace.push("c${k}");\n        continue;`;

describe('受控页 signature-case.js 的 _0x12a8a3', () => {
  const source = readFileSync('test-pages/signature-case.js', 'utf8');
  const r = unflatten(source);
  const rec = r.applied.find((a) => a.orderTable.join('|') === '2|5');

  it('按调度顺序 2、5 展开，以 case "5" 的 break 结束，调度表与下标声明被删掉', () => {
    expect(rec).toBeDefined();
    expect(rec!.executed).toEqual(['2', '5']);
    expect(rec!.exit).toBe('break');
    const fn = r.code.slice(r.code.indexOf('var _0x12a8a3'), r.code.indexOf('window.nextPage'));
    expect(fn).not.toMatch(/switch\s*\(/);
    expect(fn).not.toContain('split');
    expect(fn).toContain('var _0x29ae5c = _0x28f994;');
    expect(fn.indexOf('new KJUR.crypto')).toBeLessThan(fn.indexOf('_0x5d5442.sign()'));
    expect(fn.indexOf('_0x5d5442.sign()')).toBeLessThan(fn.indexOf('_0x29ae5c(475, "Yjs6")'));
  });

  it('每条展开语句都带原文位置：区间切出的原文就是那条语句', () => {
    const texts = rec!.segments.flatMap((s) => s.statements.map((p) => source.slice(p.start!, p.end!)));
    expect(texts).toEqual([
      'var _0x5d5442 = new KJUR.crypto[(_0x29ae5c(732, "APtb"))]({ alg: _0x27a7e9.UpsLY });',
      'var _0x31841d = _0x5d5442.sign() + "|" + _0x31598b;',
      'var _0x4e7f01 = _0x29ae5c(475, "Yjs6");',
    ]);
    expect(source.slice(rec!.loop.start!, rec!.loop.end!)).toMatch(/^while \(!!\[\]\) \{[\s\S]*break;\n {4}\}$/);
    expect(rec!.removedDeclarators.map((p) => source.slice(p.start!, p.end!))).toEqual(['_0x554df5 = "2|5".split("|")', '_0x10ca6b = 0']);
    expect(rec!.line).toBe(source.slice(0, rec!.loop.start!).split('\n').length);
  });

  it('在 V8 里执行：展开前后签名流程结果相同', () => {
    const ctxA: any = {}; ctxA.window = ctxA;
    const ctxB: any = {}; ctxB.window = ctxB;
    const a = vm.runInNewContext(source + '\n;nextPage()', ctxA, { timeout: 5000 });
    const b = vm.runInNewContext(r.code + '\n;nextPage()', ctxB, { timeout: 5000 });
    expect(a).toBe('sig:SHA256withRSA|page2|updateString');
    expect(b).toBe(a);
  });
});

describe('正例：按执行顺序展开', () => {
  it('case 写成 0、1、2，调度顺序 2、0、1：展开后按 2、0、1 排列', () => {
    const src = dispatcher('"2|0|1"', [cont('0'), cont('1'), cont('2')].join('\n'));
    const r = unflatten(src);
    expect(r.applied).toHaveLength(1);
    expect(r.applied[0].executed).toEqual(['2', '0', '1']);
    expect(r.applied[0].exit).toBe('exhausted');
    expect(r.code).not.toMatch(/switch/);
    const body = r.code;
    expect(body.indexOf('"c2"')).toBeLessThan(body.indexOf('"c0"'));
    expect(body.indexOf('"c0"')).toBeLessThan(body.indexOf('"c1"'));
    expect(run(r.code)).toBe(run(src));
    expect(run(src)).toBe('ok:c2,c0,c1,after');
  });

  it('for (var A = …, I = 0, 其他 = …; ; ) 形态：保留其余声明，放在展开语句之前', () => {
    const src = [
      '(function () {',
      '  var trace = [];',
      '  for (var order = "1|0".split("|"), index = 0, extra = trace.push("init"); ; ) {',
      '    switch (order[index++]) {',
      cont('0'),
      cont('1'),
      '    }',
      '    break',
      '  }',
      '  return trace.join(",") + ":" + extra;',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.applied).toHaveLength(1);
    expect(r.code).toMatch(/var extra = trace\.push\("init"\);/);
    expect(r.code).not.toMatch(/for \(/);
    expect(run(r.code)).toBe(run(src));
  });

  it('case 以 return 结束：之后的调度项不执行，循环后面的代码也到不了', () => {
    const src = dispatcher('"0|1|2"', [cont('0'), '      case "1":\n        trace.push("c1");\n        return trace.join(",") + "!";', cont('2')].join('\n'));
    const r = unflatten(src);
    expect(r.applied[0].executed).toEqual(['0', '1']);
    expect(r.applied[0].exit).toBe('return');
    expect(r.applied[0].droppedCases).toEqual(['2']);
    expect(run(r.code)).toBe('ok:c0,c1!');
    expect(run(src)).toBe('ok:c0,c1!');
  });

  it('键没有对应的 case：switch 什么都不做，循环随即结束；下标初值不是 0 时从中间开始', () => {
    const src = dispatcher('"0|1|9|2"', [cont('0'), cont('1'), cont('2')].join('\n'), { start: 1 });
    const r = unflatten(src);
    expect(r.applied[0].executed).toEqual(['1']);
    expect(r.applied[0].exit).toBe('unmatched');
    expect(run(r.code)).toBe(run(src));
  });

  it('case 体包在块里、内层有自己的循环和 switch（其中的 break / continue 属于内层）', () => {
    const cases = [
      '      case "0": {\n        for (var j = 0; j < 3; j++) { if (j === 1) continue; trace.push("j" + j); }\n        continue;\n      }',
      '      case "1":\n        switch (trace.length) { case 2: trace.push("two"); break; default: trace.push("n"); }\n        continue;',
    ].join('\n');
    const src = dispatcher('"0|1"', cases);
    const r = unflatten(src);
    expect(r.applied).toHaveLength(1);
    expect(run(r.code)).toBe(run(src));
  });

  it('嵌套：内层调度在外层的 case 里，先展开内层再展开外层', () => {
    const inner = '      case "1":\n        var o2 = "b|a".split("|"), i2 = 0;\n        while (true) { switch (o2[i2++]) { case "a": trace.push("ia"); continue; case "b": trace.push("ib"); continue; } break; }\n        continue;';
    const src = dispatcher('"1|0"', [cont('0'), inner].join('\n'));
    const r = unflatten(src);
    expect(r.applied).toHaveLength(2);
    expect(r.code).not.toMatch(/switch/);
    expect(run(r.code)).toBe('ok:ib,ia,c0,after');
    expect(run(src)).toBe('ok:ib,ia,c0,after');
  });

  it('没有花括号的 else for (…) 与外层 for 的循环体（maoyan / pdd 样本里的形态）：展开成一个块，每次进入都重新初始化', () => {
    const src = [
      '(function () {',
      '  var trace = [];',
      '  for (var k = 0; k < 2; k++)',
      '    if (k < 0) trace.push("never");',
      '    else for (var order = "1|0".split("|"), index = 0; ; ) {',
      '      switch (order[index++]) {',
      cont('0'),
      cont('1'),
      '      }',
      '      break',
      '    }',
      '  return trace.join(",");',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.applied).toHaveLength(1);
    expect(r.code).toMatch(/else \{\n\s*trace\.push\("c1"\);\n\s*trace\.push\("c0"\);\n\s*\}/);
    expect(run(src)).toBe('ok:c1,c0,c1,c0');
    expect(run(r.code)).toBe(run(src));
  });

  it('for (let A = …, I = 0, z = …; ; ) 里的其他 let 声明：包进块里，不挪到外层作用域', () => {
    const src = [
      '(function () {',
      '  var trace = [], z = "outer";',
      '  for (let order = "0|1".split("|"), index = 0, z = "inner"; ; ) {',
      '    switch (order[index++]) {',
      '      case "0":\n        trace.push(z);\n        continue;',
      cont('1'),
      '    }',
      '    break;',
      '  }',
      '  return trace.join(",") + ":" + z;',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.applied).toHaveLength(1);
    expect(r.code).toMatch(/\{\n\s*let z = "inner";/);
    expect(run(src)).toBe('ok:inner,c1:outer');
    expect(run(r.code)).toBe(run(src));
  });

  it('else while (…)（声明不在 for 初始化里，又不在语句列表里）→ 保留原结构', () => {
    const src = [
      '(function () {',
      '  var trace = [], order = "0".split("|"), index = 0;',
      '  if (trace.length) trace.push("x");',
      '  else while (true) { switch (order[index++]) { case "0": trace.push("c0"); continue; } break; }',
      '  return trace.join(",");',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.rejected.map((x) => x.code)).toEqual(['declaration-not-before']);
    expect(run(r.code)).toBe(run(src));
  });

  it('controlFlowRecovery（CLI 流水线入口）与之同一实现', () => {
    const ast = parseCode(dispatcher('"1|0"', [cont('0'), cont('1')].join('\n')));
    const res = controlFlowRecovery(ast);
    expect(res.count).toBe(1);
    expect(res.transforms[0].replaced).toContain('1|0');
  });
});

describe('反例：无法证明等价时保留原结构并给出原因', () => {
  const three = [cont('0'), cont('1'), cont('2')].join('\n');
  const cases: { name: string; src: string; code: string }[] = [
    { name: '顺序表被改写', src: dispatcher('"2|0|1"', three, { post: '  trace.push("after");', pre: '' }).replace('var order = "2|0|1".split("|"), index = 0;', 'var order = "2|0|1".split("|"), index = 0;\n  order[0] = "0";'), code: 'order-rewritten' },
    { name: '顺序表外泄给其他函数', src: dispatcher('"0|1"', three).replace('var order = "0|1".split("|"), index = 0;', 'var order = "0|1".split("|"), index = 0;\n  trace.ref = order;'), code: 'order-rewritten' },
    { name: '顺序表被重新赋值', src: dispatcher('"0|1"', three).replace('  trace.push("after");', '  order = [];\n  trace.push("after");'), code: 'order-rewritten' },
    { name: '下标在别处被修改', src: dispatcher('"0|1|2"', [cont('0'), '      case "1":\n        index++;\n        trace.push("c1");\n        continue;', cont('2')].join('\n')), code: 'index-rewritten' },
    { name: '下标是前置自增', src: dispatcher('"0|1"', three).replace('order[index++]', 'order[++index]'), code: 'dispatcher-shape' },
    { name: '顺序表不是字面量', src: dispatcher('["0", "1"].join("|")', three), code: 'order-not-literal' },
    { name: 'case 贯穿到下一项', src: dispatcher('"0|1"', ['      case "0":\n        trace.push("c0");', cont('1'), cont('2')].join('\n')), code: 'fallthrough' },
    { name: '有条件的 continue（跳转效果无法确定）', src: dispatcher('"0|1"', ['      case "0":\n        trace.push("c0");\n        if (trace.length > 5) continue;\n        continue;', cont('1')].join('\n')), code: 'jump-unknown' },
    { name: 'case 中间的 break 指向 switch', src: dispatcher('"0|1"', ['      case "0":\n        if (trace.length === 1) break;\n        trace.push("c0");\n        continue;', cont('1')].join('\n')), code: 'jump-unknown' },
    { name: 'default 分支', src: dispatcher('"0|1"', [cont('0'), cont('1'), '      default:\n        trace.push("d");'].join('\n')), code: 'default-case' },
    { name: '重复的 case', src: dispatcher('"0|1"', [cont('0'), cont('1'), cont('0')].join('\n')), code: 'duplicate-case' },
    { name: 'case 判定值是数字', src: dispatcher('"0|1"', '      case 0:\n        trace.push("n0");\n        continue;'), code: 'case-test-not-string' },
    { name: '同一个 case 执行两次', src: dispatcher('"0|1|0"', three), code: 'case-repeated' },
    { name: 'case 顶层有 let 声明', src: dispatcher('"0|1"', ['      case "0":\n        let v = 1;\n        trace.push("c" + v);\n        continue;', cont('1')].join('\n')), code: 'lexical-declaration' },
    { name: '没执行到的 case 里有 var（删掉会改变提升）', src: dispatcher('"0"', [cont('0'), '      case "1":\n        var hoisted = 1;\n        continue;'].join('\n'), { post: '  trace.push(typeof hoisted);' }), code: 'dead-case-declaration' },
    { name: '作用域里有直接 eval', src: dispatcher('"0|1"', three, { pre: '  eval("1");' }), code: 'eval-or-with' },
    { name: '循环带标签', src: dispatcher('"0|1"', three).replace('while (!![]) {', 'outer: while (!![]) {'), code: 'labeled-loop' },
    { name: '循环条件不是恒真', src: dispatcher('"0|1"', three, { loop: 'while (trace.length < 9)' }), code: 'loop-shape' },
    { name: '循环体没有结尾的 break（读完后会一直循环）', src: dispatcher('"0|1"', three).replace('    }\n    break;\n  }', '    }\n    if (index > 3) break;\n  }'), code: 'loop-shape' },
  ];
  for (const c of cases) {
    it(c.name + ' → ' + c.code, () => {
      const r = unflatten(c.src);
      expect(r.applied).toHaveLength(0);
      expect(r.rejected.map((x) => x.code)).toEqual([c.code]);
      expect(r.code).toMatch(/switch \(/);
      expect(run(r.code)).toBe(run(c.src));
    });
  }

  // Codex 2026-11-28 复核指出的四种情况：展开会改变原程序行为，必须保留原结构
  it('循环条件有副作用：while (!![f()]) 每轮都调用 f → loop-shape', () => {
    const src = dispatcher('"0|1"', [cont('0'), cont('1')].join('\n'), { loop: 'while (!![trace.push("t")])' });
    const r = unflatten(src);
    expect(run(src)).toBe('ok:t,c0,t,c1,t,after');
    expect(r.rejected.map((x) => x.code)).toEqual(['loop-shape']);
    expect(run(r.code)).toBe(run(src));
  });

  it('下标是 const：原程序 index++ 抛 TypeError → index-rewritten', () => {
    const src = dispatcher('"0|1"', [cont('0'), cont('1')].join('\n')).replace('var order = "0|1".split("|"), index = 0;', 'var order = "0|1".split("|");\n  const index = 0;');
    const r = unflatten(src);
    expect(run(src)).toMatch(/^throw:Assignment to constant variable/);
    expect(r.rejected.map((x) => x.code)).toEqual(['index-rewritten']);
    expect(run(r.code)).toBe(run(src));
  });

  it('未执行的 case 里有 let：它在整个 switch 块里遮蔽外层同名变量（TDZ）→ dead-case-declaration', () => {
    const src = dispatcher('"0"', ['      case "0":\n        trace.push(typeof label === "string" ? label : "x");\n        continue;', '      case "1":\n        let label = "inner";\n        continue;'].join('\n'), { pre: '  var label = "outer";' });
    const r = unflatten(src);
    expect(run(src)).toMatch(/^throw:Cannot access 'label' before initialization/);
    expect(r.rejected.map((x) => x.code)).toEqual(['dead-case-declaration']);
    expect(run(r.code)).toBe(run(src));
  });

  it('调度变量在脚本顶层（全局变量，别的脚本可以读写，删掉会改变全局对象）→ global-binding', () => {
    const src = [
      'var trace = [];',
      'var order = "1|0".split("|"), index = 0;',
      'while (true) { switch (order[index++]) { case "0": trace.push("c0"); continue; case "1": trace.push("c1"); continue; } break; }',
      'trace.join(",") + ":" + typeof globalThis.order + ":" + globalThis.index;',
    ].join('\n');
    const r = unflatten(src);
    expect(run(src)).toBe('ok:c1,c0:object:3');
    expect(r.rejected.map((x) => x.code)).toEqual(['global-binding']);
    expect(run(r.code)).toBe(run(src));
  });

  it('case 里有单独的字符串语句：展开到函数体开头会变成 "use strict" 指令 → directive-like', () => {
    const src = [
      '(function () {',
      '  var order = "0|1".split("|"), index = 0;',
      '  while (true) { switch (order[index++]) { case "0": "use strict"; continue; case "1": undeclaredName = 1; continue; } break; }',
      '  return typeof undeclaredName;',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(run(src)).toBe('ok:number');
    expect(r.rejected.map((x) => x.code)).toEqual(['directive-like']);
    expect(run(r.code)).toBe(run(src));
  });

  it('声明在循环之后（进入循环时还是 undefined）→ declaration-not-before', () => {
    const src = [
      '(function () {',
      '  var trace = [];',
      '  while (true) { switch (order[index++]) { case "0": trace.push("c0"); continue; } break; }',
      '  var order = "0".split("|"), index = 0;',
      '  return trace.join(",");',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.rejected.map((x) => x.code)).toEqual(['declaration-not-before']);
    expect(run(r.code)).toBe(run(src));
  });

  it('声明在外层、循环在内层循环里（第二次进入时下标不是初值）→ declaration-not-before', () => {
    const src = [
      '(function () {',
      '  var trace = [], order = "0|1".split("|"), index = 0;',
      '  for (var k = 0; k < 2; k++) {',
      '    while (true) { switch (order[index++]) { case "0": trace.push("c0"); continue; case "1": trace.push("c1"); continue; } break; }',
      '  }',
      '  return trace.join(",");',
      '})()',
    ].join('\n');
    const r = unflatten(src);
    expect(r.rejected.map((x) => x.code)).toEqual(['declaration-not-before']);
    expect(run(src)).toBe('ok:c0,c1');
    expect(run(r.code)).toBe(run(src));
  });
});

describe('随机生成的调度程序：展开前后在 V8 里的执行结果一致', () => {
  // 固定种子的线性同余发生器，结果可复现
  let seed = 20261128;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; }; // 取高位：低位周期太短

  it('400 个程序：随机 case 书写顺序、调度顺序、结尾方式、改写与跳转；只要展开就必须等价', () => {
    let appliedCount = 0;
    const codes = new Map<string, number>();
    for (let n = 0; n < 400; n++) {
      const caseCount = 2 + rnd(5);
      const keys = Array.from({ length: caseCount }, (_, i) => String(i));
      const written = [...keys].sort(() => rnd(3) - 1);
      const orderLen = 1 + rnd(caseCount + 1);
      const order = Array.from({ length: orderLen }, () => (rnd(12) === 0 ? 'x' : keys[rnd(caseCount)]));
      const body = written.map((k) => {
        const roll = rnd(40);
        const pre = `        trace.push("c${k}");\n`;
        if (roll === 0) return `      case "${k}":\n${pre}`; // 贯穿
        if (roll === 1) return `      case "${k}":\n${pre}        break;`;
        if (roll === 2) return `      case "${k}":\n${pre}        return trace.join(",") + "R";`;
        if (roll === 3) return `      case "${k}":\n${pre}        throw new Error("T" + trace.join(","));`;
        if (roll === 4) return `      case "${k}":\n${pre}        if (trace.length > 2) continue;\n        trace.push("x");\n        continue;`;
        if (roll === 5) return `      case "${k}":\n${pre}        order[index] = "${keys[0]}";\n        continue;`;
        return `      case "${k}":\n${pre}        continue;`;
      }).join('\n');
      const src = dispatcher(JSON.stringify(order.join('|')), body, { start: rnd(4) === 0 ? 1 : 0 });
      const r = unflatten(src);
      expect(run(r.code), src).toBe(run(src));
      if (r.applied.length > 0) {
        appliedCount++;
        expect(r.code).not.toMatch(/switch/);
      }
      for (const x of r.rejected) codes.set(x.code, (codes.get(x.code) || 0) + 1);
    }
    // 大多数程序是标准形态，应当展开；反例形态也要出现
    console.log('fuzz applied', appliedCount, JSON.stringify([...codes]));
    expect(appliedCount).toBeGreaterThan(150);
    expect(codes.get('fallthrough') ?? 0).toBeGreaterThan(0);
    expect(codes.get('case-repeated') ?? 0).toBeGreaterThan(0);
    expect(codes.get('order-rewritten') ?? 0).toBeGreaterThan(0);
    expect(codes.get('jump-unknown') ?? 0).toBeGreaterThan(0);
  }, 60000);
});
