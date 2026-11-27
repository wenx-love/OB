import { describe, it, expect, vi, afterEach } from 'vitest';

// 真实 Chrome 中一次刷新会依次收到 Debugger.globalObjectCleared 与 Runtime.executionContextsCleared。
// 2026-11-27 面板验收（test/acceptance/p47-scope-panel-run20261127-O1.json）观察到一次刷新让捕获目标的文档代次从 0 变为 2。
// 修复后：两次重置之间没有新脚本解析时只算一次；新文档出现脚本后，下一次导航照常重置。

type EventListener = (source: { tabId?: number }, method: string, params?: unknown) => void;

async function load() {
  vi.resetModules();
  const listeners: EventListener[] = [];
  vi.stubGlobal('chrome', {
    runtime: {},
    debugger: {
      onEvent: { addListener: (l: EventListener) => listeners.push(l) },
      onDetach: { addListener: () => undefined },
      attach: (_t: unknown, _v: string, cb: () => void) => cb(),
      detach: (_t: unknown, cb: () => void) => cb(),
      sendCommand: (_t: unknown, _m: string, _p: unknown, cb: (r?: unknown) => void) => cb({}),
    },
  });
  const cdp = await import('../src/extension/debugger/cdp-client.js');
  const resets: string[] = [];
  cdp.setHooks({ onReset: (_tab: number, reason: string) => resets.push(reason) } as any);
  await cdp.attach(1, { instrumentation: false });
  const fire = (method: string, params: unknown = {}) => listeners.forEach((l) => l({ tabId: 1 }, method, params));
  return { fire, resets };
}

const script = (id: string) => ({ scriptId: id, url: 'http://x/a.js', startLine: 0, startColumn: 0, endLine: 1, endColumn: 0, executionContextId: 1, hash: '' });

describe('cdp-client：一次导航只产生一次页面重置', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('globalObjectCleared + executionContextsCleared 合并为一次', async () => {
    const { fire, resets } = await load();
    fire('Debugger.globalObjectCleared');
    fire('Runtime.executionContextsCleared');
    expect(resets.length).toBe(1);
  });

  it('新文档解析出脚本之后的下一次导航照常重置（顺序颠倒也一样）', async () => {
    const { fire, resets } = await load();
    fire('Runtime.executionContextsCleared');
    fire('Debugger.globalObjectCleared');
    fire('Debugger.scriptParsed', script('1'));
    fire('Debugger.globalObjectCleared');
    fire('Runtime.executionContextsCleared');
    expect(resets.length).toBe(2);
  });
});
