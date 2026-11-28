// J（Opus 代 Codex）：把一次 L1 真机运行的捕获记录，离线交给产品的验证层与预检重新判定。
// 只读原始记录和所属归档的 script.js，不访问网站。面板里的预检和应用没有跑到时，用这里的结果补上判定原因。
// Usage: ARCHIVE_RUN=run-20261128T0454Z npx tsx scripts/p47-j-l1-offline-validate.mts j-20261128-04
import { readFileSync } from 'node:fs';
import { validateCaptures } from '../src/core/capture-validation.ts';
import { dryRunReplacements } from '../src/core/replacement-dryrun.ts';

const id = process.argv[2];
const archive = process.env.ARCHIVE_RUN || 'run-20261110T1458Z';
if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || !/^run-\d{8}T\d{4}Z$/.test(archive)) throw new Error('usage: ARCHIVE_RUN=run-… npx tsx scripts/p47-j-l1-offline-validate.mts RUN_ID');
const dir = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/' + archive + '/';
const raw = JSON.parse(readFileSync(dir + 'observed/raw-run.' + id + '.json', 'utf8'));
const source = readFileSync(dir + 'script.js', 'utf8');
const scriptId = String(raw.steps.targetScript.scriptId);
const captures = raw.steps.engineRaw.captures.filter((c: any) => String(c.scriptId) === scriptId);
const report = validateCaptures(captures, [{ scriptId, source, url: raw.targetScriptUrl }]);
const dry = await dryRunReplacements(report, [{ scriptId, source, url: raw.targetScriptUrl }]);
const tally = (xs: string[]) => xs.reduce((m: Record<string, number>, k) => ((m[k] = (m[k] || 0) + 1), m), {});
const groups = report.groups;
const out = {
  runId: id, archive, scriptId, records: captures.length,
  groups: groups.length,
  status: tally(groups.map((g: any) => g.status)),
  reasonCodes: tally(groups.flatMap((g: any) => (g.reasons || []).map((r: any) => r.code))),
  sampleReasons: groups.slice(0, 2).map((g: any) => ({ status: g.status, reasons: (g.reasons || []).map((r: any) => r.code + ': ' + String(r.message).slice(0, 160)) })),
  dryRun: { candidates: dry.candidates.length, rejections: dry.rejections.length, rejectionCodes: tally(dry.rejections.flatMap((r: any) => r.reasons.map((x: any) => x.code))) },
};
console.log(JSON.stringify(out, null, 2));
