// Independent N-row examples for fixed while/switch expansion.
//
// The expected result is computed from the original source first; the restored
// view must preserve it. These are review fixtures only (no src/ changes).
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';
import type { ValidationScript } from '../src/core/capture-validation.js';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { controlFlowRecovery } from '../src/core/transforms/index.js';

function makeScript(source: string): ValidationScript {
  return { scriptId: 'n-review', source, url: 'http://test/control-flow-review.js', startLine: 0, startColumn: 0 };
}

function run(code: string): string {
  return vm.runInNewContext(code, {}) as string;
}

async function restore(source: string) {
  return buildRestoredView(makeScript(source), null);
}

function transformDirect(source: string): string {
  const ast = parseCode(source);
  controlFlowRecovery(ast);
  return generateCode(ast);
}

function switchProgram(orderLiteral: string): string {
  return [
    '(function () {',
    '  var trace = [];',
    `  var order = ${orderLiteral}.split("|");`,
    '  var index = 0;',
    '  while (true) {',
    '    switch (order[index++]) {',
    '      case "0":',
    '        trace.push("case0");',
    '        continue;',
    '      case "1":',
    '        trace.push("case1");',
    '        continue;',
    '      case "2":',
    '        trace.push("case2");',
    '        continue;',
    '    }',
    '    break;',
    '  }',
    '  return trace.join(",");',
    '})()',
  ].join('\n');
}

describe('N-row independent examples: fixed while/switch', () => {
  it('expands a 2|0|1 dispatcher while preserving the original trace', async () => {
    const source = switchProgram('"2|0|1"');
    const expected = 'case2,case0,case1';
    expect(run(source)).toBe(expected);

    const view = await restore(source);
    expect(run(view.code)).toBe(expected);
    expect(view.code).not.toMatch(/switch\s*\(/);
    expect(view.code).not.toContain('split');
  });

  it('keeps the original structure when the order table is rewritten at runtime', async () => {
    const source = switchProgram('"2|0|1"').replace(
      'var index = 0;',
      'order[0] = "0";\n  var index = 0;',
    );
    const expected = 'case0,case0,case1';
    expect(run(source)).toBe(expected);

    const view = await restore(source);
    expect(view.code).toMatch(/switch\s*\(/);
    expect(run(view.code)).toBe(expected);
  });

  it('keeps the original structure when one case falls through to the next', async () => {
    const source = switchProgram('"0|1"').replace(
      'trace.push("case0");\n        continue;',
      'trace.push("case0");',
    );
    const expected = 'case0,case1,case1';
    expect(run(source)).toBe(expected);

    const view = await restore(source);
    expect(view.code).toMatch(/switch\s*\(/);
    expect(run(view.code)).toBe(expected);
  });
});

describe('N-row candidate transform: unsafe shapes must stay unexpanded', () => {
  it('does not expand a runtime-mutated order table', () => {
    const source = switchProgram('"2|0|1"').replace(
      'var index = 0;',
      'order[0] = "0";\n  var index = 0;',
    );
    const expected = 'case0,case0,case1';
    expect(run(source)).toBe(expected);

    const output = transformDirect(source);
    expect(run(output)).toBe(expected);
    expect(output).toMatch(/switch\s*\(/);
  });

  it('does not expand a falling-through case', () => {
    const source = switchProgram('"0|1"').replace(
      'trace.push("case0");\n        continue;',
      'trace.push("case0");',
    );
    const expected = 'case0,case1,case1';
    expect(run(source)).toBe(expected);

    const output = transformDirect(source);
    expect(run(output)).toBe(expected);
    expect(output).toMatch(/switch\s*\(/);
  });
});
