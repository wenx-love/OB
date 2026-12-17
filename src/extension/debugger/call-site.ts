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

/** 一份脚本的源码、每一行开始的位置，和它在文档里从哪一行、哪一列开始（写在网页里的脚本；单独的脚本都是 0） */
export interface ScriptText { src: string; starts: number[]; line: number; column: number }

/**
 * V8 的行、列 → 这份脚本源码里的位置；不在里面的给 -1。写在网页里的脚本，V8 给的行列从整个文档数起，取到的源码只有脚本自己那一段
 * （Chrome 159 实测：文档第 7 行开始的脚本，停下时给的行号比源码的行数还大）
 */
export function scriptOffset(s: ScriptText, loc: { lineNumber?: number; columnNumber?: number } | null | undefined): number {
  if (!loc) return -1;
  const line = Number(loc.lineNumber ?? 0), column = Number(loc.columnNumber ?? 0);
  return offsetAt(s.src, s.starts, line - s.line, line === s.line ? column - s.column : column);
}

/** 这份脚本源码里的位置 → V8 的行、列（scriptOffset 反过来） */
export function placeAt(s: ScriptText, at: number): { lineNumber: number; columnNumber: number } {
  let lo = 0, hi = s.starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s.starts[mid] <= at) lo = mid; else hi = mid - 1; }
  return { lineNumber: s.line + lo, columnNumber: at - s.starts[lo] + (lo === 0 ? s.column : 0) };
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

/** 循环的关键字（属性名 Symbol.for、x.do 不算；注释、字符串里的也算，只会多算） */
const LOOP_WORD = /(?<![\w$.])(?:for|while|do)(?![\w$])/;
/** arguments.callee、arguments["callee"]，和看不出取哪一项的 arguments[…(…)] */
const OWN_CALLEE = /(?<![\w$])arguments\s*(?:\??\.\s*(?:callee(?![\w$])|[\w$]*\\)|(?:\?\.)?\[\s*(?:["'`\\]|[^\]]*\())/;
/** 左括号前面是这些时，它是表达式外面加的括号，不是调用的括号（保留字，不会是函数名） */
const GROUP_AFTER = /(?:^|[(,;=!&|?:{[+\-*%~^<>]|(?<![\w$.])(?:return|void|typeof|delete|throw|case|else|in|instanceof))$/;

/**
 * 2026-12-15 网易云音乐（用户：记录时刷新页面后卡十几秒，「怎么正确怎么来，要严谨」）：写出来当场调用、只会执行这一次的函数——
 * (function(){…})()、!function(){…}()、var x = function(e){…}({})、(() => {…})()、(function(){…}).call(this)。整份脚本常常包在这样一个函数里。
 * fn：V8 给的函数开始的位置（参数表的左括号；箭头函数是它的第一个字符）；end：函数结束的位置；call：外面那一层这时正在执行的调用
 * （V8 给的是实参的左括号，.call / .apply 给的是这个名字）。外面那一层自己只执行一次，由调用的地方保证。下面几样都成立才算，看不准的都算不是：
 *  - 调用紧跟在函数后面，调用的就是这个表达式：后面有几个右括号，前面就紧挨着几个左括号，而且是表达式外面的括号。
 *    (x = function(){…})()、f(function(){…})() 的函数别处也拿得到，不算；new function(){…}() 的实例的 constructor 是它，也不算
 *  - 没有名字（有名字的里面可以用名字再调自己），里面没有 arguments.callee（见 ownCallee）
 *  - 这份脚本里它前面没有 for、while、do：不在循环里
 */
export function calledOnce(src: string, fn: number, end: number, call: number): boolean {
  if (!(fn >= 0 && end > fn && call >= end && call - end <= 200 && call < src.length)) return false;
  const tail = /^(\)*)(\.?)$/.exec(src.slice(end, call).replace(/\s+/g, ''));
  if (!tail) return false;
  if (tail[2] ? !/^(?:call|apply)\s*\(/.test(src.slice(call, call + 60)) : src[call] !== '(') return false;
  // function 表达式：function、function*、async function；别的是箭头函数，要加括号才能当场调用
  const before = src.slice(Math.max(0, fn - 60), fn);
  const word = /(?<![\w$.\u0080-\uffff])(?:async\s+)?function\s*\*?\s*$/.exec(before);
  if (!word && !tail[1].length) return false;
  if (!word && /[\w$\u0080-\uffff]\s*$/.test(before)) return false;
  const head = word ? fn - (before.length - word.index) : fn;
  let at = head;
  const back = (): void => { while (at > 0 && /\s/.test(src[at - 1])) at--; };
  for (let k = tail[1].length; k > 0; k--) {
    back();
    if (src[at - 1] !== '(') return false;
    at--;
  }
  back();
  // 脚本最前面的说明里常有 for 这个词：只有最前面的注释能去掉（后面的要分清正则、字符串才认得准）
  const notes = /^(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))+/.exec(src)?.[0].length ?? 0;
  const lead = at <= notes ? '' : src.slice(Math.max(0, at - 24), at);
  if (tail[1].length ? !GROUP_AFTER.test(lead) : /(?<![\w$.])new$/.test(lead)) return false;
  if (word && ownCallee(src.slice(fn, end))) return false;
  return !LOOP_WORD.test(src.slice(Math.min(notes, head), head));
}

/** 混淆后的取哪一项：arguments[t(1207)]、arguments[t(0x12, "APtb")]。括起来的是实参，都是写死的数字、字符串 */
const LITERAL = '(?:-?\\d[\\w.]*|"[^"\\\\\n]*"|\'[^\'\\\\\n]*\')';
const HIDDEN_KEY = new RegExp('^arguments\\s*(?:\\?\\.)?\\[\\s*[\\w$.\\u0080-\\uffff]+\\s*\\(\\s*(' + LITERAL + '(?:\\s*,\\s*' + LITERAL + ')*)\\s*\\)\\s*\\]');
/** 拿去和一个数字比的（数字在后面；数字在前面：从 lastIndex 往回看，不切开，免得把长的变量名切成数字开头的） */
const COMPARED = /^\s*(?:[<>]=?|[!=]==?)\s*-?\d/, COMPARED_TO = /(?<=(?<![\w$.])-?\d[\w.]*\s*(?:[<>]=?|[!=]==?)\s*)arguments/y;

/**
 * 2026-12-16 网易云音乐（记录时刷新页面后卡住）：函数（text 是它的原文）里有没有用 arguments.callee 这一类拿到自己。看不出取哪一项的当有；取的那一项写成了
 * t(1207)、同样的实参在别处拿去和数字比过的，是混淆了的 .length，不是。设备指纹的脚本（deviceid.js）整份包在一个函数里，里面 26 处都是 arguments[t(1207)]：
 * 原来当有，它返回以后断点一直没撤，这份脚本又加载了两次，以后每次检查副作用的求值都多花三成时间
 */
function ownCallee(text: string): boolean {
  const keys = new Set<string>(), numbers = new Set<string>();
  for (const m of text.matchAll(new RegExp(OWN_CALLEE, 'g'))) {
    const hidden = HIDDEN_KEY.exec(text.slice(m.index, m.index + 200));
    if (!hidden) return true;
    keys.add(hidden[1]);
    const after = m.index + hidden[0].length;
    COMPARED_TO.lastIndex = m.index;
    if (COMPARED.test(text.slice(after, after + 20)) || COMPARED_TO.test(text)) numbers.add(hidden[1]);
  }
  return [...keys].some((k) => !numbers.has(k));
}

const NAME = '[\\w$\\u00a0-\\uffff]+';
const NAMES = '(?:' + NAME + '\\s*,\\s*)*' + NAME + '\\s*';
/**
 * 从左往右一路求下来、中间没有分支的：左括号，! ~ + - typeof void delete，名字（字符串）后面跟着点、逗号，或者两边都要求的运算符（比较、算术、位运算、赋值、
 * in、instanceof；不含 && || ?? ?: ?. =>，它们右边不一定求；除号分不清是不是正则，也不含）；最后可以是运算符左边的那一个（while (i < n)，V8 给的是 < 那里）
 */
const OPERAND = '(?:#?' + NAME + '|"[^"\\\\\n]*"|\'[^\'\\\\\n]*\')\\s*';
const BINARY = '(?:[=!]==?|=(?![=>])|(?:\\*\\*|<<|>>>?|[+\\-*%^<>]|&(?!&)|\\|(?!\\|))=?|,|(?:in|instanceof)(?![\\w$]))';
const ONWARD = '(?:\\(\\s*|(?:[!~+\\-]|(?:typeof|void|delete)(?![\\w$]))\\s*|' + OPERAND + '(?:\\.(?!\\.)|' + BINARY + '|(?:\\+\\+|--)\\s*(?=[=!<>*%&|^,i])' + BINARY + ')\\s*)*(?:' + OPERAND + ')?';
/**
 * 函数体的开头到第一个能停的地方之间，只有这些时，执行到返回以前一定先经过那里：
 * 左花括号、空语句、"use strict"、没有初值的声明、标号、do、try、没有条件的循环；然后最多一个「第一项一定先求」的开头（if (、switch (、while (、return、
 * var x = 、for (var i = 、for (; ）；再往后只有一路求下来的（见 ONWARD）
 */
const STRAIGHT = new RegExp('^\\s*(?:(?:\\{|;|(["\'])use \\w+\\1\\s*;|(?:var|let)\\s+' + NAMES + ';|' + NAME + '\\s*:|(?:do|try)\\b'
  + '|for\\s*\\(\\s*;\\s*;\\s*\\)|while\\s*\\(\\s*(?:1|!0|true)\\s*\\))\\s*)*'
  + '(?:(?:for\\s*\\(\\s*)?(?:var|let|const)\\s+' + NAMES + '=\\s*|for\\s*\\(\\s*;\\s*|(?:if|switch|with|while)\\s*\\(\\s*|(?:return|throw)\\b\\s*)?'
  + ONWARD + '$');

/**
 * 函数里按位置排第一个的能停的地方（at；函数体从 from 开始），是不是每次执行都先经过它、然后才可能返回。不一定的：for (var k in o)、for (const x of o)
 * 里的第一处（o 里什么都没有，直接跳过）、for (;;i++) 的 i++（第一圈就返回了）、var [a = f()] = o 的 f()（o[0] 有值）。2026-12-15 在 Chrome 159 里
 * 实测了 35 种写法，7 种会漏停，都是这几样；Node 22 的 V8 里还有空的 try 后面 catch 里的。看不准的都算不是
 */
export function reachedFirst(src: string, from: number, at: number): boolean {
  return from >= 0 && at >= from && at - from <= 400 && STRAIGHT.test(src.slice(from, at).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' '));
}

/** 这个函数有没有自己的 arguments（fn：V8 给的函数位置）：参数表后面接着函数体的有；接着 => 的是箭头函数，它的 arguments 是外面的。看不出来的当没有 */
export function ownArguments(src: string, fn: number): boolean {
  if (fn < 0 || src[fn] !== '(') return false;
  const close = scan(src, fn, '');
  return close > 0 && src[skipSpace(src, close)] === '{';
}

/** 名字里的字符（\s 里的不间断空格、全角空格之类不算） */
const NAME_CHAR = /[\w$]|[^\s\x00-\x7f]/;
/** 函数参数表前面是这几个词的，多半是语句（if (…) {、catch (e) {），不是函数；同名的方法只在前面是逗号、*、static、async、get、set 时认 */
const STATEMENT_WORD = /^(?:if|for|while|switch|catch|with|await)$/;
/** 从行首往后认字符串、注释时最多看多少个字符：压缩过的脚本一行有几 MB，再长的不看（当是代码、没有 // 注释） */
const LINE_LEX_MAX = 5000;

/** 往后跳过空白和注释（/* … *\/、// …） */
function skipTrivia(src: string, i: number): number {
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); if (e < 0) return src.length; i = e + 2; continue; }
    if (src.startsWith('//', i)) { const e = src.indexOf('\n', i + 2); if (e < 0) return src.length; i = e + 1; continue; }
    return i;
  }
}

/** 一行里（from 到 to）第一个 // 注释开始的地方，字符串、正则、块注释里的不算；没有的 -1 */
function lineCommentAt(src: string, from: number, to: number): number {
  if (to - from > LINE_LEX_MAX) return -1;
  for (let k = from; k < to; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === '`') { for (k++; k < to && src[k] !== c; k++) if (src[k] === '\\') k++; continue; }
    if (c !== '/') continue;
    if (src[k + 1] === '/') return k;
    if (src[k + 1] === '*') { const e = src.indexOf('*/', k + 2); if (e < 0 || e + 2 > to) return -1; k = e + 1; continue; }
    if (regexAllowed(src, k, from)) {
      let cls = false;
      for (k++; k < to && (cls || src[k] !== '/'); k++) { if (src[k] === '\\') k++; else if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; }
    }
  }
  return -1;
}

/**
 * 往前跳过空白和注释：i 前面最后一个不是空白、注释的字符的位置，没有的 -1。// 注释只在往前跨过换行以后找（出发的地方是代码，同一行里它前面不会有 // 注释）
 */
function backTrivia(src: string, i: number): number {
  let k = i - 1;
  for (let guard = 0; guard < 64; guard++) {
    let crossed = false;
    while (k >= 0 && /\s/.test(src[k])) { if (src[k] === '\n' || src[k] === '\r') crossed = true; k--; }
    if (k < 0) return -1;
    if (src[k] === '/' && src[k - 1] === '*') {
      const open = src.lastIndexOf('/*', k - 2);
      if (open < 0) return -1;
      k = open - 1;
      continue;
    }
    if (crossed) {
      const cut = lineCommentAt(src, src.lastIndexOf('\n', k) + 1, k + 1);
      if (cut >= 0) { k = cut - 1; continue; }
    }
    return k;
  }
  return -1;
}

/** 名字（往前）：k 是名字最后一个字符，给名字的第一个字符；不是名字（数字开头的、前面接着反斜杠的）给 -1 */
function nameStart(src: string, k: number): number {
  if (k < 0 || !NAME_CHAR.test(src[k])) return -1;
  let w = k;
  while (w > 0 && NAME_CHAR.test(src[w - 1])) w--;
  return /\d/.test(src[w]) || src[w - 1] === '\\' ? -1 : w;
}

/** at 在它这一行里是不是代码：从行首往后认字符串、注释、正则，at 落在里面的不是。行首就在跨行的注释、模板里的认不准，只会多说「不是」 */
function codeAt(src: string, at: number): boolean {
  const from = src.lastIndexOf('\n', at - 1) + 1;
  return at - from > LINE_LEX_MAX || codeFrom(src, from, at);
}

/** 从 from（是代码的地方）往后认字符串、注释、正则、模板：at 是不是代码，落在里面的不是 */
export function codeFrom(src: string, from: number, at: number): boolean {
  for (let k = from; k < at; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === '`') { for (k++; k < at && src[k] !== c; k++) if (src[k] === '\\') k++; if (k >= at) return false; continue; }
    if (c !== '/') continue;
    if (src[k + 1] === '/') return false;
    if (src[k + 1] === '*') { const e = src.indexOf('*/', k + 2); if (e < 0 || e + 2 > at) return false; k = e + 1; continue; }
    if (regexAllowed(src, k, from)) {
      let cls = false;
      for (k++; k < at && (cls || src[k] !== '/'); k++) { if (src[k] === '\\') k++; else if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; }
      if (k >= at) return false;
    }
  }
  return true;
}

