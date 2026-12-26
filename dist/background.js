import { W as WasmLeftovers, a as WASM_RUNTIME, w as wasmBreakpoints, b as wasmFrameUrl, c as wasmModuleName, n as noHits, d as wasmPauseAt, i as isWasmFrame, e as wasmParams, f as wasmStackTop, g as wasmMemory, l as longText, s as sameLong, h as isJsonType, j as sampleOf, o as observedRequest, k as noHash, r as riverPage, p as parseSetCookie, m as heldBefore, q as stopsBefore, t as setCookieExpiry, F as FN_SOURCE_MAX, E as ENTRY_READER, u as resultExpression, v as readerExpression, x as samePlace$1, y as readText, z as readJsonOf, A as callersOf$1, B as nativeName, C as CallFinisher, D as exportedFunctions, G as wasmBytesKey } from "./chunks/wasm-code-6ptnc5eU.js";
import { a as STAGE2_MAX_BYTES, d as STAGE2_CAP_BYTES, P as PAGE_CAP_BYTES, f as STAGE2_MAX_SCRIPTS, g as STAGE2_CAP_COUNT, h as PAGE_CAP_COUNT, i as STAGE2_WINDOW_MS } from "./chunks/round-target-BSHv1wsf.js";
function offsetInScript(source, lineNumber, columnNumber, startLine = 0, startColumn = 0) {
  const line = lineNumber - startLine;
  if (line < 0) return -1;
  let off = 0;
  for (let i = 0; i < line; i++) {
    const nl = source.indexOf("\n", off);
    if (nl < 0) return -1;
    off = nl + 1;
  }
  const col = line === 0 ? columnNumber - startColumn : columnNumber;
  if (col < 0) return -1;
  return off + col;
}
function isDebuggerStatementAt(source, lineNumber, columnNumber, startLine = 0, startColumn = 0) {
  const off = offsetInScript(source, lineNumber, columnNumber, startLine, startColumn);
  if (off < 0 || off > source.length) return false;
  return /^[ \t]{0,8}debugger(?![\w$])/.test(source.slice(off, off + 24));
}
function muteBreakpointParams(loc, meta) {
  const at = { lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
  if (meta?.hash) return { method: "Debugger.setBreakpointByUrl", params: { scriptHash: meta.hash, ...at, condition: "false" }, key: "h:" + meta.hash + ":" + at.lineNumber + ":" + at.columnNumber };
  if (meta?.url) return { method: "Debugger.setBreakpointByUrl", params: { url: meta.url, ...at, condition: "false" }, key: "u:" + meta.url + ":" + at.lineNumber + ":" + at.columnNumber };
  return { method: "Debugger.setBreakpoint", params: { location: { scriptId: loc.scriptId, ...at }, condition: "false" }, key: "s:" + loc.scriptId + ":" + at.lineNumber + ":" + at.columnNumber };
}
function shouldMuteAnonymous(previousAt, now) {
  return previousAt !== void 0 && now - previousAt >= 300;
}
function stackHasRecursion(callFrames, limit = 64) {
  const seen = /* @__PURE__ */ new Set();
  for (const f of (callFrames ?? []).slice(0, limit)) {
    const fl = f.functionLocation;
    const key = fl && fl.scriptId ? fl.scriptId + ":" + (fl.lineNumber ?? 0) + ":" + (fl.columnNumber ?? 0) : (f.location?.scriptId ?? "") + "#" + (f.functionName ?? "");
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
function lineStarts(src) {
  const out = [0];
  for (let i = src.indexOf("\n"); i >= 0; i = src.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}
function offsetAt(src, starts, line, column) {
  if (line < 0 || line >= starts.length || column < 0) return -1;
  const at = starts[line] + column;
  return at <= src.length ? at : -1;
}
function scriptOffset(s, loc) {
  if (!loc) return -1;
  const line = Number(loc.lineNumber ?? 0), column = Number(loc.columnNumber ?? 0);
  return offsetAt(s.src, s.starts, line - s.line, line === s.line ? column - s.column : column);
}
function placeAt(s, at) {
  let lo = 0, hi = s.starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (s.starts[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return { lineNumber: s.line + lo, columnNumber: at - s.starts[lo] + (lo === 0 ? s.column : 0) };
}
const ID = /[\w$ -￿]/;
const SCAN_MAX = 6e3;
function regexAllowed(src, i, from) {
  let k = i - 1;
  while (k >= from && /\s/.test(src[k])) k--;
  if (k < from) return true;
  const c = src[k];
  if (/[(,=:[!&|?{};+\-*%<>~^]/.test(c)) return true;
  const word = /([A-Za-z_$]+)$/.exec(src.slice(Math.max(from, k - 10), k + 1))?.[1];
  return !!word && /^(return|typeof|case|do|else|in|of|void|delete|throw|new|instanceof)$/.test(word);
}
function scan(src, i, stops, onStop) {
  const end = Math.min(src.length, i + SCAN_MAX);
  const stack = [];
  const pair = { "(": ")", "[": "]", "{": "}" };
  const from = i;
  for (let k = i; k < end; k++) {
    const c = src[k];
    if (c === '"' || c === "'") {
      k++;
      while (k < end && src[k] !== c) {
        if (src[k] === "\\") k++;
        else if (src[k] === "\n") return -1;
        k++;
      }
      if (k >= end) return -1;
      continue;
    }
    if (c === "`") {
      k++;
      while (k < end && src[k] !== "`") {
        if (src[k] === "\\") {
          k += 2;
          continue;
        }
        if (src[k] === "$" && src[k + 1] === "{") {
          const close = scan(src, k + 1, "");
          if (close < 0) return -1;
          k = close;
          continue;
        }
        k++;
      }
      if (k >= end) return -1;
      continue;
    }
    if (c === "/" && src[k + 1] === "/") {
      const nl = src.indexOf("\n", k);
      if (nl < 0 || nl >= end) return -1;
      k = nl;
      continue;
    }
    if (c === "/" && src[k + 1] === "*") {
      const close = src.indexOf("*/", k + 2);
      if (close < 0 || close >= end) return -1;
      k = close + 1;
      continue;
    }
    if (c === "/" && regexAllowed(src, k, from)) {
      k++;
      let cls = false;
      while (k < end && (cls || src[k] !== "/")) {
        if (src[k] === "\\") k++;
        else if (src[k] === "[") cls = true;
        else if (src[k] === "]") cls = false;
        else if (src[k] === "\n") return -1;
        k++;
      }
      if (k >= end) return -1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      stack.push(pair[c]);
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return k + 1;
      continue;
    }
    if (stack.length === 1 && stops.includes(c)) onStop?.(k);
  }
  return -1;
}
function skipRef(src, i) {
  for (let guard = 0; guard < 64; guard++) {
    if (i < src.length && ID.test(src[i])) {
      while (i < src.length && ID.test(src[i])) i++;
      continue;
    }
    const j = skipSpace(src, i);
    if (src[j] === "." && src[j + 1] !== ".") {
      i = skipSpace(src, j + 1);
      continue;
    }
    if (src.startsWith("?.", j) && src[j + 2] !== "(" && src[j + 2] !== "[") {
      i = skipSpace(src, j + 2);
      continue;
    }
    if (src[j] === "[") {
      const e = scan(src, j, "");
      if (e < 0) return -1;
      i = e;
      continue;
    }
    return j;
  }
  return -1;
}
function closeKey(src, i) {
  if (src[i] === '"' || src[i] === "'") {
    const q = src[i];
    let k = i + 1;
    while (k < src.length && src[k] !== q) {
      if (src[k] === "\\") k++;
      k++;
    }
    i = skipSpace(src, k + 1);
  }
  return src[i] === "]" ? skipRef(src, i + 1) : i;
}
function skipSpace(src, i) {
  for (; ; ) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src.startsWith("/*", i)) {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) return src.length;
      i = e + 2;
      continue;
    }
    return i;
  }
}
function callArgsAt(src, at) {
  if (at < 0 || at >= src.length) return [];
  let i = skipRef(src, at);
  if (i < 0) return [];
  i = closeKey(src, i);
  if (i < 0) return [];
  if (src.startsWith("?.", i)) i = skipSpace(src, i + 2);
  if (src[i] !== "(") return [];
  const cuts = [];
  const close = scan(src, i, ",", (k) => cuts.push(k));
  if (close < 0) return [];
  const out = [];
  let from = i + 1;
  for (const c of [...cuts, close - 1]) {
    out.push(src.slice(from, c).trim());
    from = c + 1;
  }
  return out.length === 1 && out[0] === "" ? [] : out;
}
function assignedAt(src, at) {
  if (at < 0 || at >= src.length) return null;
  let i = skipRef(src, at);
  if (i < 0) return null;
  i = closeKey(src, i);
  if (i < 0) return null;
  if (src[i] !== "=" || src[i + 1] === "=" || src[i + 1] === ">") return null;
  const start = i + 1;
  const end = Math.min(src.length, start + SCAN_MAX);
  const ends = (k) => {
    let b = k - 1;
    while (b >= start && /\s/.test(src[b])) b--;
    if (b < start || /[+\-*/%=&|^<>?:,.([{!~]/.test(src[b])) return false;
    const a = skipSpace(src, k);
    return !(a < src.length && (/[+\-*/%=&|^<>?:,.)\]}]/.test(src[a]) || /^(in|instanceof)\b/.test(src.slice(a, a + 11))));
  };
  for (let k = start; k < end; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === "`" || c === "(" || c === "[" || c === "{" || c === "/" && regexAllowed(src, k, start)) {
      if (c === "(" || c === "[" || c === "{") {
        const e = scan(src, k, "");
        if (e < 0) return null;
        k = e - 1;
        continue;
      }
      const q = c;
      k++;
      while (k < end && src[k] !== q) {
        if (src[k] === "\\") k++;
        else if (src[k] === "\n" && q !== "`") return null;
        k++;
      }
      if (k >= end) return null;
      continue;
    }
    if (c === "," || c === ";" || c === ")" || c === "]" || c === "}" || c === "\n" && ends(k)) {
      const text2 = src.slice(start, k).trim();
      return text2 || null;
    }
  }
  const text = src.slice(start, end).trim();
  return end === src.length && text ? text : null;
}
const LOOP_WORD = /(?<![\w$.])(?:for|while|do)(?![\w$])/;
const OWN_CALLEE = /(?<![\w$])arguments\s*(?:\??\.\s*(?:callee(?![\w$])|[\w$]*\\)|(?:\?\.)?\[\s*(?:["'`\\]|[^\]]*\())/;
const GROUP_AFTER = /(?:^|[(,;=!&|?:{[+\-*%~^<>]|(?<![\w$.])(?:return|void|typeof|delete|throw|case|else|in|instanceof))$/;
function calledOnce(src, fn, end, call) {
  if (!(fn >= 0 && end > fn && call >= end && call - end <= 200 && call < src.length)) return false;
  const tail = /^(\)*)(\.?)$/.exec(src.slice(end, call).replace(/\s+/g, ""));
  if (!tail) return false;
  if (tail[2] ? !/^(?:call|apply)\s*\(/.test(src.slice(call, call + 60)) : src[call] !== "(") return false;
  const before = src.slice(Math.max(0, fn - 60), fn);
  const word = /(?<![\w$.\u0080-\uffff])(?:async\s+)?function\s*\*?\s*$/.exec(before);
  if (!word && !tail[1].length) return false;
  if (!word && /[\w$\u0080-\uffff]\s*$/.test(before)) return false;
  const head = word ? fn - (before.length - word.index) : fn;
  let at = head;
  const back = () => {
    while (at > 0 && /\s/.test(src[at - 1])) at--;
  };
  for (let k = tail[1].length; k > 0; k--) {
    back();
    if (src[at - 1] !== "(") return false;
    at--;
  }
  back();
  const notes = /^(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))+/.exec(src)?.[0].length ?? 0;
  const lead = at <= notes ? "" : src.slice(Math.max(0, at - 24), at);
  if (tail[1].length ? !GROUP_AFTER.test(lead) : /(?<![\w$.])new$/.test(lead)) return false;
  if (word && ownCallee(src.slice(fn, end))) return false;
  return !LOOP_WORD.test(src.slice(Math.min(notes, head), head));
}
const LITERAL = `(?:-?\\d[\\w.]*|"[^"\\\\
]*"|'[^'\\\\
]*')`;
const HIDDEN_KEY = new RegExp("^arguments\\s*(?:\\?\\.)?\\[\\s*[\\w$.\\u0080-\\uffff]+\\s*\\(\\s*(" + LITERAL + "(?:\\s*,\\s*" + LITERAL + ")*)\\s*\\)\\s*\\]");
const COMPARED = /^\s*(?:[<>]=?|[!=]==?)\s*-?\d/, COMPARED_TO = /(?<=(?<![\w$.])-?\d[\w.]*\s*(?:[<>]=?|[!=]==?)\s*)arguments/y;
function ownCallee(text) {
  const keys = /* @__PURE__ */ new Set(), numbers = /* @__PURE__ */ new Set();
  for (const m of text.matchAll(new RegExp(OWN_CALLEE, "g"))) {
    const hidden = HIDDEN_KEY.exec(text.slice(m.index, m.index + 200));
    if (!hidden) return true;
    keys.add(hidden[1]);
    const after = m.index + hidden[0].length;
    COMPARED_TO.lastIndex = m.index;
    if (COMPARED.test(text.slice(after, after + 20)) || COMPARED_TO.test(text)) numbers.add(hidden[1]);
  }
  return [...keys].some((k) => !numbers.has(k));
}
const NAME$1 = "[\\w$\\u00a0-\\uffff]+";
const NAMES = "(?:" + NAME$1 + "\\s*,\\s*)*" + NAME$1 + "\\s*";
const OPERAND = "(?:#?" + NAME$1 + `|"[^"\\\\
]*"|'[^'\\\\
]*')\\s*`;
const BINARY = "(?:[=!]==?|=(?![=>])|(?:\\*\\*|<<|>>>?|[+\\-*%^<>]|&(?!&)|\\|(?!\\|))=?|,|(?:in|instanceof)(?![\\w$]))";
const ONWARD = "(?:\\(\\s*|(?:[!~+\\-]|(?:typeof|void|delete)(?![\\w$]))\\s*|" + OPERAND + "(?:\\.(?!\\.)|" + BINARY + "|(?:\\+\\+|--)\\s*(?=[=!<>*%&|^,i])" + BINARY + ")\\s*)*(?:" + OPERAND + ")?";
const STRAIGHT = new RegExp(`^\\s*(?:(?:\\{|;|(["'])use \\w+\\1\\s*;|(?:var|let)\\s+` + NAMES + ";|" + NAME$1 + "\\s*:|(?:do|try)\\b|for\\s*\\(\\s*;\\s*;\\s*\\)|while\\s*\\(\\s*(?:1|!0|true)\\s*\\))\\s*)*(?:(?:for\\s*\\(\\s*)?(?:var|let|const)\\s+" + NAMES + "=\\s*|for\\s*\\(\\s*;\\s*|(?:if|switch|with|while)\\s*\\(\\s*|(?:return|throw)\\b\\s*)?" + ONWARD + "$");
function reachedFirst(src, from, at) {
  return from >= 0 && at >= from && at - from <= 400 && STRAIGHT.test(src.slice(from, at).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " "));
}
function ownArguments(src, fn) {
  if (fn < 0 || src[fn] !== "(") return false;
  const close = scan(src, fn, "");
  return close > 0 && src[skipSpace(src, close)] === "{";
}
const NAME_CHAR = /[\w$]|[^\s\x00-\x7f]/;
const STATEMENT_WORD = /^(?:if|for|while|switch|catch|with|await)$/;
const LINE_LEX_MAX = 5e3;
function skipTrivia(src, i) {
  for (; ; ) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src.startsWith("/*", i)) {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) return src.length;
      i = e + 2;
      continue;
    }
    if (src.startsWith("//", i)) {
      const e = src.indexOf("\n", i + 2);
      if (e < 0) return src.length;
      i = e + 1;
      continue;
    }
    return i;
  }
}
function lineCommentAt(src, from, to) {
  if (to - from > LINE_LEX_MAX) return -1;
  for (let k = from; k < to; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === "`") {
      for (k++; k < to && src[k] !== c; k++) if (src[k] === "\\") k++;
      continue;
    }
    if (c !== "/") continue;
    if (src[k + 1] === "/") return k;
    if (src[k + 1] === "*") {
      const e = src.indexOf("*/", k + 2);
      if (e < 0 || e + 2 > to) return -1;
      k = e + 1;
      continue;
    }
    if (regexAllowed(src, k, from)) {
      let cls = false;
      for (k++; k < to && (cls || src[k] !== "/"); k++) {
        if (src[k] === "\\") k++;
        else if (src[k] === "[") cls = true;
        else if (src[k] === "]") cls = false;
      }
    }
  }
  return -1;
}
function backTrivia(src, i) {
  let k = i - 1;
  for (let guard = 0; guard < 64; guard++) {
    let crossed = false;
    while (k >= 0 && /\s/.test(src[k])) {
      if (src[k] === "\n" || src[k] === "\r") crossed = true;
      k--;
    }
    if (k < 0) return -1;
    if (src[k] === "/" && src[k - 1] === "*") {
      const open = src.lastIndexOf("/*", k - 2);
      if (open < 0) return -1;
      k = open - 1;
      continue;
    }
    if (crossed) {
      const cut = lineCommentAt(src, src.lastIndexOf("\n", k) + 1, k + 1);
      if (cut >= 0) {
        k = cut - 1;
        continue;
      }
    }
    return k;
  }
  return -1;
}
function nameStart(src, k) {
  if (k < 0 || !NAME_CHAR.test(src[k])) return -1;
  let w = k;
  while (w > 0 && NAME_CHAR.test(src[w - 1])) w--;
  return /\d/.test(src[w]) || src[w - 1] === "\\" ? -1 : w;
}
function codeAt(src, at) {
  const from = src.lastIndexOf("\n", at - 1) + 1;
  return at - from > LINE_LEX_MAX || codeFrom(src, from, at);
}
function codeFrom(src, from, at) {
  for (let k = from; k < at; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === "`") {
      for (k++; k < at && src[k] !== c; k++) if (src[k] === "\\") k++;
      if (k >= at) return false;
      continue;
    }
    if (c !== "/") continue;
    if (src[k + 1] === "/") return false;
    if (src[k + 1] === "*") {
      const e = src.indexOf("*/", k + 2);
      if (e < 0 || e + 2 > at) return false;
      k = e + 1;
      continue;
    }
    if (regexAllowed(src, k, from)) {
      let cls = false;
      for (k++; k < at && (cls || src[k] !== "/"); k++) {
        if (src[k] === "\\") k++;
        else if (src[k] === "[") cls = true;
        else if (src[k] === "]") cls = false;
      }
      if (k >= at) return false;
    }
  }
  return true;
}
function openParen(src, close) {
  if (src[close] !== ")") return -1;
  for (let k = close - 1; k >= 0 && close - k <= 2e3; k--) {
    if (src[k] !== "(" || scan(src, k, "") !== close + 1) continue;
    return codeAt(src, k) ? k : -1;
  }
  return -1;
}
function functionAt(src, body) {
  if (!(body >= 1 && body < src.length)) return -1;
  const brace = src[body - 1] === "{" ? body - 1 : src[body] === "{" && src[backTrivia(src, body)] !== "(" ? body : -1;
  let k = backTrivia(src, brace >= 0 ? brace : body);
  if (brace < 0) while (k >= 0 && src[k] === "(") k = backTrivia(src, k);
  if (k < 1) return -1;
  if (src[k] === ">" && src[k - 1] === "=") {
    const p = backTrivia(src, k - 1);
    const first2 = src[p] === ")" ? openParen(src, p) : nameStart(src, p);
    if (first2 < 0) return -1;
    const a = backTrivia(src, first2);
    const lead = a >= 4 && src.slice(a - 4, a + 1) === "async" && !NAME_CHAR.test(src[a - 5] ?? "") && src[a - 5] !== "." && !/[\n\r]/.test(src.slice(a + 1, first2)) ? a - 4 : first2;
    if (lead !== first2 && skipTrivia(src, lead + 5) !== first2) return -1;
    const pe = src[first2] === "(" ? scan(src, first2, "") : p + 1;
    if (pe !== p + 1 || skipTrivia(src, pe) !== k - 1) return -1;
    let j = skipTrivia(src, k + 1);
    if (brace < 0) while (j < body && src[j] === "(") j = skipTrivia(src, j + 1);
    return j === (brace >= 0 ? brace : body) ? lead : -1;
  }
  if (src[k] !== ")" || brace < 0) return -1;
  const open = openParen(src, k);
  if (open < 0 || skipTrivia(src, k + 1) !== brace) return -1;
  const b = backTrivia(src, open);
  if (b < 0) return -1;
  const w = nameStart(src, b);
  if (w >= 0) {
    if (STATEMENT_WORD.test(src.slice(w, b + 1))) {
      const q = backTrivia(src, w), qs = nameStart(src, q);
      const before = q >= 0 && (src[q] === "," || src[q] === "*") ? src[q] : qs >= 0 ? src.slice(qs, q + 1) : "";
      if (!/^(?:,|\*|static|async|get|set)$/.test(before)) return -1;
    }
    return open;
  }
  let d = b;
  while (d > 0 && NAME_CHAR.test(src[d - 1])) d--;
  return /[*\]'"]/.test(src[b]) || /^(?:\d+|0[xob][\da-f]+)$/i.test(src.slice(d, b + 1)) ? open : -1;
}
function backToken(src, i) {
  const k = backTrivia(src, i);
  if (k < 0) return null;
  const nl = /[\n\r]/.test(src.slice(k + 1, i));
  if (NAME_CHAR.test(src[k])) {
    let w = k;
    while (w > 0 && NAME_CHAR.test(src[w - 1])) w--;
    if (src[w - 1] === "#") w--;
    const text = src.slice(w, k + 1);
    return { s: w, e: k + 1, kind: /^\d/.test(text) ? "num" : "name", text, nl };
  }
  if (src[k] === '"' || src[k] === "'") {
    let s = k - 1;
    while (s >= 0 && (src[s] !== src[k] || src[s - 1] === "\\")) {
      if (src[s] === "\n") return null;
      s--;
    }
    return s < 0 ? null : { s, e: k + 1, kind: "str", text: src.slice(s + 1, k), nl };
  }
  if (src[k] === "]") {
    for (let s = k - 1; s >= 0 && k - s <= 2e3; s--) if (src[s] === "[" && scan(src, s, "") === k + 1) return codeAt(src, s) ? { s, e: k + 1, kind: "computed", text: src.slice(s + 1, k), nl } : null;
    return null;
  }
  return { s: k, e: k + 1, kind: "punct", text: src[k], nl };
}
function arrowHead(src, fn) {
  let p = fn, isAsync = false;
  if (src.startsWith("async", fn) && !NAME_CHAR.test(src[fn + 5] ?? "")) {
    const j = skipTrivia(src, fn + 5);
    if (!src.startsWith("=>", j) && !/[\n\r]/.test(src.slice(fn + 5, j)) && (src[j] === "(" || NAME_CHAR.test(src[j] ?? ""))) {
      p = j;
      isAsync = true;
    }
  }
  let e;
  if (src[p] === "(") e = scan(src, p, "");
  else {
    if (!NAME_CHAR.test(src[p] ?? "") || /\d/.test(src[p])) return null;
    e = p;
    while (e < src.length && NAME_CHAR.test(src[e])) e++;
  }
  if (e < 0) return null;
  const arrow = skipTrivia(src, e);
  return src.startsWith("=>", arrow) ? { params: p, async: isAsync, arrow } : null;
}
const ARROW_TO_BODY = /=>(?:\s|\(|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*$/;
function bareArrow(src, from, fn) {
  let arrow = -1;
  if (fn >= 0) arrow = arrowHead(src, fn)?.arrow ?? -1;
  else if (from > 0) {
    const lead = ARROW_TO_BODY.exec(src.slice(Math.max(0, from - 400), from));
    if (lead) arrow = from - lead[0].length;
  }
  return arrow < 0 || src[skipTrivia(src, arrow + 2)] === "{" ? -1 : arrow;
}
function isFunctionAt(src, fn) {
  const h = src[fn] === "(" ? null : arrowHead(src, fn);
  let j;
  if (h) j = skipTrivia(src, h.arrow + 2);
  else {
    const close = src[fn] === "(" ? scan(src, fn, "") : -1;
    if (close < 0) return false;
    j = skipTrivia(src, close);
    if (src.startsWith("=>", j)) j = skipTrivia(src, j + 2);
    else if (src[j] !== "{") return false;
  }
  if (src[j] !== "{") while (src[j] === "(") j = skipTrivia(src, j + 1);
  return functionAt(src, j) === fn;
}
function suspends(src, fn) {
  if (!(fn >= 0 && fn < src.length) || !isFunctionAt(src, fn)) return null;
  if (src[fn] !== "(") {
    const h = arrowHead(src, fn);
    return h ? h.async : null;
  }
  const close = scan(src, fn, "");
  if (close < 0) return null;
  const after = skipTrivia(src, close);
  if (src.startsWith("=>", after)) return false;
  if (src[after] !== "{") return null;
  const t1 = backToken(src, fn);
  if (!t1) return null;
  const isAsync = (t) => !!t && t.kind === "name" && t.text === "async" && !t.nl && src[t.s - 1] !== ".";
  if (t1.kind === "punct") {
    if (t1.text !== "*") return null;
    const t22 = backToken(src, t1.s);
    return t22?.kind === "name" && t22.text === "function" ? true : null;
  }
  const t2 = backToken(src, t1.s);
  if (t1.kind === "name" && t1.text === "function" && src[t1.s - 1] !== ".") {
    if (t2?.kind === "punct" && t2.text === "*") return true;
    return isAsync(t2);
  }
  if (t2?.kind === "punct" && t2.text === "*") return true;
  if (t2?.kind === "name" && t2.text === "function" && src[t2.s - 1] !== ".") return isAsync(backToken(src, t2.s));
  return isAsync(t2);
}
function paramsOf(src, fn) {
  if (!(fn >= 0 && fn < src.length)) return null;
  const h = src[fn] === "(" ? null : arrowHead(src, fn), from = h ? h.params : fn;
  const close = src[from] === "(" ? scan(src, from, "") : h ? h.arrow : -1;
  if (close < 0) return null;
  let body = skipTrivia(src, close);
  if (src.startsWith("=>", body)) body = skipTrivia(src, body + 2);
  else if (src[body] !== "{") return null;
  const code = codeOnly(src, from, close);
  if (code === null || code.includes("\\")) return null;
  const names = /* @__PURE__ */ new Set();
  let depth = 0, value = -1;
  for (const m of code.matchAll(new RegExp(NAME$1 + "|=>|[=!<>]=+|[()\\[\\]{},=]", "g"))) {
    const t = m[0];
    if ("([{".includes(t)) depth++;
    else if (")]}".includes(t)) {
      if (--depth < value) value = -1;
    } else if (t === ",") {
      if (depth === value) value = -1;
    } else if (t === "=") {
      if (value < 0) value = depth;
    } else if (value < 0 && !/^[\d=!<>]/.test(t) && !/^\s*:/.test(code.slice(m.index + t.length))) names.add(t);
  }
  return { names, body };
}
function asyncOnly(src, fn) {
  if (suspends(src, fn) !== true) return false;
  if (src[fn] !== "(") return true;
  const t1 = backToken(src, fn), t2 = t1 && backToken(src, t1.s);
  return t1?.text !== "*" && t2?.text !== "*";
}
const PLAIN = `\\{|;|(["'])use \\w+\\1\\s*;|(?:var|let)\\s+` + NAMES + ";|" + NAME$1 + "\\s*:|try\\b";
const LEAD = "(?:" + PLAIN + "|do\\b|for\\s*\\(\\s*;\\s*;\\s*\\)|while\\s*\\(\\s*(?:1|!0|true)\\s*\\))\\s*";
const FOR_HEAD = new RegExp("^\\s*(?:" + LEAD + ")*for\\s*(?:await\\s*)?\\(");
const LOOP_LEAD = /(?<![\w$.])(?:do(?![\w$])|while\s*\(|for\s*\(\s*;)/;
const ONWARD_ONLY = new RegExp("^\\s*" + ONWARD + "$");
const onward = (src, a, b) => b - a <= 400 && ONWARD_ONLY.test(noComments(src.slice(a, b)));
const LOOP_HEAD = /(?<![\w$.])(?:do(?![\w$])|while\s*\(|for\s*(?:await\s*)?\()/g;
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => " ".repeat(m.length));
function maybeInLoop(src, from, at) {
  if (at - from > 2e4) return true;
  for (const m of noComments(src.slice(from, at)).matchAll(LOOP_HEAD)) {
    if (!m[0].startsWith("for")) return true;
    const semis = [];
    const close = scan(src, from + m.index + m[0].length - 1, ";", (k) => semis.push(k));
    if (close < 0 || semis.length !== 2 || at > semis[0]) return true;
  }
  return false;
}
function firstPlace(src, from, places) {
  if (!(from >= 0) || !places.length || places[0] < from) return { i: 0, sure: false, loop: false };
  const none = () => ({ i: 0, sure: false, loop: maybeInLoop(src, from, places[0]) });
  if (reachedFirst(src, from, places[0])) return { i: 0, sure: true, loop: LOOP_LEAD.test(noComments(src.slice(from, places[0]))) };
  const text = noComments(src.slice(from, Math.min(src.length, from + 400)));
  const m = FOR_HEAD.exec(text);
  if (!m) return none();
  const loop = LOOP_LEAD.test(m[0].replace(/for\s*(?:await\s*)?\($/, ""));
  const open = from + m[0].length - 1;
  const semis = [];
  const close = scan(src, open, ";", (k2) => semis.push(k2));
  if (close < 0) return none();
  const index = (at) => places.findIndex((p) => p >= at);
  if (semis.length === 2) {
    const part = places[0] <= semis[0] ? open : places[0] <= semis[1] ? semis[0] : -1;
    if (part >= 0) return { i: 0, sure: onward(src, part + 1, places[0]), loop: loop || part !== open };
    const blank = (a, b) => noComments(src.slice(a + 1, b)).trim() === "";
    if (blank(semis[1], close - 1)) return none();
    const j2 = index(close);
    return j2 < 0 ? none() : { i: j2, sure: blank(semis[0], semis[1]) && reachedFirst(src, close, places[j2]), loop: true };
  }
  if (semis.length) return none();
  let k = skipTrivia(src, open + 1);
  const decl = /^(?:var|let|const)(?![\w$])/.exec(src.slice(k, k + 6));
  if (decl) k = skipTrivia(src, k + decl[0].length);
  k = src[k] === "[" || src[k] === "{" ? scan(src, k, "") : skipRef(src, k);
  if (k < 0) return none();
  k = skipTrivia(src, k);
  if (!/^(?:of|in)(?![\w$])/.test(src.slice(k, k + 3))) return none();
  const start = skipTrivia(src, k + 2);
  const j = index(start);
  if (j < 0 || places[j] >= close) return none();
  return { i: j, sure: onward(src, start, places[j]), loop };
}
const PLAIN_LEAD = new RegExp("^\\s*(?:(?:" + PLAIN + ")\\s*)*");
const NESTED_STATEMENT = new RegExp("^(?:(?:if|try|switch|with|function|class|async|let|const|var)(?![\\w$])|" + NAME$1 + "\\s*:)");
function loopEnd(src, i, depth = 0) {
  const word = /^(?:do|while|for)(?![\w$])/.exec(src.slice(i, i + 6))?.[0];
  if (!word || depth > 8) return -1;
  const parens = (j) => {
    const k2 = skipTrivia(src, j);
    return src[k2] === "(" ? scan(src, k2, "") : -1;
  };
  const body = (j) => {
    const k2 = skipTrivia(src, j);
    if (src[k2] === "{") return scan(src, k2, "");
    if (src[k2] === ";") return k2 + 1;
    const inner = loopEnd(src, k2, depth + 1);
    if (inner >= 0 || NESTED_STATEMENT.test(src.slice(k2, k2 + 80))) return inner;
    let semi = -1;
    scan("(" + src.slice(k2, k2 + SCAN_MAX), 0, ";", (p) => {
      if (semi < 0) semi = k2 + p;
    });
    return semi;
  };
  if (word === "do") {
    const b = body(i + 2), k2 = b < 0 ? -1 : skipTrivia(src, b);
    return k2 >= 0 && src.startsWith("while", k2) ? parens(k2 + 5) : -1;
  }
  let k = skipTrivia(src, i + word.length);
  if (word === "for" && src.startsWith("await", k)) k = skipTrivia(src, k + 5);
  const close = parens(k);
  return close < 0 ? -1 : body(close);
}
function comesBack(src, from, at, end) {
  const start = from + PLAIN_LEAD.exec(noComments(src.slice(from, Math.min(end, from + 400))))[0].length;
  const to = at >= start ? loopEnd(src, start) : -1;
  return /(?<![\w$])(?:await|yield)(?![\w$])/.test(src.slice(from, to > at ? to : end));
}
const BEFORE_REGEX = /^(?:return|typeof|case|do|else|in|of|void|delete|throw|new|instanceof|yield|await)$/;
const HEAD_WORD = /^(?:if|while|for|with)$/;
function codeOnly(src, from, end) {
  const out = [];
  const open = [];
  let done = from, operand = false, word = "";
  const blank = (a, b) => {
    out.push(src.slice(done, a), src.slice(a, b).replace(/[^\n]/g, " "));
    done = b;
  };
  const text = (k) => {
    for (let e = k; e < end; e++) {
      if (src[e] === "\\") {
        e++;
        continue;
      }
      if (src[e] === "`") {
        blank(k, e);
        operand = true;
        return e + 1;
      }
      if (src[e] === "$" && src[e + 1] === "{") {
        blank(k, e);
        open.push("$");
        operand = false;
        return e + 2;
      }
    }
    return -1;
  };
  for (let k = from; k < end; ) {
    const c = src[k];
    if (/\s/.test(c)) {
      k++;
      continue;
    }
    if (c === "/" && (src[k + 1] === "/" || src[k + 1] === "*")) {
      const e = src[k + 1] === "/" ? src.indexOf("\n", k) : src.indexOf("*/", k + 2) + 2;
      const to = e < k ? end : Math.min(e, end);
      blank(k, to);
      k = to;
      continue;
    }
    if (c === '"' || c === "'" || c === "/" && !operand) {
      let e = k + 1, cls = false;
      while (e < end && (cls || src[e] !== c)) {
        if (src[e] === "\\") e++;
        else if (src[e] === "\n") return null;
        else if (c === "/" && src[e] === "[") cls = true;
        else if (src[e] === "]") cls = false;
        e++;
      }
      if (e >= end) return null;
      blank(k + 1, e);
      k = e + 1;
      if (c === "/") while (k < end && /[a-z]/i.test(src[k])) k++;
      operand = true;
      word = "";
      continue;
    }
    if (c === "`") {
      k = text(k + 1);
      word = "";
      if (k < 0) return null;
      continue;
    }
    if (NAME_CHAR.test(c)) {
      let e = k;
      while (e < end && NAME_CHAR.test(src[e])) e++;
      const key = /\.\s*$/.test(src.slice(Math.max(from, k - 4), k));
      word = key ? "" : src.slice(k, e);
      operand = !BEFORE_REGEX.test(word);
      k = e;
      continue;
    }
    if ((c === "+" || c === "-") && src[k + 1] === c) {
      k += 2;
      word = "";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      open.push(c === "(" && HEAD_WORD.test(word) ? "h" : c);
      operand = false;
    } else if (c === ")" || c === "]" || c === "}") {
      const o = open.pop();
      if (c === "}" && o === "$") {
        k = text(k + 1);
        if (k < 0) return null;
        continue;
      }
      operand = c === "]" || c === ")" && o !== "h";
    } else operand = false;
    word = "";
    k++;
  }
  if (open.length) return null;
  out.push(src.slice(done, end));
  return out.join("");
}
function closeOf(code, k) {
  let n = 0;
  for (let j = k; j < code.length; j++) if ("([{".includes(code[j])) n++;
  else if (")]}".includes(code[j]) && --n === 0) return j + 1;
  return -1;
}
function statementEnd(code, k, depth = 0) {
  const at = (i) => {
    while (i < code.length && /\s/.test(code[i])) i++;
    return i;
  };
  const starts = (i, word) => code.startsWith(word, i) && !/[\w$\u0080-￿]/.test(code[i + word.length] ?? "");
  const close = (i) => closeOf(code, i);
  const group = (i, open) => {
    const o = i < 0 ? -1 : at(i);
    return o >= 0 && code[o] === open ? close(o) : -1;
  };
  const body = (i) => i < 0 || depth > 40 ? -1 : statementEnd(code, i, depth + 1);
  k = at(k);
  if (code[k] === "{") return close(k);
  if (starts(k, "if")) {
    const e = body(group(k + 2, "(")), n = at(Math.max(0, e));
    return e >= 0 && starts(n, "else") ? body(n + 4) : e;
  }
  if (starts(k, "for")) {
    const n = at(k + 3);
    return body(group(starts(n, "await") ? n + 5 : n, "("));
  }
  if (starts(k, "while") || starts(k, "with")) return body(group(k + (code[k + 2] === "i" ? 5 : 4), "("));
  if (starts(k, "do")) {
    const e = body(k + 2), n = at(Math.max(0, e));
    return e >= 0 && starts(n, "while") ? group(n + 5, "(") : -1;
  }
  if (starts(k, "switch")) return group(group(k + 6, "("), "{");
  if (starts(k, "try")) {
    let e = group(k + 3, "{"), n = at(Math.max(0, e));
    if (e >= 0 && starts(n, "catch")) {
      n = at(n + 5);
      e = group(code[n] === "(" ? close(n) : n, "{");
      n = at(Math.max(0, e));
    }
    return e >= 0 && starts(n, "finally") ? group(n + 7, "{") : e;
  }
  const label = /^[\w$\u0080-￿]+\s*:/.exec(code.slice(k, k + 80));
  if (label) return body(k + label[0].length);
  for (let j = k, n = 0; j < code.length; j++) {
    const c = code[j];
    if ("([{".includes(c)) n++;
    else if (")]}".includes(c)) {
      if (--n < 0) return j;
    } else if (!n && (c === ";" || c === "\n" && /^\s*(?:return|if|for|while|do|var|let|const|try|switch|throw|break|continue)(?![\w$])/.test(code.slice(j, j + 200)))) return j + 1;
  }
  return -1;
}
const EACH_HEAD = /^for(?:\s+await)?\s*$/;
function eachOf(head) {
  let depth = 0, first2 = "";
  for (const m of head.matchAll(/[([{]|[)\]}]|;|(?<![\w$.\u0080-￿])(?:of|in)(?![\w$\u0080-￿])/g)) {
    const c = m[0];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth || first2) {
      if (!depth && c === ";") return false;
    } else if (c === ";") return false;
    else if (c === "in" || !/(?:^|(?<![\w$.\u0080-￿])(?:var|let|const|using))\s*$/.test(head.slice(0, m.index))) first2 = c;
  }
  return first2 === "of";
}
const BLOCK_HEAD = /(?<![\w$.])(?:if|for|while|switch|with|catch|await)\s*$/;
function ownReturns(src, body, end) {
  const code = src[body] === "{" && src[end - 1] === "}" ? codeOnly(src, body, end) : null;
  if (code === null) return null;
  const returns = [], loops = [];
  const parens = [], braces = [];
  let pair = { open: -1, close: -1 }, inside = 0, value = null;
  let ended = { close: -1, guard: -1 }, each = { close: -1, of: -1 };
  const bare = [];
  const mute = (from) => {
    for (let i = from; i < returns.length; i++) returns[i].mute = true;
  };
  const blank = (a, b) => a >= 0 && !code.slice(a + 1, b).trim();
  const over = (k) => {
    if (value) {
      value.end = body + k;
      returns.push({ at: value.at, end: value.end });
      value = null;
    }
  };
  for (const m of code.matchAll(/[(){};]|(?<![\w$.\u0080-￿])(?:return|for|while|do|finally)(?![\w$\u0080-￿])/g)) {
    const k = m.index, c = m[0];
    if (c === "(") parens.push(k);
    else if (c === ")") {
      const open = parens.pop();
      if (open === void 0) return null;
      pair = { open, close: k };
      const word = inside || !loops.length ? -1 : loops[loops.length - 1] - body;
      if (word >= 0 && EACH_HEAD.test(code.slice(word, open)) && eachOf(code.slice(open + 1, k))) {
        over(word);
        each = { close: k, of: returns.length };
        if (!/^\s*\{/.test(code.slice(k + 1, k + 400))) bare.push([body + word, body + statementEnd(code, k + 1)]);
      }
    } else if (c === "{") {
      const lead = code.slice(Math.max(0, k - 200), k).trimEnd(), p = k - (Math.min(k, 200) - lead.length) - 1;
      const fn = k > 0 && (lead.endsWith("=>") || p === pair.close && !BLOCK_HEAD.test(code.slice(Math.max(0, pair.open - 40), pair.open)) && (!code.slice(p, k).includes("\n") || /(?<![\w$.])function\s*\*?\s*[\w$\u0080-￿]*\s*$/.test(code.slice(Math.max(0, pair.open - 200), pair.open))));
      const b = { fn, guard: -1, of: -1 };
      braces.push(b);
      if (fn) inside++;
      else if (!inside) {
        const to = p === pair.close ? pair.open : k, from = Math.max(0, to - 200);
        const word = /(?<![\w$.\u0080-￿])(try|catch)$/.exec(code.slice(from, to).trimEnd()), at = word ? from + word.index : -1;
        if (word?.[1] === "try") {
          over(at);
          b.guard = returns.length;
        } else if (word && blank(ended.close, at)) b.guard = ended.guard;
        else if (p === each.close) b.of = each.of;
      }
    } else if (c === "}") {
      const b = braces.pop();
      if (!b) return null;
      if (b.fn) inside--;
      else if (value && !inside && braces.length < value.depth) over(k);
      if (b.guard >= 0) ended = { close: k, guard: b.guard };
      if (b.of >= 0) mute(b.of);
    } else if (inside) continue;
    else if (c === ";") {
      if (value && braces.length === value.depth) over(k);
    } else if (c === "finally") {
      if (blank(ended.close, k)) mute(ended.guard);
    } else if (c !== "return") loops.push(body + k);
    else if (!/^[^\S\n]*(?:[;}:\n]|$)/.test(code.slice(k + 6, k + 206))) {
      over(k);
      value = { at: body + k, end: -1, depth: braces.length };
    }
  }
  if (braces.length || parens.length || inside) return null;
  for (const [a, b] of bare) for (const r of returns) if (r.at > a && r.at < b) r.mute = true;
  return { returns, loops };
}
function returnsFrom(src, own, at) {
  let from = at, over = 0;
  for (const x of own.loops) {
    if (x >= at) break;
    if (x < over) continue;
    const e = loopEnd(src, x);
    if (e < 0 || e > at) {
      from = x;
      break;
    }
    over = e;
  }
  return { value: own.returns.some((r) => r.at >= from || r.end >= at), from };
}
function pickReturns(src, own, at, places, max) {
  const of = (o) => {
    let a = 0, b = own.returns.length;
    while (a < b) {
      const m = a + b >> 1;
      if (own.returns[m].at < o) a = m + 1;
      else b = m;
    }
    return a && o <= own.returns[a - 1].end + 1 ? own.returns[a - 1] : void 0;
  };
  const value = (o) => {
    const r = of(o);
    return !!r && !r.mute;
  }, merged = (o) => value(o) && of(o).end === o - 1 && src[o - 1] === ";";
  const cap = (l) => {
    if (l.length <= max) return l;
    const last = l[l.length - 1], rest = l.slice(0, -1);
    return [...rest.filter((i) => value(places[i].at)), ...rest.filter((i) => !value(places[i].at))].slice(0, max - 1).concat(last);
  };
  const all = places.map((_, i) => i);
  return { main: cap(all.filter((i) => places[i].ret && places[i].at >= at)), extra: cap(all.filter((i) => places[i].ret ? places[i].at < at : merged(places[i].at))) };
}
const ASSIGN_MAX = 2e5;
const STORE = "\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>])", STEP = "(?:\\+\\+|--)";
const MUTATE = "\\s*\\??\\.\\s*(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set)\\s*\\(";
const ARGUMENTS = /(?<![\w$]|(?<!\.\.)\.\s*)arguments(?![\w$])/g, ARGUMENTS_READ = new RegExp("(?<![\\w$]|\\.\\s*)(?<!" + STEP + "\\s*)(?<!delete\\s+)arguments\\s*(?:\\.\\s*length(?![\\w$])|\\[[^\\[\\]]*\\])(?!" + STORE + "|\\s*" + STEP + ")|\\.\\s*apply\\s*\\([^()]*,\\s*arguments\\s*\\)|\\.\\s*slice\\s*\\.\\s*call\\s*\\(\\s*arguments(?![\\w$])|(?:\\.\\.\\.|(?<![\\w$.])of\\s)\\s*arguments\\s*\\)", "g");
const NESTED_FUNCTION = new RegExp("(?<![\\w$\\u0080-\\uffff]|\\.\\s*)function(?![\\w$\\u0080-\\uffff])\\s*\\*?\\s*(?:" + NAME$1 + "\\s*)?\\(", "g");
function ownArgumentsOnly(code) {
  let out = "", done = 0;
  NESTED_FUNCTION.lastIndex = 0;
  for (let m = NESTED_FUNCTION.exec(code); m; m = NESTED_FUNCTION.exec(code)) {
    const open = m.index + m[0].length - 1, close = closeOf(code, open), body = close < 0 ? -1 : close + code.slice(close).search(/\S/);
    const end = body >= close && code[body] === "{" ? closeOf(code, body) : -1;
    if (end < 0) continue;
    out += code.slice(done, open) + code.slice(open, end).replace(/(?<![\w$])arguments(?![\w$])/g, "         ");
    done = NESTED_FUNCTION.lastIndex = end;
  }
  return out + code.slice(done);
}
let lastCode = null;
function mayAssign(src, fn, from, end, name) {
  if (end - from > ASSIGN_MAX || !new RegExp("^" + NAME$1 + "(?:\\.|$)").test(name)) return true;
  if (lastCode?.src !== src || lastCode.fn !== fn || lastCode.from !== from || lastCode.end !== end) {
    const head = fn >= 0 && fn < from ? codeOnly(src, fn, from + (src[from] === "{" ? 0 : src[from - 1] === "{" ? -1 : 0)) : null;
    const plainHead = head !== null && !/=>|(?<![\w$.])(?:function|class)(?![\w$])|\)\s*\{/.test(head.replace(/=>[\s(]*$/, ""));
    let code2 = plainHead ? codeOnly(src, from, end) : null;
    const own = code2 === null ? "" : ownArgumentsOnly(code2);
    if (code2 !== null && (/\\|(?<![\w$.])(?:eval|with)(?![\w$])/.test(code2) || (own.match(ARGUMENTS)?.length ?? 0) !== (own.match(ARGUMENTS_READ)?.length ?? 0))) code2 = null;
    lastCode = { src, fn, from, end, code: code2 };
  }
  const code = lastCode.code;
  if (code === null) return true;
  const dot = name.indexOf("."), word = (x) => x.replace(/[^\w]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "(?![\\w$\\u00a0-\\uffff])";
  const v = "(?<![\\w$\\u00a0-\\uffff]|(?<!\\.\\.)\\.\\s*)" + word(dot < 0 ? name : name.slice(0, dot)), close = "(?:\\s*\\))*";
  const forms = [v + close + "(?:" + STORE + "|\\s*" + STEP + "|\\s*(?:of|in)(?![\\w$]))", STEP + "[\\s(]*" + v];
  if (dot >= 0) {
    const key = "\\s*\\??\\.\\s*" + word(name.slice(dot + 1)), item = "\\s*(?:\\?\\.\\s*)?\\[[^\\]]*\\]";
    forms.push(v + "(?:" + key + "|" + item + ")" + close + "(?:" + STORE + "|\\s*" + STEP + "|\\s*(?:of|in)(?![\\w$]))", v + MUTATE);
  }
  if (new RegExp(forms.join("|")).test(code)) return true;
  const has = new RegExp(v), pair = { ")": "(", "]": "[", "}": "{" };
  for (const m of code.matchAll(/[\]}]\s*(?:\)\s*)*(?:=(?![=>])|(?:of|in)(?![\w$]))|(?<![\w$.])catch\s*\(/g)) {
    if (m[0].startsWith("catch")) {
      const i = m.index + m[0].length;
      if (has.test(code.slice(i, code.indexOf("{", code.indexOf(")", i)) + 1 || void 0))) return true;
      continue;
    }
    const stack = [];
    let k = m.index;
    for (; k >= 0; k--) {
      if (pair[code[k]]) stack.push(pair[code[k]]);
      else if ("([{".includes(code[k]) && stack.pop() !== code[k]) return true;
      if (!stack.length) break;
    }
    if (k < 0) return true;
    const before = /([\w$\u00a0-\uffff]+|[)\]])\s*$/.exec(code.slice(Math.max(0, k - 40), k))?.[1];
    if (code[k] === "[" && before && !/^(?:var|let|const|return|of|in|case|do|else|typeof|void|delete|throw|yield|await)$/.test(before)) continue;
    if (has.test(code.slice(k, m.index + 1))) return true;
  }
  return false;
}
function paramNames(src, fn, from) {
  const head = fn >= 0 && fn < from ? codeOnly(src, fn, from + (src[from] === "{" ? 0 : src[from - 1] === "{" ? -1 : 0)) : null;
  const m = head === null ? null : new RegExp("^(?:async(?![\\w$\\u00a0-\\uffff]))?\\s*(?:\\(([^()]*)\\)|(" + NAME$1 + "))\\s*(?:=>\\s*)?$").exec(head);
  if (!m) return null;
  const list = (m[1] ?? m[2]).split(",").map((x) => x.trim());
  if (!list[list.length - 1]) list.pop();
  return list.every((x) => new RegExp("^" + NAME$1 + "$").test(x)) ? list : null;
}
function shapeOf(src, fn, end) {
  if (!(fn >= 0 && end > fn && end <= src.length)) return null;
  const out = [];
  let lastName = false;
  for (let k = fn; k < end; ) {
    const c = src[k];
    if (/\s/.test(c)) {
      k++;
      continue;
    }
    if (c === "/" && (src[k + 1] === "/" || src[k + 1] === "*")) {
      k = skipTrivia(src, k);
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let e = k + 1;
      while (e < end && src[e] !== c) {
        if (src[e] === "\\") e++;
        e++;
      }
      if (e >= end) return null;
      out.push(c + c);
      k = e + 1;
      lastName = false;
      continue;
    }
    if (c === "/" && regexAllowed(src, k, fn)) {
      let e = k + 1, cls = false;
      while (e < end && (cls || src[e] !== "/")) {
        if (src[e] === "\\") e++;
        else if (src[e] === "[") cls = true;
        else if (src[e] === "]") cls = false;
        else if (src[e] === "\n") return null;
        e++;
      }
      if (e >= end) return null;
      while (e + 1 < end && /[a-z]/i.test(src[e + 1])) e++;
      out.push(src.slice(k, e + 1));
      k = e + 1;
      lastName = false;
      continue;
    }
    if (/\d/.test(c) || c === "." && /\d/.test(src[k + 1] ?? "")) {
      const n = /^(?:0[xob][\da-f_]+|\d[\d_]*\.?[\d_]*(?:e[+-]?\d+)?|\.\d[\d_]*(?:e[+-]?\d+)?)n?/i.exec(src.slice(k, Math.min(end, k + 64)));
      const len = n ? n[0].length : 1;
      out.push((lastName ? " " : "") + "0");
      k += len;
      lastName = true;
      continue;
    }
    if (NAME_CHAR.test(c)) {
      let e = k;
      while (e < end && NAME_CHAR.test(src[e])) e++;
      out.push((lastName ? " " : "") + src.slice(k, e));
      k = e;
      lastName = true;
      continue;
    }
    out.push(c);
    k++;
    lastName = false;
  }
  return out.join("");
}
function endOf(src, fn, end) {
  const h = src[fn] === "(" ? null : arrowHead(src, fn);
  if (src[fn] !== "(" && !h) return end;
  const close = h ? h.arrow : scan(src, fn, "");
  if (close < 0) return end;
  const b = skipTrivia(src, h ? close + 2 : close);
  const at = !h && src.startsWith("=>", b) ? skipTrivia(src, b + 2) : b;
  if (src[at] !== "{") return end;
  const e = scan(src, at, "");
  return e > 0 ? e : end;
}
function nameBefore(src, fn) {
  let t = backToken(src, fn);
  const close = src[fn] === "(" ? scan(src, fn, "") : -1;
  if (close > 0 && !src.startsWith("=>", skipTrivia(src, close)) && t) {
    if (t.kind === "punct" && t.text === "*") t = backToken(src, t.s);
    if (!(t && t.kind === "name" && t.text === "function")) return t && t.kind !== "punct" ? t.text : "";
    t = backToken(src, t.s);
    if (t && t.kind === "name" && t.text === "async") t = backToken(src, t.s);
  }
  if (!t || t.kind !== "punct" || t.text !== "=" && t.text !== ":" || t.text === "=" && /[=!<>+\-*/%&|^?]/.test(src[t.s - 1] ?? "")) return "";
  const key = backToken(src, t.s);
  return key && key.kind !== "punct" ? key.text : "";
}
function sameFunction(a, aFn, aEnd, b, bFn, bEnd) {
  if (nameBefore(a, aFn) !== nameBefore(b, bFn)) return false;
  const x = shapeOf(a, aFn, endOf(a, aFn, aEnd)), y = shapeOf(b, bFn, endOf(b, bFn, bEnd));
  return x !== null && x === y;
}
const AROUND = 40;
function movedTo(a, fn, body, end, b) {
  const text = a.slice(fn, endOf(a, fn, end)), name = nameBefore(a, fn);
  const is = (k) => functionAt(b, k + body - fn) === k && nameBefore(b, k) === name;
  const before = (s, k) => s.slice(Math.max(0, k - AROUND), k), after = (s, k) => s.slice(k + text.length, k + text.length + AROUND);
  const first2 = b.indexOf(text), [x, y] = [before(a, fn), after(a, fn)];
  let found = -1;
  for (let k = first2; k >= 0; k = b.indexOf(text, k + 1)) {
    if (before(b, k) !== x && after(b, k) !== y || !is(k)) continue;
    if (found >= 0) return -2;
    found = k;
  }
  if (found >= 0 || first2 < 0 || b.lastIndexOf(text) !== first2 || a.indexOf(text) !== a.lastIndexOf(text)) return found;
  return (b.slice(0, AROUND) === a.slice(0, AROUND) || b.slice(-AROUND) === a.slice(-AROUND)) && is(first2) ? first2 : -1;
}
const MEM_TOKENS = String.raw`function (start, len) {
  var u8 = new Uint8Array(this.buffer), n = u8.length;
  var CH = "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_\`abcdefghijklmnopqrstuvwxyz{|}~";
  var SP = new Uint8Array(128);
  SP[34] = SP[39] = SP[96] = SP[44] = SP[59] = SP[91] = SP[93] = SP[123] = SP[125] = SP[40] = SP[41] = SP[60] = SP[62] = SP[61] = SP[58] = 1;
  var t = '', count = 0, seen = {};
  function add(x) { var k = '\u0001' + x; if (seen[k] !== 1) { seen[k] = 1; t += (count ? '\u0000' : '') + x; count++; } }
  function str(a, b) { var x = ''; for (var k = a; k < b; k++) x += CH[u8[k] - 33]; return x; }
  function emit(a, b) {
    if (b - a < 8) return;
    if (b - a > 4096) b = a + 4096;
    if (b - a <= 128) add(str(a, b));
    for (var p = a, k = a; k <= b; k++) {
      if (k === b || SP[u8[k]] === 1) { if (k - p >= 8 && k - p <= 128 && !(p === a && k === b)) add(str(p, k)); p = k + 1; }
    }
  }
  if (!(start >= 0 && start < n)) start = 0;
  var end = start + len > n ? n : start + len, i = start, s = -1;
  if (i > 0 && u8[i - 1] > 32 && u8[i - 1] < 127) while (i < n && u8[i] > 32 && u8[i] < 127) i++;
  for (; i < end || (s >= 0 && i < n && i - s < 4096); i++) {
    var c = u8[i];
    if (c > 32 && c < 127) { if (s < 0) s = i; continue; }
    if (s >= 0) { emit(s, i); s = -1; if (count >= 2000) return { t: t, next: i }; }
  }
  if (s >= 0) emit(s, i);
  return { t: t, next: i >= n ? 0 : i };
}`;
const MEM_EVERY_MS = 1e3;
const MEM_CHUNK = 4 * 1024 * 1024;
const MEM_PER_MODULE = 3e4;
const WASM_FNS_MAX = 160;
const WASM_SIGNER = /sign|encrypt|decrypt|crypt|hash|md5|sha|hmac|aes|sm[234]|token|encode|digest|nonce|cipher|key/i;
const capReturns = (locs) => {
  const r = locs.filter((l) => l?.type === "return");
  return r.length > RETURNS_MAX ? [...r.slice(0, RETURNS_MAX - 1), r[r.length - 1]] : r;
};
const placeKey = (l) => (l?.scriptId ?? "") + ":" + (l?.lineNumber ?? 0) + ":" + (l?.columnNumber ?? 0);
const placeOf = (l) => ({ scriptId: String(l?.scriptId ?? ""), lineNumber: Number(l?.lineNumber ?? 0), columnNumber: Number(l?.columnNumber ?? 0) });
const samePlace = (a, b) => a?.lineNumber === b?.lineNumber && (a?.columnNumber ?? 0) === (b?.columnNumber ?? 0);
const isFresh = (by) => /^Promise\.(?:then|catch|finally)$/.test(String(by ?? ""));
const callersOf = (stack, from = 1) => stack.slice(from, from + 64).map((f) => placeKey(f?.location)).join(" ");
const exactUrl = (url) => "^" + url.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "$";
function callerLocations(look, scriptId, locations) {
  if (!Array.isArray(locations)) return [];
  return locations.filter((loc) => {
    if (!loc || loc.scriptId != null && String(loc.scriptId) !== scriptId || !Number.isInteger(loc.lineNumber)) return false;
    const offset = scriptOffset(look.text, loc);
    return offset >= look.from && offset <= look.end;
  });
}
const MAX_TEXT = 2e5;
const MAX_TEXT_UP = 2e4;
const LONGS_MAX = 4;
const READ_FRAMES = 5;
const RETURNS_MAX = 12;
const OPEN_MAX_MS = 5e3;
const NESTED_HITS = 3;
const DIGESTS_IN_CIPHER = 4;
const HOT_WINDOW_MS = 2e3;
const LOOP_ROUNDS = 16;
const SITE_STOPS = 200;
const WRONG_HITS = 10;
const HOT_HITS = 40;
const HOT_HITS_TRACED = 16;
const READ_FRAMES_TRACED = 2;
const RESOLVE_MAX = 32;
const DULL_HITS = 8;
const DULL_HITS_CLIMBED = 2;
const POINTS_MAX = 400;
const CLIMB_FRAMES = 8;
const CLIMB_MAX = 120;
const LAZY_MIN_TEXT = 6;
const LAZY_MAX_BYTES = 16384;
const NOT_BYTES = /* @__PURE__ */ new Set(["promise", "node", "regexp", "date", "map", "set", "weakmap", "weakset", "iterator", "generator", "error", "proxy", "weakref"]);
const STALL_MS = 1e3;
const STALL_PAUSES = 8;
const STALL_POINT_HITS = 4;
const PROBE_EXPR = "(async () => {})()";
const scriptKeyOf = (p) => p.url || (p.hash ? "h:" + p.hash : "s:" + p.scriptId);
const scriptNameOf = (p) => p.url ? p.url.split(/[?#]/)[0].split("/").pop() || p.url : "eval 生成的脚本";
const GROUP = "ob-recover-call-record";
const PAUSE_GUARD_MS = 2500;
const CHAIN_MAX_MS = PAUSE_GUARD_MS + 500;
const WRAP_UP_MS = 500;
const EVAL_TIMEOUT_MS = 300;
const EVAL_WAIT_MS = 5e3;
const EVAL_LOGS = 12;
const ARM_LOGS = 3;
const NOISE_WINDOW_MS = 1e4;
const NOISE_HITS = 24;
const PAUSE_BUDGET = 150;
const BUDGET_MIN_HITS = 10;
const SCRIPT_NOISE_MS = 3e3;
const SCRIPT_NOISE_HITS = 60;
const SCRIPT_NOISE_TASKS = 20;
const SCRIPT_NOISE_FNS = 3;
const SCRIPT_BATCH_TASKS = 3;
const SCRIPT_BATCH_PER_TASK = 10;
const SCRIPT_BATCH_FNS = 5;
const RAW_KEEP_CHARS = 2e7;
const DEEP_FRAMES = 64;
const HEAP_CHECK_MS = 2e3;
const HEAP_SOFT_MB = 600;
const HEAP_HARD_MB = 1500;
const READ_URL = "ob-recover-read.js";
const readFn = (fn) => fn + "\n//# sourceURL=" + READ_URL + "\n";
const OVER_URL = "ob-recover-over.js";
const OVER_FN = "async function () { var i = 0; await 0;\ni++;\n}\n//# sourceURL=" + OVER_URL + "\n";
const READ_FNS = 'function by(v,L){if(!v||typeof v!=="object")return null;if(!L)L=1/0;if(v.ciphertext&&v.ciphertext.words)v=v.ciphertext;var X="0123456789abcdef",w=v.words,n=v.sigBytes,s="",i,b,u;if(w&&typeof n==="number"&&typeof w.length==="number"&&n>=0&&n<=w.length*4){if(n>L)return null;for(i=0;i<n&&i<65536;i++){b=(w[i>>>2]>>>(24-(i%4)*8))&255;s+=X[b>>4]+X[b&15]}return s}if(typeof v.byteLength==="number"){if(v.byteLength>L)return null;u=v.buffer?new Uint8Array(v.buffer,v.byteOffset||0,v.byteLength):new Uint8Array(v);n=u.length;for(i=0;i<n&&i<65536;i++){b=u[i]&255;s+=X[b>>4]+X[b&15]}return s}if(typeof v.length==="number"&&v.length>0&&v.length<=65536&&v.length<=L&&typeof v[0]==="number"){for(i=0;i<v.length;i++){b=v[i];if(!(b>=0&&b<=255&&(b|0)===b))return null}n=v.length;for(i=0;i<n&&i<65536;i++){b=v[i]&255;s+=X[b>>4]+X[b&15]}return s}return null}function bn(v){if(!v||typeof v!=="object")return null;var a=null,n=0,w=0;if(typeof v.t==="number"&&typeof v.s==="number"&&typeof v.DB==="number"){if(v.s!==0)return null;a=Array.isArray(v.data)?v.data:v;n=v.t;w=v.DB}else if(Array.isArray(v.words)&&typeof v.negative==="number"&&typeof v.length==="number"){if(v.negative!==0||v.red)return null;a=v.words;n=v.length;w=26}else if(Array.isArray(v.digits)&&typeof v.isNeg==="boolean"){if(v.isNeg)return null;a=v.digits;n=a.length;w=16}else if(Array.isArray(v.limbs)&&typeof v.radix==="number"){a=v.limbs;n=a.length;w=v.radix}else return null;if(!(n>=0&&n<=2048&&w>=8&&w<=32))return null;var X="0123456789abcdef",P=[1,2,4,8],r="",s="",c=0,k=0,i,d,q;for(i=0;i<n;i++){d=a[i];if(typeof d!=="number"||!(d>=0&&d<281474976710656)||d%1!==0)return null;c+=d*P[k];k+=w;while(k>=4){q=c%16;r=X[q]+r;c=(c-q)/16;k-=4}}while(c>0){q=c%16;r=X[q]+r;c=(c-q)/16}for(i=0;i<r.length&&r[i]==="0";i++);for(;i<r.length;i++)s+=r[i];if(s==="")s="0";return s.length%2?"0"+s:s}function rd(t,by,bn){var g=bn(t);if(g!==null)return"n"+g;var h=by(t);if(h!==null)return"h"+h;var j="",c=0,ks=Object.keys(t),i,k,d,x,e;for(i=0;i<ks.length&&i<200&&c<8;i++){k=ks[i];d=Object.getOwnPropertyDescriptor(t,k);if(!d||!("value" in d))continue;x=d.value;e=null;if(typeof x==="string"){if(x.length<=4096)e="s"+x}else{e=bn(x);if(e!==null)e="n"+e;else{e=by(x,4096);if(e!==null)e="h"+e}}if(e===null)continue;c++;if(k!=="__proto__")j+=(j?",":"")+JSON.stringify(k)+":"+JSON.stringify(e)}return c?"O{"+j+"}":"o"}';
const OBJECT_READER = "function(){" + READ_FNS + "return rd(this,by,bn)}";
const OBJECTS_READER = 'function(){"use strict";' + READ_FNS + 'var s="",i,r;for(i=0;i<arguments.length;i++){r=rd(arguments[i],by,bn);s+=r.length+":"+r}return s}';
function splitReads(s, n) {
  const out = [];
  let at = 0;
  while (out.length < n) {
    const colon = s.indexOf(":", at);
    if (colon <= at || !/^\d+$/.test(s.slice(at, colon))) return null;
    const end = colon + 1 + Number(s.slice(at, colon));
    if (end > s.length) return null;
    out.push(s.slice(colon + 1, end));
    at = end;
  }
  return at === s.length ? out : null;
}
function objectValues(r, name, frame, pos) {
  if (!r) return [];
  if (r[0] === "h") return [{ name, frame, h: r.slice(1), ...pos }];
  if (r[0] === "n") return [{ name, frame, h: r.slice(1), big: true, ...pos }];
  if (r[0] !== "O") return [];
  try {
    return Object.entries(JSON.parse(r.slice(1))).slice(0, 8).map(([k, x]) => x[0] === "s" ? { name: name + "." + k, frame, s: x.slice(1), ...pos } : { name: name + "." + k, frame, h: x.slice(1), ...x[0] === "n" ? { big: true } : {}, ...pos });
  } catch {
    return [];
  }
}
const CUT = "还没读完，暂停就结束了";
function thisObject(frame) {
  const th = frame?.this;
  if (!th || th.type !== "object" || !th.objectId || th.subtype === "null" || /Window|GlobalScope/.test(String(th.className ?? ""))) return null;
  return { objectId: String(th.objectId), ...th.subtype ? { subtype: String(th.subtype) } : {} };
}
function thisValues(r, nums) {
  if (!r || r.length <= 1) return null;
  if (r[0] === "h") return [{ name: "this", frame: 0, h: r.slice(1) }];
  if (r[0] === "n") return [{ name: "this", frame: 0, h: r.slice(1), big: true }];
  if (r[0] !== "O" || !nums) return null;
  try {
    return Object.entries(JSON.parse(r.slice(1))).filter(([, x]) => x[0] === "n").slice(0, 4).map(([k, x]) => ({ name: "this." + k, frame: 0, h: x.slice(1), big: true }));
  } catch {
    return null;
  }
}
const FIRST_STATEMENT_URL = "ob-recover-first-statement.js";
const isFirstStatementPause = (p) => p?.obFirstStatement === true;
const WATCH_EXPR = {
  "xhr-open": "XMLHttpRequest.prototype.open",
  fetch: "fetch",
  "set-header": "XMLHttpRequest.prototype.setRequestHeader",
  cookie: "Object.getOwnPropertyDescriptor(Document.prototype, 'cookie').set",
  btoa: "btoa",
  "subtle-encrypt": "SubtleCrypto.prototype.encrypt",
  "subtle-decrypt": "SubtleCrypto.prototype.decrypt",
  "subtle-sign": "SubtleCrypto.prototype.sign",
  "subtle-digest": "SubtleCrypto.prototype.digest",
  "subtle-import": "SubtleCrypto.prototype.importKey"
};
const WATCH_LABEL = {
  "xhr-open": "XMLHttpRequest.open",
  fetch: "fetch",
  "set-header": "XMLHttpRequest.setRequestHeader",
  cookie: "document.cookie 的写入",
  btoa: "btoa",
  "subtle-encrypt": "crypto.subtle.encrypt",
  "subtle-decrypt": "crypto.subtle.decrypt",
  "subtle-sign": "crypto.subtle.sign",
  "subtle-digest": "crypto.subtle.digest",
  "subtle-import": "crypto.subtle.importKey"
};
const HOOKABLE = ["XMLHttpRequest.prototype.open", "XMLHttpRequest.prototype.send", "XMLHttpRequest.prototype.setRequestHeader", "fetch"];
const STRINGS_READER = 'function(){var o=[];var n=this.length>>>0;if(n>40)n=40;for(var i=0;i<n;i++){var v=this[i];if(typeof v==="string"&&v.length<=20000)o.push(v)}return o}';
const STRINGS_LISTS_READER = 'function(){"use strict";var out=[],i,j,t,n,o,v;for(i=0;i<arguments.length;i++){t=arguments[i];o=[];n=t.length>>>0;if(n>40)n=40;for(j=0;j<n;j++){v=t[j];if(typeof v==="string"&&v.length<=20000)o.push(v)}out.push(o)}return out}';
const ARGS_STRINGS = '(function(t){var o=[];if(t===null||(typeof t!=="object"&&typeof t!=="function"))return o;var n=t.length>>>0;if(n>40)n=40;for(var i=0;i<n;i++){var v=t[i];if(typeof v==="string"&&v.length<=20000)o.push(v)}return o})(arguments)';
const WATCH_FRAMES = 8;
const unless = (press, input = false) => '(() => { try { const g = globalThis; if (!g.document) return true; const back = (w) => { try { const e = w.event; return !!e && e.eventPhase > 0 && (e.type === "focus" || e.type === "focusin") && e.relatedTarget === null && e.sourceCapabilities === null && w.navigator.userActivation.isActive === false' + (press ? ' || !!e && e.eventPhase > 0 && e.isTrusted === true && (e.type === "mousedown" || e.type === "pointerdown" || e.type === "touchstart")' : "") + (input ? " || !!e && e.eventPhase > 0 && e.isTrusted === true && " + JSON.stringify(INPUT_EVENTS) + ".indexOf(e.type) >= 0" : "") + " } catch { return false } }; if (back(g) || (g.parent !== g && back(g.parent)) || (g.top !== g.parent && back(g.top))) return false; for (let i = 0; i < g.length && i < 8; i++) if (back(g[i])) return false; return true } catch { return true } })()";
const INPUT_EVENTS = ["keydown", "keypress", "keyup", "beforeinput", "input", "compositionstart", "compositionupdate", "focus", "focusin", "blur", "focusout", "mousemove", "pointermove", "touchmove", "mouseup", "pointerup", "touchend"];
const DONE_EVENTS = ["click", "auxclick", "dblclick", "contextmenu", "submit", "change", "reset", "paste", "cut", "copy", "drop"];
const USER_IDLE = '(() => { try { const g = globalThis; if (!g.document) return true; const act = (w) => { try { return w.navigator.userActivation.isActive === true } catch { return false } }; const over = (w) => { try { const d = w.document.documentElement; return !!d && d.matches(":hover") } catch { return false } }; if (!act(g) && !(g.top !== g && act(g.top)) && !over(g) && !(g.top !== g && over(g.top))) return true; const done = (w) => { try { const e = w.event; return !!e && e.eventPhase > 0 && (e.isTrusted !== true || ' + JSON.stringify(DONE_EVENTS) + ".indexOf(e.type) >= 0) } catch { return false } }; if (done(g) || (g.parent !== g && done(g.parent)) || (g.top !== g.parent && done(g.top))) return true; for (let i = 0; i < g.length && i < 8; i++) if (done(g[i])) return true; return false } catch { return true } })()";
const UNLESS_REFOCUS = unless(false);
unless(true);
const UNLESS_INPUT = unless(true, true) + " && " + USER_IDLE;
const urlHas = (arg, urls) => '((s) => { if (typeof s !== "string") return true; const has = (p) => { const n = s.length, m = p.length; for (let i = 0; i + m <= n; i++) { let j = 0; while (j < m && s[i + j] === p[j]) j++; if (j === m) return true } return false }; return ' + urls.map((u) => "has(" + JSON.stringify(u) + ")").join(" || ") + " })(arguments[" + arg + "])";
function watchStop(w) {
  const only = watchCondition(w), parts = only ? ["(" + only + ")"] : [];
  const urls = (w.urls ?? []).filter((u) => u.length > 0 && u.length <= 300).slice(0, 4);
  if ((w.what === "xhr-open" || w.what === "fetch") && urls.length) parts.push("(" + urlHas(w.what === "fetch" ? 0 : 1, urls) + " || " + USER_IDLE + ")");
  else if (w.what === "xhr-open" || w.what === "fetch" || w.what === "set-header" || w.what === "cookie") parts.push(USER_IDLE);
  parts.push(UNLESS_REFOCUS);
  return parts.join(" && ");
}
function watchCondition(w) {
  const names = (w.names ?? []).filter((n) => n.length > 0 && n.length <= 200).slice(0, 12);
  if (w.what === "set-header" && names.length) {
    const one = (n) => "(arguments[0].length === " + n.length + n.split("").map((ch, i) => {
      const lo = ch.toLowerCase(), up = ch.toUpperCase();
      return " && " + (lo === up ? "arguments[0][" + i + "] === " + JSON.stringify(ch) : "(arguments[0][" + i + "] === " + JSON.stringify(lo) + " || arguments[0][" + i + "] === " + JSON.stringify(up) + ")");
    }).join("") + ")";
    return 'typeof arguments[0] === "string" && (' + names.filter((n) => n.length <= 64).map(one).join(" || ") + ")";
  }
  if (w.what === "cookie" && names.length) {
    return 'typeof arguments[0] === "string" && (' + names.map((n) => "(arguments[0] >= " + JSON.stringify(n + "=") + " && arguments[0] < " + JSON.stringify(n + ">") + ")").join(" || ") + ")";
  }
  if (w.what === "btoa") return 'typeof arguments[0] === "string" && arguments[0].length >= 16';
  if (w.what === "subtle-import") return 'arguments[0] === "raw"';
  return void 0;
}
const PRIMS = [
  { what: "sort", expr: "Array.prototype.sort", label: "Array.prototype.sort" },
  { what: "join", expr: "Array.prototype.join", label: "Array.prototype.join" },
  { what: "btoa", expr: "btoa", label: "btoa" },
  { what: "Date", expr: "Date", label: "new Date" },
  { what: "Date.now", expr: "Date.now", label: "Date.now" },
  { what: "encodeURIComponent", expr: "encodeURIComponent", label: "encodeURIComponent" },
  { what: "fromCharCode", expr: "String.fromCharCode", label: "String.fromCharCode" },
  { what: "charCodeAt", expr: "String.prototype.charCodeAt", label: "String.prototype.charCodeAt" },
  // 2026-12-10 第 4 步收尾：开发流程文档 A3 列的另外几个（解码一侧、旧的 escape；Math.random 只看调没调，用来判断值里有没有随机数）
  { what: "atob", expr: "atob", label: "atob" },
  { what: "decodeURIComponent", expr: "decodeURIComponent", label: "decodeURIComponent" },
  { what: "escape", expr: "escape", label: "escape" },
  { what: "unescape", expr: "unescape", label: "unescape" },
  { what: "random", expr: "Math.random", label: "Math.random" }
];
const PRIM_PER_CALL = 4;
const PRIM_ROWS_MAX = 80;
const PRIM_SLOW_MS = 1e3;
function mergeWatches(ws) {
  const by = /* @__PURE__ */ new Map();
  for (const w of ws) {
    if (!WATCH_EXPR[w.what]) continue;
    const had = by.get(w.what);
    if (!had) {
      by.set(w.what, { what: w.what, ...w.names?.length ? { names: [...w.names] } : {}, ...w.urls?.length ? { urls: [...w.urls] } : {} });
      continue;
    }
    if (!had.urls || !w.urls?.length) delete had.urls;
    else for (const u of w.urls) if (!had.urls.includes(u)) had.urls.push(u);
    if (!had.names || !w.names?.length) {
      delete had.names;
      continue;
    }
    for (const n of w.names) if (!had.names.includes(n)) had.names.push(n);
  }
  return [...by.values()];
}
const frameOf = (f) => ({
  functionName: String(f.functionName ?? ""),
  scriptId: String(f.location?.scriptId ?? ""),
  url: String(f.url ?? ""),
  lineNumber: Number(f.location?.lineNumber ?? 0),
  columnNumber: Number(f.location?.columnNumber ?? 0),
  ...f.functionLocation ? { fn: { lineNumber: Number(f.functionLocation.lineNumber ?? 0), columnNumber: Number(f.functionLocation.columnNumber ?? 0) } } : {}
});
const frameFn = (f) => {
  const at = f?.functionLocation;
  return at ? String(at.scriptId ?? f?.location?.scriptId ?? "") + ":" + Number(at.lineNumber ?? 0) + ":" + Number(at.columnNumber ?? 0) : String(f?.location?.scriptId ?? "") + "#" + String(f?.functionName ?? "");
};
const fnPlace = (f) => f?.functionLocation ? Number(f.functionLocation.lineNumber ?? 0) + ":" + Number(f.functionLocation.columnNumber ?? 0) : "#" + String(f?.functionName ?? "");
const climbKey = (fr) => {
  const fl = fr?.functionLocation, loc = fr?.location;
  const at = fl?.scriptId ? fl : loc;
  const url = String(fr?.url ?? "");
  const tail = ":" + at.lineNumber + ":" + (at.columnNumber ?? 0);
  return /^https?:/.test(url) ? "url:" + (fl?.scriptId ? "fn " : "at ") + url + tail : (fl?.scriptId ? "fn:" : "at:") + at.scriptId + tail;
};
const sizeOf = (v) => {
  if (!/^(typedarray|arraybuffer|array|dataview)$/.test(String(v?.subtype ?? ""))) return 0;
  const m = /\((\d+)\)$/.exec(String(v?.description ?? ""));
  return m ? Number(m[1]) : 0;
};
function intHex(v) {
  try {
    const text = v.type === "bigint" ? String(v.unserializableValue ?? v.description ?? "").replace(/n$/, "") : Number.isSafeInteger(v.value) ? String(v.value) : "";
    if (!/^\d+$/.test(text)) return null;
    const h = BigInt(text).toString(16);
    return h.length % 2 ? "0" + h : h;
  } catch {
    return null;
  }
}
class CallRecorder {
  constructor(send, hooks2) {
    this.send = send;
    this.hooks = hooks2;
  }
  active = false;
  plan = null;
  bps = /* @__PURE__ */ new Map();
  /**
   * 撤掉了的断点。撤的命令发出去到 V8 真的撤掉之间，页面还可能停在上面（调用频繁的函数正是因为频繁才撤的）：
   * 这种暂停也是记录造成的，不能交给面板当成用户的断点（页面会一直停着），直接继续
   */
  retired = /* @__PURE__ */ new Set();
  seq = 0;
  /** 进入、返回的先后次序 */
  tick = 0;
  outbox = [];
  flushTimer = null;
  stopTimer = null;
  /** 进了还没返回的调用（按函数，后进先出） */
  open = /* @__PURE__ */ new Map();
  /** 进了还没返回的调用，进入时是什么样（见 stillRunning、takeOpen） */
  openAt = /* @__PURE__ */ new WeakMap();
  /** 各个函数会不会停在半路（见 mayWait） */
  waiting = /* @__PURE__ */ new Map();
  /** 记录的函数在计划时的源码里是什么样；内容变了的脚本里，停住的函数是不是它（见 ours） */
  planned = /* @__PURE__ */ new Map();
  /**
   * 2026-12-18 用户（猿人学 match/1：「记录加密调用时没有记录到 hex_md5/core_md5 的调用，动态 eval 出来的函数没有被记录器作为种子/调用栈命中」）。
   * 页面每次调用都把一段带着这次时间的代码重新 eval 一遍（oo0O0 → eval(atob(window.b).replace('mwqqppz', …))），每一份内容都不一样，
   * 按哈希下的断点放不进新的那一份；旧的那一份执行完就被回收，按编号也下不上（V8 实测：Script not found）。
   * 记着旧那一份里这个函数的原文（tpl）和 eval 的那一处（from，scriptParsed 的调用栈第一帧）：停在那一处时设「脚本开始执行前」的断点
   * （Debugger.setInstrumentationBreakpoint），新的那一份一开始执行就停下，在里面找到同样的函数（movedTo），按编号下断点（armHere），再继续。
   * key 是 eval 那一处（脚本编号:行:列）
   */
  /** 跟进 eval 的日志写了几行（见 EVAL_LOGS） */
  evalLogs = 0;
  /** 开始时跟进 eval 的日志写了几行（见 ARM_LOGS） */
  armLogs = 0;
  evalSites = /* @__PURE__ */ new Map();
  /** eval 那一处的断点编号 → evalSites 的 key */
  ebps = /* @__PURE__ */ new Map();
  /** 设着的「脚本开始执行前」的断点：在哪一处 eval 时设的、什么时候（到时没停下就撤，见 EVAL_WAIT_MS） */
  instr = null;
  checked = /* @__PURE__ */ new Map();
  /** 往上找到的调用者是哪个函数（fnPlace） */
  climbedFn = /* @__PURE__ */ new Map();
  /** 往上找到的调用者：从源码的哪里往后的返回处都下了断点（见 moreReturns） */
  climbedFrom = /* @__PURE__ */ new Map();
  /** 多下的返回处连着几次没用上（见 spare） */
  spares = /* @__PURE__ */ new Map();
  /** 开头就是循环的函数：最近停了几圈（见 manyRounds）；圈数多的，进去以后先撤掉入口的断点（见 entryOff） */
  rounds = /* @__PURE__ */ new Map();
  once = /* @__PURE__ */ new Set();
  /** 开头就是循环的函数正在执行的、停在半路的那几次（见 LoopCall），先进去的在前 */
  loops = [];
  /** 这份文档里内容和计划时一样的脚本（编号，见 fill） */
  copies = /* @__PURE__ */ new Set();
  /** 一再停在别的代码里、撤掉了的按地址下的断点：换了文档再下（见 wrongStop） */
  strays = [];
  /** 这些函数各从哪几处调用过，最近的在后（位置见 placeKey） */
  callers = /* @__PURE__ */ new Map();
  /** 下在调用处的断点（位置 → 编号，还没下好的是空的），和在那里停了几次（见 keepSites） */
  sites = /* @__PURE__ */ new Map();
  siteStops = /* @__PURE__ */ new Map();
  /** 这些函数在每一份脚本里（编号）入口停在哪里、是哪个函数（见 entryOn） */
  entered = /* @__PURE__ */ new Map();
  /** 问了这一段代码什么时候执行完，还没答复（见 afterTask）；stop：执行完时停一下。over：停在那里的断点，还没下好的编号是空的 */
  asked = null;
  over = null;
  /** 入口是页面可能正在执行的时候下的（哪个函数 + 哪一份脚本，空的是每一份），还没停到过，那一段代码也还没执行完（见 settleEntry）；里面是已经看到从头进去的那几份 */
  blind = /* @__PURE__ */ new Map();
  /** 这些会停在半路的函数，有的调用进去时没记下（停到了、分不清是不是新的一次的也算）：以后返回的不一定是记下的那几次（见 fromStart） */
  doubt = /* @__PURE__ */ new Set();
  /** 记录的函数里有没有可能给哪个变量重新赋值（见 mayAssign） */
  assigns = /* @__PURE__ */ new Map();
  /** 返回时才读变量的函数（键是 frameFn）：参数表里的名字，函数体在源码的哪一段，各个名字在里面会不会改（见 mayAssign）。看不出来的 null（见 asPassed） */
  heads = /* @__PURE__ */ new Map();
  /** 函数体自己这一层的 return 和循环（见 ownReturns），按内容记（哈希 + 函数的位置）：换了网页不用重新看 */
  owns = /* @__PURE__ */ new Map();
  /** 停在半路的几次调用里有一次返回了、认不出是哪一次时，当时开着的那几条（见 sameArgs） */
  unclear = /* @__PURE__ */ new WeakSet();
  /** 正在执行的加密、解密调用里面已经记了几次摘要调用 */
  digestsIn = /* @__PURE__ */ new WeakMap();
  /** 正在执行的 traced 调用里面，每个算法内部函数各读了几次（按块调用的内部函数用完自己的次数，不占算签名的那个的） */
  coresIn = /* @__PURE__ */ new WeakMap();
  recent = /* @__PURE__ */ new Map();
  muted = /* @__PURE__ */ new Set();
  /** 算法内部的函数在别的已记录函数里面被调用的次数 */
  nested = /* @__PURE__ */ new Map();
  /** 已经求过它调用的函数的 */
  resolved = /* @__PURE__ */ new Set();
  /** 进去时没读变量、返回时看返回值再读的行（见 LAZY_MIN_TEXT） */
  lazyRows = /* @__PURE__ */ new WeakSet();
  /** 往上找到的调用者（点的下标）：返回过字符串或字节才求它调用的函数 */
  climbedIdx = /* @__PURE__ */ new Set();
  /** 往里追到的函数连着几次没有返回字符串或字节 */
  dull = /* @__PURE__ */ new Map();
  /** 往上找过的调用者（有地址的按地址和函数位置，别的按 V8 给的函数位置，见 climbKey）和一共加了几个 */
  climbed = /* @__PURE__ */ new Set();
  /** 往上找到、设上了断点的调用者：climbKey → 点的下标 */
  climbedAt = /* @__PURE__ */ new Map();
  climbs = 0;
  /** 按位置（脚本编号）下的点里断点已经撤掉、或随旧文档没了的（下标）：不再下回来，不占 POINTS_MAX 的名额 */
  gone = /* @__PURE__ */ new Set();
  /** 往上找到的调用者里可能只会执行一次的：它返回以后对着源码看，是的话撤掉它的断点（见 nestOf、dropOnce） */
  nests = /* @__PURE__ */ new Map();
  /** 返回处的断点等停在入口时再下的函数 */
  late = /* @__PURE__ */ new Map();
  /** 开始时给的函数个数（之后加进来的是往里追到的） */
  initial = 0;
  busy = Promise.resolve();
  /** 记录造成的暂停一共用了多少毫秒（页面这些时间停着） */
  pausedTotal = 0;
  /** 现在停着、等记录放行的这一次从什么时候起；没停着的是 0 */
  since = 0;
  /** 在途的「页面这段脚本执行完了没有」探测（见 watchStall）：什么时候发的、第几次 */
  probe = null;
  probeGen = 0;
  /** 探测发出以后停在猜的函数上的次数：一共几次、每个函数几次 */
  stallPauses = 0;
  stallHits = /* @__PURE__ */ new Map();
  /** 猜的函数最近 NOISE_WINDOW_MS 里每次停下的时间；记录的暂停最近 NOISE_WINDOW_MS 里每次的时间（见 noteNoise） */
  noise = /* @__PURE__ */ new Map();
  pauseTimes = [];
  /** 每个脚本里猜的函数最近 SCRIPT_NOISE_MS 里每次停下：时间、第几段执行（探测的编号）、哪个函数；停得密的脚本（见 SCRIPT_NOISE_TASKS） */
  scriptNoise = /* @__PURE__ */ new Map();
  noisyScripts = /* @__PURE__ */ new Set();
  /** 取过的源码（见 rawSource）：键是第几个网页、脚本编号、哈希 */
  raws = /* @__PURE__ */ new Map();
  /** 停下时没有在途的探测：各算一段 */
  looseTasks = 0;
  /** 盯着浏览器自带函数的那一次写字段的调用从什么时候开始盯（见 PRIM_SLOW_MS）；primsSlow：这份文档里盯的那一次太慢，之后不再盯；primsOff：页面的堆涨多了，这份文档里不再盯（见 onHeap） */
  primArmedAt = 0;
  primsSlow = false;
  primsOff = false;
  /** 页面的堆（见 HEAP_SOFT_MB）：这份文档里读到的最少的 MB、上次读的时间、撤过猜的函数没有、连着几次多了 HEAP_SOFT_MB / HEAP_HARD_MB */
  heapMin = null;
  heapAt = 0;
  heapSoft = false;
  heapOver = 0;
  heapHard = 0;
  /** 读堆用的 Performance 域：没开过 undefined，开了 'on'，用不了 null（这次记录里不再看堆） */
  heapVia = void 0;
  /** 盯着的浏览器自带函数（见 CallRecordWatch） */
  watches = [];
  /** 盯着的函数上的断点：哪一个、断点下在浏览器自带的函数上还是页面换上去的函数上 */
  wbps = /* @__PURE__ */ new Map();
  /** 当前文档里已经下好（页面刷新后要在新文档的第一段脚本前重新下） */
  watchArmed = false;
  /** 加在新文档最前面的那句 debugger（Page.addScriptToEvaluateOnNewDocument 给的编号），没加为 null */
  firstStmt = null;
  /** 停在盯着的函数上的次数（按函数，算「太频繁」） */
  watchRecent = /* @__PURE__ */ new Map();
  watchMuted = /* @__PURE__ */ new Set();
  /** 这一份文档里 XMLHttpRequest 的方法、fetch 现在是谁（停下时读一次，之后读到的一样就不再读） */
  hookedNow = null;
  /**
   * 第几次暂停。读完一次暂停再继续时先看有没有更新的暂停：2026-12-06 华能电商实测，刷新页面时旧文档停在盯着的函数上，
   * 读完发出的继续落到了新文档最前面那次暂停上，新文档里正在下的断点一半没下上（Can only perform operation while paused）
   */
  pauseGen = 0;
  /** 已经放行了的那次暂停（第几次）：读完放行、到时放行，只放一次 */
  resumedGen = 0;
  /** 现在这次暂停在 cdp-client 那里的编号（见 CallRecorderHooks 的 quiet） */
  stopNo;
  /**
   * 换过几次网页；lastGen：最近一次换的时候数到第几次暂停。换网页的时候还没处理完的那一次暂停、还没答复的命令，都是旧网页的：以后不再往记着的里面写（开着的行、
   * 正在转圈的、按脚本编号记的结论）。换了进程，脚本编号从头编，会和旧的撞上，参数就配错了（2026-12-16 5d 核对出「继续」发晚了，接着整个查了一遍）
   */
  docs = 0;
  /** 还在开始记录：断点没有下完（见 start） */
  starting = false;
  /**
   * 正在下断点的（开始记录、中途加函数），和正在做的停止。停止要等它们看到已经停了、收了尾才算完，再开始要等停止做完：答复到了只看 active，就知道是不是停止以后
   * 才下好的（见 put）。2026-12-16 6d 在 Chrome 里核对，原来：还没开始完就停止（开始以后马上关了面板），开始照样走完，又记了起来，最长 15 分钟；还在加函数时
   * 停止、再开始，旧的下标指到了新的一批里，两个函数的调用标反了
   */
  arming = /* @__PURE__ */ new Set();
  ending = null;
  lastGen = 0;
  /** 这次暂停到时放行的计时（见 PAUSE_GUARD_MS） */
  guardTimer = null;
  /** 到时放行了几次 */
  rescued = 0;
  /** 不是读值的那一次暂停求的（见 armWatches、hooksNow）：每一轮的对象各放一组，第几组 */
  groupNo = 0;
  /** 正在读的那一次拖得太久时失败（见 bounded） */
  cut = null;
  /** 拖得太久的那几次暂停：cut 没答复的读取不等了，left 收尾也不等了（见 bounded） */
  stuck = /* @__PURE__ */ new Map();
  /** 有东西没读到、因为暂停已经结束了的，是哪几次暂停（见 read；读完就去掉）。两次的读取会同时进行：前一次不等了，还没收完尾 */
  missed = /* @__PURE__ */ new Set();
  /** 有过收尾也不等了的：它停在的那一处可能没记上，会停在半路的函数以后返回的不一定是记着的（见 fromStart） */
  skipped = false;
  /** 一条的第 0 帧读到了哪些变量、是不是对象（this 是对象的不记，见 atReturn） */
  locals = /* @__PURE__ */ new WeakMap();
  /** WASM 导出函数上的断点、函数、进了还没返回的调用（出口要对上同一次调用：同一个函数、调用栈一样深） */
  wasmBps = /* @__PURE__ */ new Map();
  wasmFns = [];
  wasmOpen = [];
  /**
   * 2026-12-07 gdtv.cn：WASM 断点按位置（脚本编号:字节位置）。页面刷新后 V8 沿用同一个 WASM 脚本，刷新前下的断点还在，
   * 停下时调试器却报不出编号（hitBreakpoints 是空的）：按位置认出是哪个函数的入口、出口
   */
  wasmAt = /* @__PURE__ */ new Map();
  /** 页面刷新之后调试器还没重新报上来的 WASM 脚本（上面的断点调试器不认：报不出编号、撤不掉）；报上来时在同一处重新下 */
  wasmStale = /* @__PURE__ */ new Set();
  /** 下过断点的 WASM 脚本（编号）：记录着的时候新报上来的别的模块也下上 */
  wasmArmed = /* @__PURE__ */ new Set();
  /** 这一份文档里调试器报过的 WASM 脚本（编号） */
  wasmLive = /* @__PURE__ */ new Set();
  /** 记录结束、函数太频繁不再记录时撤不掉、还留在模块里的 WASM 断点：停在那里直接继续，脚本再报上来时清掉 */
  leftovers = new WasmLeftovers();
  /** 每个模块（WasmFnRec.key 的 # 前面）：发过的内存片段、上次读的时间 */
  memSeen = /* @__PURE__ */ new Map();
  /** 记录着的时候关了浏览器缓存（停止时打开） */
  cacheOff = false;
  /** 原语断点（见 PRIMS）：哪一个、是不是浏览器自带的 */
  pbps = /* @__PURE__ */ new Map();
  /** 进了还没返回的写字段的调用（函数、那一行），原语记在最里面那一次下 */
  primOpen = [];
  primCount = /* @__PURE__ */ new Map();
  primRows = 0;
  /** 停在浏览器自带的函数上时取调用处的实参用的源码（按脚本编号，最近几份；太大的记 null 不取） */
  sources = /* @__PURE__ */ new Map();
  /**
   * 2026-12-06 同花顺：记录着的时候不用浏览器缓存。用户翻页让页面再发的那次请求，浏览器按 max-age=60 从缓存里拿了，
   * 没有发到服务器、没带 Cookie（Cookie v 从字段里没了），记到的调用对不上一个真的发出去的请求。停止时打开（每个调试连接各管各的）
   */
  async setCache(off) {
    if (this.cacheOff === off) return;
    this.cacheOff = off;
    try {
      await this.send("Network.setCacheDisabled", { cacheDisabled: off });
    } catch {
    }
  }
  /**
   * 2026-12-06 同花顺：现在 XMLHttpRequest 的方法、fetch 是不是页面换上去的函数，是的给出定义位置（不用暂停；只读）。
   * chameleon 换掉了 XMLHttpRequest.open，hexin-v 是在换上去的函数里设的：发请求时调用栈上没有它，面板按这里给的位置去找
   */
  async hooksNow() {
    const group = GROUP + "-hooks-" + ++this.groupNo;
    const list = [];
    try {
      for (const name of HOOKABLE) {
        try {
          const r = await this.send("Runtime.evaluate", { expression: name, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS });
          const o = r?.result;
          if (r?.exceptionDetails || !o?.objectId || o.type !== "function") continue;
          const loc = await this.locationOf(o.objectId);
          if (loc) list.push({ name, ...loc });
        } catch {
        }
      }
    } finally {
      void this.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => void 0);
    }
    return list;
  }
  /** 一个脚本的源码（后台取好的、取过的直接用；超过 8 MB 的不取） */
  async sourceOf(scriptId) {
    const now = this.textNow(scriptId);
    if (now || this.sources.has(scriptId)) return now;
    const doc = this.docs, src = await this.rawSource(scriptId);
    return doc === this.docs ? this.keepText(scriptId, src ?? "") : null;
  }
  /** 手里现成的源码：取过的，或后台已经取好的（停着的时候不用再取一遍：一兆的脚本取一次二三十毫秒）；没有给 null */
  textNow(scriptId) {
    const had = this.sources.get(scriptId);
    if (had !== void 0) return had;
    const src = this.hooks.script?.(scriptId)?.source;
    return src ? this.keepText(scriptId, src) : null;
  }
  keepText(scriptId, src) {
    const at = this.hooks.script?.(scriptId);
    const got = src && src.length <= 8e6 ? { src, starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 } : null;
    this.sources.set(scriptId, got);
    while (this.sources.size > 16) this.sources.delete(this.sources.keys().next().value);
    return got;
  }
  /**
   * 2026-12-06 同花顺：停在浏览器自带的函数上时，第 0 帧是调用它的那一行。chameleon 换上去的 open 里是 this.setRequestHeader(Pn, c)，
   * c 是外面那个函数声明的变量（闭包里的），只读这一帧的 arguments、局部变量读不到。按停下的位置在源码里取出这次调用的实参
   * （写 document.cookie 的取等号右边），在第 0 帧里只读地求一遍（throwOnSideEffect）：Pn 读出来是 "hexin-v"，c 就是请求里的值
   */
  async callSiteValues(frame, what, gen) {
    const scriptId = String(frame?.location?.scriptId ?? "");
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const at = scriptOffset(s, frame.location);
    let exprs;
    if (what === "cookie") {
      const rhs = assignedAt(s.src, at);
      exprs = rhs ? [rhs] : [];
    } else exprs = callArgsAt(s.src, at);
    const want = exprs.slice(0, 4).map((e, i) => ({ e, i })).filter(({ e }) => e && e.length <= 400 && !/^(["'`]).*\1$/s.test(e));
    const all = want.length > 1 && want.every(({ e }) => !/[(=`]|\+\+|--/.test(e)) ? await this.evalTogether(frame.callFrameId, want.map(({ e }) => e), gen) : null;
    const out = [];
    for (let k = 0; k < want.length; k++) {
      const { e, i } = want[k];
      const v = all ? all[k] : await this.evalOne(frame.callFrameId, "(" + e + "\n)", gen);
      if (!v || v.type !== "string") continue;
      const text = String(v.value ?? "");
      if (text.length > 0 && text.length <= 2e4) out.push({ name: e.length > 60 ? e.slice(0, 57) + "…" : e, frame: 0, s: text, arg: what === "cookie" ? 0 : i });
    }
    return out;
  }
  /** 在一帧里只读地求一个表达式；抛了异常、有副作用、求不了给 null */
  async evalOne(callFrameId, expression, gen) {
    try {
      const r = await this.read(gen, "Debugger.evaluateOnCallFrame", { callFrameId, expression, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
      return r?.exceptionDetails ? null : r?.result ?? null;
    } catch {
      return null;
    }
  }
  /**
   * 在一帧里一次只读地求几个表达式，每个给出 V8 的值（字符串的原文、对象的句柄）。检查副作用的求值每次都有固定的开销（见 GROUP 后面的说明），
   * 合成一次只付一次。其中一个抛了异常、有副作用时整次都不算，给 null：由调用的地方一个一个求，求出来的与原来相同
   */
  async evalTogether(callFrameId, exprs, gen) {
    const r = await this.evalOne(callFrameId, readFn("((...a)=>a)(" + exprs.map((e) => "(" + e + "\n)").join(",") + ")"), gen);
    if (!r?.objectId) return null;
    try {
      const pr = await this.read(gen, "Runtime.getProperties", { objectId: r.objectId, ownProperties: true });
      const by = new Map((Array.isArray(pr?.result) ? pr.result : []).map((p) => [String(p?.name), p?.value]));
      const out = exprs.map((_, i) => by.get(String(i)));
      return out.every(Boolean) ? out : null;
    } catch {
      return null;
    }
  }
  isActive() {
    return this.active;
  }
  async start(plan) {
    while (this.active || this.ending || this.arming.size) await (this.active || this.ending ? this.stop("重新开始") : Promise.allSettled(this.arming));
    return this.during(this.begin(plan));
  }
  during(p) {
    const off = () => {
      this.arming.delete(p);
    };
    this.arming.add(p);
    p.then(off, off);
    return p;
  }
  /**
   * 下断点。停止以后不再下；等答复的时候停止了的，下好了就撤掉：停止的时候不知道它的编号。2026-12-16 6d 在 Chrome 里核对，原来：正给浏览器自带的函数下断点时
   * 停止，后下好的没人撤，以后页面每调一次都停一下
   */
  async put(method, params) {
    if (!this.active) return null;
    const r = await this.send(method, params);
    if (this.active) return r;
    this.discard(String(r?.breakpointId ?? ""));
    return null;
  }
  async begin(plan) {
    this.plan = plan;
    this.evalLogs = 0;
    this.armLogs = 0;
    this.bps.clear();
    this.pbps.clear();
    this.primOpen = [];
    this.open.clear();
    this.recent.clear();
    this.muted.clear();
    this.nested.clear();
    this.resolved.clear();
    this.dull.clear();
    this.climbed.clear();
    this.climbedAt.clear();
    this.climbedIdx.clear();
    this.lazyRows = /* @__PURE__ */ new WeakSet();
    this.heads.clear();
    this.climbs = 0;
    this.gone.clear();
    this.nests.clear();
    this.late.clear();
    this.waiting.clear();
    this.planned.clear();
    this.copies.clear();
    this.strays = [];
    this.assigns.clear();
    this.checked.clear();
    this.once.clear();
    this.forgetLoops();
    this.over = null;
    this.climbedFn.clear();
    this.climbedFrom.clear();
    this.spares.clear();
    this.owns.clear();
    this.probe = null;
    this.stallPauses = 0;
    this.stallHits.clear();
    this.noise.clear();
    this.pauseTimes = [];
    this.scriptNoise.clear();
    this.noisyScripts.clear();
    this.raws.clear();
    this.rescued = 0;
    this.heapVia = void 0;
    this.primArmedAt = 0;
    this.primsSlow = false;
    this.primsOff = false;
    this.heapMin = null;
    this.heapAt = 0;
    this.heapSoft = false;
    this.heapOver = 0;
    this.heapHard = 0;
    this.wbps.clear();
    this.watchRecent.clear();
    this.watchMuted.clear();
    this.wasmBps.clear();
    this.wasmFns = [];
    this.wasmOpen = [];
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    this.memSeen.clear();
    this.hookedNow = null;
    this.watches = mergeWatches(plan.watches ?? []);
    this.watchArmed = false;
    this.initial = plan.points.length;
    this.seq = 0;
    this.tick = 0;
    this.active = true;
    this.starting = true;
    const points = [], doc = this.docs;
    for (let i = 0; i < plan.points.length; i++) points.push(await this.arm(i, plan.points[i], doc));
    const noted = this.noteOthers(0, doc);
    void this.deferReturns();
    let watches = [];
    if (this.watches.length && this.active) {
      try {
        await this.send("Page.enable", {});
        const r = await this.send("Page.addScriptToEvaluateOnNewDocument", { source: "debugger;\n//# sourceURL=" + FIRST_STATEMENT_URL });
        this.firstStmt = r?.identifier ? String(r.identifier) : null;
      } catch (e) {
        this.hooks.log("warn", "记录加密调用：没能在新文档最前面加暂停，刷新页面后盯不了浏览器自带的函数（" + String(e?.message ?? e).slice(0, 160) + "）");
      }
      const on = this.docs;
      watches = await this.armWatches(null);
      if (on === this.docs) this.watchArmed = true;
      else if (this.firstStmt) watches = this.watches.map(() => ({ ok: true, native: true }));
    }
    const wasm = await this.armWasm();
    this.starting = false;
    this.active &&= this.bps.size > 0 || this.wbps.size > 0 || this.wasmBps.size > 0 || this.watches.length > 0 && this.firstStmt !== null;
    if (!this.active) await this.dropFirstStmt();
    if (this.active) this.stopTimer = setTimeout(() => {
      void this.stop("到了时间上限（" + Math.round(plan.maxMs / 6e4) + " 分钟）");
    }, plan.maxMs);
    if (this.active) await this.setCache(true);
    await noted;
    return { points, watches, wasm };
  }
  /**
   * 页面里 WASM 模块导出的、有返回值的函数：入口、出口各下断点。fresh：只下还没下过的模块（记录着的时候调试器新报上来的：
   * 刷新后 V8 重新编译了同样的字节、或页面新加载的模块）；同一份模块（key 相同）的函数还是同一条，已经不再记录的不下
   */
  async armWasm(fresh = false) {
    let mods = [];
    try {
      mods = this.hooks.wasm?.() ?? [];
    } catch {
      mods = [];
    }
    if (fresh) mods = mods.filter((m) => !this.wasmArmed.has(String(m.scriptId)));
    if (!mods.length) return [];
    const keyOf = (m, index) => (m.key ?? (/^https?:/i.test(m.url) ? m.url : m.scriptId)) + "#" + index;
    const state = /* @__PURE__ */ new Map();
    const known = (m, index) => this.wasmFns.find((x) => x.key === keyOf(m, index));
    const cands = mods.flatMap((m) => m.funcs.filter((f) => f.results.length > 0 && !WASM_RUNTIME.test(f.name) && !known(m, f.index)?.muted).map((f) => ({ m, f })));
    const order = cands.filter((x) => !known(x.m, x.f.index)).sort((a, b) => Number(WASM_SIGNER.test(b.f.name)) - Number(WASM_SIGNER.test(a.f.name))).slice(0, Math.max(0, WASM_FNS_MAX - this.wasmFns.length));
    const keep = new Set([...order, ...cands.filter((x) => known(x.m, x.f.index))].map((x) => x.f));
    for (const m of mods) {
      const sid = String(m.scriptId);
      this.wasmArmed.add(sid);
      this.wasmLive.add(sid);
      const byUrl = /^https?:/i.test(m.url);
      for (const b of wasmBreakpoints(m, (f) => keep.has(f))) {
        const key = keyOf(m, b.f.index);
        let fi = this.wasmFns.findIndex((x) => x.key === key);
        if (fi < 0) fi = this.wasmFns.push({ key, label: "WASM 导出函数 " + b.f.name + "（" + wasmModuleName(m.url) + "）", name: b.f.name, url: wasmFrameUrl(m.url), params: b.f.params.length, results: b.f.results.length, recent: [], muted: false }) - 1;
        const st = state.get(fi) ?? { entry: false };
        state.set(fi, st);
        const bp = { fn: fi, role: b.role, byUrl, sid, col: b.at };
        try {
          const r = byUrl ? await this.put("Debugger.setBreakpointByUrl", { url: m.url, lineNumber: 0, columnNumber: b.at }) : await this.put("Debugger.setBreakpoint", { location: { scriptId: sid, lineNumber: 0, columnNumber: b.at } });
          const id = String(r?.breakpointId ?? "");
          if (!id) continue;
          this.wasmBps.set(id, bp);
          this.wasmAt.set(sid + ":" + b.at, bp);
          this.leftovers.drop(sid, b.at);
          if (b.role !== "exit") st.entry = true;
        } catch (e) {
          if (/already exists/i.test(String(e?.message ?? e))) {
            this.wasmAt.set(sid + ":" + b.at, bp);
            if (b.role !== "exit") st.entry = true;
          } else st.error ??= String(e?.message ?? e).slice(0, 160);
        }
      }
    }
    return [...state].map(([fi, st]) => ({ label: this.wasmFns[fi].label, ok: st.entry, ...st.entry ? {} : { error: st.error ?? "设不上断点" } }));
  }
  /**
   * 后台：调试器报了一个 WASM 脚本（字节已经取好）。页面刷新后 V8 沿用同一个脚本时会用同一个编号再报一次：
   * 记录着的、刷新前按脚本编号下的断点在同一处重新下（之后停下报得出编号，停止时撤得掉）；没下过的模块下上；
   * 留在模块里的旧断点清掉
   */
  onWasmScript(scriptId) {
    const sid = String(scriptId);
    this.wasmLive.add(sid);
    this.busy = this.busy.then(() => this.bounded(async () => {
      try {
        if (this.active && this.wasmStale.has(sid)) await this.readoptWasm(sid);
        else if (this.active && !this.wasmArmed.has(sid)) {
          const got = await this.armWasm(true);
          const ok = got.filter((x) => x.ok);
          if (ok.length) this.hooks.log("info", "记录加密调用：调试器新报上来的 WASM 模块上也下好了断点（" + [...new Set(ok.map((x) => x.label))].slice(0, 4).join("、") + (ok.length > 4 ? " 等 " + ok.length + " 个" : "") + "）");
        }
        if (this.leftovers.has(sid)) await this.leftovers.sweep(this.send, sid);
      } catch (e) {
        this.hooks.log("warn", "记录加密调用：在新报上来的 WASM 模块上下断点时出错：" + String(e?.message ?? e).slice(0, 160));
      }
    }));
  }
  /** 刷新后沿用的 WASM 脚本：刷新前按脚本编号下的断点在同一处再下一次（按地址下的调试器自己放回去了） */
  async readoptWasm(sid) {
    this.wasmStale.delete(sid);
    for (const bp of [...this.wasmAt.values()]) {
      if (bp.sid !== sid || bp.byUrl || this.wasmFns[bp.fn]?.muted) continue;
      try {
        const r = await this.put("Debugger.setBreakpoint", { location: { scriptId: sid, lineNumber: 0, columnNumber: bp.col } });
        const id = String(r?.breakpointId ?? "");
        if (id) this.wasmBps.set(id, bp);
      } catch {
      }
    }
  }
  /**
   * 在一份文档里给盯着的函数下断点。callFrameId：停在新文档第一段脚本的第一条语句前（这时都还是浏览器自带的）；null：页面在运行（记录开始时）。
   * 页面已经把它换成了自己的函数（[[FunctionLocation]] 有位置）：浏览器自带的那个拿不到，就盯页面换上去的那个——停在它的入口，
   * 收到的参数是业务代码传的（刷新页面后才盯得到浏览器自带的那个）。document 自己有 cookie 访问器的（页面改了写 Cookie 的路），两个都盯
   */
  /**
   * 2026-12-14 《加密位置从值出发》S5：停在 crypto.subtle 的 encrypt / sign / digest / importKey 上（停在调用它的那一帧）：调用处的每个实参
   * 在这一帧里只读地求出来——字符串照记；字节（ArrayBuffer、TypedArray）记成十六进制；算法参数这种对象记它的字符串、字节属性
   * （name、iv、counter、additionalData……，hash 是对象时另读 hash.name）。名字记成「#第几个实参」或「#第几个实参.属性」，arg 是第几个实参。
   * 结果在 Promise 里，这里拿不到：面板拿这些在本地按 WebCrypto 重算，和请求里的值比（core/subtle-match.ts）
   */
  async subtleArgs(frame, gen) {
    const scriptId = String(frame?.location?.scriptId ?? "");
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const exprs = callArgsAt(s.src, scriptOffset(s, frame.location));
    const out = [];
    const ev = (expression) => this.evalOne(frame.callFrameId, expression, gen);
    for (let i = 0; i < exprs.length && i < 4; i++) {
      const e = exprs[i];
      if (!e || e.length > 400) continue;
      try {
        const v = await ev("(" + e + "\n)");
        if (!v) continue;
        if (v.type === "string") {
          const text = String(v.value ?? "");
          if (text.length <= 2e4) out.push({ name: "#" + i, frame: 0, s: text, arg: i });
          continue;
        }
        if (v.type === "number") {
          out.push({ name: "#" + i, frame: 0, s: String(v.value), arg: i });
          continue;
        }
        if (v.type !== "object" || !v.objectId || v.subtype === "null") continue;
        const r = await this.readObject(v.objectId, gen);
        if (!r) continue;
        if (r[0] === "h") {
          out.push({ name: "#" + i, frame: 0, h: r.slice(1), arg: i });
          continue;
        }
        if (r[0] !== "O" && r[0] !== "o") continue;
        const props = r[0] === "O" ? JSON.parse(r.slice(1)) : {};
        for (const [k, x] of Object.entries(props)) {
          if (x[0] === "s") out.push({ name: "#" + i + "." + k, frame: 0, s: x.slice(1), arg: i });
          else if (x[0] === "h") out.push({ name: "#" + i + "." + k, frame: 0, h: x.slice(1), arg: i });
        }
        for (const k of ["hash", "length", "tagLength"]) {
          if (props[k] !== void 0) continue;
          const g = await ev("(" + e + "\n)[" + JSON.stringify(k) + "]");
          if (g?.type === "number") out.push({ name: "#" + i + "." + k, frame: 0, s: String(g.value), arg: i });
          else if (g?.type === "string") out.push({ name: "#" + i + "." + k, frame: 0, s: String(g.value), arg: i });
          else if (g?.type === "object" && g.objectId && k === "hash") {
            const nm = await ev("(" + e + "\n).hash.name");
            if (nm?.type === "string") out.push({ name: "#" + i + ".hash", frame: 0, s: String(nm.value), arg: i });
          }
        }
      } catch {
      }
    }
    this.releaseGroup(gen);
    return out;
  }
  async armWatches(callFrameId) {
    const out = [], doc = this.docs;
    const group = GROUP + "-watch-" + ++this.groupNo;
    for (let i = 0; i < this.watches.length; i++) {
      const w = this.watches[i];
      const exprs = [WATCH_EXPR[w.what]];
      if (w.what === "cookie") exprs.push("(Object.getOwnPropertyDescriptor(document, 'cookie') || {}).set");
      let ok = false, native, error;
      for (const expr of exprs) {
        try {
          const r = callFrameId ? await this.send("Debugger.evaluateOnCallFrame", { callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS }) : await this.send("Runtime.evaluate", { expression: expr, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS });
          const o = r?.result;
          if (r?.exceptionDetails || !o?.objectId || o.type !== "function") continue;
          const loc = await this.locationOf(o.objectId);
          if (doc !== this.docs) break;
          const condition = watchStop(w);
          const bp = await this.put("Debugger.setBreakpointOnFunctionCall", { objectId: o.objectId, condition });
          const id = String(bp?.breakpointId ?? "");
          if (!id) continue;
          if (doc !== this.docs) break;
          this.wbps.set(id, { watch: i, native: !loc });
          ok = true;
          if (native === void 0 || !loc) native = !loc;
        } catch (e) {
          const had = /already exists/i.test(String(e?.message ?? e)) ? [...this.wbps.values()].find((b) => b.watch === i) : void 0;
          if (had) {
            ok = true;
            native ??= had.native;
          } else error = String(e?.message ?? e).slice(0, 160);
        }
      }
      out.push(ok ? { ok, native } : { ok: false, error: error ?? "拿不到 " + WATCH_LABEL[w.what] });
    }
    void this.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => void 0);
    return out;
  }
  /** 页面脚本里的函数：V8 给的位置；浏览器自带的（没有位置）：null。bind 过的看目标函数 */
  async locationOf(objectId, ask = this.send) {
    let id = objectId;
    for (let hop = 0; hop < 3 && id; hop++) {
      const pr = await ask("Runtime.getProperties", { objectId: id, ownProperties: true });
      const ips = Array.isArray(pr?.internalProperties) ? pr.internalProperties : [];
      const loc = ips.find((x) => x?.name === "[[FunctionLocation]]")?.value?.value;
      if (loc?.scriptId) return { scriptId: String(loc.scriptId), lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
      id = ips.find((x) => x?.name === "[[TargetFunction]]")?.value?.objectId;
    }
    return null;
  }
  async dropFirstStmt() {
    const identifier = this.firstStmt;
    this.firstStmt = null;
    if (identifier) {
      await this.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => void 0);
      await this.send("Page.disable", {}).catch(() => void 0);
    }
  }
  /** 记录中途再加几个函数（往里追到的）。base：第一个新加的在 points 里的下标 */
  async add(points) {
    const plan = this.plan;
    return this.active && plan ? this.during(this.addTo(plan, points)) : { base: -1, points: [] };
  }
  async addTo(plan, points) {
    const base = plan.points.length, doc = this.docs;
    const take = points.slice(0, Math.max(0, POINTS_MAX - (base - this.gone.size)));
    plan.points.push(...take);
    const out = [];
    for (let j = 0; j < take.length; j++) out.push(await this.arm(base + j, take[j], doc));
    await this.noteOthers(base, doc);
    for (let j = take.length; j < points.length; j++) out.push({ ok: false, error: "记录的函数已经到上限（" + POINTS_MAX + " 个）" });
    return { base, points: out };
  }
  /**
   * 一个函数。在没有地址的脚本里、知道这段脚本是在别的脚本的哪一处 eval 出来的（见 evalSites）：也跟进以后每次新 eval 出来的那一份。
   * 这一份已经没了（执行完被回收）、下不上的，跟进设好了也算下上了
   */
  async arm(index, p, doc) {
    const from = !p.url && this.active && doc === this.docs ? this.hooks.script?.(String(p.scriptId))?.from : void 0;
    const follows = !!from && from.scriptId !== String(p.scriptId) && await this.followEval(index, p, from);
    if (!p.url && this.armLogs++ < ARM_LOGS) this.hooks.log("info", "记录加密调用：" + p.label + (follows ? " 每次重新 eval 的也跟进（在脚本 " + from.scriptId + " 第 " + (from.lineNumber + 1) + " 行 eval 出来的）" : from ? " 没能在 eval 那一处下断点，只记这一份" : " 不知道是在哪里生成的，只记这一份"));
    const got = await this.armHere(index, p, doc);
    return follows && !got.ok && this.active && doc === this.docs ? { ok: true, entry: false, ret: false } : got;
  }
  /** 记下这个函数在旧的那一份里的原文，在 eval 那一处下断点（同一处只下一个）。设好了给 true */
  async followEval(index, p, from) {
    const src = await this.rawSource(String(p.scriptId)), at = this.hooks.script?.(String(p.scriptId));
    if (!src || !this.active) return false;
    const t = { src, starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 };
    const body = scriptOffset(t, p.start), end = scriptOffset(t, p.end), fn = body >= 0 ? functionAt(src, body) : -1;
    if (fn < 0 || end <= body) return false;
    const key = from.scriptId + ":" + from.lineNumber + ":" + from.columnNumber;
    let site = this.evalSites.get(key);
    if (!site) {
      site = { from, tpl: /* @__PURE__ */ new Map() };
      this.evalSites.set(key, site);
      const r = await this.put("Debugger.setBreakpoint", { location: await this.callStart(from) }).catch(() => null);
      if (r?.breakpointId) {
        site.id = String(r.breakpointId);
        this.ebps.set(site.id, key);
      }
    }
    site.tpl.set(index, { src, fn, body, end });
    return !!site.id;
  }
  /**
   * eval 那一处要停在调用之前。scriptParsed 的调用栈给的是调用的括号那里（V8 实测：eval(code) 给的是左括号），下在那里 V8 往后挪到调用之后，
   * 停下时这一次已经 eval 完了。取同一行里它前面（含它）最后一个能停的地方：调用写在参数前面，参数里的调用都在括号后面
   */
  async callStart(from) {
    const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: 0 }, end: { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: from.columnNumber + 1 } }).catch(() => null);
    const before = (Array.isArray(got?.locations) ? got.locations : []).filter((l) => l?.lineNumber === from.lineNumber && Number(l.columnNumber ?? 0) <= from.columnNumber);
    const last = before[before.length - 1];
    return last ? { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: Number(last.columnNumber ?? 0) } : { ...from };
  }
  /** 停在 eval 那一处：设「脚本开始执行前」的断点再继续，接着要 eval 的那一份一开始执行就停下（见 onEvalEntry） */
  async onEvalSite(key, resume2, gen) {
    if (this.active && !this.instr && this.evalSites.get(key)?.tpl.size) {
      await this.read(gen, "Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: false }).catch(() => null);
      const r = await this.read(gen, "Debugger.setInstrumentationBreakpoint", { instrumentation: "beforeScriptExecution" }).catch(() => null);
      if (!r?.breakpointId) void this.send("Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }).catch(() => void 0);
      if (!r?.breakpointId && this.evalLogs++ < EVAL_LOGS) this.hooks.log("warn", "记录加密调用：停在 eval 那一处，没能设「脚本开始执行前」的断点");
      if (r?.breakpointId) {
        const id = String(r.breakpointId);
        this.instr = { id, site: key, timer: setTimeout(() => {
          if (this.instr?.id === id) {
            this.dropInstr();
            if (this.evalLogs++ < EVAL_LOGS) this.hooks.log("warn", "记录加密调用：停在 eval 那一处以后 " + EVAL_WAIT_MS / 1e3 + " 秒里没等到新 eval 出来的脚本开始执行");
          }
        }, EVAL_WAIT_MS) };
        if (this.evalLogs++ < EVAL_LOGS) this.hooks.log("info", "记录加密调用：停在 eval 那一处，等新 eval 出来的脚本开始执行");
      }
    }
    if (resume2) await this.resumeIf(gen);
  }
  dropInstr() {
    const x = this.instr;
    if (!x) return;
    this.instr = null;
    clearTimeout(x.timer);
    void this.send("Debugger.removeBreakpoint", { breakpointId: x.id }).catch(() => void 0);
    void this.send("Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }).catch(() => void 0);
  }
  /**
   * 新的一份脚本开始执行前停下了：是从记着的那一处 eval 出来的（调用它的那一帧在那里），就在里面找记着的函数、按编号下断点，再继续。
   * 找不到（内容不一样了）的不下。不是从那一处 eval 出来的（别处生成的脚本），或者里面一个记着的函数都没有（eval 的参数里又生成了别的脚本，
   * 也是在那一行；页面换了要 eval 的代码）：断点留着接着等，到时撤（见 EVAL_WAIT_MS）
   */
  async onEvalEntry(params, gen) {
    const x = this.instr;
    const site = x ? this.evalSites.get(x.site) : void 0;
    const frames = Array.isArray(params?.callFrames) ? params.callFrames : [];
    const sid = String(params?.data?.scriptId ?? frames[0]?.location?.scriptId ?? "");
    const fromSite = !!site && String(frames[1]?.location?.scriptId ?? "") === site.from.scriptId && Number(frames[1]?.location?.lineNumber) === site.from.lineNumber;
    if (!site) this.dropInstr();
    else if (!fromSite && this.evalLogs++ < EVAL_LOGS) this.hooks.log("info", "记录加密调用：新脚本 " + sid + " 开始执行前停下，不是从 eval 那一处来的（调用它的在脚本 " + String(frames[1]?.location?.scriptId ?? "-") + " 第 " + (Number(frames[1]?.location?.lineNumber ?? -1) + 1) + " 行），接着等");
    if (site && fromSite && sid && this.active) {
      const src = await this.read(gen, "Debugger.getScriptSource", { scriptId: sid }).then((r) => typeof r?.scriptSource === "string" ? r.scriptSource : null, () => null);
      const at = this.hooks.script?.(sid), doc = this.docs;
      if (!src && this.evalLogs++ < EVAL_LOGS) this.hooks.log("warn", "记录加密调用：新 eval 出来的脚本 " + sid + " 取不到源码");
      if (src) {
        const t = { starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 };
        if (![...site.tpl.values()].some((tp) => movedTo(tp.src, tp.fn, tp.body, tp.end, src) >= 0) && this.evalLogs++ < EVAL_LOGS) this.hooks.log("info", "记录加密调用：新 eval 出来的脚本 " + sid + "（" + src.length + " 个字符）里没找到记着的函数，接着等");
        const got = [], miss = [];
        for (const [index, tp] of site.tpl) {
          const p = this.plan?.points[index];
          if (!p || this.muted.has(index) || this.gone.has(index)) continue;
          const fn = movedTo(tp.src, tp.fn, tp.body, tp.end, src);
          if (fn < 0) continue;
          if (this.instr === x) this.dropInstr();
          const by = fn - tp.fn;
          this.removeBps(index);
          const r = await this.armHere(index, { ...p, scriptId: sid, hash: void 0, start: placeAt(t, tp.body + by), end: placeAt(t, tp.end + by) }, doc);
          (r.ok ? got : miss).push(p.label.replace(/（.*$/, "") + (r.ok ? "" : "（" + (r.error ?? "") + "）"));
        }
        if ((got.length || miss.length) && this.evalLogs++ < EVAL_LOGS) this.hooks.log(miss.length ? "warn" : "info", "记录加密调用：新 eval 出来的脚本 " + sid + " 里" + (got.length ? "下上了 " + got.length + " 个函数：" + got.join("、") : "") + (miss.length ? (got.length ? "；" : "") + "没下上 " + miss.join("、") : ""));
      }
    }
    await this.resumeIf(gen);
  }
  /** 一个函数：问 V8 它里面可以停的位置，第一个是入口，类型是 return 的是返回处；各下一个断点 */
  async armHere(index, p, doc) {
    const left = { ok: false, error: "下断点的时候网页换了，这个函数没有下上" }, off = { ok: false, error: "下断点的时候记录停止了" }, now = this.hooks.script?.(p.scriptId);
    if (!this.active) return off;
    if (doc !== this.docs || (p.url ? now?.url && now.url !== p.url : p.hash && now?.hash && now.hash !== p.hash)) return left;
    try {
      const s = await this.sourceOf(p.scriptId);
      if (doc !== this.docs) return left;
      const from = s ? scriptOffset(s, p.start) : -1;
      const fn = s && from >= 0 ? functionAt(s.src, from) : -1;
      const arrow = s && from >= 0 ? bareArrow(s.src, from, fn) : -1, bare = arrow >= 0;
      const ask = bare ? placeAt(s, arrow) : p.start;
      const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: p.scriptId, ...ask }, ...bare ? {} : { end: { scriptId: p.scriptId, ...p.end } }, restrictToFunction: true });
      const locs = Array.isArray(got?.locations) ? got.locations : [];
      if (!locs.length) return { ok: false, error: "这个函数里没有可以停的位置" };
      const stops = locs.filter((l2) => l2?.type !== "return");
      const first2 = s && from >= 0 && stops.length ? firstPlace(s.src, from, stops.map((l2) => scriptOffset(s, l2))) : { i: 0, sure: false, loop: false };
      const entry = stops[first2.i] ?? locs[0];
      let rets = p.kind === "core" ? [] : capReturns(locs);
      if (bare && rets.length) {
        const inner = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: p.scriptId, ...p.start }, restrictToFunction: true }).catch(() => null);
        if (inner?.locations?.length && !samePlace(inner.locations[0], locs[0])) rets = [];
      }
      const early = bare && rets.length > 0 && !await this.endsInArrow(p.scriptId, s, from, locs);
      const single = rets.some((r) => samePlace(entry, r));
      const sure = !!s && !single && first2.sure;
      const waits = !s || fn < 0 || suspends(s.src, fn) !== false;
      if (doc !== this.docs) return left;
      if (this.hasPoint(index, p, entry)) return { ok: false, error: "这个函数已经在记录了" };
      if (s && from >= 0) this.planned.set(index, { text: s, end: scriptOffset(s, p.end), fn, sid: String(p.scriptId), hash: this.hashOf(p.scriptId), entry: scriptOffset(s, entry), nth: first2.i, rets: rets.map((r) => scriptOffset(s, r)), early, body: from, loop: first2.loop, waits, gen: waits && !asyncOnly(s.src, fn), back: waits && first2.loop && comesBack(s.src, from, scriptOffset(s, entry), scriptOffset(s, p.end)) });
      const moves = (r) => bare || !!s && /\s/.test(s.src[scriptOffset(s, r)] ?? "");
      const own = sure ? rets : !p.url && p.hash ? rets.filter(moves) : [];
      const l = s && !single && rets.length ? { entry, rets: own, ins: /* @__PURE__ */ new Map(), sure, entered: false, waits, early } : null;
      if (l) this.late.set(index, l);
      const mine = { ...p, doc }, put = single ? null : this.setAt(index, mine, entry, "entry").catch(() => null);
      if (put && first2.loop) void this.settleEntry(index + " ", put);
      const at = await put;
      const here = doc === this.docs;
      if (here) for (const sid of [String(p.scriptId), ...at ?? []]) this.copies.add(sid);
      let retOk = false;
      if (!sure) {
        for (const r of rets) if (await this.setReturn(index, mine, r, early, moves(r))) retOk = true;
      }
      if (l && sure) {
        if (!at) l.sure = false;
        const ok = here ? await Promise.all((at?.length ? at : [p.scriptId]).map((sid) => this.returnsIn(index, l, sid))) : [!!at];
        if (ok.some(Boolean)) retOk = true;
      }
      if (!at && !retOk) return this.active ? { ok: false, error: "设不上断点（这个位置可能已经有断点）" } : off;
      return { ok: true, entry: !!at, ret: retOk };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
    }
  }
  /**
   * 不带大括号的箭头函数（从 from 往后看，places 是它里面从那里往后能停的地方），结尾是不是它里面的另一个：从后往前，每个 => 后面问 V8 那里是哪个函数
   * ——第一处不是它自己的，就是里面的函数；最后一处（那个函数返回的地方）和它自己返回的地方一样的，就是。里面那个函数只有返回一处的（x => x + k），
   * 和字符串里的 => 分不开，看它是不是代码
   */
  async endsInArrow(scriptId, s, from, places) {
    const own = new Set(places.map((l) => scriptOffset(s, l)));
    let end = -1;
    for (const x of own) if (x > end) end = x;
    for (let at = s.src.lastIndexOf("=>", end - 1), tries = 0; at >= from && tries < 8; at = s.src.lastIndexOf("=>", at - 1), tries++) {
      const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId, ...placeAt(s, at + 2) }, restrictToFunction: true }).catch(() => null);
      const l = (Array.isArray(got?.locations) ? got.locations : []).map((x) => scriptOffset(s, x));
      if (l.length && l[l.length - 1] === end && (!own.has(l[0]) || codeFrom(s.src, from, at))) return true;
    }
    return false;
  }
  /** CDP 给的这份脚本内容的哈希；没有给空串 */
  hashOf(scriptId) {
    return String(this.hooks.script?.(String(scriptId))?.hash ?? "");
  }
  /**
   * 别的点记的就是这个函数：入口在同一处，脚本的地址（内容、编号）和内容都一样。同样的代码 eval 了两次的，面板按脚本编号认，当成两个交过来；断点按内容下，
   * 前一个在哪一份里都停得到。再加一个，一次调用记成两行，前一个的返回处也被占走了（2026-12-16 7b 核对）
   */
  hasPoint(index, p, entry) {
    return [...this.bps.values()].some((b) => {
      const q = b.point === index || b.role !== "entry" || !samePlace(b.at, entry) ? void 0 : this.plan?.points[b.point], pl = this.planned.get(b.point);
      return !!q && !!pl && (q.scriptId === p.scriptId || (p.url ? q.url === p.url : !!p.hash && q.hash === p.hash)) && this.sameText(pl, p.scriptId);
    });
  }
  /** 这份脚本和计划时的那一份内容一样；没有哈希、手里也没有源码可比的当一样 */
  sameText(pl, scriptId) {
    if (scriptId === pl.sid) return true;
    const h = this.hashOf(scriptId);
    if (h && pl.hash) return h === pl.hash;
    const t = this.textNow(scriptId);
    return !t || t.src === pl.text.src;
  }
  /**
   * 停住的那一帧是不是记录的那个函数（2026-12-15 6d 在 Chrome 159 里核对出来的）。不是的时候：
   *  - 同一个地址、内容变了的脚本（每次加载都不一样的，写在网页里、上面的行数变了的）：断点落在了别的函数里，原来照样记成它
   *  - 函数体末尾又是一个函数的箭头函数（e => a ? f(e) : x => y），给前一个字符的位置时落在了里面那个函数里
   * 内容没变的比位置（从脚本开头数起：写在网页里的，上面的行数可能变了）；内容变了的比函数的名字和源码（sameFunction），认不出是同一个的不记。
   * 计划时没有源码、看不出函数位置的：当是。给 never 的：这个断点在内容一样的脚本里都停不到它
   */
  async ours(bp, top) {
    const index = bp.point;
    const climbed = this.climbedFn.get(index);
    if (climbed !== void 0) return !bp.early || fnPlace(top) === climbed ? "yes" : "never";
    const pl = this.planned.get(index), fl = top?.functionLocation;
    const sid = String(fl?.scriptId ?? top?.location?.scriptId ?? "");
    const scopes = Array.isArray(top?.scopeChain) ? top.scopeChain : [];
    if (!pl || !sid) return "yes";
    if (scopes.length && !scopes.some((x) => x?.type === "local")) return "no";
    if (!fl) return "yes";
    if (this.sameText(pl, sid)) {
      const at = this.hooks.script?.(sid);
      const inside = (loc) => scriptOffset(at ? { ...pl.text, line: at.startLine, column: at.startColumn } : pl.text, loc);
      if (bp.role === "entry" && inside(top.location) === pl.entry) {
        pl.fn = inside(fl);
        return "yes";
      }
      const moved = !!at && (at.startLine !== pl.text.line || at.startColumn !== pl.text.column);
      if (moved && (bp.role === "entry" || !top.returnValue)) return "no";
      if (pl.fn < 0 || !moved && !this.atEnd(bp, pl) || inside(fl) === pl.fn) return "yes";
      return moved ? "no" : "never";
    }
    if (pl.fn < 0 || pl.end < 0) return "yes";
    const key = bp.role + index + " " + frameFn(top) + (bp.role === "entry" ? " " + placeKey(top.location) : "");
    const had = this.checked.get(key);
    if (had !== void 0) return had ? "yes" : "no";
    const doc = this.docs, t = await this.sourceOf(sid);
    const a = t ? scriptOffset(t, fl) : -1;
    const b = t ? scriptOffset(t, scopes.find((x) => x?.type === "local")?.endLocation) : -1;
    const same = !t || a < 0 || b <= a || sameFunction(pl.text.src, pl.fn, pl.end, t.src, a, b) && (bp.role !== "entry" || await this.atEntry(pl, t, a, top));
    if (doc === this.docs) this.checked.set(key, same);
    return same ? "yes" : "no";
  }
  /**
   * 内容变了的脚本里，停在同一个函数上（a：它在这一份里的位置）：停的是不是计划的入口那一处。离函数开头一样远的就是；不一样的（里面的字符串长了短了）问 V8
   * 这个函数里能停的地方，看是不是同样的第几个。函数在文件里往上挪了一点，按地址下的会落在它的半中间，那时参数可能改过了
   */
  async atEntry(pl, t, a, top) {
    if (scriptOffset(t, top.location) - a === pl.entry - pl.fn) return true;
    const from = top.functionLocation;
    const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: String(from.scriptId ?? top.location?.scriptId ?? ""), lineNumber: from.lineNumber, columnNumber: from.columnNumber ?? 0 }, restrictToFunction: true }).catch(() => null);
    const stops = (Array.isArray(got?.locations) ? got.locations : []).filter((l) => l?.type !== "return");
    return !stops.length || samePlace(stops[pl.nth], top.location);
  }
  /** 返回处的断点要停在函数结束的地方：不带大括号的箭头函数（见 Late） */
  atEnd(bp, pl) {
    return bp.role === "return" && (!!bp.early || scriptOffset(pl.text, bp.at) === pl.end);
  }
  /**
   * 内容没变、却停在了别的函数里的断点：再停多少次也不是它，撤掉（见 ours）。给的是前一个字符的：函数体末尾那个函数里也有这个位置，下一次停在入口时换成
   * 它自己结束的地方再下；还不对的，不再等它返回
   */
  misplaced(bp) {
    const gone = [...this.bps.values()].filter((b) => b === bp || bp.early && b.early && b.point === bp.point);
    for (const b of gone) this.drop(b);
    const l = this.late.get(bp.point), pl = this.planned.get(bp.point);
    if (bp.early && pl) pl.early = false;
    if (!l || bp.role !== "return") return;
    if (bp.early) {
      for (const b of gone) if (b.byUrl && !l.rets.some((r) => samePlace(r, b.at))) l.rets.push(b.at);
      l.early = false;
      l.ins.clear();
      return;
    }
    l.rets = l.rets.filter((r) => !samePlace(r, bp.at));
    if (!l.rets.length) for (const k of [...l.ins.keys()]) l.ins.set(k, { done: Promise.resolve(false), asked: true });
  }
  /**
   * 断点停错了地方，不记。按编号下的，停得太频繁才不再记录它（见 tooHot）。按地址（哈希）下的，别的份里多半还是对的：
   *  - 内容一样、位置也没挪的一份里（按哈希下的返回处，V8 在每一份新的里都挪：2026-12-15 6d 核对，return 'end' 挪进了循环，一圈停一次）：撤掉，
   *    返回处改成停在入口时按编号下（见 Late）；停着的这一份、当初放对了地方的那几份现在就补上，没经过入口的那几次照样记得到
   *  - 内容变了的：返回处停错 WRONG_HITS 次，也改成停在入口时按编号下
   *  - 整份挪了位置的、入口落在别的代码里的（写在网页里的几段脚本共用网页的地址，刷新后上面多了几行，就落进另一段里）：停错 WRONG_HITS 次，按地址下的都撤掉，
   *    这份文档里每一份都按编号下（见 fill）；换了文档再按地址下一遍，位置多半又是原来的，加载当场就调用的也停得到。2026-12-16 5d 核对：落进别人的循环里，一圈停一次，原来按「太频繁」不再记录它，它自己那一份里的也丢了
   */
  async wrongStop(bp, p, top) {
    const l = this.late.get(bp.point), pl = this.planned.get(bp.point), sid = String(top.location?.scriptId ?? "");
    if (!bp.byUrl || !pl) {
      this.tooHot(bp.point, p);
      return;
    }
    const at = this.hooks.script?.(sid), same = this.sameText(pl, sid);
    const moved = !!at && (at.startLine !== pl.text.line || at.startColumn !== pl.text.column);
    if (bp.role !== "return" || !l || l.sure || same && moved) {
      if (!pl.hash || !p.url) {
        this.tooHot(bp.point, p);
        return;
      }
      bp.wrong = (bp.wrong ?? 0) + 1;
      if (bp.wrong < WRONG_HITS) return;
      for (const b of [...this.bps.values()]) if (b.point === bp.point && b.byUrl) {
        this.drop(b);
        this.strays.push(b);
      }
      await Promise.all([...this.copies].flatMap((id) => this.fill(id)));
      return;
    }
    bp.wrong = (bp.wrong ?? 0) + 1;
    if (!same && bp.wrong < WRONG_HITS) return;
    if (!l.rets.some((r) => samePlace(r, bp.at))) l.rets.push(bp.at);
    const ids = [...same ? [sid] : [], ...bp.in ?? []];
    await Promise.all([...new Set(ids)].map(async (id) => {
      l.ins.delete(id);
      return this.returnsIn(bp.point, l, id);
    }));
    this.drop(bp);
  }
  /** 撤掉一个断点 */
  drop(bp) {
    for (const [id, b] of [...this.bps]) {
      if (b === bp) this.unset(id, b);
    }
  }
  /**
   * 后台：调试器报了一份新的脚本（2026-12-16 5d 在 Chrome 里核对：写在网页里的脚本，刷新后上面多了几行，整份往下挪了，按地址下的断点还在原来的行列，
   * 落在上面那一段脚本里，或者哪里都没放上；这样的函数刷新后一次都记不到）。内容（哈希）和计划时一样，开始的位置、地址（文件名后面的 ?t= 每次不同）不一样的，
   * 照这一份的位置、按编号下：入口，和不一定先经过入口的函数的返回处（别的停在入口时再下，见 Late）。按地址下的撤掉了的（见 wrongStop），都一样的也下。
   * 同样的脚本在网页里有两份的，计划里有两份函数：一份脚本里一个函数只归其中一份。内容变了的见 fillChanged
   */
  onScript(scriptId) {
    if (!this.active || !this.planned.size) return;
    const sid = String(scriptId);
    void Promise.all(this.fill(sid));
    void this.fillChanged(sid);
  }
  /** 内容和计划时一样的一份脚本里，该有断点、还没有的函数按编号下上（见 onScript）；不是这样的脚本不管 */
  fill(sid) {
    const at = this.hooks.script?.(sid);
    if (!at?.hash) return [];
    const same = [...this.planned].filter(([i, pl]) => pl.hash === at.hash && pl.entry >= 0 && !!this.plan?.points[i]?.url);
    if (!same.length) return [];
    this.copies.add(sid);
    const out = [];
    const asPlanned = (b) => {
      const pl = this.planned.get(b.point);
      return b.role === "return" || !pl || !b.stray && scriptOffset(pl.text, b.at) === pl.entry;
    };
    const byUrl = new Set([...this.bps.values()].filter((b) => b.byUrl && asPlanned(b)).map((b) => b.point));
    const fnKey = (pl) => pl.fn + " " + pl.entry;
    const byId = new Set([...this.bps.values()].filter((b) => !b.byUrl && b.in?.[0] === sid).map((b) => b.point));
    const right = same.filter(([i, pl]) => byId.has(i) || byUrl.has(i) && at.startLine === pl.text.line && at.startColumn === pl.text.column && (at.url === void 0 || at.url === this.plan?.points[i]?.url));
    const have = new Set(right.map(([, pl]) => fnKey(pl)));
    for (const [index, pl] of same) {
      if (have.has(fnKey(pl))) continue;
      have.add(fnKey(pl));
      out.push(...this.armIn(index, pl, sid, { ...pl.text, line: at.startLine, column: at.startColumn }));
    }
    return out;
  }
  /** 这一份脚本（t）里，这个函数按编号下断点。by：在这一份里往后挪了多少个字符 */
  armIn(index, pl, sid, t, by = 0) {
    const out = [], here = { scriptId: sid, doc: this.docs };
    if (!pl.rets.includes(pl.entry)) {
      const put = this.setAt(index, here, placeAt(t, pl.entry + by), "entry").catch(() => null);
      if (pl.loop) void this.settleEntry(index + " " + sid, put);
      out.push(put);
    }
    if (!this.late.get(index)?.sure) for (const r of pl.rets) out.push(this.setReturn(index, here, placeAt(t, r + by), pl.early).catch(() => false));
    return out;
  }
  /**
   * 同一个地址、内容变了的脚本（写在网页里的，同一段里的 token 每次不一样）：函数自己的原文没变的，找到它现在的位置（见 movedTo），按编号下。2026-12-16 5d 核对：
   * V8 按原来的行列在前后找，上面又多了几行的就找不到，一百页里漏了一百多次。源码取来要一两毫秒，加载当场就调用的来不及。
   * 刷新后才多出来的一段里也可能有一样的函数，所以前后紧挨着的代码也要对得上；开始记录时的那份文档里就分不清是哪一处的不找（见 noteOthers）。找到的其实在注释、字符串里的，V8 放不到那一处，撤掉（见 setAt）
   */
  async fillChanged(sid) {
    const at = this.hooks.script?.(sid);
    if (!at?.hash || !at.url) return;
    const want = [...this.planned].filter(([i, pl]) => pl.twin === false && pl.hash !== at.hash && this.plan?.points[i]?.url === at.url);
    if (!want.length) return;
    const src = await this.rawSource(sid), now = this.hooks.script?.(sid), have = /* @__PURE__ */ new Set();
    if (!src || now?.hash !== at.hash) return;
    const t = { src, starts: lineStarts(src), line: now.startLine, column: now.startColumn };
    for (const [index, pl] of want) {
      if (!this.active || this.planned.get(index) !== pl) continue;
      const is = (b) => movedTo(pl.text.src, pl.fn, pl.body, pl.end, b);
      const fn = is(src);
      if (fn < 0 || have.has(fn) || is(pl.text.src) !== pl.fn) continue;
      have.add(fn);
      this.armIn(index, pl, sid, t, fn - pl.fn);
    }
  }
  /**
   * 刷新后要在内容变了的脚本里按原文找函数的（见 fillChanged），趁开始记录时的这份文档还在，先在同一个地址的别的脚本（写在网页里的几段）里照样找一遍：
   * 那里也找得到的（同一段模板写了几份），刷新后分不清是哪一份，不找。
   * from：从第几个函数起（记录中途加进来的）。doc：它们是在第几个网页里下的：这以后换了网页，旧的那些脚本看不到了，分不清，也不找
   */
  async noteOthers(from, doc = this.docs) {
    const list = [...this.planned].filter(([i, pl]) => i >= from && !!pl.hash && pl.fn >= 0 && !!this.plan?.points[i]?.url);
    for (const url of new Set(list.map(([i]) => this.plan.points[i].url))) {
      const there = await Promise.all((this.hooks.scriptsAt?.(url) ?? []).map(async (id) => ({ at: this.hooks.script?.(id), src: await this.rawSource(id) })));
      if (!this.active || doc !== this.docs) return;
      for (const [i, pl] of list) {
        if (this.plan?.points[i]?.url !== url || !there.length) continue;
        pl.twin = there.some(({ at, src }) => !(at?.hash === pl.hash && at.startLine === pl.text.line && at.startColumn === pl.text.column) && (src === null || movedTo(pl.text.src, pl.fn, pl.body, pl.end, src) !== -1));
      }
    }
  }
  /**
   * 一份脚本的源码；取不到给 null。2026-12-18 lark（app.js 5 MB，后台没留它的源码）：往上找到调用者时每加一批都要对着同一个地址的几份脚本看一遍（见 noteOthers），
   * 原来每次都重新取：点一次登录停了 44 次、取了 47 次源码，每次停一百多毫秒。取过的按编号、哈希和第几个网页留几份（见 RAW_KEEP_CHARS）
   */
  async rawSource(scriptId) {
    const at = this.hooks.script?.(scriptId);
    if (at?.source) return at.source;
    const key = this.docs + ":" + scriptId + ":" + (at?.hash ?? "");
    const kept = this.raws.get(key);
    if (kept !== void 0) return kept;
    try {
      const r = await this.send("Debugger.getScriptSource", { scriptId });
      const src = typeof r?.scriptSource === "string" ? r.scriptSource : null;
      if (src && src.length <= RAW_KEEP_CHARS) {
        this.raws.set(key, src);
        let total = 0;
        for (const v of this.raws.values()) total += v.length;
        for (const [k, v] of this.raws) {
          if (total <= RAW_KEEP_CHARS || this.raws.size <= 1) break;
          this.raws.delete(k);
          total -= v.length;
        }
      }
      return src;
    } catch {
      return null;
    }
  }
  /**
   * 下一个断点：有地址的按地址，eval 出来的按 CDP 的哈希（2026-12-15：同样的代码再 eval 一次也停得到；和按地址的一样，刷新后也还在），别的按脚本编号。
   * 返回放进了哪几份脚本（编号）；没下上的给 null。exact：放进别的份时不能挪的；early：给前一个字符的位置（都见 Late）。
   * p.doc：脚本编号是第几个网页里的（见 docs）。按编号下的，换了网页就不下了：那个编号可能给了别的脚本
   */
  async setAt(index, p, loc, role, how = {}) {
    const at = { lineNumber: Number(loc.lineNumber), columnNumber: Number(loc.columnNumber ?? 0) };
    const pos = how.early ? { ...at, columnNumber: at.columnNumber - 1 } : at;
    const byUrl = !!(p.url || p.hash), doc = this.docs;
    if (!byUrl && p.doc !== void 0 && p.doc !== doc) return null;
    if (!byUrl) this.dropSite(placeKey({ scriptId: p.scriptId, ...pos }));
    let r, via;
    try {
      r = byUrl ? await this.put("Debugger.setBreakpointByUrl", { ...p.url ? how.exact ? { urlRegex: exactUrl(p.url) } : { url: p.url } : { scriptHash: p.hash }, ...pos, ...this.stopWhen(index) }) : await this.put("Debugger.setBreakpoint", { location: { scriptId: p.scriptId, ...pos }, ...this.stopWhen(index) });
    } catch (e) {
      via = byUrl || role !== "return" ? void 0 : this.mateAt(index, p.scriptId, at, !!how.early);
      if (!via) throw e;
      r = { breakpointId: via };
    }
    const id = String(r?.breakpointId ?? "");
    if (!id) return null;
    if (!byUrl && doc !== this.docs) {
      if (!via) this.discard(id);
      return null;
    }
    const placed = byUrl ? Array.isArray(r.locations) ? r.locations : [] : r.actualLocation ? [{ ...r.actualLocation, scriptId: p.scriptId }] : [];
    if (this.muted.has(index) || role === "return" && (!byUrl || how.early) && placed.some((x) => String(x?.scriptId ?? "") === p.scriptId && !samePlace(x, at))) {
      if (via) return null;
      this.retire(id);
      void this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
      return null;
    }
    const there = byUrl ? placed.map((x) => String(x?.scriptId ?? "")).filter(Boolean) : [p.scriptId];
    this.bps.set(via ? via + " + " + index : id, { point: index, role, byUrl, at, ...via ? { via } : {}, ...how.early ? { early: true } : {}, ...how.exact ? { exact: true } : {}, ...how.extra ? { extra: true } : {}, ...byUrl ? { old: there } : {}, in: byUrl ? placed.filter((x) => doc === this.docs && samePlace(x, at)).map((x) => String(x?.scriptId ?? "")) : [p.scriptId] });
    return there;
  }
  /** 这个函数的断点什么时候停（见 UNLESS_REFOCUS、UNLESS_INPUT）：肯定不会停在半路的才加条件，看不出来的每次都停 */
  stopWhen(index) {
    return (this.planned.get(index)?.waits ?? this.waiting.get(index)) === false ? { condition: this.guessed(index) || this.plan?.points[index]?.far ? UNLESS_INPUT : UNLESS_REFOCUS } : {};
  }
  /**
   * V8 在同一处只让下一个按编号的断点。往上找到的调用者（见 climb）本来就是要记的函数时，返回处两边都要：一边记参数和返回值，一边告诉面板、接着往里追它调用的函数。
   * 合用先下的那一个（2026-12-16 7b 核对：不合用的话，后下的那一边一次都等不到返回）。给出它的编号；两边都不是、都是往上找到的，不合用
   */
  mateAt(index, scriptId, at, early) {
    const id = [...this.bps].find(([, b]) => !b.byUrl && !b.via && b.role === "return" && b.in?.[0] === scriptId && !!b.early === early && samePlace(b.at, at))?.[0];
    return id && this.usesOf(id).every((b) => this.climbedIdx.has(b.point) !== this.climbedIdx.has(index)) ? id : void 0;
  }
  /** 这个断点是哪几个点的（合用的不止一个，见 mateAt） */
  usesOf(id) {
    const b = this.bps.get(id);
    return b ? [b, ...[...this.bps.values()].filter((x) => x.via === id)] : [];
  }
  /** 撤掉一个点的一个断点（id：bps 里的）。合用的，别的点还要，断点留着 */
  unset(id, b) {
    this.bps.delete(id);
    if (b.via) return;
    const next = [...this.bps].find(([, x]) => x.via === id);
    if (next) {
      this.bps.delete(next[0]);
      delete next[1].via;
      this.bps.set(id, next[1]);
      return;
    }
    this.retire(id);
    void this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
  }
  /** 一个返回处的断点，下上了没有。early：先给前一个字符的位置，放到的不是返回处再照原位置下（见 Late） */
  async setReturn(index, p, r, early, exact = false, extra = false) {
    if (early && Number(r.columnNumber ?? 0) > 0 && await this.setAt(index, p, r, "return", { early, exact: true }).catch(() => null)) return true;
    return !!await this.setAt(index, p, r, "return", { exact, extra }).catch(() => null);
  }
  /** 这一份脚本里这个函数返回处的断点（Late 的 rets）下上了没有；没下过就现在下。top：正停在它的入口（那一帧） */
  async returnsIn(index, l, scriptId, top) {
    const had = l.ins.get(scriptId);
    if (had && (had.asked || !top || await had.done)) return had.done;
    if (top && [...this.bps.values()].some((b) => b.point === index && b.role === "return" && !b.byUrl && b.in?.[0] === scriptId)) return true;
    const now = { done: this.setReturns(index, l, scriptId, top), asked: !!top };
    l.ins.set(scriptId, now);
    return now.done;
  }
  async setReturns(index, l, scriptId, top) {
    const here = { scriptId, doc: this.docs };
    const put = (rets) => Promise.all(rets.map((r) => this.setReturn(index, here, r, l.early)));
    const pl = this.planned.get(index);
    let ok = top && (!samePlace(top.location, l.entry) || pl && !this.sameText(pl, scriptId)) ? [false] : await put(l.rets);
    if (top && ok.includes(false) && here.doc === this.docs) {
      const from = top.functionLocation ?? top.location;
      try {
        const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId, lineNumber: from.lineNumber, columnNumber: from.columnNumber ?? 0 }, restrictToFunction: true });
        ok = [...ok, ...await put(capReturns(Array.isArray(got?.locations) ? got.locations : []))];
      } catch {
      }
    }
    return ok.some(Boolean);
  }
  /**
   * 开始记录时下好的断点里，返回处的撤掉，等停在入口时再下（见 Late）：之后进去的每一次都先停在入口，返回时都停得到。下断点的那一刻正在执行、还没返回的
   * 停不到入口，所以返回处的先都下好，确认那些调用都执行完了再撤。确认的办法：下断点的命令 V8 会插在正在执行的代码中间处理，这一条（求一个不存在的
   * 调用帧）要等代码执行完；停着时也会处理，报的错不同。报「没有停着」就是这时没有代码在执行（Chrome 159 实测：页面一段 1.5 秒的脚本执行到一半时，
   * 下断点 2 毫秒就好，这一条等到它停下才有答复）。停在 await、yield 上的不算在执行，async 函数、生成器的这时不撤
   */
  async deferReturns() {
    const list = [...this.late].filter(([, l]) => l.sure);
    if (!list.length) return;
    for (let tries = 1; ; tries++) {
      const idle = await this.pageIdle();
      if (!this.active) return;
      if (idle) break;
      if (idle === null || tries >= 5) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    for (const [i, l] of list) if (this.late.get(i) === l && l.sure && !l.waits && !l.entered) {
      l.ins.clear();
      this.removeBps(i, "return");
    }
  }
  /** 返回 true：这次暂停是记录用的，已处理（不交给面板）。同一处还有用户自己的断点时照常交给面板，这里只读、不继续 */
  onPaused(params) {
    const gen = ++this.pauseGen;
    this.stopNo = params?.obStop;
    const mine = this.route(params, gen);
    if (mine) {
      this.since = Date.now();
      this.guard(gen);
    }
    return mine;
  }
  /** 这次暂停交给哪一段读（排进读值的队列）；返回 true：记录造成、读完放行 */
  route(params, gen) {
    if (isFirstStatementPause(params)) {
      this.queue(gen, () => this.onFirstStatement(params, gen));
      return true;
    }
    if (this.leftovers.matches(params)) {
      this.queue(gen, () => this.resumeIf(gen));
      return true;
    }
    if (this.active && noHits(params)) {
      const at = wasmPauseAt(params);
      const bp = at ? this.wasmAt.get(at) : void 0;
      if (bp) {
        this.queue(gen, () => this.handleWasm(params, [bp], true, gen));
        return true;
      }
    }
    if (params?.reason === "instrumentation") {
      this.queue(gen, () => this.onEvalEntry(params, gen));
      return true;
    }
    let hits = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    const evalHit = hits.find((h) => this.ebps.has(h));
    if (evalHit) {
      hits = hits.filter((h) => !this.ebps.has(h));
      this.queue(gen, () => this.onEvalSite(this.ebps.get(evalHit), !hits.length, gen));
      if (!hits.length) return true;
      params = { ...params, hitBreakpoints: hits };
    }
    if (hits.some((h) => h === this.over?.id || h.endsWith(":" + OVER_URL))) {
      this.queue(gen, () => this.handleOver(gen));
      return true;
    }
    const sites = [...this.sites].filter(([, x]) => x.id && hits.includes(x.id));
    const own = (h) => this.retired.has(h) || sites.some(([, x]) => x.id === h);
    const wasmHits = hits.filter((h) => this.wasmBps.has(h));
    if (wasmHits.length) {
      const foreign2 = hits.some((h) => !this.wasmBps.has(h) && !this.bps.has(h) && !this.wbps.has(h) && !own(h)), at = wasmHits.map((h) => this.wasmBps.get(h));
      this.queue(gen, () => this.handleWasm(params, at, !foreign2, gen));
      return !foreign2;
    }
    const prim = hits.filter((h) => this.pbps.has(h));
    if (prim.length) {
      const foreign2 = hits.some((h) => !this.pbps.has(h) && !own(h)), at = this.pbps.get(prim[0]);
      this.queue(gen, () => this.handlePrim(params, at, !foreign2, gen));
      return !foreign2;
    }
    const watched = hits.filter((h) => this.wbps.has(h));
    if (watched.length) {
      const foreign2 = hits.some((h) => !this.wbps.has(h) && !this.bps.has(h) && !own(h));
      const plain = hits.filter((h) => this.bps.has(h)), at = watched.map((h) => this.wbps.get(h));
      this.queue(gen, () => this.handleWatch(params, at, !foreign2 && !plain.length, gen));
      if (plain.length) this.handleHits(params, plain, !foreign2, gen);
      return !foreign2;
    }
    const ours = hits.filter((h) => this.bps.has(h));
    const gone = hits.filter((h) => !this.bps.has(h) && own(h));
    if (ours.length === 0 && gone.length === 0) return false;
    const foreign = hits.length > ours.length + gone.length;
    if (!this.active || ours.length === 0 && !sites.length) {
      if (foreign) return false;
      this.queue(gen, () => this.resumeIf(gen));
      return true;
    }
    this.handleHits(params, ours, !foreign, gen, sites.map(([k]) => k));
    return !foreign;
  }
  /** 停在记录的函数的入口、返回处（ids：哪几个断点）、调用它的那几处（sites）：排队去读。断点到轮到它的时候才取：前一次停下时可能撤了、换了 */
  handleHits(params, ids, resume2, gen, sites = []) {
    let hit = [];
    this.queue(gen, () => this.handle(params, hit = ids.flatMap((h) => this.usesOf(h)), resume2, gen, sites), () => this.unseen(params, hit, gen));
  }
  /** 继续运行：这次暂停之后又停过（页面跳转时旧的暂停已经被浏览器结束了）就不发，免得把新的那次暂停放走 */
  async resumeIf(gen) {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.goesOn(gen);
    try {
      await this.hooks.quiet("Debugger.resume", this.stopNo);
    } catch {
    }
  }
  /** 这次暂停是旧网页的（见 docs），或者拖得太久、后面的已经在读了（见 bounded）：什么都不再往记着的里面写 */
  past(gen) {
    return gen <= this.lastGen || this.stuck.get(gen) === "left";
  }
  /** 排进读值的队列。轮到的时候网页已经换了的，不读：它已经结束了，编号、对象都是旧网页的。left：读它的那一段不等了的时候做什么（见 bounded） */
  queue(gen, read, left) {
    this.busy = this.busy.then(() => this.past(gen) ? void 0 : this.bounded(read, gen, left));
  }
  /** 这次暂停已经结束了：用户点了继续、到时先放行了（见 rescue）、网页换了；后一次已经到了（暂停有编号的，见 cdp-client 的 obStop：一次只停一处） */
  ended(gen) {
    return gen <= this.resumedGen || gen < this.pauseGen && this.stopNo !== void 0;
  }
  /**
   * 停着的时候读值（gen：第几次暂停）。这次暂停结束以后才答复的不要，已经结束了的不再问：页面接着执行，里面可能改过了；求值的更不能要，V8 只认是第几层
   * （callFrameId 里没有是哪一次暂停，2026-12-16 7b 实测），晚到的在后一次暂停的那一帧里求，求出来的是别的调用的。拖得太久的不再等（见 bounded）。
   * 没读到的记在 missed 里，写那一行的地方照它说明。snap：读的是停下那一刻各层变量的拷贝（scopeChain 里的对象），结束以后读到的也还是那时的
   */
  async read(gen, method, params, snap = false) {
    const over = () => this.stuck.has(gen) || !snap && this.ended(gen);
    if (!over()) {
      try {
        const r = await Promise.race([this.send(method, params), ...this.cut ? [this.cut] : []]);
        if (!over()) return r;
      } catch (e) {
        if (!this.ended(gen)) throw e;
      }
    }
    this.missed.add(gen);
    throw new Error(CUT);
  }
  guard(gen) {
    this.unguard();
    this.guardTimer = setTimeout(() => {
      this.guardTimer = null;
      this.rescue(gen);
    }, PAUSE_GUARD_MS);
  }
  unguard() {
    if (this.guardTimer) {
      clearTimeout(this.guardTimer);
      this.guardTimer = null;
    }
  }
  /**
   * 页面被别人继续了（用户在 DevTools 里按了继续、页面跳转结束了暂停）。记录自己发的继续报不到这里：cdp-client 发之前先记下要吞掉的那一次
   * Debugger.resumed（swallowResumed），发失败了再减回去。这次暂停算放行过了：读完、到时都不再发「继续」，免得落到下一次暂停上
   * （用户的断点、新文档最前面那次；2026-12-15 7b 复核）。只会标记当前这次：Debugger.resumed 总是先于下一次 Debugger.paused 到达
   */
  onResumed() {
    this.goesOn(this.pauseGen);
  }
  /** 第 gen 次停下到此为止：停着的这一段不算页面自己运行的时间（读它的可能更晚才完，见 rescue）。停在用户的断点上、交给面板的，用户看多久都算在里面，不因此说哪个函数太频繁 */
  goesOn(gen) {
    this.resumedGen = gen;
    this.unguard();
    if (this.since) this.pausedTotal += Date.now() - this.since;
    this.since = 0;
  }
  /** 页面自己运行到什么时候了（毫秒；停着的时候是停下那一刻），看「太频繁」用 */
  pageTime() {
    return (this.since || Date.now()) - this.pausedTotal;
  }
  /** 到时还没放行（见 PAUSE_GUARD_MS）：先放行，读到一半的那一次记到哪算哪（之后的读取在已经继续的页面上出错，不记） */
  rescue(gen) {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.goesOn(gen);
    this.rescued++;
    if (this.rescued <= 3 || this.rescued % 20 === 0) this.hooks.log("warn", "记录加密调用：读一次调用用了 " + PAUSE_GUARD_MS / 1e3 + " 秒还没读完，先让页面继续（这一次记到哪算哪；第 " + this.rescued + " 次）");
    void this.hooks.quiet("Debugger.resume", this.stopNo).catch(() => void 0);
  }
  /**
   * 放掉读值时留下的对象（GROUP）。只有最新那次暂停的读取放：读得慢的那一次被 bounded 放过以后才读完，这时后一次暂停的读取可能正拿着
   * 同一组里的对象读参数、局部变量，放掉了那边就读不到（2026-12-15 7b 复核）。最新的那次读完时一起放；停止记录时也放
   */
  releaseGroup(gen) {
    if (gen !== this.pauseGen) return;
    void this.send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => void 0);
  }
  /**
   * 读值的队列里的一项最多等 CHAIN_MAX_MS：卡住的那一次不挡住后面的暂停（它自己到时也会被放行，见 rescue）。到时还没答复的读取都不再等（见 read），它马上收尾，
   * 后面的才开始读——那一行总在它返回以前就记着。2026-12-16 5d 核对：原来不等它收尾就往下读，读一次要 3 秒的，那一行来晚了，领走了同一处下一次调用的返回值。
   * 收尾时下断点的命令也迟迟不答复的，再等 WRAP_UP_MS 就不等了（left）：它以后什么都不再写（见 past）。它停在的那一处没记上，以后停到的不一定是刚进去（见 settleEntry）。
   * 停在用户自己的断点上、还没点继续的，后面没有别的在等，不急。gen：第几次暂停；0：不是停下时的（新报上来的 WASM 模块下断点）
   */
  bounded(read, gen = 0, left) {
    return new Promise((resolve) => {
      let t, cut = () => void 0;
      this.cut = new Promise((_, no) => {
        cut = () => no(new Error(CUT));
      });
      this.cut.catch(() => void 0);
      const leave = () => {
        this.stuck.set(gen, "left");
        if (gen > this.lastGen) {
          this.skipped = true;
          for (const c of this.loops) c.loose = true;
          for (const [i, pl] of this.planned) if (pl.loop) void this.settleEntry(i + " ", Promise.resolve());
          left?.();
        }
        resolve();
      };
      const late = () => {
        if (!gen) {
          resolve();
          return;
        }
        if (this.active && !this.ended(gen)) {
          t = setTimeout(late, WRAP_UP_MS);
          return;
        }
        this.stuck.set(gen, "cut");
        cut();
        t = setTimeout(leave, WRAP_UP_MS);
      };
      t = setTimeout(late, CHAIN_MAX_MS);
      const done = () => {
        clearTimeout(t);
        this.stuck.delete(gen);
        this.missed.delete(gen);
        resolve();
      };
      read().then(done, done);
    });
  }
  /** 页面的一段代码刚执行完，下一段还没开始（见 afterTask）：撤着的入口趁这时下回来 */
  async handleOver(gen) {
    try {
      if (this.active) await this.loopsOver([], [], true, gen);
    } finally {
      await this.resumeIf(gen);
      this.noteNoise([]);
    }
  }
  /** sites：停在了哪几处调用的地方（见 LoopCall） */
  async handle(params, hit, resume2, gen, sites = []) {
    const plan = this.plan;
    const guessed = /* @__PURE__ */ new Set();
    let depth = 0;
    let deep = false;
    const ended = [];
    const done = /* @__PURE__ */ new Set();
    const later = [];
    let kept;
    try {
      const top = params.callFrames?.[0];
      if (!plan || !top) return;
      const stack = Array.isArray(params.callFrames) ? params.callFrames : [];
      depth = stack.length;
      deep = depth >= DEEP_FRAMES;
      if (this.loops.length || sites.length) await this.loopsOver(stack, sites, true, gen);
      const early = (b) => b.role === "entry" ? 2 : this.climbedIdx.has(b.point) ? 1 : 0;
      for (const bp of [...hit, ...this.ownReturn(hit, stack)].sort((a, b) => early(a) - early(b))) {
        const p = plan.points[bp.point];
        if (!p || this.muted.has(bp.point) || done.has(bp.role + bp.point)) continue;
        if (bp.extra && !top.returnValue) {
          this.spare(bp.point);
          continue;
        }
        if (!bp.extra && (p.kind === "shape" || p.kind === "traced")) guessed.add(bp.point);
        const mine = bp.role === "return" && !top.returnValue && bp.at && !samePlace(top.location, bp.at) ? "no" : await this.ours(bp, top);
        if (this.past(gen)) return;
        if (mine !== "yes") {
          if (mine === "never") this.misplaced(bp);
          else await this.wrongStop(bp, p, top);
          continue;
        }
        done.add(bp.role + bp.point);
        if (bp.role === "entry") {
          if (bp.byUrl) (bp.right ??= /* @__PURE__ */ new Set()).add(String(top.location?.scriptId ?? ""));
          const l0 = this.late.get(bp.point);
          if (l0) l0.entered = true;
          const armed = !!l0 && await this.returnsIn(bp.point, l0, String(top.location?.scriptId ?? ""), top);
          if (this.past(gen)) return;
          const at = { depth: stack.length, fn: frameFn(top), below: callersOf(stack), gen };
          const loop = this.planned.get(bp.point)?.loop ? this.planned.get(bp.point) : void 0;
          let call;
          if (loop) {
            const here = placeOf(top.location), seen = this.entered.get(bp.point) ?? /* @__PURE__ */ new Map();
            const sid = here.scriptId, keys = [bp.point + " ", bp.point + " " + sid];
            if (!this.skipped && hit.some((b) => b.point === bp.point && b.role === "entry" && b.byUrl && !b.old?.includes(sid))) for (const k of keys) this.blind.get(k)?.add(sid);
            const unknown = keys.filter((k) => this.blind.has(k) && !this.blind.get(k).has(sid) && this.blind.delete(k)).length > 0;
            if (this.again(bp.point, at, stack, params.asyncStackTrace?.description)) {
              if ((this.once.has(bp.point) || this.manyRounds(bp.point)) && !(loop.back && this.tooHot(bp.point, p))) await this.entryOff(bp.point, top);
              continue;
            }
            call = this.loopIn(bp.point, at, stack);
            this.entered.set(bp.point, seen.set(here.scriptId, { ...here, fn: at.fn }));
            const c = call;
            later.push((this.once.has(bp.point) ? this.entryOff(bp.point, top) : Promise.all([this.afterTask(top), this.keepSites()])).then(() => {
              c.loose = this.ended(gen);
            }));
            if (unknown) {
              call.unknown = true;
              this.running(bp.point, stack);
              continue;
            }
          }
          if (p.kind === "core" && this.insideRecorded(bp.point, p, stack)) continue;
          if (p.kind === "shape" && this.insideKnown(bp.point, p, stack, true)) {
            this.doubt.add(bp.point);
            this.older(bp.point, stack, gen);
            continue;
          }
          const hasReturn = armed || !l0?.sure && [...this.bps.values()].some((b) => b.point === bp.point && b.role === "return");
          if (this.tooHot(bp.point, p)) continue;
          if (p.kind === "shape" && !deep) await this.climb(params, bp.point, gen);
          const lazy = hasReturn && this.lazy(bp.point, p);
          const row = lazy ? await this.bareRow(params, bp.point, p, gen) : await this.readEntry(params, bp.point, p, gen);
          if (row.partial) row.late = false;
          if (this.mayGoOn(bp.point, stack, params.asyncStackTrace?.description)) {
            row.unseen = true;
            if (!lazy) {
              this.settled(bp.point, row, "可能是停在半路、接着执行的一次");
              delete row.late;
            }
          }
          if (!hasReturn) await this.resolveCallees(top, bp.point, p, gen);
          if (hasReturn && this.past(gen)) {
            this.noReturn(row);
            if (this.stuck.has(gen)) row.note = CUT + "，返回值没有记";
            this.push(row);
            return;
          }
          if (hasReturn) {
            const l = this.open.get(bp.point) ?? [];
            l.push(row);
            this.openAt.set(row, at);
            if (l.length > 64) {
              this.push(l.shift());
              this.doubt.add(bp.point);
            }
            this.open.set(bp.point, l);
            if (call) call.row = row;
            if (p.prims && !deep && this.primsWanted()) {
              this.primOpen.push({ fn: frameFn(top), row });
              if (this.primOpen.length === 1) {
                await this.armPrims(top.callFrameId, gen);
                this.primArmedAt = this.pbps.size ? Date.now() : 0;
              }
            }
          } else this.push(row);
        } else {
          if (this.nests.get(bp.point)?.key === "fn:" + frameFn(top)) ended.push(bp.point);
          const by = params.asyncStackTrace?.description, value = await this.settledValue(top.returnValue, gen), back = value ? { ...top, returnValue: value } : top;
          if (this.past(gen)) return;
          const found = this.climbedIdx.has(bp.point);
          if (found && kept) {
            if (this.tooHot(bp.point, p, bp.extra)) continue;
            const long = sizeOf(top.returnValue) > LAZY_MAX_BYTES;
            if (kept.worth && !long) await this.resolveCallees(top, bp.point, p, gen);
            this.dulled(bp.point, p, long ? void 0 : kept.row, gen, bp.extra);
            continue;
          }
          const pl = this.planned.get(bp.point), call = this.loops.find((c) => c.index === bp.point && !c.away && this.frameOf(c.at, stack) === 0);
          const straight = !!pl?.waits && !pl.gen && (stack.length > 1 || isFresh(by));
          const own = call && !(call.unknown && pl?.waits && !straight) && (!pl?.gen || this.siteOk(call)) && !(value && pl?.waits && !pl.gen && !this.surely(call, stack, by)) ? call : void 0;
          const left = own ? this.takeRow(bp.point, own.row) : this.takeOpen(bp.point, top, stack, straight);
          let row = Array.isArray(left) ? void 0 : left, skip = false, made = false, unseen = false;
          if (Array.isArray(left)) {
            const now = await this.readEntry(params, bp.point, p, gen);
            if (this.past(gen)) return;
            const is = this.sameArgs(bp.point, left, now, stack, !!value, straight);
            if (is) row = is;
            else if (is === null || back.returnValue?.subtype !== "promise") {
              row = pl || value ? this.settled(bp.point, now, is === null ? void 0 : "分不清是哪一次调用返回的") : now;
              made = true;
              unseen = is === null;
            } else skip = true;
          } else if (row && own && !pl?.waits && !this.lazyRows.has(row) && this.mayBeOther(own)) {
            const had = row, now = await this.readEntry(params, bp.point, p, gen);
            if (this.past(gen)) {
              this.push(this.noReturn(had));
              return;
            }
            if (this.differs(bp.point, had, now)) await this.threw(had);
            else {
              now.seq = had.seq;
              now.time = had.time;
              for (const x of this.primOpen) if (x.row === had) x.row = now;
            }
            row = this.atReturn(bp.point, now);
          }
          if (pl?.loop) {
            const over = own || !row || !call?.row || call.row === row ? call : void 0;
            if (call && !over) call.away = true;
            this.loops = this.loops.filter((c) => c !== over && (!row || c.row !== row));
            if (!call && this.once.has(bp.point)) this.calledFrom(bp.point, stack);
            later.push(this.entryOn(bp.point, stack.slice(1), false, gen).then(() => this.keepSites()));
          }
          if (skip) {
            kept = { worth: false };
            continue;
          }
          if (!row) {
            if (p.kind === "shape" && this.insideKnown(bp.point, p, stack, false)) continue;
            if (this.tooHot(bp.point, p, bp.extra)) continue;
            if (p.kind === "shape" && !deep) await this.climb(params, bp.point, gen);
            row = this.lazy(bp.point, p) ? await this.bareRow(params, bp.point, p, gen) : await this.readEntry(params, bp.point, p, gen);
            made = unseen = true;
            if (!this.lazyRows.has(row) && !pl?.rets.includes(pl.entry)) {
              if (pl?.waits) this.settled(bp.point, row);
              else this.atReturn(bp.point, row);
            }
          }
          const waits = this.mayWait(bp.point, top) !== false, twin = found || waits && !made ? void 0 : this.foundOpen(top, stack);
          if (twin && !made) this.push(this.noReturn(twin));
          else if (twin) {
            row.up = true;
            if (!waits) row.in = twin.in;
          }
          if (value) row.awaited = true;
          const yields = pl?.gen ?? true;
          if (this.mayWait(bp.point, top) && (yields || stack.length === 1)) {
            row.waits = yields ? "gen" : "async";
            if (unseen) row.unseen = true;
          }
          await this.readReturn(back, row, gen);
          const worth = this.worthReading(back, row);
          if (bp.extra && made && !worth) {
            this.spare(bp.point);
            continue;
          }
          if (this.lazyRows.has(row)) {
            this.lazyRows.delete(row);
            if (worth) await this.readAtReturn(top, row, gen, !made || row.in === twin?.in);
          }
          if (p.prims) {
            const k = this.primOpen.findIndex((x) => x.row === row);
            if (k >= 0) this.primOpen.splice(k, 1);
            if (!this.primOpen.length) {
              this.notePrimSpan();
              await this.disarmPrims();
            }
          }
          if (worth || !found) await this.resolveCallees(top, bp.point, p, gen);
          this.push(row);
          if (!found) kept = { row, worth };
          this.dulled(bp.point, p, row, gen, bp.extra);
        }
      }
    } catch (e) {
      for (const b of hit) this.doubt.add(b.point);
      this.unseen(params, hit, gen, "读这次调用时出错");
      this.hooks.log("warn", "记录加密调用：读这次调用时出错：" + String(e?.message ?? e).slice(0, 160));
    } finally {
      await Promise.all(later);
      if (resume2 && deep) {
        for (const b of hit) if (b.extra) this.dropExtra(b.point);
      }
      if (resume2 && deep) this.noteDeep(hit.filter((b) => !b.extra && done.has(b.role + b.point)).map((b) => b.point), depth);
      if (resume2) await this.resumeIf(gen);
      for (const i of ended) void this.dropOnce(i);
      this.releaseGroup(gen);
      if (resume2 && guessed.size) this.watchStall([...guessed]);
      if (resume2) this.noteNoise(hit.filter((b) => !b.extra).map((b) => b.point));
      if (resume2) this.checkHeap();
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop("到了条数上限（" + plan.maxRows + " 条）");
    }
  }
  /**
   * 页面是不是卡在一段长脚本里、记录的断点在里面一再停下（见 STALL_MS 前的说明）。停在猜的函数上、继续运行以后调用：
   * 没有在途的探测就发一个；有的话记下这次停在了哪几个函数上，探测发出 STALL_MS 还没答复、又停了 STALL_PAUSES 次以上时，
   * 撤掉这期间停了 STALL_POINT_HITS 次以上的。页面执行完那段脚本时探测答复，下一次停下时重新开始数
   */
  watchStall(points) {
    if (!this.active) return;
    const now = Date.now();
    if (!this.probe) {
      this.sendProbe(now);
      return;
    }
    this.stallPauses++;
    for (const i of points) this.stallHits.set(i, (this.stallHits.get(i) ?? 0) + 1);
    if (now - this.probe.sent < STALL_MS || this.stallPauses < STALL_PAUSES) return;
    const sec = ((now - this.probe.sent) / 1e3).toFixed(1);
    const off = [...this.stallHits].filter(([i, n]) => n >= STALL_POINT_HITS && !this.muted.has(i)).map(([i]) => i);
    this.probe = null;
    this.stallPauses = 0;
    this.stallHits.clear();
    for (const i of off) {
      this.unarm(i, "hot");
      this.hooks.log("info", "记录加密调用：" + (this.plan?.points[i]?.label ?? "函数") + " 在页面一段 " + sec + " 秒还没执行完的脚本里一再停下，不再记录它，免得拖住页面");
    }
  }
  /** 停在记录的函数上、继续运行以后：数这段时间里停了几次，猜的函数停得太多就撤掉（见 NOISE_WINDOW_MS 前的说明） */
  noteNoise(points) {
    const plan = this.plan;
    if (!this.active || !plan) return;
    const now = Date.now();
    this.pauseTimes.push(now);
    while (this.pauseTimes.length && now - this.pauseTimes[0] > NOISE_WINDOW_MS) this.pauseTimes.shift();
    const recent = (i) => (this.noise.get(i) ?? []).filter((t) => now - t <= NOISE_WINDOW_MS);
    for (const i of new Set(points)) {
      if (!this.guessed(i) || this.muted.has(i)) continue;
      const l = recent(i);
      l.push(now);
      this.noise.set(i, l);
      if (l.length < NOISE_HITS) continue;
      this.noise.delete(i);
      this.unarm(i, "hot");
      this.hooks.log("info", "记录加密调用：" + plan.points[i].label + " " + NOISE_WINDOW_MS / 1e3 + " 秒里停了 " + l.length + " 次（页面一直在调用它，多半是广告、上报之类的代码），不再记录它，免得拖慢页面");
    }
    this.noteScriptNoise(points, now);
    const total = this.pauseTimes.length;
    if (total < PAUSE_BUDGET) return;
    const off = [];
    for (const i of [...this.noise.keys()]) {
      const l = recent(i);
      if (!l.length || this.muted.has(i)) {
        this.noise.delete(i);
        continue;
      }
      this.noise.set(i, l);
      if (l.length >= BUDGET_MIN_HITS) off.push([i, l.length]);
    }
    if (!off.length) return;
    off.sort((a, b) => b[1] - a[1]);
    for (const [i] of off) {
      this.noise.delete(i);
      this.unarm(i, "hot");
    }
    this.hooks.log("info", "记录加密调用：" + NOISE_WINDOW_MS / 1e3 + " 秒里停了 " + total + " 次，停得太密，撤掉这段时间里停了 " + BUDGET_MIN_HITS + " 次以上的 " + off.length + " 个猜的函数（" + off.slice(0, 3).map(([i, n]) => plan.points[i].label + " " + n + " 次").join("、") + (off.length > 3 ? " 等" : "") + "），免得拖慢页面");
  }
  /** 停在猜的函数上、继续运行以后（见 SCRIPT_NOISE_TASKS）：按脚本数，一直在跑的脚本里猜的函数都撤掉 */
  noteScriptNoise(points, now) {
    const plan = this.plan;
    if (!this.active || !plan) return;
    const task = this.probe ? this.probe.gen : -1 - ++this.looseTasks;
    let seedOwn = null;
    for (const i of new Set(points)) {
      if (!this.guessed(i) || this.muted.has(i)) continue;
      const k = scriptKeyOf(plan.points[i]);
      seedOwn ??= new Set(plan.points.slice(0, this.initial).filter((p) => p.kind === "traced").map(scriptKeyOf));
      if (seedOwn.has(k)) continue;
      if (this.noisyScripts.has(k)) {
        this.unarm(i, "hot");
        continue;
      }
      const l = (this.scriptNoise.get(k) ?? []).filter((x) => now - x.t <= SCRIPT_NOISE_MS);
      l.push({ t: now, task, i });
      this.scriptNoise.set(k, l);
      const fns = [...new Set(l.map((x) => x.i))].filter((j) => !this.muted.has(j));
      const tasks = new Set(l.map((x) => x.task)).size;
      const spread = tasks >= SCRIPT_NOISE_TASKS && fns.length >= SCRIPT_NOISE_FNS;
      const batch = tasks >= SCRIPT_BATCH_TASKS && l.length >= tasks * SCRIPT_BATCH_PER_TASK && fns.length >= SCRIPT_BATCH_FNS;
      if (l.length < SCRIPT_NOISE_HITS || !spread && !batch) continue;
      this.noisyScripts.add(k);
      this.scriptNoise.delete(k);
      for (const j of fns) this.unarm(j, "hot");
      this.hooks.log("info", "记录加密调用：" + scriptNameOf(plan.points[i]) + " 里猜的 " + fns.length + " 个函数 " + SCRIPT_NOISE_MS / 1e3 + " 秒里在 " + new Set(l.map((x) => x.task)).size + " 段不同的脚本执行里一共停了 " + l.length + " 次（这个脚本一直在跑：鼠标、键盘事件，定时器里都在调用，多半是安全、上报之类的代码），不再记录它们；这个脚本里别的猜的函数停一次就撤，免得拖慢页面");
    }
  }
  /**
   * 停在深处（调用栈 DEEP_FRAMES 层以上）、继续运行之前调用（见 DEEP_FRAMES 前的说明）：猜的函数这一次读完就撤掉。
   * 进了还没返回的那几次照样交给面板（入口读到的参数不丢），记成没等到返回
   */
  noteDeep(points, depth) {
    const plan = this.plan;
    if (!this.active || !plan) return;
    for (const i of new Set(points)) {
      if (this.muted.has(i) || !this.guessed(i)) continue;
      this.muteNow(i, "deep");
      this.hooks.log("info", "记录加密调用：" + plan.points[i].label + " 在 " + depth + " 层深的调用里停下：调用栈越深，页面每停一次等得越久、占的内存越多，读完这一次就不再记录它");
    }
  }
  /** 撤掉一个函数（见 noteDeep、onHeap；面板按 why 说为什么不再记录）：进了还没返回的那几次照样交给面板（入口读到的参数不丢），记成没等到返回；它进去时盯上的浏览器自带函数放掉 */
  muteNow(i, why) {
    const rows = this.open.get(i) ?? [];
    for (const row of rows) this.push(this.noReturn(row));
    if (this.primOpen.some((x) => rows.includes(x.row))) {
      this.primOpen = this.primOpen.filter((x) => !rows.includes(x.row));
      if (!this.primOpen.length) void this.disarmPrims();
    }
    this.unarm(i, why);
  }
  /** 写字段的函数进去时要不要盯浏览器自带的函数：外面一层进去时已经盯上的照样记；没在盯的，这份文档里盯的那一次太慢（见 PRIM_SLOW_MS）或页面的堆涨多了（见 onHeap）就不再盯 */
  primsWanted() {
    if (this.primsOff) return false;
    return this.primOpen.length > 0 || !this.primsSlow;
  }
  /** 盯着浏览器自带函数的那一次写字段的调用返回了（见 PRIM_SLOW_MS）：从进去到返回用了 PRIM_SLOW_MS 以上，这份文档里之后的调用不再盯 */
  notePrimSpan() {
    const at = this.primArmedAt;
    this.primArmedAt = 0;
    if (!at || this.primsSlow) return;
    const ms = Date.now() - at;
    if (ms < PRIM_SLOW_MS) return;
    this.primsSlow = true;
    this.hooks.log("info", "记录加密调用：写字段的函数这一次盯着它调用的浏览器自带函数，从进去到返回用了 " + (ms / 1e3).toFixed(1) + " 秒（它每调用一次浏览器自带的函数，页面都要停一下），这个页面里之后的调用不再盯；刷新页面后重新盯");
  }
  /** 停下、继续运行以后：隔 HEAP_CHECK_MS 看一次页面的堆（见 HEAP_SOFT_MB 前的说明） */
  checkHeap() {
    if (!this.active || this.heapVia === null) return;
    const now = Date.now();
    if (now - this.heapAt < HEAP_CHECK_MS) return;
    this.heapAt = now;
    void (async () => {
      try {
        if (this.heapVia === void 0) {
          await this.send("Performance.enable", {});
          if (!this.active) {
            await this.send("Performance.disable", {}).catch(() => void 0);
            return;
          }
          this.heapVia = "on";
        }
        const r = await this.send("Performance.getMetrics", {});
        const m = (Array.isArray(r?.metrics) ? r.metrics : []).find((x) => x?.name === "JSHeapUsedSize");
        if (m) this.onHeap(Number(m.value) / 2 ** 20);
        else this.heapVia = void 0;
      } catch {
        this.heapVia = null;
      }
    })();
  }
  onHeap(mb) {
    const plan = this.plan;
    if (!this.active || !plan || !(mb > 0)) return;
    if (this.heapMin === null || mb < this.heapMin) this.heapMin = mb;
    const grown = Math.round(mb - this.heapMin);
    this.heapHard = grown >= HEAP_HARD_MB ? this.heapHard + 1 : 0;
    if (this.heapHard >= 2) {
      void this.stop("页面的内存比这个页面记录期间最少的时候多了 " + grown + " MB，再记下去页面可能崩溃，先停止记录（记到的照样在）");
      return;
    }
    this.heapOver = grown >= HEAP_SOFT_MB ? this.heapOver + 1 : 0;
    if (this.heapOver < 2 || this.heapSoft) return;
    this.heapSoft = true;
    this.primsOff = true;
    if (this.primOpen.length || this.pbps.size) void this.disarmPrims();
    let n = 0;
    for (let i = 0; i < plan.points.length; i++) if (this.guessed(i) && !this.muted.has(i)) {
      this.muteNow(i, "heap");
      n++;
    }
    this.hooks.log("warn", "记录加密调用：页面的内存比这个页面记录期间最少的时候多了 " + grown + " MB：" + (n ? "撤掉 " + n + " 个猜的函数，" : "") + "不再盯浏览器自带的函数，只记写字段的函数和认出的加密函数；多到 " + HEAP_HARD_MB + " MB 就停止记录");
  }
  /** 猜的函数：按写法挑出的，和记录中途加进来的（往上找到的调用者、往里追到的函数）。认出的加密函数、写字段的函数不算 */
  guessed(i) {
    const p = this.plan?.points[i];
    return !!p && (p.kind === "shape" || p.kind === "traced" && i >= this.initial);
  }
  sendProbe(now) {
    const gen = ++this.probeGen;
    this.probe = { sent: now, gen };
    this.stallPauses = 0;
    this.stallHits.clear();
    const done = () => {
      if (this.probe?.gen === gen) this.probe = null;
    };
    void this.send("Runtime.evaluate", { expression: PROBE_EXPR, awaitPromise: true, returnByValue: true, silent: true }).then(done, done);
  }
  /**
   * 2026-12-14 DeepSeek 验收 G（网易云音乐点 params 后页面停住）：按写法挑出的函数在认出的加密函数（CryptoJS 的加密入口、名字像加密的）
   * 里面被调用——AES 的轮函数、密钥扩展、分块处理都挑得出来，外面那次加密调用已经记了参数和返回值。原来每次照样停下读两帧的变量，
   * 轮函数的局部变量里是五张 256 项的表、整段明文，一次加密停十几回、每回几百毫秒。和算法内部的函数一样：不读；count 时算一次，
   * 连着 NESTED_HITS 次就撤掉。外面是按写法挑出的、往里追的函数时照样读（它们可能不返回值，值只在里面那层的返回里）
   */
  insideKnown(index, p, stack, count) {
    const now = Date.now();
    let inside = false;
    for (const [k, l] of this.open) {
      const kind = this.plan?.points[k]?.kind;
      if (kind !== "helper" && kind !== "named") continue;
      if (l.some((r) => now - r.time < OPEN_MAX_MS && this.stillRunning(r, stack))) {
        inside = true;
        break;
      }
    }
    if (!inside || !count) return inside;
    const n = (this.nested.get(index) ?? 0) + 1;
    this.nested.set(index, n);
    if (n >= NESTED_HITS) {
      this.unarm(index, "nested");
      this.hooks.log("info", "记录加密调用：" + p.label + " 是认出的加密函数内部调用的（外面那一层已经记了参数和返回值），不再单独记录它");
    }
    return true;
  }
  /**
   * 停在 WASM 导出函数的入口：页面脚本调用的才记（WASM 里面互相调用的不记），读参数，等它返回；
   * 停在出口：对上同一次调用（同一个函数、调用栈一样深），读表达式栈顶的返回值
   */
  async handleWasm(params, hit, resume2, gen) {
    try {
      const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
      const top = frames[0];
      if (!this.active || !top) return;
      for (const b of hit) {
        const f = this.wasmFns[b.fn];
        if (!f || f.muted) continue;
        if (b.role !== "exit") {
          for (const o of this.wasmOpen.filter((x) => x.fn === b.fn && x.depth >= frames.length)) {
            o.row.note = "没等到返回";
            this.push(o.row);
          }
          this.wasmOpen = this.wasmOpen.filter((x) => x.fn !== b.fn || x.depth < frames.length);
          if (isWasmFrame(frames[1]) || this.wasmTooHot(b.fn)) continue;
          const t0 = Date.now();
          const row = { seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: f.label, kind: "wasm", what: "wasm", frames: frames.slice(0, 12).map(frameOf), args: [], ...this.underOf(frames, []) };
          if (row.frames[0] && !row.frames[0].url) row.frames[0].url = f.url;
          const ask = (m, q) => this.read(gen, m, q, true);
          const vals = await wasmParams(ask, top, f.params).catch(() => []);
          if (this.missed.has(gen)) row.partial = CUT + "，参数没有记全";
          vals.forEach((v, i) => {
            if (v) row.args.push({ name: "参数 " + (i + 1), frame: 0, s: v.text, at: i });
          });
          row.read = 1;
          row.paused = Date.now() - t0;
          if (b.role === "both") {
            row.out = ++this.tick;
            this.push(row);
            continue;
          }
          if (this.past(gen)) {
            row.note = "没等到返回";
            this.push(row);
            return;
          }
          this.wasmOpen.push({ fn: b.fn, depth: frames.length, row });
          if (this.wasmOpen.length > 64) {
            const o = this.wasmOpen.shift();
            o.row.note = "没等到返回";
            this.push(o.row);
          }
        } else {
          let k = -1;
          for (let i = this.wasmOpen.length - 1; i >= 0; i--) if (this.wasmOpen[i].fn === b.fn && this.wasmOpen[i].depth === frames.length) {
            k = i;
            break;
          }
          if (k < 0) continue;
          const [o] = this.wasmOpen.splice(k, 1);
          const t0 = Date.now();
          const vals = await wasmStackTop((m, q) => this.read(gen, m, q, true), top, f.results).catch(() => []);
          o.row.out = ++this.tick;
          const v = vals[0];
          if (v) o.row.ret = { s: v.text };
          else o.row.note = this.missed.has(gen) ? CUT + "，返回值没有记" : "没读到返回值";
          const mem = await this.wasmTokens(top, f, (m, q) => this.read(gen, m, q)).catch(() => null);
          if (mem?.length) o.row.mem = mem;
          o.row.paused = (o.row.paused ?? 0) + Date.now() - t0;
          this.push(o.row);
        }
      }
    } catch (e) {
      this.hooks.log("warn", "记录加密调用：读 WASM 函数的调用时出错：" + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume2) await this.resumeIf(gen);
      this.releaseGroup(gen);
      if (this.active && this.plan && this.seq >= this.plan.maxRows) void this.stop("到了条数上限（" + this.plan.maxRows + " 条）");
    }
  }
  /** 停在 WASM 导出函数出口时：模块内存里接着上次扫的下一段，还没发过的像密钥的片段（同一个模块 MEM_EVERY_MS 内只读一次）；读不到给 null */
  async wasmTokens(frame, f, ask) {
    const mod = f.key.split("#")[0];
    const st = this.memSeen.get(mod) ?? { sent: /* @__PURE__ */ new Set(), at: 0, cursor: 0 };
    this.memSeen.set(mod, st);
    if (Date.now() - st.at < MEM_EVERY_MS || st.sent.size >= MEM_PER_MODULE) return null;
    st.at = Date.now();
    const mem = await wasmMemory(ask, frame);
    if (!mem) return null;
    const r = await ask("Runtime.callFunctionOn", { objectId: mem, functionDeclaration: readFn(MEM_TOKENS), arguments: [{ value: st.cursor }, { value: MEM_CHUNK }], returnByValue: true, silent: true });
    const v = r?.exceptionDetails ? null : r?.result?.value;
    if (!v || typeof v.t !== "string") return null;
    st.cursor = typeof v.next === "number" && v.next >= 0 ? v.next : 0;
    const fresh = [];
    for (const t of v.t ? v.t.split("\0") : []) {
      if (!t || st.sent.has(t)) continue;
      st.sent.add(t);
      fresh.push(t);
      if (st.sent.size >= MEM_PER_MODULE) break;
    }
    return fresh;
  }
  /** WASM 导出函数进得太频繁：撤掉它的断点 */
  wasmTooHot(fi) {
    const f = this.wasmFns[fi];
    const now = this.pageTime();
    f.recent = f.recent.filter((t) => now - t < HOT_WINDOW_MS);
    f.recent.push(now);
    if (f.recent.length <= HOT_HITS) return false;
    f.muted = true;
    this.wasmOpen = this.wasmOpen.filter((o) => o.fn !== fi);
    for (const [id, b] of [...this.wasmBps]) {
      if (b.fn !== fi) continue;
      this.wasmBps.delete(id);
      this.retire(id);
      void this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
    }
    for (const [at, b] of [...this.wasmAt]) {
      if (b.fn !== fi) continue;
      this.wasmAt.delete(at);
      if (this.wasmStale.has(b.sid)) this.leftovers.add(b.sid, [b.col]);
    }
    this.hooks.log("info", "记录加密调用：" + f.label + " " + HOT_WINDOW_MS / 1e3 + " 秒里被调用了 " + HOT_HITS + " 多次，不再记录它");
    return true;
  }
  /** 新文档里页面的脚本还没执行：盯着的函数还没下的，在这里下（这时都还是浏览器自带的） */
  async onFirstStatement(params, gen) {
    try {
      const top = params?.callFrames?.[0];
      if (this.active && this.watches.length && !this.watchArmed && top?.callFrameId) {
        this.watchArmed = true;
        this.hookedNow = null;
        const got = await this.armWatches(top.callFrameId);
        if (this.past(gen)) return;
        const bad = got.filter((x) => !x.ok).length;
        if (bad && got.some((x) => /while paused/.test(x.error ?? ""))) this.watchArmed = false;
        if (bad) this.hooks.log("warn", "记录加密调用：新页面里有 " + bad + " 个浏览器自带的函数没盯上（" + got.map((x) => x.error).filter(Boolean)[0] + "）");
        else this.hooks.log("info", "记录加密调用：新页面的脚本执行之前，在浏览器自带的 " + this.watches.map((w) => WATCH_LABEL[w.what]).join("、") + " 上重新下好了断点");
      }
    } catch (e) {
      this.hooks.log("warn", "记录加密调用：新页面里盯浏览器自带的函数时出错：" + String(e?.message ?? e).slice(0, 160));
    } finally {
      await this.resumeIf(gen);
    }
  }
  /**
   * 停在盯着的函数上：记调用栈（第 0 帧是调用它的代码）和前几帧里的字符串（arguments 和局部变量，含数组、arguments 里的；只读）。
   * 不读它自己的参数（浏览器自带的函数没有 JS 的帧）：要的地址、请求头名、Cookie 名由条件、请求本身给出
   */
  /** 写字段的函数进入了：在 PRIMS 上下断点（在这一帧里取这些函数，页面换掉了的取到的是页面的） */
  async armPrims(callFrameId, gen) {
    if (!callFrameId || this.pbps.size) return;
    const doc = this.docs;
    this.primCount.clear();
    this.primRows = 0;
    const all = await this.evalTogether(callFrameId, PRIMS.map((pr) => pr.expr), gen);
    await Promise.all(PRIMS.map(async (pr, i) => {
      try {
        const o = all ? all[i] : await this.evalOne(callFrameId, pr.expr, gen);
        if (!o?.objectId || o.type !== "function") return;
        const loc = await this.locationOf(o.objectId, (m, q) => this.read(gen, m, q));
        const bp = await this.put("Debugger.setBreakpointOnFunctionCall", { objectId: o.objectId });
        const id = String(bp?.breakpointId ?? "");
        if (id && doc === this.docs) this.pbps.set(id, { prim: i, native: !loc });
      } catch {
      }
    }));
    this.releaseGroup(gen);
  }
  async disarmPrims(only) {
    const ids = [...this.pbps].filter(([, b]) => only === void 0 || b.prim === only).map(([id]) => id);
    for (const id of ids) {
      this.retire(id);
      this.pbps.delete(id);
    }
    if (only === void 0) this.primOpen = [];
    await Promise.all(ids.map((id) => this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0)));
  }
  /** 停在一个原语上：调用栈里有进了还没返回的写字段的函数才记（它抛了异常没返回时都撤掉） */
  async handlePrim(params, b, resume2, gen) {
    const began = Date.now();
    try {
      const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
      const top = frames[0];
      if (!this.active || !top) return;
      const fns = new Set(frames.map(frameFn));
      const owner = [...this.primOpen].reverse().find((x) => fns.has(x.fn));
      if (!owner || this.primRows >= PRIM_ROWS_MAX) {
        await this.disarmPrims();
        return;
      }
      const n = (this.primCount.get(b.prim) ?? 0) + 1;
      if (n > PRIM_PER_CALL) return;
      this.primCount.set(b.prim, n);
      this.primRows++;
      const pr = PRIMS[b.prim];
      const exprs = await this.callSiteExprs(top);
      const args = exprs ? await this.callSiteValues(top, "fetch", gen).catch(() => []) : [];
      const row = {
        seq: ++this.seq,
        time: Date.now(),
        point: -1,
        in: ++this.tick,
        label: pr.label + (b.native ? "" : "（页面换上去的）"),
        kind: "prim",
        what: pr.what,
        frames: frames.slice(0, 4).map(frameOf),
        args,
        within: owner.row.seq,
        ...exprs ? { argc: exprs.length } : {},
        ...b.native ? {} : { note: "hook" },
        ...this.missed.has(gen) ? { partial: CUT + "，参数没有记全" } : {}
      };
      row.out = ++this.tick;
      row.paused = Date.now() - began;
      this.push(row);
      if (n >= PRIM_PER_CALL) await this.disarmPrims(b.prim);
      if (frames.length >= DEEP_FRAMES) await this.disarmPrims();
    } catch (e) {
      this.hooks.log("warn", "记录加密调用：读这次调用时出错：" + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume2) await this.resumeIf(gen);
      this.releaseGroup(gen);
      if (resume2) this.checkHeap();
    }
  }
  /** 停在调用处时这次调用写的实参（表达式原文）；取不到源码时 null */
  async callSiteExprs(frame) {
    const scriptId = String(frame?.location?.scriptId ?? "");
    if (!scriptId) return null;
    const s = await this.sourceOf(scriptId);
    if (!s) return null;
    return callArgsAt(s.src, scriptOffset(s, frame.location));
  }
  async handleWatch(params, hit, resume2, gen) {
    const began = Date.now();
    try {
      const top = params.callFrames?.[0];
      const h = hit.find((x) => !this.watchMuted.has(x.watch));
      if (!this.active || !top || !h) return;
      const w = this.watches[h.watch];
      if (!w || this.watchTooHot(h.watch, w)) return;
      const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
      const row = {
        seq: ++this.seq,
        time: Date.now(),
        point: -1,
        in: ++this.tick,
        label: WATCH_LABEL[w.what] + (h.native ? "（浏览器自带）" : "（页面换上去的）"),
        kind: h.native ? "native" : "hook",
        what: w.what,
        frames: frames.slice(0, 12).map((f) => ({
          functionName: String(f.functionName ?? ""),
          scriptId: String(f.location?.scriptId ?? ""),
          url: String(f.url ?? ""),
          lineNumber: Number(f.location?.lineNumber ?? 0),
          columnNumber: Number(f.location?.columnNumber ?? 0),
          ...f.functionLocation ? { fn: { lineNumber: Number(f.functionLocation.lineNumber ?? 0), columnNumber: Number(f.functionLocation.columnNumber ?? 0) } } : {}
        })),
        args: [],
        ...w.names?.length ? { names: w.names.slice(0, 12) } : {}
      };
      const subtle = w.what.startsWith("subtle-");
      const scans = await Promise.all(frames.slice(0, w.what === "btoa" || subtle ? 1 : WATCH_FRAMES).map((f, i) => this.scanStrings(f, i, gen).catch(() => null)));
      const lists = await this.readLists(scans.flatMap((x) => x?.lists ?? []), gen);
      let off = 0;
      const got = scans.map((x) => {
        if (!x) return [];
        const v = this.frameValues(x, lists.slice(off, off + x.lists.length));
        off += x.lists.length;
        return v;
      });
      if (h.native) {
        const call = subtle ? await this.subtleArgs(top, gen).catch(() => []) : await this.callSiteValues(top, w.what, gen).catch(() => []);
        const seen = new Set(call.map((v) => v.s));
        row.args.push(...call);
        for (const g of got) row.args.push(...g.filter((v) => !(v.frame === 0 && v.s !== void 0 && seen.has(v.s))));
      } else for (const g of got) row.args.push(...g);
      row.read = got.length;
      if (this.missed.has(gen)) {
        row.read = 0;
        row.partial = CUT + "，参数没有记全";
      }
      const hk = w.what === "btoa" || subtle ? [] : await this.readHooked(top.callFrameId, gen);
      if (hk.length) row.hooked = hk;
      row.out = ++this.tick;
      row.paused = Date.now() - began;
      this.push(row);
    } catch (e) {
      this.hooks.log("warn", "记录加密调用：读这次调用时出错：" + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume2) await this.resumeIf(gen);
      this.releaseGroup(gen);
      const plan = this.plan;
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop("到了条数上限（" + plan.maxRows + " 条）");
    }
  }
  /**
   * 一帧里的字符串：arguments 里的，和局部作用域里的（数组、arguments 对象里的也读一层）。数组先记下，由 handleWatch 把几帧的一起读完
   * （readLists），再按原来的先后记（frameValues）。
   * 2026-12-15：arguments 原来每一帧各求一次（ARGS_STRINGS，检查副作用），八帧就是八次。有自己的 arguments 的函数（ownArguments）里，这个名字就是
   * 它的参数对象（或者它自己声明的同名变量），只取过来、不读里面，不执行页面的代码，不用检查副作用；里面的字符串和别的数组一起读（那一次照样检查）。
   * 箭头函数、最外层代码里这个名字是外面的，全局可能有取值函数；with 里可能是那个对象的属性：这几种、看不出来的，照旧用 ARGS_STRINGS
   */
  async scanStrings(frame, index, gen) {
    const scopes = Array.isArray(frame?.scopeChain) ? frame.scopeChain : [];
    const s = this.textNow(String(frame?.functionLocation?.scriptId ?? ""));
    const plain = !!s && scopes.some((x) => x?.type === "local") && !scopes.some((x) => x?.type === "with") && ownArguments(s.src, scriptOffset(s, frame.functionLocation));
    const argsAsked = !frame?.callFrameId ? null : this.read(gen, "Debugger.evaluateOnCallFrame", plain ? { callFrameId: frame.callFrameId, expression: "arguments", silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS } : { callFrameId: frame.callFrameId, expression: readFn(ARGS_STRINGS), returnByValue: true, throwOnSideEffect: true, silent: true, timeout: EVAL_TIMEOUT_MS }).catch(() => null);
    const steps = [];
    const lists = [];
    for (const sc of (frame?.scopeChain ?? []).filter((s2) => s2.type === "local" || s2.type === "block").slice(0, 2)) {
      if (!sc.object?.objectId) continue;
      const pr = await this.read(gen, "Runtime.getProperties", { objectId: sc.object.objectId, ownProperties: true }, true).catch(() => null);
      let n = 0;
      for (const p of (pr?.result ?? []).slice(0, 60)) {
        const v = p?.value;
        if (!v) continue;
        if (v.type === "string") steps.push({ name: String(p.name), s: String(v.value ?? "") });
        else if (v.type === "object" && v.objectId && n < 4 && (v.subtype === "array" || /Arguments/.test(String(v.className ?? "")))) {
          n++;
          steps.push({ name: String(p.name), list: lists.push(String(v.objectId)) - 1 });
        }
      }
    }
    const a = await argsAsked;
    const o = a && !a.exceptionDetails ? a.result : null;
    if (plain) return { index, args: o?.type === "object" && o.objectId && o.subtype !== "null" ? { list: lists.push(String(o.objectId)) - 1 } : [], steps, lists };
    const args = Array.isArray(o?.value) ? o.value.filter((x) => typeof x === "string") : [];
    return { index, args, steps, lists };
  }
  /** scanStrings 记下的数组读完以后（got 与 scan.lists 一一对应）：这一帧的字符串，按原来的先后，去掉重复的，最多 16 个 */
  frameValues(scan2, got) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const add2 = (name, s) => {
      if (s.length && s.length <= 2e4 && !seen.has(s) && out.length < 16) {
        seen.add(s);
        out.push({ name, frame: scan2.index, s });
      }
    };
    (Array.isArray(scan2.args) ? scan2.args : got[scan2.args.list] ?? []).forEach((s, i) => add2("arguments[" + i + "]", s));
    for (const st of scan2.steps) {
      if ("s" in st) add2(st.name, st.s);
      else (got[st.list] ?? []).forEach((x, i) => add2(st.name + "[" + i + "]", x));
    }
    return out;
  }
  /** XMLHttpRequest 的方法、fetch 现在是不是页面自己的函数（只读；同一份文档里读到 3 次一样就不再读）。几个一起求，一起求不成就一个一个求（见 evalTogether） */
  async readHooked(callFrameId, gen) {
    if (this.hookedNow && this.hookedNow.reads >= 3) return this.hookedNow.list;
    const all = await this.evalTogether(callFrameId, HOOKABLE, gen);
    const list = [];
    for (let i = 0; i < HOOKABLE.length; i++) {
      try {
        const o = all ? all[i] : await this.evalOne(callFrameId, HOOKABLE[i], gen);
        if (!o?.objectId || o.type !== "function") continue;
        const loc = await this.locationOf(o.objectId, (m, q) => this.read(gen, m, q));
        if (loc) list.push({ name: HOOKABLE[i], ...loc });
      } catch {
      }
    }
    if (this.ended(gen)) return list;
    const same = this.hookedNow && JSON.stringify(this.hookedNow.list) === JSON.stringify(list);
    this.hookedNow = { list, reads: same ? this.hookedNow.reads + 1 : 1 };
    return list;
  }
  watchTooHot(index, w) {
    const now = this.pageTime();
    const l = (this.watchRecent.get(index) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.watchRecent.set(index, l);
    if (l.length <= HOT_HITS) return false;
    this.watchMuted.add(index);
    for (const [id, b] of [...this.wbps]) {
      if (b.watch !== index) continue;
      this.wbps.delete(id);
      this.retire(id);
      void this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
    }
    this.hooks.log("info", "记录加密调用：浏览器自带的 " + WATCH_LABEL[w.what] + " " + HOT_WINDOW_MS / 1e3 + " 秒里被调用了 " + HOT_HITS + " 多次，不再盯它，免得拖慢页面");
    return true;
  }
  retire(id) {
    if (this.retired.size >= 4e3) this.retired.clear();
    this.retired.add(id);
  }
  unarm(index, why) {
    this.hooks.emit({ kind: "call-record-muted", point: index, why });
    this.muted.add(index);
    this.open.delete(index);
    this.once.delete(index);
    this.late.delete(index);
    this.planned.delete(index);
    this.nests.delete(index);
    this.removeBps(index);
    this.loops = this.loops.filter((c) => c.index !== index);
    this.callers.delete(index);
    this.entered.delete(index);
    void this.keepSites();
    if (this.byLocation(index)) this.gone.add(index);
  }
  /** 按位置（脚本编号）下断点的点：没有地址、也没有 CDP 的哈希（见 setAt）；刷新后随旧文档没了，不再下回来 */
  byLocation(index) {
    const p = this.plan?.points[index];
    return !!p && !p.url && !p.hash;
  }
  /** 撤掉一个函数上的断点（role：只撤返回处的） */
  removeBps(index, role) {
    for (const [id, b] of [...this.bps]) {
      if (b.point === index && (!role || b.role === role)) this.unset(id, b);
    }
  }
  /**
   * 算法内部的函数：现在有别的已记录函数正在执行（进了还没返回），它的参数、返回值外面那一层已经记了。
   * 2026-12-05 SM2（用户：知网登录的 pwd「插件分析不出来」）：加密函数里面直接调用的摘要照记——sm2.doEncrypt 的参数、返回值定不了
   * C3、C2 的先后和明文，要靠它里面那几次 SM3 的输入（x2 ‖ 明文 ‖ y2、x2 ‖ y2 ‖ ct）在本地核对。
   * 2026-12-06 kugou（signature，开始记录后的第一次请求还是「不确定」）：从写入位置往里追的函数（traced）不算外面那一层——
   * infSign 的 f 把签名写进参数对象、返回 null，摘要的输入只在它里面的 MD5 内部函数的参数里；按外面已经记了跳过，第一次请求就没有一处记到。
   * 和加密里的摘要一样，每次 traced 调用里每个内部函数最多读 DIGESTS_IN_CIPHER 次：按块调用的内部函数（每 64 字节进一次）再多的不读，
   * 算进「太频繁」。按函数分开算：按块的那个先用完次数时，后面算签名的那个照样读得到。
   * 进了没等到返回、已经不在调用栈里的（抛了异常退出的）不算外面那一层（见 stillRunning）
   */
  insideRecorded(index, p, stack) {
    const now = Date.now();
    let inside = false;
    let last = null;
    let traced = null;
    for (const [k, l] of [...this.open]) {
      const live = l.filter((r) => now - r.time < OPEN_MAX_MS || this.stillRunning(r, stack));
      for (const r of l) if (!live.includes(r)) {
        this.push(this.noReturn(r));
        this.doubt.add(k);
      }
      if (live.length) {
        this.open.set(k, live);
        const running = live.filter((r) => this.stillRunning(r, stack));
        if (!running.length) continue;
        if (this.plan?.points[k]?.kind === "traced") {
          for (const r of running) if (!traced || (r.in ?? 0) > (traced.in ?? 0)) traced = r;
          continue;
        }
        inside = true;
        for (const r of running) if (!last || (r.in ?? 0) > (last.in ?? 0)) last = r;
      } else this.open.delete(k);
    }
    if (!inside) {
      if (!traced) return false;
      let per = this.coresIn.get(traced);
      if (!per) {
        per = /* @__PURE__ */ new Map();
        this.coresIn.set(traced, per);
      }
      const n2 = (per.get(index) ?? 0) + 1;
      per.set(index, n2);
      if (n2 <= DIGESTS_IN_CIPHER) return false;
      this.tooHot(index, p);
      return true;
    }
    if (p.what === "digest" && last && (last.what === "cipher" || last.what === "decipher")) {
      const n2 = (this.digestsIn.get(last) ?? 0) + 1;
      this.digestsIn.set(last, n2);
      if (n2 <= DIGESTS_IN_CIPHER) return false;
      this.tooHot(index, p);
      return true;
    }
    const n = (this.nested.get(index) ?? 0) + 1;
    this.nested.set(index, n);
    if (n >= NESTED_HITS) {
      this.unarm(index, "nested");
      this.hooks.log("info", "记录加密调用：" + p.label + " 是别的已记录的加密函数内部调用的（外面那一层已经记了参数和返回值），不再单独记录它");
    }
    return true;
  }
  /**
   * 进了还没返回的那次调用现在是不是还在执行：它的函数还在这次暂停的调用栈里，而且在进入时的那一层
   * （调用它的那几帧没变，它下面的帧数和进入时一样）。
   * 2026-12-08 birdreport（用户：「记住我要的是所有网站都能分析的插件」）：页面只有公钥，包装库加密后拿公钥「解密」核对，
   * 解密里的模幂抛了异常、被外面接住，返回处的断点不会停。原来 5 秒内都算它们还在执行：接着算 sign 的 MD5 内部函数
   * 被当成「在别的已记录函数里面，外面那一层已经记了」跳过，连着三次就撤掉了——刷新后第一个请求的 sign 核对不出来
   */
  stillRunning(r, stack) {
    const at = this.openAt.get(r);
    if (!at) return true;
    const k = stack.length - at.depth;
    return k >= 1 && frameFn(stack[k]) === at.fn;
  }
  /** 现在这一帧（stack 的第 0 帧）和进去时是同一个函数、同一串调用位置 */
  sameSpot(r, stack, below) {
    const at = this.openAt.get(r);
    return !at || at.depth === stack.length && at.below === below && at.fn === frameFn(stack[0]);
  }
  /**
   * 这次返回的是哪一条进了还没返回的：同一份脚本里的同一个函数，调用它的那几层停在同样的地方（从进去到返回都不变）。原来只取这个点的最后一条：
   * 进去时没停过的那次调用（见 firstPlace）、在别处跳过没记的那次，返回时领走的是别的调用留下的一条，参数和返回值对不上（2026-12-15，对着页面自己的
   * 调用清单核对出来的）。这样的有几条时取最后一条，先记的那几次抛了异常，不会再返回。一条也没有：在返回处读参数，新记一条（undefined）。
   * async 函数、生成器会停在半路、换一处再接着执行（同一处 it.next() 也可能是另一次的），调用位置不作数：都给出来，由调用的地方对参数认（sameArgs）。
   * 进去时没读参数的（见 LAZY_MIN_TEXT）对不了，取最早的（straight 的取最后进去的）；只有一条、每次进去都记下了的（见 fromStart）就是它，不用对。
   * straight：从进去到现在一次也没停过的 async 函数（外面还有调用它的函数，或者就在排它的那一段里）。同一处最后进去的那一次就是它，前面的几次是停在半路了，不算抛了异常；
   * 入口撤过的、有分不清的不这样认，凭参数对。别处调用的都不是它（2026-12-16 7b 核对：参数一样的两次，前一次停在半路，后一次从没见过的地方进去、没停到，
   * 它返回的值记到了前一次头上）
   */
  takeOpen(index, top, stack, straight = false) {
    const l = this.open.get(index);
    if (!l?.length) return void 0;
    const fn = frameFn(top), below = callersOf(stack);
    const mine = l.filter((r) => (this.openAt.get(r)?.fn ?? fn) === fn);
    const here = mine.filter((r) => this.sameSpot(r, stack, below));
    const waits = mine.length ? this.mayWait(index, top) ?? !here.length : false;
    if (straight && here.length && !this.once.has(index) && !this.doubt.has(index) && !this.skipped) return this.takeRow(index, here[here.length - 1]);
    const maybe = straight ? here : mine;
    if (waits && maybe.length && !maybe.some((r) => this.lazyRows.has(r)) && !(maybe.length === 1 && this.fromStart(index, String(top.location?.scriptId ?? "")))) return maybe;
    const row = waits && !straight ? here[0] ?? mine[0] : here[here.length - 1];
    if (!row) return void 0;
    const gone = waits ? [] : here.slice(0, -1);
    for (const r of gone) this.push(this.noReturn(r));
    if (gone.length) this.primOpen = this.primOpen.filter((x) => !gone.includes(x.row));
    this.open.set(index, l.filter((r) => r !== row && !gone.includes(r)));
    return row;
  }
  /**
   * 停在半路的那几次调用里（rows），现在（now：照现在读到的）返回的是哪一次。null：哪一次都不是；undefined：分不清（可能是的那几条记在 unclear 里）。
   * 函数里从不重新赋值的参数（见 mayAssign）不一样的，不是它。剩下的：
   *  - 生成器、有了结果的 async 函数（value）返回的是值，配错了就是错的（2026-12-16 5d 核对：抛了异常的那一次，领走了后一次的返回值，因为有一个参数碰巧一样）：要认准。每次进去都记下了的（见
   *    fromStart），就在剩下的里面；不然要剩下的每一条参数都和现在一样、都是从不重新赋值的。剩下几条的，参数、调用它的地方都一样才不用分
   *  - 返回的 Promise 还没有结果的，没有值可记，认错了只是说明写得不对：剩下一条就是它；几条的，进去时读到的值现在都还在的那一次（里面的变量后来才有值，不比），
   *    几次都对得上时取对上的最多的。都对不全的（参数在里面改过了）：对上的最多、只有一次这么多的。取不到源码、看不出会不会停在半路的也这样认
   * 几条都行的：一次也没停过的（straight，见 takeOpen），是最后进去的那一次，前面的都停在半路；别的取最早的（先进去的先做完）
   */
  sameArgs(index, rows, now, stack, value, straight = false) {
    const pl = this.planned.get(index), { could, still, have, has, same } = this.fits(index, rows, now);
    if (!could.length) return null;
    let l = could;
    if (pl?.gen || value) {
      if (still.length && still.length < could.length) {
        l = still;
        for (const r of still) for (const x of r.args) if (x.frame === 0 && x.name.includes(".")) x.held = true;
      }
      const sure = (this.fromStart(index, String(stack[0]?.location?.scriptId ?? "")) || l.every(same)) && new Set(l.map((r) => JSON.stringify([has(r), this.openAt.get(r)?.below]))).size === 1;
      if (!sure) l = [];
    } else if (could.length > 1 || !pl) {
      const fits = could.map((r) => {
        const x = has(r), n = x.filter((y) => have.has(y)).length;
        return { r, n, all: n === x.length };
      });
      const most = (a) => a.filter((x) => x.n === Math.max(...a.map((y) => y.n)));
      const whole = most(fits.filter((x) => x.all)), part = whole.length ? [] : most(fits).filter((x) => x.n > 0);
      l = (whole.length ? whole : part.length === 1 ? part : []).map((x) => x.r);
    }
    if (!l.length) {
      for (const r of could) this.unclear.add(r);
      return void 0;
    }
    return this.takeRow(index, l[straight ? l.length - 1 : 0]);
  }
  /** 同一个函数的两条，从不重新赋值的参数（见 mayAssign）有不一样的：不是同一次调用。只看字符串、数字、布尔（对象里的可以在里面改） */
  differs(index, a, b) {
    const plain = (r) => new Map([
      ...r.args.filter((x) => x.frame === 0 && x.at !== void 0 && x.s !== void 0 && !x.name.includes(".")).map((x) => [x.name, "s" + x.s]),
      ...(r.lits ?? []).map((x) => [x.name, "l" + x.text]),
      ...(r.longs ?? []).filter((x) => x.frame === 0).map((x) => [x.name, "n" + x.n + x.sample])
    ]);
    const now = plain(b);
    return [...plain(a)].some(([name, v]) => now.has(name) && now.get(name) !== v && !this.mayChange(index, name));
  }
  /** 往上找到的那个点（见 climb）给现在返回的这一次开着的那一条：取走 */
  foundOpen(top, stack) {
    const k = this.climbedAt.get(climbKey(top)), r = k === void 0 ? void 0 : this.takeOpen(k, top, stack);
    return Array.isArray(r) ? void 0 : r;
  }
  /** 停在往上找到的那个点的返回处，它自己那个点给这一次开着一条，在这里却没有断点（返回处太多，只下了一部分，见 RETURNS_MAX）：一样当它自己的返回了 */
  ownReturn(hit, stack) {
    const b = hit.find((x) => x.role === "return" && this.climbedIdx.has(x.point)), below = b ? callersOf(stack) : "";
    if (!b || !stack[0]?.returnValue) return [];
    return [...this.open].filter(([k, l]) => !this.climbedIdx.has(k) && !hit.some((x) => x.role === "return" && x.point === k) && l.some((r) => this.openAt.has(r) && this.sameSpot(r, stack, below))).map(([k]) => ({ ...b, point: k, extra: void 0 }));
  }
  /** 往里追的函数返回了：连着几次返回的都不是字符串、字节的，不再记它。没读完的（见 CUT）不知道返回的是什么，不算 */
  dulled(index, p, row, gen, extra = false) {
    if (p.kind !== "traced" || index < this.initial || this.ended(gen)) return;
    if (extra) {
      if (row?.ret) this.spares.delete(index);
      else this.spare(index);
      return;
    }
    const n = row?.ret ? 0 : (this.dull.get(index) ?? 0) + 1, limit = this.climbedIdx.has(index) ? DULL_HITS_CLIMBED : DULL_HITS;
    this.dull.set(index, n);
    if (n < limit) return;
    this.unarm(index, "dull");
    this.hooks.log("info", "记录加密调用：" + p.label + " 连着 " + limit + " 次返回的都不是字符串或字节（取对象、取模块的工具函数），不再记录它");
  }
  /** 停在多下的返回处，没用上：连着几次的，撤掉它们。算「太频繁」「返回的不是字符串」都和原来那几处分开，不连累它们 */
  spare(index) {
    const n = (this.spares.get(index) ?? 0) + 1;
    this.spares.set(index, n);
    if (n >= DULL_HITS) this.dropExtra(index);
  }
  dropExtra(index) {
    for (const [id, b] of [...this.bps]) if (b.point === index && b.extra) this.unset(id, b);
  }
  /**
   * 开着的几条（rows）里，现在这一帧里的值（now）可能是哪几条的。could：从不重新赋值的参数没有不一样的。still（生成器不分）：里面记到的值现在都还在、函数自己不改的
   */
  fits(index, rows, now) {
    const pl = this.planned.get(index);
    const own = (r) => r.args.filter((x) => x.frame === 0 && x.at !== void 0), long = (r) => (r.longs ?? []).filter((x) => x.frame === 0);
    const has = (r) => [...own(r).map((x) => JSON.stringify([x.at, x.name, x.s, x.h])), ...(r.lits ?? []).map((x) => JSON.stringify([x.at, x.name, x.text])), ...long(r).map((x) => JSON.stringify([x.at, x.name, x.n, x.sample]))];
    const names = (r) => [...own(r), ...r.lits ?? [], ...long(r)].map((x) => x.name);
    const have = new Set(has(now)), got = names(now);
    const could = rows.filter((r) => !this.differs(index, r, now));
    const same = (r) => {
      const n = names(r);
      return has(r).every((x) => have.has(x)) && !n.some((x) => this.mayChange(index, x)) && got.every((x) => n.includes(x) || this.mayChange(index, x) || !!r.partial && x.includes("."));
    };
    const still = pl && !pl.gen ? could.filter((r) => has(r).length > 0 && same(r)) : [];
    return { could, still, have, has, same };
  }
  /** 这一条返回了：不再是开着的 */
  takeRow(index, row) {
    if (row) this.open.set(index, (this.open.get(index) ?? []).filter((r) => r !== row));
    return row;
  }
  /**
   * 这一条（row）的参数不一定是进去时的：返回时才读的（进去时没停到、认不出是哪一次的），停在半路以后接着执行的。多半在循环里改过了：自己这一帧的只留从不重新赋值的
   * 字符串、数字（对象的内容可能在里面改过；2026-12-16 6d 核对：原来把最后一圈的值当成了参数）。why 写在 partial 里
   */
  settled(index, row, why = "返回时才读的") {
    const keep = (name) => !name.includes(".") && !this.mayChange(index, name);
    row.args = row.args.filter((x) => x.frame !== 0 || x.at !== void 0 && x.s !== void 0 && keep(x.name));
    if (row.lits) row.lits = row.lits.filter((x) => keep(x.name));
    if (row.longs) row.longs = row.longs.filter((x) => x.frame !== 0 || keep(x.name));
    row.partial = why + "，参数只记了没改过的";
    return row;
  }
  /**
   * 不会停在半路的函数，进去时没停到、返回时才读的。参数都是从不重新赋值的字符串、数字，现在读到的就是进去时的，算记全了；有对象的（内容可能在里面改过）、
   * this 是对象的（可能是一段字节）、参数表认不了的不算
   */
  atReturn(index, row) {
    const pl = this.planned.get(index), vars = this.locals.get(row);
    const names = pl && vars && !vars.has("arguments") ? paramNames(pl.text.src, pl.fn, pl.body) : null;
    const whole = !!names?.every((x) => vars.get(x) === false && !this.mayChange(index, x));
    this.settled(index, row).late = true;
    if (whole) delete row.partial;
    return row;
  }
  /** 这个函数里有没有可能改 name（见 mayAssign） */
  mayChange(index, name) {
    const key = index + " " + name, had = this.assigns.get(key), pl = this.planned.get(index);
    if (had !== void 0 || !pl) return had ?? true;
    const yes = mayAssign(pl.text.src, pl.fn, pl.body, pl.end, name);
    this.assigns.set(key, yes);
    return yes;
  }
  /**
   * 这一份脚本（sid）里，这个函数（会停在半路的）的每一次调用，进去时都停到了：按地址下的入口，脚本加载时就在（刷新以后的）。下断点以前就进去了、还停在半路的，以后接着
   * 执行、返回时不知道是它，所以脚本加载以后才下的不算。按地址下的在这一份里停对过，就不看后来又按编号下的。入口撤过的、有分不清的也不算
   */
  fromStart(index, sid) {
    const on = [...this.bps.values()].filter((b) => b.point === index && b.role === "entry");
    const url = on.filter((b) => b.byUrl && !b.old?.includes(sid));
    return url.length > 0 && (url.some((b) => b.right?.has(sid)) || !on.some((b) => b.in?.includes(sid))) && !this.once.has(index) && !this.doubt.has(index) && !this.skipped;
  }
  /**
   * 停在入口上（不是记着的哪一次，见 again），可能是停在半路、没记着的一次接着执行：接着执行时还会经过入口的（见 comesBack）。async 函数接着执行时外面没有别的
   * 函数，外面有的就是刚进去
   */
  mayGoOn(index, stack, by) {
    const pl = this.planned.get(index);
    return !!pl?.back && (pl.gen || stack.length === 1 && !isFresh(by)) && !this.fromStart(index, String(stack[0]?.location?.scriptId ?? ""));
  }
  /** 进了没等到返回的那一条交出去之前，写上为什么没有返回值 */
  noReturn(row) {
    row.note = this.unclear.has(row) ? "有一次返回了，分不清是不是这一次" : "没等到返回";
    return row;
  }
  /**
   * 又进去了一次，这一次却不记（在已记录的函数里面）、没记上（见 unseen）：同一处以前进去、还开着的都是抛了异常的（见 takeOpen），先交出去，不然它们会领走这一次的
   * 返回值（2026-12-16 7b 用随机的慢命令跑出来的）。会停在半路的是按参数认的，不用（见 sameArgs）。gen：这次暂停，它自己记下的不算。why：停在返回处的，为什么没记上：
   * 最后一条就是返回的这一次
   */
  older(index, stack, gen, why = "") {
    const l = this.open.get(index);
    if (!l?.length || this.mayWait(index, stack[0])) return;
    const below = callersOf(stack), gone = l.filter((r) => this.openAt.get(r)?.gen !== gen && this.sameSpot(r, stack, below));
    gone.forEach((r, i) => {
      this.noReturn(r);
      if (why && i === gone.length - 1) r.note = why + "，返回值没有记";
      this.push(r);
    });
    this.open.set(index, l.filter((r) => !gone.includes(r)));
    if (!this.primOpen.some((x) => gone.includes(x.row))) return;
    this.primOpen = this.primOpen.filter((x) => !gone.includes(x.row));
    if (!this.primOpen.length) void this.disarmPrims();
  }
  /** 停下了，没来得及记（见 bounded）、读的时候出了错的（why）：停在入口的，这一次以后的返回值不是以前那几条的；停在返回处的，它自己那一条写明返回值没有记 */
  unseen(params, hit, gen, why = CUT) {
    const stack = Array.isArray(params?.callFrames) ? params.callFrames : [];
    if (stack[0]) {
      for (const b of hit) if (b.role === "return" || !this.planned.get(b.point)?.loop) this.older(b.point, stack, gen, b.role === "return" ? why : "");
    }
  }
  /** 这个函数会不会停在半路、换一层再接着执行（async 函数、生成器，见 suspends）；取不到源码、看不出来的给 null */
  mayWait(index, frame) {
    const had = this.waiting.get(index);
    if (had !== void 0) return had;
    const fl = frame?.functionLocation;
    const s = fl ? this.textNow(String(fl.scriptId ?? frame.location?.scriptId ?? "")) : null;
    const w = s ? suspends(s.src, scriptOffset(s, fl)) : null;
    if (w !== null) this.waiting.set(index, w);
    return w;
  }
  /**
   * 2026-12-16：调用栈上（第 0 帧刚进去，从第 1 帧起）会停在半路的函数，各是开着的哪一次（见 CallRecordRow.under）。开着的和栈上的一样多：都在栈上。
   * 多出来的停在半路：async 函数接着执行时外面没有别的函数，外面还有的那一帧是从同样那几层进去的里面最后的一次；剩下的分不清，都列出来。
   * 开始记录以前就进去、一直停在半路的那一次（比如隔几秒问一次的循环）看不到：没看全的函数，接着执行的那一帧带上 0，读了参数对得上才认（见 callersOfRow）
   */
  underOf(stack, ask) {
    const under = [];
    let fns;
    for (const [index, rows] of this.open) {
      const pl = this.planned.get(index), fn = rows.length && pl?.waits !== false ? this.openAt.get(rows[0])?.fn : void 0;
      if (!fn) continue;
      const on = (fns ??= stack.map(frameFn)).flatMap((x, k) => k && x === fn ? [k] : []);
      if (!on.length || !pl && !this.mayWait(index, stack[on[0]])) continue;
      const all = this.fromStart(index, String(stack[on[0]]?.location?.scriptId ?? "")), lost = this.once.has(index) || this.doubt.has(index) || this.skipped;
      const known = /* @__PURE__ */ new Set();
      let left = rows.filter((r) => this.openAt.get(r)?.fn === fn), n = on.length;
      for (const k of on) {
        if (!pl || pl.gen || lost || k === stack.length - 1 || all && left.length === n) continue;
        const below = callersOf(stack, k + 1), r = left.filter((x) => {
          const at = this.openAt.get(x);
          return at.depth === stack.length - k && at.below === below;
        }).pop();
        if (r) {
          under.push([r.seq]);
          known.add(k);
          left = left.filter((x) => x !== r);
          n--;
        }
      }
      const each = all && left.length === n;
      for (let k = 0; k < n && left.length; k++) under.push(each ? [left[k].seq] : [...left.map((r) => r.seq), ...all ? [] : [0]]);
      if (!each && n === 1 && left.length && !left.some((r) => this.lazyRows.has(r))) ask.push({ index, frame: stack[on.find((k) => !known.has(k))], rows: left, at: under.length - 1, lost });
    }
    return under.length ? { under } : {};
  }
  /** 照调用位置分不清是哪一次的那一帧（ask，见 underOf）：读它自己的参数，和开着的几条对（见 fits），不是的划掉 */
  async callersOfRow(row, ask, gen) {
    for (const a of ask) {
      const lits = [], got = await this.readLocals(a.frame, 0, gen, false, false, lits).catch(() => null);
      if (!got || !row.under) continue;
      const { could, still } = this.fits(a.index, a.rows, { ...got, lits }), l = still.length ? still : could;
      const unseen = row.under[a.at].includes(0);
      if (l.length || unseen) row.under[a.at] = [...l.map((r) => r.seq), ...unseen && (a.lost || !still.length) ? [0] : []];
    }
  }
  /** 这一次执行的那一帧现在是调用栈里的第几帧（同一个函数，调用它的那几层都停在原处）；不在了给 -1 */
  frameOf(at, stack) {
    const k = stack.length - at.depth;
    return k >= 0 && frameFn(stack[k]) === at.fn && callersOf(stack, k + 1) === at.below ? k : -1;
  }
  /**
   * 又停在入口上的，是不是刚才那一次执行绕回来了（while (s.length < n) s = "0" + s 这种，开头就是循环的，入口每圈停一次）。2026-12-15 6d 核对：
   * 原来每圈另记一条，带返回值的那一条参数是最后一圈改过的值。调用它的那几层都停在原处的就是：再从那里调用的话，先停在调用的那一处，上一次已经算结束了
   * （见 LoopCall）。会停在半路的：循环里没有 await、yield 的，接着执行时不会再经过入口（见 comesBack），停到的是另一次。会再经过的分不清：async 函数接着执行时
   * 外面没有别的函数，这样停到的当成接着执行；生成器从哪里接着执行都可能，有停在半路的就当是它
   */
  again(index, at, stack, by) {
    const pl = this.planned.get(index), mine = this.loops.filter((c) => c.index === index && c.at.fn === at.fn);
    const here = mine.find((c) => !c.away && c.at.depth === at.depth && c.at.below === at.below);
    const yes = !!here || !!pl?.back && mine.some((c) => c.away) && (stack.length === 1 && !isFresh(by) || pl.gen);
    if (here) here.turned = true;
    if (yes && pl?.waits && !(here && (pl.gen ? this.siteOk(here) : !this.mayBeOther(here)))) this.doubt.add(index);
    return yes;
  }
  /** 这一次的调用处（LoopCall 的 site）的断点在那里放着：再从那里调用时先停得到（见 keepSites） */
  siteOk(c) {
    return !!c.site && !c.loose && (this.siteStops.get(placeKey(c.site)) ?? 0) < SITE_STOPS;
  }
  /** 开头就是循环的函数进去了一次（见 LoopCall）。停在半路、再也没有接着执行的会攒下来，一个函数最多留 64 次 */
  loopIn(index, at, stack) {
    const c = { index, at, site: this.calledFrom(index, stack), loose: true };
    this.loops.push(c);
    const mine = this.loops.filter((x) => x.index === index);
    if (mine.length > 64) {
      this.loops = this.loops.filter((x) => x !== mine[0]);
      this.doubt.add(index);
    }
    return c;
  }
  /** 现在（停在它里面）是从哪一处调用的，记下来（生成器的是 it.next() 那里）。浏览器直接调用的、WASM 调用的没有 */
  calledFrom(index, stack) {
    const loc = stack[1] && !isWasmFrame(stack[1]) ? stack[1].location : null;
    if (!loc?.scriptId) return null;
    const k = placeKey(loc), l = this.callers.get(index) ?? /* @__PURE__ */ new Map();
    l.delete(k);
    l.set(k, placeOf(loc));
    for (const x of [...l.keys()].slice(0, -6)) l.delete(x);
    this.callers.set(index, l);
    return l.get(k);
  }
  /**
   * 停下时先看（stack 是空的：页面没有代码在执行了；paused：现在停着没有）：开头就是循环的函数，记着的那几次还在不在调用栈里。不在的是抛了异常，不会再返回，照已经读到的交出去；
   * async 函数、生成器的是停在半路了。都不在执行了（停在半路的不算）的，撤着的入口下回来；正要从见过的地方再调用的（sites，多半是自己调自己）也下回来，下一次就停得到
   */
  async loopsOver(stack, sites = [], paused = false, gen = 0) {
    const over = [];
    for (const c of this.loops) {
      const gone = this.frameOf(c.at, stack) < 0, pl = this.planned.get(c.index);
      if (pl?.waits) c.away = c.away || gone;
      else if (gone) over.push(c);
    }
    this.loops = this.loops.filter((c) => !over.includes(c));
    for (const k of sites) this.siteStops.set(k, (this.siteStops.get(k) ?? 0) + 1);
    for (const { index, row } of over) {
      const l = this.open.get(index);
      if (!row || !l?.includes(row)) continue;
      this.open.set(index, l.filter((r) => r !== row));
      await this.threw(row);
    }
    const off = new Set([...this.bps.values()].filter((b) => b.off).map((b) => b.point));
    await Promise.all([...off].filter((i) => !this.loops.some((c) => c.index === i && !c.away) || sites.some((k) => this.callers.get(i)?.has(k))).map((i) => this.entryOn(i, stack, !paused, gen)));
    await this.keepSites();
  }
  /** 这一条不会再返回了（抛了异常）：照已经读到的交出去 */
  async threw(row) {
    this.push(this.noReturn(row));
    if (!this.primOpen.some((x) => x.row === row)) return;
    this.primOpen = this.primOpen.filter((x) => x.row !== row);
    if (!this.primOpen.length) await this.disarmPrims();
  }
  /**
   * 现在返回的，有没有可能不是记着的这一次（c），是后来的另一次：前一次抛了异常，又从同样的地方进去了。停在入口时当成绕了一圈（见 again），入口撤着的停都没停。
   * 调用处下得了断点的，看得出来（见 LoopCall）。别的看不出来：浏览器直接调用的，几个微任务排在一起，问「执行完没有」的答复排在它们后面（见 afterTask）；取属性、
   * 比较大小时调用的，调用处下不了断点（2026-12-16 6d 核对：Promise.resolve(s).then(f) 连着几次，后一次的返回值配给了抛了异常的前一次）。V8 写的是谁排的
   * （asyncStackTrace 的 description）说明不了：定时器回调里排的 queueMicrotask(f)、{ then: f }，写的也是 setTimeout（2026-12-16 7b 在 Chrome 159 里核对）
   */
  mayBeOther(c) {
    return (!!c.turned || !!c.loose || this.once.has(c.index)) && !this.siteOk(c);
  }
  /**
   * 2026-12-16：async 函数（开头是循环的）这次返回的是值（见 settledValue），一定就是记着的这一次（c）：外面还有调用它的函数，或者 V8 说它是刚进去的（by），从进去到
   * 现在就一次也没停过，是同一处最后进去的；后来又从同一处进去过的，另外看（见 mayBeOther）
   */
  surely(c, stack, by) {
    return (stack.length > 1 || isFresh(by)) && !this.mayBeOther(c);
  }
  /**
   * 调用处的断点（见 LoopCall）现在该在哪几处：正在执行的那几次各自的；撤过入口的函数正在执行的，见过的几处都要（它里面自己调自己、抛了异常以后从别处
   * 再调用，都先停在那里）。多的撤掉，少的下上。V8 没放在那一处的（不是写出来的调用：取属性、比较大小时调的）、停得太多的（见 SITE_STOPS）不要
   */
  async keepSites() {
    const want = /* @__PURE__ */ new Map();
    for (const c of this.loops) {
      if (c.away) continue;
      if (c.site) want.set(placeKey(c.site), c.site);
      if (this.once.has(c.index)) for (const [k, loc] of this.callers.get(c.index) ?? []) want.set(k, loc);
    }
    for (const k of [...want.keys()]) if ((this.siteStops.get(k) ?? 0) >= SITE_STOPS) want.delete(k);
    for (const k of [...this.sites.keys()]) if (!want.has(k)) this.dropSite(k);
    await Promise.all([...want].map(([k, loc]) => {
      const had = this.sites.get(k);
      if (had) return had.done;
      if ([...this.bps.values()].some((b) => !b.byUrl && !b.off && b.in?.[0] === loc.scriptId && samePlace(b.at, loc))) return void 0;
      const x = { id: "" }, doc = this.docs;
      this.sites.set(k, x);
      return x.done = (async () => {
        const r = await this.send("Debugger.setBreakpoint", { location: loc }).catch(() => null);
        x.id = String(r?.breakpointId ?? "");
        if (doc !== this.docs) {
          this.discard(x.id);
          return;
        }
        const right = !!x.id && samePlace(r.actualLocation, loc);
        if (!right) this.siteStops.set(k, SITE_STOPS);
        if (right && this.sites.get(k) === x) return;
        if (this.sites.get(k) === x) this.sites.delete(k);
        this.discard(x.id);
      })();
    }));
  }
  /** 撤掉调用处的一个断点（还没下好的，下好时看到不要了再撤） */
  dropSite(k) {
    const x = this.sites.get(k);
    this.sites.delete(k);
    if (x) this.discard(x.id);
  }
  discard(id) {
    if (!id) return;
    this.retire(id);
    void this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
  }
  /** 换了文档、停止记录：正在执行的那几次、下在调用处的断点都作废 */
  forgetLoops() {
    this.loops = [];
    this.rounds.clear();
    this.callers.clear();
    this.sites.clear();
    this.siteStops.clear();
    this.entered.clear();
    this.blind.clear();
    this.doubt.clear();
    this.asked = null;
    this.skipped = false;
  }
  /** 开头就是循环的函数又绕回了入口：HOT_WINDOW_MS（页面自己运行的时间）里是不是多停了 LOOP_ROUNDS 圈以上 */
  manyRounds(index) {
    const now = this.pageTime();
    const l = (this.rounds.get(index) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.rounds.set(index, l);
    return l.length > LOOP_ROUNDS;
  }
  /**
   * 开头就是循环的函数，入口每圈停一次（见 again）。2026-12-16 5d 核对：一次转 10 圈的，调五次就按「太频繁」不再记录它了，后面的调用都漏。圈数多的
   * （见 LOOP_ROUNDS）：进去时记下以后，入口的断点先撤掉，循环里不再停；返回时、抛了异常以后（见 loopsOver）下回来。这中间再从见过的地方进去的，
   * 先停在调用的那一处（见 keepSites）。async 函数停在半路以后，这一段代码执行完就下回来（见 afterTask），接着执行时再停一回、再撤（5d 核对：原来不撤、
   * 每圈都算「太频繁」，一次转 25 圈的调两次就不再记录它了）。生成器停在半路的时候（同一段代码里）从没见过的地方又调用了一次的，会漏，返回时认不出是哪一次，不记。
   * top：正停在它的入口
   */
  async entryOff(index, top) {
    this.once.add(index);
    const on = [...this.bps].filter(([, b]) => b.point === index && b.role === "entry" && !b.off);
    const here = placeOf(top.location);
    const own = on.some(([, b]) => !b.byUrl && b.in?.[0] === here.scriptId);
    await Promise.all([...on.map(([id, b]) => {
      b.off = true;
      if (b.byUrl && !own) b.at = { lineNumber: here.lineNumber, columnNumber: here.columnNumber };
      return this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0);
    }), this.keepSites(), this.afterTask(top, true)]);
  }
  /**
   * entryOff 撤掉的入口下回来。按地址下的，给停着的这一份里它真的在的位置：内容变了的那几份里和计划的不一样，V8 又是拿放下时那一处后面的源码在以后加载的里面找的
   * （2026-12-16 5d 核对：照计划的位置下，落在函数中间，刷新后加载的 iframe 里那一份跟着错）。同时有几份内容不一样的，V8 先放哪一份说不准：见过它入口的那几份里
   * 没放对的，各按编号补一个。一起发：发到一半这个函数不再记录了，后发的就没人撤了。
   * stack：现在正在执行的调用栈。里面有它、进去时没停到的（入口撤着、从没见过的地方进去的），先记下来：它绕回来停在入口上，不是又进去了一次。
   * live：没有停着，它可能正在转圈（见 settleEntry）。gen：停着的时候下的；没下好就先放行了的，也一样
   */
  async entryOn(index, stack, live = false, gen = 0) {
    const p = this.plan?.points[index];
    const off = p ? [...this.bps].filter(([, b]) => b.point === index && b.off) : [];
    if (!off.length) return;
    this.running(index, stack);
    const putting = this.putEntry(index, p, [...this.entered.get(index)?.values() ?? []], off);
    if (live) void this.settleEntry(index + " ", putting);
    await putting;
    if (!live && this.ended(gen)) void this.settleEntry(index + " ", Promise.resolve());
  }
  /**
   * 调用栈里正在执行这个函数的那几层，还没记着的记下来（见 LoopCall）。从没停到过的那几份里的也要（2026-12-16 5d 核对：同一个文件加载了两次，互相调用，开始记录时都正转着圈：
   * 停到过里面那一份的以后，外面那一份绕回来的当成了刚进去）：内容和计划时一样的脚本，看得出是不是它
   */
  running(index, stack) {
    const known = [...this.entered.get(index)?.values() ?? []].map((x) => x.fn), pl = this.planned.get(index);
    stack.forEach((f, k) => {
      const fn = frameFn(f), at = this.hooks.script?.(String(f?.functionLocation?.scriptId ?? ""));
      const is = known.includes(fn) || !!pl?.hash && pl.fn >= 0 && at?.hash === pl.hash && scriptOffset({ ...pl.text, line: at.startLine, column: at.startColumn }, f.functionLocation) === pl.fn;
      if (!is || this.loops.some((c) => c.index === index && this.frameOf(c.at, stack) === k)) return;
      this.loops.push({ index, at: { depth: stack.length - k, fn, below: callersOf(stack, k + 1) }, site: this.calledFrom(index, stack.slice(k)), unknown: true });
    });
  }
  async putEntry(index, p, known, off) {
    const doc = this.docs;
    const put = (await Promise.all(off.map(async ([id, b]) => {
      b.off = false;
      if (!b.byUrl) this.dropSite(placeKey({ scriptId: b.in?.[0], ...b.at }));
      const r = await (b.byUrl ? this.send("Debugger.setBreakpointByUrl", { ...p.url ? { url: p.url } : { scriptHash: p.hash }, ...b.at, ...this.stopWhen(index) }) : this.send("Debugger.setBreakpoint", { location: { scriptId: b.in?.[0] ?? "", ...b.at }, ...this.stopWhen(index) })).catch(() => null);
      const now = String(r?.breakpointId ?? id);
      if (doc !== this.docs) {
        if (!b.byUrl) {
          if (r) this.discard(now);
          return [];
        }
        void this.settleEntry(index + " ", Promise.resolve());
      }
      if (now !== id) {
        if (this.bps.get(id) === b) {
          this.bps.delete(id);
          this.bps.set(now, b);
        } else this.discard(now);
      }
      const locs = r?.actualLocation ? [r.actualLocation] : Array.isArray(r?.locations) ? r.locations : [];
      const at = locs.map(placeKey), right = known.map(placeKey);
      if (b.byUrl) {
        b.stray = at.some((x) => !right.includes(x));
        b.old = locs.map((x) => String(x?.scriptId ?? ""));
      }
      return at;
    }))).flat();
    if (!this.active || this.muted.has(index) || doc !== this.docs) return;
    await Promise.all(known.filter((x) => !put.includes(placeKey(x))).map((x) => this.setAt(index, { scriptId: x.scriptId }, x, "entry").catch(() => null)));
  }
  /**
   * 现在停着的这一段代码执行完的时候，开头就是循环的函数没有一次还在执行了（见 loopsOver）。停着的时候就问：V8 在微任务里答复，正好是这一段执行完、下一段
   * 还没开始的时候（2026-12-16 在 Chrome 159 里核对：连着排的几个定时器，前一个抛了异常的，答复也在后一个开始之前）。等页面闲下来再问就晚了：定时器直接
   * 调用的，没有调用处可以下断点，后一个的返回值会配给抛了异常的前一个（6d 的 spinT）。frame：停着的那一帧。
   * stop：撤了入口的。等答复到了再下回来，一来一回要一两毫秒，紧接着的定时器、接着执行的 async 函数已经过去了（6d 核对：漏了两次）：
   * 让小函数执行到第二行时停一下（见 OVER_FN），停着的时候下回来。没停成的照样有答复。
   * 返回的等到了才能让页面继续：「继续」（还有下、撤断点）和问的走两条通道，后发的「继续」可能先到，那时停着的这一帧已经没了，问不成（2026-12-16 在 Chrome 159
   * 里核对：几次里就有一次）。所以再发一条同一条通道的，它答复了，前面问的 V8 就收到了
   */
  async afterTask(frame, stop = false) {
    if (this.asked && (!stop || this.asked.stop)) return;
    const mine = { stop };
    this.asked = mine;
    if (stop && !this.over) {
      const o = { id: "" };
      this.over = o;
      void this.send("Debugger.setBreakpointByUrl", { url: OVER_URL, lineNumber: 1, columnNumber: 0 }).then((r) => {
        o.id = String(r?.breakpointId ?? "");
        if (o.id && this.over !== o) this.discard(o.id);
      }, () => {
        if (this.over === o) this.over = null;
      });
    }
    void this.taskOver(frame, stop).then((over) => {
      if (this.asked !== mine) return;
      this.asked = null;
      if (!this.active) return;
      if (over) return this.loopsOver([]);
      if (this.loops.some((c) => !c.away)) setTimeout(() => void this.afterTask(null), 500);
    }).catch(() => void 0);
    if (frame) await this.send("Runtime.releaseObjectGroup", { objectGroup: OVER_URL }).catch(() => void 0);
  }
  /** 正在执行的这一段代码执行完了（连同它留下的微任务里排在前面的）。frame：停着的那一帧（在它那个页面里问）；没有的照页面问，有代码在执行时 V8 也是等它执行完才看 */
  taskOver(frame, stop = false) {
    const objectId = frame?.scopeChain?.[0]?.object?.objectId, how = { awaitPromise: true, returnByValue: true, silent: true };
    return (objectId ? this.send("Runtime.callFunctionOn", { objectId, functionDeclaration: stop ? OVER_FN : readFn("async function () {}"), ...how }) : this.send("Runtime.evaluate", { expression: PROBE_EXPR, ...how })).then((r) => !r?.exceptionDetails, () => false);
  }
  /**
   * 开头就是循环的函数，入口的断点（put 下好）是页面可能正在执行的时候下的：它可能正转着圈，先停到的是半中间，看着像刚进去，参数其实改过了。
   * 下好以后第一次停到的不记，从它起就知道哪几次正在执行了（见 handle）；正在执行的代码都执行完了（见 taskOver）还没停到过的，以后停到的都是进去的时候（key 见 blind）。
   * 等答复的时候换了网页的照样算：按地址下的可能到了新网页里才放上
   */
  async settleEntry(key, put) {
    const doc = this.docs;
    let mine = /* @__PURE__ */ new Set();
    this.blind.set(key, mine);
    await put;
    if (doc !== this.docs) this.blind.set(key, mine = /* @__PURE__ */ new Set());
    while (this.active && this.blind.get(key) === mine && !await this.taskOver()) await new Promise((r) => setTimeout(r, 200));
    if (this.blind.get(key) === mine) this.blind.delete(key);
  }
  /** 等正在执行的代码执行完（办法见 deferReturns）。true：页面闲着；false：正停着；null：看不出来 */
  async pageIdle() {
    try {
      await this.send("Debugger.evaluateOnCallFrame", { callFrameId: "-", expression: "0", silent: true, timeout: EVAL_TIMEOUT_MS });
    } catch (e) {
      const why = String(e?.message ?? e);
      return /while paused/i.test(why) ? true : /call frame/i.test(why) ? false : null;
    }
    return null;
  }
  /** 这个函数进得太频繁（按块算的内部函数、循环里的散列）：撤掉它的断点 */
  tooHot(index, p, extra = false) {
    const now = this.pageTime(), key = extra ? -1 - index : index;
    const l = (this.recent.get(key) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.recent.set(key, l);
    const max = p.kind === "traced" ? HOT_HITS_TRACED : HOT_HITS;
    if (l.length <= max) return false;
    if (extra) {
      this.dropExtra(index);
      return true;
    }
    this.unarm(index, "hot");
    this.hooks.log("info", "记录加密调用：" + p.label + " " + HOT_WINDOW_MS / 1e3 + " 秒里被调用了 " + max + " 多次（" + (p.kind === "traced" ? "多半是工具函数" : "算法内部的函数，或在循环里算") + "），不再记录它，免得拖慢页面");
    return true;
  }
  async readEntry(params, index, p, gen) {
    const frames = Array.isArray(params.callFrames) ? params.callFrames : [], ask = [];
    const row = {
      seq: ++this.seq,
      time: Date.now(),
      point: index,
      in: ++this.tick,
      label: p.label,
      kind: p.kind,
      what: p.what,
      frames: frames.slice(0, 12).map(frameOf),
      args: [],
      ...this.underOf(frames, ask)
    };
    if (ask.length) await this.callersOfRow(row, ask, gen);
    const t0 = Date.now();
    const depth = p.kind === "traced" || p.kind === "shape" ? READ_FRAMES_TRACED : READ_FRAMES;
    const lits = [];
    const scans = await Promise.all(frames.slice(0, p.what === "modpow" ? 1 : depth).map((f, i) => this.scanLocals(f, i, gen, p.kind !== "core", p.what === "modpow", i === 0 && p.kind !== "core" && p.what !== "modpow" ? lits : void 0).catch(() => null)));
    const cut = scans.findIndex((x) => !x);
    const kept = cut < 0 ? scans : scans.slice(0, cut);
    const th = p.kind === "core" || !kept.length ? null : thisObject(frames[0]);
    const ids = kept.flatMap((x) => x.objects);
    if (th) ids.push(th);
    const reads = await this.readObjects(ids, gen);
    const self = th ? thisValues(reads[ids.length - 1], p.what === "modpow") : null;
    if (!th && kept.length) this.locals.set(row, kept[0].vars);
    row.read = 0;
    let off = 0;
    for (const g of kept) {
      row.args.push(...this.localValues(g, reads.slice(off, off + g.objects.length)));
      off += g.objects.length;
      if (row.read === 0 && self) row.args.push(...self);
      row.read++;
    }
    const longs = kept.flatMap((x) => x.longs);
    if (longs.length) row.longs = longs;
    if (lits.length) row.lits = lits.slice(0, 8);
    if (this.missed.has(gen) && (!kept.length || kept[0].objects.length || th)) row.partial = CUT + "，参数没有记全";
    row.paused = Date.now() - t0;
    return row;
  }
  /** 记录中途加进来的函数（往上找到的、往里追到的）：进去时不读变量（见 LAZY_MIN_TEXT） */
  lazy(index, p) {
    return p.kind === "traced" && index >= this.initial;
  }
  /** 不读变量的一行：只记先后和调用栈，返回时看返回值再决定读不读 */
  async bareRow(params, index, p, gen) {
    const frames = Array.isArray(params.callFrames) ? params.callFrames : [], ask = [];
    const row = {
      seq: ++this.seq,
      time: Date.now(),
      point: index,
      in: ++this.tick,
      label: p.label,
      kind: p.kind,
      what: p.what,
      frames: frames.slice(0, 12).map(frameOf),
      args: [],
      read: 0,
      paused: 0,
      ...this.underOf(frames, ask)
    };
    this.lazyRows.add(row);
    if (ask.length) await this.callersOfRow(row, ask, gen);
    return row;
  }
  /** 返回值值得读变量：至少 LAZY_MIN_TEXT 个字符的字符串，或一段字节、一个大整数（数字、对象、没有返回值的不读） */
  worthReading(top, row) {
    const v = top?.returnValue;
    if (!v || !row.ret) return false;
    if (v.type === "string") return String(v.value ?? "").length >= LAZY_MIN_TEXT;
    return v.type === "bigint" || v.type === "object" && row.ret.h !== void 0;
  }
  /** 进去时没读的函数返回了字符串或字节：读它这一帧的变量（参数和算出的中间值；太长的字节不读，不读 this，见 LAZY_MAX_BYTES）。seen：进去时停到了 */
  async readAtReturn(top, row, gen, seen) {
    const t0 = Date.now();
    const lits = [];
    try {
      const got = await this.readLocals(top, 0, gen, true, false, lits, LAZY_MAX_BYTES).catch(() => null);
      if (this.missed.has(gen)) row.partial = CUT + "，参数没有记全";
      else if (got) {
        row.args.push(...got.args);
        if (got.longs.length) row.longs = got.longs;
        row.read = 1;
      }
      await this.asPassed(top, row, lits, gen, seen);
    } finally {
      row.paused = (row.paused ?? 0) + Date.now() - t0;
    }
  }
  /**
   * 返回时才读的变量里（自己这一帧的），哪些是传给它的：参数，函数里没有给它重新赋值的字符串、数字（看源码，见 mayAssign）。函数自己的变量标上 own，可能重新赋值过的参数标上 changed；
   * 对象、数组的内容标上 held，函数自己可能改过的、和返回值一样的（它调用的函数就地改的）算 changed。有参数原来的值看不到了的、看不出来的写 partial。
   * 2026-12-16 6d 核对：原来都当成传给它的。function sign(t) { var out = mix(t, SALT); return out; } 的 out 也成了「参数」，和返回值一样，加密过程里这一步当成
   * 只是换了写法收起来了；t = t + SALT 以后的 t 也说成是传给它的
   */
  async asPassed(top, row, lits, gen, seen) {
    const h = this.past(gen) ? null : await this.headOf(top).catch(() => null);
    const changed = (name) => {
      let yes = h.set.get(name);
      if (yes === void 0) h.set.set(name, yes = mayAssign(h.src, h.fn, h.body, h.end, name));
      return yes;
    };
    const set = !h || [...h.names].some(changed);
    let lost = set;
    for (const x of row.args) {
      if (x.frame !== 0) continue;
      const name = x.name.split(".")[0];
      if (!h || !(h.names.has(name) || name === "this" || name === "arguments")) {
        x.local = "own";
        continue;
      }
      if (x.name === name && x.s !== void 0) {
        if (changed(name)) x.local = "changed";
        continue;
      }
      const same = x.s !== void 0 ? x.s === row.ret?.s : x.h === row.ret?.h;
      if (name === "arguments" && set || changed(name) || changed(x.name === name ? name + ".0" : x.name) || same) {
        x.local = "changed";
        lost = true;
      } else x.held = true;
    }
    for (const x of row.longs ?? []) if (!h?.names.has(x.name)) x.local = "own";
    else if (changed(x.name)) x.local = "changed";
    const own = h ? lits.filter((x) => h.names.has(x.name) && !changed(x.name)).slice(0, 8) : [];
    if (own.length) row.lits = own;
    else delete row.lits;
    if (!seen) {
      if (h && suspends(h.src, h.fn) === false) row.late = true;
      else lost = true;
    }
    if (lost) row.partial ??= "返回时才读的，参数只记了没改过的";
    if (row.partial && seen) row.late = false;
  }
  /** 停住的这一帧的函数：参数表、函数体在源码的哪里（见 heads） */
  async headOf(top) {
    const key = frameFn(top), had = this.heads.get(key), doc = this.docs;
    if (had !== void 0) return had;
    const at = top?.functionLocation, end = (Array.isArray(top?.scopeChain) ? top.scopeChain : []).find((x) => x?.type === "local")?.endLocation;
    const s = at && end ? await this.sourceOf(String(at.scriptId ?? top.location?.scriptId ?? "")) : null;
    const fn = s ? scriptOffset(s, at) : -1, p = s ? paramsOf(s.src, fn) : null;
    const got = s && p ? { text: s, src: s.src, fn, body: p.body, end: scriptOffset(s, end), names: p.names, set: /* @__PURE__ */ new Map(), ahead: /* @__PURE__ */ new Map() } : null;
    if (doc === this.docs) this.heads.set(key, got);
    return got;
  }
  /**
   * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」；同意「按代码写法挑函数 + 停下时往上找调用者」）。
   * 停在按写法挑出的函数（shape）里时，调用它的那几层还在执行：当场问 V8 这个函数里还会执行到的地方（restrictToFunction；从哪里问起见 returnsAhead），
   * 在它们的返回处下断点——同一次请求里它们返回时就记得到返回值（七麦：从异或函数往上，停在拦截器里写 analysis 的那一行）。
   * 最多往上 CLIMB_FRAMES 层，一次记录一共 CLIMB_MAX 个；同一个函数（V8 给的函数位置）只加一次。新加的点按往里追的函数（traced）记，
   * 报给面板（call-record-climbed）：面板把它们当成往里追的起点，求出它们调用的函数后用 setResolve 交回来
   */
  async climb(params, from, gen) {
    const plan = this.plan;
    const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
    if (!plan || frames.length < 2) return;
    const added = [], doc = this.docs;
    const base = this.tick + CLIMB_FRAMES + 1;
    this.tick = base;
    for (let i = 1; i < Math.min(frames.length, CLIMB_FRAMES + 1); i++) {
      if (!this.active || this.past(gen)) break;
      const fr = frames[i];
      const loc = fr?.location;
      const url = String(fr?.url ?? "");
      if (!loc?.scriptId || isWasmFrame(fr) || /^(chrome-extension|devtools):/.test(url)) continue;
      if (/^on[a-z]+$/.test(fr.functionName ?? "")) continue;
      const fl = fr.functionLocation;
      if (!fl || fl.scriptId != null && fl.scriptId !== loc.scriptId) continue;
      const key = climbKey(fr);
      let index = this.climbedAt.get(key);
      if (index === void 0 && (this.climbed.has(key) || this.climbs >= CLIMB_MAX || plan.points.length - this.gone.size >= POINTS_MAX)) continue;
      if (index !== void 0 && this.muted.has(index)) continue;
      const look = await this.returnsAhead(fr);
      if (!this.active || this.past(gen) || doc !== this.docs) break;
      if (!look?.value) continue;
      if (index === void 0) {
        try {
          const at2 = { lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: String(loc.scriptId), ...look.from < look.at ? placeAt(look.text, look.from) : at2 }, restrictToFunction: true });
          if (!this.active || this.past(gen) || doc !== this.docs) break;
          const locs = callerLocations(look, String(loc.scriptId), got?.locations);
          const pick = pickReturns(look.text.src, look.own, look.at, locs.map((l2) => ({ at: scriptOffset(look.text, l2), ret: l2.type === "return" })), RETURNS_MAX);
          const rets = pick.main.map((i2) => locs[i2]), extra = pick.extra.map((i2) => locs[i2]);
          if (!rets.length && !extra.length) {
            look.value = false;
            continue;
          }
          this.climbed.add(key);
          const idx = plan.points.length;
          const label = "调用它的函数 " + (String(fr.functionName ?? "") || "(匿名函数)");
          const point = { label, kind: "traced", what: "fn", scriptId: String(loc.scriptId), .../^https?:/.test(url) ? { url } : {}, start: at2, end: at2 };
          plan.points.push(point);
          this.climbs++;
          const end = (Array.isArray(fr.scopeChain) ? fr.scopeChain : []).find((x) => x?.type === "local")?.endLocation;
          const t = point.url ? look.text : null;
          const tail = rets.some((r) => !!end && samePlace(r, end)) && await this.endsInArrow(point.scriptId, look.text, look.at, locs);
          let ok = false;
          this.climbedIdx.add(idx);
          this.mayWait(idx, fr);
          for (const r of [...rets, ...extra]) if (await this.setReturn(idx, { ...point, doc }, r, !tail && !!end && samePlace(r, end), !!t && /\s/.test(t.src[scriptOffset(t, r)] ?? ""), extra.includes(r))) ok = true;
          if (!this.active) break;
          if (this.past(gen)) {
            this.removeBps(idx);
            this.gone.add(idx);
            break;
          }
          if (!ok) {
            this.muted.add(idx);
            continue;
          }
          index = idx;
          this.climbedAt.set(key, idx);
          this.climbedFn.set(idx, fnPlace(fr));
          this.climbedFrom.set(idx, look.from);
          const calls = point.url ? null : this.nestOf(frames, i);
          if (calls) this.nests.set(idx, { key, scriptId: point.scriptId, calls });
          added.push({ index: idx, label, scriptId: point.scriptId, url, ...at2, ...fl?.scriptId ? { fn: { scriptId: String(fl.scriptId), lineNumber: Number(fl.lineNumber ?? 0), columnNumber: Number(fl.columnNumber ?? 0) } } : {} });
        } catch {
          continue;
        } finally {
          if (this.past(gen)) this.climbed.delete(key);
        }
      } else {
        await this.moreReturns(index, fr, look);
        if (!this.active || this.past(gen)) break;
      }
      if (this.muted.has(index)) continue;
      const at = { depth: frames.length - i, fn: frameFn(fr), below: callersOf(frames, i + 1) };
      const here = (r) => {
        const had = this.openAt.get(r);
        return had?.depth === at.depth && had.fn === at.fn && had.below === at.below;
      };
      const l = this.open.get(index) ?? [];
      if (l.some(here)) continue;
      const own = [...this.open].flatMap(([k, rows]) => this.climbedIdx.has(k) ? [] : rows.filter((r) => here(r) || this.openAt.get(r)?.fn === at.fn && this.mayWait(k, fr)));
      for (const r of own) r.up = true;
      if (own.length) continue;
      const p = plan.points[index];
      if (!p || this.tooHot(index, p)) continue;
      const row = {
        seq: ++this.seq,
        time: Date.now(),
        point: index,
        in: base - i,
        label: p.label,
        kind: "traced",
        what: "fn",
        frames: frames.slice(i, i + 12).map(frameOf),
        // 这时不读它的变量：返回了字符串或字节才读（见 LAZY_MIN_TEXT）
        args: [],
        read: 0
      };
      this.lazyRows.add(row);
      l.push(row);
      if (l.length > 64) this.push(l.shift());
      this.open.set(index, l);
      this.openAt.set(row, at);
    }
    if (added.length) this.hooks.emit({ kind: "call-record-climbed", from, points: added });
  }
  /**
   * 只在能核对函数体和调用位置时查询返回处。循环可能回到前面的 return（见 returnsFrom）；
   * 有完整函数头和作用域范围的表达式箭头、构造函数还可能隐式返回。
   */
  async returnsAhead(fr) {
    const end = fr.scopeChain?.find?.((s) => s?.type === "local")?.endLocation;
    if (!end || end.scriptId != null && end.scriptId !== fr.location.scriptId) return null;
    const h = await this.headOf(fr).catch(() => null), at = h ? scriptOffset(h.text, fr.location) : -1;
    if (!h || at < h.body || at >= h.end || scriptOffset(h.text, end) !== h.end) return null;
    const had = h.ahead.get(at);
    if (had !== void 0) return had;
    const hash = this.hashOf(String(fr.functionLocation?.scriptId ?? fr.location?.scriptId ?? "")), key = hash + " " + h.fn;
    let own = hash ? this.owns.get(key) : void 0;
    if (own === void 0) {
      own = ownReturns(h.src, h.body, h.end);
      if (hash) this.owns.set(key, own);
    }
    const arrow = !own && bareArrow(h.src, h.body, h.fn) >= 0;
    const ctor = own && /(?<![\w$.])constructor\s*$/.test(h.src.slice(Math.max(0, h.fn - 40), h.fn));
    const got = own || arrow ? {
      text: h.text,
      own: own ?? { returns: [], loops: [] },
      at,
      end: h.end,
      ...own && !ctor ? returnsFrom(h.src, own, at) : { from: at, value: true }
    } : null;
    h.ahead.set(at, got);
    return got;
  }
  /**
   * 以前找到过的调用者，这次停在它里面更前面的地方（if (a) return f(x); return g(x); 先停在后一处的）：这里到那里之间的返回处还没下，现在下。不下的话这一次返回时不停，
   * 开着的那一条会当成后一次调用的，别处调用的都算到它里面去
   */
  async moreReturns(index, fr, look) {
    const p = this.plan?.points[index], to = this.climbedFrom.get(index), doc = this.docs;
    if (!p || to === void 0 || look.from >= to) return;
    if (!look.own.returns.some((r) => r.end < to && (r.at >= look.from || r.end >= look.at))) return;
    const got = await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: String(fr.location.scriptId), ...placeAt(look.text, look.from) }, end: { scriptId: String(fr.location.scriptId), ...placeAt(look.text, to) }, restrictToFunction: true }).catch(() => null);
    if (!Array.isArray(got?.locations) || doc !== this.docs) return;
    this.climbedFrom.set(index, look.from);
    const locs = callerLocations(look, String(fr.location.scriptId), got.locations), pick = pickReturns(look.text.src, look.own, to, locs.map((l) => ({ at: scriptOffset(look.text, l), ret: l.type === "return" })), RETURNS_MAX);
    for (const i of pick.extra) await this.setReturn(index, { ...p, scriptId: String(fr.location.scriptId), doc }, locs[i], false, !!p.url && /\s/.test(look.text.src[scriptOffset(look.text, locs[i])] ?? ""), true);
  }
  /**
   * 调用栈第 i 帧往外，到这份脚本的最外层代码为止的每一层函数（Nest 的 calls）；中间隔着别的脚本、到不了最外层的给 null。
   * 最外层代码：V8 给的作用域里没有 local（Chrome 159 实测：函数都有，最外层、eval、模块都没有）
   */
  nestOf(frames, i) {
    const id = String(frames[i]?.location?.scriptId ?? "");
    const out = [];
    for (let k = i; ; k++) {
      const f = frames[k];
      const scopes = Array.isArray(f?.scopeChain) ? f.scopeChain : [];
      if (!scopes.length || String(f.location?.scriptId ?? "") !== id) return null;
      const own = scopes.find((x) => x?.type === "local");
      if (!own) return out;
      const call = frames[k + 1]?.location;
      if (!f.functionLocation || !own.endLocation || !call) return null;
      out.push({ fn: f.functionLocation, end: own.endLocation, call });
    }
  }
  /**
   * 往上找到的调用者返回了（页面已经继续）：它以后不会再执行的话，撤掉它的断点。一份脚本的最外层代码只执行一次（调试器开着时，同一个文件写在两个
   * script 里、同一段代码 eval 几次，都是各自的一份：Chrome 159 实测）；写在那里面、写出来当场调用的函数也只有这一次（calledOnce）。
   * 断点是按脚本编号下在这一份脚本上的，刷新后是新的一份、停下时重新找，所以什么也不少记。万一还是又执行了：停下时照新找到的调用者重新下
   */
  async dropOnce(index) {
    const n = this.nests.get(index);
    if (!n) return;
    this.nests.delete(index);
    if (n.calls.length) {
      const s = await this.sourceOf(n.scriptId);
      if (!s || !n.calls.every((c) => calledOnce(s.src, scriptOffset(s, c.fn), scriptOffset(s, c.end), scriptOffset(s, c.call)))) return;
    }
    if (this.climbedAt.get(n.key) !== index) return;
    this.climbed.delete(n.key);
    this.climbedAt.delete(n.key);
    this.removeBps(index);
    this.gone.add(index);
  }
  /** 面板求出了往上找到的函数调用的函数（表达式原文）：它下一次停下时在那一帧里求（同 resolveCallees） */
  setResolve(index, resolve) {
    const p = this.plan?.points[index];
    if (!p || this.resolved.has(index) || !resolve.length) return;
    p.resolve = resolve.slice(0, RESOLVE_MAX);
  }
  /**
   * 这个函数里调用的函数：在这一帧里只读地求表达式（读变量、读属性；throwOnSideEffect 固定为 true，会改东西的求不出来、跳过），
   * 是页面脚本里的函数的，读它的 [[FunctionLocation]]（bind 过的读 [[TargetFunction]] 的）。每个函数只求一次
   */
  async resolveCallees(top, index, p, gen) {
    if (!p.resolve?.length || this.resolved.has(index) || !top?.callFrameId || this.past(gen)) return;
    this.resolved.add(index);
    const exprs = p.resolve.slice(0, RESOLVE_MAX), doc = this.docs;
    const got = await Promise.all(exprs.map(async (expr) => {
      try {
        const r = await this.read(gen, "Debugger.evaluateOnCallFrame", { callFrameId: top.callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        let o = r?.result;
        if (r?.exceptionDetails || !o) return null;
        for (let hop = 0; hop < 3 && o?.type === "function" && o.objectId; hop++) {
          const pr = await this.read(gen, "Runtime.getProperties", { objectId: o.objectId, ownProperties: true });
          const ips = Array.isArray(pr?.internalProperties) ? pr.internalProperties : [];
          const loc = ips.find((x) => x?.name === "[[FunctionLocation]]")?.value?.value;
          if (loc?.scriptId) return { expr, scriptId: String(loc.scriptId), lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          o = ips.find((x) => x?.name === "[[TargetFunction]]")?.value;
        }
        return null;
      } catch {
        return null;
      }
    }));
    this.releaseGroup(gen);
    if (doc !== this.docs || this.missed.has(gen)) {
      this.resolved.delete(index);
      return;
    }
    this.hooks.emit({ kind: "call-record-found", point: index, found: got.filter((x) => !!x), tried: exprs.length });
  }
  /** 一帧的局部变量：字符串、数字当场记下（太长的只记样子）；对象先不读，记下要读的，由调用的地方和别的帧、this 的一起读（readObjects） */
  async scanLocals(frame, index, gen, light = false, nums = false, lits, cap = 0) {
    const scope = (frame.scopeChain ?? []).find((s) => s.type === "local");
    const vars = /* @__PURE__ */ new Map(), longs = [];
    if (!scope?.object?.objectId) return { slots: [], objects: [], vars, longs };
    const props = await this.read(gen, "Runtime.getProperties", { objectId: scope.object.objectId, ownProperties: true }, true);
    const maxObjects = index === 0 ? 4 : light ? 0 : 2;
    const slots = [];
    const objs = [];
    let objects = 0, strings = 0;
    const list = (props?.result ?? []).slice(0, 40);
    for (let at = 0; at < list.length; at++) {
      const pr = list[at];
      const v = pr?.value;
      if (!v) continue;
      const name = String(pr.name);
      vars.set(name, v.type === "object" && v.subtype !== "null");
      const pos = index === 0 ? { at } : {};
      if (v.type === "string") {
        const s = String(v.value ?? "");
        if (s.length > (index === 0 ? MAX_TEXT : MAX_TEXT_UP)) {
          if (longs.length < LONGS_MAX) longs.push({ name, frame: index, ...pos, ...longText(s) });
        } else if (strings < 12 && s.length > 0) {
          strings++;
          slots.push([{ name, frame: index, s, ...pos }]);
        }
      } else if (lits && !nums && (v.type === "number" || v.type === "boolean")) {
        lits.push({ name, text: String(v.unserializableValue ?? v.value), at });
      } else if (nums && (v.type === "number" || v.type === "bigint")) {
        const h = intHex(v);
        if (h) slots.push([{ name, frame: index, h, big: true }]);
      } else if (v.type === "object" && v.objectId && v.subtype !== "null" && objects < maxObjects && !(cap && sizeOf(v) > cap)) {
        objects++;
        slots.push({ obj: objs.push({ objectId: String(v.objectId), ...v.subtype ? { subtype: String(v.subtype) } : {} }) - 1, name, frame: index, pos });
      }
    }
    return { slots, objects: objs, vars, longs };
  }
  /** scanLocals 记下的对象读完以后（reads 与 scan.objects 一一对应）：按原来的先后排成这一帧的值，最多 16 个 */
  localValues(scan2, reads) {
    return scan2.slots.flatMap((x) => Array.isArray(x) ? x : objectValues(reads[x.obj] ?? null, x.name, x.frame, x.pos)).slice(0, 16);
  }
  /** 一帧的局部作用域里的字符串和字节（入口处别的局部变量还没有值，读到的就是参数） */
  async readLocals(frame, index, gen, light = false, nums = false, lits, cap = 0) {
    const scan2 = await this.scanLocals(frame, index, gen, light, nums, lits, cap);
    return { args: this.localValues(scan2, await this.readObjects(scan2.objects, gen)), longs: scan2.longs };
  }
  async readObject(objectId, gen) {
    try {
      const r = await this.read(gen, "Runtime.callFunctionOn", { objectId, functionDeclaration: readFn(OBJECT_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
      return r?.result?.type === "string" && !r.exceptionDetails ? String(r.result.value) : null;
    } catch {
      return null;
    }
  }
  /**
   * 一次停下要读的几个对象一次读完（OBJECTS_READER），结果与 refs 一一对应。V8 按副作用拒绝了其中一个（整次求值都终止，里面的
   * try/catch 接不住）、不在同一个执行环境里（V8 不让把别的环境的对象当参数传）或者结果对不上：退回一个一个读，读到的与原来相同。
   * Proxy（如 Vue 3 的响应式对象、组件实例 this）读属性要调页面的拦截函数，多半按副作用被拒：单独读，不连累一起读的
   */
  async readObjects(refs, gen) {
    const alone = refs.map((x) => x.subtype === "proxy" ? this.readObject(x.objectId, gen) : null);
    const ids = refs.filter((x) => x.subtype !== "proxy").map((x) => x.objectId);
    let got = null;
    if (ids.length >= 2) {
      try {
        const r = await this.read(gen, "Runtime.callFunctionOn", { objectId: ids[0], functionDeclaration: readFn(OBJECTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
        got = r?.result?.type === "string" && !r.exceptionDetails ? splitReads(String(r.result.value), ids.length) : null;
      } catch {
        got = null;
      }
    }
    let k = 0;
    return Promise.all(refs.map((x, i) => alone[i] ?? (got ? got[k++] : this.readObject(x.objectId, gen))));
  }
  /** 几个类数组里的字符串一次读完（STRINGS_LISTS_READER），结果与 ids 一一对应；读不成退回一个一个读（STRINGS_READER） */
  async readLists(ids, gen) {
    const one = async (objectId) => {
      try {
        const r = await this.read(gen, "Runtime.callFunctionOn", { objectId, functionDeclaration: readFn(STRINGS_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
        return Array.isArray(r?.result?.value) && !r.exceptionDetails ? r.result.value.filter((x) => typeof x === "string") : [];
      } catch {
        return [];
      }
    };
    if (ids.length < 2) return Promise.all(ids.map(one));
    try {
      const r = await this.read(gen, "Runtime.callFunctionOn", { objectId: ids[0], functionDeclaration: readFn(STRINGS_LISTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
      const v = r?.result?.value;
      if (!r?.exceptionDetails && Array.isArray(v) && v.length === ids.length && v.every((x) => Array.isArray(x))) return v.map((x) => x.filter((y) => typeof y === "string"));
    } catch {
    }
    return Promise.all(ids.map(one));
  }
  async readReturn(top, row, gen) {
    row.out = ++this.tick;
    const t0 = Date.now();
    try {
      await this.readReturnValue(top, row, gen);
    } finally {
      row.paused = (row.paused ?? 0) + Date.now() - t0;
    }
  }
  /**
   * 2026-12-16：async 函数停在返回处时，返回的 Promise 多半已经完成了，结果就是等它的人（await、then）拿到的值。还没完成的（return 的是另一个 Promise）给 null。
   * Chrome 159 实测：有没有 await、提前返回、箭头函数、方法都一样。原来只写「返回的是 Promise」，这种签名函数的返回值一直没有，加密位置也就定不了；连着几次还当成
   * 不返回字符串的工具函数撤掉
   */
  async settledValue(v, gen) {
    if (v?.subtype !== "promise" || !v.objectId) return null;
    const r = await this.read(gen, "Runtime.getProperties", { objectId: String(v.objectId), ownProperties: true }).catch(() => null);
    const of = (name) => (Array.isArray(r?.internalProperties) ? r.internalProperties : []).find((x) => x?.name === name)?.value;
    return of("[[PromiseState]]")?.value === "fulfilled" ? of("[[PromiseResult]]") ?? null : null;
  }
  async readReturnValue(top, row, gen) {
    const v = top.returnValue;
    if (!v) {
      row.note = "没读到返回值";
      return;
    }
    if (v.type === "string") {
      const s = String(v.value ?? "");
      if (s.length <= MAX_TEXT) row.ret = { s };
      else row.note = "返回值太长（" + s.length + " 个字符），没有记";
    } else if (v.type === "bigint" && intHex(v)) row.ret = { h: intHex(v), big: true };
    else if (v.type === "number" || v.type === "bigint") row.ret = { s: String(v.unserializableValue ?? v.value) };
    else if (v.type === "object" && v.objectId && v.subtype !== "null") {
      if (this.lazyRows.has(row) && sizeOf(v) > LAZY_MAX_BYTES) {
        row.note = "返回的数组有 " + sizeOf(v) + " 项，太长，没有记";
        return;
      }
      const skip = NOT_BYTES.has(String(v.subtype ?? "")), r = skip ? null : await this.readObject(v.objectId, gen);
      if ((!skip || v.subtype === "promise") && r === null && this.missed.has(gen)) row.note = CUT + "，返回值没有记";
      else if (r && r[0] === "h") row.ret = { h: r.slice(1) };
      else if (r && r[0] === "n" && r.length > 1) row.ret = { h: r.slice(1), big: true };
      else row.note = v.subtype === "promise" ? "返回的是 Promise（结果要等它完成，没有记）" : "返回的是 " + String(v.className ?? "对象") + "，不是字符串或字节";
    }
  }
  push(row) {
    this.outbox.push(row);
    if (this.outbox.length >= 50) {
      this.flush();
      return;
    }
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.outbox.length === 0) return;
    const rows = this.outbox;
    this.outbox = [];
    this.hooks.emit({ kind: "call-record-rows", rows });
  }
  /**
   * 2026-12-17 用户（剑鱼标讯，解密位置标成了解密钥的那一处）：进去了还没返回的（停在 await、返回时分不清是哪一次的、抛了异常的），进去时读到的参数早就有了，只是要等返回、
   * 停止记录才交出去。面板找拿着一段密文的那次解密调用时，先问一下这里：手里有这段文本（find）的几次。给的是拷贝，它们返回时照旧补上返回值交出去
   */
  openWith(find) {
    this.flush();
    const holds = (r) => r.args.some((x) => x.s !== void 0 ? x.s.length === find.n && sameLong(longText(x.s), find) : !!find.hex && !x.big && !!x.h?.startsWith(find.hex)) || !!r.longs?.some((x) => sameLong(x, find));
    return [...this.open.values()].flat().filter(holds).map((r) => ({ ...r }));
  }
  /** 进了还没返回的（抛了异常、还在运行）：照已经读到的发出去 */
  flushOpen() {
    for (const l of this.open.values()) for (const row of l) this.outbox.push(this.noReturn(row));
    this.open.clear();
    for (const o of this.wasmOpen) {
      o.row.note = "没等到返回";
      this.outbox.push(o.row);
    }
    this.wasmOpen = [];
  }
  async stop(reason) {
    if (!this.active) return this.ending ?? void 0;
    this.active = false;
    this.ending = this.end(reason);
    try {
      await this.ending;
    } finally {
      this.ending = null;
    }
  }
  async end(reason) {
    this.probe = null;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.dropInstr();
    const ids = [...this.ebps.keys(), ...[...this.bps].filter(([, b]) => !b.via).map(([id]) => id), ...this.wbps.keys(), ...this.wasmBps.keys(), ...this.pbps.keys(), ...[...this.sites.values(), ...this.over ? [this.over] : []].map((x) => x.id).filter(Boolean)];
    for (const id of ids) this.retire(id);
    this.over = null;
    this.bps.clear();
    this.ebps.clear();
    this.evalSites.clear();
    this.once.clear();
    this.forgetLoops();
    this.late.clear();
    this.planned.clear();
    this.checked.clear();
    this.nests.clear();
    this.wbps.clear();
    this.pbps.clear();
    this.primOpen = [];
    this.wasmBps.clear();
    const stale = /* @__PURE__ */ new Set();
    for (const b of this.wasmAt.values()) if (this.wasmStale.has(b.sid)) {
      this.leftovers.add(b.sid, [b.col]);
      stale.add(b.sid);
    }
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    try {
      await this.busy;
    } catch {
    }
    await Promise.allSettled(this.arming);
    await this.dropFirstStmt();
    await Promise.all(ids.map((id) => this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => void 0)));
    for (const sid of stale) if (this.wasmLive.has(sid)) await this.leftovers.sweep(this.send, sid);
    await this.setCache(false);
    void this.send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => void 0);
    if (this.heapVia === "on") {
      this.heapVia = void 0;
      await this.send("Performance.disable", {}).catch(() => void 0);
    }
    this.flushOpen();
    this.flush();
    this.hooks.emit({ kind: "call-record-stopped", reason, total: this.seq });
  }
  /**
   * 页面刷新、跳转：按地址下的断点还在（V8 在新加载的同一个脚本里重新放上），继续记录；按脚本编号下的随旧文档失效。
   * 调试器断开：全部失效，记录结束
   */
  reset(reason) {
    this.onResumed();
    this.docs++;
    this.lastGen = this.pauseGen;
    this.wasmLive.clear();
    if (!reason.startsWith("page")) this.leftovers.clear();
    if (!this.active) return;
    this.flushOpen();
    this.flush();
    if (reason.startsWith("page")) {
      for (const [id, b] of [...this.bps]) if (!b.byUrl) this.bps.delete(id);
      this.ebps.clear();
      this.evalSites.clear();
      this.dropInstr();
      if (this.plan) {
        for (let i = 0; i < this.plan.points.length; i++) if (this.byLocation(i)) this.gone.add(i);
      }
      for (const k of [...this.climbed]) if (!k.startsWith("url:")) this.climbed.delete(k);
      for (const k of [...this.climbedAt.keys()]) if (!k.startsWith("url:")) this.climbedAt.delete(k);
      this.climbs = this.climbedAt.size;
      this.recent.clear();
      this.watchRecent.clear();
      for (const f of this.wasmFns) f.recent = [];
      for (const [i, l] of [...this.late]) {
        const p = this.plan?.points[i];
        if (!p?.url && !p?.hash) {
          this.late.delete(i);
          continue;
        }
        l.ins.clear();
        l.entered = false;
      }
      this.nests.clear();
      this.waiting.clear();
      this.sources.clear();
      this.heads.clear();
      this.checked.clear();
      for (const pl of this.planned.values()) pl.sid = "";
      for (const b of this.bps.values()) {
        delete b.in;
        delete b.old;
        delete b.right;
      }
      this.copies.clear();
      this.forgetLoops();
      for (const i of [...this.once]) if (this.byLocation(i)) this.once.delete(i);
      else void this.entryOn(i, [], true);
      for (const b of this.strays.splice(0)) {
        const p = this.plan?.points[b.point];
        if (!p || this.muted.has(b.point)) continue;
        const put = this.setAt(b.point, p, b.at, b.role, b).catch(() => null);
        if (b.role === "entry" && this.planned.get(b.point)?.loop) void this.settleEntry(b.point + " ", put);
      }
      for (const b of this.wasmAt.values()) this.wasmStale.add(b.sid);
      this.wbps.clear();
      this.pbps.clear();
      this.primOpen = [];
      this.watchArmed = false;
      this.hookedNow = null;
      this.primArmedAt = 0;
      this.primsSlow = false;
      this.primsOff = false;
      this.heapMin = null;
      this.heapAt = 0;
      this.heapSoft = false;
      this.heapOver = 0;
      this.heapHard = 0;
      const later = [...this.planned].some(([i, pl]) => !!pl.hash && !!this.plan?.points[i]?.url);
      if (this.starting || this.bps.size > 0 || this.late.size > 0 || later || this.wasmBps.size > 0 || this.watches.length > 0 && this.firstStmt) return;
      reason = "页面刷新或跳转，要记录的函数都在没有地址的脚本里，记录结束";
    } else reason = "调试器断开，记录结束";
    this.active = false;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.bps.clear();
    this.wbps.clear();
    this.wasmBps.clear();
    this.pbps.clear();
    this.primOpen = [];
    if (reason.startsWith("页面")) for (const b of this.wasmAt.values()) this.leftovers.add(b.sid, [b.col]);
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    if (reason.startsWith("页面")) {
      void this.dropFirstStmt();
      void this.setCache(false);
      this.discard(this.over?.id ?? "");
    } else {
      this.firstStmt = null;
      this.cacheOff = false;
    }
    this.over = null;
    this.hooks.emit({ kind: "call-record-stopped", reason, total: this.seq });
  }
}
const isTinyAnonymous = (p) => !p.url && (typeof p.length === "number" ? p.length < 500 : p.endLine === p.startLine && p.endColumn - p.startColumn < 500);
const tinyKey = (p) => (p.hash || p.scriptId) + ":" + (p.length ?? "");
class RecentTiny {
  constructor(copies = 200, total = 2e4) {
    this.copies = copies;
    this.total = total;
  }
  keyOf = /* @__PURE__ */ new Map();
  idsOf = /* @__PURE__ */ new Map();
  add(key, id) {
    if (this.keyOf.has(id)) return [];
    const ids = this.idsOf.get(key) ?? /* @__PURE__ */ new Set(), gone = [];
    this.idsOf.set(key, ids);
    ids.add(id);
    this.keyOf.set(id, key);
    if (ids.size > this.copies) gone.push(this.drop(first(ids)));
    if (this.keyOf.size > this.total) gone.push(this.drop(first(this.keyOf)));
    return gone;
  }
  drop(id) {
    const key = this.keyOf.get(id), ids = this.idsOf.get(key);
    this.keyOf.delete(id);
    ids.delete(id);
    if (!ids.size) this.idsOf.delete(key);
    return id;
  }
}
const first = (x) => x.keys().next().value;
class TinyForward {
  constructor(send, now = 50, ms = 500, max = 4e3) {
    this.send = send;
    this.now = now;
    this.ms = ms;
    this.max = max;
  }
  held = /* @__PURE__ */ new Map();
  sent = 0;
  timer = null;
  push(key, m) {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.sent = 0;
      this.flush();
    }, this.ms);
    if (this.sent < this.now) {
      this.sent++;
      this.send(m);
      return;
    }
    this.held.delete(key);
    this.held.set(key, m);
    if (this.held.size > this.max) this.held.delete(this.held.keys().next().value);
  }
  /** 攒着的现在就转（页面停下来之前：面板要先知道这些脚本） */
  flush() {
    const all = [...this.held.values()];
    this.held.clear();
    for (const m of all) this.send(m);
  }
  /** 攒着的不要了（页面换了） */
  clear() {
    this.held.clear();
  }
}
class FloodMeter {
  constructor(perSec = 5e3, secs = 5, now = Date.now) {
    this.perSec = perSec;
    this.secs = secs;
    this.now = now;
    this.counts = new Array(secs).fill(0);
    this.stamps = new Array(secs).fill(-Infinity);
  }
  counts;
  stamps;
  done = false;
  add() {
    if (this.done) return false;
    const s = Math.floor(this.now() / 1e3), slot = (s % this.secs + this.secs) % this.secs;
    if (this.stamps[slot] !== s) {
      this.stamps[slot] = s;
      this.counts[slot] = 0;
    }
    this.counts[slot]++;
    if (this.counts[slot] % 64 || this.total() < this.perSec * this.secs) return false;
    this.done = true;
    return true;
  }
  /** 最近 secs 秒里一共多少段 */
  total() {
    const s = Math.floor(this.now() / 1e3);
    let t = 0;
    for (let i = 0; i < this.secs; i++) if (s - this.stamps[i] < this.secs) t += this.counts[i];
    return t;
  }
}
const CHALLENGE_STATUSES = /* @__PURE__ */ new Set([202, 401, 403, 412, 429, 503]);
const REDIRECTS = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
const CHALLENGE_SCRIPT_MAX = 3e6;
const CHALLENGE_HTML_MAX = 512e3;
const ROUND_HTML_MAX = 8e6;
const MAX_REQUESTS = 300;
const MAX_SAMPLE_PATHS = 60;
const MAX_SAMPLE_CHARS = 16e6;
const MAX_SAMPLE_TRIES = 5;
const MAX_SAMPLE_MORE = 6;
const MAX_MORE_CHARS = MAX_SAMPLE_CHARS / 2;
const MAX_SAMPLE_BLOB = 1e6;
const BODY_WAIT_MS = 15e3;
const HTML_MIME = /^(text\/html|application\/xhtml\+xml)$/i;
const utf8Len = (s) => new TextEncoder().encode(s).length;
const bytesOf = (bin) => Uint8Array.from(bin, (c) => c.charCodeAt(0));
const headerOf = (h, name) => String(Object.entries(h && typeof h === "object" ? h : {}).find(([k]) => k.toLowerCase() === name)?.[1] ?? "");
function bodyBytes(req) {
  const list = Array.isArray(req.postDataEntries) ? req.postDataEntries : [];
  if (list.length && list.every((e) => typeof e?.bytes === "string")) {
    try {
      return bytesOf(list.map((e) => atob(e.bytes)).join(""));
    } catch {
    }
  }
  return typeof req.postData === "string" ? new TextEncoder().encode(req.postData) : req.hasPostData ? void 0 : null;
}
const hostOf = (u) => {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return "";
  }
};
function headerPairs(h) {
  const out = [];
  for (const [k, v] of Object.entries(h ?? {})) for (const line of String(v).split("\n")) out.push([k, line]);
  return out;
}
function whyNotSame(p, n) {
  const after = n.requestedAt - p.doc.at;
  if (n.initiatorType === "other" || !n.initiatorType) return "412 之后的那次加载是浏览器发起的（手动刷新、地址栏打开这种，发起方是 " + (n.initiatorType || "空的") + "），不是这一页自己重新打开的，不算同一次页面打开";
  if (n.gesture) return "412 之后的那次加载带着用户手势（点了链接、按钮这种），不是这一页自己重新打开的，不算同一次页面打开";
  if (after > STAGE2_WINDOW_MS) return "412 之后的那次加载在 412 返回 " + Math.round(after / 1e3) + " 秒之后才发出，不算同一次页面打开";
  if (p.doc.status !== 412 && hostOf(n.url) !== hostOf(p.doc.url)) return "接着那次加载打开的是另一个网站";
  return null;
}
function createRoundCapture(deps) {
  const key = (tabId, id) => tabId + "|" + id;
  const docs = /* @__PURE__ */ new Map();
  const loads = /* @__PURE__ */ new Map();
  const frames = /* @__PURE__ */ new Map();
  const subs = /* @__PURE__ */ new Map();
  const calls = /* @__PURE__ */ new Map();
  const lengths = /* @__PURE__ */ new Map();
  const heads = /* @__PURE__ */ new Map();
  const extras = /* @__PURE__ */ new Map();
  const reqCookies = /* @__PURE__ */ new Map();
  const uas = /* @__PURE__ */ new Map();
  const done = /* @__PURE__ */ new Set();
  const trim = (m, max) => {
    while (m.size > max) m.delete(m.keys().next().value);
  };
  const say = (tabId, event) => {
    if (deps.attached(tabId)) deps.emit(tabId, event);
  };
  const text = async (tabId, requestId) => deps.bodyText(await deps.send(tabId, "Network.getResponseBody", { requestId }, BODY_WAIT_MS));
  function drop(k) {
    extras.delete(k);
    reqCookies.delete(k);
    uas.delete(k);
    done.add(k);
    trim(done, 200);
  }
  function later(l, f) {
    if (l.queue) l.queue.push(f);
    else f();
  }
  function route(l, f) {
    if (l.queue) l.queue.push(() => route(l, f));
    else if (l.from) f();
    else if (l.first === null) {
      if (l.held.length < 3e3) l.held.push(f);
    } else if (l.first && l.doc?.status !== 412) f();
  }
  function settle(l, first2, rm = []) {
    if (l.first !== null) return;
    l.first = first2;
    l.rm = new Set(rm.map(noHash));
    const held = l.held, waiting = l.waiting;
    l.held = [];
    l.waiting = [];
    for (const f of held) route(l, f);
    for (const n of waiting) {
      const q = n.queue ?? [];
      n.queue = null;
      link(n);
      for (const f of q) f();
    }
  }
  function link(n) {
    const p = n.before;
    if (!p?.first || !p.doc) return;
    const why = whyNotSame(p, n);
    if (!why) n.from = p;
    if (!why || p.doc.status === 412) say(n.tabId, { kind: "round-stage2-start", from: p.loaderId, loaderId: n.loaderId, url: n.url, linked: !why, ...why ? { why } : {}, initiatorType: n.initiatorType, requestedAt: n.requestedAt });
  }
  function open(tabId, p, url) {
    const requestId = String(p.requestId), loaderId = String(p.loaderId ?? ""), frameId = String(p.frameId ?? ""), fk = key(tabId, frameId);
    const cur = frameId ? frames.get(fk) ?? null : null;
    const before = cur && !cur.doc ? cur.before : cur;
    for (const x of [cur, before]) if (x) loads.delete(key(tabId, x.loaderId));
    if (before && before.first !== null) before.before = null;
    const l = {
      tabId,
      requestId,
      loaderId,
      frameId,
      url,
      initiatorType: String(p.initiator?.type || ""),
      gesture: !!p.hasUserGesture,
      requestedAt: Date.now(),
      doc: null,
      challenge: false,
      ended: false,
      before,
      first: null,
      from: null,
      queue: null,
      held: [],
      waiting: [],
      rm: /* @__PURE__ */ new Set(),
      order: 0,
      bytes: 0,
      seen: /* @__PURE__ */ new Set(),
      calls: 0,
      sampled: /* @__PURE__ */ new Map(),
      samples: 0,
      sampleChars: 0
    };
    frames.delete(fk);
    if (frameId) frames.set(fk, l);
    if (frames.size > 300) {
      for (const [k, x] of frames) if (x !== l && x.first === false) {
        frames.delete(k);
        break;
      }
    }
    if (loaderId) loads.set(key(tabId, loaderId), l);
    trim(loads, 400);
    docs.set(key(tabId, requestId), l);
    trim(docs, 200);
    if (before && before.first === null) {
      l.queue = [];
      before.waiting.push(l);
    } else link(l);
    return l;
  }
  function responded(l) {
    const d = l.doc;
    if (l.from) {
      if (d.status !== 200 || !d.html) say(l.tabId, { kind: "round-stage2-doc", from: l.from.loaderId, loaderId: l.loaderId, status: d.status, mimeType: d.mimeType, url: d.url });
      if (d.status === 200) {
        settle(l, false);
        return;
      }
      l.from = null;
      l.order = 0;
      l.bytes = 0;
      l.seen.clear();
    }
    if (d.status === 412) settle(l, true);
    else if (!d.html || !/^https?:/i.test(d.url)) settle(l, false);
  }
  function docFinished(l) {
    const k = key(l.tabId, l.requestId);
    docs.delete(k);
    l.ended = true;
    const d = l.doc;
    const need = !!d && (l.challenge || d.html && (!!l.queue || !!l.from || l.first !== false));
    if (!need) {
      drop(k);
      if (!d) settle(l, false);
      return;
    }
    void text(l.tabId, l.requestId).catch(() => null).then((t) => later(l, () => judged(l, t)));
  }
  function judged(l, t) {
    const d = l.doc, k = key(l.tabId, l.requestId);
    if (l.from) {
      void stage2Html(l, l.from, t).catch(() => void 0);
      return;
    }
    const rm = t ? riverPage(t, d.url) : null;
    const b = l.before, prev = rm && d.status === 200 && b?.from && b.doc && !whyNotSame(b, l) ? { loaderId: b.loaderId, requestedAt: l.requestedAt, initiatorType: l.initiatorType } : null;
    settle(l, !!rm, rm ?? []);
    if (!rm && !l.challenge) {
      drop(k);
      return;
    }
    void (async () => {
      const round = d.status === 412 || rm ? await metaOf2(l) : void 0;
      drop(k);
      if (!t && !round) return;
      const html = t ?? "", max = rm ? ROUND_HTML_MAX : CHALLENGE_HTML_MAX;
      say(l.tabId, { kind: "network-document-html", requestId: l.requestId, url: d.url, status: d.status, html: html.slice(0, max), ...html.length > max ? { truncated: true } : {}, ...rm ? { river: true } : {}, ...round ? { round } : {}, ...prev ? { prev } : {} });
    })().catch(() => void 0);
  }
  async function stage2Html(l, from, t) {
    const d = l.doc, at = { kind: "round-stage2-doc", from: from.loaderId, loaderId: l.loaderId, status: d.status, mimeType: d.mimeType, url: d.url };
    const meta = await metaOf2(l);
    drop(key(l.tabId, l.requestId));
    if (t === null) {
      say(l.tabId, { ...at, why: "200 的正文没取到（页面又换了文档，浏览器不留了）" });
      return;
    }
    say(l.tabId, { ...at, html: t.slice(0, ROUND_HTML_MAX), ...t.length > ROUND_HTML_MAX ? { truncated: true } : {}, meta });
  }
  async function metaOf2(l) {
    const k = key(l.tabId, l.requestId), d = l.doc;
    for (let t = 0; !extras.has(k) && !d.noExtra && t < 20; t++) await new Promise((ok) => setTimeout(ok, 100));
    const extra = extras.get(k);
    const headers = headerPairs(extra?.headers ?? d.headers);
    const blocked = extra?.blocked ?? [];
    const refused = new Set(blocked.map((b) => b.line.trim()));
    const rc = reqCookies.get(k), host = hostOf(d.url);
    return {
      loaderId: l.loaderId || null,
      protocol: d.protocol,
      statusText: d.statusText,
      headersText: extra?.headersText ?? null,
      headers,
      setCookies: extra ? headers.filter(([h, v]) => h.toLowerCase() === "set-cookie" && !refused.has(v.trim())).map(([, v]) => parseSetCookie(v)).filter((c) => !!c) : [],
      ...blocked.length ? { blockedSetCookies: blocked.map((b) => ({ name: parseSetCookie(b.line)?.name ?? "", reasons: b.reasons })) } : {},
      extraInfo: !!extra,
      requestCookies: rc && !d.noExtra && (!rc.host || !host || rc.host === host) ? rc.list : null,
      userAgent: uas.get(k) ?? null,
      capturedAt: d.at
    };
  }
  function note(l, p) {
    route(l, () => {
      if (l.seen.size >= MAX_REQUESTS) return;
      const headers = p.request.headers && typeof p.request.headers === "object" ? Object.entries(p.request.headers).map(([name, value]) => ({ name, value: String(value) })) : [];
      const o = observedRequest({ method: String(p.request.method || ""), type: String(p.type || ""), url: String(p.request.url || ""), headers, body: deps.postBody(p.request) });
      const s2 = JSON.stringify(o);
      if (!o || l.seen.has(s2)) return;
      l.seen.add(s2);
      say(l.tabId, { ...l.from ? { kind: "round-stage2-request", from: l.from.loaderId } : { kind: "round-page-request" }, loaderId: l.loaderId, request: o });
    });
    const url = String(p.request.url || ""), k = key(l.tabId, String(p.requestId));
    if ((p.type === "XHR" || p.type === "Fetch") && (l.first !== false || l.from) && !calls.has(k)) {
      const o = observedRequest({ method: "", type: "", url, headers: [], body: null });
      if (o) calls.set(k, { load: l, path: o.host + o.path, what: { id: String(p.requestId), order: ++l.calls, method: String(p.request.method || ""), type: p.type, url, headers: Object.entries(p.request.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })), body: bodyBytes(p.request), status: 0, responseType: "" } });
      trim(calls, 500);
    }
    if (p.type !== "Script" || !/^https?:/i.test(url)) return;
    const known = subs.get(k);
    if (known) {
      known.url = url;
      return;
    }
    if (l.first === false && !l.from && !l.challenge) return;
    const s = { load: l, first: url, url, documentURL: String(p.documentURL || ""), status: 0, challenge: l.challenge && Date.now() - l.doc.at < 6e4, rm: false, say: null };
    subs.set(k, s);
    trim(subs, 500);
    route(l, () => listScript(l, s));
  }
  function listScript(l, s) {
    if (!l.from && l.rm.has(noHash(s.first))) {
      s.rm = true;
      return;
    }
    const at = l.from ? { kind: "round-stage2-script", from: l.from.loaderId } : { kind: "round-page-script" };
    const order = ++l.order;
    const tell = (x) => say(l.tabId, { ...at, loaderId: l.loaderId, order, url: s.url, ...x });
    if (order > STAGE2_MAX_SCRIPTS) {
      tell({ dropped: l.from ? STAGE2_CAP_COUNT : PAGE_CAP_COUNT });
      return;
    }
    s.say = tell;
    tell({ pending: true });
  }
  function scriptFinished(s, requestId) {
    const l = s.load;
    let got = null;
    const source = () => got ??= text(l.tabId, requestId);
    const asChallenge = () => {
      void source().then((js) => {
        if (js) say(l.tabId, { kind: "network-challenge-script", requestId, url: s.first, documentURL: s.documentURL, status: s.status, source: js.slice(0, CHALLENGE_SCRIPT_MAX), ...js.length > CHALLENGE_SCRIPT_MAX ? { truncated: true } : {}, loaderId: l.loaderId });
      }).catch(() => void 0);
    };
    if (s.challenge) asChallenge();
    if (l.first === null && !l.from && (l.ended || !!l.doc && l.doc.status !== 200)) source().catch(() => void 0);
    route(l, () => {
      if (s.rm) {
        if (!s.challenge) asChallenge();
        return;
      }
      const tell = s.say;
      if (!tell) return;
      void source().then((js) => {
        const b = utf8Len(js);
        if (l.bytes + b > STAGE2_MAX_BYTES) {
          tell({ dropped: l.from ? STAGE2_CAP_BYTES : PAGE_CAP_BYTES });
          return;
        }
        l.bytes += b;
        tell({ source: js });
      }).catch(() => tell({ dropped: "取不到源码（浏览器已经不留这个脚本了）" }));
    });
  }
  function callFinished(c, requestId, size) {
    const l = c.load, x = c.what, k = key(l.tabId, requestId), sentLength = lengths.get(k), sent = heads.get(k);
    lengths.delete(k);
    heads.delete(k);
    if (size > MAX_SAMPLE_BLOB && !isJsonType(x.responseType) && !/^text\//i.test(x.responseType)) return;
    route(l, () => {
      const at = l.sampled.get(c.path) ?? { order: Infinity, tries: 0, more: 0 };
      const later2 = () => at.order < x.order;
      const again = later2();
      if (again) {
        if (at.more >= MAX_SAMPLE_MORE || l.sampleChars > MAX_MORE_CHARS) return;
        at.more++;
      } else if (at.tries >= MAX_SAMPLE_TRIES || l.samples >= MAX_SAMPLE_PATHS || l.sampleChars > MAX_SAMPLE_CHARS || !at.tries && l.sampled.size >= MAX_REQUESTS) return;
      else {
        at.tries++;
        l.sampled.set(c.path, at);
      }
      void Promise.all([text(l.tabId, requestId), x.body === void 0 ? lateBody(l.tabId, requestId) : x.body]).then(([response, body]) => {
        const sample = sampleOf({ ...x, body, response, ...sentLength !== void 0 ? { sentLength } : {}, ...sent ? { sent } : {} });
        if (!sample) return;
        if (later2()) {
          if (!again && at.more++ >= MAX_SAMPLE_MORE) return;
        } else {
          if (at.order === Infinity) l.samples++;
          at.order = x.order;
        }
        l.sampleChars += sample.response.length + (sample.body?.length ?? 0);
        say(l.tabId, { ...l.from ? { kind: "round-stage2-sample", from: l.from.loaderId } : { kind: "round-page-sample" }, loaderId: l.loaderId, sample });
      }).catch(() => void 0);
    });
  }
  function lateBody(tabId, requestId) {
    return deps.send(tabId, "Network.getRequestPostData", { requestId }, BODY_WAIT_MS).then((r) => r?.base64Encoded ? bytesOf(atob(String(r.postData))) : typeof r?.postData === "string" ? new TextEncoder().encode(r.postData) : void 0).catch(() => void 0);
  }
  return {
    /** Network.requestWillBeSent */
    request(tabId, p) {
      if (!p?.requestId || !p.request) return;
      const k = key(tabId, String(p.requestId)), url = String(p.request.url || "");
      if (p.type !== "Document") {
        reqCookies.delete(k);
        extras.delete(k);
        if (p.type !== "XHR" && p.type !== "Fetch") heads.delete(k);
        const l2 = p.loaderId ? loads.get(key(tabId, String(p.loaderId))) : void 0;
        if (l2) note(l2, p);
        return;
      }
      const ua = p.request.headers?.["User-Agent"] ?? p.request.headers?.["user-agent"];
      if (ua) {
        uas.set(k, String(ua));
        trim(uas, 60);
      }
      let l = docs.get(k);
      if (l) l.url = url;
      else l = open(tabId, p, url);
      note(l, p);
    },
    /** Network.responseReceived */
    response(tabId, p, status) {
      const k = key(tabId, String(p.requestId));
      const s = subs.get(k), c = calls.get(k);
      if (s) s.status = status;
      if (c) {
        c.what.status = status;
        c.what.responseType = headerOf(p.response.headers, "content-type") || String(p.response.mimeType || "");
      }
      if (p.type !== "Document") return;
      const l = docs.get(k) ?? open(tabId, p, String(p.response.url || ""));
      const mimeType = String(p.response.mimeType || "");
      l.doc = { url: String(p.response.url || ""), status, mimeType, protocol: String(p.response.protocol || ""), statusText: String(p.response.statusText || ""), headers: p.response.headers ?? {}, at: Date.now(), html: HTML_MIME.test(mimeType.trim()), noExtra: p.hasExtraInfo === false };
      l.challenge = CHALLENGE_STATUSES.has(status);
      if (l.doc.html) for (let b = l.before; b; b = b.before) {
        const x = b;
        if (!x.ended) later(x, () => settle(x, false));
      }
      later(l, () => responded(l));
    },
    /** Network.requestWillBeSentExtraInfo。2026-12-07 用户（中 2）：浏览器里已经有种子、这次返回不再用 Set-Cookie 重发时，从请求实际带上的 Cookie 补 */
    requestExtra(tabId, p, type) {
      const k = key(tabId, String(p?.requestId ?? "")), h = p?.headers ?? {};
      if (p?.requestId && /^multipart\//i.test(headerOf(h, "content-type")) && headerOf(h, "content-length")) {
        lengths.set(k, Number(headerOf(h, "content-length")));
        trim(lengths, 60);
      }
      if (p?.requestId && (!type || type === "XHR" || type === "Fetch")) {
        heads.set(k, Object.entries(h).filter(([n]) => n.toLowerCase() !== "cookie").map(([name, value]) => ({ name, value: String(value) })));
        trim(heads, 200);
      }
      if (!p?.requestId || type && type !== "Document" || done.has(k)) return;
      reqCookies.delete(k);
      reqCookies.set(k, {
        host: String(h.Host ?? h.host ?? h[":authority"] ?? "").trim().toLowerCase() || null,
        list: (Array.isArray(p.associatedCookies) ? p.associatedCookies : []).filter((c) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).slice(0, 100).map((c) => ({ name: String(c.cookie.name ?? ""), value: String(c.cookie.value ?? ""), httpOnly: !!c.cookie.httpOnly }))
      });
      trim(reqCookies, 60);
    },
    /** Network.responseReceivedExtraInfo：原始返回头留到看过正文为止 */
    responseExtra(tabId, p, type) {
      const k = key(tabId, String(p?.requestId ?? ""));
      if (!p?.requestId || type && type !== "Document" || done.has(k) || REDIRECTS.has(Number(p.statusCode))) return;
      const blocked = (Array.isArray(p.blockedCookies) ? p.blockedCookies : []).filter((b) => b && typeof b.cookieLine === "string").map((b) => ({ line: String(b.cookieLine), reasons: Array.isArray(b.blockedReasons) ? b.blockedReasons.map(String) : [] }));
      extras.delete(k);
      extras.set(k, { headersText: typeof p.headersText === "string" ? p.headersText : null, headers: p.headers ?? {}, blocked });
      trim(extras, 60);
    },
    /** Network.loadingFinished。size：encodedDataLength */
    finished(tabId, requestId, size = 0) {
      const k = key(tabId, requestId), l = docs.get(k);
      if (l) {
        docFinished(l);
        return;
      }
      const s = subs.get(k);
      if (s) {
        subs.delete(k);
        scriptFinished(s, requestId);
      }
      const c = calls.get(k);
      if (c) {
        calls.delete(k);
        callFinished(c, requestId, size);
      }
    },
    /** Network.loadingFailed */
    failed(tabId, requestId, errorText) {
      const k = key(tabId, requestId), l = docs.get(k), why = errorText ? "（" + errorText + "）" : "";
      const s = subs.get(k);
      calls.delete(k);
      lengths.delete(k);
      heads.delete(k);
      if (s) {
        subs.delete(k);
        route(s.load, () => s.say?.({ dropped: "加载失败" + why }));
      }
      if (l || extras.has(k) || reqCookies.has(k)) drop(k);
      if (!l) return;
      docs.delete(k);
      l.ended = true;
      later(l, () => {
        if (l.from) say(tabId, { kind: "round-stage2-doc", from: l.from.loaderId, loaderId: l.loaderId, status: l.doc?.status ?? 0, mimeType: l.doc?.mimeType ?? "", why: "接着那次加载失败了" + why });
        settle(l, false);
      });
      const fk = key(tabId, l.frameId);
      if (l.doc?.html || frames.get(fk) !== l) return;
      loads.delete(key(tabId, l.loaderId));
      if (l.before) {
        frames.set(fk, l.before);
        if (l.before.loaderId) loads.set(key(tabId, l.before.loaderId), l.before);
      } else frames.delete(fk);
    },
    /** 断开调试器、关标签页：这个标签页的全部清掉（cf 复核新发现 3） */
    forget(tabId) {
      const p = tabId + "|";
      for (const m of [docs, loads, frames, subs, calls, lengths, extras, reqCookies, uas]) for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
      for (const k of [...done]) if (k.startsWith(p)) done.delete(k);
    }
  };
}
const attachedTabs = /* @__PURE__ */ new Set();
const tabStatus = /* @__PURE__ */ new Map();
const eventListeners = /* @__PURE__ */ new Set();
const SEND_TIMEOUT_MS = 3e4;
const pendingCommands = /* @__PURE__ */ new Map();
function rejectPending(tabId, reason) {
  const set = pendingCommands.get(tabId);
  if (!set) return;
  pendingCommands.delete(tabId);
  for (const p of set) {
    clearTimeout(p.timer);
    p.reject(new Error(reason + "（" + p.method + " 未得到回复）"));
  }
  set.clear();
}
let hooks = {};
const skipDebuggerOff = /* @__PURE__ */ new Set();
const scriptMeta = /* @__PURE__ */ new Map();
const childMeta = /* @__PURE__ */ new Map();
const tk = (tabId, sid) => tabId + "|" + sid;
const recentTiny = /* @__PURE__ */ new WeakMap();
function noteMeta(metas, params) {
  const id = String(params.scriptId);
  const top = !params.url ? params.stackTrace?.callFrames?.[0] : void 0;
  metas.set(id, {
    ...params.hash ? { hash: String(params.hash) } : {},
    url: params.url || "",
    startLine: params.startLine || 0,
    startColumn: params.startColumn || 0,
    ...top?.scriptId ? { from: { scriptId: String(top.scriptId), lineNumber: Number(top.lineNumber ?? 0), columnNumber: Number(top.columnNumber ?? 0) } } : {}
  });
  if (!isTinyAnonymous(params)) return;
  let r = recentTiny.get(metas);
  if (!r) {
    r = new RecentTiny();
    recentTiny.set(metas, r);
  }
  for (const old of r.add(tinyKey(params), id)) metas.delete(old);
}
function metaOf(tabId, sid, scriptId) {
  return sid ? childMeta.get(tk(tabId, sid))?.get(scriptId) : scriptMeta.get(tabId)?.get(scriptId);
}
const scriptHash = (tabId, scriptId) => metaOf(tabId, "", scriptId)?.hash;
const scriptFrom = (tabId, scriptId) => metaOf(tabId, "", scriptId)?.from;
const mutedDebugger = /* @__PURE__ */ new Map();
const anonByHash = /* @__PURE__ */ new Map();
const debuggerAt = /* @__PURE__ */ new Set();
const childSessions = /* @__PURE__ */ new Map();
const pausedSourceCache = /* @__PURE__ */ new Map();
async function pausedSource(tabId, sid, scriptId) {
  const k = tk(tabId, sid);
  let m = pausedSourceCache.get(k);
  const hit = m?.get(scriptId);
  if (hit !== void 0) return hit;
  let src = "";
  try {
    src = String((await sendCommand(tabId, "Debugger.getScriptSource", { scriptId }, SEND_TIMEOUT_MS, sid))?.scriptSource ?? "");
  } catch {
    src = "";
  }
  if (!src) return src;
  if (!m) {
    m = /* @__PURE__ */ new Map();
    pausedSourceCache.set(k, m);
  }
  m.set(scriptId, src);
  if (m.size > 8) m.delete(m.keys().next().value);
  return src;
}
const anonDebuggerTimes = /* @__PURE__ */ new Map();
const stormNotified = /* @__PURE__ */ new Set();
const anonNotified = /* @__PURE__ */ new Set();
const STORM_COUNT = 10;
const STORM_WINDOW_MS = 3e3;
const HOLD_COUNT = 40;
const HOLD_COUNT_RECURSION = 20;
const heldForStorm = /* @__PURE__ */ new Set();
const MUTED_STORM_PER_SEC = 20;
const skippedDebugger = /* @__PURE__ */ new Map();
const stopNow = /* @__PURE__ */ new Map();
let stopCount = 0;
const swallowResumed = /* @__PURE__ */ new Map();
const heldSpans = /* @__PURE__ */ new Map();
const heldSince = /* @__PURE__ */ new Map();
const HELD_SPANS_MAX = 4e3;
function heldOpen(tabId) {
  heldSince.set(tabId, Date.now());
}
function heldClose(tabId) {
  const a = heldSince.get(tabId);
  if (a === void 0) return;
  heldSince.delete(tabId);
  const b = Date.now();
  if (!(b > a)) return;
  let s = heldSpans.get(tabId);
  if (!s) {
    s = [];
    heldSpans.set(tabId, s);
  }
  s.push(a, b);
  if (s.length > HELD_SPANS_MAX * 4) s.splice(0, s.length - HELD_SPANS_MAX * 2);
}
function setSkipDebuggerStatements(tabId, enabled) {
  if (enabled) {
    skipDebuggerOff.delete(tabId);
    for (const sid of childSessions.get(tabId)?.keys() ?? []) {
      void sendCommand(tabId, "Debugger.enable", {}, SEND_TIMEOUT_MS, sid).then(() => sendCommand(tabId, "Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }, SEND_TIMEOUT_MS, sid)).catch(() => void 0);
    }
    return;
  }
  skipDebuggerOff.add(tabId);
  const m = mutedDebugger.get(tabId);
  mutedDebugger.delete(tabId);
  if (m && attachedTabs.has(tabId)) {
    for (const b of m.values()) if (b.id) void sendCommand(tabId, "Debugger.removeBreakpoint", { breakpointId: b.id }, SEND_TIMEOUT_MS, b.sid).catch(() => void 0);
  }
  for (const [k, st] of anonByHash) if (k.startsWith(tabId + "|")) delete st.mute;
}
const floodMeters = /* @__PURE__ */ new Map();
const pauseOurs = /* @__PURE__ */ new Map();
const floodOff = /* @__PURE__ */ new Set();
const scriptNoticesOff = (tabId) => floodOff.has(tabId);
const FLOOD_OFF_WHY = "这一页的主页面每秒新建上千段脚本（反调试），插件停收了脚本通知，断点和记录加密调用用不了；刷新页面后重新开始";
function noteFlood(tabId, params) {
  if (floodOff.has(tabId) || !isTinyAnonymous(params)) return;
  let m = floodMeters.get(tabId);
  if (!m) {
    m = new FloodMeter();
    floodMeters.set(tabId, m);
  }
  if (!m.add()) return;
  floodOff.add(tabId);
  void stopScriptNotices(tabId, m.total());
}
async function stopScriptNotices(tabId, count) {
  log(tabId, "warn", "主页面 5 秒内新建了 " + count + " 段很短的匿名脚本（反调试），插件停收这个页面的脚本通知，免得 DevTools 卡死");
  try {
    await hooks.onScriptFlood?.(tabId);
  } catch {
  }
  if (!attachedTabs.has(tabId) || !floodOff.has(tabId)) return;
  const key = tk(tabId, ""), paused = () => (stopNow.get(key) ?? 0) > 0, ours = heldForStorm.has(tabId) || pauseOurs.get(tabId) === true;
  if (paused() && ours) await sendCommand(tabId, "Debugger.resume", {}).catch(() => void 0);
  await sendCommand(tabId, "Debugger.disable", {}).catch(() => void 0);
  if (!attachedTabs.has(tabId)) return;
  if (paused()) {
    if (ours) await sendCommand(tabId, "Debugger.resume", {}).catch(() => void 0);
    stopNow.set(key, 0);
    heldClose(tabId);
    pauseOurs.delete(tabId);
    if (heldForStorm.delete(tabId)) emit(tabId, { type: "debugger-event", event: { kind: "antidebug-released" } });
    else {
      hooks.onResumed?.(tabId);
      emit(tabId, { type: "debugger-event", event: { kind: "resumed" } });
    }
  }
  if (!floodOff.has(tabId)) return;
  const m = mutedDebugger.get(tabId);
  if (m) {
    for (const [k, b] of [...m]) if (!b.sid) m.delete(k);
  }
  for (const k of [...anonByHash.keys()]) if (k.startsWith(tk(tabId, "") + "|")) anonByHash.delete(k);
  heldForStorm.delete(tabId);
  emit(tabId, { type: "debugger-event", event: { kind: "script-flood", count, seconds: 5 } });
}
async function resumeScriptNotices(tabId) {
  floodMeters.delete(tabId);
  if (!floodOff.delete(tabId) || !attachedTabs.has(tabId)) return;
  try {
    await sendCommand(tabId, "Debugger.enable", {});
    await sendCommand(tabId, "Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }).catch(() => void 0);
    await sendCommand(tabId, "Debugger.setAsyncCallStackDepth", { maxDepth: 16 }).catch(() => void 0);
    log(tabId, "info", "页面换了，重新收脚本通知");
  } catch (e) {
    log(tabId, "error", "重新打开 Debugger 没成功：" + String(e?.message ?? e));
  }
}
function markPaused(tabId, sid, params) {
  stopNow.set(tk(tabId, sid), ++stopCount);
  if (params) params.obStop = stopCount;
}
function stillPaused(tabId, sid, stop) {
  const now = stopNow.get(tk(tabId, sid));
  return now === void 0 || now > 0 && (stop === void 0 || stop === now);
}
function clearDebuggerSkipState(tabId, keepMutes) {
  if (!keepMutes) {
    for (const k of [...stopNow.keys()]) if (k.startsWith(tabId + "|")) stopNow.delete(k);
  }
  scriptMeta.delete(tabId);
  for (const k of [...childMeta.keys()]) if (k.startsWith(tabId + "|")) childMeta.delete(k);
  for (const k of [...pausedSourceCache.keys()]) if (k.startsWith(tabId + "|")) pausedSourceCache.delete(k);
  childSessions.delete(tabId);
  if (!keepMutes) {
    mutedDebugger.delete(tabId);
    for (const k of [...anonByHash.keys()]) if (k.startsWith(tabId + "|")) anonByHash.delete(k);
  } else {
    const m = mutedDebugger.get(tabId);
    if (m) {
      for (const [k, b] of [...m]) if (b.sid) m.delete(k);
    }
    for (const [k, st] of anonByHash) if (k.startsWith(tabId + "|")) {
      st.last = void 0;
      st.parsed = [];
      if (k.slice(String(tabId).length + 1).split("|")[0] !== "") anonByHash.delete(k);
    }
  }
  skippedDebugger.delete(tabId);
  swallowResumed.delete(tabId);
  anonDebuggerTimes.delete(tabId);
  stormNotified.delete(tabId);
  anonNotified.delete(tabId);
  heldForStorm.delete(tabId);
  if (!keepMutes) {
    floodOff.delete(tabId);
    floodMeters.delete(tabId);
    pauseOurs.delete(tabId);
    heldSpans.delete(tabId);
    heldSince.delete(tabId);
  }
  reqMeta.delete(tabId);
}
function guardMutedStorm(tabId, sid, hash) {
  if (!hash) return;
  const st = anonByHash.get(tk(tabId, sid) + "|" + hash);
  if (!st || !st.mute) return;
  const now = Date.now();
  st.parsed = st.parsed.filter((x) => now - x < 1e3);
  st.parsed.push(now);
  if (st.parsed.length <= MUTED_STORM_PER_SEC) return;
  const mute = st.mute;
  delete st.mute;
  st.storm = true;
  mutedDebugger.get(tabId)?.delete(mute.key);
  void sendCommand(tabId, "Debugger.removeBreakpoint", { breakpointId: mute.id }, SEND_TIMEOUT_MS, sid).catch(() => void 0);
  log(tabId, "warn", "同样内容的匿名 debugger 脚本 1 秒内新建了 " + st.parsed.length + " 段（递归或死循环）：撤掉按内容设的「不再暂停」（静音的 debugger 每次都要算断点条件，递归里会把页面拖死），改为停下就继续");
}
async function skipIfDebuggerStatement(tabId, sid, params) {
  const top = params?.callFrames?.[0];
  const loc = top?.location;
  if (!loc || !loc.scriptId) return false;
  const meta = metaOf(tabId, sid, loc.scriptId);
  const vkey = meta?.hash ? meta.hash + ":" + (loc.lineNumber ?? 0) + ":" + (loc.columnNumber ?? 0) : "";
  if (!vkey || !debuggerAt.has(vkey)) {
    let source = "";
    try {
      source = await pausedSource(tabId, sid, loc.scriptId);
    } catch {
      return false;
    }
    if (!isDebuggerStatementAt(source, loc.lineNumber ?? 0, loc.columnNumber ?? 0, meta?.startLine ?? 0, meta?.startColumn ?? 0)) return false;
    if (vkey) debuggerAt.add(vkey);
  }
  if (!stillPaused(tabId, sid, params.obStop)) return true;
  const anonymous = !meta?.url;
  const where = sid ? "（" + (childSessions.get(tabId)?.get(sid)?.type ?? "子目标") + "）" : "";
  let muted = mutedDebugger.get(tabId);
  if (!muted) {
    muted = /* @__PURE__ */ new Map();
    mutedDebugger.set(tabId, muted);
  }
  if (anonymous) {
    const now = Date.now();
    const times = (anonDebuggerTimes.get(tabId) ?? []).filter((x) => now - x < STORM_WINDOW_MS);
    times.push(now);
    anonDebuggerTimes.set(tabId, times);
    if (!anonNotified.has(tabId)) {
      anonNotified.add(tabId);
      emit(tabId, { type: "debugger-event", event: { kind: "antidebug-anonymous" } });
    }
    if (times.length >= STORM_COUNT && !stormNotified.has(tabId)) {
      stormNotified.add(tabId);
      emit(tabId, { type: "debugger-event", event: { kind: "antidebug-storm", count: times.length, seconds: STORM_WINDOW_MS / 1e3 } });
    }
    if (!sid && times.length >= (stackHasRecursion(params?.callFrames) ? HOLD_COUNT_RECURSION : HOLD_COUNT)) {
      heldForStorm.add(tabId);
      anonDebuggerTimes.set(tabId, []);
      const n2 = skippedDebugger.get(tabId) ?? 0;
      log(tabId, "warn", `页面在 ${STORM_WINDOW_MS / 1e3} 秒内 ${times.length} 次执行匿名脚本里的 debugger（反调试，已自动跳过 ${n2} 次）：再跳下去页面会卡死，已停在这一处不再自动继续。在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」，再点面板上方提示里的「继续运行」`);
      emit(tabId, { type: "debugger-event", event: { kind: "antidebug-hold", count: times.length, seconds: STORM_WINDOW_MS / 1e3, recursion: stackHasRecursion(params?.callFrames) } });
      return true;
    }
    if (meta?.hash) {
      const ak = tk(tabId, sid) + "|" + meta.hash;
      const st = anonByHash.get(ak) ?? { storm: false, parsed: [] };
      if (st.last !== void 0 && now - st.last < 300 || stackHasRecursion(params?.callFrames)) st.storm = true;
      const doMute = !st.storm && !st.mute && shouldMuteAnonymous(st.last, now);
      st.last = now;
      anonByHash.set(ak, st);
      if (doMute) {
        const mute = muteBreakpointParams({ scriptId: loc.scriptId, lineNumber: loc.lineNumber ?? 0, columnNumber: loc.columnNumber ?? 0 }, meta);
        try {
          const r = await sendCommand(tabId, mute.method, mute.params, SEND_TIMEOUT_MS, sid);
          if (r && r.breakpointId) {
            st.mute = { key: mute.key, id: r.breakpointId };
            muted.set(mute.key, { id: r.breakpointId, sid });
            log(tabId, "info", "同样内容的匿名 debugger" + where + "隔一会儿又出现（定时器反调试），已按内容设为以后不再暂停");
          }
        } catch (err) {
          log(tabId, "warn", "给匿名 debugger 设「这里不再暂停」失败：" + (err?.message ?? err));
        }
      }
    }
  } else {
    const mute = muteBreakpointParams({ scriptId: loc.scriptId, lineNumber: loc.lineNumber ?? 0, columnNumber: loc.columnNumber ?? 0 }, meta);
    if (!muted.has(mute.key)) {
      muted.set(mute.key, { id: "", sid });
      try {
        const r = await sendCommand(tabId, mute.method, mute.params, SEND_TIMEOUT_MS, sid);
        if (r && r.breakpointId) muted.set(mute.key, { id: r.breakpointId, sid });
      } catch (err) {
        log(tabId, "warn", "给 debugger 语句设「这里不再暂停」失败：" + (err?.message ?? err));
      }
    }
  }
  if (!stillPaused(tabId, sid, params.obStop)) return true;
  const n = (skippedDebugger.get(tabId) ?? 0) + 1;
  skippedDebugger.set(tabId, n);
  if (n === 1 || n % 100 === 0) {
    log(tabId, "info", anonymous ? `已跳过页面里的 debugger 语句 ${n} 次${where}（反调试；Function/eval 生成的匿名脚本 第 ${(loc.lineNumber ?? 0) + 1} 行，直接继续运行）；设置里可关` : `已跳过页面里的 debugger 语句 ${n} 次${where}（反调试；${meta?.url} 第 ${(loc.lineNumber ?? 0) + 1} 行）。这个位置以后不再暂停；设置里可关`);
  }
  if (!sid) swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, "Debugger.resume", {}, SEND_TIMEOUT_MS, sid);
  } catch {
    if (!sid) swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
  }
  return true;
}
function handleAttachedChild(tabId, params) {
  const sid = String(params?.sessionId ?? "");
  const info = params?.targetInfo ?? {};
  if (!sid) return;
  let m = childSessions.get(tabId);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    childSessions.set(tabId, m);
  }
  m.set(sid, { type: String(info.type ?? ""), url: String(info.url ?? "") });
  const send = (method, p = {}) => sendCommand(tabId, method, p, SEND_TIMEOUT_MS, sid);
  void (async () => {
    try {
      if (!skipDebuggerOff.has(tabId)) {
        await send("Debugger.enable");
        await send("Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }).catch(() => void 0);
      }
      await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => void 0);
    } catch {
    } finally {
      if (params?.waitingForDebugger) await send("Runtime.runIfWaitingForDebugger").catch(() => void 0);
    }
  })();
}
function handleChildEvent(tabId, sid, method, params) {
  if (method === "Debugger.scriptParsed") {
    let m = childMeta.get(tk(tabId, sid));
    if (!m) {
      m = /* @__PURE__ */ new Map();
      childMeta.set(tk(tabId, sid), m);
    }
    noteMeta(m, params);
    guardMutedStorm(tabId, sid, params.hash);
  } else if (method === "Debugger.paused") {
    const p = params;
    markPaused(tabId, sid, p);
    if (!skipDebuggerOff.has(tabId) && p?.reason === "other" && !(Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length)) void skipIfDebuggerStatement(tabId, sid, p).catch(() => false);
  } else if (method === "Debugger.resumed") {
    stopNow.set(tk(tabId, sid), 0);
  } else if (method === "Target.attachedToTarget") {
    handleAttachedChild(tabId, params);
  } else if (method === "Target.detachedFromTarget") {
    forgetChild(tabId, String(params?.sessionId ?? ""));
  }
}
function forgetChild(tabId, sid) {
  if (!sid) return;
  childSessions.get(tabId)?.delete(sid);
  childMeta.delete(tk(tabId, sid));
  stopNow.delete(tk(tabId, sid));
  pausedSourceCache.delete(tk(tabId, sid));
  for (const k of [...anonByHash.keys()]) if (k.startsWith(tk(tabId, sid) + "|")) anonByHash.delete(k);
  const m = mutedDebugger.get(tabId);
  if (m) {
    for (const [k, b] of [...m]) if (b.sid === sid) m.delete(k);
  }
}
function deliverPaused(tabId, params) {
  if (hooks.onPaused && hooks.onPaused(tabId, params)) return;
  handlePaused(tabId, params);
}
function redeliver(tabId, params) {
  if (attachedTabs.has(tabId) && stillPaused(tabId, "", params?.obStop)) deliverPaused(tabId, params);
}
function setHooks(h) {
  hooks = h;
}
const resetAwaitingDocument = /* @__PURE__ */ new Set();
const firstStmtScripts = /* @__PURE__ */ new Map();
const ownInstr = /* @__PURE__ */ new Map();
function pageResetEvent(tabId) {
  if (resetAwaitingDocument.has(tabId)) return;
  resetAwaitingDocument.add(tabId);
  clearDebuggerSkipState(tabId, true);
  void resumeScriptNotices(tabId);
  hooks.onReset?.(tabId, "page navigated or reloaded");
}
chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === void 0 || !attachedTabs.has(tabId)) return;
  const sid = source.sessionId;
  if (sid) {
    handleChildEvent(tabId, sid, method, params);
    return;
  }
  if (method === "Target.attachedToTarget") {
    handleAttachedChild(tabId, params);
    return;
  }
  if (method === "Target.detachedFromTarget") {
    forgetChild(tabId, String(params?.sessionId ?? ""));
    return;
  }
  if (method === "Debugger.paused") {
    markPaused(tabId, "", params);
    heldOpen(tabId);
    pauseOurs.set(tabId, Array.isArray(params?.hitBreakpoints) && params.hitBreakpoints.length > 0 || params?.reason === "step");
    if (params?.reason === "instrumentation") {
      if (ownInstr.get(tabId)?.size) {
        const p2 = params;
        p2.obInstrumentation = true;
        if (!hooks.onPaused?.(tabId, p2)) void sendQuiet(tabId, "Debugger.resume", p2.obStop).catch(() => void 0);
      }
      return;
    }
    const p = params;
    if (p?.reason === "other" && firstStmtScripts.get(tabId)?.has(String(p.callFrames?.[0]?.location?.scriptId ?? ""))) {
      p.obFirstStatement = true;
      deliverPaused(tabId, p);
      return;
    }
    if (!skipDebuggerOff.has(tabId) && p?.reason === "other" && !(Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length) && !isWasmFrame(p.callFrames?.[0])) {
      void skipIfDebuggerStatement(tabId, "", p).catch(() => false).then((skipped) => {
        if (!skipped && attachedTabs.has(tabId) && stillPaused(tabId, "", p.obStop)) deliverPaused(tabId, p);
      });
      return;
    }
    deliverPaused(tabId, p);
  } else if (method === "Debugger.resumed") {
    stopNow.set(tk(tabId, ""), 0);
    pauseOurs.delete(tabId);
    heldClose(tabId);
    if (heldForStorm.delete(tabId)) {
      emit(tabId, { type: "debugger-event", event: { kind: "antidebug-released" } });
      return;
    }
    const sw = swallowResumed.get(tabId) ?? 0;
    if (sw > 0) {
      swallowResumed.set(tabId, sw - 1);
      return;
    }
    hooks.onResumed?.(tabId);
    emit(tabId, { type: "debugger-event", event: { kind: "resumed" } });
  } else if (method === "Debugger.globalObjectCleared" || method === "Runtime.executionContextsCleared") {
    stopNow.set(tk(tabId, ""), 0);
    heldClose(tabId);
    pageResetEvent(tabId);
  } else if (method === "Network.requestServedFromCache") {
    const p = params;
    if (p?.requestId) {
      servedFromCache.add(tabId + "|" + String(p.requestId));
      if (servedFromCache.size > 300) servedFromCache.delete(servedFromCache.values().next().value);
    }
  } else if (method === "Network.responseReceived") {
    const p = params;
    if (p && p.response) {
      const status = Number(p.response.status) || 0;
      rounds.response(tabId, p, status);
      const ck = tabId + "|" + String(p.requestId);
      const cached = !!(p.response.fromDiskCache || p.response.fromPrefetchCache) || servedFromCache.has(ck);
      servedFromCache.delete(ck);
      emit(tabId, { type: "debugger-event", event: { kind: "network-response", requestId: String(p.requestId), status, mimeType: String(p.response.mimeType || ""), ...cached ? { cached: true } : {} } });
    }
  } else if (method === "Network.loadingFinished") {
    rounds.finished(tabId, String(params?.requestId ?? ""), Number(params?.encodedDataLength) || 0);
  } else if (method === "Network.loadingFailed") {
    rounds.failed(tabId, String(params?.requestId ?? ""), String(params?.errorText ?? ""));
  } else if (method === "Network.responseReceivedExtraInfo") {
    const p = params;
    if (p?.requestId) rounds.responseExtra(tabId, p, reqMetaOf(tabId).get(String(p.requestId))?.type);
    const cookies = setCookieNamesOf(p?.headers);
    if (p?.requestId && cookies.length) {
      const m = reqMetaOf(tabId).get(String(p.requestId));
      emit(tabId, { type: "debugger-event", event: { kind: "network-set-cookie", requestId: String(p.requestId), url: m?.url ?? "", resourceType: m?.type ?? "", documentURL: m?.documentURL ?? "", status: Number(p.statusCode) || 0, cookies } });
    }
  } else if (method === "Network.webSocketCreated") {
    const p = params;
    if (p?.requestId && typeof p.url === "string") {
      reqMetaOf(tabId).set(String(p.requestId), { url: String(p.url), type: "WebSocket", documentURL: "" });
      emit(tabId, { type: "debugger-event", event: { kind: "network-request", request: { requestId: String(p.requestId), method: "GET", url: String(p.url), type: "WebSocket", time: Date.now(), frames: framesOf(p.initiator?.stack), initiatorType: String(p.initiator?.type || "") } } });
    }
  } else if (method === "Network.requestWillBeSentExtraInfo") {
    const p = params;
    const list = Array.isArray(p?.associatedCookies) ? p.associatedCookies : [];
    const cookies = list.filter((c) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length) && !c.cookie.httpOnly).slice(0, 60).map((c) => ({ name: String(c.cookie.name), value: String(c.cookie.value ?? "").slice(0, 4096) }));
    const httpOnly = list.filter((c) => c && c.cookie && c.cookie.httpOnly && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).slice(0, 60).map((c) => String(c.cookie.name));
    const httpOnlyAt = list.filter((c) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).map((c, i) => c.cookie.httpOnly ? i : -1).filter((i) => i >= 0).slice(0, 60);
    const sent = Object.entries(p?.headers ?? {}).filter(([k]) => k && !k.startsWith(":") && k.toLowerCase() !== "cookie").slice(0, 80).map(([name, value]) => ({ name, value: String(value).slice(0, 8192) }));
    if (p?.requestId && (cookies.length || httpOnly.length || sent.length)) emit(tabId, { type: "debugger-event", event: { kind: "network-request-extra", requestId: String(p.requestId), cookies, ...httpOnly.length ? { httpOnly, httpOnlyAt } : {}, ...sent.length ? { headers: sent } : {} } });
    if (p?.requestId) rounds.requestExtra(tabId, p, reqMetaOf(tabId).get(String(p.requestId))?.type);
  } else if (method === "Network.requestWillBeSent") {
    const p = params;
    if (p?.requestId && p.request) reqMetaOf(tabId).set(String(p.requestId), { url: String(p.request.url || ""), type: String(p.type || ""), documentURL: String(p.documentURL || "") });
    rounds.request(tabId, p);
    const req = networkRequestOf(p);
    const now = Date.now(), spans = heldSpans.get(tabId) ?? [];
    const held = req ? heldBefore(spans, now) : 0;
    if (req && held > 0) req.held = held;
    const stops = req && spans.length ? stopsBefore(spans, now) : [];
    if (req && stops.length) req.stops = stops;
    if (req) emit(tabId, { type: "debugger-event", event: { kind: "network-request", request: req } });
  } else if (method === "Debugger.scriptParsed") {
    if (params?.url === FIRST_STATEMENT_URL) {
      const ids = firstStmtScripts.get(tabId) ?? /* @__PURE__ */ new Set();
      ids.add(String(params.scriptId));
      if (ids.size > 64) ids.delete(ids.values().next().value);
      firstStmtScripts.set(tabId, ids);
      return;
    }
    if (params?.url === READ_URL || params?.url === OVER_URL) return;
    handleScriptParsed(tabId, params);
  } else if (method === "Runtime.executionContextCreated") {
    if (params?.context?.auxData?.isDefault === true) resetAwaitingDocument.delete(tabId);
    emit(tabId, {
      type: "debugger-event",
      event: { kind: "context-created", context: params?.context }
    });
  }
});
chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId === void 0) return;
  log(tabId, "warn", `调试器已断开: ${reason}`);
  hooks.onReset?.(tabId, "debugger detached: " + reason);
  attachedTabs.delete(tabId);
  rounds.forget(tabId);
  firstStmtScripts.delete(tabId);
  ownInstr.delete(tabId);
  resetAwaitingDocument.delete(tabId);
  clearDebuggerSkipState(tabId, false);
  rejectPending(tabId, "调试器已断开: " + reason);
  tabStatus.set(tabId, "disconnected");
  emit(tabId, {
    type: "debugger-event",
    event: { kind: "status-changed", status: "disconnected", error: reason }
  });
});
const attaching = /* @__PURE__ */ new Set();
async function attach(tabId) {
  if (attachedTabs.has(tabId)) {
    log(tabId, "info", "已连接");
    emit(tabId, { type: "debugger-event", event: { kind: "status-changed", status: "connected" } });
    return;
  }
  if (attaching.has(tabId)) {
    emit(tabId, { type: "debugger-event", event: { kind: "status-changed", status: "connecting" } });
    return;
  }
  attaching.add(tabId);
  tabStatus.set(tabId, "connecting");
  emit(tabId, { type: "debugger-event", event: { kind: "status-changed", status: "connecting" } });
  try {
    await new Promise((resolve, reject) => {
      chrome.debugger.attach({ tabId }, "1.3", () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve();
        }
      });
    });
    attachedTabs.add(tabId);
    resetAwaitingDocument.delete(tabId);
    await sendCommand(tabId, "Debugger.enable", {});
    await sendCommand(tabId, "Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true }).catch(() => void 0);
    await sendCommand(tabId, "Runtime.enable", {});
    await sendCommand(tabId, "Debugger.setAsyncCallStackDepth", { maxDepth: 16 }).catch(() => void 0);
    await sendCommand(tabId, "Network.enable", { maxPostDataSize: 65536 }).catch(() => void 0);
    await sendCommand(tabId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => void 0);
    tabStatus.set(tabId, "connected");
    emit(tabId, { type: "debugger-event", event: { kind: "status-changed", status: "connected" } });
    log(tabId, "info", "已连接");
  } catch (err) {
    tabStatus.set(tabId, "error");
    const message = err.message || "连接失败";
    emit(tabId, {
      type: "debugger-event",
      event: { kind: "status-changed", status: "error", error: message }
    });
    log(tabId, "error", message);
    throw err;
  } finally {
    attaching.delete(tabId);
  }
}
async function detach(tabId) {
  if (!attachedTabs.has(tabId)) return;
  try {
    await new Promise((resolve, reject) => {
      chrome.debugger.detach({ tabId }, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve();
        }
      });
    });
    attachedTabs.delete(tabId);
    rounds.forget(tabId);
    clearDebuggerSkipState(tabId, false);
    rejectPending(tabId, "调试器已断开（主动断开）");
    tabStatus.set(tabId, "disconnected");
    emit(tabId, { type: "debugger-event", event: { kind: "status-changed", status: "disconnected" } });
    log(tabId, "info", "已断开");
  } catch (err) {
    log(tabId, "error", `断开失败: ${err.message}`);
  }
}
function getStatus(tabId) {
  return tabStatus.get(tabId) || "disconnected";
}
async function sendCommand(tabId, method, params, timeoutMs = SEND_TIMEOUT_MS, sessionId) {
  return new Promise((resolve, reject) => {
    if (!attachedTabs.has(tabId)) {
      reject(new Error("调试器未连接"));
      return;
    }
    const owner = pendingCommands.get(tabId) ?? /* @__PURE__ */ new Set();
    pendingCommands.set(tabId, owner);
    const entry = {
      method,
      reject,
      timer: setTimeout(() => {
        owner.delete(entry);
        reject(new Error("CDP command timed out: " + method + " (" + timeoutMs + "ms)"));
      }, timeoutMs)
    };
    owner.add(entry);
    chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params || {}, (result) => {
      const lastError = chrome.runtime.lastError;
      clearTimeout(entry.timer);
      if (!owner.delete(entry)) return;
      if (lastError) {
        reject(new Error(lastError.message));
      } else {
        if (!sessionId) noteInstr(tabId, method, params, result);
        resolve(result);
      }
    });
  });
}
function noteInstr(tabId, method, params, result) {
  if (method === "Debugger.setInstrumentationBreakpoint" && result?.breakpointId) {
    const set = ownInstr.get(tabId) ?? /* @__PURE__ */ new Set();
    set.add(String(result.breakpointId));
    ownInstr.set(tabId, set);
  } else if (method === "Debugger.removeBreakpoint") ownInstr.get(tabId)?.delete(String(params?.breakpointId ?? ""));
}
async function sendQuiet(tabId, method, stop) {
  if (!stillPaused(tabId, "", stop)) throw new Error("要放行的那一次暂停已经结束了");
  stopNow.set(tk(tabId, ""), 0);
  swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, method, {});
  } catch (err) {
    swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
    throw err;
  }
}
async function setUserBreakpoint(tabId, at) {
  if (floodOff.has(tabId)) throw new Error(FLOOD_OFF_WHY);
  const pos = { lineNumber: Math.max(0, Math.floor(at.lineNumber)), columnNumber: Math.max(0, Math.floor(at.columnNumber)) };
  if (at.url || at.scriptHash) {
    const r2 = await sendCommand(tabId, "Debugger.setBreakpointByUrl", { ...at.url ? { url: at.url } : { scriptHash: at.scriptHash }, ...pos });
    return { breakpointId: String(r2?.breakpointId ?? ""), location: Array.isArray(r2?.locations) && r2.locations.length ? r2.locations[0] : void 0 };
  }
  if (!at.scriptId) throw new Error("没有脚本地址或编号");
  const r = await sendCommand(tabId, "Debugger.setBreakpoint", { location: { scriptId: at.scriptId, ...pos } });
  return { breakpointId: String(r?.breakpointId ?? ""), location: r?.actualLocation };
}
async function removeUserBreakpoint(tabId, breakpointId) {
  await sendCommand(tabId, "Debugger.removeBreakpoint", { breakpointId });
}
async function resume(tabId) {
  try {
    await sendCommand(tabId, "Debugger.resume", {});
    log(tabId, "info", "已恢复执行");
  } catch (err) {
    log(tabId, "error", `恢复失败: ${err.message}`);
    throw err;
  }
}
async function getScriptSource(tabId, scriptId) {
  try {
    const result = await sendCommand(tabId, "Debugger.getScriptSource", { scriptId });
    return result.scriptSource || "";
  } catch (err) {
    log(tabId, "error", `获取脚本源码失败: ${err.message}`);
    return "";
  }
}
function addEventListener(listener) {
  eventListeners.add(listener);
}
const POST_DATA_MAX = 32768;
const rounds = createRoundCapture({
  send: (tabId, method, params, timeoutMs) => sendCommand(tabId, method, params, timeoutMs),
  emit: (tabId, event) => emit(tabId, { type: "debugger-event", event }),
  attached: (tabId) => attachedTabs.has(tabId),
  postBody: (request) => postBodyOf(request),
  bodyText: (result) => bodyText(result)
});
const servedFromCache = /* @__PURE__ */ new Set();
const bodyText = (r) => {
  const s = String(r?.body ?? "");
  return r?.base64Encoded ? new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))) : s;
};
const reqMeta = /* @__PURE__ */ new Map();
function reqMetaOf(tabId) {
  let m = reqMeta.get(tabId);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    reqMeta.set(tabId, m);
  }
  if (m.size > 3e3) for (const k of [...m.keys()].slice(0, 1e3)) m.delete(k);
  return m;
}
function setCookieNamesOf(headers) {
  if (!headers || typeof headers !== "object") return [];
  const now = Date.now();
  const out = [];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== "set-cookie") continue;
    for (const line of String(v).split("\n")) {
      const eq = line.indexOf("=");
      const name = (eq > 0 ? line.slice(0, eq) : "").trim();
      if (!name || out.length >= 60) continue;
      const expires = setCookieExpiry(line, now);
      out.push({ name, httpOnly: /;\s*httponly\s*(?:;|$)/i.test(line), ...expires !== null ? { expires } : {} });
    }
  }
  return out;
}
function framesOf(stack) {
  const frames = [];
  let st = stack;
  let asyncDesc = "";
  while (st && frames.length < 40) {
    for (const f of st.callFrames || []) {
      if (frames.length >= 40) break;
      frames.push({ functionName: String(f.functionName || ""), scriptId: String(f.scriptId), url: String(f.url || ""), lineNumber: f.lineNumber, columnNumber: f.columnNumber, ...asyncDesc ? { async: asyncDesc } : {} });
      asyncDesc = "";
    }
    asyncDesc = st.parent ? String(st.parent.description || "异步") : "";
    st = st.parent;
  }
  return frames;
}
function networkRequestOf(p) {
  if (!p || !p.request) return null;
  const url = String(p.request.url || "");
  if (/^(data|blob|chrome-extension|about|chrome):/i.test(url)) return null;
  const frames = framesOf(p.initiator && p.initiator.stack);
  const headers = p.request.headers && typeof p.request.headers === "object" ? Object.entries(p.request.headers).map(([name, value]) => ({ name, value: String(value) })) : [];
  const body = postBodyOf(p.request);
  return {
    requestId: String(p.requestId),
    method: String(p.request.method || ""),
    url,
    type: String(p.type || "Other"),
    time: typeof p.wallTime === "number" ? Math.round(p.wallTime * 1e3) : Date.now(),
    frames,
    headers,
    initiatorType: String(p.initiator?.type || ""),
    ...p.documentURL ? { documentURL: String(p.documentURL) } : {},
    ...p.loaderId ? { loaderId: String(p.loaderId) } : {},
    // 2026-12-06 spa14：服务器重定向之后浏览器跟着发的这一次（同一个 requestId，带着前一次的返回头）：发起方是 other，没有调用栈
    ...p.redirectResponse ? { redirectFrom: { url: String(p.redirectResponse.url || ""), status: Number(p.redirectResponse.status) || 0 } } : {},
    ...body !== null ? { postData: body.slice(0, POST_DATA_MAX), ...body.length > POST_DATA_MAX ? { postDataTruncated: true } : {} } : p.request.hasPostData ? { postDataTruncated: true } : {}
  };
}
function postBodyOf(req) {
  const entries = Array.isArray(req.postDataEntries) ? req.postDataEntries : null;
  if (entries && entries.length > 0 && entries.every((e) => typeof e?.bytes === "string") && entries.reduce((n, e) => n + e.bytes.length, 0) <= 4e6) {
    try {
      let bin = "";
      for (const e of entries) bin += atob(e.bytes);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        return bin;
      }
    } catch {
    }
  }
  return typeof req.postData === "string" ? req.postData : null;
}
function emit(tabId, msg) {
  for (const listener of eventListeners) {
    listener(tabId, msg);
  }
}
function log(tabId, level, message) {
  emit(tabId, { type: "debugger-event", event: { kind: "log", level, message } });
}
function handlePaused(tabId, params) {
  const callFrames = params.callFrames || [];
  const reason = params.reason || "unknown";
  const info = {
    reason,
    callFrames: callFrames.map((cf) => ({
      callFrameId: cf.callFrameId,
      functionName: cf.functionName || "(anonymous)",
      location: {
        scriptId: cf.location?.scriptId || "",
        lineNumber: cf.location?.lineNumber || 0,
        columnNumber: cf.location?.columnNumber || 0
      },
      url: cf.url || ""
    })),
    // 2026-12-04：面板据此知道这次停在哪些插件断点上（放开正停着的断点时接着继续执行）
    hitBreakpoints: Array.isArray(params.hitBreakpoints) ? params.hitBreakpoints.map(String) : []
  };
  log(tabId, "info", `已暂停 (${reason})`);
  emit(tabId, { type: "debugger-event", event: { kind: "paused", info } });
}
function handleScriptParsed(tabId, params) {
  noteFlood(tabId, params);
  let metas = scriptMeta.get(tabId);
  if (!metas) {
    metas = /* @__PURE__ */ new Map();
    scriptMeta.set(tabId, metas);
  }
  noteMeta(metas, params);
  guardMutedStorm(tabId, "", params.hash);
  const info = {
    scriptId: params.scriptId,
    url: params.url || "",
    startLine: params.startLine || 0,
    startColumn: params.startColumn || 0,
    endLine: params.endLine || 0,
    endColumn: params.endColumn || 0,
    sourceMapURL: params.sourceMapURL,
    ...typeof params.length === "number" ? { length: params.length } : {},
    // 2026-12-02 不下断点也能解码：脚本所在的执行上下文（没有暂停时在这里只读求值），原来没有转过来
    ...typeof params.executionContextId === "number" ? { executionContextId: params.executionContextId } : {},
    ...params.hash ? { hash: String(params.hash) } : {},
    ...params.scriptLanguage ? { scriptLanguage: String(params.scriptLanguage) } : {}
  };
  emit(tabId, { type: "debugger-event", event: { kind: "script-parsed", info } });
}
class ScriptCollector {
  scripts = /* @__PURE__ */ new Map();
  sourceHashMap = /* @__PURE__ */ new Map();
  // hash → scriptId（去重）
  /**
   * 记录新脚本（来自 Debugger.scriptParsed 事件）
   */
  addScript(info) {
    if (this.scripts.has(info.scriptId)) {
      return null;
    }
    const isDynamic = info.url.startsWith("eval:") || info.url === "" || info.url.includes("VM");
    const script = {
      scriptId: info.scriptId,
      url: info.url,
      executionContextId: info.executionContextId,
      startLine: info.startLine,
      startColumn: info.startColumn,
      endLine: info.endLine,
      endColumn: info.endColumn,
      sourceMapURL: info.sourceMapURL,
      hash: "",
      // 未获取源码时为空
      isDynamic,
      source: null,
      analyzed: false
    };
    this.scripts.set(info.scriptId, script);
    return script;
  }
  /** 忘掉一个没取过源码的脚本（很短的匿名脚本太多时的旧副本，见 tiny-scripts.ts） */
  forget(scriptId) {
    if (this.scripts.get(scriptId)?.source === null) this.scripts.delete(scriptId);
  }
  /**
   * 设置脚本源码（来自 Debugger.getScriptSource）
   */
  setScriptSource(scriptId, source) {
    const script = this.scripts.get(scriptId);
    if (!script) return;
    script.source = source;
    script.hash = this.hashSource(source);
    this.sourceHashMap.get(script.hash);
    this.sourceHashMap.set(script.hash, scriptId);
  }
  /**
   * 标记脚本分析完成
   */
  markAnalyzed(scriptId, result, error) {
    const script = this.scripts.get(scriptId);
    if (!script) return;
    script.analyzed = true;
    script.discoveryResult = result;
    if (error) script.analysisError = error;
  }
  /**
   * 获取脚本
   */
  getScript(scriptId) {
    return this.scripts.get(scriptId);
  }
  /**
   * 获取所有脚本列表
   */
  getAllScripts() {
    return Array.from(this.scripts.values());
  }
  /**
   * 获取未获取源码的脚本
   */
  getScriptsNeedingSource() {
    return Array.from(this.scripts.values()).filter((s) => s.source === null);
  }
  /**
   * 获取已获取源码但未分析的脚本
   */
  getScriptsNeedingAnalysis() {
    return Array.from(this.scripts.values()).filter(
      (s) => s.source !== null && !s.analyzed
    );
  }
  /**
   * 清空所有脚本（页面刷新时）
   */
  clear() {
    this.scripts.clear();
    this.sourceHashMap.clear();
  }
  /**
   * 统计信息
   */
  getStats() {
    const all = Array.from(this.scripts.values());
    return {
      total: all.length,
      withSource: all.filter((s) => s.source !== null).length,
      analyzed: all.filter((s) => s.analyzed).length,
      dynamic: all.filter((s) => s.isDynamic).length,
      failed: all.filter((s) => s.analysisError).length
    };
  }
  hashSource(source) {
    const sample = source.slice(0, 1e3);
    let hash = 0;
    for (let i = 0; i < sample.length; i++) {
      hash = (hash << 5) - hash + sample.charCodeAt(i) | 0;
    }
    return `${hash.toString(16)}_${source.length}`;
  }
}
const NOT_PAUSED = "当前没有处于暂停状态的调用栈（未收到用户断点暂停，或执行已恢复）";
const STALE_PAUSE = "请求针对的那次暂停已经结束（执行已恢复或停在了下一处断点），没有在新的暂停里求值";
const PAUSE_CHANGED = "读取期间暂停发生了变化（执行已恢复或停在了下一处断点），结果作废";
const MAX_SCOPE_VARIABLES = 1e3;
const MAX_EXPANDED_OBJECTS = 40;
const MAX_OBJECT_FIELDS = 60;
const MAX_CACHE_ENTRIES = 2e4;
const FULL_DEPTH = 6;
const FULL_MAX_CHARS = 3e5;
const FULL_MAX_OBJECTS = 400;
const FULL_MAX_ITEMS = 5e3;
function remoteArg(o) {
  return o.objectId ? { objectId: o.objectId } : o.unserializableValue ? { unserializableValue: o.unserializableValue } : o.type === "undefined" ? {} : { value: o.value };
}
const CLOSURE_PICK_FN = `function(arities, names, any, all){
  var out = [], byName = [], byArity = [], i, f, n, nm, m, c, total = this.length;
  for (i = 0; i < arities.length; i++) {
    if (any[i]) { byArity[arities[i]] = true; continue; }
    m = byName[arities[i]];
    if (m === undefined) m = byName[arities[i]] = { __proto__: null };
    m[names[i]] = true;
  }
  for (i = 0; i < total; i++) {
    f = this[i];
    // 2026-12-06：读 length、name 时抛错的（页面用 Proxy 包过的函数，get 里会抛错）跳过这一个，不让整次查找失败
    if (!all) {
      try {
        n = f.length;
        if (typeof n !== 'number') continue;
        if (byArity[n] !== true) {
          m = byName[n];
          if (m === undefined) continue;
          nm = f.name;
          if (typeof nm !== 'string' || m[nm] !== true) continue;
        }
      } catch (e) { continue; }
    }
    if (c === undefined || c.length >= 4000) { c = []; out[out.length] = c; }
    c[c.length] = f;
  }
  out[out.length] = total;
  return out;
}`;
const FN_LIST_KEEP_MS = 3e3;
class ManualCapture {
  constructor(send, options = {}, resolveScriptUrl = () => "") {
    this.send = send;
    this.resolveScriptUrl = resolveScriptUrl;
    this.options = {
      enabled: true,
      autoDetectCalls: true,
      captureLocals: false,
      ...options
    };
  }
  records = [];
  options;
  /** 当前暂停的完整 callFrames；恢复执行或页面重置后为 null */
  pausedFrames = null;
  /**
   * 暂停编号：每次暂停、恢复、重置都加 1。帧序号只在一次暂停之内有意义，
   * 用户连续按继续停到下一处断点时，同一个序号会指向另一次暂停的帧，所以求值和读缓存都核对这个编号。
   */
  pauseSeq = 0;
  /** 这一次暂停里读到的变量对象（objectId → RemoteObject，带 V8 的预览）；暂停变了就清空 */
  remoteById = /* @__PURE__ */ new Map();
  isEnabled() {
    return this.options.enabled;
  }
  setEnabled(enabled) {
    this.options.enabled = enabled;
  }
  getOptions() {
    return { ...this.options };
  }
  setOptions(options) {
    this.options = { ...this.options, ...options };
  }
  getRecords() {
    return [...this.records];
  }
  clear() {
    this.records = [];
  }
  /** 当前是否持有一个有效的暂停调用栈 */
  isPaused() {
    return this.pausedFrames !== null;
  }
  /** Debugger.resumed：保存的调用栈失效 */
  onResumed() {
    this.pausedFrames = null;
    this.pauseSeq++;
    this.remoteById.clear();
  }
  /** 页面刷新 / 调试器断开：保存的调用栈失效 */
  onReset() {
    this.pausedFrames = null;
    this.pauseSeq++;
    this.remoteById.clear();
  }
  /**
   * 处理用户手动断点触发的暂停事件（不会 resume，不会 step）
   *
   * @param params Debugger.paused 事件参数
   */
  async onManualPause(params) {
    if (!this.options.enabled) {
      return { handled: false };
    }
    const callFrames = params.callFrames || [];
    this.pauseSeq++;
    this.remoteById.clear();
    if (callFrames.length === 0) {
      this.pausedFrames = null;
      return { handled: false };
    }
    this.pausedFrames = callFrames;
    const topFrame = callFrames[0];
    const location = topFrame.location;
    const functionName = topFrame.functionName || "(anonymous)";
    const scriptId = location?.scriptId || "";
    const scriptUrl = this.urlOf(scriptId, topFrame.url);
    const record = {
      timestamp: Date.now(),
      scriptId,
      scriptUrl,
      location: {
        lineNumber: location?.lineNumber ?? 0,
        columnNumber: location?.columnNumber ?? 0
      },
      functionName,
      expression: "",
      stackDepth: callFrames.length
    };
    if (this.options.captureLocals) {
      try {
        record.localVariables = await this.readLocals(topFrame);
      } catch (e) {
      }
    }
    if (this.options.autoDetectCalls) ;
    this.records.push(record);
    return { handled: true, record };
  }
  /** 当前暂停的调用栈（按 frameIndex 编号，0 = 栈顶） */
  getFrames() {
    if (!this.pausedFrames) return { success: false, error: NOT_PAUSED };
    return {
      success: true,
      pauseId: this.pauseSeq,
      frames: this.pausedFrames.map((cf, index) => this.frameInfo(cf, index))
    };
  }
  /** 读取指定帧的作用域链（Local / Closure / Block 等逐层展开，global 不展开） */
  async getScopes(frameIndex, pauseId, expandObjects = false) {
    const seq = this.pauseSeq;
    if (pauseId !== void 0 && pauseId !== null && pauseId !== seq) return { success: false, error: STALE_PAUSE };
    const out = await this.getScopesNow(frameIndex, expandObjects);
    if (pauseId !== void 0 && pauseId !== null && this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED };
    return out;
  }
  async getScopesNow(frameIndex, expandObjects = false) {
    const p = this.pick(frameIndex);
    if (!p.frame) return { success: false, error: p.error };
    const frame = p.frame;
    const scopes = [];
    for (const s of frame.scopeChain ?? []) {
      const info = { type: s.type, variables: {} };
      if (s.name) info.name = s.name;
      if (s.type === "global") {
        info.skipped = "global 作用域不展开";
      } else if (s.object && s.object.objectId) {
        try {
          const r = await this.readObject(s.object.objectId, expandObjects);
          info.variables = r.variables;
          if (r.objectFields) info.objectFields = r.objectFields;
          if (r.objectFieldKinds) info.objectFieldKinds = r.objectFieldKinds;
          if (r.truncated) info.truncated = true;
        } catch (e) {
          info.skipped = "读取失败: " + (e && e.message ? e.message : String(e));
        }
      }
      scopes.push(info);
    }
    return { success: true, frameIndex, functionName: frame.functionName || "(anonymous)", scopes };
  }
  /**
   * 在指定帧中求值表达式。
   * frameIndex 优先（按当前暂停调用栈解析出 callFrameId）；只给 callFrameId 时直接使用。
   * 同时给出且互相矛盾时拒绝。给了 pauseId 时只在那一次暂停里求值；求值期间暂停变了，结果作废。
   */
  async evaluateOnFrame(target, expression, opts = {}) {
    if (typeof expression !== "string" || expression.trim() === "") {
      return { success: false, error: "表达式不能为空" };
    }
    const seq = this.pauseSeq;
    if (target.pauseId !== void 0 && target.pauseId !== null && target.pauseId !== seq) {
      return { success: false, error: STALE_PAUSE, stalePause: true };
    }
    let callFrameId = target.callFrameId;
    if (target.frameIndex !== void 0 && target.frameIndex !== null) {
      const p = this.pick(target.frameIndex);
      if (!p.frame) return { success: false, error: p.error };
      if (callFrameId && callFrameId !== p.frame.callFrameId) {
        return { success: false, error: "callFrameId 与 frameIndex 指向的帧不一致" };
      }
      callFrameId = p.frame.callFrameId;
    }
    if (!callFrameId) {
      return { success: false, error: "必须提供 callFrameId 或 frameIndex" };
    }
    const out = await this.evaluateOnCallFrame(callFrameId, expression, opts);
    if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
    return out;
  }
  /** 这次暂停的第 frameIndex 帧；alive：还停在这一次上 */
  frameAt(frameIndex, pauseId) {
    if (pauseId !== this.pauseSeq) return { error: STALE_PAUSE };
    const p = this.pick(frameIndex);
    return p.frame ? { callFrameId: p.frame.callFrameId, alive: () => this.pauseSeq === pauseId } : { error: p.error ?? NOT_PAUSED };
  }
  /**
   * 在指定 callFrameId 中求值表达式（不 resume，不 step）
   */
  async evaluateOnCallFrame(callFrameId, expression, opts = {}) {
    try {
      const res = await this.send("Debugger.evaluateOnCallFrame", {
        callFrameId,
        expression,
        silent: true,
        throwOnSideEffect: true,
        generatePreview: true
      });
      return await this.evalResult(res, opts);
    } catch (e) {
      return {
        success: false,
        error: e && e.message ? e.message : String(e)
      };
    }
  }
  /**
   * 2026-12-02 不下断点也能解码（解码函数和字符串数组声明在脚本顶层时）：在脚本所在的执行上下文里求值，不需要暂停。
   * 与帧里求值一样 throwOnSideEffect 固定为 true（V8 同时不会停在断点上），结果处理相同；用完释放这次求值留下的对象句柄
   */
  async evaluateGlobal(contextId, expression, opts = {}) {
    if (typeof expression !== "string" || expression.trim() === "") return { success: false, error: "表达式不能为空" };
    if (typeof contextId !== "number") return { success: false, error: "没有执行上下文" };
    const objectGroup = "ob-recover-global";
    try {
      const res = await this.send("Runtime.evaluate", {
        expression,
        contextId,
        objectGroup,
        silent: true,
        throwOnSideEffect: true,
        generatePreview: true
      });
      return await this.evalResult(res, opts);
    } catch (e) {
      return { success: false, error: e && e.message ? e.message : String(e) };
    } finally {
      try {
        await this.send("Runtime.releaseObjectGroup", { objectGroup });
      } catch {
      }
    }
  }
  /**
   * 2026-12-05 用户（swguancha 的返回内容）：解密函数是 webpack 模块里的局部函数，没有暂停时「从函数外面取不到它」。
   *
   * 不靠名字，按定义的位置找到页面里活着的函数对象，在它的闭包里只读求值：
   *   1. Runtime.queryObjects 列出这个执行上下文里所有的函数（原型链上有 Function.prototype 的对象；V8 遍历堆，不执行页面代码）；
   *   2. 在页面里只读地按源码文字筛（Function.prototype.toString 是内置函数；页面把它换成有副作用的版本时 V8 拒绝，这里就说找不到）；
   *   3. 筛出来的再看内部属性 [[FunctionLocation]]：必须落在目标函数的范围里（Runtime.getProperties 只读，页面改不了它）；
   *   4. 函数的 [[Scopes]] 里是它闭包里的变量（只读地读出来）。表达式包成一个函数，用到的闭包变量按名字作参数传进去，
   *      Runtime.callFunctionOn 执行，throwOnSideEffect 固定为 true。
   * 表达式里可以用 __f（目标函数自己）和 __v（面板给的值，例如密文）。names 里的名字在闭包里没有时不求值（否则会读到同名的全局，读错）
   */
  async closureEval(contextId, targets, evals) {
    const out = { success: true, targets: {}, results: [] };
    if (typeof contextId !== "number") return { ...out, success: false, error: "没有执行上下文" };
    const objectGroup = "ob-recover-closure";
    const timing = { query: 0, filter: 0, read: 0, evals: 0, fns: 0, compared: 0, reused: false };
    out.timing = timing;
    let mark = Date.now();
    const lap = (k) => {
      const now = Date.now();
      timing[k] += now - mark;
      mark = now;
    };
    try {
      const got = await this.liveClosures(contextId, targets, objectGroup, timing, lap, out.targets, false);
      if ("error" in got) return { ...out, success: false, error: got.error };
      const live = got.live;
      for (const e of evals) {
        const cands = [e.target, ...e.fallback ?? []].map((k) => live.get(k)).filter((x) => !!x);
        if (!cands.length) {
          out.results.push({ id: e.id, ok: false, error: "not-found" });
          continue;
        }
        const t = cands.find((c) => e.names.every((n) => c.vars.has(n))) ?? cands[0];
        const missing = e.names.filter((n) => !t.vars.has(n));
        if (missing.length) {
          out.results.push({ id: e.id, ok: false, error: "unbound", unbound: missing });
          continue;
        }
        const names = e.names.filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== "__f" && n !== "__v");
        const decl = "function(" + [...names, "__f", "__v"].join(",") + "){ return (" + e.expression + "\n); }";
        const wantFn = e.want === "function";
        let r;
        try {
          r = await this.send("Runtime.callFunctionOn", {
            objectId: t.fnId,
            functionDeclaration: decl,
            arguments: [...names.map((n) => remoteArg(t.vars.get(n))), { objectId: t.fnId }, e.value === void 0 ? {} : { value: e.value }],
            returnByValue: !wantFn,
            objectGroup,
            silent: true,
            throwOnSideEffect: true
          });
        } catch (err) {
          out.results.push({ id: e.id, ok: false, error: String(err?.message ?? err).slice(0, 200) });
          continue;
        }
        if (r.exceptionDetails) {
          const d = String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "evaluation threw");
          out.results.push({ id: e.id, ok: false, error: d.split("\n")[0].slice(0, 200), ...d.includes("Possible side-effect in debug-evaluate") ? { sideEffect: true } : {} });
          continue;
        }
        if (wantFn) {
          if (r.result?.type !== "function" || !r.result.objectId) {
            out.results.push({ id: e.id, ok: false, error: "not-a-function" });
            continue;
          }
          let loc = null;
          try {
            loc = await this.functionLocationOf(r.result.objectId, 0);
          } catch {
          }
          out.results.push({ id: e.id, ok: true, functionSource: String(r.result.description ?? "").slice(0, FN_SOURCE_MAX), ...loc ? { functionLocation: loc } : {} });
          continue;
        }
        out.results.push({ id: e.id, ok: true, value: r.result?.type === "undefined" ? void 0 : r.result?.value, type: String(r.result?.subtype ?? r.result?.type ?? "") });
      }
      lap("evals");
      return out;
    } catch (e) {
      return { ...out, success: false, error: e && e.message ? String(e.message).slice(0, 200) : String(e) };
    } finally {
      try {
        await this.send("Runtime.releaseObjectGroup", { objectGroup });
      } catch {
      }
    }
  }
  /**
   * 按源码文字与定义位置找到页面里活着的这些函数，读出它们闭包里的变量（全局的不读）。函数对象放在 objectGroup 里，调用方用完放掉。
   * moduleOnly（2026-12-06 jianyu360）：只要最外层作用域就是模块作用域的函数，只读模块作用域里的名字（别的作用域里同名的变量不会混进来）
   */
  async liveClosures(contextId, targets, objectGroup, timing, lap, infoOut, moduleOnly) {
    const items = async (objectId) => {
      const r = await this.send("Runtime.getProperties", { objectId, ownProperties: true });
      return (r.result ?? []).filter((p) => /^\d+$/.test(p.name) && p.value).sort((a, b) => Number(a.name) - Number(b.name)).map((p) => p.value);
    };
    const bySource = /* @__PURE__ */ new Map();
    targets.forEach((t, i) => {
      const l = bySource.get(t.source);
      if (l) l.push(i);
      else bySource.set(t.source, [i]);
    });
    const found = targets.map(() => []);
    const pick = async (listId, want, any, all) => {
      const pairs = /* @__PURE__ */ new Map();
      for (const i of want) for (const name of any ? [""] : targets[i].names) pairs.set(targets[i].arity + ":" + name, { arity: targets[i].arity, name });
      const list = [...pairs.values()];
      const r = await this.send("Runtime.callFunctionOn", {
        objectId: listId,
        functionDeclaration: CLOSURE_PICK_FN,
        arguments: [{ value: list.map((x) => x.arity) }, { value: list.map((x) => x.name) }, { value: list.map(() => any) }, { value: all }],
        objectGroup,
        silent: true,
        throwOnSideEffect: true
      });
      if (r.exceptionDetails || !r.result?.objectId) {
        const d = String(r.exceptionDetails?.exception?.description || r.exceptionDetails?.text || "");
        return d.includes("Possible side-effect") ? "refused" : d.split("\n")[0].slice(0, 160) || "在页面里找函数失败";
      }
      const wanted = new Set(want);
      for (const chunk of await items(r.result.objectId)) {
        if (chunk.type === "number") {
          timing.fns = Number(chunk.value) || 0;
          continue;
        }
        if (!chunk.objectId || want.every((i) => found[i].length >= 6)) continue;
        for (const fn of await items(chunk.objectId)) {
          if (fn.type !== "function" || !fn.objectId || typeof fn.description !== "string") continue;
          timing.compared++;
          for (const i of bySource.get(fn.description) ?? []) if (wanted.has(i) && found[i].length < 6) found[i].push(fn);
        }
      }
      return "ok";
    };
    const everyone = targets.map((_, i) => i);
    const search = async (listId) => {
      let state = await pick(listId, everyone, false, false);
      if (state === "ok") {
        const miss = everyone.filter((i) => targets[i].deep && found[i].length === 0);
        if (miss.length) state = await pick(listId, miss, true, false);
      }
      if (state === "refused") state = await pick(listId, everyone, false, true);
      return state === "ok" ? null : state === "refused" ? "V8 没让在页面里列出函数" : state;
    };
    let listed = await this.listFunctions(contextId, false);
    if (!listed) return { error: "读不到 Function.prototype" };
    timing.reused = listed.reused;
    lap("query");
    let failed;
    try {
      failed = await search(listed.objectId);
    } catch (e) {
      if (!listed.reused) throw e;
      for (const l of found) l.length = 0;
      listed = await this.listFunctions(contextId, true);
      if (!listed) return { error: "读不到 Function.prototype" };
      timing.reused = false;
      lap("query");
      failed = await search(listed.objectId);
    }
    if (failed) return { error: failed };
    lap("filter");
    const live = /* @__PURE__ */ new Map();
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const info = { found: 0, vars: [] };
      infoOut[t.key] = info;
      for (const fn of found[i]) {
        const props = await this.send("Runtime.getProperties", { objectId: fn.objectId, ownProperties: true });
        const internal = props.internalProperties ?? [];
        const loc = internal.find((p) => p.name === "[[FunctionLocation]]")?.value?.value;
        if (!loc || loc.scriptId !== t.scriptId) continue;
        const after = loc.lineNumber > t.startLine || loc.lineNumber === t.startLine && loc.columnNumber >= t.startColumn;
        const before = loc.lineNumber < t.endLine || loc.lineNumber === t.endLine && loc.columnNumber < t.endColumn;
        if (!after || !before) continue;
        info.found++;
        if (live.has(t.key)) continue;
        const vars = /* @__PURE__ */ new Map();
        const scopes = internal.find((p) => p.name === "[[Scopes]]")?.value;
        const chain = scopes?.objectId ? await items(scopes.objectId) : [];
        if (moduleOnly && !/^Module/.test(String(chain[0]?.description ?? ""))) continue;
        for (const s of chain) {
          if (!s.objectId || /^Global/.test(String(s.description ?? ""))) continue;
          if (moduleOnly && !/^(Module|Script)/.test(String(s.description ?? ""))) continue;
          const vr = await this.send("Runtime.getProperties", { objectId: s.objectId, ownProperties: true });
          for (const v of vr.result ?? []) if (v.value && typeof v.name === "string" && !vars.has(v.name)) vars.set(v.name, v.value);
        }
        live.set(t.key, { fnId: fn.objectId, vars });
        info.vars = [...vars].map(([name, v]) => ({ name, type: String(v.subtype ?? v.type), ...v.type === "function" ? {} : { preview: String(v.type === "string" ? v.value : v.description ?? v.value).slice(0, 80) } }));
      }
    }
    lap("read");
    return { live };
  }
  /**
   * 2026-12-06 jianyu360 main-cabdead5.js（用户：「显示的是没有解密过的」）：ES module 顶层的名字不是页面的全局变量，没有暂停时 Runtime.evaluate 读不到解码函数。
   * 在模块作用域里只读求值：anchors 是模块顶层声明、从不重新赋值的函数，按定义位置找到页面里的其中一个（最外层作用域是模块作用域的），
   * 把表达式里出现的、模块作用域里有的名字当参数传进去，在它上面 callFunctionOn（throwOnSideEffect 固定为 true）。结果与 evaluateGlobal 相同的格式
   */
  async evaluateInModule(contextId, anchors, expression, opts = {}) {
    if (typeof expression !== "string" || expression.trim() === "") return { success: false, error: "表达式不能为空" };
    if (typeof contextId !== "number") return { success: false, error: "没有执行上下文" };
    if (!Array.isArray(anchors) || anchors.length === 0) return { success: false, error: "没有可用来找模块作用域的函数" };
    const objectGroup = "ob-recover-module";
    const timing = { query: 0, filter: 0, read: 0, evals: 0, fns: 0, compared: 0, reused: false };
    try {
      const got = await this.liveClosures(contextId, anchors, objectGroup, timing, () => void 0, {}, true);
      if ("error" in got) return { success: false, error: got.error };
      const t = anchors.map((a) => got.live.get(a.key)).find((x) => !!x);
      if (!t) return { success: false, error: "页面里找不到这个模块顶层的函数（模块还没执行，或源码对不上）" };
      const names = [...t.vars.keys()].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && new RegExp("(^|[^\\w$])" + n.replace(/\$/g, "\\$") + "(?![\\w$])").test(expression));
      const res = await this.send("Runtime.callFunctionOn", {
        objectId: t.fnId,
        functionDeclaration: "function(" + names.join(",") + "){ return (" + expression + "\n); }",
        arguments: names.map((n) => remoteArg(t.vars.get(n))),
        objectGroup,
        silent: true,
        throwOnSideEffect: true,
        generatePreview: true
      });
      return await this.evalResult(res, opts);
    } catch (e) {
      return { success: false, error: e && e.message ? String(e.message).slice(0, 200) : String(e) };
    } finally {
      try {
        await this.send("Runtime.releaseObjectGroup", { objectGroup });
      } catch {
      }
    }
  }
  /** 刚列出的全部函数（一个数组的句柄），各用各的对象组，过期或换掉时放掉 */
  fnList = null;
  fnListSeq = 0;
  /** 页面里这个执行上下文的全部函数对象。fresh 为假时，几秒内列过的直接用 */
  async listFunctions(contextId, fresh) {
    const have = this.fnList;
    if (!fresh && have && have.contextId === contextId && Date.now() - have.at < FN_LIST_KEEP_MS) return { objectId: have.objectId, reused: true };
    this.dropFnList();
    const group = "ob-recover-closure-all-" + ++this.fnListSeq;
    const release = () => {
      this.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => {
      });
    };
    try {
      const proto = await this.send("Runtime.evaluate", { expression: "Function.prototype", contextId, objectGroup: group, silent: true, throwOnSideEffect: true });
      if (proto.exceptionDetails || !proto.result?.objectId) {
        release();
        return null;
      }
      const all = await this.send("Runtime.queryObjects", { prototypeObjectId: proto.result.objectId, objectGroup: group });
      const objectId = all.objects?.objectId;
      if (!objectId) {
        release();
        return null;
      }
      this.dropFnList();
      const timer = setTimeout(() => {
        if (this.fnList?.group === group) this.dropFnList();
      }, FN_LIST_KEEP_MS);
      this.fnList = { contextId, objectId, group, at: Date.now(), timer };
      return { objectId, reused: false };
    } catch (e) {
      release();
      throw e;
    }
  }
  dropFnList() {
    const have = this.fnList;
    if (!have) return;
    this.fnList = null;
    clearTimeout(have.timer);
    this.send("Runtime.releaseObjectGroup", { objectGroup: have.group }).catch(() => {
    });
  }
  /** 求值结果（Debugger.evaluateOnCallFrame 或 Runtime.evaluate 的返回）→ 内部格式：副作用拒绝、函数位置与源码、完整写法 */
  async evalResult(res, opts) {
    {
      if (res.exceptionDetails) {
        const description = String(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "evaluation threw");
        if (description.includes("Possible side-effect in debug-evaluate")) {
          return { success: false, sideEffectBlocked: true, error: "V8 的 throwOnSideEffect 拒绝了这次求值（可能有副作用）：" + description };
        }
        return { success: false, error: description };
      }
      const out = {
        success: true,
        result: this.toValue(res.result)
      };
      if (res.result && res.result.type === "function" && typeof res.result.description === "string") out.functionSource = res.result.description.slice(0, FN_SOURCE_MAX);
      if (opts.full && out.result) {
        try {
          if (res.result && res.result.type === "object" && res.result.objectId) {
            const full = await this.fullText(res.result, 0, { chars: FULL_MAX_CHARS, objects: FULL_MAX_OBJECTS });
            if (full !== null) out.result.full = full;
          } else if (res.result && res.result.type === "string" && typeof res.result.value === "string" && res.result.value.length > 2e3 && res.result.value.length <= FULL_MAX_CHARS) {
            out.result.full = JSON.stringify(res.result.value);
          }
        } catch {
        }
      }
      if (res.result && res.result.type === "function" && res.result.objectId) {
        try {
          const loc = await this.functionLocationOf(res.result.objectId, 0);
          if (loc) out.functionLocation = loc;
        } catch {
        }
      }
      return out;
    }
  }
  /**
   * 对象的完整写法：只用 Runtime.getProperties 读自己的可枚举属性（访问器写成 (…)，不调用 getter），字符串完整，
   * 普通对象与数组最多展开 FULL_DEPTH 层（更深的写成类名或 Array(n)）；Date、正则、节点、Map/Set 等用 V8 的说明或预览。
   * 写法与 previewText 相同（{key: value, …}、(n) [a, b]），面板再排成一行一个键。超过字数或对象个数上限返回 null（改用预览）
   */
  async fullText(o, depth, budget) {
    if (o.subtype === "null") return "null";
    const isArr = o.subtype === "array" || o.subtype === "typedarray";
    const desc = String(o.description ?? "");
    if (o.subtype && !isArr) return o.preview ? previewText(o.preview, desc) ?? desc : desc;
    if (depth >= FULL_DEPTH) return isArr ? desc : desc && desc !== "Object" ? desc + " {…}" : "{…}";
    if (--budget.objects < 0 || !o.objectId) return null;
    const r = await this.send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true, generatePreview: true });
    const props = (r.result ?? []).filter((p) => !p.symbol && typeof p.name === "string");
    if (!isArr && o.preview && Array.isArray(o.preview.properties)) {
      const ownData = new Set(props.filter((p) => p.enumerable !== false && "value" in p).map((p) => p.name));
      if (!o.preview.properties.every((pp) => ownData.has(String(pp.name)))) return previewText(o.preview, desc) ?? desc;
    }
    const one = async (p) => {
      if (!p.value) return p.get || p.set ? "(…)" : "undefined";
      const v = p.value;
      if (v.type === "string") return JSON.stringify(String(v.value ?? ""));
      if (v.type === "object") return this.fullText(v, depth + 1, budget);
      if (v.type === "function") return "ƒ";
      if (v.type === "undefined") return "undefined";
      if (v.unserializableValue) return String(v.unserializableValue);
      if (v.type === "symbol") return String(v.description ?? "Symbol()");
      return String(v.value);
    };
    const parts = [];
    const spend = (s) => {
      budget.chars -= s.length + 2;
      return budget.chars >= 0;
    };
    if (isArr) {
      const lenM = /\((\d+)\)$/.exec(desc);
      const len = lenM ? Number(lenM[1]) : props.filter((p) => /^\d+$/.test(p.name)).length;
      if (len > FULL_MAX_ITEMS) return null;
      const byIndex = new Map(props.filter((p) => /^\d+$/.test(p.name)).map((p) => [Number(p.name), p]));
      for (let i = 0; i < len; i++) {
        const p = byIndex.get(i);
        const s = p ? await one(p) : "empty";
        if (s === null || !spend(s)) return null;
        parts.push(s);
      }
      return "(" + len + ") [" + parts.join(", ") + "]";
    }
    const key = (k) => /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
    const own = props.filter((p) => p.enumerable !== false);
    if (own.length > FULL_MAX_ITEMS) return null;
    for (const p of own) {
      const s = await one(p);
      if (s === null) return null;
      const kv = key(p.name) + ": " + s;
      if (!spend(kv)) return null;
      parts.push(kv);
    }
    const head = desc && desc !== "Object" ? desc + " " : "";
    return head + "{" + parts.join(", ") + "}";
  }
  /** 这一次暂停里读到的变量对象的完整写法（与悬停相同的 fullText）；暂停变了、句柄不是这次读到的就不给 */
  async fullObject(objectId, pauseId) {
    if (pauseId !== this.pauseSeq) return { success: false, error: STALE_PAUSE, stalePause: true };
    const o = this.remoteById.get(objectId);
    if (!o) return { success: false, error: "这个对象不是本次暂停读到的变量" };
    const seq = this.pauseSeq;
    try {
      const text = await this.fullText(o, 0, { chars: FULL_MAX_CHARS, objects: FULL_MAX_OBJECTS });
      if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
      return text === null ? { success: false, error: "对象太大，只显示预览" } : { success: true, text };
    } catch (e) {
      return { success: false, error: e && e.message ? e.message : String(e) };
    }
  }
  /** 函数定义的位置（CDP 坐标）；原生函数没有。只读：Runtime.getProperties 不执行页面代码 */
  async functionLocationOf(objectId, depth) {
    if (depth > 3) return null;
    const r = await this.send("Runtime.getProperties", { objectId, ownProperties: true });
    const internal = r.internalProperties ?? [];
    const loc = internal.find((p) => p.name === "[[FunctionLocation]]")?.value?.value;
    if (loc && typeof loc.scriptId === "string") return { scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber, ...depth > 0 ? { viaBind: true } : {} };
    const target = internal.find((p) => p.name === "[[TargetFunction]]")?.value;
    if (target && target.objectId) return this.functionLocationOf(target.objectId, depth + 1);
    return null;
  }
  pick(frameIndex) {
    if (!this.pausedFrames) return { error: NOT_PAUSED };
    if (typeof frameIndex !== "number" || !Number.isInteger(frameIndex)) {
      return { error: "frameIndex 必须是整数" };
    }
    if (frameIndex < 0 || frameIndex >= this.pausedFrames.length) {
      return { error: `frameIndex 越界：${frameIndex}（当前共 ${this.pausedFrames.length} 帧）` };
    }
    return { frame: this.pausedFrames[frameIndex] };
  }
  frameInfo(cf, index) {
    const scriptId = cf.location?.scriptId || "";
    return {
      index,
      pauseId: this.pauseSeq,
      callFrameId: cf.callFrameId,
      functionName: cf.functionName || "(anonymous)",
      scriptId,
      scriptUrl: this.urlOf(scriptId, cf.url),
      location: {
        lineNumber: cf.location?.lineNumber ?? 0,
        columnNumber: cf.location?.columnNumber ?? 0
      },
      scopeTypes: (cf.scopeChain ?? []).map((s) => s.type)
    };
  }
  /** Chrome 的 callFrame.url 可能为空，此时用 scriptId 向脚本收集器反查 */
  urlOf(scriptId, fromFrame) {
    if (fromFrame) return fromFrame;
    if (!scriptId) return "";
    try {
      return this.resolveScriptUrl(scriptId) || "";
    } catch {
      return "";
    }
  }
  /** 读取指定 frame 的局部变量 */
  async readLocals(frame) {
    const scope = (frame.scopeChain ?? []).find((s) => s.type === "local");
    if (!scope || !scope.object || !scope.object.objectId) {
      return {};
    }
    return (await this.readObject(scope.object.objectId)).variables;
  }
  /**
   * M 行：在暂停帧里取到 fnExpression 指向的函数（只允许普通标识符，按禁止副作用的方式求值），
   * 读它的 [[Scopes]]，在闭包里找到缓存变量 cacheName 与（可选）数组变量 arrayName，读出 arrayName[arrayIndex] 与缓存的全部字符串值。
   * 全程只用 Runtime.getProperties 读属性：不调用 getter（访问器属性只返回描述），不执行页面任何代码。
   */
  async readClosureCache(frameIndex, fnExpression, cacheName, arrayName, arrayIndex, pauseId) {
    const seq = this.pauseSeq;
    if (pauseId !== void 0 && pauseId !== null && pauseId !== seq) return { success: false, error: STALE_PAUSE, stalePause: true };
    const out = await this.readClosureCacheNow(frameIndex, fnExpression, cacheName, arrayName, arrayIndex);
    if (this.pauseSeq !== seq) return { success: false, error: PAUSE_CHANGED, stalePause: true };
    return out;
  }
  async readClosureCacheNow(frameIndex, fnExpression, cacheName, arrayName, arrayIndex) {
    if (!/^[A-Za-z_$][\w$]*$/.test(fnExpression) || !/^[A-Za-z_$][\w$]*$/.test(cacheName) || arrayName !== void 0 && !/^[A-Za-z_$][\w$]*$/.test(arrayName)) {
      return { success: false, error: "函数、缓存或数组名不是普通标识符" };
    }
    const p = this.pick(frameIndex);
    if (!p.frame) return { success: false, error: p.error };
    try {
      const fn = await this.send("Debugger.evaluateOnCallFrame", { callFrameId: p.frame.callFrameId, expression: fnExpression, silent: true, throwOnSideEffect: true });
      if (fn.exceptionDetails || !fn.result || fn.result.type !== "function" || !fn.result.objectId) {
        return { success: false, error: fnExpression + " 在这一帧里不是函数：" + String(fn.exceptionDetails?.exception?.description ?? fn.result?.type ?? "无结果").split("\n")[0] };
      }
      const props = await this.send("Runtime.getProperties", { objectId: fn.result.objectId, ownProperties: true });
      const scopesProp = (props.internalProperties ?? []).find((x) => x.name === "[[Scopes]]");
      if (!scopesProp || !scopesProp.value || !scopesProp.value.objectId) return { success: false, error: "读不到函数的 [[Scopes]]" };
      const scopes = await this.send("Runtime.getProperties", { objectId: scopesProp.value.objectId, ownProperties: true });
      for (const s of scopes.result ?? []) {
        const desc = String(s.value?.description ?? "");
        if (!s.value || !s.value.objectId || /^Global/.test(desc)) continue;
        const vars = await this.send("Runtime.getProperties", { objectId: s.value.objectId, ownProperties: true });
        const cache = (vars.result ?? []).find((v) => v.name === cacheName);
        if (!cache || !cache.value) continue;
        if (!cache.value.objectId) return { success: false, error: "缓存变量 " + cacheName + " 不是对象", scope: desc };
        const out = { success: true, scope: desc, entries: {} };
        if (arrayName !== void 0) {
          const arr = (vars.result ?? []).find((v) => v.name === arrayName);
          if (!arr || !arr.value || !arr.value.objectId) return { success: false, error: "同一闭包里没有数组变量 " + arrayName, scope: desc };
          const items = await this.send("Runtime.getProperties", { objectId: arr.value.objectId, ownProperties: true });
          const el = (items.result ?? []).find((x) => x.name === String(arrayIndex ?? 0));
          if (!el || !el.value) return { success: false, error: arrayName + "[" + (arrayIndex ?? 0) + "] 不存在或是访问器", scope: desc };
          out.element = this.toValue(el.value);
        }
        const entries = await this.send("Runtime.getProperties", { objectId: cache.value.objectId, ownProperties: true });
        let n = 0;
        for (const e of entries.result ?? []) {
          if (!e.value || e.value.type !== "string" || typeof e.name !== "string") continue;
          if (n >= MAX_CACHE_ENTRIES) {
            out.truncated = true;
            break;
          }
          out.entries[e.name] = String(e.value.value ?? "");
          n++;
        }
        return out;
      }
      return { success: false, error: "函数的闭包里找不到缓存变量 " + cacheName };
    } catch (e) {
      return { success: false, error: "读取闭包失败：" + (e && e.message ? e.message : String(e)) };
    }
  }
  async readObject(objectId, expandObjects = false) {
    const res = await this.send("Runtime.getProperties", {
      objectId,
      ownProperties: true,
      generatePreview: true
    });
    const variables = {};
    let objectFields;
    let objectFieldKinds;
    let n = 0;
    let expanded = 0;
    let truncated = false;
    for (const prop of res.result ?? []) {
      if (!prop.name || !prop.value) continue;
      if (n >= MAX_SCOPE_VARIABLES) {
        truncated = true;
        break;
      }
      variables[prop.name] = this.toValue(prop.value);
      n++;
      if (prop.value.type === "object" && prop.value.objectId && prop.value.subtype !== "null") {
        this.remoteById.set(prop.value.objectId, prop.value);
        variables[prop.name].objectId = prop.value.objectId;
      } else if (prop.value.type === "string" && typeof prop.value.value === "string" && prop.value.value.length > 2e3 && prop.value.value.length <= FULL_MAX_CHARS) {
        variables[prop.name].full = JSON.stringify(prop.value.value);
      }
      const v = prop.value;
      if (expandObjects && expanded < MAX_EXPANDED_OBJECTS && v.type === "object" && v.objectId && !v.subtype) {
        expanded++;
        try {
          const inner = await this.send("Runtime.getProperties", { objectId: v.objectId, ownProperties: true });
          const fields = {};
          const kinds = {};
          let k = 0;
          for (const f of inner.result ?? []) {
            if (k >= MAX_OBJECT_FIELDS) break;
            const fv = f.value;
            if (!f.name || !fv || !f.enumerable) continue;
            if ((fv.type === "string" || fv.type === "number" || fv.type === "boolean") && "value" in fv) {
              fields[f.name] = String(fv.value);
              if (fv.type !== "string") kinds[f.name] = fv.type;
              k++;
            }
          }
          (objectFields ??= {})[prop.name] = fields;
          if (Object.keys(kinds).length) (objectFieldKinds ??= {})[prop.name] = kinds;
        } catch {
        }
      }
    }
    return { variables, truncated, objectFields, objectFieldKinds };
  }
  /** 将 CDP RemoteObject 转换为内部格式（与 CaptureEngine 一致） */
  toValue(r) {
    if (!r || r.type === "undefined") return { type: "undefined" };
    if (r.subtype === "null") return { type: "null", value: null };
    if (r.type === "string") {
      const s = String(r.value ?? "");
      const MAX_LEN = 2e3;
      if (s.length > MAX_LEN) {
        return { type: "string", value: s.slice(0, MAX_LEN), truncated: true };
      }
      return { type: "string", value: s };
    }
    if ("value" in r) return { type: r.type, value: r.value };
    if (r.unserializableValue) return { type: r.type, unserializable: r.unserializableValue };
    const d = r.description ? String(r.description) : void 0;
    const pv = r.type === "object" && r.preview ? previewText(r.preview, d) : null;
    return {
      type: r.type,
      subtype: r.subtype,
      description: d && d.length > 200 ? d.slice(0, 200) : d,
      ...d && d.length > 200 ? { truncated: true } : {},
      ...pv ? { preview: pv } : {}
    };
  }
}
function previewText(p, description) {
  if (!p || !Array.isArray(p.properties)) return null;
  const isArr = p.subtype === "array" || p.subtype === "typedarray";
  if (p.subtype && !isArr && !["map", "set", "weakmap", "weakset"].includes(p.subtype)) return null;
  const one = (x) => {
    if (x.type === "string") return JSON.stringify(String(x.value ?? ""));
    if (x.type === "function") return "ƒ";
    if (x.type === "accessor") return "(…)";
    if (x.type === "object") return x.subtype === "null" ? "null" : String(x.value || x.subtype || "Object");
    if (x.type === "undefined") return "undefined";
    return String(x.value);
  };
  let body;
  if (Array.isArray(p.entries) && p.entries.length) {
    body = "{" + p.entries.map((e) => (e.key ? one(e.key.properties ? { type: "object", value: e.key.description } : e.key) + " => " : "") + one(e.value?.properties ? { type: "object", value: e.value.description } : e.value ?? {})).join(", ") + (p.overflow ? ", …" : "") + "}";
  } else if (isArr) {
    body = "[" + p.properties.map(one).join(", ") + (p.overflow ? ", …" : "") + "]";
  } else {
    const key = (k) => /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
    body = "{" + p.properties.map((x) => key(String(x.name)) + ": " + one(x)).join(", ") + (p.overflow ? ", …" : "") + "}";
  }
  const d = String(description ?? "");
  const lenM = /^\w*Array\((\d+)\)$/.exec(d);
  const head = isArr ? lenM ? "(" + lenM[1] + ") " : "" : d && d !== "Object" ? d + " " : "";
  const out = head + body;
  return out.length > 2e3 ? out.slice(0, 2e3) + "…" : out;
}
function remotePreview(o) {
  if (!o) return ["u"];
  switch (o.type) {
    case "string":
      return ["s", String(o.value)];
    case "number":
      return ["n", o.unserializableValue ?? String(o.value)];
    case "boolean":
      return ["b", !!o.value];
    case "undefined":
      return ["u"];
    case "bigint":
      return ["g", String(o.unserializableValue ?? o.value ?? "").replace(/n$/, "")];
    case "symbol":
      return ["y"];
    case "function":
      return ["f", String(o.description ?? "").slice(0, 40)];
    default:
      return o.subtype === "null" ? ["z"] : ["o", String(o.className ?? "Object")];
  }
}
function wasmPreview(v) {
  if (!v) return ["x", "读不到"];
  if (v.type === "i64") return ["g", v.text];
  return /^(?:-?[\d.]+(?:e[-+]?\d+)?|NaN|-?Infinity)$/i.test(v.text) ? ["n", v.text] : ["s", v.text];
}
const PEEK = "function(p){var b=new Uint8Array(this.buffer);if(!(p>=0&&p<b.length))return null;var n=Math.min(256,b.length-p),o=[];for(var i=0;i<n;i++)o.push(b[p+i]);return o}";
const OBJECT_GROUP = "ob-recover-vm-trace";
const READER_TIMEOUT_MS = 1e4;
class VmTracer {
  constructor(send, hooks2) {
    this.send = send;
    this.hooks = hooks2;
  }
  active = false;
  plan = null;
  bps = /* @__PURE__ */ new Map();
  readers = /* @__PURE__ */ new Map();
  waiting = /* @__PURE__ */ new Map();
  seq = 0;
  t0 = 0;
  skipped = 0;
  outbox = [];
  flushTimer = null;
  stopTimer = null;
  /** 单步越过调用后要读结果的那条记录 */
  pendingStep = null;
  /** 正在处理的暂停（停止时等它处理完再撤断点） */
  busy = Promise.resolve();
  /** 进了还没返回的 WASM 调用（出口对上同一个函数、调用栈一样深的那一次） */
  wasmOpen = [];
  /**
   * 2026-12-07 gdtv.cn：页面刷新时记录随之结束，可 V8 沿用同一个 WASM 脚本，按脚本编号下的断点还在模块里、调试器却不认了
   * （停下时 hitBreakpoints 是空的，撤不掉；见 wasm-frames.ts 的 WasmLeftovers）。记下这些位置：停在那里直接继续，脚本再报上来时清掉
   */
  leftovers = new WasmLeftovers();
  isActive() {
    return this.active;
  }
  async start(plan) {
    if (this.active) await this.stop("重新开始");
    this.plan = plan;
    this.bps.clear();
    this.readers.clear();
    this.seq = 0;
    this.skipped = 0;
    this.t0 = Date.now();
    this.pendingStep = null;
    this.wasmOpen = [];
    const natives = [];
    for (const n of plan.natives) {
      try {
        const r = await this.send("Runtime.evaluate", { expression: n.expression, throwOnSideEffect: true, objectGroup: OBJECT_GROUP });
        const o = r?.result;
        if (r?.exceptionDetails || !o || o.type !== "function" || !o.objectId) {
          natives.push({ label: n.label, ok: false, error: "页面里没有这个函数" });
          continue;
        }
        const props = await this.send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true });
        const entry = !!(props?.internalProperties ?? []).find((p) => p.name === "[[FunctionLocation]]");
        const bp = await this.send("Debugger.setBreakpointOnFunctionCall", { objectId: o.objectId });
        if (!bp?.breakpointId) {
          natives.push({ label: n.label, ok: false, error: "设不上断点" });
          continue;
        }
        this.bps.set(bp.breakpointId, { kind: "native", label: n.label, result: n.result, entry });
        natives.push({ label: n.label, ok: true, ...entry ? { entry: true } : {} });
      } catch (e) {
        natives.push({ label: n.label, ok: false, error: String(e?.message ?? e) });
      }
    }
    const ops = [];
    for (const op of plan.ops) {
      try {
        const bp = await this.send("Debugger.setBreakpoint", { location: { scriptId: op.scriptId, lineNumber: op.lineNumber, columnNumber: op.columnNumber }, ...op.condition ? { condition: op.condition } : {} });
        if (!bp?.breakpointId) {
          ops.push({ label: op.label, ok: false, error: "设不上断点" });
          continue;
        }
        this.bps.set(bp.breakpointId, { kind: "op", label: op.label, expr: op.expr });
        ops.push({ label: op.label, ok: true });
      } catch (e) {
        ops.push({ label: op.label, ok: false, error: String(e?.message ?? e) });
      }
    }
    const wasm = plan.wasm ? await this.watchWasm() : [];
    this.active = this.bps.size > 0;
    if (this.active) this.stopTimer = setTimeout(() => {
      void this.stop("到了时间上限（" + Math.round(plan.maxMs / 1e3) + " 秒）");
    }, plan.maxMs);
    return { natives, ops, wasm };
  }
  /**
   * 页面里 WASM 模块的导出函数：按字节位置在入口、出口下断点。2026-12-06 spa14：原来查堆找 WebAssembly.Instance（Runtime.queryObjects），
   * 这个命令在 spa14 上一直不返回（不装插件的 Chrome 里也一样），用户看到的是「正在设断点…」卡住、30 秒后报超时。
   * 现在用后台按调试器报的 WASM 脚本取到的字节（core/wasm-code.ts），不查堆
   */
  async watchWasm() {
    let mods = [];
    try {
      mods = this.hooks.wasm?.() ?? [];
    } catch {
      mods = [];
    }
    if (!mods.length) return [{ label: "WebAssembly", ok: false, error: "页面里还没有 WASM 模块（模块加载之后再开始记录）" }];
    const out = [];
    for (const m of mods) {
      const state = /* @__PURE__ */ new Map();
      for (const b of wasmBreakpoints(m, () => true)) {
        const label = "wasm#" + m.scriptId + "." + b.f.name;
        const st = state.get(b.f.index) ?? { label, ok: false };
        state.set(b.f.index, st);
        try {
          const r = await this.send("Debugger.setBreakpoint", { location: { scriptId: m.scriptId, lineNumber: 0, columnNumber: b.at } });
          if (!r?.breakpointId) continue;
          this.bps.set(r.breakpointId, { kind: "wasm", label, role: b.role, params: b.f.params.length, results: b.f.results.length, key: m.scriptId + "#" + b.f.index, sid: String(m.scriptId), col: b.at });
          this.leftovers.drop(String(m.scriptId), b.at);
          if (b.role !== "exit") st.ok = true;
        } catch (e) {
          st.error ??= String(e?.message ?? e).slice(0, 160);
        }
      }
      for (const st of state.values()) out.push(st.ok ? { label: st.label, ok: true } : { label: st.label, ok: false, error: st.error ?? "设不上断点" });
    }
    return out;
  }
  /**
   * 在一帧里按读法求值；整个读法被 V8 按副作用拒绝时（这种拒绝在表达式里接不住，一部分有副作用整条就读不到），
   * 接收者、每个参数、pc 分开再读，读不到的部分写明原因
   */
  async readCall(callFrameId, reader) {
    const ev = (expression) => this.send("Debugger.evaluateOnCallFrame", { callFrameId, expression, returnByValue: true, throwOnSideEffect: true, silent: true });
    const r = await ev(reader.expr);
    if (r?.result?.type === "string") return { data: r.result.value };
    const why = String(r?.exceptionDetails?.exception?.description ?? r?.exceptionDetails?.text ?? "读不到").split("\n")[0].slice(0, 120);
    const p = reader.parts;
    if (!p) return { error: why };
    const one = async (q) => {
      const x = await ev(readerExpression(q));
      if (x?.result?.type === "string") {
        try {
          return JSON.parse(x.result.value);
        } catch {
          return null;
        }
      }
      return null;
    };
    const blocked = ["x", "这一部分有副作用，V8 不让只读求值"];
    const recv = p.receiver === null ? ["u"] : (await one({ receiver: p.receiver, args: [], spread: null, pc: null }))?.r ?? blocked;
    let args = [];
    if (p.spread !== null) args = (await one({ receiver: null, args: null, spread: p.spread, pc: null }))?.a ?? [blocked];
    else if (p.args) for (const a of p.args) args.push((await one({ receiver: null, args: [a], spread: null, pc: null }))?.a?.[0] ?? blocked);
    const pc = p.pc ? (await one({ receiver: null, args: [], spread: null, pc: p.pc }))?.pc : void 0;
    return { data: JSON.stringify({ r: recv, a: args, ...pc ? { pc } : {} }) };
  }
  /** 数字参数（或返回值）当作内存地址，读那里的字节 */
  async peek(memory, values) {
    const out = {};
    for (let i = 0; i < values.length && i < 6; i++) {
      const v = values[i];
      if (!Array.isArray(v) || v[0] !== "n") continue;
      const p = Number(v[1]);
      if (!Number.isInteger(p) || p < 8) continue;
      try {
        const r = await this.send("Runtime.callFunctionOn", { objectId: memory, functionDeclaration: PEEK, arguments: [{ value: p }], returnByValue: true, throwOnSideEffect: true });
        if (Array.isArray(r?.result?.value) && r.result.value.some((x) => x !== 0)) out[String(i)] = r.result.value;
      } catch {
      }
    }
    return out;
  }
  /** 返回 true：这次暂停是记录用的，已处理（不交给面板） */
  onPaused(params) {
    if (this.leftovers.matches(params)) {
      this.busy = this.busy.then(() => this.hooks.quiet("Debugger.resume", params?.obStop).catch(() => void 0));
      return true;
    }
    const hits = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints : [];
    const ours = hits.filter((h) => this.bps.has(h));
    if (this.pendingStep) {
      const p = this.pendingStep;
      this.pendingStep = null;
      if (params?.reason === "step" && ours.length === 0) {
        this.busy = this.busy.then(() => this.readStepResult(params, p));
        return true;
      }
      p.row.error = (p.row.error ? p.row.error + "；" : "") + "单步越过调用时在别处停下，结果没读到";
    }
    if (!this.active || ours.length === 0) return false;
    const bp = this.bps.get(ours[0]);
    this.busy = this.busy.then(() => this.handle(params, bp));
    return true;
  }
  async handle(params, bp) {
    const plan = this.plan;
    const top = params.callFrames?.[0];
    let step = null;
    try {
      if (!top) return;
      if (bp.kind === "wasm") {
        const frames = params.callFrames ?? [];
        if (bp.role !== "exit") {
          const caller = frames[1];
          if (!caller || isWasmFrame(caller)) return;
          const loc = caller.location;
          const row = { seq: ++this.seq, t: Date.now() - this.t0, kind: "wasm", label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: caller.functionName || "" };
          const args = (await wasmParams(this.send, top, bp.params)).map(wasmPreview);
          row.data = JSON.stringify({ r: ["u"], a: args });
          const mem = await wasmMemory(this.send, top).catch(() => null);
          if (mem) {
            try {
              const m = await this.peek(mem, args);
              if (Object.keys(m).length) row.mem = JSON.stringify(m);
            } catch {
            }
          }
          this.push(row);
          if (bp.role === "entry") {
            this.wasmOpen.push({ key: bp.key, depth: frames.length, row });
            if (this.wasmOpen.length > 64) this.wasmOpen.shift();
          }
        } else {
          let k = -1;
          for (let i = this.wasmOpen.length - 1; i >= 0; i--) if (this.wasmOpen[i].key === bp.key && this.wasmOpen[i].depth === frames.length) {
            k = i;
            break;
          }
          if (k < 0) return;
          const [o] = this.wasmOpen.splice(k, 1);
          const v = (await wasmStackTop(this.send, top, bp.results))[0] ?? null;
          if (v) {
            const pv = wasmPreview(v);
            o.row.result = JSON.stringify(pv);
            const mem = await wasmMemory(this.send, top).catch(() => null);
            if (mem) {
              try {
                const m = await this.peek(mem, [pv]);
                if (m["0"]) o.row.memResult = JSON.stringify(m["0"]);
              } catch {
              }
            }
          } else o.row.error = "没读到返回值";
          if (!this.outbox.includes(o.row)) this.outbox.push(o.row);
          this.scheduleFlush();
        }
      } else if (bp.kind === "native") {
        const caller = bp.entry ? params.callFrames?.[1] ?? top : top;
        const loc = caller.location;
        if (plan.scriptIds.length && !plan.scriptIds.includes(loc.scriptId)) {
          this.skipped++;
          return;
        }
        const row = { seq: ++this.seq, t: Date.now() - this.t0, kind: "native", label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: caller.functionName || "" };
        let expr = ENTRY_READER;
        let resultExpr = null;
        if (!bp.entry) {
          const key = loc.scriptId + ":" + loc.lineNumber + ":" + (loc.columnNumber ?? 0);
          let reader = this.readers.get(key) ?? null;
          if (!reader) {
            reader = await this.askReader(key, loc, bp.label);
            if (reader) this.readers.set(key, reader);
          }
          if (!reader) {
            expr = null;
            row.error = "面板没有给出这个调用点的读法";
          } else if ("error" in reader) {
            expr = null;
            row.error = reader.error;
          } else {
            expr = reader.expr;
            resultExpr = reader.resultExpr;
          }
        }
        if (expr) {
          const r = await this.readCall(top.callFrameId, { expr, parts: bp.entry ? void 0 : this.readers.get(row.scriptId + ":" + row.lineNumber + ":" + row.columnNumber)?.parts });
          if (r.data) row.data = r.data;
          else row.error = r.error;
        }
        this.push(row);
        if (bp.result === "step" && resultExpr) {
          this.pendingStep = { row, expr: resultExpression(resultExpr) };
          step = "Debugger.stepOver";
        }
      } else {
        const loc = top.location;
        const row = { seq: ++this.seq, t: Date.now() - this.t0, kind: "op", label: bp.label, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, fn: top.functionName || "" };
        const r = await this.send("Debugger.evaluateOnCallFrame", { callFrameId: top.callFrameId, expression: bp.expr, returnByValue: true, throwOnSideEffect: true, silent: true });
        if (r?.result?.type === "string") row.data = r.result.value;
        else row.error = String(r?.exceptionDetails?.exception?.description ?? r?.exceptionDetails?.text ?? "读不到").slice(0, 200);
        this.push(row);
      }
    } catch (e) {
      if (this.seq > 0 && this.outbox.length) this.outbox[this.outbox.length - 1].error ??= String(e?.message ?? e).slice(0, 200);
    } finally {
      try {
        if (step) await this.hooks.quiet(step, params.obStop);
        else await this.hooks.quiet("Debugger.resume", params.obStop);
      } catch {
        if (step) this.pendingStep = null;
      }
      if (this.active && this.seq >= plan.maxRows) void this.stop("到了条数上限（" + plan.maxRows + " 条）");
    }
  }
  async readStepResult(params, p) {
    try {
      const top = params.callFrames?.[0];
      if (top) {
        const r = p.expr ? await this.send("Debugger.evaluateOnCallFrame", { callFrameId: top.callFrameId, expression: p.expr, returnByValue: true, throwOnSideEffect: true, silent: true }) : top.returnValue ? { result: { type: "string", value: JSON.stringify(remotePreview(top.returnValue)) } } : null;
        if (r?.result?.type === "string") {
          p.row.result = r.result.value;
          if (p.memory) {
            try {
              const m = await this.peek(p.memory, [JSON.parse(p.row.result)]);
              if (m["0"]) p.row.memResult = JSON.stringify(m["0"]);
            } catch {
            }
          }
          if (!this.outbox.includes(p.row)) this.outbox.push(p.row);
          this.scheduleFlush();
        }
      }
    } finally {
      try {
        await this.hooks.quiet("Debugger.resume", params.obStop);
      } catch {
      }
    }
  }
  askReader(key, loc, label) {
    if (!this.hooks.panelAlive()) {
      void this.stop("面板已关闭");
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(key);
        resolve(null);
      }, READER_TIMEOUT_MS);
      this.waiting.set(key, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.hooks.emit({ kind: "vm-trace-need-reader", key, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0, label });
    });
  }
  /** 面板回复读法 */
  onReader(key, reader) {
    const w = this.waiting.get(key);
    if (!w) return;
    this.waiting.delete(key);
    w(reader);
  }
  push(row) {
    this.outbox.push(row);
    this.scheduleFlush();
  }
  scheduleFlush() {
    if (this.outbox.length >= 100) {
      this.flush();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.outbox.length === 0) return;
    const rows = this.outbox;
    this.outbox = [];
    this.hooks.emit({ kind: "vm-trace-rows", rows });
  }
  async stop(reason) {
    if (!this.active) return;
    this.active = false;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    for (const w of this.waiting.values()) w(null);
    this.waiting.clear();
    try {
      await this.busy;
    } catch {
    }
    for (const id of this.bps.keys()) {
      try {
        await this.send("Debugger.removeBreakpoint", { breakpointId: id });
      } catch {
      }
    }
    this.bps.clear();
    this.wasmOpen = [];
    try {
      await this.send("Runtime.releaseObjectGroup", { objectGroup: OBJECT_GROUP });
    } catch {
    }
    this.flush();
    this.hooks.emit({ kind: "vm-trace-stopped", reason, total: this.seq, skipped: this.skipped });
  }
  /**
   * 后台：调试器报了一个 WASM 脚本。页面刷新后 V8 沿用同一个脚本时会用同一个编号再报一次：留在里面的旧断点在同一处再下、再撤，清掉
   */
  onWasmScript(scriptId) {
    const sid = String(scriptId);
    if (!this.leftovers.has(sid)) return;
    this.busy = this.busy.then(() => this.leftovers.sweep(this.send, sid)).catch(() => void 0);
  }
  /**
   * 页面刷新、调试器断开：JS 的断点随旧文档失效，不用撤。2026-12-07 gdtv.cn：WASM 的不一定——V8 沿用同一个脚本时还在模块里，
   * 记成留下的（页面刷新时；调试器断开了就管不了了）
   */
  reset(reason) {
    if (!reason.startsWith("页面")) this.leftovers.clear();
    if (!this.active) return;
    if (reason.startsWith("页面")) {
      for (const bp of this.bps.values()) if (bp.kind === "wasm") this.leftovers.add(bp.sid, [bp.col]);
    }
    this.active = false;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    for (const w of this.waiting.values()) w(null);
    this.waiting.clear();
    this.pendingStep = null;
    this.bps.clear();
    this.wasmOpen = [];
    this.flush();
    this.hooks.emit({ kind: "vm-trace-stopped", reason, total: this.seq, skipped: this.skipped });
  }
}
const NESTED = 200;
class CallWatcher {
  constructor(send, hooks2) {
    this.send = send;
    this.hooks = hooks2;
  }
  job = null;
  /** 现在停着的是第几次；页面继续了、换了就不是了 */
  reading = 0;
  /** 正在撤的断点：这时停在上面的照样放行，不能留给用户 */
  leaving = /* @__PURE__ */ new Set();
  /** 下好断点；页面停着的，让它继续 */
  async start(spec) {
    await this.cancel();
    const job = { spec, marks: /* @__PURE__ */ new Map(), open: /* @__PURE__ */ new Map(), nested: 0, timer: null, ended: false, heldOnce: false };
    this.job = job;
    const fail = async (reason) => {
      await this.close(job);
      return { ok: false, reason };
    };
    let places = [];
    try {
      places = (await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: spec.scriptId, ...spec.start }, end: { scriptId: spec.scriptId, lineNumber: spec.end.lineNumber, columnNumber: spec.end.columnNumber + 1 }, restrictToFunction: true }))?.locations ?? [];
    } catch {
    }
    if (!places.length) return fail("这个函数里放不下断点");
    const exits = places.filter((p) => p.type === "return").slice(-24), whole = places[0].type === "return";
    if (!whole) await this.put(job, places[0], "enter");
    for (const p of exits) await this.put(job, p, whole && p === places[0] ? "both" : "exit");
    if (job.ended) return { ok: false, reason: "已经取消了" };
    const roles = [...job.marks.values()];
    if (!roles.some((r) => r !== "exit") || !roles.some((r) => r !== "enter")) return fail("这个函数里放不下断点");
    this.arm(job, spec.timeoutMs);
    if (this.hooks.held()) {
      try {
        await this.hooks.resume();
      } catch (e) {
        return fail("没能让页面继续运行：" + String(e?.message ?? e));
      }
    }
    return { ok: true };
  }
  /** 这次停是不是这里等的。是的话先拿着（返回 true），读完自己放行 */
  onPaused(params) {
    const job = this.job, hits = (params?.hitBreakpoints ?? []).map(String);
    const role = hits.map((h) => job?.marks.get(h)).find((r) => r);
    if (!job || !role) {
      if (!hits.some((h) => this.leaving.has(h))) return false;
      void this.letGo(params, this.leaving);
      return true;
    }
    const stop = ++this.reading;
    void this.atStop(job, params, role, stop).catch(() => {
      if (stop === this.reading) void this.letGo(params, job.marks);
    });
    return true;
  }
  /** 页面继续了（不是这里放行的） */
  onResumed() {
    this.reading++;
  }
  reset(reason) {
    this.reading++;
    if (this.job) this.finish(this.job, { status: "gone", reason });
  }
  async cancel(id) {
    const job = this.job;
    if (job && (id === void 0 || job.spec.id === id)) await this.close(job);
  }
  async put(job, p, role) {
    const { scriptId } = job.spec, at = { lineNumber: p.lineNumber, columnNumber: p.columnNumber };
    for (const column of job.spec.bare && role !== "enter" && at.columnNumber > 0 ? [at.columnNumber - 1, at.columnNumber] : [at.columnNumber]) {
      if (job.ended) return;
      const b = await this.send("Debugger.setBreakpoint", { location: { scriptId, lineNumber: at.lineNumber, columnNumber: column } }).catch(() => null);
      if (!b) continue;
      if (!job.ended && samePlace$1(b.actualLocation, at)) {
        job.marks.set(String(b.breakpointId), role);
        return;
      }
      await this.send("Debugger.removeBreakpoint", { breakpointId: b.breakpointId }).catch(() => void 0);
    }
  }
  async atStop(job, params, role, stop) {
    const { spec } = job, over = () => stop !== this.reading, [frame] = params.callFrames;
    if (!job.ended && samePlace$1(frame.functionLocation ?? spec.fn, spec.fn)) {
      const frames = params.callFrames, keyAt = (i) => frames.length - i + " " + callersOf$1(frames, i + 1), key = keyAt(0);
      if (job.nested < NESTED && job.open.size && frames.some((f, i) => i > 0 && f.functionLocation && samePlace$1(f.functionLocation, spec.fn) && job.open.has(keyAt(i)))) {
        job.nested++;
        await this.letGo(params, job.marks);
        return;
      }
      let done = null;
      if (role !== "exit") {
        const args2 = await readText(this.send, frame.callFrameId, spec.args);
        if (over()) return;
        job.open.delete(key);
        if (args2 === null) {
          if (spec.want === null) done = { status: "unreadable", reason: "这次调用的参数不是纯数据" };
        } else if (spec.want === null || args2 === spec.want) job.open.set(key, args2);
      }
      const args = role === "enter" ? void 0 : job.open.get(key);
      if (args !== void 0) {
        job.open.delete(key);
        const r = await readJsonOf(this.send, spec.json, frame.returnValue);
        if (over()) return;
        done = "json" in r ? { status: "called", args, json: r.json } : { status: "unreadable", reason: r.unreadable };
      }
      if (done && !job.ended) {
        await this.unmark(job);
        if (over()) return;
        this.finish(job, done);
      }
    }
    await this.letGo(params, job.marks);
  }
  /** 别的断点也停在这里的交给它们，没有的继续运行。mine：这里下的断点 */
  async letGo(params, mine) {
    const p = { ...params, hitBreakpoints: (params?.hitBreakpoints ?? []).filter((h) => !mine.has(String(h))) };
    this.reading++;
    if (p.hitBreakpoints.length) this.hooks.deliver(p);
    else await this.hooks.quiet(params?.obStop).catch(() => void 0);
  }
  arm(job, ms) {
    job.timer = setTimeout(() => {
      if (job.ended) return;
      if (this.hooks.held()) {
        job.heldOnce = true;
        this.arm(job, 1e3);
        return;
      }
      if (job.heldOnce) {
        job.heldOnce = false;
        this.arm(job, job.spec.timeoutMs);
        return;
      }
      this.finish(job, { status: "timeout" });
      void this.unmark(job);
    }, ms);
  }
  finish(job, outcome) {
    if (job.ended) return;
    this.end(job);
    this.hooks.emit({ kind: "call-finished", id: job.spec.id, outcome });
  }
  end(job) {
    job.ended = true;
    if (job.timer) clearTimeout(job.timer);
    if (this.job === job) this.job = null;
  }
  async close(job) {
    this.end(job);
    await this.unmark(job);
  }
  /** 撤掉断点。编号留着：正在读的那次停放行时要认得哪几个是这里的 */
  async unmark(job) {
    await Promise.all([...job.marks.keys()].map(async (breakpointId) => {
      this.leaving.add(breakpointId);
      await this.send("Debugger.removeBreakpoint", { breakpointId }).catch(() => void 0);
      this.leaving.delete(breakpointId);
    }));
  }
}
const TYPED = ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"];
const ROOTS = [
  "Object",
  "Function",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "BigInt",
  "Math",
  "JSON",
  "Reflect",
  "Date",
  "RegExp",
  "Error",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "Promise",
  "Proxy",
  "ArrayBuffer",
  "DataView",
  "Atomics",
  ...TYPED,
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURI",
  "encodeURIComponent",
  "decodeURI",
  "decodeURIComponent",
  "escape",
  "unescape",
  "eval"
];
const byName = /* @__PURE__ */ new Map();
const BUILTIN_OBJECTS = [{ keys: ["globalThis"] }];
const isObject = (v) => typeof v === "object" && v !== null || typeof v === "function";
function add(keys, v) {
  if (typeof v === "function") {
    const list = byName.get(v.name) ?? [];
    list.push({ keys });
    byName.set(v.name, list);
  } else if (isObject(v)) BUILTIN_OBJECTS.push({ keys });
}
function addMembers(at, o, inherited) {
  for (let p = o; p && p !== Object.prototype && p !== Function.prototype; p = inherited ? Object.getPrototypeOf(p) : null) {
    for (const k of Reflect.ownKeys(p)) {
      const v = Object.getOwnPropertyDescriptor(p, k)?.value, key = typeof k === "string" ? k : /^Symbol\(Symbol\.(\w+)\)$/.exec(String(k))?.[1];
      if (typeof v === "function" && key && k !== "constructor") add([...at, typeof k === "string" ? k : "@@" + key], v);
    }
  }
}
for (const root of ROOTS) {
  const v = globalThis[root];
  if (!isObject(v)) continue;
  add([root], v);
  addMembers([root], v, false);
  const proto = v.prototype;
  if (typeof v === "function" && isObject(proto)) {
    if (typeof proto === "object") BUILTIN_OBJECTS.push({ keys: [root, "prototype"] });
    addMembers([root, "prototype"], proto, TYPED.includes(root));
  }
}
for (const p of Object.getOwnPropertyNames(Object.prototype)) {
  const v = Object.getOwnPropertyDescriptor(Object.prototype, p)?.value;
  if (typeof v === "function" && p !== "constructor") add(["Object", "prototype", p], v);
}
for (const p of ["apply", "bind", "call", "toString"]) add(["Function", "prototype", p], Function.prototype[p]);
const builtinNamed = (name) => byName.get(name) ?? [];
const pathCode = (p) => p.keys.map((k, i) => k.startsWith("@@") ? "[Symbol." + k.slice(2) + "]" : (i ? "." : "") + k).join("");
const HOST = { Window: "window", HTMLDocument: "document", Document: "document", Navigator: "navigator", Location: "location", Screen: "screen", History: "history", Performance: "performance", Crypto: "crypto" };
const VARS_MAX = 4e3, JSON_MAX = 4e6, ENTRIES_MAX = 5e3;
const SAME = "function (lists, ...xs) { var out = [], k, i, j, hit, n, at = 0; for (k = 0; k < lists.length; k++) { n = lists[k][1]; for (i = lists[k][0]; i < n; i++) { hit = -1; for (j = 0; j < i; j++) if (xs[at + j] === xs[at + i]) { hit = j; break; } out[out.length] = hit; } at += n; } return out; }";
const AT_PATH = 'function (paths) { var i, j, o, k; for (i = 0; i < paths.length; i++) { o = globalThis; for (j = 0; j < paths[i].length && o !== undefined && o !== null; j++) { k = paths[i][j]; o = o[k[0] === "@" ? Symbol[k.slice(2)] : k]; } if (o === this) return i; } return -1; }';
const ALL_AT = "function (paths, ...xs) { var out = [], at = [], i, j, o; for (i = 0; i < paths.length; i++) { o = globalThis; for (j = 0; j < paths[i].length && o !== undefined && o !== null; j++) o = o[paths[i][j]]; at[at.length] = o; } for (i = 0; i < xs.length; i++) { o = -1; for (j = 0; j < at.length; j++) if (at[j] === xs[i]) { o = j; break; } out[out.length] = o; } return out; }";
const FROM_SCOPES = 'function (lists, ...xs) { var out = [], s, k, i, j, has; for (k = 0; k < xs.length; k++) { s = xs[k]; for (i = 0; i < lists[k].length; i++) { has = false; for (j = 0; j < s.length; j++) if (s[j].description !== "Global" && lists[k][i] in s[j].object) { has = true; out[out.length] = 1; out[out.length] = s[j].object[lists[k][i]]; break; } if (!has) { out[out.length] = 0; out[out.length] = 0; } } } return out; }';
const NAME = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const namesExpr = (names) => "[" + names.map((n) => n === "this" ? "1, this" : "typeof " + n + ' === "undefined" ? ' + JSON.stringify(n) + " in globalThis ? 1 : 0 : 1, typeof " + n + ' === "undefined" ? void 0 : ' + n).join(", ") + "]";
const messageOf = (r) => String(r.exceptionDetails?.exception?.description || r.exceptionDetails?.text || "求值出错");
const reasonOf = (text) => text.includes("Possible side-effect in debug-evaluate") ? "refused" : /is not defined/.test(text) ? "unbound" : text.split("\n")[0].slice(0, 160);
class LiveReader {
  constructor(send, frame) {
    this.send = send;
    this.frame = frame;
  }
  at = null;
  seq = 0;
  /** 同一次读取里的几问依次做：编号是一起编的 */
  queue = Promise.resolve();
  run(op) {
    const p = this.queue.then(() => this.answer(op));
    this.queue = p;
    return p;
  }
  async answer(op) {
    try {
      if (op.op === "close") {
        if (this.at?.id === op.id) this.release();
        return { ok: true, id: op.id };
      }
      if (op.op === "open") {
        this.release();
        const frame = this.frame(op.frameIndex, op.pauseId);
        if ("error" in frame) return { ok: false, error: frame.error };
        const id = ++this.seq, s2 = this.at = { id, group: "ob-recover-live-" + id, frame, objs: [], buckets: /* @__PURE__ */ new Map(), seen: /* @__PURE__ */ new Map(), globals: /* @__PURE__ */ new Map(), dataFn: op.dataFn };
        const got = [];
        for (const e of op.exprs) got.push(await this.inFrame(s2, e));
        const values = await this.intern(s2, got);
        if (!frame.alive()) {
          this.release();
          return { ok: false, error: "暂停已经变了，请重新选中" };
        }
        return { ok: true, id, values };
      }
      const s = this.at;
      if (!s || s.id !== op.id) return { ok: false, error: "这次读取已经结束了" };
      const reply = await this.read(s, op.ask);
      return s.frame.alive() ? { ok: true, id: s.id, reply } : { ok: false, error: "读到一半，页面继续运行了" };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
    }
  }
  /** 放掉取到的对象，页面才能回收它们 */
  release() {
    const s = this.at;
    this.at = null;
    if (s) this.send("Runtime.releaseObjectGroup", { objectGroup: s.group }).catch(() => {
    });
  }
  async inFrame(s, expression) {
    let r;
    try {
      r = await this.send("Debugger.evaluateOnCallFrame", { callFrameId: s.frame.callFrameId, expression, objectGroup: s.group, silent: true, throwOnSideEffect: true });
    } catch (e) {
      return { no: reasonOf(String(e?.message ?? e)) };
    }
    return r.exceptionDetails ? { no: reasonOf(messageOf(r)) } : r.result;
  }
  async call(s, objectId, fn, args, byValue) {
    let r;
    try {
      r = await this.send("Runtime.callFunctionOn", { objectId, functionDeclaration: fn, arguments: args, objectGroup: s.group, returnByValue: byValue, silent: true, throwOnSideEffect: true });
    } catch (e) {
      return { no: reasonOf(String(e?.message ?? e)) };
    }
    return r.exceptionDetails ? { no: reasonOf(messageOf(r)) } : { value: byValue ? r.result?.value : r.result };
  }
  /** 数组（或者 V8 列作用域的那种）里的各项 */
  async items(objectId) {
    const r = await this.send("Runtime.getProperties", { objectId, ownProperties: true });
    return (r.result ?? []).filter((p) => /^\d+$/.test(p.name) && p.value).sort((a, b) => Number(a.name) - Number(b.name)).map((p) => p.value);
  }
  // ── 编号 ──
  async intern(s, remotes) {
    const out = [], groups = /* @__PURE__ */ new Map();
    remotes.forEach((r, i) => {
      if (!r || r.no !== void 0) {
        out[i] = { no: r?.no ?? "没有读到" };
        return;
      }
      if (r.objectId && r.type !== "symbol") {
        const was = s.seen.get(r);
        if (was !== void 0) {
          out[i] = { ref: was };
          return;
        }
        const key = [r.type, r.subtype ?? "", r.className ?? "", r.description ?? ""].join("|");
        groups.set(key, [...groups.get(key) ?? [], { at: i, remote: r }]);
        return;
      }
      out[i] = { code: r.type === "undefined" ? "undefined" : r.unserializableValue ?? (r.type === "symbol" ? symbolCode(r.description) : r.subtype === "null" ? "null" : JSON.stringify(r.value)) };
    });
    const all = [...groups].map(([key, list]) => ({ key, list, known: s.buckets.get(key) ?? [] })), many = all.filter((g) => g.known.length + g.list.length > 1);
    let same = [], next = 0;
    if (many.length) {
      const r = await this.call(s, many[0].list[0].remote.objectId, SAME, [{ value: many.map((g) => [g.known.length, g.known.length + g.list.length]) }, ...many.flatMap((g) => [...g.known.map((k) => ({ objectId: s.objs[k].objectId })), ...g.list.map((x) => ({ objectId: x.remote.objectId }))])], true);
      if ("no" in r || !Array.isArray(r.value)) throw new Error("比不出页面里的几个对象是不是同一个" + ("no" in r ? "：" + r.no : ""));
      same = r.value;
    }
    for (const { key, list, known } of all) {
      const refs = [...known], compared = known.length + list.length > 1;
      for (const x of list) {
        const hit = compared ? same[next++] : -1;
        let ref = hit >= 0 ? refs[hit] : -1;
        if (ref < 0) {
          ref = s.objs.length;
          s.objs.push({ objectId: x.remote.objectId, remote: x.remote });
          known.push(ref);
        }
        refs.push(ref);
        s.seen.set(x.remote, ref);
        out[x.at] = { ref };
      }
      s.buckets.set(key, known);
    }
    return out;
  }
  props(s, ref) {
    const o = s.objs[ref];
    return o.props ??= this.send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true }).then((r) => ({ result: (r.result ?? []).filter((p) => p.isOwn !== false), internal: r.internalProperties ?? [] }));
  }
  /** 这几个对象的原型（up）认好 */
  async ups(s, refs) {
    const fresh = [...new Set(refs)].filter((r) => s.objs[r].up === void 0);
    if (!fresh.length) return;
    const protos = await Promise.all(fresh.map((r) => this.inner(s, r, "[[Prototype]]"))), got = await this.intern(s, protos.map((p) => p?.objectId ? p : null));
    fresh.forEach((r, i) => {
      s.objs[r].up = got[i].ref ?? null;
    });
  }
  async inner(s, ref, name) {
    return (await this.props(s, ref)).internal.find((p) => p.name === name)?.value;
  }
  // ── 是什么 ──
  async nodes(s, refs) {
    const fresh = [...new Set(refs)].filter((r) => !s.objs[r].node), objects = fresh.filter((r) => s.objs[r].remote.type !== "function");
    if (objects.length) {
      const r = await this.call(s, s.objs[objects[0]].objectId, ALL_AT, [{ value: BUILTIN_OBJECTS.map((p) => p.keys) }, ...objects.map((x) => ({ objectId: s.objs[x].objectId }))], true);
      if (!("no" in r) && Array.isArray(r.value)) objects.forEach((x, i) => {
        const p = BUILTIN_OBJECTS[r.value[i]];
        if (p) s.objs[x].node = p.keys[0] === "globalThis" ? { kind: "host", name: "window", cls: "Window" } : { kind: "builtin", path: pathCode(p) };
      });
    }
    await this.ups(s, objects.filter((r) => !s.objs[r].node && !s.objs[r].remote.subtype));
    for (const ref of fresh) await this.node(s, ref);
    return refs.map((r) => s.objs[r].node);
  }
  async node(s, ref, depth = 0) {
    const o = s.objs[ref];
    return o.node ??= o.remote.type === "function" ? await this.fnNode(s, ref) : await this.objectNode(s, ref, depth);
  }
  async fnNode(s, ref) {
    const { remote, objectId } = s.objs[ref], source = String(remote.description ?? ""), name = nativeName(source);
    if (remote.subtype === "proxy") return { kind: "object", cls: "Proxy", sub: "proxy" };
    if (name === null) {
      const at = await this.inner(s, ref, "[[FunctionLocation]]");
      return { kind: "fn", source, at: at?.value ?? null };
    }
    const target = await this.inner(s, ref, "[[TargetFunction]]");
    if (target) {
      const args = await this.inner(s, ref, "[[BoundArgs]]"), [t, self, ...rest] = await this.intern(s, [target, await this.inner(s, ref, "[[BoundThis]]") ?? { type: "undefined" }, ...args?.objectId ? await this.items(args.objectId) : []]);
      return { kind: "bound", target: t, self, args: rest };
    }
    const known = builtinNamed(name), own = NAME.test(name) && !known.some((p) => p.keys.length === 1 && p.keys[0] === name) ? [{ keys: [name] }] : [], paths = [...known, ...own];
    const r = paths.length ? await this.call(s, objectId, AT_PATH, [{ value: paths.map((p) => p.keys) }], true) : { value: -1 }, hit = "no" in r ? void 0 : paths[r.value];
    if (hit && known.includes(hit)) return { kind: "builtin", path: pathCode(hit) };
    if (hit) return { kind: "host", name, cls: "Function" };
    return known.length === 1 ? { kind: "builtin", path: pathCode(known[0]) } : { kind: "host", name: null, cls: name || "Function" };
  }
  async objectNode(s, ref, depth) {
    const { remote, objectId } = s.objs[ref], cls = String(remote.className ?? ""), sub = String(remote.subtype ?? "");
    if (sub === "node") return { kind: "host", name: HOST[cls] ?? null, cls };
    if (sub === "regexp") return { kind: "code", code: String(remote.description) };
    if (sub === "date") {
      const r = await this.call(s, objectId, "function () { return +this; }", [], true);
      return "no" in r ? { kind: "object", cls, sub } : { kind: "code", code: "new Date(" + (r.value ?? "NaN") + ")" };
    }
    if (sub) return { kind: "object", cls, sub };
    if (depth < 12) {
      const { result } = await this.props(s, ref), made = result.find((p) => p.name === "constructor")?.value;
      const native = made?.type === "function" ? nativeName(String(made.description ?? "")) : null;
      if (native && !builtinNamed(native).some((p) => p.keys.length === 1)) return { kind: "host", name: HOST[cls] ?? null, cls: native };
      await this.ups(s, [ref]);
      const proto = s.objs[ref].up;
      if (proto != null) {
        const [up] = await this.nodes(s, [proto]);
        if (up.kind === "host") return { kind: "host", name: HOST[cls] ?? null, cls };
      }
    }
    return { kind: "object", cls, sub };
  }
  // ── 闭包、全局、属性 ──
  /** 每个函数的闭包里这些名字现在的值；闭包里没有的看全局 */
  async vars(s, asks) {
    const out = asks.map((a) => ({ remotes: a.names.map(() => null), global: a.names.map(() => false) })), scopes = await Promise.all(asks.map((a) => a.names.length ? this.inner(s, a.ref, "[[Scopes]]") : null));
    const left = [], miss = (a, i) => {
      const name = asks[a].names[i];
      if (NAME.test(name)) left.push({ a, i, name });
      else out[a].remotes[i] = { no: "unbound" };
    };
    const read = async (some) => {
      if (!some.length) return;
      const r = await this.call(s, scopes[some[0]].objectId, FROM_SCOPES, [{ value: some.map((a) => asks[a].names) }, ...some.map((a) => ({ objectId: scopes[a].objectId }))], false);
      if ("no" in r) {
        if (some.length === 1) out[some[0]].remotes.fill(r);
        else for (const a of some) await read([a]);
        return;
      }
      const got = await this.items(r.value.objectId);
      let k = 0;
      for (const a of some) asks[a].names.forEach((_, i) => {
        if (got[k]?.value === 1) out[a].remotes[i] = got[k + 1];
        else miss(a, i);
        k += 2;
      });
    };
    await read(asks.flatMap((_, a) => scopes[a]?.objectId ? [a] : []));
    asks.forEach((x, a) => {
      if (!scopes[a]?.objectId) x.names.forEach((_, i) => miss(a, i));
    });
    const fresh = [...new Set(left.map((x) => x.name))].filter((n) => !s.globals.has(n));
    if (fresh.length) await this.globals(s, s.objs[asks[left[0].a].ref].objectId, fresh);
    for (const x of left) {
      out[x.a].remotes[x.i] = s.globals.get(x.name);
      out[x.a].global[x.i] = !("no" in s.globals.get(x.name)) || s.globals.get(x.name).no === "unbound";
    }
    return out;
  }
  async globals(s, objectId, names) {
    const g = await this.call(s, objectId, "function () { return " + namesExpr(names) + "; }", [], false);
    if ("no" in g) {
      if (names.length === 1) s.globals.set(names[0], g);
      else for (const n of names) await this.globals(s, objectId, [n]);
      return;
    }
    const list = await this.items(g.value.objectId);
    names.forEach((n, k) => s.globals.set(n, list[k * 2]?.value === 1 ? list[k * 2 + 1] : { no: "unbound" }));
  }
  async frameNames(s, names) {
    if (!names.length) return [];
    const r = await this.inFrame(s, namesExpr(names));
    if (r.no !== void 0) return names.length === 1 ? [r] : (await Promise.all(names.map((n) => this.frameNames(s, [n])))).flat();
    const list = await this.items(r.objectId);
    return names.map((_, i) => list[i * 2]?.value === 1 ? list[i * 2 + 1] : { no: "unbound" });
  }
  async propsOf(s, asks) {
    const own = await Promise.all(asks.map((a) => this.props(s, a.ref))), raw = asks.map(() => []);
    let look = asks.flatMap((a, k) => (a.keys ?? []).map((key, i) => ({ k, i, key, at: a.ref })));
    asks.forEach((a, k) => {
      if (!a.keys) raw[k] = own[k].result.map((p) => ({ p, holder: a.ref }));
    });
    for (let up = 0; up < 20 && look.length; up++) {
      const at = new Map(await Promise.all([...new Set(look.map((x) => x.at))].map(async (r) => [r, new Map((await this.props(s, r)).result.filter((p) => !p.symbol).map((p) => [String(p.name), p]))])));
      look = look.filter((x) => {
        const p = at.get(x.at).get(x.key);
        if (p) raw[x.k][x.i] = { p, holder: x.at };
        return !p;
      });
      await this.ups(s, look.map((x) => x.at));
      look = look.flatMap((x) => {
        const to = s.objs[x.at].up;
        return to == null ? [] : [{ ...x, at: to }];
      });
    }
    const none = { type: "undefined" }, found = raw.map((r) => r.filter(Boolean));
    await this.ups(s, asks.map((a) => a.ref));
    const vals = await this.intern(s, found.flatMap((r) => r.flatMap(({ p }) => [p.value ?? none, p.get ?? none, p.set ?? none])));
    let n = 0;
    return asks.map((a, k) => ({
      proto: s.objs[a.ref].up == null ? { code: own[k].internal.some((x) => x.name === "[[Prototype]]") ? "null" : "undefined" } : { ref: s.objs[a.ref].up },
      props: found[k].map(({ p, holder }) => {
        const [value, get, set] = [vals[n++], vals[n++], vals[n++]], out = { key: String(p.name), enumerable: !!p.enumerable, ...p.symbol ? { symbol: symbolCode(p.symbol.description) } : {} };
        return { ...out, holder, ...p.get || p.set ? { get, set } : { value } };
      })
    }));
  }
  async read(s, ask) {
    const names = await this.intern(s, await this.frameNames(s, ask.names ?? [])), nodes = await this.nodes(s, ask.nodes ?? []);
    const vars = [];
    const got = await this.vars(s, (ask.vars ?? []).slice(0, VARS_MAX)), flat = await this.intern(s, got.flatMap((g) => g.remotes));
    let k = 0;
    for (const g of got) vars.push(g.remotes.map((_, i) => ({ ...flat[k++], ...g.global[i] ? { global: true } : {} })));
    const props = await this.propsOf(s, ask.props ?? []), data = [], entries = [];
    for (const ref of ask.data ?? []) {
      const r = await this.call(s, s.objs[ref].objectId, s.dataFn, [], true);
      data.push("no" in r || typeof r.value !== "string" || r.value.length > JSON_MAX ? null : r.value);
    }
    for (const ref of ask.entries ?? []) {
      const r = await this.call(s, s.objs[ref].objectId, "function () { var out = []; if (this.size > " + ENTRIES_MAX + ") return null; this.forEach(function (v, k) { out[out.length] = k; out[out.length] = v; }); return out; }", [], false);
      entries.push("no" in r || !r.value?.objectId ? null : await this.intern(s, await this.items(r.value.objectId)));
    }
    return { names, nodes, vars, props, data, entries };
  }
}
function symbolCode(description) {
  const text = /^Symbol\((.*)\)$/s.exec(String(description ?? ""))?.[1] ?? "";
  return /^Symbol\.\w+$/.test(text) ? text : "Symbol(" + JSON.stringify(text) + ")";
}
const panelPorts = /* @__PURE__ */ new Map();
const scriptCollectors = /* @__PURE__ */ new Map();
const tinyScripts = /* @__PURE__ */ new Map();
function tinyOf(tabId) {
  let t = tinyScripts.get(tabId);
  if (!t) {
    t = { recent: new RecentTiny(), forward: new TinyForward((m) => {
      if (forwardChain.has(tabId)) queueForward(tabId, async () => postPanel(tabId, m));
      else postPanel(tabId, m);
    }) };
    tinyScripts.set(tabId, t);
  }
  return t;
}
function forgetTiny(tabId) {
  tinyScripts.get(tabId)?.forward.clear();
  tinyScripts.delete(tabId);
}
function getOrCreateCollector(tabId) {
  if (!scriptCollectors.has(tabId)) {
    scriptCollectors.set(tabId, new ScriptCollector());
  }
  return scriptCollectors.get(tabId);
}
const manualCaptures = /* @__PURE__ */ new Map();
function getOrCreateManualCapture(tabId) {
  let mc = manualCaptures.get(tabId);
  if (!mc) {
    mc = new ManualCapture(
      (method, params) => sendCommand(tabId, method, params),
      {},
      (scriptId) => getOrCreateCollector(tabId).getScript(scriptId)?.url ?? ""
    );
    manualCaptures.set(tabId, mc);
  }
  return mc;
}
const wasmMods = /* @__PURE__ */ new Map();
function wasmExportsOf(tabId) {
  const out = [];
  for (const [scriptId, m] of wasmMods.get(tabId) ?? []) {
    if (m.funcs === void 0) {
      try {
        m.funcs = exportedFunctions(m.bytes);
      } catch {
        m.funcs = null;
      }
    }
    m.key ??= /^https?:/i.test(m.url) ? m.url : wasmBytesKey(m.bytes);
    if (m.funcs?.length) out.push({ scriptId, url: m.url, funcs: m.funcs, key: m.key });
  }
  return out;
}
const vmTracers = /* @__PURE__ */ new Map();
function getOrCreateTracer(tabId) {
  let vt = vmTracers.get(tabId);
  if (!vt) {
    vt = new VmTracer((method, params) => sendCommand(tabId, method, params), {
      emit: (event) => postPanel(tabId, { type: "debugger-event", event }),
      quiet: (method, stop) => sendQuiet(tabId, method, stop),
      panelAlive: () => panelPorts.has(tabId),
      wasm: () => wasmExportsOf(tabId)
    });
    vmTracers.set(tabId, vt);
  }
  return vt;
}
const callRecorders = /* @__PURE__ */ new Map();
function getOrCreateRecorder(tabId) {
  let cr = callRecorders.get(tabId);
  if (!cr) {
    cr = new CallRecorder((method, params) => sendCommand(tabId, method, params), {
      emit: (event) => postPanel(tabId, { type: "debugger-event", event }),
      quiet: (method, stop) => sendQuiet(tabId, method, stop),
      log: (level, message) => postPanel(tabId, { type: "debugger-event", event: { kind: "log", level, message } }),
      wasm: () => wasmExportsOf(tabId),
      script: (scriptId) => {
        const x = scriptCollectors.get(tabId)?.getScript(scriptId);
        const from = scriptFrom(tabId, scriptId);
        return x ? { source: x.source || null, startLine: x.startLine, startColumn: x.startColumn, hash: scriptHash(tabId, scriptId), url: x.url, ...from ? { from } : {} } : null;
      },
      scriptsAt: (url) => (scriptCollectors.get(tabId)?.getAllScripts() ?? []).filter((x) => x.url === url).map((x) => x.scriptId)
    });
    callRecorders.set(tabId, cr);
  }
  return cr;
}
const callFinishers = /* @__PURE__ */ new Map();
const finishHooks = (tabId) => ({
  resume: () => resume(tabId),
  quiet: (stop) => sendQuiet(tabId, "Debugger.resume", stop),
  deliver: (params) => redeliver(tabId, params),
  held: () => manualCaptures.get(tabId)?.isPaused() ?? false
});
function getOrCreateFinisher(tabId) {
  let cf = callFinishers.get(tabId);
  if (!cf) {
    cf = new CallFinisher((method, params, timeoutMs) => sendCommand(tabId, method, params, timeoutMs), { ...finishHooks(tabId), emit: (event) => postPanel(tabId, { type: "debugger-event", event }) });
    callFinishers.set(tabId, cf);
  }
  return cf;
}
const callWatchers = /* @__PURE__ */ new Map();
function getOrCreateWatcher(tabId) {
  let cw = callWatchers.get(tabId);
  if (!cw) {
    cw = new CallWatcher((method, params, timeoutMs) => sendCommand(tabId, method, params, timeoutMs), { ...finishHooks(tabId), emit: (event) => postPanel(tabId, { type: "debugger-event", event }) });
    callWatchers.set(tabId, cw);
  }
  return cw;
}
const liveReaders = /* @__PURE__ */ new Map();
function getOrCreateLiveReader(tabId) {
  let lr = liveReaders.get(tabId);
  if (!lr) {
    lr = new LiveReader((method, params) => sendCommand(tabId, method, params), (frameIndex, pauseId) => getOrCreateManualCapture(tabId).frameAt(frameIndex, pauseId));
    liveReaders.set(tabId, lr);
  }
  return lr;
}
function wasmScriptReported(tabId, scriptId) {
  try {
    callRecorders.get(tabId)?.onWasmScript(scriptId);
  } catch {
  }
  try {
    vmTracers.get(tabId)?.onWasmScript(scriptId);
  } catch {
  }
}
function releasePanel(tabId, port) {
  if (panelPorts.get(tabId) !== port) return;
  panelPorts.delete(tabId);
  void vmTracers.get(tabId)?.stop("面板已关闭");
  void callRecorders.get(tabId)?.stop("面板已关闭");
}
function postPanel(tabId, msg) {
  const port = panelPorts.get(tabId);
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch {
    releasePanel(tabId, port);
  }
}
setHooks({
  onPaused: (tabId, params) => {
    if (callFinishers.get(tabId)?.onPaused(params) || callWatchers.get(tabId)?.onPaused(params)) return true;
    if (vmTracers.get(tabId)?.onPaused(params)) return true;
    if (callRecorders.get(tabId)?.onPaused(params)) return true;
    if (isFirstStatementPause(params)) {
      void sendQuiet(tabId, "Debugger.resume", params.obStop).catch(() => void 0);
      return true;
    }
    const mc = getOrCreateManualCapture(tabId);
    if (mc.isEnabled()) {
      void mc.onManualPause(params).then((result) => {
        if (result.handled && result.record) {
          postPanel(tabId, { type: "debugger-event", event: { kind: "manual-capture", record: result.record } });
        }
      }).catch((err) => {
        postPanel(tabId, {
          type: "debugger-event",
          event: { kind: "log", level: "error", message: "手动断点捕获失败: " + (err && err.message ? err.message : String(err)) }
        });
      });
    }
    return false;
  },
  onResumed: (tabId) => {
    manualCaptures.get(tabId)?.onResumed();
    callFinishers.get(tabId)?.onResumed();
    callWatchers.get(tabId)?.onResumed();
    callRecorders.get(tabId)?.onResumed();
  },
  onReset: (tabId, reason) => {
    if (reason.startsWith("page")) scriptCollectors.get(tabId)?.clear();
    forgetTiny(tabId);
    manualCaptures.get(tabId)?.onReset();
    vmTracers.get(tabId)?.reset(reason.startsWith("page") ? "页面刷新或跳转，记录结束" : "调试器断开，记录结束");
    callRecorders.get(tabId)?.reset(reason);
    for (const w of [callFinishers.get(tabId), callWatchers.get(tabId)]) w?.reset(reason.startsWith("page") ? "页面刷新或跳转了" : "调试器断开了");
    wasmMods.delete(tabId);
    postPanel(tabId, { type: "debugger-event", event: { kind: "page-reset", reason } });
  },
  // 2026-12-18：页面刷脚本，要停收脚本通知了：用到 Debugger 的先收尾（记录加密调用、跟踪要撤自己的断点），攒着没转的小脚本不再转
  onScriptFlood: async (tabId) => {
    const why = "这一页的主页面每秒新建上千段脚本（反调试），插件停收了脚本通知";
    forgetTiny(tabId);
    await callRecorders.get(tabId)?.stop(why).catch(() => void 0);
    await vmTracers.get(tabId)?.stop(why).catch(() => void 0);
    callFinishers.get(tabId)?.reset(why);
    callWatchers.get(tabId)?.reset(why);
    manualCaptures.get(tabId)?.onReset();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  scriptCollectors.delete(tabId);
  forgetTiny(tabId);
  manualCaptures.get(tabId)?.onReset();
  manualCaptures.delete(tabId);
  liveReaders.delete(tabId);
  vmTracers.get(tabId)?.reset("标签页已关闭");
  vmTracers.delete(tabId);
  callRecorders.get(tabId)?.reset("标签页已关闭");
  callRecorders.delete(tabId);
  callFinishers.get(tabId)?.reset("标签页已关闭");
  callFinishers.delete(tabId);
  callWatchers.get(tabId)?.reset("标签页已关闭");
  callWatchers.delete(tabId);
  wasmMods.delete(tabId);
});
addEventListener((tabId, msg) => {
  const port = panelPorts.get(tabId);
  if (msg.type === "debugger-event" && msg.event.kind === "script-parsed" && msg.event.info.scriptLanguage === "WebAssembly") {
    const info = msg.event.info;
    sendCommand(tabId, "Debugger.getScriptSource", { scriptId: info.scriptId }).then((r) => {
      const b64 = String(r?.bytecode ?? "");
      if (b64.length > 0 && b64.length <= 48e6) {
        try {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          let m = wasmMods.get(tabId);
          if (!m) {
            m = /* @__PURE__ */ new Map();
            wasmMods.set(tabId, m);
          }
          m.set(String(info.scriptId), { url: String(info.url || ""), bytes });
        } catch {
        }
      }
      wasmScriptReported(tabId, String(info.scriptId));
      postPanel(tabId, { type: "debugger-event", event: { kind: "wasm-module", scriptId: info.scriptId, url: info.url, length: Math.floor(b64.length * 3 / 4), ...b64.length > 0 && b64.length <= 48e6 ? { bytecode: b64 } : { bytesError: b64.length ? "模块太大（超过 36 MB），没有取字节" : "调试器没有给出字节" } } });
    }).catch((err) => {
      wasmScriptReported(tabId, String(info.scriptId));
      postPanel(tabId, { type: "debugger-event", event: { kind: "wasm-module", scriptId: info.scriptId, url: info.url, length: 0, bytesError: String(err?.message ?? err) } });
    });
  } else if (msg.type === "debugger-event" && msg.event.kind === "script-parsed") {
    const collector = getOrCreateCollector(tabId);
    const script = collector.addScript(msg.event.info);
    try {
      callRecorders.get(tabId)?.onScript(msg.event.info.scriptId);
    } catch {
    }
    const info = msg.event.info;
    const tiny = isTinyAnonymous(info);
    if (tiny) {
      const t = tinyOf(tabId), key = tinyKey(info);
      for (const old of t.recent.add(key, info.scriptId)) collector.forget(old);
      t.forward.push(key, msg);
      return;
    }
    if (script) {
      getScriptSource(tabId, script.scriptId).then((source) => {
        collector.setScriptSource(script.scriptId, source);
        script.source = source;
        if (port) {
          port.postMessage({
            type: "debugger-event",
            event: { kind: "script-discovered", script }
          });
        }
      }).catch((err) => {
        console.warn(`[OB-Recover] 获取脚本 ${script.scriptId} 源码失败:`, err.message);
        collector.setScriptSource(script.scriptId, "");
      });
    }
  }
  if (msg.type === "debugger-event" && msg.event.kind === "paused") {
    tinyScripts.get(tabId)?.forward.flush();
    const top = msg.event.info.callFrames[0];
    const collector = getOrCreateCollector(tabId);
    const s = top ? collector.getScript(top.location.scriptId) : void 0;
    if (s && s.source === null && port) {
      queueForward(tabId, async () => {
        try {
          const source = await getScriptSource(tabId, s.scriptId);
          collector.setScriptSource(s.scriptId, source);
          s.source = source;
          postPanel(tabId, { type: "debugger-event", event: { kind: "script-discovered", script: s } });
        } catch {
        }
        postPanel(tabId, msg);
      });
      return;
    }
  }
  if (forwardChain.has(tabId)) {
    queueForward(tabId, async () => postPanel(tabId, msg));
    return;
  }
  postPanel(tabId, msg);
});
const forwardChain = /* @__PURE__ */ new Map();
function queueForward(tabId, job) {
  const next = (forwardChain.get(tabId) ?? Promise.resolve()).then(job, job);
  forwardChain.set(tabId, next);
  void next.finally(() => {
    if (forwardChain.get(tabId) === next) forwardChain.delete(tabId);
  });
}
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith("ob-recover-panel-")) return;
  const tabId = parseInt(port.name.replace("ob-recover-panel-", ""), 10);
  if (isNaN(tabId)) return;
  panelPorts.set(tabId, port);
  port.onDisconnect.addListener(() => releasePanel(tabId, port));
  port.onMessage.addListener(async (msg) => {
    if (panelPorts.get(tabId) !== port) return;
    if (msg.type === "ping" && typeof msg.probe === "number") {
      try {
        port.postMessage({ type: "pong", probe: msg.probe, status: getStatus(tabId) });
      } catch {
        releasePanel(tabId, port);
      }
      return;
    }
    await handlePanelCommand(msg, port);
  });
  const status = getStatus(tabId);
  postPanel(tabId, {
    type: "debugger-event",
    event: { kind: "status-changed", status }
  });
});
async function handlePanelCommand(msg, port) {
  try {
    switch (msg.type) {
      case "ping": {
        port.postMessage({ type: "pong" });
        break;
      }
      case "debugger-connect": {
        await attach(msg.tabId);
        break;
      }
      case "debugger-disconnect": {
        await detach(msg.tabId);
        break;
      }
      case "debugger-resume": {
        await resume(msg.tabId);
        break;
      }
      case "debugger-set-breakpoint":
      case "debugger-remove-breakpoint": {
        try {
          const data = msg.type === "debugger-set-breakpoint" ? await setUserBreakpoint(msg.tabId, { url: msg.url, scriptHash: msg.scriptHash, scriptId: msg.scriptId, lineNumber: msg.lineNumber, columnNumber: msg.columnNumber }) : (await removeUserBreakpoint(msg.tabId, msg.breakpointId), {});
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok: true, data });
        } catch (e) {
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }
      case "network-get-cookies": {
        try {
          const r = await sendCommand(msg.tabId, "Network.getCookies", { urls: [msg.url] });
          const list = (Array.isArray(r?.cookies) ? r.cookies : []).slice().sort((a, b) => String(b?.path ?? "").length - String(a?.path ?? "").length);
          const cookies = list.map((c) => ({ name: String(c?.name ?? ""), value: String(c?.value ?? ""), httpOnly: !!c?.httpOnly }));
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok: true, data: { cookies } });
        } catch (e) {
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }
      case "network-get-post-data": {
        try {
          const r = await sendCommand(msg.tabId, "Network.getRequestPostData", { requestId: msg.netRequestId });
          const ok = typeof r?.postData === "string" && r.postData.length <= 6e6;
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok, ...ok ? { data: { postData: r.postData, base64Encoded: !!r.base64Encoded } } : { error: "正文太大" } });
        } catch (e) {
          port.postMessage({ type: "breakpoint-response", requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }
      case "debugger-set-skip-statements": {
        setSkipDebuggerStatements(msg.tabId, msg.enabled);
        break;
      }
      case "debugger-get-source": {
        const source = await getScriptSource(msg.tabId, msg.scriptId);
        const response = { ok: true, data: { source } };
        port.postMessage({ type: "get-source-response", ...typeof msg.id === "number" ? { id: msg.id } : {}, ...response });
        break;
      }
      case "debugger-get-status": {
        const status = getStatus(msg.tabId);
        port.postMessage({
          type: "debugger-event",
          event: { kind: "status-changed", status }
        });
        break;
      }
      case "debugger-list-scripts": {
        const collector = getOrCreateCollector(msg.tabId);
        const scripts = collector.getAllScripts();
        const stats = collector.getStats();
        const response = { ok: true, data: { scripts, stats } };
        port.postMessage({ type: "list-scripts-response", ...response });
        break;
      }
      case "manual-capture-get-records": {
        const mc = manualCaptures.get(msg.tabId);
        const records = mc ? mc.getRecords() : [];
        const response = { ok: true, data: { records } };
        port.postMessage({ type: "manual-capture-records-response", ...response });
        break;
      }
      case "manual-capture-clear": {
        manualCaptures.get(msg.tabId)?.clear();
        postPanel(msg.tabId, {
          type: "debugger-event",
          event: { kind: "log", level: "info", message: "已清空手动捕获记录" }
        });
        break;
      }
      case "manual-capture-get-frames": {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? mc.getFrames() : { success: false, error: "当前没有处于暂停状态的调用栈（未收到用户断点暂停）" };
        port.postMessage({ type: "manual-capture-frames-response", ok: true, data });
        break;
      }
      case "manual-capture-get-scopes": {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? await mc.getScopes(msg.frameIndex, msg.pauseId, msg.expandObjects === true) : { success: false, error: "当前没有处于暂停状态的调用栈（未收到用户断点暂停）" };
        port.postMessage({ type: "manual-capture-scopes-response", ok: true, data });
        break;
      }
      case "manual-capture-evaluate": {
        const mc = getOrCreateManualCapture(msg.tabId);
        const result = await mc.evaluateOnFrame({ callFrameId: msg.callFrameId, frameIndex: msg.frameIndex, pauseId: msg.pauseId }, msg.expression, { full: msg.full === true });
        const response = { ok: true, data: result };
        port.postMessage({ type: "manual-capture-evaluate-response", ...response });
        break;
      }
      // 2026-12-16 「复现代码」：页面停着的这一句走完，读它 await 得到的结果。下好断点、继续运行就回，结果是 call-finished 事件
      case "manual-capture-finish-call": {
        const mc = getOrCreateManualCapture(msg.tabId), now = () => {
          const f = mc.getFrames();
          return f.success && f.pauseId === msg.pauseId;
        };
        const data = now() ? await getOrCreateFinisher(msg.tabId).start(msg.spec, now) : { ok: false, reason: "暂停已经变了，请重新选中" };
        port.postMessage({ type: "manual-capture-finish-call-response", ok: true, data });
        break;
      }
      case "manual-capture-watch-call": {
        const data = await getOrCreateWatcher(msg.tabId).start(msg.spec);
        port.postMessage({ type: "manual-capture-watch-call-response", ok: true, data });
        break;
      }
      case "manual-capture-live": {
        const data = await getOrCreateLiveReader(msg.tabId).run(msg.op);
        port.postMessage({ type: "manual-capture-live-response", ok: true, data });
        break;
      }
      case "manual-capture-finish-cancel": {
        await callFinishers.get(msg.tabId)?.cancel(msg.id);
        await callWatchers.get(msg.tabId)?.cancel(msg.id);
        break;
      }
      // 2026-12-02 不下断点也能解码：解码函数和字符串数组声明在脚本顶层时，在脚本所在的执行上下文里只读求值
      case "manual-capture-evaluate-global": {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.evaluateGlobal(msg.contextId, msg.expression, { full: msg.full === true });
        port.postMessage({ type: "manual-capture-evaluate-global-response", ok: true, data });
        break;
      }
      // 2026-12-06 不下断点也能解码（ES module）：在模块作用域里只读求值
      case "manual-capture-evaluate-module": {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.evaluateInModule(msg.contextId, msg.anchors, msg.expression, { full: msg.full === true });
        port.postMessage({ type: "manual-capture-evaluate-module-response", ok: true, data });
        break;
      }
      // 2026-12-05 按定义位置找到页面里活着的函数（含闭包里的），在它的闭包里只读求值
      case "manual-capture-closure-eval": {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.closureEval(msg.contextId, msg.targets, msg.evals);
        port.postMessage({ type: "manual-capture-closure-eval-response", ok: true, data });
        break;
      }
      // 2026-12-03 路线第 8 项：一个请求的返回内容（页面已经收到的；浏览器只留最近的一部分，太早的可能取不到）。超过 2 MB 截断
      case "network-response-body": {
        let data;
        try {
          const r = await sendCommand(msg.tabId, "Network.getResponseBody", { requestId: msg.requestId });
          const body = String(r?.body ?? "");
          data = { success: true, body: body.slice(0, 2e6), base64Encoded: !!r?.base64Encoded, ...body.length > 2e6 ? { truncated: true } : {} };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: "network-response-body-response", ok: true, data });
        break;
      }
      // 2026-12-05 页面现在的 HTML（主文档）：页面 HTML 的原文读不到时用（DevTools 在页面加载之后才打开，浏览器已不留原文，
      // 内联脚本跑完也可能已被回收、调试器里看不到）。DOM.getOuterHTML 只读 DOM，不在页面里执行代码；读完关掉 DOM 域（没有别处用它）
      case "manual-capture-page-html": {
        let data;
        try {
          const doc = await sendCommand(msg.tabId, "DOM.getDocument", { depth: 1 });
          const root = doc?.root;
          const el = (root?.children ?? []).find((c) => c && c.nodeType === 1);
          if (!el) throw new Error("页面没有 HTML 元素");
          const r = await sendCommand(msg.tabId, "DOM.getOuterHTML", { nodeId: el.nodeId });
          const html = String(r?.outerHTML ?? "");
          data = html.length > 8e6 ? { success: false, error: "页面的 HTML 太大（" + html.length + " 个字符）" } : { success: true, url: String(root?.documentURL ?? ""), html };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        } finally {
          try {
            await sendCommand(msg.tabId, "DOM.disable", {});
          } catch {
          }
        }
        port.postMessage({ type: "manual-capture-page-html-response", ok: true, data });
        break;
      }
      // 2026-12-02 用户：点开行尾黄色的值，对象也要完整（按断点时读到的对象句柄取完整写法，只在同一次暂停里有效）
      case "manual-capture-full-object": {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? await mc.fullObject(msg.objectId, msg.pauseId) : { success: false, error: "当前没有处于暂停状态的调用栈" };
        port.postMessage({ type: "manual-capture-full-object-response", ok: true, data });
        break;
      }
      case "manual-capture-read-cache": {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? await mc.readClosureCache(msg.frameIndex, msg.fnExpression, msg.cacheName, msg.arrayName, msg.arrayIndex, msg.pauseId) : { success: false, error: "当前没有处于暂停状态的调用栈（未收到用户断点暂停）" };
        port.postMessage({ type: "manual-capture-read-cache-response", ok: true, data });
        break;
      }
      case "vm-trace-start": {
        let data;
        try {
          data = { success: true, ...await getOrCreateTracer(msg.tabId).start(msg.plan) };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: "vm-trace-start-response", ok: true, data });
        break;
      }
      case "vm-trace-stop": {
        await vmTracers.get(msg.tabId)?.stop("已停止");
        port.postMessage({ type: "vm-trace-stop-response", ok: true, data: { success: true } });
        break;
      }
      case "call-record-start": {
        let data;
        try {
          if (scriptNoticesOff(msg.tabId)) throw new Error(FLOOD_OFF_WHY);
          data = { success: true, ...await getOrCreateRecorder(msg.tabId).start(msg.plan) };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: "call-record-start-response", ok: true, id: msg.id, data });
        break;
      }
      case "call-record-add": {
        let data;
        try {
          data = { success: true, ...await (callRecorders.get(msg.tabId)?.add(msg.points) ?? Promise.resolve({ base: -1, points: [] })) };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: "call-record-add-response", ok: true, id: msg.id, data });
        break;
      }
      // 2026-12-17：还没返回的调用里，哪几次拿着这段文本（找返回内容的解密位置用）
      case "call-record-open": {
        port.postMessage({ type: "call-record-open-response", ok: true, id: msg.id, data: callRecorders.get(msg.tabId)?.openWith(msg.find) ?? [] });
        break;
      }
      // 2026-12-14 《加密位置从值出发》：往上找到的函数调用的函数（面板从代码里列出来的表达式），它下一次停下时求
      case "call-record-resolve": {
        callRecorders.get(msg.tabId)?.setResolve(Number(msg.point), Array.isArray(msg.resolve) ? msg.resolve.map(String) : []);
        break;
      }
      case "call-record-hooks": {
        let data;
        try {
          data = { success: true, hooks: await getOrCreateRecorder(msg.tabId).hooksNow() };
        } catch (e) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: "call-record-hooks-response", ok: true, id: msg.id, data });
        break;
      }
      case "call-record-stop": {
        await callRecorders.get(msg.tabId)?.stop("已停止");
        port.postMessage({ type: "call-record-stop-response", ok: true, data: { success: true } });
        break;
      }
      case "vm-trace-reader": {
        vmTracers.get(msg.tabId)?.onReader(msg.key, msg.reader);
        break;
      }
      default: {
        console.warn("[OB-Recover background] Unknown command:", msg.type);
      }
    }
  } catch (err) {
    console.error("[OB-Recover background] Command error:", err.message);
    try {
      port.postMessage({
        type: "debugger-event",
        event: { kind: "log", level: "error", message: err.message }
      });
    } catch {
    }
  }
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "ping") {
    sendResponse({ type: "pong" });
  }
});
globalThis.__obRecoverTest = {
  handlePanelCommand,
  registerPort(tabId, port) {
    panelPorts.set(tabId, port);
  },
  unregisterPort(tabId) {
    panelPorts.delete(tabId);
  },
  getStatus(tabId) {
    return getStatus(tabId);
  }
};
