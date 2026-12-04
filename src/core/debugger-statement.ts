/**
 * 2026-12-01 用户：「这个网站有无限 debug，导致面板直接卡死」（jianyu360）。
 *
 * 页面的反调试反复执行 `debugger` 语句（setInterval、递归、Function("debugger")()、eval("debugger")）。插件自己的 CDP 会话
 * 打开了 Debugger，每一次都收到暂停，面板对每次暂停都去自动解码，就卡死了。
 *
 * 做法与 DevTools 的「Never pause here」相同（web-protocol-recovery Skill 的 browser-hooks 也要求反调试用调试器控制，
 * 不改页面的定时器、Function、console）：暂停在 `debugger` 语句上时，在这个位置设一个条件为 false 的断点
 * （V8 会让同一位置的 debugger 语句不再暂停），然后继续运行；这次暂停不交给面板。
 * 匿名脚本（Function、eval 生成）按脚本内容的哈希设，之后再生成的同样内容的脚本也不再暂停。
 *
 * 本文件只放不依赖 chrome 的判断，便于单测。
 */

/** CDP 位置（资源坐标：内联脚本的行列从 HTML 开头算）换成脚本源码里的偏移 */
export function offsetInScript(source: string, lineNumber: number, columnNumber: number, startLine = 0, startColumn = 0): number {
  const line = lineNumber - startLine;
  if (line < 0) return -1;
  let off = 0;
  for (let i = 0; i < line; i++) {
    const nl = source.indexOf('\n', off);
    if (nl < 0) return -1;
    off = nl + 1;
  }
  const col = line === 0 ? columnNumber - startColumn : columnNumber;
  if (col < 0) return -1;
  return off + col;
}

/** 暂停位置是不是一条 `debugger` 语句（允许位置前后几个空白） */
export function isDebuggerStatementAt(source: string, lineNumber: number, columnNumber: number, startLine = 0, startColumn = 0): boolean {
  const off = offsetInScript(source, lineNumber, columnNumber, startLine, startColumn);
  if (off < 0 || off > source.length) return false;
  return /^[ \t]{0,8}debugger(?![\w$])/.test(source.slice(off, off + 24));
}

/** 「这里不再暂停」断点的参数：有哈希按哈希（同样内容的脚本以后也生效），否则有 URL 按 URL，都没有按脚本编号 */
export function muteBreakpointParams(
  loc: { scriptId: string; lineNumber: number; columnNumber: number },
  meta: { hash?: string; url?: string } | undefined,
): { method: 'Debugger.setBreakpointByUrl' | 'Debugger.setBreakpoint'; params: Record<string, unknown>; key: string } {
  const at = { lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
  if (meta?.hash) return { method: 'Debugger.setBreakpointByUrl', params: { scriptHash: meta.hash, ...at, condition: 'false' }, key: 'h:' + meta.hash + ':' + at.lineNumber + ':' + at.columnNumber };
  if (meta?.url) return { method: 'Debugger.setBreakpointByUrl', params: { url: meta.url, ...at, condition: 'false' }, key: 'u:' + meta.url + ':' + at.lineNumber + ':' + at.columnNumber };
  return { method: 'Debugger.setBreakpoint', params: { location: { scriptId: loc.scriptId, ...at }, condition: 'false' }, key: 's:' + loc.scriptId + ':' + at.lineNumber + ':' + at.columnNumber };
}

// ── 2026-12-04 用户：「这个网站有无限debugger插件过不了……需要过所有的debugger」（mashangpa 第 8 题） ──
// 实测（scripts/p47-antidebug-cost-probe.ts、scripts/p47-mashangpa-live.ts、scripts/p47-antidebug-check.ts）：
//   - mashangpa：setInterval 每秒 Function(arguments[0]+"bugger")() 生成一段匿名脚本 (function anonymous(\n) {\ndebugger\n})，
//     插件原来每次都停一下再继续：页面能跑，但每秒都真停一次（DevTools 每秒闪一下、跳到新的 VM 脚本）。
//   - jianyu360：obfuscator.io 的 debugProtection 在递归的每一层生成同样内容的匿名脚本。按内容哈希静音后 V8 要在每一段新脚本里设断点，
//     页面卡死，插件发的 Debugger.pause 都等不到；只继续则每层停一次，页面也走不动。只有 DevTools 也忽略匿名脚本（两个会话都忽略）才行。
//   - 同样的文字两种用法都有，所以不能连接时就按已知文字预先静音（试过：mashangpa 一次也不停，jianyu 卡死）。
// 做法（src/extension/debugger/cdp-client.ts）：
//   1. 匿名脚本里的 debugger 第一次照常停一下、继续，并提示 DevTools 的忽略设置；同一内容隔一会儿（≥ 300 毫秒）又停、调用栈里没有递归，
//      说明是定时器那种，按内容哈希设「不再暂停」；紧挨着反复停、或调用栈里有递归的，这个内容以后都不静音，只继续。
//   2. 已静音的内容 1 秒内又新建超过 20 段（后来进了递归），撤掉静音。
//   3. 同一内容、同一位置确认过是 debugger 的，下次不再取源码。
//   4. worker、跨站 iframe 自动连上（Target.setAutoAttach），它们里面的 debugger 按同样的规则跳过。

/**
 * 匿名脚本里的 debugger 要不要按内容哈希设「不再暂停」：同一内容上一次停下距今至少 300 毫秒（定时器那种）才设；
 * 第一次、紧挨着反复停（死循环、递归里每一层都生成）都只继续
 */
export function shouldMuteAnonymous(previousAt: number | undefined, now: number): boolean {
  return previousAt !== undefined && now - previousAt >= 300;
}

/**
 * 暂停时的调用栈里是不是有递归：同一个函数（按函数的起始位置）出现两次以上。
 * 2026-12-04：jianyu360 的 obfuscator.io debugProtection 在递归的每一层生成同样内容的匿名 debugger 脚本；按内容静音以后
 * V8 要在每一段新脚本里设断点，页面卡死，连插件发的 Debugger.pause 都等不到（scripts/p47-antidebug-cost-probe.ts DIAG）。
 * 所以出现在递归里的匿名 debugger 不静音（不看两次暂停隔多久：插件忙时间隔也可能超过 300 毫秒）
 */
export function stackHasRecursion(
  callFrames: { functionLocation?: { scriptId?: string; lineNumber?: number; columnNumber?: number }; location?: { scriptId?: string }; functionName?: string }[] | undefined,
  limit = 64,
): boolean {
  const seen = new Set<string>();
  for (const f of (callFrames ?? []).slice(0, limit)) {
    const fl = f.functionLocation;
    const key = fl && fl.scriptId
      ? fl.scriptId + ':' + (fl.lineNumber ?? 0) + ':' + (fl.columnNumber ?? 0)
      : (f.location?.scriptId ?? '') + '#' + (f.functionName ?? '');
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
