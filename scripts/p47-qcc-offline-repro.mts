// I1：在不访问网站的前提下，用 qccqcc 归档脚本复现 L1 的两个产品原因（PHASE4.7-L1-VALIDATION-INVESTIGATION 7.2、7.3）。
// Usage: npx tsx scripts/p47-qcc-offline-repro.mts
import { readFileSync } from 'node:fs';
import _traverse from '@babel/traverse';
import { parseCode } from '../src/core/parser.ts';
import { discoverDecoders } from '../src/core/decoder-discovery.ts';
import { computeCapturePlan } from '../src/core/capture-plan.ts';
import { analyzeFunctionFeatures } from '../src/core/function-features.ts';
import { resolveCalleeIdentity } from '../src/core/callee-identity.ts';
import { findCallPathsAt, findFunctionPathsByEntry } from '../src/core/ast-locate.ts';
const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;

const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/';
const source = readFileSync(DIR + 'script.js', 'utf8');
const ref = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8'));
const ast = parseCode(source);

const disc = discoverDecoders(source, '12', 'qcc.js');
const cands = disc.candidates.map((c) => ({
  name: c.name, kind: c.kind, start: c.location.start, confidence: c.confidence, callCount: c.callCount,
  plan: (() => { const p = computeCapturePlan(source, c.location.start, ast); return p.supported ? { entry: p.entry, returns: p.returns.length } : { unsupported: p.reason }; })(),
}));

// 所有名为 _0x374d 或赋给 _0x374d 的函数节点，以及它们的静态特征
const fns: any[] = [];
traverse(ast, {
  Function(path) {
    const n: any = path.node;
    const parent: any = path.parent;
    const named = n.id?.name === '_0x374d' || (parent.type === 'AssignmentExpression' && parent.left?.name === '_0x374d');
    if (!named) return;
    const f = analyzeFunctionFeatures(path as any);
    fns.push({ start: n.start, bodyStart: n.body.start, form: n.type + (parent.type === 'AssignmentExpression' ? ' (assigned to _0x374d)' : ''),
      blocking: f.blocking.map((b) => `${b.category}@${b.line - 1}:${b.column}`), notes: f.notes.map((b) => `${b.category}@${b.line - 1}:${b.column}`) });
  },
});

// 参考调用点的被调用者：是哪些名字，这些名字在定义处被赋的是什么
const callees = new Map<string, number>();
for (const s of ref.sites) callees.set(s.callee, (callees.get(s.callee) ?? 0) + 1);
const aliasInits = new Map<string, Set<string>>();
traverse(ast, {
  VariableDeclarator(path) {
    const id: any = path.node.id; const init: any = path.node.init;
    if (id?.type === 'Identifier' && callees.has(id.name) && init?.type === 'Identifier') {
      if (!aliasInits.has(id.name)) aliasInits.set(id.name, new Set());
      aliasInits.get(id.name)!.add(init.name);
    }
  },
});
// 解析别名链到根
const resolve = (name: string, seen = new Set<string>()): string[] => {
  if (name === '_0x374d') return ['_0x374d'];
  if (seen.has(name)) return ['(cycle)'];
  seen.add(name);
  const inits = aliasInits.get(name);
  if (!inits) return ['(unresolved:' + name + ')'];
  return [...inits].flatMap((i) => resolve(i, seen));
};
const roots = new Map<string, number>();
for (const [callee, n] of callees) for (const r of new Set(resolve(callee))) roots.set(r, (roots.get(r) ?? 0) + n);

// 直接调用 _0x374d 的位置（不经别名）
const direct: string[] = [];
traverse(ast, { CallExpression(path) { const c: any = path.node.callee; if (c.type === 'Identifier' && c.name === '_0x374d') direct.push(`${path.node.loc!.start.line - 1}:${path.node.loc!.start.column}`); } });

// I2：823 个参考调用点的被调用者身份（捕获目标为内层 0:368 或外层 0:299）
const identityFor = (entry: { lineNumber: number; columnNumber: number }) => {
  const fn = findFunctionPathsByEntry(ast, entry);
  if (fn.length !== 1) return { error: 'function not unique' };
  const tally: Record<string, number> = {};
  for (const site of ref.sites) {
    const hits = findCallPathsAt(ast, site);
    const k = hits.length !== 1 ? 'call-not-unique' : hits[0].kind !== 'call-start' ? 'not-call-start' : (() => { const r = resolveCalleeIdentity(hits[0].path, fn[0]); return r.ok ? 'ok:' + r.via : 'reject:' + r.code; })();
    tally[k] = (tally[k] ?? 0) + 1;
  }
  return tally;
};
const calleeIdentity = { inner_0_368: identityFor({ lineNumber: 0, columnNumber: 368 }), outer_0_299: identityFor({ lineNumber: 0, columnNumber: 299 }) };

console.log(JSON.stringify({
  calleeIdentity,
  sha256Prefix: 'cc7a8127', bytes: Buffer.byteLength(source),
  candidates: cands.filter((c) => /374d|3a3a/.test(String(c.name))),
  otherCandidates: cands.filter((c) => !/374d|3a3a/.test(String(c.name))).map((c) => c.name + '@' + c.start + '/' + c.confidence),
  decoderFunctionNodes: fns,
  directCallsOf_0x374d: direct,
  referenceSites: ref.sites.length, referenceCallees: callees.size,
  referenceCalleesResolveTo: Object.fromEntries(roots),
}, null, 1));