/**
 * 右括号 close 配对的左括号：从 close 往回一个一个试左括号，用 scan 从前往后核（从它开始配对的右括号正好是 close），取最近的一个。
 * 往回数括号的办法会被注释、字符串里的括号带偏（function/*(*\/*\nf(/* ) *\/ a) 往回数到的是注释里的那个，从它往后核也对得上），
 * 最近的一个只有参数表里的注释、字符串恰好配平时才会错，再核一遍它在这一行里不在注释、字符串里（行太长的不核）。配不上、核不过的 -1
 */
function openParen(src: string, close: number): number {
  if (src[close] !== ')') return -1;
  for (let k = close - 1; k >= 0 && close - k <= 2000; k--) {
    if (src[k] !== '(' || scan(src, k, '') !== close + 1) continue;
    return codeAt(src, k) ? k : -1;
  }
  return -1;
}

/**
 * 2026-12-15（网易云音乐等，记录加密调用时核对停住的函数）：由函数体开始的位置算出 V8 给的函数位置（停下时一帧的 functionLocation）。
 * 函数、方法、getter、构造函数是参数表的左括号；箭头函数是它的第一个字符（参数表的左括号、唯一的参数名；async x => … 是 async 的 a）。
 * body 是面板给的：带大括号的是左花括号（模幂函数给的是它后面一个字符）；不带大括号的箭头函数是表达式的第一个字符，=> 和它之间可能有括号、
 * 注释（k => (m => …)、e => ({…})）。从后往前配括号，再从前往后用 scan 核一遍；看不出来的给 -1，不猜。
 * 2026-12-15 对 V8（Node 22）停下时给的位置核对过 70 种写法，函数、方法、getter、setter、构造函数、私有方法、计算出来的名字、生成器、
 * async 的各种组合都是这样
 */
