/**
 * 2026-12-02（用户：「你自己决定」，接上一轮建议的第 3 项）：真实网站一键回归。
 * 把已经归档的真实网站脚本（test/fixtures/real-ob-sites/<SITE>/，不上传，本机没有的跳过）按用户流程逐个离线复现：
 * 装了扩展的真实 Chrome + DevTools，不联网（只放行 127.0.0.1），第三方代码只在浏览器里运行。每个场景报告检查项、替换数、
 * 拒绝数、与页面真值不一致的个数；有任何一项不通过，退出码为 1。
 * 只跑一部分：ONLY=<场景名里的一段文字>。
 * 运行：npx tsx scripts/p47-real-regression.ts
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import process from 'node:process';

const ROOT = process.cwd();
const SITES = ROOT + '/test/fixtures/real-ob-sites/';
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);

interface Case {
  name: string;
  script: string;
  /** 本机要有的归档文件（相对 real-ob-sites/） */
  needs: string;
  env: Record<string, string>;
  /** 结果 JSON（相对 real-ob-sites/），RUN 换成这次的编号 */
  out: string;
}

const C3 = { SITE: '3conline-locate', FILE: 'run-20261202/plugin-locate.js', SERVE_PATH: '/min2/temp/v2/plugin-locate,plugin-locate_auto.js', DECODER: 'a0_0x2b09' };
const WL = { SITE: 'weiling-qrcode', FILE: 'run-20261202/qrcode-custom-comp-v1.min.js', DECODER: '_0x4ba6' };
const HN = { SITE: 'zcygov-hunan', FILE: 'run-20261202/jquery.min.js', SERVE_PATH: '/frontend-lib/common-lib/jquery.min.js' };
const ZC = { SITE: 'zcygov', FILE: 'run-20261201/eval-1.js', DECODER: '_0x409f' };
const lv = (name: string, site: { SITE: string; FILE: string }, env: Record<string, string>): Case => ({
  name, script: 'scripts/p47-local-verify.ts', needs: site.SITE + '/' + site.FILE, env: { ...site, ...env }, out: site.SITE + '/local-verify-RUN.json',
});

const CASES: Case[] = [
  lv('3conline：不下断点', C3, { NO_BREAKPOINT: '1' }),
  lv('3conline：断点在 IIFE 第一行（刷新，还没解码过任何值）', C3, { NEEDLE: 'var _0x2afa16=a0_0x2b09,_0x4daca6=', RELOAD: '1' }),
  lv('3conline：断点在解码函数里（刷新，旋转数组途中）', C3, { NEEDLE: '_0x2ad009=_0x2ad009-0xbd;', RELOAD: '1' }),
  lv('3conline：断点在 Locate.init（加载后调用）', C3, { NEEDLE: 'this[_0x1b43e5(0x1c2,', TRIGGER: 'Locate.init({})' }),
  lv('weiling：不下断点', WL, { NO_BREAKPOINT: '1' }),
  lv('weiling：断点在 init（调用触发）', WL, { NEEDLE: '_0x59c453[_0x1a4623(0x1f9)]?', TRIGGER: "wlQrcodeCustomComp.init({ istest: 1, wl_id: 'x' })" }),
  { name: 'weiling：原文与右栏代码行为一致', script: 'scripts/p47-weiling-verify.ts', needs: WL.SITE + '/' + WL.FILE, env: {}, out: 'weiling-qrcode/verify-RUN.json' },
  lv('湖南站：断点在 FE（发请求触发，解码函数在闭包里）', HN, { NEEDLE: 'var wI=wC;Bg[wI(', TRIGGER: "var x=new XMLHttpRequest();x.open('GET','/announcement/lobby/queryPage');x.send();" }),
  lv('政采云 eval-1：不下断点', ZC, { NO_BREAKPOINT: '1' }),
  { name: 'jianyu：本地页（断点、自动解码、悬停、点开行尾的值）', script: 'scripts/p47-jianyu-live.ts', needs: 'jianyu360/run-20261201/script.js', env: { LOCAL: '1', DEVTOOLS_SKIP_ANON: '1' }, out: 'jianyu360/local-RUN.json' },
];

const only = process.env.ONLY || '';
const rows: any[] = [];
let failed = 0;
CASES.forEach((c, i) => {
  if (only && !c.name.includes(only)) return;
  if (!existsSync(SITES + c.needs)) { rows.push({ name: c.name, status: '跳过（本机没有归档 ' + c.needs + '）' }); return; }
  const run = 'reg' + STAMP + '-' + i;
  const t0 = Date.now();
  console.log('▶ ' + c.name);
  const r = spawnSync('npx', ['tsx', c.script], { cwd: ROOT, shell: true, encoding: 'utf8', timeout: 600000, env: { ...process.env, ...c.env, RUN_NO: run } });
  const outFile = SITES + c.out.replace('RUN', run);
  let data: any = null;
  try { data = JSON.parse(readFileSync(outFile, 'utf8')); } catch { data = null; }
  const checks: any[] = data?.checks ?? [];
  const bad = checks.filter((k) => !k.pass);
  const ok = !!data && checks.length > 0 && bad.length === 0 && !data.fatal && r.status === 0;
  if (!ok) failed++;
  rows.push({
    name: c.name,
    status: ok ? '通过' : '不通过',
    checks: checks.length - bad.length + '/' + checks.length,
    applied: data?.steps?.applied ? data.steps.applied.replaced + '/' + data.steps.applied.of + '（拒绝 ' + data.steps.applied.rejected + '）' : '',
    mismatches: data?.steps?.values?.mismatchCount ?? (data?.steps?.values?.skipped ? '无全局解码函数' : ''),
    failed: bad.map((k) => k.name).concat(data?.fatal ? ['FATAL ' + String(data.fatal).split('\n')[0]] : []).concat(!data ? ['没有结果文件（退出码 ' + r.status + '）：' + String(r.stdout || '').split('\n').slice(-3).join(' | ') + String(r.stderr || '').slice(-300)] : []),
    seconds: Math.round((Date.now() - t0) / 1000),
    result: c.out.replace('RUN', run),
  });
  console.log('  ' + (ok ? '通过' : '不通过') + ' ' + rows[rows.length - 1].checks + ' ' + rows[rows.length - 1].applied + (bad.length ? ' 失败：' + rows[rows.length - 1].failed.join('；') : ''));
});

console.log('\n真实网站回归（' + STAMP + '）');
for (const r of rows) console.log((r.status === '通过' ? '✅ ' : r.status === '不通过' ? '❌ ' : '⏭ ') + r.name + (r.checks ? '  检查 ' + r.checks : '') + (r.applied ? '  替换 ' + r.applied : '') + (r.mismatches !== '' && r.mismatches !== undefined ? '  与页面真值不一致 ' + r.mismatches : '') + (r.seconds ? '  ' + r.seconds + 's' : '') + (r.status === '不通过' ? '\n    ' + r.failed.join('\n    ') : ''));
// 汇总写在 real-ob-sites/_regression/（不上传）
mkdirSync(SITES + '_regression', { recursive: true });
writeFileSync(SITES + '_regression/regression-' + STAMP + '.json', JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
console.log('汇总：test/fixtures/real-ob-sites/_regression/regression-' + STAMP + '.json');
process.exit(failed ? 1 : 0);
