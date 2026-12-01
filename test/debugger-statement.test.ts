import { describe, it, expect, vi, afterEach } from 'vitest';
import { isDebuggerStatementAt, offsetInScript, muteBreakpointParams } from '../src/core/debugger-statement.js';

// 2026-12-01 用户：「这个网站有无限 debug，导致面板直接卡死」。暂停在页面的 debugger 语句上：设「这里不再暂停」并继续运行，不交给面板
const FN_SRC = '(function anonymous(\n) {\ndebugger\n})'; // Function("debugger") 生成的匿名脚本

describe('判断暂停位置是不是 debugger 语句', () => {
  it('Function("debugger") 生成的匿名脚本：第 3 行第 1 列', () => {
    expect(isDebuggerStatementAt(FN_SRC, 2, 0)).toBe(true);
    expect(isDebuggerStatementAt(FN_SRC, 0, 0)).toBe(false);
  });
  it('普通脚本里的 debugger; 与断点所在的普通语句', () => {
    const src = 'var a = 1;\nfunction f() { debugger; return a; }\nf();';
    expect(isDebuggerStatementAt(src, 1, 15)).toBe(true);
    expect(isDebuggerStatementAt(src, 1, 25)).toBe(false); // return a
    expect(isDebuggerStatementAt(src, 2, 0)).toBe(false);
    expect(isDebuggerStatementAt('var debuggerX = 1;', 0, 4)).toBe(false); // 只是名字开头相同
  });
  it('内联脚本：位置按 HTML 算，减去脚本起始行列', () => {
    const src = 'debugger;\nx();';
    expect(offsetInScript(src, 10, 8, 10, 8)).toBe(0);
    expect(isDebuggerStatementAt(src, 10, 8, 10, 8)).toBe(true);
    expect(isDebuggerStatementAt(src, 11, 0, 10, 8)).toBe(false);
    expect(offsetInScript(src, 9, 0, 10, 8)).toBe(-1);
  });
  it('「这里不再暂停」：有哈希按哈希（同样内容的脚本以后也生效），没有按 URL，再没有按脚本编号；条件都是 false', () => {
    const loc = { scriptId: '7', lineNumber: 2, columnNumber: 0 };
    expect(muteBreakpointParams(loc, { hash: 'abc', url: '' })).toEqual({ method: 'Debugger.setBreakpointByUrl', params: { scriptHash: 'abc', lineNumber: 2, columnNumber: 0, condition: 'false' }, key: 'h:abc:2:0' });
    expect(muteBreakpointParams(loc, { url: 'https://x/a.js' }).params).toEqual({ url: 'https://x/a.js', lineNumber: 2, columnNumber: 0, condition: 'false' });
    expect(muteBreakpointParams(loc, undefined)).toEqual({ method: 'Debugger.setBreakpoint', params: { location: { scriptId: '7', lineNumber: 2, columnNumber: 0 }, condition: 'false' }, key: 's:7:2:0' });
  });
});

type EventListener = (source: { tabId?: number }, method: string, params?: unknown) => void;

async function load(sources: Record<string, string>) {
  vi.resetModules();
  const listeners: EventListener[] = [];
  const sent: { method: string; params: any }[] = [];
  vi.stubGlobal('chrome', {
    runtime: {},
    debugger: {
      onEvent: { addListener: (l: EventListener) => listeners.push(l) },
      onDetach: { addListener: () => undefined },
      attach: (_t: unknown, _v: string, cb: () => void) => cb(),
      detach: (_t: unknown, cb: () => void) => cb(),
      sendCommand: (_t: unknown, m: string, p: any, cb: (r?: unknown) => void) => {
        sent.push({ method: m, params: p });
        if (m === 'Debugger.getScriptSource') return cb({ scriptSource: sources[p.scriptId] ?? '' });
        if (m === 'Debugger.setBreakpointByUrl' || m === 'Debugger.setBreakpoint') return cb({ breakpointId: 'bp' + sent.length });
        cb({});
      },
    },
  });
  const cdp = await import('../src/extension/debugger/cdp-client.js');
  const events: any[] = [];
  cdp.addEventListener((_tab, msg: any) => { if (msg.event && msg.event.kind !== 'log') events.push(msg.event); });
  await cdp.attach(1, { instrumentation: false });
  const fire = (method: string, params: unknown = {}) => listeners.forEach((l) => l({ tabId: 1 }, method, params));
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { cdp, fire, sent, events, settle };
}

const paused = (scriptId: string, lineNumber: number, columnNumber: number, extra: any = {}) => ({
  reason: 'other',
  callFrames: [{ callFrameId: 'f0', functionName: '', location: { scriptId, lineNumber, columnNumber }, url: '' }],
  ...extra,
});
const parsed = (scriptId: string, hash: string, url = '') => ({ scriptId, url, startLine: 0, startColumn: 0, endLine: 3, endColumn: 2, hash });

