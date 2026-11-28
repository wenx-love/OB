import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parse } from '@babel/parser';

// 2026-11-28 (Opus for Codex): the archive is chosen per run (ARCHIVE_RUN, default the first archive). The inner _0x374d entry
// is derived from that archive's script instead of the hard-coded 0:368: capture records the first statement of the body.
const site = new URL('../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/', import.meta.url);
let archive = new URL('run-20261110T1458Z/', site);
const read = (name) => JSON.parse(readFileSync(new URL(name, archive), 'utf8'));
export function innerDecoderEntry(code) {
  const ast = parse(code, { sourceType: 'script' });
  const outer = ast.program.body.find((n) => n.type === 'FunctionDeclaration' && n.id?.name === '_0x374d');
  const ret = outer?.body.body.at(-1);
  const assign = ret?.type === 'ReturnStatement' && ret.argument?.type === 'SequenceExpression' ? ret.argument.expressions[0] : null;
  const inner = assign?.type === 'AssignmentExpression' && assign.left.name === '_0x374d' ? assign.right : null;
  if (!inner || inner.type !== 'FunctionExpression' || !inner.body.body.length) throw new Error('inner _0x374d not found in the archive');
  const first = inner.body.body[0].loc.start;
  return (first.line - 1) + ':' + first.column;
}
const positionKey = (p) => p && p.lineNumber + ':' + p.columnNumber;
const valueKey = (v) => JSON.stringify([v.type, v.value]);
const completeValue = (v) => v && !v.truncated && Object.hasOwn(v, 'value');
const sameArgs = (actual, expected) => actual?.length === expected.length &&
  expected.every((v, i) => completeValue(actual[i]) && valueKey(actual[i]) === valueKey(v));

