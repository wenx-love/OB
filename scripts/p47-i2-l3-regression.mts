// 第 3 步 I2/I3 的回归：L3 受控场景 s0–s5 逐调用点对照 DeepSeek 的期望分类（H2，reference/expected-classification.json）。
// 产品侧与 test/real-site-l3.test.ts 相同：真实 CaptureEngine + node:vm + 桩 CDP（helpers/capture-driver.ts），然后走 runPipeline。
// s6 是版本不一致场景（参考 V1、观测 V2），没有逐位置结论，不在这里统计。
// 硬条件：误替换 = 0（期望为拒绝或证据不足的位置被替换，或替换值与参考不同）。
// Usage: npx tsx scripts/p47-i2-l3-regression.mts
import { readFileSync } from 'node:fs';
import { drive } from '../test/helpers/capture-driver.ts';
import { runPipeline } from '../test/helpers/real-site-compare.ts';

const D = 'test/fixtures/real-ob-sites/l3-controlled-scenarios/';
const SCENARIOS = ['s0-positive-control', 's1-same-text-different-position', 's2-array-rotation', 's3-same-args-different-returns', 's4-state-dependent', 's5-side-effect-decoder'];
const key = (p: any) => p.lineNumber + ':' + p.columnNumber;
const rows: any[] = [];
let falseReplacements = 0;
for (const id of SCENARIOS) {
  const source = readFileSync(D + id + '/run-001/script.js', 'utf8');
  const expected = JSON.parse(readFileSync(D + id + '/run-001/reference/expected-classification.json', 'utf8'));
  const drv = await drive(source, { wrap: ['dec'] });
  const pipe: any = await runPipeline(drv.captures, [drv.script]);
  const applied = new Map<string, string>(pipe.applied.map((a: any) => [key(a.position), a.replaced]));
  const tally = { correct: 0, missed: 0, safeRejected: 0, falseReplacement: 0, unexpectedReplacement: 0 };
  const problems: string[] = [];
  for (const s of expected.sites) {
    const k = key(s.position);
    const got = applied.get(k);
    applied.delete(k);
    if (s.category === 'correct-replacement') {
      if (got === undefined) tally.missed++;
      else if (got === JSON.stringify(s.referenceValue)) tally.correct++;
      else { tally.falseReplacement++; problems.push(`${k} ${s.callText} → ${got}，参考 ${JSON.stringify(s.referenceValue)}`); }
    } else if (got === undefined) tally.safeRejected++;
    else { tally.falseReplacement++; problems.push(`${k} ${s.callText} 期望 ${s.category}，却被替换为 ${got}`); }
  }
  for (const [k, v] of applied) { tally.unexpectedReplacement++; problems.push(`${k} 不在期望分类中，却被替换为 ${v}`); }
  falseReplacements += tally.falseReplacement + tally.unexpectedReplacement;
  rows.push({ id, expected: expected.counts, ...tally, problems });
}
for (const r of rows) console.log(`${r.id.padEnd(34)} 正确 ${r.correct}  漏 ${r.missed}  拒绝 ${r.safeRejected}  误替换 ${r.falseReplacement + r.unexpectedReplacement}${r.problems.length ? '\n    ' + r.problems.join('\n    ') : ''}`);
console.log(falseReplacements === 0 ? 'PASS 误替换 = 0' : `FAIL 误替换 ${falseReplacements}`);
process.exitCode = falseReplacements === 0 ? 0 : 1;
