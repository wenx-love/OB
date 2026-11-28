// I1/I2：qccqcc 归档脚本的离线捕获装置（L2 固定源码，不访问网站）。
//   真实的部分：归档脚本字节、V8 执行、V8 调试器暂停与调用栈（子进程 --inspect-brk，经 WebSocket 走 CDP，与扩展连页面的方式相同）、
//              产品的 CaptureEngine / validateCaptures / dryRunReplacements / applyVerifiedReplacements。
//   替身的部分：页面环境（p47-qcc-vm-env.mjs），回调被立即调用，所以执行到的业务路径与真实页面不同。
// 结果只说明「产品在这份源码上会怎么判」，不是 L1 真机证据。逐位置的值与 reference/call-sites.json 对照（该参考由 Skill 在真实 Chrome 中取得）。
// Usage: RUN_NO=<id> MODE=inner|outer|both|discovered-high|discovered-medium npx tsx scripts/p47-qcc-offline-capture.mts
import { spawn } from 'node:child_process';
import { CaptureEngine } from '../src/extension/debugger/capture-engine.ts';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { computeCapturePlan } from '../src/core/capture-plan.ts';
import { discoverDecoders } from '../src/core/decoder-discovery.ts';
import { runPipeline } from '../test/helpers/real-site-compare.ts';

const RUN_NO = process.env.RUN_NO || String(Date.now());
const MODE = (process.env.MODE || 'both') as string;
const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/';
const OUT = `test/acceptance/p47-qcc-offline-run${RUN_NO}-${MODE}.json`;
if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
const SCRIPT_URL = 'http://qcc.local/combo.js';
const source = readFileSync(DIR + 'script.js', 'utf8');
const ref = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8'));

// 目标：手工指定外层(261)/内层(330)，或按产品的发现结果与置信度门槛选（模拟面板 startRuntimeCapture）
let targets: { functionName: string; start: number; plan: any }[];
if (MODE.startsWith('discovered-')) {
  const min = MODE === 'discovered-high' ? ['high'] : ['high', 'medium'];
  const disc = discoverDecoders(source, 'qcc', SCRIPT_URL);
  targets = disc.candidates.filter((c) => min.includes(c.confidence)).map((c) => ({ functionName: c.name!, start: c.location.start, plan: computeCapturePlan(source, c.location.start) }));
} else {
  const pick = MODE === 'inner' ? [330] : MODE === 'outer' ? [261] : [261, 330];
  targets = pick.map((start) => ({ functionName: '_0x374d', start, plan: computeCapturePlan(source, start) }));
}

// 子进程：--inspect-brk 启动，打印 ws 地址
const child = spawn(process.execPath, ['--inspect-brk=127.0.0.1:0', 'scripts/p47-qcc-vm-child.mjs', DIR + 'script.js', SCRIPT_URL], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise<string>((resolve, reject) => {
  let buf = '';
  child.stderr!.on('data', (d) => { buf += d; const m = /ws:\/\/\S+/.exec(buf); if (m) resolve(m[0]); });
  child.once('exit', (c) => reject(new Error('child exited ' + c + ' ' + buf)));
  setTimeout(() => reject(new Error('no ws url: ' + buf)), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let nextId = 0;
const waits = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
  const id = ++nextId; waits.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
});
const engineLogs: any[] = [];
const engine = new CaptureEngine(send, (ev) => { if (ev.kind !== 'capture' && engineLogs.length < 200) engineLogs.push(ev); }, { maxRecords: 20000, maxHits: 200000, watchdogMs: 60000 });
let scriptId = null as string | null;
let markers = 0;
let foreign = 0;
let armed: any = null;
const done = new Promise<void>((resolveDone) => {
  ws.onmessage = async (ev: any) => {
    const m = JSON.parse(String(ev.data));
    if (m.id) { const w = waits.get(m.id); if (w) { waits.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } return; }
    if (m.method === 'Debugger.scriptParsed' && m.params.url === SCRIPT_URL) scriptId = m.params.scriptId;
    else if (m.method === 'Debugger.resumed') engine.onResumed();
    else if (m.method === 'Debugger.paused') {
      if (engine.ownsPause(m.params)) { void engine.onPaused(m.params); return; }
      if (m.params.reason === 'Break on start') { await send('Debugger.resume'); return; }
      // 与扩展相同：目标脚本执行前的插桩暂停里布点（Node 的 vm 脚本要到执行时才发 scriptParsed）
      if (m.params.reason === 'instrumentation') {
        if (m.params.data?.url === SCRIPT_URL && !armed) {
          scriptId = m.params.data.scriptId;
          armed = await engine.start(targets.map((t) => ({ scriptId: scriptId!, scriptUrl: SCRIPT_URL, functionName: t.functionName, plan: t.plan })));
        }
        await send('Debugger.resume');
        return;
      }
      if (m.params.reason === 'other' && !(m.params.hitBreakpoints?.length)) { // 子进程的 debugger 同步点（ESM 帧的 url 为空，按「无命中断点」识别）
        markers++;
        if (markers === 1) {
          await send('Debugger.resume');
        } else {
          await engine.stop();
          const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__qccRun)', returnByValue: true });
          (globalThis as any).__run = JSON.parse(r.result.value);
          resolveDone();
          await send('Debugger.resume').catch(() => undefined);
        }
        return;
      }
      foreign++;
      await send('Debugger.resume');
    }
  };
});
await send('Runtime.enable');
await send('Debugger.enable');
await send('Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' });
await send('Runtime.runIfWaitingForDebugger');
const watchdog = setTimeout(() => { console.log('TIMEOUT'); child.kill(); process.exit(3); }, 10 * 60000);
await done;
clearTimeout(watchdog);
const run = (globalThis as any).__run;
const result = { captures: engine.getCaptures(), stats: engine.getStats(), foreign, logs: engineLogs };
ws.close();
child.kill();
if (!scriptId) throw new Error('scriptParsed not seen');
armed = { start: armed, scriptId };
const env = { errors: { length: run.callbackErrors }, stats: () => ({ calls: run.stubCalls }) };
const runMs = run.runMs;
const runError = run.runError;
const captures = result.captures;
const pipe: any = await runPipeline(captures, [{ scriptId: scriptId!, source, url: SCRIPT_URL }]);

