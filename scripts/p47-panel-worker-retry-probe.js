// Load before panel.js in a disposable copy of panel.html. QA only.
// The first analysis Worker runs the production module with a one-shot native fault
// on the fixture. All replacement Workers load the unmodified production URL.
(() => {
  const target = '/unified-view.js';
  const rows = [];
  const OriginalWorker = globalThis.Worker;
  let instances = 0;
  function note(type, details) {
    const row = { type, ...details };
    rows.push(row);
    console.info('P47_WORKER ' + JSON.stringify(row));
  }
  globalThis.Worker = class extends OriginalWorker {
    constructor(url, options) {
      const analysis = new URL(url, location.href).pathname.includes('/decoder-analysis.worker-');
      const instance = analysis ? ++instances : 0;
      super(instance === 1 ? new URL('qa-first-worker.js', location.href) : url, options);
      if (!analysis) return;
      this.instance = instance;
      this.targetRequests = new Set();
      note('worker', { instance, configuredUrl: String(url), module: options?.type });
      this.addEventListener('error', e => note('nativeError', { instance, trusted: e.isTrusted, message: e.message }));
      this.addEventListener('message', e => {
        if (this.targetRequests.has(e.data?.id)) {
          note('reply', { instance, id: e.data.id, trusted: e.isTrusted, ok: e.data.ok, analyzed: e.data.result?.analyzed, candidates: e.data.result?.candidates?.length });
        }
      });
    }
    postMessage(message, ...rest) {
      if (this.instance && message.scriptUrl?.endsWith(target)) {
        this.targetRequests.add(message.id);
        note('request', { instance: this.instance, id: message.id, scriptId: message.scriptId, url: message.scriptUrl, source: message.source });
      }
      return super.postMessage(message, ...rest);
    }
  };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const text = id => document.getElementById(id)?.textContent ?? '';
  const click = id => document.getElementById(id).click();
  async function until(label, fn, timeout = 30000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await delay(150);
    }
    throw new Error('timeout ' + label + ' | ' + text('rt-debugger-status') + ' | ' + text('rt-log').slice(-350));
  }
  function select() {
    const li = [...document.querySelectorAll('#script-list li')].find(el => el.title.endsWith(target));
    if (!li) return;
    li.click();
    return globalThis.__obRecoverPanel.resolveSelected();
  }
  async function run() {
    await until('panel initialized', () => globalThis.__obRecoverPanel);
    const page = await new Promise(resolve => chrome.devtools.inspectedWindow.eval('location.href', (url, ex) => resolve(ex ? '' : url)));
    if (!page.endsWith('/unified-view.html')) return;
    note('panel', { href: location.href, tab: chrome.devtools.inspectedWindow.tabId, page });
    click('btn-rt-connect');
    await until('connected', () => text('rt-debugger-status').includes('已连接'));
    await new Promise((resolve, reject) => chrome.devtools.inspectedWindow.eval(
      "document.getElementById('load-worker-fixture').click()", (_value, exception) => {
        if (exception) reject(new Error('missing controlled fixture button'));
        else resolve();
      }));
    const failed = await until('selected target visibly failed', () => {
      const status = select();
      return status?.kind === 'analysis-failed' && status.message.includes('P47 controlled native error') && status;
    });
    note('failedSelection', failed);
    click('btn-refresh-discovery');
    const ready = await until('retry committed to selection', () => {
      const status = select();
      return status?.kind === 'ok' && status;
    });
    const req = rows.filter(r => r.type === 'request');
    const err = rows.find(r => r.type === 'nativeError' && r.instance === req[0]?.instance && r.trusted && r.message.includes('P47 controlled native error'));
    const reply = rows.find(r => r.type === 'reply' && r.instance === req[1]?.instance && r.id === req[1]?.id && r.trusted && r.analyzed === true && r.candidates > 0);
    const pass = req.length === 2 && req[0].id !== req[1].id && req[0].instance !== req[1].instance && req[0].scriptId === req[1].scriptId && req[0].source === req[1].source && req[0].url === req[1].url && ready.scriptId === req[1].scriptId && !!err && !!reply;
    const sourceHash = req[0] && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(req[0].source))), b => b.toString(16).padStart(2, '0')).join('');
    return { pass, sourceHash, ready, rows: rows.map(({source, ...r}) => r), retryButton:'btn-refresh-discovery' };
  }
  async function finish() {
    let result;
    try { result = await run(); }
    catch (error) { result = { pass:false, error:String(error), rows:rows.map(({source, ...r}) => r) }; }
    if (!result) return;
    console.error('P47_BROWSER_RESULT ' + btoa(unescape(encodeURIComponent(JSON.stringify(result)))) + ' END_P47');
    const output = document.createElement('pre');
    output.id = 'p47-worker-evidence';
    output.textContent = JSON.stringify(result);
    document.body.prepend(output);
  }
  window.addEventListener('load', () => { void finish(); }, { once: true });
})();
