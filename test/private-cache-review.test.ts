// Independent review of the e4115d6 private-cache proof.
//
// Run: npx vitest run test/private-cache-review.test.ts
// These are review artifacts. They do not modify src/.
import { describe, expect, it } from 'vitest';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parseCode } from '../src/core/parser.js';
import { analyzeFunctionFeatures } from '../src/core/function-features.js';
import { applyPrivateCache } from '../src/core/private-cache.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;

interface Shape {
  extraF?: string;
  tail?: string;
  calls?: string;
  extraTop?: string;
  key?: string;
}

function fixture(s: Shape = {}): string {
  return [
    'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
    'function R(c, b) {',
    '  var arr = getArr();',
    '  return R = function (i, k) {',
    '    i = i - 0;',
    '    var x = arr[i];',
    '    if (R.ready === undefined) { c = arguments; R.ready = true; }',
    `    ${s.extraF ?? ''}`,
    `    var e = arr[0], key = ${s.key ?? 'i + e'}, hit = c[key];`,
    `    ${s.tail ?? 'return !hit ? (x = x + k, c[key] = x) : x = hit, x;'}`,
    '  }, R(c, b);',
    '}',
    `function biz() { var al = R; return ${s.calls ?? 'al(1, "k1") + al(2, "k2") + R(3, "k3")'}; }`,
    s.extraTop ?? '',
  ].join('\n');
}

function analyze(code: string) {
  const ast = parseCode(code);
  let fn: NodePath<t.Function> | null = null;
  traverse(ast, {
    FunctionExpression(p) {
      if (!fn && p.parentPath.isAssignmentExpression() && t.isIdentifier(p.parentPath.node.left, { name: 'R' })) {
        fn = p as NodePath<t.Function>;
      }
    },
  });
  if (!fn) throw new Error('fixture not found');
  const before = analyzeFunctionFeatures(fn);
  const after = applyPrivateCache(fn, before) as any;
  const blocked = (x: any) => x.blocking.filter((f: any) => f.category === 'outer-state-write').length;
  return { before: blocked(before), after: blocked(after), proofs: after.privateCaches ?? [] };
}

const reasons = (r: ReturnType<typeof analyze>) => r.proofs.map((p: any) => p.reason ?? 'ok').join(' | ');

describe('e4115d6 private-cache proof bypasses', () => {
  it('keeps the ordinary i + e key proof', () => {
    const r = analyze(fixture());
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBe(0);
    expect(r.proofs[0]).toMatchObject({ ok: true, keyParam: 'i' });
  });

  it('key is not injective when A[0] is mutated by a called script function', () => {
    const r = analyze(fixture({
      extraF: 'mutate(arr);',
      calls: 'al(1, "k") + al(10, "k")',
      extraTop: 'var seen = 0; function mutate(a) { if (seen++) a[0] = ""; else a[0] = "0"; }',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a cache hit can return a value different from the cached value', () => {
    const r = analyze(fixture({
      tail: 'return !hit ? (x = x + k, c[key] = x) : (x = hit, x = x + k), x;',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
  });

  it('a cache miss can store X and then return a different value', () => {
    const r = analyze(fixture({
      tail: 'return !hit ? (x = x + k, c[key] = x, x = x + 1) : (x = hit), x;',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
  });

  it('eval can reassign a call alias before a literal-argument call', () => {
    const r = analyze(fixture({
      calls: '(() => { var al = R; eval("al = function () { return \\"other\\"; }"); return al(1, "k1") + al(2, "k2"); })()',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('eval can call an alias after reassigning it', () => {
    const r = analyze(fixture({
      calls: '(() => { var al = R; eval("al = function () { return 1; }; al(1, \\"k1\\"); al(2, \\"k2\\")"); return 0; })()',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('with can shield a call alias from the root binding', () => {
    const r = analyze(fixture({
      calls: '(() => { var al = R; with ({ al: function () { return "other"; } }) { return al(1, "k1") + al(2, "k2"); } })()',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('array destructuring assignment can mutate A[0] without being seen as a property write', () => {
    const r = analyze(fixture({
      extraF: '[arr[0]] = ["z"];',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a helper can return a different array than the literal array used for the proof', () => {
    const code = fixture({ extraTop: 'var evil = { get 0() { return "s0"; } };' }).replace(
      'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
      'function getArr() { var unused = ["safe0", "safe1", "safe2", "safe3"]; return evil; }',
    );
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('an array element variable can be rewritten before the array literal is created', () => {
    const code = fixture().replace(
      'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
      'function getArr() { var x = "a"; x = "b"; return [x]; }',
    );
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a function parameter shadow inside eval can call an alias without being detected', () => {
    const r = analyze(fixture({
      calls: '(() => { var al = R; eval("(function (al) { return al(1, \\"k\\"); })(function () { return 2; })"); return 0; })()',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('arguments can rewrite the key parameter and collapse two keys', () => {
    const r = analyze(fixture({
      extraF: 'arguments[0] = 99;',
      calls: 'al(1, "k") + al(2, "k")',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a helper with an earlier return can return an array different from the last literal array', () => {
    const code = fixture().replace(
      'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
      'function getArr() { return ["bad0", "bad1", "bad2", "bad3"]; return ["s0", "s1", "s2", "s3"]; }',
    );
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('an optional call can occur before the element variable declaration', () => {
    const code = fixture().replace(
      'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
      'function getArr() { return [x]; }\ngetArr?.();\nvar x = "a";',
    );
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('arguments as the cache object with a numeric key aliases a parameter', () => {
    const r = analyze(fixture({
      key: 'i',
      calls: 'al(0, "k") + al(1, "k2")',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('an empty string suffix makes a numeric arguments index', () => {
    const r = analyze(fixture({
      key: 'i + ""',
      calls: 'al(0, "k") + al(1, "k2")',
    }));
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a string prefix before P can spell an arguments index', () => {
    const code = fixture({
      key: '"1" + i',
      calls: 'al(0, "key", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "hit10")',
    })
      .replace('function R(c, b) {', 'function R(c, b, p1, p2, p3, p4, p5, p6, p7, p8, p9) {')
      .replace('}, R(c, b);', '}, R(c, b, p1, p2, p3, p4, p5, p6, p7, p8, p9);');
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('an array string element can spell an arguments index with P', () => {
    const code = fixture({
      key: 'i + e',
      calls: 'al(1, "key", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "hit11")',
    })
      .replace('function getArr() { return ["s0", "s1", "s2", "s3"]; }', 'function getArr() { return ["1", "s1", "s2", "s3"]; }')
      .replace('function R(c, b) {', 'function R(c, b, p1, p2, p3, p4, p5, p6, p7, p8, p9, p10) {')
      .replace('}, R(c, b);', '}, R(c, b, p1, p2, p3, p4, p5, p6, p7, p8, p9, p10);');
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });

  it('a self-replacing helper inner parameter shadows the returned array', () => {
    const code = fixture().replace(
      'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
      'function getArr() { var x = ["s0", "s1", "s2", "s3"]; getArr = function (x) { return x; }; return getArr(); }',
    );
    const r = analyze(code);
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBeGreaterThan(0);
    expect(r.proofs.every((p: any) => !p.ok)).toBe(true);
  });
});
