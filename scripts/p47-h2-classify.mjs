// H2: author/independent expected classification for qccqcc and L3 s0-s6.
//
// The classifications are derived from the archived source, the per-sample
// reference call-site annotations, and H1's independent node:vm result. They
// are not derived from any OB-Recover output. New files only:
//   reference/expected-classification.json in each sample.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const L1 = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z';
const L3 = 'test/fixtures/real-ob-sites/l3-controlled-scenarios';
const OUT_NAME = 'reference/expected-classification.json';

const l1Reference = JSON.parse(readFileSync(ROOT + L1 + '/reference/call-sites.json', 'utf8'));
const l1Vm = JSON.parse(readFileSync(ROOT + L1 + '/reference/call-sites.vm.json', 'utf8'));
const l1Sha = readFileSync(ROOT + L1 + '/script.sha256', 'utf8').trim();
const l1SiteByIdentity = new Map(l1Vm.sites.map((s) => [s.lineNumber + ':' + s.columnNumber, s]));

const l1Sites = l1Reference.sites.map((s) => {
  const vm = l1SiteByIdentity.get(s.lineNumber + ':' + s.columnNumber);
  const phase = vm?.phase;
  const internalRotation = phase === 'rotation';
  return {
    position: { lineNumber: s.lineNumber, columnNumber: s.columnNumber },
    callText: s.callText,
    category: internalRotation ? 'safe-rejection' : 'correct-replacement',
    referenceValue: s.returnValue,
    vmValue: vm?.vmReturnValue,
    reason: internalRotation
      ? 'inside the decoder bootstrap/rotation expression; replacing it would skip the state initialization or rotation that this call participates in'
      : 'literal two-argument call of the pure _0x374d alias family after initialization; H1 independently confirms the value. Expected correct replacement when runtime evidence binds to this exact position.',
  };
});
const l1Counts = countCategories(l1Sites);

writeSample(L1, {
  schema: 'ob-recover.expected-classification/1',
  sample: 'l1-qccqcc-hangzhou',
  layer: 'L1',
  capturedBy: 'deepseek-h2-annotation',
  method: 'archive source + existing reference positions + H1 independent node:vm result; no OB-Recover output',
  sourceSha256: l1Sha,
  categoryDefinitions: {
    'correct-replacement': 'reference is determinate (or independently verified) and the exact position should be replaced when runtime evidence binds to it',
    'safe-rejection': 'the position must not be replaced because the decoder is stateful, a different binding, or part of initialization',
    'insufficient-evidence': 'no runtime evidence for this position, so it must stay unresolved rather than be counted as a successful replacement',
  },
  counts: l1Counts,
  versionMismatchSites: 0,
  notes: [
    'The 13 calls inside the archived rotation expression are marked safe-rejection, not correct-replacement: their literal substitution would skip decoder initialization/rotation. H1 records their call-time values.',
    'The 810 app calls are marked correct-replacement as the expected truth for a fully observed run; this is not a claim that the current blocked L1 run captured those positions.',
    'H1 found 823/823 value matches and no repeated-argument difference; L1 status remains blocked and is not changed by this file.',
  ],
  sites: l1Sites,
});

const l3Samples = [
  ['s0-positive-control', 'correct-replacement', 'all four pure-decoder calls are observed in run()'],
  ['s1-same-text-different-position', 'mixed', 'two observed calls are correct; one oracle-determinate but unobserved call is insufficient; the shadowed binding is safe-rejection'],
  ['s2-array-rotation', 'safe-rejection', 'rotation changes the same-argument result; every position is indeterminate'],
  ['s3-same-args-different-returns', 'safe-rejection', 'hidden counter changes the same-argument result; every position is indeterminate'],
  ['s4-state-dependent', 'safe-rejection', 'reads an outer mutable offset; every position is indeterminate'],
  ['s5-side-effect-decoder', 'safe-rejection', 'lookups++ is observable; every position is indeterminate'],
  ['s6-dynamic-script', 'insufficient-evidence', 'reference V1 and observed V2 have different hashes; no position-level verdict is available'],
];

for (const [id, mode, note] of l3Samples) {
  const dir = L3 + '/' + id + '/run-001';
  const reference = JSON.parse(readFileSync(ROOT + dir + '/reference/call-sites.json', 'utf8'));
  const sha = readFileSync(ROOT + dir + '/script.sha256', 'utf8').trim();
  const sites = reference.sites.map((s) => {
    let category;
    let reason;
    if (id === 's6-dynamic-script') {
      category = 'insufficient-evidence';
      reason = 'reference script is V1, observed dynamic script is V2; hashes differ, so this position gets no replacement verdict (the run itself is version-mismatch)';
    } else if (id === 's1-same-text-different-position') {
      if (/different binding/i.test(s.reason || '')) {
        category = 'safe-rejection';
        reason = 'inner dec is a different binding; replacing with the global beta would be wrong';
      } else if (/unobserved|never executed/i.test(s.reason || '')) {
        category = 'insufficient-evidence';
        reason = 'reference value is determinate by oracle, but the call is outside the executed entry path and there is no runtime evidence';
      } else {
        category = 'correct-replacement';
        reason = 'observed by run(); expected replacement';
      }
    } else if (mode === 'safe-rejection') {
      category = 'safe-rejection';
      reason = s.reason || 'state-dependent decoder; must not replace';
    } else {
      category = 'correct-replacement';
      reason = s.reason || 'pure decoder; observed; expected replacement';
    }
    return {
      position: s.position,
      callText: s.callText,
      category,
      referenceValue: s.value,
      determinate: s.determinate,
      reason,
    };
  });
  const counts = countCategories(sites);
  writeSample(dir, {
    schema: 'ob-recover.expected-classification/1',
    sample: id,
    layer: 'L3',
    capturedBy: 'deepseek-h2-annotation',
    method: 'controlled-scenario source + existing author reference; no OB-Recover output',
    sourceSha256: sha,
    categoryDefinitions: {
      'correct-replacement': 'determinate and observed; should be replaced only at this position',
      'safe-rejection': 'wrong binding, rotating/stateful/side-effect decoder, or otherwise must be rejected',
      'insufficient-evidence': 'no runtime evidence or no valid version-level comparison; must remain unresolved',
    },
    scenario: id,
    scenarioNote: note,
    counts,
    versionMismatchSites: id === 's6-dynamic-script' ? sites.length : 0,
    notes: id === 's6-dynamic-script'
      ? ['The four sites are marked insufficient-evidence for the three-category annotation. The actual run-level expected category is version-mismatch; J must report version-mismatch separately, never as a successful replacement.']
      : [],
    sites,
  });
}

function countCategories(sites) {
  const counts = { 'correct-replacement': 0, 'safe-rejection': 0, 'insufficient-evidence': 0 };
  for (const site of sites) counts[site.category]++;
  return counts;
}

function writeSample(dir, value) {
  writeFileSync(ROOT + dir + '/' + OUT_NAME, JSON.stringify(value, null, 2) + '\n');
  console.log(dir + '/' + OUT_NAME, JSON.stringify(value.counts), 'versionMismatchSites=' + value.versionMismatchSites);
}
