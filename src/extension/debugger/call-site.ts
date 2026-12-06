/**
 * 2026-12-06 用户（同花顺 q.10jqka.com.cn 的 hexin-v）：「这个插件分析不出来，改进」。
 * 记录加密调用时停在浏览器自带的 setRequestHeader 上，第 0 帧是调用它的那一行：chameleon 换上去的 XMLHttpRequest.open 里
 * this.setRequestHeader(Pn, c)。值 c 是外面那个函数声明的变量（闭包里的），只读这一帧的 arguments、局部变量读不到，
 * 面板只能写「调用栈上没读到值」。
 *
 * 这里只做文字上的事：按 V8 给的停下位置（调用处的方法名、赋值处），在源码里取出这次调用的实参表达式（写 Cookie 的取等号右边的表达式），
 * 交给后台在第 0 帧里只读地求值（Debugger.evaluateOnCallFrame，throwOnSideEffect）。取不准的（看不出是调用、括号对不上）给空的，不猜。
 */

/** 每一行开始的位置 */
export function lineStarts(src: string): number[] {
  const out = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

/** V8 的行、列（从 0 数）→ 源码里的位置；超出的给 -1 */
export function offsetAt(src: string, starts: number[], line: number, column: number): number {
  if (line < 0 || line >= starts.length || column < 0) return -1;
  const at = starts[line] + column;
  return at <= src.length ? at : -1;
}

const ID = /[\w$ -￿]/;
/** 一次最多往后看多少个字符 */
const SCAN_MAX = 6000;

/** 正则表达式可以从这里开始（前一个不是空白的字符是运算符、左括号、逗号……） */
function regexAllowed(src: string, i: number, from: number): boolean {
  let k = i - 1;
  while (k >= from && /\s/.test(src[k])) k--;
  if (k < from) return true;
  const c = src[k];
  if (/[(,=:[!&|?{};+\-*%<>~^]/.test(c)) return true;
  // return /x/、typeof /x/ 这种
  const word = /([A-Za-z_$]+)$/.exec(src.slice(Math.max(from, k - 10), k + 1))?.[1];
  return !!word && /^(return|typeof|case|do|else|in|of|void|delete|throw|new|instanceof)$/.test(word);
}

/**
 * 从 i 开始（src[i] 是 open）跳过一段配对的括号，返回配对的那个闭括号之后的位置；字符串、模板、正则、注释里的不算。
 * stops：深度 0 时遇到这些字符就停在它上面（用来切实参）。配不上、太长：-1
 */
function scan(src: string, i: number, stops: string, onStop?: (at: number) => void): number {
  const end = Math.min(src.length, i + SCAN_MAX);
  const stack: string[] = [];
  const pair: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const from = i;
  for (let k = i; k < end; k++) {
    const c = src[k];
    if (c === '"' || c === "'") {
      k++;
      while (k < end && src[k] !== c) { if (src[k] === '\\') k++; else if (src[k] === '\n') return -1; k++; }
      if (k >= end) return -1;
      continue;
    }
    if (c === '`') {
      // 模板里的 ${…} 按普通代码配对
      k++;
      while (k < end && src[k] !== '`') {
        if (src[k] === '\\') { k += 2; continue; }
        if (src[k] === '$' && src[k + 1] === '{') {
          const close = scan(src, k + 1, '');
          if (close < 0) return -1;
          k = close;
          continue;
        }
        k++;
      }
      if (k >= end) return -1;
      continue;
    }
    if (c === '/' && src[k + 1] === '/') { const nl = src.indexOf('\n', k); if (nl < 0 || nl >= end) return -1; k = nl; continue; }
    if (c === '/' && src[k + 1] === '*') { const close = src.indexOf('*/', k + 2); if (close < 0 || close >= end) return -1; k = close + 1; continue; }
    if (c === '/' && regexAllowed(src, k, from)) {
      k++;
      let cls = false;
      while (k < end && (cls || src[k] !== '/')) { if (src[k] === '\\') k++; else if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; else if (src[k] === '\n') return -1; k++; }
      if (k >= end) return -1;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') { stack.push(pair[c]); continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return k + 1;
      continue;
    }
    if (stack.length === 1 && stops.includes(c)) onStop?.(k);
  }
  return -1;
}

/** 从 i 开始跳过一串引用：名字、.名字、?.名字、[…]（V8 停在这一串的开头或中间某个名字上）。配不上的 [ 给 -1 */
function skipRef(src: string, i: number): number {
  for (let guard = 0; guard < 64; guard++) {
    if (i < src.length && ID.test(src[i])) { while (i < src.length && ID.test(src[i])) i++; continue; }
    const j = skipSpace(src, i);
    if (src[j] === '.' && src[j + 1] !== '.') { i = skipSpace(src, j + 1); continue; }
    if (src.startsWith('?.', j) && src[j + 2] !== '(' && src[j + 2] !== '[') { i = skipSpace(src, j + 2); continue; }
    if (src[j] === '[') { const e = scan(src, j, ''); if (e < 0) return -1; i = e; continue; }
    return j;
  }
  return -1;
}

/**
 * V8 停在 a[b] 的 b 上（名字、字符串）：跳过它和 ]，再接着跳过后面的引用。不是这种情况原样返回
 */
function closeKey(src: string, i: number): number {
  if (src[i] === '"' || src[i] === "'") {
    const q = src[i];
    let k = i + 1;
    while (k < src.length && src[k] !== q) { if (src[k] === '\\') k++; k++; }
    i = skipSpace(src, k + 1);
  }
  return src[i] === ']' ? skipRef(src, i + 1) : i;
}

/** 跳过空白和注释 */
function skipSpace(src: string, i: number): number {
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); if (e < 0) return src.length; i = e + 2; continue; }
    return i;
  }
}

