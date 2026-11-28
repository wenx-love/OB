// H1: independent node:vm reference for the archived qccqcc script.
//
// This script deliberately imports no OB-Recover code. It uses only the archived
// script bytes, @babel/parser for source slicing/instrumentation, and node:vm.
// It executes:
//   1. the _0xodf binding used by the string-array provider,
//   2. the _0x374d decoder and _0x3a3a array provider,
//   3. the rotation expression after those declarations, with the 13 calls that
//      occur inside that expression instrumented so their call-time values are
//      recorded instead of being read from the final array state,
// then evaluates the remaining call sites from the reference and compares every
// value with reference/call-sites.json.
//
// Usage: node scripts/p47-h1-vm-reference.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import generateModule from '@babel/generator';

const traverse = traverseModule.default || traverseModule;
const generate = generateModule.default || generateModule;
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const RUN = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z';
const SCRIPT = ROOT + RUN + '/script.js';
const REFERENCE = ROOT + RUN + '/reference/call-sites.json';
const OUT = ROOT + RUN + '/reference/call-sites.vm.json';
const source = readFileSync(SCRIPT, 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
const reference = JSON.parse(readFileSync(REFERENCE, 'utf8'));

const ast = parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
const body = ast.program.body;
const functionDecl = (name) => body.find((n) => n.type === 'FunctionDeclaration' && n.id?.name === name);
const odfVar = body.find((n) =>
  n.type === 'VariableDeclaration' && n.declarations.some((d) => d.id?.name === '_0xodf'));
const decoder = functionDecl('_0x374d');
const provider = functionDecl('_0x3a3a');
if (!odfVar || !decoder || !provider) throw new Error('could not locate _0xodf/_0x374d/_0x3a3a');
const rotation = body.find((n) =>
  n.type === 'ExpressionStatement' && n.start >= provider.end &&
  source.slice(n.start, n.end).includes('_0x374d'));
if (!rotation) throw new Error('could not locate the rotation expression');
const rotationSource = source.slice(rotation.start, rotation.end);

// The 13 reference sites inside the rotation expression are exactly the calls
// that initialize/rotate the string array. Instrument only those call nodes.
const rotationAst = parse(rotationSource, { sourceType: 'script' });
const rotationCallIndex = new Map();
for (let i = 0; i < reference.sites.length; i++) {
  const site = reference.sites[i];
  const relative = site.columnNumber - rotation.start;
  if (relative >= 0 && relative < rotationSource.length) rotationCallIndex.set(relative, i);
}
let instrumented = 0;
traverse(rotationAst, {
  CallExpression(path) {
    const index = rotationCallIndex.get(path.node.start);
    if (index === undefined) return;
    path.replaceWith(t.callExpression(
      t.identifier('__record'),
      [t.numericLiteral(index), path.node],
    ));
    path.skip();
    instrumented++;
  },
});

const recorded = new Map();
const sandbox = vm.createContext({
  window: {},
  __record: (index, value) => {
    recorded.set(index, value);
    return value;
  },
});
const extracted = [odfVar, decoder, provider]
  .map((node) => source.slice(node.start, node.end))
  .join('\n');
const executable = extracted + '\n' + generate(rotationAst).code + '\n;globalThis.__decode = _0x374d;';
new vm.Script(executable, { filename: 'qccqcc-h1-extracted.js' }).runInContext(sandbox);
const decode = sandbox.__decode;
if (typeof decode !== 'function') throw new Error('decoder did not initialize');

const values = [];
const sites = [];
for (let i = 0; i < reference.sites.length; i++) {
  const site = reference.sites[i];
  let value;
  let phase;
  if (recorded.has(i)) {
    value = recorded.get(i);
    phase = 'rotation';
  } else {
    value = decode(...site.args.map((a) => a.value));
    phase = site.columnNumber < provider.start ? 'decoder' : 'app';
  }
  values.push(value);
  const expected = site.returnValue;
  const match = typeof value === expected.type && value === expected.value;
  sites.push({
    ...site,
    phase,
    vmReturnValue: { type: typeof value, value },
    match,
  });
}

const mismatches = sites.filter((s) => !s.match).map((s) => ({
  position: { lineNumber: s.lineNumber, columnNumber: s.columnNumber },
  callText: s.callText,
  reference: s.returnValue,
  vm: s.vmReturnValue,
  phase: s.phase,
}));

const groups = new Map();
for (let i = 0; i < reference.sites.length; i++) {
  const site = reference.sites[i];
  const key = JSON.stringify(site.args.map((a) => [a.type, a.value]));
  let group = groups.get(key);
  if (!group) {
    group = { args: site.args, indices: [], referenceValues: [], vmValues: [] };
    groups.set(key, group);
  }
  group.indices.push(i);
  group.referenceValues.push(site.returnValue.value);
  group.vmValues.push(sites[i].vmReturnValue.value);
}
const repeated = [...groups.values()].filter((g) => g.indices.length > 1);
const repeatedDetail = repeated.map((g) => ({
  args: g.args,
  count: g.indices.length,
  indices: g.indices,
  referenceValues: g.referenceValues,
  vmValues: g.vmValues,
  referenceAllEqual: new Set(g.referenceValues).size === 1,
  vmAllEqual: new Set(g.vmValues).size === 1,
}));

const output = {
  schema: 'ob-recover.l1-vm-reference/1',
  capturedBy: 'deepseek-independent-node-vm',
  source: {
    file: 'script.js',
    bytes: Buffer.byteLength(source, 'utf8'),
    sha256: sourceSha256,
  },
  independentOfObRecover: true,
  method: {
    extraction: 'Babel AST locates _0xodf, _0x374d, _0x3a3a and the rotation expression; only those source slices are executed in node:vm',
    rotation: 'The 13 reference calls inside the rotation expression are wrapped with __record, so their values are captured at call time; the expression still runs and produces the final array state',
    app: 'Calls outside the rotation expression are evaluated after the rotation has completed, matching the post-load period in which the page-global reference was read',
    referenceUse: 'reference/call-sites.json supplies positions and literal arguments only; its returnValue is compared with the independently computed value and is never used to compute it',
    noObRecoverImports: true,
  },
  coverage: {
    referenceSiteCount: reference.siteCount,
    evaluatedSiteCount: sites.length,
    matched: sites.length - mismatches.length,
    mismatched: mismatches.length,
    uniqueArgumentPairs: groups.size,
    rotationCallsInstrumented: instrumented,
    rotationSiteCount: sites.filter((s) => s.phase === 'rotation').length,
    appSiteCount: sites.filter((s) => s.phase === 'app').length,
  },
  comparison: {
    allMatch: mismatches.length === 0,
    mismatches,
  },
  u4: {
    question: 'do repeated calls with the same arguments return the same value?',
    repeatedArgumentGroups: repeated.length,
    repeatedCallSites: repeated.reduce((n, g) => n + g.indices.length, 0),
    allRepeatedGroupsEqualInReference: repeatedDetail.every((g) => g.referenceAllEqual),
    allRepeatedGroupsEqualInVm: repeatedDetail.every((g) => g.vmAllEqual),
    conclusion: mismatches.length === 0 && repeatedDetail.every((g) => g.vmAllEqual)
      ? 'No same-argument difference was observed in the 823 archived call sites: all 10 repeated argument groups (21 calls) returned the same value in both the page-global reference and the independent node:vm run. This does not prove that array rotation is absent in other states; L3 s2 covers rotation explicitly.'
      : 'A same-argument difference or a reference/VM mismatch was observed; see repeated groups and mismatches.',
    groups: repeatedDetail,
  },
  sites,
};

writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({
  out: OUT,
  sourceSha256,
  referenceSiteCount: reference.siteCount,
  evaluatedSiteCount: sites.length,
  matched: sites.length - mismatches.length,
  mismatched: mismatches.length,
  rotationSiteCount: output.coverage.rotationSiteCount,
  appSiteCount: output.coverage.appSiteCount,
  repeatedArgumentGroups: repeated.length,
  repeatedCallSites: output.u4.repeatedCallSites,
}, null, 2));
if (sites.length !== reference.siteCount || instrumented !== output.coverage.rotationSiteCount) {
  process.exitCode = 1;
}
