/**
 * 代码栏的 JavaScript 语法高亮（2026-11-28，用户要求：白底，配色参考本机 PyCharm）。
 *
 * 逐行输出 HTML，跨行保留状态（多行注释、模板字符串、行尾反斜杠续行的字符串）。
 * 只在文字外面包 <span class="tk-…">，不增删任何字符：去掉标签、反转义后与原行逐字相同，
 * 所以搜索、断点行定位、复制、按 textContent 的检查都不受影响。
 *
 * 类别：tk-kw 关键字（含 true / false / null / undefined / this）、tk-str 字符串与模板、tk-num 数字、
 * tk-com 注释、tk-re 正则、tk-fn 函数名（后面紧跟 "("）、tk-prop 属性名（跟在 "." 后面）。
 * 正则与除号的区分按前一个有效记号判断：前面是标识符、数字、字符串、) ] } 时是除号，否则是正则。
 */

const KEYWORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export',
  'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'return', 'super', 'switch',
  'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'async', 'await', 'of',
  'true', 'false', 'null', 'undefined', 'this', 'get', 'set',
]);
/** 后面可以跟正则的关键字（return /re/ 之类） */
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (cls: string, text: string): string => (text ? '<span class="' + cls + '">' + esc(text) + '</span>' : '');

const isIdStart = (c: string): boolean => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdPart = (c: string): boolean => /[A-Za-z0-9_$\u0080-￿]/.test(c);

/** 普通字符串（含引号）超过这么多字符时右栏收起成省略号 */
export const LONG_STRING = 80;

export type Mode = 'code' | 'block-comment' | 'template' | 'string-dq' | 'string-sq';

/** 跨行的高亮状态：分批高亮时上一批结束的状态交给下一批，结果与一次高亮全部行相同 */
export interface HighlightState { mode: Mode; prevEndsExpr: boolean; prevWasDot: boolean }
export const HIGHLIGHT_START: HighlightState = { mode: 'code', prevEndsExpr: false, prevWasDot: false };

/** 代码栏大文件每块多少行（panel.ts 按块显示、按块上色） */
export const CODE_CHUNK_ROWS = 200;
/** 超过这么多行的代码才按块显示：少的整份一次画好 */
export const HIGHLIGHT_MAX_LINES = 20000;
const MODES: Mode[] = ['code', 'block-comment', 'template', 'string-dq', 'string-sq'];
const packState = (s: HighlightState): number => MODES.indexOf(s.mode) * 4 + (s.prevEndsExpr ? 2 : 0) + (s.prevWasDot ? 1 : 0);
export const unpackState = (n: number): HighlightState => ({ mode: MODES[n >> 2] ?? 'code', prevEndsExpr: (n & 2) !== 0, prevWasDot: (n & 1) !== 0 });
/**
 * 每块（CODE_CHUNK_ROWS 行）开头的高亮状态（2026-12-17 用户：「主题渲染后的……你看看速度能不能加快」）。上色有跨行的状态，只能从头按顺序算，
 * 原来显示到中间的一块时先是没颜色的，等前面的都在后台算完才有。生成还原视图、格式化的 Worker 顺带算好每块开头的状态，
 * 显示到哪一块就直接带颜色画。行数不到按块显示的：不用算，返回 undefined
 */
export function chunkStates(code: string): Uint8Array | undefined {
  const lines = code.split('\n');
  if (lines.length <= HIGHLIGHT_MAX_LINES) return undefined;
  const out = new Uint8Array(Math.ceil(lines.length / CODE_CHUNK_ROWS));
  let state = HIGHLIGHT_START;
  for (let c = 0; c < out.length; c++) {
    out[c] = packState(state);
    state = highlightLinesFrom(lines.slice(c * CODE_CHUNK_ROWS, (c + 1) * CODE_CHUNK_ROWS), state).state;
  }
  return out;
}

/** 逐行高亮；返回与输入行一一对应的 HTML */
export function highlightLines(lines: string[]): string[] {
  return highlightLinesFrom(lines, HIGHLIGHT_START).html;
}