/**
 * 停在一次调用上（at 是 V8 给的位置：a.b(…) 停在 b 上，a[b](…) 停在 [ 或 b 上，f(…) 停在 f 上）：这次调用的各个实参的原文。
 * 看不出是调用的给空数组
 */
export function callArgsAt(src: string, at: number): string[] {
  if (at < 0 || at >= src.length) return [];
  let i = skipRef(src, at);
  if (i < 0) return [];
  // a[b](…) 停在 b 上：跳过 ]
  i = closeKey(src, i);
  if (i < 0) return [];
  if (src.startsWith('?.', i)) i = skipSpace(src, i + 2);
  if (src[i] !== '(') return [];
  const cuts: number[] = [];
  const close = scan(src, i, ',', (k) => cuts.push(k));
  if (close < 0) return [];
  const out: string[] = [];
  let from = i + 1;
  for (const c of [...cuts, close - 1]) { out.push(src.slice(from, c).trim()); from = c + 1; }
  // 没有实参：f()
  return out.length === 1 && out[0] === '' ? [] : out;
}

/**
 * 停在一次赋值上（document.cookie = …：V8 停在 cookie 上或 = 上）：等号右边的表达式原文。不是简单赋值（+= 之类）、看不出来的给 null
 */
export function assignedAt(src: string, at: number): string | null {
  if (at < 0 || at >= src.length) return null;
  let i = skipRef(src, at);
  if (i < 0) return null;
  i = closeKey(src, i);
  if (i < 0) return null;
  if (src[i] !== '=' || src[i + 1] === '=' || src[i + 1] === '>') return null;
  const start = i + 1;
  // 右边到 , ; ) ] } 为止（括号、字符串、正则整段跳过）；换行处前后看起来接不上（前面不是运算符、后面不是运算符）才算结束
  const end = Math.min(src.length, start + SCAN_MAX);
  const ends = (k: number): boolean => {
    let b = k - 1;
    while (b >= start && /\s/.test(src[b])) b--;
    if (b < start || /[+\-*/%=&|^<>?:,.([{!~]/.test(src[b])) return false;
    const a = skipSpace(src, k);
    return !(a < src.length && (/[+\-*/%=&|^<>?:,.)\]}]/.test(src[a]) || /^(in|instanceof)\b/.test(src.slice(a, a + 11))));
  };
  for (let k = start; k < end; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === '`' || c === '(' || c === '[' || c === '{' || (c === '/' && regexAllowed(src, k, start))) {
      // 一段完整的字符串、括号、正则：借 scan 跳过（scan 从左括号开始）。字符串、正则单独处理
      if (c === '(' || c === '[' || c === '{') { const e = scan(src, k, ''); if (e < 0) return null; k = e - 1; continue; }
      const q = c;
      k++;
      while (k < end && src[k] !== q) { if (src[k] === '\\') k++; else if (src[k] === '\n' && q !== '`') return null; k++; }
      if (k >= end) return null;
      continue;
    }
    if (c === ',' || c === ';' || c === ')' || c === ']' || c === '}' || (c === '\n' && ends(k))) {
      const text = src.slice(start, k).trim();
      return text || null;
    }
  }
  const text = src.slice(start, end).trim();
  return end === src.length && text ? text : null;
}
