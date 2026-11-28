// H3 validation: every H1/H2 artifact registered for the archived samples is
// present, has the recorded SHA-256, and its classification counts add up.
// No OB-Recover imports.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const registry = JSON.parse(readFileSync(ROOT + 'test/fixtures/real-ob-sites/registry.json', 'utf8'));
const ids = ['s0-positive-control', 's1-same-text-different-position', 's2-array-rotation', 's3-same-args-different-returns', 's4-state-dependent', 's5-side-effect-decoder', 's6-dynamic-script'];
const errors = [];
const check = (ok, message) => { if (!ok) errors.push(message); };
const sha = (p) => createHash('sha256').update(readFileSync(ROOT + p)).digest('hex');

const expectedL3 = {
  's0-positive-control': [4, 0, 0],
  's1-same-text-different-position': [2, 1, 1],
  's2-array-rotation': [0, 4, 0],
  's3-same-args-different-returns': [0, 2, 0],
  's4-state-dependent': [0, 3, 0],
  's5-side-effect-decoder': [0, 4, 0],
  's6-dynamic-script': [0, 0, 4],
};
const l1 = registry.samples.find((s) => s.id === 'l1-qccqcc-hangzhou');
check(!!l1, 'missing L1 sample');
if (l1) {
  check(l1.status === 'passed', 'L1 status is not passed after independent confirmation');
  check(l1.referenceReady === true, 'L1 referenceReady not true');
  check(l1.referenceSites === 823, 'L1 referenceSites != 823');
  check(existsSync(ROOT + l1.referenceVm), 'L1 vm reference missing');
  check(existsSync(ROOT + l1.referenceClassification), 'L1 classification missing');
  check(sha(l1.path) === l1.sha256, 'L1 source hash mismatch');
  const vm = JSON.parse(readFileSync(ROOT + l1.referenceVm, 'utf8'));
  check(vm.coverage.matched === 823 && vm.coverage.mismatched === 0, 'L1 vm comparison is not 823/0');
  const cls = JSON.parse(readFileSync(ROOT + l1.referenceClassification, 'utf8'));
  const sum = cls.counts['correct-replacement'] + cls.counts['safe-rejection'] + cls.counts['insufficient-evidence'];
  check(sum === cls.sites.length, 'L1 classification counts do not sum');
  check(cls.sites.length === 823, 'L1 classification sites != 823');
}
for (const id of ids) {
  const sample = registry.samples.find((s) => s.id === id);
  check(!!sample, 'missing L3 sample ' + id);
  if (!sample) continue;
  check(sample.layer === 'L3' && sample.isRealSiteSample === false, id + ' layer/isRealSiteSample wrong');
  check(sample.referenceReady === true, id + ' referenceReady not true');
  check(sha(sample.path) === sample.sha256, id + ' source hash mismatch');
  check(existsSync(ROOT + sample.referenceClassification), id + ' classification missing');
  const cls = JSON.parse(readFileSync(ROOT + sample.referenceClassification, 'utf8'));
  const sum = cls.counts['correct-replacement'] + cls.counts['safe-rejection'] + cls.counts['insufficient-evidence'];
  check(sum === cls.sites.length, id + ' classification counts do not sum');
  check(sum === sample.referenceSites, id + ' referenceSites mismatch');
  check(JSON.stringify(cls.counts) === JSON.stringify(sample.classification), id + ' registry classification mismatch');
  check(cls.versionMismatchSites === sample.versionMismatchSites, id + ' versionMismatchSites mismatch');
  const expected = expectedL3[id];
  check(JSON.stringify([cls.counts['correct-replacement'], cls.counts['safe-rejection'], cls.counts['insufficient-evidence']]) === JSON.stringify(expected), id + ' expected H2 counts mismatch');
}
check(registry.samples.filter((s) => s.layer === 'L1').length === 1, 'unexpected L1 sample count');
check(registry.samples.filter((s) => s.layer === 'L3').length === 7, 'unexpected L3 sample count');

console.log(JSON.stringify({
  ok: errors.length === 0,
  errors,
  samples: registry.samples.map((s) => ({ id: s.id, layer: s.layer, referenceReady: s.referenceReady, referenceSites: s.referenceSites, classification: s.classification })),
}, null, 2));
if (errors.length) process.exitCode = 1;