/** 从给定状态开始高亮一段行，返回 HTML 与结束时的状态（2026-11-30：大文件分批高亮） */
export function highlightLinesFrom(lines: string[], start: HighlightState): { html: string[]; state: HighlightState } {
  const out: string[] = [];
  let mode: Mode = start.mode;
  // 前一个有效记号能否结束一个表达式（决定 "/" 是除号还是正则开头）
  let prevEndsExpr = start.prevEndsExpr;
  let prevWasDot = start.prevWasDot;
  for (const line of lines) {
    let html = '';
    let i = 0;
    /** 本行里字符串 / 模板开始的位置（-1 表示从行首续上），让整个字符串放在一个片段里 */
    let strFrom = -1;
    const n = line.length;
    while (i < n) {
      if (mode === 'block-comment') {
        const end = line.indexOf('*/', i);
        const stop = end < 0 ? n : end + 2;
        html += span('tk-com', line.slice(i, stop));
        i = stop;
        if (end >= 0) mode = 'code';
        continue;
      }
      if (mode === 'template' || mode === 'string-dq' || mode === 'string-sq') {
        const q = mode === 'template' ? '`' : mode === 'string-dq' ? '"' : "'";
        let j = i;
        let closed = false;
        while (j < n) {
          const c = line[j];
          if (c === '\\') { j += 2; continue; }
          if (c === q) { j++; closed = true; break; }
          j++;
        }
        const tok = line.slice(strFrom >= 0 ? strFrom : i, Math.min(j, n));
        // 2026-11-30 用户：「太长就省略号」。同一行里开始又结束的普通字符串（不含模板：模板里可能有 ${…} 代码）超过 LONG_STRING 个字符时，
        // 除收尾的引号外放进 tk-long：右栏用 CSS 收起成省略号、点一下展开。只改显示，DOM 里仍是完整文本，选中、复制、定位都按完整的值
        if (closed && strFrom >= 0 && mode !== 'template' && tok.length > LONG_STRING) html += '<span class="tk-str tk-long" title="太长的字符串已收起（' + (tok.length - 2) + ' 个字符），点一下展开；复制时是完整的值">' + esc(tok.slice(0, -1)) + '</span>' + span('tk-str', tok.slice(-1));
        else html += span('tk-str', tok);
        strFrom = -1;
        i = Math.min(j, n);
        if (closed) { mode = 'code'; prevEndsExpr = true; prevWasDot = false; }
        else if (mode !== 'template' && !line.endsWith('\\')) mode = 'code'; // 未闭合且没有续行：语法错误，下一行回到代码
        continue;
      }
      const c = line[i];
      // 空白
      if (c === ' ' || c === '\t' || c === '\r') {
        let j = i + 1;
        while (j < n && (line[j] === ' ' || line[j] === '\t' || line[j] === '\r')) j++;
        html += esc(line.slice(i, j));
        i = j;
        continue;
      }
      // 注释
      if (c === '/' && line[i + 1] === '/') { html += span('tk-com', line.slice(i)); i = n; continue; }
      if (c === '/' && line[i + 1] === '*') { mode = 'block-comment'; html += span('tk-com', '/*'); i += 2; continue; }
      // 字符串与模板
      if (c === '"' || c === "'" || c === '`') {
        mode = c === '`' ? 'template' : c === '"' ? 'string-dq' : 'string-sq';
        strFrom = i;
        i++;
        continue;
      }
      // 正则
      if (c === '/' && !prevEndsExpr) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n) {
          const d = line[j];
          if (d === '\\') { j += 2; continue; }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/i.test(line[j])) j++;
          html += span('tk-re', line.slice(i, j));
          i = j;
          prevEndsExpr = true;
          prevWasDot = false;
          continue;
        }
      }
      // 数字（含 0x / 0o / 0b、小数、指数、下划线分隔、BigInt）
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
        const m = /^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:[0-9][0-9_]*)?\.?[0-9_]*(?:[eE][+-]?[0-9_]+)?)n?/.exec(line.slice(i));
        const len = m && m[0].length > 0 ? m[0].length : 1;
        html += span('tk-num', line.slice(i, i + len));
        i += len;
        prevEndsExpr = true;
        prevWasDot = false;
        continue;
      }
      // 标识符
      if (isIdStart(c)) {
        let j = i + 1;
        while (j < n && isIdPart(line[j])) j++;
        const word = line.slice(i, j);
        let k = j;
        while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
        const callNext = line[k] === '(';
        let cls = '';
        if (prevWasDot) cls = callNext ? 'tk-fn' : 'tk-prop';
        else if (KEYWORDS.has(word)) cls = 'tk-kw';
        else if (callNext) cls = 'tk-fn';
        html += cls ? span(cls, word) : esc(word);
        i = j;
        prevEndsExpr = !(KEYWORDS.has(word) && !prevWasDot && REGEX_AFTER_KEYWORD.has(word));
        prevWasDot = false;
        continue;
      }
      // 其他符号
      html += esc(c);
      if (c === '.' ) { prevWasDot = true; prevEndsExpr = false; }
      else { prevWasDot = false; prevEndsExpr = c === ')' || c === ']' || c === '}'; }
      i++;
    }
    // 引号是本行最后一个字符时，字符串分支还没执行：把开头补上
    if (strFrom >= 0) { html += span('tk-str', line.slice(strFrom)); strFrom = -1; }
    // 模板与续行字符串跨行；普通字符串在行尾结束（上面已处理）
    if (mode === 'string-dq' || mode === 'string-sq') { if (!line.endsWith('\\')) mode = 'code'; }
    out.push(html);
  }
  return { html: out, state: { mode, prevEndsExpr, prevWasDot } };
}
