import { describe, it, expect, vi, afterEach } from 'vitest';

// 2026-11-27 面板验收（test/acceptance/p47-scope-panel-run20261127-O1.json）观察到一次刷新让捕获目标的文档代次从 0 变为 2。
// 真实事件顺序（scripts/p47-reset-order-probe.mjs，Chrome 155，test/acceptance/p47-reset-order-run20261128-O1.json）：
// 刷新和导航都是 executionContextsCleared ×2 → executionContextCreated(isDefault) → scriptParsed…，没有 globalObjectCleared；
// 没有脚本的页面没有 scriptParsed；iframe 内导航不发清除事件。
// 规则：一次重置之后，到新文档的默认上下文出现之前，清除事件都属于同一次导航。
// 2026-11-28 Codex 独立复核的反例：没有脚本的页面连续导航两次被少算（旧规则以 scriptParsed 为边界）。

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
const context = (id: number, isDefault = true) => ({ context: { id, uniqueId: 'u' + id, origin: 'http://x', name: '', auxData: { isDefault, frameId: isDefault ? 'top' : 'iso' } } });
const CLEARED = 'Runtime.executionContextsCleared';
const CREATED = 'Runtime.executionContextCreated';

describe('cdp-client：一次导航只产生一次页面重置', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('真实刷新：清除 ×2 → 默认上下文 → 脚本，只算一次', async () => {
    const { fire, resets } = await load();
    fire(CLEARED);
    fire(CLEARED);
    fire(CREATED, context(2));
    fire('Debugger.scriptParsed', script('1'));
    expect(resets.length).toBe(1);
  });

  it('连续刷新两次算两次', async () => {
    const { fire, resets } = await load();
    for (const n of [2, 3]) {
      fire(CLEARED);
      fire(CLEARED);
      fire(CREATED, context(n));
      fire('Debugger.scriptParsed', script(String(n)));
    }
    expect(resets.length).toBe(2);
  });

  it('没有脚本的页面连续导航两次算两次（Codex 反例）', async () => {
    const { fire, resets } = await load();
    for (const n of [2, 3]) {
      fire(CLEARED);
      fire(CLEARED);
      fire(CREATED, context(n));
    }
    expect(resets.length).toBe(2);
  });

  it('旧版 Chrome 的 globalObjectCleared 与 executionContextsCleared（任意顺序、中间夹脚本）只算一次', async () => {
    const { fire, resets } = await load();
    fire('Debugger.globalObjectCleared');
    fire('Debugger.scriptParsed', script('1'));
    fire(CLEARED);
    fire(CREATED, context(2));
    fire(CLEARED);
    fire('Debugger.globalObjectCleared');
    fire(CREATED, context(3));
    expect(resets.length).toBe(2);
  });

  it('隔离世界（isDefault=false）的上下文不算新文档', async () => {
    const { fire, resets } = await load();
    fire(CLEARED);
    fire(CREATED, context(9, false));
    fire(CLEARED);
    fire(CREATED, context(2));
    expect(resets.length).toBe(1);
  });

  it('iframe 的默认上下文出现在主文档之后，不会让下一次导航少算', async () => {
    const { fire, resets } = await load();
    fire(CLEARED);
    fire(CLEARED);
    fire(CREATED, context(2));
    fire(CREATED, context(3));
    fire(CLEARED);
    fire(CLEARED);
    fire(CREATED, context(4));
    expect(resets.length).toBe(2);
  });
});
