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
  referenceCheck: null as any,
};
// 每个预检候选按位置对照所属归档的独立参考（DeepSeek，不取自 OB-Recover）：值不同、或落在应拒绝的位置，都记为误替换
try {
  const ref = JSON.parse(readFileSync(dir + 'reference/call-sites.json', 'utf8'));
  const cls = JSON.parse(readFileSync(dir + 'reference/expected-classification.json', 'utf8'));
  const key = (l: number, c: number) => l + ':' + c;
  const refBy = new Map(ref.sites.map((x: any) => [key(x.lineNumber, x.columnNumber), x]));
  const clsBy = new Map(cls.sites.map((x: any) => [key(x.position.lineNumber, x.position.columnNumber), x.category]));
  const rows = dry.candidates.map((c: any) => {
    const k = key(c.position.lineNumber, c.position.columnNumber);
    const r: any = refBy.get(k);
    const expected = r ? JSON.stringify(r.returnValue?.value) : null;
    const verdict = !r ? 'outside-reference' : clsBy.get(k) !== 'correct-replacement' ? 'replaced-a-site-that-must-be-rejected' : expected === c.replacement ? 'correct' : 'wrong-value';
    return { position: k, callText: c.callText, replacement: c.replacement, expected, verdict };
  });
  out.referenceCheck = { archiveSha256: cls.sourceSha256, candidates: rows.length, verdicts: tally(rows.map((r: any) => r.verdict)), falseReplacements: rows.filter((r: any) => r.verdict !== 'correct').length, rows };
} catch (e: any) { out.referenceCheck = { error: String(e?.message ?? e) }; }
console.log(JSON.stringify(out, null, 2));
