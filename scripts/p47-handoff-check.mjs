// Local integration regressions. Run with node --import tsx scripts/p47-handoff-check.mjs.
import { readFileSync } from 'node:fs';
import { parseCode } from '../src/core/parser.ts';
import { computeCapturePlan } from '../src/core/capture-plan.ts';
import { DEFAULT_STRATEGY, selectTargets } from '../src/core/capture-strategy.ts';
import { discoverDecoders } from '../src/core/decoder-discovery.ts';
import { CaptureEngine } from '../src/extension/debugger/capture-engine.ts';
import { createScopeState, handleInstrumentation, makeScope, onScopePageReset } from '../src/extension/debugger/capture-scope.ts';
import { DecoderAnalysisClient } from '../src/extension/devtools/decoder-analysis-client.ts';

const source = readFileSync(new URL('../test-pages/capture-scope-a.js', import.meta.url), 'utf8');
const url = 'http://127.0.0.1/capture-scope-a.js';
function targets(scriptId, scriptUrl, text) {
  const analysis = discoverDecoders(text, scriptId, scriptUrl);
  const ast = parseCode(text);
  return selectTargets(analysis.candidates, DEFAULT_STRATEGY).map(candidate => ({
    scriptId, scriptUrl, functionName: candidate.name, plan: computeCapturePlan(text, candidate.location.start, ast),
  }));
}

async function checkScope() {
  const scope = createScopeState(makeScope('review', 'original', url, source));
  let seq = 0;
  const engine = new CaptureEngine(async method => method === 'Debugger.setBreakpoint' ? { breakpointId: 'bp' + ++seq } : {}, () => {});
  const deps = {
    getUrl: () => url,
    getSource: async () => source,
    buildTargets: targets,
    arm: found => engine.start(found),
    disarm: id => engine.revokeScript(id),
    log() {},
  };
  try {
    onScopePageReset(scope);
    await handleInstrumentation(scope, 'copy-1', deps);
    const armedBeforeDuplicate = engine.getBreakpointsByScript()['copy-1'] ?? 0;
    await handleInstrumentation(scope, 'copy-2', deps);
    const byScript = engine.getBreakpointsByScript();
    const duplicate = { armedBeforeDuplicate, status: scope.status, bound: scope.boundScriptId, byScript, ownsFirstPause: engine.ownsPause({ hitBreakpoints: ['bp1'] }) };

    engine.softReset('page');
    onScopePageReset(scope);
    let finishRead;
    const previousDocument = handleInstrumentation(scope, 'previous-document', {
      ...deps, getSource: () => new Promise(resolve => { finishRead = resolve; }),
    });
    engine.softReset('page');
    onScopePageReset(scope);
    finishRead(source);
    await previousDocument;
    const late = { status: scope.status, bound: scope.boundScriptId, byScript: engine.getBreakpointsByScript() };
    return [
      { name: 'A-duplicate', passed: armedBeforeDuplicate > 0 && duplicate.status === 'ambiguous' && duplicate.bound === null && Object.keys(byScript).length === 0, actual: duplicate },
      { name: 'A-late-source', passed: late.status === 'awaiting-rebind' && late.bound === null && !Object.keys(late.byScript).length, actual: late },
    ];
  } finally { engine.reset('cleanup'); }
}

async function checkWorker(includeWaiterRetry) {
  const workers = [];
  let autoReply = false;
  const job = { scriptId: 'A', scriptUrl: url, source };
  const reply = (worker, request) => worker.onmessage({ data: {
    id: request.id, ok: true, result: discoverDecoders(request.source, request.scriptId, request.scriptUrl),
  } });
  const client = new DecoderAnalysisClient({ timeoutMs: 2000, createWorker() {
    const worker = {
      sent: [],
      postMessage(request) {
        this.sent.push(request);
        if (autoReply) queueMicrotask(() => reply(this, request));
      },
      terminate() {},
    };
    workers.push(worker);
    return worker;
  } });
  try {
    const first = client.analyze(job);
    const joined = includeWaiterRetry ? client.analyze(job) : null;
    workers[0].onerror({ message: 'controlled transport failure' });
    const failed = await first;
    autoReply = true;
    const retried = await client.analyze(job);
    const attempts = workers.flatMap(w => w.sent).filter(r => r.scriptId === 'A').length;
    const invalidResult = await client.analyze({ ...job, scriptId: 'invalid', source: 'function {' });
    const parseError = invalidResult.kind === 'error' ? invalidResult.error : invalidResult.result.error;
    const finalTask = client.taskSnapshot().recent.filter(task => task.scriptId === 'invalid').at(-1);
    const checks = [
      { name: 'B-retry', passed: failed.kind === 'error' && retried.kind === 'result' && retried.result.analyzed && attempts === 2,
        actual: { first: failed.kind, retry: retried.kind, attempts } },
      { name: 'B-parse-status', passed: !!parseError && invalidResult.result?.analyzed !== true && finalTask?.status === 'failed',
        actual: { analyzed: invalidResult.result?.analyzed, parseError, taskStatus: finalTask?.status } },
    ];
    if (joined) {
      const joinedOutcome = await joined;
      checks.push({
        name: 'B-waiter-retry',
        passed: failed.kind === 'error' && joinedOutcome.kind === 'error' && joinedOutcome.error === failed.error && retried.kind === 'result',
        actual: { first: failed.kind, firstError: failed.error, joined: joinedOutcome.kind, joinedError: joinedOutcome.error ?? null, retry: retried.kind, attempts },
      });
    }
    return checks;
  } finally { client.dispose(); }
}

const checks = [...await checkScope(), ...await checkWorker(process.argv.includes('--with-waiter'))];
console.log(JSON.stringify(checks, null, 2));
process.exitCode = checks.every(check => check.passed) ? 0 : 1;
