// Independent review of the 46992f1 pure-helper whitelist.
//
// Run: npx vitest run test/callee-identity-review-pure-helper.test.ts
// The tests are review artifacts. They do not modify src/.
import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { resolveCalleeIdentity } from '../src/core/callee-identity.js';

const traverse = ((traverseModule as any).default ?? traverseModule) as typeof traverseModule;
const GETTER_OBJECT = `var evil = { get [Symbol.isConcatSpreadable]() { globalThis.sideEffect = 1; return false; } };`;

function wrapperWith(helper: string, programPrefix = '') {
  const code = [
    programPrefix,
    GETTER_OBJECT,
    helper,
    'function R(a, b) {',
    '  var arr = getArr();',
    '  return R = function (i, k) { return arr[i]; }, R(a, b);',
    '}',
    'function biz() { return R(1, 2); }',
  ].filter(Boolean).join('\n');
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
  return resolveCalleeIdentity(call, fn as NodePath<t.Function>);
}

describe('46992f1 pure-helper whitelist bypasses', () => {
  it('rejects .concat of an IIFE result whose Symbol.isConcatSpreadable getter has a side effect', () => {
    const result = wrapperWith('function getArr() { return [1].concat((function () { return evil; })()); }');
    expect(result.ok).toBe(false);
  });

  it('rejects a self-replacing helper whose replacement body uses the same getter through .concat', () => {
    const result = wrapperWith(
      'function getArr() { getArr = function () { return [1].concat((function () { return evil; })()); }; return getArr(); }',
    );
    expect(result.ok).toBe(false);
  });

  it('rejects .concat when Array.prototype.concat is monkey-patched in the source', () => {
    const result = wrapperWith(
      'function getArr() { return [1].concat([2]); }',
      'Array.prototype.concat = function () { globalThis.sideEffect = 1; return this; };',
    );
    expect(result.ok).toBe(false);
  });

  it('keeps a pure array-literal .concat helper accepted', () => {
    const result = wrapperWith('function getArr() { return [1].concat([2]); }');
    expect(result.ok).toBe(true);
  });

  it('keeps a pure IIFE helper accepted', () => {
    const result = wrapperWith('function getArr() { return (function () { return [1]; })(); }');
    expect(result.ok).toBe(true);
  });
});
