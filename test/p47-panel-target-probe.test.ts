/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import probe from '../scripts/p47-panel-target-probe.js?raw';

const url = 'http://127.0.0.1/app.js';
const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function setup() {
  class TestWorker extends EventTarget {
    postMessage(_message: unknown) { /* no transport in this test */ }
  }
  let active = false;
  const row = { title: url, click: () => { active = true; }, classList: { contains: () => active } };
  const resolveSelected = vi.fn<() => { kind: string; scriptId?: string; message?: string }>(() => ({ kind: 'not-analyzed' }));
  vi.stubGlobal('Worker', TestWorker);
  vi.stubGlobal('document', { getElementById: () => ({}), querySelectorAll: () => [row] });
  vi.stubGlobal('MutationObserver', class { observe() {} takeRecords() { return []; } });
  vi.stubGlobal('__obRecoverPanel', { resolveSelected });
  vi.stubGlobal('__p47TargetSample', undefined);
  new Function('return (' + probe + '\n)')()({ url, sha256 });
  const worker = new TestWorker();
  const sample = () => (globalThis as any).__p47TargetSample();
  return {
    resolveSelected, sample,
    dispatch: (id = 1, scriptUrl = url, source = 'abc') => worker.postMessage({ id, scriptUrl, scriptId: 'A', source }),
    reply: (id: number, analyzed: boolean) => worker.dispatchEvent(new MessageEvent('message', {
      data: { id, ok: true, result: { analyzed, candidates: [], error: analyzed ? undefined : 'parse failed' } },
    })),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('performance acceptance tracks the selected script and request', () => {
  it('requires the matching reply and a committed panel selection, even for zero candidates', async () => {
    const h = setup();
    h.dispatch();
    h.reply(99, true);
    await vi.waitFor(() => expect(h.sample().requests[0].digest).toBe(sha256));
    expect(h.sample().status).toBe('running');
    h.reply(1, true);
    h.resolveSelected.mockReturnValue({ kind: 'ok', scriptId: 'B' });
    expect(h.sample().status).toBe('awaiting-commit');
    h.resolveSelected.mockReturnValue({ kind: 'ok', scriptId: 'A' });
    expect(h.sample()).toMatchObject({ status: 'committed', requests: [{ requestId: 1, reply: { candidates: 0 } }] });
  });

  it('reports target failure even after several successes on another script', () => {
    const h = setup();
    h.resolveSelected.mockReturnValue({ kind: 'ok', scriptId: 'A' });
    for (let id = 10; id < 18; id++) {
      h.dispatch(id, url + '?other');
      h.reply(id, true);
    }
    expect(h.sample().requests).toHaveLength(0);
    h.dispatch();
    h.reply(1, false);
    expect(h.sample().status).toBe('failed');
  });

  it('rejects a successful reply for changed source at the same URL', async () => {
    const h = setup();
    h.resolveSelected.mockReturnValue({ kind: 'ok', scriptId: 'A' });
    h.dispatch(1, url, 'abd');
    h.reply(1, true);
    await vi.waitFor(() => expect(h.sample().status).toBe('version-mismatch'));
  });

  it('does not attribute an ambiguous retry in this single-request measurement', () => {
    const h = setup();
    h.dispatch(1);
    h.dispatch(2);
    h.reply(2, true);
    expect(h.sample().status).toBe('ambiguous');
  });

  it.each([['队列已满', 'queue-full'], ['分析超时', 'timed-out'], ['取消', 'canceled']])(
    'keeps %s distinct from success', (message, status) => {
      const h = setup();
      h.resolveSelected.mockReturnValue({ kind: 'analysis-failed', message });
      expect(h.sample().status).toBe(status);
    },
  );
});
