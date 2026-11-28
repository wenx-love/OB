// Independent review of I2 rule 1 (callee identity). These are deliberately
// negative tests: a call site that can point away from the captured function
// (or can skip the wrapper's observable work) must not be accepted.
//
// Run: npx vitest run test/callee-identity-review.test.ts
import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { resolveCalleeIdentity } from '../src/core/callee-identity.js';
import { validateCaptures } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { drive } from './helpers/capture-driver.js';

const traverse = ((traverseModule as any).default ?? traverseModule) as typeof traverseModule;

function aliasCall(code: string, callText: string, fnName = 'dec') {
  const ast = parse(code, { sourceType: 'script' });
  let fn: NodePath<t.Function> | null = null;
  let call: NodePath<t.CallExpression> | null = null;
  traverse(ast, {
    FunctionDeclaration(p) {
      if (p.node.id?.name === fnName) fn = p as NodePath<t.Function>;
    },
    CallExpression(p) {
      if (!call && code.slice(p.node.start ?? 0, p.node.end ?? 0) === callText) {
        call = p as NodePath<t.CallExpression>;
      }
    },
  });
  if (!fn || !call) throw new Error('fixture not found: ' + callText);
  return { fn: fn as NodePath<t.Function>, call: call as NodePath<t.CallExpression> };
}

function wrapperCall(body: string) {
  const code = [
    'function sideEffect() {}',
    'function other(a, b) { return "other"; }',
    'function R(a, b) {',
    '  ' + body,
    '  return R = function (i, k) { return i + k; }, R(a, b);',
    '}',
    'function biz() { return R(1, 2); }',
  ].join('\n');
  const ast = parse(code, { sourceType: 'script' });
  let fn: NodePath<t.Function> | null = null;
  let call: NodePath<t.CallExpression> | null = null;
  traverse(ast, {
    FunctionExpression(p) {
      if (!fn && p.parentPath.isAssignmentExpression() && t.isIdentifier(p.parentPath.node.left, { name: 'R' })) {
        fn = p as NodePath<t.Function>;
      }
    },
    CallExpression(p) {
      if (!call && code.slice(p.node.start ?? 0, p.node.end ?? 0) === 'R(1, 2)') {
        call = p as NodePath<t.CallExpression>;
      }
    },
  });
  if (!fn || !call) throw new Error('wrapper fixture not found');
  return { fn: fn as NodePath<t.Function>, call: call as NodePath<t.CallExpression> };
}

async function dry(source: string) {
  const d = await drive(source, { wrap: ['dec'] });
  const report = validateCaptures(d.captures, [d.script]);
  return dryRunReplacements(report, [d.script]);
}

const ARR = `var _arr = ['alpha', 'beta'];`;
const DEC = 'function dec(i) { return _arr[i]; }';
const OTHER = 'function other(i) { return "other" + i; }';

describe('I2 rule 1 independent review: alias chains', () => {
  it('safe local const alias is accepted', () => {
    const { fn, call } = aliasCall(`${DEC}\nfunction run() { const a = dec; a(1); }`, 'a(1)');
    expect(resolveCalleeIdentity(call, fn)).toEqual({ ok: true, via: 'alias', chain: ['a', 'dec'] });
  });

  it('safe let alias chain is accepted', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run() { let a = dec; let b = a; b(1); }`,
      'b(1)',
    );
    expect(resolveCalleeIdentity(call, fn)).toEqual({ ok: true, via: 'alias', chain: ['b', 'a', 'dec'] });
  });

  it('block-scoped shadow is rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run() { var a = dec; { let a = function (i) { return "x"; }; a(1); } }`,
      'a(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('destructuring alias is rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run() { var [a] = [dec]; a(1); }`,
      'a(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('arguments-derived alias is rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run(a) { var b = a; b(1); }`,
      'b(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('late assignment by a closure is rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run() { var a = dec; function f() { a = function (i) { return "x"; }; } f(); a(1); }`,
      'a(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('with-shielded local alias must be rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\n${OTHER}\nfunction run() { var a = dec; with ({ a: other }) { a(1); } }`,
      'a(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('eval-reassigned local alias must be rejected', () => {
    const { fn, call } = aliasCall(
      `${DEC}\nfunction run() { var a = dec; eval("a = function (i) { return 'x' + i; }"); a(1); }`,
      'a(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('runtime with-shadowing: capture takes the empty branch, replacement must still be rejected', async () => {
    const source = `${ARR}\n${DEC}\n${OTHER}\nfunction run(flag) { var a = dec; with (flag ? { a: other } : {}) { a(1); a(1); } }`;
    const result = await dry(source);
    expect(result.candidates).toEqual([]);
  });

  it('runtime eval-reassignment: capture takes the non-reassigning branch, replacement must still be rejected', async () => {
    const source = `${ARR}\n${DEC}\n${OTHER}\nfunction run(flag) { var a = dec; if (flag) eval("a = function (i) { return 'other' + i; }"); a(1); a(1); }`;
    const result = await dry(source);
    expect(result.candidates).toEqual([]);
  });

  it('single observation with-shadowing: capture takes the empty branch, replacement must still be rejected', async () => {
    const source = `${ARR}\n${DEC}\n${OTHER}\nfunction run(flag) { var a = dec; with (flag ? { a: other } : {}) { a(1); } }`;
    const result = await dry(source);
    expect(result.candidates).toEqual([]);
  });

  it('single observation eval-reassignment: capture takes the non-reassigning branch, replacement must still be rejected', async () => {
    const source = `${ARR}\n${DEC}\n${OTHER}\nfunction run(flag) { var a = dec; if (flag) eval("a = function (i) { return 'other' + i; }"); a(1); }`;
    const result = await dry(source);
    expect(result.candidates).toEqual([]);
  });
});

describe('I2 rule 1 independent review: self-replacing wrappers', () => {
  it('observable side effect before delegation is rejected', () => {
    const { fn, call } = wrapperCall('sideEffect();');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('an early return that bypasses the delegated call is rejected', () => {
    const { fn, call } = wrapperCall('if (a) return other(a, b);');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('parameter mutation through arguments before delegation is rejected', () => {
    const { fn, call } = wrapperCall('arguments[0] = 99;');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('parameter mutation through eval before delegation is rejected', () => {
    const { fn, call } = wrapperCall('eval("a = 99");');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('duplicate var R declaration is rejected', () => {
    const { fn, call } = wrapperCall('var R;');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('parameter mutation in a nested closure before delegation is rejected', () => {
    const { fn, call } = wrapperCall('function h() { a = 99; } h();');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('a pure wrapper remains accepted', () => {
    const { fn, call } = wrapperCall('var x = 1;');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });
});
