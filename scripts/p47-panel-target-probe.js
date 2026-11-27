// Evaluated in the real extension panel before navigating the dedicated test tab.
(function installTargetProbe(expected) {
  const log = document.getElementById('runtime-log');
  const state = { url: expected.url, requests: [], discoveredAt: null, committedAt: null };
  function recordDiscovery(records) {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const line = node.textContent || '';
        if (line.includes('发现脚本 [') && line.endsWith(': ' + expected.url)) {
          state.discoveredAt ??= performance.now();
        }
      }
    }
  }
  const observer = new MutationObserver(recordDiscovery);
  observer.observe(log, { childList: true });
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (!message || message.scriptUrl !== expected.url) return send.call(this, message, ...rest);
    recordDiscovery(observer.takeRecords());
    const request = {
      requestId: message.id, scriptId: message.scriptId, length: message.source.length,
      dispatchedAt: performance.now(), receivedAt: null, digest: null, digestError: null, reply: null,
    };
    state.requests.push(request);
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(message.source)).then(bytes => {
      request.digest = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
    }).catch(error => { request.digestError = String(error); });
    const stop = () => {
      this.removeEventListener('message', onMessage);
      this.removeEventListener('error', onError);
      this.removeEventListener('messageerror', onError);
    };
    const onMessage = event => {
      const data = event.data;
      if (!data || data.id !== request.requestId) return;
      request.receivedAt = performance.now();
      request.reply = {
        ok: data.ok === true && data.result?.analyzed === true,
        candidates: data.result?.candidates?.length ?? null,
        error: data.error || data.result?.error || null,
      };
      stop();
    };
    const onError = event => {
      request.receivedAt = performance.now();
      request.reply = { ok: false, error: event.message || event.type };
      stop();
    };
    this.addEventListener('message', onMessage);
    this.addEventListener('error', onError);
    this.addEventListener('messageerror', onError);
    try { return send.call(this, message, ...rest); }
    catch (error) { onError({ message: String(error) }); throw error; }
  };
  // A single request in a fresh document makes the panel's selection check attributable to that request.
  globalThis.__p47TargetSample = () => {
    const rows = Array.from(document.querySelectorAll('#script-list li')).filter(el => el.title === expected.url);
    if (rows.length === 1 && !rows[0].classList.contains('active')) rows[0].click();
    const selected = rows.length === 1 && rows[0].classList.contains('active');
    const resolution = selected ? globalThis.__obRecoverPanel.resolveSelected() : null;
    const request = state.requests[0];
    let status = 'awaiting-dispatch';
    if (rows.length > 1 || state.requests.length > 1) status = 'ambiguous';
    else if (resolution?.kind === 'ambiguous') status = 'ambiguous';
    else if (request?.digest && request.digest !== expected.sha256) status = 'version-mismatch';
    else if (request?.digestError) status = 'digest-error';
    else if (request?.reply?.ok === false || resolution?.kind === 'analysis-failed') {
      const reason = request?.reply?.error || resolution?.message || '';
      if (reason.includes('队列已满')) status = 'queue-full';
      else if (reason.includes('超时')) status = 'timed-out';
      else if (/取消|关闭|重置/.test(reason)) status = 'canceled';
      else status = 'failed';
    }
    else if (request?.reply?.ok === true && request.digest === expected.sha256 &&
             resolution?.kind === 'ok' && resolution.scriptId === request.scriptId) {
      status = 'committed';
      state.committedAt ??= performance.now();
    } else if (request?.reply) status = 'awaiting-commit';
    else if (request) status = 'running';
    else if (state.discoveredAt !== null) status = 'awaiting-worker';
    return { ...state, status, selected, resolution };
  };
  return true;
})
