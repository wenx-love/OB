// Independent review of the restored view and the page-reset hook. No browser or network needed.
import { runInNewContext } from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.ts';
import { drive } from '../test/helpers/capture-driver.ts';
import { runPipeline } from '../test/helpers/real-site-compare.ts';

const checks = [];
function check(name, expected, actual) {
  checks.push({ name, pass: JSON.stringify(expected) === JSON.stringify(actual), expected, actual });
}
function evaluate(source) {
  try { return { value: runInNewContext(source, {}, { timeout: 1000 }) }; }
  catch (error) { return { error: error.name }; }
}
async function staticView(source) {
  return buildRestoredView({ scriptId: 'review', url: 'review.js', source }, null);
}
const semanticCases = [
  ['literal-and-binding-guard', 'function f(undefined, NaN) { return [undefined + 1, NaN + 2, 1 + 2]; } f(5, 7)'],
  ['hoist-and-block-guard', 'function f(){let x=7; if(true){let x=8;} if(false){var y;} return [x,typeof y];} f()'],
  ['conditional-method-receiver', 'const o = {m(){return this === o}}; (true ? o.m : 0)()'],
  ['conditional-delete', 'const o = {x:1}; delete (true ? o.x : 0); "x" in o'],
  ['conditional-typeof', 'typeof (true ? missingBinding : 0)'],
  ['fold-created-directive', 'function f(){"use " + "strict"; return this === undefined;} f()'],
];
for (const [name, source] of semanticCases) {
  const view = await staticView(source);
  check(name, evaluate(source), evaluate(view.code));
}

for (const [name, newline] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r'], ['LS', '\u2028'], ['PS', '\u2029']]) {
  const secondLine = 'const t = "😀"; const n = 1 + 2;';
  const view = await staticView('const a=0;' + newline + secondLine);
  const change = view.changes.find(c => c.rule === 'fold-literals');
  check('original-position-' + name, { line: 2, column: secondLine.indexOf('1 + 2'), original: '1 + 2', exact: true },
    change && { line: change.line, column: change.column, original: change.original, exact: change.exact });
}

const lines = ['function dec(n){return n===0 ? "a-longer-result" : "b";}', 'function run(){', '  return [dec(0) + "!", dec(1) + "?", 1 + 2];', '}', 'run();'];
const source = lines.join('\n');
const { captures, script } = await drive(source, { wrap: ['dec'], scriptId: 'mapped' });
const { dry } = await runPipeline(captures, [script]);
const view = await buildRestoredView(script, dry);
const expectedExpressions = ['dec(0)', 'dec(0) + "!"', 'dec(1)', 'dec(1) + "?"', '1 + 2'];
check('runtime-before-fold-and-original-spans', {
  applied: 2, result: ['a-longer-result!', 'b?', 3],
  spans: expectedExpressions.map(s => [3, lines[2].indexOf(s), s, true]),
}, {
  applied: view.runtime.applied.length, result: evaluate(view.code).value,
  spans: view.changes.filter(c => c.line === 3).map(c => [c.line, c.column, c.original, c.exact]),
});

// Chrome events are controlled here. These are sequences sent to the production listener.
let fire;
globalThis.chrome = { runtime: {}, debugger: {
  onEvent: { addListener(cb) { fire = cb; } }, onDetach: { addListener() {} },
  attach(_target, _version, cb) { cb(); }, detach(_target, cb) { cb(); },
  sendCommand(_target, _method, _params, cb) { cb({}); },
} };
const cdp = await import('../src/extension/debugger/cdp-client.ts');
const counts = new Map();
cdp.setHooks({ onReset(tab) { counts.set(tab, 1 + (counts.get(tab) ?? 0)); } });
const globalClear = 'Debugger.globalObjectCleared';
const runtimeClear = 'Runtime.executionContextsCleared';
const parsed = 'Debugger.scriptParsed';
const context = 'Runtime.executionContextCreated';
async function resetCount(tab, events) {
  await cdp.attach(tab);
  for (const method of events) {
    const params = method === parsed ? { scriptId:'42', url:'', startLine:0, startColumn:0 } :
      method === context ? { context:{ id:tab, uniqueId:'doc-' + tab, origin:'file://', auxData:{isDefault:true,frameId:'top'} } } : {};
    fire({tabId:tab}, method, params);
  }
  return counts.get(tab) ?? 0;
}
check('adjacent-clear-pair', 1, await resetCount(1, [globalClear, runtimeClear]));
check('two-navigations-with-script', 2, await resetCount(2, [globalClear, runtimeClear, parsed, globalClear, runtimeClear]));
check('clear-pair-with-interleaved-script', 1, await resetCount(3, [globalClear, parsed, runtimeClear]));
check('two-navigations-without-script', 2, await resetCount(4, [globalClear, runtimeClear, context, globalClear, runtimeClear]));
console.log(JSON.stringify(checks, null, 2));
process.exitCode = checks.every(c => c.pass) ? 0 : 1;