// A capture record's merge key includes its typed arguments, status and typed return.
// Only individual observations supply the call position. Never multiply by record.count.
export function summarize(raw, reference, truth, decoderEntry = '0:368') {
  const s = raw.steps;
  const firstHash = s.sourceHashBeforeCapture?.sha256 ?? raw.sourceCheck?.sha256 ?? null;
  const sourceHashes = {
    beforeCapture: firstHash, afterClick: s.sourceReadAfterClick?.sha256 ?? null, afterApply: s.sourceReadAfterApply?.sha256 ?? null,
  };
  const dryText = s.dryRun?.text ?? '';
  const dry = /可替换候选\s*(\d+)\s*个调用点，拒绝\s*(\d+)\s*项/.exec(dryText);
  const appliedText = s.apply?.after?.text ?? '';
  const applied = /替换数量\s*[:：]\s*(\d+)/.exec(appliedText);
  const stopPanel = s.stopCapture?.panel;
  const result = {
    runId: raw.runId, gate: raw.stop?.gate, reason: raw.stop?.reason ?? null, budget: raw.budget,
    sourceHashes, archiveSha256: truth.sourceSha256, expectedBusinessPositions: truth.counts['correct-replacement'],
    validation: stopPanel && !stopPanel.error && !stopPanel.timeout && stopPanel.vTotal != null ? {
      total: stopPanel.vTotal, verified: stopPanel.verified, insufficient: stopPanel.vInsufficient,
      unstable: stopPanel.vUnstable, failed: stopPanel.vFailed, pending: stopPanel.vPending,
    } : null,
    dryRun: dry ? { candidates: Number(dry[1]), rejections: Number(dry[2]), text: dryText } : null,
    applied: applied ? Number(applied[1]) : /没有可替换的候选/.test(appliedText) ? 0 : null,
    measurement: 'not-measured', measurementReason: null, counts: null, comparison: null, positions: null,
  };
  const engine = s.engineRaw;
  const scriptId = s.targetScript?.scriptId;
  if (!scriptId || !Array.isArray(engine?.captures) || !raw.click?.attempted ||
      !raw.afterClick?.sameDocumentAsBeforeCapture || firstHash !== truth.sourceSha256 ||
      sourceHashes.afterClick !== truth.sourceSha256 || raw.targetScriptUrl !== engine.scope?.scriptUrl ||
      engine.scope?.scriptId !== scriptId || engine.scope?.status !== 'bound') {
    result.measurementReason = raw.stop?.reason ?? 'missing a target capture, same-document click, bound script identity or matching live hashes';
    return result;
  }

  const referenceByPosition = new Map(reference.sites.map((site) => [positionKey(site), site]));
  const expected = new Map(truth.sites.map((site) => [positionKey(site.position), site.category]));
  const positions = new Map();
  for (const [key, site] of referenceByPosition) {
    if (expected.get(key) !== 'correct-replacement') continue;
    positions.set(key, { lineNumber: site.lineNumber, columnNumber: site.columnNumber, expected: site.returnValue,
      observations: 0, successful: 0, failed: 0, missingReturn: 0, values: new Map() });
  }
  if (positions.size !== result.expectedBusinessPositions) throw new Error('reference/classification coverage mismatch');
  const excluded = { otherDecoders: 0, otherScriptRecords: 0, rotation: 0, outsideReference: 0,
    withoutLocation: 0, argumentMismatch: 0, missingObservationEntries: 0, truncatedRecords: 0, repeatedSeq: 0 };
  const seen = new Set();
  for (const record of engine.captures) {
    if (record.origin === 'manual' || record.scriptId !== scriptId || record.scriptUrl !== raw.targetScriptUrl) {
      excluded.otherScriptRecords++;
      continue;
    }
    if (record.functionName !== '_0x374d' || positionKey(record.functionLocation) !== decoderEntry) {
      excluded.otherDecoders++;
      continue;
    }
    const observations = record.observations ?? [];
    if (record.observationsTruncated) excluded.truncatedRecords++;
    excluded.missingObservationEntries += Math.max(0, record.count - observations.length);
    for (const observation of observations) {
      if (seen.has(observation.seq)) { excluded.repeatedSeq++; continue; }
      seen.add(observation.seq);
      const key = positionKey(observation.callLocation);
      if (!key) { excluded.withoutLocation++; continue; }
      if (observation.callLocation.scriptId != null && observation.callLocation.scriptId !== scriptId) {
        excluded.outsideReference++; continue;
      }
      const site = referenceByPosition.get(key);
      if (!site) { excluded.outsideReference++; continue; }
      if (!sameArgs(record.arguments, site.args)) { excluded.argumentMismatch++; continue; }
      if (expected.get(key) === 'safe-rejection') { excluded.rotation++; continue; }
      const row = positions.get(key);
      if (!row) continue;
      row.observations++;
      if (observation.status !== 'success') { row.failed++; continue; }
      const v = observation.returnValue ?? record.returnValue;
      if (!completeValue(v) || record.captureStatus !== 'success') { row.missingReturn++; continue; }
      row.successful++;
      const vk = valueKey(v);
      const entry = row.values.get(vk) ?? { type: v.type, value: v.value, count: 0 };
      entry.count++;
      row.values.set(vk, entry);
    }
  }
  const counts = { repeatedConsistent: 0, singleton: 0, conflicts: 0, unobserved: 0, noUsableReturn: 0, incompleteReturns: 0 };
  const comparison = { allObservedValuesMatch: 0, oneOrMoreMismatches: 0, noValue: 0 };
  result.positions = Array.from(positions.values(), (row) => {
    const distinct = row.values.size;
    const category = distinct > 1 ? 'conflicts' : !row.observations ? 'unobserved' : !distinct ? 'noUsableReturn'
      : row.successful !== row.observations ? 'incompleteReturns' : row.successful === 1 ? 'singleton' : 'repeatedConsistent';
    const matches = distinct ? distinct === 1 && row.values.has(valueKey(row.expected)) : null;
    counts[category]++;
    comparison[matches === null ? 'noValue' : matches ? 'allObservedValuesMatch' : 'oneOrMoreMismatches']++;
    return { ...row, values: [...row.values.values()], distinctReturns: distinct, category, matchesReference: matches };
  });
  const totalRecorded = engine.captures.reduce((total, record) => total + record.count, 0);
  const droppedByEngine = engine.stats ? Math.max(0, engine.stats.success + engine.stats.failed - totalRecorded) : null;
  const partial = droppedByEngine !== 0 || excluded.missingObservationEntries > 0 || excluded.truncatedRecords > 0 ||
    excluded.withoutLocation > 0 || excluded.argumentMismatch > 0 || excluded.repeatedSeq > 0 ||
    counts.noUsableReturn > 0 || counts.incompleteReturns > 0 || !raw.click.result?.completed ||
    raw.stop?.gate !== 'completed';
  return { ...result, measurement: partial ? 'partial' : 'measured', counts, comparison, excluded, droppedByEngine };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , id, output] = process.argv;
  if (process.env.ARCHIVE_RUN) {
    if (!/^run-\d{8}T\d{4}Z$/.test(process.env.ARCHIVE_RUN)) throw new Error('ARCHIVE_RUN must look like run-YYYYMMDDTHHMMZ');
    archive = new URL(process.env.ARCHIVE_RUN + '/', site);
  }
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('usage: node scripts/p47-l1-observation-summary.mjs RUN_ID [output.json]');
  const bytes = readFileSync(new URL('observed/raw-run.' + id + '.json', archive));
  const raw = JSON.parse(bytes);
  if (raw.runId !== id) throw new Error('raw evidence RUN_ID mismatch');
  if ((raw.archiveRun ?? 'run-20261110T1458Z') + '/' !== archive.href.slice(site.href.length)) throw new Error('raw evidence belongs to ' + (raw.archiveRun ?? 'run-20261110T1458Z') + '; set ARCHIVE_RUN to match');
  const entry = innerDecoderEntry(readFileSync(new URL('script.js', archive), 'utf8'));
  const summary = summarize(raw, read('reference/call-sites.json'), read('reference/expected-classification.json'), entry);
  summary.archiveRun = archive.href.slice(site.href.length, -1);
  summary.decoderEntry = entry;
  summary.rawSha256 = createHash('sha256').update(bytes).digest('hex');
  const json = JSON.stringify(summary, null, 2) + '\n';
  if (output) writeFileSync(output, json, { flag: 'wx' });
  console.log(output ? JSON.stringify({ ...summary, positions: summary.positions?.length ?? null }) : json);
}
