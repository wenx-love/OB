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