export function functionAt(src: string, body: number): number {
  if (!(body >= 1 && body < src.length)) return -1;
  // 带大括号的函数体的左花括号；e => ({…}) 的 { 是表达式
  const brace = src[body - 1] === '{' ? body - 1 : src[body] === '{' && src[backTrivia(src, body)] !== '(' ? body : -1;
  // 函数头最后一个字符：参数表的右括号，或者 => 的 >
  let k = backTrivia(src, brace >= 0 ? brace : body);
  if (brace < 0) while (k >= 0 && src[k] === '(') k = backTrivia(src, k);
  if (k < 1) return -1;
  if (src[k] === '>' && src[k - 1] === '=') {
    // 箭头函数：=> 前面是参数表，或者一个参数名；再前面可能有 async（和参数之间不能换行）
    const p = backTrivia(src, k - 1);
    const first = src[p] === ')' ? openParen(src, p) : nameStart(src, p);
    if (first < 0) return -1;
    const a = backTrivia(src, first);
    const lead = a >= 4 && src.slice(a - 4, a + 1) === 'async' && !NAME_CHAR.test(src[a - 5] ?? '') && src[a - 5] !== '.' && !/[\n\r]/.test(src.slice(a + 1, first)) ? a - 4 : first;
    // 从前往后核：[async] 参数 => [括号] 函数体
    if (lead !== first && skipTrivia(src, lead + 5) !== first) return -1;
    const pe = src[first] === '(' ? scan(src, first, '') : p + 1;
    if (pe !== p + 1 || skipTrivia(src, pe) !== k - 1) return -1;
    let j = skipTrivia(src, k + 1);
    if (brace < 0) while (j < body && src[j] === '(') j = skipTrivia(src, j + 1);
    return j === (brace >= 0 ? brace : body) ? lead : -1;
  }
  if (src[k] !== ')' || brace < 0) return -1;
  // 函数、方法：参数表前面是名字（function、方法名、getter 的名字）、*、]（计算出来的名字）、字符串
  const open = openParen(src, k);
  if (open < 0 || skipTrivia(src, k + 1) !== brace) return -1;
  const b = backTrivia(src, open);
  if (b < 0) return -1;
  const w = nameStart(src, b);
  if (w >= 0) {
    if (STATEMENT_WORD.test(src.slice(w, b + 1))) {
      const q = backTrivia(src, w), qs = nameStart(src, q);
      const before = q >= 0 && (src[q] === ',' || src[q] === '*') ? src[q] : qs >= 0 ? src.slice(qs, q + 1) : '';
      if (!/^(?:,|\*|static|async|get|set)$/.test(before)) return -1;
    }
    return open;
  }
  // 名字是数字的方法（12() {…}、0x1f() {…}）
  let d = b;
  while (d > 0 && NAME_CHAR.test(src[d - 1])) d--;
  return /[*\]'"]/.test(src[b]) || /^(?:\d+|0[xob][\da-f]+)$/i.test(src.slice(d, b + 1)) ? open : -1;
}

/** 往前的一个记号：名字（关键字也算）、数字、字符串、[…] 计算出来的名字、#私有名字，或者单个的标点；nl：它和后面那个记号之间有没有换行 */
interface BackToken { s: number; e: number; kind: 'name' | 'num' | 'str' | 'computed' | 'punct'; text: string; nl: boolean }
function backToken(src: string, i: number): BackToken | null {
  const k = backTrivia(src, i);
  if (k < 0) return null;
  const nl = /[\n\r]/.test(src.slice(k + 1, i));
  if (NAME_CHAR.test(src[k])) {
    let w = k;
    while (w > 0 && NAME_CHAR.test(src[w - 1])) w--;
    if (src[w - 1] === '#') w--;
    const text = src.slice(w, k + 1);
    return { s: w, e: k + 1, kind: /^\d/.test(text) ? 'num' : 'name', text, nl };
  }
  if (src[k] === '"' || src[k] === "'") {
    let s = k - 1;
    while (s >= 0 && (src[s] !== src[k] || src[s - 1] === '\\')) { if (src[s] === '\n') return null; s--; }
    return s < 0 ? null : { s, e: k + 1, kind: 'str', text: src.slice(s + 1, k), nl };
  }
  if (src[k] === ']') {
    for (let s = k - 1; s >= 0 && k - s <= 2000; s--) if (src[s] === '[' && scan(src, s, '') === k + 1) return codeAt(src, s) ? { s, e: k + 1, kind: 'computed', text: src.slice(s + 1, k), nl } : null;
    return null;
  }
  return { s: k, e: k + 1, kind: 'punct', text: src[k], nl };
}

/** fn（V8 给的函数位置）开始的箭头函数：参数（左括号或名字）从哪里开始、有没有 async、=> 在哪里；不是箭头函数的 null */
function arrowHead(src: string, fn: number): { params: number; async: boolean; arrow: number } | null {
  let p = fn, isAsync = false;
  if (src.startsWith('async', fn) && !NAME_CHAR.test(src[fn + 5] ?? '')) {
    const j = skipTrivia(src, fn + 5);
    if (!src.startsWith('=>', j) && !/[\n\r]/.test(src.slice(fn + 5, j)) && (src[j] === '(' || NAME_CHAR.test(src[j] ?? ''))) { p = j; isAsync = true; }
  }
  let e: number;
  if (src[p] === '(') e = scan(src, p, '');
  else { if (!NAME_CHAR.test(src[p] ?? '') || /\d/.test(src[p])) return null; e = p; while (e < src.length && NAME_CHAR.test(src[e])) e++; }
  if (e < 0) return null;
  const arrow = skipTrivia(src, e);
  return src.startsWith('=>', arrow) ? { params: p, async: isAsync, arrow } : null;
}

