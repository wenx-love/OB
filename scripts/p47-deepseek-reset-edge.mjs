// Independent edge probe for page-reset boundary: an iframe default execution context
// arriving before the top document default. This is a synthetic event order, not observed
// in Chrome 155 by p47-reset-order-probe.mjs (see test/acceptance/p47-reset-order-*.json).
// It is kept as a review artifact; it does not modify src/.
import process from 'node:process';

let fire;
globalThis.chrome = {
  runtime: {},
  debugger: {
    onEvent: { addListener(cb) { fire = cb; } },
    onDetach: { addListener() {} },
    attach(_t, _v, cb) { cb(); },
    detach(_t, cb) { cb(); },
    sendCommand(_t, _m, _p, cb) { cb({}); },
  },
};

const cdp = await import('../src/extension/debugger/cdp-client.ts');
let resets = 0;
cdp.setHooks({ onReset() { resets++; } });
await cdp.attach(1);
const CLEARED = 'Runtime.executionContextsCleared';
const CREATED = 'Runtime.executionContextCreated';
const context = (id, frameId) => ({ context: { id, uniqueId: 'u' + id, origin: 'http://x', name: '', auxData: { isDefault: true, frameId } } });

// One navigation: two clear events, an iframe's default context, then another clear
// and the main default. The real Chrome order is main default before iframe, so this
// order is synthetic.
for (const [method, params] of [
  [CLEARED, {}],
  [CLEARED, {}],
  [CREATED, context(2, 'iframe')],
  [CLEARED, {}],
  [CREATED, context(3, 'main')],
]) fire({ tabId: 1 }, method, params);

console.log(JSON.stringify({ synthetic: true, iframeBeforeMain: true, resets }, null, 2));
process.exitCode = 0;