// 逐位置对照参考
const key = (p: any) => p.lineNumber + ':' + p.columnNumber;
const refAt = new Map<string, any>(ref.sites.map((s: any) => [key(s), s]));
const callLocs = new Map<string, number>();
for (const c of captures) for (const l of c.callLocations ?? []) callLocs.set(key(l), (callLocs.get(key(l)) ?? 0) + 1);
const applied = pipe.applied.map((a: any) => {
  const r = refAt.get(key(a.position));
  let replaced: unknown; try { replaced = JSON.parse(a.replaced); } catch { replaced = a.replaced; }
  return { at: key(a.position), original: a.original, replaced, reference: r ? r.returnValue?.value : '(not in reference)', ok: !!r && r.returnValue?.value === replaced };
});
const count = (xs: string[]) => xs.reduce((m: Record<string, number>, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
const groups: any[] = pipe.report.groups ?? [];
const out = {
  schema: 'ob-recover.qcc-offline-capture/1', runNo: RUN_NO, mode: MODE, at: new Date().toISOString(), node: process.version,
  note: 'L2 fixed source in node:vm with a stub page environment; real V8 debugger: child process --inspect-brk, CDP over WebSocket, scripts armed at the beforeScriptExecution instrumentation pause; product CaptureEngine and pipeline. Not L1 evidence.',
  targets: targets.map((t) => ({ functionName: t.functionName, start: t.start, entry: t.plan.entry, supported: t.plan.supported })),
  run: { runMs, runError, callbackErrors: env.errors.length, stubCalls: env.stats().calls },
  engine: { start: armed.start, stats: result.stats, foreignPauses: result.foreign, logs: result.logs.slice(0, 20) },
  captures: {
    records: captures.length,
    byFunctionLocation: count(captures.map((c: any) => key(c.functionLocation))),
    distinctCallLocations: callLocs.size,
    callLocationsInReference: [...callLocs.keys()].filter((k) => refAt.has(k)).length,
    topCallLocations: [...callLocs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
  },
  validation: {
    groups: groups.length,
    byStatus: count(groups.map((g) => g.status)),
    reasonCodes: count(groups.flatMap((g) => (g.reasons ?? []).map((r: any) => r.code))),
    functions: (pipe.report.functions ?? []).map((f: any) => ({ key: f.key ?? f.functionName, suspect: f.suspect, reasons: f.reasons })),
  },
  dryRun: { candidates: pipe.dry.candidates.length, rejections: (pipe.dry.rejections ?? []).length, reasonCodes: count((pipe.dry.rejections ?? []).flatMap((r: any) => (r.reasons ?? []).map((x: any) => x.code))) },
  applied: { count: applied.length, matchReference: applied.filter((a: any) => a.ok).length, mismatch: applied.filter((a: any) => !a.ok).slice(0, 20) },
  sourceIntegrity: { after: pipe.afterHashes[scriptId!] },
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
const { engine: _e, ...brief } = out;
console.log(JSON.stringify({ ...brief, engineStats: out.engine.stats, engineStart: out.engine.start, applied: { count: out.applied.count, matchReference: out.applied.matchReference, mismatch: out.applied.mismatch.slice(0, 5) } }, null, 1));
console.log('wrote ' + OUT);
