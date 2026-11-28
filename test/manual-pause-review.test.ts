// Independent M-row review: a user breakpoint in one switch case, and the
// decoder call in another case; shadowed names and conflicting manual values
// must not change the original call site.
//
// These are review fixtures only. They do not modify src/.
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { applyVerifiedReplacements } from '../src/core/verified-replacer.js';
import {
  planManualCapture,
  buildManualCapture,
  collectDecoderCallSites,
  rankCallSitesForPause,
  MANUAL_SEQ_BASE,
  type ManualPlan,
} from '../src/core/manual-capture-convert.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

const NL = String.fromCharCode(10);

function scriptOf(source: string): ValidationScript {
  return { scriptId: 'm-review', source, url: 'http://test/manual-pause.js', startLine: 0, startColumn: 0 };
}

function positionOf(source: string, needle: string, nth = 0): CdpPosition {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) throw new Error('needle not found: ' + needle);
  }
  const lines = source.slice(0, index).split(NL);
  return { lineNumber: lines.length - 1, columnNumber: lines[lines.length - 1].length };
}

function entryOf(source: string, functionName: string): CdpPosition {
  const plan = computeCapturePlan(source, source.indexOf('function ' + functionName));
  if (!plan.entry) throw new Error('no entry for ' + functionName + ': ' + String(plan.reason));
  return plan.entry;
}

function evalIn(source: string, expression: string): string {
  return vm.runInNewContext(source + NL + ';' + expression, {}) as string;
}

function planFor(source: string, functionName: string, callText: string, nth = 0): ManualPlan {
  const plan = planManualCapture(
    scriptOf(source),
    entryOf(source, functionName),
    functionName,
    positionOf(source, callText, nth),
  );
  if (!plan.ok) throw new Error(plan.code + ': ' + plan.message);
  return plan;
}

function captureOf(plan: ManualPlan, value: string, seq: number): DecoderCapture {
  const built = buildManualCapture(
    plan,
    { success: true, result: { type: 'string', value: plan.bindingFingerprint } },
    { success: true, result: { type: 'string', value } },
    { scriptUrl: 'http://test/manual-pause.js', seq: MANUAL_SEQ_BASE + seq, timestamp: 1 },
  );
  if (!built.ok) throw new Error(built.code + ': ' + built.message);
  return built.capture;
}

async function apply(captures: DecoderCapture[], source: ValidationScript) {
  const report = validateCaptures(captures, [source]);
  const dry = await dryRunReplacements(report, [source]);
  const applied = await applyVerifiedReplacements(dry, source);
  return { report, dry, applied };
}

// The pause is in case "pause"; the decoder call is in case "decode".
const CASE_SOURCE = [
  'var _arr = ["Signature", "Other"];',
  'function _0xdec(i) { return _arr[i]; }',
  'function onPause(flag) {',
  '  switch (flag) {',
  '    case "pause":',
  '      debugger;',
  '      break;',
  '    case "decode":',
  '      return _0xdec(0);',
  '  }',
  '}',
  'var result = onPause("decode");',
].join(NL);

describe('M-row independent examples: paused switch case', () => {
  it('finds the decoder call in another case and produces the displayed literal', async () => {
    const source = scriptOf(CASE_SOURCE);
    const entry = entryOf(CASE_SOURCE, '_0xdec');
    const sites = collectDecoderCallSites(source, entry);
    expect(sites.map((s) => s.callText)).toEqual(['_0xdec(0)']);

    const pause = positionOf(CASE_SOURCE, 'debugger;');
    const ranked = rankCallSitesForPause(source, sites, pause);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].callText).toBe('_0xdec(0)');
    expect(ranked[0].rank).toBe(0);

    const plan = planFor(CASE_SOURCE, '_0xdec', '_0xdec(0)');
    expect(plan.expression).toBe('_0xdec(0)');
    expect(evalIn(CASE_SOURCE, plan.expression)).toBe('Signature');

    const capture = captureOf(plan, 'Signature', 1);
    const { report, dry, applied } = await apply([capture], source);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).toBe('verified');
    expect(dry.candidates).toHaveLength(1);
    expect(dry.candidates[0].position).toEqual(positionOf(CASE_SOURCE, '_0xdec(0)'));
    expect(dry.candidates[0].replacement).toBe('"Signature"');
    expect(applied.code).toContain('return "Signature";');
    expect(applied.code).not.toContain('return _0xdec(0);');
  });
});

// The local name is the decoder name, but it points at a different function.
const SHADOW_SOURCE = [
  'var _arr = ["Signature", "Other"];',
  'function _0xdec(i) { return _arr[i]; }',
  'function shadow() {',
  '  var _0xdec = function () { return "Other"; };',
  '  return _0xdec(0);',
  '}',
  'function real() { return _0xdec(1); }',
  'var shadowResult = shadow();',
  'var realResult = real();',
].join(NL);

describe('M-row independent examples: shadowed decoder name', () => {
  it('does not auto-select the shadowed call; a legitimate call is still replaceable', async () => {
    const source = scriptOf(SHADOW_SOURCE);
    const entry = entryOf(SHADOW_SOURCE, '_0xdec');
    const sites = collectDecoderCallSites(source, entry);
    expect(sites.map((s) => s.callText)).toEqual(['_0xdec(1)']);

    const shadowCall = positionOf(SHADOW_SOURCE, '_0xdec(0)');
    const rejected = planManualCapture(source, entry, '_0xdec', shadowCall);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.code).toBe('binding-mismatch');

    const realPlan = planFor(SHADOW_SOURCE, '_0xdec', '_0xdec(1)');
    const capture = captureOf(realPlan, 'Other', 2);
    const { report, dry, applied } = await apply([capture], source);
    expect(report.groups).toHaveLength(1);
    expect(dry.candidates).toHaveLength(1);
    expect(applied.code).toContain('function real() { return "Other"; }');
    expect(applied.code).toContain('return _0xdec(0);');
  });
});

const CONFLICT_SOURCE = [
  'var _arr = ["Signature", "Other"];',
  'function _0xdec(i) { return _arr[i]; }',
  'function target() { return _0xdec(0); }',
  'var result = target();',
].join(NL);

describe('M-row independent examples: conflicting manual returns', () => {
  it('keeps the original call when the same call has conflicting values', async () => {
    const source = scriptOf(CONFLICT_SOURCE);
    const plan = planFor(CONFLICT_SOURCE, '_0xdec', '_0xdec(0)');
    const first = captureOf(plan, 'Signature', 3);
    const second = captureOf(plan, 'Other', 4);
    const { report, dry, applied } = await apply([first, second], source);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).toBe('unstable');
    expect(report.groups[0].reasons.some((r) => r.code === 'same-args-different-returns')).toBe(true);
    expect(dry.candidates).toHaveLength(0);
    expect(applied.code).toBe(CONFLICT_SOURCE);
  });
});