/** 从 => 到函数体开头（中间可能有括号、注释） */
const ARROW_TO_BODY = /=>(?:\s|\(|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*$/;
/**
 * 函数体从 from 开始的函数（fn：functionAt 给的位置）是不带大括号的箭头函数时，它的 => 在哪里；别的给 -1。e => ({…}) 返回的是对象，不是函数体，也是。
 * 看不出函数位置的，看 from 往前是不是只隔着空白、左括号、注释就是 =>
 * （2026-12-16 5d 核对：原来只这样看，注释又能从前面一个 => /* … *\/ { 一直吃到这个函数的 ) /* … *\/ {，当成了前面那个函数）
 */
export function bareArrow(src: string, from: number, fn: number): number {
  let arrow = -1;
  if (fn >= 0) arrow = arrowHead(src, fn)?.arrow ?? -1;
  else if (from > 0) {
    const lead = ARROW_TO_BODY.exec(src.slice(Math.max(0, from - 400), from));
    if (lead) arrow = from - lead[0].length;
  }
  return arrow < 0 || src[skipTrivia(src, arrow + 2)] === '{' ? -1 : arrow;
}

/** fn 是不是 functionAt 认得的函数位置：从它往后找到函数体，再用 functionAt 倒回来，对得上才是 */
function isFunctionAt(src: string, fn: number): boolean {
  const h = src[fn] === '(' ? null : arrowHead(src, fn);
  let j: number;
  if (h) j = skipTrivia(src, h.arrow + 2);
  else {
    const close = src[fn] === '(' ? scan(src, fn, '') : -1;
    if (close < 0) return false;
    j = skipTrivia(src, close);
    if (src.startsWith('=>', j)) j = skipTrivia(src, j + 2);
    else if (src[j] !== '{') return false;
  }
  // 不带大括号的箭头函数：表达式外面的括号、注释跳过
  if (src[j] !== '{') while (src[j] === '(') j = skipTrivia(src, j + 1);
  return functionAt(src, j) === fn;
}

/**
 * 2026-12-15：这个函数会不会停在半路、换一层再接着执行：只看函数头是不是 async、生成器（function*、*m()、async m()、async x =>、async *m()），
 * 不看函数体里的词（注释、字符串里的 await、yield 不算，里面的函数的也不算）。fn 是 V8 给的函数位置。名字就叫 async 的方法（async() {…}）、
 * 参数名叫 async 的箭头函数（async => …）不是。看不出来的给 null
 */
export function suspends(src: string, fn: number): boolean | null {
  if (!(fn >= 0 && fn < src.length) || !isFunctionAt(src, fn)) return null;
  if (src[fn] !== '(') { const h = arrowHead(src, fn); return h ? h.async : null; }
  const close = scan(src, fn, '');
  if (close < 0) return null;
  const after = skipTrivia(src, close);
  // 参数表开头的箭头函数：带 async 的，V8 的位置在 async 上，这里就不是
  if (src.startsWith('=>', after)) return false;
  if (src[after] !== '{') return null;
  const t1 = backToken(src, fn);
  if (!t1) return null;
  const isAsync = (t: BackToken | null): boolean => !!t && t.kind === 'name' && t.text === 'async' && !t.nl && src[t.s - 1] !== '.';
  if (t1.kind === 'punct') {
    // function* (…)
    if (t1.text !== '*') return null;
    const t2 = backToken(src, t1.s);
    return t2?.kind === 'name' && t2.text === 'function' ? true : null;
  }
  const t2 = backToken(src, t1.s);
  if (t1.kind === 'name' && t1.text === 'function' && src[t1.s - 1] !== '.') {
    // function (…)；也可能是名字叫 function 的方法：*function() {…} 是生成器
    if (t2?.kind === 'punct' && t2.text === '*') return true;
    return isAsync(t2);
  }
  // 名字（函数名、方法名）前面：* 是生成器；function 再往前看 async；async 是 async 方法
  if (t2?.kind === 'punct' && t2.text === '*') return true;
  if (t2?.kind === 'name' && t2.text === 'function' && src[t2.s - 1] !== '.') return isAsync(backToken(src, t2.s));
  return isAsync(t2);
}

/**
 * 2026-12-16：函数（fn 是 V8 给的位置）的参数叫什么（解构出来的也列上；属性名、初值里用到的名字不是参数），和函数体从哪里开始（mayAssign 的 from）。看不出来的 null
 */
export function paramsOf(src: string, fn: number): { names: Set<string>; body: number } | null {
  if (!(fn >= 0 && fn < src.length)) return null;
  const h = src[fn] === '(' ? null : arrowHead(src, fn), from = h ? h.params : fn;
  const close = src[from] === '(' ? scan(src, from, '') : h ? h.arrow : -1;
  if (close < 0) return null;
  let body = skipTrivia(src, close);
  if (src.startsWith('=>', body)) body = skipTrivia(src, body + 2);
  else if (src[body] !== '{') return null;
  const code = codeOnly(src, from, close);
  if (code === null || code.includes('\\')) return null;
  const names = new Set<string>();
  /** 在初值里面：从第几层括号开始的（到同一层的逗号、或者那一层结束为止） */
  let depth = 0, value = -1;
  for (const m of code.matchAll(new RegExp(NAME + '|=>|[=!<>]=+|[()\\[\\]{},=]', 'g'))) {
    const t = m[0];
    if ('([{'.includes(t)) depth++;
    else if (')]}'.includes(t)) { if (--depth < value) value = -1; }
    else if (t === ',') { if (depth === value) value = -1; }
    else if (t === '=') { if (value < 0) value = depth; }
    else if (value < 0 && !/^[\d=!<>]/.test(t) && !/^\s*:/.test(code.slice(m.index + t.length))) names.add(t);
  }
  return { names, body };
}

/** 会停在半路的函数（见 suspends）是不是 async 函数、不是生成器：接着执行时外面没有别的函数。生成器从哪里接着执行都可能；看不出来的当成生成器 */
export function asyncOnly(src: string, fn: number): boolean {
  if (suspends(src, fn) !== true) return false;
  if (src[fn] !== '(') return true;
  const t1 = backToken(src, fn), t2 = t1 && backToken(src, t1.s);
  return t1?.text !== '*' && t2?.text !== '*';
}

/** 函数体开头不分支就能走到的那些：左花括号、空语句、"use strict"、没有初值的声明、标号、try；LEAD 还有 do、没有条件的循环（同 STRAIGHT 前面那一段） */
const PLAIN = '\\{|;|(["\'])use \\w+\\1\\s*;|(?:var|let)\\s+' + NAMES + ';|' + NAME + '\\s*:|try\\b';
const LEAD = '(?:' + PLAIN + '|do\\b|for\\s*\\(\\s*;\\s*;\\s*\\)|while\\s*\\(\\s*(?:1|!0|true)\\s*\\))\\s*';
const FOR_HEAD = new RegExp('^\\s*(?:' + LEAD + ')*for\\s*(?:await\\s*)?\\(');
/** 一路走下来会再走一遍的：do、while (…)、for (;;)、for (; 条件 */
const LOOP_LEAD = /(?<![\w$.])(?:do(?![\w$])|while\s*\(|for\s*\(\s*;)/;
/** for (x of E)、for (E; …) 的 E 开头（a）到第一个能停的地方（b）之间一路求下来，没有分支；太长的不看，当不是 */
const ONWARD_ONLY = new RegExp('^\\s*' + ONWARD + '$');
const onward = (src: string, a: number, b: number): boolean => b - a <= 400 && ONWARD_ONLY.test(noComments(src.slice(a, b)));
const LOOP_HEAD = /(?<![\w$.])(?:do(?![\w$])|while\s*\(|for\s*(?:await\s*)?\()/g;
const noComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => ' '.repeat(m.length));

/**
 * at 那里前面有没有循环的开头（认不出写法时用：宁可多说在循环里，多看一眼变量，不会多记；不管里面的函数、字符串里的）。
 * for (A; …) 的 A 只执行一次，不算在这个循环里
 */
function maybeInLoop(src: string, from: number, at: number): boolean {
  if (at - from > 20_000) return true;
  for (const m of noComments(src.slice(from, at)).matchAll(LOOP_HEAD)) {
    if (!m[0].startsWith('for')) return true;
    const semis: number[] = [];
    const close = scan(src, from + m.index + m[0].length - 1, ';', (k) => semis.push(k));
    if (close < 0 || semis.length !== 2 || at > semis[0]) return true;
  }
  return false;
}

/**
 * 2026-12-15：执行这个函数时，V8 给的能停的地方（places：源码位置，从小到大，不含 return 类型的）里最先经过的是第几个（i）；sure：每次执行
 * 都先经过它、然后才可能返回；loop：它在循环里，一次执行可能经过几次。from：函数体开始的位置。
 *  - reachedFirst 说是的：第一个（i = 0）。它前面有 do、while (…)、for (;;)、for (; 条件 的，loop。
 *  - for (x of E)、for (var k in E)、for await (…)（前面不分支就走到的）：E 里的第一处。E 在循环开始前求一次，空的列表、空的对象也求
 *    （Chrome 159 实测）；绑定 x 的那一处按位置在前，但每圈才一次，进不了循环就一次也不经过。E 开头到那一处之间一路求下来（见 ONWARD）的才 sure。
 *  - for (A;B;U) {…}（前面不分支就走到的）：A、B 里有能停的，先经过的就是第一个（在 B 里的，每圈一次，loop）。都没有的，按位置在前的是 U，第一圈跑完才执行：
 *    取右括号后面的第一处，B 空着、函数体从那里起 reachedFirst 说是的才 sure，loop。
 * 别的都给第一个，不 sure；前面有循环的开头的，loop（见 maybeInLoop）
 */
export function firstPlace(src: string, from: number, places: number[]): { i: number; sure: boolean; loop: boolean } {
  if (!(from >= 0) || !places.length || places[0] < from) return { i: 0, sure: false, loop: false };
  const none = (): { i: number; sure: boolean; loop: boolean } => ({ i: 0, sure: false, loop: maybeInLoop(src, from, places[0]) });
  if (reachedFirst(src, from, places[0])) return { i: 0, sure: true, loop: LOOP_LEAD.test(noComments(src.slice(from, places[0]))) };
  const text = noComments(src.slice(from, Math.min(src.length, from + 400)));
  const m = FOR_HEAD.exec(text);
  if (!m) return none();
  const loop = LOOP_LEAD.test(m[0].replace(/for\s*(?:await\s*)?\($/, ''));
  const open = from + m[0].length - 1;
  const semis: number[] = [];
  const close = scan(src, open, ';', (k) => semis.push(k));
  if (close < 0) return none();
  const index = (at: number): number => places.findIndex((p) => p >= at);
  if (semis.length === 2) {
    // 初值、条件里有能停的：先经过它
    const part = places[0] <= semis[0] ? open : places[0] <= semis[1] ? semis[0] : -1;
    if (part >= 0) return { i: 0, sure: onward(src, part + 1, places[0]), loop: loop || part !== open };
    const blank = (a: number, b: number): boolean => noComments(src.slice(a + 1, b)).trim() === '';
    if (blank(semis[1], close - 1)) return none();
    const j = index(close);
    // 有条件、却没有能停的（o?.k）：第一圈可能就不成立
    return j < 0 ? none() : { i: j, sure: blank(semis[0], semis[1]) && reachedFirst(src, close, places[j]), loop: true };
  }
  if (semis.length) return none();
  // for ([var|let|const] 绑定 of|in E)
  let k = skipTrivia(src, open + 1);
  const decl = /^(?:var|let|const)(?![\w$])/.exec(src.slice(k, k + 6));
  if (decl) k = skipTrivia(src, k + decl[0].length);
  k = src[k] === '[' || src[k] === '{' ? scan(src, k, '') : skipRef(src, k);
  if (k < 0) return none();
  k = skipTrivia(src, k);
  if (!/^(?:of|in)(?![\w$])/.test(src.slice(k, k + 3))) return none();
  const start = skipTrivia(src, k + 2);
  const j = index(start);
  if (j < 0 || places[j] >= close) return none();
  return { i: j, sure: onward(src, start, places[j]), loop };
}

const PLAIN_LEAD = new RegExp('^\\s*(?:(?:' + PLAIN + ')\\s*)*');
/** 里面还有语句的（循环另外看）、声明：从开头看不出这一句到哪里结束 */
const NESTED_STATEMENT = new RegExp('^(?:(?:if|try|switch|with|function|class|async|let|const|var)(?![\\w$])|' + NAME + '\\s*:)');

/** i 那里是 do、while、for：这个循环结束的位置。不是循环的、看不出到哪里结束的给 -1 */
function loopEnd(src: string, i: number, depth = 0): number {
  const word = /^(?:do|while|for)(?![\w$])/.exec(src.slice(i, i + 6))?.[0];
  if (!word || depth > 8) return -1;
  const parens = (j: number): number => { const k = skipTrivia(src, j); return src[k] === '(' ? scan(src, k, '') : -1; };
  const body = (j: number): number => {
    const k = skipTrivia(src, j);
    if (src[k] === '{') return scan(src, k, '');
    if (src[k] === ';') return k + 1;
    const inner = loopEnd(src, k, depth + 1);
    if (inner >= 0 || NESTED_STATEMENT.test(src.slice(k, k + 80))) return inner;
    // 一个表达式的：到不在括号里的第一个分号（省掉了分号的，多看到后面去了也不要紧）
    let semi = -1;
    scan('(' + src.slice(k, k + SCAN_MAX), 0, ';', (p) => { if (semi < 0) semi = k + p; });
    return semi;
  };
  if (word === 'do') {
    const b = body(i + 2), k = b < 0 ? -1 : skipTrivia(src, b);
    return k >= 0 && src.startsWith('while', k) ? parens(k + 5) : -1;
  }
  let k = skipTrivia(src, i + word.length);
  if (word === 'for' && src.startsWith('await', k)) k = skipTrivia(src, k + 5);
  const close = parens(k);
  return close < 0 ? -1 : body(close);
}

/**
 * 2026-12-16：async 函数、生成器，开头就是循环的（at：先经过的那一处，见 firstPlace），停在半路以后接着执行，会不会再经过 at：最外层的那个循环里（连同它的头）
 * 有 await、yield 的才会。只看词，字符串、注释、里面的函数里的也算；循环看不出来的，整个函数里有就当会
 */
export function comesBack(src: string, from: number, at: number, end: number): boolean {
  const start = from + PLAIN_LEAD.exec(noComments(src.slice(from, Math.min(end, from + 400))))![0].length;
  const to = at >= start ? loopEnd(src, start) : -1;
  return /(?<![\w$])(?:await|yield)(?![\w$])/.test(src.slice(from, to > at ? to : end));
}

/** 后面的 / 是正则开头的词；括号后面的 / 是正则开头的语句 */
const BEFORE_REGEX = /^(?:return|typeof|case|do|else|in|of|void|delete|throw|new|instanceof|yield|await)$/;
const HEAD_WORD = /^(?:if|while|for|with)$/;
/** from 到 end 的代码：注释、字符串、正则、模板里的文字换成空格（模板里 ${…} 的留着），长度不变。认不清的给 null */
function codeOnly(src: string, from: number, end: number): string | null {
  const out: string[] = [];
  /** 还没配上的括号：if (、while ( 这些的是 h，模板里的 ${ 是 $ */
  const open: string[] = [];
  let done = from, operand = false, word = '';
  const blank = (a: number, b: number): void => { out.push(src.slice(done, a), src.slice(a, b).replace(/[^\n]/g, ' ')); done = b; };
  /** 模板里的文字，从 k 起，到 ${ 或结尾的反引号后面 */
  const text = (k: number): number => {
    for (let e = k; e < end; e++) {
      if (src[e] === '\\') { e++; continue; }
      if (src[e] === '`') { blank(k, e); operand = true; return e + 1; }
      if (src[e] === '$' && src[e + 1] === '{') { blank(k, e); open.push('$'); operand = false; return e + 2; }
    }
    return -1;
  };
  for (let k = from; k < end;) {
    const c = src[k];
    if (/\s/.test(c)) { k++; continue; }
    if (c === '/' && (src[k + 1] === '/' || src[k + 1] === '*')) {
      const e = src[k + 1] === '/' ? src.indexOf('\n', k) : src.indexOf('*/', k + 2) + 2;
      const to = e < k ? end : Math.min(e, end);
      blank(k, to); k = to; continue;
    }
    if (c === '"' || c === "'" || (c === '/' && !operand)) {
      let e = k + 1, cls = false;
      while (e < end && (cls || src[e] !== c)) { if (src[e] === '\\') e++; else if (src[e] === '\n') return null; else if (c === '/' && src[e] === '[') cls = true; else if (src[e] === ']') cls = false; e++; }
      if (e >= end) return null;
      blank(k + 1, e); k = e + 1;
      if (c === '/') while (k < end && /[a-z]/i.test(src[k])) k++;
      operand = true; word = ''; continue;
    }
    if (c === '`') { k = text(k + 1); word = ''; if (k < 0) return null; continue; }
    if (NAME_CHAR.test(c)) {
      let e = k;
      while (e < end && NAME_CHAR.test(src[e])) e++;
      const key = /\.\s*$/.test(src.slice(Math.max(from, k - 4), k));
      word = key ? '' : src.slice(k, e);
      operand = !BEFORE_REGEX.test(word);
      k = e; continue;
    }
    // a++ / 2、++/x/：前后都不变
    if ((c === '+' || c === '-') && src[k + 1] === c) { k += 2; word = ''; continue; }
    if (c === '(' || c === '[' || c === '{') { open.push(c === '(' && HEAD_WORD.test(word) ? 'h' : c); operand = false; }
    else if (c === ')' || c === ']' || c === '}') {
      const o = open.pop();
      if (c === '}' && o === '$') { k = text(k + 1); if (k < 0) return null; continue; }
      operand = c === ']' || (c === ')' && o !== 'h');
    } else operand = false;
    word = '';
    k++;
  }
  if (open.length) return null;
  out.push(src.slice(done, end));
  return out.join('');
}

/** code（见 codeOnly）里 k 处的左括号（k 前面没有开着的），配上的右括号后面；配不上的给 -1 */
function closeOf(code: string, k: number): number {
  let n = 0;
  for (let j = k; j < code.length; j++) if ('([{'.includes(code[j])) n++; else if (')]}'.includes(code[j]) && --n === 0) return j + 1;
  return -1;
}
/** code（见 codeOnly）里从 k 起的一句，到哪里结束；看不出来的给 -1 */
function statementEnd(code: string, k: number, depth = 0): number {
  const at = (i: number): number => { while (i < code.length && /\s/.test(code[i])) i++; return i; };
  const starts = (i: number, word: string): boolean => code.startsWith(word, i) && !/[\w$\u0080-￿]/.test(code[i + word.length] ?? '');
  /** 括号里面的、或者一句的，结束的位置 */
  const close = (i: number): number => closeOf(code, i);
  const group = (i: number, open: string): number => { const o = i < 0 ? -1 : at(i); return o >= 0 && code[o] === open ? close(o) : -1; };
  const body = (i: number): number => (i < 0 || depth > 40 ? -1 : statementEnd(code, i, depth + 1));
  k = at(k);
  if (code[k] === '{') return close(k);
  if (starts(k, 'if')) { const e = body(group(k + 2, '(')), n = at(Math.max(0, e)); return e >= 0 && starts(n, 'else') ? body(n + 4) : e; }
  if (starts(k, 'for')) { const n = at(k + 3); return body(group(starts(n, 'await') ? n + 5 : n, '(')); }
  if (starts(k, 'while') || starts(k, 'with')) return body(group(k + (code[k + 2] === 'i' ? 5 : 4), '('));
  if (starts(k, 'do')) { const e = body(k + 2), n = at(Math.max(0, e)); return e >= 0 && starts(n, 'while') ? group(n + 5, '(') : -1; }
  if (starts(k, 'switch')) return group(group(k + 6, '('), '{');
  if (starts(k, 'try')) {
    let e = group(k + 3, '{'), n = at(Math.max(0, e));
    if (e >= 0 && starts(n, 'catch')) { n = at(n + 5); e = group(code[n] === '(' ? close(n) : n, '{'); n = at(Math.max(0, e)); }
    return e >= 0 && starts(n, 'finally') ? group(n + 7, '{') : e;
  }
  const label = /^[\w$\u0080-￿]+\s*:/.exec(code.slice(k, k + 80));
  if (label) return body(k + label[0].length);
  // 一个表达式、return 这些：到括号外面的分号、外面那一层的右括号，或者换行后面另起的一句
  for (let j = k, n = 0; j < code.length; j++) {
    const c = code[j];
    if ('([{'.includes(c)) n++;
    else if (')]}'.includes(c)) { if (--n < 0) return j; }
    else if (!n && (c === ';' || (c === '\n' && /^\s*(?:return|if|for|while|do|var|let|const|try|switch|throw|break|continue)(?![\w$])/.test(code.slice(j, j + 200))))) return j + 1;
  }
  return -1;
}
const EACH_HEAD = /^for(?:\s+await)?\s*$/;
/** for 的括号里面是不是 x of y（不是 x in y，也不是 a; b; c） */
function eachOf(head: string): boolean {
  let depth = 0, first = '';
  for (const m of head.matchAll(/[([{]|[)\]}]|;|(?<![\w$.\u0080-￿])(?:of|in)(?![\w$\u0080-￿])/g)) {
    const c = m[0];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth || first) { if (!depth && c === ';') return false; }
    else if (c === ';') return false;
    // 名字就叫 of 的变量：for (of of y)、for (let of in y)
    else if (c === 'in' || !/(?:^|(?<![\w$.\u0080-￿])(?:var|let|const|using))\s*$/.test(head.slice(0, m.index))) first = c;
  }
  return first === 'of';
}
/** 后面的 { 是语句的，不是函数体：if (…) {、for await (…) { 这些 */
const BLOCK_HEAD = /(?<![\w$.])(?:if|for|while|switch|with|catch|await)\s*$/;
/**
 * 2026-12-16 7b：往上找到的调用者（见 climb）里，函数体自己这一层的 return 和循环（里面的函数的不算）。body 是函数体的左大括号，end 是右大括号后面。
 * 只有 return 一个值的才有返回值可记：网易云刷新时找到的 188 个调用者里，146 个没有（整份脚本、一个模块外面包的那一层多半是），断点下了也是白停。
 * 不看 V8 给的位置：var r = f(t); return r 这样的，V8 不给 return 那一处（真实脚本的 4.5 万个 return 里有 15%）。
 * returns：return 一个值的，at 是这个词的位置，end 是这一句结束的地方（省掉了分号的，多看到后面去了也不要紧）。loops：for、while、do 这些词的位置。认不清的给 null。
 * mute：V8 不停的那些——写在有 finally 的 try、catch 里的，写在 for…of 里的（2026-12-16 6d 在 Chrome 159 里核对）
 */
export interface OwnReturns { returns: { at: number; end: number; mute?: true }[]; loops: number[] }
export function ownReturns(src: string, body: number, end: number): OwnReturns | null {
  const code = src[body] === '{' && src[end - 1] === '}' ? codeOnly(src, body, end) : null;
  if (code === null) return null;
  const returns: OwnReturns['returns'] = [], loops: number[] = [];
  /** 左括号的位置；最近配上的那一对；开着的左大括号（fn：是函数体；guard、of：是 try 或 catch、是 for…of 的，开始时有几个 return）；有几层函数 */
  const parens: number[] = [], braces: { fn: boolean; guard: number; of: number }[] = [];
  let pair = { open: -1, close: -1 }, inside = 0, value: { at: number; end: number; depth: number } | null = null;
  /** 刚结束的 try、catch；刚看完头的 for…of（右括号的位置、开始时有几个 return）；不带大括号的 for…of（从哪里到哪里；看不出来的，到的比从的还前） */
  let ended = { close: -1, guard: -1 }, each = { close: -1, of: -1 };
  const bare: [number, number][] = [];
  const mute = (from: number): void => { for (let i = from; i < returns.length; i++) returns[i].mute = true; };
  const blank = (a: number, b: number): boolean => a >= 0 && !code.slice(a + 1, b).trim();
  const over = (k: number): void => { if (value) { value.end = body + k; returns.push({ at: value.at, end: value.end }); value = null; } };
  for (const m of code.matchAll(/[(){};]|(?<![\w$.\u0080-￿])(?:return|for|while|do|finally)(?![\w$\u0080-￿])/g)) {
    const k = m.index, c = m[0];
    if (c === '(') parens.push(k);
    else if (c === ')') {
      const open = parens.pop();
      if (open === undefined) return null;
      pair = { open, close: k };
      const word = inside || !loops.length ? -1 : loops[loops.length - 1] - body;
      if (word >= 0 && EACH_HEAD.test(code.slice(word, open)) && eachOf(code.slice(open + 1, k))) {
        over(word);
        each = { close: k, of: returns.length };
        if (!/^\s*\{/.test(code.slice(k + 1, k + 400))) bare.push([body + word, body + statementEnd(code, k + 1)]);
      }
    }
    else if (c === '{') {
      const lead = code.slice(Math.max(0, k - 200), k).trimEnd(), p = k - (Math.min(k, 200) - lead.length) - 1;
      // 换了行的 f(x)⏎{…}：可能是省掉了分号的一次调用和后面的一段，当成不是函数
      const fn = k > 0 && (lead.endsWith('=>') || (p === pair.close && !BLOCK_HEAD.test(code.slice(Math.max(0, pair.open - 40), pair.open)) && (!code.slice(p, k).includes('\n') || /(?<![\w$.])function\s*\*?\s*[\w$\u0080-￿]*\s*$/.test(code.slice(Math.max(0, pair.open - 200), pair.open)))));
      const b = { fn, guard: -1, of: -1 };
      braces.push(b);
      if (fn) inside++;
      else if (!inside) {
        // try {、catch {、catch (e) {：这个词的位置
        const to = p === pair.close ? pair.open : k, from = Math.max(0, to - 200);
        const word = /(?<![\w$.\u0080-￿])(try|catch)$/.exec(code.slice(from, to).trimEnd()), at = word ? from + word.index : -1;
        if (word?.[1] === 'try') { over(at); b.guard = returns.length; }
        else if (word && blank(ended.close, at)) b.guard = ended.guard;
        else if (p === each.close) b.of = each.of;
      }
    } else if (c === '}') {
      const b = braces.pop();
      if (!b) return null;
      if (b.fn) inside--;
      else if (value && !inside && braces.length < value.depth) over(k);
      if (b.guard >= 0) ended = { close: k, guard: b.guard };
      if (b.of >= 0) mute(b.of);
    } else if (inside) continue;
    else if (c === ';') { if (value && braces.length === value.depth) over(k); }
    else if (c === 'finally') { if (blank(ended.close, k)) mute(ended.guard); }
    else if (c !== 'return') loops.push(body + k);
    else if (!/^[^\S\n]*(?:[;}:\n]|$)/.test(code.slice(k + 6, k + 206))) { over(k); value = { at: body + k, end: -1, depth: braces.length }; }
  }
  if (braces.length || parens.length || inside) return null;
  for (const [a, b] of bare) for (const r of returns) if (r.at > a && r.at < b) r.mute = true;
  return { returns, loops };
}

/**
 * 这个函数停在 at 那一处（调用别的函数）时，还会执行到自己的哪些 return：at 后面的、at 就写在它里面的；at 在循环里的，还有最外面那个循环里的——转回来就到
 * （结束在哪里看不出来的循环，当成在里面）。value：有没有 return 一个值的；from：从哪里往后问 V8 不漏
 */
export function returnsFrom(src: string, own: OwnReturns, at: number): { value: boolean; from: number } {
  let from = at, over = 0;
  for (const x of own.loops) {
    if (x >= at) break;
    // 写在已经转完的循环里面的，也转完了
    if (x < over) continue;
    const e = loopEnd(src, x);
    if (e < 0 || e > at) { from = x; break; }
    over = e;
  }
  return { value: own.returns.some((r) => r.at >= from || r.end >= at), from };
}

/**
 * V8 给的这个函数里能停的地方（places：在源码的哪里，是不是标成返回处的），哪些下断点（给出是第几个）。main：停着的地方（at）往后的返回处，原来就下的。
 * extra：at 前面的（循环转回来才到）；还有 V8 把返回处和紧接着的下一句并成一处、没有标成返回处的（if (a) return f(x);g(y)：停下时没有返回值的，是停在后一句上；
 * 2026-12-16 7b 在真实脚本里数：两万多个 return 里有 55 个。V8 不停的 return 后面那一句不算：TypeScript 的 __generator 就是这样写的，断点下在那里每圈白停一次）。各最多 max 个：return 一个值的先要，近的在前；最后一处（多半是函数结尾）总要
 */
export function pickReturns(src: string, own: OwnReturns, at: number, places: { at: number; ret: boolean }[], max: number): { main: number[]; extra: number[] } {
  /** 这一处是哪一句 return 的（由前到后排着的，互不重叠） */
  const of = (o: number): OwnReturns['returns'][number] | undefined => {
    let a = 0, b = own.returns.length;
    while (a < b) { const m = (a + b) >> 1; if (own.returns[m].at < o) a = m + 1; else b = m; }
    return a && o <= own.returns[a - 1].end + 1 ? own.returns[a - 1] : undefined;
  };
  const value = (o: number): boolean => { const r = of(o); return !!r && !r.mute; }, merged = (o: number): boolean => value(o) && of(o)!.end === o - 1 && src[o - 1] === ';';
  const cap = (l: number[]): number[] => {
    if (l.length <= max) return l;
    const last = l[l.length - 1], rest = l.slice(0, -1);
    return [...rest.filter((i) => value(places[i].at)), ...rest.filter((i) => !value(places[i].at))].slice(0, max - 1).concat(last);
  };
  const all = places.map((_, i) => i);
  return { main: cap(all.filter((i) => places[i].ret && places[i].at >= at)), extra: cap(all.filter((i) => (places[i].ret ? places[i].at < at : merged(places[i].at)))) };
}

/** 一次最多看多长的函数（整个打包文件包在一个函数里的有几 MB） */
const ASSIGN_MAX = 200_000;
/** 赋值（=、+= 这些）；++、-- */
const STORE = '\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>])', STEP = '(?:\\+\\+|--)';
/** 会改数组内容的方法 */
const MUTATE = '\\s*\\??\\.\\s*(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set)\\s*\\(';
/** 只是读的 arguments：长度、取一项、f.apply(x, arguments)、[].slice.call(arguments)、f(...arguments)、for (x of arguments) */
const ARGUMENTS = /(?<![\w$]|(?<!\.\.)\.\s*)arguments(?![\w$])/g, ARGUMENTS_READ = new RegExp('(?<![\\w$]|\\.\\s*)(?<!' + STEP + '\\s*)(?<!delete\\s+)arguments\\s*(?:\\.\\s*length(?![\\w$])|\\[[^\\[\\]]*\\])(?!' + STORE + '|\\s*' + STEP + ')|\\.\\s*apply\\s*\\([^()]*,\\s*arguments\\s*\\)|\\.\\s*slice\\s*\\.\\s*call\\s*\\(\\s*arguments(?![\\w$])|(?:\\.\\.\\.|(?<![\\w$.])of\\s)\\s*arguments\\s*\\)', 'g');
const NESTED_FUNCTION = new RegExp('(?<![\\w$\\u0080-\\uffff]|\\.\\s*)function(?![\\w$\\u0080-\\uffff])\\s*\\*?\\s*(?:' + NAME + '\\s*)?\\(', 'g');
/**
 * 2026-12-17 用户（剑鱼标讯）：解密 data 的 AESDecrypt 返回时对不上进去的那一次，参数（密文）没有记下。它里面有一个混淆器加的 function () { … .apply(x, arguments) …，
 * 原来当成可能改 AESDecrypt 的参数。普通函数有自己的 arguments，写在 code（见 codeOnly）里面那几个函数里的换成空格；箭头函数没有自己的，用的就是外面的，留着
 */
function ownArgumentsOnly(code: string): string {
  let out = '', done = 0;
  NESTED_FUNCTION.lastIndex = 0;
  for (let m = NESTED_FUNCTION.exec(code); m; m = NESTED_FUNCTION.exec(code)) {
    const open = m.index + m[0].length - 1, close = closeOf(code, open), body = close < 0 ? -1 : close + code.slice(close).search(/\S/);
    const end = body >= close && code[body] === '{' ? closeOf(code, body) : -1;
    // 认不清到哪里结束的，照旧都算外面的
    if (end < 0) continue;
    out += code.slice(done, open) + code.slice(open, end).replace(/(?<![\w$])arguments(?![\w$])/g, '         ');
    done = NESTED_FUNCTION.lastIndex = end;
  }
  return out + code.slice(done);
}
let lastCode: { src: string; fn: number; from: number; end: number; code: string | null } | null = null;
/**
 * 2026-12-16：函数（fn 是 V8 给的位置，函数体从 from 到 end）执行时有没有可能改 name：变量重新赋值；name 是 a.b 的，还有给 a.b、a[…] 赋值。没有的，返回时读到的还是
 * 进去时的（对象交给别处改了内容的，这里看不出来）。看不准的当有：eval、拿去改的 arguments、里面的函数里同名的、声明时给初值的、参数表里还有函数的
 */
export function mayAssign(src: string, fn: number, from: number, end: number, name: string): boolean {
  if (end - from > ASSIGN_MAX || !new RegExp('^' + NAME + '(?:\\.|$)').test(name)) return true;
  if (lastCode?.src !== src || lastCode.fn !== fn || lastCode.from !== from || lastCode.end !== end) {
    const head = fn >= 0 && fn < from ? codeOnly(src, fn, from + (src[from] === '{' ? 0 : src[from - 1] === '{' ? -1 : 0)) : null;
    const plainHead = head !== null && !/=>|(?<![\w$.])(?:function|class)(?![\w$])|\)\s*\{/.test(head.replace(/=>[\s(]*$/, ''));
    let code = plainHead ? codeOnly(src, from, end) : null;
    const own = code === null ? '' : ownArgumentsOnly(code);
    if (code !== null && (/\\|(?<![\w$.])(?:eval|with)(?![\w$])/.test(code) || (own.match(ARGUMENTS)?.length ?? 0) !== (own.match(ARGUMENTS_READ)?.length ?? 0))) code = null;
    lastCode = { src, fn, from, end, code };
  }
  const code = lastCode.code;
  if (code === null) return true;
  const dot = name.indexOf('.'), word = (x: string): string => x.replace(/[^\w]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '(?![\\w$\\u00a0-\\uffff])';
  const v = '(?<![\\w$\\u00a0-\\uffff]|(?<!\\.\\.)\\.\\s*)' + word(dot < 0 ? name : name.slice(0, dot)), close = '(?:\\s*\\))*';
  const forms = [v + close + '(?:' + STORE + '|\\s*' + STEP + '|\\s*(?:of|in)(?![\\w$]))', STEP + '[\\s(]*' + v];
  if (dot >= 0) {
    const key = '\\s*\\??\\.\\s*' + word(name.slice(dot + 1)), item = '\\s*(?:\\?\\.\\s*)?\\[[^\\]]*\\]';
    forms.push(v + '(?:' + key + '|' + item + ')' + close + '(?:' + STORE + '|\\s*' + STEP + '|\\s*(?:of|in)(?![\\w$]))', v + MUTATE);
  }
  if (new RegExp(forms.join('|')).test(code)) return true;
  // [a, {b: x}] = …、for (const {x} of …)、catch (x)：括起来的那一段里有这个名字
  const has = new RegExp(v), pair: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  for (const m of code.matchAll(/[\]}]\s*(?:\)\s*)*(?:=(?![=>])|(?:of|in)(?![\w$]))|(?<![\w$.])catch\s*\(/g)) {
    if (m[0].startsWith('catch')) { const i = m.index + m[0].length; if (has.test(code.slice(i, code.indexOf('{', code.indexOf(')', i)) + 1 || undefined))) return true; continue; }
    const stack: string[] = [];
    let k = m.index;
    for (; k >= 0; k--) {
      if (pair[code[k]]) stack.push(pair[code[k]]);
      else if ('([{'.includes(code[k]) && stack.pop() !== code[k]) return true;
      if (!stack.length) break;
    }
    if (k < 0) return true;
    // a[x] = …：取的是哪一项，不是给 x 赋值
    const before = /([\w$\u00a0-\uffff]+|[)\]])\s*$/.exec(code.slice(Math.max(0, k - 40), k))?.[1];
    if (code[k] === '[' && before && !/^(?:var|let|const|return|of|in|case|do|else|typeof|void|delete|throw|yield|await)$/.test(before)) continue;
    if (has.test(code.slice(k, m.index + 1))) return true;
  }
  return false;
}

/** 函数（fn、from 同 mayAssign）的参数名。有默认值、解构、剩余参数的，认不了的给 null */
export function paramNames(src: string, fn: number, from: number): string[] | null {
  const head = fn >= 0 && fn < from ? codeOnly(src, fn, from + (src[from] === '{' ? 0 : src[from - 1] === '{' ? -1 : 0)) : null;
  const m = head === null ? null : new RegExp('^(?:async(?![\\w$\\u00a0-\\uffff]))?\\s*(?:\\(([^()]*)\\)|(' + NAME + '))\\s*(?:=>\\s*)?$').exec(head);
  if (!m) return null;
  const list = (m[1] ?? m[2]).split(',').map((x) => x.trim());
  if (!list[list.length - 1]) list.pop();
  return list.every((x) => new RegExp('^' + NAME + '$').test(x)) ? list : null;
}

/** 函数的原文（fn 到 end）去掉注释、空白，字符串、数字的内容抹掉：比较两份脚本里的函数是不是同一个用。认不了的 null */
function shapeOf(src: string, fn: number, end: number): string | null {
  if (!(fn >= 0 && end > fn && end <= src.length)) return null;
  const out: string[] = [];
  let lastName = false;
  for (let k = fn; k < end; ) {
    const c = src[k];
    if (/\s/.test(c)) { k++; continue; }
    if (c === '/' && (src[k + 1] === '/' || src[k + 1] === '*')) { k = skipTrivia(src, k); continue; }
    if (c === '"' || c === "'" || c === '`') {
      let e = k + 1;
      while (e < end && src[e] !== c) { if (src[e] === '\\') e++; e++; }
      if (e >= end) return null;
      out.push(c + c); k = e + 1; lastName = false; continue;
    }
    if (c === '/' && regexAllowed(src, k, fn)) {
      let e = k + 1, cls = false;
      while (e < end && (cls || src[e] !== '/')) { if (src[e] === '\\') e++; else if (src[e] === '[') cls = true; else if (src[e] === ']') cls = false; else if (src[e] === '\n') return null; e++; }
      if (e >= end) return null;
      while (e + 1 < end && /[a-z]/i.test(src[e + 1])) e++;
      out.push(src.slice(k, e + 1)); k = e + 1; lastName = false; continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[k + 1] ?? ''))) {
      const n = /^(?:0[xob][\da-f_]+|\d[\d_]*\.?[\d_]*(?:e[+-]?\d+)?|\.\d[\d_]*(?:e[+-]?\d+)?)n?/i.exec(src.slice(k, Math.min(end, k + 64)));
      const len = n ? n[0].length : 1;
      out.push((lastName ? ' ' : '') + '0'); k += len; lastName = true; continue;
    }
    if (NAME_CHAR.test(c)) {
      let e = k;
      while (e < end && NAME_CHAR.test(src[e])) e++;
      out.push((lastName ? ' ' : '') + src.slice(k, e)); k = e; lastName = true; continue;
    }
    out.push(c); k++; lastName = false;
  }
  return out.join('');
}

/** 函数的结尾：带大括号的按括号配出来（参数表 + 函数体）；不带大括号的箭头函数、配不出来的用给的 end */
function endOf(src: string, fn: number, end: number): number {
  const h = src[fn] === '(' ? null : arrowHead(src, fn);
  if (src[fn] !== '(' && !h) return end;
  const close = h ? h.arrow : scan(src, fn, '');
  if (close < 0) return end;
  const b = skipTrivia(src, h ? close + 2 : close);
  const at = !h && src.startsWith('=>', b) ? skipTrivia(src, b + 2) : b;
  if (src[at] !== '{') return end;
  const e = scan(src, at, '');
  return e > 0 ? e : end;
}

/** 函数前面写的名字：function enc(、enc = function(、enc: (x) =>、var enc = x =>、方法名 enc(、"enc"(；没有名字的给空的 */
function nameBefore(src: string, fn: number): string {
  let t = backToken(src, fn);
  const close = src[fn] === '(' ? scan(src, fn, '') : -1;
  // 参数表开头的箭头函数和带 async 的一样，看它被赋给谁
  if (close > 0 && !src.startsWith('=>', skipTrivia(src, close)) && t) {
    if (t.kind === 'punct' && t.text === '*') t = backToken(src, t.s);
    if (!(t && t.kind === 'name' && t.text === 'function')) return t && t.kind !== 'punct' ? t.text : '';
    // 不带名字的 function：看它被赋给谁
    t = backToken(src, t.s);
    if (t && t.kind === 'name' && t.text === 'async') t = backToken(src, t.s);
  }
  if (!t || t.kind !== 'punct' || (t.text !== '=' && t.text !== ':') || (t.text === '=' && /[=!<>+\-*/%&|^?]/.test(src[t.s - 1] ?? ''))) return '';
  const key = backToken(src, t.s);
  return key && key.kind !== 'punct' ? key.text : '';
}

/**
 * 2026-12-15：同一个地址、内容变了的脚本（刷新后内嵌脚本整体往下挪了、前面多了别的函数）里，停住的函数是不是计划的那个。a 是计划时的脚本，
 * b 是现在的；aFn、bFn 是 V8 给的函数位置（functionAt），aEnd、bEnd 是函数结束的位置（不带大括号的箭头函数用得着，带大括号的按括号配）。
 * 函数前面写的名字一样（function enc(、enc = function(、enc: (x) =>、方法名；都没有名字的算一样），并且参数表加函数体去掉注释、空白，
 * 字符串、数字的内容抹掉以后一样，才算同一个。只差名字和一个字符串的（enc、dec）不是
 */
export function sameFunction(a: string, aFn: number, aEnd: number, b: string, bFn: number, bEnd: number): boolean {
  if (nameBefore(a, aFn) !== nameBefore(b, bFn)) return false;
  const x = shapeOf(a, aFn, endOf(a, aFn, aEnd)), y = shapeOf(b, bFn, endOf(b, bFn, bEnd));
  return x !== null && x === y;
}

/** 找函数时前后各看这么多个字符（见 movedTo） */
const AROUND = 40;

/**
 * 2026-12-16：同一个地址、内容变了的脚本 b 里，a 里的这个函数（fn、body、end：V8 给的位置，函数体的开始，函数的结束）现在在哪里：从 fn 起的原文一个字没变，
 * 前面写的名字也一样，紧挨着的前面或者后面有一边也没变。两边都变了的，要整份脚本里原来、现在都只有这一处，脚本的开头或者结尾也没变——别的脚本里抄来的一份
 * 不是它（5d 的样例：刷新后多出来的一段里也有同样的函数）。给它的 fn；没有的 -1，不止一处的 -2
 */
export function movedTo(a: string, fn: number, body: number, end: number, b: string): number {
  const text = a.slice(fn, endOf(a, fn, end)), name = nameBefore(a, fn);
  const is = (k: number): boolean => functionAt(b, k + body - fn) === k && nameBefore(b, k) === name;
  const before = (s: string, k: number): string => s.slice(Math.max(0, k - AROUND), k), after = (s: string, k: number): string => s.slice(k + text.length, k + text.length + AROUND);
  const first = b.indexOf(text), [x, y] = [before(a, fn), after(a, fn)];
  let found = -1;
  for (let k = first; k >= 0; k = b.indexOf(text, k + 1)) {
    if ((before(b, k) !== x && after(b, k) !== y) || !is(k)) continue;
    if (found >= 0) return -2;
    found = k;
  }
  if (found >= 0 || first < 0 || b.lastIndexOf(text) !== first || a.indexOf(text) !== a.lastIndexOf(text)) return found;
  return (b.slice(0, AROUND) === a.slice(0, AROUND) || b.slice(-AROUND) === a.slice(-AROUND)) && is(first) ? first : -1;
}