describe('cdp-client：自动跳过页面里的 debugger 语句（无限 debugger）', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('连接时把匿名脚本列入本会话的忽略列表（V8 要所有调试会话都忽略才跳过）', async () => {
    const { sent } = await load({});
    expect(sent.find((x) => x.method === 'Debugger.setBlackboxPatterns')?.params).toEqual({ patterns: [], skipAnonymous: true });
  });

  it('停在 Function("debugger") 生成的匿名脚本上：直接继续运行、不设断点（按哈希设会让递归生成的反调试卡死页面），面板收不到这次暂停和恢复', async () => {
    const { fire, sent, events, settle } = await load({ '50': FN_SRC, '51': FN_SRC });
    fire('Debugger.scriptParsed', parsed('50', 'h50'));
    fire('Debugger.paused', paused('50', 2, 0));
    await settle();
    expect(sent.some((x) => x.method === 'Debugger.setBreakpointByUrl' || x.method === 'Debugger.setBreakpoint')).toBe(false);
    expect(sent.some((x) => x.method === 'Debugger.resume')).toBe(true);
    fire('Debugger.resumed');
    fire('Debugger.scriptParsed', parsed('51', 'h50'));
    fire('Debugger.paused', paused('51', 2, 0));
    await settle();
    fire('Debugger.resumed');
    expect(sent.filter((x) => x.method === 'Debugger.resume').length).toBe(2);
    expect(events.filter((e) => e.kind === 'paused' || e.kind === 'resumed')).toEqual([]);
  });

  it('有 URL 的脚本里的 debugger：在那个位置设「这里不再暂停」（按哈希）并继续运行', async () => {
    const SRC_URL = 'var a = 1;\nfunction f() { debugger; return a; }';
    const { fire, sent, events, settle } = await load({ '9': SRC_URL });
    fire('Debugger.scriptParsed', parsed('9', 'h9', 'https://x/a.js'));
    fire('Debugger.paused', paused('9', 1, 15));
    await settle();
    expect(sent.find((x) => x.method === 'Debugger.setBreakpointByUrl')?.params).toEqual({ scriptHash: 'h9', lineNumber: 1, columnNumber: 15, condition: 'false' });
    expect(sent.some((x) => x.method === 'Debugger.resume')).toBe(true);
    expect(events.filter((e) => e.kind === 'paused').length).toBe(0);
  });

  it('3 秒内匿名脚本里的 debugger 暂停 10 次：发出一次反调试风暴提示（同一次页面加载只提示一次）', async () => {
    const src: Record<string, string> = {};
    for (let i = 0; i < 15; i++) src[String(100 + i)] = FN_SRC;
    const { fire, events, settle } = await load(src);
    for (let i = 0; i < 15; i++) {
      fire('Debugger.scriptParsed', parsed(String(100 + i), 'h'));
      fire('Debugger.paused', paused(String(100 + i), 2, 0));
      await settle();
      fire('Debugger.resumed');
    }
    const storms = events.filter((e) => e.kind === 'antidebug-storm');
    expect(storms.length).toBe(1);
    expect(storms[0]).toMatchObject({ count: 10, seconds: 3 });
  });

  it('你自己的断点（不是 debugger 语句）照常交给面板，不自动继续', async () => {
    const { fire, sent, events, settle } = await load({ '9': 'var a = 1;\nfunction f() { return a; }' });
    fire('Debugger.scriptParsed', parsed('9', 'h9', 'https://x/a.js'));
    fire('Debugger.paused', paused('9', 1, 15));
    await settle();
    expect(events.filter((e) => e.kind === 'paused').length).toBe(1);
    expect(sent.some((x) => x.method === 'Debugger.resume')).toBe(false);
    expect(sent.some((x) => x.method === 'Debugger.setBreakpointByUrl')).toBe(false);
    fire('Debugger.resumed');
    expect(events.filter((e) => e.kind === 'resumed').length).toBe(1);
  });

  it('本插件自己的断点（hitBreakpoints 非空）不检查，直接交出去', async () => {
    const { fire, sent, events, settle } = await load({ '50': FN_SRC });
    fire('Debugger.paused', paused('50', 2, 0, { hitBreakpoints: ['mine'] }));
    await settle();
    expect(events.filter((e) => e.kind === 'paused').length).toBe(1);
    expect(sent.some((x) => x.method === 'Debugger.getScriptSource')).toBe(false);
  });

  it('设置里关掉：debugger 语句照常暂停，已设的「这里不再暂停」撤掉', async () => {
    const SRC_URL = 'var a = 1;\nfunction f() { debugger; return a; }';
    const { cdp, fire, sent, events, settle } = await load({ '50': SRC_URL });
    fire('Debugger.scriptParsed', parsed('50', 'h50', 'https://x/a.js'));
    fire('Debugger.paused', paused('50', 1, 15));
    await settle();
    fire('Debugger.resumed');
    cdp.setSkipDebuggerStatements(1, false);
    await settle();
    expect(sent.some((x) => x.method === 'Debugger.removeBreakpoint')).toBe(true);
    fire('Debugger.paused', paused('50', 1, 15));
    await settle();
    expect(events.filter((e) => e.kind === 'paused').length).toBe(1);
  });

  it('判断期间 DevTools 已经恢复运行：不再恢复，也不交给面板', async () => {
    const { fire, sent, events, settle } = await load({ '50': FN_SRC });
    fire('Debugger.scriptParsed', parsed('50', 'h50'));
    fire('Debugger.paused', paused('50', 2, 0));
    fire('Debugger.resumed'); // 取源码还没回来，DevTools 先恢复了
    await settle();
    expect(sent.some((x) => x.method === 'Debugger.resume')).toBe(false);
    expect(events.filter((e) => e.kind === 'paused').length).toBe(0);
  });
});
