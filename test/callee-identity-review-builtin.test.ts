// Independent review of the e4115d6 built-in-object patch check.
//
// Run: npx vitest run test/callee-identity-review-builtin.test.ts
// These are review artifacts. They do not modify src/.
import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { resolveCalleeIdentity } from '../src/core/callee-identity.js';

const traverse = ((traverseModule as any).default ?? traverseModule) as typeof traverseModule;

function withHelper(prefix: string) {
  const code = [
    prefix,
    'function getArr() { return [1].concat([2]); }',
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
  if (!fn || !call) throw new Error('fixture not found');
  return resolveCalleeIdentity(call, fn as NodePath<t.Function>);
}

describe('e4115d6 built-in patch check', () => {
  it('rejects a direct Array.prototype.concat patch', () => {
    expect(withHelper('Array.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects an aliased Array.prototype.concat patch', () => {
    expect(withHelper('const A = Array; A.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a literal-eval Array.prototype.concat patch', () => {
    expect(withHelper('eval("Array.prototype.concat = function () { return this; }");').ok).toBe(false);
  });

  it('rejects an aliased Object.defineProperty patch', () => {
    expect(withHelper('const d = Object.defineProperty; d(Array.prototype, "concat", { value: function () { return this; } });').ok).toBe(false);
  });

  it('rejects this.Array used as an alias', () => {
    expect(withHelper('const A = this.Array; A.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a nested window.Array alias', () => {
    expect(withHelper('const A = window.window.Array; A.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a sequence-based globalThis.Array alias', () => {
    expect(withHelper('const A = (0, globalThis).Array; A.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a window object alias used to reach Array', () => {
    expect(withHelper('const g = window; g.Array.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a top-level this object alias used to reach Array', () => {
    expect(withHelper('const g = this; g.Array.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects a globalThis object alias used to reach Array', () => {
    expect(withHelper('const g = globalThis; g.Array.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects this in a normal function called with the global receiver', () => {
    expect(withHelper('function f() { const g = this; g.Array.prototype.concat = function () { return this; }; } f();').ok).toBe(false);
  });

  it('rejects an optional-member global Array alias', () => {
    expect(withHelper('const A = window?.Array; A.prototype.concat = function () { return this; };').ok).toBe(false);
  });

  it('rejects replacing the global Array property with Object.defineProperty', () => {
    expect(withHelper('Object.defineProperty(window, "Array", { value: function () {} });').ok).toBe(false);
  });

  it('rejects replacing the global Array property with Object.assign', () => {
    expect(withHelper('Object.assign(window, { Array: function () {} });').ok).toBe(false);
  });

  it('rejects replacing the global Array property with Reflect.set', () => {
    expect(withHelper('Reflect.set(window, "Array", function () {});').ok).toBe(false);
  });

  it('rejects calling Object.defineProperty through Function.prototype.call', () => {
    expect(withHelper('Object.defineProperty.call(null, window, "Array", { value: function () {} });').ok).toBe(false);
  });

  it('rejects calling Reflect.set through Function.prototype.call', () => {
    expect(withHelper('Reflect.set.call(null, window, "Array", function () {});').ok).toBe(false);
  });

  it('rejects binding Object.defineProperty before calling it', () => {
    expect(withHelper('Object.defineProperty.bind(null)(window, "Array", { value: function () {} });').ok).toBe(false);
  });

  it('rejects calling Object.defineProperty through Function.prototype.apply', () => {
    expect(withHelper('Object.defineProperty.apply(null, [window, "Array", { value: function () {} }]);').ok).toBe(false);
  });

  it('rejects calling Reflect.set through Function.prototype.apply', () => {
    expect(withHelper('Reflect.set.apply(null, [window, "Array", function () {}]);').ok).toBe(false);
  });
});
