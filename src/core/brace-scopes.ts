/**
 * 代码栏阅读体验（R 行）：大括号配对与作用域竖线。
 *
 * 只按显示出来的代码文本做词法扫描（不解析成 AST：左栏可能是原文或格式化结果，右栏是还原视图，两栏各算各的）。
 * 字符串、模板字符串的文字部分、注释、正则字面量里的大括号不参与配对；模板字符串的 `${ … }` 是插值边界，
 * 本身不算一对代码块括号，但插值表达式里的大括号照常配对。缺少配对的括号忽略。
 */

export interface BracePair {
  /** `{` 在代码里的偏移 */
  open: number;
  /** 与之配对的 `}` 的偏移 */
  close: number;
}

/** 这些关键字之后的 `/` 是正则字面量的开头，而不是除号 */
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

const isIdStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 36 || c === 95 || c > 127;
const isIdPart = (c: number): boolean => isIdStart(c) || (c >= 48 && c <= 57);
const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** 找出代码里所有配对的 `{ }`，按 `{` 的位置升序 */
export function findBracePairs(code: string): BracePair[] {
  return scanPairs(code, null);
}

/**
 * 2026-12-01 用户：「点击前或者后一个大括号会有阴影，把 ()、[] 也改成一样」。配对的 ( ) 与 [ ]（字符串、注释、正则、模板文字里的不算），
 * 按右括号的位置升序，成对放在两个数组里：opens[k] 与 closes[k] 是一对。大文件里圆括号很多，用定长数组而不是对象
 */
export function findParenPairs(code: string): { opens: Int32Array; closes: Int32Array } {
  return findAllPairs(code).parens;
}

/**
 * 大括号与圆括号、方括号一次扫完（结果分别与 findBracePairs、findParenPairs 相同）。
 * 2026-12-05：代码栏每次渲染都要两样，原来各扫一遍；qcc 的 10.6 万行一遍约 55 毫秒
 */
export function findAllPairs(code: string): { pairs: BracePair[]; parens: { opens: Int32Array; closes: Int32Array } } {
  const out = { opens: [] as number[], closes: [] as number[] };
  const pairs = scanPairs(code, out);
  return { pairs, parens: { opens: Int32Array.from(out.opens), closes: Int32Array.from(out.closes) } };
}

function scanPairs(code: string, parens: { opens: number[]; closes: number[] } | null): BracePair[] {
  const pairs: BracePair[] = [];
  const pStack: number[] = [];
  const bStack: number[] = [];
  // 栈：数字为代码块 `{` 的偏移；-1 表示模板字符串插值 `${` 的边界
  const stack: number[] = [];
  const n = code.length;
  let i = 0;
  let inTemplate = false;
  // 上一个有意义的记号之后，`/` 是否开始一个正则
  let regexOk = true;

  const skipString = (q: number): void => {
    i++;
    while (i < n) {
      const c = code.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === q) { i++; return; }
      if (c === 10) return; // 没闭合的字符串到行尾为止，不吞掉后面的代码
      i++;
    }
  };

  const skipRegex = (): void => {
    i++;
    let inClass = false;
    while (i < n) {
      const c = code.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === 10) return;
      if (inClass) { if (c === 93) inClass = false; }
      else if (c === 91) inClass = true;
      else if (c === 47) { i++; while (i < n && isIdPart(code.charCodeAt(i))) i++; return; }
      i++;
    }
  };

  while (i < n) {
    if (inTemplate) {
      const c = code.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === 96) { inTemplate = false; regexOk = false; i++; continue; }
      if (c === 36 && code.charCodeAt(i + 1) === 123) { stack.push(-1); inTemplate = false; regexOk = true; i += 2; continue; }
      i++;
      continue;
    }
    const c = code.charCodeAt(i);
    // 空白
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029) { i++; continue; }
    if (c === 47) {
      const d = code.charCodeAt(i + 1);
      if (d === 47) { while (i < n && code.charCodeAt(i) !== 10) i++; continue; }
      if (d === 42) { const e = code.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
      if (regexOk) { skipRegex(); regexOk = false; continue; }
      i++;
      regexOk = true;
      continue;
    }
    if (c === 39 || c === 34) { skipString(c); regexOk = false; continue; }
    if (c === 96) { inTemplate = true; i++; continue; }
    if (isIdStart(c)) {
      const s = i;
      while (i < n && isIdPart(code.charCodeAt(i))) i++;
      regexOk = REGEX_AFTER_WORD.has(code.slice(s, i));
      continue;
    }
    if (isDigit(c) || (c === 46 && isDigit(code.charCodeAt(i + 1)))) {
      while (i < n && (isIdPart(code.charCodeAt(i)) || code.charCodeAt(i) === 46)) i++;
      regexOk = false;
      continue;
    }
    if (c === 123) { stack.push(i); regexOk = true; i++; continue; }
    if (c === 125) {
      if (stack.length > 0) {
        const top = stack.pop()!;
        if (top === -1) { inTemplate = true; i++; continue; }
        pairs.push({ open: top, close: i });
      }
      regexOk = false;
      i++;
      continue;
    }
    if (parens) {
      if (c === 40) pStack.push(i);
      else if (c === 91) bStack.push(i);
      else if (c === 41 && pStack.length) { parens.opens.push(pStack.pop()!); parens.closes.push(i); }
      else if (c === 93 && bStack.length) { parens.opens.push(bStack.pop()!); parens.closes.push(i); }
    }
    regexOk = !(c === 41 || c === 93);
    i++;
  }
  pairs.sort((a, b) => a.open - b.open);
  return pairs;
}

/** 每一行起点的偏移（按 \n 分行，与代码栏的行一致） */
export function lineStarts(code: string): number[] {
  const out = [0];
  for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

/** 偏移所在的行（从 0 计） */
export function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export interface ScopeGuide {
  /** 在 pairs 里的下标 */
  pair: number;
  /** 竖线所在的显示列（行首缩进宽度，制表符按 tabSize 展开） */
  col: number;
  /** 竖线覆盖的第一行与最后一行（`{` 的下一行到 `}` 的上一行） */
  fromLine: number;
  toLine: number;
}

/**
 * 跨行代码块的作用域竖线：画在 `{` 所在行的缩进列上，从 `{` 的下一行到 `}` 的上一行。
 * `{` 与 `}` 在同一行或相邻行时没有竖线。
 */
export function scopeGuides(code: string, pairs: BracePair[], starts: number[], tabSize = 2): ScopeGuide[] {
  const out: ScopeGuide[] = [];
  const indent = (line: number): number => {
    let col = 0;
    for (let i = starts[line]; i < code.length; i++) {
      const c = code.charCodeAt(i);
      if (c === 32) col++;
      else if (c === 9) col += tabSize - (col % tabSize);
      else break;
    }
    return col;
  };
  pairs.forEach((p, k) => {
    const a = lineAt(starts, p.open);
    const b = lineAt(starts, p.close);
    if (b - a < 2) return;
    out.push({ pair: k, col: indent(a), fromLine: a + 1, toLine: b - 1 });
  });
  return out;
}
