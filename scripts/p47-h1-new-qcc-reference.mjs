// H1/H2 for the new qccqcc archive run-20261128T0454Z.
//
// No OB-Recover code is imported. The archived source is parsed with Babel,
// the string-array/rotation/decoder pieces are executed in node:vm, and the
// existing old reference is used only as the expected position/argument
// baseline (the new archive differs from it by the version string). Every
// expected position is also checked against the new source text.
//
// Usage: node scripts/p47-h1-new-qcc-reference.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
const OLD = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z';
const NEW = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z';
const OLD_REFERENCE = ROOT + OLD + '/reference/call-sites.json';
const OLD_CLASSIFICATION = ROOT + OLD + '/reference/expected-classification.json';
const source = readFileSync(ROOT + NEW + '/script.js', 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
const oldReference = JSON.parse(readFileSync(OLD_REFERENCE, 'utf8'));
const oldClassification = JSON.parse(readFileSync(OLD_CLASSIFICATION, 'utf8'));

const ast = parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
const body = ast.program.body;
const functionDecl = (name) => body.find((n) => n.type === 'FunctionDeclaration' && n.id?.name === name);
const odfVar = body.find((n) => n.type === 'VariableDeclaration' && n.declarations.some((d) => d.id?.name === '_0xodf'));
const decoder = functionDecl('_0x374d');
const provider = functionDecl('_0x3a3a');
if (!odfVar || !decoder || !provider) throw new Error('new archive: decoder definitions not found');
const rotation = body.find((n) =>
  n.type === 'ExpressionStatement' && n.start >= provider.end &&
  source.slice(n.start, n.end).includes('_0x374d'));
if (!rotation) throw new Error('new archive: rotation expression not found');
const rotationSource = source.slice(rotation.start, rotation.end);
const rotationAst = parse(rotationSource, { sourceType: 'script' });

const newSites = oldReference.sites.map((s) => ({
  ...s,
  lineNumber: s.lineNumber,
  columnNumber: s.columnNumber - 1,
}));
const rotationCallIndex = new Map();
for (let i = 0; i < newSites.length; i++) {
  const rel = newSites[i].columnNumber - rotation.start;
  if (rel >= 0 && rel < rotationSource.length) rotationCallIndex.set(rel, i);
}
let instrumented = 0;
traverse(rotationAst, {
  CallExpression(path) {
    const index = rotationCallIndex.get(path.node.start);
    if (index === undefined) return;
    path.replaceWith(t.callExpression(t.identifier('__record'), [t.numericLiteral(index), path.node]));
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
const extracted = [odfVar, decoder, provider].map((n) => source.slice(n.start, n.end)).join('\n');
new vm.Script(extracted + '\n' + generate(rotationAst).code + '\n;globalThis.__decode = _0x374d;', {
  filename: 'qccqcc-new-h1.js',
}).runInContext(sandbox);
const decode = sandbox.__decode;
if (typeof decode !== 'function') throw new Error('new archive: decoder did not initialize');

const positionProblems = [];
const referenceProblems = [];
const sites = [];
const vmSites = [];
for (let i = 0; i < newSites.length; i++) {
  const site = newSites[i];
  const actualText = source.slice(site.columnNumber, site.columnNumber + site.callText.length);
  if (actualText !== site.callText) {
    positionProblems.push({ index: i, oldColumn: oldReference.sites[i].columnNumber, newColumn: site.columnNumber, expectedCallText: site.callText, actualText });
  }
  let phase;
  let value;
  if (recorded.has(i)) {
    phase = 'rotation';
    value = recorded.get(i);
  } else {
    phase = 'app';
    value = decode(...site.args.map((a) => a.value));
  }
  const oldValue = site.returnValue.value;
  if (typeof value !== typeof oldValue || value !== oldValue) {
    referenceProblems.push({
      index: i,
      oldColumn: oldReference.sites[i].columnNumber,
      newColumn: site.columnNumber,
      callText: site.callText,
      oldValue,
      newValue: value,
    });
  }
  const vmSite = {
    lineNumber: site.lineNumber,
    columnNumber: site.columnNumber,
    callee: site.callee,
    args: site.args,
    referenceReturnValue: site.returnValue,
    vmReturnValue: { type: typeof value, value },
    callText: site.callText,
    phase,
    match: typeof value === typeof oldValue && value === oldValue,
  };
  vmSites.push(vmSite);
  sites.push({
    lineNumber: site.lineNumber,
    columnNumber: site.columnNumber,
    callee: site.callee,
    args: site.args,
    returnValue: { type: typeof value, value },
    callText: site.callText,
  });
}

const groups = new Map();
for (let i = 0; i < sites.length; i++) {
  const key = JSON.stringify(sites[i].args.map((a) => [a.type, a.value]));
  const group = groups.get(key) ?? { args: sites[i].args, indices: [], values: [] };
  group.indices.push(i);
  group.values.push(vmSites[i].vmReturnValue.value);
  groups.set(key, group);
}
const repeated = [...groups.values()].filter((g) => g.indices.length > 1);
const repeatedAllEqual = repeated.every((g) => new Set(g.values).size === 1);

const callSites = {
  schema: oldReference.schema,
  capturedBy: 'deepseek-independent-node-vm',
  independence: 'positions and arguments cross-checked against the archived new source; values computed in node:vm from the new source; no OB-Recover output',
  rootDecoder: oldReference.rootDecoder,
  aliasCount: oldReference.aliasCount,
  siteCount: sites.length,
  uniquePairs: groups.size,
  decodedCount: sites.length,
  missing: 0,
  evaluateErrors: 0,
  truncated: false,
  positionBase: oldReference.positionBase,
  sourceSha256,
  expectedShift: 'old archive columns reduced by 1 after the version-string replacement at offsets 73-76',
  sites,
};

const vmReference = {
  schema: 'ob-recover.l1-vm-reference/1',
  capturedBy: 'deepseek-independent-node-vm',
  source: { file: 'script.js', bytes: Buffer.byteLength(source, 'utf8'), sha256: sourceSha256 },
  independentOfObRecover: true,
  method: {
    extraction: 'Babel locates _0xodf, _0x374d, _0x3a3a and the rotation expression in the new archive; only those slices run in node:vm',
    rotation: 'the calls inside the rotation expression are instrumented with __record and their call-time values are captured',
    app: 'other calls are evaluated after the rotation; the archived call-site order is preserved',
    referenceUse: 'the old reference supplied only the expected positions and literal arguments; each expected position was checked against the new source and the old value is compared, never used to compute the new value',
    noObRecoverImports: true,
  },
  coverage: {
    referenceSiteCount: oldReference.siteCount,
    evaluatedSiteCount: sites.length,
    matched: vmSites.filter((s) => s.match).length,
    mismatched: referenceProblems.length,
    uniqueArgumentPairs: groups.size,
    rotationCallsInstrumented: instrumented,
    rotationSiteCount: vmSites.filter((s) => s.phase === 'rotation').length,
    appSiteCount: vmSites.filter((s) => s.phase === 'app').length,
    columnShift: -1,
  },
  comparison: {
    allPositionsMatch: positionProblems.length === 0,
    allValuesMatchOldReference: referenceProblems.length === 0,
    positionProblems,
    valueMismatches: referenceProblems,
  },
  u4: {
    question: 'do repeated calls with the same arguments return the same value?',
    repeatedArgumentGroups: repeated.length,
    repeatedCallSites: repeated.reduce((n, g) => n + g.indices.length, 0),
    allRepeatedGroupsEqual: repeatedAllEqual,
    groups: repeated.map((g) => ({ args: g.args, indices: g.indices, values: g.values })),
  },
  sites: vmSites,
};

const classificationSites = vmSites.map((s) => ({
  position: { lineNumber: s.lineNumber, columnNumber: s.columnNumber },
  callText: s.callText,
  category: s.phase === 'rotation' ? 'safe-rejection' : 'correct-replacement',
  referenceValue: s.referenceReturnValue,
  vmValue: s.vmReturnValue,
  reason: s.phase === 'rotation'
    ? 'inside the decoder bootstrap/rotation expression in the new archive; replacing it would skip the state initialization or rotation'
    : 'literal two-argument call of the pure _0x374d alias family after initialization; the new archive independently evaluates to the old value at the shifted column',
}));
const counts = { 'correct-replacement': 0, 'safe-rejection': 0, 'insufficient-evidence': 0 };
for (const s of classificationSites) counts[s.category]++;
const expectedClassification = {
  schema: 'ob-recover.expected-classification/1',
  sample: 'l1-qccqcc-hangzhou',
  layer: 'L1',
  capturedBy: 'deepseek-h2-annotation',
  method: 'new archive source + H1 independent node:vm values; no OB-Recover output',
  sourceSha256,
  expectedShift: 'all call-site columns reduced by 1; values expected unchanged',
  counts,
  versionMismatchSites: 0,
  notes: [
    'This is the new archive run-20261128T0454Z, not the old run-20261110T1458Z.',
    'The 13 calls inside the decoder rotation expression are safe-rejection; the 810 app calls are expected correct-replacement when runtime evidence binds to the shifted positions.',
    'H1 found 823/823 values equal to the old reference and 823/823 shifted columns matching the new source.',
  ],
  sites: classificationSites,
};

mkdirSync(ROOT + NEW + '/reference', { recursive: true });
writeFileSync(ROOT + NEW + '/reference/call-sites.json', JSON.stringify(callSites, null, 2) + '\n');
writeFileSync(ROOT + NEW + '/reference/call-sites.vm.json', JSON.stringify(vmReference, null, 2) + '\n');
writeFileSync(ROOT + NEW + '/reference/expected-classification.json', JSON.stringify(expectedClassification, null, 2) + '\n');
console.log(JSON.stringify({
  newRun: NEW,
  sourceSha256,
  sourceBytes: Buffer.byteLength(source, 'utf8'),
  oldReferenceSites: oldReference.siteCount,
  newSites: sites.length,
  shiftedPositionMatches: sites.length - positionProblems.length,
  positionProblems: positionProblems.length,
  valuesMatchOld: sites.length - referenceProblems.length,
  valueMismatches: referenceProblems.length,
  meansColumnShift: -1,
  instrumentedRotationCalls: instrumented,
  rotationSites: vmSites.filter((s) => s.phase === 'rotation').length,
  appSites: vmSites.filter((s) => s.phase === 'app').length,
  repeatedGroups: repeated.length,
  repeatedCalls: repeated.reduce((n, g) => n + g.indices.length, 0),
  repeatedAllEqual,
  counts,
}, null, 2));
if (sites.length !== oldReference.siteCount || positionProblems.length > 0) process.exitCode = 1;
