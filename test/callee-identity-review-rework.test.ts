// Independent review of the 096c476 I2 rule 1 rework.
//
// Run: npx vitest run test/callee-identity-review-rework.test.ts
// These tests are review artifacts. They do not modify src/.
import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { resolveCalleeIdentity } from '../src/core/callee-identity.js';

const traverse = ((traverseModule as any).default ?? traverseModule) as typeof traverseModule;

function locateAlias(code: string, callText = 'a(1)', fnName = 'dec') {
  const ast = parse(code, { sourceType: 'script' });
  let fn: NodePath<t.Function> | null = null;
  let call: NodePath<t.CallExpression> | null = null;
  traverse(ast, {
    FunctionDeclaration(p) {
      if (!fn && p.node.id?.name === fnName) fn = p as NodePath<t.Function>;
    },
    CallExpression(p) {
      if (!call && code.slice(p.node.start ?? 0, p.node.end ?? 0) === callText) {
        call = p as NodePath<t.CallExpression>;
      }
    },
  });
  if (!fn || !call) throw new Error('alias fixture not found: ' + callText);
  return { fn: fn as NodePath<t.Function>, call: call as NodePath<t.CallExpression> };
}

function locateWrapper(helperBody: string) {
  const code = [
    'function getArr() {',
    '  ' + helperBody,
    '}',
    'function R(a, b) {',
    '  var arr = getArr();',
    '  return R = function (i, k) { return arr[i]; }, R(a, b);',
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

const DEC = `function dec(i) { return ['alpha', 'beta'][i]; }`;

describe('096c476 dynamic-scope checks', () => {
  it('with around the alias initializer is rejected', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { with ({}) { var a = dec; } a(1); }`,
    );
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('with around the call reference is rejected', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { var a = dec; with ({}) { a(1); } }`,
    );
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('literal eval that writes the alias is rejected', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { var a = dec; eval("a = function () {}"); a(1); }`,
    );
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('unreadable eval in the same function is rejected', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run(s) { var a = dec; eval(s); a(1); }`,
    );
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('Annex B block function declaration with the alias name is rejected', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { var a = dec; { function a(i) { return "x"; } } a(1); }`,
    );
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-alias-reassigned' });
  });

  it('known limitation: an unreadable eval in another function does not invalidate a local alias', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction other(s) { return eval(s); }\nfunction run() { var a = dec; a(1); }`,
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });

  it('known limitation: unreadable eval in another function leaves a Program root accepted', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction other(s) { return eval(s); }\nfunction run() { dec(1); }`,
      'dec(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });

  it('known limitation: indirect eval can still mutate a Program root, and this is still accepted', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { dec(1); }\n(0, eval)("dec = function () { return 'x'; }");`,
      'dec(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });

  it('known limitation: a window property assignment can still mutate a Program root, and this is still accepted', () => {
    const { call, fn } = locateAlias(
      `${DEC}\nfunction run() { dec(1); }\nwindow.dec = function () { return 'x'; };`,
      'dec(1)',
    );
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });
});

describe('096c476 self-replacing wrapper prefix whitelist', () => {
  it('rejects a prefix helper with an observable window method call', () => {
    const { call, fn } = locateWrapper('window.sideEffect(); return ["x", "y"];');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('rejects a prefix helper that constructs an external object', () => {
    const { call, fn } = locateWrapper('new SideEffect(); return ["x", "y"];');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('rejects a prefix helper that writes through Object.defineProperty', () => {
    const { call, fn } = locateWrapper('Object.defineProperty(window, "seen", { value: 1 }); return ["x", "y"];');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('rejects a prefix helper that throws before returning', () => {
    const { call, fn } = locateWrapper('throw new Error("boom");');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('rejects a prefix helper that uses with', () => {
    const { call, fn } = locateWrapper('with (window) { return value; }');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('keeps a pure prefix helper accepted', () => {
    const { call, fn } = locateWrapper('return ["x", "y"];');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(true);
  });
});
