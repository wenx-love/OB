import { _ as _traverse$1, F as sha256$1, G as replacementOf, d as getScriptAst, H as findFunctionPathsByEntry, I as analyzeFunctionFeatures, J as helperReportFor, f as findCallPathsAt, K as resolveCalleeIdentity, L as resolveWrappedCall, M as hasConstMemberArgs, N as callArgValues, O as checkArgValues, P as checkArg, e as replacementParentProblem, Q as functionOfBinding, R as MAX_HELPER_DEPTH, l as libExports, p as parseCode, T as resolveFunctionName, U as wrapperInnerCallOf, V as isSelfReplacementOf, W as applyPrivateCache, X as cacheShapeRecipe, t as traverse$3, Y as libExports$1, g as generate, Z as guessByShape, $ as publishedNames, a0 as standardVectorMatch, a1 as freeGlobalReads, a2 as globalValuesExpression, a3 as parseGlobalValues, a4 as resolvePauseBindings, a5 as informative, a6 as structuralNamesAt, a7 as listEvalDecoderCalls, a8 as pausedFunctionRange, a9 as VM_KIND_TEXT, aa as fnName$3, y as detectCryptoConstants, s as detectInterpreters, C as hashCandidates, ab as extractWireFields, ac as requestLabel, ad as matchPauseValues, ae as validateCaptures, af as lineStartOffsets, ag as planSemanticNames, ah as observedConstantFields, z as findingNote, ai as recordFieldObservations, v as fieldValueText } from "./chunks/__vite-browser-external-B2-AlEZo.js";
import { a as readerExpression, d as dispatchExpression, b as rangeCondition, F as FN_SOURCE_MAX } from "./chunks/vm-trace-page-DXqsDkhP.js";
const REGEX_AFTER_WORD = /* @__PURE__ */ new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const isIdStart$1 = (c) => c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 36 || c === 95 || c > 127;
const isIdPart$1 = (c) => isIdStart$1(c) || c >= 48 && c <= 57;
const isDigit = (c) => c >= 48 && c <= 57;
function findAllPairs(code) {
  const out = { opens: [], closes: [] };
  const pairs = scanPairs(code, out);
  return { pairs, parens: { opens: Int32Array.from(out.opens), closes: Int32Array.from(out.closes) } };
}
function scanPairs(code, parens) {
  const pairs = [];
  const pStack = [];
  const bStack = [];
  const stack = [];
  const n = code.length;
  let i = 0;
  let inTemplate = false;
  let regexOk = true;
  const skipString = (q) => {
    i++;
    while (i < n) {
      const c = code.charCodeAt(i);
      if (c === 92) {
        i += 2;
        continue;
      }
      if (c === q) {
        i++;
        return;
      }
      if (c === 10) return;
      i++;
    }
  };
  const skipRegex = () => {
    i++;
    let inClass = false;
    while (i < n) {
      const c = code.charCodeAt(i);
      if (c === 92) {
        i += 2;
        continue;
      }
      if (c === 10) return;
      if (inClass) {
        if (c === 93) inClass = false;
      } else if (c === 91) inClass = true;
      else if (c === 47) {
        i++;
        while (i < n && isIdPart$1(code.charCodeAt(i))) i++;
        return;
      }
      i++;
    }
  };
  while (i < n) {
    if (inTemplate) {
      const c2 = code.charCodeAt(i);
      if (c2 === 92) {
        i += 2;
        continue;
      }
      if (c2 === 96) {
        inTemplate = false;
        regexOk = false;
        i++;
        continue;
      }
      if (c2 === 36 && code.charCodeAt(i + 1) === 123) {
        stack.push(-1);
        inTemplate = false;
        regexOk = true;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    const c = code.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 160 || c === 65279 || c === 8232 || c === 8233) {
      i++;
      continue;
    }
    if (c === 47) {
      const d = code.charCodeAt(i + 1);
      if (d === 47) {
        while (i < n && code.charCodeAt(i) !== 10) i++;
        continue;
      }
      if (d === 42) {
        const e = code.indexOf("*/", i + 2);
        i = e < 0 ? n : e + 2;
        continue;
      }
      if (regexOk) {
        skipRegex();
        regexOk = false;
        continue;
      }
      i++;
      regexOk = true;
      continue;
    }
    if (c === 39 || c === 34) {
      skipString(c);
      regexOk = false;
      continue;
    }
    if (c === 96) {
      inTemplate = true;
      i++;
      continue;
    }
    if (isIdStart$1(c)) {
      const s = i;
      while (i < n && isIdPart$1(code.charCodeAt(i))) i++;
      regexOk = REGEX_AFTER_WORD.has(code.slice(s, i));
      continue;
    }
    if (isDigit(c) || c === 46 && isDigit(code.charCodeAt(i + 1))) {
      while (i < n && (isIdPart$1(code.charCodeAt(i)) || code.charCodeAt(i) === 46)) i++;
      regexOk = false;
      continue;
    }
    if (c === 123) {
      stack.push(i);
      regexOk = true;
      i++;
      continue;
    }
    if (c === 125) {
      if (stack.length > 0) {
        const top = stack.pop();
        if (top === -1) {
          inTemplate = true;
          i++;
          continue;
        }
        pairs.push({ open: top, close: i });
      }
      regexOk = false;
      i++;
      continue;
    }
    if (parens) {
      if (c === 40) pStack.push(i);
      else if (c === 91) bStack.push(i);
      else if (c === 41 && pStack.length) {
        parens.opens.push(pStack.pop());
        parens.closes.push(i);
      } else if (c === 93 && bStack.length) {
        parens.opens.push(bStack.pop());
        parens.closes.push(i);
      }
    }
    regexOk = !(c === 41 || c === 93);
    i++;
  }
  pairs.sort((a, b) => a.open - b.open);
  return pairs;
}
function lineStarts$1(code) {
  const out = [0];
  for (let i = code.indexOf("\n"); i >= 0; i = code.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}
function lineAt(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
function scopeGuides(code, pairs, starts, tabSize = 2) {
  const out = [];
  const indent = (line) => {
    let col = 0;
    for (let i = starts[line]; i < code.length; i++) {
      const c = code.charCodeAt(i);
      if (c === 32) col++;
      else if (c === 9) col += tabSize - col % tabSize;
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
const foldMemory = /* @__PURE__ */ new Map();
const HL = "ob-brace";
const states = /* @__PURE__ */ new Map();
let active = null;
let expected = null;
let listening = false;
function stateOf(pre) {
  let st = states.get(pre);
  if (st) return st;
  st = { pre, code: null, starts: [0], partner: /* @__PURE__ */ new Map(), guideOf: /* @__PURE__ */ new Map(), layer: null, rows: null, gutter: null, caret: null, rh: 0, ox: 0, measured: false, goalCol: null, folds: /* @__PURE__ */ new Map(), folded: /* @__PURE__ */ new Set(), hidden: null, vis: null, foldKey: null, origins: null, allSel: false, chunks: null, per: 0, fill: null };
  states.set(pre, st);
  pre.tabIndex = 0;
  pre.addEventListener("keydown", (e) => onKey(st, e));
  pre.addEventListener("click", (e) => {
    const td = e.target?.closest?.("td.line-code");
    const tr = td?.parentElement;
    if (!td || !tr || !tr.classList.contains("folded") || e.button !== 0) return;
    const r = document.createRange();
    r.selectNodeContents(td);
    if (e.clientX <= r.getBoundingClientRect().right + 2) return;
    e.preventDefault();
    toggleFold(st, Number(tr.dataset.ln));
  });
  pre.addEventListener("mousedown", (e) => {
    const td = e.target?.closest?.("td.line-num");
    const tr = td?.parentElement;
    if (!tr || !tr.classList.contains("foldable") || e.button !== 0) return;
    e.preventDefault();
    toggleFold(st, Number(tr.dataset.ln));
  });
  pre.addEventListener("dblclick", () => trimWordSelection(st));
  pre.addEventListener("focus", refreshCaret);
  pre.addEventListener("scroll", () => {
    syncGutter(st);
    scheduleGuides(st);
  }, { passive: true });
  pre.addEventListener("blur", refreshCaret);
  new ResizeObserver(() => {
    if (st.code !== null) {
      measure(st);
      refreshCaret();
    }
  }).observe(pre);
  new MutationObserver(() => {
    if (st.code !== null && !pre.querySelector(":scope > .code-chunk, :scope > .code-table")) reset(st);
  }).observe(pre, { childList: true });
  if (!listening) {
    listening = true;
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("copy", onCopy);
    document.addEventListener("mousedown", () => clearAllSel(), true);
  }
  return st;
}
function reset(st) {
  st.code = null;
  st.chunks = null;
  st.per = 0;
  st.fill = null;
  st.partner.clear();
  st.parens = null;
  st.guideOf.clear();
  st.layer = null;
  st.gutter = null;
  st.gmarks = null;
  st.caret = null;
  if (active && active.st === st) setActive(null);
}
function codeRendered(pre, code, fold, chunking) {
  const st = stateOf(pre);
  st.chunks = chunking?.chunks ?? null;
  st.per = chunking?.per ?? 0;
  st.fill = chunking?.fill ?? null;
  clearAllSel();
  st.folds.clear();
  st.folded.clear();
  st.hidden = null;
  st.vis = null;
  st.foldKey = fold?.key ?? null;
  st.origins = fold?.origins ?? null;
  if (active && active.st === st) active = null;
  st.code = code;
  st.rows = null;
  st.starts = lineStarts$1(code);
  st.partner.clear();
  st.parens = null;
  st.guideOf.clear();
  st.goalCol = null;
  st.guides = [];
  st.guideKey = "";
  const seq = st.renderSeq = (st.renderSeq ?? 0) + 1;
  const layer = document.createElement("div");
  layer.className = "scope-guides";
  layer.setAttribute("aria-hidden", "true");
  const caret = document.createElement("div");
  caret.className = "code-caret";
  caret.setAttribute("aria-hidden", "true");
  const gutter = document.createElement("div");
  gutter.className = "gutter-overlay";
  gutter.setAttribute("aria-hidden", "true");
  const nLines = st.starts.length;
  const gw = String(nLines).length;
  const nums = new Array(nLines);
  for (let i = 0; i < nLines; i++) nums[i] = String(i + 1).padStart(gw, " ");
  st.gutterText = nums.join("\n");
  st.gutterShown = false;
  const pin = document.createElement("div");
  pin.className = "gutter-pin";
  pin.appendChild(gutter);
  const gmarks = document.createElement("div");
  gmarks.className = "gutter-marks";
  gmarks.setAttribute("aria-hidden", "true");
  pin.appendChild(gmarks);
  pre.insertBefore(pin, pre.firstChild);
  pre.append(layer, caret);
  st.gutter = gutter;
  st.gmarks = gmarks;
  st.layer = layer;
  st.caret = caret;
  st.measured = false;
  st.applied = {};
  setActive(null);
  const analyse = () => {
    if (st.renderSeq !== seq || st.code !== code) return;
    const { pairs, parens: pp } = findAllPairs(code);
    for (const p of pairs) {
      st.partner.set(p.open, p.close);
      st.partner.set(p.close, p.open);
    }
    const order = Array.from({ length: pp.opens.length }, (_, k) => k).sort((a, b) => pp.opens[a] - pp.opens[b]);
    st.parens = { closes: pp.closes, opensByClose: pp.opens, opens: Int32Array.from(order, (k) => pp.opens[k]), closesByOpen: Int32Array.from(order, (k) => pp.closes[k]) };
    const tab = parseInt(getComputedStyle(pre).tabSize, 10) || 2;
    st.guides = scopeGuides(code, pairs, st.starts, tab).map((g2) => ({ from: g2.fromLine, to: g2.toLine, col: g2.col, open: pairs[g2.pair].open }));
    st.guideKey = "";
    setupFolds(st, pairs);
    scheduleMeasure(st);
    refreshCaret();
  };
  if (code.length > DEFER_ANALYSIS_CHARS) {
    scheduleMeasure(st);
    setTimeout(analyse, 0);
  } else analyse();
}
const DEFER_ANALYSIS_CHARS = 3e5;
function setupFolds(st, pairs) {
  const code = st.code;
  for (const pr of pairs) {
    const ch = code[pr.open];
    if (ch !== "{" && ch !== "[") continue;
    const lo = lineAtOffset(st, pr.open);
    const lc = lineAtOffset(st, pr.close);
    if (lc <= lo) continue;
    const closeText = code.slice(st.starts[lc], lineEnd(st, lc)).trim();
    const onlyCloser = /^[\]}][)\]};,]*$/.test(closeText);
    const end = onlyCloser ? lc : lc - 1;
    if (end <= lo) continue;
    const prev = st.folds.get(lo);
    if (prev && prev.end >= end) continue;
    const n = end - lo;
    st.folds.set(lo, { end, label: "⋯ " + n + " 行" + (onlyCloser ? " " + closeText : "") });
  }
  for (const [line, f] of st.folds) {
    const tr = filledRow(st, line);
    if (!tr) continue;
    tr.classList.add("foldable");
    const td = tr.cells[1];
    if (td) td.dataset.foldLabel = f.label;
  }
  const mem = st.foldKey ? foldMemory.get(st.foldKey) : void 0;
  if (mem && mem.size && st.origins) {
    for (const line of st.folds.keys()) {
      const o = st.origins[line];
      if (o !== void 0 && o >= 0 && mem.has(o)) st.folded.add(line);
    }
    if (st.folded.size) applyFolds(st);
  }
}
function allRows(st) {
  if (!st.rows || st.rows.length === 0 || !st.rows[0].isConnected) st.rows = Array.from(st.pre.querySelectorAll("tr.code-row"));
  return st.rows;
}
function chunkRows(st, ci) {
  const c = st.chunks?.[ci];
  if (!c || c.parentNode !== st.pre) return null;
  const tb = c.firstElementChild?.tBodies?.[0];
  return tb ? tb.rows : null;
}
function filledRow(st, line) {
  if (st.chunks && st.per) {
    const ci = Math.floor(line / st.per);
    return chunkRows(st, ci)?.[line - ci * st.per] ?? null;
  }
  return allRows(st)[line] ?? null;
}
function foldClasses(st, tr, line) {
  const f = st.folds.get(line);
  if (f && !tr.classList.contains("foldable")) {
    tr.classList.add("foldable");
    const td = tr.cells[1];
    if (td) td.dataset.foldLabel = f.label;
  }
  const h = !!st.hidden && st.hidden[line] === 1;
  if (h !== tr.classList.contains("fold-hidden")) tr.classList.toggle("fold-hidden", h);
  const isFolded = st.folded.has(line) && !h;
  if (isFolded !== tr.classList.contains("folded")) tr.classList.toggle("folded", isFolded);
}
function chunkFilled(pre, ci) {
  const st = states.get(pre);
  if (!st || !st.per) return;
  st.rows = null;
  if (st.folds.size === 0 && !st.hidden) return;
  const rows = chunkRows(st, ci);
  if (!rows) return;
  const base = ci * st.per;
  for (let k = 0; k < rows.length; k++) foldClasses(st, rows[k], base + k);
}
function toggleFold(st, line) {
  if (!st.folds.has(line)) return;
  if (st.folded.has(line)) st.folded.delete(line);
  else st.folded.add(line);
  applyFolds(st);
  rememberFolds(st);
}
function rememberFolds(st) {
  if (!st.foldKey || !st.origins) return;
  const set = /* @__PURE__ */ new Set();
  for (const l of st.folded) {
    const o = st.origins[l];
    if (o !== void 0 && o >= 0) set.add(o);
  }
  foldMemory.set(st.foldKey, set);
}
function applyFolds(st) {
  const n = st.starts.length;
  const hidden = new Uint8Array(n);
  let any = false;
  for (const line of [...st.folded].sort((a, b) => a - b)) {
    if (hidden[line]) continue;
    const f = st.folds.get(line);
    if (!f) continue;
    for (let i = line + 1; i <= f.end && i < n; i++) hidden[i] = 1;
    any = true;
  }
  st.hidden = any ? hidden : null;
  if (st.chunks && st.per) {
    for (let ci = 0; ci < st.chunks.length; ci++) {
      const rows = chunkRows(st, ci);
      if (!rows) continue;
      for (let k = 0; k < rows.length; k++) foldClasses(st, rows[k], ci * st.per + k);
    }
  } else {
    const rows = allRows(st);
    for (let i = 0; i < n; i++) {
      const tr = rows[i];
      if (tr) foldClasses(st, tr, i);
    }
  }
  if (any) {
    const vis = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) vis[i + 1] = vis[i] + (hidden[i] ? 0 : 1);
    st.vis = vis;
  } else st.vis = null;
  st.guideKey = "";
  renderGuides(st);
  if (st.gutter) {
    const gw = String(n).length;
    const nums = [];
    for (let i = 0; i < n; i++) if (!hidden[i]) nums.push(String(i + 1).padStart(gw, " "));
    st.gutterText = nums.join("\n");
    if (st.gutterShown) st.gutter.textContent = st.gutterText;
  }
  if (st.chunks && st.per) {
    for (let ci = 0; ci < st.chunks.length; ci++) {
      const chunk = st.chunks[ci];
      if (chunk.parentNode !== st.pre) continue;
      const a = ci * st.per;
      const b = Math.min(n, a + st.per) - 1;
      if (b < a) continue;
      chunk.style.containIntrinsicBlockSize = st.vis ? "calc(" + (st.vis[b + 1] - st.vis[a]) + " * 1.6em)" : "auto calc(" + (b - a + 1) + " * 1.6em)";
    }
    scheduleMeasure(st);
    return;
  }
  for (const chunk of Array.from(st.pre.querySelectorAll(":scope > .code-chunk"))) {
    const rs = chunk.querySelectorAll("tr.code-row");
    if (rs.length === 0) continue;
    const a = Number(rs[0].dataset.ln);
    const b = Number(rs[rs.length - 1].dataset.ln);
    if (!st.vis) {
      chunk.style.containIntrinsicBlockSize = "auto calc(" + rs.length + " * 1.6em)";
      continue;
    }
    const v = st.vis[b + 1] - st.vis[a];
    chunk.style.containIntrinsicBlockSize = "calc(" + v + " * 1.6em)";
  }
  scheduleMeasure(st);
}
function revealLine(pre, line) {
  const st = states.get(pre);
  if (!st || !st.hidden || !st.hidden[line]) return;
  for (const f of [...st.folded]) {
    const r = st.folds.get(f);
    if (r && f < line && line <= r.end) st.folded.delete(f);
  }
  applyFolds(st);
  rememberFolds(st);
}
function foldState(pre) {
  const st = states.get(pre);
  return st ? { foldable: [...st.folds.keys()].sort((a, b) => a - b), folded: [...st.folded].sort((a, b) => a - b) } : null;
}
function visibleLine(st, line, dir) {
  if (!st.hidden) return line;
  const last = st.starts.length - 1;
  let l = line;
  while (l >= 0 && l <= last && st.hidden[l]) l += dir < 0 ? -1 : 1;
  if (l < 0 || l > last) {
    l = line;
    while (l >= 0 && l <= last && st.hidden[l]) l += dir < 0 ? 1 : -1;
  }
  return Math.max(0, Math.min(last, l));
}
function selectAll(st) {
  clearAllSel();
  st.allSel = true;
  st.pre.classList.add("all-selected");
  const sel = window.getSelection();
  const a = domFromPos(st, 0, 0);
  if (sel && a) sel.collapse(a.node, a.offset);
}
function clearAllSel() {
  for (const st of states.values()) if (st.allSel) {
    st.allSel = false;
    st.pre.classList.remove("all-selected");
  }
}
function allSelectedPane() {
  for (const st of states.values()) if (st.allSel) return st.pre.id;
  return null;
}
function measure(st) {
  const { pre, layer } = st;
  if (!layer || pre.clientHeight === 0) return;
  let first;
  let last;
  if (st.chunks && st.per) {
    first = rowOf(st, 0);
    last = rowOf(st, st.starts.length - 1) ?? first;
  } else {
    first = pre.querySelector("tr.code-row");
    const chunks = pre.getElementsByClassName("code-chunk");
    const lastBody = chunks.length ? chunks[chunks.length - 1].querySelector("tbody") : null;
    last = lastBody?.lastElementChild ?? first;
  }
  if (!first || !last) return;
  const td = first.cells[1];
  if (!td) return;
  const pr = pre.getBoundingClientRect();
  const fr = first.getBoundingClientRect();
  const lr = last.getBoundingClientRect();
  const padL = parseFloat(getComputedStyle(td).paddingLeft) || 0;
  const tdLeft = td.getBoundingClientRect().left;
  const pinTop = st.gutter ? st.gutter.parentElement ? st.gutter.parentElement.getBoundingClientRect().top : pr.top : 0;
  const gutterW = st.gutter ? first.cells[0].getBoundingClientRect().width : 0;
  const scrollTop = pre.scrollTop, scrollLeft = pre.scrollLeft, clientTop = pre.clientTop, clientLeft = pre.clientLeft;
  const fl = Number(first.dataset.ln);
  const ll = Number(last.dataset.ln);
  const span2 = st.vis ? st.vis[ll] - st.vis[fl] : ll - fl;
  const rh = span2 > 0 && !last.classList.contains("fold-hidden") ? (lr.top - fr.top) / span2 : fr.height;
  const ox = tdLeft - pr.left - clientLeft + scrollLeft + padL;
  const top = fr.top - pr.top - clientTop + scrollTop + "px";
  const prev = st.applied ?? (st.applied = {});
  st.rh = rh;
  st.ox = ox;
  if (prev.top !== top) {
    layer.style.top = top;
    prev.top = top;
  }
  if (prev.rh !== rh) {
    layer.style.setProperty("--rh", rh + "px");
    prev.rh = rh;
  }
  if (prev.ox !== ox) {
    layer.style.setProperty("--ox", ox + "px");
    prev.ox = ox;
  }
  if (st.gutter) {
    const gTop = fr.top - pinTop + "px";
    const gW = gutterW + "px";
    if (prev.gTop !== gTop) {
      st.gutter.style.top = gTop;
      prev.gTop = gTop;
    }
    if (prev.gLh !== rh) {
      st.gutter.style.lineHeight = rh + "px";
      prev.gLh = rh;
    }
    if (prev.gW !== gW) {
      st.gutter.style.width = gW;
      prev.gW = gW;
    }
    syncGutter(st);
    renderGutterMarks(st);
  }
  st.measured = true;
  if (prev.guideRh !== rh) {
    prev.guideRh = rh;
    st.guideKey = "";
  }
  scheduleGuides(st);
}
function scheduleMeasure(st) {
  st.measured = false;
  if (st.measureRaf) return;
  st.measureRaf = requestAnimationFrame(() => {
    st.measureRaf = 0;
    if (!st.measured) measure(st);
    refreshCaret();
  });
}
function syncGutter(st) {
  const g2 = st.gutter;
  if (!g2) return;
  const on = st.pre.scrollLeft > 0;
  if (on && !st.gutterShown) {
    g2.textContent = st.gutterText ?? "";
    st.gutterShown = true;
  }
  if (on !== (g2.dataset.on === "1")) {
    g2.dataset.on = on ? "1" : "0";
    g2.style.visibility = on ? "visible" : "hidden";
    renderGutterMarks(st);
  }
}
function renderGutterMarks(st) {
  const box = st.gmarks;
  const g2 = st.gutter;
  if (!box || !g2) return;
  if (g2.dataset.on !== "1" || !st.rh) {
    if (box.childElementCount) box.replaceChildren();
    return;
  }
  const rows = st.pre.querySelectorAll("tr.code-row.pause-line, tr.code-row.bp-line");
  const gw = String(st.starts.length).length;
  const kids = [];
  for (const row of Array.from(rows)) {
    const ln = Number(row.dataset.ln);
    if (row.classList.contains("fold-hidden")) continue;
    const idx = st.vis ? st.vis[ln] : ln;
    const d = document.createElement("div");
    d.className = "gm" + (row.classList.contains("pause-line") ? " gm-pause" : "") + (row.classList.contains("bp-line") ? " gm-bp" : "");
    d.textContent = String(ln + 1).padStart(gw, " ");
    d.style.top = idx * st.rh + "px";
    d.style.height = st.rh + "px";
    d.style.lineHeight = st.rh + "px";
    kids.push(d);
  }
  box.replaceChildren(...kids);
  box.style.top = g2.style.top;
  box.style.width = g2.style.width;
}
function refreshGutterMarks(pre) {
  const st = states.get(pre);
  if (st) renderGutterMarks(st);
}
function rowOf(st, line) {
  if (st.chunks && st.per) {
    if (line < 0 || line >= st.starts.length) return null;
    const ci = Math.floor(line / st.per);
    st.fill?.(ci);
    return chunkRows(st, ci)?.[line - ci * st.per] ?? null;
  }
  if (!st.rows || st.rows.length === 0 || !st.rows[0].isConnected) st.rows = Array.from(st.pre.querySelectorAll("tr.code-row"));
  const tr = st.rows[line];
  return tr && Number(tr.dataset.ln) === line ? tr : st.pre.querySelector(`tr.code-row[data-ln="${line}"]`);
}
function lineEnd(st, line) {
  return line + 1 < st.starts.length ? st.starts[line + 1] - 1 : st.code.length;
}
const lineLen = (st, line) => lineEnd(st, line) - st.starts[line];
function posFromDom(st, node, offset) {
  if (!node || st.code === null || !st.pre.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!el) return null;
  let tr = el.closest("tr.code-row");
  if (!tr) {
    if (el.classList.contains("code-chunk") || el.tagName === "TABLE") {
      const rs = el.querySelectorAll("tr.code-row");
      if (rs.length === 0) return null;
      const atEnd = offset >= el.childNodes.length;
      const r2 = atEnd ? rs[rs.length - 1] : rs[0];
      const line2 = Number(r2.dataset.ln);
      return atEnd ? { line: line2, col: lineLen(st, line2) } : { line: line2, col: 0 };
    }
    if (el.tagName === "TBODY") {
      const rows = el.rows;
      const r2 = rows[Math.min(offset, rows.length - 1)];
      if (!r2) return null;
      const line2 = Number(r2.dataset.ln);
      return offset >= rows.length ? { line: line2, col: lineLen(st, line2) } : { line: line2, col: 0 };
    }
    return null;
  }
  const line = Number(tr.dataset.ln);
  const td = tr.cells[1];
  if (!td || !td.contains(node)) {
    if (node === tr && offset >= 2) return { line, col: lineLen(st, line) };
    return { line, col: 0 };
  }
  const r = document.createRange();
  r.setStart(td, 0);
  r.setEnd(node, offset);
  return { line, col: r.toString().length };
}
function domFromPos(st, line, col) {
  const tr = rowOf(st, line);
  const td = tr?.cells[1];
  if (!td) return null;
  const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let last = null;
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    const len = t.data.length;
    if (col <= acc + len) return { node: t, offset: col - acc };
    acc += len;
    last = t;
  }
  return last ? { node: last, offset: last.data.length } : { node: td, offset: td.childNodes.length };
}
function charRange(st, line, col) {
  const a = domFromPos(st, line, col);
  const b = domFromPos(st, line, col + 1);
  if (!a || !b) return null;
  const r = document.createRange();
  if (a.node !== b.node && a.node.nodeType === Node.TEXT_NODE && a.offset === a.node.data.length) {
    r.setStart(b.node, b.offset - 1);
  } else {
    r.setStart(a.node, a.offset);
  }
  r.setEnd(b.node, b.offset);
  return r;
}
function caretBox(st, line, col) {
  const tr = rowOf(st, line);
  if (!tr) return null;
  const pr = st.pre.getBoundingClientRect();
  let x = st.ox;
  if (col > 0) {
    const r = charRange(st, line, col - 1);
    const rect = r ? r.getBoundingClientRect() : null;
    if (rect && (rect.width > 0 || rect.right > 0)) x = rect.right - pr.left - st.pre.clientLeft + st.pre.scrollLeft;
  }
  const y = tr.getBoundingClientRect().top - pr.top - st.pre.clientTop + st.pre.scrollTop;
  return { x, y };
}
function refreshCaret() {
  const sel = window.getSelection();
  for (const st of states.values()) {
    if (!st.caret) continue;
    let show2 = false;
    if (sel && sel.rangeCount > 0 && sel.isCollapsed && document.activeElement === st.pre) {
      const p = posFromDom(st, sel.focusNode, sel.focusOffset);
      if (p) {
        if (!st.measured) measure(st);
        const box = caretBox(st, p.line, p.col);
        if (box) {
          show2 = true;
          const c = st.caret;
          c.style.left = Math.round(box.x) - 1 + "px";
          c.style.top = box.y + "px";
          c.style.height = (st.rh || 20) + "px";
          c.classList.remove("on");
          void c.offsetWidth;
        }
      }
    }
    st.caret.classList.toggle("on", show2);
  }
}
let reapplyQueued = false;
function refreshBraceHighlight() {
  if (active) queueReapply();
}
function queueReapply() {
  if (reapplyQueued) return;
  reapplyQueued = true;
  requestAnimationFrame(() => {
    reapplyQueued = false;
    paintActive();
  });
}
function paintActive() {
  const reg = globalThis.CSS?.highlights;
  const HighlightCtor = globalThis.Highlight;
  if (!reg || !HighlightCtor) return;
  if (!active || active.st.code === null) {
    reg.delete(HL);
    return;
  }
  const { st, open, close } = active;
  const ranges = [];
  for (const off of [open, close]) {
    const line = lineAtOffset(st, off);
    const r = charRange(st, line, off - st.starts[line]);
    if (r) ranges.push(r);
  }
  reg.set(HL, new HighlightCtor(...ranges));
}
function lineAtOffset(st, off) {
  let lo = 0;
  let hi = st.starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (st.starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
const GUIDE_MARGIN = 300;
function renderGuides(st) {
  const layer = st.layer;
  const list2 = st.guides;
  if (!layer || !list2) return;
  if (!st.rh) {
    if (st.guideKey !== "none") {
      layer.textContent = "";
      st.guideOf.clear();
      st.guideKey = "none";
    }
    return;
  }
  const firstVis = Math.max(0, Math.floor(st.pre.scrollTop / st.rh) - GUIDE_MARGIN);
  const lastVis = Math.ceil((st.pre.scrollTop + st.pre.clientHeight) / st.rh) + GUIDE_MARGIN;
  const step = Math.max(1, Math.floor(GUIDE_MARGIN / 3));
  const key = Math.floor(firstVis / step) + ":" + Math.ceil(lastVis / step) + ":" + (st.vis ? "f" : "n");
  if (key === st.guideKey) return;
  st.guideKey = key;
  const lo = Math.floor(firstVis / step) * step;
  const hi = Math.ceil(lastVis / step) * step;
  let html = "";
  const shown = [];
  for (let i = 0; i < list2.length; i++) {
    const g2 = list2[i];
    let top;
    let cnt;
    if (st.vis) {
      if (st.hidden && st.hidden[g2.from]) continue;
      top = st.vis[g2.from];
      cnt = st.vis[g2.to + 1] - st.vis[g2.from];
      if (cnt <= 0) continue;
    } else {
      top = g2.from;
      cnt = g2.to - g2.from + 1;
    }
    if (top > hi || top + cnt < lo) continue;
    html += '<div class="scope-guide" data-from="' + g2.from + '" data-to="' + g2.to + '" style="top:calc(var(--rh) * ' + top + ");height:calc(var(--rh) * " + cnt + ");left:calc(var(--ox) + " + g2.col + 'ch)"></div>';
    shown.push(i);
  }
  layer.innerHTML = html;
  st.guideOf.clear();
  shown.forEach((gi, k) => st.guideOf.set(list2[gi].open, layer.children[k]));
  if (active && active.st === st) st.guideOf.get(active.open)?.classList.add("active");
}
function scheduleGuides(st) {
  if (st.guideRaf) return;
  st.guideRaf = requestAnimationFrame(() => {
    st.guideRaf = 0;
    renderGuides(st);
  });
}
function setActive(next) {
  if (active && next && active.st === next.st && active.open === next.open) return;
  if (active) active.st.guideOf.get(active.open)?.classList.remove("active");
  active = next;
  if (active) active.st.guideOf.get(active.open)?.classList.add("active");
  paintActive();
}
function findSorted(a, x) {
  let lo = 0, hi = a.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (a[mid] === x) return mid;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}
function braceAt(st, line, col) {
  const code = st.code;
  const base = st.starts[line];
  for (const c of [col, col - 1]) {
    if (c < 0 || c >= lineLen(st, line)) continue;
    const off = base + c;
    const ch = code.charCodeAt(off);
    if (ch === 123 || ch === 125) {
      const other = st.partner.get(off);
      if (other === void 0) continue;
      return ch === 123 ? { open: off, close: other } : { open: other, close: off };
    }
    const pr = st.parens;
    if (!pr) continue;
    if (ch === 40 || ch === 91) {
      const k = findSorted(pr.opens, off);
      if (k >= 0) return { open: off, close: pr.closesByOpen[k] };
    } else if (ch === 41 || ch === 93) {
      const k = findSorted(pr.closes, off);
      if (k >= 0) return { open: pr.opensByClose[k], close: off };
    }
  }
  return null;
}
function onSelectionChange() {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) clearAllSel();
  let st = null;
  if (sel && sel.rangeCount > 0) {
    for (const s of states.values()) if (s.code !== null && sel.focusNode && s.pre.contains(sel.focusNode)) st = s;
  }
  if (st && sel && sel.isCollapsed) {
    const p = posFromDom(st, sel.focusNode, sel.focusOffset);
    if (p) {
      if (!expected || expected.st !== st || expected.line !== p.line || expected.col !== p.col) st.goalCol = null;
      expected = null;
      const b = braceAt(st, p.line, p.col);
      setActive(b ? { st, ...b } : null);
    }
  }
  refreshCaret();
}
const isWord = (c) => /[\w$À-￿]/.test(c);
function onKey(st, e) {
  if (st.code === null) return;
  const sel = window.getSelection();
  if (!sel) return;
  const mod = e.ctrlKey || e.metaKey;
  const last = st.starts.length - 1;
  if (mod && (e.key === "a" || e.key === "A")) {
    e.preventDefault();
    selectAll(st);
    return;
  }
  if (e.key === "Escape" && st.allSel) {
    clearAllSel();
    return;
  }
  if (st.allSel && !mod && e.key !== "Shift" && e.key !== "Control" && e.key !== "Meta" && e.key !== "Alt") clearAllSel();
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
  if (!keys.includes(e.key) || e.altKey) return;
  const cur = sel.rangeCount > 0 ? posFromDom(st, sel.focusNode, sel.focusOffset) : null;
  if (!cur) return;
  e.preventDefault();
  const shift = e.shiftKey;
  let { line, col } = cur;
  if (!shift && !sel.isCollapsed && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    const r = sel.getRangeAt(0);
    const edge = e.key === "ArrowLeft" ? posFromDom(st, r.startContainer, r.startOffset) : posFromDom(st, r.endContainer, r.endOffset);
    if (edge) ({ line, col } = edge);
  } else {
    const text = st.code.slice(st.starts[line], lineEnd(st, line));
    const vertical = e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "PageUp" || e.key === "PageDown";
    if (vertical) {
      const goal = st.goalCol ?? col;
      const page = Math.max(1, Math.floor(st.pre.clientHeight / (st.rh || 20)) - 1);
      const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : e.key === "PageUp" ? -page : page;
      line = Math.max(0, Math.min(last, line + step));
      line = visibleLine(st, line, step);
      col = Math.min(goal, lineLen(st, line));
      st.goalCol = goal;
    } else {
      st.goalCol = null;
      if (e.key === "ArrowLeft") {
        if (col === 0) {
          if (line > 0) {
            line = visibleLine(st, line - 1, -1);
            col = lineLen(st, line);
          }
        } else if (mod) {
          let c = col;
          while (c > 0 && !isWord(text[c - 1])) c--;
          while (c > 0 && isWord(text[c - 1])) c--;
          col = c;
        } else col--;
      } else if (e.key === "ArrowRight") {
        if (col >= text.length) {
          if (line < last) {
            line = visibleLine(st, line + 1, 1);
            col = 0;
          }
        } else if (mod) {
          let c = col;
          while (c < text.length && !isWord(text[c])) c++;
          while (c < text.length && isWord(text[c])) c++;
          col = c;
        } else col++;
      } else if (e.key === "Home") {
        if (mod) {
          line = 0;
          col = 0;
        } else {
          const first = text.length - text.trimStart().length;
          col = col === first ? 0 : first;
        }
      } else if (e.key === "End") {
        if (mod) {
          line = last;
          col = lineLen(st, last);
        } else col = text.length;
      }
    }
  }
  const to = domFromPos(st, line, col);
  if (!to) return;
  expected = { st, line, col };
  if (shift && sel.anchorNode && st.pre.contains(sel.anchorNode)) sel.setBaseAndExtent(sel.anchorNode, sel.anchorOffset, to.node, to.offset);
  else sel.collapse(to.node, to.offset);
  ensureVisible(st, line, col);
}
function ensureVisible(st, line, col) {
  const box = caretBox(st, line, col);
  if (!box) return;
  const pre = st.pre;
  const rh = st.rh || 20;
  if (box.y < pre.scrollTop) pre.scrollTop = box.y;
  else if (box.y + rh > pre.scrollTop + pre.clientHeight) pre.scrollTop = box.y + rh - pre.clientHeight;
  const gutter = Math.max(0, st.ox - 16);
  if (box.x < pre.scrollLeft + gutter + 8) pre.scrollLeft = Math.max(0, box.x - gutter - 40);
  else if (box.x > pre.scrollLeft + pre.clientWidth - 8) pre.scrollLeft = box.x - pre.clientWidth + 40;
}
function trimWordSelection(st) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || st.code === null) return;
  const r = sel.getRangeAt(0);
  const a = posFromDom(st, r.startContainer, r.startOffset);
  const b = posFromDom(st, r.endContainer, r.endOffset);
  if (!a || !b || a.line !== b.line) return;
  const text = st.code.slice(st.starts[a.line] + a.col, st.starts[b.line] + b.col);
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  if (lead === 0 && trail === 0 || lead + trail >= text.length) return;
  const s = domFromPos(st, a.line, a.col + lead);
  const e = domFromPos(st, b.line, b.col - trail);
  if (s && e) sel.setBaseAndExtent(s.node, s.offset, e.node, e.offset);
}
function onCopy(e) {
  for (const st of states.values()) {
    if (st.allSel && st.code !== null && e.clipboardData) {
      e.clipboardData.setData("text/plain", st.code);
      e.preventDefault();
      return;
    }
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !e.clipboardData) return;
  const r = sel.getRangeAt(0);
  for (const st of states.values()) {
    if (st.code === null || !st.pre.contains(r.startContainer) || !st.pre.contains(r.endContainer)) continue;
    const a = posFromDom(st, r.startContainer, r.startOffset);
    let b = posFromDom(st, r.endContainer, r.endOffset);
    if (!a || !b) return;
    const fb = st.folded.has(b.line) ? st.folds.get(b.line) : void 0;
    if (fb && b.col >= lineLen(st, b.line)) b = { line: fb.end, col: lineLen(st, fb.end) };
    const from = st.starts[a.line] + Math.min(a.col, lineLen(st, a.line));
    const to = st.starts[b.line] + Math.min(b.col, lineLen(st, b.line));
    e.clipboardData.setData("text/plain", st.code.slice(from, to));
    e.preventDefault();
    return;
  }
}
function paneSelection(pre) {
  const st = states.get(pre);
  if (!st || st.code === null || st.allSel) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!pre.contains(r.startContainer) || !pre.contains(r.endContainer)) return null;
  const a = posFromDom(st, r.startContainer, r.startOffset);
  const b = posFromDom(st, r.endContainer, r.endOffset);
  if (!a || !b) return null;
  const from = st.starts[a.line] + Math.min(a.col, lineLen(st, a.line));
  const to = st.starts[b.line] + Math.min(b.col, lineLen(st, b.line));
  if (to <= from) return null;
  const ls = st.starts[a.line];
  return { from: a, to: b, fromOffset: from, toOffset: to, text: st.code.slice(from, to), code: st.code, fromLineText: st.code.slice(ls, ls + lineLen(st, a.line)), origins: st.origins };
}
function paneRanges(pre, start, end) {
  const st = states.get(pre);
  if (!st || st.code === null || end <= start) return [];
  const out = [];
  const la = lineAtOffset(st, start);
  const lb = lineAtOffset(st, Math.max(start, end - 1));
  for (let ln = la; ln <= lb && ln - la < 400; ln++) {
    const a = ln === la ? start - st.starts[ln] : 0;
    const b = ln === lb ? end - st.starts[ln] : lineLen(st, ln);
    if (b <= a) continue;
    const s1 = domFromPos(st, ln, a);
    const e1 = domFromPos(st, ln, b);
    if (!s1 || !e1) continue;
    const r = document.createRange();
    r.setStart(s1.node, s1.offset);
    r.setEnd(e1.node, e1.offset);
    out.push(r);
  }
  return out;
}
function paneLineAt(pre, offset) {
  const st = states.get(pre);
  return st && st.code !== null ? lineAtOffset(st, offset) : -1;
}
function paneRow(pre, line) {
  const st = states.get(pre);
  if (!st || st.code === null) return pre.querySelector(`tr.code-row[data-ln="${line}"]`);
  return rowOf(st, line);
}
function paneFilledRow(pre, line) {
  const st = states.get(pre);
  if (!st || st.code === null) return pre.querySelector(`tr.code-row[data-ln="${line}"]`);
  if (line < 0 || line >= st.starts.length) return null;
  return filledRow(st, line);
}
function paneLineCount(pre) {
  const st = states.get(pre);
  return st && st.code !== null ? st.starts.length : 0;
}
function paneCodeText(pre) {
  const st = states.get(pre);
  return st && st.code !== null && pre.querySelector("tr.code-row") ? st.code : null;
}
function activeBraces() {
  if (!active) return null;
  const { st, open, close } = active;
  const lo = lineAtOffset(st, open);
  const lc = lineAtOffset(st, close);
  return { pane: st.pre.id, open: [lo, open - st.starts[lo]], close: [lc, close - st.starts[lc]] };
}
function splitTop(s) {
  const out = [];
  let depth = 0;
  let quote2 = "";
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote2) {
      if (ch === "\\") i++;
      else if (ch === quote2) quote2 = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote2 = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  if (quote2 || depth !== 0) return null;
  out.push(s.slice(from));
  return out;
}
function splitEntry(part) {
  let depth = 0;
  let quote2 = "";
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (quote2) {
      if (ch === "\\") i++;
      else if (ch === quote2) quote2 = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote2 = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0 && ch === ":" && part[i + 1] === " ") return { key: part.slice(0, i), sep: ": ", value: part.slice(i + 2) };
    else if (depth === 0 && part.startsWith(" => ", i)) return { key: part.slice(0, i), sep: " => ", value: part.slice(i + 4) };
  }
  return null;
}
function splitObjectPreview(text) {
  const m = /^(?:([A-Za-z_$][\w$.]*) )?\{/.exec(text);
  if (!m || !text.endsWith("}")) return null;
  const inner = text.slice(m[0].length, -1);
  if (!inner.trim()) return null;
  const parts = splitTop(inner);
  if (!parts) return null;
  const entries = [];
  let more = false;
  for (const raw of parts) {
    const p = raw.trim();
    if (p === "…") {
      more = true;
      continue;
    }
    const e = splitEntry(p);
    if (!e || !e.key) return null;
    entries.push(e);
  }
  if (entries.length === 0) return null;
  return { head: m[1] ?? "", entries, more };
}
function splitArrayPreview(text) {
  const m = /^(?:\((\d+)\) )?\[/.exec(text);
  if (!m || !text.endsWith("]")) return null;
  const inner = text.slice(m[0].length, -1);
  if (!inner.trim()) return null;
  const parts = splitTop(inner);
  if (!parts) return null;
  const items = [];
  let more = false;
  for (const raw of parts) {
    const p = raw.trim();
    if (p === "…") {
      more = true;
      continue;
    }
    if (!p) return null;
    items.push(p);
  }
  return { head: m[1] ? "(" + m[1] + ")" : "", items, more };
}
function parseStruct(text) {
  const o = splitObjectPreview(text);
  if (o) return { kind: "object", ...o };
  const a = splitArrayPreview(text);
  return a ? { kind: "array", ...a } : null;
}
function arrayNeedsRows(s) {
  return s.kind === "array" && s.items.some((x) => parseStruct(x) !== null);
}
function structLines(text, indent = "") {
  const s = parseStruct(text);
  if (!s || s.kind === "array" && !arrayNeedsRows(s)) return text;
  const inner = indent + "  ";
  const vals = s.kind === "object" ? s.entries.map((e) => e.key + e.sep + structLines(e.value, inner)) : s.items.map((x) => structLines(x, inner));
  if (s.more) vals.push("…");
  const head = s.head ? s.head + " " : "";
  const [open, close] = s.kind === "object" ? ["{", "}"] : ["[", "]"];
  return head + open + "\n" + vals.map((v) => inner + v).join(",\n") + "\n" + indent + close;
}
function shortValue(v) {
  const s = parseStruct(v);
  if (s) return (s.head ? s.head + " " : "") + (s.kind === "object" ? "{…}" : "[…]");
  if (/^["']/.test(v) && v.length > 26) return v.slice(0, 22) + "…" + v[0];
  return v.length > 30 ? v.slice(0, 27) + "…" : v;
}
function structSummary(s, maxLen = 60) {
  const parts = s.kind === "object" ? s.entries.map((e) => e.key + e.sep + shortValue(e.value)) : s.items.map(shortValue);
  let body = "";
  let i = 0;
  for (; i < parts.length; i++) {
    const next = (body ? body + ", " : "") + parts[i];
    if (next.length > maxLen && i > 0) break;
    body = next;
  }
  const more = i < parts.length || s.more;
  const [open, close] = s.kind === "object" ? ["{", "}"] : ["[", "]"];
  return (s.head ? s.head + " " : "") + open + body + (more ? body ? ", …" : "…" : "") + close;
}
function startDrag(start, opts) {
  const shield = document.createElement("div");
  shield.className = "drag-shield";
  shield.style.cursor = opts.cursor;
  const guide = document.createElement("div");
  guide.className = "drag-guide " + (opts.axis === "x" ? "drag-guide-x" : "drag-guide-y");
  shield.appendChild(guide);
  document.body.appendChild(shield);
  let last = start;
  let frame = 0;
  const place = () => {
    frame = 0;
    const p = Math.round(opts.guideAt(last));
    guide.style.transform = opts.axis === "x" ? `translateX(${p}px)` : `translateY(${p}px)`;
  };
  place();
  const move = (ev) => {
    last = ev;
    if (!frame) frame = requestAnimationFrame(place);
  };
  const up = (ev) => {
    last = ev;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    shield.remove();
    opts.commit(last);
    opts.onEnd?.();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}
const STORAGE_KEY = "ob_recover_layout_v1";
const DEFAULT_PREFS = {
  sidebar: "auto",
  mode: "auto",
  sync: true,
  dockOpen: false,
  dockPane: "runtime",
  dockHeight: null,
  dockSide: "bottom",
  dockWidth: null,
  toolbarHidden: false,
  autoDecode: true
};
const BREAK_LG = 1100;
const BREAK_MD = 700;
const SHORT_H = 500;
const NARROW_EDITORS = 560;
const MIN_COL_H = 440;
const DOCK_MIN_W = 280;
const EDITORS_MIN_W = 240;
const MODES = ["auto", "row", "col", "tabs", "source"];
const DOCK_PANES = ["runtime", "decoder", "report", "manual", "requests", "vm", "wasm"];
const MODE_LABEL = { auto: "自动", row: "左右", col: "上下", tabs: "单栏", source: "源码" };
const LAYOUT_LABEL = { row: "左右", col: "上下", tabs: "单栏", source: "源码" };
function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        sidebar: ["auto", "open", "closed"].includes(p.sidebar) ? p.sidebar : "auto",
        mode: MODES.includes(p.mode) ? p.mode : "auto",
        sync: p.sync !== false,
        dockOpen: p.dockOpen === true,
        dockPane: DOCK_PANES.includes(p.dockPane) ? p.dockPane : "runtime",
        dockHeight: typeof p.dockHeight === "number" && p.dockHeight >= 100 ? p.dockHeight : null,
        dockSide: p.dockSide === "right" ? "right" : "bottom",
        dockWidth: typeof p.dockWidth === "number" && p.dockWidth >= DOCK_MIN_W ? p.dockWidth : null,
        toolbarHidden: p.toolbarHidden === true,
        autoDecode: p.autoDecode !== false
      };
    }
  } catch {
  }
  return { ...DEFAULT_PREFS };
}
function savePrefs(p) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
  }
}
function clearPrefs() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
  }
}
function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error("layout: missing #" + id);
  return el;
}
function shortName(url) {
  const [path, query] = url.split("#")[0].split("?");
  const last = path.split("/").filter(Boolean).pop() || url;
  return query ? last + "?" + query : last;
}
function init() {
  const app = byId("app");
  const main = byId("main");
  const sidebar = byId("sidebar");
  const scriptList = byId("script-list");
  const editors = byId("editors");
  const tabsBar = byId("editor-tabs");
  const codePanels = byId("code-panels");
  const panelOriginal2 = byId("panel-original");
  const panelRecovered2 = byId("panel-recovered");
  const codeOriginal2 = byId("code-original");
  const codeRecovered2 = byId("code-recovered");
  const work = byId("work");
  const dock = byId("dock");
  const dockResize = byId("resize-dock");
  const dockBody = dock.querySelector(".dock-body");
  const dockTabs = Array.from(dock.querySelectorAll(".dock-tab"));
  const dockPanes = Array.from(dock.querySelectorAll(".dock-pane"));
  const edTabs = Array.from(tabsBar.querySelectorAll(".ed-tab"));
  const btnSidebar = byId("btn-toggle-sidebar");
  const btnCollapse = byId("btn-collapse-sidebar");
  const modeRadios = Array.from(document.querySelectorAll('input[name="layout-mode"]'));
  const btnSync = byId("btn-sync-scroll");
  const btnReset = byId("btn-reset-layout");
  const btnDock = byId("btn-dock-toggle");
  const btnDockSide = byId("btn-dock-side");
  const btnDetails = byId("btn-rt-details");
  let prefs = loadPrefs();
  let sizeClass = "lg";
  let isShort = false;
  let dockOpen = prefs.dockOpen || prefs.dockSide === "right";
  let smSidebarOpen = false;
  let activeEditor = "original";
  const sidebarVisible = () => {
    if (sizeClass === "sm") return smSidebarOpen;
    if (prefs.sidebar === "open") return true;
    if (prefs.sidebar === "closed") return false;
    return sizeClass === "lg";
  };
  const renderSidebar = () => {
    const v = sidebarVisible();
    app.dataset.sidebar = v ? "open" : "closed";
    btnSidebar.setAttribute("aria-pressed", String(v));
    btnSidebar.title = v ? "折叠文件列表" : "展开文件列表";
  };
  const toggleSidebar = () => {
    if (sizeClass === "sm") {
      smSidebarOpen = !smSidebarOpen;
    } else {
      prefs.sidebar = sidebarVisible() ? "closed" : "open";
      savePrefs(prefs);
    }
    renderSidebar();
  };
  const resolveLayout = () => {
    if (prefs.mode !== "auto") return prefs.mode;
    const w = editors.clientWidth;
    if (w === 0 || w >= NARROW_EDITORS) return "row";
    const h = editors.clientHeight + (tabsBar.hidden ? 0 : tabsBar.offsetHeight);
    return h >= MIN_COL_H ? "col" : "tabs";
  };
  const onePane = () => codePanels.dataset.layout === "tabs" || codePanels.dataset.layout === "source";
  const renderEditors = () => {
    const layout = resolveLayout();
    if (layout === "source") activeEditor = "recovered";
    if (codePanels.dataset.layout !== layout) {
      codePanels.dataset.layout = layout;
      panelOriginal2.style.flex = "";
      panelRecovered2.style.flex = "";
    }
    tabsBar.hidden = layout !== "tabs";
    codePanels.dataset.active = activeEditor;
    edTabs.forEach((b) => b.classList.toggle("active", b.dataset.target === activeEditor));
    for (const r of modeRadios) r.checked = r.value === prefs.mode;
    const autoLabel = modeRadios.find((r) => r.value === "auto")?.parentElement;
    if (autoLabel) autoLabel.title = "自动：当前" + LAYOUT_LABEL[layout] + "（" + MODE_LABEL[prefs.mode] + "）";
  };
  const renderDock = () => {
    dock.dataset.open = String(dockOpen);
    dock.dataset.pane = prefs.dockPane;
    dockTabs.forEach((t) => {
      const on = dockOpen && t.dataset.pane === prefs.dockPane;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", String(on));
    });
    dockPanes.forEach((p) => {
      p.hidden = p.dataset.pane !== prefs.dockPane;
    });
    btnDock.textContent = dockOpen ? "▾" : "▴";
    btnDock.title = dockOpen ? "折叠面板" : "展开面板";
    btnDetails.classList.toggle("active", dockOpen && prefs.dockPane === "runtime");
    const right = prefs.dockSide === "right";
    work.dataset.dockSide = prefs.dockSide;
    btnDockSide.title = right ? "停靠在底部" : "停靠在右侧";
    btnDockSide.setAttribute("aria-label", btnDockSide.title);
    dockResize.title = right ? "拖动调整面板宽度" : "拖动调整面板高度（可选）";
    dockBody.style.height = !right && prefs.dockHeight ? prefs.dockHeight + "px" : "";
    dock.style.width = right && prefs.dockWidth ? prefs.dockWidth + "px" : "";
  };
  const activateDock = (pane) => {
    if (dockOpen && prefs.dockPane === pane && prefs.dockSide !== "right") {
      dockOpen = false;
    } else {
      prefs.dockPane = pane;
      dockOpen = true;
    }
    prefs.dockOpen = dockOpen;
    savePrefs(prefs);
    renderDock();
  };
  let measured = false;
  const measure2 = () => {
    const w = app.clientWidth;
    const h = app.clientHeight;
    if (w === 0 || h === 0) return;
    const next = w >= BREAK_LG ? "lg" : w >= BREAK_MD ? "md" : "sm";
    const short = h < SHORT_H;
    if (measured && next === sizeClass && short === isShort && resolveLayout() === codePanels.dataset.layout) return;
    measured = true;
    const becameShort = short && !isShort;
    sizeClass = next;
    isShort = short;
    app.dataset.size = next;
    app.dataset.short = String(short);
    if (becameShort && dockOpen && prefs.dockSide !== "right") {
      dockOpen = false;
      renderDock();
    }
    renderSidebar();
    renderEditors();
  };
  const lastTop = /* @__PURE__ */ new Map();
  const snapPx = (v) => {
    const d = window.devicePixelRatio || 1;
    return Math.round(v * d) / d;
  };
  const wantTop = /* @__PURE__ */ new Map();
  const echo = /* @__PURE__ */ new Map();
  const linkScroll = (src, dst) => {
    src.addEventListener(
      "scroll",
      () => {
        const prev = lastTop.get(src) ?? src.scrollTop;
        lastTop.set(src, src.scrollTop);
        const expected2 = echo.get(src);
        if (expected2 !== void 0) {
          echo.delete(src);
          if (Math.abs(src.scrollTop - expected2) <= 2) return;
        }
        wantTop.delete(src);
        if (!prefs.sync || onePane() || codePanels.dataset.syncHold === "1") return;
        const delta = src.scrollTop - prev;
        if (delta === 0) return;
        const max = Math.max(0, dst.scrollHeight - dst.clientHeight);
        const want = Math.min(max, Math.max(0, (wantTop.get(dst) ?? dst.scrollTop) + delta));
        const before = dst.scrollTop;
        dst.scrollTop = snapPx(want);
        wantTop.set(dst, want);
        lastTop.set(dst, dst.scrollTop);
        if (dst.scrollTop !== before) echo.set(dst, dst.scrollTop);
      },
      { passive: true }
    );
  };
  linkScroll(codeOriginal2, codeRecovered2);
  linkScroll(codeRecovered2, codeOriginal2);
  let wheelPending = 0;
  let wheelRaf = 0;
  let wheelLast = 0;
  const wheelStep = (now) => {
    wheelRaf = 0;
    if (!prefs.sync || onePane()) {
      wheelPending = 0;
      return;
    }
    const dt = Math.min(64, wheelLast ? now - wheelLast : 16.7);
    wheelLast = now;
    const k = 1 - Math.pow(0.68, dt / 16.7);
    let step = wheelPending * k;
    if (Math.abs(wheelPending) <= 1 || Math.abs(step) < 0.5) step = wheelPending;
    wheelPending -= step;
    moveBoth(step);
    if (wheelPending !== 0) wheelRaf = requestAnimationFrame(wheelStep);
    else wheelLast = 0;
  };
  const moveBoth = (step) => {
    for (const pane of [codeOriginal2, codeRecovered2]) {
      const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
      const want = Math.min(max, Math.max(0, (wantTop.get(pane) ?? pane.scrollTop) + step));
      const before = pane.scrollTop;
      pane.scrollTop = snapPx(want);
      wantTop.set(pane, want);
      lastTop.set(pane, pane.scrollTop);
      if (pane.scrollTop !== before) echo.set(pane, pane.scrollTop);
    }
  };
  const panes = [codeOriginal2, codeRecovered2];
  const onWheel = (e) => {
    if (!prefs.sync || e.ctrlKey || onePane() || codePanels.dataset.syncHold === "1") return;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const t = e.target;
    if (!t || !panes.some((p) => p.contains(t))) return;
    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? codeOriginal2.clientHeight : 1;
    e.preventDefault();
    const delta = e.deltaY * unit;
    if (Math.abs(delta) < 50 && !wheelRaf) {
      moveBoth(delta);
      return;
    }
    wheelPending += delta;
    if (!wheelRaf) wheelStep(performance.now());
  };
  codePanels.addEventListener("wheel", onWheel, { passive: false });
  const renderSync = () => {
    btnSync.classList.toggle("active", prefs.sync);
    btnSync.setAttribute("aria-pressed", String(prefs.sync));
    btnSync.title = prefs.sync ? "同步滚动：开" : "同步滚动：关";
  };
  btnSidebar.addEventListener("click", toggleSidebar);
  btnCollapse.addEventListener("click", toggleSidebar);
  scriptList.addEventListener("click", () => {
    if (sizeClass === "sm" && smSidebarOpen) {
      smSidebarOpen = false;
      renderSidebar();
    }
  });
  app.addEventListener("click", (e) => {
    if (e.target === app && sizeClass === "sm" && smSidebarOpen) {
      smSidebarOpen = false;
      renderSidebar();
    }
  });
  for (const r of modeRadios) {
    r.addEventListener("change", () => {
      if (!r.checked || !MODES.includes(r.value)) return;
      prefs.mode = r.value;
      savePrefs(prefs);
      renderEditors();
    });
  }
  const settings = byId("settings");
  const autoDecode = byId("man-auto");
  autoDecode.checked = prefs.autoDecode;
  autoDecode.addEventListener("change", () => {
    prefs.autoDecode = autoDecode.checked;
    savePrefs(prefs);
  });
  const openSettings = () => {
    settings.hidden = false;
    byId("btn-settings-close").focus();
  };
  const closeSettings = () => {
    settings.hidden = true;
  };
  byId("btn-settings").addEventListener("click", openSettings);
  byId("btn-settings-close").addEventListener("click", closeSettings);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !settings.hidden) {
      e.preventDefault();
      e.stopPropagation();
      closeSettings();
    }
  }, true);
  const peekZone = byId("toolbar-peek-zone");
  const renderToolbar = () => {
    app.dataset.toolbar = prefs.toolbarHidden ? "hidden" : "shown";
    peekZone.hidden = !prefs.toolbarHidden;
  };
  byId("btn-toolbar-collapse").addEventListener("click", () => {
    prefs.toolbarHidden = true;
    savePrefs(prefs);
    renderToolbar();
  });
  byId("btn-toolbar-expand").addEventListener("click", () => {
    prefs.toolbarHidden = false;
    savePrefs(prefs);
    renderToolbar();
  });
  renderToolbar();
  btnSync.addEventListener("mousedown", (e) => e.preventDefault());
  btnSync.addEventListener("click", () => {
    prefs.sync = !prefs.sync;
    savePrefs(prefs);
    renderSync();
    if (prefs.sync) requestAnimationFrame(() => globalThis.__obAlignToSearch?.());
  });
  edTabs.forEach(
    (b) => b.addEventListener("click", () => {
      const next = b.dataset.target === "recovered" ? "recovered" : "original";
      const from = activeEditor === "original" ? codeOriginal2 : codeRecovered2;
      const to = next === "original" ? codeOriginal2 : codeRecovered2;
      const anchor = next !== activeEditor && prefs.sync && codePanels.dataset.layout === "tabs" ? globalThis.__obPaneAnchor?.(from) : null;
      activeEditor = next;
      renderEditors();
      if (anchor) requestAnimationFrame(() => globalThis.__obPaneAlign?.(to, anchor));
    })
  );
  dockTabs.forEach((t) => t.addEventListener("click", () => activateDock(t.dataset.pane)));
  btnDock.addEventListener("click", () => {
    if (prefs.dockSide === "right") return;
    dockOpen = !dockOpen;
    prefs.dockOpen = dockOpen;
    savePrefs(prefs);
    renderDock();
  });
  btnDetails.addEventListener("click", () => activateDock("runtime"));
  btnDockSide.addEventListener("click", () => {
    prefs.dockSide = prefs.dockSide === "right" ? "bottom" : "right";
    if (prefs.dockSide === "right") {
      dockOpen = true;
      prefs.dockOpen = true;
    }
    savePrefs(prefs);
    renderDock();
    measure2();
  });
  btnReset.addEventListener("click", () => {
    prefs = { ...DEFAULT_PREFS };
    clearPrefs();
    smSidebarOpen = false;
    dockOpen = false;
    activeEditor = "original";
    sidebar.style.width = "";
    dock.style.width = "";
    panelOriginal2.style.flex = "";
    panelRecovered2.style.flex = "";
    byId("report-filter").value = "";
    const scopeSel = byId("report-scope");
    scopeSel.value = "all";
    scopeSel.dispatchEvent(new Event("change"));
    renderDock();
    renderSync();
    renderSidebar();
    renderEditors();
    renderToolbar();
    autoDecode.checked = prefs.autoDecode;
    measure2();
  });
  dockResize.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (prefs.dockSide === "right") {
      const startX = e.clientX;
      const startW = dock.getBoundingClientRect().width;
      dockResize.classList.add("dragging");
      const maxW = Math.max(DOCK_MIN_W, work.clientWidth - EDITORS_MIN_W);
      const widthAt = (ev) => Math.round(Math.max(DOCK_MIN_W, Math.min(maxW, startW + (startX - ev.clientX))));
      startDrag(e, {
        cursor: "col-resize",
        axis: "x",
        guideAt: (ev) => startX - (widthAt(ev) - startW),
        commit: (ev) => {
          const w = widthAt(ev);
          prefs.dockWidth = w;
          dock.style.width = w + "px";
        },
        onEnd: () => {
          dockResize.classList.remove("dragging");
          savePrefs(prefs);
        }
      });
      return;
    }
    const startY = e.clientY;
    const startH = dockBody.getBoundingClientRect().height;
    dockResize.classList.add("dragging");
    const maxH = Math.max(120, main.clientHeight - 220);
    const heightAt = (ev) => Math.round(Math.max(100, Math.min(maxH, startH + (startY - ev.clientY))));
    startDrag(e, {
      cursor: "row-resize",
      axis: "y",
      guideAt: (ev) => startY - (heightAt(ev) - startH),
      commit: (ev) => {
        const h = heightAt(ev);
        prefs.dockHeight = h;
        dockBody.style.height = h + "px";
      },
      onEnd: () => {
        dockResize.classList.remove("dragging");
        savePrefs(prefs);
      }
    });
  });
  const mirrorText = (srcId, apply) => {
    const src = document.getElementById(srcId);
    if (!src) return;
    const run = () => apply((src.textContent ?? "").trim());
    new MutationObserver(run).observe(src, { childList: true, characterData: true, subtree: true });
    run();
  };
  const tbCount = byId("tb-count");
  const badgeReport = byId("dock-rep-badge");
  const badgeDecoder = byId("dock-dec-badge");
  mirrorText("transform-count", (t) => {
    const has = t !== "" && t !== "0";
    badgeReport.textContent = has ? t : "";
    tbCount.innerHTML = "<b>" + t.replace(/[^0-9]/g, "") + '</b><span class="lbl"> 处转换</span>';
    tbCount.hidden = !has;
  });
  mirrorText("dec-candidates", (t) => {
    badgeDecoder.textContent = t !== "" && t !== "0" ? t : "";
  });
  const manTab = dockTabs.find((t) => t.dataset.pane === "manual");
  mirrorText("man-state", (t) => {
    manTab?.classList.toggle("live", t === "已暂停");
  });
  mirrorText("stats-recovered", (t) => {
    if (t.includes("次转换") && codePanels.dataset.layout === "tabs" && !panelOriginal2.classList.contains("searching")) {
      activeEditor = "recovered";
      renderEditors();
    }
  });
  mirrorText("status", (t) => {
    byId("status").title = t;
  });
  const tbFile = byId("tb-file");
  const tbFileFull = byId("tb-file-full");
  const updateFile = () => {
    const li = scriptList.querySelector("li.active");
    const full = li?.title ?? "";
    tbFile.textContent = full ? shortName(full) : "";
    tbFile.title = full ? "点击查看完整文件名" : "";
    tbFile.dataset.full = full;
    tbFileFull.hidden = true;
  };
  tbFile.addEventListener("click", (e) => {
    e.stopPropagation();
    const full = tbFile.dataset.full || "";
    if (!full || !tbFileFull.hidden) {
      tbFileFull.hidden = true;
      return;
    }
    tbFileFull.textContent = full;
    const r = tbFile.getBoundingClientRect();
    tbFileFull.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 420)) + "px";
    tbFileFull.style.top = r.bottom + 6 + "px";
    tbFileFull.hidden = false;
  });
  tbFileFull.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => {
    tbFileFull.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") tbFileFull.hidden = true;
  });
  new MutationObserver(updateFile).observe(scriptList, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class"]
  });
  renderSync();
  renderDock();
  measure2();
  const ro = new ResizeObserver(() => measure2());
  ro.observe(app);
  ro.observe(editors);
}
try {
  init();
} catch (err) {
  console.error("[OB-Recover] layout init failed:", err);
}
const traverse$2 = typeof _traverse$1 === "function" ? _traverse$1 : _traverse$1.default;
function buildTextIndex(ast, source, names) {
  const idx = /* @__PURE__ */ new Map();
  traverse$2(ast, {
    CallExpression(path) {
      const n = path.node;
      if (!libExports.isIdentifier(n.callee) || !names.has(n.callee.name) || n.start == null || n.end == null || !n.loc) return;
      const text = source.slice(n.start, n.end);
      const entry = { node: n, path, line: n.loc.start.line, column: n.loc.start.column };
      const arr = idx.get(text);
      if (arr) arr.push(entry);
      else idx.set(text, [entry]);
    }
  });
  return idx;
}
async function dryRunReplacements(report, scripts2, options = {}) {
  const rejectUnresolved = options.rejectUnresolvedHelpers !== false;
  const byId2 = new Map(scripts2.map((s) => [s.scriptId, s]));
  const scriptHashes = /* @__PURE__ */ new Map();
  for (const script of scripts2) {
    const hash = await sha256$1(script.source);
    scriptHashes.set(script.scriptId, hash);
  }
  const candidates = [];
  const rejections = [];
  const reject2 = (g2, position, reasons) => {
    rejections.push({ groupId: g2.id, functionName: g2.functionName, scriptId: g2.scriptId, status: g2.status, position, reasons });
  };
  const namesByScript = /* @__PURE__ */ new Map();
  const partialLocations = (g2) => g2.status === "insufficient" && g2.verifiedLocations && g2.verifiedLocations.length > 0 ? g2.verifiedLocations : null;
  for (const g2 of report.groups) {
    if (g2.status !== "verified" && !partialLocations(g2)) continue;
    const set = namesByScript.get(g2.scriptId);
    if (set) set.add(g2.functionName);
    else namesByScript.set(g2.scriptId, /* @__PURE__ */ new Set([g2.functionName]));
  }
  const textIndexes = /* @__PURE__ */ new Map();
  for (const g2 of report.groups) {
    const partial = partialLocations(g2);
    if (g2.status !== "verified" && !partial) {
      reject2(g2, null, [{ code: "status-" + g2.status, message: `验证状态是 ${g2.status}，不是 verified，不进入替换候选` }, ...g2.reasons]);
      continue;
    }
    if (partial) {
      for (const loc of g2.callLocations) {
        if (!partial.some((p) => p.lineNumber === loc.lineNumber && p.columnNumber === loc.columnNumber)) {
          reject2(g2, loc, [{ code: "status-" + g2.status, message: "这个位置没有独立通过单次观测检查，不进入替换候选" }, ...g2.reasons]);
        }
      }
    }
    if (g2.functionSuspect) {
      reject2(g2, null, [{ code: "function-suspect", message: "同一函数存在冲突或静态特征存疑，该函数的映射一律不进入替换候选" }]);
      continue;
    }
    if (g2.warnings.some((w) => w.code === "script-offset")) {
      reject2(g2, null, [{ code: "script-offset", message: "脚本在文档中有起始偏移（内联脚本），运行时位置与源码位置的换算未验证" }]);
      continue;
    }
    const script = byId2.get(g2.scriptId);
    if (!script) {
      reject2(g2, null, [{ code: "stale-script", message: `脚本 ${g2.scriptId} 不在当前脚本集合中` }]);
      continue;
    }
    const rep = replacementOf(g2.returnSamples[0]?.value);
    if ("error" in rep) {
      reject2(g2, null, [rep.error]);
      continue;
    }
    const { ast } = getScriptAst(script);
    if (!ast) {
      reject2(g2, null, [{ code: "ast-unavailable", message: "脚本源码无法解析为 AST" }]);
      continue;
    }
    const fns = findFunctionPathsByEntry(ast, g2.functionLocation);
    if (fns.length !== 1) {
      reject2(g2, null, [{ code: "function-not-unique", message: `入口位置对应 ${fns.length} 个函数，无法确定捕获的是哪一个` }]);
      continue;
    }
    const fnPath = fns[0];
    const feats = analyzeFunctionFeatures(fnPath);
    const helpers = helperReportFor(fnPath, MAX_HELPER_DEPTH);
    if (helpers.blocking.length > 0) {
      reject2(g2, null, [{ code: "helper-side-effects", message: `被调用的辅助函数存在副作用或外部依赖：${helpers.blocking.slice(0, 3).join("；")}` }]);
      continue;
    }
    if (helpers.unresolved.length > 0 && rejectUnresolved) {
      reject2(g2, null, [{ code: "unanalyzed-helper", message: `无法确认辅助函数的副作用：${helpers.unresolved.slice(0, 3).join("；")}。无法确认安全就不进入替换候选` }]);
      continue;
    }
    if (g2.callLocations.length === 0) {
      reject2(g2, null, [{ code: "no-call-location", message: "没有已知调用位置，无法定位要替换的节点" }]);
      continue;
    }
    if (g2.callLocationsTruncated) {
      reject2(g2, null, [{ code: "location-list-truncated", message: "该函数的调用位置列表被截断（超过上限），无法确认所有调用点，整组拒绝" }]);
      continue;
    }
    const scriptHash = scriptHashes.get(g2.scriptId);
    if (!scriptHash) {
      reject2(g2, null, [{ code: "script-hash-unavailable", message: "脚本哈希计算失败" }]);
      continue;
    }
    let textIndex = textIndexes.get(g2.scriptId);
    if (!textIndex) {
      textIndex = buildTextIndex(ast, script.source, namesByScript.get(g2.scriptId) ?? /* @__PURE__ */ new Set());
      textIndexes.set(g2.scriptId, textIndex);
    }
    for (const loc of partial ?? g2.callLocations) {
      const hits = findCallPathsAt(ast, loc);
      if (hits.length === 0) {
        reject2(g2, loc, [{ code: "call-site-not-found", message: `源码 ${loc.lineNumber + 1}:${loc.columnNumber} 处没有调用表达式：位置无法映射到 AST 节点（脚本内容可能已变化）` }]);
        continue;
      }
      if (hits.length > 1) {
        reject2(g2, loc, [{ code: "call-site-ambiguous", message: `源码 ${loc.lineNumber + 1}:${loc.columnNumber} 处对应 ${hits.length} 个调用表达式，无法唯一确定` }]);
        continue;
      }
      const { path, kind } = hits[0];
      const node = path.node;
      if (kind !== "call-start") {
        reject2(g2, loc, [{ code: "member-call-unverified", message: "这是 obj.fn() 形式的成员调用：无法确认 obj 就是持有被捕获函数的对象，不进入替换候选" }]);
        continue;
      }
      const rtChecked = !!g2.runtimeIdentityLocations?.some((p) => p.lineNumber === loc.lineNumber && p.columnNumber === loc.columnNumber);
      const identity = resolveCalleeIdentity(path, fnPath, rtChecked ? { runtimeIdentity: true } : void 0);
      const wrapped = identity.ok ? null : resolveWrappedCall(path, fnPath);
      if (!identity.ok && !(wrapped && wrapped.ok)) {
        reject2(g2, loc, [{ code: identity.code, message: identity.message }]);
        continue;
      }
      let bad = null;
      const constArgs = identity.ok && hasConstMemberArgs(path) ? callArgValues(path) : null;
      if (wrapped && wrapped.ok) {
        const r = checkArgValues(wrapped.args, g2.arguments);
        if (!r.ok) bad = r;
      } else if (constArgs) {
        const r = checkArgValues(constArgs, g2.arguments);
        if (!r.ok) bad = r;
      } else {
        if (node.arguments.length > g2.arguments.length) {
          reject2(g2, loc, [{ code: "extra-arguments", message: `调用传了 ${node.arguments.length} 个参数，函数只有 ${g2.arguments.length} 个形参：多出的参数可能通过 arguments 被读取，无法验证` }]);
          continue;
        }
        for (let i = 0; i < g2.arguments.length && !bad; i++) {
          const r = checkArg(node.arguments[i], g2.arguments[i], i);
          if (!r.ok) bad = r;
        }
      }
      if (bad) {
        reject2(g2, loc, [{ code: bad.code, message: bad.message }]);
        continue;
      }
      const parent = path.parent;
      const parentProblem = replacementParentProblem(node, parent, rep.value);
      if (parentProblem) {
        reject2(g2, loc, [parentProblem]);
        continue;
      }
      const callText = script.source.slice(node.start, node.end);
      const others = (textIndex.get(callText) ?? []).filter((o) => o.node !== node);
      const conflicts = others.map((o) => {
        const observed = g2.callLocations.some((l) => l.lineNumber + 1 === o.line && l.columnNumber === o.column);
        const ob = functionOfBinding(o.path.scope.getBinding(o.node.callee.name));
        return { line: o.line, column: o.column, observed, sameBinding: !!ob && ob.node === fnPath.node };
      }).filter((c) => !c.observed || !c.sameBinding);
      const notes = [];
      if (conflicts.length > 0) notes.push({ code: "text-keyed-replacement-unsafe", message: `还有 ${conflicts.length} 处同文本调用没有证据支持（未观测，或绑定到别的函数）：按调用文本替换会误伤它们，必须按位置替换` });
      if (helpers.analyzed.length > 0) notes.push({ code: "helpers-analyzed", message: `已静态分析的辅助函数：${helpers.analyzed.join(", ")}` });
      if (helpers.unresolved.length > 0) notes.push({ code: "helpers-unresolved", message: `未能分析的辅助函数（已按选项放行）：${helpers.unresolved.join("；")}` });
      if (feats.notes.some((f) => f.category === "self-memoization")) notes.push({ code: "removes-self-memoization", message: "函数内有对自身的缓存写入：替换后这些写入不再发生，若缓存在别处被读取需人工确认" });
      if (!identity.ok && wrapped && wrapped.ok) notes.push({ code: "callee-wrapper", message: `被调用者经包装函数 ${wrapped.chain.join(" → ")} 调用被捕获的函数，实参按包装函数算出后与记录一致` });
      else if (identity.ok && identity.via !== "direct") notes.push({ code: "callee-" + identity.via, message: `被调用者经 ${identity.chain.join(" → ")} 解析到被捕获的函数（${identity.via}），该位置的调用方栈帧已观测到进入该函数` });
      if (identity.ok && identity.runtimeIdentity) notes.push({ code: "callee-runtime-identity", message: `${identity.runtimeIdentity}：断点处已核对 ${identity.chain[0]} 此刻指向的就是这个解码函数（定义位置相同）` });
      candidates.push({
        groupId: g2.id,
        functionName: g2.functionName,
        scriptId: g2.scriptId,
        scriptUrl: g2.scriptUrl,
        scriptHash,
        position: { lineNumber: loc.lineNumber, columnNumber: loc.columnNumber },
        start: node.start,
        end: node.end,
        callText,
        before: "CallExpression",
        after: rep.type,
        replacement: rep.text,
        value: rep.value,
        parentType: parent.type,
        observations: g2.observations,
        notes,
        textKeyConflicts: conflicts,
        callLocationsTruncated: g2.callLocationsTruncated
      });
    }
  }
  const byReason = {};
  for (const r of rejections) {
    const code = r.reasons[0]?.code ?? "unknown";
    byReason[code] = (byReason[code] ?? 0) + 1;
  }
  return { candidates, rejections, summary: { candidates: candidates.length, rejections: rejections.length, byReason } };
}
const traverse$1 = typeof _traverse$1 === "function" ? _traverse$1 : _traverse$1.default;
function pos(p) {
  return { lineNumber: p.line - 1, columnNumber: p.column };
}
const ownerIndexes = /* @__PURE__ */ new WeakMap();
function ownedFunctionPaths(file, ownerStart) {
  let idx = ownerIndexes.get(file);
  if (!idx) {
    const built = /* @__PURE__ */ new Map();
    const add = (k, path) => {
      if (typeof k !== "number") return;
      const list2 = built.get(k);
      if (!list2) built.set(k, [path]);
      else if (list2[list2.length - 1] !== path) list2.push(path);
    };
    traverse$1(file, {
      Function(path) {
        const node = path.node;
        const parent = path.parent;
        add(node.start, path);
        const holds = libExports.isVariableDeclarator(parent) && parent.init === node || libExports.isAssignmentExpression(parent) && parent.right === node || libExports.isObjectProperty(parent) && parent.value === node;
        if (holds) add(parent.start, path);
      }
    });
    ownerIndexes.set(file, built);
    idx = built;
  }
  return idx.get(ownerStart) ?? [];
}
function computeCapturePlan(source, ownerStart, ast) {
  const file = ast ?? parseCode(source);
  const found = { plan: null };
  const visitFn = (path) => {
    {
      if (found.plan) {
        path.stop();
        return;
      }
      const node = path.node;
      const parent = path.parent;
      let owned = node.start === ownerStart;
      if (!owned) {
        const holds = libExports.isVariableDeclarator(parent) && parent.init === node || libExports.isAssignmentExpression(parent) && parent.right === node || libExports.isObjectProperty(parent) && parent.value === node;
        owned = holds && parent.start === ownerStart;
      }
      if (!owned) return;
      const paramNames = [];
      for (const p of node.params) {
        if (libExports.isIdentifier(p)) paramNames.push(p.name);
        else {
          found.plan = { supported: false, reason: "non-identifier parameter (destructuring/default/rest) is not supported", returns: [], paramNames };
          path.stop();
          return;
        }
      }
      if (!libExports.isBlockStatement(node.body) || !node.loc || !node.body.loc) {
        found.plan = { supported: false, reason: "expression-bodied function has no block body to place return/closing breakpoints", returns: [], paramNames };
        path.stop();
        return;
      }
      const returns = [];
      path.traverse({
        Function(inner) {
          inner.skip();
        },
        ReturnStatement(r) {
          if (r.node.loc) returns.push(pos(r.node.loc.start));
        }
      });
      const end = node.body.loc.end;
      const firstStmt = node.body.body[0];
      const entryLoc = firstStmt && firstStmt.loc ? firstStmt.loc.start : { line: end.line, column: Math.max(0, end.column - 1) };
      found.plan = {
        supported: true,
        entry: pos(entryLoc),
        returns,
        closing: pos({ line: end.line, column: Math.max(0, end.column - 1) }),
        paramNames
      };
      path.stop();
    }
  };
  for (const fp of ownedFunctionPaths(file, ownerStart)) {
    visitFn(fp);
    if (found.plan) break;
  }
  return found.plan ?? { supported: false, reason: "function node not found at the given offset", returns: [], paramNames: [] };
}
const _traverse = typeof _traverse$1 === "function" ? _traverse$1 : _traverse$1.default;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const MAX_STRING_ARG = 2e3;
const MAX_EXPRESSION = 1e3;
const FINGERPRINT_EDGE = 120;
const MANUAL_SEQ_BASE = 1e9;
function reject(code, message) {
  return { ok: false, code, message };
}
function blockedCapture(plan, detail, meta) {
  const fl = plan.functionLocation;
  const cl = plan.callLocation;
  return {
    key: ["manual-blocked", plan.scriptId, fl.lineNumber, fl.columnNumber, cl.lineNumber, cl.columnNumber, JSON.stringify(plan.args)].join("|"),
    scriptId: plan.scriptId,
    scriptUrl: meta.scriptUrl,
    functionName: plan.functionName,
    functionLocation: { ...fl },
    callLocation: { ...cl },
    callLocations: [{ ...cl }],
    arguments: plan.args.map((a) => ({ ...a })),
    captureStatus: "capture-failed",
    reason: "side-effect-blocked: " + (detail ?? "V8 throwOnSideEffect rejected the evaluation"),
    origin: "manual",
    count: 1,
    firstSeq: meta.seq,
    lastSeq: meta.seq,
    timestamp: meta.timestamp
  };
}
function fingerprintOf(text) {
  return JSON.stringify([text.length, text.slice(0, FINGERPRINT_EDGE), text.slice(-FINGERPRINT_EDGE)]);
}
function fingerprintAtFunctionLocation(script, loc) {
  const off = offsetOfRuntimeLocation(script, loc);
  if (off === null) return null;
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fn = functionNodeAtOffset(ast, off);
  if (!fn || fn.start == null || fn.end == null) return null;
  return fingerprintOf(script.source.slice(fn.start, fn.end));
}
function functionNodeAtOffset(ast, offset) {
  let best = null;
  _traverse(ast, {
    Function(p) {
      const n = p.node;
      if (n.start == null || n.end == null || n.body.start == null) return;
      if (n.start > offset || n.end <= offset) {
        p.skip();
        return;
      }
      if (offset < n.body.start && (!best || n.start >= (best.start ?? 0))) best = n;
    }
  });
  return best;
}
function offsetOfRuntimeLocation(script, loc) {
  if (loc.scriptId !== script.scriptId) return null;
  const sl = script.startLine ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - (script.startColumn ?? 0) : loc.columnNumber;
  if (line < 0 || col < 0) return null;
  const src = script.source;
  let off = 0;
  for (let l = 0; l < line; l++) {
    const i = src.indexOf("\n", off);
    if (i < 0) return null;
    off = i + 1;
  }
  return off + col;
}
function runtimeIdentityProblem(script, plan, loc) {
  const ri = plan.runtimeIdentity;
  if (!ri) return null;
  const name = plan.expression.slice(0, plan.expression.indexOf("("));
  if (!loc) return `读不到 ${name} 此刻指向的函数的定义位置`;
  if (loc.viaBind) return `${name} 此刻是 bind 出来的函数，不是解码函数本身`;
  if (plan.scriptId !== script.scriptId) return "计划与脚本不是同一个";
  const off = offsetOfRuntimeLocation(script, loc);
  if (off === null) return `${name} 此刻指向的函数定义在别的脚本或 eval 代码里（scriptId ${loc.scriptId}）`;
  const { ast } = getScriptAst(script);
  const fn = ast ? functionNodeAtOffset(ast, off) : null;
  if (!fn || fn.start == null || !ri.starts.includes(fn.start)) return `${name} 此刻指向的函数定义在 ${loc.lineNumber + 1}:${loc.columnNumber + 1}，不是静态分析的解码函数`;
  return null;
}
function bindsTo(declNode, fn) {
  if (declNode === fn) return true;
  return libExports.isVariableDeclarator(declNode) && declNode.init === fn;
}
function planManualCapture(script, functionEntry, functionName, callLocation) {
  if (!IDENT.test(functionName)) return reject("invalid-input", "解码函数名不是合法标识符：" + functionName);
  if (!script || !script.scriptId || typeof script.source !== "string") return reject("invalid-input", "脚本信息不完整（缺少 scriptId 或源码）");
  const { ast } = getScriptAst(script);
  if (!ast) return reject("ast-unavailable", "脚本源码无法解析为 AST");
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length === 0) return reject("function-not-found", "源码里找不到入口位置对应的函数");
  if (fns.length > 1) return reject("function-ambiguous", "入口位置对应多个函数，无法确定是哪一个");
  const fn = fns[0];
  if (resolveFunctionName(fn) !== functionName) {
    return reject("function-name-mismatch", `入口位置的函数名是 ${resolveFunctionName(fn) ?? "(匿名)"}，不是 ${functionName}`);
  }
  const hits = findCallPathsAt(ast, callLocation);
  if (hits.length === 0) return reject("call-not-found", "该位置不是任何 CallExpression 的起点");
  if (hits.length > 1) return reject("call-ambiguous", `该位置对应 ${hits.length} 个 CallExpression，无法唯一确定`);
  const hit = hits[0];
  const call = hit.path.node;
  if (hit.kind !== "call-start" || !libExports.isIdentifier(call.callee)) {
    return reject("not-direct-call", `该位置不是对 ${functionName} 的普通标识符调用（成员调用或其他形式）`);
  }
  let via = "direct";
  let evalName = functionName;
  let runtimeIdentity;
  if (call.callee.name === functionName) {
    const binding = hit.path.scope.getBinding(functionName);
    if (!binding || !bindsTo(binding.path.node, fn.node)) {
      return reject("binding-mismatch", `该调用点处的 ${functionName} 没有绑定到已分析的解码函数（被局部或闭包变量遮蔽，或不是 function / var 声明）`);
    }
    const id = resolveCalleeIdentity(hit.path, fn, { runtimeIdentity: true });
    if (id.ok && id.runtimeIdentity) runtimeIdentity = { reason: id.runtimeIdentity, starts: identityStarts(fn) };
  } else {
    let identity = resolveCalleeIdentity(hit.path, fn, { runtimeIdentity: true });
    if (identity.ok && identity.runtimeIdentity) runtimeIdentity = { reason: identity.runtimeIdentity, starts: identityStarts(fn) };
    let wrapped = null;
    if (!identity.ok) {
      const w = resolveWrappedCall(hit.path, fn);
      if (!w.ok) return reject("callee-identity", `${call.callee.name} 不能证明指向 ${functionName}：${identity.message}；按包装函数也不成立：${w.message}`);
      identity = w.root;
      wrapped = w.args;
    }
    if (!identity.ok) return reject("callee-identity", identity.message);
    const rootName = identity.chain[identity.chain.length - 1];
    const rootBinding = fn.parentPath?.scope.getBinding(rootName);
    if (!rootBinding) return reject("root-not-global", `别名链的根 ${rootName} 在解码函数所在的作用域里找不到`);
    via = wrapped ? "wrapper" : identity.via;
    evalName = rootName;
    if (wrapped) return wrapperPlan(script, functionEntry, functionName, callLocation, call, fn, rootName, wrapped);
  }
  if (hasConstMemberArgs(hit.path)) {
    const vals = callArgValues(hit.path);
    const plan = wrapperPlan(script, functionEntry, functionName, callLocation, call, fn, evalName, vals);
    return plan.ok ? { ...plan, via, ...runtimeIdentity ? { runtimeIdentity } : {} } : plan;
  }
  const args = [];
  for (let i = 0; i < call.arguments.length; i++) {
    const a = call.arguments[i];
    if (libExports.isStringLiteral(a)) {
      if (a.value.length > MAX_STRING_ARG) return reject("argument-too-long", `参数[${i}] 超过 ${MAX_STRING_ARG} 个字符，运行时记录会被截断`);
      args.push({ type: "string", value: a.value });
    } else if (libExports.isNumericLiteral(a)) {
      args.push({ type: "number", value: a.value });
    } else if (libExports.isBooleanLiteral(a)) {
      args.push({ type: "boolean", value: a.value });
    } else {
      return reject("non-literal-argument", `参数[${i}] 不是字符串、数字或布尔字面量，不能确定参数值`);
    }
  }
  if (call.start == null || call.end == null || fn.node.start == null || fn.node.end == null) {
    return reject("invalid-input", "AST 节点缺少偏移信息");
  }
  const callText = script.source.slice(call.start, call.end);
  const expression = via === "direct" ? callText : evalName + "(" + call.arguments.map((a) => script.source.slice(a.start, a.end)).join(", ") + ")";
  if (expression.length === 0 || expression.length > MAX_EXPRESSION) {
    return reject("expression-too-long", `调用表达式长度 ${expression.length} 超出允许范围`);
  }
  const fingerprint = fingerprintOf(script.source.slice(fn.node.start, fn.node.end));
  const probe = bindingProbeFor(evalName);
  const alt = wrapperPartnerFingerprints(script.source, fn);
  return {
    ok: true,
    scriptId: script.scriptId,
    functionName,
    functionLocation: { lineNumber: functionEntry.lineNumber, columnNumber: functionEntry.columnNumber },
    callLocation: { lineNumber: callLocation.lineNumber, columnNumber: callLocation.columnNumber },
    expression,
    args,
    bindingProbe: probe,
    bindingFingerprint: fingerprint,
    ...alt.length ? { altFingerprints: alt } : {},
    via,
    callText,
    ...runtimeIdentity ? { runtimeIdentity } : {}
  };
}
function wrapperPartnerFingerprints(source, fn) {
  const out = [];
  for (const n of wrapperPartners(fn)) if (n.start != null && n.end != null) out.push(fingerprintOf(source.slice(n.start, n.end)));
  return out;
}
function wrapperPartners(fn) {
  const out = [];
  if (libExports.isFunctionDeclaration(fn.node) && fn.node.id) {
    const name = fn.node.id.name;
    const root = fn.parentPath?.scope.getBinding(name);
    if (!root || root.path.node !== fn.node) return out;
    for (const v of root.constantViolations) {
      if (!v.isAssignmentExpression({ operator: "=" }) || !libExports.isIdentifier(v.node.left, { name })) continue;
      const inner = v.get("right");
      if (!inner.isFunctionExpression() || !isSelfReplacementOf(root, inner)) continue;
      out.push(inner.node);
    }
  } else {
    const assign = fn.parentPath;
    if (assign?.isAssignmentExpression({ operator: "=" }) && libExports.isIdentifier(assign.node.left)) {
      const root = assign.scope.getBinding(assign.node.left.name);
      if (root && root.path.isFunctionDeclaration() && isSelfReplacementOf(root, fn)) out.push(root.path.node);
    }
  }
  return out;
}
function identityStarts(fn) {
  return [fn.node, ...wrapperPartners(fn)].map((n) => n.start).filter((x) => typeof x === "number");
}
function literalText(v) {
  if (v === void 0) return "undefined";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" && Object.is(v, -0)) return "-0";
  return String(v);
}
function wrapperPlan(script, functionEntry, functionName, callLocation, call, fn, rootName, values) {
  const args = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === "string") {
      if (v.length > MAX_STRING_ARG) return reject("argument-too-long", `参数[${i}] 超过 ${MAX_STRING_ARG} 个字符`);
      args.push({ type: "string", value: v });
    } else if (typeof v === "number") {
      if (!Number.isFinite(v)) return reject("non-literal-argument", `参数[${i}] 算出 ${v}，不能表示为普通数字字面量`);
      args.push({ type: "number", value: v });
    } else if (typeof v === "boolean") args.push({ type: "boolean", value: v });
    else if (v === null) args.push({ type: "null", value: null });
    else args.push({ type: "undefined" });
  }
  if (call.start == null || call.end == null || fn.node.start == null || fn.node.end == null) return reject("invalid-input", "AST 节点缺少偏移信息");
  const expression = rootName + "(" + values.map(literalText).join(", ") + ")";
  if (expression.length > MAX_EXPRESSION) return reject("expression-too-long", `调用表达式长度 ${expression.length} 超出允许范围`);
  const alt = wrapperPartnerFingerprints(script.source, fn);
  return {
    ok: true,
    scriptId: script.scriptId,
    functionName,
    functionLocation: { lineNumber: functionEntry.lineNumber, columnNumber: functionEntry.columnNumber },
    callLocation: { lineNumber: callLocation.lineNumber, columnNumber: callLocation.columnNumber },
    expression,
    args,
    bindingProbe: bindingProbeFor(rootName),
    bindingFingerprint: fingerprintOf(script.source.slice(fn.node.start, fn.node.end)),
    ...alt.length ? { altFingerprints: alt } : {},
    via: "wrapper",
    callText: script.source.slice(call.start, call.end)
  };
}
function buildManualCapture(plan, probe, evaluated, meta, identity) {
  const pv = probe.success ? probe.result : void 0;
  if (!pv || pv.type !== "string" || typeof pv.value !== "string") {
    return reject("probe-failed", `无法在该帧确认 ${plan.functionName} 的绑定：${probe.error ?? "没有返回值"}`);
  }
  if (pv.truncated || pv.value !== plan.bindingFingerprint && !(plan.altFingerprints ?? []).includes(pv.value)) {
    return reject("probe-mismatch", `该帧里的 ${plan.functionName} 与静态分析的解码函数不是同一个（函数文本指纹不一致）：可能被遮蔽、被重新赋值，或脚本已变化`);
  }
  if (plan.runtimeIdentity) {
    if (identity === void 0) return reject("identity-unchecked", `${plan.runtimeIdentity.reason}；断点处没有核对它此刻指向的函数`);
    if (identity !== null) return reject("identity-mismatch", `${plan.runtimeIdentity.reason}；断点处核对：${identity}`);
  }
  if (evaluated.sideEffectBlocked === true) {
    return {
      ...reject("side-effect-blocked", `V8 的 throwOnSideEffect 拒绝了 ${plan.expression} 的求值（可能有副作用）：${evaluated.error ?? ""}。已记为证据不足，不会自动降级重试，也不会被替换`),
      blocked: blockedCapture(plan, evaluated.error, meta)
    };
  }
  const rv = evaluated.success ? evaluated.result : void 0;
  if (!rv) return reject("return-missing", `在帧中求值 ${plan.expression} 失败：${evaluated.error ?? "没有返回值"}`);
  if (rv.truncated) return reject("return-truncated", "返回值被截断，不是完整值");
  const literalType = rv.type === "string" || rv.type === "number" || rv.type === "boolean" || rv.type === "null";
  if (!literalType || rv.unserializable !== void 0 || rv.type !== "null" && rv.value === void 0) {
    return reject("return-not-literal", `返回值类型 ${rv.type} 不能表示为字面量`);
  }
  const returnValue = { ...rv };
  const fl = plan.functionLocation;
  const cl = plan.callLocation;
  const key = ["manual", plan.scriptId, fl.lineNumber, fl.columnNumber, cl.lineNumber, cl.columnNumber, JSON.stringify(plan.args), JSON.stringify(returnValue)].join("|");
  return {
    ok: true,
    capture: {
      key,
      scriptId: plan.scriptId,
      scriptUrl: meta.scriptUrl,
      functionName: plan.functionName,
      functionLocation: { ...fl },
      callLocation: { ...cl },
      callLocations: [{ ...cl }],
      arguments: plan.args.map((a) => ({ ...a })),
      returnValue,
      captureStatus: "success",
      origin: "manual",
      count: 1,
      firstSeq: meta.seq,
      lastSeq: meta.seq,
      timestamp: meta.timestamp,
      ...plan.runtimeIdentity ? { runtimeIdentity: plan.runtimeIdentity.reason } : {}
    }
  };
}
function bindingProbeFor(name) {
  return `(function(f){var s=Function.prototype.toString.call(f);return JSON.stringify([s.length,s.slice(0,${FINGERPRINT_EDGE}),s.slice(-${FINGERPRINT_EDGE})])})(${name})`;
}
function collectDecoderCallSites(script, functionEntry) {
  const { ast } = getScriptAst(script);
  if (!ast) return [];
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length !== 1) return [];
  const fn = fns[0];
  const parent = fn.parentPath;
  const rootName = libExports.isFunctionDeclaration(fn.node) && fn.node.id ? fn.node.id.name : parent?.isVariableDeclarator() && libExports.isIdentifier(parent.node.id) ? parent.node.id.name : parent?.isAssignmentExpression() && libExports.isIdentifier(parent.node.left) ? parent.node.left.name : null;
  if (!rootName) return [];
  const root = parent.scope.getBinding(rootName);
  if (!root) return [];
  const family = /* @__PURE__ */ new Set([root]);
  const queue = [root];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const literal = (a) => libExports.isStringLiteral(a) || libExports.isNumericLiteral(a) || libExports.isBooleanLiteral(a) || libExports.isUnaryExpression(a, { operator: "-" }) && libExports.isNumericLiteral(a.argument);
  while (queue.length) {
    const b = queue.shift();
    for (const ref of b.referencePaths) {
      const par = ref.parentPath;
      if (par.isVariableDeclarator() && par.node.init === ref.node && libExports.isIdentifier(par.node.id)) {
        const nb = par.scope.getBinding(par.node.id.name);
        if (nb && !family.has(nb)) {
          family.add(nb);
          queue.push(nb);
        }
        continue;
      }
      if (!par.isCallExpression() || par.node.callee !== ref.node || seen.has(par.node)) continue;
      const owner = par.parentPath?.isReturnStatement() ? par.getFunctionParent() : null;
      if (owner && wrapperInnerCallOf(owner)?.node === par.node) {
        const wb = owner.isFunctionDeclaration() && owner.node.id ? owner.parentPath?.scope.getBinding(owner.node.id.name) : owner.parentPath?.isVariableDeclarator() && libExports.isIdentifier(owner.parentPath.node.id) ? owner.parentPath.scope.getBinding(owner.parentPath.node.id.name) : void 0;
        if (wb && wb.path.node === (owner.isFunctionDeclaration() ? owner.node : owner.parentPath.node) && !family.has(wb)) {
          family.add(wb);
          queue.push(wb);
        }
      }
      seen.add(par.node);
      const call = par.node;
      if (!call.arguments.every((x) => literal(x)) && !callArgValues(par)) continue;
      let via;
      const identity = resolveCalleeIdentity(par, fn, { runtimeIdentity: true });
      if (identity.ok) via = identity.via;
      else {
        const w = resolveWrappedCall(par, fn);
        if (!w.ok) continue;
        via = "wrapper";
      }
      if (call.loc == null || call.start == null || call.end == null) continue;
      out.push({
        call: { lineNumber: call.loc.start.line - 1, columnNumber: call.loc.start.column },
        start: call.start,
        end: call.end,
        callText: script.source.slice(call.start, call.end),
        via,
        ...identity.ok && identity.runtimeIdentity ? { runtimeIdentity: identity.runtimeIdentity } : {}
      });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}
function lineStartsOf$1(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 13 && source.charCodeAt(i + 1) === 10) {
      starts.push(i + 2);
      i++;
    } else if (c === 10 || c === 13 || c === 8232 || c === 8233) starts.push(i + 1);
  }
  return starts;
}
const pauseScopeCache = /* @__PURE__ */ new WeakMap();
function pauseScope(ast, pauseOffset) {
  let m = pauseScopeCache.get(ast);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    pauseScopeCache.set(ast, m);
  }
  const hit = m.get(pauseOffset);
  if (hit) return hit;
  let inner = null;
  let node = ast.program;
  while (node) {
    if (libExports.isFunction(node)) inner = node;
    let next = null;
    for (const key of libExports.VISITOR_KEYS[node.type] ?? []) {
      const v = node[key];
      const kids = Array.isArray(v) ? v : v ? [v] : [];
      for (const k of kids) {
        if (k && typeof k.start === "number" && typeof k.end === "number" && pauseOffset >= k.start && pauseOffset < k.end) {
          next = k;
          break;
        }
      }
      if (next) break;
    }
    node = next;
  }
  const nested = [];
  if (inner) {
    const fnNode = inner;
    libExports.traverseFast(fnNode, (n) => {
      if (n !== fnNode && libExports.isFunction(n)) nested.push(n);
    });
  }
  const r = { inner, nested };
  m.set(pauseOffset, r);
  return r;
}
function rankCallSitesForPause(script, sites, pause) {
  const starts = lineStartsOf$1(script.source);
  const pauseOffset = (starts[pause.lineNumber] ?? 0) + pause.columnNumber;
  const { ast } = getScriptAst(script);
  const { inner: innerFn, nested: fnRanges } = ast ? pauseScope(ast, pauseOffset) : { inner: null, nested: [] };
  return sites.map((s) => {
    let rank = 2;
    if (innerFn && s.start >= innerFn.start && s.end <= innerFn.end) {
      rank = fnRanges.some((n) => s.start >= n.start && s.end <= n.end) ? 1 : 0;
    }
    return { ...s, rank, distance: Math.abs(s.start - pauseOffset) };
  }).sort((a, b) => a.rank - b.rank || a.distance - b.distance);
}
function objectLiteralRangesForPause(script, pause) {
  const { ast } = getScriptAst(script);
  if (!ast) return [];
  const starts = lineStartsOf$1(script.source);
  const pauseOffset = (starts[pause.lineNumber] ?? 0) + pause.columnNumber;
  let inner = null;
  _traverse(ast, {
    Function(p) {
      const n = p.node;
      if (n.start == null || n.end == null || pauseOffset < n.start || pauseOffset >= n.end) {
        p.skip();
        return;
      }
      inner = p;
    }
  });
  if (!inner) return [];
  const fnNode = inner.node;
  const out = /* @__PURE__ */ new Map();
  inner.traverse({
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const m = p.parentPath;
      if (!m || !m.isMemberExpression() || m.node.object !== p.node) return;
      const b = p.scope.getBinding(p.node.name);
      if (!b || !b.path.isVariableDeclarator()) return;
      const init2 = b.path.node.init;
      if (!libExports.isObjectExpression(init2) || init2.start == null || init2.end == null) return;
      if (init2.start >= fnNode.start && init2.end <= fnNode.end) return;
      out.set(init2, { name: p.node.name, start: init2.start, end: init2.end });
    }
  });
  return [...out.values()];
}
function cacheHolder(fn) {
  const node = fn.node;
  if (!libExports.isFunctionDeclaration(node) || !node.id) return fn;
  const name = node.id.name;
  const root = (fn.parentPath ?? fn).scope.getBinding(name);
  if (!root || root.path.node !== node) return fn;
  let inner = null;
  fn.traverse({
    AssignmentExpression(p) {
      if (inner || p.node.operator !== "=" || !libExports.isIdentifier(p.node.left, { name }) || !libExports.isFunctionExpression(p.node.right)) return;
      const right = p.get("right");
      if (isSelfReplacementOf(root, right)) {
        inner = right;
        p.stop();
      }
    }
  });
  return inner ?? fn;
}
function cacheReadPlanFor(script, functionEntry) {
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length !== 1) return null;
  const fn = cacheHolder(fns[0]);
  const feats = applyPrivateCache(fn, analyzeFunctionFeatures(fn));
  const proof = (feats.privateCaches ?? []).find((p) => p.ok);
  return proof ? { recipe: proof.recipe, assumptions: proof.assumptions ?? [] } : null;
}
function cacheEvidenceRecipeFor(script, functionEntry) {
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  return fns.length === 1 ? cacheShapeRecipe(fns[0]) : null;
}
function cacheKeyFor(recipe, args, e) {
  const p = args[recipe.paramIndex];
  if (!p || p.type !== "number" || typeof p.value !== "number" || !Number.isFinite(p.value)) return null;
  const pv = p.value + recipe.delta;
  let ev = null;
  if (recipe.e === null) return String(pv);
  if (recipe.e.kind === "literal") ev = recipe.e.value;
  else {
    if (!e || e.type !== "string" && e.type !== "number" || e.value === void 0 || e.truncated) return null;
    ev = e.value;
  }
  const sum = recipe.side === "P+E" ? pv + ev : ev + pv;
  return String(sum);
}
const SANDBOX_SAFE_GLOBALS = /* @__PURE__ */ new Set([
  "undefined",
  "NaN",
  "Infinity",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "String",
  "Number",
  "Boolean",
  "Array",
  "Object",
  "Math",
  "JSON",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "atob",
  "btoa",
  "escape",
  "unescape",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "Uint8Array",
  "ArrayBuffer"
]);
const SANDBOX_LOOP_LIMIT = 2e7;
const MIN_CROSS_CHECK = 3;
function refsOf(stmt, programScope) {
  const inside2 = (p) => {
    for (let q = p; q; q = q.parentPath) if (q.node === stmt.node) return true;
    return false;
  };
  const out = { top: /* @__PURE__ */ new Set(), globals: /* @__PURE__ */ new Set(), evalOrWith: false };
  const visit = (p) => {
    const name = p.node.name;
    if (name === "arguments" && p.getFunctionParent()) return;
    const b = p.scope.getBinding(name);
    if (!b) out.globals.add(name);
    else if (b.scope === programScope) {
      if (b.kind === "param" || b.kind === "local") out.globals.add(name);
      else out.top.add(name);
    } else if (!inside2(b.scope.path)) out.globals.add(name);
  };
  stmt.traverse({
    ReferencedIdentifier(p) {
      visit(p);
    },
    // 赋值目标里的标识符（x = …、x++）也算引用
    AssignmentExpression(p) {
      if (libExports.isIdentifier(p.node.left)) visit(p.get("left"));
    },
    UpdateExpression(p) {
      if (libExports.isIdentifier(p.node.argument)) visit(p.get("argument"));
    },
    WithStatement() {
      out.evalOrWith = true;
    },
    CallExpression(p) {
      if (libExports.isIdentifier(p.node.callee, { name: "eval" })) out.evalOrWith = true;
    }
  });
  return out;
}
function declaredNames(n) {
  if (libExports.isFunctionDeclaration(n) && n.id) return [n.id.name];
  if (libExports.isVariableDeclaration(n)) return n.declarations.flatMap((d) => libExports.isIdentifier(d.id) ? [d.id.name] : []);
  return [];
}
const parsedRecently = [];
function parseCached(source) {
  const hit = parsedRecently.find((x) => x.source === source);
  if (hit) return hit.ast;
  const ast = parseCode(source);
  parsedRecently.unshift({ source, ast });
  if (parsedRecently.length > 2) parsedRecently.pop();
  return ast;
}
function planSandboxProgram(source, rootName, at) {
  const loc = locateDecoder(source, rootName, at);
  if (!loc.ok) return loc;
  const { programPath0, body, owner, rootIdx } = loc;
  const container = { strict: loc.strict };
  const programPath = { scope: loc.scope };
  return planFromContainer(source, rootName, programPath0, body, owner, rootIdx, container, programPath);
}
function locateDecoder(source, rootName, at) {
  let ast;
  try {
    ast = parseCached(source);
  } catch (e) {
    return { ok: false, code: "parse-failed", message: "脚本无法解析：" + String(e?.message ?? e) };
  }
  let prog = null;
  traverse$3(ast, { Program(p) {
    prog = p;
    p.stop();
  } });
  if (!prog) return { ok: false, code: "parse-failed", message: "找不到程序节点" };
  const programPath0 = prog;
  let container = {
    body: programPath0.get("body"),
    scope: programPath0.scope,
    strict: programPath0.node.sourceType === "module" || (programPath0.node.directives ?? []).some((d) => d.value.value === "use strict")
  };
  const ownerOf = (body) => {
    const m = /* @__PURE__ */ new Map();
    body.forEach((s, i) => {
      for (const n of declaredNames(s.node)) if (!m.has(n)) m.set(n, i);
    });
    return m;
  };
  let owner = ownerOf(container.body);
  if (!owner.has(rootName) && typeof at === "number") {
    let found = null;
    traverse$3(ast, {
      FunctionDeclaration(p) {
        if (found || p.node.id?.name !== rootName || p.node.start == null || p.node.end == null || at < p.node.start || at > p.node.end) return;
        found = p;
      }
    });
    const decl = found;
    const block = decl?.parentPath;
    if (decl && block?.isBlockStatement() && block.parentPath?.isFunction()) {
      const fnBlock = block;
      const strictHere = (fnBlock.node.directives ?? []).some((d) => d.value.value === "use strict") || !!fnBlock.findParent((q) => q.isFunction() && libExports.isBlockStatement(q.node.body) && (q.node.body.directives ?? []).some((d) => d.value.value === "use strict") || q.isProgram() && container.strict);
      container = { body: fnBlock.get("body"), scope: fnBlock.parentPath.scope, strict: strictHere };
      owner = ownerOf(container.body);
    }
  }
  const rootIdx = owner.get(rootName);
  if (rootIdx === void 0) return { ok: false, code: "not-top-level", message: `解码函数 ${rootName} 不是脚本顶层声明，也找不到它所在的函数体，沙箱里没法按名字调用它` };
  return { ok: true, programPath0, body: container.body, scope: container.scope, strict: container.strict, owner, rootIdx };
}
function planFromContainer(source, rootName, programPath0, body, owner, rootIdx, container, programPath) {
  const refs = /* @__PURE__ */ new Map();
  const refsAt = (i) => {
    let r = refs.get(i);
    if (!r) {
      r = refsOf(body[i], programPath.scope);
      refs.set(i, r);
    }
    return r;
  };
  const closure = /* @__PURE__ */ new Set([rootIdx]);
  const queue = [rootIdx];
  while (queue.length > 0) {
    const i = queue.shift();
    for (const name of refsAt(i).top) {
      const j = owner.get(name);
      if (j !== void 0 && !closure.has(j)) {
        closure.add(j);
        queue.push(j);
      }
    }
  }
  const closureNames = /* @__PURE__ */ new Set();
  for (const i of closure) for (const n of declaredNames(body[i].node)) closureNames.add(n);
  for (const i of closure) {
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: "eval-or-with", message: `解码函数依赖的代码里有 eval 或 with（第 ${body[i].node.loc?.start.line ?? "?"} 行），执行的代码未知` };
    const bad = [...r.globals].filter((g2) => !SANDBOX_SAFE_GLOBALS.has(g2));
    if (bad.length > 0) return { ok: false, code: "unsafe-global", message: `解码函数依赖的代码引用了页面环境：${bad.slice(0, 5).join("、")}。沙箱里没有这些，算出的值不可信` };
  }
  const included = new Set(closure);
  const refsQualify = (r) => {
    if (r.evalOrWith || r.top.size === 0) return false;
    if (![...r.top].every((n) => closureNames.has(n))) return false;
    return [...r.globals].every((g2) => SANDBOX_SAFE_GLOBALS.has(g2));
  };
  const qualifies = (i) => libExports.isExpressionStatement(body[i].node) && refsQualify(refsAt(i));
  const partial = [];
  const leadingItems = (i) => {
    const st = body[i];
    if (!st.isExpressionStatement() || !libExports.isSequenceExpression(st.node.expression)) return false;
    const items = st.get("expression").get("expressions");
    let n = 0;
    for (const it of items) {
      if (!refsQualify(refsOf(it, programPath.scope))) break;
      partial.push({ start: it.node.start, end: it.node.end });
      n++;
    }
    return n > 0;
  };
  const first = Math.min(...closure);
  const lastDecl = Math.max(...closure);
  for (let i = 0; i < first; i++) {
    const st = body[i];
    if (!st.isExpressionStatement()) continue;
    if (rotationLike(st.node.expression, closureNames) && qualifies(i)) {
      included.add(i);
      continue;
    }
    if (libExports.isSequenceExpression(st.node.expression)) {
      const items = st.get("expression").get("expressions");
      for (const it of items) {
        if (!rotationLike(it.node, closureNames) || !refsQualify(refsOf(it, programPath.scope))) break;
        partial.push({ start: it.node.start, end: it.node.end });
      }
    }
  }
  for (let i = first; i < body.length; i++) {
    if (closure.has(i)) continue;
    if (qualifies(i)) {
      included.add(i);
      continue;
    }
    if (leadingItems(i)) break;
    if (i > lastDecl) break;
  }
  const order = [...included].sort((a, b) => a - b);
  const statements = [
    ...order.map((i) => ({ start: body[i].node.start, end: body[i].node.end, kind: body[i].node.type, names: declaredNames(body[i].node) })),
    ...partial.map((x) => ({ start: x.start, end: x.end, kind: "SequenceExpressionItem", names: [] }))
  ].sort((a, b) => a.start - b.start);
  const text = statements.map((s) => s.kind === "SequenceExpressionItem" ? "(" + source.slice(s.start, s.end) + ")" : source.slice(s.start, s.end)).join(";\n");
  const module = programPath0.node.sourceType === "module";
  const strict = container.strict;
  return { ok: true, rootName, statements, program: instrumentLoops(text), stateExpr: arrayStateExpr(body, closure), strict, module };
}
function isArrayFunction(n, name) {
  if (!libExports.isFunctionDeclaration(n) || n.id?.name !== name || n.params.length !== 0) return false;
  let big2 = false;
  let selfAssign = false;
  libExports.traverseFast(n.body, (x) => {
    if (!big2 && libExports.isArrayExpression(x) && x.elements.filter((e) => libExports.isStringLiteral(e)).length >= 16) big2 = true;
    if (libExports.isAssignmentExpression(x) && libExports.isIdentifier(x.left, { name }) && libExports.isFunction(x.right)) selfAssign = true;
  });
  return big2 && selfAssign;
}
function planSandboxFromPage(source, rootName, at) {
  const loc = locateDecoder(source, rootName, at);
  if (!loc.ok) return loc;
  const { body, owner, rootIdx } = loc;
  const refs = /* @__PURE__ */ new Map();
  const refsAt = (i) => {
    let r = refs.get(i);
    if (!r) {
      r = refsOf(body[i], loc.scope);
      refs.set(i, r);
    }
    return r;
  };
  const arrays = [...refsAt(rootIdx).top].filter((n) => {
    const j = owner.get(n);
    return j !== void 0 && isArrayFunction(body[j].node, n);
  });
  if (arrays.length !== 1) return { ok: false, code: "unsafe-global", message: `解码函数 ${rootName} 没有直接调用唯一的字符串数组函数，不能改用页面此刻的数组` };
  const arrayFn = arrays[0];
  const included = /* @__PURE__ */ new Set([rootIdx]);
  const vars = /* @__PURE__ */ new Set();
  const queue = [rootIdx];
  while (queue.length > 0) {
    const i = queue.shift();
    const r = refsAt(i);
    if (r.evalOrWith) return { ok: false, code: "eval-or-with", message: `解码函数依赖的代码里有 eval 或 with（第 ${body[i].node.loc?.start.line ?? "?"} 行），执行的代码未知` };
    const bad = [...r.globals].filter((g2) => !SANDBOX_SAFE_GLOBALS.has(g2));
    if (bad.length > 0) return { ok: false, code: "unsafe-global", message: `解码函数本身引用了页面环境：${bad.slice(0, 5).join("、")}` };
    for (const name of r.top) {
      if (name === arrayFn || vars.has(name)) continue;
      const j = owner.get(name);
      if (j === void 0 || included.has(j)) continue;
      const decl = body[j].node;
      if (libExports.isFunctionDeclaration(decl)) {
        included.add(j);
        queue.push(j);
        continue;
      }
      const d = libExports.isVariableDeclaration(decl) ? decl.declarations.find((x) => libExports.isIdentifier(x.id, { name })) : void 0;
      if (d && (!d.init || libExports.isNumericLiteral(d.init) || libExports.isStringLiteral(d.init) || libExports.isBooleanLiteral(d.init) || libExports.isNullLiteral(d.init))) {
        vars.add(name);
        continue;
      }
      return { ok: false, code: "unsafe-global", message: `解码函数依赖的 ${name} 既不是函数声明、也不是普通变量，不能改用页面此刻的值` };
    }
  }
  const arrNames = /* @__PURE__ */ new Set([arrayFn]);
  const rotation = [];
  body.forEach((st, i) => {
    if (included.has(i) || !st.isExpressionStatement()) return;
    const e = st.node.expression;
    const items = libExports.isSequenceExpression(e) ? e.expressions : [e];
    for (const it of items) if (rotationLike(it, arrNames)) rotation.push({ start: it.start, end: it.end, kind: "RotationNotRun", names: [] });
  });
  const order = [...included].sort((a, b) => a - b);
  const statements = order.map((i) => ({ start: body[i].node.start, end: body[i].node.end, kind: body[i].node.type, names: declaredNames(body[i].node) }));
  const text = statements.map((x) => source.slice(x.start, x.end)).join(";\n");
  return {
    ok: true,
    rootName,
    arrayFn,
    vars: [...vars],
    statements: [...statements, ...rotation].sort((a, b) => a.start - b.start),
    text,
    strict: loc.strict,
    module: loc.programPath0.node.sourceType === "module"
  };
}
function pageArrayExpression(arrayFn) {
  return '(function(a){if(!Array.isArray(a))return null;for(var i=0;i<a.length;i++)if(typeof a[i]!=="string")return null;return JSON.stringify(a)})(' + arrayFn + "())";
}
function pageVarExpression(name) {
  return '(function(v){var t=typeof v;if(t==="number"&&!isFinite(v))return null;return t==="number"||t==="string"||t==="boolean"||v===null||t==="undefined"?JSON.stringify({t:t,v:t==="undefined"?null:v}):null})(' + name + ")";
}
function bindPageInputs(pp, arr, values) {
  const lit = (v) => v === void 0 ? "void 0" : JSON.stringify(v);
  const prelude = (pp.vars.length ? "var " + pp.vars.map((v) => v + "=" + lit(values[v])).join(",") + ";\n" : "") + "var __ob_page_arr=" + JSON.stringify(arr) + ";\nfunction " + pp.arrayFn + "(){return __ob_page_arr;}\n";
  return {
    ok: true,
    rootName: pp.rootName,
    statements: pp.statements,
    program: instrumentLoops(prelude + pp.text),
    stateExpr: null,
    strict: pp.strict,
    module: pp.module,
    pageInputs: { arrayFn: pp.arrayFn, vars: pp.vars, arrayLength: arr.length }
  };
}
function rotationLike(expr, names) {
  let e = expr;
  while (e && (libExports.isUnaryExpression(e) || libExports.isParenthesizedExpression(e))) e = libExports.isUnaryExpression(e) ? e.argument : e.expression;
  if (!libExports.isCallExpression(e)) return false;
  const callee = e.callee;
  if (!libExports.isFunctionExpression(callee) && !libExports.isArrowFunctionExpression(callee)) return false;
  if (!e.arguments.some((a) => libExports.isIdentifier(a) && names.has(a.name))) return false;
  let loop = false;
  libExports.traverseFast(callee.body, (n) => {
    if (libExports.isLoop(n)) loop = true;
  });
  return loop;
}
function arrayStateExpr(body, closure) {
  const bigArray = (n) => {
    let big2 = false;
    libExports.traverseFast(n, (x) => {
      if (!big2 && libExports.isArrayExpression(x) && x.elements.filter((e) => libExports.isStringLiteral(e)).length >= 16) big2 = true;
    });
    return big2;
  };
  const found = [];
  for (const i of closure) {
    const n = body[i].node;
    if (libExports.isFunctionDeclaration(n) && n.id && n.params.length === 0 && bigArray(n.body)) {
      const name = n.id.name;
      let selfAssign = false;
      libExports.traverseFast(n.body, (x) => {
        if (libExports.isAssignmentExpression(x) && libExports.isIdentifier(x.left, { name }) && libExports.isFunction(x.right)) selfAssign = true;
      });
      if (selfAssign) found.push(name + "()");
    } else if (libExports.isVariableDeclaration(n)) {
      for (const d of n.declarations) if (libExports.isIdentifier(d.id) && libExports.isArrayExpression(d.init) && bigArray(d.init)) found.push(d.id.name);
    }
  }
  return found.length === 1 ? found[0] : null;
}
const STATE_DIGEST_FN = 'function(a){if(!Array.isArray(a))return null;var h=0,g=7;for(var i=0;i<a.length;i++){var s=a[i];if(typeof s!=="string")return null;for(var j=0;j<s.length;j++){var c=s.charCodeAt(j);h=(Math.imul(h,31)+c)|0;g=(Math.imul(g,131)+c)|0}h=(Math.imul(h,31)+1)|0;g=(Math.imul(g,131)+1)|0}return a.length+":"+(h>>>0).toString(16)+":"+(g>>>0).toString(16)}';
function stateDigestExpression(stateExpr) {
  return "(" + STATE_DIGEST_FN + ")(" + stateExpr + ")";
}
const STATE_HASHES_FN = 'function(a){if(!Array.isArray(a))return null;var o=[];for(var i=0;i<a.length;i++){var s=a[i];if(typeof s!=="string")return null;var h=0;for(var j=0;j<s.length;j++)h=(Math.imul(h,31)+s.charCodeAt(j))|0;o.push((h>>>0).toString(36));}return o.join(",");}';
function stateHashesExpression(stateExpr) {
  return "(" + STATE_HASHES_FN + ")(" + stateExpr + ")";
}
function itemHash(str) {
  let h = 0;
  for (let j = 0; j < str.length; j++) h = Math.imul(h, 31) + str.charCodeAt(j) | 0;
  return (h >>> 0).toString(36);
}
function initialArrayHashes(source, stateExpr) {
  const name = stateExpr.replace(/\(\)$/, "");
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  let ast;
  try {
    ast = parseCode(source);
  } catch {
    return null;
  }
  const arrays = [];
  let leftRotation = false;
  const isMember = (n, prop) => libExports.isCallExpression(n) && libExports.isMemberExpression(n.callee) && (!n.callee.computed && libExports.isIdentifier(n.callee.property, { name: prop }) || libExports.isStringLiteral(n.callee.property, { value: prop }));
  for (const st of ast.program.body) {
    if (libExports.isFunctionDeclaration(st) && st.id?.name === name) {
      libExports.traverseFast(st.body, (x) => {
        if (libExports.isArrayExpression(x) && x.elements.length >= 16) arrays.push(x);
      });
    } else if (libExports.isVariableDeclaration(st)) {
      for (const d of st.declarations) if (libExports.isIdentifier(d.id, { name }) && libExports.isArrayExpression(d.init)) arrays.push(d.init);
    } else if (libExports.isExpressionStatement(st)) {
      const items = libExports.isSequenceExpression(st.expression) ? st.expression.expressions : [st.expression];
      for (const it of items) {
        if (!rotationLike(it, /* @__PURE__ */ new Set([name]))) continue;
        libExports.traverseFast(it, (x) => {
          if (isMember(x, "push") && x.arguments.length === 1 && isMember(x.arguments[0], "shift")) leftRotation = true;
        });
      }
    }
  }
  if (arrays.length !== 1 || !leftRotation) return null;
  const out = [];
  for (const e of arrays[0].elements) {
    if (!libExports.isStringLiteral(e)) return null;
    out.push(itemHash(e.value));
  }
  return out;
}
function rotationProgress(initial, final, page) {
  const L = initial.length;
  if (L === 0 || final.length !== L || page.length !== L) return null;
  const shiftOf = (from, to) => {
    for (let k = 0; k < L; k++) {
      if (from[k] !== to[0]) continue;
      let ok = true;
      for (let i = 1; i < L && ok; i++) if (from[(i + k) % L] !== to[i]) ok = false;
      if (ok) return k;
    }
    return null;
  };
  const total = shiftOf(initial, final);
  const done = shiftOf(initial, page);
  if (total === null || done === null || done > total) return null;
  return { done, total };
}
function instrumentLoops(code) {
  const ast = parseCode(code);
  const guard = `if(++__ob_guard>${SANDBOX_LOOP_LIMIT})throw new Error("__ob_sandbox_loop_limit");`;
  const edits = [];
  libExports.traverseFast(ast.program, (n) => {
    if (!libExports.isLoop(n)) return;
    const b = n.body;
    if (libExports.isBlockStatement(b)) edits.push({ at: b.start + 1, text: guard });
    else {
      edits.push({ at: b.start, text: "{" + guard });
      edits.push({ at: b.end, text: "}" });
    }
  });
  edits.sort((a, b) => b.at - a.at);
  let out = code;
  for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.at);
  return "var __ob_guard = 0;\n" + out;
}
function instanceSource(plan, expressions) {
  const fns = expressions.map((e) => "function(){return " + e + ";}").join(",\n");
  const state = plan.stateExpr ? "function(){return (" + STATE_DIGEST_FN + ")(" + plan.stateExpr + ");}" : "null";
  const hashes = plan.stateExpr ? "function(){return (" + STATE_HASHES_FN + ")(" + plan.stateExpr + ");}" : "null";
  return 'var __ob_M=Object.create(Math,{random:{value:function(){throw new Error("__ob_sandbox_random");}}});\nfunction __ob_inst(){' + (plan.strict ? '"use strict";' : "") + "var Math=__ob_M;\n" + plan.program + "\n;return {f:[" + fns + "],state:" + state + ",hashes:" + hashes + "};}\n";
}
const PRIM = 'function(v){return typeof v==="string"||(typeof v==="number"&&isFinite(v))?v:null;}';
function buildSandboxEval(plan, expressions) {
  return instanceSource(plan, expressions) + ";(function(){var A=__ob_inst.call(" + (plan.module ? "void 0" : "this") + "),r=[],p=" + PRIM + ";\nfor(var i=0;i<A.f.length;i++){try{r[i]=p(A.f[i]());}catch(e){r[i]=null;}}\nreturn JSON.stringify(r);})()";
}
function buildSandboxCheck(plan, expressions) {
  const self = plan.module ? "void 0" : "this";
  return instanceSource(plan, expressions) + ";(function(){var A=__ob_inst.call(" + self + "),B=__ob_inst.call(" + self + "),p=" + PRIM + ",st=null;\nvar hs=null;try{st=A.state?A.state():null;hs=A.hashes?A.hashes():null;}catch(e){st=null;hs=null;}\nvar n=A.f.length,r=[],r2=[],out=[],od=0;\nfor(var i=0;i<n;i++){try{r[i]=p(A.f[i]());}catch(e){r[i]=null;}}\nfor(var j=n-1;j>=0;j--){try{r2[j]=p(B.f[j]());}catch(e){r2[j]=null;}}\nfor(var k=0;k<n;k++){if(r[k]!==r2[k]){od++;out[k]=null;}else out[k]=r[k];}\nreturn JSON.stringify({values:out,state:st,hashes:hs,orderDependent:od});})()";
}
function crossCheckSandbox(pairs) {
  let matched = 0;
  let mismatched = 0;
  const samples = [];
  const seen = /* @__PURE__ */ new Set();
  for (const p of pairs) {
    if (seen.has(p.expression)) continue;
    seen.add(p.expression);
    const rv = p.runtime.type === "string" || p.runtime.type === "number" ? p.runtime.value : void 0;
    if (p.sandbox !== null && p.sandbox !== void 0 && rv !== void 0 && p.sandbox === rv) matched++;
    else {
      mismatched++;
      if (samples.length < 3) samples.push({ expression: p.expression, sandbox: p.sandbox, runtime: rv ?? p.runtime.type });
    }
  }
  return { matched, mismatched, samples, trusted: matched >= MIN_CROSS_CHECK && mismatched === 0 };
}
const clip$1 = (s, n = 80) => s.length > n ? s.slice(0, n) + "…" : s;
const range = (n) => n && n.start != null && n.end != null ? [n.start, n.end] : void 0;
const compact$1 = (n) => generate(n, { compact: true }).code;
const keyOf$1 = (n) => n.type + ":" + n.start + ":" + n.end;
function lineStarts(source) {
  const out = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}
function innermostAt(ast, offset) {
  let best = null;
  traverse$3(ast, {
    enter(p) {
      const n = p.node;
      if (n.start == null || n.end == null || offset < n.start || offset >= n.end) {
        p.skip();
        return;
      }
      best = p;
    }
  });
  return best;
}
function hasDynamic(fn) {
  let found = false;
  fn.traverse({
    CallExpression(q) {
      if (libExports.isIdentifier(q.node.callee, { name: "eval" })) {
        found = true;
        q.stop();
      }
    },
    WithStatement(q) {
      found = true;
      q.stop();
    }
  });
  for (let p = fn.parentPath; p && !found; p = p.parentPath) if (p.isWithStatement()) found = true;
  return found;
}
function usesArguments(fn) {
  let found = false;
  fn.traverse({
    Function(q) {
      if (!q.isArrowFunctionExpression()) q.skip();
    },
    Identifier(q) {
      if (q.node.name === "arguments" && q.isReferencedIdentifier()) {
        found = true;
        q.stop();
      }
    }
  });
  return found;
}
function branchesOf(stmt) {
  if (stmt.isIfStatement() || stmt.isSwitchStatement()) return [stmt];
  const out = [];
  const topExpr = (e) => {
    if (e.isSequenceExpression()) for (const x of e.get("expressions")) topExpr(x);
    else if (e.isConditionalExpression() || e.isLogicalExpression()) out.push(e);
    else if (e.isAssignmentExpression()) topExpr(e.get("right"));
  };
  if (stmt.isExpressionStatement()) topExpr(stmt.get("expression"));
  if (stmt.isVariableDeclaration()) for (const d of stmt.get("declarations")) {
    const init2 = d.get("init");
    if (init2.node) topExpr(init2);
  }
  return out;
}
function routeReport(ast, source, pos2, conditionTexts = /* @__PURE__ */ new Map()) {
  const pauseOffset = (lineStarts(source)[pos2.lineNumber] ?? 0) + pos2.columnNumber;
  const at = innermostAt(ast, pauseOffset);
  const fn = at ? at.isFunction() ? at : at.getFunctionParent() : null;
  if (!at || !fn || fn.node.start == null || fn.node.end == null) return { status: "no-function", fnStart: -1, fnEnd: -1, pauseOffset, notes: [] };
  const dynamic = hasDynamic(fn);
  const argsUsed = usesArguments(fn);
  const notes = [];
  const text = (n) => n && n.start != null && n.end != null ? source.slice(n.start, n.end) : "";
  const varsOf = (p) => {
    const out = /* @__PURE__ */ new Set();
    if (p.isIdentifier()) out.add(p.node.name);
    p.traverse({ Function(q) {
      q.skip();
    }, Identifier(q) {
      if (q.isReferencedIdentifier()) out.add(q.node.name);
    } });
    return [...out];
  };
  const stableSince = (testPath, evalText, branch, subject = "条件") => {
    const from = branch[0];
    const reasons = [];
    if (dynamic) reasons.push("函数里有 eval 或 with");
    let expr = null;
    try {
      expr = libExports$1.parseExpression(evalText);
    } catch {
      reasons.push(subject + "写法解析不了");
    }
    if (expr) {
      let impure = false;
      const names = /* @__PURE__ */ new Set();
      const walk2 = (n) => {
        if (libExports.isIdentifier(n)) {
          names.add(n.name);
          return;
        }
        if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) || libExports.isNullLiteral(n) || libExports.isBigIntLiteral(n)) return;
        if (libExports.isUnaryExpression(n) && n.operator !== "delete") return walk2(n.argument);
        if (libExports.isBinaryExpression(n) || libExports.isLogicalExpression(n)) {
          walk2(n.left);
          walk2(n.right);
          return;
        }
        if (libExports.isConditionalExpression(n)) {
          walk2(n.test);
          walk2(n.consequent);
          walk2(n.alternate);
          return;
        }
        if (libExports.isParenthesizedExpression(n)) return walk2(n.expression);
        if (libExports.isTemplateLiteral(n)) {
          n.expressions.forEach((e) => walk2(e));
          return;
        }
        impure = true;
      };
      walk2(expr);
      if (impure) reasons.push((subject === "条件" ? "条件里" : subject) + "有成员读取或调用，断点时的结果不一定等于当时");
      for (const name of names) {
        if (name === "undefined" || name === "NaN" || name === "Infinity") continue;
        const b = testPath.scope.getBinding(name);
        if (!b) {
          reasons.push(name + " 是全局变量");
          continue;
        }
        if (b.scope.path.isProgram()) {
          reasons.push(name + " 是脚本顶层变量（全局属性）");
          continue;
        }
        const own = b.scope.getFunctionParent() === fn.scope || b.scope.getFunctionParent()?.path === fn;
        if (b.constant) {
          if (own && (b.identifier.start ?? 0) > from) reasons.push(name + " 在分支之后才声明");
          continue;
        }
        if (!own) {
          reasons.push(name + " 在外层函数里被重新赋值过，别的函数可能改它");
          continue;
        }
        const captured = [...b.referencePaths, ...b.constantViolations].some((r) => r.getFunctionParent() !== fn);
        if (captured) {
          reasons.push(name + " 被嵌套函数引用，可能被改");
          continue;
        }
        if (b.kind === "param" && argsUsed) {
          reasons.push(name + " 是形参且函数用了 arguments");
          continue;
        }
        const changed = b.constantViolations.some((v) => v.node.start != null && v.node.end != null && (v.node.start >= from && v.node.start < pauseOffset || v.node.start <= branch[0] && v.node.end >= branch[1] && v.node.end <= pauseOffset));
        if (changed) reasons.push(name + " 在分支之后、断点之前被改过");
      }
    }
    return reasons;
  };
  const rootAndSegs = (p) => {
    const segs = [];
    let q = p;
    while (q.isMemberExpression() || q.isOptionalMemberExpression()) {
      const m = q.node;
      segs.unshift(!m.computed && libExports.isIdentifier(m.property) ? m.property.name : libExports.isStringLiteral(m.property) || libExports.isNumericLiteral(m.property) ? String(m.property.value) : null);
      q = q.get("object");
    }
    if (q.isThisExpression()) return { root: "this", segs };
    if (q.isIdentifier()) {
      const b = q.scope.getBinding(q.node.name);
      return { root: b ? b.identifier : "global:" + q.node.name, segs };
    }
    return null;
  };
  let fnWrites = null;
  const writesInFn = () => {
    if (fnWrites) return fnWrites;
    const out = [];
    const target = (p, at2) => {
      if (at2.start == null || at2.end == null) return;
      const span2 = { start: at2.start, end: at2.end };
      if (p.isArrayPattern() || p.isObjectPattern()) {
        for (const name of Object.keys(libExports.getBindingIdentifiers(p.node))) {
          const b = p.scope.getBinding(name);
          out.push({ ...span2, root: b ? b.identifier : "global:" + name, segs: [] });
        }
        return;
      }
      const r = rootAndSegs(p);
      if (r && (p.isIdentifier() || r.segs.length)) out.push({ ...span2, ...r });
    };
    fn.traverse({
      Function(q) {
        q.skip();
      },
      AssignmentExpression(q) {
        target(q.get("left"), q.node);
      },
      UpdateExpression(q) {
        target(q.get("argument"), q.node);
      },
      UnaryExpression(q) {
        if (q.node.operator === "delete") target(q.get("argument"), q.node);
      },
      VariableDeclarator(q) {
        if (q.node.init) target(q.get("id"), q.node);
      },
      // for…in / for…of 每一轮在进循环体之前写左边
      "ForInStatement|ForOfStatement"(q) {
        const l = q.get("left");
        target(l.isVariableDeclaration() ? l.get("declarations.0.id") : l, q.node.left);
      }
    });
    return fnWrites = out;
  };
  const mayChange = (w, r) => {
    if (w.length > r.length) return false;
    for (let i = 0; i < w.length; i++) {
      if (w[i] === null || r[i] === null) return true;
      if (w[i] !== r[i]) return false;
    }
    return true;
  };
  const overwrittenOf = (testPath, blocks, branch) => {
    const lo = testPath.node.end;
    if (lo == null) return void 0;
    const readVars = /* @__PURE__ */ new Set();
    const readMembers = [];
    const visit = (q) => {
      if (q.isIdentifier() && q.isReferencedIdentifier()) {
        const r = rootAndSegs(q);
        if (r) readVars.add(r.root);
      } else if (q.isMemberExpression() || q.isOptionalMemberExpression()) {
        const r = rootAndSegs(q);
        if (r) readMembers.push(r);
      }
    };
    visit(testPath);
    testPath.traverse({ Function(q) {
      q.skip();
    }, enter(q) {
      visit(q);
    } });
    const ranges = [blocks.consequent, blocks.alternate, blocks.right, ...(blocks.cases ?? []).map((c) => c.range)].filter((r) => !!r);
    let inBranch = false, writeBack = false, after = false;
    for (const w of writesInFn()) {
      if (w.end > pauseOffset) continue;
      const inside2 = ranges.some(([s, e]) => w.start >= s && w.end <= e);
      const encloses = !inside2 && w.start <= branch[0] && w.end >= branch[1];
      const later = !inside2 && !encloses && w.start >= lo;
      if (!inside2 && !encloses && !later) continue;
      const hit = w.segs.length === 0 ? readVars.has(w.root) : (inside2 || encloses) && readMembers.some((r) => r.root === w.root && mayChange(w.segs, r.segs));
      if (!hit) continue;
      if (inside2) inBranch = true;
      else if (encloses) writeBack = true;
      else after = true;
    }
    return inBranch ? "branch" : writeBack ? "self" : after ? "after" : void 0;
  };
  const add = (p, structuralTaken) => {
    const n = p.node;
    if (n.start == null) return;
    let kind;
    let testPath;
    const blocks = {};
    let operator;
    if (p.isIfStatement()) {
      kind = "if";
      testPath = p.get("test");
      blocks.consequent = range(p.node.consequent);
      blocks.alternate = range(p.node.alternate);
    } else if (p.isConditionalExpression()) {
      kind = "conditional";
      testPath = p.get("test");
      blocks.consequent = range(p.node.consequent);
      blocks.alternate = range(p.node.alternate);
    } else if (p.isLogicalExpression()) {
      kind = "logical";
      testPath = p.get("left");
      blocks.right = range(p.node.right);
      operator = p.node.operator;
    } else if (p.isSwitchStatement()) {
      kind = "switch";
      testPath = p.get("discriminant");
      blocks.cases = p.node.cases.map((c) => ({
        label: c.test ? clip$1(text(c.test), 20) : "default",
        test: c.test ? conditionTexts.get(keyOf$1(c)) ?? text(c.test) : null,
        range: [c.consequent[0]?.start ?? c.end, c.end],
        // 末尾不是 break / return / throw / continue 的 case 会贯穿到下一个 case（保守：其余写法都当作会贯穿）
        fallsThrough: !(c.consequent.length && ["BreakStatement", "ReturnStatement", "ThrowStatement", "ContinueStatement"].includes(c.consequent[c.consequent.length - 1].type) && !(libExports.isBreakStatement(c.consequent[c.consequent.length - 1]) && c.consequent[c.consequent.length - 1].label))
      }));
    } else return;
    const evalText = structuralTaken === void 0 ? conditionTexts.get(keyOf$1(n)) ?? text(testPath.node) : null;
    const whole = [n.start, n.end ?? n.start];
    const reasons = evalText ? stableSince(testPath, evalText, whole, kind === "logical" ? "左边" : "条件") : [];
    const overwritten = structuralTaken === void 0 ? overwrittenOf(testPath, blocks, whole) : void 0;
    let deciders;
    if (evalText && reasons.length) {
      let top = null;
      try {
        top = libExports$1.parseExpression(evalText);
      } catch {
        top = null;
      }
      while (top && libExports.isParenthesizedExpression(top)) top = top.expression;
      if (top && libExports.isLogicalExpression(top) && (top.operator === "&&" || top.operator === "||") && !(operator === "??" && top.operator === "&&")) {
        const op = top.operator;
        const parts = [];
        const flat = (e) => {
          if (libExports.isLogicalExpression(e) && e.operator === op) {
            flat(e.left);
            flat(e.right);
          } else parts.push(e);
        };
        flat(top);
        const texts = parts.map((x) => compact$1(x)).filter((x) => stableSince(testPath, x, whole).length === 0);
        if (texts.length) deciders = { op, texts };
      }
    }
    notes.push({
      kind,
      start: n.start,
      condition: clip$1(text(testPath.node)),
      vars: varsOf(testPath),
      certainty: structuralTaken !== void 0 ? "structural" : reasons.length ? "speculative" : "evaluable",
      taken: structuralTaken,
      evalText,
      reasons,
      blocks,
      operator,
      deciders,
      ...overwritten ? { overwritten } : {}
    });
  };
  for (let p = at; p && p !== fn; p = p.parentPath) {
    const parent = p.parentPath;
    if (!parent) break;
    if ((parent.isIfStatement() || parent.isConditionalExpression()) && (p.key === "consequent" || p.key === "alternate")) add(parent, p.key);
    else if (parent.isLogicalExpression() && p.key === "right") add(parent, "right");
    else if (parent.isSwitchCase() && p.listKey === "consequent") {
      const sw = parent.parentPath;
      if (sw?.isSwitchStatement()) add(sw, sw.node.cases.indexOf(parent.node));
    }
    if (p.listKey && typeof p.key === "number" && Array.isArray(parent.node[p.listKey])) {
      for (let i = 0; i < p.key; i++) {
        const sib = parent.get(p.listKey + "." + i);
        if (sib.node && sib.isStatement()) for (const b of branchesOf(sib)) add(b);
      }
    }
  }
  notes.sort((a, b) => a.start - b.start);
  return { status: "ok", fnStart: fn.node.start, fnEnd: fn.node.end, pauseOffset, notes };
}
function truthy(v) {
  if (v.type === "undefined" || v.subtype === "null" || v.type === "null") return false;
  if (v.type === "boolean") return v.value === true;
  if (v.type === "number") return v.unserializable ? !["NaN", "-0"].includes(v.unserializable) : v.value !== 0;
  if (v.type === "bigint") return v.unserializable !== "0n";
  if (v.type === "string") return v.value !== "";
  return true;
}
const nullish = (v) => v.type === "undefined" || v.subtype === "null" || v.type === "null";
function nature(op, v) {
  if (op === "??") return nullish(v) ? "" : "，不是 null / undefined";
  if (v.type === "boolean") return "";
  return truthy(v) ? "，是真值" : "，是假值";
}
function overwrittenText(note) {
  const [where, subject] = note.kind === "logical" ? [(note.operator ?? "&&") + " 右边", "左边"] : note.kind === "switch" ? ["case 里", "switch"] : ["分支里", "条件"];
  if (note.overwritten === "branch") return "这次走向不明（" + where + "会改写" + (note.kind === "switch" ? " switch " : subject) + "读的值，断点时读到的可能是改写后的）";
  if (note.overwritten === "self") return "这次走向不明（结果写回了" + subject + "读的地方，断点时读到的是写回之后的值）";
  return "这次走向不明（" + subject + (note.kind === "switch" ? " " : "") + "用到的变量在这之后、断点之前又被赋过值，断点时读到的不一定是当时的）";
}
function show(v) {
  if (v.unserializable) return v.unserializable;
  if (v.type === "string") return JSON.stringify(v.value);
  if (v.type === "undefined") return "undefined";
  if (v.subtype === "null" || v.type === "null") return "null";
  if (v.type === "object" || v.type === "function") return v.type;
  return String(v.value);
}
function decides(op, v) {
  return op === "&&" ? !truthy(v) : truthy(v);
}
function decideRoute(note, value, error, decider) {
  const shortCircuit = !!(decider && note.deciders && decides(note.deciders.op, decider.value) && !(note.kind === "logical" && note.operator === "??" && note.deciders.op === "&&"));
  if (shortCircuit && note.kind !== "logical") {
    const whole = { type: "boolean", value: note.deciders.op === "||" };
    const proven = { ...note, certainty: "evaluable", reasons: [], overwritten: void 0 };
    const d = decideRoute(proven, whole);
    const because = "（条件里的 " + clip$1(decider.text, 40) + " 在断点处为 " + show(decider.value) + "，整个 " + note.deciders.op + " 条件因此为 " + String(note.deciders.op === "||") + "；它用到的变量此后没变过）";
    return { text: d.text.replace(/（条件在断点处为 [^）]*）$/, "") + because, dim: d.dim };
  }
  if (!shortCircuit && note.overwritten && note.certainty !== "structural") return { text: overwrittenText(note), dim: [] };
  const b = note.blocks;
  const sure = note.certainty !== "speculative";
  const pre = note.certainty === "structural" ? "" : note.certainty === "evaluable" ? "" : "推测";
  const why = note.certainty === "evaluable" && value ? "（条件在断点处为 " + show(value) + "，条件里的变量此后没变过）" : note.certainty === "speculative" && value ? "（条件在断点处为 " + show(value) + "；" + note.reasons.slice(0, 2).join("；") + "）" : "";
  const dimIf = (r) => sure && r ? [r] : [];
  if (note.kind === "if" || note.kind === "conditional") {
    const words = note.kind === "if" ? ["走了 if", "走了 else", "没进 if 块"] : ["?: 走了前一项", "?: 走了后一项", ""];
    let cons;
    if (note.certainty === "structural") cons = note.taken === "consequent";
    else if (value) cons = truthy(value);
    else return { text: "这次走向不明（条件没法在断点处求值：" + (error ?? "未知") + "）", dim: [] };
    if (note.certainty === "structural") return { text: "断点在" + (cons ? note.kind === "if" ? " if 块" : "前一项" : note.kind === "if" ? " else 块" : "后一项") + "里：这次" + (cons ? words[0] : words[1]), dim: dimIf(cons ? b.alternate : b.consequent) };
    const word = cons ? words[0] : b.alternate ? words[1] : words[2];
    return { text: pre + word + why, dim: dimIf(cons ? b.alternate : b.consequent) };
  }
  if (note.kind === "logical") {
    const op = note.operator ?? "&&";
    if (note.certainty === "structural") return { text: "断点在 " + op + " 右边：这次求值了右边", dim: [] };
    let left;
    let basis;
    let certain = sure;
    if (shortCircuit) {
      const whole = note.deciders.op === "||";
      left = { type: "boolean", value: whole };
      certain = true;
      basis = "左边里的 " + clip$1(decider.text, 40) + " 在断点处为 " + show(decider.value) + "，整个左边因此为 " + String(whole) + "；它用到的变量此后没变过";
    } else if (value) {
      left = value;
      basis = "左边在断点处为 " + show(value) + nature(op, value) + (note.certainty === "evaluable" ? "，左边用到的变量此后没变过" : note.reasons.length ? "；" + note.reasons.slice(0, 2).join("；") : "");
    } else return { text: "这次走向不明（" + op + " 左边没法在断点处求值：" + (error ?? "未知") + "）", dim: [] };
    const right = op === "&&" ? truthy(left) : op === "||" ? !truthy(left) : nullish(left);
    return { text: (certain ? "" : "推测 ") + op + (right ? " 右边求值了" : " 右边没求值（短路）") + "：" + basis, dim: right || !certain || !b.right ? [] : [b.right] };
  }
  const cases = b.cases ?? [];
  let idx = -1;
  if (note.certainty === "structural" && typeof note.taken === "number") idx = note.taken;
  else if (value) {
    for (let i = 0; i < cases.length && idx < 0; i++) {
      const tx = cases[i].test;
      if (tx === null) continue;
      let lit = null;
      try {
        lit = libExports$1.parseExpression(tx);
      } catch {
        lit = null;
      }
      const lv = lit && (libExports.isStringLiteral(lit) || libExports.isNumericLiteral(lit) || libExports.isBooleanLiteral(lit)) ? lit.value : void 0;
      if (lv === void 0) return { text: "这次走向不明（case 的值不是字面量）", dim: [] };
      if (lv === value.value && typeof lv === value.type) idx = i;
    }
    if (idx < 0) idx = cases.findIndex((c) => c.test === null);
  } else return { text: "这次走向不明（switch 的值没法在断点处求值：" + (error ?? "未知") + "）", dim: [] };
  if (idx < 0) return { text: pre + "没有匹配的 case" + why, dim: dimIf(void 0) };
  let first = idx;
  if (note.certainty === "structural") while (first > 0 && cases[first - 1].fallsThrough) first--;
  const dim = sure ? cases.slice(0, first).map((c) => c.range) : [];
  return { text: note.certainty === "structural" ? "断点在 case " + cases[idx].label + " 里" : pre + "进入了 case " + cases[idx].label + why, dim };
}
const MAX_TEXT = 4e3;
const MAX_NODES = 5e4;
const compact = (n) => generate(n, { compact: true, comments: false }).code;
function parseSelection(text) {
  const s = text.trim().replace(/[;,]+$/, "").trim();
  if (!s || s.length > MAX_TEXT) return null;
  try {
    return libExports$1.parseExpression(s, { sourceType: "script", allowReturnOutsideFunction: true });
  } catch {
    return null;
  }
}
function findNode(ast, req, type, want) {
  let best = null;
  let bestD = Infinity;
  let budget = MAX_NODES;
  traverse$3(ast, {
    enter(p) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      if (n.end <= req.windowStart || n.start >= req.windowEnd) {
        p.skip();
        return;
      }
      if (--budget < 0) {
        p.stop();
        return;
      }
      if (n.type !== type || n.start < req.windowStart || n.end > req.windowEnd) return;
      if (compact(n) !== want) return;
      const d = Math.abs(n.start - req.approxStart);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
  });
  return best;
}
function scopeAt(ast, offset) {
  let found = null;
  traverse$3(ast, {
    enter(p) {
      const n = p.node;
      if (n.start == null || n.end == null || offset < n.start || offset >= n.end) {
        p.skip();
        return;
      }
      if (p.isScopable() || p.isProgram()) found = p;
    }
  });
  return found;
}
function planSelectionEval(ast, source, req, frames, decoded) {
  const expr = parseSelection(req.text);
  if (!expr) return { ok: false, reason: req.text.trim().length > MAX_TEXT ? "选中的太长了" : "选中的不是一个完整的表达式（例如少了括号，或选到了半个名字）" };
  if (libExports.isAssignmentExpression(expr) || libExports.isUpdateExpression(expr) || libExports.isUnaryExpression(expr) && expr.operator === "delete") {
    return { ok: false, reason: "选中的是赋值、自增或 delete，求值会改变页面状态，不求" };
  }
  const p = findNode(ast, req, expr.type, compact(expr));
  if (!p) return { ok: false, reason: "在原文里没找到选中的这段（请选中一个完整的表达式）" };
  const node = p.node;
  const start = node.start;
  const end = node.end;
  const ids = [];
  let usesThis = false;
  const visit = (q) => {
    if (q.isIdentifier() && (q.isReferencedIdentifier() || q === p && q.isBindingIdentifier())) ids.push(q);
    if (q.isThisExpression() || q.isIdentifier({ name: "arguments" })) usesThis = true;
  };
  visit(p);
  p.traverse({
    enter(q) {
      visit(q);
    },
    Function(q) {
      if (!q.isArrowFunctionExpression()) {
        q.traverse({ enter(r) {
          if (r.isIdentifier() && r.isReferencedIdentifier() && r.node.name !== "arguments") ids.push(r);
        } });
        q.skip();
      }
    }
  });
  const outer2 = ids.filter((q) => {
    const b = q.scope.getBinding(q.node.name);
    return !(b && b.scope.block.start >= start && b.scope.block.end <= end);
  });
  const allGlobal = !usesThis && outer2.every((q) => !q.scope.getBinding(q.node.name));
  const exprFn = p.getFunctionParent();
  let lastWhy = "";
  for (const f of frames) {
    if (f.offset === null) continue;
    const S = scopeAt(ast, f.offset);
    if (!S) continue;
    const bad = outer2.find((q) => S.scope.getBinding(q.node.name) !== q.scope.getBinding(q.node.name));
    if (bad) {
      lastWhy = invisibleWhy(bad, S, f.offset);
      continue;
    }
    const frameFn = S.isFunction() ? S : S.getFunctionParent();
    if (usesThis && (exprFn ? exprFn.node : null) !== (frameFn ? frameFn.node : null)) {
      lastWhy = "用到了 this / arguments，只能在它所在的函数正暂停时求值";
      continue;
    }
    return { ok: true, start, end, frameIndex: f.index, ...substitute(source, start, end, decoded) };
  }
  if (allGlobal && frames.length > 0) return { ok: true, start, end, frameIndex: frames[0].index, ...substitute(source, start, end, decoded) };
  if (!frames.some((f) => f.offset !== null)) return { ok: false, reason: "暂停的调用栈里没有这个脚本的帧（断点停在别的脚本里）" };
  return { ok: false, reason: lastWhy || "暂停的帧里看不到这段代码用到的变量" };
}
function fnName$2(fp) {
  if (!fp) return "顶层代码";
  const n = fp.node;
  if (n.id && libExports.isIdentifier(n.id)) return n.id.name;
  const par = fp.parentPath?.node;
  if (libExports.isVariableDeclarator(par) && libExports.isIdentifier(par.id)) return par.id.name;
  if ((libExports.isObjectProperty(par) || libExports.isObjectMethod(n)) && libExports.isIdentifier((par ?? n).key)) return (par ?? n).key.name;
  if (libExports.isAssignmentExpression(par) && libExports.isIdentifier(par.left)) return par.left.name;
  return "匿名函数";
}
function invisibleWhy(q, S, offset) {
  const name = q.node.name;
  const b = q.scope.getBinding(name);
  const head = "变量 " + name + " 在暂停的帧里看不到";
  if (!b) return head;
  const owner = b.scope.path;
  const ownerFn = owner.isFunction() ? owner : owner.getFunctionParent();
  const ownerName = fnName$2(ownerFn);
  const kind = b.kind === "param" ? "参数" : b.kind === "hoisted" ? "函数" : "局部变量";
  const pausedFn = fnName$2(S.isFunction() ? S : S.getFunctionParent());
  const other = S.scope.getBinding(name) ? "；断点处能看到的 " + name + " 是另一个同名变量（Sources 面板悬停显示的是它）" : "";
  const ob = owner.node;
  const running = ob.start != null && ob.end != null && offset >= ob.start && offset < ob.end;
  if (running) return head + "：它是 " + ownerName + " 的" + kind + "，被断点处的同名变量遮蔽" + other;
  return head + "：它是 " + ownerName + " 的" + kind + "，" + ownerName + " 此刻没在执行（断点停在 " + pausedFn + " 里），没有值" + other + "。要看它的值，在 " + ownerName + " 里下断点";
}
function substitute(source, start, end, decoded) {
  const inside2 = decoded.filter((d) => d.start >= start && d.end <= end).sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let at = start;
  let n = 0;
  for (const d of inside2) {
    if (d.start < at) continue;
    out += source.slice(at, d.start) + "(" + d.text + ")";
    at = d.end;
    n++;
  }
  out += source.slice(at, end);
  return { expression: "(" + out + ")", substituted: n };
}
const EXPORT_BUILTINS = /* @__PURE__ */ new Set([
  ...SANDBOX_SAFE_GLOBALS,
  "Date",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Symbol",
  "Promise",
  "Proxy",
  "Reflect",
  "BigInt",
  "Function",
  "EvalError",
  "ReferenceError",
  "URIError",
  "AggregateError",
  "Int8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "DataView",
  "TextEncoder",
  "TextDecoder",
  "URL",
  "URLSearchParams",
  "console",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone"
]);
const inside$1 = (n, outer2) => typeof n.start === "number" && typeof n.end === "number" && typeof outer2.start === "number" && typeof outer2.end === "number" && n.start >= outer2.start && n.end <= outer2.end;
function ownThis(fn) {
  const out = [];
  fn.traverse({
    ThisExpression(p) {
      out.push(p);
    },
    Function(p) {
      if (!p.isArrowFunctionExpression()) p.skip();
    }
  });
  return out;
}
function propKey(p) {
  if (p.computed) return libExports.isStringLiteral(p.key) ? p.key.value : null;
  if (libExports.isIdentifier(p.key)) return p.key.name;
  if (libExports.isStringLiteral(p.key)) return p.key.value;
  if (libExports.isNumericLiteral(p.key)) return String(p.key.value);
  return null;
}
function staticMember(ref) {
  const m = ref.parentPath;
  if (!m || !m.isMemberExpression() || m.node.object !== ref.node) return null;
  if (!m.node.computed && libExports.isIdentifier(m.node.property)) return m.node.property.name;
  if (m.node.computed && libExports.isStringLiteral(m.node.property)) return m.node.property.value;
  return null;
}
function findTarget(ast, at) {
  const hits = [];
  traverse$3(ast, {
    Function(p) {
      const n = p.node;
      if (typeof n.start === "number" && typeof n.end === "number" && at >= n.start && at <= n.end) hits.push(p);
    }
  });
  if (hits.length === 0) return { ok: false, message: "选中的位置不在任何函数里：在要导出的函数里面点右键" };
  for (let i = hits.length - 1; i >= 0; i--) {
    const fn = hits[i];
    const parent = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) return { fn, form: "declaration", name: fn.node.id.name };
    if (parent?.isVariableDeclarator() && libExports.isIdentifier(parent.node.id) && parent.node.init === fn.node) return { fn, form: "variable", name: parent.node.id.name };
    if (parent?.isAssignmentExpression() && parent.node.right === fn.node && libExports.isIdentifier(parent.node.left)) return { fn, form: "assignment", name: parent.node.left.name };
    if (fn.isFunctionExpression() && fn.node.id && !parent?.isObjectProperty()) return { fn, form: "variable", name: fn.node.id.name };
    const prop = fn.isObjectMethod() ? fn : parent?.isObjectProperty() && parent.node.value === fn.node ? parent : null;
    if (prop) {
      const key = propKey(prop.node);
      if (key === null || !libExports.isValidIdentifier(key)) continue;
      const obj = prop.parentPath;
      const decl = obj?.parentPath;
      const owner = obj?.isObjectExpression() && decl?.isVariableDeclarator() && libExports.isIdentifier(decl.node.id) && decl.node.init === obj.node ? decl : void 0;
      return { fn, form: "method", name: key, owner, key };
    }
    if (parent?.isAssignmentExpression() && parent.node.right === fn.node && libExports.isMemberExpression(parent.node.left)) {
      const key = !parent.node.left.computed && libExports.isIdentifier(parent.node.left.property) ? parent.node.left.property.name : libExports.isStringLiteral(parent.node.left.property) ? parent.node.left.property.value : null;
      if (key && libExports.isValidIdentifier(key)) return { fn, form: "method", name: key, key };
    }
  }
  return { ok: false, message: "选中位置所在的函数都没有名字（例如回调），导出后没法按名字调用：在有名字的函数（声明、赋给变量或对象成员的函数）里点右键" };
}
function isStrictAt(p, ast) {
  if (ast.program.sourceType === "module") return true;
  if ((ast.program.directives ?? []).some((d) => d.value.value === "use strict")) return true;
  return !!p.findParent((q) => q.isFunction() && libExports.isBlockStatement(q.node.body) && (q.node.body.directives ?? []).some((d) => d.value.value === "use strict"));
}
const MAX_PIECES = 400;
function planFunctionExport(code, at) {
  let ast;
  try {
    ast = parseCode(code);
  } catch (e) {
    return { ok: false, message: "还原后的代码解析失败：" + String(e?.message ?? e) };
  }
  const found = findTarget(ast, at);
  if ("ok" in found) return found;
  const { fn, form } = found;
  const usesThis = ownThis(fn).length > 0 && !fn.isArrowFunctionExpression();
  const targetBinding = form === "method" ? void 0 : (fn.parentPath?.scope ?? fn.scope).getBinding(found.name);
  const pieces = /* @__PURE__ */ new Map();
  const externals = /* @__PURE__ */ new Map();
  const queue = [];
  const objectOf = /* @__PURE__ */ new Map();
  const addExternal = (key, name, kind, declStart, ref) => {
    let ex = externals.get(key);
    if (!ex) {
      ex = { name, kind, declStart, uses: [] };
      externals.set(key, ex);
    }
    let path = name;
    let q = ref;
    for (let i = 0; i < 3; i++) {
      const m = q.parentPath;
      if (!m || !m.isMemberExpression() || m.node.object !== q.node) break;
      const k = !m.node.computed && libExports.isIdentifier(m.node.property) ? m.node.property.name : libExports.isStringLiteral(m.node.property) ? m.node.property.value : null;
      if (k === null) break;
      path += "." + k;
      q = m;
    }
    if (!ex.uses.includes(path) && ex.uses.length < 8) ex.uses.push(path);
  };
  const addObjectKey = (o, key) => {
    const props = o.path.node.init.properties;
    if (key === null) {
      if (o.whole) return;
      o.whole = true;
      for (const p of o.path.get("init").get("properties")) queue.push(p);
      return;
    }
    if (o.whole || o.keys.has(key)) return;
    const idx = props.findIndex((p) => !libExports.isSpreadElement(p) && propKey(p) === key);
    if (idx < 0) {
      addObjectKey(o, null);
      return;
    }
    o.keys.add(key);
    queue.push(o.path.get("init").get("properties")[idx]);
  };
  const useBinding = (b, ref) => {
    const bp = b.path;
    if (pieces.has(bp.node)) {
      const o = objectOf.get(b);
      if (o) addObjectKey(o, staticMember(ref));
      return;
    }
    if (b.kind === "hoisted" && bp.isFunctionDeclaration()) {
      pieces.set(bp.node, { kind: "decl", binding: b, path: bp });
      queue.push(bp);
      return;
    }
    if (bp.isClassDeclaration() && b.constantViolations.length === 0) {
      pieces.set(bp.node, { kind: "decl", binding: b, path: bp });
      queue.push(bp);
      return;
    }
    const decl = bp.isVariableDeclarator() ? bp : null;
    const loopHead = decl && decl.parentPath?.parentPath && (decl.parentPath.parentPath.isForInStatement() || decl.parentPath.parentPath.isForOfStatement() || decl.parentPath.parentPath.isForStatement() && decl.parentPath.parentPath.node.init === decl.parentPath.node);
    if (decl && libExports.isIdentifier(decl.node.id) && decl.node.init && b.constantViolations.length === 0 && !loopHead) {
      if (libExports.isObjectExpression(decl.node.init)) {
        const o = { kind: "object", binding: b, path: decl, keys: /* @__PURE__ */ new Set(), whole: false };
        pieces.set(bp.node, o);
        objectOf.set(b, o);
        addObjectKey(o, staticMember(ref));
        return;
      }
      const init2 = decl.get("init");
      const value = init2.isSequenceExpression() ? init2.get("expressions").slice(-1)[0] : init2;
      pieces.set(bp.node, { kind: "var", binding: b, path: decl, value });
      queue.push(value);
      return;
    }
    addExternal(b, b.identifier.name, "closure", b.identifier.start ?? -1, ref);
  };
  const scan = (root) => {
    const visit = (p, name) => {
      if (name === "arguments" && p.getFunctionParent() && !p.getFunctionParent().isArrowFunctionExpression()) return;
      if (name === "undefined" && !p.scope.getBinding(name)) return;
      const b = p.scope.getBinding(name);
      if (!b) {
        if (EXPORT_BUILTINS.has(name)) return;
        if (name === found.name && form === "assignment") return;
        addExternal(name, name, "global", -1, p);
        return;
      }
      if (inside$1(b.path.node, root.node) || b.path.node === root.node) return;
      if (b === targetBinding || b.path.node === fn.node || b.path.isVariableDeclarator() && b.path.node.init === fn.node) return;
      useBinding(b, p);
    };
    if (root.isIdentifier()) {
      visit(root, root.node.name);
      return;
    }
    root.traverse({
      ReferencedIdentifier(p) {
        if (p.isIdentifier()) visit(p, p.node.name);
      },
      AssignmentExpression(p) {
        if (libExports.isIdentifier(p.node.left)) visit(p.get("left"), p.node.left.name);
      },
      UpdateExpression(p) {
        if (libExports.isIdentifier(p.node.argument)) visit(p.get("argument"), p.node.argument.name);
      }
    });
    const prop = root.isObjectProperty() || root.isObjectMethod() ? root : null;
    const fnNode = prop ? prop.isObjectMethod() ? prop : prop.get("value") : null;
    if (prop && fnNode && fnNode.isFunction() && !fnNode.isArrowFunctionExpression()) {
      const decl = prop.parentPath?.parentPath;
      const o = decl ? [...objectOf.values()].find((x) => x.path.node === decl.node) : void 0;
      if (o) for (const th of ownThis(fnNode)) addObjectKey(o, staticMember(th));
    }
  };
  let thisArg = null;
  let callee = found.name;
  if (form === "method" && usesThis) {
    const owner = found.owner;
    if (!owner) return { ok: false, message: "方法 " + found.name + " 里用到了 this，但它所在的对象不是一个变量（例如直接写在调用参数里），导出后没法还原 this" };
    const b = owner.scope.getBinding(owner.node.id.name);
    if (!b || b.path.node !== owner.node || b.constantViolations.length > 0) return { ok: false, message: "方法 " + found.name + " 里用到了 this，它所在的对象会被重新赋值，导出后没法还原 this" };
    const o = { kind: "object", binding: b, path: owner, keys: /* @__PURE__ */ new Set(), whole: false };
    pieces.set(owner.node, o);
    objectOf.set(b, o);
    addObjectKey(o, found.key);
    thisArg = b.identifier.name;
    callee = thisArg + "." + found.key;
  } else {
    pieces.set(fn.node, { kind: "target", path: fn });
    queue.push(fn);
  }
  while (queue.length > 0) {
    if (pieces.size > MAX_PIECES) return { ok: false, message: "依赖的代码超过 " + MAX_PIECES + " 段，太大了，不适合单独导出（可以选更小的函数）" };
    scan(queue.shift());
  }
  const used = /* @__PURE__ */ new Set();
  traverse$3(ast, { Identifier(p) {
    used.add(p.node.name);
  } });
  const taken = /* @__PURE__ */ new Map();
  for (const ex of externals.values()) if (ex.kind === "global") taken.set(ex.name, "global");
  if (thisArg === null) taken.set(found.name, "target");
  const renamed = [];
  const fresh = (base) => {
    let i = 2;
    while (used.has(base + i) || taken.has(base + i)) i++;
    used.add(base + i);
    return base + i;
  };
  const owned = [];
  for (const pc of pieces.values()) if (pc.kind !== "target") owned.push({ binding: pc.binding, start: pc.binding.identifier.start ?? 0 });
  for (const [key, ex] of externals) if (ex.kind === "closure") owned.push({ binding: key, start: ex.declStart });
  owned.sort((a, b) => a.start - b.start);
  for (const o of owned) {
    const name = o.binding.identifier.name;
    const prev = taken.get(name);
    if (prev === void 0 || prev === o.binding) {
      taken.set(name, o.binding);
      continue;
    }
    const to = fresh(name);
    o.binding.scope.rename(name, to);
    taken.set(to, o.binding);
    renamed.push({ from: name, to });
    const ex = externals.get(o.binding);
    if (ex) ex.name = to;
    if (thisArg === name) {
      thisArg = to;
      callee = to + "." + found.key;
    }
  }
  const gen = (n) => generate(n, { comments: true, jsescOption: { minimal: true } }).code;
  const out = [];
  for (const pc of pieces.values()) {
    if (pc.kind === "decl") out.push({ name: pc.path.node.id.name, code: gen(pc.path.node), start: pc.path.node.start ?? 0 });
    else if (pc.kind === "var") {
      const kind = pc.path.parentPath.node.kind;
      const node = pc.value.node === pc.path.node.init ? pc.path.node : libExports.variableDeclarator(pc.path.node.id, pc.value.node);
      out.push({ name: pc.path.node.id.name, code: gen(libExports.variableDeclaration(kind, [node])), start: pc.path.node.start ?? 0 });
    } else if (pc.kind === "object") {
      const init2 = pc.path.node.init;
      const props = pc.whole ? init2.properties : init2.properties.filter((p) => !libExports.isSpreadElement(p) && pc.keys.has(propKey(p) ?? "\0"));
      const kind = pc.path.parentPath.node.kind;
      out.push({ name: pc.path.node.id.name, code: gen(libExports.variableDeclaration(kind, [libExports.variableDeclarator(pc.path.node.id, libExports.objectExpression(props))])), start: pc.path.node.start ?? 0 });
    } else {
      const n = pc.path.node;
      if (libExports.isFunctionDeclaration(n)) out.push({ name: found.name, code: gen(n), start: n.start ?? 0 });
      else {
        const expr = libExports.isObjectMethod(n) ? libExports.functionExpression(null, n.params, n.body, n.generator, n.async) : n;
        out.push({ name: found.name, code: gen(libExports.variableDeclaration("var", [libExports.variableDeclarator(libExports.identifier(found.name), expr)])), start: n.start ?? 0 });
      }
    }
  }
  out.sort((a, b) => a.start - b.start);
  return {
    ok: true,
    target: { label: form === "method" && thisArg ? callee : found.name, callee, thisArg, form, ...found.key ? { methodKey: found.key } : {}, start: fn.node.start ?? 0, end: fn.node.end ?? 0 },
    pieces: out,
    externals: [...externals.values()].sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "closure" ? -1 : 1),
    strict: isStrictAt(fn, ast),
    renamed
  };
}
const BYTES_KEY = "\0ob-bytes";
const TYPED_NAMES = ["ArrayBuffer", "Uint8Array", "Uint8ClampedArray", "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float32Array", "Float64Array"];
function valueCode(json) {
  if (json.indexOf("\\u0000ob-bytes") < 0) return json;
  const toCode = (v) => {
    if (Array.isArray(v)) return "[" + v.map(toCode).join(",") + "]";
    if (v && typeof v === "object") {
      const o = v;
      const tn = o[BYTES_KEY];
      if (typeof tn === "string" && TYPED_NAMES.includes(tn) && Array.isArray(o.v)) {
        const arr = "[" + o.v.map((x) => typeof x === "number" ? String(x) : "NaN").join(",") + "]";
        return tn === "ArrayBuffer" ? "new Uint8Array(" + arr + ").buffer" : "new " + tn + "(" + arr + ")";
      }
      return "{" + Object.entries(o).map(([k, x]) => JSON.stringify(k) + ":" + toCode(x)).join(",") + "}";
    }
    return JSON.stringify(v) ?? "undefined";
  };
  try {
    return toCode(JSON.parse(json));
  } catch {
    return json;
  }
}
function missingExternals(plan, values) {
  return plan.externals.filter((x) => !(x.name in values));
}
function exportFileName(plan) {
  return plan.target.label.replace(/[^\w$.-]+/g, "_") + ".js";
}
const CASES_VAR = "__obRecoverCases";
function buildExportFile(plan, values, cases, origin) {
  const L = [];
  const missing = missingExternals(plan, values);
  L.push("// OB-Recover 导出：" + plan.target.label);
  if (origin) L.push("// 来源：" + origin);
  if (plan.renamed.length) L.push("// 不同作用域里的同名变量放到同一层时改了名：" + plan.renamed.map((r) => r.from + " → " + r.to).join("、"));
  if (missing.length) {
    L.push("// 还不能单独运行：缺页面环境 " + missing.map((m) => m.uses.length && m.uses[0] !== m.name ? m.name + "（" + m.uses.join("、") + "）" : m.name).join("、") + "。");
    L.push("// 在 Node 里要先补上这些（或换成同功能的库），否则运行会报错。");
  }
  const withCases = cases.filter((c) => c.expected !== void 0);
  if (withCases.length) L.push("// 直接运行（node " + exportFileName(plan) + "）会用断点时读到的 " + withCases.length + " 组输入核对，结果与页面一致时打印 PASS。");
  else if (cases.length) L.push("// 断点时读到了输入，但没能在页面里算出结果（见文件末尾），运行时只打印导出的代码算出的值。");
  else L.push("// 没有断点时的输入：在这个函数里下断点，停下后再导出，插件会读输入、在页面里算出结果写进来。");
  if (plan.strict) L.push("'use strict';");
  L.push("");
  const vals = plan.externals.filter((x) => x.name in values);
  if (vals.length) {
    for (const x of vals) L.push("var " + x.name + " = " + valueCode(values[x.name]) + "; // 断点时页面里的值" + (x.kind === "global" ? "（页面全局）" : ""));
    L.push("");
  }
  for (const p of plan.pieces) {
    L.push(p.code);
    L.push("");
  }
  L.push("// 断点时读到的输入，以及页面里用同样的输入算出的结果");
  L.push("var " + CASES_VAR + " = [");
  for (const c of cases) L.push("  { args: " + valueCode(c.args) + (c.expected !== void 0 ? ", expected: " + valueCode(c.expected) : "") + " },");
  L.push("];");
  L.push("");
  const call = plan.target.callee + ".apply(" + (plan.target.thisArg ?? "undefined") + ", c.args)";
  L.push("if (typeof module !== 'undefined') module.exports = { " + JSON.stringify(plan.target.methodKey ?? plan.target.callee) + ": " + plan.target.callee + " };");
  L.push("if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {");
  L.push("  var failed = 0;");
  L.push("  var show = function (v) { return JSON.stringify(v, function (k, x) { var tg = Object.prototype.toString.call(x); if (tg === '[object ArrayBuffer]') x = new Uint8Array(x); else if (tg === '[object Array]' || !/Array\\]$/.test(tg)) return x; return { bytes: Array.prototype.slice.call(x) }; }); };");
  L.push("  " + CASES_VAR + ".forEach(function (c, i) {");
  L.push("    var got = " + call + ";");
  L.push("    if (!('expected' in c)) { console.log('#' + (i + 1) + ' ' + show(got)); return; }");
  L.push("    var same = show(got) === show(c.expected);");
  L.push("    if (!same) failed++;");
  L.push("    console.log((same ? 'PASS' : 'FAIL') + ' #' + (i + 1) + ' ' + show(got));");
  L.push("  });");
  L.push("  if (failed) process.exitCode = 1;");
  L.push("}");
  return L.join("\n") + "\n";
}
function buildExportCheck(plan, values, args) {
  const missing = missingExternals(plan, values).map((m) => m.name).filter((n) => libExports.isValidIdentifier(n));
  const body = [];
  if (plan.strict) body.push('"use strict";');
  const shadow = [.../* @__PURE__ */ new Set([...missing, "window", "self", "globalThis", "document", "navigator", "location", "top", "parent", "frames", "localStorage", "sessionStorage", "XMLHttpRequest", "fetch"])].filter((n) => !(n in values) && !plan.pieces.some((p) => p.name === n));
  body.push("var " + shadow.join(", ") + ";");
  for (const x of plan.externals) if (x.name in values) body.push("var " + x.name + " = " + valueCode(values[x.name]) + ";");
  for (const p of plan.pieces) body.push(p.code);
  body.push("var __ob_out = [], __ob_cases = [" + args.map(valueCode).join(",") + "];");
  body.push('function __ob_bytes(k, v) { var tg = Object.prototype.toString.call(v); if (tg === "[object ArrayBuffer]") v = new Uint8Array(v); else if (!' + JSON.stringify(Object.fromEntries(TYPED_NAMES.map((n) => ["[object " + n + "]", 1]))) + "[tg]) return v; var o = {}; o[" + JSON.stringify(BYTES_KEY) + "] = tg.slice(8, -1); o.v = Array.prototype.slice.call(v); return o; }");
  body.push("for (var __ob_i = 0; __ob_i < __ob_cases.length; __ob_i++) {");
  body.push("  try { var __ob_v = " + plan.target.callee + ".apply(" + (plan.target.thisArg ?? "undefined") + ", __ob_cases[__ob_i]); var __ob_j = JSON.stringify(__ob_v, __ob_bytes); __ob_out.push({ ok: true, value: __ob_j === undefined ? null : __ob_j }); }");
  body.push("  catch (__ob_e) { __ob_out.push({ ok: false, error: String(__ob_e && __ob_e.message || __ob_e) }); }");
  body.push("}");
  body.push("return JSON.stringify(__ob_out);");
  const fnText = "(function () {\n" + body.join("\n") + "\n})()";
  const inst = instrumentLoops(fnText);
  const head = "var __ob_guard = 0;\n";
  const rest = inst.startsWith(head) ? inst.slice(head.length) : inst;
  return "(function () { var __ob_guard = 0; return " + rest + "; })()";
}
function pageFunctionAt(ast, source, s, e) {
  let within = null;
  let around = null;
  traverse$3(ast, {
    Function(p) {
      const n2 = p.node;
      if (n2.start == null || n2.end == null) return;
      if (n2.start >= s && n2.end <= e) {
        if (!within || n2.start < within.node.start) within = p;
        return;
      }
      if (n2.start <= s && n2.end >= s) around = p;
    }
  });
  const fn = within ?? around;
  if (!fn) return null;
  const n = fn.node;
  const parent = fn.parentPath;
  const text = (x) => source.slice(x.start, x.end);
  let ref = null;
  let thisRef = "undefined";
  if (fn.isFunctionDeclaration() && n.id) ref = n.id.name;
  else if (parent?.isVariableDeclarator() && libExports.isIdentifier(parent.node.id) && parent.node.init === n) ref = parent.node.id.name;
  else if (parent?.isAssignmentExpression() && parent.node.right === n && libExports.isIdentifier(parent.node.left)) ref = parent.node.left.name;
  else if (parent?.isAssignmentExpression() && parent.node.right === n && libExports.isMemberExpression(parent.node.left)) {
    ref = text(parent.node.left);
    thisRef = text(parent.node.left.object);
  } else if (fn.isObjectMethod() || parent?.isObjectProperty() && parent.node.value === n) {
    const key = propKey(fn.isObjectMethod() ? n : parent.node);
    if (key !== null) {
      ref = "this[" + JSON.stringify(key) + "]";
      thisRef = "this";
    }
  } else if (fn.isFunctionExpression() && n.id) ref = n.id.name;
  let argsExpr = null;
  if (!fn.isArrowFunctionExpression()) argsExpr = "Array.prototype.slice.call(arguments)";
  else if (n.params.every((x) => libExports.isIdentifier(x))) argsExpr = "[" + n.params.map((x) => x.name).join(", ") + "]";
  return { start: n.start, end: n.end, ref, thisRef, argsExpr };
}
function offsetDirectlyIn(ast, start, end, offset) {
  if (offset < start || offset > end) return false;
  let nested = false;
  traverse$3(ast, {
    Function(p) {
      const n = p.node;
      if (n.start == null || n.end == null || nested) return;
      if (n.start > start && n.end <= end && offset >= n.start && offset <= n.end) {
        nested = true;
        p.stop();
      }
    }
  });
  return !nested;
}
function pageJsonExpression(expr) {
  return "JSON.stringify(" + expr + ', function (k, v) { if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("ob-not-data"); if (v && typeof v === "object") { var tn = ArrayBuffer.isView(v) ? v.constructor && v.constructor.name : v instanceof ArrayBuffer ? "ArrayBuffer" : null; if (tn && ' + JSON.stringify(Object.fromEntries(TYPED_NAMES.map((n) => [n, 1]))) + "[tn] === 1) { var o = {}; o[" + JSON.stringify(BYTES_KEY) + '] = tn; o.v = Array.prototype.slice.call(tn === "ArrayBuffer" ? new Uint8Array(v) : v); return o; } } if (v && typeof v === "object" && !Array.isArray(v)) { var p = Object.getPrototypeOf(v); if (p !== Object.prototype && p !== null) throw new Error("ob-not-data"); } return v; })';
}
const WHOLE = "(正文)";
function looksEncoded(v) {
  if (v.length < 24 || /\s/.test(v)) return false;
  if (/^https?:|^\/|\.(js|css|png|jpg|html?)$/i.test(v)) return false;
  const hex = /^[0-9a-f]+$/i.test(v) && v.length % 2 === 0;
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/.test(v) || /^[A-Za-z0-9_-]+={0,2}$/.test(v);
  if (!hex && !b64) return false;
  if (!hex && /^[A-Za-z_]+$/.test(v)) return false;
  if (!hex && !(/[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v))) return false;
  return true;
}
function classifyPayload(text) {
  const s = text.trim();
  if (!s) return { kind: "empty", encoded: [] };
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      const json = JSON.parse(s);
      const encoded = [];
      const walk2 = (v, path, depth) => {
        if (depth > 6 || encoded.length >= 20) return;
        if (typeof v === "string") {
          if (looksEncoded(v)) encoded.push({ path: path || WHOLE, value: v, guess: guessByShape(v) ?? "编码过的数据" });
          return;
        }
        if (Array.isArray(v)) {
          v.slice(0, 50).forEach((x, i) => walk2(x, path + "[" + i + "]", depth + 1));
          return;
        }
        if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk2(x, path ? path + "." + k : k, depth + 1);
      };
      walk2(json, "", 0);
      encoded.sort((a, b) => b.value.length - a.value.length);
      return { kind: "json", encoded };
    } catch {
    }
  }
  const unq = s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
  if (looksEncoded(unq)) return { kind: "encoded", encoded: [{ path: WHOLE, value: unq, guess: guessByShape(unq) ?? "编码过的数据" }] };
  return { kind: "text", encoded: [] };
}
function encodedBytes(input) {
  const v = input.trim();
  if (v.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(v)) return v.length / 2;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return Math.floor(v.replace(/=+$/, "").length * 3 / 4);
  return v.length;
}
function hasContent(json) {
  let seen = 0;
  const walk2 = (x, depth) => {
    if (++seen > 2e3 || depth > 12) return false;
    if (typeof x === "string") return x.trim().length > 0;
    if (typeof x === "number" || typeof x === "boolean") return true;
    if (Array.isArray(x)) return x.some((y) => walk2(y, depth + 1));
    if (x && typeof x === "object") return Object.values(x).some((y) => walk2(y, depth + 1));
    return false;
  };
  return walk2(json, 0);
}
function readablePlain(out, input) {
  if (typeof out !== "string" || !out || out === input) return { readable: false };
  const n = encodedBytes(input);
  if (n >= 256 && new TextEncoder().encode(out).length * 8 < n) return { readable: false };
  const s = out.trim();
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      const json = JSON.parse(s);
      if (json && typeof json === "object") {
        const items = Array.isArray(json) ? json : Object.keys(json).every((k, i) => k === String(i)) ? Object.values(json) : null;
        if (items && items.length >= 16 && items.every((x) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 255)) return { readable: false };
        return hasContent(json) ? { readable: true, json } : { readable: false };
      }
    } catch {
    }
  }
  let ok = 0;
  for (const ch of out) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c < 127 || c === 9 || c === 10 || c === 13 || c >= 19968 && c <= 40959 || c >= 12288 && c <= 12351 || c >= 65280 && c <= 65519) ok++;
  }
  const chars = [...out].length;
  return { readable: chars >= 4 && ok / chars >= 0.95 && !looksEncoded(out) };
}
const DECRYPT_NAME = /(de(crypt|cipher|code)|unseal|unpack|解密)/i;
const NOT_DECRYPT = /^(decodeURI|decodeURIComponent|decode_?uri|htmlDecode|decodeHtml|unescape)$/i;
const CIPHERS = /^(AES|DES|TripleDES|SM4|RC4|Rabbit|RabbitLegacy|Blowfish)$/;
function fnName$1(f) {
  const n = f.node;
  if (n.id && libExports.isIdentifier(n.id)) return { name: n.id.name, at: n.id.start };
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id)) return { name: p.node.id.name, at: p.node.id.start };
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (libExports.isIdentifier(l)) return { name: l.name, at: l.start };
    if (libExports.isMemberExpression(l) && !l.computed && libExports.isIdentifier(l.property)) return { name: l.property.name, at: l.property.start };
    if (libExports.isMemberExpression(l) && libExports.isStringLiteral(l.property)) return { name: l.property.value, at: l.property.start };
  }
  const key = f.isObjectMethod() ? n.key : p?.isObjectProperty() ? p.node.key : null;
  if (key && libExports.isIdentifier(key)) return { name: key.name, at: key.start ?? 0 };
  if (key && libExports.isStringLiteral(key)) return { name: key.value, at: key.start ?? 0 };
  return null;
}
function decryptCandidates(ast) {
  const out = /* @__PURE__ */ new Map();
  const add = (f, why, rank) => {
    const nm = fnName$1(f);
    if (!nm || f.node.params.length === 0 || f.node.start == null || f.node.end == null || NOT_DECRYPT.test(nm.name)) return;
    const had = out.get(f.node.start);
    if (!had || had.rank > rank) out.set(f.node.start, { label: nm.name, at: nm.at, start: f.node.start, end: f.node.end, why, rank, params: f.node.params.length });
  };
  const strong = (name) => /de(crypt|cipher)|解密/i.test(name) ? 0 : 2;
  const pub = publishedNames(ast);
  traverse$3(ast, {
    Function(p) {
      const nm = fnName$1(p);
      if (nm && DECRYPT_NAME.test(nm.name)) {
        add(p, "名字像解密函数", strong(nm.name));
        return;
      }
      const al = p.node.start != null ? (pub.get(p.node.start) ?? []).find((x) => DECRYPT_NAME.test(x) && !NOT_DECRYPT.test(x)) : void 0;
      if (al) add(p, "对外叫 " + al + "（名字像解密函数）", strong(al));
    },
    CallExpression(p) {
      const c = p.node.callee;
      if (!libExports.isMemberExpression(c) || c.computed || !libExports.isIdentifier(c.property, { name: "decrypt" })) return;
      const lib = libExports.isMemberExpression(c.object) && !c.object.computed && libExports.isIdentifier(c.object.property) && CIPHERS.test(c.object.property.name) ? c.object.property.name : null;
      for (let f = p.getFunctionParent(); f; f = f.parentPath?.getFunctionParent() ?? null) {
        if (fnName$1(f)) {
          add(f, lib ? "里面调用了 " + lib + ".decrypt" : "里面调用了 .decrypt(…)", 1);
          break;
        }
      }
    }
  });
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.start - b.start);
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", typeof text === "string" ? new TextEncoder().encode(text) : text);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function outsideRefFor(ast, source, s, e) {
  return outsideRefsFor(ast, source, [{ start: s, end: e }])[0].ref;
}
function outsideRefsFor(ast, source, items) {
  const fns = items.map(() => null);
  const nested = items.map(() => []);
  traverse$3(ast, {
    Function(p) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (n.start < it.start || n.end > it.end) continue;
        const cur = fns[i];
        if (!cur || n.start < cur.node.start) fns[i] = p;
        if (n.start > it.start && !nested[i].some((x) => n.start >= x.start && n.end <= x.end)) nested[i].push({ start: n.start, end: n.end });
      }
    }
  });
  return items.map((_, i) => ({ ref: fns[i] ? refOfFunction(fns[i], source) : null, nested: nested[i] }));
}
function refOfFunction(f, source) {
  const n = f.node;
  const text = (x) => source.slice(x.start, x.end);
  const p = f.parentPath;
  if (f.isFunctionDeclaration() && n.id) return n.id.name;
  if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id) && p.node.init === n) return p.node.id.name;
  if (p?.isAssignmentExpression() && p.node.right === n) return libExports.isIdentifier(p.node.left) || libExports.isMemberExpression(p.node.left) ? text(p.node.left) : null;
  const prop = f.isObjectMethod() ? f : p?.isObjectProperty() && p.node.value === n ? p : null;
  if (!prop) return null;
  const pn = prop.node;
  const key = !pn.computed && libExports.isIdentifier(pn.key) ? pn.key.name : libExports.isStringLiteral(pn.key) ? pn.key.value : null;
  if (key === null) return null;
  const obj = prop.parentPath;
  const holder = obj?.parentPath;
  let base = null;
  if (holder?.isVariableDeclarator() && libExports.isIdentifier(holder.node.id) && holder.node.init === obj.node) base = holder.node.id.name;
  else if (holder?.isAssignmentExpression() && holder.node.right === obj.node && (libExports.isIdentifier(holder.node.left) || libExports.isMemberExpression(holder.node.left))) base = text(holder.node.left);
  if (!base) return null;
  return libExports.isValidIdentifier(key) ? base + "." + key : base + "[" + JSON.stringify(key) + "]";
}
const CIPHER_NAME$1 = /^(AES|DES|TripleDES|DES3|SM4|sm4|RC4|RC4Drop|Rabbit|RabbitLegacy|Blowfish)$/;
const DECRYPT_CALL = /^(decrypt\w*|\w*Decrypt|decipher\w*|doDecrypt|privateDecrypt)$/;
const ENCRYPT_CALL = /^(encrypt\w*|\w*Encrypt|encipher\w*|doEncrypt)$/;
const MAX_READS = 48;
function fnLabel(f) {
  const n = f.node;
  if (n.id && libExports.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (libExports.isIdentifier(l)) return l.name;
    if (libExports.isMemberExpression(l) && !l.computed && libExports.isIdentifier(l.property)) return l.property.name;
  }
  const key = f.isObjectMethod() || f.isClassMethod() ? n.key : p?.isObjectProperty() ? p.node.key : null;
  if (key && libExports.isIdentifier(key)) return key.name;
  if (key && libExports.isStringLiteral(key)) return key.value;
  return "(匿名函数)";
}
function fnIdentity(f) {
  const n = f.node;
  let arity = 0;
  for (const p2 of f.node.params) {
    if (libExports.isAssignmentPattern(p2) || libExports.isRestElement(p2)) break;
    arity++;
  }
  const keyName2 = (k, computed) => !computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : libExports.isNumericLiteral(k) ? String(k.value) : null;
  if (n.id && libExports.isIdentifier(n.id)) return { arity, names: [n.id.name] };
  if (f.isObjectMethod() || f.isClassMethod()) {
    const k = keyName2(n.key, !!n.computed);
    return { arity, names: k === null ? [] : [n.kind === "get" || n.kind === "set" ? n.kind + " " + k : k] };
  }
  const p = f.parentPath;
  let name = "";
  if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id)) name = p.node.id.name;
  else if (p?.isAssignmentExpression() && p.node.right === n && libExports.isIdentifier(p.node.left)) name = p.node.left.name;
  else if (p?.isAssignmentPattern() && p.node.right === n && libExports.isIdentifier(p.node.left)) name = p.node.left.name;
  else if ((p?.isObjectProperty() || p?.isClassProperty()) && p.node.value === n) name = keyName2(p.node.key, !!p.node.computed);
  else if (p?.isExportDefaultDeclaration()) name = "default";
  return { arity, names: name === null ? [] : name === "" ? [""] : [name, ""] };
}
const inside = (b, f) => {
  const s = b.identifier.start ?? -1;
  return s >= f.start && s < f.end;
};
function fnParams(b) {
  const p = b.path;
  if (p.isFunctionDeclaration()) return p.node.params.length;
  if (p.isVariableDeclarator()) {
    const i = p.node.init;
    if (i && (libExports.isFunctionExpression(i) || libExports.isArrowFunctionExpression(i))) return i.params.length;
  }
  return -1;
}
function fnBodyPath(b) {
  const p = b.path;
  if (p.isFunctionDeclaration()) return p;
  if (p.isVariableDeclarator()) {
    const i = p.get("init");
    if (i.isFunctionExpression() || i.isArrowFunctionExpression()) return i;
  }
  return null;
}
function outerRefs(at, root) {
  const out = /* @__PURE__ */ new Map();
  const see = (p) => {
    if (!p.isReferencedIdentifier()) return;
    const b = p.scope.getBinding(p.node.name);
    if (b && !inside(b, root) && !out.has(p.node.name)) out.set(p.node.name, b);
  };
  if (at.isIdentifier()) see(at);
  at.traverse({ Identifier: see });
  return out;
}
function decryptSites(ast, kind = "decrypt") {
  const out = [];
  const CALL = kind === "encrypt" ? ENCRYPT_CALL : DECRYPT_CALL;
  const jsonFn = kind === "encrypt" ? "stringify" : "parse";
  const module = ast.program.sourceType === "module";
  traverse$3(ast, {
    CallExpression(p) {
      const c = p.node.callee;
      let name = null, cipher = null;
      if (libExports.isMemberExpression(c)) {
        name = !c.computed && libExports.isIdentifier(c.property) ? c.property.name : libExports.isStringLiteral(c.property) ? c.property.value : null;
        const o = c.object;
        const on = libExports.isMemberExpression(o) ? !o.computed && libExports.isIdentifier(o.property) ? o.property.name : libExports.isStringLiteral(o.property) ? o.property.value : null : libExports.isIdentifier(o) ? o.name : null;
        if (on && CIPHER_NAME$1.test(on)) cipher = on === "sm4" ? "SM4" : on === "DES3" ? "TripleDES" : on;
      } else if (libExports.isIdentifier(c)) name = c.name;
      if (!name || !CALL.test(name) || p.node.start == null || p.node.end == null) return;
      if (p.node.arguments.length === 0) return;
      const f = p.getFunctionParent();
      const fnNode = f?.node ?? null;
      const args = p.get("arguments").map((a) => {
        const names = [];
        let local = false;
        const see = (ip) => {
          if (!ip.isReferencedIdentifier()) return;
          const b = ip.scope.getBinding(ip.node.name);
          if (!b) return;
          const bs = b.identifier.start ?? -1;
          if (bs >= a.node.start && bs < a.node.end) return;
          if (fnNode && inside(b, fnNode)) {
            local = true;
            return;
          }
          if ((module || b.scope.block.type !== "Program" || b.kind !== "var" && b.kind !== "hoisted") && !names.includes(ip.node.name)) names.push(ip.node.name);
        };
        if (a.isIdentifier()) see(a);
        a.traverse({ Identifier: see, ThisExpression() {
          local = true;
        } });
        return { text: "", names, local, _s: a.node.start, _e: a.node.end };
      });
      const reads = [];
      if (f && fnNode) {
        const seen = /* @__PURE__ */ new Set();
        let layer = [{ at: f, root: fnNode }];
        for (let depth = 0; depth < 3 && layer.length && reads.length < MAX_READS; depth++) {
          const next = [];
          for (const { at, root } of layer) {
            for (const [nm, b] of outerRefs(at, root)) {
              if (seen.has(nm) || reads.length >= MAX_READS) continue;
              seen.add(nm);
              if (inside(b, fnNode)) continue;
              const params2 = fnParams(b);
              if (b.path.isClassDeclaration() || b.kind === "module") continue;
              const closure = module || b.scope.block.type !== "Program" || b.kind !== "var" && b.kind !== "hoisted";
              if (params2 <= 0) reads.push({ name: nm, kind: params2 === 0 ? "call0" : "data", closure });
              const body = fnBodyPath(b);
              if (body) next.push({ at: body, root: body.node });
            }
          }
          layer = next;
        }
      }
      const params = fnNode ? fnNode.params.length : 0;
      const outer2 = [];
      for (let q = f?.parentPath?.getFunctionParent() ?? null; q && outer2.length < 3; q = q.parentPath?.getFunctionParent() ?? null) {
        if (q.node.end - q.node.start <= 2e5) outer2.push({ start: q.node.start, end: q.node.end, ...fnIdentity(q) });
      }
      const first = p.node.arguments[0];
      const firstFromParam = !!fnNode && (libExports.isIdentifier(first) && fnNode.params.some((x) => libExports.isIdentifier(x, { name: first.name })) || libExports.isMemberExpression(first) && libExports.isIdentifier(first.object) && fnNode.params.some((x) => libExports.isIdentifier(x, { name: first.object.name })));
      let parses = false;
      f?.traverse({ CallExpression(q) {
        const cc = q.node.callee;
        if (libExports.isMemberExpression(cc) && libExports.isIdentifier(cc.object, { name: "JSON" }) && libExports.isIdentifier(cc.property, { name: jsonFn })) parses = true;
      } });
      const label = f ? fnLabel(f) : "";
      const score = (cipher ? 4 : 0) + (args.slice(1).some((a) => !a.local) ? 3 : 0) + (firstFromParam ? 1 : 0) + (parses ? 2 : 0) + (f && CALL.test(label) ? 1 : 0) - (args.length >= 3 && args.every((a) => a.local && a.names.length === 0) && !cipher ? 3 : 0);
      out.push({
        fn: fnNode && f ? { start: fnNode.start, end: fnNode.end, label, params, ...fnIdentity(f), outer: outer2 } : null,
        kind,
        start: p.node.start,
        end: p.node.end,
        callee: "",
        cipher,
        args,
        reads,
        score,
        _callee: [c.start, c.end]
      });
    }
  });
  return out.sort((a, b) => b.score - a.score || a.start - b.start);
}
function fnRangeAt(ast, start, end) {
  let best = null;
  let bestRatio = 0.8;
  traverse$3(ast, {
    Function(p) {
      const s = p.node.start, e = p.node.end;
      if (e <= start || s >= end) {
        if (s >= end) p.skip();
        return;
      }
      const overlap = Math.min(e, end) - Math.max(s, start);
      const ratio = overlap / (Math.max(e, end) - Math.min(s, start));
      if (ratio > bestRatio) {
        bestRatio = ratio;
        best = { start: s, end: e, ...fnIdentity(p) };
      }
    }
  });
  return best;
}
function withText(sites, code) {
  for (const s of sites) {
    if (s._callee) {
      s.callee = code.slice(s._callee[0], s._callee[1]).replace(/\s+/g, " ").slice(0, 80);
      delete s._callee;
    }
    for (const a of s.args) {
      if (a._s != null && a._e != null) {
        a.text = code.slice(a._s, a._e);
        delete a._s;
        delete a._e;
      }
    }
  }
  return sites;
}
function callOffsets(ast, re, max = 200) {
  const out = [];
  traverse$3(ast, {
    CallExpression(p) {
      if (out.length >= max) {
        p.stop();
        return;
      }
      const c = p.node.callee;
      const name = libExports.isIdentifier(c) ? c.name : libExports.isMemberExpression(c) ? !c.computed && libExports.isIdentifier(c.property) ? c.property.name : libExports.isStringLiteral(c.property) ? c.property.value : null : null;
      if (name && re.test(name) && p.node.start != null) out.push(p.node.start);
    }
  });
  return out;
}
function moduleRanges(ast, offsets) {
  const out = [];
  const left = new Set(offsets);
  if (!left.size) return out;
  traverse$3(ast, {
    Function(p) {
      const s = p.node.start, e = p.node.end;
      if (e - s > 2e5) return;
      const inside2 = [...left].filter((o) => o >= s && o < e);
      if (!inside2.length) {
        p.skip();
        return;
      }
      out.push({ start: s, end: e });
      for (const o of inside2) left.delete(o);
      const seen = /* @__PURE__ */ new Set();
      p.traverse({
        Identifier(ip) {
          if (seen.has(ip.node.name) || !ip.isReferencedIdentifier()) return;
          seen.add(ip.node.name);
          const b = ip.scope.getBinding(ip.node.name);
          const d = b?.path.node;
          if (b && b.scope.block.type === "Program" && d && d.start != null && d.end != null && d.end - d.start <= 2e4 && !(d.start >= s && d.end <= e)) out.push({ start: d.start, end: d.end });
        }
      });
      p.skip();
    }
  });
  for (const o of left) out.push({ start: Math.max(0, o - 5e3), end: o + 5e3 });
  return out;
}
function nearRanges(ast, sites) {
  const out = [];
  const want = new Set(sites.filter((s) => s.fn).map((s) => s.fn.start));
  const names = new Set(sites.flatMap((s) => s.reads.map((r) => r.name)));
  for (const s of sites) if (!s.fn) out.push({ start: Math.max(0, s.start - 5e3), end: s.end + 5e3 });
  traverse$3(ast, {
    Function(p) {
      if (!want.has(p.node.start)) return;
      let best = p.node;
      for (let f = p.parentPath?.getFunctionParent(); f; f = f.parentPath?.getFunctionParent() ?? null) {
        if (f.node.end - f.node.start <= 2e5) best = f.node;
      }
      out.push({ start: best.start, end: best.end });
      for (const nm of names) {
        const b = p.scope.getBinding(nm);
        const d = b?.path.node;
        if (d && d.start != null && d.end != null && d.end - d.start <= 2e4) out.push({ start: d.start, end: d.end });
      }
    }
  });
  return out;
}
function secretLiterals(ast, near, script, max = 8e3) {
  const out = [];
  const seen = /* @__PURE__ */ new Map();
  const isNear = (at) => near.some((r) => at >= r.start && at < r.end);
  let far = 0;
  const add = (text, at) => {
    if (text.length < 1 || text.length > 512) return;
    const n = isNear(at);
    const had = seen.get(text);
    if (had) {
      if (n && !had.near) {
        had.near = true;
        had.at = at;
      }
      return;
    }
    if (!n && (text.length < 4 || text.length > 256 || ++far > max)) return;
    const s = { from: "字面量 " + JSON.stringify(text.length > 48 ? text.slice(0, 48) + "…" : text), text, at, script, ...n ? { near: true } : {} };
    seen.set(text, s);
    out.push(s);
  };
  traverse$3(ast, {
    StringLiteral(p) {
      if (p.node.start != null) add(p.node.value, p.node.start);
    },
    TemplateLiteral(p) {
      if (p.node.expressions.length === 0 && p.node.quasis.length === 1 && p.node.start != null) add(p.node.quasis[0].value.cooked ?? "", p.node.start);
    },
    ArrayExpression(p) {
      const els = p.node.elements;
      if (![8, 12, 16, 24, 32].includes(els.length) || p.node.start == null) return;
      const bytes = [];
      for (const e of els) {
        if (!libExports.isNumericLiteral(e) || !Number.isInteger(e.value) || e.value < 0 || e.value > 255) return;
        bytes.push(e.value);
      }
      if (new Set(bytes).size < 4) return;
      out.push({ from: "字面量（" + bytes.length + " 个字节的数组）", bytes, at: p.node.start, script, ...isNear(p.node.start) ? { near: true } : {} });
    }
  });
  return out;
}
function closureProbes(site, secretsFn) {
  const out = [];
  const label = site.fn?.label ?? "";
  const wrap = (e) => "(" + secretsFn + ")(" + e + ")";
  site.args.forEach((a, i) => {
    if (i === 0 || a.local || !a.text || a.text.length > 400) return;
    out.push({ id: "arg:" + i, expression: wrap(a.text), names: a.names, what: (site.kind === "encrypt" ? "加密" : "解密") + "调用的第 " + (i + 1) + " 个参数 " + (a.text.length > 60 ? a.text.slice(0, 60) + "…" : a.text) });
  });
  for (const r of site.reads) {
    const e = r.kind === "call0" ? r.name + "()" : r.name;
    out.push({ id: (r.kind === "call0" ? "call:" : "var:") + r.name, expression: wrap(e), names: r.closure ? [r.name] : [], what: r.kind === "call0" ? e + " 的返回值（" + label + " 用到的函数）" : label + " 用到的外层变量 " + r.name });
  }
  return out;
}
const NL = String.fromCharCode(10);
const MAX_ROUTE_NOTES = 40;
const REQUEST_TIMEOUT_MS = 15e3;
const MAX_CALLSITE_OPTIONS = 200;
const MAX_BATCH_EVAL = 60;
const MAX_DEP_READS = 2e3;
const MAX_REST_READS = 1e5;
const YIELD_EVERY = 500;
const EVAL_SAMPLE = 12;
const yieldToUi = () => new Promise((r) => setTimeout(r, 0));
const MAX_SANDBOX_CROSS_CHECK = 300;
const MAX_RECORDS_SHOWN = 30;
const MAX_RECORDS_KEPT = 100;
function noopPanel() {
  return {
    handleResponse() {
    },
    onPaused() {
    },
    onResumed() {
    },
    onPageReset() {
    },
    onRecord() {
    },
    getCaptures: () => [],
    onScriptAnalyzed() {
    },
    decodeWithoutPause() {
    },
    rerun() {
    },
    clearRecords() {
    },
    evaluateSelection: async () => null,
    fullObject: async () => null,
    exportProbe: async () => null,
    checkHashVectors: async () => [],
    closureEval: async () => null,
    responseBody: async () => ({ error: "没有连接调试器" }),
    liveHtml: async () => ({ error: "没有连接调试器" }),
    tryDecrypt: async () => []
  };
}
function errText$1(e) {
  return e && e.message ? String(e.message) : String(e);
}
function fmt(v) {
  if (!v) return "—";
  if (v.type === "undefined") return "undefined";
  if (v.type === "null") return "null";
  if (v.type === "string") return JSON.stringify(v.value) + (v.truncated ? " …(已截断)" : "");
  if (v.unserializable) return v.unserializable;
  if (v.value !== void 0) return String(v.value);
  if (v.preview) return v.preview;
  const d = v.description ? String(v.description) : v.type;
  return d.length > 120 ? d.slice(0, 120) + "…" : d;
}
function fileOf(url, scriptId) {
  return url ? url.split("/").pop() || url : "script:" + scriptId;
}
function lineStartsOf(text) {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}
function initManualPanel(ctx) {
  const section = document.getElementById("man-section");
  const stateEl = document.getElementById("man-state");
  const btnRefresh = document.getElementById("btn-man-refresh");
  const btnClear = document.getElementById("btn-man-clear");
  const frameSel = document.getElementById("man-frame");
  const btnScopes = document.getElementById("btn-man-scopes");
  const callSiteSel = document.getElementById("man-callsite");
  const btnEval = document.getElementById("btn-man-eval");
  const btnEvalAll = document.getElementById("btn-man-eval-all");
  const autoBox = document.getElementById("man-auto");
  const advanced = document.getElementById("man-advanced");
  autoBox?.addEventListener("change", () => {
    if (advanced && !autoBox.checked) advanced.open = true;
  });
  const infoEl = document.getElementById("man-info");
  const scopesEl = document.getElementById("man-scopes");
  const resultEl = document.getElementById("man-result");
  const recordsEl = document.getElementById("man-records");
  if (!section || !btnRefresh || !frameSel || !btnScopes || !callSiteSel || !btnEval || !infoEl || !scopesEl || !resultEl || !recordsEl) {
    return noopPanel();
  }
  let paused = false;
  let busy = false;
  let frames = [];
  let choices = [];
  let seq = 0;
  let pending = null;
  let queue = Promise.resolve();
  const table = /* @__PURE__ */ new Map();
  const records = [];
  const astCache = /* @__PURE__ */ new Map();
  const cachePlans = /* @__PURE__ */ new Map();
  let autoRunning = false;
  let pauseGen = 0;
  let waitingAnalysis = null;
  let rerunPending = false;
  let doneGen = -1;
  let driving = false;
  let allChoices = [];
  function request(msg, responseType) {
    const run = () => new Promise((resolve, reject2) => {
      const port = ctx.getPort();
      if (!port) {
        reject2(new Error("与 Background 的连接已断开"));
        return;
      }
      const timer = window.setTimeout(() => {
        if (pending && pending.timer === timer) pending = null;
        reject2(new Error("等待 Background 响应超时（" + responseType + "）"));
      }, REQUEST_TIMEOUT_MS);
      pending = {
        type: responseType,
        timer,
        resolve: (m) => {
          window.clearTimeout(timer);
          resolve(m);
        }
      };
      try {
        port.postMessage(Object.assign({ tabId: ctx.tabId }, msg));
      } catch (e) {
        window.clearTimeout(timer);
        pending = null;
        reject2(e);
      }
    });
    const p = queue.then(run, run);
    queue = p.catch(() => void 0);
    return p;
  }
  function handleResponse(msg) {
    if (!pending || pending.type !== msg.type) return;
    const p = pending;
    pending = null;
    p.resolve(msg);
  }
  async function evalInFrame(frame, expression, full = false) {
    const contextId = frame.contextId;
    if (typeof contextId === "number") {
      const g2 = await request({ type: "manual-capture-evaluate-global", contextId, expression, ...full ? { full: true } : {} }, "manual-capture-evaluate-global-response");
      return g2 && g2.data || { success: false, error: "Background 没有返回结果" };
    }
    const r = await request({ type: "manual-capture-evaluate", frameIndex: frame.index, pauseId: frame.pauseId, expression, ...full ? { full: true } : {} }, "manual-capture-evaluate-response");
    return r && r.data || { success: false, error: "Background 没有返回结果" };
  }
  async function probeBinding(frame, script, probeExpr) {
    const r = await evalInFrame(frame, probeExpr);
    if (r.success || !r.sideEffectBlocked || typeof script.source !== "string") return r;
    const name = /\)\(([A-Za-z_$][\w$]*)\)$/.exec(probeExpr)?.[1];
    if (!name) return r;
    const f = await evalInFrame(frame, name);
    if (!f.success || !f.functionLocation) return r;
    const fp = fingerprintAtFunctionLocation({ scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn }, f.functionLocation);
    return fp ? { success: true, result: { type: "string", value: fp } } : r;
  }
  async function identityOf(frame, script, plan, perPause) {
    if (!plan.runtimeIdentity || typeof script.source !== "string") return void 0;
    const name = plan.expression.slice(0, plan.expression.indexOf("("));
    const k = "identity|" + name;
    let r = perPause?.get(k);
    if (!r) {
      r = await evalInFrame(frame, name);
      perPause?.set(k, r);
    }
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const problem = runtimeIdentityProblem(vs, plan, r && r.success ? r.functionLocation : null);
    return problem && r && !r.success && r.error ? problem + "（" + String(r.error).slice(0, 80) + "）" : problem;
  }
  function setResult(text) {
    resultEl.textContent = text;
    resultEl.hidden = text === "";
  }
  function setInfo(text) {
    infoEl.textContent = text;
  }
  function renderState() {
    if (!stateEl) return;
    stateEl.textContent = paused ? "已暂停" : "运行中";
    stateEl.className = "rt-value rt-badge " + (paused ? "paused" : "running");
  }
  function updateControls() {
    const haveFrames = frames.length > 0;
    frameSel.disabled = !haveFrames || busy;
    btnScopes.disabled = !haveFrames || busy;
    callSiteSel.disabled = choices.length === 0 || busy;
    btnEval.disabled = !haveFrames || choices.length === 0 || busy;
    if (btnEvalAll) btnEvalAll.disabled = !haveFrames || !choices.some((c) => c.rank === 0) || busy;
    btnRefresh.disabled = busy;
  }
  function selectedFrame() {
    return frames[Number(frameSel.value)];
  }
  function astOf2(script) {
    const key = script.scriptId + ":" + (script.source ? script.source.length : 0);
    let ast = astCache.get(key);
    if (!ast) {
      ast = parseCode(script.source);
      astCache.set(key, ast);
    }
    return ast;
  }
  const siteCache = /* @__PURE__ */ new Map();
  function sitesOf(script, cand, ast, vs) {
    const ck = script.scriptId + ":" + script.source.length + ":" + cand.location.start;
    let cached = siteCache.get(ck);
    if (!cached) {
      let entry;
      try {
        const plan = computeCapturePlan(script.source, cand.location.start, ast);
        if (plan.supported && plan.entry) entry = plan.entry;
      } catch {
        entry = void 0;
      }
      cached = { entry, sites: entry ? collectDecoderCallSites(vs, entry) : [] };
      siteCache.set(ck, cached);
    }
    return cached;
  }
  const PLAN_TIMEOUT_MS = 6e4;
  let planWorker = null;
  let planWorkerBroken = false;
  let planReqId = 0;
  const planPending = /* @__PURE__ */ new Map();
  function offThread(req) {
    if (planWorkerBroken || typeof Worker === "undefined") return Promise.resolve(null);
    try {
      if (!planWorker) {
        const w2 = new Worker(new URL(
          /* @vite-ignore */
          "/assets/decoder-analysis.worker-DT22-QYe.js",
          import.meta.url
        ), { type: "module" });
        w2.onmessage = (ev) => {
          const d = ev.data;
          const done = planPending.get(d?.id);
          if (!done) return;
          planPending.delete(d.id);
          done(d.ok ? d.result : null);
        };
        w2.onerror = () => {
          planWorkerBroken = true;
          for (const done of [...planPending.values()]) done(null);
          planPending.clear();
          try {
            w2.terminate();
          } catch {
          }
          planWorker = null;
        };
        planWorker = w2;
      }
      const id = ++planReqId;
      const w = planWorker;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (planPending.delete(id)) resolve(null);
        }, PLAN_TIMEOUT_MS);
        planPending.set(id, (r) => {
          clearTimeout(timer);
          resolve(r);
        });
        w.postMessage({ id, ...req });
      });
    } catch {
      planWorkerBroken = true;
      return Promise.resolve(null);
    }
  }
  async function planSandboxOffThread(source, rootName, at) {
    const r = await offThread({ op: "sandbox-plan", source, rootName, ...typeof at === "number" ? { at } : {} });
    return r && typeof r === "object" && typeof r.ok === "boolean" ? r : planSandboxProgram(source, rootName, at);
  }
  async function sitesOfOffThread(script, cand, ast, vs) {
    const ck = script.scriptId + ":" + script.source.length + ":" + cand.location.start;
    const hit = siteCache.get(ck);
    if (hit) return hit;
    const r = await offThread({ op: "call-sites", script: vs, ownerStart: cand.location.start });
    if (r && Array.isArray(r.sites)) {
      const cached = siteCache.get(ck) ?? { entry: r.entry, sites: r.sites };
      siteCache.set(ck, cached);
      return cached;
    }
    return sitesOf(script, cand, ast(), vs);
  }
  let callSiteSeq = 0;
  async function renderCallSites() {
    const mySeq = ++callSiteSeq;
    callSiteSel.textContent = "";
    choices = [];
    allChoices = [];
    const frame = selectedFrame();
    if (!frame) {
      updateControls();
      return;
    }
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source) {
      if (paused && frame.index === 0) waitingAnalysis = { scriptId: frame.scriptId, gen: pauseGen };
      setInfo("帧所在脚本 " + frame.scriptId + " 的源码还没取到" + (paused ? "：取到并分析完成后自动解码当前断点，不用继续运行。" : "，无法静态定位调用点。"));
      updateControls();
      return;
    }
    if (ctx.isRetired(script.scriptId)) {
      setInfo("脚本 " + script.scriptId + " 已过期（页面已刷新），不能用于手动求值。");
      updateControls();
      return;
    }
    const res = script.discoveryResult;
    if (!res || !res.analyzed) {
      const failed = script.analysisError;
      if (paused && ctx.prioritizeAnalysis?.(script.scriptId)) {
        waitingAnalysis = { scriptId: script.scriptId, gen: pauseGen };
        setInfo("脚本 " + script.scriptId + " 的静态分析" + (failed ? "之前没完成（" + failed + "），已重新" : "还没完成，已") + "排到最前面；分析完成后自动解码当前断点，不用继续运行。");
      } else {
        setInfo("脚本 " + script.scriptId + " 还没有可用的静态分析结果" + (failed ? "（分析失败：" + failed + "）" : "") + "。");
      }
      updateControls();
      return;
    }
    const min = ctx.getMinConfidence();
    const cands = res.candidates.filter((c) => !!c.name && (c.confidence === "high" || min === "medium" && c.confidence === "medium"));
    if (cands.length === 0) {
      setInfo("该脚本没有满足当前门槛（" + min + "）的候选解码函数。门槛在设置 → 手动断点里切换，默认只用高可信度。");
      updateControls();
      return;
    }
    let ast;
    try {
      ast = astOf2(script);
    } catch (e) {
      setInfo("脚本源码解析失败：" + errText$1(e));
      updateControls();
      return;
    }
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const seenCall = /* @__PURE__ */ new Set();
    const raw = [];
    let sliceStart = performance.now();
    for (const cand of cands) {
      if (performance.now() - sliceStart > 30) {
        await yieldToUi();
        if (mySeq !== callSiteSeq) return;
        sliceStart = performance.now();
      }
      const cached = sitesOf(script, cand, ast, vs);
      const entry = cached.entry;
      if (!entry) continue;
      const ranked = rankCallSitesForPause(vs, cached.sites, frame.location);
      for (const cs of ranked) {
        const k = cs.call.lineNumber + ":" + cs.call.columnNumber;
        if (seenCall.has(k)) continue;
        seenCall.add(k);
        raw.push({
          cand,
          entry,
          call: cs.call,
          callText: cs.callText,
          rank: cs.rank,
          start: cs.start,
          distance: cs.distance,
          ...cs.runtimeIdentity ? { runtimeIdentity: cs.runtimeIdentity } : {},
          label: (cs.rank === 0 ? "★ " : "") + "L" + (cs.call.lineNumber + 1) + ":" + (cs.call.columnNumber + 1) + "  " + cs.callText.slice(0, 80) + (cs.via === "direct" ? "" : "  （别名）") + (cs.runtimeIdentity ? "  （断点处核对绑定）" : "")
        });
      }
    }
    raw.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
    allChoices = raw;
    choices = raw.slice(0, MAX_CALLSITE_OPTIONS);
    choices.forEach((c, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = c.label;
      callSiteSel.appendChild(o);
    });
    const inFn = raw.filter((c) => c.rank === 0).length;
    const rtCheck = raw.filter((c) => c.runtimeIdentity).length;
    setInfo(raw.length === 0 ? "该脚本里没有能证明指向候选解码函数、且实参全是字面量的调用点。" : "共 " + raw.length + " 个可求值的调用点（含别名调用），其中 " + inFn + " 个在暂停所在的函数里（★）" + (raw.length > choices.length ? "；列出离暂停位置最近的 " + choices.length + " 个" : "") + "。" + (rtCheck ? "脚本里有读不出内容的 eval，其中 " + rtCheck + " 个调用点要先在断点处核对解码函数此刻的定义位置，对上了才取值。" : ""));
    updateControls();
  }
  async function renderFrames() {
    frameSel.textContent = "";
    frames.forEach((f) => {
      const o = document.createElement("option");
      o.value = String(f.index);
      o.textContent = "#" + f.index + " " + f.functionName + " @ " + fileOf(f.scriptUrl, f.scriptId) + ":" + (f.location.lineNumber + 1) + ":" + (f.location.columnNumber + 1);
      frameSel.appendChild(o);
    });
    await renderCallSites();
    updateControls();
  }
  function renderRecords() {
    recordsEl.textContent = "";
    for (const r of records.slice(0, MAX_RECORDS_SHOWN)) {
      const row = document.createElement("div");
      row.className = "decoder-info-row";
      const strong = document.createElement("strong");
      strong.textContent = new Date(r.timestamp).toLocaleTimeString();
      const span2 = document.createElement("span");
      span2.textContent = r.functionName + " @ " + fileOf(r.scriptUrl, r.scriptId) + ":" + (r.location.lineNumber + 1) + ":" + (r.location.columnNumber + 1) + "  栈深 " + r.stackDepth;
      row.append(strong, span2);
      recordsEl.appendChild(row);
    }
  }
  async function refresh(quiet) {
    try {
      const r = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
      const d = r && r.data;
      if (!d || !d.success) throw new Error(d && d.error || "读取调用栈失败");
      frames = d.frames;
      paused = true;
      renderState();
      await renderFrames();
      if (!quiet) setResult("");
    } catch (e) {
      frames = [];
      choices = [];
      void renderFrames();
      if (quiet) {
        setInfo("收到暂停，但没有保存到调用栈：" + errText$1(e));
      } else {
        setResult("读取调用栈失败：" + errText$1(e));
      }
    }
  }
  async function showScopes() {
    const frame = selectedFrame();
    if (!frame) {
      setResult("请先读取暂停调用栈并选择一帧。");
      return;
    }
    try {
      const r = await request({ type: "manual-capture-get-scopes", frameIndex: frame.index }, "manual-capture-scopes-response");
      const d = r && r.data;
      if (!d || !d.success) throw new Error(d && d.error || "读取作用域失败");
      const lines = ["帧 #" + frame.index + " " + d.functionName + " 的作用域（只读；页面传来的值按文本显示）"];
      for (const s of d.scopes) {
        lines.push("[" + s.type + (s.name ? " " + s.name : "") + "]" + (s.skipped ? "  " + s.skipped : ""));
        for (const [k, v] of Object.entries(s.variables)) lines.push("  " + k + " = " + fmt(v));
        if (s.truncated) lines.push("  …变量过多，已截断");
      }
      scopesEl.textContent = lines.join(NL);
      scopesEl.hidden = false;
    } catch (e) {
      setResult("读取作用域失败：" + errText$1(e));
    }
  }
  async function evalChoice(frame, script, choice, perPause) {
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const plan = planManualCapture(vs, choice.entry, choice.cand.name, choice.call);
    if (!plan.ok) return { ok: false, line: "❌ " + choice.callText + "：" + plan.code + "：" + plan.message };
    const identity = await identityOf(frame, script, plan, perPause);
    if (typeof identity === "string") {
      const why = plan.runtimeIdentity.reason + "；断点处核对：" + identity;
      return { ok: false, identity: why, line: "❌ " + plan.callText + "：identity-mismatch：" + why };
    }
    const probe = await probeBinding(frame, script, plan.bindingProbe);
    const evaluated = await evalInFrame(frame, plan.expression);
    const built = buildManualCapture(plan, probe, evaluated, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + ++seq, timestamp: Date.now() }, identity);
    if (!built.ok) {
      if (built.blocked) {
        table.set(built.blocked.key, built.blocked);
        ctx.log("warn", "手动求值被 V8 拒绝（可能有副作用），已记为证据不足：" + plan.expression);
        return { ok: false, blocked: true, line: "⛔ " + plan.callText + "：证据不足（V8 拒绝了可能有副作用的求值；jsjiami 第一次解码某个字符串时会写缓存，这种情况读不到）" };
      }
      return { ok: false, line: "❌ " + plan.callText + "：" + built.code + "：" + built.message };
    }
    table.set(built.capture.key, built.capture);
    ctx.log("info", "手动求值已加入验证：" + plan.callText + " → " + fmt(built.capture.returnValue));
    return { ok: true, line: "✅ " + plan.callText + " → " + fmt(built.capture.returnValue) + (plan.via === "direct" ? "" : "  （按 " + plan.expression + " 求值）") };
  }
  function pausedContext() {
    if (!paused || frames.length === 0) {
      setResult("当前没有处于暂停状态的调用栈。请先在 Sources 里自己设置断点并触发，再点“读取暂停调用栈”。");
      return null;
    }
    const frame = selectedFrame();
    if (!frame) {
      setResult("请选择调用栈帧。");
      return null;
    }
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source) {
      setResult("帧所在脚本没有源码，不能求值。");
      return null;
    }
    return { frame, script };
  }
  async function evalSelected() {
    if (busy) return;
    const pc = pausedContext();
    if (!pc) return;
    const choice = choices[Number(callSiteSel.value)];
    if (!choice) {
      setResult("请选择调用点。");
      return;
    }
    busy = true;
    updateControls();
    try {
      const r = await evalChoice(pc.frame, pc.script, choice);
      setResult([
        r.line,
        r.ok ? "已加入验证（手动求值，只算 1 次观测）。这是在暂停时重新执行一次调用，不是读取原调用当时的返回值；能否替换由验证和替换前检查决定。" : "未加入验证。"
      ].join(NL));
    } catch (e) {
      setResult("❌ 求值出错：" + errText$1(e));
    } finally {
      busy = false;
      updateControls();
      void drive();
    }
  }
  async function readFromCache(frame, script, choice, perPause, quiet = false, rootFirst = false) {
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const ek = script.scriptId + ":" + choice.entry.lineNumber + ":" + choice.entry.columnNumber;
    if (!cachePlans.has(ek)) cachePlans.set(ek, cacheReadPlanFor(vs, choice.entry));
    const cp = cachePlans.get(ek);
    if (!cp) return null;
    const plan = planManualCapture(vs, choice.entry, choice.cand.name, choice.call);
    if (!plan.ok) return { ok: false, line: "❌ " + choice.callText + "：" + plan.code + "：" + plan.message };
    const callee = plan.callText.slice(0, plan.callText.indexOf("("));
    const r = cp.recipe;
    const read = async (name) => {
      const k = name + "|" + r.cacheName;
      if (!perPause.has(k)) {
        const resp = await request({ type: "manual-capture-read-cache", frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: name, cacheName: r.cacheName, arrayName: r.e && r.e.kind === "array" ? r.e.arrayName : void 0, arrayIndex: r.e && r.e.kind === "array" ? r.e.index : void 0 }, "manual-capture-read-cache-response");
        perPause.set(k, resp && resp.data || { success: false, error: "Background 没有返回结果" });
      }
      return { name, res: perPause.get(k) };
    };
    const root = plan.expression.slice(0, plan.expression.indexOf("("));
    let got = await read(rootFirst ? root : callee);
    if (!got.res.success) got = await read(rootFirst ? callee : root);
    if (!got.res.success) return { ok: false, line: "❌ " + plan.callText + "：读不到解码函数的缓存（" + got.res.error + "）" };
    const key = cacheKeyFor(r, plan.args, got.res.element ?? null);
    if (key === null) return { ok: false, line: "❌ " + plan.callText + "：算不出缓存键" };
    const value = got.res.entries ? got.res.entries[key] : void 0;
    if (typeof value !== "string") return { ok: false, waiting: true, line: "⏳ " + plan.callText + "：缓存里还没有这组实参的值（本页还没解码过它），保留原调用" };
    const pk = "probe|" + got.name;
    if (!perPause.has(pk)) perPause.set(pk, await probeBinding(frame, script, bindingProbeFor(got.name)));
    const probe = perPause.get(pk);
    const identity = await identityOf(frame, script, plan, perPause);
    const built = buildManualCapture(plan, probe, { success: true, result: { type: "string", value } }, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + ++seq, timestamp: Date.now() }, identity);
    if (!built.ok) return { ok: false, line: "❌ " + plan.callText + "：" + built.code + "：" + built.message, ...built.code === "identity-mismatch" || built.code === "identity-unchecked" ? { identity: built.message } : {} };
    built.capture.manualSource = "cache-read";
    table.set(built.capture.key, built.capture);
    if (!quiet) ctx.log("info", "断点暂停后从解码函数缓存读到：" + plan.callText + " → " + fmt(built.capture.returnValue));
    return { ok: true, line: "✅ " + plan.callText + " → " + fmt(built.capture.returnValue) + "（从 " + got.name + " 的缓存读取，未执行页面代码）" };
  }
  async function evalEvidence(frame, script, perPause, trusted) {
    if (!script.source) return { list: [], line: null };
    let calls;
    try {
      calls = listEvalDecoderCalls(astOf2(script));
    } catch {
      return { list: [], line: null };
    }
    if (calls.length === 0) return { list: [], line: null };
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const list2 = [];
    const missing = [];
    const recipeOf = /* @__PURE__ */ new Map();
    for (const call of calls) {
      if (!recipeOf.has(call.fn)) {
        let recipe = null;
        for (const c of allChoices) {
          const pl = planManualCapture(vs, c.entry, c.cand.name, c.call);
          if (!pl.ok || !pl.expression.startsWith(call.fn + "(")) continue;
          const ek = script.scriptId + ":" + c.entry.lineNumber + ":" + c.entry.columnNumber;
          if (!cachePlans.has(ek)) cachePlans.set(ek, cacheReadPlanFor(vs, c.entry));
          recipe = cachePlans.get(ek)?.recipe ?? null;
          break;
        }
        recipeOf.set(call.fn, recipe);
      }
      const r = recipeOf.get(call.fn);
      if (!r) {
        missing.push(call);
        continue;
      }
      const k = call.fn + "|" + r.cacheName;
      if (!perPause.has(k)) {
        const resp = await request({ type: "manual-capture-read-cache", frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: call.fn, cacheName: r.cacheName, arrayName: r.e && r.e.kind === "array" ? r.e.arrayName : void 0, arrayIndex: r.e && r.e.kind === "array" ? r.e.index : void 0 }, "manual-capture-read-cache-response");
        perPause.set(k, resp && resp.data || { success: false });
      }
      const res = perPause.get(k);
      const args = call.args.map((a) => ({ type: a === null ? "null" : typeof a, value: a }));
      const key = res && res.success ? cacheKeyFor(r, args, res.element ?? null) : null;
      const v = key !== null && res.entries ? res.entries[key] : void 0;
      if (typeof v === "string") list2.push({ fn: call.fn, args: call.args, value: v, source: "cache" });
      else missing.push(call);
    }
    let fromSandbox = 0;
    const byFn = /* @__PURE__ */ new Map();
    for (const m of missing) {
      if (!trusted.has(m.fn)) continue;
      if (!byFn.has(m.fn)) byFn.set(m.fn, []);
      byFn.get(m.fn).push(m);
    }
    for (const [fn, ms] of byFn) {
      try {
        const res = await ctx.sandboxDecode(buildSandboxEval(trusted.get(fn), ms.map((m) => m.expr)));
        ms.forEach((m, i) => {
          const v = res.values[i];
          if (typeof v === "string" || typeof v === "number") {
            list2.push({ fn, args: m.args, value: v, source: "sandbox" });
            fromSandbox++;
          }
        });
      } catch {
      }
    }
    const fromCache = list2.length - fromSandbox;
    return { list: list2, line: "eval 字符串里的解码调用：" + calls.length + " 个，" + fromCache + " 个从页面缓存读出" + (fromSandbox ? "，" + fromSandbox + " 个来自已核对的沙箱" : "") + (calls.length - list2.length ? "，" + (calls.length - list2.length) + " 个没有值" : "") + "（显示在右栏 eval 后面的注释里）" };
  }
  const sandboxPlans = /* @__PURE__ */ new Map();
  const pagePlans = /* @__PURE__ */ new Map();
  const evidenceRecipes = /* @__PURE__ */ new Map();
  const initialHashes = /* @__PURE__ */ new Map();
  async function readPageInputs(frame, pp, perPause) {
    const key = "pagein|" + pp.arrayFn + "|" + pp.vars.join(",");
    if (perPause.has(key)) return perPause.get(key);
    const done = (v) => {
      perPause.set(key, v);
      return v;
    };
    const expr = pageArrayExpression(pp.arrayFn);
    const num = (r) => r && r.success && r.result && r.result.type === "number" && typeof r.result.value === "number" ? r.result.value : null;
    const lenR = await evalInFrame(frame, "(function(s){return s===null?-1:s.length})(" + expr + ")");
    const total = num(lenR);
    if (total === null || total < 0) return done("断点处读不到字符串数组 " + pp.arrayFn + "()" + (lenR && lenR.error ? "（" + String(lenR.error).slice(0, 80) + "）" : "（不是全由字符串组成的数组）"));
    if (total > 4e6) return done("字符串数组太大（" + total + " 个字符）");
    const CHUNK = 1900;
    let json = "";
    for (let i = 0; i < total; i += CHUNK) {
      const r = await evalInFrame(frame, "(function(s){return s.slice(" + i + "," + (i + CHUNK) + ")})(" + expr + ")");
      if (!r || !r.success || !r.result || r.result.type !== "string" || r.result.truncated) return done("分段读取字符串数组失败（第 " + (i / CHUNK + 1) + " 段）");
      json += String(r.result.value);
    }
    let arr;
    try {
      arr = JSON.parse(json);
    } catch {
      return done("读到的字符串数组无法解析");
    }
    const countR = await evalInFrame(frame, pp.arrayFn + "().length");
    if (json.length !== total || !Array.isArray(arr) || arr.length !== num(countR) || !arr.every((x) => typeof x === "string")) return done("读到的字符串数组与页面的长度不一致");
    const values = {};
    for (const v of pp.vars) {
      const r = await evalInFrame(frame, pageVarExpression(v));
      const j = r && r.success && r.result && r.result.type === "string" ? String(r.result.value) : null;
      if (!j) return done("断点处读不到变量 " + v + "（或它不是有限数字、字符串、布尔值、null）");
      const o = JSON.parse(j);
      values[v] = o.t === "undefined" ? void 0 : o.v;
    }
    return done(bindPageInputs(pp, arr, values));
  }
  async function cacheEvidence(frame, script, entry, rootName, perPause) {
    if (typeof frame.contextId === "number") return null;
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const ek = script.scriptId + ":" + entry.lineNumber + ":" + entry.columnNumber;
    if (!evidenceRecipes.has(ek)) evidenceRecipes.set(ek, cacheEvidenceRecipeFor(vs, entry));
    const r = evidenceRecipes.get(ek);
    if (!r) return null;
    const k = "evidence|" + rootName + "|" + r.cacheName;
    if (!perPause.has(k)) {
      const resp = await request({ type: "manual-capture-read-cache", frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: rootName, cacheName: r.cacheName, arrayName: r.e && r.e.kind === "array" ? r.e.arrayName : void 0, arrayIndex: r.e && r.e.kind === "array" ? r.e.index : void 0 }, "manual-capture-read-cache-response");
      perPause.set(k, resp && resp.data || { success: false });
    }
    const res = perPause.get(k);
    if (!res || !res.success || !res.entries) return null;
    return { recipe: r, entries: res.entries, element: res.element ?? null };
  }
  async function sandboxFill(frame, script, waiting, perPause, trusted) {
    if (!ctx.sandboxDecode || waiting.length === 0 || !script.source) return { ok: 0, lines: [] };
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const groups = /* @__PURE__ */ new Map();
    for (const c of waiting) {
      const k = c.entry.lineNumber + ":" + c.entry.columnNumber;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    const lines = [];
    let total = 0;
    for (const list2 of groups.values()) {
      const plans = [];
      for (let k = 0; k < list2.length; k++) {
        const pl = planManualCapture(vs, list2[k].entry, list2[k].cand.name, list2[k].call);
        if (pl.ok) plans.push(pl);
        if (k % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
      }
      if (plans.length === 0) continue;
      const rootName = plans[0].expression.slice(0, plans[0].expression.indexOf("("));
      const same2 = plans.filter((p) => p.expression.startsWith(rootName + "("));
      const fl0 = plans[0].functionLocation;
      const lineStarts2 = lineStartsOf(script.source);
      const at = (lineStarts2[fl0.lineNumber - (script.startLine ?? 0)] ?? 0) + (fl0.lineNumber === (script.startLine ?? 0) ? fl0.columnNumber - (script.startColumn ?? 0) : fl0.columnNumber);
      const pk = script.scriptId + ":" + script.source.length + ":" + rootName + ":" + at;
      if (!sandboxPlans.has(pk)) {
        const planNow = typeof frame.contextId === "number" ? await planSandboxOffThread(script.source, rootName, at) : planSandboxProgram(script.source, rootName, at);
        if (!sandboxPlans.has(pk)) sandboxPlans.set(pk, planNow);
      }
      const planned = sandboxPlans.get(pk);
      let resolved = planned;
      if (!planned.ok && planned.code === "unsafe-global") {
        const ppk = "page|" + pk;
        if (!pagePlans.has(ppk)) pagePlans.set(ppk, planSandboxFromPage(script.source, rootName, at));
        const pp = pagePlans.get(ppk);
        if (pp.ok) {
          const bound = await readPageInputs(frame, pp, perPause);
          if (typeof bound === "string") {
            lines.push("沙箱预解码没有运行（" + rootName + "）：" + planned.message + "；改用页面此刻的字符串数组也不行：" + bound);
            continue;
          }
          resolved = bound;
        }
      }
      if (!resolved.ok) {
        lines.push("沙箱预解码没有运行（" + rootName + "）：" + resolved.message);
        continue;
      }
      const prog = resolved;
      const inSetup = (c) => prog.statements.some((s) => c.start >= s.start && c.start < s.end);
      const business = new Set(list2.filter((c) => !inSetup(c)));
      const skippedSetup = list2.length - business.size;
      const bizAt = /* @__PURE__ */ new Set();
      for (const c of business) bizAt.add(c.call.lineNumber + ":" + c.call.columnNumber);
      const sameBiz = same2.filter((p) => bizAt.has(p.callLocation.lineNumber + ":" + p.callLocation.columnNumber));
      same2.length = 0;
      for (const x of sameBiz) same2.push(x);
      if (same2.length === 0) {
        if (skippedSetup) lines.push("沙箱预解码（" + rootName + "）：" + skippedSetup + " 个未执行的调用在解码代码本身里（例如旋转数组），不补");
        continue;
      }
      const fl = plans[0].functionLocation;
      const lit = (v) => v.type === "string" ? JSON.stringify(v.value) : v.type === "number" && typeof v.value === "number" && Number.isFinite(v.value) ? String(v.value) : null;
      const runtime = Array.from(table.values()).filter((c) => c.origin === "manual" && (c.manualSource === "cache-read" || c.manualSource === void 0) && c.captureStatus === "success" && c.scriptId === script.scriptId && c.functionLocation.lineNumber === fl.lineNumber && c.functionLocation.columnNumber === fl.columnNumber).slice(0, MAX_SANDBOX_CROSS_CHECK);
      const crossExprs = [];
      const crossRuntime = [];
      for (const c of runtime) {
        const parts = c.arguments.map(lit);
        if (parts.some((x) => x === null) || !c.returnValue) continue;
        const expr = rootName + "(" + parts.join(", ") + ")";
        if (crossExprs.includes(expr)) continue;
        crossExprs.push(expr);
        crossRuntime.push(c.returnValue);
      }
      let res;
      try {
        res = await ctx.sandboxDecode(buildSandboxCheck(prog, [...crossExprs, ...same2.map((p) => p.expression)]));
      } catch (e) {
        lines.push("沙箱预解码出错（" + rootName + "）：" + errText$1(e) + "。这些调用保留原样");
        continue;
      }
      const cc = crossCheckSandbox(crossExprs.map((expression, i) => ({ expression, sandbox: res.values[i], runtime: crossRuntime[i] })));
      const orderDep = res.orderDependent ?? 0;
      let trustBy = null;
      let rotating = null;
      let cacheMatched = 0;
      let stateNote = "";
      if (cc.mismatched === 0 && orderDep === 0) {
        if (cc.trusted) trustBy = "runtime";
        else if (prog.stateExpr && typeof res.state === "string") {
          const sk = "state|" + rootName + "|" + prog.stateExpr;
          if (!perPause.has(sk)) perPause.set(sk, await evalInFrame(frame, stateDigestExpression(prog.stateExpr)));
          const ps = perPause.get(sk);
          const pageState = ps && ps.success && ps.result && ps.result.type === "string" ? String(ps.result.value) : null;
          if (pageState !== null && pageState === res.state) trustBy = "state";
          else if (pageState !== null && typeof res.hashes === "string") {
            const hk = "hashes|" + rootName + "|" + prog.stateExpr;
            if (!perPause.has(hk)) perPause.set(hk, await evalInFrame(frame, stateHashesExpression(prog.stateExpr), true));
            const ph = perPause.get(hk);
            const text = ph && ph.success && ph.result && ph.result.type === "string" ? ph.result.full ? JSON.parse(ph.result.full) : ph.result.truncated ? null : String(ph.result.value) : null;
            const ik = "initial|" + script.scriptId + "|" + prog.stateExpr;
            if (!initialHashes.has(ik)) initialHashes.set(ik, typeof script.source === "string" ? initialArrayHashes(script.source, prog.stateExpr) : null);
            const initial = initialHashes.get(ik) ?? null;
            rotating = typeof text === "string" && initial ? rotationProgress(initial, res.hashes.split(","), text.split(",")) : null;
            if (rotating) trustBy = "rotating";
          }
          if (!trustBy) stateNote = pageState === null ? "；断点处读不到页面的字符串数组 " + prog.stateExpr + "（" + (ps && ps.error ? String(ps.error).slice(0, 80) : "不是全由字符串组成的数组") + "）" : "；页面的字符串数组 " + prog.stateExpr + " 与沙箱旋转后的不同（页面 " + pageState + "，沙箱 " + res.state + "）";
        } else if (prog.pageInputs) stateNote = "；用的是页面此刻的字符串数组" + (prog.pageInputs.vars.length ? "和变量 " + prog.pageInputs.vars.join("、") : "") + "，只能靠运行时值核对";
        else if (!prog.stateExpr) stateNote = "；也找不到可与页面比对的字符串数组";
      }
      if (!trustBy && cc.mismatched === 0 && orderDep === 0) {
        const ev = await cacheEvidence(frame, script, list2[0].entry, rootName, perPause);
        if (ev) {
          const pairs = [];
          same2.forEach((p, i) => {
            const key = cacheKeyFor(ev.recipe, p.args, ev.element);
            const v = key === null ? void 0 : ev.entries[key];
            if (typeof v === "string") pairs.push({ expression: p.expression, sandbox: res.values[crossExprs.length + i], runtime: { type: "string", value: v } });
          });
          const cc2 = crossCheckSandbox(pairs);
          if (cc2.mismatched > 0) {
            lines.push("沙箱预解码不可信（" + rootName + "）：与页面缓存里已解码的值核对，" + cc2.mismatched + " 个不一致（例如 " + cc2.samples.map((s) => s.expression + " 沙箱 " + JSON.stringify(s.sandbox) + "、页面缓存 " + JSON.stringify(s.runtime)).join("；") + "），沙箱值全部作废");
            continue;
          }
          if (cc2.trusted) {
            trustBy = "cache";
            cacheMatched = cc2.matched;
          } else stateNote += "；页面缓存里能对上的已解码值只有 " + cc2.matched + " 个";
        }
      }
      if (!trustBy) {
        lines.push(cc.mismatched > 0 ? "沙箱预解码不可信（" + rootName + "）：与运行时值核对，" + cc.mismatched + " 个不一致（例如 " + cc.samples.map((s) => s.expression + " 沙箱 " + JSON.stringify(s.sandbox) + "、页面 " + JSON.stringify(s.runtime)).join("；") + "），沙箱值全部作废" : orderDep > 0 ? "沙箱预解码不可信（" + rootName + "）：同样的调用按不同顺序算出的值不同（" + orderDep + " 个），解码函数有内部状态，沙箱值全部作废" : "沙箱预解码没有采用（" + rootName + "）：可用于核对的运行时值只有 " + cc.matched + " 个（至少要 " + MIN_CROSS_CHECK + " 个）" + stateNote);
        continue;
      }
      const needId = same2.find((p) => p.runtimeIdentity);
      const identity = needId ? await identityOf(frame, script, needId, perPause) : void 0;
      if (typeof identity === "string") {
        lines.push("沙箱预解码没有采用（" + rootName + "）：" + needId.runtimeIdentity.reason + "；断点处核对：" + identity);
        continue;
      }
      trusted.set(rootName, prog);
      const probeKey = "probe|" + rootName;
      if (!perPause.has(probeKey)) perPause.set(probeKey, await probeBinding(frame, script, bindingProbeFor(rootName)));
      const probe = perPause.get(probeKey);
      let filled = 0;
      same2.forEach((plan, i) => {
        const v = res.values[crossExprs.length + i];
        if (typeof v !== "string" && typeof v !== "number") return;
        const built = buildManualCapture(plan, probe, { success: true, result: { type: typeof v, value: v } }, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + ++seq, timestamp: Date.now() }, plan.runtimeIdentity ? identity : void 0);
        if (!built.ok) return;
        built.capture.manualSource = "sandbox";
        built.capture.sandboxCrossChecked = cc.matched;
        built.capture.sandboxTrust = trustBy;
        table.set(built.capture.key, built.capture);
        filled++;
      });
      total += filled;
      const how = trustBy === "cache" ? "与页面缓存里 " + cacheMatched + " 个已解码的值核对一致（缓存键按解码函数的形状推出，缓存值只用来核对）" + (prog.pageInputs ? "（解码函数用页面此刻的字符串数组 " + prog.pageInputs.arrayLength + " 项" + (prog.pageInputs.vars.length ? "、变量 " + prog.pageInputs.vars.join("、") : "") + "）" : "") : trustBy === "state" ? "页面此刻的字符串数组与沙箱旋转后的完全相同（" + String(res.state).split(":")[0] + " 项），正序倒序算出的值相同" : trustBy === "rotating" && rotating ? "断点停在旋转字符串数组的过程中（页面已转 " + rotating.done + " 格，原文数组共要转 " + rotating.total + " 格）：页面此刻的数组与沙箱旋转后的是同一组字符串、只差还没转完的 " + (rotating.total - rotating.done) + " 格，正序倒序算出的值相同；值是旋转结束后页面会算出的" : "与 " + cc.matched + " 个运行时值核对一致" + (prog.pageInputs ? "（解码函数用页面此刻的字符串数组 " + prog.pageInputs.arrayLength + " 项" + (prog.pageInputs.vars.length ? "、变量 " + prog.pageInputs.vars.join("、") : "") + "）" : "");
      lines.push("沙箱预解码（" + rootName + "）：" + how + "，补出 " + filled + " 个调用（" + res.ms + "ms，右栏用虚线标出）" + (skippedSetup ? "；解码代码本身里的 " + skippedSetup + " 个不补（例如旋转数组时每一圈返回不同的值）" : ""));
      if (filled > 0) ctx.log("info", "沙箱预解码：" + how + "，补出 " + filled + " 个调用");
    }
    return { ok: total, lines };
  }
  async function autoAnalyze(gen) {
    if (autoRunning || busy || autoBox && !autoBox.checked) return;
    if (globalTask) {
      try {
        await globalTask;
      } catch {
      }
    }
    const pc = pausedContextQuiet();
    if (!pc) return;
    const live = () => gen === pauseGen && paused;
    let cut = false;
    const targets = choices.filter((c) => c.rank === 0).slice(0, MAX_BATCH_EVAL);
    const vsAll = { scriptId: pc.script.scriptId, source: pc.script.source, url: pc.script.url, startLine: pc.script.startLine, startColumn: pc.script.startColumn };
    const objRanges = objectLiteralRangesForPause(vsAll, pc.frame.location);
    const deps = objRanges.length === 0 ? [] : allChoices.filter((c) => c.rank !== 0 && objRanges.some((o) => c.start >= o.start && c.start < o.end)).slice(0, MAX_DEP_READS);
    const depSet = new Set(deps);
    const targetSet = new Set(targets);
    const rest = allChoices.filter((c) => !targetSet.has(c) && !depSet.has(c)).slice(0, MAX_REST_READS);
    if (targets.length === 0 && deps.length === 0 && rest.length === 0) {
      void (async () => {
        const line = ctx.setPauseValues ? await recordPauseValues2(pc.frame, pc.script).catch(() => null) : null;
        if (line) ctx.log("info", line);
        if (live() && !pc.script.url && ctx.showPausedScript) await ctx.showPausedScript(pc.script.scriptId).catch(() => void 0);
        const br = live() && ctx.showBranches ? await recordBranches(pc.frame, pc.script).catch(() => []) : [];
        if (br.length && live()) setResult(br.join(NL));
      })();
      return;
    }
    autoRunning = true;
    busy = true;
    updateControls();
    const lines = [];
    let ok = 0;
    const t0 = performance.now();
    const perPause = /* @__PURE__ */ new Map();
    const waiting = [];
    let pvLine = null;
    let brLines = [];
    try {
      if (live() && ctx.setPauseValues) {
        try {
          pvLine = await recordPauseValues2(pc.frame, pc.script);
        } catch {
          pvLine = null;
        }
      }
      const sampled = /* @__PURE__ */ new Map();
      const deferred = [];
      let blockedToSandbox = 0;
      const idFail = { n: 0, why: "" };
      const noteIdentity = (r) => {
        if (r.ok || !r.identity) return false;
        idFail.n++;
        idFail.why = r.identity;
        return true;
      };
      for (const c of targets) {
        if (!live()) {
          cut = true;
          break;
        }
        const viaCache = await readFromCache(pc.frame, pc.script, c, perPause);
        if (viaCache && viaCache.waiting) waiting.push(c);
        if (!viaCache) {
          const ek = c.entry.lineNumber + ":" + c.entry.columnNumber;
          const n = sampled.get(ek) ?? 0;
          if (n >= EVAL_SAMPLE) {
            deferred.push(c);
            waiting.push(c);
            continue;
          }
          sampled.set(ek, n + 1);
        }
        const r = viaCache ?? await evalChoice(pc.frame, pc.script, c, perPause);
        if (r.ok) ok++;
        if (!viaCache && !r.ok && r.blocked) {
          waiting.push(c);
          blockedToSandbox++;
        } else if (!noteIdentity(r)) lines.push(r.line);
        setResult("断点命中，正在自动分析当前函数：" + (lines.length + blockedToSandbox + idFail.n) + " / " + targets.length + " …");
      }
      if (blockedToSandbox > 0) lines.push("⛔ 当前函数里 " + blockedToSandbox + " 个调用在页面里求值被 V8 拒绝（调用解码函数会改写页面状态，例如重新赋值解码函数、写缓存），交给沙箱");
      if (!cut && live()) {
        for (const [ek, n] of sampled) {
          if (n >= EVAL_SAMPLE) continue;
          const seenExpr = /* @__PURE__ */ new Set();
          let got2 = n;
          let tried = 0;
          for (const c of rest) {
            if (got2 >= EVAL_SAMPLE || !live() || tried >= EVAL_SAMPLE * 5) break;
            if (c.entry.lineNumber + ":" + c.entry.columnNumber !== ek) continue;
            const key = c.callText.slice(c.callText.indexOf("("));
            if (seenExpr.has(key)) continue;
            seenExpr.add(key);
            tried++;
            const r = await evalChoice(pc.frame, pc.script, c, perPause);
            if (r.ok) {
              ok++;
              got2++;
            }
          }
          if (got2 > n) lines.push("（当前函数里不同的解码调用只有 " + n + " 个，另从脚本其他位置取 " + (got2 - n) + " 个在暂停帧里求值，作为沙箱的核对样本）");
        }
      }
      const tTargets = performance.now();
      let depOk = 0;
      let depWait = 0;
      const depFail = [];
      for (let i = 0; i < deps.length && !cut; i++) {
        if (!live()) {
          cut = true;
          break;
        }
        const r = await readFromCache(pc.frame, pc.script, deps[i], perPause, true);
        if (i % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
        if (r === null) {
          depWait++;
          waiting.push(deps[i]);
          continue;
        }
        if (r.ok) depOk++;
        else if (r.waiting) {
          depWait++;
          waiting.push(deps[i]);
        } else depFail.push(r.line);
        if (i % 20 === 0) setResult("断点命中，正在读取对象映射里的解码值：" + (i + 1) + " / " + deps.length + " …");
      }
      const depLines = deps.length === 0 ? [] : [
        "",
        "断点所在函数用到的对象映射（" + objRanges.map((o) => o.name).join("、") + "）：" + deps.length + " 个解码调用，" + depOk + " 个从缓存读出" + (depWait ? "，" + depWait + " 个还没解码过" : "") + (depFail.length ? "，" + depFail.length + " 个失败" : "") + "。",
        ...depFail.slice(0, 3)
      ];
      if (depOk > 0) ctx.log("info", "断点暂停后从解码函数缓存读出对象映射里的 " + depOk + " 个值");
      const tDeps = performance.now();
      let restOk = 0;
      let restWait = 0;
      let restNoCache = 0;
      const restFail = [];
      for (let i = 0; i < rest.length && !cut; i++) {
        if (!live()) {
          cut = true;
          break;
        }
        const r = await readFromCache(pc.frame, pc.script, rest[i], perPause, true, true);
        if (i % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
        if (r === null) {
          restNoCache++;
          waiting.push(rest[i]);
          continue;
        }
        if (r.ok) restOk++;
        else if (r.waiting) {
          restWait++;
          waiting.push(rest[i]);
        } else restFail.push(r.line);
        if (i % 50 === 0) setResult("断点命中，正在读取脚本其他位置已解码过的值：" + (i + 1) + " / " + rest.length + " …");
      }
      const restLines = rest.length === 0 ? [] : [
        "",
        "脚本其他位置：" + rest.length + " 个解码调用，" + restOk + " 个页面已解码过（从缓存读出）" + (restWait ? "，" + restWait + " 个还没执行过" : "") + (restNoCache ? "，" + restNoCache + " 个的解码函数没有可读的缓存（交给沙箱）" : "") + (restFail.length ? "，" + restFail.length + " 个失败" : "") + "。",
        ...restFail.slice(0, 3)
      ];
      if (restOk > 0) ctx.log("info", "断点暂停后从解码函数缓存读出脚本其他位置的 " + restOk + " 个值");
      const tRest = performance.now();
      const trustedSandbox = /* @__PURE__ */ new Map();
      let sbOk = 0;
      let sbLines = [];
      if (!cut && live() && waiting.length > 0) {
        setResult("断点命中，正在沙箱里预解码还没执行过的 " + waiting.length + " 个调用 …");
        const sb = await sandboxFill(pc.frame, pc.script, waiting, perPause, trustedSandbox);
        sbOk = sb.ok;
        sbLines = sb.lines.length ? ["", ...sb.lines] : [];
      }
      if (deferred.length > 0 && !cut && live()) {
        const filled = /* @__PURE__ */ new Set();
        for (const cap of table.values()) if (cap.origin === "manual" && cap.captureStatus === "success") filled.add(cap.callLocation.lineNumber + ":" + cap.callLocation.columnNumber);
        const left = deferred.filter((c) => !filled.has(c.call.lineNumber + ":" + c.call.columnNumber));
        let blockedLeft = 0;
        for (const c of left) {
          if (!live()) {
            cut = true;
            break;
          }
          const r = await evalChoice(pc.frame, pc.script, c, perPause);
          if (r.ok) ok++;
          if (r.blocked) blockedLeft++;
          else if (!noteIdentity(r)) lines.push(r.line);
          setResult("沙箱没补出的调用，逐个求值：" + (lines.length + blockedLeft + idFail.n) + " …");
        }
        if (blockedLeft > 0) lines.push("⛔ 另有 " + blockedLeft + " 个调用在页面里求值被 V8 拒绝（可能有副作用），沙箱也没补出，保留原样");
        if (deferred.length > left.length) lines.push("（当前函数另有 " + (deferred.length - left.length) + " 个调用由已核对的沙箱补出，没有在页面里逐个求值）");
      }
      if (idFail.n > 0) lines.push("❌ 当前函数里 " + idFail.n + " 个调用没有取值，保留原调用：" + idFail.why);
      let evLines = [];
      if (!cut && live() && ctx.setEvalEvidence) {
        const ev = await evalEvidence(pc.frame, pc.script, perPause, trustedSandbox);
        ctx.setEvalEvidence(pc.script.url, ev.list);
        evLines = ev.line ? ["", ev.line] : [];
      }
      if (pvLine) evLines = [...evLines, "", pvLine];
      const tSandbox = performance.now();
      const got = ok + depOk + restOk + sbOk;
      const superseded = cut && paused;
      let applied = "";
      if (!superseded && (got > 0 || !pc.script.url)) ctx.selectPausedScript?.(pc.script.scriptId);
      if (got > 0 && ctx.autoApply && !superseded) applied = await ctx.autoApply(pc.script.scriptId);
      if (!cut && live() && ctx.showBranches) {
        try {
          brLines = await recordBranches(pc.frame, pc.script);
        } catch {
          brLines = [];
        }
      }
      const tApplied = performance.now();
      ctx.log("info", "自动分析耗时" + (cut ? "（被打断）" : "") + "：当前函数 " + Math.round(tTargets - t0) + "ms，对象映射 " + Math.round(tDeps - tTargets) + "ms，其他位置 " + Math.round(tRest - tDeps) + "ms，沙箱 " + Math.round(tSandbox - tRest) + "ms，验证与应用 " + Math.round(tApplied - tSandbox) + "ms");
      if (superseded) {
        ctx.log("info", "页面停在了下一处断点，上一处断点的分析提前结束（已取得 " + got + " 个值，随新断点的分析一起应用）");
        setResult("上一处断点的分析提前结束：页面已经停在下一处断点，已取得的 " + got + " 个值会随新断点的分析一起应用。正在分析新的断点…");
      } else if (cut) {
        setResult(["执行已恢复，断点处的分析提前结束：已取得 " + got + " 个值。", ...lines, ...depLines, ...restLines, ...sbLines, ...evLines, ...applied ? ["", "自动应用到右栏：", applied] : []].join(NL));
      } else {
        setResult(["断点命中后自动分析当前函数：" + targets.length + " 个调用点，" + ok + " 个取得已确认的值。", ...lines, ...depLines, ...restLines, ...sbLines, ...evLines, ...applied ? ["", "自动应用到右栏：", applied] : [], ...brLines.length ? ["", ...brLines] : []].join(NL));
      }
    } catch (e) {
      setResult(["❌ 自动分析出错：" + errText$1(e), ...lines].join(NL));
    } finally {
      busy = false;
      autoRunning = false;
      updateControls();
    }
  }
  const globalNamesCache = /* @__PURE__ */ new Map();
  async function readPageGlobals(frame, script, ast, scopeValues) {
    if (!ctx.setGlobalValues || typeof script.source !== "string") return;
    const key = script.scriptId + ":" + script.source.length;
    let names = globalNamesCache.get(key);
    if (!names) {
      try {
        names = freeGlobalReads(ast);
      } catch {
        names = [];
      }
      globalNamesCache.set(key, names);
    }
    if (!names.length) return;
    const out = [];
    const gone = [];
    const want = new Set(names);
    for (const v of scopeValues) {
      if (v.scope !== "script" || !want.has(v.name)) continue;
      want.delete(v.name);
      if (v.kind && !v.fields) out.push({ name: v.name, value: v.value, kind: v.kind, truncated: !!v.truncated, from: "script" });
      else gone.push(v.name);
    }
    if (want.size) {
      const r = await evalInFrame(frame, globalValuesExpression([...want]), true);
      const res = r.success ? r.result : void 0;
      if (res && res.type === "string" && !(res.truncated && !res.full)) {
        try {
          const got = parseGlobalValues(res.full ? JSON.parse(res.full) : String(res.value));
          out.push(...got);
          const have = new Set(got.map((g2) => g2.name));
          for (const n of want) if (!have.has(n)) gone.push(n);
        } catch {
        }
      }
    }
    if (out.length || gone.length) ctx.setGlobalValues(script.url, out, gone);
  }
  let pauseRead = null;
  function readPauseValues(frame, script) {
    const key = frame.pauseId + ":" + frame.index + ":" + script.scriptId;
    if (pauseRead && pauseRead.key === key) return pauseRead.task;
    const task = readPauseValuesNow(frame, script).catch(() => null);
    pauseRead = { key, task };
    return task;
  }
  async function readPauseValuesNow(frame, script) {
    if (!script.source) return null;
    const gen = pauseGen;
    const r = await request({ type: "manual-capture-get-scopes", frameIndex: frame.index, pauseId: frame.pauseId, expandObjects: true }, "manual-capture-scopes-response");
    const d = r && r.data;
    if (!d || !d.success) return null;
    if (gen !== pauseGen) return null;
    const values = [];
    const shown = [];
    const seen = /* @__PURE__ */ new Set();
    for (const s of d.scopes) {
      for (const [name, v] of Object.entries(s.variables)) {
        let value = "";
        if (v.type === "string" && typeof v.value === "string") value = v.value;
        else if (v.type === "number" && typeof v.value === "number" && Number.isFinite(v.value)) value = String(v.value);
        else if (v.type === "boolean" && typeof v.value === "boolean") value = String(v.value);
        const fields = s.objectFields?.[name];
        const fieldKinds = s.objectFieldKinds?.[name];
        values.push({ scope: s.type, name, value, truncated: !!v.truncated, ...fields ? { fields } : {}, ...fieldKinds ? { fieldKinds } : {}, ...v.type === "string" || v.type === "number" || v.type === "boolean" ? { kind: v.type } : {} });
        if (!seen.has(name) && s.type !== "global" && s.type !== "script") {
          seen.add(name);
          shown.push({ name, text: inlineText(v), full: fullText(v), ...v.objectId ? { objectId: v.objectId, pauseId: frame.pauseId } : {} });
          if (fields) for (const [k, fv] of Object.entries(fields)) shown.push({ name: name + "." + k, text: fieldText(fv), full: fieldKinds && fieldKinds[k] ? fv : JSON.stringify(fv) });
        }
      }
    }
    let ast;
    try {
      ast = astOf2(script);
    } catch {
      return null;
    }
    const sl = script.startLine ?? 0;
    const sc = script.startColumn ?? 0;
    const pos2 = { lineNumber: frame.location.lineNumber - sl, columnNumber: frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber };
    const range2 = pausedFunctionRange(ast, pos2);
    if (range2 && ctx.showPauseValues) ctx.showPauseValues(script.url, { ...range2, values: shown });
    lastShown = new Map(shown.map((x) => [x.name, x.text]));
    return { values, ast, pos: pos2 };
  }
  async function showPauseEarly(gen) {
    if (!ctx.showPauseValues) return;
    const r = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response").catch(() => null);
    const d = r && r.data;
    if (gen !== pauseGen || !d || !d.success) return;
    const top = d.frames[0];
    if (!top) return;
    const script = ctx.getScript(top.scriptId);
    if (script && script.source && !ctx.isRetired(script.scriptId)) await readPauseValues(top, script);
  }
  async function recordPauseValues2(frame, script) {
    if (!ctx.setPauseValues || !script.source) return null;
    const pr = await readPauseValues(frame, script);
    if (!pr) return null;
    const { values, ast, pos: pos2 } = pr;
    const all = resolvePauseBindings(ast, pos2, values);
    ctx.setConstValues?.(script.url, all.filter((v) => v.kind && !v.fields).map((v) => ({ declStart: v.declStart, value: v.value, kind: v.kind, truncated: !!v.truncated })));
    await readPageGlobals(frame, script, ast, values).catch(() => void 0);
    const resolved = all.filter((v) => v.fields ? Object.keys(v.fields).length >= 2 : informative(v.value));
    let structural = [];
    try {
      structural = structuralNamesAt(ast, pos2);
    } catch {
      structural = [];
    }
    const matched = ctx.setPauseValues(script.url, { values: resolved, structural, pause: pauseGen, fieldValues: all.filter((v) => v.fields && Object.keys(v.fields).length > 0) });
    if (resolved.length === 0 && structural.length === 0) return null;
    return "变量语义命名：断点处 " + resolved.length + " 个变量的值留作对照（页面发出的请求里有字段与它们的值相同时，右栏把变量改成字段名" + (matched ? "，已对上 " + matched + " 处" : "") + "）" + (structural.length ? "；" + structural.length + " 个变量按代码结构推测名字（" + structural.slice(0, 6).map((x) => x.original + " → " + x.name).join("、") + (structural.length > 6 ? " …" : "") + "）" : "");
  }
  let lastShown = /* @__PURE__ */ new Map();
  function scriptPos(frame, script) {
    const sl = script.startLine ?? 0;
    const sc = script.startColumn ?? 0;
    return { lineNumber: frame.location.lineNumber - sl, columnNumber: frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber };
  }
  async function recordBranches(frame, script) {
    if (!ctx.showBranches || !script.source) return [];
    let ast;
    try {
      ast = astOf2(script);
    } catch {
      return [];
    }
    const rep = routeReport(ast, script.source, scriptPos(frame, script), ctx.getConditionTexts?.(script.url) ?? /* @__PURE__ */ new Map());
    if (rep.status !== "ok") return [];
    const notes = rep.notes.slice(0, MAX_ROUTE_NOTES);
    const shown = [];
    const dims = [];
    const lines = [];
    const starts = [0];
    for (let i = 0; i < script.source.length; i++) if (script.source.charCodeAt(i) === 10) starts.push(i + 1);
    const lc = (o) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) {
        const m = lo + hi + 1 >> 1;
        if (starts[m] <= o) lo = m;
        else hi = m - 1;
      }
      return "L" + (lo + 1 + (script.startLine ?? 0)) + ":" + (o - starts[lo] + 1);
    };
    for (const n of notes) {
      let d;
      if (n.certainty === "structural" || !n.evalText) d = decideRoute(n, null);
      else {
        let decided = null;
        for (const tx of n.certainty === "speculative" ? (n.deciders?.texts ?? []).slice(0, 4) : []) {
          const r0 = await evalInFrame(frame, tx);
          if (r0.success && r0.result && decides(n.deciders.op, r0.result)) {
            decided = { text: tx, value: r0.result };
            break;
          }
        }
        if (decided) d = decideRoute(n, null, void 0, decided);
        else if (n.overwritten) d = decideRoute(n, null);
        else {
          const r = await evalInFrame(frame, n.evalText);
          d = r.success && r.result ? decideRoute(n, r.result) : decideRoute(n, null, r.error || "求值失败");
        }
      }
      shown.push({ start: n.start, text: d.text });
      dims.push(...d.dim);
      const prim = (x) => /^("|-?\d|true$|false$|null$|undefined$|NaN$|-?Infinity$)/.test(x);
      const vals = n.vars.filter((v) => lastShown.has(v) && prim(lastShown.get(v))).slice(0, 6).map((v) => v + " = " + lastShown.get(v));
      lines.push("  " + lc(n.start) + " " + n.kind + " (" + n.condition + ") → " + d.text + (vals.length ? "；条件里的变量（断点处的值）：" + vals.join(", ") : ""));
    }
    ctx.showBranches(script.url, { notes: shown, dims });
    if (notes.length === 0) return ["分支走向：断点所在函数里，断点之前没有这一次一定执行过的分支。"];
    return ["分支走向（这一次调用；确定的在两栏把没走的块变暗，推测的不变暗，其他分支照原样保留）：", ...lines, ...rep.notes.length > notes.length ? ["  …另有 " + (rep.notes.length - notes.length) + " 处"] : []];
  }
  function fieldText(v) {
    if (/^-?\d+(\.\d+)?$/.test(v) || v === "true" || v === "false") return v;
    return JSON.stringify(v.length > 60 ? v.slice(0, 60) + "…" : v);
  }
  function fullText(v) {
    if (v.full) return v.full;
    if (v.type === "string") return JSON.stringify(String(v.value ?? "")) + (v.truncated ? "（读到的值被截断）" : "");
    if (v.type === "number" || v.type === "boolean" || v.type === "bigint") return v.unserializable ?? String(v.value);
    if (v.type === "undefined") return "undefined";
    if (v.type === "null" || v.subtype === "null") return "null";
    if (v.preview) return v.preview;
    return (v.description ?? v.subtype ?? v.type) + (v.truncated ? "…" : "");
  }
  function inlineText(v) {
    if (v.type === "string") {
      const t = String(v.value ?? "");
      return JSON.stringify(t.length > 40 ? t.slice(0, 40) + "…" : t);
    }
    if (v.type === "number" || v.type === "boolean" || v.type === "bigint") return v.unserializable ?? String(v.value);
    if (v.type === "undefined") return "undefined";
    if (v.type === "null" || v.subtype === "null") return "null";
    if (v.type === "function") return "ƒ";
    if (v.preview) return v.preview.length > 50 ? v.preview.slice(0, 50) + "…" : v.preview;
    const d = v.description ?? v.subtype ?? v.type;
    return d.length > 40 ? d.slice(0, 40) + "…" : d;
  }
  function pausedContextQuiet() {
    if (!paused || frames.length === 0) return null;
    const frame = selectedFrame();
    if (!frame) return null;
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source || ctx.isRetired(script.scriptId)) return null;
    return { frame, script };
  }
  async function evalAll() {
    if (busy) return;
    const pc = pausedContext();
    if (!pc) return;
    const targets = choices.filter((c) => c.rank === 0).slice(0, MAX_BATCH_EVAL);
    if (targets.length === 0) {
      setResult("暂停所在的函数里没有可求值的调用点。");
      return;
    }
    busy = true;
    updateControls();
    const lines = [];
    let ok = 0;
    const perPause = /* @__PURE__ */ new Map();
    try {
      for (const c of targets) {
        const r = await evalChoice(pc.frame, pc.script, c, perPause);
        if (r.ok) ok++;
        lines.push(r.line);
        setResult("正在求值 " + lines.length + " / " + targets.length + " …");
      }
      setResult(["暂停所在函数里的 " + targets.length + " 个调用点：" + ok + " 个已加入验证（每个只算 1 次观测），" + (targets.length - ok) + " 个没有。", ...lines].join(NL));
    } catch (e) {
      setResult(["❌ 求值出错：" + errText$1(e), ...lines].join(NL));
    } finally {
      busy = false;
      updateControls();
      void drive();
    }
  }
  async function drive() {
    if (driving) return;
    driving = true;
    try {
      while (paused && doneGen !== pauseGen && !busy) {
        const gen = pauseGen;
        rerunPending = false;
        await refresh(true);
        if (gen !== pauseGen) continue;
        await autoAnalyze(gen);
        if (gen !== pauseGen) continue;
        doneGen = gen;
        if (rerunPending) {
          doneGen = -1;
          continue;
        }
        if (paused && frames.length > 0) ctx.revealPause?.(frames[0]);
      }
    } catch (e) {
      ctx.log("error", "断点处的自动分析出错：" + errText$1(e));
    } finally {
      driving = false;
    }
  }
  const lineStartsCache2 = /* @__PURE__ */ new Map();
  function cachedLineStarts(key, source) {
    let starts = lineStartsCache2.get(key);
    if (!starts) {
      starts = [0];
      for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
      if (lineStartsCache2.size > 8) lineStartsCache2.clear();
      lineStartsCache2.set(key, starts);
    }
    return starts;
  }
  function offsetIn(key, source, pos2) {
    const starts = cachedLineStarts(key, source);
    const ls = starts[pos2.lineNumber];
    return ls === void 0 ? -1 : ls + pos2.columnNumber;
  }
  let selAst = null;
  async function readJson(frame, expr) {
    const r = await evalInFrame(frame, pageJsonExpression(expr), true);
    if (!r.success) {
      const e = r.error ?? "";
      if (r.sideEffectBlocked) return { reason: "V8 认为读它会有副作用，没有读" };
      if (/ob-not-data/.test(e)) return { reason: "不是纯数据（函数、类实例或页面对象），属于页面环境" };
      if (/is not defined/.test(e)) return { reason: "这里读不到这个名字" };
      return { reason: e.split("\n")[0].slice(0, 160) || "读取失败" };
    }
    const v = r.result;
    if (!v || v.type === "undefined") return { json: "undefined" };
    if (v.type !== "string") return { reason: "读取结果不是文本" };
    if (v.truncated && !v.full) return { reason: "值太大（超过 30 万个字符），没有写进文件" };
    return { json: v.full ? JSON.parse(v.full) : String(v.value) };
  }
  async function evalPlaces(target) {
    let fr = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try {
          const r = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
          if (r && r.data && r.data.success) fr = r.data.frames;
        } catch {
        }
      }
    }
    const mine = (f) => {
      const sc = ctx.getScript(f.scriptId);
      return !!sc && sc.url === target.url && sc.source === target.source;
    };
    const out = [...fr.filter(mine), ...fr.filter((f) => !mine(f))];
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : void 0;
    if (ds && typeof ds.executionContextId === "number") out.push({ index: -1, pauseId: -1, callFrameId: "", functionName: "", scriptId: ds.scriptId, scriptUrl: ds.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: ds.executionContextId });
    return out;
  }
  async function resolvesTo(f, ref, target, ast, start, end) {
    const o = await definedAt(f, ref, target);
    return o >= 0 && offsetDirectlyIn(ast, start, end, o);
  }
  async function definedAt(f, ref, target) {
    const g2 = await evalInFrame(f, ref);
    const loc = g2.success ? g2.functionLocation : void 0;
    const lsc = loc ? ctx.getScript(loc.scriptId) : void 0;
    if (!loc || !lsc || typeof lsc.source !== "string" || lsc.url !== target.url || lsc.source !== target.source) return -1;
    const sl = lsc.startLine ?? 0;
    return offsetIn(lsc.scriptId + ":" + lsc.source.length, lsc.source, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
  }
  function placeLabel(f) {
    return typeof f.contextId === "number" ? "全局" : "帧 #" + f.index + " " + (f.functionName || "(匿名函数)");
  }
  async function tryDecrypt(target, items, value, alive, argCode) {
    const where = await evalPlaces(target);
    const out = [];
    const arg = argCode ?? JSON.stringify(value);
    for (const it of items) {
      if (alive && !alive()) {
        out.push({ label: it.label, ref: it.ref, reason: "没有试（已经在看别的请求）" });
        continue;
      }
      const ref = it.ref;
      if (!ref) {
        out.push({ label: it.label, ref: null, reason: "从函数外面取不到它（比如是直接写在调用参数里的对象的方法）", unreachable: true });
        continue;
      }
      let res = null;
      for (const f of where) {
        const o = await definedAt(f, ref, target);
        if (o < it.start || o > it.end || it.nested.some((n) => o >= n.start && o <= n.end)) continue;
        const r = await readJson(f, "(" + ref + ")(" + arg + ")");
        res = "json" in r ? { label: it.label, ref, out: r.json, where: placeLabel(f) } : { label: it.label, ref, reason: r.reason, where: placeLabel(f) };
        break;
      }
      out.push(res ?? { label: it.label, ref, reason: paused ? "暂停的各帧里都取不到这个函数" : "全局取不到这个函数：它在闭包里", unreachable: true });
    }
    return out;
  }
  async function closureEval(target, fns, evals) {
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : void 0;
    if (!ds || typeof ds.executionContextId !== "number" || typeof ds.source !== "string" || ds.url !== target.url || ds.source !== target.source || fns.length === 0) return null;
    const starts = cachedLineStarts(ds.scriptId + ":" + ds.source.length, ds.source);
    const pos2 = (o) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) {
        const mid = lo + hi + 1 >> 1;
        if (starts[mid] <= o) lo = mid;
        else hi = mid - 1;
      }
      return { line: lo + (ds.startLine ?? 0), col: o - starts[lo] + (lo === 0 ? ds.startColumn ?? 0 : 0) };
    };
    const targets = fns.map((f) => {
      const lead = /^static\s+/.exec(target.source.slice(f.start, f.end))?.[0].length ?? 0;
      const s = pos2(f.start), e = pos2(f.end);
      return { key: f.key, source: target.source.slice(f.start + lead, f.end), arity: f.arity, names: f.names, ...f.deep ? { deep: true } : {}, scriptId: ds.scriptId, startLine: s.line, startColumn: s.col, endLine: e.line, endColumn: e.col };
    });
    try {
      const t0 = Date.now();
      const r = await request({ type: "manual-capture-closure-eval", contextId: ds.executionContextId, targets, evals }, "manual-capture-closure-eval-response");
      const tm = r?.data?.timing;
      if (tm && Date.now() - t0 >= 1500) ctx.log("info", "在页面里按定义位置找函数用了 " + (Date.now() - t0) + " ms（" + (target.url.split("/").pop() || "").split("?")[0].slice(0, 40) + "，" + targets.length + " 个目标、" + evals.length + " 次求值；页面里 " + tm.fns + " 个函数：" + (tm.reused ? "用刚列过的" : "列出 " + tm.query + " ms") + "、取 " + tm.compared + " 个的源码来比 " + tm.filter + " ms、读位置和闭包 " + tm.read + " ms、求值 " + tm.evals + " ms）");
      return r && r.data || null;
    } catch {
      return null;
    }
  }
  async function checkHashVectors(target, items) {
    const same2 = (sc) => !!sc && typeof sc.source === "string" && sc.url === target.url && sc.source === target.source;
    let fr = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try {
          const r = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
          if (r && r.data && r.data.success) fr = r.data.frames;
        } catch {
        }
      }
      fr = fr.filter((f) => same2(ctx.getScript(f.scriptId)));
    }
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : void 0;
    const where = [...fr];
    if (ds && typeof ds.executionContextId === "number") {
      const g2 = { index: -1, pauseId: -1, callFrameId: "", functionName: "", scriptId: ds.scriptId, scriptUrl: ds.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: ds.executionContextId };
      where.push(g2);
    }
    const out = [];
    for (const it of items) {
      const base = { at: it.at, label: it.label, algo: it.algo };
      let res = null;
      for (const f of where) {
        let expr;
        if (it.expression) expr = it.expression;
        else {
          if (!it.name || !it.fn) break;
          const g2 = await evalInFrame(f, it.name);
          const loc = g2.success ? g2.functionLocation : void 0;
          const lsc = loc ? ctx.getScript(loc.scriptId) : void 0;
          if (!loc || !same2(lsc)) continue;
          const sl = lsc.startLine ?? 0;
          const o = offsetIn(lsc.scriptId + ":" + lsc.source.length, lsc.source, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
          if (o < it.fn.start || o > it.fn.end) continue;
          expr = it.name + '("abc")';
        }
        const r = await evalInFrame(f, expr, true);
        if (!r.success) {
          if (/is not defined/.test(r.error ?? "")) continue;
          res = { ...base, result: "failed", reason: r.sideEffectBlocked ? "V8 的只读检查没让调用（函数里有它确认不了安全的写法，例如回调里改外层变量；插件不在页面里执行可能有副作用的代码）" : (r.error ?? "调用失败").split("\n")[0].slice(0, 120) };
          break;
        }
        const v = r.result;
        if (!v || v.type !== "string") {
          res = { ...base, result: "failed", reason: "结果不是字符串（" + (v ? v.type : "无") + "）" };
          break;
        }
        const got = v.full ? JSON.parse(v.full) : String(v.value);
        res = standardVectorMatch(it.algo, got) ? { ...base, result: "standard" } : { ...base, result: "different", got: got.slice(0, 130) };
        break;
      }
      out.push(res ?? { ...base, result: "failed", reason: "pending" });
    }
    return out;
  }
  async function exportProbe(target, start, end, reads, known) {
    if (!paused && !known) return null;
    let fr = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try {
          const r = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
          if (r && r.data && r.data.success) fr = r.data.frames;
        } catch {
        }
      }
    }
    if (!known && (!paused || fr.length === 0)) return null;
    const out = { frame: null, args: null, values: {}, expected: null };
    const same2 = (sc) => !!sc && typeof sc.source === "string" && sc.url === target.url && sc.source === target.source;
    const doc = fr.map((f2) => ctx.getScript(f2.scriptId)).find(same2);
    let ast;
    try {
      ast = doc ? astOf2(doc) : parseCode(target.source);
    } catch {
      out.argsError = "脚本解析失败";
      return out;
    }
    const fn = pageFunctionAt(ast, target.source, start, end);
    const own = fn ? fr.find((f2) => {
      const sc = ctx.getScript(f2.scriptId);
      if (!same2(sc)) return false;
      const o = offsetIn(sc.scriptId + ":" + sc.source.length, sc.source, scriptPos(f2, sc));
      return o >= 0 && offsetDirectlyIn(ast, fn.start, fn.end, o);
    }) : void 0;
    let scope = own;
    const outside = fn ? outsideRefFor(ast, target.source, fn.start, fn.end) : null;
    if (!scope && known && fn && outside) {
      for (const f2 of await evalPlaces(target)) if (await resolvesTo(f2, outside, target, ast, fn.start, fn.end)) {
        scope = f2;
        break;
      }
    }
    if (!own && !scope && known && fn) {
      const fa = fnRangeAt(ast, fn.start, fn.end);
      const r = fa ? await closureEval(
        target,
        [{ key: "f", start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }],
        reads.map((rd) => ({ id: rd.name, target: "f", expression: pageJsonExpression(rd.name), names: rd.kind === "closure" ? [rd.name] : [] }))
      ) : null;
      if (r && r.success && (r.targets.f?.found ?? 0) > 0) {
        for (const x of r.results) {
          out.values[x.id] = x.ok && typeof x.value === "string" ? { json: x.value } : { reason: x.sideEffect ? "V8 认为读它会有副作用，没有读" : x.error === "unbound" ? "它的闭包里没有这个名字" : /ob-not-data/.test(x.error ?? "") ? "不是纯数据（函数、类实例或页面对象），属于页面环境" : (x.error ?? "读取失败").slice(0, 160) };
        }
        out.frame = "按定义位置找到页面里的这个函数（没有暂停）";
        out.args = known.args;
        out.expected = known.expected;
        return out;
      }
    }
    for (const r of reads) {
      if (r.kind === "closure" && !scope) {
        out.values[r.name] = { reason: "调用栈里没有这个函数，读不到它外层的变量" };
        continue;
      }
      const rf = scope ?? fr[0];
      if (!rf) {
        out.values[r.name] = { reason: "没有暂停，也取不到这个函数" };
        continue;
      }
      out.values[r.name] = await readJson(rf, r.name);
    }
    if (!fn) {
      out.argsError = "原文里找不到这个函数";
      return out;
    }
    if (!own && known && scope) {
      out.frame = placeLabel(scope) + "（按 " + outside + " 取到这个函数）";
      out.args = known.args;
      out.expected = known.expected;
      return out;
    }
    if (!own) {
      out.argsError = "调用栈里没有这个函数：在它里面下断点，停下后再导出";
      return out;
    }
    out.frame = "帧 #" + own.index + " " + (own.functionName || "(匿名函数)");
    if (!fn.argsExpr) {
      out.argsError = "箭头函数的参数不是简单的名字，读不了这次调用的输入";
      return out;
    }
    const a = await readJson(own, fn.argsExpr);
    if ("reason" in a) {
      out.argsError = "这次调用的输入读不成纯数据：" + a.reason;
      return out;
    }
    out.args = a.json;
    if (!fn.ref) {
      out.expectedError = "这个函数在页面里没有名字可以引用，插件没法在页面里调用它";
      return out;
    }
    const f = await evalInFrame(own, fn.ref);
    const loc = f.success ? f.functionLocation : void 0;
    const lsc = loc ? ctx.getScript(loc.scriptId) : void 0;
    let lo = -1;
    if (loc && same2(lsc)) {
      const sl = lsc.startLine ?? 0;
      lo = offsetIn(lsc.scriptId + ":" + lsc.source.length, lsc.source, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
    }
    if (lo < 0 || !offsetDirectlyIn(ast, fn.start, fn.end, lo)) {
      out.expectedError = "在页面里按 " + fn.ref + " 取到的不是这个函数，没有调用";
      return out;
    }
    const call = await readJson(own, "(" + fn.ref + ").apply(" + fn.thisRef + ", " + out.args + ")");
    if ("json" in call) out.expected = call.json;
    else out.expectedError = /副作用/.test(call.reason) ? "V8 的只读检查没让调用这个函数（里面有它确认不了安全的写法，例如回调里改外层变量）；插件不在页面里执行可能有副作用的代码，结果请自己核对" : "页面里调用它没有得到纯数据结果：" + call.reason;
    return out;
  }
  async function evaluateSelection(target, req, decoded) {
    if (!paused) return null;
    let fr = frames;
    if (fr.length === 0) {
      try {
        const r2 = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
        if (r2 && r2.data && r2.data.success) fr = r2.data.frames;
      } catch {
      }
    }
    if (!paused || fr.length === 0) return null;
    let doc;
    const framesAt = fr.map((f) => {
      const sc = ctx.getScript(f.scriptId);
      if (!sc || typeof sc.source !== "string" || sc.url !== target.url || sc.source !== target.source) return { index: f.index, offset: null };
      doc ??= sc;
      const o = offsetIn(sc.scriptId + ":" + sc.source.length, sc.source, scriptPos(f, sc));
      return { index: f.index, offset: o >= 0 ? o : null };
    });
    let ast;
    try {
      if (doc) ast = astOf2(doc);
      else {
        const key = target.url + ":" + target.source.length;
        if (!selAst || selAst.key !== key) selAst = { key, ast: parseCode(target.source) };
        ast = selAst.ast;
      }
    } catch {
      return { ok: false, text: "脚本解析失败，不能求值" };
    }
    const plan = planSelectionEval(ast, target.source, req, framesAt, decoded);
    if (!plan.ok) return { ok: false, text: plan.reason };
    const frame = fr.find((f) => f.index === plan.frameIndex);
    if (!frame) return null;
    const where = "帧 #" + frame.index + " " + (frame.functionName || "(匿名函数)");
    const r = await evalInFrame(frame, plan.expression, true);
    if (r.success) return { ok: true, text: r.result?.full ?? fmt(r.result), frame: where, ...r.functionLocation ? { functionLocation: r.functionLocation } : {}, ...r.functionSource ? { functionSource: r.functionSource } : {} };
    if (r.sideEffectBlocked) return { ok: false, text: "这段代码可能有副作用，V8 拒绝了只读求值（插件不会为了看值去执行有副作用的代码）", frame: where };
    if (r.stalePause) return { ok: false, text: "暂停已经变了，请重新选中" };
    return { ok: false, text: "求值出错：" + (r.error ?? "未知错误"), frame: where };
  }
  function onPaused(info) {
    pauseGen++;
    paused = true;
    renderState();
    setInfo("收到暂停（" + info.reason + "），正在读取调用栈…");
    void showPauseEarly(pauseGen);
    void drive();
  }
  const globalDone = /* @__PURE__ */ new Set();
  let globalTask = null;
  const GLOBAL_SAMPLE = 8;
  function decodeWithoutPause(scriptId) {
    if (globalTask || paused) return;
    globalTask = runWithoutPause(scriptId).catch((e) => ctx.log("warn", "不下断点解码出错：" + errText$1(e))).finally(() => {
      globalTask = null;
    });
  }
  async function runWithoutPause(scriptId) {
    if (paused || !ctx.sandboxDecode || autoBox && !autoBox.checked) return;
    const script = ctx.getScript(scriptId);
    if (!script || typeof script.source !== "string" || ctx.isRetired(scriptId) || typeof script.executionContextId !== "number") return;
    const res = script.discoveryResult;
    if (!res || !res.analyzed) return;
    const key = scriptId + ":" + script.source.length;
    if (globalDone.has(key)) return;
    globalDone.add(key);
    const min = ctx.getMinConfidence();
    const cands = res.candidates.filter((c) => !!c.name && (c.confidence === "high" || min === "medium" && c.confidence === "medium"));
    if (cands.length === 0) return;
    const vs = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const getAst = () => astOf2(script);
    const frame = { index: -1, pauseId: -1, scriptUrl: script.url, contextId: script.executionContextId };
    const waiting = [];
    const notTop = [];
    const seen = /* @__PURE__ */ new Set();
    for (const cand of cands) {
      await yieldToUi();
      if (paused) return;
      const pk0 = "top|" + key + ":" + cand.name;
      if (!sandboxPlans.has(pk0)) {
        const planNow = await planSandboxOffThread(script.source, cand.name);
        if (paused) return;
        if (!sandboxPlans.has(pk0)) sandboxPlans.set(pk0, planNow);
      }
      const top = sandboxPlans.get(pk0);
      if (!top.ok) {
        if (top.code === "parse-failed") return;
        notTop.push(cand.name);
        continue;
      }
      let cached;
      try {
        cached = await sitesOfOffThread(script, cand, getAst, vs);
      } catch {
        return;
      }
      if (paused) return;
      if (!cached.entry) continue;
      const setup = (start) => top.statements.some((st) => start >= st.start && start < st.end);
      for (const cs of cached.sites) {
        const k = cs.call.lineNumber + ":" + cs.call.columnNumber;
        if (seen.has(k)) continue;
        seen.add(k);
        waiting.push({ cand, entry: cached.entry, call: cs.call, callText: cs.callText, rank: setup(cs.start) ? 1 : 2, start: cs.start, label: cs.callText.slice(0, 80) });
      }
    }
    if (waiting.length === 0) {
      if (notTop.length) ctx.log("info", "解码函数 " + notTop.join("、") + " 不在脚本顶层（全局读不到）：要在 Sources 里下断点才能解码");
      return;
    }
    setResult("没有断点：解码函数在脚本顶层，正在页面里只读核对（不暂停页面）…");
    const sampleLines = [];
    const blockedRoots = /* @__PURE__ */ new Set();
    const tried = /* @__PURE__ */ new Set();
    let sampled = 0;
    for (const c of waiting) {
      if (sampled >= GLOBAL_SAMPLE || paused) break;
      if (c.rank !== 2 || blockedRoots.has(c.cand.name) || tried.has(c.callText)) continue;
      tried.add(c.callText);
      const r = await evalChoice(frame, script, c);
      sampled++;
      if (r.blocked) blockedRoots.add(c.cand.name);
      else sampleLines.push(r.line);
    }
    if (paused) return;
    const perPause = /* @__PURE__ */ new Map();
    const trusted = /* @__PURE__ */ new Map();
    const sb = await sandboxFill(frame, script, waiting, perPause, trusted);
    if (paused) return;
    const okSamples = sampleLines.filter((l) => l.startsWith("✅")).length;
    const lines = ["没有断点：解码函数在脚本顶层，在页面里只读核对（不暂停页面，求值同样禁止副作用）。", ...okSamples ? ["页面里直接求出 " + okSamples + " 个值作为核对样本" + (blockedRoots.size ? "（" + [...blockedRoots].join("、") + " 调用时会写缓存，页面拒绝求值）" : "")] : blockedRoots.size ? ["在页面里直接求值被拒绝（" + [...blockedRoots].join("、") + " 调用时会写缓存），改用字符串数组核对"] : [], ...sb.lines];
    if (notTop.length) lines.push("解码函数 " + notTop.join("、") + " 不在脚本顶层：要在 Sources 里下断点才能解码它的调用");
    let ast = null;
    try {
      ast = getAst();
    } catch {
      ast = null;
    }
    if (ast) await readPageGlobals(frame, script, ast, []).catch(() => void 0);
    if (paused) return;
    let applied = "";
    if ((sb.ok > 0 || okSamples > 0) && ctx.autoApply) applied = await ctx.autoApply(scriptId);
    if (paused) return;
    if (applied) lines.push("", "自动应用到右栏：", applied);
    setResult(lines.join(NL));
    ctx.log("info", "不下断点解码：" + (sb.ok + okSamples) + " 个值" + (applied ? "，已应用到右栏" : ""));
  }
  function onScriptAnalyzed(scriptId) {
    const w = waitingAnalysis;
    if (!w || w.scriptId !== scriptId) return;
    waitingAnalysis = null;
    if (!paused || w.gen !== pauseGen) return;
    ctx.log("info", "脚本 " + scriptId + " 分析完成，补上当前断点的自动解码");
    doneGen = -1;
    rerunPending = true;
    void drive();
  }
  function onResumed() {
    waitingAnalysis = null;
    pauseGen++;
    ctx.clearPause?.();
    const was = paused || frames.length > 0;
    paused = false;
    frames = [];
    choices = [];
    renderState();
    void renderFrames();
    scopesEl.hidden = true;
    scopesEl.textContent = "";
    if (was) setInfo("执行已恢复，保存的调用栈已失效。");
  }
  function onPageReset() {
    globalDone.clear();
    table.clear();
    astCache.clear();
    siteCache.clear();
    onResumed();
  }
  function onRecord(record) {
    records.unshift(record);
    if (records.length > MAX_RECORDS_KEPT) records.length = MAX_RECORDS_KEPT;
    renderRecords();
  }
  btnRefresh.addEventListener("click", () => {
    void refresh(false);
  });
  btnScopes.addEventListener("click", () => {
    void showScopes();
  });
  btnEval.addEventListener("click", () => {
    void evalSelected();
  });
  btnEvalAll?.addEventListener("click", () => {
    void evalAll();
  });
  frameSel.addEventListener("change", () => {
    scopesEl.hidden = true;
    void renderCallSites();
  });
  function clearRecords() {
    table.clear();
    records.length = 0;
    cachePlans.clear();
    sandboxPlans.clear();
    renderRecords();
    setResult("");
    ctx.getPort()?.postMessage({ type: "manual-capture-clear", tabId: ctx.tabId });
  }
  btnClear?.addEventListener("click", clearRecords);
  function rerun() {
    globalDone.clear();
    if (paused) {
      doneGen = -1;
      void drive();
    }
  }
  renderState();
  updateControls();
  return {
    handleResponse,
    onPaused,
    onResumed,
    onPageReset,
    onRecord,
    getCaptures: () => Array.from(table.values()),
    onScriptAnalyzed,
    decodeWithoutPause,
    rerun,
    clearRecords,
    evaluateSelection,
    exportProbe,
    checkHashVectors,
    tryDecrypt,
    closureEval,
    responseBody: async (requestId, url) => {
      const r = await request({ type: "network-response-body", requestId }, "network-response-body-response");
      const d = r && r.data;
      if (d && d.success) return { body: String(d.body ?? ""), base64Encoded: !!d.base64Encoded, truncated: !!d.truncated };
      if (paused) {
        let fr = frames;
        if (fr.length === 0) {
          try {
            const q = await request({ type: "manual-capture-get-frames" }, "manual-capture-frames-response");
            if (q && q.data && q.data.success) fr = q.data.frames;
          } catch {
          }
        }
        for (const f of fr.slice(0, 16)) {
          const e = await evalInFrame(f, "(this instanceof XMLHttpRequest && this.responseURL === " + JSON.stringify(url) + ") ? this.responseText : null", true);
          const v = e.success ? e.result : void 0;
          if (v && v.type === "string") return { body: v.full ? JSON.parse(v.full) : String(v.value), base64Encoded: false, truncated: !!(v.truncated && !v.full), via: "浏览器还没交出（XHR 的处理函数没执行完），从暂停的帧 #" + f.index + " 的 XHR 读的" };
        }
      }
      return { error: d && d.error || "后台没有返回结果" };
    },
    liveHtml: async () => {
      try {
        const r = await request({ type: "manual-capture-page-html" }, "manual-capture-page-html-response");
        const d = r && r.data;
        if (d && d.success && typeof d.html === "string") return { url: String(d.url ?? ""), html: d.html };
        return { error: d && d.error || "后台没有返回结果" };
      } catch (e) {
        return { error: errText$1(e) };
      }
    },
    fullObject: async (objectId, pauseId) => {
      const r = await request({ type: "manual-capture-full-object", objectId, pauseId }, "manual-capture-full-object-response");
      const d = r && r.data;
      return d && d.success && typeof d.text === "string" ? d.text : null;
    }
  };
}
const SECTION_NAMES = { 0: "custom", 1: "type", 2: "import", 3: "function", 4: "table", 5: "memory", 6: "global", 7: "export", 8: "start", 9: "element", 10: "code", 11: "data", 12: "datacount", 13: "tag" };
const KINDS = ["func", "table", "memory", "global", "tag"];
const MAX_VECTOR = 1e6;
function valType(b) {
  switch (b) {
    case 127:
      return "i32";
    case 126:
      return "i64";
    case 125:
      return "f32";
    case 124:
      return "f64";
    case 123:
      return "v128";
    case 112:
      return "funcref";
    case 111:
      return "externref";
    default:
      return "0x" + b.toString(16);
  }
}
class Reader {
  constructor(b, p = 0, end = b.length) {
    this.b = b;
    this.p = p;
    this.end = end;
  }
  byte() {
    if (this.p >= this.end) throw new Error("字节不够（位置 " + this.p + "）");
    return this.b[this.p++];
  }
  u32() {
    let result = 0, shift = 0;
    for (let i = 0; i < 5; i++) {
      const x = this.byte();
      result += (x & 127) * 2 ** shift;
      if ((x & 128) === 0) return result;
      shift += 7;
    }
    throw new Error("LEB128 太长");
  }
  /** 有符号 LEB128（只用来跳过，例如 i64 常量） */
  skipLeb() {
    for (let i = 0; i < 10; i++) if ((this.byte() & 128) === 0) return;
    throw new Error("LEB128 太长");
  }
  vec() {
    const n = this.u32();
    if (n > MAX_VECTOR) throw new Error("向量太长：" + n);
    return n;
  }
  name() {
    const n = this.vec();
    if (this.p + n > this.end) throw new Error("名字越界");
    const s = new TextDecoder("utf-8", { fatal: false }).decode(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  }
  limits() {
    const flag = this.byte();
    const min = this.u32();
    const max = flag & 1 ? this.u32() : null;
    return { min, max, shared: (flag & 2) !== 0 };
  }
  /** 常量表达式（全局的初值、数据段的偏移）：跳到 end */
  skipConstExpr() {
    for (let guard = 0; guard < 64; guard++) {
      const op = this.byte();
      if (op === 11) return;
      if (op === 65 || op === 66 || op === 35 || op === 210) this.skipLeb();
      else if (op === 67) this.p += 4;
      else if (op === 68) this.p += 8;
      else if (op === 208) this.byte();
      else if (op === 253) {
        this.u32();
        this.p += 16;
      }
    }
    throw new Error("常量表达式太长");
  }
}
function sigText(t) {
  if (!t) return "";
  return "(" + t.params.join(", ") + ") → " + (t.results.length === 0 ? "void" : t.results.join(", "));
}
const SIGNER = /sign|encrypt|decrypt|crypt|hash|md5|sha|hmac|aes|sm[234]|token|encode|decode|digest|nonce|cipher|verify|key/i;
function inspectWasm(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 97 || bytes[2] !== 115 || bytes[3] !== 109) throw new Error("不是 WASM 模块（开头不是 \\0asm）");
  const version = bytes[4] | bytes[5] << 8 | bytes[6] << 16 | bytes[7] << 24;
  const info = {
    size: bytes.length,
    version,
    sections: [],
    types: [],
    imports: [],
    exports: [],
    functions: { imported: 0, defined: 0 },
    memories: [],
    tables: 0,
    globals: 0,
    start: null,
    dataSegments: 0,
    customSections: [],
    producers: [],
    toolchain: null,
    signerLike: []
  };
  const funcTypeIdx = [];
  const names = /* @__PURE__ */ new Map();
  const r = new Reader(bytes, 8);
  let sections = 0;
  while (r.p < bytes.length) {
    if (++sections > 4096) throw new Error("段太多");
    const id = r.byte();
    const size = r.u32();
    const start = r.p;
    const end = start + size;
    if (end > bytes.length) throw new Error("第 " + sections + " 段越界");
    const s = new Reader(bytes, start, end);
    let name = SECTION_NAMES[id] ?? "unknown-" + id;
    try {
      switch (id) {
        case 0: {
          const cname = s.name();
          name = "custom:" + cname;
          info.customSections.push(cname);
          if (cname === "name") {
            while (s.p < end) {
              const sub = s.byte();
              const subSize = s.u32();
              const subEnd = s.p + subSize;
              if (sub === 1) {
                const n = s.vec();
                for (let i = 0; i < n; i++) {
                  const idx = s.u32();
                  names.set(idx, s.name());
                }
              }
              s.p = subEnd;
            }
          } else if (cname === "producers") {
            const n = s.vec();
            for (let i = 0; i < n; i++) {
              const field = s.name();
              const m = s.vec();
              for (let j = 0; j < m; j++) {
                const v = s.name();
                const ver = s.name();
                info.producers.push(field + ": " + v + (ver ? " " + ver : ""));
              }
            }
          }
          break;
        }
        case 1: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const form = s.byte();
            if (form !== 96) throw new Error("不认识的类型 0x" + form.toString(16));
            const params = Array.from({ length: s.vec() }, () => valType(s.byte()));
            const results = Array.from({ length: s.vec() }, () => valType(s.byte()));
            info.types.push({ params, results });
          }
          break;
        }
        case 2: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const module = s.name();
            const nm = s.name();
            const k = s.byte();
            const kind = KINDS[k] ?? "func";
            if (k === 0) {
              const ti = s.u32();
              funcTypeIdx.push(ti);
              info.functions.imported++;
              info.imports.push({ module, name: nm, kind, detail: sigText(info.types[ti]), type: info.types[ti] });
            } else if (k === 1) {
              const et = valType(s.byte());
              const l = s.limits();
              info.tables++;
              info.imports.push({ module, name: nm, kind, detail: et + " " + l.min + (l.max !== null ? "–" + l.max : "") });
            } else if (k === 2) {
              const l = s.limits();
              info.memories.push({ ...l, imported: true });
              info.imports.push({ module, name: nm, kind, detail: l.min + (l.max !== null ? "–" + l.max : "") + " 页" + (l.shared ? "（共享）" : "") });
            } else if (k === 3) {
              const vt = valType(s.byte());
              const mut = s.byte();
              info.globals++;
              info.imports.push({ module, name: nm, kind, detail: (mut ? "mut " : "") + vt });
            } else if (k === 4) {
              s.byte();
              s.u32();
              info.imports.push({ module, name: nm, kind, detail: "" });
            } else throw new Error("不认识的导入种类 " + k);
          }
          break;
        }
        case 3: {
          const n = s.vec();
          for (let i = 0; i < n; i++) funcTypeIdx.push(s.u32());
          info.functions.defined = n;
          break;
        }
        case 4: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            s.byte();
            s.limits();
          }
          info.tables += n;
          break;
        }
        case 5: {
          const n = s.vec();
          for (let i = 0; i < n; i++) info.memories.push({ ...s.limits(), imported: false });
          break;
        }
        case 6: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            s.byte();
            s.byte();
            s.skipConstExpr();
          }
          info.globals += n;
          break;
        }
        case 7: {
          const n = s.vec();
          for (let i = 0; i < n; i++) {
            const nm = s.name();
            const k = s.byte();
            const index = s.u32();
            const kind = KINDS[k] ?? "func";
            const ex = { name: nm, kind, index };
            if (k === 0) ex.type = info.types[funcTypeIdx[index]];
            info.exports.push(ex);
          }
          break;
        }
        case 8:
          info.start = s.u32();
          break;
        case 11:
          info.dataSegments = s.vec();
          break;
        default:
          break;
      }
    } catch (e) {
      throw new Error((SECTION_NAMES[id] ?? id) + " 段：" + String(e?.message ?? e));
    }
    info.sections.push({ id, name, size });
    r.p = end;
  }
  for (const ex of info.exports) {
    if (ex.kind !== "func") continue;
    ex.type ??= info.types[funcTypeIdx[ex.index]];
    const nm = names.get(ex.index);
    if (nm && nm !== ex.name) ex.internalName = nm;
  }
  const modules = new Set(info.imports.map((i) => i.module));
  const importNames = info.imports.map((i) => i.name).join(" ");
  info.toolchain = /__wbindgen|__wbg_/.test(importNames) ? "wasm-bindgen（Rust）" : modules.has("wasi_snapshot_preview1") || modules.has("wasi_unstable") ? "WASI" : modules.has("go") || modules.has("gojs") ? "Go" : /emscripten|_emscripten_|__syscall|invoke_/.test(importNames) || modules.has("env") && modules.has("wasi_snapshot_preview1") ? "Emscripten" : info.producers.some((p) => /rustc/.test(p)) ? "Rust" : info.producers.some((p) => /clang|C\b|C\+\+/.test(p)) ? "C/C++" : null;
  info.signerLike = info.exports.filter((e) => e.kind === "func" && (SIGNER.test(e.name) || SIGNER.test(e.internalName ?? ""))).map((e) => e.name);
  return info;
}
function memoryText(bytes) {
  let n = bytes.indexOf(0);
  if (n < 0) n = bytes.length;
  const head = bytes.slice(0, n);
  const printable = head.length >= 2 && head.every((b) => b >= 32 && b < 127 || b === 9 || b === 10 || b === 13 || b >= 128);
  if (printable) {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(head)), printable: true };
    } catch {
    }
  }
  return { text: bytes.slice(0, 64).map((b) => b.toString(16).padStart(2, "0")).join(" "), printable: false };
}
const NATIVE_GROUP_TEXT = { string: "字符串与编码", time: "时间与随机数", crypto: "加密与字节", io: "请求与存储" };
const NATIVES = [
  { label: "String.fromCharCode", expression: "String.fromCharCode", group: "string", result: "compute" },
  { label: "charCodeAt", expression: "String.prototype.charCodeAt", group: "string", result: "compute" },
  { label: "charAt", expression: "String.prototype.charAt", group: "string", result: "compute" },
  { label: "substring", expression: "String.prototype.substring", group: "string", result: "compute" },
  { label: "substr", expression: "String.prototype.substr", group: "string", result: "compute" },
  { label: "slice", expression: "String.prototype.slice", group: "string", result: "compute" },
  { label: "split", expression: "String.prototype.split", group: "string", result: "compute" },
  { label: "concat", expression: "String.prototype.concat", group: "string", result: "compute" },
  { label: "replace", expression: "String.prototype.replace", group: "string", result: "compute" },
  { label: "join", expression: "Array.prototype.join", group: "string", result: "compute" },
  { label: "btoa", expression: "btoa", group: "string", result: "compute" },
  { label: "atob", expression: "atob", group: "string", result: "compute" },
  { label: "encodeURIComponent", expression: "encodeURIComponent", group: "string", result: "compute" },
  { label: "decodeURIComponent", expression: "decodeURIComponent", group: "string", result: "compute" },
  { label: "encodeURI", expression: "encodeURI", group: "string", result: "compute" },
  { label: "escape", expression: "escape", group: "string", result: "compute" },
  { label: "unescape", expression: "unescape", group: "string", result: "compute" },
  { label: "parseInt", expression: "parseInt", group: "string", result: "compute" },
  { label: "Number#toString", expression: "Number.prototype.toString", group: "string", result: "compute" },
  { label: "JSON.stringify", expression: "JSON.stringify", group: "string", result: "compute" },
  { label: "JSON.parse", expression: "JSON.parse", group: "string", result: "none" },
  { label: "Date.now", expression: "Date.now", group: "time", result: "step" },
  { label: "Date#getTime", expression: "Date.prototype.getTime", group: "time", result: "step" },
  { label: "performance.now", expression: "Performance.prototype.now", group: "time", result: "step" },
  { label: "Math.random", expression: "Math.random", group: "time", result: "step" },
  { label: "crypto.getRandomValues", expression: "Crypto.prototype.getRandomValues", group: "crypto", result: "none" },
  { label: "crypto.subtle.digest", expression: "SubtleCrypto.prototype.digest", group: "crypto", result: "none" },
  { label: "TextEncoder#encode", expression: "TextEncoder.prototype.encode", group: "crypto", result: "compute" },
  { label: "TextDecoder#decode", expression: "TextDecoder.prototype.decode", group: "crypto", result: "compute" },
  { label: "XMLHttpRequest#open", expression: "XMLHttpRequest.prototype.open", group: "io", result: "none" },
  { label: "XMLHttpRequest#setRequestHeader", expression: "XMLHttpRequest.prototype.setRequestHeader", group: "io", result: "none" },
  { label: "XMLHttpRequest#send", expression: "XMLHttpRequest.prototype.send", group: "io", result: "none" },
  { label: "fetch", expression: "fetch", group: "io", result: "none" },
  { label: "sendBeacon", expression: "Navigator.prototype.sendBeacon", group: "io", result: "none" },
  { label: "document.cookie=", expression: 'Object.getOwnPropertyDescriptor(Document.prototype, "cookie").set', group: "io", result: "none" },
  { label: "localStorage.setItem", expression: "Storage.prototype.setItem", group: "io", result: "none" }
];
const UNSTABLE = /\b(Date\.now|performance\.now|Math\.random|new Date|getRandomValues)\b/;
function buildCallReader(source, ast, offset, interpreters) {
  let best = null;
  const visit = (n) => {
    if (!n || typeof n.type !== "string" || typeof n.start !== "number" || n.start > offset || n.end <= offset) return;
    if (libExports.isCallExpression(n) || libExports.isNewExpression(n)) {
      const c = n.callee;
      const at = libExports.isMemberExpression(c) ? c.property.start : c.start;
      if (at === offset || n.start === offset) best = n;
    }
    for (const k of libExports.VISITOR_KEYS[n.type] ?? []) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(visit);
      else visit(v);
    }
  };
  visit(ast.program);
  const call = best;
  if (!call) return { error: "这个位置找不到调用表达式" };
  const src = (n) => n && typeof n.start === "number" && typeof n.end === "number" ? source.slice(n.start, n.end) : null;
  const stable = (s) => s === null ? "" : UNSTABLE.test(s) ? "" : s;
  const argTexts = (list2) => list2.some((a) => libExports.isSpreadElement(a)) ? null : list2.map((a) => stable(src(a)));
  const callee = call.callee;
  const name = libExports.isMemberExpression(callee) ? libExports.isIdentifier(callee.property) && !callee.computed ? callee.property.name : libExports.isStringLiteral(callee.property) ? callee.property.value : null : null;
  let receiver = null, args = null, spread = null;
  let shape;
  if (libExports.isNewExpression(call)) {
    shape = "new";
    args = argTexts(call.arguments);
  } else if (libExports.isMemberExpression(callee) && src(callee) === "Reflect.apply" && call.arguments.length >= 3) {
    shape = "reflect";
    receiver = stable(src(call.arguments[1])) || null;
    spread = stable(src(call.arguments[2])) || null;
  } else if (name === "apply" && call.arguments.length <= 2) {
    shape = "apply";
    receiver = call.arguments[0] ? stable(src(call.arguments[0])) || null : null;
    spread = call.arguments[1] ? stable(src(call.arguments[1])) || null : "[]";
  } else if (name === "call") {
    shape = "call";
    receiver = call.arguments[0] ? stable(src(call.arguments[0])) || null : null;
    args = argTexts(call.arguments.slice(1));
  } else if (libExports.isMemberExpression(callee)) {
    shape = "method";
    receiver = stable(src(callee.object)) || null;
    args = argTexts(call.arguments);
  } else {
    shape = "plain";
    args = argTexts(call.arguments);
  }
  let pc = null;
  for (const v of interpreters) {
    if (!v.fn || offset < v.fn.start || offset >= v.fn.end) {
      const h = v.dispatch === "table" ? v.handlers.find((x) => x.start !== null && x.end !== null && offset >= x.start && offset < x.end) : null;
      if (h && h.stateParam && v.stateBase && v.pc.startsWith(v.stateBase + ".")) {
        pc = h.stateParam + v.pc.slice(v.stateBase.length);
        break;
      }
      continue;
    }
    pc = v.pc;
    break;
  }
  let resultExpr = null;
  const parentOf = (target) => {
    let found = null;
    const walk2 = (n) => {
      if (found || !n || typeof n.type !== "string" || typeof n.start !== "number" || n.start > target.start || n.end < target.end) return;
      for (const k of libExports.VISITOR_KEYS[n.type] ?? []) {
        const v = n[k];
        const list2 = Array.isArray(v) ? v : [v];
        if (list2.includes(target)) {
          found = n;
          return;
        }
        list2.forEach(walk2);
      }
    };
    walk2(ast.program);
    return found;
  };
  const parent = parentOf(call);
  if (libExports.isAssignmentExpression(parent) && parent.right === call && parent.operator === "=") resultExpr = src(parent.left);
  else if (libExports.isVariableDeclarator(parent) && parent.init === call && libExports.isIdentifier(parent.id)) resultExpr = parent.id.name;
  else if (libExports.isCallExpression(parent) && libExports.isMemberExpression(parent.callee) && libExports.isIdentifier(parent.callee.property, { name: "push" }) && parent.arguments[parent.arguments.length - 1] === call) {
    const s = src(parent.callee.object);
    if (s) resultExpr = s + "[" + s + ".length-1]";
  }
  const parts = { receiver, args, spread, pc };
  return { expr: readerExpression(parts), parts, resultExpr, shape, callStart: call.start ?? offset };
}
function decodePreview(p) {
  if (!Array.isArray(p)) return { ok: false };
  switch (p[0]) {
    case "s":
      return p.length > 2 ? { ok: false } : { ok: true, value: String(p[1]) };
    case "n":
      return { ok: true, value: Number(p[1]) };
    case "b":
      return { ok: true, value: !!p[1] };
    case "u":
      return { ok: true, value: void 0 };
    case "z":
      return { ok: true, value: null };
    case "t": {
      const len = Number(p[2]);
      const items = Array.isArray(p[3]) ? p[3] : null;
      return items && items.length === len && items.every((x) => typeof x === "number") ? { ok: true, value: items } : { ok: false };
    }
    case "a": {
      const len = Number(p[1]);
      const items = Array.isArray(p[2]) ? p[2] : null;
      if (!items || items.length !== len) return { ok: false };
      const out = [];
      for (const x of items) {
        const d = decodePreview(x);
        if (!d.ok) return { ok: false };
        out.push(d.value);
      }
      return { ok: true, value: out };
    }
    default:
      return { ok: false };
  }
}
function previewText(p, max = 160) {
  if (!Array.isArray(p)) return "?";
  const cut = (s) => s.length > max ? s.slice(0, max) + "…" : s;
  switch (p[0]) {
    case "s":
      return cut(JSON.stringify(String(p[1]))) + (p.length > 2 ? "（共 " + p[2] + " 字）" : "");
    case "n":
      return String(p[1]);
    case "b":
      return String(p[1]);
    case "u":
      return "undefined";
    case "z":
      return "null";
    case "g":
      return String(p[1]) + "n";
    case "y":
      return "Symbol";
    case "f":
      return "ƒ " + (p[1] || "(匿名)");
    case "a":
      return Array.isArray(p[2]) ? cut("[" + p[2].map((x) => previewText(x, 40)).join(", ") + "]") + (Number(p[1]) > p[2].length ? "…（共 " + p[1] + " 项）" : "") : "Array(" + p[1] + ")";
    case "t":
      return String(p[1]).replace(/^\[object |\]$/g, "") + "(" + p[2] + ") [" + p[3].join(", ") + (Number(p[2]) > p[3].length ? ", …" : "") + "]";
    case "o":
      return String(p[1]).replace(/^\[object |\]$/g, "");
    case "x":
      return "（读不到：" + String(p[1]) + "）";
    default:
      return "?";
  }
}
function previewStrings(p) {
  if (!Array.isArray(p)) return [];
  if (p[0] === "s") return [String(p[1])];
  if (p[0] === "n") return [String(p[1])];
  if (p[0] === "a" && Array.isArray(p[2])) return p[2].flatMap(previewStrings);
  if (p[0] === "t" && Array.isArray(p[3])) return [p[3].join(",")];
  return [];
}
function computeNativeResult(label, recv, args) {
  const str = (v) => typeof v === "string";
  try {
    switch (label) {
      case "String.fromCharCode":
        return args.every((a) => typeof a === "number") ? { value: String.fromCharCode(...args) } : null;
      case "charCodeAt":
        return str(recv) ? { value: recv.charCodeAt(args[0]) } : null;
      case "charAt":
        return str(recv) ? { value: recv.charAt(args[0]) } : null;
      case "substring":
        return str(recv) ? { value: recv.substring(args[0], args[1]) } : null;
      case "substr":
        return str(recv) ? { value: recv.substr(args[0], args[1]) } : null;
      case "slice":
        return str(recv) ? { value: recv.slice(args[0], args[1]) } : null;
      case "split":
        return str(recv) && (args[0] === void 0 || str(args[0])) ? { value: recv.split(args[0], args[1]) } : null;
      case "concat":
        return str(recv) && args.every((a) => a === null || ["string", "number", "boolean", "undefined"].includes(typeof a)) ? { value: recv.concat(...args) } : null;
      case "replace":
        return str(recv) && str(args[0]) && str(args[1]) ? { value: recv.replace(args[0], args[1]) } : null;
      case "join":
        return Array.isArray(recv) && recv.every((x) => x === null || ["string", "number", "boolean", "undefined"].includes(typeof x)) && (args[0] === void 0 || str(args[0])) ? { value: recv.join(args[0]) } : null;
      case "btoa":
        return str(args[0]) ? { value: btoa(args[0]) } : null;
      case "atob":
        return str(args[0]) ? { value: atob(args[0]) } : null;
      case "encodeURIComponent":
        return args.length ? { value: encodeURIComponent(args[0]) } : null;
      case "decodeURIComponent":
        return str(args[0]) ? { value: decodeURIComponent(args[0]) } : null;
      case "encodeURI":
        return args.length ? { value: encodeURI(args[0]) } : null;
      case "escape":
        return str(args[0]) ? { value: escape(args[0]) } : null;
      case "unescape":
        return str(args[0]) ? { value: unescape(args[0]) } : null;
      case "parseInt":
        return str(args[0]) || typeof args[0] === "number" ? { value: parseInt(String(args[0]), args[1]) } : null;
      case "Number#toString":
        return typeof recv === "number" ? { value: recv.toString(args[0]) } : null;
      case "JSON.stringify":
        return args.length === 1 ? { value: JSON.stringify(args[0]) } : null;
      case "TextEncoder#encode":
        return str(args[0]) ? { value: Array.from(new TextEncoder().encode(args[0])) } : null;
      case "TextDecoder#decode":
        return Array.isArray(args[0]) && args[0].every((x) => typeof x === "number") ? { value: new TextDecoder().decode(Uint8Array.from(args[0])) } : null;
      default:
        return null;
    }
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}
const toPreview = (v) => {
  if (typeof v === "string") return ["s", v];
  if (typeof v === "number") return ["n", String(v)];
  if (typeof v === "boolean") return ["b", v];
  if (v === void 0) return ["u"];
  if (v === null) return ["z"];
  if (Array.isArray(v)) return ["a", v.length, v.slice(0, 64).map(toPreview)];
  return ["o", Object.prototype.toString.call(v)];
};
const USES_RECEIVER = /* @__PURE__ */ new Set(["charCodeAt", "charAt", "substring", "substr", "slice", "split", "concat", "replace", "join", "Number#toString"]);
function rowValues(row) {
  const out = { receiver: null, args: [], result: null, pc: null, resultFrom: "none", error: row.error ?? null, memory: [] };
  if (!row.data) return out;
  let d;
  try {
    d = JSON.parse(row.data);
  } catch {
    return { ...out, error: "读到的数据无法解析" };
  }
  if (row.kind === "op") {
    const [pc, op, top, second, depth] = d;
    out.pc = pc && pc[0] === "n" ? Number(pc[1]) : null;
    out.args = [op, top, second, depth].filter(Boolean);
    return out;
  }
  if (row.kind === "wasm") {
    out.args = Array.isArray(d.a) ? d.a : [];
    try {
      const m = row.mem ? JSON.parse(row.mem) : {};
      for (const [k, bytes] of Object.entries(m)) {
        const a = out.args[Number(k)];
        out.memory.push({ where: "参数 " + (Number(k) + 1), address: a && a[0] === "n" ? Number(a[1]) : -1, ...memoryText(bytes) });
      }
    } catch {
    }
    if (row.result) {
      try {
        out.result = JSON.parse(row.result);
        out.resultFrom = "page";
      } catch {
      }
      try {
        if (row.memResult && out.result && out.result[0] === "n") out.memory.push({ where: "返回值", address: Number(out.result[1]), ...memoryText(JSON.parse(row.memResult)) });
      } catch {
      }
    }
    return out;
  }
  out.receiver = Array.isArray(d.r) ? d.r : null;
  out.args = Array.isArray(d.a) ? d.a : [];
  out.pc = Array.isArray(d.pc) && d.pc[0] === "n" ? Number(d.pc[1]) : null;
  if (row.result) {
    try {
      out.result = JSON.parse(row.result);
      out.resultFrom = "page";
    } catch {
    }
    return out;
  }
  const recv = !USES_RECEIVER.has(row.label) ? { ok: true, value: void 0 } : out.receiver ? decodePreview(out.receiver) : { ok: true, value: void 0 };
  const args = out.args.map(decodePreview);
  if (recv.ok && args.every((a) => a.ok)) {
    const r = computeNativeResult(row.label, recv.value, args.map((a) => a.value));
    if (r && "value" in r) {
      out.result = toPreview(r.value);
      out.resultFrom = "computed";
    } else if (r && "error" in r) {
      out.result = ["x", "抛错：" + r.error];
      out.resultFrom = "computed";
    }
  }
  return out;
}
function rowMatches(v, needle) {
  if (!needle) return false;
  const all = [v.receiver, ...v.args, v.result].flatMap(previewStrings);
  return all.some((s) => s.includes(needle)) || v.memory.some((m) => m.printable && m.text.includes(needle));
}
function inputsOf(values, i) {
  const me = values[i];
  const ins = [me.receiver, ...me.args];
  const strs = ins.flatMap((p) => p && p[0] === "s" ? [String(p[1])] : p && p[0] === "a" && Array.isArray(p[2]) ? p[2].filter((x) => x && x[0] === "s").map((x) => String(x[1])) : []).concat(me.memory.filter((m) => m.printable && m.where !== "返回值").map((m) => m.text));
  const nums = new Set(ins.flatMap((p) => p && p[0] === "n" ? [String(p[1])] : p && p[0] === "a" && Array.isArray(p[2]) ? p[2].filter((x) => x && x[0] === "n").map((x) => String(x[1])) : []));
  const out = [];
  for (let j = i - 1; j >= 0 && j >= i - 200; j--) {
    const r = values[j].result;
    if (!r) continue;
    if (r[0] === "s" && String(r[1]).length >= 2 && strs.some((s) => s.includes(String(r[1])))) out.push(j);
    else if (r[0] === "n" && nums.has(String(r[1]))) out.push(j);
  }
  return out;
}
const MAX_SHOWN = 4e3;
function initVmPanel(ctx) {
  const root = document.getElementById("vm-pane");
  if (!root) throw new Error("vm-pane missing");
  root.innerHTML = "";
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== void 0) e.textContent = text;
    return e;
  };
  const bar = el("div", "pane-bar");
  const title = el("span", "pane-title", "虚拟机");
  const btnStart = el("button", "vm-btn", "开始记录");
  const btnStop = el("button", "vm-btn", "停止");
  btnStop.disabled = true;
  const status = el("span", "vm-status", "");
  bar.append(title, btnStart, btnStop, status);
  const body = el("div", "vm-body");
  const side = el("div", "vm-side");
  const main = el("div", "vm-main");
  body.append(side, main);
  root.append(bar, body);
  const list2 = el("div", "vm-list");
  const opts = el("div", "vm-opts");
  side.append(list2, opts);
  const groups = {};
  const groupBox = el("div", "vm-opt-group");
  groupBox.append(el("div", "req-hint", "记录哪些原生函数的调用（调用时停一下、读完立刻继续，不改页面）："));
  for (const g2 of Object.keys(NATIVE_GROUP_TEXT)) {
    const lab = el("label", "vm-check");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = true;
    groups[g2] = cb;
    const names = NATIVES.filter((n) => n.group === g2).map((n) => n.label).join("、");
    lab.title = names;
    lab.append(cb, document.createTextNode(" " + NATIVE_GROUP_TEXT[g2]));
    groupBox.appendChild(lab);
  }
  const wasmLab = el("label", "vm-check");
  const wasmBox = el("input");
  wasmBox.type = "checkbox";
  wasmBox.checked = true;
  wasmLab.title = "开始记录时找到页面里全部 WASM 实例，在导出函数上设断点：记下调用方、参数、返回值，数字参数与返回值当作地址读内存里的内容";
  wasmLab.append(wasmBox, document.createTextNode(" WASM 导出函数的调用"));
  groupBox.appendChild(wasmLab);
  const onlyLab = el("label", "vm-check");
  const onlyBox = el("input");
  onlyBox.type = "checkbox";
  onlyBox.checked = true;
  onlyLab.append(onlyBox, document.createTextNode(" 只记录选中脚本里发起的调用"));
  const opBox = el("div", "vm-opt-group");
  const opLab = el("label", "vm-check");
  const opOn = el("input");
  opOn.type = "checkbox";
  opLab.append(opOn, document.createTextNode(" 按指令地址逐条记录"));
  const vmSel = el("select", "vm-select");
  const from = el("input", "vm-num");
  const to = el("input", "vm-num");
  from.type = to.type = "number";
  from.placeholder = "起";
  to.placeholder = "止";
  const opRow = el("div", "vm-op-row");
  opRow.append(vmSel, el("span", "", " 地址 "), from, el("span", "", " – "), to);
  opBox.append(opLab, opRow, el("div", "req-hint", "取指语句上设条件断点，pc 在范围里才停。页面每执行一条指令都要判断一次（实测约 0.3 毫秒），范围要窄；可以先只记原生函数，从记录的 pc 一列挑范围。"));
  const limRow = el("div", "vm-op-row");
  const maxRows = el("input", "vm-num");
  const maxSec = el("input", "vm-num");
  maxRows.type = maxSec.type = "number";
  maxRows.value = "3000";
  maxSec.value = "120";
  limRow.append(el("span", "", "上限 "), maxRows, el("span", "", " 条，"), maxSec, el("span", "", " 秒"));
  opts.append(groupBox, onlyLab, opBox, limRow);
  const searchRow = el("div", "vm-search-row");
  const search = el("input", "vm-search");
  search.type = "search";
  search.placeholder = "查找值（例如请求里签名的值、它的一部分）";
  const matchInfo = el("span", "vm-status", "");
  const onlyMatchLab = el("label", "vm-check");
  const onlyMatch = el("input");
  onlyMatch.type = "checkbox";
  onlyMatchLab.append(onlyMatch, document.createTextNode(" 只看匹配"));
  const btnClear = el("button", "vm-btn", "清空");
  searchRow.append(search, matchInfo, onlyMatchLab, btnClear);
  const table = el("div", "vm-table");
  const detail = el("div", "vm-detail");
  main.append(searchRow, table, detail);
  table.appendChild(el("div", "empty-state", "选中脚本、点「开始记录」，再在页面上操作（例如触发要签名的请求）。记录的是原生函数的调用：谁调用的、参数、结果"));
  let rows = [];
  let values = [];
  const bySeq = /* @__PURE__ */ new Map();
  let selectedIdx = -1;
  let recording = false;
  let traceVms = [];
  let pending = null;
  function send(msg) {
    const port = ctx.getPort();
    if (!port) throw new Error("与后台的连接断开了");
    port.postMessage({ ...msg, tabId: ctx.tabId });
  }
  function request(msg, type) {
    return new Promise((resolve, reject2) => {
      pending = { type, resolve };
      try {
        send(msg);
      } catch (e) {
        pending = null;
        reject2(e);
      }
      setTimeout(() => {
        if (pending?.type === type) {
          pending = null;
          reject2(new Error("后台没有回复"));
        }
      }, 3e4);
    });
  }
  function renderList() {
    list2.innerHTML = "";
    vmSel.innerHTML = "";
    const s = ctx.selected();
    if (!s) {
      list2.appendChild(el("div", "empty-state", "先在左侧选一个脚本"));
      return;
    }
    const head = el("div", "req-hint", s.name + "：" + (s.noView ? "还原视图还没生成（点「还原」或下断点后自动生成），生成后列出认出的解释器" : s.interpreters.length ? "认出 " + s.interpreters.length + " 个 JSVMP 解释器" : "没有认出 JSVMP 解释器（不影响记录原生函数的调用）"));
    list2.appendChild(head);
    s.interpreters.forEach((v, i) => {
      const box = el("div", "vm-item");
      const how = v.dispatch === "switch" ? "switch" : v.dispatch === "table" ? "处理函数表" : "if 树";
      const line1 = el("div", "vm-item-head", "#" + (i + 1) + " " + (v.fnName ?? "(匿名函数)") + " · " + how + " · " + v.handlers.length + " 个分支 · 第 " + (v.fetch.lineNumber + 1) + " 行");
      const go = el("button", "vm-btn small", "定位");
      go.addEventListener("click", () => {
        if (!s.runtimeId) {
          ctx.log("warn", "定位解释器：" + s.why);
          return;
        }
        void ctx.jump(cdpLoc(s, v.fetch.lineNumber, v.fetch.columnNumber)).then((why) => {
          if (why) ctx.log("warn", "定位解释器：" + why);
        });
      });
      line1.appendChild(go);
      const line2 = el("div", "vm-item-sub", "指令指针 " + v.pc + "，取指 " + v.opcode + (v.stack ? "，栈 " + v.stack : "") + (v.programLength !== null ? "，字节码 " + v.programLength + " 项" : ""));
      const hist = Object.entries(v.histogram).sort((a, b) => b[1] - a[1]).map(([k, n]) => VM_KIND_TEXT[k] + " " + n).join("、");
      const line3 = el("div", "vm-item-sub", "分支类别（按代码形状推测）：" + hist);
      box.append(line1, line2, line3);
      list2.appendChild(box);
      const o = el("option");
      o.value = String(i);
      o.textContent = "#" + (i + 1) + " " + (v.fnName ?? "(匿名)") + "（" + v.pc + "）";
      vmSel.appendChild(o);
    });
    opOn.disabled = vmSel.disabled = from.disabled = to.disabled = s.interpreters.length === 0;
    if (s.interpreters.length === 0) opOn.checked = false;
  }
  function cdpLoc(s, line, col) {
    return { scriptId: s.runtimeId, lineNumber: line + s.startLine, columnNumber: line === 0 ? col + s.startColumn : col };
  }
  function setStatus2(text) {
    status.textContent = text;
  }
  async function start() {
    const s = ctx.selected();
    if (!s) {
      setStatus2("先在左侧选一个脚本");
      return;
    }
    if (!s.runtimeId) {
      setStatus2(s.why);
      return;
    }
    const natives = NATIVES.filter((n) => groups[n.group].checked).map((n) => ({ label: n.label, expression: n.expression, result: n.result }));
    const ops = [];
    traceVms = s.interpreters;
    if (opOn.checked && s.interpreters.length) {
      const i = Number(vmSel.value) || 0;
      const v = s.interpreters[i];
      const f = from.value.trim() === "" ? null : Number(from.value);
      const tt = to.value.trim() === "" ? null : Number(to.value);
      const loc = cdpLoc(s, v.fetch.lineNumber, v.fetch.columnNumber);
      ops.push({ label: String(i), ...loc, condition: rangeCondition(v.pc, f, tt), expr: dispatchExpression(v) });
    }
    if (natives.length === 0 && ops.length === 0 && !wasmBox.checked) {
      setStatus2("什么也没选");
      return;
    }
    const plan = { natives, scriptIds: onlyBox.checked ? [s.runtimeId] : [], ops, wasm: wasmBox.checked, maxRows: Math.max(10, Number(maxRows.value) || 3e3), maxMs: Math.max(5, Number(maxSec.value) || 120) * 1e3 };
    rows = [];
    values = [];
    bySeq.clear();
    selectedIdx = -1;
    renderTable();
    detail.innerHTML = "";
    btnStart.disabled = true;
    setStatus2("正在设断点…");
    try {
      const res = await request({ type: "vm-trace-start", plan }, "vm-trace-start-response");
      const d = res && res.data;
      if (!d || !d.success) throw new Error(d && d.error || "后台没有开始记录");
      const okN = d.natives.filter((n) => n.ok).length;
      const bad = d.natives.filter((n) => !n.ok).map((n) => n.label + "（" + n.error + "）");
      const wrapped = d.natives.filter((n) => n.entry).map((n) => n.label);
      const opsOk = d.ops.filter((o) => o.ok).length;
      const wasmOk = (d.wasm ?? []).filter((w) => w.ok).length;
      if (okN + opsOk + wasmOk === 0) throw new Error("一个断点也没设上：" + [...bad, ...(d.wasm ?? []).filter((w) => !w.ok).map((w) => w.error)].join("、"));
      recording = true;
      btnStop.disabled = false;
      setStatus2("记录中：" + okN + " 个原生函数" + (ops.length ? "，" + (opsOk ? "逐条记录指令" : "逐条记录没设上") : "") + (wasmBox.checked ? "，" + (wasmOk ? wasmOk + " 个 WASM 导出函数" : "WASM：" + ((d.wasm ?? [])[0]?.error ?? "没有导出函数")) : "") + "。去页面上操作，记完点「停止」");
      if (bad.length) ctx.log("warn", "虚拟机记录：这些函数没设上断点：" + bad.join("、"));
      if (wrapped.length) ctx.log("warn", "虚拟机记录：页面把这些原生函数换成了自己的函数，停在它们的入口读参数：" + wrapped.join("、"));
    } catch (e) {
      btnStart.disabled = false;
      setStatus2("没开始：" + String(e?.message ?? e));
    }
  }
  async function stop() {
    btnStop.disabled = true;
    try {
      await request({ type: "vm-trace-stop" }, "vm-trace-stop-response");
    } catch (e) {
      setStatus2("停止失败：" + String(e?.message ?? e));
    }
  }
  btnStart.addEventListener("click", () => {
    void start();
  });
  btnStop.addEventListener("click", () => {
    void stop();
  });
  btnClear.addEventListener("click", () => {
    rows = [];
    values = [];
    bySeq.clear();
    selectedIdx = -1;
    detail.innerHTML = "";
    renderTable();
  });
  search.addEventListener("input", () => renderTable());
  onlyMatch.addEventListener("change", () => renderTable());
  function opText(r, v) {
    const vm = traceVms[Number(r.label)];
    const [op, top, second, depth] = v.args;
    const code = op && op[0] === "n" ? Number(op[1]) : null;
    const h = vm && code !== null ? vm.handlers.find((x) => x.labels.includes(code)) : null;
    return "指令 " + (code ?? "?") + (h ? "（" + VM_KIND_TEXT[h.kind] + (h.detail ? " " + h.detail : "") + "）" : "") + " · 栈顶 " + previewText(top, 60) + " · 次栈顶 " + previewText(second, 60) + " · 栈深 " + previewText(depth);
  }
  function cells(i) {
    const r = rows[i];
    const v = values[i];
    const row = el("div", "vm-row" + (i === selectedIdx ? " active" : "") + (r.kind === "op" ? " op" : ""));
    row.dataset.idx = String(i);
    row.append(el("span", "vm-c-seq", "#" + r.seq), el("span", "vm-c-t", r.t + "ms"));
    if (r.kind === "wasm") {
      const memArg = (k) => {
        const m = v.memory.find((x) => x.where === "参数 " + (k + 1));
        return m && m.printable ? " @" + JSON.stringify(m.text.length > 40 ? m.text.slice(0, 40) + "…" : m.text) : "";
      };
      const mr = v.memory.find((x) => x.where === "返回值");
      row.append(
        el("span", "vm-c-name", wasmLabel(r.label)),
        el("span", "vm-c-pc", "WASM"),
        el("span", "vm-c-in", "(" + v.args.map((a, k) => previewText(a, 40) + memArg(k)).join(", ") + ")"),
        el("span", "vm-c-out", v.result ? "→ " + previewText(v.result, 60) + (mr && mr.printable ? " @" + JSON.stringify(mr.text.slice(0, 60)) : "") : r.error ? "（" + r.error.slice(0, 60) + "）" : "")
      );
    } else if (r.kind === "native") {
      row.append(el("span", "vm-c-name", r.label), el("span", "vm-c-pc", v.pc !== null ? "pc " + v.pc : ""));
      const ins = [v.receiver && v.receiver[0] !== "u" && v.receiver[0] !== "x" && USES_THIS.has(r.label) ? previewText(v.receiver, 80) + "." : "", "(" + v.args.map((a) => previewText(a, 80)).join(", ") + ")"].join("");
      row.append(el("span", "vm-c-in", ins), el("span", "vm-c-out", v.result ? "→ " + previewText(v.result, 100) + (v.resultFrom === "computed" ? " ⓒ" : "") : r.error ? "（" + r.error.slice(0, 60) + "）" : ""));
    } else {
      row.append(el("span", "vm-c-name", "逐条"), el("span", "vm-c-pc", v.pc !== null ? "pc " + v.pc : ""), el("span", "vm-c-in", opText(r, v)), el("span", "vm-c-out", r.error ? "（" + r.error.slice(0, 60) + "）" : ""));
    }
    row.title = (r.fn || "(匿名)") + " @ 第 " + (r.lineNumber + 1) + " 行第 " + (r.columnNumber + 1) + " 列" + (v.resultFrom === "computed" ? "\nⓒ 结果是扩展按同样的输入算的（纯函数，不在页面里执行）" : "");
    return row;
  }
  function renderTable() {
    const needle = search.value;
    table.innerHTML = "";
    if (rows.length === 0) {
      table.appendChild(el("div", "empty-state", recording ? "记录中，还没有调用" : "还没有记录"));
      matchInfo.textContent = "";
      return;
    }
    let matched = 0;
    const frag = document.createDocumentFragment();
    let shown = 0;
    for (let i = 0; i < rows.length; i++) {
      const hit = !!needle && rowMatches(values[i], needle);
      if (hit) matched++;
      if (onlyMatch.checked && needle && !hit) continue;
      if (shown >= MAX_SHOWN) continue;
      const c = cells(i);
      if (hit) c.classList.add("hit");
      frag.appendChild(c);
      shown++;
    }
    table.appendChild(frag);
    if (shown >= MAX_SHOWN) table.appendChild(el("div", "req-hint", "只显示前 " + MAX_SHOWN + " 条"));
    matchInfo.textContent = needle ? "匹配 " + matched + " 条" : "共 " + rows.length + " 条";
  }
  table.addEventListener("click", (e) => {
    const row = e.target.closest(".vm-row");
    if (!row) return;
    select(Number(row.dataset.idx));
  });
  function select(i) {
    selectedIdx = i;
    table.querySelectorAll(".vm-row.active").forEach((x) => x.classList.remove("active"));
    const row = table.querySelector(`.vm-row[data-idx="${i}"]`);
    row?.classList.add("active");
    row?.scrollIntoView({ block: "nearest" });
    renderDetail(i);
  }
  function renderDetail(i) {
    detail.innerHTML = "";
    const r = rows[i];
    const v = values[i];
    if (!r) return;
    const head = el("div", "req-head", "#" + r.seq + " " + (r.kind === "native" ? r.label : r.kind === "wasm" ? "WASM " + wasmLabel(r.label) + "（调用方）" : "逐条记录") + " · " + (r.fn || "(匿名)") + " 第 " + (r.lineNumber + 1) + " 行");
    const go = el("button", "vm-btn small", "在还原后代码里定位");
    go.addEventListener("click", () => {
      void ctx.jump({ scriptId: r.scriptId, lineNumber: r.lineNumber, columnNumber: r.columnNumber }).then((why) => {
        if (why) ctx.log("warn", "定位：" + why);
      });
    });
    head.appendChild(go);
    detail.appendChild(head);
    const kv = (k, val) => {
      const d = el("div", "vm-kv");
      d.append(el("span", "vm-k", k), el("span", "vm-v", val));
      detail.appendChild(d);
    };
    if (r.kind === "wasm") {
      v.args.forEach((a, k) => kv("参数 " + (k + 1), previewText(a, 2e3)));
      kv("返回值", v.result ? previewText(v.result, 2e3) + "（单步跳出 wasm 函数后在调用方读的）" : "（没读到：调用方没有把结果存起来，或读法给不出）");
      for (const m of v.memory) kv(m.where + " @" + m.address, (m.printable ? JSON.stringify(m.text) : m.text) + (m.printable ? "" : "（十六进制，前 64 字节）"));
    } else if (r.kind === "native") {
      if (v.pc !== null) kv("pc", String(v.pc));
      if (v.receiver && v.receiver[0] !== "u") kv("接收者", previewText(v.receiver, 2e3));
      v.args.forEach((a, k) => kv("参数 " + (k + 1), previewText(a, 2e3)));
      kv("结果", v.result ? previewText(v.result, 2e3) + (v.resultFrom === "computed" ? "（扩展按同样的输入算的）" : "（单步越过调用后在页面里读的）") : "（没读：这个函数不在纯函数表里，或输入不全）");
    } else {
      kv("内容", opText(r, v));
    }
    if (r.error) kv("说明", r.error);
    const back = el("div", "vm-back");
    back.appendChild(el("div", "req-hint", "往回追：这条记录的输入来自哪些更早记录的输出（字符串是其中一段、数字相等）"));
    const seen = /* @__PURE__ */ new Set();
    const tree = (j, depth, into) => {
      for (const k of inputsOf(values, j).slice(0, 8)) {
        const line = el("div", "vm-back-line");
        line.style.paddingLeft = depth * 14 + "px";
        const vk = values[k];
        line.textContent = "← #" + rows[k].seq + " " + rows[k].label + "(" + vk.args.map((a) => previewText(a, 30)).join(", ") + ") → " + previewText(vk.result, 60);
        line.addEventListener("click", () => select(k));
        into.appendChild(line);
        if (depth < 4 && !seen.has(k)) {
          seen.add(k);
          tree(k, depth + 1, into);
        }
      }
    };
    tree(i, 0, back);
    if (back.childNodes.length === 1) back.appendChild(el("div", "vm-back-line", "（没找到：输入可能来自没记录的函数，或是常量）"));
    detail.appendChild(back);
  }
  function wasmLabel(label) {
    const m = /^wasm#([^.]*)\.(.*)$/.exec(label);
    return m ? ctx.wasmName(m[1]) + "." + m[2] : label;
  }
  function addRows(list22) {
    let appended = false;
    if (list22.some((r) => r.kind === "wasm")) setTimeout(() => ctx.onWasmRows(), 0);
    for (const r of list22) {
      const at = bySeq.get(r.seq);
      if (at !== void 0) {
        rows[at] = r;
        values[at] = rowValues(r);
        continue;
      }
      bySeq.set(r.seq, rows.length);
      rows.push(r);
      values.push(rowValues(r));
      appended = true;
    }
    if (appended || list22.length) renderTable();
  }
  renderList();
  return {
    onEvent(ev) {
      if (ev.kind === "vm-trace-rows") addRows(ev.rows);
      else if (ev.kind === "vm-trace-need-reader") {
        let reader;
        try {
          reader = ctx.reader(ev);
        } catch (e) {
          reader = { error: "面板算读法出错：" + String(e?.message ?? e) };
        }
        try {
          send({ type: "vm-trace-reader", key: ev.key, reader });
        } catch {
        }
      } else if (ev.kind === "vm-trace-stopped") {
        recording = false;
        btnStart.disabled = false;
        btnStop.disabled = true;
        setStatus2("记录结束：" + ev.reason + "。共 " + ev.total + " 条" + (ev.skipped ? "（别的脚本里的调用 " + ev.skipped + " 次没记）" : "") + "；断点已撤掉");
        ctx.log("info", "虚拟机记录结束：" + ev.reason + "，共 " + ev.total + " 条");
        renderTable();
      }
    },
    handleResponse(msg) {
      if (pending && pending.type === msg.type) {
        const p = pending;
        pending = null;
        p.resolve(msg);
      }
    },
    refresh: renderList,
    onPageReset() {
      renderList();
    },
    countMatches(needle) {
      return needle ? values.filter((v) => rowMatches(v, needle)).length : 0;
    },
    search(needle) {
      ctx.showPane();
      search.value = needle;
      onlyMatch.checked = false;
      renderTable();
      const first = values.findIndex((v) => rowMatches(v, needle));
      if (first >= 0) select(first);
    },
    isRecording: () => recording,
    /** 2026-12-04 路线第 7 项：某个 WASM 模块的导出函数调用（给「WASM」页导出测试用例） */
    wasmCalls(moduleScriptId) {
      const out = [];
      rows.forEach((r, i) => {
        const m = /^wasm#([^.]*)\.(.*)$/.exec(r.label);
        if (r.kind !== "wasm" || !m || m[1] !== moduleScriptId) return;
        const v = values[i];
        const val = (p) => {
          const d = p ? decodePreview(p) : { ok: false };
          return d.ok ? d.value : p ? previewText(p, 2e3) : null;
        };
        out.push({ seq: r.seq, exportName: m[2], args: v.args.map(val), result: val(v.result), memory: v.memory, caller: { scriptId: r.scriptId, lineNumber: r.lineNumber, columnNumber: r.columnNumber, fn: r.fn } });
      });
      return out;
    }
  };
}
const USES_THIS = /* @__PURE__ */ new Set(["charCodeAt", "charAt", "substring", "substr", "slice", "split", "concat", "replace", "join", "Number#toString", "Date#getTime", "XMLHttpRequest#open", "XMLHttpRequest#setRequestHeader", "XMLHttpRequest#send", "TextEncoder#encode"]);
function initWasmPanel(ctx) {
  const root = document.getElementById("wasm-pane");
  if (!root) throw new Error("wasm-pane missing");
  root.innerHTML = "";
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== void 0) e.textContent = text;
    return e;
  };
  const bar = el("div", "pane-bar");
  const title = el("span", "pane-title", "WASM (0)");
  const hint = el("span", "vm-status", "页面编译的 WASM 模块（只读字节，不执行）。要记录导出函数的调用：到「虚拟机」页勾选「WASM 导出函数的调用」再开始记录");
  bar.append(title, hint);
  const body = el("div", "wasm-body");
  body.appendChild(el("div", "empty-state", "连接调试器后，页面编译的 WASM 模块会列在这里（刷新页面才能看到连接之前就编译好的模块）"));
  root.append(bar, body);
  const mods = /* @__PURE__ */ new Map();
  const short = (m) => m.url.startsWith("wasm://") ? m.url.replace(/^wasm:\/\/wasm\//, "wasm/") : m.url.split("/").pop() || m.url;
  function download(name, data, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1e3);
  }
  function testCases(m) {
    const calls = ctx.calls(m.scriptId);
    return JSON.stringify({
      note: "页面里记录到的 WASM 导出函数调用（参数、返回值、按地址读到的内存）。离线调用同一个导出函数、用同样的输入（含内存里的内容）得到同样的返回值，才说明找对了导出函数",
      module: { url: m.url, size: m.length, sha256: m.sha256, toolchain: m.info?.toolchain ?? null },
      imports: m.info?.imports.map((i) => ({ module: i.module, name: i.name, kind: i.kind, type: i.detail })) ?? [],
      exports: m.info?.exports.map((e) => ({ name: e.name, kind: e.kind, type: e.kind === "func" ? sigText(e.type) : void 0 })) ?? [],
      calls: calls.map((c) => ({ export: c.exportName, args: c.args, result: c.result, memory: c.memory.map((x) => ({ where: x.where, address: x.address, [x.printable ? "text" : "hex"]: x.text })) }))
    }, null, 2);
  }
  function render() {
    title.textContent = "WASM (" + mods.size + ")";
    body.innerHTML = "";
    if (mods.size === 0) {
      body.appendChild(el("div", "empty-state", "还没有看到 WASM 模块"));
      return;
    }
    for (const m of mods.values()) {
      const box = el("div", "wasm-mod");
      const head = el("div", "wasm-head");
      head.append(el("b", "", short(m)), el("span", "vm-status", " · " + m.length + " 字节" + (m.sha256 ? " · SHA-256 " + m.sha256.slice(0, 16) + "…" : "") + (m.info?.toolchain ? " · " + m.info.toolchain : "")));
      if (m.bytes) {
        const dl = el("button", "vm-btn small", "下载 .wasm");
        dl.addEventListener("click", () => download(short(m).replace(/[^\w.-]+/g, "_") + ".wasm", m.bytes.slice().buffer, "application/wasm"));
        head.appendChild(dl);
      }
      const n = ctx.calls(m.scriptId).length;
      const tc = el("button", "vm-btn small", "导出测试用例（" + n + " 次调用）");
      tc.disabled = !m.info;
      tc.title = n ? "记录到的调用连同模块的 SHA-256 写成 JSON" : "还没有记录到调用：到「虚拟机」页勾选「WASM 导出函数的调用」，开始记录后在页面上操作";
      tc.addEventListener("click", () => {
        if (!ctx.calls(m.scriptId).length) {
          ctx.showVmPane();
          ctx.log("info", "WASM：先在「虚拟机」页勾选「WASM 导出函数的调用」并开始记录");
          return;
        }
        download(short(m).replace(/[^\w.-]+/g, "_") + "-cases.json", testCases(m), "application/json");
      });
      head.appendChild(tc);
      box.appendChild(head);
      if (m.error) box.appendChild(el("div", "req-prov-line warn", m.error));
      const info = m.info;
      if (info) {
        const kv = (k, v) => {
          const d = el("div", "vm-kv");
          d.append(el("span", "vm-k", k), el("span", "vm-v", v));
          box.appendChild(d);
        };
        kv("函数", "模块里定义 " + info.functions.defined + " 个，导入 " + info.functions.imported + " 个");
        kv("内存", info.memories.length ? info.memories.map((x) => (x.imported ? "导入的 " : "自己的 ") + x.min + (x.max !== null ? "–" + x.max : "") + " 页（每页 64 KB）" + (x.shared ? "，共享" : "")).join("；") : "没有");
        if (info.start !== null) kv("起始函数", "实例化时自动执行函数 " + info.start);
        if (info.producers.length) kv("编译器", info.producers.join("；"));
        kv("段", info.sections.map((s) => s.name + " " + s.size).join("、"));
        const ex = el("div", "wasm-list");
        ex.appendChild(el("div", "req-hint", "导出（页面能调用的）" + (info.signerLike.length ? "：名字像签名、加解密的已标出" : "")));
        for (const e of info.exports) {
          const calls = ctx.calls(m.scriptId).filter((c) => c.exportName === e.name).length;
          const line = el("div", "wasm-line" + (info.signerLike.includes(e.name) ? " signer" : ""), e.name + (e.internalName ? "（内部名 " + e.internalName + "）" : "") + "  " + (e.kind === "func" ? sigText(e.type) : e.kind) + (calls ? "  · 记录到 " + calls + " 次调用" : ""));
          ex.appendChild(line);
        }
        box.appendChild(ex);
        const im = el("div", "wasm-list");
        im.appendChild(el("div", "req-hint", "导入（模块要页面提供的；离线执行时要补上）：" + info.imports.length + " 个"));
        for (const i of info.imports.slice(0, 200)) im.appendChild(el("div", "wasm-line", i.module + "." + i.name + "  " + i.kind + " " + i.detail));
        if (info.imports.length > 200) im.appendChild(el("div", "req-hint", "……只列前 200 个"));
        box.appendChild(im);
      }
      body.appendChild(box);
    }
  }
  return {
    async onModule(ev) {
      const m = { scriptId: ev.scriptId, url: ev.url, length: ev.length, bytes: null, info: null, error: ev.bytesError ?? null, sha256: null };
      if (ev.bytecode) {
        try {
          const bin = atob(ev.bytecode);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          m.bytes = bytes;
          m.length = bytes.length;
          const d = await crypto.subtle.digest("SHA-256", bytes);
          m.sha256 = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
          for (const o of mods.values()) if (o.sha256 === m.sha256) {
            m.error = "与 " + short(o) + " 字节相同";
            break;
          }
          m.info = inspectWasm(bytes);
        } catch (e) {
          m.error = "读结构失败：" + String(e?.message ?? e);
        }
      }
      mods.set(m.scriptId, m);
      ctx.log("info", "WASM 模块：" + short(m) + "（" + m.length + " 字节" + (m.info ? "，导出 " + m.info.exports.length + " 个、导入 " + m.info.imports.length + " 个" : "") + "）");
      render();
    },
    /** 记录表里显示的名字：模块短名 */
    shortName(scriptId) {
      const m = mods.get(scriptId);
      return m ? short(m) : "wasm#" + scriptId;
    },
    onPageReset() {
      mods.clear();
      render();
    },
    refresh: render
  };
}
const KEYWORDS = /* @__PURE__ */ new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "extends",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "return",
  "super",
  "switch",
  "throw",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "async",
  "await",
  "of",
  "true",
  "false",
  "null",
  "undefined",
  "this",
  "get",
  "set"
]);
const REGEX_AFTER_KEYWORD = /* @__PURE__ */ new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const esc$1 = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (cls, text) => text ? '<span class="' + cls + '">' + esc$1(text) + "</span>" : "";
const isIdStart = (c) => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdPart = (c) => /[A-Za-z0-9_$\u0080-￿]/.test(c);
const LONG_STRING = 80;
const HIGHLIGHT_START = { mode: "code", prevEndsExpr: false, prevWasDot: false };
function highlightLines(lines) {
  return highlightLinesFrom(lines, HIGHLIGHT_START).html;
}
function highlightLinesFrom(lines, start) {
  const out = [];
  let mode = start.mode;
  let prevEndsExpr = start.prevEndsExpr;
  let prevWasDot = start.prevWasDot;
  for (const line of lines) {
    let html = "";
    let i = 0;
    let strFrom = -1;
    const n = line.length;
    while (i < n) {
      if (mode === "block-comment") {
        const end = line.indexOf("*/", i);
        const stop = end < 0 ? n : end + 2;
        html += span("tk-com", line.slice(i, stop));
        i = stop;
        if (end >= 0) mode = "code";
        continue;
      }
      if (mode === "template" || mode === "string-dq" || mode === "string-sq") {
        const q = mode === "template" ? "`" : mode === "string-dq" ? '"' : "'";
        let j = i;
        let closed = false;
        while (j < n) {
          const c2 = line[j];
          if (c2 === "\\") {
            j += 2;
            continue;
          }
          if (c2 === q) {
            j++;
            closed = true;
            break;
          }
          j++;
        }
        const tok = line.slice(strFrom >= 0 ? strFrom : i, Math.min(j, n));
        if (closed && strFrom >= 0 && mode !== "template" && tok.length > LONG_STRING) html += '<span class="tk-str tk-long" title="太长的字符串已收起（' + (tok.length - 2) + ' 个字符），点一下展开；复制时是完整的值">' + esc$1(tok.slice(0, -1)) + "</span>" + span("tk-str", tok.slice(-1));
        else html += span("tk-str", tok);
        strFrom = -1;
        i = Math.min(j, n);
        if (closed) {
          mode = "code";
          prevEndsExpr = true;
          prevWasDot = false;
        } else if (mode !== "template" && !line.endsWith("\\")) mode = "code";
        continue;
      }
      const c = line[i];
      if (c === " " || c === "	" || c === "\r") {
        let j = i + 1;
        while (j < n && (line[j] === " " || line[j] === "	" || line[j] === "\r")) j++;
        html += esc$1(line.slice(i, j));
        i = j;
        continue;
      }
      if (c === "/" && line[i + 1] === "/") {
        html += span("tk-com", line.slice(i));
        i = n;
        continue;
      }
      if (c === "/" && line[i + 1] === "*") {
        mode = "block-comment";
        html += span("tk-com", "/*");
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        mode = c === "`" ? "template" : c === '"' ? "string-dq" : "string-sq";
        strFrom = i;
        i++;
        continue;
      }
      if (c === "/" && !prevEndsExpr) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n) {
          const d = line[j];
          if (d === "\\") {
            j += 2;
            continue;
          }
          if (d === "[") inClass = true;
          else if (d === "]") inClass = false;
          else if (d === "/" && !inClass) {
            ok = true;
            j++;
            break;
          }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/i.test(line[j])) j++;
          html += span("tk-re", line.slice(i, j));
          i = j;
          prevEndsExpr = true;
          prevWasDot = false;
          continue;
        }
      }
      if (/[0-9]/.test(c) || c === "." && /[0-9]/.test(line[i + 1] ?? "")) {
        const m = /^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:[0-9][0-9_]*)?\.?[0-9_]*(?:[eE][+-]?[0-9_]+)?)n?/.exec(line.slice(i));
        const len = m && m[0].length > 0 ? m[0].length : 1;
        html += span("tk-num", line.slice(i, i + len));
        i += len;
        prevEndsExpr = true;
        prevWasDot = false;
        continue;
      }
      if (isIdStart(c)) {
        let j = i + 1;
        while (j < n && isIdPart(line[j])) j++;
        const word = line.slice(i, j);
        let k = j;
        while (k < n && (line[k] === " " || line[k] === "	")) k++;
        const callNext = line[k] === "(";
        let cls = "";
        if (prevWasDot) cls = callNext ? "tk-fn" : "tk-prop";
        else if (KEYWORDS.has(word)) cls = "tk-kw";
        else if (callNext) cls = "tk-fn";
        html += cls ? span(cls, word) : esc$1(word);
        i = j;
        prevEndsExpr = !(KEYWORDS.has(word) && !prevWasDot && REGEX_AFTER_KEYWORD.has(word));
        prevWasDot = false;
        continue;
      }
      html += esc$1(c);
      if (c === ".") {
        prevWasDot = true;
        prevEndsExpr = false;
      } else {
        prevWasDot = false;
        prevEndsExpr = c === ")" || c === "]" || c === "}";
      }
      i++;
    }
    if (strFrom >= 0) {
      html += span("tk-str", line.slice(strFrom));
      strFrom = -1;
    }
    if (mode === "string-dq" || mode === "string-sq") {
      if (!line.endsWith("\\")) mode = "code";
    }
    out.push(html);
  }
  return { html: out, state: { mode, prevEndsExpr, prevWasDot } };
}
function sameSite(a, b) {
  if (!a || !b) return false;
  try {
    if (a.startsWith("file:") && b.startsWith("file:")) return new URL(".", a).href === new URL(".", b).href;
    const origin = new URL(a).origin;
    return origin !== "null" && origin === new URL(b).origin;
  } catch {
    return false;
  }
}
function scriptResource(url, type) {
  return /^(https?|file):/i.test(url) && (type?.toLowerCase() === "script" || /\.m?js$/i.test(url.split(/[?#]/, 1)[0]));
}
function sourceText(body, encoding) {
  if (typeof body !== "string" || !body) return null;
  if (!encoding) return body;
  if (encoding !== "base64") return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) || null;
  } catch {
    return null;
  }
}
class FileHistory {
  pages = [];
  pending = /* @__PURE__ */ new Map();
  // 在异步取正文之前登记。即使紧接着发生导航，也能解释网络面板里这条请求去了哪里。
  note(url) {
    const file = this.pending.get(url) ?? { url, source: null, documentUrl: "" };
    this.pending.set(url, file);
    return file;
  }
  archive(from, to, files) {
    if (!sameSite(from, to)) {
      this.clear();
      return;
    }
    for (const { url, source } of files) if (url) this.note(url).source = source;
    for (const file of this.pending.values()) file.documentUrl = from;
    this.pages.unshift(this.pending);
    this.pending = /* @__PURE__ */ new Map();
    this.pages.splice(3);
    this.trim();
  }
  late(file, source) {
    if (file.source !== null || !this.pages.some((p) => p.get(file.url) === file)) return false;
    file.source = source;
    this.trim();
    return true;
  }
  trim() {
    let rows = 300, chars = 8 * 1024 * 1024;
    for (const page of this.pages) for (const [url, file] of page) {
      if (--rows < 0) {
        page.delete(url);
        continue;
      }
      if ((file.source?.length ?? 0) > chars) file.source = null;
      chars -= file.source?.length ?? 0;
    }
  }
  files() {
    return this.pages.flatMap((p) => Array.from(p.values()));
  }
  clear() {
    this.pages = [];
    this.pending.clear();
  }
}
function mountHistory(list2, shortUrl2) {
  const details = document.createElement("details");
  details.id = "file-history";
  details.hidden = true;
  details.title = "保留同站点最近三次换页的文件。关闭面板或清理站点缓存后清除。";
  const summary = document.createElement("summary");
  const rows = document.createElement("div");
  details.append(summary, rows);
  list2.before(details);
  const dialog = document.createElement("dialog");
  dialog.id = "file-history-source";
  dialog.setAttribute("aria-label", "历史文件原文");
  const caption = document.createElement("p");
  const source = document.createElement("textarea");
  source.readOnly = true;
  source.wrap = "off";
  source.setAttribute("aria-label", "只读原文");
  const close = document.createElement("button");
  close.textContent = "关闭";
  close.onclick = () => dialog.close();
  dialog.onclose = () => {
    source.value = "";
    caption.textContent = "";
  };
  dialog.append(caption, source, close);
  document.body.append(dialog);
  let matches = [];
  function render() {
    rows.replaceChildren();
    if (!details.open) return;
    for (const file of matches) {
      const button = document.createElement("button");
      button.textContent = shortUrl2(file.url) + (file.source === null ? "（无原文）" : "");
      button.title = file.url + "\n来自 " + file.documentUrl;
      button.onclick = () => {
        caption.textContent = button.title + "\n历史文件，只读。不能用于当前页断点解码。";
        source.value = file.source ?? "未取得响应正文，或正文超过历史文件的内存上限。";
        dialog.showModal();
      };
      rows.append(button);
    }
  }
  details.ontoggle = render;
  return (files, words) => {
    if (dialog.open && files.length === 0) dialog.close();
    matches = files.filter((f) => words.every((w) => f.url.toLowerCase().includes(w)));
    summary.textContent = "历史文件（只读） · " + matches.length;
    details.hidden = !matches.length;
    if (words.length && matches.length) details.open = true;
    render();
    return matches.length;
  };
}
function tokenEnd(text, i) {
  const c = text[i];
  if (c === void 0) return i;
  if (c === '"' || c === "'" || c === "`") {
    let j = i + 1;
    while (j < text.length) {
      const d = text[j];
      if (d === "\\") {
        j += 2;
        continue;
      }
      if (d === c) return j + 1;
      if (d === "\n" && c !== "`") return j;
      j++;
    }
    return text.length;
  }
  const word = /[A-Za-z0-9_$\u0080-￿]/;
  if (word.test(c)) {
    const num = /[0-9]/.test(c);
    let j = i + 1;
    while (j < text.length && (word.test(text[j]) || num && text[j] === ".")) j++;
    return j;
  }
  return i + 1;
}
function closeBrackets(text, start, end, limit = 5e3) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  const step = (i2) => {
    const c = text[i2];
    if (c === '"' || c === "'" || c === "`") return tokenEnd(text, i2);
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.length && stack[stack.length - 1] === c) stack.pop();
    }
    return i2 + 1;
  };
  let i = start;
  while (i < end) i = step(i);
  const cap = Math.min(text.length, end + limit);
  let j = Math.max(end, i);
  while (stack.length && j < cap) j = step(j);
  return stack.length ? end : j;
}
function mapRange(pairs, dir, s, e, toText, extendAt) {
  const fromI = dir === "gen-to-input" ? 0 : 1;
  const toI = 1 - fromI;
  let first = Infinity;
  let last = -1;
  const hits = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const f = pairs[k + fromI];
    if (f < s || f >= e) continue;
    const t = pairs[k + toI];
    hits.push(t);
    if (t < first) first = t;
    if (t > last) last = t;
  }
  let exact = true;
  if (hits.length === 0) {
    let bestF = -1;
    let bestT = -1;
    for (let k = 0; k < pairs.length; k += 2) {
      const f = pairs[k + fromI];
      if (f <= s && f > bestF) {
        bestF = f;
        bestT = pairs[k + toI];
      }
    }
    if (bestT < 0) return null;
    first = last = bestT;
    hits.push(bestT);
    exact = false;
  }
  let end = tokenEnd(toText, last);
  if (extendAt) for (const t of hits) {
    const x = extendAt.get(t);
    if (x !== void 0 && x > end) end = x;
  }
  end = closeBrackets(toText, first, end);
  return { start: first, end, exact };
}
function namesIn(n) {
  const out = [];
  for (let x = n; x; ) {
    if (libExports.isIdentifier(x)) {
      out.push(x.name);
      break;
    }
    if (libExports.isMemberExpression(x) || libExports.isOptionalMemberExpression(x)) {
      const k = keyOf(x.property, x.computed);
      if (k) out.push(k);
      x = x.object;
      continue;
    }
    if (libExports.isCallExpression(x) && libExports.isMemberExpression(x.callee)) {
      x = x.callee;
      continue;
    }
    break;
  }
  return out;
}
const HEADERISH = /header/i;
const isHeaderish = (n) => namesIn(n).some((s) => HEADERISH.test(s));
function writesHeader(kind, p) {
  const n = p.node;
  if (kind === "header") return true;
  if (kind === "assign") return isHeaderish(n.left.object);
  if (kind === "append") return isHeaderish(n.callee.object);
  if (kind !== "object-key") return false;
  const obj = p.parentPath;
  const host = obj?.parentPath;
  if (!obj || !host) return false;
  const h = host.node;
  if (host.isObjectProperty() && h.value === obj.node) {
    const k = keyOf(h.key, h.computed);
    return !!k && HEADERISH.test(k);
  }
  if (host.isAssignmentExpression() && h.right === obj.node) return isHeaderish(h.left);
  if (host.isVariableDeclarator() && h.init === obj.node) return libExports.isIdentifier(h.id) && HEADERISH.test(h.id.name);
  if ((host.isNewExpression() || host.isCallExpression()) && h.arguments.includes(obj.node)) {
    if (namesIn(h.callee).join(".") === "assign.Object") return isHeaderish(h.arguments[0]);
    return isHeaderish(h.callee);
  }
  return false;
}
function conditionalArms(p, crossSelf = false) {
  const out = [];
  for (let q = p; q && q.parentPath && (crossSelf && q === p || !q.isFunction()); q = q.parentPath) {
    const par = q.parentPath;
    const n = q.node;
    const arm = par.isIfStatement() && (n === par.node.consequent || n === par.node.alternate) || par.isConditionalExpression() && (n === par.node.consequent || n === par.node.alternate) || par.isLogicalExpression() && n === par.node.right || par.isSwitchCase() || par.isCatchClause() || (par.isWhileStatement() || par.isForStatement() || par.isForInStatement() || par.isForOfStatement() || par.isDoWhileStatement()) && n === par.node.body;
    if (arm && n.start != null && n.end != null) out.push({ start: n.start, end: n.end });
  }
  return out;
}
const keyOf = (k, computed) => {
  if (!computed && libExports.isIdentifier(k)) return k.name;
  if (libExports.isStringLiteral(k)) return k.value;
  if (libExports.isNumericLiteral(k)) return String(k.value);
  return null;
};
function fnName(f) {
  const n = f.node;
  if (n.id && libExports.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (libExports.isIdentifier(l)) return l.name;
    if (libExports.isMemberExpression(l)) {
      const k = keyOf(l.property, l.computed);
      if (k) return k;
    }
  }
  if (f.isObjectMethod() || f.isClassMethod()) {
    const k = keyOf(n.key, n.computed);
    if (k) return k;
  }
  if (p?.isObjectProperty()) {
    const k = keyOf(p.node.key, p.node.computed);
    if (k) return k;
  }
  return "";
}
const writerPaths = /* @__PURE__ */ new WeakMap();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function findFieldWriters(ast, code, field, ignoreCase = false, cookie = false) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const same2 = (k) => k !== null && (ignoreCase ? k.toLowerCase() === field.toLowerCase() : k === field);
  const lineText = (pos2) => {
    const a = code.lastIndexOf("\n", pos2 - 1) + 1;
    let b = code.indexOf("\n", pos2);
    if (b < 0) b = code.length;
    return code.slice(a, b).trim().slice(0, 160);
  };
  const add = (kind, node, p) => {
    if (node.start == null || node.end == null || seen.has(node.start)) return;
    seen.add(node.start);
    const f = p.getFunctionParent();
    const w = {
      kind,
      start: node.start,
      end: node.end,
      line: node.loc?.start.line ?? 0,
      text: lineText(node.start),
      fn: f && f.node.start != null && f.node.end != null ? { start: f.node.start, end: f.node.end, name: fnName(f) } : null,
      conds: conditionalArms(p),
      ...ignoreCase && !cookie ? { toHeader: writesHeader(kind, p) } : {}
    };
    writerPaths.set(w, p);
    out.push(w);
  };
  if (cookie) {
    const named = new RegExp("(^|;\\s*)" + escapeRe(field) + "=");
    const hasName = (n) => {
      let hit = false;
      libExports.traverseFast(n, (x) => {
        if (hit) return;
        if (x.type === "StringLiteral" && named.test(x.value)) hit = true;
        else if (x.type === "TemplateLiteral" && x.quasis.some((q) => named.test(q.value.cooked ?? q.value.raw))) hit = true;
      });
      return hit;
    };
    const cookieName = (n) => {
      if (libExports.isIdentifier(n)) return /cookie/i.test(n.name);
      if (libExports.isMemberExpression(n)) {
        const k = keyOf(n.property, n.computed);
        return !!k && /cookie/i.test(k) || cookieName(n.object);
      }
      return false;
    };
    traverse$3(ast, {
      AssignmentExpression(p) {
        const l = p.node.left;
        if (libExports.isMemberExpression(l) && keyOf(l.property, l.computed) === "cookie" && hasName(p.node.right)) add("cookie", p.node, p);
      },
      CallExpression(p) {
        const a0 = p.node.arguments[0];
        if (libExports.isStringLiteral(a0) && a0.value === field && cookieName(p.node.callee)) add("cookie", p.node, p);
      }
    });
    return out.sort((a, b) => a.start - b.start);
  }
  const inQuery = new RegExp("(^|[?&])" + escapeRe(field) + "=", ignoreCase ? "i" : "");
  const definesFn = (v, p) => {
    if (!v) return false;
    if (libExports.isFunction(v) || libExports.isClass(v)) return true;
    if (!libExports.isIdentifier(v)) return false;
    const b = p.scope.getBinding(v.name);
    return !!b && (b.path.isFunctionDeclaration() || b.path.isClassDeclaration());
  };
  traverse$3(ast, {
    ObjectProperty(p) {
      if (p.parentPath.isObjectPattern()) return;
      if (same2(keyOf(p.node.key, p.node.computed)) && !definesFn(p.node.value, p)) add("object-key", p.node, p);
    },
    AssignmentExpression(p) {
      const l = p.node.left;
      if (libExports.isMemberExpression(l) && same2(keyOf(l.property, l.computed)) && !definesFn(p.node.right, p)) add("assign", p.node, p);
    },
    CallExpression(p) {
      const c = p.node.callee;
      if (!libExports.isMemberExpression(c)) return;
      const m = keyOf(c.property, c.computed);
      const a0 = p.node.arguments[0];
      if (!libExports.isStringLiteral(a0)) return;
      if ((m === "append" || m === "set") && same2(a0.value)) add("append", p.node, p);
      else if (m === "setRequestHeader" && a0.value.toLowerCase() === field.toLowerCase()) add("header", p.node, p);
    },
    StringLiteral(p) {
      if (inQuery.test(p.node.value)) add("query-string", p.node, p);
    },
    TemplateLiteral(p) {
      if (p.node.quasis.some((q) => inQuery.test(q.value.cooked ?? q.value.raw))) add("query-string", p.node, p);
    }
  });
  if (ignoreCase && out.some((w) => w.toHeader)) return out.filter((w) => w.toHeader).sort((a, b) => a.start - b.start);
  return out.sort((a, b) => a.start - b.start);
}
const ROLE_ORDER = { last: 0, "on-stack": 1, branch: 2, "called-before": 3, used: 4, callback: 5, "after-call": 6, elsewhere: 7 };
function calleeText(n) {
  const parts = [];
  let x = n;
  for (let i = 0; x && i < 6; i++) {
    if (libExports.isIdentifier(x)) {
      parts.unshift(x.name);
      x = null;
      break;
    }
    if (libExports.isThisExpression(x)) {
      parts.unshift("this");
      x = null;
      break;
    }
    if (libExports.isCallExpression(x) && parts.length) {
      parts.unshift("(…)");
      x = x.callee;
      continue;
    }
    if (libExports.isMemberExpression(x) || libExports.isOptionalMemberExpression(x)) {
      const k = keyOf(x.property, x.computed);
      parts.unshift(k !== null ? /^[A-Za-z_$][\w$]*$/.test(k) ? "." + k : "[" + JSON.stringify(k) + "]" : "[" + (libExports.isIdentifier(x.property) ? x.property.name : "…") + "]");
      x = x.object;
      continue;
    }
    parts.unshift("(…)");
    x = null;
  }
  if (x) parts.unshift("…");
  return parts.join("").replace(/^\./, "");
}
const fnIndex = /* @__PURE__ */ new WeakMap();
function functionsOf(ast) {
  let fns = fnIndex.get(ast);
  if (!fns) {
    const list2 = [];
    traverse$3(ast, { Function(p) {
      if (p.node.start != null && p.node.end != null) list2.push({ start: p.node.start, end: p.node.end, name: fnName(p), path: p });
    } });
    fnIndex.set(ast, fns = list2);
  }
  return fns;
}
function innermostFn(fns, o) {
  let best = null;
  for (const f of fns) if (o >= f.start && o <= f.end && (!best || f.start >= best.start)) best = f;
  return best;
}
function isIife(p) {
  if (p.node.generator || !(p.isFunctionExpression() || p.isArrowFunctionExpression())) return false;
  const par = p.parentPath;
  if (!par) return false;
  if (par.isCallExpression() && par.node.callee === p.node) return true;
  if (par.isMemberExpression() && par.node.object === p.node) {
    const k = keyOf(par.node.property, par.node.computed);
    const g2 = par.parentPath;
    return (k === "call" || k === "apply") && !!g2 && g2.isCallExpression() && g2.node.callee === par.node;
  }
  return false;
}
function armsToHost(p) {
  return [...conditionalArms(p), ...armsAboveIifes(p.getFunctionParent())];
}
function armsAboveIifes(fn) {
  const out = [];
  let f = fn;
  for (let i = 0; f && i < 12 && isIife(f); i++) {
    out.push(...conditionalArms(f, true));
    f = f.getFunctionParent();
  }
  return out;
}
const SYNC_CALLBACK = /* @__PURE__ */ new Set(["forEach", "map", "filter", "reduce", "reduceRight", "some", "every", "find", "findIndex", "findLast", "flatMap", "sort", "replace", "replaceAll", "each", "forOwn", "forIn", "mapValues", "mapKeys", "times"]);
const LATER_CALLBACK = /* @__PURE__ */ new Set(["then", "catch", "finally", "setTimeout", "setInterval", "setImmediate", "requestAnimationFrame", "requestIdleCallback", "queueMicrotask", "nextTick", "addEventListener", "on", "once", "subscribe", "use", "bind", "debounce", "throttle"]);
function makeCtx(s) {
  const fns = functionsOf(s.ast);
  const byNode = /* @__PURE__ */ new Map();
  for (const f of fns) byNode.set(f.path.node, f);
  return { s, fns, byNode, scans: /* @__PURE__ */ new Map(), program: null, byBinding: /* @__PURE__ */ new Map(), factories: null, wpExports: /* @__PURE__ */ new Map(), esm: null, esmStars: [], named: null, proto: null, names: /* @__PURE__ */ new Map() };
}
function hostOf(ctx, fn) {
  let f = fn;
  for (let i = 0; f && i < 12 && isIife(f.path); i++) {
    const up = f.path.getFunctionParent();
    f = up ? ctx.byNode.get(up.node) ?? null : null;
  }
  return f;
}
function programOf(ctx) {
  if (!ctx.program) traverse$3(ctx.s.ast, { Program(p) {
    ctx.program = p;
    p.stop();
  } });
  return ctx.program;
}
function scanOf(ctx, host) {
  let sc = ctx.scans.get(host);
  if (sc) return sc;
  sc = { sites: [], globals: [] };
  ctx.scans.set(host, sc);
  const root = host ? host.path : programOf(ctx);
  if (!root) return sc;
  const out = sc;
  root.traverse({
    Function(p) {
      if (!isIife(p)) p.skip();
    },
    "CallExpression|NewExpression"(p) {
      if (p.node.start != null && p.node.end != null && out.sites.length < 4e3) out.sites.push({ path: p, node: p.node, arms: armsToHost(p) });
    },
    Identifier(p) {
      const n = p.node;
      if (n.name.length >= 3 && n.start != null && n.end != null && out.globals.length < 4e3 && p.isReferencedIdentifier() && !p.scope.getBinding(n.name)) out.globals.push({ name: n.name, start: n.start, end: n.end });
    }
  });
  return sc;
}
function displayName(ctx, fn) {
  const got = ctx.names.get(fn);
  if (got !== void 0) return got;
  let name = fn.name;
  const pp = fn.path.parentPath;
  if (pp?.isObjectProperty() && keyOf(pp.node.key, pp.node.computed) === "value" && pp.parentPath.isObjectExpression()) {
    const k = pp.parentPath.node.properties.find((x) => libExports.isObjectProperty(x) && keyOf(x.key, x.computed) === "key" && libExports.isStringLiteral(x.value));
    if (k) name = k.value.value;
  }
  if (!name) {
    let p = fn.path;
    for (let i = 0; p && i < 24 && !name; i++) {
      const par = p.parentPath;
      if (!par || par.isProgram()) break;
      if (par.isVariableDeclarator() && libExports.isIdentifier(par.node.id)) {
        const up = par.getFunctionParent();
        if (!(up && isIife(up))) name = par.node.id.name;
      } else if (par.isAssignmentExpression()) {
        const l = par.node.left;
        name = libExports.isIdentifier(l) ? l.name : libExports.isMemberExpression(l) ? keyOf(l.property, l.computed) ?? "" : "";
      } else if (par.isObjectProperty()) name = keyOf(par.node.key, par.node.computed) ?? "";
      else if (par.isObjectMethod() || par.isClassMethod()) name = keyOf(par.node.key, par.node.computed) ?? "";
      else if (par.isFunctionDeclaration() && par.node.id) name = par.node.id.name;
      else if (par.isFunction() && fnName(par)) name = fnName(par);
      p = par;
    }
  }
  ctx.names.set(fn, name);
  return name;
}
function fnsOfExpr(ctx, e, depth = 0) {
  if (!e || !e.node || depth > 4) return [];
  if (e.isFunction()) {
    const f = ctx.byNode.get(e.node);
    return f ? [{ fn: f, wrapped: false }] : [];
  }
  if (e.isIdentifier()) {
    const b = e.scope.getBinding(e.node.name);
    return b ? fnsOfBinding(ctx, b, depth + 1) : [];
  }
  if (e.isSequenceExpression()) return fnsOfExpr(ctx, e.get("expressions").pop(), depth + 1);
  if (e.isCallExpression()) {
    const callee = e.get("callee");
    if (callee.isFunction() && isIife(callee)) {
      const out2 = [];
      callee.traverse({
        Function(p) {
          p.skip();
        },
        ReturnStatement(p) {
          out2.push(...fnsOfExpr(ctx, p.get("argument"), depth + 1));
        }
      });
      return out2.slice(0, 4);
    }
    const facs = moduleFactories(ctx, e);
    if (facs.length) return facs.flatMap((fac) => {
      const x = wpExportsOf(ctx, fac).get("default");
      return x && "fns" in x ? x.fns : [];
    }).slice(0, 4);
    const out = [];
    for (const a of e.get("arguments")) {
      if (a.isFunction()) {
        const f = ctx.byNode.get(a.node);
        if (f) out.push({ fn: f, wrapped: true });
      } else if (a.isCallExpression()) out.push(...fnsOfExpr(ctx, a, depth + 1).map((x) => ({ fn: x.fn, wrapped: true })));
      else if (a.isObjectExpression() && a.node.properties.length === 1) {
        const pr = a.node.properties[0];
        const f = ctx.byNode.get(libExports.isObjectProperty(pr) ? pr.value : pr);
        if (f) out.push({ fn: f, wrapped: true });
      }
    }
    return out.slice(0, 4);
  }
  return [];
}
function moduleFactories(ctx, e) {
  let x = e;
  for (let i = 0; x && i < 3; i++) {
    if (!x.isCallExpression()) return [];
    const callee = x.get("callee");
    const args = x.get("arguments");
    if (callee.isIdentifier() && args.length === 0) {
      const b = callee.scope.getBinding(callee.node.name);
      if (!b || !b.path.isVariableDeclarator() || !b.path.get("init").isCallExpression()) return [];
      return fnsOfBinding(ctx, b).filter((y) => y.wrapped).map((y) => y.fn);
    }
    x = args.length >= 1 && args[0].isCallExpression() ? args[0] : null;
  }
  return [];
}
function fnsOfBinding(ctx, b, depth = 0) {
  const got = ctx.byBinding.get(b);
  if (got) return got;
  const out = [];
  ctx.byBinding.set(b, out);
  const p = b.path;
  if (p.isFunctionDeclaration()) {
    const f = ctx.byNode.get(p.node);
    if (f) out.push({ fn: f, wrapped: false });
  } else if (p.isVariableDeclarator() && p.node.init) out.push(...fnsOfExpr(ctx, p.get("init"), depth));
  if (!out.length) {
    for (const v of b.constantViolations) {
      if (v.isAssignmentExpression() && libExports.isIdentifier(v.node.left)) out.push(...fnsOfExpr(ctx, v.get("right"), depth));
      if (out.length >= 4) break;
    }
  }
  return out;
}
function syncBodies(ctx, fn) {
  const body = fn.path.node.body;
  let arg;
  if (libExports.isBlockStatement(body)) {
    const last = body.body[body.body.length - 1];
    if (!libExports.isReturnStatement(last) || !last.argument) return [];
    arg = last.argument;
  } else arg = body;
  while (libExports.isSequenceExpression(arg)) arg = arg.expressions[arg.expressions.length - 1];
  if (!libExports.isCallExpression(arg) && !libExports.isNewExpression(arg)) return [];
  const out = [];
  let c = arg.callee;
  while (libExports.isSequenceExpression(c)) c = c.expressions[c.expressions.length - 1];
  const key = libExports.isMemberExpression(c) ? keyOf(c.property, c.computed) : libExports.isIdentifier(c) ? c.name : null;
  if (libExports.isMemberExpression(c) && (key === "apply" || key === "call") && libExports.isIdentifier(c.object)) {
    const b = fn.path.scope.getBinding(c.object.name);
    if (b) {
      const inits = [];
      if (b.path.isVariableDeclarator() && b.path.node.init) inits.push(b.path.get("init"));
      for (const v of b.constantViolations) if (v.isAssignmentExpression()) inits.push(v.get("right"));
      for (const e of inits) if (e.isCallExpression()) out.push(...fnsOfExpr(ctx, e).filter((x) => x.wrapped).map((x) => x.fn));
    }
    return out.slice(0, 4);
  }
  if (key !== null && LATER_CALLBACK.has(key)) return [];
  for (const a of arg.arguments) if (libExports.isFunction(a)) {
    const f = ctx.byNode.get(a);
    if (f) out.push(f);
  }
  return out.slice(0, 4);
}
const requireLike = /* @__PURE__ */ new WeakMap();
function isRequire(b) {
  if (!b) return false;
  if (b.kind === "param") return true;
  let got = requireLike.get(b);
  if (got === void 0) {
    got = false;
    const fn = b.path.isFunctionDeclaration() ? b.path : b.path.isVariableDeclarator() && b.path.get("init").isFunction() ? b.path.get("init") : null;
    if (fn) {
      fn.traverse({
        MemberExpression(p) {
          if (keyOf(p.node.property, p.node.computed) === "exports") {
            got = true;
            p.stop();
          }
        }
      });
    }
    requireLike.set(b, got);
  }
  return got;
}
function requiredModule(b) {
  if (!b || !b.path.isVariableDeclarator()) return null;
  const direct = (init22) => {
    if (!libExports.isCallExpression(init22) || !libExports.isIdentifier(init22.callee) || init22.arguments.length !== 1) return null;
    const a = init22.arguments[0];
    if (!libExports.isNumericLiteral(a) && !libExports.isStringLiteral(a)) return null;
    return isRequire(b.path.scope.getBinding(init22.callee.name)) ? String(a.value) : null;
  };
  const init2 = b.path.node.init;
  const mod = direct(init2) ?? (libExports.isCallExpression(init2) && init2.arguments.length >= 1 ? direct(init2.arguments[0]) : null);
  if (mod === null) return null;
  const fn = b.path.getFunctionParent();
  const arr = fn?.parentPath;
  if (fn && arr?.isArrayExpression() && arr.node.elements.length === 2 && arr.node.elements[0] === fn.node && libExports.isObjectExpression(arr.node.elements[1])) {
    for (const pr of arr.node.elements[1].properties) {
      if (libExports.isObjectProperty(pr) && keyOf(pr.key, pr.computed) === mod && (libExports.isNumericLiteral(pr.value) || libExports.isStringLiteral(pr.value))) return String(pr.value.value);
    }
  }
  return mod;
}
function factoriesOf(ctx) {
  if (ctx.factories) return ctx.factories;
  const m = /* @__PURE__ */ new Map();
  const put = (k, f) => {
    if (k !== null) m.set(k, [...m.get(k) ?? [], f]);
  };
  for (const f of ctx.fns) {
    const p = f.path;
    const par = p.parentPath;
    if (p.isObjectMethod()) put(keyOf(p.node.key, p.node.computed), f);
    else if (par?.isObjectProperty() && par.node.value === p.node) put(keyOf(par.node.key, par.node.computed), f);
    else if (par?.isArrayExpression() && par.node.elements.filter((x) => libExports.isFunction(x)).length >= 2) put(String(par.node.elements.indexOf(p.node)), f);
    else if (par?.isArrayExpression() && par.node.elements.length === 2 && par.node.elements[0] === p.node && par.parentPath.isObjectProperty()) {
      put(keyOf(par.parentPath.node.key, par.parentPath.node.computed), f);
    }
  }
  return ctx.factories = m;
}
function getterResult(g2) {
  if (!g2.isFunction() || g2.node.params.length) return null;
  const body = g2.get("body");
  if (!body.isBlockStatement()) return body;
  const st = body.get("body");
  return st.length === 1 && st[0].isReturnStatement() ? st[0].get("argument") : null;
}
function wpExportsOf(ctx, factory) {
  let m = ctx.wpExports.get(factory);
  if (m) return m;
  m = /* @__PURE__ */ new Map();
  ctx.wpExports.set(factory, m);
  const out = m;
  const to = (e) => {
    if (!e || !e.node) return null;
    if (e.isMemberExpression() && libExports.isIdentifier(e.node.object)) {
      const mod = requiredModule(e.scope.getBinding(e.node.object.name));
      const k = keyOf(e.node.property, e.node.computed);
      if (mod !== null && k !== null) return { module: mod, name: k };
    }
    const fns = fnsOfExpr(ctx, e);
    return fns.length ? { fns } : null;
  };
  const params = new Set(factory.path.node.params.filter((x) => libExports.isIdentifier(x)).map((x) => x.name));
  const isModule = (o) => libExports.isIdentifier(o) && (params.has(o.name) || o.name === "module");
  const isExports = (o) => {
    if (libExports.isIdentifier(o)) return params.has(o.name) || o.name === "exports";
    return libExports.isMemberExpression(o) && keyOf(o.property, o.computed) === "exports" && isModule(o.object);
  };
  factory.path.traverse({
    Function(p) {
      if (!isIife(p)) p.skip();
    },
    CallExpression(p) {
      const c = p.node.callee;
      const args = p.get("arguments");
      const k = libExports.isMemberExpression(c) ? keyOf(c.property, c.computed) : null;
      if (k === "d" && args.length === 2 && args[1].isObjectExpression()) {
        for (const pr of args[1].get("properties")) {
          const name = pr.isObjectProperty() || pr.isObjectMethod() ? keyOf(pr.node.key, pr.node.computed) : null;
          const g2 = pr.isObjectMethod() ? pr : pr.isObjectProperty() ? pr.get("value") : null;
          const x = name !== null && g2 ? to(getterResult(g2)) : null;
          if (x) out.set(name, x);
        }
      } else if (k === "d" && args.length === 3 && args[1].isStringLiteral()) {
        const x = to(getterResult(args[2]));
        if (x) out.set(args[1].node.value, x);
      } else if (k === "defineProperty" && args.length === 3 && args[1].isStringLiteral() && args[2].isObjectExpression()) {
        for (const pr of args[2].get("properties")) {
          if (!(pr.isObjectProperty() || pr.isObjectMethod()) || keyOf(pr.node.key, pr.node.computed) !== "get") continue;
          const x = to(getterResult(pr.isObjectMethod() ? pr : pr.get("value")));
          if (x) out.set(args[1].node.value, x);
        }
      }
    },
    AssignmentExpression(p) {
      const l = p.node.left;
      if (!libExports.isMemberExpression(l)) return;
      const k = keyOf(l.property, l.computed);
      const right = p.get("right");
      if (k !== null && k !== "exports" && isExports(l.object)) {
        const x = to(right);
        if (x) out.set(k, x);
        return;
      }
      if (k === "exports" && isModule(l.object)) {
        if (right.isObjectExpression()) {
          for (const pr of right.get("properties")) {
            const name = pr.isObjectProperty() || pr.isObjectMethod() ? keyOf(pr.node.key, pr.node.computed) : null;
            const x = name === null ? null : pr.isObjectMethod() ? to(pr) : to(pr.get("value"));
            if (x) out.set(name, x);
          }
        } else {
          const x = to(right);
          if (x) out.set("default", x);
        }
      }
    }
  });
  return out;
}
function esmExportsOf(ctx) {
  if (ctx.esm) return ctx.esm;
  const m = /* @__PURE__ */ new Map();
  ctx.esm = m;
  const prog = programOf(ctx);
  if (!prog) return m;
  const fnsOfName = (scope, name) => {
    const b = scope.getBinding(name);
    return b ? fnsOfBinding(ctx, b) : [];
  };
  for (const st of prog.get("body")) {
    if (st.isExportAllDeclaration()) {
      ctx.esmStars.push(st.node.source.value);
      continue;
    }
    if (st.isExportDefaultDeclaration()) {
      const d2 = st.get("declaration");
      const fns = fnsOfExpr(ctx, d2);
      if (fns.length) m.set("default", { fns });
      continue;
    }
    if (!st.isExportNamedDeclaration()) continue;
    const src = st.node.source?.value;
    for (const sp of st.node.specifiers) {
      if (!libExports.isExportSpecifier(sp)) continue;
      const exported = libExports.isIdentifier(sp.exported) ? sp.exported.name : sp.exported.value;
      if (src !== void 0) m.set(exported, { source: src, name: sp.local.name });
      else {
        const fns = fnsOfName(st.scope, sp.local.name);
        if (fns.length) m.set(exported, { fns });
      }
    }
    const d = st.node.declaration;
    if (libExports.isFunctionDeclaration(d) && d.id) {
      const f = ctx.byNode.get(d);
      if (f) m.set(d.id.name, { fns: [{ fn: f, wrapped: false }] });
    } else if (libExports.isVariableDeclaration(d)) {
      for (const dc of d.declarations) if (libExports.isIdentifier(dc.id)) {
        const fns = fnsOfName(st.scope, dc.id.name);
        if (fns.length) m.set(dc.id.name, { fns });
      }
    }
  }
  return m;
}
function aliasAt(ref) {
  const par = ref.parentPath;
  if (!par) return null;
  if (par.isAssignmentExpression() && par.node.right === ref.node && libExports.isMemberExpression(par.node.left)) return keyOf(par.node.left.property, par.node.left.computed);
  if (par.isObjectProperty() && par.node.value === ref.node && !par.parentPath.isObjectPattern()) return keyOf(par.node.key, par.node.computed);
  if (par.isExportSpecifier() && par.node.local === ref.node) return libExports.isIdentifier(par.node.exported) ? par.node.exported.name : par.node.exported.value;
  return null;
}
function ownBinding(fn) {
  const p = fn.path;
  const par = p.parentPath;
  let id = null;
  if (p.isFunctionDeclaration() && p.node.id) id = p.node.id.name;
  else if (par?.isVariableDeclarator() && par.node.init === p.node && libExports.isIdentifier(par.node.id)) id = par.node.id.name;
  else if (par?.isAssignmentExpression() && par.node.right === p.node && libExports.isIdentifier(par.node.left)) id = par.node.left.name;
  return id && par ? par.scope.getBinding(id) ?? null : null;
}
function namedOf(ctx) {
  if (ctx.named) return ctx.named;
  const m = /* @__PURE__ */ new Map();
  const put = (k, f) => {
    if (k.length >= 3) {
      const l = m.get(k) ?? [];
      if (!l.includes(f)) {
        l.push(f);
        m.set(k, l);
      }
    }
  };
  for (const f of ctx.fns) {
    const name = displayNameShallow(f);
    if (name) put(name, f);
    const b = ownBinding(f);
    if (b) for (const ref of b.referencePaths) {
      const a = aliasAt(ref);
      if (a) put(a, f);
    }
  }
  return ctx.named = m;
}
function displayNameShallow(f) {
  const pp = f.path.parentPath;
  if (pp?.isObjectProperty() && keyOf(pp.node.key, pp.node.computed) === "value" && pp.parentPath.isObjectExpression()) {
    const k = pp.parentPath.node.properties.find((x) => libExports.isObjectProperty(x) && keyOf(x.key, x.computed) === "key" && libExports.isStringLiteral(x.value));
    if (k) return k.value.value;
  }
  return f.name;
}
function isModuleScript(ctx) {
  const prog = programOf(ctx);
  return !!prog && prog.node.body.some((s) => libExports.isImportDeclaration(s) || libExports.isExportDeclaration(s));
}
function protoOf(ctx) {
  if (ctx.proto) return ctx.proto;
  const m = /* @__PURE__ */ new Map();
  for (const f of ctx.fns) {
    const par = f.path.parentPath;
    if (!par?.isAssignmentExpression() || par.node.right !== f.path.node || !libExports.isMemberExpression(par.node.left)) continue;
    const k = keyOf(par.node.left.property, par.node.left.computed);
    if (k === null) continue;
    const key = calleeText(par.node.left.object) + "." + k;
    m.set(key, [...m.get(key) ?? [], f]);
  }
  return ctx.proto = m;
}
function memberFn(ctx, holder, name) {
  const out = [];
  const add = (n) => {
    const f = n ? ctx.byNode.get(n) : void 0;
    if (f) out.push(f);
  };
  if (holder.isObjectExpression()) {
    for (const pr of holder.node.properties) {
      if (libExports.isObjectMethod(pr) && keyOf(pr.key, pr.computed) === name) add(pr);
      else if (libExports.isObjectProperty(pr) && keyOf(pr.key, pr.computed) === name) add(pr.value);
    }
  } else if (holder.isClassBody()) {
    for (const mth of holder.node.body) {
      if ((libExports.isClassMethod(mth) || libExports.isClassPrivateMethod(mth)) && libExports.isIdentifier(mth.key) && mth.key.name === name) add(mth);
      else if (libExports.isClassProperty(mth) && keyOf(mth.key, mth.computed) === name) add(mth.value);
    }
  } else if (holder.isArrayExpression()) {
    for (const el of holder.node.elements) {
      if (!libExports.isObjectExpression(el)) continue;
      const k = el.properties.find((x) => libExports.isObjectProperty(x) && keyOf(x.key, x.computed) === "key");
      if (!k || !libExports.isStringLiteral(k.value) || k.value.value !== name) continue;
      const v = el.properties.find((x) => libExports.isObjectProperty(x) && keyOf(x.key, x.computed) === "value");
      add(v?.value);
    }
  }
  return out;
}
function siblingMethod(ctx, at, name) {
  let m = at.getFunctionParent();
  while (m && m.isArrowFunctionExpression()) m = m.getFunctionParent();
  if (!m) return { fns: [], exact: false };
  const par = m.parentPath;
  if (m.isClassMethod() || m.isClassPrivateMethod()) return { fns: par ? memberFn(ctx, par, name) : [], exact: true };
  if (m.isObjectMethod()) return { fns: par ? memberFn(ctx, par, name) : [], exact: true };
  if (par?.isObjectProperty() && par.node.value === m.node) {
    const obj = par.parentPath;
    if (keyOf(par.node.key, par.node.computed) === "value" && obj.parentPath?.isArrayExpression()) return { fns: memberFn(ctx, obj.parentPath, name), exact: true };
    return { fns: memberFn(ctx, obj, name), exact: true };
  }
  if (par?.isClassProperty()) return { fns: par.parentPath ? memberFn(ctx, par.parentPath, name) : [], exact: true };
  if (par?.isAssignmentExpression() && par.node.right === m.node && libExports.isMemberExpression(par.node.left)) {
    return { fns: protoOf(ctx).get(calleeText(par.node.left.object) + "." + name) ?? [], exact: false };
  }
  return { fns: [], exact: false };
}
function relateAcrossScripts(scripts2) {
  const ctxs = scripts2.map(makeCtx);
  const ctxOfFn = /* @__PURE__ */ new Map();
  for (const c of ctxs) for (const f of c.fns) ctxOfFn.set(f, c);
  const wanted = /* @__PURE__ */ new Map();
  const baseName = (u) => u.replace(/[?#].*$/, "").replace(/^.*[\\/]/, "");
  const byName = (name, globalOnly) => {
    if (name.length < 3) return [];
    const out = [];
    const tops = [];
    for (const c of ctxs) {
      for (const f of namedOf(c).get(name) ?? []) {
        const b = f.name === name ? ownBinding(f) : null;
        if (globalOnly && b && !b.scope.path.isProgram()) continue;
        const top = !!b && b.scope.path.isProgram() && !isModuleScript(c);
        (top ? tops : out).push({ ctx: c, fn: f, exact: false, sync: true });
      }
    }
    if (globalOnly && tops.length === 1) return [{ ...tops[0], exact: true }];
    const all = [...tops, ...out];
    return all.length <= 3 ? all : [];
  };
  const fromExport = (c, x, depth) => {
    if (!x) return [];
    if ("fns" in x) return x.fns.map((y) => ({ ctx: c, fn: y.fn, exact: true, sync: !y.wrapped }));
    if ("module" in x) return byModule(x.module, x.name, depth + 1);
    return bySource(x.source, x.name, depth + 1);
  };
  const byModule = (mod, name, depth = 0) => {
    if (depth > 4) return [];
    let found = false;
    const out = [];
    for (const c of ctxs) {
      for (const fac of factoriesOf(c).get(mod) ?? []) {
        const ex = wpExportsOf(c, fac);
        if (!ex.size) continue;
        found = true;
        out.push(...fromExport(c, ex.get(name), depth) ?? []);
      }
    }
    return found ? out : null;
  };
  const bySource = (source, name, depth = 0) => {
    if (depth > 4) return [];
    const file = baseName(source);
    const hits = ctxs.filter((c) => c.s.url && baseName(c.s.url) === file);
    if (!hits.length) return null;
    const out = [];
    for (const c of hits) {
      const ex = esmExportsOf(c);
      if (ex.has(name)) out.push(...fromExport(c, ex.get(name), depth) ?? []);
      else for (const star of c.esmStars) out.push(...bySource(star, name, depth + 1) ?? []);
    }
    return out;
  };
  const resolve = (c, site) => {
    const p = site.path;
    let callee = p.node.callee;
    for (let i = 0; i < 4; i++) {
      if (libExports.isSequenceExpression(callee)) callee = callee.expressions[callee.expressions.length - 1];
      else if (libExports.isParenthesizedExpression(callee)) callee = callee.expression;
      else if (libExports.isCallExpression(callee) && libExports.isIdentifier(callee.callee, { name: "Object" }) && callee.arguments.length === 1) callee = callee.arguments[0];
      else if (libExports.isMemberExpression(callee) && (keyOf(callee.property, callee.computed) === "call" || keyOf(callee.property, callee.computed) === "apply")) callee = callee.object;
      else break;
    }
    const local = (fns, exact = true) => fns.map((fn) => ({ ctx: c, fn, exact, sync: true }));
    if (libExports.isFunction(callee)) return { targets: [], name: "" };
    if (libExports.isIdentifier(callee)) {
      const name2 = callee.name;
      const b = p.scope.getBinding(name2);
      if (!b) return { targets: byName(name2, true), name: name2 };
      if (b.path.isImportSpecifier() || b.path.isImportDefaultSpecifier()) {
        const src = b.path.parent.source.value;
        const imp = b.path.isImportDefaultSpecifier() ? "default" : libExports.isIdentifier(b.path.node.imported) ? b.path.node.imported.name : b.path.node.imported.value;
        const got = bySource(src, imp);
        if (got === null) {
          wanted.set("i:" + src, { kind: "import", source: src });
          return { targets: byName(imp, false), name: imp };
        }
        return { targets: got, name: imp };
      }
      return { targets: fnsOfBinding(c, b).map((y) => ({ ctx: c, fn: y.fn, exact: true, sync: !y.wrapped })), name: name2 };
    }
    if (!libExports.isMemberExpression(callee) && !libExports.isOptionalMemberExpression(callee)) return { targets: [], name: "" };
    const name = keyOf(callee.property, callee.computed);
    if (name === null) return { targets: [], name: "" };
    let obj = callee.object;
    if (libExports.isIdentifier(obj)) {
      const b = p.scope.getBinding(obj.name);
      const mod = requiredModule(b);
      if (mod !== null) {
        const got = byModule(mod, name);
        if (got !== null) return { targets: got, name };
        wanted.set("w:" + mod, { kind: "webpack", module: mod });
        return { targets: byName(name, false), name };
      }
      if (b?.path.isImportNamespaceSpecifier()) {
        const src = b.path.parent.source.value;
        const got = bySource(src, name);
        if (got !== null) return { targets: got, name };
        wanted.set("i:" + src, { kind: "import", source: src });
        return { targets: byName(name, false), name };
      }
      const init2 = b?.path.isVariableDeclarator() ? b.path.get("init") : null;
      const facs = init2 ? moduleFactories(c, init2) : [];
      if (facs.length) {
        const got = facs.flatMap((fac) => fromExport(c, wpExportsOf(c, fac).get(name), 0) ?? []);
        if (got.length) return { targets: got, name };
      }
      if (init2?.isThisExpression()) obj = libExports.thisExpression();
      else if (init2?.isObjectExpression()) {
        const fns = memberFn(c, init2, name);
        if (fns.length) return { targets: local(fns), name };
      } else if (init2?.isNewExpression() && libExports.isIdentifier(init2.node.callee)) {
        const cb = init2.scope.getBinding(init2.node.callee.name);
        const cls = cb?.path.isClassDeclaration() ? cb.path : cb?.path.isVariableDeclarator() && cb.path.get("init").isClassExpression() ? cb.path.get("init") : null;
        const fns = cls ? memberFn(c, cls.get("body"), name) : [];
        if (fns.length) return { targets: local(fns), name };
        const pr = protoOf(c).get(init2.node.callee.name + ".prototype." + name) ?? [];
        if (pr.length) return { targets: local(pr, false), name };
      }
    }
    if (libExports.isThisExpression(obj)) {
      const sib = siblingMethod(c, p, name);
      if (sib.fns.length) return { targets: local(sib.fns, sib.exact), name };
    }
    return { targets: byName(name, false), name };
  };
  const frames = [];
  for (const c of ctxs) {
    for (const s of c.s.stack) {
      const fn = innermostFn(c.fns, s.offset);
      const host = hostOf(c, fn);
      let cur = null;
      for (const site of scanOf(c, host).sites) {
        const n = site.node;
        if (s.offset >= n.start && s.offset < n.end && (!cur || n.start >= cur.start)) cur = n;
      }
      frames.push({ ctx: c, frame: s.frame, offset: s.offset, fn, host, cur });
    }
  }
  frames.sort((a, b) => a.frame - b.frame);
  const before = (f, start, end) => {
    if (f.offset >= start && f.offset < end) return false;
    return end <= f.offset || !!f.cur && start >= f.cur.start && end <= f.cur.end;
  };
  const isOnStack = (c, host) => frames.some((f) => f.ctx === c && f.host === host);
  const reach = /* @__PURE__ */ new Map();
  const queue = [];
  const MAX_DEPTH2 = 3;
  const offer = (tg, r) => {
    if (isOnStack(tg.ctx, hostOf(tg.ctx, tg.fn))) return;
    const score = (r.certain ? 0 : r.exact ? 1 : 2) * 1e6 + r.depth * 1e4 + r.frame;
    const old = reach.get(tg.fn);
    if (old && old.score <= score) return;
    reach.set(tg.fn, { ...r, score });
    queue.push(tg.fn);
  };
  const targetsAt = (c, site) => {
    const r = resolve(c, site);
    const callee = site.node.callee;
    const key = libExports.isMemberExpression(callee) ? keyOf(callee.property, callee.computed) : libExports.isIdentifier(callee) ? callee.name : null;
    if (key !== null && (SYNC_CALLBACK.has(key) || libExports.isNewExpression(site.node) && key === "Promise")) {
      for (const a of site.node.arguments) {
        const f = libExports.isFunction(a) ? c.byNode.get(a) : void 0;
        if (f) r.targets.push({ ctx: c, fn: f, exact: true, sync: libExports.isNewExpression(site.node), callback: calleeText(callee) });
      }
    }
    return r;
  };
  for (const f of frames) {
    const caller = f.fn ? displayName(f.ctx, f.fn) : "";
    for (const site of scanOf(f.ctx, f.host).sites) {
      if (!before(f, site.node.start, site.node.end)) continue;
      const { targets, name } = targetsAt(f.ctx, site);
      const sure = site.arms.every((a) => f.offset >= a.start && f.offset <= a.end);
      for (const tg of targets) {
        offer(tg, { frame: f.frame, exact: tg.exact, certain: tg.exact && tg.sync && sure, depth: 1, caller, callCtx: f.ctx, line: site.node.loc?.start.line ?? 0, calledAs: tg.callback ? "" : name, through: [], ...tg.callback ? { callback: tg.callback } : {} });
      }
    }
  }
  for (let done = 0; queue.length && done < 400; done++) {
    const fn = queue.shift();
    const r = reach.get(fn);
    const c = ctxOfFn.get(fn);
    for (const b of syncBodies(c, fn)) offer({ ctx: c, fn: b }, { ...r, calledAs: r.depth === 1 ? r.calledAs : "" });
    if (r.depth >= MAX_DEPTH2) continue;
    const me = displayName(c, fn) || "(匿名函数)";
    for (const site of scanOf(c, fn).sites) {
      const { targets } = targetsAt(c, site);
      for (const tg of targets) {
        if (tg.fn === fn) continue;
        offer(tg, { ...r, exact: r.exact && tg.exact, certain: r.certain && tg.exact && tg.sync && site.arms.length === 0, depth: r.depth + 1, calledAs: "", through: [...r.through, me], callback: void 0 });
      }
    }
  }
  const related = ctxs.map((c) => {
    const out = c.s.writers.map((w) => {
      const me = w.fn ? c.fns.find((f) => f.start === w.fn.start && f.end === w.fn.end) ?? null : null;
      const host = hostOf(c, me);
      const mine = frames.filter((f) => f.ctx === c && f.host === host);
      if (mine.length) {
        const f = mine[0];
        if (w.start > f.offset && !before(f, w.start, w.end)) return { ...w, role: "after-call", frame: f.frame };
        const arms = [...w.conds, ...armsAboveIifes(me ? me.path : null)];
        const sure = arms.every((a) => f.offset >= a.start && f.offset <= a.end);
        return { ...w, role: sure ? "on-stack" : "branch", frame: f.frame };
      }
      const r = me && reach.get(me) || host && reach.get(host) || null;
      if (r) {
        const mineName = me ? displayName(c, me) : "";
        return {
          ...w,
          role: "called-before",
          frame: r.frame,
          via: r.caller || "(匿名函数)",
          ...r.certain ? { certain: true } : {},
          ...r.depth === 1 && r.calledAs && r.calledAs !== mineName ? { calledAs: r.calledAs } : {},
          ...r.callback ? { callbackOf: r.callback } : {},
          ...r.callCtx !== c ? { callScript: r.callCtx.s.label } : {},
          callLine: r.line,
          ...r.through.length ? { through: r.through } : {}
        };
      }
      const obj = writtenObject(w);
      if (obj) {
        let best = null;
        const take = (frame, via) => {
          if (!best || frame < best.frame) best = { frame, via };
        };
        if (obj.binding) {
          for (const ref of [...obj.binding.referencePaths, ...obj.binding.constantViolations]) {
            const n = ref.node;
            if (n.start == null || n.end == null) continue;
            const up = ref.getFunctionParent();
            const rf = up ? c.byNode.get(up.node) ?? null : null;
            const rh = hostOf(c, rf);
            if (rh === host) continue;
            for (const f of frames) if (f.ctx === c && f.host === rh && before(f, n.start, n.end)) take(f.frame, f.fn ? displayName(c, f.fn) : "");
            const rr = rf && reach.get(rf) || rh && reach.get(rh);
            if (rr) take(rr.frame, rr.caller);
          }
        } else {
          for (const f of frames) {
            if (f.ctx === c && f.host === host) continue;
            if (scanOf(f.ctx, f.host).globals.some((g2) => g2.name === obj.name && before(f, g2.start, g2.end))) take(f.frame, f.fn ? displayName(f.ctx, f.fn) : "");
          }
        }
        if (best) return { ...w, role: "used", frame: best.frame, via: best.via || "(匿名函数)", object: obj.name };
      }
      const cb = host ? callbackOf(host.path) : null;
      if (cb) return { ...w, role: "callback", frame: null, via: cb };
      return { ...w, role: "elsewhere", frame: null };
    });
    let last = null;
    for (const w of out) if (w.role === "on-stack" && (!last || w.frame < last.frame || w.frame === last.frame && w.start > last.start)) last = w;
    if (last) last.role = "last";
    return out.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || Number(!!b.certain) - Number(!!a.certain) || (a.through?.length ?? 0) - (b.through?.length ?? 0) || (a.frame ?? 99) - (b.frame ?? 99) || b.start - a.start);
  });
  return { related, wanted: [...wanted.values()] };
}
function callbackOf(fn) {
  const par = fn.parentPath;
  if (par && (par.isCallExpression() || par.isNewExpression()) && par.node.arguments.includes(fn.node)) return libExports.isFunction(par.node.callee) ? null : calleeText(par.node.callee);
  let prop = null;
  if (fn.isObjectMethod()) prop = fn;
  else if (par?.isObjectProperty() && par.node.value === fn.node) prop = par;
  else if (par?.isArrayExpression() && par.parentPath?.isObjectProperty() && par.parentPath.node.value === par.node) prop = par.parentPath;
  if (!prop) return null;
  const key = keyOf(prop.node.key, prop.node.computed);
  const obj = prop.parentPath;
  const call = obj?.parentPath;
  if (!key || !/^[A-Za-z_$][\w$]*$/.test(key) || !obj?.isObjectExpression() || !call || !(call.isCallExpression() || call.isNewExpression())) return null;
  if (!call.node.arguments.includes(obj.node) || libExports.isFunction(call.node.callee)) return null;
  return calleeText(call.node.callee) + " 的 " + key;
}
function writtenObject(w) {
  const p = writerPaths.get(w);
  if (!p) return null;
  let target = null;
  const n = p.node;
  if (w.kind === "assign") target = n.left.object;
  else if (w.kind === "append" || w.kind === "header") target = libExports.isMemberExpression(n.callee) ? n.callee.object : null;
  else {
    let q = p;
    for (let i = 0; i < 16 && q.parentPath; i++) {
      const par = q.parentPath;
      if (par.isVariableDeclarator() && par.node.init === q.node) {
        target = par.node.id;
        break;
      }
      if (par.isAssignmentExpression() && par.node.right === q.node) {
        target = par.node.left;
        break;
      }
      if (par.isCallExpression() && par.node.arguments.length > 1 && par.node.arguments[0] !== q.node && par.node.arguments.includes(q.node)) {
        const k = libExports.isMemberExpression(par.node.callee) ? keyOf(par.node.callee.property, par.node.callee.computed) : null;
        if (k === "assign" || k === "extend" || k === "merge") {
          target = par.node.arguments[0];
          break;
        }
      }
      if (par.isStatement() || par.isFunction()) break;
      q = par;
    }
  }
  while (target && (libExports.isMemberExpression(target) || libExports.isOptionalMemberExpression(target))) target = target.object;
  if (!target || !libExports.isIdentifier(target)) return null;
  const name = target.name;
  if (name === "window" || name === "self" || name === "globalThis" || name === "document" || name === "top" || name === "parent") return null;
  const binding = p.scope.getBinding(name) ?? null;
  return binding || name.length >= 3 ? { binding, name } : null;
}
function shapeOf(v) {
  const kind = v === "" ? "空" : /^\d+$/.test(v) ? "数字" : /^[0-9a-f]+$/i.test(v) ? "十六进制" : /^[A-Za-z0-9]+$/.test(v) ? "字母数字" : /^[A-Za-z0-9+/]+=*$/.test(v) ? "base64" : /^[A-Za-z0-9_-]+=*$/.test(v) ? "base64url" : "其他";
  return "长度 " + v.length + " · " + kind;
}
function fieldShapes(values) {
  const m = /* @__PURE__ */ new Map();
  for (const v of values) m.set(shapeOf(v), (m.get(shapeOf(v)) ?? 0) + 1);
  return [...m].map(([shape, count]) => ({ shape, count })).sort((a, b) => b.count - a.count);
}
const encoder = new TextEncoder();
const utf8Bytes = (s) => encoder.encode(s);
function utf8Text(b) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return null;
  }
}
function hexOf$1(b) {
  let s = "";
  for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
  return s;
}
function hexBytes(h) {
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_REV = (() => {
  const m = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) m[B64.charCodeAt(i)] = i;
  m[45] = 62;
  m[95] = 63;
  return m;
})();
function base64Bytes(s) {
  const body = s.replace(/=+$/, "");
  if (s.length - body.length > 2 || body.length % 4 === 1 || !/^[A-Za-z0-9+/_-]*$/.test(body)) return null;
  const out = new Uint8Array(Math.floor(body.length * 3 / 4));
  let acc = 0, n = 0, o = 0;
  for (let i = 0; i < body.length; i++) {
    acc = acc << 6 | B64_REV[body.charCodeAt(i)];
    n += 6;
    if (n >= 8) {
      n -= 8;
      out[o++] = acc >>> n & 255;
    }
  }
  return out;
}
function base64Of$1(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 3) {
    const x = b[i] << 16 | (b[i + 1] ?? 0) << 8 | (b[i + 2] ?? 0);
    s += B64[x >>> 18] + B64[x >>> 12 & 63] + (i + 1 < b.length ? B64[x >>> 6 & 63] : "=") + (i + 2 < b.length ? B64[x & 63] : "=");
  }
  return s;
}
function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const lazy = (make) => {
  let v;
  return () => v ??= make();
};
const PRIMES = lazy(() => {
  const out = [];
  for (let n = 2; out.length < 80; n++) if (out.every((p) => n % p !== 0)) out.push(n);
  return out;
});
function iroot(x, k) {
  let r = BigInt(Math.floor(Number(x) ** (1 / Number(k))));
  if (r < 1n) r = 1n;
  r += (r >> 40n) + 2n;
  for (; ; ) {
    const next = ((k - 1n) * r + x / r ** (k - 1n)) / k;
    if (next >= r) break;
    r = next;
  }
  while ((r + 1n) ** k <= x) r++;
  while (r ** k > x) r--;
  return r;
}
const fracRoot = (p, k, bits) => iroot(BigInt(p) << BigInt(bits) * k, k) & (1n << BigInt(bits)) - 1n;
const MD5_INIT = [1732584193, 4023233417, 2562383102, 271733878];
const MD5_T = lazy(() => Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0));
const MD5_SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SHA1_INIT = [1732584193, 4023233417, 2562383102, 271733878, 3285377520];
const SHA1_K = [1518500249, 1859775393, 2400959708, 3395469782];
const SHA256_INIT = lazy(() => PRIMES().slice(0, 8).map((p) => Number(fracRoot(p, 2n, 32))));
const SHA256_K = lazy(() => PRIMES().slice(0, 64).map((p) => Number(fracRoot(p, 3n, 32))));
const SHA224_INIT = lazy(() => PRIMES().slice(8, 16).map((p) => Number(fracRoot(p, 2n, 64) & 0xffffffffn)));
const SHA512_INIT = lazy(() => PRIMES().slice(0, 8).map((p) => fracRoot(p, 2n, 64)));
const SHA384_INIT = lazy(() => PRIMES().slice(8, 16).map((p) => fracRoot(p, 2n, 64)));
const SHA512_K = lazy(() => PRIMES().slice(0, 80).map((p) => fracRoot(p, 3n, 64)));
const SM3_IV = [1937774191, 1226093241, 388252375, 3666478592, 2842636476, 372324522, 3817729613, 2969243214];
const SM3_T = [2043430169, 2055708042];
const CRC32_TABLE = lazy(() => Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (3988292384 ^ c >>> 1) >>> 0 : c >>> 1;
  return c >>> 0;
}));
const rotl = (x, n) => (x << n | x >>> 32 - n) >>> 0;
const rotr = (x, n) => (x >>> n | x << 32 - n) >>> 0;
function pad64(m, little) {
  const total = (m.length + 8 >> 6) + 1 << 6;
  const buf = new Uint8Array(total);
  buf.set(m);
  buf[m.length] = 128;
  const dv = new DataView(buf.buffer);
  const lo = m.length << 3 >>> 0, hi = Math.floor(m.length / 536870912);
  if (little) {
    dv.setUint32(total - 8, lo, true);
    dv.setUint32(total - 4, hi, true);
  } else {
    dv.setUint32(total - 8, hi, false);
    dv.setUint32(total - 4, lo, false);
  }
  return dv;
}
function wordsOut(words, little) {
  const out = new Uint8Array(words.length * 4);
  const dv = new DataView(out.buffer);
  words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, little));
  return out;
}
function md5(m, v = {}) {
  const K = v.t ?? MD5_T(), S = v.shifts ?? MD5_SHIFTS;
  const h = (v.init ?? MD5_INIT).slice(0, 4);
  const dv = pad64(m, true);
  const M = new Array(16);
  for (let off = 0; off < dv.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let [a, b, c, d] = h;
    for (let i = 0; i < 64; i++) {
      let f, g2;
      if (i < 16) {
        f = b & c | ~b & d;
        g2 = i;
      } else if (i < 32) {
        f = d & b | ~d & c;
        g2 = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g2 = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g2 = 7 * i % 16;
      }
      const x = f + a + K[i] + M[g2] >>> 0;
      a = d;
      d = c;
      c = b;
      b = b + rotl(x, S[(i >> 4) * 4 + i % 4]) >>> 0;
    }
    h[0] = h[0] + a >>> 0;
    h[1] = h[1] + b >>> 0;
    h[2] = h[2] + c >>> 0;
    h[3] = h[3] + d >>> 0;
  }
  return wordsOut(h, true);
}
function sha1(m, v = {}) {
  const K = v.k ?? SHA1_K;
  const h = (v.init ?? SHA1_INIT).slice(0, 5);
  const dv = pad64(m, false);
  const w = new Array(80);
  for (let off = 0; off < dv.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? b & c | ~b & d : i < 40 ? b ^ c ^ d : i < 60 ? b & c | b & d | c & d : b ^ c ^ d;
      const x = rotl(a, 5) + f + e + K[Math.floor(i / 20)] + w[i] >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = x;
    }
    h[0] = h[0] + a >>> 0;
    h[1] = h[1] + b >>> 0;
    h[2] = h[2] + c >>> 0;
    h[3] = h[3] + d >>> 0;
    h[4] = h[4] + e >>> 0;
  }
  return wordsOut(h, false);
}
function sha256Words(m, init2, K) {
  const h = init2.slice(0, 8);
  const dv = pad64(m, false);
  const w = new Array(64);
  for (let off = 0; off < dv.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3;
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
    }
    let [a, b, c, d, e, f, g2, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + (e & f ^ ~e & g2) + K[i] + w[i] >>> 0;
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + (a & b ^ a & c ^ b & c) >>> 0;
      hh = g2;
      g2 = f;
      f = e;
      e = d + t1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 >>> 0;
    }
    const s = [a, b, c, d, e, f, g2, hh];
    for (let i = 0; i < 8; i++) h[i] = h[i] + s[i] >>> 0;
  }
  return h;
}
const sha256 = (m, v = {}) => wordsOut(sha256Words(m, v.init ?? SHA256_INIT(), v.k ?? SHA256_K()), false);
const sha224 = (m) => wordsOut(sha256Words(m, SHA224_INIT(), SHA256_K()).slice(0, 7), false);
const M64 = (1n << 64n) - 1n;
const rotr64 = (x, n) => (x >> n | x << 64n - n) & M64;
function sha512Words(m, init2) {
  const K = SHA512_K();
  const h = init2.slice();
  const total = (m.length + 16 >> 7) + 1 << 7;
  const buf = new Uint8Array(total);
  buf.set(m);
  buf[m.length] = 128;
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(total - 8, BigInt(m.length) * 8n, false);
  const w = new Array(80);
  for (let off = 0; off < total; off += 128) {
    for (let i = 0; i < 16; i++) w[i] = dv.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(w[i - 15], 1n) ^ rotr64(w[i - 15], 8n) ^ w[i - 15] >> 7n;
      const s1 = rotr64(w[i - 2], 19n) ^ rotr64(w[i - 2], 61n) ^ w[i - 2] >> 6n;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 & M64;
    }
    let [a, b, c, d, e, f, g2, hh] = h;
    for (let i = 0; i < 80; i++) {
      const t1 = hh + (rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n)) + (e & f ^ ~e & M64 & g2) + K[i] + w[i] & M64;
      const t2 = (rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n)) + (a & b ^ a & c ^ b & c) & M64;
      hh = g2;
      g2 = f;
      f = e;
      e = d + t1 & M64;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 & M64;
    }
    const s = [a, b, c, d, e, f, g2, hh];
    for (let i = 0; i < 8; i++) h[i] = h[i] + s[i] & M64;
  }
  return h;
}
function words64Out(words) {
  const out = new Uint8Array(words.length * 8);
  const dv = new DataView(out.buffer);
  words.forEach((w, i) => dv.setBigUint64(i * 8, w, false));
  return out;
}
const sha512 = (m) => words64Out(sha512Words(m, SHA512_INIT()));
const sha384 = (m) => words64Out(sha512Words(m, SHA384_INIT()).slice(0, 6));
function sm3(m, v = {}) {
  const T = v.t ?? SM3_T;
  const h = (v.iv ?? SM3_IV).slice(0, 8);
  const dv = pad64(m, false);
  const w = new Array(68), w1 = new Array(64);
  const p0 = (x) => (x ^ rotl(x, 9) ^ rotl(x, 17)) >>> 0;
  const p1 = (x) => (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0;
  for (let off = 0; off < dv.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 68; i++) w[i] = (p1(w[i - 16] ^ w[i - 9] ^ rotl(w[i - 3], 15)) ^ rotl(w[i - 13], 7) ^ w[i - 6]) >>> 0;
    for (let i = 0; i < 64; i++) w1[i] = (w[i] ^ w[i + 4]) >>> 0;
    let [a, b, c, d, e, f, g2, hh] = h;
    for (let j = 0; j < 64; j++) {
      const a12 = rotl(a, 12);
      const ss1 = rotl(a12 + e + rotl(T[j < 16 ? 0 : 1], j % 32) >>> 0, 7);
      const ss2 = (ss1 ^ a12) >>> 0;
      const ff = j < 16 ? a ^ b ^ c : a & b | a & c | b & c;
      const gg = j < 16 ? e ^ f ^ g2 : e & f | ~e & g2;
      const tt1 = ff + d + ss2 + w1[j] >>> 0;
      const tt2 = gg + hh + ss1 + w[j] >>> 0;
      d = c;
      c = rotl(b, 9);
      b = a;
      a = tt1;
      hh = g2;
      g2 = rotl(f, 19);
      f = e;
      e = p0(tt2);
    }
    const s = [a, b, c, d, e, f, g2, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] ^ s[i]) >>> 0;
  }
  return wordsOut(h, false);
}
function crc32(m) {
  const T = CRC32_TABLE();
  let c = 4294967295;
  for (let i = 0; i < m.length; i++) c = (T[(c ^ m[i]) & 255] ^ c >>> 8) >>> 0;
  return wordsOut([(c ^ 4294967295) >>> 0], false);
}
const DIGESTS = {
  MD5: { fn: md5, size: 16, block: 64 },
  "SHA-1": { fn: sha1, size: 20, block: 64 },
  "SHA-224": { fn: sha224, size: 28, block: 64 },
  "SHA-256": { fn: sha256, size: 32, block: 64 },
  "SHA-384": { fn: sha384, size: 48, block: 128 },
  "SHA-512": { fn: sha512, size: 64, block: 128 },
  SM3: { fn: sm3, size: 32, block: 64 },
  CRC32: { fn: crc32, size: 4, block: 0 }
};
function hmac(algo, key, msg) {
  const d = DIGESTS[algo];
  if (!d.block) throw new Error("HMAC 不能用 " + algo);
  const k = new Uint8Array(d.block);
  k.set(key.length > d.block ? d.fn(key) : key);
  const ipad = k.map((x) => x ^ 54), opad = k.map((x) => x ^ 92);
  return d.fn(concatBytes(opad, d.fn(concatBytes(ipad, msg))));
}
const AES_TABLES = lazy(() => {
  const mul = (a, b) => {
    let r = 0;
    for (let i = 0; i < 8; i++) {
      if (b & 1) r ^= a;
      const hi = a & 128;
      a = a << 1 & 255;
      if (hi) a ^= 27;
      b >>= 1;
    }
    return r;
  };
  const inv = (a) => {
    if (a === 0) return 0;
    for (let b = 1; b < 256; b++) if (mul(a, b) === 1) return b;
    return 0;
  };
  const rot = (x, s) => (x << s | x >> 8 - s) & 255;
  const sbox = new Uint8Array(256), inverse = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const b = inv(i);
    sbox[i] = b ^ rot(b, 1) ^ rot(b, 2) ^ rot(b, 3) ^ rot(b, 4) ^ 99;
    inverse[sbox[i]] = i;
  }
  const table = (k) => Uint8Array.from({ length: 256 }, (_, i) => mul(i, k));
  return { sbox, inverse, m2: table(2), m3: table(3), m9: table(9), m11: table(11), m13: table(13), m14: table(14) };
});
function aes(key) {
  const { sbox, inverse, m2, m3, m9, m11, m13, m14 } = AES_TABLES();
  const nk = key.length / 4, nr = nk + 6;
  const rk = new Uint8Array(16 * (nr + 1));
  rk.set(key);
  let rcon = 1;
  for (let i = nk; i < 4 * (nr + 1); i++) {
    let t0 = rk[4 * i - 4], t1 = rk[4 * i - 3], t2 = rk[4 * i - 2], t3 = rk[4 * i - 1];
    if (i % nk === 0) {
      const x = t0;
      t0 = sbox[t1] ^ rcon;
      t1 = sbox[t2];
      t2 = sbox[t3];
      t3 = sbox[x];
      rcon = m2[rcon];
    } else if (nk > 6 && i % nk === 4) {
      t0 = sbox[t0];
      t1 = sbox[t1];
      t2 = sbox[t2];
      t3 = sbox[t3];
    }
    rk[4 * i] = rk[4 * (i - nk)] ^ t0;
    rk[4 * i + 1] = rk[4 * (i - nk) + 1] ^ t1;
    rk[4 * i + 2] = rk[4 * (i - nk) + 2] ^ t2;
    rk[4 * i + 3] = rk[4 * (i - nk) + 3] ^ t3;
  }
  const s = new Uint8Array(16), t = new Uint8Array(16);
  const add = (round) => {
    for (let i = 0; i < 16; i++) s[i] ^= rk[round * 16 + i];
  };
  return {
    blockSize: 16,
    encryptBlock(src, so, dst, d) {
      for (let i = 0; i < 16; i++) s[i] = src[so + i];
      add(0);
      for (let round = 1; round <= nr; round++) {
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[4 * c + r] = sbox[s[4 * ((c + r) % 4) + r]];
        if (round < nr) {
          for (let c = 0; c < 4; c++) {
            const a0 = t[4 * c], a1 = t[4 * c + 1], a2 = t[4 * c + 2], a3 = t[4 * c + 3];
            s[4 * c] = m2[a0] ^ m3[a1] ^ a2 ^ a3;
            s[4 * c + 1] = a0 ^ m2[a1] ^ m3[a2] ^ a3;
            s[4 * c + 2] = a0 ^ a1 ^ m2[a2] ^ m3[a3];
            s[4 * c + 3] = m3[a0] ^ a1 ^ a2 ^ m2[a3];
          }
        } else s.set(t);
        add(round);
      }
      for (let i = 0; i < 16; i++) dst[d + i] = s[i];
    },
    decryptBlock(src, so, dst, d) {
      for (let i = 0; i < 16; i++) s[i] = src[so + i];
      add(nr);
      for (let round = nr - 1; round >= 0; round--) {
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[4 * c + r] = inverse[s[4 * ((c - r + 4) % 4) + r]];
        s.set(t);
        add(round);
        if (round > 0) {
          for (let c = 0; c < 4; c++) {
            const a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
            s[4 * c] = m14[a0] ^ m11[a1] ^ m13[a2] ^ m9[a3];
            s[4 * c + 1] = m9[a0] ^ m14[a1] ^ m11[a2] ^ m13[a3];
            s[4 * c + 2] = m13[a0] ^ m9[a1] ^ m14[a2] ^ m11[a3];
            s[4 * c + 3] = m11[a0] ^ m13[a1] ^ m9[a2] ^ m14[a3];
          }
        }
      }
      for (let i = 0; i < 16; i++) dst[d + i] = s[i];
    }
  };
}
const DES_IP = [58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8, 57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7];
const DES_FP = (() => {
  const o = new Array(64);
  DES_IP.forEach((v, i) => {
    o[v - 1] = i + 1;
  });
  return o;
})();
const DES_P = [16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25];
const DES_PC1 = [57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36, 63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4];
const DES_PC2 = [14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32];
const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const DES_S = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11]
];
const permute = (bits, table) => {
  const out = new Uint8Array(table.length);
  for (let i = 0; i < table.length; i++) out[i] = bits[table[i] - 1];
  return out;
};
function toBits(src, off, n) {
  const out = new Uint8Array(n * 8);
  for (let i = 0; i < n; i++) for (let b = 0; b < 8; b++) out[i * 8 + b] = src[off + i] >> 7 - b & 1;
  return out;
}
const DES_SP = lazy(() => DES_S.map((box, j) => Uint32Array.from({ length: 64 }, (_, v) => {
  const pre = box[(v >> 4 & 2 | v & 1) * 16 + (v >> 1 & 15)] << 28 - 4 * j >>> 0;
  let out = 0;
  for (let i = 0; i < 32; i++) if (pre >>> 32 - DES_P[i] & 1) out |= 1 << 31 - i;
  return out >>> 0;
})));
function des(key) {
  const SP = DES_SP();
  const cd = permute(toBits(key, 0, 8), DES_PC1);
  let c = cd.slice(0, 28), d = cd.slice(28);
  const sub = [];
  for (const sh of DES_SHIFTS) {
    c = Uint8Array.from([...c.slice(sh), ...c.slice(0, sh)]);
    d = Uint8Array.from([...d.slice(sh), ...d.slice(0, sh)]);
    const k = permute(Uint8Array.from([...c, ...d]), DES_PC2);
    sub.push(Uint8Array.from({ length: 8 }, (_, j) => {
      let v = 0;
      for (let n = 0; n < 6; n++) v = v << 1 | k[j * 6 + n];
      return v;
    }));
  }
  const word = (bits, from) => {
    let v = 0;
    for (let i = 0; i < 32; i++) v = v << 1 | bits[from + i];
    return v >>> 0;
  };
  const crypt = (src, so, dst, o, dec) => {
    const bits = permute(toBits(src, so, 8), DES_IP);
    let l = word(bits, 0), r = word(bits, 32);
    for (let i = 0; i < 16; i++) {
      const k = sub[dec ? 15 - i : i];
      let f = 0;
      for (let j = 0; j < 8; j++) f |= SP[j][rotl(r, (4 * j + 5) % 32) & 63 ^ k[j]];
      const nr = (l ^ f) >>> 0;
      l = r;
      r = nr;
    }
    const pre = new Uint8Array(64);
    for (let i = 0; i < 32; i++) {
      pre[i] = r >>> 31 - i & 1;
      pre[32 + i] = l >>> 31 - i & 1;
    }
    const out = permute(pre, DES_FP);
    for (let i = 0; i < 8; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = v << 1 | out[i * 8 + b];
      dst[o + i] = v;
    }
  };
  return { blockSize: 8, encryptBlock: (s, so, t, o) => crypt(s, so, t, o, false), decryptBlock: (s, so, t, o) => crypt(s, so, t, o, true) };
}
function tripleDes(key) {
  const k1 = des(key.subarray(0, 8)), k2 = des(key.subarray(8, 16)), k3 = des(key.length >= 24 ? key.subarray(16, 24) : key.subarray(0, 8));
  const a = new Uint8Array(8), b = new Uint8Array(8);
  return {
    blockSize: 8,
    encryptBlock(src, so, dst, d) {
      k1.encryptBlock(src, so, a, 0);
      k2.decryptBlock(a, 0, b, 0);
      k3.encryptBlock(b, 0, dst, d);
    },
    decryptBlock(src, so, dst, d) {
      k3.decryptBlock(src, so, a, 0);
      k2.encryptBlock(a, 0, b, 0);
      k1.decryptBlock(b, 0, dst, d);
    }
  };
}
const SM4_SBOX = hexBytes(
  "d690e9fecce13db716b614c228fb2c052b679a762abe04c3aa441326498606999c4250f491ef987a33540b43edcfac62e4b31ca9c908e89580df94fa758f3fa64707a7fcf37317ba83593c19e6854fa8686b81b27164da8bf8eb0f4b70569d351e240e5e6358d1a225227c3b01217887d40046579fd327524c3602e7a0c4c89eeabf8ad240c738b5a3f7f2cef96115a1e0ae5da49b341a55ad933230f58cb1e31df6e22e8266ca60c02923ab0d534e6fd5db3745defd8e2f03ff6a726d6c5b518d1baf92bbddbc7f11d95c411f105ad80ac13188a5cd7bbd2d74d012b8e5b4b08969974a0c96777e65b9f109c56ec68418f07dec3adc4d2079ee5f3ed7cb3948"
);
const SM4_FK = [2746333894, 1453994832, 1736282519, 2993693404];
const SM4_CK = Array.from({ length: 32 }, (_, i) => [0, 1, 2, 3].reduce((w, j) => (w << 8 | (4 * i + j) * 7 & 255) >>> 0, 0));
function sm4(key) {
  const tau = (x) => (SM4_SBOX[x >>> 24] << 24 | SM4_SBOX[x >>> 16 & 255] << 16 | SM4_SBOX[x >>> 8 & 255] << 8 | SM4_SBOX[x & 255]) >>> 0;
  const dv = new DataView(key.buffer, key.byteOffset, 16);
  const k = [0, 1, 2, 3].map((i) => (dv.getUint32(i * 4, false) ^ SM4_FK[i]) >>> 0);
  const rk = new Array(32);
  for (let i = 0; i < 32; i++) {
    const b = tau((k[i + 1] ^ k[i + 2] ^ k[i + 3] ^ SM4_CK[i]) >>> 0);
    k[i + 4] = rk[i] = (k[i] ^ b ^ rotl(b, 13) ^ rotl(b, 23)) >>> 0;
  }
  const crypt = (src, so, dst, o, dec) => {
    const sv = new DataView(src.buffer, src.byteOffset + so, 16);
    const x = [0, 1, 2, 3].map((i) => sv.getUint32(i * 4, false));
    for (let i = 0; i < 32; i++) {
      const b = tau((x[i + 1] ^ x[i + 2] ^ x[i + 3] ^ rk[dec ? 31 - i : i]) >>> 0);
      x[i + 4] = (x[i] ^ b ^ rotl(b, 2) ^ rotl(b, 10) ^ rotl(b, 18) ^ rotl(b, 24)) >>> 0;
    }
    const ov = new DataView(dst.buffer, dst.byteOffset + o, 16);
    for (let i = 0; i < 4; i++) ov.setUint32(i * 4, x[35 - i], false);
  };
  return { blockSize: 16, encryptBlock: (s, so, t, o) => crypt(s, so, t, o, false), decryptBlock: (s, so, t, o) => crypt(s, so, t, o, true) };
}
const KEY_SIZES = { AES: [16, 24, 32], DES: [8], "3DES": [16, 24], SM4: [16] };
function blockCipher(algo, key) {
  if (!KEY_SIZES[algo].includes(key.length)) return null;
  return algo === "AES" ? aes(key) : algo === "DES" ? des(key) : algo === "3DES" ? tripleDes(key) : sm4(key);
}
function decryptMode(c, mode, data, iv, only = data.length) {
  const bs = c.blockSize;
  if (mode !== "ECB" && (!iv || iv.length !== bs)) return null;
  const n = Math.min(data.length, Math.ceil(only / bs) * bs);
  if ((mode === "ECB" || mode === "CBC") && (data.length % bs !== 0 || data.length === 0)) return null;
  const out = new Uint8Array(n);
  const tmp = new Uint8Array(bs);
  if (mode === "ECB") {
    for (let o = 0; o < n; o += bs) c.decryptBlock(data, o, out, o);
    return out;
  }
  if (mode === "CBC") {
    for (let o = 0; o < n; o += bs) {
      c.decryptBlock(data, o, out, o);
      for (let i = 0; i < bs; i++) out[o + i] ^= o === 0 ? iv[i] : data[o - bs + i];
    }
    return out;
  }
  const feed = Uint8Array.from(iv);
  for (let o = 0; o < n; o += bs) {
    c.encryptBlock(feed, 0, tmp, 0);
    for (let i = 0; i < bs && o + i < n; i++) out[o + i] = data[o + i] ^ tmp[i];
    if (mode === "CFB") {
      for (let i = 0; i < bs; i++) feed[i] = data[o + i] ?? 0;
    } else if (mode === "OFB") feed.set(tmp);
    else {
      for (let i = bs - 1; i >= 0; i--) {
        feed[i] = feed[i] + 1 & 255;
        if (feed[i] !== 0) break;
      }
    }
  }
  return out;
}
function unpad(b, blockSize, padding) {
  if (padding === "None") return b;
  if (padding === "Zero") {
    let n2 = b.length;
    while (n2 > 0 && b[n2 - 1] === 0) n2--;
    return b.length - n2 < blockSize ? b.subarray(0, n2) : null;
  }
  if (b.length === 0) return null;
  const n = b[b.length - 1];
  if (n < 1 || n > blockSize || n > b.length) return null;
  if (padding === "PKCS7") {
    for (let i = b.length - n; i < b.length; i++) if (b[i] !== n) return null;
  }
  if (padding === "ANSI X.923") {
    for (let i = b.length - n; i < b.length - 1; i++) if (b[i] !== 0) return null;
  }
  return b.subarray(0, b.length - n);
}
function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = j + s[i] + key[i % key.length] & 255;
    const x = s[i];
    s[i] = s[j];
    s[j] = x;
  }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = i + 1 & 255;
    j = j + s[i] & 255;
    const x = s[i];
    s[i] = s[j];
    s[j] = x;
    out[n] = data[n] ^ s[s[i] + s[j] & 255];
  }
  return out;
}
function evpBytesToKey(pass, salt, keyLen, ivLen) {
  let all = new Uint8Array(0), prev = new Uint8Array(0);
  while (all.length < keyLen + ivLen) {
    prev = md5(concatBytes(prev, pass, salt));
    all = concatBytes(all, prev);
  }
  return { key: all.subarray(0, keyLen), iv: all.subarray(keyLen, keyLen + ivLen) };
}
function aesGcmDecrypt(key, iv, data, aad = new Uint8Array(0)) {
  const c = blockCipher("AES", key);
  if (!c || data.length < 16 || iv.length === 0) return null;
  const h = new Uint8Array(16);
  c.encryptBlock(new Uint8Array(16), 0, h, 0);
  const mulH = (x) => {
    const z = new Uint8Array(16), v = Uint8Array.from(h);
    for (let i = 0; i < 128; i++) {
      if (x[i >> 3] >> 7 - (i & 7) & 1) for (let k = 0; k < 16; k++) z[k] ^= v[k];
      const lsb = v[15] & 1;
      for (let k = 15; k > 0; k--) v[k] = v[k] >> 1 | (v[k - 1] & 1) << 7;
      v[0] >>= 1;
      if (lsb) v[0] ^= 225;
    }
    return z;
  };
  const ghash = (...parts) => {
    let y = new Uint8Array(16);
    for (const p of parts) for (let o = 0; o < p.length; o += 16) {
      for (let i = 0; i < 16 && o + i < p.length; i++) y[i] ^= p[o + i];
      y = mulH(y);
    }
    return y;
  };
  const lens = (a, b) => {
    const o = new Uint8Array(16);
    const dv = new DataView(o.buffer);
    dv.setUint32(4, a * 8, false);
    dv.setUint32(12, b * 8, false);
    return o;
  };
  const ct = data.subarray(0, data.length - 16), tag = data.subarray(data.length - 16);
  let j0;
  if (iv.length === 12) {
    j0 = new Uint8Array(16);
    j0.set(iv);
    j0[15] = 1;
  } else j0 = ghash(iv, lens(0, iv.length));
  const want = ghash(aad, ct, lens(aad.length, ct.length));
  const e0 = new Uint8Array(16);
  c.encryptBlock(j0, 0, e0, 0);
  for (let i = 0; i < 16; i++) if ((want[i] ^ e0[i]) !== tag[i]) return null;
  const ctr = Uint8Array.from(j0);
  for (let i = 15; i >= 12; i--) {
    ctr[i] = ctr[i] + 1 & 255;
    if (ctr[i] !== 0) break;
  }
  return decryptMode(c, "CTR", ct, ctr);
}
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
function huffman(lengths, n) {
  const count = new Uint16Array(16), symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = (left << 1) - count[len];
    if (left < 0) return null;
  }
  const offs = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
  for (let i = 0; i < n; i++) if (lengths[i] !== 0) symbol[offs[lengths[i]]++] = i;
  return { count, symbol };
}
const FIXED = lazy(() => {
  const l = new Uint8Array(288);
  l.fill(8, 0, 144);
  l.fill(9, 144, 256);
  l.fill(7, 256, 280);
  l.fill(8, 280, 288);
  return [huffman(l, 288), huffman(new Uint8Array(30).fill(5), 30)];
});
function inflateRaw(src, start = 0, max = 32 << 20) {
  let pos2 = start, bitbuf = 0, bitcnt = 0, n = 0;
  let out = new Uint8Array(Math.max(1024, Math.min(max, src.length * 4)));
  const bits = (need) => {
    let val = bitbuf;
    while (bitcnt < need) {
      if (pos2 >= src.length) return -1;
      val |= src[pos2++] << bitcnt;
      bitcnt += 8;
    }
    bitbuf = val >>> need;
    bitcnt -= need;
    return val & (1 << need) - 1;
  };
  const decode = (h) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len <= 15; len++) {
      const b = bits(1);
      if (b < 0) return -1;
      code |= b;
      const count = h.count[len];
      if (code - count < first) return h.symbol[index + (code - first)];
      index += count;
      first = first + count << 1;
      code <<= 1;
    }
    return -1;
  };
  const put = (b) => {
    if (n >= out.length) {
      if (out.length >= max) return false;
      const o = new Uint8Array(Math.min(max, out.length * 2));
      o.set(out);
      out = o;
    }
    out[n++] = b;
    return true;
  };
  const codes = (lc, dc) => {
    for (; ; ) {
      const sym = decode(lc);
      if (sym < 0) return false;
      if (sym < 256) {
        if (!put(sym)) return false;
        continue;
      }
      if (sym === 256) return true;
      if (sym - 257 >= 29) return false;
      const eb = bits(LEN_EXTRA[sym - 257]);
      const ds = eb < 0 ? -1 : decode(dc);
      if (ds < 0 || ds >= 30) return false;
      const db = bits(DIST_EXTRA[ds]);
      if (db < 0) return false;
      const dist = DIST_BASE[ds] + db;
      if (dist > n) return false;
      for (let len = LEN_BASE[sym - 257] + eb; len > 0; len--) if (!put(out[n - dist])) return false;
    }
  };
  for (; ; ) {
    const last = bits(1), type = bits(2);
    if (last < 0 || type < 0) return null;
    if (type === 0) {
      bitbuf = 0;
      bitcnt = 0;
      if (pos2 + 4 > src.length) return null;
      const len = src[pos2] | src[pos2 + 1] << 8, nlen = src[pos2 + 2] | src[pos2 + 3] << 8;
      pos2 += 4;
      if ((len ^ 65535) !== nlen || pos2 + len > src.length) return null;
      for (let i = 0; i < len; i++) if (!put(src[pos2++])) return null;
    } else if (type === 1) {
      const [l, d] = FIXED();
      if (!codes(l, d)) return null;
    } else if (type === 2) {
      const nl = bits(5), nd = bits(5), nc = bits(4);
      if (nl < 0 || nd < 0 || nc < 0 || nl + 257 > 286 || nd + 1 > 30) return null;
      const NL2 = nl + 257, ND = nd + 1;
      const cl = new Uint8Array(19);
      for (let i = 0; i < nc + 4; i++) {
        const b = bits(3);
        if (b < 0) return null;
        cl[CL_ORDER[i]] = b;
      }
      const clh = huffman(cl, 19);
      if (!clh) return null;
      const lengths = new Uint8Array(NL2 + ND);
      for (let i = 0; i < NL2 + ND; ) {
        const sym = decode(clh);
        if (sym < 0) return null;
        if (sym < 16) {
          lengths[i++] = sym;
          continue;
        }
        if (sym === 16 && i === 0) return null;
        const prev = sym === 16 ? lengths[i - 1] : 0;
        const b = bits(sym === 16 ? 2 : sym === 17 ? 3 : 7);
        if (b < 0) return null;
        let rep = (sym === 18 ? 11 : 3) + b;
        if (i + rep > NL2 + ND) return null;
        while (rep-- > 0) lengths[i++] = prev;
      }
      if (lengths[256] === 0) return null;
      const lc = huffman(lengths.subarray(0, NL2), NL2), dc = huffman(lengths.subarray(NL2), ND);
      if (!lc || !dc || !codes(lc, dc)) return null;
    } else return null;
    if (last) break;
  }
  return { out: out.subarray(0, n), end: pos2 };
}
const le32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
function gunzip(b) {
  if (b.length < 18 || b[0] !== 31 || b[1] !== 139 || b[2] !== 8) return null;
  const flg = b[3];
  let p = 10;
  if (flg & 4) {
    if (p + 2 > b.length) return null;
    p += 2 + (b[p] | b[p + 1] << 8);
  }
  for (const bit of [8, 16]) if (flg & bit) {
    while (p < b.length && b[p] !== 0) p++;
    p++;
  }
  if (flg & 2) p += 2;
  if (p >= b.length) return null;
  const r = inflateRaw(b, p);
  if (!r || r.end + 8 > b.length) return null;
  const crc = crc32(r.out);
  const want = le32(b, r.end);
  if ((crc[0] << 24 | crc[1] << 16 | crc[2] << 8 | crc[3]) >>> 0 !== want || le32(b, r.end + 4) !== r.out.length >>> 0) return null;
  return { out: r.out, end: r.end + 8 };
}
function zlibInflate(b) {
  if (b.length < 6 || (b[0] & 15) !== 8 || (b[0] << 8 | b[1]) % 31 !== 0 || (b[1] & 32) !== 0) return null;
  const r = inflateRaw(b, 2);
  if (!r || r.end + 4 > b.length) return null;
  let s1 = 1, s2 = 0;
  for (let i = 0; i < r.out.length; i++) {
    s1 = (s1 + r.out[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const want = (b[r.end] << 24 | b[r.end + 1] << 16 | b[r.end + 2] << 8 | b[r.end + 3]) >>> 0;
  return (s2 << 16 | s1) >>> 0 === want ? { out: r.out, end: r.end + 4 } : null;
}
const JWT_ALG = {
  HS256: "HMAC-SHA-256",
  HS384: "HMAC-SHA-384",
  HS512: "HMAC-SHA-512",
  RS256: "RSA（PKCS#1 v1.5）加 SHA-256",
  RS384: "RSA（PKCS#1 v1.5）加 SHA-384",
  RS512: "RSA（PKCS#1 v1.5）加 SHA-512",
  PS256: "RSA-PSS 加 SHA-256",
  PS384: "RSA-PSS 加 SHA-384",
  PS512: "RSA-PSS 加 SHA-512",
  ES256: "ECDSA（P-256）加 SHA-256",
  ES384: "ECDSA（P-384）加 SHA-384",
  ES512: "ECDSA（P-521）加 SHA-512",
  EdDSA: "EdDSA",
  none: "没有签名"
};
function jwtOf(v) {
  const m = /^(?:Bearer\s+)?(eyJ[A-Za-z0-9_-]+)\.(eyJ[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/i.exec(v);
  if (!m) return null;
  const part = (x) => {
    const b = base64Bytes(x);
    const t = b ? utf8Text(b) : null;
    if (t === null) return null;
    try {
      const o = JSON.parse(t);
      return o && typeof o === "object" ? t : null;
    } catch {
      return null;
    }
  };
  const header = part(m[1]), payload = part(m[2]);
  if (header === null || payload === null) return null;
  const alg = String(JSON.parse(header).alg ?? "");
  return { header, payload, alg, algName: JWT_ALG[alg] ?? null, signed: m[1] + "." + m[2], sig: (m[3] ? base64Bytes(m[3]) : null) ?? new Uint8Array(0) };
}
function jwtKeyAmong(jwt, salts) {
  const algo = { HS256: "SHA-256", HS384: "SHA-384", HS512: "SHA-512" }[jwt.alg];
  if (!algo || jwt.sig.length !== DIGESTS[algo].size) return null;
  const msg = utf8Bytes(jwt.signed);
  for (const a of salts) {
    if (!a.text.length || a.text.length > 512) continue;
    const keys = [utf8Bytes(a.text), ...base64Bytes(a.text) && a.text.length >= 16 ? [base64Bytes(a.text)] : []];
    for (const k of keys) {
      const d = hmac(algo, k, msg);
      if (d.every((x, i) => x === jwt.sig[i])) return a;
    }
  }
  return null;
}
function valueShape(value) {
  const v = value.trim();
  const uu = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-([0-9a-fA-F])[0-9a-fA-F]{3}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.exec(v);
  if (uu) return { bytes: null, enc: null, text: "36 个字符，UUID 的写法（32 个十六进制字符分成 5 段）" + (uu[1] === "4" ? "，版本位是 4：按 UUID 的规范，这一版是随机生成的" : /[1-8]/.test(uu[1]) ? "，版本位是 " + uu[1] : "") };
  const jwt = jwtOf(v);
  if (jwt) return { bytes: null, enc: null, text: v.length + " 个字符，" + (/^Bearer\s/i.test(v) ? "Bearer 后面是 " : "") + "JWT 的写法（三段 Base64 用 . 连着：头部、载荷、签名）", jwt };
  const segs = v.split(/[-:.]/);
  if (segs.length >= 3 && segs.every((x) => /^[0-9a-fA-F]{4,}$/.test(x)) && /[a-fA-F]/.test(v) && v.length - segs.length + 1 >= 24) {
    return { bytes: null, enc: null, text: v.length + " 个字符，" + segs.length + " 段十六进制用「" + v[segs[0].length] + "」连着（各段 " + segs.map((x) => x.length).join("、") + " 个字符）" };
  }
  if (/^\d+$/.test(v)) return { bytes: null, enc: null, text: v.length + " 个字符，全是数字" };
  const hx = v.length >= 8 ? hexBytes(v) : null;
  if (hx) return { bytes: hx, enc: /[A-F]/.test(v) && !/[a-f]/.test(v) ? "HEX" : "hex", text: v.length + " 个字符，十六进制" + (/[A-F]/.test(v) && !/[a-f]/.test(v) ? "（大写）" : "") + "，" + hx.length + " 个字节" };
  const b = v.length >= 12 ? base64Bytes(v) : null;
  if (b) return { bytes: b, enc: /[-_]/.test(v) ? "base64url" : "base64", text: v.length + " 个字符，Base64" + (/[-_]/.test(v) ? "（URL 写法）" : "") + "，解码后 " + b.length + " 个字节" };
  return { bytes: null, enc: null, text: v.length + " 个字符" };
}
const BY_SIZE = { 4: ["CRC32"], 16: ["MD5"], 20: ["SHA-1"], 28: ["SHA-224"], 32: ["SHA-256", "SM3"], 48: ["SHA-384"], 64: ["SHA-512"] };
function digestsOfSize(bytes) {
  return BY_SIZE[bytes] ?? [];
}
const kindOf$1 = (n) => ({ name: n, fn: DIGESTS[n].fn, size: DIGESTS[n].size, block: DIGESTS[n].block });
function hmacWith$1(k, key, msg) {
  let kk = key.length > k.block ? k.fn(key) : key;
  if (kk.length < k.block) {
    const p = new Uint8Array(k.block);
    p.set(kk);
    kk = p;
  }
  const i = new Uint8Array(k.block + msg.length), o = new Uint8Array(k.block + k.size);
  for (let x = 0; x < k.block; x++) {
    i[x] = kk[x] ^ 54;
    o[x] = kk[x] ^ 92;
  }
  i.set(msg, k.block);
  o.set(k.fn(i), k.block);
  return k.fn(o);
}
const hex8 = (n) => "0x" + (n >>> 0).toString(16).padStart(8, "0");
function variantsFromFindings(findings) {
  const out = [];
  const groups = /* @__PURE__ */ new Map();
  for (const f of findings) {
    if (f.status !== "modified" || !f.modified.length || !["MD5", "SHA-1", "SHA-256", "SM3"].includes(f.algo)) continue;
    const k = f.algo + "@" + (f.fn ? f.fn.start : -1);
    groups.set(k, [...groups.get(k) ?? [], f]);
  }
  for (const [k, list2] of groups) {
    const algo = k.split("@")[0];
    const swap = /* @__PURE__ */ new Map();
    const changes = [];
    for (const f of list2) for (const m of f.modified) {
      swap.set(m.expected >>> 0, m.found >>> 0);
      changes.push(f.part + "里的 " + hex8(m.expected) + " 改成了 " + hex8(m.found));
    }
    const sw = (a) => a.map((v) => swap.get(v >>> 0) ?? v);
    const fn = algo === "MD5" ? (m) => md5(m, { t: sw(MD5_T()), init: sw(MD5_INIT) }) : algo === "SHA-1" ? (m) => sha1(m, { init: sw(SHA1_INIT), k: sw(SHA1_K) }) : algo === "SHA-256" ? (m) => sha256(m, { init: sw(SHA256_INIT()), k: sw(SHA256_K()) }) : (m) => sm3(m, { iv: sw(SM3_IV), t: sw(SM3_T) });
    const std = DIGESTS[algo];
    out.push({ name: "改过的 " + algo, fn, size: std.size, block: std.block, changes });
  }
  return out;
}
function variantMatches(k, input, got) {
  const d = k.fn(utf8Bytes(input));
  const g2 = got.trim();
  return g2.toLowerCase() === hexOf$1(d) || g2 === base64Of$1(d);
}
const SKIP_HEADERS = /^(user-agent|accept|accept-.*|content-type|content-length|referer|origin|host|connection|cache-control|pragma|sec-.*|upgrade-insecure-requests|x-requested-with|if-.*|range|dnt|priority)$/i;
const WHERE = { query: "query 参数 ", body: "请求体字段 ", form: "表单字段 ", header: "请求头 ", cookie: "Cookie " };
function requestAtoms(fields, req, self) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (label, text, kind) => {
    if (!text || text.length > 65536 || seen.has(text) || text === self.value) return;
    seen.add(text);
    out.push({ label, text, kind });
  };
  const isSelf = (f) => f.where === self.where && f.path === self.path;
  const params = fields.filter((f) => (f.where === "query" || f.where === "body" || f.where === "form") && !isSelf(f) && !/[.[]/.test(f.path));
  const sets = [];
  const q = params.filter((f) => f.where === "query"), b = params.filter((f) => f.where !== "query");
  if (q.length) sets.push(["query 参数", q]);
  if (b.length) sets.push(["请求体字段", b]);
  if (q.length && b.length) sets.push(["query 参数和请求体字段", params]);
  for (const [what, list2] of sets) {
    const sorted = [...list2].sort((x, y) => x.field < y.field ? -1 : x.field > y.field ? 1 : 0);
    const nonEmpty = sorted.filter((f) => f.value !== "");
    add(what + "按名字排序拼成 k=v&k=v", sorted.map((f) => f.field + "=" + f.value).join("&"), "canon");
    if (nonEmpty.length !== sorted.length) add(what + "（去掉空值）按名字排序拼成 k=v&k=v", nonEmpty.map((f) => f.field + "=" + f.value).join("&"), "canon");
    add(what + "按名字排序、名字和值直接连起来", sorted.map((f) => f.field + f.value).join(""), "canon");
    add(what + "按名字排序、只把值连起来", sorted.map((f) => f.value).join(""), "canon");
    add(what + "按原来的顺序拼成 k=v&k=v", list2.map((f) => f.field + "=" + f.value).join("&"), "canon");
    add(what + "按原来的顺序、只把值连起来", list2.map((f) => f.value).join(""), "canon");
  }
  let u = null;
  try {
    u = new URL(req.url);
  } catch {
    u = null;
  }
  if (req.postData) {
    add("请求体原文", req.postData, "whole");
    if (self.where === "body" && !/[.[]/.test(self.path)) {
      try {
        const o = JSON.parse(req.postData);
        if (o && typeof o === "object" && !Array.isArray(o) && self.field in o) {
          delete o[self.field];
          add("请求体（JSON）去掉 " + self.field + " 之后", JSON.stringify(o), "canon");
        }
      } catch {
      }
    }
  }
  if (u) {
    if (u.search.length > 1) {
      add("查询串原文", u.search.slice(1), "whole");
      if (self.where === "query") add("查询串去掉 " + self.field + " 之后", u.search.slice(1).split("&").filter((p) => p.split("=")[0] !== self.field).join("&"), "canon");
    }
    add("路径", u.pathname, "whole");
    add("路径加查询串", u.pathname + u.search, "whole");
    add("完整地址", req.url, "whole");
  }
  const rest = fields.filter((f) => !isSelf(f) && f.value !== "" && f.where !== "raw-body");
  const rank = (f) => f.where === "header" ? SKIP_HEADERS.test(f.field) ? 9 : 1 : f.where === "cookie" ? 2 : 0;
  let cookies = 0;
  for (const f of [...rest].sort((x, y) => rank(x) - rank(y))) {
    if (rank(f) === 9 || f.where === "cookie" && ++cookies > 8) continue;
    if (f.value.length > 4096) continue;
    add((WHERE[f.where] ?? "") + f.path, f.value, "field");
  }
  add("请求方法", req.method.toUpperCase(), "whole");
  return out;
}
const SEPS = ["", "&", "|", ":", ",", "_", "-", ".", "#", "/", "\n"];
const SALT_SEPS = ["", "&", "|", ":", "_"];
function recomputeDigest(value, atoms, extra = [], opts = {}) {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 1500;
  const shape = valueShape(value);
  const res = { match: null, kinds: [], tried: 0, ms: 0, timedOut: false };
  const done = (m2) => {
    res.match = m2;
    res.ms = Date.now() - t0;
    return res;
  };
  if (!shape.bytes || !shape.enc) return done(null);
  const want = shape.bytes, n = want.length;
  const kinds = [...digestsOfSize(n).map(kindOf$1), ...extra.filter((k) => k.size === n)].map((k) => ({ k, sliced: false }));
  if ((shape.enc === "hex" || shape.enc === "HEX") && n === 8) kinds.push({ k: kindOf$1("MD5"), sliced: true }, ...extra.filter((k) => k.size === 16).map((k) => ({ k, sliced: true })));
  res.kinds = kinds.map((x) => x.k.name + (x.sliced ? "（取一段）" : ""));
  if (!kinds.length) return done(null);
  const output = shape.enc === "hex" ? "十六进制（小写）" : shape.enc === "HEX" ? "十六进制（大写）" : shape.enc === "base64url" ? "Base64（URL 写法）" : "Base64";
  const wantHex = hexOf$1(want);
  const same2 = (d) => {
    for (let i = 0; i < n; i++) if (d[i] !== want[i]) return false;
    return true;
  };
  const enc2 = /* @__PURE__ */ new Map();
  const B = (a) => {
    let b = enc2.get(a);
    if (!b) {
      b = utf8Bytes(a.text);
      enc2.set(a, b);
    }
    return b;
  };
  const sepB = new Map(SEPS.map((s) => [s, utf8Bytes(s)]));
  const join = (parts) => {
    let len = 0;
    const bs = parts.map((p) => {
      const b = "sep" in p ? sepB.get(p.sep) ?? utf8Bytes(p.sep) : B(p);
      len += b.length;
      return b;
    });
    const o = new Uint8Array(len);
    let at = 0;
    for (const b of bs) {
      o.set(b, at);
      at += b.length;
    }
    return o;
  };
  let ticks = 0;
  const late = () => {
    if ((++ticks & 255) === 0 && Date.now() - t0 > maxMs) res.timedOut = true;
    return res.timedOut;
  };
  const tryMsg = (parts, msg, hmacKey) => {
    for (const { k, sliced } of kinds) {
      res.tried++;
      const d = hmacKey ? hmacWith$1(k, B(hmacKey), msg) : k.fn(msg);
      if (!sliced) {
        if (same2(d)) return { kind: k, parts, output, ...hmacKey ? { hmacKey } : {} };
        continue;
      }
      const at = hexOf$1(d).indexOf(wantHex);
      if (at >= 0 && at % 2 === 0) return { kind: k, parts, output, slice: { from: at, to: at + wantHex.length }, ...hmacKey ? { hmacKey } : {} };
    }
    return null;
  };
  const tryParts = (parts) => tryMsg(parts, join(parts));
  const inners = [kindOf$1("MD5"), kindOf$1("SHA-1"), kindOf$1("SHA-256")];
  const tryDouble = (parts, tail) => {
    const msg = join(parts);
    for (const ik of inners) for (const upper of [false, true]) {
      const h = hexOf$1(ik.fn(msg));
      const text = utf8Bytes(upper ? h.toUpperCase() : h);
      const m2 = tryMsg(parts, tail ? (() => {
        const t = B(tail);
        const o = new Uint8Array(text.length + t.length);
        o.set(text);
        o.set(t, text.length);
        return o;
      })() : text);
      if (m2) return { ...m2, inner: { kind: ik, upper, ...tail ? { tail } : {} } };
    }
    return null;
  };
  const fields = atoms.filter((a) => a.kind !== "salt");
  const salts = atoms.filter((a) => a.kind === "salt").slice(0, 240);
  const small = fields.filter((a) => a.kind === "field" && a.text.length <= 256).slice(0, 12);
  const wholes = fields.filter((a) => a.kind !== "field" && a.text.length <= 8192).slice(0, 6);
  let m;
  for (const a of fields) {
    if (m = tryParts([a])) return done(m);
  }
  for (const a of fields) for (const s of salts) {
    for (const sep of SALT_SEPS) {
      if ((m = tryParts(sep ? [a, { sep }, s] : [a, s])) || (m = tryParts(sep ? [s, { sep }, a] : [s, a]))) return done(m);
    }
    if ((m = tryParts([s, a, s])) || (m = tryParts([a, { sep: "&key=" }, s])) || (m = tryParts([a, { sep: "&secret=" }, s])) || (m = tryParts([a, { sep: "key=" }, s]))) return done(m);
    if (late()) return done(null);
  }
  for (const a of fields) for (const b of fields) {
    if (a === b) continue;
    for (const sep of SEPS) {
      if (m = tryParts(sep ? [a, { sep }, b] : [a, b])) return done(m);
    }
    if (late()) return done(null);
  }
  const hmacParts = [...small, ...wholes];
  for (const key of [...salts.slice(0, 80), ...small.filter((a) => a.text.length >= 6 && a.text.length <= 128)]) {
    for (const a of fields) {
      if (a !== key && (m = tryMsg([a], B(a), key))) return done(m);
    }
    for (const a of hmacParts) for (const b of hmacParts) {
      if (a === b || a === key || b === key || a.kind !== "field" && b.kind !== "field") continue;
      for (const sep of ["", "&", "\n"]) {
        const parts = sep ? [a, { sep }, b] : [a, b];
        if (m = tryMsg(parts, join(parts), key)) return done(m);
      }
    }
    if (late()) return done(null);
  }
  for (const a of fields) {
    if (m = tryDouble([a])) return done(m);
    for (const s of salts.slice(0, 60)) {
      if ((m = tryDouble([a], s)) || (m = tryDouble([a, s])) || (m = tryDouble([s, a]))) return done(m);
    }
    if (late()) return done(null);
  }
  const three = [...small, ...wholes, ...salts.slice(0, 24)];
  const count = (k, ...xs) => xs.filter(k).length;
  for (const a of three) for (const b of three) {
    if (a === b) continue;
    for (const c of three) {
      if (c === a || c === b || count((x) => x.kind === "salt", a, b, c) > 1 || count((x) => x.kind === "canon" || x.kind === "whole", a, b, c) > 1) continue;
      for (const sep of ["", "&", "|", ":", ",", "_"]) {
        if (m = tryParts(sep ? [a, { sep }, b, { sep }, c] : [a, b, c])) return done(m);
      }
      if (late()) return done(null);
    }
  }
  return done(null);
}
const quote = (s) => JSON.stringify(s.length > 80 ? s.slice(0, 80) + "…" : s);
function formulaText(m) {
  const input = m.parts.map((p) => "sep" in p ? quote(p.sep) : p.label).join(" + ");
  const inner = m.inner ? m.inner.kind.name + "(" + input + ") 的十六进制（" + (m.inner.upper ? "大写" : "小写") + "）" + (m.inner.tail ? " + " + m.inner.tail.label : "") : input;
  const call = m.hmacKey ? "HMAC-" + m.kind.name + "(密钥 = " + m.hmacKey.label + "，消息 = " + inner + ")" : m.kind.name + "(" + inner + ")";
  return call + (m.slice ? " 的十六进制的第 " + (m.slice.from + 1) + "～" + m.slice.to + " 个字符" : "") + "，写成" + (/^[A-Za-z]/.test(m.output) ? " " : "") + m.output;
}
function formulaValues(m) {
  const out = [];
  for (const p of [...m.parts, ...m.inner?.tail ? [m.inner.tail] : [], ...m.hmacKey ? [m.hmacKey] : []]) if (!("sep" in p) && p.kind !== "salt") out.push(p.label + " = " + quote(p.text));
  return out;
}
const STANDARD = { length: null, dashes: [8, 13, 18, 23], version: { at: 14, digit: "4" }, variant: 19, same: [], letters: "any", standard: true };
const RANDOM_UUID = { length: 36, dashes: [8, 13, 18, 23], version: { at: 14, digit: "4" }, variant: 19, same: [], letters: "lower" };
const keyName$2 = (p, computed) => !computed && libExports.isIdentifier(p) ? p.name : libExports.isStringLiteral(p) ? p.value : null;
const isNum = (n, v) => !!n && libExports.isNumericLiteral(n) && (v === void 0 || n.value === v);
const idxOf = (m) => libExports.isMemberExpression(m) && m.computed && libExports.isNumericLiteral(m.property) && Number.isInteger(m.property.value) ? m.property.value : null;
const arrOf = (m) => libExports.isMemberExpression(m) && libExports.isIdentifier(m.object) ? m.object.name : null;
const isFn = (n) => !!n && libExports.isFunction(n);
function randomIn(n) {
  let got = null;
  libExports.traverseFast(n, (x) => {
    if (got || x.type !== "MemberExpression" && x.type !== "OptionalMemberExpression") return;
    const k = keyName$2(x.property, x.computed);
    if (k === "random" && libExports.isIdentifier(x.object, { name: "Math" })) got = "Math.random";
    else if (k === "getRandomValues") got = "crypto.getRandomValues";
    else if (k === "randomUUID") got = "crypto.randomUUID";
  });
  return got;
}
function orAnd(n, orV, andV) {
  let hit = false;
  const isAnd = (y) => !!y && y.type === "BinaryExpression" && y.operator === "&" && (isNum(y.left, andV) || isNum(y.right, andV));
  libExports.traverseFast(n, (x) => {
    if (hit || x.type !== "BinaryExpression" || x.operator !== "|") return;
    if (isNum(x.right, orV) && isAnd(x.left) || isNum(x.left, orV) && isAnd(x.right)) hit = true;
  });
  return hit;
}
const variantBits = (n) => orAnd(n, 8, 3);
function broofaBits(n) {
  let hit = false;
  libExports.traverseFast(n, (x) => {
    if (!hit && x.type === "BinaryExpression" && x.operator === ">>" && isNum(x.left, 15) && x.right?.type === "BinaryExpression" && x.right.operator === "/" && isNum(x.right.right, 4)) hit = true;
  });
  return hit;
}
function callsProp(n, prop, arg) {
  let hit = false;
  libExports.traverseFast(n, (x) => {
    if (hit || x.type !== "CallExpression" || !libExports.isMemberExpression(x.callee) || keyName$2(x.callee.property, x.callee.computed) !== prop) return;
    if (arg === void 0 || isNum(x.arguments[0], arg)) hit = true;
  });
  return hit;
}
function lettersIn(p) {
  let lower = false, upper = false;
  const look = (s) => {
    if (/^0123456789abcdef$/.test(s)) lower = true;
    else if (/^0123456789ABCDEF$/.test(s)) upper = true;
  };
  if (p.isStringLiteral()) look(p.node.value);
  p.traverse({
    StringLiteral(q) {
      look(q.node.value);
    },
    Identifier(q) {
      const b = q.scope.getBinding(q.node.name);
      const init2 = b && b.path.isVariableDeclarator() ? b.path.node.init : null;
      if (init2 && libExports.isStringLiteral(init2)) look(init2.value);
    }
  });
  if (callsProp(p.node, "toString", 16)) lower = true;
  if (callsProp(p.node, "toUpperCase")) return "upper";
  return lower && !upper ? "lower" : upper && !lower ? "upper" : "any";
}
function layoutOf(st, letters, needVersion) {
  const fixed = st.flatMap((s, i) => s.k === "fixed" ? [i] : []);
  const variants = st.flatMap((s, i) => s.k === "variant" ? [i] : []);
  const dashes = st.flatMap((s, i) => s.k === "dash" ? [i] : []);
  if (st.length - dashes.length !== 32) return null;
  const v = fixed.length === 1 && /^[1-8]$/.test(st[fixed[0]].ch) ? { at: fixed[0], digit: st[fixed[0]].ch } : null;
  if (needVersion && !v || fixed.length > 1) return null;
  const groups = /* @__PURE__ */ new Map();
  st.forEach((s, i) => {
    if (s.k === "copy") groups.set(s.root, [...groups.get(s.root) ?? [s.root], i]);
  });
  return { length: st.length, dashes, version: v, variant: variants.length === 1 ? variants[0] : null, same: [...groups.values()], letters };
}
function charsGen(fp) {
  const body = fp.get("body");
  if (!body.isBlockStatement()) return null;
  let arr = null, random = null, letters = "any", bad = false, joined = false;
  let st = [];
  const rootOf = (k) => {
    const s = st[k];
    return s && s.k === "copy" ? s.root : k;
  };
  const apply = (targets, valPath) => {
    const val = valPath.node;
    let s = null;
    if (libExports.isStringLiteral(val) && val.value.length === 1) s = val.value === "-" ? { k: "dash" } : /^[0-9a-f]$/i.test(val.value) ? { k: "fixed", ch: val.value.toLowerCase() } : null;
    else if (isNum(val) && Number.isInteger(val.value) && val.value >= 0 && val.value < 16) s = { k: "fixed", ch: val.value.toString(16) };
    else if (variantBits(val)) s = { k: "variant" };
    else if (arrOf(val) === arr && idxOf(val) !== null) {
      const q = idxOf(val);
      const sq = st[q];
      s = !sq ? null : sq.k === "fixed" || sq.k === "dash" ? sq : { k: "copy", root: rootOf(q) };
    } else if (randomIn(val)) s = { k: "rand" };
    if (!s) {
      bad = true;
      return;
    }
    for (const k of targets) {
      if (k >= st.length) {
        bad = true;
        return;
      }
      st[k] = s;
    }
  };
  const joinOf = (n, scope) => {
    if (n && libExports.isIdentifier(n)) {
      const b = scope.getBinding(n.name);
      n = b && b.path.isVariableDeclarator() && b.constantViolations.length === 0 ? b.path.node.init : null;
    }
    return !!n && libExports.isCallExpression(n) && libExports.isMemberExpression(n.callee) && arrOf(n.callee) === arr && keyName$2(n.callee.property, n.callee.computed) === "join" && libExports.isStringLiteral(n.arguments[0]) && n.arguments[0].value === "";
  };
  body.traverse({
    Function(p) {
      p.skip();
    },
    ForStatement(p) {
      const test = p.node.test;
      if (arr || !test || !libExports.isBinaryExpression(test) || test.operator !== "<" || !libExports.isIdentifier(test.left) || !isNum(test.right)) return;
      const i = test.left.name, n = test.right.value;
      if (n < 32 || n > 40) return;
      let fill = null;
      p.get("body").traverse({
        Function(q) {
          q.skip();
        },
        AssignmentExpression(q) {
          const l = q.node.left;
          if (fill || q.node.operator !== "=" || !libExports.isMemberExpression(l) || !l.computed || !libExports.isIdentifier(l.property, { name: i }) || !libExports.isIdentifier(l.object)) return;
          const rnd = randomIn(q.node.right);
          if (rnd) fill = { a: l.object.name, rnd, letters: lettersIn(q.get("right")) };
        }
      });
      if (!fill) return;
      const fl = fill;
      arr = fl.a;
      random = fl.rnd;
      letters = fl.letters;
      st = Array.from({ length: n }, () => ({ k: "rand" }));
    },
    AssignmentExpression(p) {
      if (!arr || p.node.operator !== "=" || p.parentPath.isAssignmentExpression() && p.parentPath.node.right === p.node) return;
      const targets = [];
      let q = p;
      while (q.isAssignmentExpression() && q.node.operator === "=" && arrOf(q.node.left) === arr && idxOf(q.node.left) !== null) {
        targets.push(idxOf(q.node.left));
        q = q.get("right");
      }
      if (targets.length) apply(targets.reverse(), q);
    },
    ReturnStatement(p) {
      if (arr && joinOf(p.node.argument, p.scope)) joined = true;
    }
  });
  if (!arr || !joined || bad || st.some((s) => !s)) return null;
  const layout = layoutOf(st, letters, true);
  if (!layout) return null;
  return { start: fp.node.start, end: fp.node.end, name: fnName$3(fp), how: "chars", random, layout, count: st.filter((s) => s.k !== "dash").length };
}
function bytesGen(fp) {
  let six = false, eight = false;
  libExports.traverseFast(fp.node.body, (x) => {
    if (x.type !== "AssignmentExpression" || x.operator !== "=") return;
    const i = idxOf(x.left);
    if (i === 6 && orAnd(x.right, 64, 15)) six = true;
    if (i === 8 && orAnd(x.right, 128, 63)) eight = true;
  });
  if (!six || !eight) return null;
  return { start: fp.node.start, end: fp.node.end, name: fnName$3(fp), how: "bytes", random: randomIn(fp.node) ?? "随机字节", layout: STANDARD };
}
function segWidth(fn) {
  if (!randomIn(fn) || !callsProp(fn, "toString", 16) || !(callsProp(fn, "substring", 1) || callsProp(fn, "substr", 1) || callsProp(fn, "slice", 1))) return null;
  let k = null;
  libExports.traverseFast(fn, (x) => {
    if (k !== null || x.type !== "NumericLiteral") return;
    for (let e = 2; e <= 8; e++) if (x.value === 16 ** e) k = e;
  });
  return k;
}
function segmentsGen(fp) {
  const ret = singleReturn(fp);
  if (!ret || !libExports.isBinaryExpression(ret.node) || ret.node.operator !== "+") return null;
  const parts = [];
  const flat = (p) => {
    if (p.isBinaryExpression() && p.node.operator === "+") {
      flat(p.get("left"));
      flat(p.get("right"));
    } else parts.push(p);
  };
  flat(ret);
  const st = [];
  const widths = [];
  let random = null;
  for (const p of parts) {
    if (p.isStringLiteral()) {
      if (!/^-*$/.test(p.node.value)) return null;
      for (let i = 0; i < p.node.value.length; i++) st.push({ k: "dash" });
      continue;
    }
    if (!p.isCallExpression() || !libExports.isIdentifier(p.node.callee) || p.node.arguments.length) return null;
    const f = fnOfBinding(p.scope.getBinding(p.node.callee.name));
    const w = f ? segWidth(f.node) : null;
    if (!w || !f) return null;
    random = random ?? randomIn(f.node);
    if (st.length && st[st.length - 1].k !== "dash" && widths.length) widths[widths.length - 1] += w;
    else widths.push(w);
    for (let i = 0; i < w; i++) st.push({ k: "rand" });
  }
  const layout = layoutOf(st, "lower", false);
  if (!layout || !layout.dashes.length) return null;
  return { start: fp.node.start, end: fp.node.end, name: fnName$3(fp), how: "segments", random, layout, segments: widths };
}
function singleReturn(fp) {
  const body = fp.get("body");
  if (!body.isBlockStatement()) return body.isExpression() ? body : null;
  const rets = [];
  body.traverse({ Function(p) {
    p.skip();
  }, ReturnStatement(p) {
    rets.push(p);
  } });
  if (rets.length !== 1 || !rets[0].node.argument) return null;
  return rets[0].get("argument");
}
function fnOfBinding(b) {
  if (!b || b.constantViolations.length) return null;
  if (b.path.isFunctionDeclaration()) return b.path;
  if (b.path.isVariableDeclarator() && isFn(b.path.node.init)) return b.path.get("init");
  return null;
}
function callGen(cp) {
  const c = cp.node.callee;
  if (!libExports.isMemberExpression(c) && !libExports.isOptionalMemberExpression(c)) return null;
  const prop = keyName$2(c.property, c.computed);
  const at = { start: cp.node.start, end: cp.node.end, name: "" };
  if (prop === "randomUUID" && cp.node.arguments.length === 0) return { ...at, how: "randomUUID", random: "crypto.randomUUID", layout: RANDOM_UUID };
  if (prop !== "replace") return null;
  const [re, cb] = cp.node.arguments;
  if (!re || !libExports.isRegExpLiteral(re) || !re.flags.includes("g")) return null;
  const m = /^\[([0-9a-zA-Z]+)\]$/.exec(re.pattern) ?? /^([0-9a-zA-Z])$/.exec(re.pattern);
  if (!m) return null;
  const chars = [...m[1]];
  let text = libExports.isStringLiteral(c.object) ? c.object.value : null;
  if (text === null) {
    const ev = cp.get("callee.object").evaluate();
    if (ev.confident && typeof ev.value === "string") text = ev.value;
  }
  if (text === null || !/^[0-9a-zA-Z-]{32,40}$/.test(text)) return null;
  let cbNode = isFn(cb) ? cb : null;
  if (!cbNode && cb && libExports.isIdentifier(cb)) cbNode = fnOfBinding(cp.scope.getBinding(cb.name))?.node ?? null;
  const random = cbNode ? randomIn(cbNode) : null;
  if (!cbNode || !random) return null;
  const variant = chars.includes("y") && variantBits(cbNode) ? "y" : chars.includes("8") && broofaBits(cbNode) ? "8" : null;
  const st = [];
  for (const ch of text) {
    if (chars.includes(ch)) st.push(ch === variant ? { k: "variant" } : { k: "rand" });
    else if (ch === "-") st.push({ k: "dash" });
    else if (/[0-9a-f]/i.test(ch)) st.push({ k: "fixed", ch: ch.toLowerCase() });
    else return null;
  }
  const layout = layoutOf(st, callsProp(cbNode, "toString", 16) ? "lower" : "any", false);
  if (!layout) return null;
  return { ...at, how: "template", random, layout, template: { text, chars, variant } };
}
function fnGen(fp, steps, tr, code, depth) {
  const g2 = charsGen(fp) ?? bytesGen(fp) ?? segmentsGen(fp);
  if (g2) return { gen: g2, unresolved: null };
  const ret = singleReturn(fp);
  if (!ret) return null;
  const inner = traceValue(ret, steps, tr, code, depth + 1);
  if (inner?.gen && (inner.gen.how === "template" || inner.gen.how === "randomUUID") && inner.gen.name === "") inner.gen = { ...inner.gen, start: fp.node.start, end: fp.node.end, name: fnName$3(fp) };
  return inner;
}
const snippet = (code, n) => code.slice(n.start, n.end).replace(/\s+/g, " ").slice(0, 80);
const BUILTINS = /* @__PURE__ */ new Set([
  "String",
  "Number",
  "Boolean",
  "Object",
  "Array",
  "Date",
  "JSON",
  "Math",
  "RegExp",
  "Symbol",
  "BigInt",
  "Error",
  "Promise",
  "Reflect",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "escape",
  "unescape",
  "btoa",
  "atob",
  "setTimeout",
  "setInterval",
  "fetch",
  "require",
  "eval",
  "Function",
  "Uint8Array",
  "ArrayBuffer",
  "TextEncoder",
  "TextDecoder",
  "crypto",
  "window",
  "self",
  "globalThis",
  "document",
  "navigator",
  "location"
]);
function traceValue(p, steps, tr, code, depth) {
  if (depth > 6) return null;
  if (p.isSequenceExpression()) {
    const es = p.get("expressions");
    return traceValue(es[es.length - 1], steps, tr, code, depth + 1);
  }
  if (p.isCallExpression()) {
    const c = p.node.callee;
    const prop = libExports.isMemberExpression(c) ? keyName$2(c.property, c.computed) : null;
    const obj = () => p.get("callee.object");
    if ((prop === "toUpperCase" || prop === "toLowerCase") && p.node.arguments.length === 0) {
      tr.unshift(prop === "toUpperCase" ? "upper" : "lower");
      return traceValue(obj(), steps, tr, code, depth + 1);
    }
    if (prop === "replace" && libExports.isRegExpLiteral(p.node.arguments[0]) && /^\\?-$/.test(p.node.arguments[0].pattern) && p.node.arguments[0].flags.includes("g") && libExports.isStringLiteral(p.node.arguments[1]) && p.node.arguments[1].value === "") {
      tr.unshift("strip-dashes");
      return traceValue(obj(), steps, tr, code, depth + 1);
    }
    if (prop === "replaceAll" && libExports.isStringLiteral(p.node.arguments[0]) && p.node.arguments[0].value === "-" && libExports.isStringLiteral(p.node.arguments[1]) && p.node.arguments[1].value === "") {
      tr.unshift("strip-dashes");
      return traceValue(obj(), steps, tr, code, depth + 1);
    }
    const direct = callGen(p);
    if (direct) return { gen: direct, unresolved: null };
    let fp = null;
    let unresolved = null;
    if (libExports.isIdentifier(c)) {
      const b = p.scope.getBinding(c.name);
      if (!b) unresolved = BUILTINS.has(c.name) ? null : c.name;
      else fp = fnOfBinding(b);
    } else if (libExports.isMemberExpression(c) && libExports.isIdentifier(c.object) && prop) {
      const b = p.scope.getBinding(c.object.name);
      if (!b) unresolved = BUILTINS.has(c.object.name) ? null : prop;
      else if (b.path.isVariableDeclarator() && libExports.isObjectExpression(b.path.node.init)) {
        const props = b.path.get("init.properties");
        const hit = props.find((x) => (x.isObjectProperty() || x.isObjectMethod()) && keyName$2(x.node.key, x.node.computed) === prop);
        if (hit?.isObjectMethod()) fp = hit;
        else if (hit?.isObjectProperty()) {
          const v = hit.get("value");
          if (v.isFunction()) fp = v;
          else if (v.isIdentifier()) fp = fnOfBinding(v.scope.getBinding(v.node.name));
        }
      }
    }
    if (unresolved) return { gen: null, unresolved };
    if (!fp) return null;
    return fnGen(fp, steps, tr, code, depth);
  }
  if (p.isIdentifier()) {
    const b = p.scope.getBinding(p.node.name);
    if (!b || b.kind === "param" || b.kind === "module" || !b.path.isVariableDeclarator()) return null;
    const vals = [];
    if (b.path.node.init) vals.push(b.path.get("init"));
    for (const v of b.constantViolations) {
      if (!v.isAssignmentExpression() || v.node.operator !== "=") return null;
      vals.push(v.get("right"));
    }
    if (vals.length !== 1) return null;
    steps.push(p.node.name + " = " + snippet(code, vals[0].node));
    return traceValue(vals[0], steps, tr, code, depth + 1);
  }
  return null;
}
function writtenValue(p) {
  if (p.isObjectProperty()) return p.get("value");
  if (p.isAssignmentExpression()) return p.get("right");
  if (p.isCallExpression() && p.node.arguments.length >= 2) return p.get("arguments.1");
  return null;
}
function uuidSources(ast, code, offsets) {
  const want = new Set(offsets);
  const at = /* @__PURE__ */ new Map();
  const visit = (p) => {
    const s = p.node.start;
    if (s != null && want.has(s) && !at.has(s)) at.set(s, p);
  };
  traverse$3(ast, { ObjectProperty: visit, AssignmentExpression: visit, CallExpression: visit });
  return offsets.map((o) => {
    const res = { writer: o, gen: null, steps: [], unresolved: null, transforms: [] };
    const w = at.get(o);
    const v = w ? writtenValue(w) : null;
    if (!v) return res;
    try {
      const got = traceValue(v, res.steps, res.transforms, code, 0);
      if (got) {
        res.gen = got.gen;
        res.unresolved = got.unresolved;
      }
    } catch {
    }
    if (!res.gen && !res.unresolved) {
      res.steps = [];
      res.transforms = [];
    }
    return res;
  });
}
function uuidGensNamed(ast, code, names) {
  const out = [];
  traverse$3(ast, {
    Function(p) {
      if (out.length >= 4 || !names.includes(fnName$3(p))) return;
      try {
        const g2 = fnGen(p, [], [], code, 0);
        if (g2?.gen) out.push(g2.gen);
      } catch {
      }
    }
  });
  return out;
}
function uuidLayoutAfter(l, tr) {
  let out = l;
  for (const x of tr) {
    if (x === "upper" || x === "lower") {
      out = { ...out, letters: x };
      continue;
    }
    if (out.standard || !out.dashes.length) {
      out = { ...out, ...out.standard ? {} : { dashes: [] } };
      continue;
    }
    const ds = out.dashes;
    const map = (i) => i - ds.filter((d) => d < i).length;
    out = {
      ...out,
      length: out.length === null ? null : out.length - ds.length,
      dashes: [],
      version: out.version ? { at: map(out.version.at), digit: out.version.digit } : null,
      variant: out.variant === null ? null : map(out.variant),
      same: out.same.map((g2) => g2.map(map))
    };
  }
  return out;
}
function uuidFits(value, l) {
  const v = value.trim();
  if (l.standard) {
    if (v.length === 36) return fits(v, { ...l, length: 36, dashes: [8, 13, 18, 23], version: l.version && { at: 14, digit: l.version.digit }, variant: 19 });
    if (v.length === 32) return fits(v, { ...l, length: 32, dashes: [], version: l.version && { at: 12, digit: l.version.digit }, variant: 16 });
    return false;
  }
  return fits(v, l);
}
function fits(v, l) {
  if (l.length !== null && v.length !== l.length) return false;
  const dash = new Set(l.dashes);
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (dash.has(i)) {
      if (c !== "-") return false;
      continue;
    }
    if (!/[0-9a-fA-F]/.test(c)) return false;
    if (l.letters === "lower" && /[A-F]/.test(c) || l.letters === "upper" && /[a-f]/.test(c)) return false;
  }
  if (l.version && (v[l.version.at] ?? "").toLowerCase() !== l.version.digit) return false;
  if (l.variant !== null && !/^[89ab]$/i.test(v[l.variant] ?? "")) return false;
  return l.same.every((g2) => g2.every((i) => v[i] === v[g2[0]]));
}
const nth = (i) => "第 " + (i + 1) + " 个";
const list = (xs) => xs.map((i) => i + 1).join("、");
function uuidLayoutText(l) {
  if (l.standard) return "带连字符的 36 个字符（8-4-4-4-12）或不带连字符的 32 个，版本位是 4，变体位是 8、9、a、b 之一";
  const hex = (l.length ?? 0) - l.dashes.length;
  const kind = (l.letters === "lower" ? "小写的" : l.letters === "upper" ? "大写的" : "") + "十六进制字符";
  const parts = [l.dashes.length ? l.length + " 个字符，" + hex + " 个" + kind + "用连字符分成 " + (l.dashes.length + 1) + " 段" : hex + " 个" + kind];
  if (l.version) parts.push(nth(l.version.at) + "是 " + l.version.digit);
  if (l.variant !== null) parts.push(nth(l.variant) + "是 8、9、a、b 之一");
  for (const g2 of l.same) parts.push("第 " + list(g2.slice(1)) + " 个与第 " + (g2[0] + 1) + " 个相同");
  return parts.join("，");
}
function uuidHowText(g2) {
  const who = g2.name || "这里";
  const l = g2.layout;
  switch (g2.how) {
    case "randomUUID":
      return (g2.name ? g2.name + " 调用" : "调用") + "浏览器自带的 crypto.randomUUID()，它按规范生成第 4 版 UUID";
    case "template": {
      const tp = g2.template;
      const rand = tp.chars.filter((c) => c !== tp.variant);
      return who + " 用 " + g2.random + ' 把模板 "' + tp.text + '" 里的 ' + rand.join("、") + " 换成随机的十六进制字符" + (tp.variant ? "、" + tp.variant + " 换成 8、9、a、b 之一" : "");
    }
    case "chars":
      return who + " 用 " + g2.random + " 逐个取 " + g2.count + " 个随机的十六进制字符，再把" + (l.version ? nth(l.version.at) + "固定成 " + l.version.digit : "") + (l.variant !== null ? "、" + nth(l.variant) + "变成 8、9、a、b 之一" : "") + (l.dashes.length ? "，第 " + list(l.dashes) + " 个放连字符" : "") + l.same.map((s) => "，第 " + list(s.slice(1)) + " 个抄了第 " + (s[0] + 1) + " 个").join("");
    case "bytes":
      return who + " 取 16 个随机字节，把第 7 个字节的高 4 位设成 0100（版本 4）、第 9 个字节的高 2 位设成 10（变体），这是 uuid 库生成第 4 版 UUID 的方法";
    case "segments":
      return who + " 用 " + g2.random + " 取 " + (g2.segments ?? []).join("、") + " 个随机的十六进制字符，用连字符连起来";
  }
}
function uuidKindText(g2) {
  const l = g2.layout;
  if (!l.version) return "这是 UUID 的写法（8-4-4-4-12），但没有按规范设版本位、变体位，只是随机的十六进制";
  const v = l.version.digit === "4" ? "UUID 第 4 版（随机生成）" : "UUID 第 " + l.version.digit + " 版";
  return "这是 " + v + "的版本位" + (l.variant !== null || l.standard ? "和变体位" : "") + (!l.standard && !l.dashes.length ? "，只是没有加连字符" : "");
}
function isBinaryString(s) {
  if (s.length < 4) return false;
  let ctl = 0, nul = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) return false;
    if (c === 0) nul++;
    if (c < 32 && c !== 9 && c !== 10 && c !== 13 || c >= 127 && c < 160) ctl++;
  }
  return nul > 0 || ctl * 20 >= s.length;
}
function latin1Bytes$1(s) {
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 255;
  return o;
}
function bytesString(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 8192)));
  return s;
}
function base64ToBytes(b64) {
  let bin;
  try {
    bin = atob(b64.replace(/\s+/g, ""));
  } catch {
    return null;
  }
  return latin1Bytes$1(bin);
}
const hex2 = (b) => (b < 16 ? "0" : "") + b.toString(16);
function hexDump(b, max = 4096) {
  const rows = [];
  const n = Math.min(b.length, max);
  for (let i = 0; i < n; i += 16) rows.push(Array.from(b.subarray(i, Math.min(i + 16, n)), hex2).join(" "));
  if (b.length > n) rows.push("…（其余 " + (b.length - n) + " 个字节没有显示）");
  return rows.join("\n");
}
function knownBinaryFormat(b, mime = "") {
  const at = (sig, off = 0) => b.length >= off + sig.length && sig.every((x, i) => b[off + i] === x);
  const ascii2 = (s, off = 0) => at(Array.from(s, (c) => c.charCodeAt(0)), off);
  const m = mime.toLowerCase();
  if (at([137, 80, 78, 71, 13, 10, 26, 10])) return "PNG 图片";
  if (at([255, 216, 255])) return "JPEG 图片";
  if (ascii2("GIF87a") || ascii2("GIF89a")) return "GIF 图片";
  if (ascii2("RIFF") && ascii2("WEBP", 8)) return "WebP 图片";
  if (ascii2("RIFF") && ascii2("WAVE", 8)) return "WAV 音频";
  if (ascii2("ftyp", 4)) return "MP4 一类的媒体文件（" + String.fromCharCode(...b.subarray(8, 12)).replace(/[^\x20-\x7e]/g, "?") + "）";
  if (ascii2("%PDF-")) return "PDF 文件";
  if (at([80, 75, 3, 4]) || at([80, 75, 5, 6])) return "ZIP 压缩包（xlsx、docx 这类文件也是）";
  if (at([31, 139, 8])) return "gzip 压缩数据";
  if (at([55, 122, 188, 175, 39, 28])) return "7z 压缩包";
  if (ascii2("Rar!\x07")) return "RAR 压缩包";
  if (ascii2("wOFF")) return "WOFF 字体";
  if (ascii2("wOF2")) return "WOFF2 字体";
  if (ascii2("OTTO")) return "OpenType 字体";
  if (ascii2("ID3")) return "MP3 音频";
  if (ascii2("OggS")) return "Ogg 音视频";
  if (ascii2("fLaC")) return "FLAC 音频";
  if (at([26, 69, 223, 163])) return "WebM / MKV 视频";
  if (at([0, 97, 115, 109])) return "WebAssembly 模块";
  if (ascii2("SQLite format 3\0")) return "SQLite 数据库";
  if (at([0, 0, 1, 0]) && /icon/.test(m)) return "ICO 图标";
  if (at([0, 1, 0, 0, 0]) && /font/.test(m)) return "TrueType 字体";
  const ct = m.split(";")[0].trim();
  if (/^(image|audio|video|font)\//.test(ct)) return ct + " 文件（按 Content-Type 认的）";
  if (/^application\/(pdf|zip|x-zip-compressed|x-7z-compressed|x-rar-compressed|gzip|x-gzip|wasm|msword|vnd\.ms-|vnd\.openxmlformats|x-font|font-)/.test(ct)) return ct + " 文件（按 Content-Type 认的）";
  if (/protobuf|grpc|x-protobuf|msgpack|cbor|thrift|avro/.test(ct)) return ct + " 数据（按 Content-Type 认的序列化格式）";
  return null;
}
function utf8TextOf(b) {
  let s;
  try {
    s = new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return null;
  }
  let ctl = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) ctl++;
  }
  return ctl * 50 <= s.length ? s : null;
}
function readableHead(b) {
  let n = 0;
  while (n < b.length && n < 40 && b[n] >= 32 && b[n] < 127) n++;
  return n;
}
function binaryFacts(b) {
  const n = readableHead(b);
  const head = n >= 4 ? "，开头 " + n + " 个字节是可读的 " + JSON.stringify(String.fromCharCode(...b.subarray(0, n))) + "（格式的标记），后面的看不出规律" : "";
  const blocks = n >= 4 ? "" : b.length % 16 === 0 ? "（16 的整数倍）" : b.length % 8 === 0 ? "（8 的整数倍，不是 16 的整数倍）" : "";
  return "二进制，" + b.length + " 个字节" + blocks + head;
}
function bytesArgCode(form, bytesVar) {
  return "(function(a){var u=new Uint8Array(a.length);for(var i=0;i<a.length;i++)u[i]=a[i];return u.buffer})(" + bytesVar + ")";
}
const SECRET_GROUPS = [
  { key: "header", label: "请求头" },
  { key: "cookie", label: "Cookie" },
  { key: "query", label: "请求参数" },
  { key: "body", label: "请求体" }
];
function groupOf(where) {
  return where === "header" ? "header" : where === "cookie" ? "cookie" : where === "query" ? "query" : "body";
}
const PLAIN_HEADERS = /* @__PURE__ */ new Set([
  "content-type",
  "x-requested-with",
  "accept",
  "accept-language",
  "accept-encoding",
  "cache-control",
  "pragma",
  "if-none-match",
  "if-modified-since",
  "range",
  "content-language",
  "content-encoding"
]);
const isPlainHeader = (name) => PLAIN_HEADERS.has(name.toLowerCase());
const TRACKING_COOKIE = /^(Hm_lvt_|Hm_lpvt_|HMACCOUNT|HMVT|_ga$|_ga_|_gid$|_gat|_gcl_|__utm|_clck$|_clsk$|_fbp$|_fbc$|CNZZDATA|UM_distinctid$|_hj|sensorsdata)/;
const SESSION_COOKIE = /^(sessionid|PHPSESSID|JSESSIONID|ASP\.NET_SessionId|connect\.sid|laravel_session|ci_session|csrftoken|XSRF-TOKEN|_csrf|csrf_token)$/i;
const isTrackingCookie = (name) => TRACKING_COOKIE.test(name) || SESSION_COOKIE.test(name);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const distinct = (s) => new Set(s).size;
function secretShape(value, depth = 0) {
  let v = value.trim();
  const auth = /^(Bearer|Basic|Token)\s+(\S+)$/i.exec(v);
  if (auth) v = auth[2];
  if (/%[0-9A-Fa-f]{2}/.test(v)) {
    try {
      const d = decodeURIComponent(v);
      if (d !== v) return secretShape(d, depth + 1);
    } catch {
    }
  }
  if (v.length < 8) return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return null;
  if (/^[\d\s,.:;|_/-]+$/.test(v)) return null;
  if (/^(true|false|null|undefined|NaN)$/i.test(v)) return null;
  if (/^[a-z]+\/[\w.+-]+(\s*;.*)?$/i.test(v)) return null;
  if (/^(https?:|\/\/|\/)/i.test(v)) return null;
  if (/^[{[]/.test(v)) return null;
  if (UUID.test(v)) return "UUID";
  if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(v)) return "JWT";
  if (/\s/.test(v)) return null;
  if (/^jQuery\d{8,}_\d{10,}$/.test(v)) return null;
  if (/^[0-9a-f]+$/i.test(v) && v.length >= 16 && /[a-f]/i.test(v)) return v.length + " 位十六进制";
  const letters = /^[A-Za-z]+$/.test(v);
  if (letters) return v.length >= 24 && distinct(v) >= 14 && /[a-z]/.test(v) && /[A-Z]/.test(v) ? "随机串" : null;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(v) || /^[A-Za-z0-9_-]+={0,2}$/.test(v)) {
    const b64ish = /[+/=]/.test(v) || /\d/.test(v) && /[A-Za-z]/.test(v);
    if (v.length >= 12 && b64ish && distinct(v) >= 8 && !/^[a-z]+(-[a-z]+)+$/i.test(v)) return /[+/=]/.test(v) ? "Base64" : "随机串";
    return null;
  }
  if (depth < 2 && /[|,;:.~*]/.test(v)) {
    for (const part of v.split(/[|,;:.~*]/)) {
      const s = secretShape(part, depth + 1);
      if (s) return "拼接（含" + s + "）";
    }
    return null;
  }
  if (v.length >= 16 && distinct(v) >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v)) return "编码串";
  return null;
}
function secretTag(f) {
  if (f.where === "raw-body") return isBinaryString(f.value) ? "二进制" : secretShape(f.value);
  if (f.where === "header" && isPlainHeader(f.path)) return null;
  if (f.where === "cookie" && isTrackingCookie(f.path)) return null;
  return secretShape(f.value);
}
function splitSecretFields(fields) {
  const secret = [];
  const plain = [];
  for (const f of fields) {
    const tag = secretTag(f);
    if (tag) secret.push({ f, tag });
    else plain.push(f);
  }
  const order = (w) => SECRET_GROUPS.findIndex((g2) => g2.key === groupOf(w));
  secret.sort((a, b) => order(a.f.where) - order(b.f.where));
  plain.sort((a, b) => order(a.where) - order(b.where));
  return { secret, plain };
}
const SM2_P = 0xfffffffeffffffffffffffffffffffffffffffff00000000ffffffffffffffffn;
const SM2_A = 0xfffffffeffffffffffffffffffffffffffffffff00000000fffffffffffffffcn;
const SM2_B = 0x28e9fa9e9d9f5e344d5a9e4bcf6509a7f39789f515ab8f92ddbcbd414d940e93n;
const SM2_GX = 0x32c4ae2c1f1981195f9904466a39c9948fe30bbff2660be1715a4589334c74c7n;
const SM2_GY = 0xbc3736a2f4f6779c59bdcee36b692153d0a9877cc62a474002df32e52139f0a0n;
function onSm2Curve(x, y) {
  if (x < 0n || y < 0n || x >= SM2_P || y >= SM2_P) return false;
  const r = (y * y - (x * x * x + SM2_A * x + SM2_B)) % SM2_P;
  return r === 0n;
}
const big$1 = (b) => b.length ? BigInt("0x" + hexOf$1(b)) : 0n;
const hex64 = (x) => x.toString(16).padStart(64, "0");
function pointAt(b, at) {
  if (at < 0 || b.length < at + 64) return null;
  const x = big$1(b.subarray(at, at + 32)), y = big$1(b.subarray(at + 32, at + 64));
  return onSm2Curve(x, y) ? { x, y } : null;
}
function readTlv(b, at) {
  if (at + 2 > b.length) return null;
  const tag = b[at];
  let len = b[at + 1], hdr = 2;
  if (len & 128) {
    const k = len & 127;
    if (k < 1 || k > 3 || at + 2 + k > b.length) return null;
    len = 0;
    for (let i = 0; i < k; i++) len = len * 256 + b[at + 2 + i];
    hdr += k;
  }
  if (at + hdr + len > b.length) return null;
  return { tag, v: b.subarray(at + hdr, at + hdr + len), next: at + hdr + len };
}
function derCipher(b) {
  const s = readTlv(b, 0);
  if (!s || s.tag !== 48 || s.next !== b.length) return null;
  const q = s.v;
  const ix = readTlv(q, 0);
  if (!ix || ix.tag !== 2 || ix.v.length > 33) return null;
  const iy = readTlv(q, ix.next);
  if (!iy || iy.tag !== 2 || iy.v.length > 33) return null;
  const h = readTlv(q, iy.next);
  if (!h || h.tag !== 4 || h.v.length !== 32) return null;
  const c = readTlv(q, h.next);
  if (!c || c.tag !== 4 || c.v.length < 1 || c.next !== q.length) return null;
  const x = big$1(ix.v), y = big$1(iy.v);
  return onSm2Curve(x, y) ? { x, y, c3: h.v, c2: c.v } : null;
}
function parseSm2Cipher(value) {
  const v = value.trim();
  if (v.length < 128 || v.length > 4e6) return null;
  const isHex = /^[0-9a-fA-F]+$/.test(v);
  const head = (isHex && v.length % 2 === 0 ? hexBytes(v.slice(0, 282)) : null) ?? base64Bytes(v.slice(0, 188).replace(/=+$/, ""));
  if (!head || !(head[0] === 48 || pointAt(head, 0) || head[0] === 4 && pointAt(head, 1))) return null;
  let bytes = null;
  let encoding = "hex";
  if (isHex) bytes = hexBytes(v);
  if (!bytes) {
    bytes = base64Bytes(v);
    encoding = "Base64";
  }
  if (!bytes || bytes.length < 97) return null;
  if (bytes[0] === 48) {
    const d = derCipher(bytes);
    if (d) return { encoding, der: true, prefix04: false, x1: hex64(d.x), y1: hex64(d.y), tail: concatBytes(d.c3, d.c2), plainLen: d.c2.length };
  }
  if (bytes[0] === 4 && bytes.length >= 98) {
    const p2 = pointAt(bytes, 1);
    if (p2) return { encoding, der: false, prefix04: true, x1: hex64(p2.x), y1: hex64(p2.y), tail: bytes.slice(65), plainLen: bytes.length - 97 };
  }
  const p = pointAt(bytes, 0);
  if (p) return { encoding, der: false, prefix04: false, x1: hex64(p.x), y1: hex64(p.y), tail: bytes.slice(64), plainLen: bytes.length - 96 };
  return null;
}
function sm2Kdf(z, len) {
  const out = new Uint8Array(len);
  for (let ct = 1, at = 0; at < len; ct++, at += 32) {
    const h = sm3(concatBytes(z, new Uint8Array([ct >>> 24 & 255, ct >>> 16 & 255, ct >>> 8 & 255, ct & 255])));
    out.set(h.subarray(0, Math.min(32, len - at)), at);
  }
  return out;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function verifySm2(c, inputs) {
  const n = c.plainLen;
  const tryPair = (x2, y2, from, index, given) => {
    if (!onSm2Curve(big$1(x2), big$1(y2))) return null;
    const ks = sm2Kdf(concatBytes(x2, y2), n);
    const orders = c.der ? ["C1C3C2"] : ["C1C3C2", "C1C2C3"];
    for (const order of orders) {
      const c3 = order === "C1C3C2" ? c.tail.subarray(0, 32) : c.tail.subarray(n);
      const c2 = order === "C1C3C2" ? c.tail.subarray(32) : c.tail.subarray(0, n);
      const m = c2.map((b, i) => b ^ ks[i]);
      if (given && !same(given, m)) continue;
      if (same(sm3(concatBytes(x2, m, y2)), c3)) return { order, plain: m, x2: hexOf$1(x2), y2: hexOf$1(y2), from, index };
    }
    return null;
  };
  for (let i = 0; i < inputs.length; i++) {
    const b = hexBytes(inputs[i]);
    if (!b || b.length < 64) continue;
    if (b.length === 64 + n) {
      const r2 = tryPair(b.subarray(0, 32), b.subarray(32 + n), "c3", i, b.subarray(32, 32 + n));
      if (r2) return r2;
    }
    const r = tryPair(b.subarray(0, 32), b.subarray(32, 64), "kdf", i);
    if (r) return r;
  }
  return null;
}
function sm2PointHex(s) {
  const m = /^(?:04)?([0-9a-fA-F]{64})([0-9a-fA-F]{64})$/.exec(s.trim());
  if (!m) return null;
  return onSm2Curve(BigInt("0x" + m[1]), BigInt("0x" + m[2])) ? ("04" + m[1] + m[2]).toLowerCase() : null;
}
function sm2KeySpots(code, max = 8) {
  const out = [];
  const hexRe = /(?<![0-9a-fA-F])(?:04)?[0-9a-fA-F]{128}(?![0-9a-fA-F])/g;
  const isG = (x, y) => x === SM2_GX && y === SM2_GY;
  for (let m = hexRe.exec(code); m && out.length < max; m = hexRe.exec(code)) {
    const h = m[0].length === 130 ? m[0].slice(2) : m[0];
    const x = BigInt("0x" + h.slice(0, 64)), y = BigInt("0x" + h.slice(64));
    if (onSm2Curve(x, y) && !isG(x, y)) out.push({ start: m.index, end: m.index + m[0].length, key: "04" + h.toLowerCase(), how: "hex" });
  }
  const b64Re = /[A-Za-z0-9+/]{40,}={0,2}/g;
  for (let m = b64Re.exec(code); m && out.length < max; m = b64Re.exec(code)) {
    const esc2 = m.index > 0 && code[m.index - 1] === "\\" ? 1 : 0;
    const start = m.index + esc2;
    let text = m[0].slice(esc2), end = m.index + m[0].length;
    for (let k = 0; k < 16; k++) {
      const gap = /^(?:\\[nrt]|\s|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
      b64Re.lastIndex = end;
    }
    if (text.length < 88 || text.length > 1024 || /^[0-9a-fA-F]+$/.test(text)) continue;
    const body = text.replace(/=+$/, "");
    const b = base64Bytes(body.length % 4 === 1 ? body.slice(0, -1) : body);
    if (!b) continue;
    for (let i = 0; i + 65 <= b.length; i++) {
      if (b[i] !== 4) continue;
      const p = pointAt(b, i + 1);
      if (p && !isG(p.x, p.y)) {
        out.push({ start, end, key: "04" + hex64(p.x) + hex64(p.y), how: "der" });
        break;
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
function sm2KeyUses(ast, code, starts) {
  const lits = /* @__PURE__ */ new Map();
  const want = new Set(starts);
  traverse$3(ast, {
    StringLiteral(p) {
      const s = p.node.start ?? -1;
      if (want.has(s + 1)) lits.set(s + 1, p);
      else for (const w of want) if (w > s && w < (p.node.end ?? s)) {
        lits.set(w, p);
        break;
      }
    },
    TemplateLiteral(p) {
      const s = p.node.start ?? -1;
      for (const w of want) if (w > s && w < (p.node.end ?? s) && !lits.has(w)) {
        lits.set(w, p);
        break;
      }
    }
  });
  const callText = (c) => {
    const s = code.slice(c.start ?? 0, c.end ?? 0).replace(/\s+/g, " ");
    return s.length > 160 ? s.slice(0, 160) + "…" : s;
  };
  const callOf = (p) => {
    let q = p;
    for (let hop = 0; q && hop < 3; hop++) {
      const par = q.parentPath;
      if (!par) return null;
      if ((par.isCallExpression() || par.isNewExpression()) && par.node.arguments.includes(q.node)) return par.node;
      if (!(par.isBinaryExpression({ operator: "+" }) || par.isSequenceExpression())) return null;
      q = par;
    }
    return null;
  };
  return starts.map((w) => {
    const p = lits.get(w);
    const out = [];
    if (!p) return out;
    const add = (name, c) => {
      if (!c || out.length >= 3 || out.some((x) => x.start === c.start)) return;
      out.push({ name, start: c.start ?? 0, end: c.end ?? 0, text: callText(c) });
    };
    add(null, callOf(p));
    const par = p.parentPath;
    let id = null;
    if (par?.isVariableDeclarator() && libExports.isIdentifier(par.node.id) && par.node.init === p.node) id = par.node.id.name;
    else if (par?.isAssignmentExpression() && par.node.right === p.node && libExports.isIdentifier(par.node.left)) id = par.node.left.name;
    if (id) {
      const b = p.scope.getBinding(id);
      for (const r of b?.referencePaths ?? []) add(id, callOf(r));
    }
    let prop = null;
    if (par?.isAssignmentExpression() && par.node.right === p.node && libExports.isMemberExpression(par.node.left)) {
      const k = par.node.left.property;
      prop = !par.node.left.computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : null;
    } else if (par?.isObjectProperty() && par.node.value === p.node) {
      const k = par.node.key;
      prop = !par.node.computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : null;
    }
    if (prop && out.length < 3) {
      traverse$3(ast, {
        MemberExpression(q) {
          if (out.length >= 3) {
            q.stop();
            return;
          }
          const k = q.node.property;
          const name = !q.node.computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : null;
          if (name === prop) add(prop, callOf(q));
        }
      });
    }
    return out;
  });
}
const KEY_LENS = /* @__PURE__ */ new Set([8, 12, 16, 24, 32]);
function keyMaterial(sources) {
  const out = [];
  const seen = /* @__PURE__ */ new Map();
  const add = (bytes, how, source) => {
    if (!KEY_LENS.has(bytes.length)) return;
    const k = hexOf$1(bytes);
    const had = seen.get(k);
    if (had) {
      if (source.near && !had.source.near) {
        had.source = source;
        had.how = how;
      }
      return;
    }
    const m = { bytes, how, source };
    seen.set(k, m);
    out.push(m);
  };
  for (const s of sources) {
    if (s.bytes) add(Uint8Array.from(s.bytes), "字节", s);
    if (typeof s.text !== "string" || s.text.length < 8 || s.text.length > 64) continue;
    add(utf8Bytes(s.text), "UTF-8 文本", s);
    const h = hexBytes(s.text);
    if (h) add(h, "十六进制", s);
    const b = s.text.length >= 11 && /[A-Za-z]/.test(s.text) ? base64Bytes(s.text) : null;
    if (b) add(b, "Base64", s);
  }
  let derived = 0;
  for (const s of sources) {
    if (!s.near || typeof s.text !== "string" || s.text.length < 1 || s.text.length > 128 || s.derived || ++derived > 240) continue;
    const as = (text, what) => add(utf8Bytes(text), "UTF-8 文本", { ...s, from: what, text, derived: true });
    const raw = utf8Bytes(s.text);
    for (const n of [8, 16, 24, 32]) if (raw.length > n && s.text.length > n) as(s.text.slice(0, n), s.from + " 的前 " + n + " 个字符");
    const m = hexOf$1(md5(raw));
    as(m, "MD5(" + s.from + ") 的十六进制");
    as(m.toUpperCase(), "MD5(" + s.from + ") 的十六进制（大写）");
    as(m.slice(0, 16), "MD5(" + s.from + ") 十六进制的前 16 个字符");
    as(m.slice(8, 24), "MD5(" + s.from + ") 十六进制的中间 16 个字符");
    as(m.slice(0, 16).toUpperCase(), "MD5(" + s.from + ") 十六进制（大写）的前 16 个字符");
    add(hexBytes(m), "字节", { ...s, from: "MD5(" + s.from + ") 的 16 个字节", derived: true });
    const h = sha256(raw);
    add(h, "字节", { ...s, from: "SHA-256(" + s.from + ") 的 32 个字节", derived: true });
    as(hexOf$1(h).slice(0, 32), "SHA-256(" + s.from + ") 十六进制的前 32 个字符");
    as(hexOf$1(h).slice(0, 16), "SHA-256(" + s.from + ") 十六进制的前 16 个字符");
  }
  return out.sort((a, b) => Number(!!b.source.near) - Number(!!a.source.near));
}
function readableText(b) {
  const t = utf8Text(b);
  if (t === null || t.length < 2) return null;
  const s = t.trim();
  if (s[0] === "{" || s[0] === "[") {
    try {
      JSON.parse(s);
      return t;
    } catch {
    }
  }
  let ok = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c >= 32 && c !== 127 && c !== 65533 || c === 9 || c === 10 || c === 13) ok++;
  }
  return t.length >= 4 && ok / t.length >= 0.98 ? t : null;
}
function textStart(b, mid = false) {
  let i = 0;
  if (mid) while (i < 3 && i < b.length && (b[i] & 192) === 128) i++;
  while (i < b.length) {
    const c = b[i];
    if (c < 128) {
      if (c < 32 ? c !== 9 && c !== 10 && c !== 13 : c === 127) return false;
      i++;
      continue;
    }
    const n = c >= 240 && c <= 244 ? 3 : c >= 224 ? 2 : c >= 194 ? 1 : -1;
    if (n < 0 || c > 244) return false;
    for (let k = 1; k <= n; k++) {
      if (i + k >= b.length) return true;
      if ((b[i + k] & 192) !== 128) return false;
    }
    i += n + 1;
  }
  return b.length > 0;
}
function headLooksPlain(b, bs, last, mid = false) {
  if (compression(concatBytes(b, new Uint8Array(4)))) return true;
  if (!last) return textStart(b, mid);
  const n = b[b.length - 1];
  if (n >= 1 && n <= bs && n <= b.length) {
    const body = b.subarray(0, b.length - n);
    if (body.length === 0 || textStart(body, mid)) return true;
  }
  let z = b.length;
  while (z > 0 && b[z - 1] === 0) z--;
  return z > 0 && textStart(b.subarray(0, z), mid);
}
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function isJson(text) {
  const s = text.trim();
  if (s[0] !== "{" && s[0] !== "[") return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}
function compression(b) {
  if (b.length >= 10 && b[0] === 31 && b[1] === 139 && b[2] === 8) return "gzip";
  if (b.length >= 6 && b[0] === 120 && (b[0] << 8 | b[1]) % 31 === 0 && [1, 94, 156, 218].includes(b[1])) return "zlib";
  return null;
}
const ALGOS = ["AES", "SM4", "3DES", "DES"];
const PADDINGS = ["PKCS7", "ANSI X.923", "ISO 10126", "Zero", "None"];
function inflated(u) {
  const kind = compression(u);
  if (!kind) return null;
  const r = kind === "gzip" ? gunzip(u) : zlibInflate(u);
  return r && r.end === u.length ? { kind, out: r.out } : null;
}
function finish(out, bs, paddings = PADDINGS) {
  for (const padding of paddings) {
    if (padding === "Zero" && out[out.length - 1] !== 0) continue;
    const u = unpad(out, bs, padding);
    if (!u || u.length === 0) continue;
    if (compression(u)) {
      const z = inflated(u);
      if (z) return { plain: u, text: utf8Text(z.out), padding, compressed: z.kind, inflated: z.out };
      continue;
    }
    const text = readableText(u);
    if (text !== null) return { plain: u, text, padding };
  }
  return null;
}
const TEXT_BITS = 1.3;
function evidenceBits(f, total, bs) {
  const pad = f.padding === "None" ? 0 : f.padding === "ISO 10126" ? Math.log2(256 / bs) : 8 * (total - f.plain.length);
  if (f.compressed) return pad + 48;
  if (f.text === null) return pad;
  return pad + f.plain.length * TEXT_BITS + (f.text.trim().length >= 4 && isJson(f.text) ? 16 : 0);
}
const plainOf = (f) => ({ plain: f.plain, text: f.text, ...f.compressed ? { compressed: f.compressed, inflated: f.inflated } : {} });
function searchCipher(value, sources, opts = {}) {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 4e3;
  const mats = keyMaterial(sources);
  const passes = [];
  {
    const seen = /* @__PURE__ */ new Set();
    for (const s of [...sources].sort((a, b) => Number(!!b.near) - Number(!!a.near))) if (typeof s.text === "string" && s.text.length >= 1 && s.text.length <= 256 && !seen.has(s.text)) {
      seen.add(s.text);
      passes.push(s);
    }
  }
  const inputs = [];
  if (isBinaryString(value)) {
    if (value.length >= 8) inputs.push({ bytes: latin1Bytes$1(value), input: "二进制" });
  } else {
    const v = value.trim();
    const hx = hexBytes(v);
    if (hx && hx.length >= 8) inputs.push({ bytes: hx, input: "十六进制" });
    const b64 = base64Bytes(v);
    if (b64 && b64.length >= 8 && !(hx && /^[0-9a-f]+$|^[0-9A-F]+$/.test(v))) inputs.push({ bytes: b64, input: "Base64" });
  }
  const stats = { inputs: inputs.map((i) => i.input), keys: mats.length, passphrases: passes.length, tried: 0, ms: 0, timedOut: false };
  const done = (hit) => {
    stats.ms = Date.now() - t0;
    return { hit, stats };
  };
  const cache = /* @__PURE__ */ new Map();
  const cipherOf = (algo, m) => {
    if (!KEY_SIZES[algo].includes(m.bytes.length)) return null;
    const k = algo + hexOf$1(m.bytes);
    let c = cache.get(k);
    if (!c) {
      c = blockCipher(algo, m.bytes);
      cache.set(k, c);
    }
    return c;
  };
  const late = () => {
    if (Date.now() - t0 > maxMs) {
      stats.timedOut = true;
      return true;
    }
    return false;
  };
  let partial = null;
  const enough = (bits) => bits >= 27 + Math.log2(Math.max(1, stats.tried));
  const nearIvs = mats.filter((x) => x.source.near && !x.source.derived).slice(0, 64);
  let n2 = 0;
  for (const { bytes: B, input } of inputs) {
    const base = { input, inputBytes: B.length };
    if (B.length >= 24 && utf8Text(B.subarray(0, 8)) === "Salted__") {
      const salt = B.subarray(8, 16), data = B.subarray(16);
      for (const p of passes) {
        for (const [algo, kl, il] of [["AES", 32, 16], ["3DES", 24, 8], ["DES", 8, 8]]) {
          if (data.length % il !== 0 || data.length === 0) continue;
          const d = evpBytesToKey(utf8Bytes(p.text), salt, kl, il);
          const c = blockCipher(algo, d.key);
          for (const mode of ["CBC", "ECB"]) {
            stats.tried++;
            const out = decryptMode(c, mode, data, mode === "CBC" ? d.iv : null);
            const f = finish(out, il, ["PKCS7"]);
            if (f && enough(evidenceBits(f, out.length, il))) return done({ ...base, algo, keyBits: kl * 8, mode, padding: f.padding, key: { bytes: utf8Bytes(p.text), how: "UTF-8 文本", source: p }, derived: { key: d.key, iv: d.iv, salt }, iv: null, ...plainOf(f) });
          }
        }
        if (late()) break;
      }
    }
    for (const m of mats) {
      if ((++n2 & 63) === 0 && late()) break;
      for (const algo of ALGOS) {
        const c = cipherOf(algo, m);
        if (!c) continue;
        const bs = c.blockSize;
        if (B.length % bs !== 0 || B.length < bs) continue;
        stats.tried++;
        const d1 = new Uint8Array(bs);
        c.decryptBlock(B, 0, d1, 0);
        const hitBase = { ...base, algo, keyBits: m.bytes.length * 8, key: m };
        if (headLooksPlain(d1, bs, B.length === bs)) {
          const f2 = finish(decryptMode(c, "ECB", B, null), bs);
          if (f2 && enough(evidenceBits(f2, B.length, bs))) return done({ ...hitBase, mode: "ECB", padding: f2.padding, iv: null, ...plainOf(f2) });
        }
        const ivsOf = () => [
          ...mats.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, m: x })),
          { iv: new Uint8Array(bs), m: null, rule: "zero" },
          ...m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), m: null, rule: "key" }] : []
        ];
        const xor2 = (iv) => {
          const o = new Uint8Array(bs);
          for (let i = 0; i < bs; i++) o[i] = d1[i] ^ iv[i];
          return o;
        };
        if (B.length === bs) {
          const one = ivsOf();
          for (const x of one) {
            const f2 = finish(xor2(x.iv), bs);
            if (f2 && f2.padding === "PKCS7" && (f2.compressed || f2.text !== null && isJson(f2.text)) && enough(evidenceBits(f2, bs, bs) - Math.log2(one.length))) {
              const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? "key" : void 0);
              return done({ ...hitBase, mode: "CBC", padding: f2.padding, iv: rule ? null : x.m, ...rule ? { ivRule: rule } : {}, ...plainOf(f2) });
            }
          }
          continue;
        }
        const p2 = new Uint8Array(bs);
        c.decryptBlock(B, bs, p2, 0);
        for (let i = 0; i < bs; i++) p2[i] ^= B[i];
        if (!headLooksPlain(p2, bs, B.length === 2 * bs, true)) {
          const zIvs = [
            ...nearIvs.filter((y) => y.bytes.length === bs).map((y) => ({ iv: y.bytes, m: y })),
            { iv: new Uint8Array(bs), m: null, rule: "zero" },
            ...m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), m: null, rule: "key" }] : []
          ];
          for (const x of zIvs) {
            const p1 = xor2(x.iv);
            if (!compression(concatBytes(p1, new Uint8Array(4)))) continue;
            const f2 = finish(concatBytes(p1, decryptMode(c, "CBC", B, new Uint8Array(bs)).subarray(bs)), bs);
            if (!f2?.compressed || !enough(evidenceBits(f2, B.length, bs) - Math.log2(zIvs.length))) continue;
            const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? "key" : void 0);
            return done({ ...hitBase, mode: "CBC", padding: f2.padding, iv: rule ? null : x.m, ...rule ? { ivRule: rule } : {}, ...plainOf(f2) });
          }
          continue;
        }
        const rest = decryptMode(c, "CBC", B, new Uint8Array(bs)).subarray(bs);
        const ivs = ivsOf();
        const fits2 = [];
        for (const x of ivs) {
          const p1 = xor2(x.iv);
          if (!headLooksPlain(p1, bs, false)) continue;
          const f2 = finish(concatBytes(p1, rest), bs);
          if (!f2) continue;
          const json = f2.text !== null && isJson(f2.text);
          fits2.push({ x, f: f2, json });
          if (json || f2.compressed) break;
        }
        const picked = fits2.find((y) => y.json || y.f.compressed) ?? (fits2.length === 1 ? fits2[0] : null);
        const sure = picked && enough(evidenceBits(picked.f, B.length, bs) - Math.min(bs * TEXT_BITS, Math.log2(ivs.length))) ? picked : null;
        if (sure) {
          const { x, f: f2 } = sure;
          const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? "key" : void 0);
          return done({ ...hitBase, mode: "CBC", padding: f2.padding, iv: rule ? null : x.m, ...rule ? { ivRule: rule } : {}, ...sure.json || f2.compressed ? {} : { ivLikely: true }, ...plainOf(f2) });
        }
        const f = finish(rest, bs);
        if (f && (f.text !== null || f.compressed) && enough(evidenceBits(f, rest.length, bs))) {
          const whole = !!f.compressed || isJson(f.text);
          const h = { ...hitBase, mode: "CBC", padding: f.padding, iv: null, ...plainOf(f), ...whole ? { ivRule: "prefix" } : { ivUnknown: true } };
          if (whole) return done(h);
          partial ??= h;
        }
      }
    }
    if (partial) continue;
    for (const m of mats) {
      const c = cipherOf("AES", m);
      if (!c || B.length < 16 + 12 + 1) continue;
      const tries = [
        { iv: B.subarray(0, 12), data: B.subarray(12), m: null, rule: "prefix" },
        ...m.source.near ? nearIvs.filter((x) => x.bytes.length === 12 || x.bytes.length === 16).map((x) => ({ iv: x.bytes, data: B, m: x })) : [],
        ...m.source.near ? [{ iv: B.subarray(0, 16), data: B.subarray(16), m: null, rule: "prefix" }] : []
      ];
      for (const x of tries) {
        stats.tried++;
        if (x.iv.length === 12) {
          const ctr = new Uint8Array(16);
          ctr.set(x.iv);
          ctr[15] = 2;
          const head = decryptMode(c, "CTR", x.data.subarray(0, Math.min(32, x.data.length - 16)), ctr);
          if (!headLooksPlain(head, 16, false)) continue;
        }
        const out = aesGcmDecrypt(m.bytes, x.iv, x.data);
        if (!out) continue;
        const z = inflated(out);
        return done({ ...base, algo: "AES", keyBits: m.bytes.length * 8, mode: "GCM", padding: null, key: m, iv: x.m, ...x.rule ? { ivRule: x.rule } : {}, plain: out, text: utf8Text(z ? z.out : out), ...z ? { compressed: z.kind, inflated: z.out } : {} });
      }
      if (late()) break;
    }
    const nearMats = mats.filter((x) => x.source.near);
    outer: for (const m of nearMats) {
      for (const algo of ALGOS) {
        const c = cipherOf(algo, m);
        if (!c) continue;
        const bs = c.blockSize;
        const ivs = [
          ...nearIvs.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, data: B, m: x })),
          { iv: new Uint8Array(bs), data: B, m: null, rule: "zero" },
          ...m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), data: B, m: null, rule: "key" }] : [],
          ...B.length > bs ? [{ iv: B.subarray(0, bs), data: B.subarray(bs), m: null, rule: "prefix" }] : []
        ];
        for (const x of ivs) for (const mode of ["CTR", "CFB", "OFB"]) {
          stats.tried++;
          const head = decryptMode(c, mode, x.data, x.iv, Math.min(x.data.length, 2 * bs));
          if (!headLooksPlain(head, bs, x.data.length <= 2 * bs)) continue;
          const out = decryptMode(c, mode, x.data, x.iv);
          const f = finish(out, bs, x.data.length % bs === 0 ? ["PKCS7", "None"] : ["None"]);
          if (f && enough(evidenceBits(f, out.length, bs))) return done({ ...base, algo, keyBits: m.bytes.length * 8, mode, padding: f.padding, key: m, iv: x.m, ...x.rule ? { ivRule: x.rule } : {}, ...plainOf(f) });
        }
        if (late()) break outer;
      }
    }
    for (const p of passes) {
      const key = utf8Bytes(p.text);
      if (key.length < 4 || key.length > 256) continue;
      stats.tried++;
      if (!textStart(rc4(key, B.subarray(0, Math.min(B.length, 48))))) continue;
      const text = readableText(rc4(key, B));
      if (text !== null && B.length >= 16 && enough(B.length * TEXT_BITS + (text.trim().length >= 4 && isJson(text) ? 16 : 0))) return done({ ...base, algo: "RC4", keyBits: key.length * 8, mode: null, padding: null, key: { bytes: key, how: "UTF-8 文本", source: p }, iv: null, plain: utf8Bytes(text), text });
      if (late()) break;
    }
  }
  return done(partial);
}
function encodingFacts(value) {
  const v = value.trim();
  const hx = hexBytes(v);
  const b = hx ?? base64Bytes(v);
  if (!b || b.length === 0) return v.length + " 个字符，不是十六进制也不是 Base64";
  const enc2 = hx ? "十六进制" : /[-_]/.test(v) ? "Base64（URL 写法）" : "Base64";
  const salted = b.length >= 16 && utf8Text(b.subarray(0, 8)) === "Salted__";
  return v.length + " 个字符，" + enc2 + "，解码后 " + b.length + " 字节" + (salted ? '，开头是 "Salted__"（CryptoJS 用字符串当密钥时的格式）' : b.length % 16 === 0 ? "（16 的整数倍）" : b.length % 8 === 0 ? "（8 的整数倍，不是 16 的整数倍）" : "（不是 8 的整数倍：不是不带 IV 的分组密文）");
}
function decodeOnly(value) {
  const steps = [];
  let v = value.trim();
  for (let depth = 0; depth < 3; depth++) {
    const hx = hexBytes(v);
    const b = hx ?? base64Bytes(v);
    if (!b || b.length < 12) return null;
    steps.push(hx ? "十六进制解码" : "Base64 解码");
    const z = inflated(b);
    if (z) steps.push(z.kind + " 解压（校验和对得上）");
    const text = readableText(z ? z.out : b);
    if (text === null) return null;
    const t = text.trim();
    if (t.length >= 16 && !/^[[{]/.test(t) && (hexBytes(t) || /^[A-Za-z0-9+/_-]+=*$/.test(t) && base64Bytes(t))) {
      v = t;
      continue;
    }
    return { steps, text };
  }
  return null;
}
function bytesLabel(b) {
  const t = utf8Text(b);
  const printable = t !== null && /^[\x20-\x7e]+$/.test(t);
  return printable ? JSON.stringify(t) + "（十六进制 " + hexOf$1(b) + "）" : "十六进制 " + hexOf$1(b);
}
function cipherName(h) {
  return (h.algo === "AES" ? "AES-" + h.keyBits : h.algo) + (h.mode ? "-" + h.mode : "");
}
function describeHit(h) {
  const bs = h.algo === "AES" || h.algo === "SM4" ? 16 : 8;
  const out = [];
  out.push("密文：" + h.input + (h.input === "二进制" ? "，" : "，解码后 ") + h.inputBytes + " 字节" + (h.derived ? '；开头是 "Salted__" 加 8 字节的盐（CryptoJS 把密钥写成字符串时的格式，与 openssl enc 相同）' : ""));
  if (h.derived) {
    out.push("口令：" + JSON.stringify(h.key.source.text ?? "") + "——" + h.key.source.from);
    out.push("密钥和 IV 是从口令和盐派生的（EVP_BytesToKey，MD5，1 轮）：密钥 " + hexOf$1(h.derived.key) + (h.mode === "CBC" ? "，IV " + hexOf$1(h.derived.iv) : "") + "，盐 " + hexOf$1(h.derived.salt));
  } else {
    out.push("密钥：" + h.key.bytes.length + " 字节，" + bytesLabel(h.key.bytes) + (h.key.how === "十六进制" || h.key.how === "Base64" ? "，代码里写成 " + h.key.how + " " + JSON.stringify(h.key.source.text ?? "") : "") + "——" + h.key.source.from);
  }
  if (h.mode && h.mode !== "ECB" && !h.derived) {
    if (h.iv) out.push("IV：" + h.iv.bytes.length + " 字节，" + bytesLabel(h.iv.bytes) + "——" + h.iv.source.from + (h.ivLikely ? "。明文不是 JSON，开头的 " + bs + " 个字节没法严格核对（候选里只有这一个读得通）；其余部分与 IV 无关，是确定的" : ""));
    else if (h.ivRule === "zero") out.push("IV：" + bs + " 个 0 字节");
    else if (h.ivRule === "key") out.push("IV：与密钥" + (h.key.bytes.length === bs ? "相同" : "的前 " + bs + " 个字节相同"));
    else if (h.ivRule === "prefix") out.push("IV：带在密文开头（解码后的前 " + (h.mode === "GCM" ? h.inputBytes - h.plain.length - 16 : bs) + " 个字节），后面才是密文" + (h.mode === "GCM" ? "，最后 16 个字节是认证标签" : ""));
    else if (h.ivUnknown) out.push("IV：没找到。CBC 从第二个分组起与 IV 无关，所以下面的明文少开头的 " + bs + " 个字节");
  }
  if (h.padding) out.push("填充：" + (h.padding === "None" ? h.mode === "CTR" || h.mode === "CFB" || h.mode === "OFB" ? "不填充（" + h.mode + " 模式不需要填充：明文多长，密文就多长）" : "不填充（明文长度正好是分组的整数倍）" : h.padding === "Zero" ? "末尾补 0" : h.padding));
  out.push("依据：用上面的密钥在本地按标准 " + cipherName(h) + " 解这段密文，" + (h.mode === "GCM" ? "认证标签对得上" : (h.padding && h.padding !== "None" && h.padding !== "Zero" ? "填充合法、" : "") + (h.compressed ? "解出来是 " + h.compressed + " 压缩数据，解压成功、校验和（" + (h.compressed === "gzip" ? "CRC-32" : "Adler-32") + "）对得上" : "解出来整段是读得通的文本")) + "——密钥、模式、填充有一样不对都得不到这个结果");
  return out;
}
const PAGE_SECRETS_FN = `function(value){
  var out = [];
  function bytes(a){ var o = []; for (var i = 0; i < a.length; i++) { var x = a[i]; if (typeof x !== 'number' || x < 0 || x > 255 || x % 1) return null; o.push(x); } return o; }
  function take(v, path, depth){
    if (out.length >= 80) return;
    var t = typeof v;
    if (t === 'string') { if (v.length >= 1 && v.length <= 512) out.push({ p: path, s: v }); return; }
    if (t !== 'object' || v === null) return;
    if (typeof v.sigBytes === 'number' && v.words && typeof v.words.length === 'number' && v.sigBytes <= 64 && v.sigBytes >= 0) {
      var w = [];
      for (var i = 0; i < v.sigBytes; i++) w.push((v.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255);
      out.push({ p: path, b: w, w: 1 });
      return;
    }
    if (typeof v.length === 'number' && typeof v !== 'function' && (v.length === 8 || v.length === 12 || v.length === 16 || v.length === 24 || v.length === 32) && typeof v[0] === 'number') {
      var b = bytes(v);
      if (b) { out.push({ p: path, b: b }); return; }
    }
    if (typeof v.byteLength === 'number' && typeof v.length !== 'number' && typeof v.slice === 'function' && v.byteLength <= 64) {
      try { var u = new Uint8Array(v), bb = bytes(u); if (bb && bb.length) out.push({ p: path, b: bb }); } catch (e) {}
      return;
    }
    if (depth >= 2) return;
    var keys = Object.keys(v);
    for (var k = 0; k < keys.length && k < 40; k++) {
      var d = Object.getOwnPropertyDescriptor(v, keys[k]);
      if (d && 'value' in d) take(d.value, path + (path ? '.' : '') + keys[k], depth + 1);
    }
  }
  take(value, '', 0);
  return out;
}`;
function sourcesFromPage(found, what) {
  if (!Array.isArray(found)) return [];
  const out = [];
  for (const it of found) {
    if (!it || typeof it !== "object") continue;
    const from = what + (typeof it.p === "string" && it.p ? " 的 " + it.p : "") + (it.w ? "（CryptoJS 的 WordArray）" : "");
    if (typeof it.s === "string") out.push({ from, text: it.s, near: true });
    else if (Array.isArray(it.b) && it.b.every((x) => typeof x === "number")) out.push({ from, bytes: it.b, near: true });
  }
  return out;
}
const PRE = "(?:hex|b64|str|rstr|any|raw|bin|binl|get|calc|to|do)";
const DIGEST = "(?:md5|sha_?1|sha_?224|sha_?256|sha_?384|sha_?512|sha_?3|sm3)";
const DIGEST_NAME = new RegExp("^(?:" + PRE + "_?)?(?:hmac_?)?" + DIGEST + "(?:_?(?:hmac|hex|digest|str|string|encode|hash))?$", "i");
const HMAC_NAME = new RegExp("^(?:" + PRE + "_?)?hmac(?:_?" + DIGEST + ")?$|^(?:" + PRE + "_?)?" + DIGEST + "_?hmac$", "i");
const CIPHER_NAME = /^(?:\w{0,12}_)?(?:do|rsa|aes|des|sm2|sm4|rc4|tea|xxtea|xtea)?_?en(?:crypt|cipher)(?!.*(?:block|round|word|byte|chunk)s?$)\w{0,12}$/i;
const DECIPHER_NAME = /^(?:\w{0,12}_)?(?:do|rsa|aes|des|sm2|sm4|rc4|tea|xxtea|xtea)?_?de(?:crypt|cipher)(?!.*(?:block|round|word|byte|chunk)s?$)\w{0,12}$/i;
const SIGN_NAME = /^(?:(?:get|gen|make|create|calc|build|compute|do|add|set|to)_?)?sign(?:ature)?(?:_?(?:str|string|data|param|params|request|req|url|query|header|headers|v\d|md5|sha\d*|hmac))?$/i;
const CORE_ALGOS = /* @__PURE__ */ new Set(["MD5", "SHA-1", "SHA-224", "SHA-256", "SHA-512", "SM3", "RIPEMD-160", "HMAC"]);
const PER_SCRIPT = 60;
const keyName$1 = (k) => libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : "";
function bodyStartOf(f) {
  return f.body.start ?? null;
}
function returnedFunction(f) {
  if (!libExports.isBlockStatement(f.body)) return libExports.isFunction(f.body) ? f.body : null;
  for (const s of f.body.body) if (libExports.isReturnStatement(s) && s.argument && libExports.isFunction(s.argument)) return s.argument;
  return null;
}
function callsMember(node, name) {
  let hit = false;
  libExports.traverseFast(node, (n) => {
    if (!hit && libExports.isMemberExpression(n) && !n.computed && libExports.isIdentifier(n.property, { name })) hit = true;
  });
  return hit;
}
function cryptoEntries(ast) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const fnAt = /* @__PURE__ */ new Map();
  const add = (f, e) => {
    const bs = bodyStartOf(f);
    if (bs === null || f.start == null || f.end == null || seen.has(f.start)) return;
    seen.add(f.start);
    out.push({ ...e, bodyStart: bs, start: f.start, end: f.end });
  };
  const named = [];
  const pub = publishedNames(ast);
  const whatOf = (n) => HMAC_NAME.test(n) ? "hmac" : DIGEST_NAME.test(n) ? "digest" : CIPHER_NAME.test(n) ? "cipher" : DECIPHER_NAME.test(n) ? "decipher" : SIGN_NAME.test(n) ? "sign" : null;
  traverse$3(ast, {
    Function(p) {
      const f = p.node;
      if (f.start != null) fnAt.set(f.start, f);
      const parent = p.parentPath;
      const key = parent?.isObjectProperty() && parent.node.value === f ? keyName$1(parent.node.key) : p.isObjectMethod() ? keyName$1(f.key) : "";
      if (key === "_createHmacHelper" || key === "_createHelper") {
        const g2 = returnedFunction(f);
        if (g2 && key === "_createHmacHelper") add(g2, { label: "CryptoJS 的 HMAC 入口（_createHmacHelper 生成的函数）", kind: "helper", what: "hmac" });
        else if (g2 && callsMember(g2.body, "finalize")) add(g2, { label: "CryptoJS 的摘要入口（_createHelper 生成的函数）", kind: "helper", what: "digest" });
        else if (g2) {
          libExports.traverseFast(g2.body, (n) => {
            const k = libExports.isObjectProperty(n) || libExports.isObjectMethod(n) ? keyName$1(n.key) : "";
            if (k !== "encrypt" && k !== "decrypt") return;
            const e = k === "encrypt" ? { label: "CryptoJS 的加密入口（_createHelper 生成的 encrypt）", kind: "helper", what: "cipher" } : { label: "CryptoJS 的解密入口（_createHelper 生成的 decrypt）", kind: "helper", what: "decipher" };
            if (libExports.isObjectProperty(n) && libExports.isFunction(n.value)) add(n.value, e);
            else if (libExports.isObjectMethod(n)) add(n, e);
          });
        }
        return;
      }
      const name = fnName$3(p);
      if (!name) return;
      let what = whatOf(name);
      let label = "函数 " + name;
      if (!what) {
        for (const a of f.start != null ? pub.get(f.start) ?? [] : []) {
          const w = whatOf(a);
          if (w) {
            what = w;
            label = "函数 " + name + "（对外叫 " + a + "）";
            break;
          }
        }
      }
      if (!what || f.params.length > 6 || what !== "sign" && f.params.length === 0) return;
      named.push({ f, e: { label, kind: "named", what } });
    }
  });
  for (const n of named) add(n.f, n.e);
  const findings = detectCryptoConstants(ast).filter((fd) => fd.fn && CORE_ALGOS.has(fd.algo) && fd.fn.end - fd.fn.start <= 6e4);
  const sha512At = new Set(findings.filter((fd) => fd.algo === "SHA-512").map((fd) => fd.fn.start));
  for (const fd of findings) {
    const f = fnAt.get(fd.fn.start);
    if (!f) continue;
    const wide = sha512At.has(fd.fn.start) && /^SHA-(256|224)$/.test(fd.algo);
    add(f, { label: "含 " + (wide ? "SHA-512 " + fd.part.replace(/（.*）$/, "") : fd.algo + " " + fd.part) + "的函数 " + (fd.fn.name || "(匿名函数)"), kind: "core", what: fd.algo === "HMAC" ? "hmac" : "digest" });
  }
  return out.slice(0, PER_SCRIPT);
}
function paramsAt(ast, offsets) {
  const best = offsets.map(() => null);
  traverse$3(ast, {
    Function(p) {
      const f = p.node;
      if (f.start == null || f.end == null) return;
      offsets.forEach((o, i) => {
        if (o < f.start || o >= f.end) return;
        const size = f.end - f.start;
        if (best[i] && best[i].size <= size) return;
        const names = f.params.map((x) => libExports.isIdentifier(x) ? x.name : libExports.isAssignmentPattern(x) && libExports.isIdentifier(x.left) ? x.left.name : libExports.isRestElement(x) && libExports.isIdentifier(x.argument) ? x.argument.name : null);
        best[i] = { size, names: names.every((n) => n !== null) ? names : null };
      });
    }
  });
  return best.map((b) => b ? b.names : null);
}
const latin1Bytes = (s) => {
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) return null;
    o[i] = c;
  }
  return o;
};
function bytesOf(v) {
  if (typeof v.h === "string") {
    const b = v.h === "" ? new Uint8Array(0) : hexBytes(v.h);
    return b ? [{ b, as: "bytes" }] : [];
  }
  if (typeof v.s !== "string") return [];
  const out = [{ b: utf8Bytes(v.s), as: "utf8" }];
  if (/[\x80-\xff]/.test(v.s)) {
    const l = latin1Bytes(v.s);
    if (l) out.push({ b: l, as: "latin1" });
  }
  return out;
}
const kindOf = (n) => ({ name: n, fn: DIGESTS[n].fn, size: DIGESTS[n].size, block: DIGESTS[n].block });
function hmacWith(k, key, msg) {
  let kk = key.length > k.block ? k.fn(key) : key;
  if (kk.length < k.block) {
    const p = new Uint8Array(k.block);
    p.set(kk);
    kk = p;
  }
  const i = new Uint8Array(k.block + msg.length), o = new Uint8Array(k.block + k.size);
  for (let x = 0; x < k.block; x++) {
    i[x] = kk[x] ^ 54;
    o[x] = kk[x] ^ 92;
  }
  i.set(msg, k.block);
  o.set(k.fn(i), k.block);
  return k.fn(o);
}
const ALL_DIGESTS = ["MD5", "SHA-1", "SHA-224", "SHA-256", "SHA-384", "SHA-512", "SM3"];
const BINARY_OUTPUT = "二进制（原样）";
const CAPPED_HEX = [2 * 65536, 2 * 32768];
const MIN_SLICE = 16;
const MAX_ARG = 2e5;
function matchCalls(value, calls, opts = {}) {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 2500;
  const res = { matches: [], calls: 0, tried: 0, kinds: [], timedOut: false };
  const bin = isBinaryString(value);
  const v = bin ? value : value.trim();
  if (v.length < 8) return res;
  const shape = valueShape(v);
  const want = shape.bytes ?? (bin ? latin1Bytes(v) : null);
  const wantHex = want ? hexOf$1(want) : null;
  const sameBytes2 = (h) => {
    if (!wantHex) return false;
    const x = h.toLowerCase();
    if (x === wantHex) return true;
    const [short, long] = x.length < wantHex.length ? [x, wantHex] : [wantHex, x];
    return CAPPED_HEX.includes(short.length) && long.startsWith(short);
  };
  for (const c of calls) {
    const r = c.ret;
    if (!r) continue;
    if (typeof r.s === "string") {
      if (r.s === v) res.matches.push({ id: c.id, how: "returned" });
      else if (!bin && v.length >= MIN_SLICE && r.s.length <= MAX_ARG && r.s.includes(v)) res.matches.push({ id: c.id, how: "returned-part" });
    } else if (typeof r.h === "string" && r.h.length >= 16 && sameBytes2(r.h)) {
      res.matches.push({ id: c.id, how: "returned-bytes", output: bin ? BINARY_OUTPUT : outputName(shape.enc) });
    }
  }
  const extra = opts.extra ?? [];
  const full = want ? [...digestsOfSize(want.length).filter((n) => n !== "CRC32").map(kindOf), ...extra.filter((k) => k.size === want.length)] : [];
  const isHex = /^[0-9a-f]+$/.test(v) || /^[0-9A-F]+$/.test(v);
  const sliced = opts.slice && isHex && v.length >= MIN_SLICE ? [...ALL_DIGESTS.map(kindOf), ...extra].filter((k) => k.size * 2 > v.length) : [];
  res.kinds = [...new Set([...full, ...sliced].map((k) => k.name))];
  if (!full.length && !sliced.length) return res;
  const lower = v.toLowerCase();
  const same2 = (d) => {
    if (!want || d.length !== want.length) return false;
    for (let i = 0; i < d.length; i++) if (d[i] !== want[i]) return false;
    return true;
  };
  const check = (k, d, isFull) => {
    res.tried++;
    if (isFull) return same2(d) ? { output: outputName(shape.enc) } : null;
    const h = hexOf$1(d);
    const at = h.indexOf(lower);
    return at >= 0 ? { output: /[A-F]/.test(v) ? "十六进制（大写）" : "十六进制（小写）", slice: { from: at, to: at + lower.length, of: h.length } } : null;
  };
  const seenArgs = /* @__PURE__ */ new Set();
  for (const c of calls) {
    if (Date.now() - t0 > maxMs) {
      res.timedOut = true;
      break;
    }
    const args = c.args.map((a, i) => ({ a, i })).filter((x) => (x.a.s ?? x.a.h ?? "").length <= MAX_ARG && (typeof x.a.s === "string" || typeof x.a.h === "string")).slice(0, 10);
    if (!args.length) continue;
    const sig = args.map((x) => x.a.s !== void 0 ? "s" + x.a.s : "h" + x.a.h).join("");
    if (seenArgs.has(sig)) continue;
    seenArgs.add(sig);
    res.calls++;
    const forms = args.map((x) => ({ i: x.i, list: bytesOf(x.a) }));
    let hit = null;
    const kinds = [...full.map((k) => [k, true]), ...sliced.map((k) => [k, false])];
    outer:
      for (const [k, isFull] of kinds) {
        for (const m of forms) for (const mb of m.list) {
          const got = check(k, k.fn(mb.b), isFull);
          if (got) {
            hit = { id: c.id, how: "recomputed", kind: k.name, ...k.changes ? { changes: k.changes } : {}, msg: m.i, msgAs: mb.as, ...got };
            break outer;
          }
        }
        for (const m of forms) for (const ky of forms) {
          if (m.i === ky.i) continue;
          for (const mb of m.list) for (const kb of ky.list) {
            const got = check(k, hmacWith(k, kb.b, mb.b), isFull);
            if (got) {
              hit = { id: c.id, how: "recomputed", kind: k.name, ...k.changes ? { changes: k.changes } : {}, hmac: true, msg: m.i, key: ky.i, msgAs: mb.as, keyAs: kb.as, ...got };
              break outer;
            }
          }
        }
        if (Date.now() - t0 > maxMs) {
          res.timedOut = true;
          break;
        }
      }
    if (hit) {
      res.matches.push(hit);
      break;
    }
  }
  return res;
}
function outputName(enc2) {
  return enc2 === "hex" ? "十六进制（小写）" : enc2 === "HEX" ? "十六进制（大写）" : enc2 === "base64url" ? "Base64（URL 写法）" : enc2 === "base64" ? "Base64" : "原样";
}
function bytesForms(h) {
  const b = hexBytes(h);
  if (!b) return [];
  const b64 = base64Of$1(b);
  return [h.toLowerCase(), h.toUpperCase(), b64, b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")];
}
function explainText(text, atoms) {
  const cands = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (label, s) => {
    if (s.length >= 4 && s.length <= text.length && !seen.has(s)) {
      seen.add(s);
      cands.push({ label, text: s });
    }
  };
  for (const a of atoms) {
    push(a.label, a.text);
    push(a.label + "（转成小写）", a.text.toLowerCase());
    push(a.label + "（转成大写）", a.text.toUpperCase());
    if (a.text.includes("%")) {
      try {
        push(a.label + "（URL 解码后）", decodeURIComponent(a.text));
      } catch {
      }
    }
  }
  const byFirst = /* @__PURE__ */ new Map();
  for (const c of cands) {
    const k = c.text[0];
    const l = byFirst.get(k) ?? [];
    l.push(c);
    byFirst.set(k, l);
  }
  for (const l of byFirst.values()) l.sort((a, b) => b.text.length - a.text.length);
  const out = [];
  let raw = "";
  const flush = () => {
    if (raw) {
      out.push({ text: raw });
      raw = "";
    }
  };
  for (let i = 0; i < text.length; ) {
    const hit = (byFirst.get(text[i]) ?? []).find((c) => text.startsWith(c.text, i));
    if (hit) {
      flush();
      out.push({ text: hit.text, label: hit.label });
      i += hit.text.length;
    } else raw += text[i++];
  }
  flush();
  const cut = (part, depth) => {
    if (part.label || part.text.length < 6 || part.text.length > 600 || depth > 3) return [part];
    let best = null;
    for (const a of atoms) {
      if (a.text.length < 7) continue;
      for (let n = Math.min(part.text.length, a.text.length - 1, 256); n >= 6 && (!best || n > best.len); n--) {
        const head = part.text.indexOf(a.text.slice(0, n));
        if (head >= 0) {
          best = { at: head, len: n, label: a.label + " 的前 " + n + " 个字符" };
          break;
        }
        const tail = part.text.indexOf(a.text.slice(a.text.length - n));
        if (tail >= 0) {
          best = { at: tail, len: n, label: a.label + " 的后 " + n + " 个字符" };
          break;
        }
      }
    }
    if (!best) return [part];
    const b = best;
    const left = part.text.slice(0, b.at), right = part.text.slice(b.at + b.len);
    return [...left ? cut({ text: left }, depth + 1) : [], { text: part.text.slice(b.at, b.at + b.len), label: b.label }, ...right ? cut({ text: right }, depth + 1) : []];
  };
  return out.flatMap((part) => cut(part, 0));
}
const MAX_CALLEES = 24;
const NATIVE_ONLY = /* @__PURE__ */ new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "forEach",
  "map",
  "filter",
  "reduce",
  "some",
  "every",
  "find",
  "findIndex",
  "indexOf",
  "lastIndexOf",
  "includes",
  "hasOwnProperty",
  "then",
  "catch",
  "finally",
  "test",
  "exec",
  "charCodeAt",
  "charAt",
  "codePointAt",
  "fromCharCode",
  "keys",
  "values",
  "entries",
  "assign",
  "defineProperty",
  "isArray",
  "floor",
  "ceil",
  "round",
  "random",
  "now",
  "getTime",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "addEventListener",
  "removeEventListener",
  "log",
  "warn",
  "error",
  "querySelector",
  "querySelectorAll",
  "getElementById",
  "getItem",
  "setItem",
  "startsWith",
  "endsWith",
  "padStart",
  "padEnd",
  "trim",
  "sort",
  "reverse",
  "fill",
  "isNaN",
  "min",
  "max",
  "abs",
  "pow",
  "setRequestHeader",
  "open",
  "send",
  "resolve",
  "reject",
  "all",
  "getAttribute",
  "setAttribute",
  "createElement",
  "appendChild"
]);
function readableCallee(n, calls = 0) {
  if (libExports.isIdentifier(n)) return n.name;
  if (libExports.isThisExpression(n)) return "this";
  if (libExports.isParenthesizedExpression(n)) return readableCallee(n.expression, calls);
  if (libExports.isSequenceExpression(n)) return n.expressions.slice(0, -1).every((x) => libExports.isNumericLiteral(x)) ? readableCallee(n.expressions[n.expressions.length - 1], calls) : null;
  if (libExports.isMemberExpression(n) || libExports.isOptionalMemberExpression(n)) {
    const o = readableCallee(n.object, calls);
    if (o === null) return null;
    const pr = n.property;
    if (!n.computed) return libExports.isIdentifier(pr) ? o + "." + pr.name : null;
    if (libExports.isStringLiteral(pr)) return o + "[" + JSON.stringify(pr.value) + "]";
    if (libExports.isNumericLiteral(pr)) return o + "[" + pr.value + "]";
    return libExports.isIdentifier(pr) ? o + "[" + pr.name + "]" : null;
  }
  if (libExports.isCallExpression(n) && n.arguments.length === 0 && calls === 0) {
    const c = readableCallee(n.callee, 1);
    return c === null || c === "this" ? null : c + "()";
  }
  return null;
}
function isImmediate(p) {
  if (p.node.generator || p.node.async || !(p.isFunctionExpression() || p.isArrowFunctionExpression())) return false;
  let par = p.parentPath;
  let child = p.node;
  while (par && par.isParenthesizedExpression()) {
    child = par.node;
    par = par.parentPath;
  }
  if (!par) return false;
  if (par.isCallExpression() && par.node.callee === child) return true;
  if (par.isMemberExpression() && par.node.object === child && !par.node.computed && libExports.isIdentifier(par.node.property) && /^(call|apply)$/.test(par.node.property.name)) {
    const g2 = par.parentPath;
    return !!g2 && g2.isCallExpression() && g2.node.callee === par.node;
  }
  return false;
}
function calleesOf(fp, focus) {
  const f = fp.node;
  const cands = [];
  const defs = [];
  const idents = [];
  const returns = [];
  const within = (pos2, r) => pos2 >= r.start && pos2 < r.end;
  fp.traverse({
    Function(np) {
      if (!isImmediate(np)) np.skip();
    },
    Identifier(ip) {
      if (ip.node.start != null && ip.isReferencedIdentifier()) idents.push({ name: ip.node.name, pos: ip.node.start });
    },
    VariableDeclarator(vp) {
      const n = vp.node;
      if (libExports.isIdentifier(n.id) && n.init && n.init.start != null && n.init.end != null) defs.push({ name: n.id.name, start: n.init.start, end: n.init.end });
    },
    AssignmentExpression(ap) {
      const n = ap.node;
      if (libExports.isIdentifier(n.left) && n.right.start != null && n.right.end != null) defs.push({ name: n.left.name, start: n.right.start, end: n.right.end });
    },
    ReturnStatement(rp) {
      const a = rp.node.argument;
      if (a && a.start != null && a.end != null) returns.push({ start: a.start, end: a.end });
    },
    CallExpression(cp) {
      let c = cp.node.callee;
      while (libExports.isParenthesizedExpression(c)) c = c.expression;
      if (libExports.isFunction(c) || cp.node.start == null) return;
      if (libExports.isMemberExpression(c) && !c.computed && libExports.isIdentifier(c.property) && /^(call|apply)$/.test(c.property.name)) c = c.object;
      if (libExports.isFunction(c)) return;
      if (libExports.isMemberExpression(c) && !c.computed && libExports.isIdentifier(c.property) && NATIVE_ONLY.has(c.property.name)) return;
      const text = readableCallee(c);
      if (text === null || text === "this") return;
      const home = cp.getFunctionParent();
      if (home && home.node !== f) {
        const root = /^[A-Za-z_$][\w$]*/.exec(text)?.[0] ?? "";
        if (root === "this" && !home.isArrowFunctionExpression()) return;
        const b = root === "this" ? void 0 : cp.scope.getBinding(root);
        const owner = b ? b.scope.getFunctionParent()?.block ?? b.scope.block : null;
        if (owner && owner !== f && owner.start != null && f.start != null && f.end != null && owner.start > f.start && owner.start < f.end) return;
      }
      cands.push({ text, pos: cp.node.start });
    }
  });
  const zones = focus ? [focus] : [...returns];
  const first = zones.length;
  const names = /* @__PURE__ */ new Set();
  const taken = /* @__PURE__ */ new Set();
  let from = 0;
  for (let round = 0; round < 3; round++) {
    for (const z of zones.slice(from)) for (const id of idents) if (within(id.pos, z)) names.add(id.name);
    from = zones.length;
    defs.forEach((d, i) => {
      if (!taken.has(i) && names.has(d.name)) {
        taken.add(i);
        zones.push({ start: d.start, end: d.end });
      }
    });
    if (from === zones.length) break;
  }
  const rank = (pos2) => zones.slice(0, first).some((z) => within(pos2, z)) ? 0 : zones.slice(first).some((z) => within(pos2, z)) ? 1 : 2;
  const near = (pos2) => focus ? pos2 <= focus.start ? focus.start - pos2 : 1e9 + pos2 - focus.start : -pos2;
  cands.sort((a, b) => rank(a.pos) - rank(b.pos) || near(a.pos) - near(b.pos));
  const list2 = [];
  const seen = /* @__PURE__ */ new Set();
  for (const c of cands) {
    if (!seen.has(c.text)) {
      seen.add(c.text);
      list2.push(c.text);
    }
  }
  return { list: list2.slice(0, MAX_CALLEES), more: Math.max(0, list2.length - MAX_CALLEES) };
}
function traceFns(ast, at) {
  const picks = at.map(() => null);
  traverse$3(ast, {
    Function(p) {
      const f = p.node;
      if (f.start == null || f.end == null || f.body.start == null) return;
      at.forEach((a, i) => {
        const ok = a.mode === "loc" ? a.offset >= f.start && a.offset <= f.body.start : a.offset >= f.start && a.offset < f.end;
        if (!ok) return;
        const cur = picks[i];
        if (!cur || cur.node.end - cur.node.start > f.end - f.start) picks[i] = p;
      });
    }
  });
  return picks.map((p, i) => {
    if (!p) return null;
    const f = p.node;
    const a = at[i];
    const c = calleesOf(p, a.mode === "write" ? { start: a.offset, end: Math.max(a.end ?? 0, a.offset + 1) } : null);
    return { start: f.start, end: f.end, bodyStart: f.body.start, name: fnName$3(p), callees: c.list, more: c.more };
  });
}
function computedHeaderWrites(ast) {
  const out = [];
  const headersLike = (n) => libExports.isIdentifier(n) ? /headers?$/i.test(n.name) : libExports.isMemberExpression(n) && !n.computed && libExports.isIdentifier(n.property) ? /headers?$/i.test(n.property.name) : libExports.isMemberExpression(n) && libExports.isStringLiteral(n.property) ? /headers?$/i.test(n.property.value) : false;
  const literal = (n) => libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isTemplateLiteral(n) && n.expressions.length === 0;
  libExports.traverseFast(ast, (n) => {
    if (out.length >= 24 || n.start == null || n.end == null) return;
    if (libExports.isAssignmentExpression(n) && libExports.isMemberExpression(n.left) && n.left.computed && !literal(n.left.property) && headersLike(n.left.object)) out.push({ start: n.start, end: n.end });
    else if (libExports.isCallExpression(n) && libExports.isMemberExpression(n.callee) && !n.callee.computed && libExports.isIdentifier(n.callee.property) && n.arguments.length >= 2 && !literal(n.arguments[0])) {
      const m = n.callee.property.name;
      if (m === "setRequestHeader" || (m === "set" || m === "append") && headersLike(n.callee.object)) out.push({ start: n.start, end: n.end });
    }
  });
  return out;
}
const SUB_MAX = 8;
const enc = new TextEncoder();
const hexOf = (b) => {
  let s = "";
  for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
  return s;
};
const textHex = (s) => hexOf(enc.encode(s));
const bytesOfHex = (h) => {
  const o = new Uint8Array(h.length >> 1);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16);
  return o;
};
function base64Of(b) {
  const T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let o = "";
  for (let i = 0; i < b.length; i += 3) {
    const x = b[i] << 16 | (b[i + 1] ?? 0) << 8 | (b[i + 2] ?? 0);
    o += T[x >> 18] + T[x >> 12 & 63] + (i + 1 < b.length ? T[x >> 6 & 63] : "=") + (i + 2 < b.length ? T[x & 63] : "=");
  }
  return o;
}
const canon = (v) => v.h !== void 0 ? v.h.toLowerCase() : v.s !== void 0 ? textHex(v.s) : null;
function readable$2(h) {
  if (!h.length) return null;
  try {
    const t = new TextDecoder("utf-8", { fatal: true }).decode(bytesOfHex(h));
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(t) ? null : t;
  } catch {
    return null;
  }
}
const ascii = (h) => {
  const t = h.length / 2 <= 64 ? readable$2(h) : null;
  return t !== null && /^[\x20-\x7e]+$/.test(t) ? t : null;
};
const clip = (s, n = 48) => s.length > n ? s.slice(0, n) + "…" : s;
const dump = (h, n = 8) => (h.match(/../g) ?? []).slice(0, n).join(" ") + (h.length / 2 > n ? " …" : "");
function rawText(v) {
  if (v.s !== void 0) return JSON.stringify(clip(v.s)) + (v.s.length > 48 ? "（共 " + v.s.length + " 个字符）" : "");
  const h = v.h ?? "";
  const t = ascii(h);
  return (t !== null ? JSON.stringify(t) : dump(h)) + "（" + h.length / 2 + " 个字节）";
}
const sizeText = (v) => v.s !== void 0 ? v.s.length + " 个字符" : (v.h ?? "").length / 2 + " 个字节";
function describeCall(top, others = [], inCode) {
  if (!top.kids?.length) return null;
  const known = /* @__PURE__ */ new Map();
  const inputs = [];
  for (const a of ordered(top.args)) {
    if (a.lit !== void 0) {
      inputs.push("参数 " + a.name + " = " + a.lit);
      continue;
    }
    const h = canon(a);
    if (!h) continue;
    learn(known, h, "参数 " + a.name, a.s !== void 0);
    inputs.push("参数 " + a.name + "：" + rawText(a));
  }
  const st = { steps: [], folded: 0, missing: 0 };
  walk(top, others, known, "", 0, st, inCode);
  if (!st.steps.length && !st.folded) return null;
  let output;
  let complete = false;
  const oh = top.ret ? canon(top.ret) : null;
  if (oh) {
    const whole = known.get(oh);
    if (whole) {
      output = whole.label;
      complete = true;
    } else {
      const coded = top.ret.s !== void 0 ? [...known.entries()].map(([h, k]) => ({ k, how: codecOf(h, top.ret.s) })).find((y) => y.how) : void 0;
      if (coded) {
        output = coded.k.label + "（写成" + coded.how + "）";
        complete = true;
      } else {
        const parts = segments(oh, known, 8);
        if (parts.some((p) => p.hit)) {
          complete = parts.every((p) => p.known);
          output = parts.map((p) => p.text).join(" + ");
        }
      }
    }
    if (output) output = sizeText(top.ret) + " = " + output;
  }
  return { inputs, steps: st.steps, ...output ? { output } : {}, outputComplete: complete, folded: st.folded, missing: st.missing };
}
function learn(known, h, label, text) {
  if (h && h.length >= 2 && !known.has(h)) known.set(h, { label, bytes: h.length / 2, text });
}
function say(v, known, inCode) {
  if (v.lit !== void 0) return v.lit;
  const h = canon(v);
  if (!h) return "(没记到)";
  const k = known.get(h);
  if (k) return k.label + (k.text && v.h !== void 0 && /^参数 /.test(k.label) ? " 的 UTF-8 字节" : "");
  const len = lengthOf(h, known);
  if (len) return len;
  if (v.s !== void 0 && inCode?.(v.s)) return JSON.stringify(clip(v.s)) + "（写在代码里）";
  const parts = segments(h, known, 16);
  if (parts.length >= 2 && parts.length <= 9 && parts.some((x) => x.hit)) return parts.map((x) => x.text).join(" + ");
  return rawText(v);
}
function walk(top, peers, known, prefix, depth, st, inCode) {
  const kids = top.kids ?? [];
  const same2 = peers.filter((o) => (o.kids ?? []).length === kids.length && (o.kids ?? []).every((k, i) => k.name === kids[i].name));
  let n = 0, shown = 0, skipped = 0;
  kids.forEach((k, idx) => {
    const args = ordered(k.args);
    const told = (a) => say(a, known, inCode);
    if (!k.ret) {
      st.missing++;
      n++;
      st.steps.push({ n: prefix + n, depth, id: k.id, name: k.name, text: k.name + "（" + args.map(told).join("，") + "）：返回值没记到" + (k.note ? "（" + k.note + "）" : "") });
      return;
    }
    const rh = canon(k.ret);
    const vals = args.filter((a) => a.lit === void 0).map((a) => ({ a, h: canon(a) })).filter((x) => !!x.h);
    const isText = k.ret.s !== void 0;
    const eq = vals.find((x) => x.h === rh);
    if (eq) {
      st.folded++;
      learn(known, rh, told(eq.a), eq.a.s !== void 0);
      return;
    }
    const coded = isText ? vals.map((x) => ({ x, how: codecOf(x.h, k.ret.s) })).find((y) => y.how) : void 0;
    if (coded) {
      st.folded++;
      learn(known, rh, told(coded.x.a) + "（写成" + coded.how + "）", true);
      return;
    }
    if (vals.length >= 2 && vals.map((x) => x.h).join("") === rh) {
      st.folded++;
      const allRaw = vals.every((x) => !known.has(x.h) && !lengthOf(x.h, known));
      const t = allRaw && rh.length / 2 <= 64 ? readable$2(rh) : null;
      const fixed = variance(idx, k, same2) === "每次相同" ? "，每次相同" : "";
      learn(known, rh, t !== null ? JSON.stringify(t) + "（由 " + vals.length + " 段接成" + fixed + "）" : vals.map((x) => withSize(told(x.a), x.h)).join(" + "), false);
      return;
    }
    n++;
    if (shown >= SUB_MAX && depth > 0) {
      skipped++;
      learn(known, rh, "第 " + prefix + n + " 步的结果", isText);
      return;
    }
    shown++;
    const notes = [];
    const longest = vals.reduce((m, x) => Math.max(m, x.h.length), 0);
    if (!isText && longest === rh.length && rh.length >= 64) notes.push("与输入一样长");
    const vary = variance(idx, k, same2);
    if (vary) notes.push(vary);
    if (k.inner) notes.push(k.inner);
    st.steps.push({ n: prefix + n, depth, id: k.id, name: k.name, text: k.name + "（" + args.map(told).join("，") + "） → " + sizeText(k.ret) + "：" + (isText ? JSON.stringify(clip(k.ret.s)) : dump(rh)) + (notes.length ? "（" + notes.join("；") + "）" : "") });
    if (k.kids?.length) walk(k, same2.map((p) => p.kids[idx]), known, prefix + n + ".", depth + 1, st, inCode);
    const inner = known.get(rh);
    if (inner && k.kids?.length && st.steps.length) {
      const me = st.steps.find((s) => s.id === k.id && s.n === prefix + n);
      if (me && /^第 /.test(inner.label)) me.text += "，就是" + inner.label;
    }
    known.set(rh, { label: "第 " + prefix + n + " 步的结果", bytes: rh.length / 2, text: isText });
  });
  if (skipped) st.steps.push({ n: prefix + "…", depth, id: top.id, name: top.name, text: "后面还有 " + skipped + " 次调用（同样的写法），没有逐次列出" });
}
const withSize = (label, h) => /个字节|个字符/.test(label) ? label : label + "（" + h.length / 2 + " 个字节）";
function ordered(args) {
  return args.map((a, i) => ({ a, i })).sort((x, y) => (x.a.at ?? x.i) - (y.a.at ?? y.i) || x.i - y.i).map((x) => x.a);
}
function codecOf(h, s) {
  if (h.length < 8) return null;
  if (s === h) return "十六进制";
  if (s === h.toUpperCase()) return "十六进制（大写）";
  const b = base64Of(bytesOfHex(h));
  if (s === b) return " Base64";
  if (s === b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")) return " Base64（URL 写法）";
  return null;
}
function lengthOf(h, known) {
  const n = h.length / 2;
  if (n !== 2 && n !== 4 && n !== 8) return null;
  const b = bytesOfHex(h);
  let be = 0, le = 0;
  for (let i = 0; i < n; i++) {
    be = be * 256 + b[i];
    le = le * 256 + b[n - 1 - i];
  }
  for (const k of known.values()) {
    if (k.bytes < 16) continue;
    if (k.bytes === be) return k.label + " 的字节数 " + be + "（" + n + " 个字节，大端）";
    if (k.bytes === le) return k.label + " 的字节数 " + le + "（" + n + " 个字节，小端）";
  }
  return null;
}
function segments(oh, known, min) {
  const list2 = [...known.entries()].filter(([h]) => h.length >= min).sort((a, b) => b[0].length - a[0].length);
  const out = [];
  let gap = "";
  const flush = () => {
    if (!gap) return;
    const len = lengthOf(gap, known);
    const t = ascii(gap);
    out.push(len ? { text: len, known: true } : t !== null ? { text: JSON.stringify(t), known: gap.length >= 8 } : { text: dump(gap) + "（" + gap.length / 2 + " 个字节，对不上来源）", known: false });
    gap = "";
  };
  for (let o = 0; o < oh.length; ) {
    const hit = list2.find(([h]) => oh.startsWith(h, o));
    if (hit) {
      flush();
      out.push({ text: min >= 16 ? hit[1].label : withSize(hit[1].label, hit[0]), known: true, hit: true });
      o += hit[0].length;
    } else {
      gap += oh.substr(o, 2);
      o += 2;
    }
  }
  flush();
  return out;
}
function variance(idx, k, peers) {
  if (!peers.length || !k.ret) return null;
  const sig = (c) => ordered(c.args).map((a) => a.lit ?? canon(a) ?? "").join("|");
  const rets = peers.map((p) => p.kids[idx]).filter((c) => !!c?.ret);
  if (!rets.length) return null;
  const mine = canon(k.ret);
  if (rets.every((c) => canon(c.ret) === mine)) return "每次相同";
  return rets.every((c) => sig(c) === sig(k)) ? "同样的参数每次结果不同：随机数，或用了时间这类会变的值" : null;
}
const MAX_DEPTH = 3;
const MAX_ROWS = 18;
const PER_CALLEE = 6;
const outer = (p) => {
  let c = p;
  while (c.parentPath?.isParenthesizedExpression()) c = c.parentPath;
  return c;
};
const isCall = (p) => !!p && (p.isCallExpression() || p.isNewExpression() || p.isOptionalCallExpression());
const keyName = (k, computed) => !computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : libExports.isNumericLiteral(k) ? String(k.value) : null;
const memberName = (m) => keyName(m.property, m.computed);
function boundOf(F) {
  const n = F.node;
  if (F.isFunctionDeclaration()) {
    const b = n.id ? F.scope.parent?.getBinding(n.id.name) : void 0;
    return b && b.path.node === n && b.constantViolations.length === 0 ? { kind: "named", binding: b } : { kind: "other" };
  }
  if (F.isObjectMethod() || F.isClassMethod()) return { kind: "property", name: keyName(n.key, !!n.computed) };
  const self = outer(F);
  const p = self.parentPath;
  if (!p) return { kind: "other" };
  if (p.isVariableDeclarator() && p.node.init === self.node && libExports.isIdentifier(p.node.id)) {
    const b = p.scope.getBinding(p.node.id.name);
    return b && b.constantViolations.length === 0 ? { kind: "named", binding: b } : { kind: "other" };
  }
  if (p.isAssignmentExpression() && p.node.operator === "=" && p.node.right === self.node) {
    const l = p.node.left;
    if (libExports.isIdentifier(l)) {
      const b = p.scope.getBinding(l.name);
      const once = !!b && b.constantViolations.length === 1 && b.constantViolations[0].node === p.node && (!b.path.isVariableDeclarator() || !b.path.node.init);
      return b && once ? { kind: "named", binding: b } : { kind: "other" };
    }
    return libExports.isMemberExpression(l) ? { kind: "property", name: memberName(l) } : { kind: "other" };
  }
  if (isCall(p)) return p.node.callee === self.node ? { kind: "iife", call: p } : { kind: "callback", call: p };
  if (p.isMemberExpression() && p.node.object === self.node && /^(call|apply)$/.test(memberName(p.node) ?? "")) {
    const m = outer(p);
    if (isCall(m.parentPath) && m.parentPath.node.callee === m.node) return { kind: "iife", call: m.parentPath };
  }
  if ((p.isObjectProperty() || p.isClassProperty()) && p.node.value === self.node) return { kind: "property", name: keyName(p.node.key, !!p.node.computed) };
  return { kind: "other" };
}
function useOf(expr) {
  const e = outer(expr);
  const p = e.parentPath;
  if (isCall(p) && p.node.callee === e.node) return { how: "call", at: p };
  if (p) {
    if (p.isMemberExpression() && p.node.object === e.node && /^(call|apply)$/.test(memberName(p.node) ?? "")) {
      const m = outer(p);
      if (isCall(m.parentPath) && m.parentPath.node.callee === m.node) return { how: "call", at: m.parentPath };
    }
    const wrapped = p.isCallExpression() && libExports.isIdentifier(p.node.callee, { name: "Object" }) && p.node.arguments.length === 1 && p.node.arguments[0] === e.node || p.isSequenceExpression() && p.node.expressions[p.node.expressions.length - 1] === e.node;
    if (wrapped) {
      const w = outer(p);
      if (isCall(w.parentPath) && w.parentPath.node.callee === w.node) return { how: "call", at: w.parentPath };
    }
  }
  const host = e.findParent((x) => isCall(x) || x.isAssignmentExpression() || x.isVariableDeclarator() || x.isReturnStatement() || x.isStatement());
  return { how: "ref", at: host ?? e };
}
function moduleIdOf(M) {
  const self = outer(M);
  const p = self.parentPath;
  if (p?.isArrayExpression()) {
    const i = p.node.elements.indexOf(self.node);
    return i >= 0 && p.node.elements.length >= 2 && p.node.elements.every((x) => x === null || libExports.isFunction(x)) ? i : null;
  }
  const prop = M.isObjectMethod() ? M : p?.isObjectProperty() && p.node.value === self.node ? p : null;
  const obj = prop?.parentPath;
  if (!prop || !obj?.isObjectExpression()) return null;
  const props = obj.node.properties;
  if (props.length < 2 || !props.every((x) => libExports.isObjectMethod(x) || libExports.isObjectProperty(x) && libExports.isFunction(x.value))) return null;
  const plain = (x) => !x.computed && (libExports.isIdentifier(x.key) || libExports.isStringLiteral(x.key) && /^[A-Za-z_$][\w$]*$/.test(x.key.value));
  if (props.filter((x) => !plain(x)).length * 10 < props.length * 3) return null;
  const k = prop.node;
  return libExports.isNumericLiteral(k.key) ? k.key.value : keyName(k.key, !!k.computed);
}
function moduleAt(ast, offsets) {
  const out = offsets.map(() => null);
  traverse$3(ast, {
    Function(p) {
      const s = p.node.start, e = p.node.end;
      const idx = [];
      offsets.forEach((o, i) => {
        if (o >= s && o < e) idx.push(i);
      });
      if (!idx.length) {
        p.skip();
        return;
      }
      if (p.node.params.length <= 3 && moduleIdOf(p) !== null) for (const i of idx) out[i] = { start: s, end: e };
    }
  });
  return out;
}
function paramOf(at, name, index) {
  const b = at.scope.getBinding(name);
  if (!b || b.kind !== "param") return null;
  const M = b.scope.path;
  if (!M.isFunction() || M.node.params.length < 2 || M.node.params.length > 3) return null;
  const prm = M.node.params[index];
  return prm && libExports.isIdentifier(prm, { name }) ? M : null;
}
function exportOf(ref) {
  const p = ref.parentPath;
  if (!p) return null;
  const made = (target, name, at, viaModule = false) => {
    if (name === null || !libExports.isIdentifier(target)) return null;
    const M = paramOf(ref, target.name, viaModule ? 0 : 1);
    const id = M ? moduleIdOf(M) : null;
    return id === null ? null : { how: "export", at, exported: { id, name } };
  };
  let getter = null;
  if (p.isReturnStatement()) {
    const g2 = p.getFunctionParent();
    const body = g2?.node.body;
    if (g2 && libExports.isBlockStatement(body) && body.body.length === 1 && body.body[0] === p.node && g2.node.params.length === 0) getter = g2;
  } else if (p.isArrowFunctionExpression() && p.node.body === ref.node && p.node.params.length === 0) getter = p;
  if (getter) {
    const g2 = outer(getter);
    const gp = g2.parentPath;
    const dotD = (c) => libExports.isMemberExpression(c) && memberName(c) === "d";
    if (gp?.isCallExpression() && gp.node.arguments[2] === g2.node && dotD(gp.node.callee) && libExports.isStringLiteral(gp.node.arguments[1])) return made(gp.node.arguments[0], gp.node.arguments[1].value, gp);
    if (gp?.isObjectProperty() && gp.node.value === g2.node) {
      const obj = gp.parentPath;
      const call = obj?.parentPath;
      if (obj?.isObjectExpression() && call?.isCallExpression()) {
        if (call.node.arguments[1] === obj.node && dotD(call.node.callee)) return made(call.node.arguments[0], keyName(gp.node.key, gp.node.computed), gp);
        const c = call.node.callee;
        if (call.node.arguments[2] === obj.node && keyName(gp.node.key, gp.node.computed) === "get" && libExports.isMemberExpression(c) && memberName(c) === "defineProperty" && libExports.isStringLiteral(call.node.arguments[1])) return made(call.node.arguments[0], call.node.arguments[1].value, call);
      }
    }
    return null;
  }
  if (p.isAssignmentExpression() && p.node.operator === "=" && p.node.right === ref.node && libExports.isMemberExpression(p.node.left)) {
    const l = p.node.left;
    const name = memberName(l);
    if (name === "exports") return made(l.object, "*", p, true);
    if (libExports.isMemberExpression(l.object) && memberName(l.object) === "exports") return made(l.object.object, name, p, true);
    return made(l.object, name, p);
  }
  return null;
}
function hostFn(at) {
  let g2 = at.getFunctionParent();
  while (g2) {
    const b = boundOf(g2);
    if (b.kind !== "iife") break;
    g2 = b.call.getFunctionParent();
  }
  return g2 && g2.node.params.length <= 3 && moduleIdOf(g2) !== null ? null : g2;
}
function callerChain(ast, code, from) {
  const rows = [];
  const imports = [];
  const queue = [];
  const seen = /* @__PURE__ */ new Set();
  let wants = [];
  const push = (F, depth) => {
    if (F && depth < MAX_DEPTH && !seen.has(F.node)) {
      seen.add(F.node);
      queue.push({ F, depth });
    }
  };
  const row = (u, callee, depth, total, how = u.how) => {
    if (rows.length >= MAX_ROWS) return;
    const G = hostFn(u.at);
    const r = { depth, how, callee, start: u.at.node.start, end: u.at.node.end, fn: G ? fnLabel(G) : null, total, ...u.exported ? { exported: u.exported } : {} };
    let next = G;
    if (G) {
      const b = boundOf(G);
      if (b.kind === "callback") {
        const c = b.call.node.callee;
        r.passedTo = code.slice(c.start, Math.min(c.end, c.start + 80));
        next = null;
      }
    }
    if (rows.some((x) => x.start === r.start && x.end === r.end && x.how === r.how && x.callee === r.callee)) return;
    rows.push(r);
    if (how === "call") push(next, depth);
  };
  const emit = (uses, callee, depth) => {
    for (const how of ["call", "export", "ref"]) {
      const list2 = uses.filter((u) => u.how === how);
      for (const u of list2.slice(0, PER_CALLEE)) row(u, callee, depth, list2.length);
      if (how === "export") {
        for (const u of list2) if (u.exported && !wants.some((w) => w.id === u.exported.id && w.name === u.exported.name)) wants.push({ ...u.exported, callee, depth: depth - 1 });
      }
    }
  };
  let start = null;
  if ("offset" in from) {
    const off = from.offset;
    traverse$3(ast, { Function(p) {
      if (off >= p.node.start && off < p.node.end) start = p;
    } });
    if (!start) return { rows, imports };
    const F = start;
    rows.push({ depth: 0, how: "fn", callee: fnLabel(F), start: F.node.start, end: F.node.end, fn: fnLabel(F), total: 1 });
    seen.add(F.node);
    queue.push({ F, depth: 0 });
  } else {
    wants = from.imports.map((w) => ({ ...w }));
  }
  for (let round = 0; round < 6 && (queue.length || wants.length); round++) {
    while (queue.length) {
      const { F, depth } = queue.shift();
      const label = fnLabel(F);
      const b = boundOf(F);
      if (b.kind === "named") {
        const uses = [];
        for (const ref of b.binding.referencePaths) {
          const s = ref.node.start ?? -1;
          if (s >= F.node.start && s < F.node.end) continue;
          const u = useOf(ref);
          uses.push(u.how === "ref" ? exportOf(outer(ref)) ?? u : u);
        }
        emit(uses, label, depth + 1);
      } else if (b.kind === "iife") {
        row({ how: "call", at: b.call }, label, depth + 1, 1);
      } else if (b.kind === "callback") {
        const c = b.call.node.callee;
        if (rows.length < MAX_ROWS) rows.push({ depth: depth + 1, how: "callback", callee: label, start: b.call.node.start, end: b.call.node.end, fn: (() => {
          const G = hostFn(b.call);
          return G ? fnLabel(G) : null;
        })(), passedTo: code.slice(c.start, Math.min(c.end, c.start + 80)), total: 1 });
      } else if (b.kind === "property" && b.name && b.name.length >= 4) {
        const name = b.name;
        const found = [];
        traverse$3(ast, {
          CallExpression(p) {
            const c = p.node.callee;
            if ((libExports.isMemberExpression(c) || libExports.isOptionalMemberExpression(c)) && memberName(c) === name && !(p.node.start >= F.node.start && p.node.start < F.node.end)) found.push({ how: "call", at: p });
          }
        });
        for (const u of found.slice(0, PER_CALLEE)) row(u, name, depth + 1, found.length, "byname");
      }
    }
    if (!wants.length) break;
    const asked = wants;
    wants = [];
    const got = new Map(asked.map((w) => [w, []]));
    traverse$3(ast, {
      CallExpression(p) {
        const c = p.node;
        if (c.arguments.length !== 1 || !libExports.isIdentifier(c.callee)) return;
        const a = c.arguments[0];
        const id = libExports.isStringLiteral(a) ? a.value : libExports.isNumericLiteral(a) ? a.value : null;
        if (id === null) return;
        const ws = asked.filter((w) => String(w.id) === String(id));
        if (!ws.length || p.scope.getBinding(c.callee.name)?.kind !== "param") return;
        const self = outer(p);
        const pp = self.parentPath;
        let holders = [self];
        if (pp?.isVariableDeclarator() && pp.node.init === self.node && libExports.isIdentifier(pp.node.id)) holders = pp.scope.getBinding(pp.node.id.name)?.referencePaths ?? [];
        else if (pp?.isAssignmentExpression() && pp.node.right === self.node && libExports.isIdentifier(pp.node.left)) holders = pp.scope.getBinding(pp.node.left.name)?.referencePaths ?? [];
        for (const h0 of holders) {
          const h = outer(h0);
          for (const w of ws) {
            if (w.name === "*") {
              const u = useOf(h);
              if (u.how === "call") got.get(w).push({ ...u, exported: { id: w.id, name: w.name } });
              continue;
            }
            const m = h.parentPath;
            if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== h.node || memberName(m.node) !== w.name) continue;
            got.get(w).push({ ...useOf(m), exported: { id: w.id, name: w.name } });
          }
        }
      }
    });
    for (const w of asked) {
      imports.push(w);
      const uses = got.get(w);
      const calls = uses.filter((u) => u.how === "call");
      for (const u of calls.slice(0, PER_CALLEE)) row(u, w.callee, w.depth + 1, calls.length);
      const refs = uses.filter((u) => u.how === "ref");
      for (const u of refs.slice(0, 2)) row(u, w.callee, w.depth + 1, refs.length);
    }
  }
  rows.sort((a, b) => a.depth - b.depth);
  return { rows, imports };
}
const MODPOW_NAME = /^(?:bn|bi|big|n|_)?_?(?:mod_?pow(?:_?int)?|pow(?:er)?_?mod|mod_?exp|exp_?mod|powm)$/i;
function modPowEntries(ast) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (fn, label) => {
    if (fn.start == null || fn.end == null || seen.has(fn.start) || fn.params.length < 1 || fn.params.length > 4) return;
    const body = fn.body;
    if (!libExports.isBlockStatement(body) || body.start == null) return;
    seen.add(fn.start);
    out.push({ label, kind: "named", what: "modpow", bodyStart: body.start + 1, start: fn.start, end: fn.end });
  };
  const keyName2 = (k, computed) => !computed && libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : null;
  const published = (name, value) => {
    if (!MODPOW_NAME.test(name)) return;
    if (value.isFunction()) {
      add(value.node, "函数 " + name);
      return;
    }
    if (!value.isIdentifier()) return;
    const b = value.scope.getBinding(value.node.name);
    const d = b?.path;
    if (!b || !d || !b.constant) return;
    if (d.isFunctionDeclaration()) add(d.node, "函数 " + value.node.name + "（对外叫 " + name + "）");
    else if (d.isVariableDeclarator()) {
      const init2 = d.get("init");
      if (!Array.isArray(init2) && init2.isFunction()) add(init2.node, "函数 " + value.node.name + "（对外叫 " + name + "）");
    }
  };
  traverse$3(ast, {
    FunctionDeclaration(p) {
      if (p.node.id && MODPOW_NAME.test(p.node.id.name)) add(p.node, "函数 " + p.node.id.name);
    },
    VariableDeclarator(p) {
      if (libExports.isIdentifier(p.node.id)) {
        const init2 = p.get("init");
        if (!Array.isArray(init2) && init2.node) published(p.node.id.name, init2);
      }
    },
    AssignmentExpression(p) {
      const l = p.node.left;
      const name = libExports.isMemberExpression(l) ? keyName2(l.property, l.computed) : libExports.isIdentifier(l) ? l.name : null;
      if (name) published(name, p.get("right"));
    },
    ObjectProperty(p) {
      const name = keyName2(p.node.key, p.node.computed);
      if (name) published(name, p.get("value"));
    },
    ObjectMethod(p) {
      const name = keyName2(p.node.key, p.node.computed);
      if (name && MODPOW_NAME.test(name)) add(p.node, "函数 " + name);
    },
    ClassMethod(p) {
      const name = keyName2(p.node.key, p.node.computed);
      if (name && MODPOW_NAME.test(name)) add(p.node, "函数 " + name);
    }
  });
  return out.sort((a, b) => a.start - b.start);
}
const big = (hex) => /^[0-9a-f]+$/i.test(hex) ? BigInt("0x" + hex) : null;
function modPow(base, exp, mod) {
  if (mod <= 1n) return 0n;
  let r = 1n, b = base % mod, e = exp;
  while (e > 0n) {
    if (e & 1n) r = r * b % mod;
    e >>= 1n;
    if (e > 0n) b = b * b % mod;
  }
  return r;
}
const toBytes = (x, len) => {
  const h = x.toString(16).padStart(len * 2, "0");
  return hexBytes(h.length % 2 ? "0" + h : h) ?? new Uint8Array(0);
};
const xor = (a, b) => a.map((x, i) => x ^ b[i]);
function mgf1(hash, seed, len) {
  const out = new Uint8Array(len);
  let at = 0;
  for (let c = 0; at < len; c++) {
    const block = new Uint8Array(seed.length + 4);
    block.set(seed);
    block.set([c >>> 24, c >>> 16 & 255, c >>> 8 & 255, c & 255], seed.length);
    const h = hash(block);
    out.set(h.subarray(0, Math.min(h.length, len - at)), at);
    at += h.length;
  }
  return out;
}
const DIGEST_INFO = [
  ["MD5", "3020300c06082a864886f70d020505000410"],
  ["SHA-1", "3021300906052b0e03021a05000414"],
  ["SHA-224", "302d300d06096086480165030402040500041c"],
  ["SHA-256", "3031300d060960864801650304020105000420"],
  ["SHA-384", "3041300d060960864801650304020205000430"],
  ["SHA-512", "3051300d060960864801650304020305000440"]
];
const readable$1 = (b) => {
  if (!b.length) return null;
  const s = utf8Text(b);
  return s !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(s) ? s : null;
};
function splitPadding(base, k) {
  const em = toBytes(base, k);
  if (em.length === k && em[0] === 0) {
    for (const [name, hash, size] of [["SHA-1", sha1, 20], ["SHA-256", sha256, 32]]) {
      if (k < 2 * size + 2) continue;
      const maskedSeed = em.subarray(1, 1 + size), maskedDb = em.subarray(1 + size);
      const seed = xor(maskedSeed, mgf1(hash, maskedDb, size));
      const db = xor(maskedDb, mgf1(hash, seed, maskedDb.length));
      if (hexOf$1(db.subarray(0, size)) !== hexOf$1(hash(new Uint8Array(0)))) continue;
      let i = size;
      while (i < db.length && db[i] === 0) i++;
      if (i < db.length && db[i] === 1) return { padding: { kind: "oaep", hash: name }, body: db.subarray(i + 1) };
    }
  }
  if (em.length === k && em[0] === 0 && em[1] === 2) {
    const z = em.indexOf(0, 2);
    if (z >= 10) return { padding: { kind: "pkcs1-enc", random: z - 2 }, body: em.subarray(z + 1) };
  }
  if (em.length === k && em[0] === 0 && em[1] === 1) {
    let i = 2;
    while (i < em.length && em[i] === 255) i++;
    if (i >= 10 && em[i] === 0) {
      const body = em.subarray(i + 1);
      const h = hexOf$1(body);
      const d = DIGEST_INFO.find(([, pre]) => h.startsWith(pre));
      return { padding: { kind: "pkcs1-sig", fill: i - 2, digest: d ? d[0] : null }, body: d ? body.subarray(d[1].length / 2) : body };
    }
  }
  const raw = toBytes(base, 0);
  if (readable$1(raw) !== null && raw.length >= 1) return { padding: { kind: "none" }, body: raw };
  return { padding: { kind: "unknown" }, body: em };
}
function valueInts(value) {
  const out = [];
  const v = value.trim();
  if (v.length < 16) return out;
  if (/^[0-9a-f]+$/i.test(v)) out.push({ x: BigInt("0x" + v), output: "十六进制" });
  const b = base64Bytes(v);
  if (b && b.length >= 8 && !/^[0-9a-f]+$/i.test(v)) out.push({ x: BigInt("0x" + (hexOf$1(b) || "0")), output: "Base64" });
  return out;
}
function matchModPow(value, calls, maxMs = 1500) {
  const ints = valueInts(value);
  if (!ints.length) return null;
  const began = Date.now();
  for (const c of calls) {
    const out = big(c.ret);
    if (out === null) continue;
    const hit = ints.find((i) => i.x === out);
    if (!hit) continue;
    const nums = c.nums.map((n) => ({ name: n.name, x: big(n.hex) })).filter((n) => n.x !== null);
    for (const n of nums) {
      if (n.x <= out || n.x < 1n << 255n) continue;
      const rest = nums.filter((m) => m !== n && m.x < n.x);
      for (const b of rest) for (const e of rest) {
        if (b === e || e.x < 2n) continue;
        if (Date.now() - began > maxMs) return null;
        if (modPow(b.x, e.x, n.x) !== out) continue;
        const bits = n.x.toString(2).length;
        const k = bits + 7 >> 3;
        const sp = splitPadding(b.x, k);
        let body = sp.body, reversed = false;
        if (sp.padding.kind !== "unknown" && sp.padding.kind !== "pkcs1-sig" && readable$1(body) === null) {
          const r = body.slice().reverse();
          if (readable$1(r) !== null) {
            body = r;
            reversed = true;
          }
        }
        return { id: c.id, bits, n: n.x.toString(16), e: e.x.toString(16), names: { base: b.name, e: e.name, n: n.name }, output: hit.output, padding: sp.padding, text: sp.padding.kind === "unknown" ? null : readable$1(body), hex: hexOf$1(body), reversed };
      }
    }
  }
  return null;
}
function modInverse(a, m) {
  let [r0, r1] = [(a % m + m) % m, m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return r0 === 1n ? (s0 % m + m) % m : null;
}
function decryptByModPow(value, calls, maxMs = 1500) {
  const ints = valueInts(value);
  if (!ints.length) return null;
  const began = Date.now();
  const late = () => Date.now() - began > maxMs;
  for (const { x: c, output } of ints) {
    const cBits = c.toString(2).length;
    const parts = [];
    for (const call of calls) {
      const out = big(call.ret);
      if (out === null) continue;
      const nums = call.nums.map((n) => big(n.hex)).filter((n) => n !== null);
      for (const n of new Set(nums)) {
        if (n <= out || n < 1n << 127n) continue;
        const nBits = n.toString(2).length;
        const whole = n > c && nBits - cBits <= 16;
        const half = n < c && Math.abs(nBits * 2 - cBits) <= 24;
        if (!whole && !half) continue;
        for (const e of new Set(nums)) {
          if (e === n || e < 2n || e >= n) continue;
          if (late()) return null;
          if (modPow(c % n, e, n) !== out) continue;
          if (whole) {
            const k = nBits + 7 >> 3;
            const sp = splitPadding(out, k);
            if (sp.padding.kind === "unknown") continue;
            return { ids: [call.id], bits: nBits, crt: false, input: output, padding: sp.padding, text: readable$1(sp.body), hex: hexOf$1(sp.body) };
          }
          if (!parts.some((x) => x.p === n)) parts.push({ id: call.id, p: n, m: out });
          break;
        }
      }
    }
    for (const a of parts) for (const b of parts) {
      if (a === b || a.p <= b.p) continue;
      const n = a.p * b.p;
      if (n <= c) continue;
      const nBits = n.toString(2).length;
      if (nBits - cBits > 16) continue;
      const qInv = modInverse(b.p, a.p);
      if (qInv === null) continue;
      const h = ((a.m - b.m) * qInv % a.p + a.p) % a.p;
      const m = b.m + h * b.p;
      const sp = splitPadding(m, nBits + 7 >> 3);
      if (sp.padding.kind === "unknown") continue;
      return { ids: [a.id, b.id].sort((x, y) => x - y), bits: nBits, crt: true, input: output, padding: sp.padding, text: readable$1(sp.body), hex: hexOf$1(sp.body) };
    }
  }
  return null;
}
function modulusSpot(code, nHex) {
  const n = nHex.toLowerCase().replace(/^0+/, "");
  if (n.length < 64) return null;
  const lower = code.length <= 8e6 ? code.toLowerCase() : "";
  const at = lower ? lower.indexOf(n) : -1;
  if (at >= 0) return { start: at, end: at + n.length, how: "hex" };
  const re = /[A-Za-z0-9+/_-]{64,}={0,2}/g;
  const want = n.length % 2 ? "0" + n : n;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    let text = m[0], end = m.index + m[0].length;
    for (let k = 0; k < 64; k++) {
      const gap = /^(?:(?:\\n|\\r|\s)+|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/_-]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
      re.lastIndex = end;
    }
    const body = text.replace(/=+$/, "");
    const b = base64Bytes(body.length % 4 === 1 ? body.slice(0, -1) : body);
    if (b && hexOf$1(b).includes(want)) return { start: m.index, end, how: "der" };
  }
  return null;
}
function tlv(b, at) {
  if (at + 2 > b.length) return null;
  const tag = b[at];
  let len = b[at + 1], p = at + 2;
  if (len & 128) {
    const n = len & 127;
    if (n < 1 || n > 4 || p + n > b.length) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[p + i];
    p += n;
  }
  if (p + len > b.length) return null;
  return { tag, start: p, end: p + len };
}
function children(b, t) {
  const out = [];
  for (let at = t.start; at < t.end; ) {
    const c = tlv(b, at);
    if (!c || c.end > t.end || out.length > 16) return null;
    out.push(c);
    at = c.end;
  }
  return out;
}
const intOf = (b, t) => t.end > t.start ? BigInt("0x" + hexOf$1(b.subarray(t.start, t.end))) : 0n;
function rsaAlg(b, t) {
  const k = t.tag === 48 ? children(b, t) : null;
  return !!k?.length && k[0].tag === 6 && hexOf$1(b.subarray(k[0].start, k[0].end)).startsWith("2a864886f70d0101");
}
function keyOfDer(b) {
  const top = tlv(b, 0);
  if (!top || top.tag !== 48) return null;
  const k = children(b, top);
  if (!k) return null;
  const done = (kind, format, n, e, d) => {
    const bits = n.toString(2).length;
    if (bits < 256 || bits > 8192 || e < 3n || e >= n || d !== void 0 && (d < 2n || d >= n)) return null;
    return { kind, format, bits, n, e, ...d !== void 0 ? { d } : {} };
  };
  if (k.length >= 9 && k.slice(0, 9).every((x) => x.tag === 2)) return done("private", "PKCS#1", intOf(b, k[1]), intOf(b, k[2]), intOf(b, k[3]));
  if (k.length === 2 && k[0].tag === 2 && k[1].tag === 2) return done("public", "PKCS#1", intOf(b, k[0]), intOf(b, k[1]));
  if (k.length >= 3 && k[0].tag === 2 && k[2].tag === 4 && rsaAlg(b, k[1])) {
    const inner = keyOfDer(b.subarray(k[2].start, k[2].end));
    return inner?.kind === "private" ? { ...inner, format: "PKCS#8" } : null;
  }
  if (k.length === 2 && k[1].tag === 3 && rsaAlg(b, k[0]) && b[k[1].start] === 0) {
    const inner = keyOfDer(b.subarray(k[1].start + 1, k[1].end));
    return inner?.kind === "public" ? { ...inner, format: "SPKI" } : null;
  }
  return null;
}
function keyBodies(text) {
  const out = [];
  const s = text.replace(/\\[nrt]/g, "\n");
  const pem = /-----BEGIN[^-\n]*-----([\s\S]*?)-----END[^-\n]*-----/g;
  let any = false;
  for (let m = pem.exec(s); m && out.length < 8; m = pem.exec(s)) {
    any = true;
    const body2 = m[1].replace(/^[A-Za-z-]+:.*$/gm, "").replace(/[\s"'`]/g, "");
    const der2 = base64Bytes(body2);
    if (der2) out.push({ der: der2, armored: true });
  }
  if (any) return out;
  const body = s.replace(/[\s"'`]/g, "");
  if (body.length < 100 || body.length > 4e4) return out;
  if (/^[0-9a-fA-F]+$/.test(body)) {
    const der2 = hexBytes(body);
    if (der2) out.push({ der: der2, armored: false });
  }
  const der = base64Bytes(body);
  if (der) out.push({ der, armored: false });
  return out;
}
function parseRsaKey(text) {
  if (text.length > 6e4) return null;
  for (const c of keyBodies(text)) {
    const k = keyOfDer(c.der);
    if (k) return { ...k, armored: c.armored };
  }
  return null;
}
const readable = (b) => {
  if (!b.length) return null;
  const s = utf8Text(b);
  return s !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(s) ? s : null;
};
function cipherInts(s, n, k) {
  const v = s.trim().replace(/\s+/g, "");
  const out = [];
  if (/^[0-9a-fA-F]+$/.test(v) && v.length <= 2 * k && v.length >= 2 * (k - 8)) {
    const x = BigInt("0x" + v);
    if (x > 1n && x < n) out.push({ x, input: "十六进制" });
  }
  const b = base64Bytes(v);
  if (b && b.length <= k && b.length >= k - 8) {
    const x = BigInt("0x" + (hexOf$1(b) || "0"));
    if (x > 1n && x < n) out.push({ x, input: "Base64" });
  }
  return out;
}
function rsaDecryptWithKeys(keys, ciphers, maxMs = 2e3) {
  const began = Date.now();
  let weak = null;
  const seen = /* @__PURE__ */ new Set();
  for (let ki = 0; ki < keys.length && ki < 40; ki++) {
    const key = parseRsaKey(keys[ki]);
    if (!key) continue;
    const id = key.n.toString(36) + ":" + (key.d ?? key.e).toString(36);
    if (seen.has(id)) continue;
    seen.add(id);
    const k = key.bits + 7 >> 3;
    for (let ci = 0; ci < ciphers.length && ci < 40; ci++) {
      for (const c of cipherInts(ciphers[ci], key.n, k)) {
        if (Date.now() - began > maxMs) return weak;
        const sp = splitPadding(modPow(c.x, key.d ?? key.e, key.n), k);
        if (sp.padding.kind === "unknown") continue;
        const text = readable(sp.body);
        const strong = sp.padding.kind === "oaep" || sp.padding.kind === "none" || sp.padding.kind === "pkcs1-sig" && sp.padding.fill >= 8 || sp.padding.kind === "pkcs1-enc" && text !== null && sp.body.length >= 8;
        const hit = { keyIndex: ki, cipherIndex: ci, key: { kind: key.kind, format: key.format, bits: key.bits, armored: key.armored }, input: c.input, padding: sp.padding, text, hex: hexOf$1(sp.body), strong };
        if (strong) return hit;
        weak ??= hit;
      }
    }
  }
  return weak;
}
function rsaKeySpots(code, max = 8) {
  const out = [];
  const b64Re = /M[A-Za-z0-9+/]{60,}={0,2}/g;
  for (let m = b64Re.exec(code); m && out.length < max; m = b64Re.exec(code)) {
    let text = m[0], end = m.index + m[0].length;
    for (let k = 0; k < 120; k++) {
      const gap = /^(?:\\[nrt]|\s|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
    }
    b64Re.lastIndex = end;
    if (text.length < 120) continue;
    const key = parseRsaKey(text);
    if (key) out.push({ start: m.index, end, text, kind: key.kind, format: key.format, bits: key.bits });
  }
  return out;
}
const traverse = typeof _traverse$1 === "function" ? _traverse$1 : _traverse$1.default;
const AST_KEEP = 10;
const AST_KEEP_CHARS = 3e6;
const AST_PATHS_KEEP_CHARS = 15e5;
const asts = /* @__PURE__ */ new Map();
function astKey(code) {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = Math.imul(h, 31) + code.charCodeAt(i) | 0;
  return code.length + ":" + h + ":" + code.slice(0, 48) + code.slice(-48);
}
function astsChars() {
  let total = 0;
  for (const v of asts.values()) total += v.chars;
  return total;
}
function astOf(code) {
  const key = astKey(code);
  const hit = asts.get(key);
  if (hit) {
    asts.delete(key);
    asts.set(key, hit);
    return hit.ast;
  }
  const ast = parseCode(code);
  asts.set(key, { ast, chars: code.length });
  let total = astsChars();
  while (asts.size > 1 && (asts.size > AST_KEEP || total > AST_KEEP_CHARS)) {
    const oldest = asts.keys().next().value;
    total -= asts.get(oldest).chars;
    asts.delete(oldest);
  }
  return ast;
}
function astOnce(code) {
  return asts.get(astKey(code))?.ast ?? parseCode(code);
}
function afterJob() {
  if (astsChars() <= AST_PATHS_KEEP_CHARS) return;
  try {
    traverse.cache.clear();
  } catch {
  }
  writersOf = /* @__PURE__ */ new WeakMap();
}
let writersOf = /* @__PURE__ */ new WeakMap();
function writersIn(code, field, header, cookie) {
  const ast = astOf(code);
  let m = writersOf.get(ast);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    writersOf.set(ast, m);
  }
  const k = (header ? "h" : "") + (cookie ? "c" : "") + ":" + field;
  let ws = m.get(k);
  if (!ws) {
    ws = findFieldWriters(ast, code, field, header, cookie);
    if (m.size >= 16) m.delete(m.keys().next().value);
    m.set(k, ws);
  }
  return ws;
}
function variantsOf(findings) {
  const out = [];
  for (const fs of findings) for (const k of variantsFromFindings(fs)) if (!out.some((x) => x.name === k.name && (x.changes ?? []).join() === (k.changes ?? []).join())) out.push(k);
  return out;
}
function runLocalJob(j) {
  try {
    return runJob(j);
  } finally {
    afterJob();
  }
}
function runJob(j) {
  switch (j.job) {
    case "sites": {
      const ast = astOf(j.code);
      const sites = withText(decryptSites(ast, j.kind), j.code);
      let literals = [];
      if (sites.length) {
        try {
          literals = secretLiterals(ast, nearRanges(ast, sites.slice(0, 8)), "");
        } catch {
          literals = [];
        }
      }
      return { sites, literals };
    }
    case "rsa-match":
      return matchModPow(j.value, j.calls, j.maxMs);
    case "rsa-decrypt-calls":
      return decryptByModPow(j.value, j.calls, j.maxMs);
    case "rsa-key-spot":
      return modulusSpot(j.code, j.n);
    case "module-at":
      return moduleAt(astOf(j.code), j.offsets);
    case "call-chain":
      return j.offset !== void 0 ? callerChain(astOf(j.code), j.code, { offset: j.offset }) : callerChain(astOnce(j.code), j.code, { imports: j.imports ?? [] });
    case "fn-ranges": {
      const ast = astOf(j.code);
      return j.ranges.map((r) => fnRangeAt(ast, r.start, r.end));
    }
    case "cipher":
      return searchCipher(j.value, j.sources, { maxMs: j.maxMs });
    case "crypto": {
      const ast = astOf(j.code);
      const cands = [];
      for (const c of hashCandidates(ast)) {
        if (!c.fn || cands.length >= 24) continue;
        const r = fnRangeAt(ast, c.fn.start, c.fn.end);
        if (r) cands.push({ label: c.label, algo: c.algo, at: c.at, fn: r });
      }
      return { findings: detectCryptoConstants(ast), cands };
    }
    case "salts": {
      const ast = astOf(j.code);
      const offs = [...j.offsets, ...callOffsets(ast, new RegExp(j.hashCall, "i"), 60)];
      return secretLiterals(ast, moduleRanges(ast, offs), "").filter((s) => s.near && typeof s.text === "string" && s.text.length <= 128);
    }
    case "digest": {
      const r = recomputeDigest(j.value, j.atoms, variantsOf(j.findings), { maxMs: j.maxMs });
      const m = r.match;
      return {
        match: m ? {
          kindName: m.kind.name,
          ...m.kind.changes ? { changes: m.kind.changes } : {},
          hmac: !!m.hmacKey,
          text: formulaText(m),
          values: formulaValues(m),
          atoms: [...m.parts.filter((p) => !("sep" in p)), ...m.inner?.tail ? [m.inner.tail] : [], ...m.hmacKey ? [m.hmacKey] : []]
        } : null,
        kinds: r.kinds,
        tried: r.tried,
        ms: r.ms,
        timedOut: r.timedOut
      };
    }
    case "decrypt-cands":
      return decryptCandidates(astOf(j.code));
    case "outside-refs":
      return outsideRefsFor(astOf(j.code), j.code, j.items);
    case "decode-only":
      return decodeOnly(j.value);
    case "export-plan":
      return planFunctionExport(j.code, j.at);
    case "crypto-entries": {
      const ast = astOnce(j.code);
      return [...cryptoEntries(ast), ...modPowEntries(ast).map((e) => ({ ...e, kind: "helper" }))].sort((a, b) => a.start - b.start);
    }
    case "match-calls":
      return matchCalls(j.value, j.calls, { extra: variantsOf(j.findings), maxMs: j.maxMs, slice: j.slice });
    case "trace-fns":
      return traceFns(astOf(j.code), j.at);
    case "computed-writes":
      return computedHeaderWrites(astOnce(j.code));
    case "fn-params":
      return paramsAt(astOf(j.code), j.offsets);
    case "explain-text":
      return explainText(j.text, j.atoms);
    case "field-writers":
      return writersIn(j.code, j.field, j.header, j.cookie);
    case "relate-writers":
      return relateAcrossScripts(j.scripts.map((x) => ({ label: x.label, url: x.url, ast: astOf(x.code), stack: x.stack, writers: writersIn(x.code, j.field, j.header, j.cookie) })));
    case "uuid-sources":
      return uuidSources(astOf(j.code), j.code, j.offsets);
    case "uuid-named":
      return uuidGensNamed(astOnce(j.code), j.code, j.names);
    case "sm2-keys":
      return sm2KeySpots(j.code);
    case "sm2-key-uses":
      return sm2KeyUses(astOf(j.code), j.code, j.starts);
    case "sm2-match": {
      const c = parseSm2Cipher(j.value);
      return c ? verifySm2(c, j.inputs) : null;
    }
    case "rsa-key-decrypt":
      return rsaDecryptWithKeys(j.keys, j.ciphers, j.maxMs);
    case "rsa-key-spots":
      return rsaKeySpots(j.code);
    case "vm-interpreters":
      return detectInterpreters(astOnce(j.code)).slice(0, 12).map((v) => ({
        fnName: v.fnName,
        fn: v.fn && typeof v.fn.start === "number" && typeof v.fn.end === "number" ? { start: v.fn.start, end: v.fn.end } : null,
        loop: { start: v.loop.start ?? 0, end: v.loop.end ?? 0 },
        dispatch: v.dispatch,
        confidence: v.confidence,
        handlers: v.handlers.length,
        programLength: v.programLength ?? null
      }));
  }
}
function nodeCipher(h) {
  const mode = h.mode === null ? "" : h.mode.toLowerCase();
  if (h.algo === "AES") return { name: "aes-" + h.keyBits + "-" + mode, key: "KEY" };
  if (h.algo === "SM4") return h.mode === "GCM" ? null : { name: "sm4-" + mode, key: "KEY" };
  if (h.algo === "DES" || h.algo === "3DES") {
    if (h.mode === "CTR" || h.mode === "GCM") return null;
    const two = h.algo === "3DES" && h.keyBits === 128;
    return { name: (two ? "des-ede" : "des-ede3") + (h.mode === "ECB" ? "" : "-" + mode), key: h.algo === "DES" ? "Buffer.concat([KEY, KEY, KEY])" : "KEY" };
  }
  return null;
}
function nodeDecryptCode(h, where) {
  const name = "decrypt-response.js";
  const bs = h.algo === "AES" || h.algo === "SM4" ? 16 : 8;
  const L = [];
  L.push("// OB-Recover 导出：返回内容解密（" + cipherName(h) + "）");
  L.push("// 来源：" + where.replace(/[\r\n]+/g, " "));
  for (const d of describeHit(h)) L.push("// " + d.replace(/[\r\n]+/g, " "));
  L.push("// 用法：node " + name + " <存着密文的文件>      或      require('./" + name + "').decrypt(密文字符串)");
  L.push("'use strict';");
  L.push("const crypto = require('crypto');");
  if (h.compressed) L.push("const zlib = require('zlib');");
  L.push("");
  const decode = h.input === "二进制" ? "(Buffer.isBuffer(body) ? body : body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(String(body), 'latin1'))" : "Buffer.from(String(body).trim()" + (h.input === "Base64" ? ".replace(/-/g, '+').replace(/_/g, '/'), 'base64')" : ", 'hex')");
  const strip = (pad) => pad === "PKCS7" || pad === "ANSI X.923" || pad === "ISO 10126" ? ["  out = out.subarray(0, out.length - out[out.length - 1]); // 去掉填充：最后一个字节是填充的长度"] : pad === "Zero" ? ["  let end = out.length;", "  while (end > 0 && out[end - 1] === 0) end--; // 去掉末尾补的 0", "  out = out.subarray(0, end);"] : [];
  const tail = h.compressed ? ["  out = zlib." + (h.compressed === "gzip" ? "gunzipSync" : "inflateSync") + "(out); // 明文还压缩过一层（" + h.compressed + "）"] : [];
  if (h.algo === "RC4") {
    L.push("const KEY = Buffer.from(" + JSON.stringify(hexOf$1(h.key.bytes)) + ", 'hex');");
    L.push("");
    L.push("function decrypt(body) {");
    L.push("  const data = " + decode + ";");
    L.push("  // RC4（新版 OpenSSL 默认关着，这里直接写出来）");
    L.push("  const s = Array.from({ length: 256 }, (_, i) => i);");
    L.push("  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + KEY[i % KEY.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }");
    L.push("  const out = Buffer.alloc(data.length);");
    L.push("  for (let n = 0, i = 0, j = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[n] = data[n] ^ s[(s[i] + s[j]) & 255]; }");
    L.push("  return out.toString('utf8');");
    L.push("}");
  } else {
    const nc = nodeCipher(h);
    if (!nc) return { name, text: "", unsupported: "Node 自带的 crypto 里没有 " + cipherName(h) + " 这个组合，没法写成只用自带模块的文件；算法、密钥、IV 见上面的说明" };
    if (h.derived) {
      L.push("const PASSPHRASE = " + JSON.stringify(h.key.source.text ?? "") + ";");
      L.push("/** CryptoJS 把密钥写成字符串时的派生方法（与 openssl enc 相同）：MD5，1 轮 */");
      L.push("function evpBytesToKey(pass, salt, keyLen, ivLen) {");
      L.push("  let all = Buffer.alloc(0), last = Buffer.alloc(0);");
      L.push("  while (all.length < keyLen + ivLen) { last = crypto.createHash('md5').update(Buffer.concat([last, pass, salt])).digest(); all = Buffer.concat([all, last]); }");
      L.push("  return { key: all.subarray(0, keyLen), iv: all.subarray(keyLen, keyLen + ivLen) };");
      L.push("}");
    } else {
      L.push("const KEY = Buffer.from(" + JSON.stringify(hexOf$1(h.key.bytes)) + ", 'hex');");
      if (h.iv) L.push("const IV = Buffer.from(" + JSON.stringify(hexOf$1(h.iv.bytes)) + ", 'hex');");
    }
    L.push("");
    L.push("function decrypt(body) {");
    L.push("  let data = " + decode + ";");
    let iv = "null";
    if (h.derived) {
      L.push('  // 开头 8 个字节是 "Salted__"，接着 8 个字节是盐，后面才是密文');
      L.push("  const d = evpBytesToKey(Buffer.from(PASSPHRASE, 'utf8'), data.subarray(8, 16), " + h.keyBits / 8 + ", " + bs + ");");
      L.push("  const KEY = d.key;");
      L.push("  data = data.subarray(16);");
      iv = h.mode === "ECB" ? "null" : "d.iv";
    } else if (h.mode === "GCM") {
      if (h.ivRule === "prefix") {
        const n = h.inputBytes - h.plain.length - 16;
        L.push("  const iv = data.subarray(0, " + n + "); // IV 带在密文开头");
        L.push("  data = data.subarray(" + n + ");");
        iv = "iv";
      } else iv = "IV";
    } else if (h.mode !== "ECB") {
      if (h.iv) iv = "IV";
      else if (h.ivRule === "zero") iv = "Buffer.alloc(" + bs + ")";
      else if (h.ivRule === "key") iv = "KEY.subarray(0, " + bs + ")";
      else if (h.ivRule === "prefix") {
        L.push("  const iv = data.subarray(0, " + bs + "); // IV 带在密文开头");
        L.push("  data = data.subarray(" + bs + ");");
        iv = "iv";
      } else {
        L.push("  // IV 没找到：CBC 从第二个分组起与 IV 无关，这里用全 0 的 IV 解，再丢掉开头的 " + bs + " 个字节");
        iv = "Buffer.alloc(" + bs + ")";
      }
    }
    if (h.mode === "GCM") {
      L.push("  const dec = crypto.createDecipheriv(" + JSON.stringify(nc.name) + ", KEY, " + iv + ");");
      L.push("  dec.setAuthTag(data.subarray(data.length - 16)); // 最后 16 个字节是认证标签");
      L.push("  let out = Buffer.concat([dec.update(data.subarray(0, data.length - 16)), dec.final()]);");
    } else {
      L.push("  const dec = crypto.createDecipheriv(" + JSON.stringify(nc.name) + ", " + nc.key + ", " + iv + ");");
      const auto = h.padding === "PKCS7" && (h.mode === "ECB" || h.mode === "CBC");
      if (!auto) L.push("  dec.setAutoPadding(false);");
      L.push("  let out = Buffer.concat([dec.update(data), dec.final()]);");
      if (!auto) L.push(...strip(h.padding));
      if (h.ivUnknown) L.push("  out = out.subarray(" + bs + ");");
    }
    L.push(...tail);
    L.push("  return out.toString('utf8');");
    L.push("}");
  }
  L.push("");
  L.push("module.exports = { decrypt };");
  L.push("if (require.main === module) {");
  L.push("  const file = process.argv[2];");
  L.push("  if (!file) { console.error('用法：node " + name + " <存着密文的文件>'); process.exit(1); }");
  L.push("  console.log(decrypt(require('fs').readFileSync(file" + (h.input === "二进制" ? "" : ", 'utf8'") + ")));");
  L.push("}");
  return { name, text: L.join("\n") + "\n" };
}
const MAX_QUEUE = 64;
const QUEUE_FULL = `分析队列已满（上限 ${MAX_QUEUE}），该脚本未分析`;
const TIMEOUT_MS = 10 * 60 * 1e3;
const g = globalThis;
function sourceVersion(source) {
  let h1 = 2166136261;
  let h2 = 2654435769;
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c + i, 2246822507) >>> 0;
  }
  return `${source.length.toString(16)}-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
function jobKey(job) {
  return `${job.scriptId}\0${job.scriptUrl || ""}\0${job.source}`;
}
class DecoderAnalysisClient {
  worker = null;
  hooks;
  nextId = 1;
  queue = [];
  inflight = null;
  /** scriptId + scriptUrl + source 内容 → 已完成结果（含分析失败），用于去重 */
  cache = /* @__PURE__ */ new Map();
  /** 正在排队或正在执行的任务 key */
  active = /* @__PURE__ */ new Set();
  history = [];
  disposed = false;
  workerBroken = false;
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.timeoutMs = hooks.timeoutMs ?? TIMEOUT_MS;
  }
  /** 挂死检测阈值；生产固定为 TIMEOUT_MS，测试可注入更短的值 */
  timeoutMs;
  /**
   * 分析一个脚本。同一 scriptId 重复调用复用同一结果（force=true 时重新分析）。
   * 永远不 reject：结果与错误都通过 resolve 返回，调用方按显式分支处理。
   */
  analyze(job, opts = {}) {
    if (this.disposed) return Promise.resolve({ kind: "error", error: "分析客户端已关闭" });
    const key = jobKey(job);
    if (!opts.force && this.active.has(key)) {
      if (opts.priority) this.prioritize(job.scriptId, true);
      return this.attachToActive(key);
    }
    if (!opts.force) {
      const hit = this.cache.get(key);
      if (hit && hit.kind === "result") return Promise.resolve(hit);
      if (hit && hit.kind === "error") this.cache.delete(key);
    }
    if (this.workerBroken) {
      return Promise.resolve({ kind: "error", error: "分析 Worker 不可用" });
    }
    if (this.queue.length + (this.inflight ? 1 : 0) >= MAX_QUEUE) {
      let evict = -1;
      if (opts.priority) {
        for (let i = this.queue.length - 1; i >= 0; i--) if (!this.queue[i].priority) {
          evict = i;
          break;
        }
      }
      if (evict < 0) return Promise.resolve({ kind: "error", error: QUEUE_FULL });
      const [out] = this.queue.splice(evict, 1);
      out.done = true;
      out.info.status = "canceled";
      out.info.finishedAt = Date.now();
      out.info.elapsedMs = 0;
      out.info.error = QUEUE_FULL + "（让位给选中的脚本）";
      this.active.delete(out.key);
      this.publish(out, true);
      out.resolve({ kind: "error", error: out.info.error });
    }
    return new Promise((resolve) => {
      const id = this.nextId++;
      const p = {
        id,
        key,
        job,
        info: {
          requestId: id,
          scriptId: job.scriptId,
          sourceVersion: sourceVersion(job.source),
          scriptUrl: job.scriptUrl,
          status: "queued",
          queuedAt: Date.now()
        },
        resolve,
        timer: 0,
        done: false,
        ...opts.priority ? { priority: true } : {}
      };
      if (opts.priority) {
        this.preemptInflight();
        this.queue.unshift(p);
      } else this.queue.push(p);
      this.active.add(key);
      this.publish(p, true);
      this.pump();
    });
  }
  /**
   * 2026-11-30 用户：「每次都要等 Decoder 跑完吗」。把还在排队的这个脚本移到队首（不打断正在执行的任务，不改变其他任务的相对顺序）。
   * 用于面板里选中的脚本、断点停在的脚本。返回 true：已在队首或已移过去；false：不在队列里（已完成、正在执行或从未提交）。
   */
  prioritize(scriptId, preempt = false) {
    const i = this.queue.findIndex((p2) => p2.job.scriptId === scriptId);
    if (i < 0) return false;
    const [p] = this.queue.splice(i, 1);
    p.priority = true;
    if (preempt) this.preemptInflight();
    this.queue.unshift(p);
    if (preempt) this.pump();
    return true;
  }
  /** 同一 scriptId+源码的并发调用合并到队列里已存在的那一项上 */
  attachToActive(key) {
    const inQueue = this.queue.find((p) => p.key === key);
    if (inQueue) {
      return new Promise((resolve) => {
        const orig = inQueue.resolve;
        inQueue.resolve = (o) => {
          orig(o);
          resolve(o);
        };
      });
    }
    return new Promise((resolve) => {
      const wait = () => {
        if (this.disposed) {
          resolve({ kind: "error", error: "分析客户端已关闭" });
          return;
        }
        const hit = this.cache.get(key);
        if (hit) {
          resolve(hit);
          return;
        }
        if (!this.active.has(key)) {
          resolve({ kind: "error", error: "分析任务已结束但没有结果" });
          return;
        }
        g.setTimeout(wait, 100);
      };
      wait();
    });
  }
  /** 串行推进队列：并发上限为 1 */
  pump() {
    if (this.disposed || this.inflight) return;
    const next = this.queue.shift();
    if (!next) return;
    const w = this.ensureWorker();
    if (!w) {
      this.finish(next, { kind: "error", error: "分析 Worker 不可用" });
      return;
    }
    this.inflight = next;
    next.info.status = "running";
    next.info.startedAt = Date.now();
    this.publish(next);
    next.timer = g.setTimeout(() => {
      this.breakWorker("分析超时");
      this.finish(next, { kind: "error", error: `分析超时（超过 ${this.timeoutMs} ms 无响应）` });
    }, this.timeoutMs);
    try {
      w.postMessage({ id: next.id, source: next.job.source, scriptId: next.job.scriptId, scriptUrl: next.job.scriptUrl });
    } catch (e) {
      this.breakWorker("postMessage 失败");
      this.finish(next, { kind: "error", error: `向 Worker 发送任务失败：${e?.message ?? e}` });
    }
  }
  ensureWorker() {
    if (this.worker) return this.worker;
    if (this.workerBroken) return null;
    try {
      const w = this.hooks.createWorker ? this.hooks.createWorker() : new Worker(new URL(
        /* @vite-ignore */
        "/assets/decoder-analysis.worker-DT22-QYe.js",
        import.meta.url
      ), { type: "module" });
      w.onmessage = (ev) => {
        if (this.worker !== w) return;
        this.onWorkerMessage(ev.data);
      };
      w.onerror = (ev) => {
        if (this.worker !== w) return;
        this.handleWorkerFailure(w, "Worker 错误：" + (ev?.message ?? "unknown"));
      };
      w.onmessageerror = (ev) => {
        if (this.worker !== w) return;
        this.handleWorkerFailure(w, "Worker 消息无法反序列化");
      };
      this.worker = w;
      return w;
    } catch (e) {
      this.workerBroken = true;
      this.hooks.onWorkerUnavailable?.(String(e?.message ?? e));
      return null;
    }
  }
  onWorkerMessage(data) {
    const cur = this.inflight;
    if (!cur || !data || data.id !== cur.id) return;
    if (data.ok && data.result) this.finish(cur, { kind: "result", result: data.result });
    else this.finish(cur, { kind: "error", error: String(data.error ?? "Worker 未返回结果") });
  }
  finish(p, outcome) {
    if (p.done) return;
    p.done = true;
    if (p.timer) g.clearTimeout(p.timer);
    if (this.inflight === p) this.inflight = null;
    this.active.delete(p.key);
    this.cache.set(p.key, outcome);
    p.info.status = outcome.kind === "result" && outcome.result.analyzed !== false ? "succeeded" : "failed";
    p.info.finishedAt = Date.now();
    p.info.elapsedMs = p.info.startedAt ? p.info.finishedAt - p.info.startedAt : 0;
    if (outcome.kind === "error") p.info.error = outcome.error;
    if (outcome.kind === "result" && outcome.result.analyzed === false) {
      p.info.error = outcome.result.error;
    }
    this.publish(p, true);
    p.resolve(outcome);
    this.pump();
  }
  /** 当前 Worker 已死亡：只结束该 Worker 的在飞任务，队列继续用新 Worker */
  handleWorkerFailure(w, reason) {
    if (this.worker !== w) return;
    this.worker = null;
    try {
      w.terminate();
    } catch {
    }
    this.hooks.onWorkerUnavailable?.(reason);
    const cur = this.inflight;
    if (cur) this.finish(cur, { kind: "error", error: reason });
    else this.pump();
  }
  publish(p, final = false) {
    const snapshot = { ...p.info };
    try {
      this.hooks.onTaskUpdate?.(snapshot);
    } catch {
    }
    if (final) {
      this.history.push(snapshot);
      if (this.history.length > 64) this.history.shift();
    }
  }
  /** Worker 崩溃：丢弃它，后续任务重建一个新的 */
  breakWorker(reason) {
    const w = this.worker;
    if (w) {
      this.worker = null;
      try {
        w.terminate();
      } catch {
      }
    }
    if (this.queue.length > MAX_QUEUE) this.queue.length = MAX_QUEUE;
    this.hooks.onWorkerUnavailable?.(reason);
  }
  drainQueueAsFailed(reason, status = "failed") {
    const rest = this.queue;
    this.queue = [];
    for (const p of rest) {
      if (p.done) continue;
      p.done = true;
      p.info.status = status;
      p.info.finishedAt = Date.now();
      p.info.elapsedMs = 0;
      p.info.error = reason;
      this.active.delete(p.key);
      this.cache.set(p.key, { kind: "error", error: reason });
      this.publish(p, true);
      p.resolve({ kind: "error", error: reason });
    }
  }
  /**
   * 取消全部任务（页面刷新重置、面板关闭）。
   * 在飞行与排队的任务全部以显式错误结束；清空去重缓存，因为旧脚本已过期。
   */
  cancelAll(reason) {
    if (this.inflight) {
      const cur = this.inflight;
      this.inflight = null;
      cur.done = true;
      this.active.delete(cur.key);
      if (cur.timer) g.clearTimeout(cur.timer);
      cur.info.status = "canceled";
      cur.info.finishedAt = Date.now();
      cur.info.elapsedMs = cur.info.startedAt ? cur.info.finishedAt - cur.info.startedAt : 0;
      cur.info.error = reason;
      this.publish(cur, true);
      cur.resolve({ kind: "error", error: reason });
    }
    this.drainQueueAsFailed(reason, "canceled");
    this.cache.clear();
    const w = this.worker;
    if (w) {
      this.worker = null;
      try {
        w.terminate();
      } catch {
      }
    }
    this.workerBroken = false;
  }
  dispose() {
    this.disposed = true;
    this.cancelAll("面板已关闭");
  }
  /** 只读任务快照：供面板/A/C 关联请求、源码版本、状态与耗时 */
  taskSnapshot() {
    return {
      queued: this.queue.map((p) => ({ ...p.info })),
      inflight: this.inflight ? { ...this.inflight.info } : null,
      recent: this.history.slice(-20)
    };
  }
  /** 只读观测：队列状态，供测试与进度显示使用 */
  /**
   * 打断正在分析的普通任务：结束当前 Worker（迟到的回复被忽略），任务回到队首（随后的优先任务排在它前面），重新分析时从头开始。
   * 正在分析的是优先任务时不打断
   */
  preemptInflight() {
    const cur = this.inflight;
    if (!cur || cur.priority || cur.done) return;
    if (cur.timer) g.clearTimeout(cur.timer);
    cur.timer = 0;
    this.inflight = null;
    const w = this.worker;
    this.worker = null;
    try {
      w?.terminate();
    } catch {
    }
    cur.info.status = "queued";
    delete cur.info.startedAt;
    this.queue.unshift(cur);
    this.publish(cur);
  }
  /** 这个脚本正在 Worker 里分析 */
  isRunning(scriptId) {
    return !!this.inflight && this.inflight.job.scriptId === scriptId;
  }
  /** 队列还能收几个普通任务 */
  room() {
    return Math.max(0, MAX_QUEUE - this.queue.length - (this.inflight ? 1 : 0));
  }
  stats() {
    return { queued: this.queue.length, inflight: this.inflight !== null, cached: this.cache.size, workerBroken: this.workerBroken };
  }
}
const discoveredScripts = /* @__PURE__ */ new Map();
const allCandidates = [];
const candidateScript = /* @__PURE__ */ new WeakMap();
const latestAnalysisTask = /* @__PURE__ */ new Map();
const analysisClient = new DecoderAnalysisClient({
  onWorkerUnavailable: (reason) => {
    rtLog("error", `分析 Worker 不可用：${reason}`);
  },
  onTaskUpdate: (task) => {
    const prev = latestAnalysisTask.get(task.scriptId);
    if (!prev || task.requestId >= prev.requestId) latestAnalysisTask.set(task.scriptId, task);
    if (task.status !== "queued" && task.status !== "running" && overflowWaiting.size) scheduleOverflowPump();
  }
});
const overflowWaiting = /* @__PURE__ */ new Map();
const anonSourceFirst = /* @__PURE__ */ new Map();
let anonDuplicates = 0;
let overflowTimer = 0;
function scheduleOverflowPump() {
  if (overflowTimer) return;
  overflowTimer = window.setTimeout(() => {
    overflowTimer = 0;
    for (const [id, s] of Array.from(overflowWaiting)) {
      if (analysisClient.room() <= 0) break;
      overflowWaiting.delete(id);
      if (discoveredScripts.get(id) !== s || s.analyzed) continue;
      s.analysisError = void 0;
      void analyzeAndMerge(s, false);
    }
  }, 0);
}
function bringAnalysisToFront(scriptId) {
  if (analysisClient.prioritize(scriptId, true) || analysisClient.isRunning(scriptId)) return true;
  const d = discoveredScripts.get(scriptId);
  if (!d || d.analyzed || !d.source) return false;
  overflowWaiting.delete(scriptId);
  d.analysisError = void 0;
  void analyzeAndMerge(d, false, true);
  return true;
}
const fileHistory = new FileHistory();
const scripts = [];
let activeScript = null;
async function getCacheKey() {
  return new Promise((resolve) => {
    chrome.devtools.inspectedWindow.eval("location.origin", (result, exInfo) => {
      resolve("ob_recover_scripts_" + (exInfo?.isException ? "unknown" : result || "unknown"));
    });
  });
}
let userPicked = false;
let rtPausedScriptId = null;
const pauseTrail = [];
async function lastPickKey() {
  return (await getCacheKey()).replace("ob_recover_scripts_", "ob_recover_last_pick_");
}
async function rememberPick(url) {
  try {
    await chrome.storage.local.set({ [await lastPickKey()]: { url, ts: Date.now() } });
  } catch {
  }
}
async function lastPickedUrl() {
  try {
    const key = await lastPickKey();
    const v = (await chrome.storage.local.get(key))[key];
    return v && typeof v.url === "string" ? v.url : null;
  } catch {
    return null;
  }
}
const HUGE_LINE_CHARS = 2e4;
function longestLine(text) {
  let max = 0;
  let from = 0;
  for (; ; ) {
    const i = text.indexOf("\n", from);
    const end = i < 0 ? text.length : i;
    if (end - from > max) max = end - from;
    if (i < 0) return max;
    from = i + 1;
  }
}
const DEFER_SELECT_BYTES = 5e5;
let pickSeq = 0;
function pickScript(script, li) {
  userPicked = true;
  if (script.url) void rememberPick(script.url);
  selectScriptSoon(script, li);
}
function selectScriptSoon(script, li) {
  if (script.size <= DEFER_SELECT_BYTES) {
    ++pickSeq;
    selectScript(script, li);
    return;
  }
  const seq = ++pickSeq;
  for (const el of scriptListEl.children) el.classList.toggle("active", el === li);
  codeOriginal.textContent = "正在加载 " + shortUrl(script.url) + "（" + formatBytes(script.size) + "）…";
  codeRecovered.textContent = typeof script.recovered === "string" ? "正在加载…" : "";
  setStatus("正在加载 " + shortUrl(script.url) + " …");
  requestAnimationFrame(() => setTimeout(() => {
    if (seq === pickSeq) selectScript(script, li);
  }, 0));
}
async function restoreLastPick(script, li) {
  if (userPicked || activeScript === script) return;
  const url = await lastPickedUrl();
  if (url && url === script.url && !userPicked && scripts.includes(script)) {
    selectScriptSoon(script, li);
    setStatus("已选中这个网站上次分析的文件：" + shortUrl(url));
  }
}
const CACHE_MAX_RECOVERED_CHARS = 1e6;
const CACHE_MAX_TRANSFORMS = 5e3;
let saveCacheTimer = null;
function saveScriptsToCache() {
  if (saveCacheTimer !== null) return Promise.resolve();
  return new Promise((resolve) => {
    saveCacheTimer = window.setTimeout(() => {
      saveCacheTimer = null;
      saveScriptsToCacheNow().catch(() => {
      }).finally(resolve);
    }, 1e3);
  });
}
async function saveScriptsToCacheNow() {
  const epoch = pageLoadId;
  const key = await getCacheKey();
  if (epoch !== pageLoadId || !documentIdentity) return;
  const data = scripts.filter((s) => !!s.url).map((s) => {
    const small = (s.recovered ?? "").length <= CACHE_MAX_RECOVERED_CHARS && (s.transforms?.length ?? 0) <= CACHE_MAX_TRANSFORMS;
    return {
      url: s.url,
      source: s.source,
      size: s.size,
      recovered: small ? s.recovered ?? null : null,
      transforms: small ? s.transforms || null : null,
      stats: small ? s.stats || null : null
    };
  });
  await chrome.storage.local.set({
    [key]: {
      scripts: data,
      timeOrigin: documentIdentity.timeOrigin,
      tabId: inspectedTabId,
      lastSelectedUrl: activeScript?.url || null,
      ts: Date.now()
    }
  });
}
async function loadScriptsFromCache() {
  const epoch = pageLoadId;
  const key = await getCacheKey();
  const result = await chrome.storage.local.get(key);
  const cached = result[key];
  if (epoch !== pageLoadId || scripts.length || !documentIdentity || cached?.timeOrigin !== documentIdentity.timeOrigin || cached.tabId !== inspectedTabId) return false;
  const arr = Array.isArray(cached) ? cached : cached.scripts;
  if (!arr || arr.length === 0) return false;
  if (cached.ts && Date.now() - cached.ts > 7 * 24 * 60 * 60 * 1e3) return false;
  for (const item of arr) {
    const s = {
      url: item.url,
      source: item.source,
      size: item.size || item.source?.length || 0,
      recovered: item.recovered ?? void 0,
      transforms: item.transforms || void 0,
      stats: item.stats || void 0
    };
    scripts.push(s);
    const li = document.createElement("li");
    li.innerHTML = `<span class="script-name">${esc(shortUrl(s.url))}</span><span class="script-size">${formatBytes(s.size)}</span>`;
    li.title = s.url;
    li.addEventListener("click", () => pickScript(s, li));
    scriptListEl.appendChild(li);
  }
  scriptCountEl.textContent = String(scripts.length);
  const lastUrl = await lastPickedUrl() || cached.lastSelectedUrl;
  if (epoch !== pageLoadId || userPicked) return false;
  let target = scripts[0];
  if (lastUrl) {
    const found = scripts.find((s) => s.url === lastUrl);
    if (found) target = found;
  }
  const allLi = scriptListEl.querySelectorAll("li");
  let targetLi;
  allLi.forEach((li) => {
    if (li.title === target.url) targetLi = li;
  });
  selectScript(target, targetLi);
  setStatus(`缓存加载: ${scripts.length} 个脚本`);
  return true;
}
const scriptListEl = document.getElementById("script-list");
const scriptCountEl = document.getElementById("script-count");
const scriptSearchEl = document.getElementById("script-search");
const scriptEmptyEl = document.createElement("div");
scriptEmptyEl.className = "script-empty";
scriptEmptyEl.textContent = "没有匹配的文件";
scriptEmptyEl.hidden = true;
scriptListEl.after(scriptEmptyEl);
const showHistory = mountHistory(scriptListEl, shortUrl);
function scriptMatches(li, words) {
  const hay = ((li.title || "") + " " + (li.textContent || "")).toLowerCase();
  return words.every((w) => hay.includes(w));
}
function applyScriptFilter() {
  const words = (scriptSearchEl?.value ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = Array.from(scriptListEl.children);
  let shown = 0;
  for (const li of items) {
    const ok = words.length === 0 || scriptMatches(li, words);
    li.classList.toggle("search-hidden", !ok);
    if (ok) shown++;
  }
  scriptCountEl.textContent = words.length ? shown + "/" + items.length : String(items.length);
  const past = showHistory(fileHistory.files(), words);
  scriptEmptyEl.hidden = !words.length || shown + past > 0;
}
scriptSearchEl?.addEventListener("input", applyScriptFilter);
new MutationObserver(() => applyScriptFilter()).observe(scriptListEl, { childList: true });
const btnRecover = document.getElementById("btn-recover");
const btnCopyOriginal = document.getElementById("btn-copy-original");
const btnCopyRecovered = document.getElementById("btn-copy-recovered");
const statusEl = document.getElementById("status");
const codeOriginal = document.getElementById("code-original");
const codeRecovered = document.getElementById("code-recovered");
codeRecovered.addEventListener("click", (e) => {
  const el = e.target?.closest?.(".tk-long");
  if (!el || e.button !== 0) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  el.classList.toggle("open");
});
const statsOriginal = document.getElementById("stats-original");
const statsRecovered = document.getElementById("stats-recovered");
const transformCountEl = document.getElementById("transform-count");
const transformListEl = document.getElementById("transform-list");
const sandboxEl = document.createElement("iframe");
sandboxEl.style.display = "none";
sandboxEl.src = "sandbox.html";
document.body.appendChild(sandboxEl);
let sandboxReady = false;
let sandboxReadyResolve = () => {
};
const sandboxReadyP = new Promise((r) => {
  sandboxReadyResolve = r;
});
window.addEventListener("message", (e) => {
  if (e.data && e.data.type === "sandbox-ready" && e.source === sandboxEl.contentWindow) {
    sandboxReady = true;
    sandboxReadyResolve();
    setStatus("就绪");
  }
});
let documentIdentity = null;
let navGate = Promise.resolve();
let lastNavUrl = null;
const navPending = [];
const navLog = [];
function readDocumentIdentity() {
  return new Promise((resolve) => {
    try {
      chrome.devtools.inspectedWindow.eval("JSON.stringify([performance.timeOrigin, location.href])", (value, exInfo) => {
        if (exInfo || typeof value !== "string") {
          resolve(null);
          return;
        }
        try {
          const [timeOrigin, href] = JSON.parse(value);
          resolve(typeof timeOrigin === "number" && typeof href === "string" ? { timeOrigin, href } : null);
        } catch {
          resolve(null);
        }
      });
    } catch {
      resolve(null);
    }
  });
}
function resetForNewDocument() {
  pageLoadId = randomId();
  ++pickSeq;
  pauseTrail.length = 0;
  clearSemanticEvidence();
  scripts.length = 0;
  activeScript = null;
  userPicked = false;
  scriptListEl.innerHTML = "";
  scriptCountEl.textContent = "0";
  applyScriptFilter();
  codeOriginal.textContent = "";
  codeRecovered.textContent = "";
  setStatus("页面已刷新，等待脚本...");
}
function getFileContent(entry) {
  return new Promise((resolve) => {
    try {
      entry.getContent((body, encoding) => resolve(sourceText(body, encoding)));
    } catch {
      resolve(null);
    }
  });
}
function readFileContent(entry, url, epoch, requestBody) {
  if (epoch !== pageLoadId || scripts.some((s) => s.url === url)) return;
  const file = fileHistory.note(url);
  void (requestBody ?? getFileContent(entry)).then(async (source) => {
    if (!source) return;
    await navGate;
    if (epoch !== pageLoadId) {
      if (requestBody && fileHistory.late(file, source)) applyScriptFilter();
    } else if (!scripts.some((s) => s.url === url)) addScript(url, source);
  });
}
function collectCurrentResources() {
  const epoch = pageLoadId;
  inspectedWindow.getResources?.((resources) => {
    void navGate.then(() => {
      if (epoch !== pageLoadId) return;
      for (const r of resources ?? []) {
        if (scriptResource(r.url, r.type)) readFileContent(r, r.url, epoch);
      }
    });
  });
}
if (chrome.devtools?.network) {
  navGate = readDocumentIdentity().then((id) => {
    documentIdentity = id;
  });
  chrome.devtools.network.onRequestFinished.addListener((request) => {
    recordWireRequest(request);
    const url = request.request.url;
    const mime = request.response?.content?.mimeType || "";
    const isJS = mime.includes("javascript") || mime.includes("ecmascript") || scriptResource(url);
    if (!isJS) return;
    const body = getFileContent(request);
    navGate.then(() => {
      if (documentIdentity && Date.parse(request.startedDateTime) + 1 < documentIdentity.timeOrigin) return;
      readFileContent(request, url, pageLoadId, body);
    });
  });
  chrome.devtools.network.onNavigated.addListener((url) => {
    navPending.push(url);
    navGate = navGate.then(async () => {
      navPending.shift();
      let now = await readDocumentIdentity();
      for (const ms of [25, 100]) {
        if (now) break;
        await new Promise((r) => setTimeout(r, ms));
        now = await readDocumentIdentity();
      }
      const recorded = documentIdentity;
      const previousUrl = lastNavUrl ?? recorded?.href;
      const noHash = (u) => u.split("#")[0];
      const hashOnly = lastNavUrl !== null && lastNavUrl !== url && noHash(lastNavUrl) === noHash(url);
      lastNavUrl = url;
      const hrefReported = !!now && (now.href === url || navPending.includes(now.href));
      const same2 = !!now && !!recorded && hrefReported && now.timeOrigin === recorded.timeOrigin || hashOnly && !!now && (!recorded || now.timeOrigin === recorded.timeOrigin);
      navLog.push({ at: Date.now(), url, read: now, recorded, decision: same2 ? "same-document" : "new-document" });
      if (navLog.length > 20) navLog.shift();
      if (same2) {
        documentIdentity = now;
        setStatus("同一文档内的地址变化（pushState 或 hash），脚本列表保留");
        return;
      }
      fileHistory.archive(previousUrl, url, scripts);
      documentIdentity = now && noHash(now.href) === noHash(url) ? now : null;
      resetForNewDocument();
      collectCurrentResources();
    });
  });
}
function addScript(url, source, dynamicId, labelText) {
  const script = { url, source, size: source.length, ...dynamicId ? { scriptId: dynamicId } : {} };
  scripts.push(script);
  scriptCountEl.textContent = String(scripts.length);
  const li = document.createElement("li");
  const label = labelText ?? (url ? shortUrl(url) : "VM" + (dynamicId ?? "?") + "（动态执行）");
  li.innerHTML = `<span class="script-name">${esc(label)}</span><span class="script-size">${formatBytes(source.length)}</span>`;
  li.title = url || label;
  li.__obScript = script;
  li.addEventListener("click", () => pickScript(script, li));
  scriptListEl.appendChild(li);
  if (scripts.length === 1) selectScriptSoon(script, li);
  if (rtPausedScriptId && activeScript !== script) {
    const d = discoveredScripts.get(rtPausedScriptId);
    if (d && d.url === url && d.source === source) {
      userPicked = true;
      selectScriptSoon(script, li);
    }
  }
  if (url) void restoreLastPick(script, li);
  setStatus(`捕获: ${url ? shortUrl(url) : "动态执行的脚本"}`);
  saveScriptsToCache();
  return script;
}
function ensureDynamicListed(d, paused = false) {
  if (d.url || typeof d.source !== "string" || !paused && d.source.length < 200) return null;
  const hit = scripts.find((s) => !s.url && s.source === d.source);
  if (hit) return hit;
  return addScript("", d.source, d.scriptId);
}
function pausedScriptListed(scriptId) {
  const d = discoveredScripts.get(scriptId);
  if (!d || typeof d.source !== "string") return null;
  if (!d.url) return ensureDynamicListed(d, true);
  const hit = scripts.find((s) => s.url === d.url && s.source === d.source);
  if (hit) return hit;
  const inline = (d.startLine ?? 0) > 0 || (d.startColumn ?? 0) > 0;
  const sc = addScript(d.url, d.source, void 0, shortUrl(d.url) + (inline ? "（内联脚本，第 " + ((d.startLine ?? 0) + 1) + " 行起）" : "（运行时）"));
  if (inline) {
    sc.startLine = d.startLine ?? 0;
    sc.startColumn = d.startColumn ?? 0;
  }
  return sc;
}
function selectPausedScript(scriptId) {
  const sc = pausedScriptListed(scriptId);
  if (sc) userPicked = true;
  if (!sc || activeScript === sc) return;
  const d = discoveredScripts.get(scriptId);
  rtLog("info", d && !d.url ? "断点停在动态执行的脚本 VM" + scriptId + " 里：已加进文件列表并选中" : "断点停在 " + shortUrl(sc.url) + " 里：已选中它，解码值应用到它的右栏");
  selectScriptSoon(sc, scriptLi(sc));
}
function restoreIfCaptured(script) {
  if (activeScript !== script || typeof script.recovered === "string" || applying) return;
  const r = resolveSelectedRuntimeScript(script);
  if (r.kind !== "ok") return;
  const id = r.runtime.scriptId;
  if (!allCaptures().some((c) => c.scriptId === id && c.captureStatus === "success")) return;
  void applyVerified(script).then(() => {
    if (typeof script.recovered === "string") rtLog("info", "这个脚本已有断点处取得的解码值：右栏已自动生成");
  }).catch(() => void 0);
}
function selectScript(script, li) {
  activeScript = script;
  pauseScrolled.clear();
  setTimeout(() => vmPanel?.refresh(), 0);
  prioritizeActiveAnalysis();
  saveScriptsToCache();
  setTimeout(tryDecodeWithoutPause, 0);
  for (const el of scriptListEl.children) {
    el.classList.remove("active");
  }
  if (li) li.classList.add("active");
  if (!script._formatted) {
    const renderRaw = () => {
      renderCodeWithLineNumbers(codeOriginal, script.source, { key: script.url + "|orig-raw", origins: lineStartOffsets(script.source) });
      statsOriginal.textContent = formatBytes(script.size);
      applyPauseMark(script, true);
    };
    if (longestLine(script.source) > HUGE_LINE_CHARS) {
      codeOriginal.textContent = "正在格式化原始代码…（压缩过的代码，一行很长，格式化完成后显示）";
      statsOriginal.textContent = formatBytes(script.size) + "（格式化中）";
      setTimeout(() => {
        if (activeScript === script && !script._formatted) renderRaw();
      }, 15e3);
    } else renderRaw();
  }
  if (script._formatted) {
    renderCodeWithLineNumbers(codeOriginal, script._formatted, { key: script.url + "|orig", origins: script._formattedOrigins ?? null });
    statsOriginal.textContent = `${formatBytes(script._formatted.length)} (已格式化)`;
    applyPauseMark(script, true);
  } else {
    formatOriginal(script);
  }
  if (typeof script.recovered === "string") {
    renderRestoredView(script);
  } else {
    codeRecovered.textContent = '点击 "还原" 按钮处理该脚本';
    statsRecovered.textContent = "";
    transformCountEl.textContent = "0";
    reportAll = [];
    reportView = [];
    reportWindowKey = "";
    transformListEl.innerHTML = "";
    btnCopyRecovered.disabled = true;
    setTimeout(() => restoreIfCaptured(script), 0);
  }
  btnRecover.disabled = false;
  btnCopyOriginal.disabled = false;
}
const btnClearSite = document.getElementById("btn-clear-site-cache");
const clearSiteMsg = document.getElementById("clear-site-cache-msg");
const CLEAR_SITE_LABEL = "清理这个网站的缓存";
let clearSiteArmed = null;
async function clearSiteCache() {
  fileHistory.clear();
  applyScriptFilter();
  const keys = [await getCacheKey(), await lastPickKey(), await loadStoreKey()];
  await chrome.storage.local.remove(keys);
  loadStore = null;
  const origin = keys[0].replace("ob_recover_scripts_", "");
  clearSemanticEvidence();
  evalEvidenceByUrl.clear();
  manualPanel?.clearRecords();
  clearViewCache();
  for (const s of scripts) {
    s.recovered = void 0;
    s.transforms = void 0;
    s.stats = void 0;
    for (const k of ["_recoveredOrigins", "_semanticRenames", "_conditionTexts", "_cryptoConstants", "_fixedBindings"]) delete s[k];
  }
  userPicked = false;
  manualPanel?.rerun();
  if (activeScript) selectScript(activeScript);
  rtLog("info", "已清理 " + origin + " 的插件缓存");
  return "已清理 " + origin + " 的插件缓存：保存的脚本与还原结果、上次选中的文件，以及这次取得的解码值、断点值和请求证据。页面当前加载的脚本仍在列表里，正在按当前页面重新生成（停在断点上时重新分析这一处断点）。";
}
btnClearSite?.addEventListener("click", async () => {
  if (!clearSiteArmed) {
    btnClearSite.textContent = "再点一次确认清理";
    clearSiteArmed = setTimeout(() => {
      clearSiteArmed = null;
      btnClearSite.textContent = CLEAR_SITE_LABEL;
    }, 4e3);
    return;
  }
  clearTimeout(clearSiteArmed);
  clearSiteArmed = null;
  btnClearSite.textContent = CLEAR_SITE_LABEL;
  btnClearSite.disabled = true;
  try {
    const msg = await clearSiteCache();
    if (clearSiteMsg) {
      clearSiteMsg.textContent = msg;
      clearSiteMsg.hidden = false;
    }
  } catch (e) {
    if (clearSiteMsg) {
      clearSiteMsg.textContent = "清理失败：" + String(e && e.message ? e.message : e);
      clearSiteMsg.hidden = false;
    }
  } finally {
    btnClearSite.disabled = false;
  }
});
void navGate.then(async () => {
  const epoch = pageLoadId;
  try {
    if (!scripts.length) await loadScriptsFromCache();
  } catch {
  }
  if (epoch === pageLoadId) collectCurrentResources();
});
async function runtimeForView(script) {
  const live = currentValidationScripts();
  const matches = live.filter((s) => s.url === script.url && s.source === script.source);
  if (matches.length !== 1) {
    return {
      script: { scriptId: "(无运行时脚本)", url: script.url, source: script.source },
      dry: null,
      note: matches.length === 0 ? "没有对应的运行时脚本（URL 与源码都相同），视图只含静态化简" : `有 ${matches.length} 个 URL 与源码都相同的运行时脚本，无法唯一确定，视图只含静态化简`
    };
  }
  const report = validateCaptures(allCaptures(), live);
  return { script: matches[0], dry: await dryRunReplacements(report, live), note: "" };
}
let viewSeq = 0;
const viewSeqOf = /* @__PURE__ */ new WeakMap();
const READABLE_KEY = "ob_recover_readable_names";
const readableBox = document.getElementById("opt-readable-names");
if (readableBox) readableBox.checked = localStorage.getItem(READABLE_KEY) !== "0";
function readableNamesOn() {
  return readableBox ? readableBox.checked : true;
}
readableBox?.addEventListener("change", () => {
  localStorage.setItem(READABLE_KEY, readableBox.checked ? "1" : "0");
  if (activeScript && typeof activeScript.recovered === "string") void refreshRestoredView(activeScript).catch((e) => rtLog("warn", "切换可读名字后重算失败：" + String(e?.message ?? e)));
});
const viewLog = [];
const VIEW_CACHE_MAX_BYTES = 192 * 1024 * 1024;
const VIEW_CACHE_MAX_ENTRIES = 32;
const viewCache = /* @__PURE__ */ new Map();
let viewCacheBytes = 0;
const viewCacheStats = { hits: 0, misses: 0, skipped: 0 };
function viewBytes(v) {
  return v.code.length * 2 + (v.lineOrigins?.length ?? 0) * 8 + (v.posMap?.byteLength ?? 0) + (v.posExtend?.byteLength ?? 0) + (v.changes?.length ?? 0) * 300;
}
function fnv32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(16).padStart(8, "0");
}
async function viewCacheKey(params) {
  const self = params.script.scriptId;
  const own = params.dryRunResult ? params.dryRunResult.candidates.filter((c) => c.scriptId === self) : [];
  const norm = { ...params, script: { ...params.script, scriptId: own.length ? self : "" }, dryRunResult: own };
  let plain = true;
  const replacer = function(k, v) {
    const raw = this[k];
    if (raw === void 0) {
      if (Array.isArray(this)) plain = false;
    } else if (typeof raw === "number" && !Number.isFinite(raw)) plain = false;
    else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const p = Object.getPrototypeOf(raw);
      if (p !== Object.prototype && p !== null) plain = false;
    }
    return v;
  };
  const parts = {};
  const pieces = [];
  try {
    for (const k of Object.keys(norm)) {
      const s = JSON.stringify(norm[k], replacer) ?? "undefined";
      pieces.push(JSON.stringify(k) + ":" + s);
      parts[k] = s.length > 2e5 ? "len " + s.length : fnv32(s);
    }
  } catch {
    return null;
  }
  if (!plain) return null;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("{" + pieces.join(",") + "}"));
  return { key: Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join(""), parts };
}
function viewCacheGet(key, scriptId) {
  const e = viewCache.get(key);
  if (!e) return null;
  viewCache.delete(key);
  viewCache.set(key, e);
  return e.view.scriptId === scriptId ? e.view : { ...e.view, scriptId };
}
function viewCachePut(key, view) {
  const bytes = viewBytes(view);
  if (bytes > VIEW_CACHE_MAX_BYTES / 2) return;
  const old = viewCache.get(key);
  if (old) {
    viewCacheBytes -= old.bytes;
    viewCache.delete(key);
  }
  viewCache.set(key, { view, bytes });
  viewCacheBytes += bytes;
  for (const [k, e] of viewCache) {
    if (viewCacheBytes <= VIEW_CACHE_MAX_BYTES && viewCache.size <= VIEW_CACHE_MAX_ENTRIES) break;
    if (k === key) continue;
    viewCache.delete(k);
    viewCacheBytes -= e.bytes;
  }
}
function clearViewCache() {
  viewCache.clear();
  viewCacheBytes = 0;
}
const viewInFlight = /* @__PURE__ */ new Map();
function refreshRestoredView(script, rt, pool = false) {
  const p = refreshRestoredViewRun(script, rt, pool);
  viewInFlight.set(script, p);
  const done = () => {
    if (viewInFlight.get(script) === p) viewInFlight.delete(script);
  };
  p.then(done, done);
  return p;
}
async function refreshRestoredViewRun(script, rt, pool = false) {
  const seq = ++viewSeq;
  viewSeqOf.set(script, seq);
  const logEntry = { seq, url: script.url, t0: Date.now(), plan: semanticPlanFor(script.url).length };
  viewLog.push(logEntry);
  if (viewLog.length > 60) viewLog.shift();
  try {
    const r = await refreshRestoredViewInner(script, seq, rt, pool);
    logEntry.t1 = Date.now();
    logEntry.committed = r.committed;
    logEntry.renames = r.view.semanticRenames?.length ?? 0;
    return r;
  } catch (e) {
    logEntry.t1 = Date.now();
    logEntry.error = String(e && e.message ? e.message : e).slice(0, 200);
    throw e;
  }
}
async function refreshRestoredViewInner(script, seq, rt, pool = false) {
  const runtime = rt ?? await runtimeForView(script);
  const fixedUsed = fixedValuesFor(script);
  const params = { script: runtime.script, dryRunResult: runtime.dry, evalEvidence: evalEvidenceByUrl.get(script.url) ?? [], semanticPlan: semanticPlanFor(script.url), fixedValues: fixedUsed, fixedGlobals: fixedGlobalsFor(script), readableNames: readableNamesOn(), observedFields: observedFieldsFor(script.url), cryptoVectors: cryptoVectorsFor(script) };
  const cacheKey = await viewCacheKey(params).catch(() => null);
  const logEntry = viewLog.find((x) => x.seq === seq);
  if (logEntry && cacheKey) {
    logEntry.key = cacheKey.key.slice(0, 12);
    logEntry.parts = cacheKey.parts;
  }
  const cached = cacheKey ? viewCacheGet(cacheKey.key, runtime.script.scriptId) : null;
  if (cacheKey) viewCacheStats[cached ? "hits" : "misses"]++;
  else viewCacheStats.skipped++;
  let view;
  if (cached) {
    view = cached;
    if (logEntry) logEntry.reused = true;
    rtLog("info", "还原视图与之前生成的那一次参数完全相同，直接用：" + shortUrl(script.url));
  } else if (pool) {
    const tPool = performance.now();
    try {
      view = await restoreViewInPool(params, script.source.length);
      rtLog("info", "还原视图已在后台生成：" + shortUrl(script.url) + "（" + Math.round(performance.now() - tPool) + " ms）");
    } catch (err) {
      rtLog("info", "还原视图改在沙箱页里生成（" + String(err?.message ?? err) + "）：" + shortUrl(script.url));
      view = await callSandbox("restore-view", params);
    }
  } else view = await callSandbox("restore-view", params);
  if (cacheKey && !cached) viewCachePut(cacheKey.key, view);
  if (viewSeqOf.get(script) !== seq) {
    if (pool) rtLog("info", "还原视图没有采用（这个脚本又发起了一次生成）：" + shortUrl(script.url));
    return { view, rt: runtime, committed: false };
  }
  script.recovered = view.code;
  if (view.posMap) restoredPosOf.set(script, view.posMap);
  if (view.posExtend) restoredExtendOf.set(script, view.posExtend);
  decodedSpansOf.set(script, runtime.dry ? runtime.dry.candidates.filter((c) => c.scriptId === runtime.script.scriptId).map((c) => ({ start: c.start, end: c.end, text: c.replacement })) : []);
  script._recoveredOrigins = view.lineOrigins;
  script._semanticRenames = view.semanticRenames ?? [];
  script._conditionTexts = view.conditionTexts ?? {};
  script._cryptoConstants = view.cryptoConstants ?? [];
  script._fixedBindings = view.fixedBindings ?? [];
  const usedAt = new Set(fixedUsed.map((f) => f.declStart));
  if (fixedValuesFor(script).some((f) => !usedAt.has(f.declStart))) scheduleSemanticRefresh(script.url);
  script.transforms = view.changes;
  script._interpreters = view.interpreters ?? [];
  if (activeScript === script) vmPanel?.refresh();
  script.stats = {
    runtime: view.runtime.applied.length,
    static: view.changes.length - view.runtime.applied.length,
    note: runtime.note,
    excludedRules: view.excludedRules,
    dispatchRejections: view.dispatchRejections,
    objectRejections: view.objectRejections,
    provenObjects: view.provenObjects
  };
  saveScriptsToCache();
  if (activeScript === script) renderRestoredView(script);
  if (view.hashCandidates?.length) void checkHashVectorsSoon(script, view.hashCandidates);
  return { view, rt: runtime, committed: true };
}
const cryptoVectorsBy = /* @__PURE__ */ new Map();
const hashCheckBusy = /* @__PURE__ */ new Set();
const cvKey = (s) => s.url + ":" + s.source.length;
function cryptoVectorsFor(s) {
  return cryptoVectorsBy.get(cvKey(s)) ?? [];
}
async function checkHashVectorsSoon(script, cands) {
  const key = cvKey(script);
  const todo = cands.filter((c) => !cryptoVectorsFor(script).some((h) => h.at === c.at && h.label === c.label));
  if (!manualPanel || todo.length === 0 || hashCheckBusy.has(key)) return;
  hashCheckBusy.add(key);
  try {
    const items = todo.map((c) => ({ ...c, name: c.expression ? null : /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(script.source.slice(c.at, c.at + 200))?.[0] ?? null }));
    const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === script.url && d.source === script.source);
    const res = await manualPanel.checkHashVectors({ url: script.url, source: script.source, scriptId: live?.scriptId ?? script.scriptId }, items);
    const fresh = res.filter((r) => r.reason !== "pending");
    if (fresh.length === 0) return;
    cryptoVectorsBy.set(key, [...cryptoVectorsFor(script), ...fresh]);
    for (const r of fresh) rtLog(r.result === "different" ? "warn" : "info", "摘要核对：" + r.label + '("abc") ' + (r.result === "standard" ? "与标准 " + r.algo + " 相同" : r.result === "different" ? "= " + r.got + "，与标准 " + r.algo + " 不同" : "没做成：" + r.reason));
    void refreshRestoredView(script);
  } finally {
    hashCheckBusy.delete(key);
  }
}
function renderRestoredView(script) {
  const st = script.stats ?? {};
  renderCodeWithLineNumbers(codeRecovered, script.recovered, { key: script.url + "|rec", origins: script._recoveredOrigins ?? null });
  markSandboxValues(script);
  decorateInline();
  statsRecovered.textContent = typeof st.runtime === "number" ? `${formatBytes(script.recovered.length)} | 运行时替换 ${st.runtime} 处 · 静态化简 ${st.static} 处` : `${formatBytes(script.recovered.length)} | ${script.transforms?.length || 0} 次转换`;
  statsRecovered.title = st.excludedRules ? "未纳入视图的规则：\n" + st.excludedRules.map((r) => `${r.rule}：${r.reason}`).join("\n") + (st.note ? "\n\n" + st.note : "") : "";
  if (st.dispatchRejections?.length) {
    const reasons = st.dispatchRejections.map((r) => `L${r.line}:${r.column} ${r.message}（${r.code}）`);
    statsRecovered.title += "\n\n保留原结构的调度循环：\n" + reasons.join("\n");
  }
  if (st.provenObjects?.length) {
    const first = st.provenObjects[0];
    statsRecovered.title += "\n\n已证明只读并替换的对象映射：" + st.provenObjects.map((p) => `${p.object}（L${p.line}）`).join("、") + "\n前提：" + first.assumptions.join("；");
  }
  if (st.objectRejections?.length) {
    const reasons = st.objectRejections.map((r) => `L${r.line}:${r.column} ${r.object}：${r.message}（${r.code}）`);
    statsRecovered.title += "\n\n未替换的对象映射（证明不了只读）：\n" + reasons.join("\n");
  }
  showTransforms(script.transforms || []);
  btnCopyRecovered.disabled = false;
  applyPauseMark(script, "soft");
}
btnRecover.addEventListener("click", async () => {
  if (!activeScript) return;
  const script = activeScript;
  btnRecover.disabled = true;
  btnRecover.textContent = "⏳ 处理中...";
  setStatus("正在生成还原视图...");
  const t0 = performance.now();
  try {
    const { view, rt, committed } = await refreshRestoredView(script);
    if (!committed) return;
    const runtimeN = view.runtime.applied.length;
    const head = activeScript === script ? "✅ 还原视图" : `✅ ${shortUrl(script.url)} 的还原视图已更新（当前显示的是其他脚本）`;
    setStatus(`${head} (${(performance.now() - t0).toFixed(0)}ms) — 运行时替换 ${runtimeN} 处，静态化简 ${view.changes.length - runtimeN} 处${rt.note ? "；" + rt.note : ""}`);
  } catch (err) {
    setStatus(`❌ ${shortUrl(script.url)} 还原失败: ${err.message}`);
    rtLog("warn", "还原失败：" + shortUrl(script.url) + "：" + String(err?.message ?? err));
    if (activeScript === script && typeof script.recovered !== "string") codeRecovered.textContent = `错误:
${err.message}`;
  } finally {
    btnRecover.disabled = false;
    btnRecover.textContent = "还原";
  }
});
btnCopyOriginal.addEventListener("click", () => {
  if (activeScript) {
    navigator.clipboard.writeText(activeScript.source);
    setStatus("✅ 已复制原始代码");
  }
});
btnCopyRecovered.addEventListener("click", async () => {
  if (typeof activeScript?.recovered !== "string") return;
  try {
    await navigator.clipboard.writeText(activeScript.recovered);
    setStatus("✅ 已复制还原代码");
  } catch (err) {
    setStatus(`复制还原代码失败：${err instanceof Error ? err.message : String(err)}`);
  }
});
const REPORT_ROW_H = 26;
const REPORT_OVERSCAN = 30;
let reportAll = [];
let reportView = [];
const reportQueryEl = document.getElementById("report-filter");
const reportScopeEl = document.getElementById("report-scope");
const reportShownEl = document.getElementById("report-shown");
function showTransforms(transforms) {
  transformCountEl.textContent = String(transforms.length);
  reportAll = transforms.map((t) => {
    const loc = (t.line > 0 ? "L" + t.line + ":" + t.column : "位置未知") + (t.exact === false ? "≈" : "");
    const orig = t.original.length > 120 ? t.original.slice(0, 117) + "..." : t.original;
    const repl = t.replaced.length > 120 ? t.replaced.slice(0, 117) + "..." : t.replaced;
    return { loc, exact: t.exact !== false, tag: t.kind === "runtime" ? "运行时" : t.kind === "static" ? "静态" : "", rule: t.rule || "", orig, repl };
  });
  transformListEl.scrollTop = 0;
  applyReportFilter();
}
function applyReportFilter() {
  const q = (reportQueryEl?.value ?? "").trim().toLowerCase();
  const scope = reportScopeEl?.value ?? "all";
  const text = (r) => scope === "orig" ? r.orig : scope === "new" ? r.repl : scope === "loc" ? r.loc : r.loc + " " + r.tag + " " + r.orig + " → " + r.repl;
  reportView = q ? reportAll.filter((r) => text(r).toLowerCase().includes(q)) : reportAll;
  if (reportShownEl) reportShownEl.textContent = q ? "(显示 " + reportView.length + "/" + reportAll.length + ")" : "";
  reportWindowKey = "";
  renderReportWindow();
}
function reportRowHtml(r) {
  return '<div class="transform-item"><span class="transform-loc" title="' + (r.exact ? "原文位置（行从 1、列从 0）" : "该变化落在前一步生成的节点上，位置取所在原文片段的起点") + '">' + esc(r.loc) + "</span>" + (r.tag ? '<span class="transform-kind" title="' + esc(r.rule) + '">' + r.tag + "</span>" : "") + '<code class="transform-orig" title="' + esc(r.orig) + '">' + esc(r.orig) + '</code><span class="transform-arrow">→</span><code class="transform-new" title="' + esc(r.repl) + '">' + esc(r.repl) + "</code></div>";
}
let reportWindowKey = "";
function renderReportWindow() {
  const n = reportView.length;
  if (n === 0) {
    transformListEl.innerHTML = "";
    reportWindowKey = "";
    return;
  }
  const h = transformListEl.clientHeight || 400;
  const top = transformListEl.scrollTop;
  const first = Math.max(0, Math.floor(top / REPORT_ROW_H) - REPORT_OVERSCAN);
  const last = Math.min(n, Math.ceil((top + h) / REPORT_ROW_H) + REPORT_OVERSCAN);
  const key = n + ":" + first + ":" + last;
  if (key === reportWindowKey && transformListEl.firstElementChild) return;
  reportWindowKey = key;
  let html = "";
  for (let i = first; i < last; i++) html += reportRowHtml(reportView[i]);
  transformListEl.innerHTML = '<div class="report-spacer" style="height:' + n * REPORT_ROW_H + 'px"><div class="report-window" style="transform:translateY(' + first * REPORT_ROW_H + 'px)">' + html + "</div></div>";
}
let reportScrollRaf = 0;
transformListEl.addEventListener("scroll", () => {
  if (reportScrollRaf) return;
  reportScrollRaf = requestAnimationFrame(() => {
    reportScrollRaf = 0;
    renderReportWindow();
  });
});
new ResizeObserver(() => {
  reportWindowKey = "";
  renderReportWindow();
}).observe(transformListEl);
let reportFilterTimer;
reportQueryEl?.addEventListener("input", () => {
  window.clearTimeout(reportFilterTimer);
  reportFilterTimer = window.setTimeout(() => {
    transformListEl.scrollTop = 0;
    applyReportFilter();
  }, 150);
});
reportScopeEl?.addEventListener("change", () => {
  transformListEl.scrollTop = 0;
  applyReportFilter();
});
const VIEW_POOL_MAX = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
const VIEW_POOL_IDLE_MS = 6e4;
const VIEW_JOB_TIMEOUT_MS = 3e5;
const VIEW_POOL_CHARS = Math.floor(1900 * 1048576 / 450);
const VIEW_BIG_CHARS = 4e5;
const viewWorkers = [];
const viewJobs = [];
let viewPoolBroken = false;
let viewReqId = 0;
function dropViewWorker(vw, why) {
  const i = viewWorkers.indexOf(vw);
  if (i >= 0) viewWorkers.splice(i, 1);
  if (vw.idleTimer !== null) clearTimeout(vw.idleTimer);
  if (vw.jobTimer !== null) clearTimeout(vw.jobTimer);
  try {
    vw.w.terminate();
  } catch {
  }
  const job = vw.job;
  vw.job = null;
  if (job) job.reject(new Error(why));
}
function pumpViewJobs() {
  while (viewJobs.length > 0) {
    const busyChars = viewWorkers.reduce((n, x) => n + (x.job ? x.job.chars : 0), 0);
    const next = busyChars === 0 ? 0 : viewJobs.findIndex((x) => busyChars + x.chars <= VIEW_POOL_CHARS);
    if (next < 0) return;
    let vw = viewWorkers.find((x) => !x.job);
    if (!vw && viewWorkers.length < VIEW_POOL_MAX) {
      try {
        const w = new Worker(new URL(
          /* @vite-ignore */
          "/assets/decoder-analysis.worker-DT22-QYe.js",
          import.meta.url
        ), { type: "module" });
        const made = { w, job: null, id: 0, idleTimer: null, jobTimer: null };
        w.onmessage = (ev) => {
          const d = ev.data;
          const job2 = made.job;
          if (!job2 || d?.id !== made.id) return;
          made.job = null;
          if (made.jobTimer !== null) {
            clearTimeout(made.jobTimer);
            made.jobTimer = null;
          }
          if (d.ok && d.result) job2.resolve(d.result);
          else job2.reject(new Error(String(d.error ?? "Worker 没有返回结果")));
          if (job2.chars >= VIEW_BIG_CHARS) dropViewWorker(made, "用完");
          else made.idleTimer = window.setTimeout(() => {
            if (!made.job) dropViewWorker(made, "闲置");
          }, VIEW_POOL_IDLE_MS);
          pumpViewJobs();
        };
        w.onerror = (e) => {
          dropViewWorker(made, "Worker 出错：" + String(e?.message ?? "未知错误"));
          pumpViewJobs();
        };
        viewWorkers.push(made);
        vw = made;
      } catch {
        if (viewWorkers.length === 0) viewPoolBroken = true;
      }
    }
    if (viewPoolBroken) {
      for (const j of viewJobs.splice(0)) j.reject(new Error("还原视图 Worker 不可用"));
      return;
    }
    if (!vw) return;
    const job = viewJobs.splice(next, 1)[0];
    const worker = vw;
    if (worker.idleTimer !== null) {
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
    }
    worker.job = job;
    worker.id = ++viewReqId;
    worker.jobTimer = window.setTimeout(() => {
      dropViewWorker(worker, "还原视图超时 (" + VIEW_JOB_TIMEOUT_MS / 1e3 + "s)");
      pumpViewJobs();
    }, VIEW_JOB_TIMEOUT_MS);
    try {
      worker.w.postMessage({ id: worker.id, op: "restore-view", params: job.params });
    } catch (e) {
      dropViewWorker(worker, "向 Worker 发送失败：" + String(e?.message ?? e));
    }
  }
}
function restoreViewInPool(params, chars) {
  if (viewPoolBroken || typeof Worker === "undefined") return Promise.reject(new Error("还原视图 Worker 不可用"));
  return new Promise((resolve, reject2) => {
    viewJobs.push({ params, chars, resolve, reject: reject2 });
    pumpViewJobs();
  });
}
const viewPrefetchFailed = /* @__PURE__ */ new WeakSet();
async function ensureRestoredView(sc) {
  for (let i = 0; i < 4 && typeof sc.recovered !== "string"; i++) {
    const running = viewInFlight.get(sc);
    if (running) await running.catch(() => void 0);
    else await refreshRestoredView(sc, void 0, true);
  }
}
function ensureRestoredViews(list2) {
  for (const sc of [...list2].sort((a, b) => b.source.length - a.source.length)) {
    if (typeof sc.recovered === "string" || viewPrefetchFailed.has(sc)) continue;
    void ensureRestoredView(sc).catch(() => {
      viewPrefetchFailed.add(sc);
    });
  }
}
function prefetchStackViews(r) {
  const seen = /* @__PURE__ */ new Set();
  for (const fr of r.frames) {
    const at = frameScriptOffset(fr);
    if (at) seen.add(at.sc);
    if (seen.size >= PROV_SCRIPT_MAX) break;
  }
  const todo = [...seen].filter((sc) => typeof sc.recovered !== "string" && !viewPrefetchFailed.has(sc) && !viewInFlight.has(sc));
  if (todo.length) rtLog("info", "这个请求有加密字段：先在后台生成调用栈上 " + todo.length + " 个脚本的还原视图（点字段时不用再等）");
  ensureRestoredViews([...seen]);
}
function callSandbox(method, params) {
  const ready = sandboxReady ? Promise.resolve() : Promise.race([sandboxReadyP, new Promise((_, rej) => setTimeout(() => rej(new Error("沙箱页 20 秒内没有加载好（请关掉 DevTools 再打开）")), 2e4))]);
  return ready.then(() => new Promise((resolve, reject2) => {
    if (!sandboxEl.contentWindow) {
      reject2(new Error("Sandbox not loaded"));
      return;
    }
    const ch = new MessageChannel();
    const limit = method === "restore-view" || method === "sandbox-decode" ? 3e5 : 6e4;
    const timer = setTimeout(() => reject2(new Error("Sandbox 超时 (" + limit / 1e3 + "s)")), limit);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data.error) reject2(new Error(e.data.error));
      else resolve(e.data.result);
    };
    sandboxEl.contentWindow.postMessage({ method, params }, "*", [ch.port2]);
  }));
}
function formatOriginal(script) {
  const doFormat = () => {
    callSandbox("format", { code: script.source }).then((res) => {
      script._formatted = res.code;
      script._formattedOrigins = Array.isArray(res.lineOrigins) ? res.lineOrigins : void 0;
      if (res.posMap) formattedPosOf.set(script, res.posMap);
      if (activeScript === script) {
        renderCodeWithLineNumbers(codeOriginal, res.code, { key: script.url + "|orig", origins: script._formattedOrigins ?? null });
        statsOriginal.textContent = `${formatBytes(res.code.length)} (已格式化)`;
        applyPauseMark(script, true);
      }
    }).catch((err) => {
      console.warn("[OB-Recover] Format failed, using simple format:", err.message);
      const simple = simpleFormat(script.source);
      script._formatted = simple;
      if (activeScript === script) {
        renderCodeWithLineNumbers(codeOriginal, simple);
        statsOriginal.textContent = `${formatBytes(simple.length)} (简单格式化)`;
      }
    });
  };
  if (sandboxReady) {
    doFormat();
  } else {
    const check = setInterval(() => {
      if (sandboxReady) {
        clearInterval(check);
        doFormat();
      }
    }, 200);
    setTimeout(() => clearInterval(check), 1e4);
  }
}
function simpleFormat(code) {
  let result = "";
  let indent = 0;
  let inStr = false;
  let strCh = "";
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (inStr) {
      result += ch;
      if (ch === "\\" && i + 1 < code.length) {
        result += code[++i];
        continue;
      }
      if (ch === strCh) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = true;
      strCh = ch;
      result += ch;
      continue;
    }
    if (ch === "{") {
      indent++;
      result += " {\n" + "    ".repeat(indent);
      continue;
    }
    if (ch === "}") {
      indent = Math.max(0, indent - 1);
      result += "\n" + "    ".repeat(indent) + "}";
      const next = code.slice(i + 1, i + 10).trimStart();
      if (!next.startsWith("else") && !next.startsWith("catch") && !next.startsWith("finally") && !next.startsWith(",") && !next.startsWith(")") && !next.startsWith(";")) {
        result += "\n" + "    ".repeat(indent);
      }
      continue;
    }
    if (ch === ";") {
      result += ";\n" + "    ".repeat(indent);
      continue;
    }
    result += ch;
  }
  return result;
}
function setStatus(text) {
  statusEl.textContent = text.replace(/^✅\s*/, "");
}
function shortUrl(url) {
  try {
    const u = new URL(url);
    const pathname = u.pathname;
    const filename = pathname.split("/").pop() || pathname;
    const query = u.search ? u.search.slice(0, 60) : "";
    const display = filename + query;
    return display.length > 80 ? display.slice(0, 77) + "..." : display;
  } catch {
    return url.length > 80 ? url.slice(0, 77) + "..." : url;
  }
}
function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
let pauseMark = null;
const isPauseScript = (script) => !!pauseMark && !!script && script.url === pauseMark.url && script.source === pauseMark.source;
const evalEvidenceByUrl = /* @__PURE__ */ new Map();
const MAX_SNAPS = 30;
const MAX_WIRE = 200;
let snapSeq = 0;
const pauseSnaps = [];
const wireRequests = [];
const nameEvidenceByUrl = /* @__PURE__ */ new Map();
const structuralByUrl = /* @__PURE__ */ new Map();
let semanticRefresh = null;
function clearSemanticEvidence() {
  fieldObsByUrl.clear();
  observedKeyByUrl.clear();
  pauseSnaps.length = 0;
  wireRequests.length = 0;
  nameEvidenceByUrl.clear();
  structuralByUrl.clear();
  inlinePause = null;
  branchPause = null;
  constValuesByUrl.clear();
  globalValuesByUrl.clear();
}
function addNameEvidence(url, list2) {
  let m = nameEvidenceByUrl.get(url);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    nameEvidenceByUrl.set(url, m);
  }
  let added = 0;
  for (const e of list2) {
    const k = [e.declStart, e.pauseId, e.request, e.where, e.path, e.match].join("|");
    if (!m.has(k)) {
      m.set(k, e);
      added++;
    }
  }
  if (added > 0) scheduleSemanticRefresh(url);
  return added;
}
const semanticBusy = /* @__PURE__ */ new Set();
const semanticAgain = /* @__PURE__ */ new Set();
function runSemanticRefresh(sc) {
  if (semanticBusy.has(sc)) {
    semanticAgain.add(sc);
    return;
  }
  semanticBusy.add(sc);
  const t0 = Date.now();
  void refreshRestoredView(sc).then((r) => {
    if (r.committed) rtLog("info", "按请求证据更新了右栏：" + (r.view.semanticRenames?.length ?? 0) + " 个变量改了名（" + (Date.now() - t0) + "ms）");
  }).catch((e) => {
    rtLog("warn", "变量命名的右栏刷新失败：" + String(e && e.message ? e.message : e));
  }).finally(() => {
    semanticBusy.delete(sc);
    if (semanticAgain.delete(sc)) runSemanticRefresh(sc);
  });
}
function scheduleSemanticRefresh(url) {
  if (semanticRefresh) clearTimeout(semanticRefresh);
  semanticRefresh = setTimeout(() => {
    semanticRefresh = null;
    for (const sc of scripts) if (sc.url === url && sc.recovered) runSemanticRefresh(sc);
  }, 150);
}
function fixedBindingsOf(script) {
  return (script._fixedBindings ?? []).map((x) => typeof x === "number" ? { declStart: x, source: "page" } : x);
}
function fixedDeclsOf(script) {
  const out = /* @__PURE__ */ new Set();
  for (const c of script._cryptoConstants ?? []) out.add(c.declStart);
  for (const d of fixedBindingsOf(script)) out.add(d.declStart);
  return out;
}
function pageFixedDeclsOf(script) {
  const out = /* @__PURE__ */ new Set();
  const src = new Map(fixedBindingsOf(script).map((b) => [b.declStart, b.source]));
  for (const d of fixedDeclsOf(script)) if (src.get(d) !== "code") out.add(d);
  return out;
}
const globalValuesByUrl = /* @__PURE__ */ new Map();
function globalLoadKey(script, name) {
  return script.url + "|" + script.source.length + "|g:" + name;
}
function fixedGlobalsFor(script) {
  const m = globalValuesByUrl.get(script.url);
  if (!m || !m.size) return [];
  return [...m].map(([name, g2]) => ({ name, value: g2.value, kind: g2.kind, truncated: g2.truncated, changed: g2.changed, loads: loadStatus(globalLoadKey(script, name)), ...g2.from ? { from: g2.from } : {} }));
}
function recordGlobalValues(url, list2, gone = []) {
  let m = globalValuesByUrl.get(url);
  if (!m) {
    m = /* @__PURE__ */ new Map();
    globalValuesByUrl.set(url, m);
  }
  let fresh = false;
  for (const name of gone) {
    const prev = m.get(name);
    if (prev && !prev.changed) {
      prev.changed = true;
      fresh = true;
    }
  }
  for (const v of list2) {
    const prev = m.get(v.name);
    if (!prev) {
      if (m.size >= 2e3) continue;
      m.set(v.name, { value: v.value, kind: v.kind, truncated: v.truncated, changed: false, ...v.from ? { from: v.from } : {} });
      if (!v.truncated) fresh = true;
    } else if (prev.value !== v.value || prev.kind !== v.kind) {
      if (!prev.changed) fresh = true;
      prev.changed = true;
      prev.value = v.value;
      prev.kind = v.kind;
      prev.truncated = v.truncated;
    }
  }
  if (fresh) scheduleSemanticRefresh(url);
  const sc = scripts.find((x) => x.url === url);
  if (sc) void noteLoads(sc, list2.filter((v) => !v.truncated).map((v) => ({ key: globalLoadKey(sc, v.name), value: v.value }))).catch((e) => rtLog("warn", "跨页面加载比较页面全局变量失败：" + String(e?.message ?? e)));
}
function fixedValuesFor(script) {
  const m = constValuesByUrl.get(script.url);
  const fixed = fixedDeclsOf(script);
  if (!m || !fixed.size) return [];
  const out = [];
  for (const d of fixed) {
    const v = m.get(d);
    if (v && !v.truncated) out.push({ declStart: d, value: v.value, kind: v.kind, loads: loadStatus(loadKeyOf(script, d)) });
  }
  return out;
}
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, "0")).join("");
let pageLoadId = randomId();
let loadStore = null;
let loadStoreSave = null;
let valueSalt = null;
async function loadStoreKey() {
  return "ob_recover_loads_" + (await getCacheKey()).replace("ob_recover_scripts_", "");
}
async function ensureLoadStore() {
  const key = await loadStoreKey();
  if (loadStore && loadStore.key === key) return loadStore.recs;
  const got = await chrome.storage.local.get([key, "ob_recover_value_salt"]);
  valueSalt = typeof got.ob_recover_value_salt === "string" ? got.ob_recover_value_salt : null;
  if (!valueSalt) {
    valueSalt = randomId() + randomId() + randomId() + randomId();
    await chrome.storage.local.set({ ob_recover_value_salt: valueSalt });
  }
  loadStore = { key, recs: got[key] && typeof got[key] === "object" ? got[key] : {} };
  return loadStore.recs;
}
async function hashValue(v) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(valueSalt + "\0" + v));
  return Array.from(new Uint8Array(d)).slice(0, 16).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function loadKeyOf(script, declStart) {
  return script.url + "|" + script.source.length + "|" + declStart;
}
function loadStatus(key) {
  const r = loadStore?.recs[key];
  if (!r) return "unconfirmed";
  if (r.differs) return "differs";
  return r.loads.length >= 2 ? "stable" : "unconfirmed";
}
async function noteLoadValues(script, list2) {
  const want = pageFixedDeclsOf(script);
  await noteLoads(script, list2.filter((v) => want.has(v.declStart) && !v.truncated).map((v) => ({ key: loadKeyOf(script, v.declStart), value: v.value })));
}
async function noteLoads(script, vals) {
  if (!vals.length) return;
  const befores = new Map(vals.map((v) => [v.key, loadStatus(v.key)]));
  const recs = await ensureLoadStore();
  let changed = false;
  for (const v of vals) {
    const key = v.key;
    const before = befores.get(key);
    const hv = await hashValue(v.value);
    const r = recs[key];
    if (!r) recs[key] = { h: hv, loads: [pageLoadId], differs: false };
    else if (r.h !== hv) {
      r.differs = true;
      r.h = hv;
      if (!r.loads.includes(pageLoadId)) r.loads.push(pageLoadId);
    } else if (!r.loads.includes(pageLoadId)) {
      r.loads.push(pageLoadId);
      if (r.loads.length > 5) r.loads.shift();
    }
    if (loadStatus(key) !== before) changed = true;
  }
  const keys = Object.keys(recs);
  if (keys.length > 3e3) for (const k of keys.slice(0, keys.length - 3e3)) delete recs[k];
  if (loadStoreSave) clearTimeout(loadStoreSave);
  const store = loadStore;
  loadStoreSave = setTimeout(() => {
    loadStoreSave = null;
    if (store) void chrome.storage.local.set({ [store.key]: store.recs });
  }, 800);
  if (changed) scheduleSemanticRefresh(script.url);
}
function semanticPlanFor(url) {
  const m = nameEvidenceByUrl.get(url);
  const st = structuralByUrl.get(url);
  if ((!m || m.size === 0) && (!st || st.size === 0)) return [];
  return planSemanticNames(m ? [...m.values()] : [], st ? [...st.values()] : []);
}
function recordWireRequest(entry) {
  const req = entry && entry.request;
  if (!req || typeof req.url !== "string" || !/^https?:/i.test(req.url)) return;
  const type = String(entry._resourceType || "").toLowerCase();
  if (!(type === "xhr" || type === "fetch" || req.postData && req.postData.text)) return;
  const fields = extractWireFields(req);
  if (fields.length === 0) return;
  const label = requestLabel(req);
  wireRequests.push({ label, fields });
  if (wireRequests.length > MAX_WIRE) wireRequests.shift();
  for (const snap of pauseSnaps) addNameEvidence(snap.url, matchPauseValues(snap.id, snap.values, label, fields));
}
const fieldObsByUrl = /* @__PURE__ */ new Map();
const observedKeyByUrl = /* @__PURE__ */ new Map();
function observedFieldsFor(url) {
  if (!observedFieldsOn()) return [];
  const acc = fieldObsByUrl.get(url);
  return acc ? observedConstantFields(acc) : [];
}
let antidebugBannerClosed = false;
document.getElementById("antidebug-hold-reload")?.addEventListener("click", () => {
  if (!rtPort || inspectedTabId === void 0) return;
  try {
    rtPort.postMessage({ type: "debugger-resume", tabId: inspectedTabId });
  } catch {
  }
  const hold = document.getElementById("antidebug-hold");
  if (hold) hold.hidden = true;
  setTimeout(() => {
    try {
      chrome.devtools.inspectedWindow.reload({});
    } catch {
    }
  }, 200);
});
document.getElementById("antidebug-hold-resume")?.addEventListener("click", () => {
  if (!rtPort || inspectedTabId === void 0) return;
  try {
    rtPort.postMessage({ type: "debugger-resume", tabId: inspectedTabId });
  } catch {
  }
});
document.getElementById("antidebug-banner-close")?.addEventListener("click", () => {
  const b = document.getElementById("antidebug-banner");
  if (b) b.hidden = true;
  antidebugBannerClosed = true;
});
const SKIP_DEBUGGER_KEY = "ob_recover_skip_debugger";
const skipDebuggerBox = document.getElementById("opt-skip-debugger");
if (skipDebuggerBox) skipDebuggerBox.checked = localStorage.getItem(SKIP_DEBUGGER_KEY) !== "0";
function sendSkipDebuggerSetting() {
  if (!rtPort) return;
  try {
    rtPort.postMessage({ type: "debugger-set-skip-statements", tabId: inspectedTabId, enabled: skipDebuggerBox ? skipDebuggerBox.checked : true });
  } catch {
  }
}
skipDebuggerBox?.addEventListener("change", () => {
  localStorage.setItem(SKIP_DEBUGGER_KEY, skipDebuggerBox.checked ? "1" : "0");
  sendSkipDebuggerSetting();
  rtLog("info", skipDebuggerBox.checked ? "已打开：自动跳过页面里的 debugger 语句" : "已关闭：页面里的 debugger 语句照常暂停");
});
const OBSERVED_KEY = "ob_recover_observed_fields";
const observedBox = document.getElementById("opt-observed-fields");
if (observedBox) observedBox.checked = localStorage.getItem(OBSERVED_KEY) !== "0";
function observedFieldsOn() {
  return observedBox ? observedBox.checked : true;
}
observedBox?.addEventListener("change", () => {
  localStorage.setItem(OBSERVED_KEY, observedBox.checked ? "1" : "0");
  observedKeyByUrl.clear();
  if (activeScript && typeof activeScript.recovered === "string") void refreshRestoredView(activeScript).catch((e) => rtLog("warn", "切换字段值替换后重算失败：" + String(e?.message ?? e)));
});
function recordPauseValues(url, data) {
  if (typeof data.pause === "number") {
    const fv = data.fieldValues ?? data.values;
    let acc = fieldObsByUrl.get(url);
    if (!acc) {
      acc = /* @__PURE__ */ new Map();
      fieldObsByUrl.set(url, acc);
    }
    const fkey = (f) => f.declStart + "|" + f.field;
    const before = new Map(observedConstantFields(acc).map((f) => [fkey(f), f]));
    recordFieldObservations(acc, data.pause, fv);
    const nowList = observedConstantFields(acc);
    const now = new Map(nowList.map((f) => [fkey(f), f]));
    const key = nowList.map((f) => fkey(f) + "|" + f.kind + "|" + f.value).join(",");
    if (observedFieldsOn() && key !== (observedKeyByUrl.get(url) ?? "")) {
      observedKeyByUrl.set(url, key);
      scheduleSemanticRefresh(url);
    }
    if (observedFieldsOn()) {
      const nameAt = /* @__PURE__ */ new Map();
      for (const v of fv) nameAt.set(v.declStart, v.name);
      const label = (f) => (nameAt.get(f.declStart) ?? "?") + "." + f.field;
      const added = [];
      const withdrawn = [];
      for (const [k, f] of now) if (!before.has(k) && nameAt.has(f.declStart)) added.push(label(f) + " = " + fieldValueText(f.value, f.kind, 40));
      for (const [k, f] of before) if (!now.has(k)) withdrawn.push(label(f));
      const list2 = (xs) => xs.slice(0, 6).join("、") + (xs.length > 6 ? " 等 " + xs.length + " 个" : "");
      if (added.length) rtLog("info", "字段值：" + list2(added) + " 按断点读到的值在右栏直接替换（代码里写过这个字段、或对象可能被别处改写的除外，见转换报告；以后读到不同的值会撤回）");
      if (withdrawn.length) rtLog("info", "字段值：" + list2(withdrawn) + " 这次读到的值与之前不同，撤回替换，右栏恢复成读取");
    }
  }
  const values = data.values;
  let st = structuralByUrl.get(url);
  if (!st) {
    st = /* @__PURE__ */ new Map();
    structuralByUrl.set(url, st);
  }
  let newStructural = false;
  for (const x of data.structural) if (!st.has(x.declStart)) {
    st.set(x.declStart, x);
    newStructural = true;
  }
  if (newStructural) scheduleSemanticRefresh(url);
  const snap = { url, id: ++snapSeq, values };
  pauseSnaps.push(snap);
  if (pauseSnaps.length > MAX_SNAPS) pauseSnaps.shift();
  let n = 0;
  for (const w of wireRequests) n += addNameEvidence(url, matchPauseValues(snap.id, values, w.label, w.fields));
  return n;
}
const SANDBOX_HL = "ob-sandbox";
function markSandboxValues(script) {
  const reg = globalThis.CSS?.highlights;
  const HighlightCtor = globalThis.Highlight;
  if (!reg || !HighlightCtor) return;
  const s = script;
  const caps = (manualPanel?.getCaptures() ?? []).filter((c) => c.manualSource === "sandbox" && c.captureStatus === "success" && c.scriptUrl === script.url);
  const nLines = paneLineCount(codeRecovered);
  if (caps.length === 0 || nLines === 0 || !codeRecovered.querySelector("tr.code-row") || !Array.isArray(s._recoveredOrigins)) {
    reg.delete(SANDBOX_HL);
    return;
  }
  const origins = s._recoveredOrigins;
  const idx = [];
  origins.forEach((o, i) => {
    if (o >= 0) idx.push([o, i]);
  });
  idx.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const firstOf = [];
  for (const pair of idx) if (!firstOf.length || firstOf[firstOf.length - 1][0] !== pair[0]) firstOf.push(pair);
  const lineAt2 = (off) => {
    let lo = 0, hi = firstOf.length - 1, best = -1;
    while (lo <= hi) {
      const mid = lo + hi >> 1;
      if (firstOf[mid][0] <= off) {
        best = firstOf[mid][1];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best;
  };
  const starts = lineStartOffsets(script.source);
  const ranges = [];
  const findIn = (td, needle) => {
    const nodes = [];
    const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    const text = nodes.map((n) => n.data).join("");
    const out = [];
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      let acc = 0;
      let sn = null, so = 0, en = null, eo = 0;
      for (const n of nodes) {
        const len = n.data.length;
        if (!sn && at < acc + len) {
          sn = n;
          so = at - acc;
        }
        if (sn && at + needle.length <= acc + len) {
          en = n;
          eo = at + needle.length - acc;
          break;
        }
        acc += len;
      }
      if (sn && en) out.push(new StaticRange({ startContainer: sn, startOffset: so, endContainer: en, endOffset: eo }));
    }
    return out;
  };
  for (const c of caps) {
    const off = (starts[c.callLocation.lineNumber] ?? -1) + c.callLocation.columnNumber;
    if (off < 0) continue;
    const line = lineAt2(off);
    if (line < 0) continue;
    const v = c.returnValue;
    if (!v) continue;
    const lit = v.type === "string" ? JSON.stringify(v.value) : String(v.value);
    for (let l = line; l < Math.min(nLines, line + 3); l++) {
      const row = paneFilledRow(codeRecovered, l);
      if (!row || !row.cells[1]) break;
      const found = findIn(row.cells[1], lit);
      if (found.length) {
        for (const f of found) ranges.push(f);
        break;
      }
    }
  }
  if (ranges.length) {
    const h = new HighlightCtor();
    for (const r of ranges) h.add(r);
    reg.set(SANDBOX_HL, h);
  } else reg.delete(SANDBOX_HL);
}
function lineForOffset(origins, offset) {
  if (!origins) return -1;
  let best = -1;
  let bestOff = -1;
  for (let i = 0; i < origins.length; i++) {
    const o = origins[i];
    if (o >= 0 && o <= offset && o > bestOff) {
      best = i;
      bestOff = o;
    }
  }
  return best;
}
let inlinePause = null;
const INLINE_MAX = 6;
let branchPause = null;
const constValuesByUrl = /* @__PURE__ */ new Map();
const CONST_SHORT = 28;
function constDisplay(v) {
  const full = v.kind === "string" ? JSON.stringify(v.value) + (v.truncated ? "（读到的值被截断在 2000 字符）" : "") : v.value;
  const body = v.kind === "string" ? JSON.stringify(v.value.length > CONST_SHORT ? v.value.slice(0, CONST_SHORT) : v.value) : v.value;
  const short = v.kind === "string" && v.value.length > CONST_SHORT ? body.slice(0, -1) + '…"' : body;
  return { short, full };
}
const inlineItemsOfTd = /* @__PURE__ */ new WeakMap();
function placeInlineMarker(td) {
  const text = td.getAttribute("data-inline");
  let m = td.querySelector(":scope > .inl");
  if (!text) {
    m?.remove();
    return;
  }
  if (!m) {
    m = document.createElement("span");
    m.className = "inl";
    m.title = "点开看完整的值";
  }
  m.setAttribute("data-inline", text);
  let before = null;
  const coms = td.querySelectorAll(":scope > .tk-com");
  const last = coms[coms.length - 1];
  if (last && (last.textContent || "").startsWith("//")) {
    let tail = true;
    for (let n = last.nextSibling; n; n = n.nextSibling) if (n !== m && (n.textContent || "").trim()) {
      tail = false;
      break;
    }
    let head = false;
    for (let n = td.firstChild; n && n !== last; n = n.nextSibling) if (n !== m && (n.textContent || "").trim()) {
      head = true;
      break;
    }
    if (tail && head) before = last;
  }
  if (m.parentNode !== td || m.nextSibling !== before) td.insertBefore(m, before);
}
const inlineDecorators = /* @__PURE__ */ new WeakMap();
function decorateInline() {
  for (const pre of [codeOriginal, codeRecovered]) {
    inlineDecorators.delete(pre);
    pre.querySelectorAll("td.line-code > .inl").forEach((m) => m.remove());
    pre.querySelectorAll("td.line-code[data-inline]").forEach((td) => td.removeAttribute("data-inline"));
    pre.querySelectorAll("tr.code-row.cov-skip").forEach((tr) => tr.classList.remove("cov-skip"));
  }
  const sc = activeScript;
  if (!sc) return;
  const ip = inlinePause && inlinePause.url === sc.url ? inlinePause : null;
  const bp = branchPause && branchPause.url === sc.url ? branchPause : null;
  const store = constValuesByUrl.get(sc.url);
  const consts = store ? (sc._cryptoConstants ?? []).map((c) => ({ ...c, v: store.get(c.declStart) })).filter((c) => !!c.v) : [];
  if (!ip && !bp && consts.length === 0) return;
  const inRange = (o) => !!ip && o >= ip.start && o < ip.end && !ip.nested.some(([x, y]) => o >= x && o < y);
  const renameList = /* @__PURE__ */ new Map();
  for (const r of sc._semanticRenames ?? []) {
    const list2 = renameList.get(r.renamedTo) ?? [];
    list2.push({ original: r.original, declStart: r.declStart });
    renameList.set(r.renamedTo, list2);
  }
  for (const list2 of renameList.values()) list2.sort((a, b) => a.declStart - b.declStart);
  let lineOrigin = -1;
  const renames = {
    get(name) {
      const list2 = renameList.get(name);
      if (!list2) return void 0;
      if (list2.length === 1 || lineOrigin < 0) return list2[0].original;
      let lo = 0, hi = list2.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = lo + hi >> 1;
        if (list2[mid].declStart <= lineOrigin) {
          ans = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      return list2[ans].original;
    }
  };
  const renamedOf = new Map((sc._semanticRenames ?? []).map((r) => [r.original, r.renamedTo]));
  const panes = [
    { pre: codeOriginal, origins: sc._formatted ? sc._formattedOrigins : lineStartOffsets(sc.source), renames: null },
    { pre: codeRecovered, origins: typeof sc.recovered === "string" ? sc._recoveredOrigins : null, renames }
  ];
  for (const { pre, origins, renames: rn } of panes) {
    if (!Array.isArray(origins)) continue;
    const tails = /* @__PURE__ */ new Map();
    for (const n of bp?.notes ?? []) {
      const i = lineForOffset(origins, n.start);
      if (i < 0) continue;
      if (!tails.has(i)) tails.set(i, []);
      tails.get(i).push("⑂ " + n.text);
    }
    const full = (name, short) => ip ? ip.full.get(name) ?? short : short;
    const cs = consts.map((c) => ({ shown: rn ? renamedOf.get(c.original) ?? c.original : c.original, original: c.original, d: constDisplay(c.v) }));
    const decorate = (row) => {
      const ln = Number(row.dataset.ln);
      const o = origins[ln];
      lineOrigin = typeof o === "number" ? o : -1;
      if (bp && o >= 0 && bp.dims.some(([x, y]) => o >= x && o < y)) row.classList.add("cov-skip");
      const parts = [...tails.get(ln) ?? []];
      const td = row.querySelector("td.line-code");
      if (!td) return;
      const raw = td.textContent || "";
      const needInline = ip && o >= 0 && inRange(o);
      const hasConst = cs.some((c) => raw.includes(c.shown));
      if (!needInline && !hasConst && parts.length === 0) return;
      const text = needInline || hasConst ? raw.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/\/\/.*$/, "") : "";
      const used = /* @__PURE__ */ new Set();
      const shownConsts = (tails.get(ln) ?? []).map((t) => ({ name: "分支", full: t.replace(/^⑂ /, "") }));
      if (hasConst) {
        for (const c of cs) {
          if (!new RegExp("(^|[^\\w$.])" + c.shown.replace(/\$/g, "\\$") + "(?![\\w$])").test(text)) continue;
          used.add(c.shown);
          parts.push(c.shown + " = " + c.d.short + "（定值）");
          shownConsts.push({ name: c.shown + (c.shown !== c.original ? "（原名 " + c.original + "）" : ""), full: c.d.full });
        }
      }
      if (needInline) {
        let k = 0;
        for (const m of text.matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g)) {
          const shown = m[2] + "." + m[3];
          if (used.has(shown)) continue;
          const key = (rn?.get(m[2]) ?? m[2]) + "." + m[3];
          const v = ip.map.get(key);
          if (v === void 0) continue;
          used.add(shown);
          parts.push(shown + " = " + v);
          shownConsts.push({ name: shown, full: full(key, v) });
          if (++k >= INLINE_MAX) break;
        }
        for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
          if (k >= INLINE_MAX) break;
          const shown = m[0];
          if (used.has(shown) || m.index > 0 && text[m.index - 1] === ".") continue;
          const key = rn?.get(shown) ?? shown;
          const v = ip.map.get(key);
          if (v === void 0) continue;
          used.add(shown);
          parts.push(shown + " = " + v);
          const ref = ip.refs.get(key);
          shownConsts.push({ name: shown + (key !== shown ? "（原名 " + key + "）" : ""), full: full(key, v), ...ref ? { ref } : {} });
          if (++k >= INLINE_MAX) break;
        }
      }
      if (shownConsts.length) inlineItemsOfTd.set(td, shownConsts);
      else inlineItemsOfTd.delete(td);
      if (parts.length) {
        td.setAttribute("data-inline", parts.join(", "));
        placeInlineMarker(td);
      }
    };
    inlineDecorators.set(pre, decorate);
    pre.querySelectorAll("tr.code-row").forEach(decorate);
  }
}
function constRow(c, onFull) {
  const d = document.createElement("div");
  d.className = "const-full-row";
  if (c.name === "分支") {
    d.textContent = "⑂ " + c.full;
    return d;
  }
  const k = c.name.indexOf("（");
  const nm = document.createElement("b");
  nm.className = "const-full-name";
  nm.textContent = k > 0 ? c.name.slice(0, k) : c.name;
  d.appendChild(nm);
  if (k > 0) {
    const o = document.createElement("span");
    o.className = "const-full-orig";
    o.textContent = c.name.slice(k);
    d.appendChild(o);
  }
  d.appendChild(document.createTextNode(" = "));
  const val = document.createElement("span");
  val.className = "const-full-val";
  showCodeValue(val, c.full, onFull);
  d.appendChild(val);
  if (c.ref && manualPanel) {
    void manualPanel.fullObject(c.ref.objectId, c.ref.pauseId).then((t) => {
      if (t && val.isConnected) {
        showCodeValue(val, t, onFull);
        onFull?.();
      }
    }).catch(() => {
    });
  }
  return d;
}
function structRow(html, depth, brace) {
  const d = document.createElement("div");
  d.className = brace ? "obj-brace" : "obj-row";
  d.style.paddingLeft = (brace ? 2 * depth : 2 * depth + 2) + "ch";
  d.style.textIndent = brace ? "0" : "-2ch";
  d.innerHTML = html;
  return d;
}
function structRows(text, depth, prefix, suffix, out, onResize, collapsed = false) {
  const st = parseStruct(text);
  if (!st || st.kind === "array" && !arrayNeedsRows(st)) return false;
  if (collapsed) {
    out.push(structNode(st, depth, prefix, suffix, onResize));
    return true;
  }
  const [open, close] = st.kind === "object" ? ["{", "}"] : ["[", "]"];
  out.push(structRow(prefix + esc((st.head ? st.head + " " : "") + open), depth, depth === 0 && prefix === ""));
  structChildren(st, depth, out, onResize);
  out.push(structRow(esc(close) + suffix, depth, true));
  return true;
}
function structChildren(st, depth, out, onResize) {
  const n = st.kind === "object" ? st.entries.length : st.items.length;
  for (let i = 0; i < n; i++) {
    const comma = i < n - 1 || st.more ? "," : "";
    const e = st.kind === "object" ? st.entries[i] : null;
    const pre = e ? '<b class="obj-key">' + esc(e.key) + "</b>" + esc(e.sep) : "";
    const value = e ? e.value : st.items[i];
    if (!structRows(value, depth + 1, pre, comma, out, onResize, true)) out.push(structRow(pre + highlightLines([value])[0] + comma, depth + 1, false));
  }
  if (st.more) out.push(structRow("…", depth + 1, false));
}
function structNode(st, depth, prefix, suffix, onResize) {
  const box = document.createElement("div");
  box.className = "obj-node";
  const [open, close] = st.kind === "object" ? ["{", "}"] : ["[", "]"];
  const collapsedHtml = '<span class="obj-toggle">▸</span>' + prefix + '<span class="obj-summary">' + highlightLines([structSummary(st)])[0] + "</span>" + suffix;
  const openHtml = '<span class="obj-toggle">▾</span>' + prefix + esc((st.head ? st.head + " " : "") + open);
  const head = structRow(collapsedHtml, depth, false);
  head.classList.add("obj-head");
  head.title = "点击展开";
  const kids = document.createElement("div");
  kids.className = "obj-kids";
  kids.hidden = true;
  let built = false;
  head.addEventListener("mousedown", (e) => e.preventDefault());
  head.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = kids.hidden;
    if (opening && !built) {
      const rows = [];
      structChildren(st, depth, rows, onResize);
      rows.push(structRow(esc(close) + suffix, depth, true));
      kids.replaceChildren(...rows);
      built = true;
    }
    kids.hidden = !opening;
    head.innerHTML = opening ? openHtml : collapsedHtml;
    head.title = opening ? "点击收起" : "点击展开";
    box.classList.toggle("open", opening);
    onResize?.();
  });
  box.append(head, kids);
  return box;
}
function showCodeValue(el, text, onFormatted) {
  const rows = [];
  if (structRows(text, 0, "", "", rows, onFormatted)) {
    el.classList.add("obj-rows");
    el.replaceChildren(...rows);
    return;
  }
  const show2 = (code) => {
    el.innerHTML = highlightLines(code.split("\n")).join("\n");
  };
  const isFn2 = /^(async\s+)?function\b|^class\b|^\(?[\w$,\s]*\)?\s*=>/.test(text) && !text.endsWith("…");
  const hit = isFn2 ? fnFormatCache.get(text) : void 0;
  show2(hit ?? text);
  if (!isFn2 || hit !== void 0) return;
  void callSandbox("format", { code: "var __ob_fn__ = " + text + ";" }).then((res) => {
    const c = String(res?.code ?? "");
    if (!c.startsWith("var __ob_fn__ = ")) {
      fnFormatCache.set(text, text);
      return;
    }
    const code = c.slice("var __ob_fn__ = ".length).replace(/;\s*$/, "");
    fnFormatCache.set(text, code);
    if (el.isConnected) {
      show2(code);
      onFormatted?.();
    }
  }).catch(() => {
    fnFormatCache.set(text, text);
  });
}
const constPop = document.createElement("div");
constPop.className = "const-full";
constPop.hidden = true;
document.body.appendChild(constPop);
constPop.addEventListener("mousedown", (e) => e.stopPropagation());
document.addEventListener("mousedown", () => {
  constPop.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") constPop.hidden = true;
});
for (const pre of [codeOriginal, codeRecovered]) {
  pre.addEventListener("mousedown", (e) => {
    if (e.target?.closest?.(".inl")) e.preventDefault();
  });
  pre.addEventListener("click", (e) => {
    const mk = e.target?.closest?.(".inl");
    const td = mk?.closest("td.line-code");
    const list2 = td ? inlineItemsOfTd.get(td) : void 0;
    if (!mk || !td || !list2 || !list2.length) return;
    const place = () => {
      const rr = mk.getBoundingClientRect();
      const w = Math.min(window.innerWidth - 16, 640);
      constPop.style.maxWidth = w + "px";
      const ph = constPop.getBoundingClientRect().height;
      constPop.style.left = Math.max(8, Math.min(rr.left, window.innerWidth - w - 8)) + "px";
      constPop.style.top = (rr.bottom + 4 + ph > window.innerHeight - 8 ? Math.max(8, rr.top - ph - 4) : rr.bottom + 4) + "px";
    };
    constPop.replaceChildren(...list2.map((c) => constRow(c, () => {
      if (!constPop.hidden) place();
    })));
    constPop.hidden = false;
    place();
  });
}
const decodedSpansOf = /* @__PURE__ */ new WeakMap();
const restoredPosOf = /* @__PURE__ */ new WeakMap();
const formattedPosOf = /* @__PURE__ */ new WeakMap();
const restoredExtendOf = /* @__PURE__ */ new WeakMap();
const decodedExtendCache = /* @__PURE__ */ new WeakMap();
function decodedExtendOf(sc) {
  const spans = decodedSpansOf.get(sc);
  const ext = restoredExtendOf.get(sc);
  const key = spans ?? ext;
  if (!key) return void 0;
  let m = decodedExtendCache.get(key);
  if (!m) {
    m = new Map((spans ?? []).map((x) => [x.start, x.end]));
    if (ext) {
      for (let i = 0; i < ext.length; i += 2) if (!m.has(ext[i]) || m.get(ext[i]) < ext[i + 1]) m.set(ext[i], ext[i + 1]);
    }
    decodedExtendCache.set(key, m);
  }
  return m;
}
const selTip = document.createElement("div");
selTip.className = "sel-eval-tip";
selTip.hidden = true;
document.body.appendChild(selTip);
let selPauseGen = 0;
let selEval = null;
let selAnchor = null;
const TIP_POS_KEY = "ob_recover_tip_pos";
const tipPosSel = document.getElementById("opt-tip-pos");
if (tipPosSel) tipPosSel.value = localStorage.getItem(TIP_POS_KEY) || "above";
tipPosSel?.addEventListener("change", () => localStorage.setItem(TIP_POS_KEY, tipPosSel.value));
function tipPos() {
  const v = tipPosSel?.value || localStorage.getItem(TIP_POS_KEY) || "above";
  return v === "below" || v === "auto" ? v : "above";
}
const fnFormatCache = /* @__PURE__ */ new Map();
let selEvalTimer = null;
let selMouse = null;
let selArmed = false;
let selDoneAt = null;
function selectionRequest() {
  const sc = activeScript;
  if (!sc) return null;
  if (!paneSelection(codeOriginal)) {
    const rs = paneSelection(codeRecovered);
    if (!rs || rs.text.trim() === "" || rs.text.length > 4e3) return null;
    const r = selectionOriginalRange(codeRecovered);
    if (!r || r.e <= r.s || r.e - r.s > 4e3) return null;
    const req2 = { text: sc.source.slice(r.s, r.e), approxStart: r.s, windowStart: r.s, windowEnd: r.e };
    return { key: "R|" + sc.url + "|" + selPauseGen + "|" + r.s + "|" + r.e, req: req2 };
  }
  const sel = paneSelection(codeOriginal);
  if (!sel || sel.text.trim() === "" || sel.text.length > 4e3) return null;
  const origins = sel.origins;
  if (!Array.isArray(origins)) return null;
  let req;
  if (sel.code === sc.source) {
    const a = (origins[sel.from.line] ?? -1) + sel.from.col;
    const b = (origins[sel.to.line] ?? -1) + sel.to.col;
    if (a < 0 || b < a) return null;
    req = { text: sel.text, approxStart: a, windowStart: a, windowEnd: b };
  } else {
    let i = sel.from.line;
    while (i >= 0 && !(origins[i] >= 0)) i--;
    if (i < 0) return null;
    let j = sel.to.line + 1;
    while (j < origins.length && !(origins[j] >= 0)) j++;
    const ws = origins[i];
    const we = j < origins.length ? origins[j] : sc.source.length;
    const before = sel.fromLineText.slice(0, sel.from.col).replace(/\s+/g, "").length;
    req = { text: sel.text, approxStart: ws + before, windowStart: ws, windowEnd: Math.max(we, ws + 1) };
  }
  return { key: sc.url + "|" + selPauseGen + "|" + req.windowStart + "|" + req.approxStart + "|" + req.text, req };
}
function scheduleSelEval() {
  if (selEvalTimer) clearTimeout(selEvalTimer);
  selEvalTimer = setTimeout(() => {
    selEvalTimer = null;
    void runSelEval();
  }, 120);
}
async function runSelEval() {
  const sc = activeScript;
  const r = selectionRequest();
  if (!sc || !r || !manualPanel) {
    hideSelTip();
    return;
  }
  if (selEval && selEval.key === r.key) {
    maybeShowSelTip();
    return;
  }
  hideSelTip();
  const mine = { key: r.key, done: false, ok: false, text: "" };
  selEval = mine;
  maybeShowSelTip();
  let res = null;
  try {
    res = await manualPanel.evaluateSelection({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, r.req, decodedSpansOf.get(sc) ?? []);
  } catch (e) {
    res = { ok: false, text: "求值失败：" + String(e?.message ?? e) };
  }
  if (selEval !== mine) return;
  if (!res) {
    hideSelTip();
    return;
  }
  mine.done = true;
  mine.ok = res.ok;
  mine.text = res.text;
  if (!res.ok && r.key.startsWith("R|")) {
    const shown = (paneSelection(codeRecovered)?.text ?? "").trim();
    const orig = r.req.text.trim();
    if (shown && shown !== orig && /^[A-Za-z_$][\w$]*$/.test(shown)) mine.text = mine.text.replace("变量 " + orig + " ", "变量 " + orig + "（右栏里写作 " + shown + "）");
  }
  mine.fn = res.functionLocation;
  mine.fnSource = res.functionSource;
  if (r.key.startsWith("R|") && mine.fn && mine.fnSource) {
    const restored = restoredFunctionText(mine.fn, mine.fnSource);
    if (restored) {
      mine.fnSource = restored;
      fnFormatCache.set(restored, restored);
    }
  }
  if (!selTip.hidden) {
    renderSelTip();
    positionSelTip();
  } else maybeShowSelTip();
}
let restoredAstCache = null;
function restoredFunctionText(loc, original) {
  const sc = activeScript;
  if (!sc || typeof sc.recovered !== "string" || !original) return null;
  const ds = discoveredScripts.get(loc.scriptId);
  if (!ds || ds.url !== sc.url || ds.source !== sc.source) return null;
  const sl = ds.startLine ?? 0;
  const scol = ds.startColumn ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - scol : loc.columnNumber;
  const starts = lineStartOffsets(sc.source);
  if (line < 0 || line >= starts.length || col < 0) return null;
  const offset = starts[line] + col;
  const code = paneCodeText(codeRecovered);
  if (code === null || code !== sc.recovered) return null;
  const parses = (src) => {
    try {
      parseCode(src);
      return true;
    } catch {
      return false;
    }
  };
  const wholeFunction = (text2) => parses("(" + text2 + ")") || parses("({" + text2 + "})");
  const truncated = original.length >= FN_SOURCE_MAX;
  const needle = truncated ? original.slice(0, 200) : original;
  const s0 = sc.source.lastIndexOf(needle, offset);
  if (s0 < 0 || !truncated && offset >= s0 + original.length) return null;
  let start;
  let end;
  if (!truncated) {
    const m = originalRangeInPane(codeRecovered, sc, s0, s0 + original.length);
    if (!m || m.end <= m.start) return null;
    start = m.start;
    end = m.end;
  } else {
    const m = originalRangeInPane(codeRecovered, sc, s0, s0 + needle.length);
    if (!m) return null;
    if (!restoredAstCache || restoredAstCache.code !== code) {
      try {
        restoredAstCache = { code, ast: parseCode(code) };
      } catch {
        return null;
      }
    }
    let found = null;
    const visit = (n) => {
      if (found || !n || typeof n.type !== "string") return;
      if (/Function|ObjectMethod|ClassMethod/.test(n.type) && n.start === m.start) {
        found = n;
        return;
      }
      for (const k of Object.keys(n)) {
        if (k === "loc" || k === "leadingComments" || k === "trailingComments" || k === "innerComments") continue;
        const v = n[k];
        if (Array.isArray(v)) {
          for (const x of v) if (x && typeof x === "object" && x.start <= m.start && x.end > m.start) visit(x);
        } else if (v && typeof v === "object" && v.start <= m.start && v.end > m.start) visit(v);
      }
    };
    visit(restoredAstCache.ast.program);
    if (!found) return null;
    start = found.start;
    end = found.end;
  }
  let text = code.slice(start, end).trim();
  if (!wholeFunction(text)) return null;
  const lineStart = code.lastIndexOf("\n", start - 1) + 1;
  const indent = /^[ \t]*/.exec(code.slice(lineStart, start))?.[0] ?? "";
  if (indent) text = text.split("\n").map((l, i) => i > 0 && l.startsWith(indent) ? l.slice(indent.length) : l).join("\n");
  return text;
}
function mouseOnSelection(x, y) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const range2 = sel.getRangeAt(0);
  if (!codeOriginal.contains(range2.commonAncestorContainer) && !codeRecovered.contains(range2.commonAncestorContainer)) return false;
  for (const rc of Array.from(range2.getClientRects())) if (x >= rc.left - 2 && x <= rc.right + 2 && y >= rc.top - 2 && y <= rc.bottom + 2) return true;
  return false;
}
function hideSelTip() {
  selTip.hidden = true;
}
function renderSelTip() {
  if (!selEval) return;
  let body;
  const fnSrc = selEval.done && selEval.ok ? selEval.fnSource : void 0;
  const isStruct = !fnSrc && selEval.done && selEval.ok && /^(\(\d+\) \[|\[|\{|[A-Za-z_$][\w$]* \{)/.test(selEval.text);
  if (isStruct) {
    body = document.createElement("pre");
    body.className = "sel-eval-code sel-eval-struct";
    showCodeValue(body, selEval.text, positionSelTip);
  } else if (fnSrc) {
    body = document.createElement("pre");
    body.className = "sel-eval-code";
    showCodeValue(body, fnSrc, positionSelTip);
  } else {
    body = document.createElement("div");
    body.className = "sel-eval-body" + (selEval.done && !selEval.ok ? " sel-eval-err" : "");
    const t = selEval.done ? selEval.text : "求值中…";
    body.textContent = t.length > 4e3 ? t.slice(0, 4e3) + "…" : t;
  }
  const kids = [body];
  if (selEval.done && selEval.ok) {
    const bar = document.createElement("div");
    bar.className = "sel-eval-actions";
    const copy = document.createElement("button");
    copy.className = "btn btn-sm";
    copy.textContent = "复制";
    const text = fnSrc ?? structLines(selEval.text);
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(text).then(() => {
        copy.textContent = "已复制";
      }, () => {
        copy.textContent = "复制失败";
      });
    });
    bar.appendChild(copy);
    const fn = selEval.fn;
    if (fn) {
      const go = document.createElement("button");
      go.className = "btn btn-sm";
      go.textContent = "跳到定义";
      go.title = "在两栏里定位到这个函数的定义；点下方标签栏右边的「回到断点」回到断点位置";
      const fromRight = !!selEval && selEval.key.startsWith("R|");
      go.addEventListener("click", () => {
        hideSelTip();
        void jumpToFunction(fn, fromRight).then((why) => {
          if (why) rtLog("info", "跳到定义：" + why);
        });
      });
      bar.appendChild(go);
    }
    kids.push(bar);
  }
  selTip.replaceChildren(...kids);
}
function maybeShowSelTip() {
  const m = selMouse;
  if (!selEval || !selTip.hidden || !selArmed || !m || !mouseOnSelection(m.x, m.y)) return;
  renderSelTip();
  const sel = window.getSelection();
  const rects = sel && sel.rangeCount ? Array.from(sel.getRangeAt(0).getClientRects()) : [];
  if (!rects.length) return;
  selAnchor = { first: rects[0], last: rects[rects.length - 1] };
  selTip.hidden = false;
  positionSelTip();
}
function positionSelTip() {
  const a = selAnchor;
  if (!a || selTip.hidden) return;
  const w = Math.min(window.innerWidth - 16, 640);
  selTip.style.maxWidth = w + "px";
  const tr = selTip.getBoundingClientRect();
  selTip.style.left = Math.max(8, Math.min(a.first.left, window.innerWidth - tr.width - 8)) + "px";
  const h = tr.height;
  const aboveTop = a.first.top - h - 4;
  const belowTop = a.last.bottom + 4;
  const spaceAbove = a.first.top - 4 - 8;
  const spaceBelow = window.innerHeight - 8 - (a.last.bottom + 4);
  const mode = tipPos();
  let top;
  if (mode === "auto") top = spaceAbove >= spaceBelow ? h <= spaceAbove ? aboveTop : 8 : h <= spaceBelow ? belowTop : Math.max(8, window.innerHeight - 8 - h);
  else if (mode === "below") top = h <= spaceBelow ? belowTop : h <= spaceAbove ? aboveTop : Math.max(8, window.innerHeight - 8 - h);
  else top = h <= spaceAbove ? aboveTop : h <= spaceBelow ? belowTop : 8;
  selTip.style.top = Math.max(8, top) + "px";
}
for (const pane of [codeOriginal, codeRecovered]) {
  pane.addEventListener("mouseup", (e) => {
    selArmed = false;
    selDoneAt = { x: e.clientX, y: e.clientY };
    scheduleSelEval();
  });
  pane.addEventListener("keyup", (e) => {
    if (e.shiftKey || e.key === "Shift") {
      selArmed = false;
      selDoneAt = selMouse;
      scheduleSelEval();
    }
  });
  pane.addEventListener("mousemove", (e) => {
    selMouse = { x: e.clientX, y: e.clientY };
    if (!selArmed && (!selDoneAt || Math.abs(e.clientX - selDoneAt.x) + Math.abs(e.clientY - selDoneAt.y) >= 4)) selArmed = true;
    if (selEval && selTip.hidden) maybeShowSelTip();
  });
  pane.addEventListener("mouseleave", () => {
    selMouse = null;
  });
  pane.addEventListener("scroll", hideSelTip, { passive: true });
}
document.addEventListener("mousedown", (e) => {
  if (!selTip.hidden && !selTip.contains(e.target)) hideSelTip();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideSelTip();
});
document.addEventListener("selectionchange", () => {
  if (!selEval) return;
  const ds = window.getSelection();
  if (ds && ds.anchorNode && selTip.contains(ds.anchorNode)) return;
  const r = selectionRequest();
  if (!r || r.key !== selEval.key) {
    selEval = null;
    hideSelTip();
  }
});
function selEvalPauseChanged() {
  selPauseGen++;
  selEval = null;
  hideSelTip();
  if (paneSelection(codeOriginal) || paneSelection(codeRecovered)) scheduleSelEval();
}
const waitUntil = async (fn, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return fn();
};
function scriptLi(sc) {
  const kids = Array.from(scriptListEl.children);
  return kids.find((el) => el.__obScript === sc) ?? (sc.url ? kids.find((el) => el.title === sc.url) : void 0);
}
function revealOffset(sc, offset) {
  const s = sc;
  const leftLine = s._formatted ? lineForOffset(s._formattedOrigins, offset) : lineForOffset(lineStartOffsets(sc.source), offset);
  const rightLine = typeof sc.recovered === "string" ? lineForOffset(s._recoveredOrigins, offset) : -1;
  return { left: flashRow(codeOriginal, leftLine), right: flashRow(codeRecovered, rightLine) };
}
function flashRow(pre, line, sticky = false) {
  if (line < 0) return false;
  revealLine(pre, line);
  const row = paneRow(pre, line);
  if (!row) return false;
  pre.querySelectorAll("tr.code-row.jump-line").forEach((r) => r.classList.remove("jump-line"));
  row.classList.add("jump-line");
  scrollRowToCenter(pre, row);
  if (!sticky) setTimeout(() => row.classList.remove("jump-line"), 2500);
  return true;
}
for (const pre of [codeOriginal, codeRecovered]) {
  pre.addEventListener("mousedown", () => {
    pre.querySelectorAll("tr.code-row.jump-line").forEach((r) => r.classList.remove("jump-line"));
    clearLocate(pre);
  });
}
async function jumpToFunction(loc, fromRight = false) {
  const ds = discoveredScripts.get(loc.scriptId);
  const sc = ds && typeof ds.source === "string" ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === loc.scriptId);
  if (!sc) return "这个函数所在的脚本不在左侧列表里（可能是页面动态生成的代码）";
  const sl = ds?.startLine ?? sc.startLine ?? 0;
  const scol = ds?.startColumn ?? sc.startColumn ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - scol : loc.columnNumber;
  const starts = lineStartOffsets(sc.source);
  if (line < 0 || line >= starts.length || col < 0) return "位置不在这个脚本里";
  const offset = starts[line] + col;
  if (activeScript !== sc) {
    selectScriptSoon(sc, scriptLi(sc));
    const ok = await waitUntil(() => activeScript === sc && paneCodeText(codeOriginal) === (sc._formatted ?? sc.source), 2e4);
    if (!ok) return "脚本还在加载，稍后再点一次";
  }
  if (fromRight && typeof sc.recovered !== "string") {
    setStatus("正在生成 " + shortUrl(sc.url) + " 的还原视图…");
    try {
      const { view, committed } = await refreshRestoredView(sc);
      if (committed) setStatus("✅ " + shortUrl(sc.url) + " 的还原视图（跳到定义时自动生成）— 运行时替换 " + view.runtime.applied.length + " 处，静态化简 " + (view.changes.length - view.runtime.applied.length) + " 处");
    } catch (e) {
      rtLog("warn", "跳到定义：生成还原视图失败：" + String(e?.message ?? e));
    }
    await waitUntil(() => activeScript === sc && typeof sc.recovered === "string" && paneCodeText(codeRecovered) === sc.recovered, 2e4);
  }
  const showRight = fromRight && typeof sc.recovered === "string";
  await ensurePaneVisible(showRight ? codeRecovered : codeOriginal);
  const r = revealOffset(sc, offset);
  return (showRight ? r.right : r.left || r.right) ? "" : "没能在" + (showRight ? "还原后代码" : "两栏") + "里找到这一行";
}
function backToPause() {
  const pm = pauseMark;
  if (!pm) return false;
  const sc = scripts.find((x) => x.url === pm.url && x.source === pm.source);
  if (!sc) return false;
  if (activeScript !== sc) selectScriptSoon(sc, scriptLi(sc));
  else applyPauseMark(sc, true);
  return true;
}
document.querySelector(".dock-tab[data-pane='manual']")?.addEventListener("click", () => {
  backToPause();
});
const manBack = document.createElement("button");
manBack.className = "btn btn-sm man-back";
manBack.textContent = "⏸ 回到断点";
manBack.title = "两栏回到断点所在的行";
manBack.hidden = true;
manBack.addEventListener("click", () => {
  backToPause();
});
(document.getElementById("btn-dock-side") ?? document.getElementById("btn-dock-toggle"))?.before(manBack);
function updateBackToPause() {
  manBack.hidden = !pauseMark;
}
const REQ_MAX = 300;
const requests = [];
let reqSelected = null;
let reqDirty = false;
let reqTimer = null;
const reqListEl = document.getElementById("req-list");
const reqDetailEl = document.getElementById("req-detail");
const reqCountEl = document.getElementById("req-count");
const reqBadgeEl = document.getElementById("dock-req-badge");
const reqFilterEl = document.getElementById("req-filter");
const REQ_SPLIT_KEY = "ob_recover_req_split_v2";
const reqBodyEl = document.getElementById("req-body");
const reqListColEl = document.getElementById("req-list-col");
const reqSplitEl = document.getElementById("req-split");
{
  const saved = Number(localStorage.getItem(REQ_SPLIT_KEY));
  if (reqListColEl && Number.isFinite(saved) && saved >= 160) reqListColEl.style.width = saved + "px";
}
reqSplitEl?.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || !reqBodyEl || !reqListColEl) return;
  e.preventDefault();
  const left = reqBodyEl.getBoundingClientRect().left;
  reqSplitEl.classList.add("dragging");
  document.body.classList.add("req-resizing");
  const move = (ev) => {
    const max = Math.max(160, reqBodyEl.clientWidth - 200);
    reqListColEl.style.width = Math.round(Math.min(max, Math.max(160, ev.clientX - left))) + "px";
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    reqSplitEl.classList.remove("dragging");
    document.body.classList.remove("req-resizing");
    localStorage.setItem(REQ_SPLIT_KEY, String(parseInt(reqListColEl.style.width, 10) || ""));
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
});
const REQ_LIST_CLOSED_KEY = "ob_recover_req_list_closed";
const reqRailEl = document.getElementById("req-list-rail");
const reqRailCountEl = document.getElementById("req-rail-count");
function setReqListOpen(open) {
  if (!reqBodyEl) return;
  reqBodyEl.dataset.list = open ? "open" : "closed";
  if (reqRailEl) reqRailEl.hidden = open;
}
setReqListOpen(localStorage.getItem(REQ_LIST_CLOSED_KEY) !== "1");
document.getElementById("btn-req-collapse")?.addEventListener("click", () => {
  setReqListOpen(false);
  localStorage.setItem(REQ_LIST_CLOSED_KEY, "1");
});
reqRailEl?.addEventListener("click", () => {
  setReqListOpen(true);
  localStorage.removeItem(REQ_LIST_CLOSED_KEY);
});
const LIB_URL = /(jquery|zepto|axios|vendors?[.~-]|polyfill|chunk-vendors|vue(\.runtime)?([.-]\w+)*\.js|react(-dom)?[.-]|lodash|underscore|sentry|gtag|analytics|\/hm\.js|umi\.|framework[.-])/i;
function reqPaneVisible() {
  const dock = document.getElementById("dock");
  const pane = document.querySelector(".dock-pane[data-pane=requests]");
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === "true";
}
const REQ_CATS = [
  { key: "xhr", label: "Fetch/XHR", tip: "XHR、fetch，和页面脚本发出的 JSONP（脚本插入的 <script>）、sendBeacon、EventSource" },
  { key: "doc", label: "文档", tip: "页面和 iframe 的 HTML" },
  { key: "css", label: "CSS", tip: "样式表" },
  { key: "js", label: "JS", tip: "HTML 里写的脚本（页面脚本插入的 JSONP 算在 Fetch/XHR 里）" },
  { key: "font", label: "字体", tip: "字体文件" },
  { key: "img", label: "图片", tip: "图片（img、背景图、图片打点）" },
  { key: "media", label: "媒体", tip: "音频、视频" },
  { key: "manifest", label: "清单", tip: "Web 应用清单（manifest）" },
  { key: "ws", label: "套接字", tip: "WebSocket 连接（建连接时的地址和调用栈）" },
  { key: "wasm", label: "Wasm", tip: "返回的是 WebAssembly 模块（application/wasm）" },
  { key: "other", label: "其他", tip: "别的类型（预取、CORS 预检、文本轨道……）" }
];
const REQ_TYPES_KEY = "ob_recover_request_types";
function reqCatOf(r) {
  const t = r.type;
  if (/wasm/i.test(r.mimeType ?? "")) return "wasm";
  if (t === "XHR" || t === "Fetch" || t === "Ping" || t === "EventSource") return "xhr";
  if ((t === "Script" || t === "Other") && r.initiatorType === "script" && r.frames.length) return "xhr";
  if (t === "Script") return "js";
  if (t === "Document") return "doc";
  if (t === "Stylesheet") return "css";
  if (t === "Font") return "font";
  if (t === "Image") return "img";
  if (t === "Media") return "media";
  if (t === "Manifest") return "manifest";
  if (t === "WebSocket") return "ws";
  return "other";
}
function loadReqTypes() {
  try {
    const v = JSON.parse(localStorage.getItem(REQ_TYPES_KEY) ?? "null");
    if (Array.isArray(v)) return new Set(v.filter((x) => REQ_CATS.some((c) => c.key === x)));
  } catch {
  }
  return new Set(localStorage.getItem("ob_recover_hide_image_requests") === "0" ? ["xhr", "img"] : ["xhr"]);
}
const reqTypes = loadReqTypes();
const reqTypeBoxes = Array.from(document.querySelectorAll("#opt-req-types input[data-req-type]"));
function syncReqTypeBoxes() {
  for (const b of reqTypeBoxes) b.checked = b.dataset.reqType === "all" ? REQ_CATS.every((c) => reqTypes.has(c.key)) : reqTypes.has(b.dataset.reqType);
}
syncReqTypeBoxes();
for (const b of reqTypeBoxes) {
  b.addEventListener("change", () => {
    const k = b.dataset.reqType;
    if (k === "all") {
      reqTypes.clear();
      if (b.checked) for (const c of REQ_CATS) reqTypes.add(c.key);
    } else if (b.checked) reqTypes.add(k);
    else reqTypes.delete(k);
    localStorage.setItem(REQ_TYPES_KEY, JSON.stringify([...reqTypes]));
    syncReqTypeBoxes();
    updateRequestCounts();
    renderRequestList();
  });
}
const shownCat = (r) => reqTypes.has(reqCatOf(r));
function listedRequests() {
  return requests.filter(shownCat);
}
const cookieSetters = /* @__PURE__ */ new Map();
function onSetCookie(ev) {
  const time = Date.now();
  for (const c of ev.cookies) {
    const list2 = cookieSetters.get(c.name) ?? [];
    list2.push({ url: ev.url, type: ev.resourceType, status: ev.status, time, httpOnly: c.httpOnly, document: ev.resourceType === "Document", ...ev.documentURL && ev.documentURL !== ev.url ? { frameUrl: ev.documentURL } : {} });
    if (list2.length > 20) list2.splice(0, list2.length - 20);
    cookieSetters.set(c.name, list2);
  }
  if (cookieSetters.size > 500) cookieSetters.delete(cookieSetters.keys().next().value);
}
function cookieSetBy(name) {
  return [...cookieSetters.get(name) ?? []].sort((a, b) => a.time - b.time);
}
function updateRequestCounts() {
  const n = listedRequests().length;
  if (reqCountEl) reqCountEl.textContent = String(n);
  if (reqBadgeEl) reqBadgeEl.textContent = n ? String(n) : "";
  if (reqRailCountEl) reqRailCountEl.textContent = n ? String(n) : "";
}
function scheduleRequests() {
  reqDirty = true;
  if (reqTimer !== null) return;
  reqTimer = window.setTimeout(() => {
    reqTimer = null;
    updateRequestCounts();
    if (reqPaneVisible()) {
      reqDirty = false;
      renderRequestList();
    }
  }, 300);
}
{
  const dock = document.getElementById("dock");
  if (dock) new MutationObserver(() => {
    if (reqDirty && reqPaneVisible()) {
      reqDirty = false;
      renderRequestList();
    }
  }).observe(dock, { attributes: true, subtree: true, attributeFilter: ["data-open", "data-pane", "hidden"] });
}
reqFilterEl?.addEventListener("input", () => renderRequestList());
const pendingCookies = /* @__PURE__ */ new Map();
function onRequestCookies(requestId, cookies, httpOnly) {
  const r = requests.find((x) => x.requestId === requestId);
  if (r) {
    if (cookies.length) r.cookies = cookies;
    if (httpOnly?.length) r.httpOnlyCookies = httpOnly;
    if (reqSelected === requestId) renderRequestDetail(r);
    return;
  }
  pendingCookies.set(requestId, { cookies, ...httpOnly?.length ? { httpOnly } : {} });
  if (pendingCookies.size > 200) pendingCookies.delete(pendingCookies.keys().next().value);
}
function onNetworkRequest(r) {
  const ck = pendingCookies.get(r.requestId);
  if (ck) {
    if (ck.cookies.length) r.cookies = ck.cookies;
    if (ck.httpOnly?.length) r.httpOnlyCookies = ck.httpOnly;
    pendingCookies.delete(r.requestId);
  }
  requests.push(r);
  if (callRec.active && (reqCatOf(r) === "xhr" || r.postData !== void 0)) scheduleExpand();
  if (requests.length > REQ_MAX) {
    const i = requests.findIndex((x) => !shownCat(x));
    if (i >= 0 && i < requests.length - 1) {
      requests.splice(i, 1);
      scheduleRequests();
      return;
    }
    requests.splice(0, requests.length - REQ_MAX);
  }
  scheduleRequests();
}
function clearRequests(keepFrom) {
  const at = keepFrom ? requests.indexOf(keepFrom) : -1;
  const kept = at >= 0 ? requests.slice(at) : [];
  requests.length = 0;
  requests.push(...kept);
  pendingCookies.clear();
  reqSelected = null;
  if (reqDetailEl) reqDetailEl.replaceChildren();
  scheduleRequests();
}
document.getElementById("req-title")?.addEventListener("click", () => {
  const n = requests.length;
  if (n === 0) return;
  clearRequests();
  updateRequestCounts();
  renderRequestList();
  rtLog("info", "已清空请求列表（" + n + " 个）；之后页面发出的请求照常记录");
});
function reqEmpty(text) {
  const d = document.createElement("div");
  d.className = "empty-state";
  d.textContent = text;
  return d;
}
function reqTypeLabel(type, mimeType) {
  if (/wasm/i.test(mimeType ?? "")) return "Wasm";
  return type === "Script" ? "脚本" : type === "Image" ? "图片" : type === "Ping" ? "Beacon" : type === "EventSource" ? "SSE" : type === "Document" ? "文档" : type === "Stylesheet" ? "CSS" : type === "Font" ? "字体" : type === "Media" ? "媒体" : type === "Manifest" ? "清单" : type === "WebSocket" ? "套接字" : type === "XHR" || type === "Fetch" || !type ? "" : "其他";
}
function shortReqUrl(u) {
  try {
    const x = new URL(u);
    return x.pathname + (x.search.length > 60 ? x.search.slice(0, 57) + "…" : x.search);
  } catch {
    return u;
  }
}
function renderRequestList() {
  if (!reqListEl) return;
  const words = (reqFilterEl?.value ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const listed = listedRequests();
  const hidden = requests.length - listed.length;
  const shown = listed.filter((r) => words.every((w) => (r.method + " " + reqTypeLabel(r.type, r.mimeType) + " " + r.url).toLowerCase().includes(w))).reverse();
  const hiddenNote = () => {
    if (!hidden) return [];
    const d = document.createElement("div");
    d.className = "req-hidden-note";
    d.textContent = "已隐藏 " + hidden + " 个请求（这些类型没勾选）";
    d.title = "点这里打开设置（设置 → 请求 → 列出哪些类型的请求）";
    d.addEventListener("click", () => document.getElementById("btn-settings")?.click());
    return [d];
  };
  const want = shown.length === 0 ? [reqEmpty(listed.length ? "没有匹配的请求" : hidden ? "这里的请求的类型都没勾选，已隐藏" : !reqTypes.size ? "设置里没有勾选要列出的请求类型" : "连接调试器后，页面发出的请求会列在这里（列哪些类型在设置里选，默认 Fetch/XHR）"), ...hiddenNote()] : [...shown.map(requestRow), ...hiddenNote()];
  let cur = reqListEl.firstElementChild;
  for (const el of want) {
    if (cur === el) {
      cur = cur.nextElementSibling;
      continue;
    }
    reqListEl.insertBefore(el, cur);
  }
  while (cur) {
    const next = cur.nextElementSibling;
    cur.remove();
    cur = next;
  }
}
const reqRowOf = /* @__PURE__ */ new WeakMap();
function requestRow(r) {
  let row = reqRowOf.get(r);
  if (!row) {
    const made = document.createElement("div");
    made.className = "req-row";
    made.title = r.method + " " + r.url;
    const m = document.createElement("span");
    m.className = "req-method m-" + r.method.toLowerCase().replace(/[^a-z]/g, "");
    m.textContent = r.method;
    const u = document.createElement("span");
    u.className = "req-url";
    u.textContent = shortReqUrl(r.url);
    made.append(m);
    const kind = reqTypeLabel(r.type, r.mimeType);
    if (kind) {
      const k = document.createElement("span");
      k.className = "req-kind";
      k.textContent = kind;
      made.append(k);
    }
    made.append(u);
    made.addEventListener("click", () => {
      reqSelected = r.requestId;
      reqListEl?.querySelectorAll(".req-row.active").forEach((x) => x.classList.remove("active"));
      made.classList.add("active");
      renderRequestDetail(r);
    });
    reqRowOf.set(r, made);
    row = made;
  }
  row.classList.toggle("active", r.requestId === reqSelected);
  return row;
}
let provSeq = 0;
const writersBy = /* @__PURE__ */ new Map();
function wireFieldsOf(r) {
  const ct = (r.headers ?? []).find((h) => h.name.toLowerCase() === "content-type")?.value;
  const req = { method: r.method, url: r.url, headers: r.headers ?? [], ...r.postData !== void 0 ? { postData: { text: r.postData, ...ct ? { mimeType: ct } : {} } } : {} };
  const cookies = (r.cookies ?? []).map((c) => ({ where: "cookie", path: c.name, field: c.name, value: c.value }));
  const all = extractWireFields(req);
  const split = all.some((f) => f.where === "body" || f.where === "form");
  const fields = all.flatMap((f) => {
    if (f.where !== "raw-body") return [f];
    if (split) return [];
    let v = f.value;
    if (/^\s*"/.test(v)) {
      try {
        const s = JSON.parse(v);
        if (typeof s === "string") v = s;
      } catch {
      }
    }
    return [{ ...f, value: v }];
  });
  return [...fields, ...cookies];
}
function provLine(cls, text) {
  const d = document.createElement("div");
  d.className = "req-prov-line " + cls;
  d.textContent = text;
  return d;
}
function provHead(cls, label, text, o = {}) {
  const d = document.createElement("div");
  d.className = "req-prov-line " + cls;
  d.dataset.role = "head";
  const b = document.createElement("span");
  b.className = "req-prov-label";
  b.textContent = label + (text ? "：" : "");
  d.append(b, text);
  if (o.hint) {
    const h = document.createElement("span");
    h.className = "req-prov-hint";
    h.textContent = "（" + o.hint + "）";
    d.appendChild(h);
  }
  if (o.tip) d.title = o.tip;
  return d;
}
function provEvidence(text) {
  const d = provLine("info", text);
  d.dataset.role = "ev";
  return d;
}
function provClick(el, tip, onClick) {
  el.style.cursor = "pointer";
  el.dataset.link = "1";
  el.title = tip;
  el.addEventListener("click", onClick);
  return el;
}
function reqSection(title, tip, count) {
  const box = document.createElement("section");
  box.className = "req-section";
  const h = document.createElement("div");
  h.className = "req-section-title";
  h.textContent = title;
  if (count !== void 0) {
    const c = document.createElement("span");
    c.className = "req-count";
    c.textContent = String(count);
    h.appendChild(c);
  }
  if (tip) h.title = tip;
  const body = document.createElement("div");
  body.className = "req-section-body";
  box.append(h, body);
  return { box, body };
}
function renderRequestFields(r) {
  const { secret, plain } = splitSecretFields(wireFieldsOf(r));
  if (secret.length > 0) prefetchStackViews(r);
  const { box, body } = reqSection("加密字段", "值看起来是页面算出来的字段（按值的样子挑出来的：摘要、密文、编码、签名、随机串）。点一个看它的值、加密方式（核对不出来的写不确定）和写入位置", secret.length);
  const out = document.createElement("div");
  out.className = "req-prov";
  const chipOf = (f, tag) => {
    const b = document.createElement("button");
    b.className = "req-field" + (tag ? "" : " plain");
    const n = document.createElement("span");
    n.className = "req-field-name";
    n.textContent = f.path;
    b.appendChild(n);
    if (tag) {
      const w = document.createElement("span");
      w.className = "req-field-tag";
      w.textContent = tag;
      b.appendChild(w);
    }
    const bin = f.where === "raw-body" && isBinaryString(f.value);
    b.title = bin ? "二进制，" + f.value.length + " 个字节（点开看十六进制）" : f.value.length > 300 ? f.value.slice(0, 300) + "…（共 " + f.value.length + " 个字符）" : f.value;
    b.addEventListener("click", () => {
      box.querySelectorAll(".req-field.active").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      void (f.where === "raw-body" ? showBodyProvenance(r, f, out) : showFieldProvenance(r, f, out));
    });
    return b;
  };
  const groupsOf = (items, cls) => SECRET_GROUPS.flatMap((g2) => {
    const list2 = items.filter((x) => groupOf(x.f.where) === g2.key);
    if (!list2.length) return [];
    const row = document.createElement("div");
    row.className = "req-group " + cls;
    const label = document.createElement("span");
    label.className = "req-group-label";
    label.textContent = g2.label;
    const chips = document.createElement("div");
    chips.className = "req-field-list";
    for (const x of list2.slice(0, 60)) chips.appendChild(chipOf(x.f, x.tag));
    if (list2.length > 60) chips.appendChild(provLine("info", "……共 " + list2.length + " 个，只列前 60 个"));
    row.append(label, chips);
    return [row];
  });
  if (secret.length) body.appendChild(callRecBarEl());
  body.append(...groupsOf(secret, "secret"));
  if (!secret.length) body.appendChild(provLine("info muted", "没有看起来加密的字段"));
  if (r.postDataTruncated) body.appendChild(provLine("warn", r.postData !== void 0 ? "正文太大，只拆了前 32 KB" : "正文太大，没有随请求记录下来"));
  if (plain.length) {
    const more = document.createElement("button");
    more.className = "req-more";
    more.textContent = "其余 " + plain.length + " 个明文字段";
    let rows = null;
    more.addEventListener("click", () => {
      if (rows) {
        rows.forEach((x) => x.remove());
        rows = null;
        more.textContent = "其余 " + plain.length + " 个明文字段";
        return;
      }
      rows = groupsOf(plain.map((f) => ({ f, tag: null })), "plain");
      more.after(...rows);
      more.textContent = "收起明文字段";
    });
    body.appendChild(more);
  }
  body.appendChild(out);
  return box;
}
function frameScriptOffset(fr) {
  const ds = discoveredScripts.get(fr.scriptId);
  const sc = ds && typeof ds.source === "string" ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === fr.scriptId);
  if (!sc) return null;
  const sl = ds?.startLine ?? sc.startLine ?? 0;
  const line = fr.lineNumber - sl;
  const col = fr.lineNumber === sl ? fr.columnNumber - (ds?.startColumn ?? sc.startColumn ?? 0) : fr.columnNumber;
  const starts = lineStartsOfScript(sc);
  if (line < 0 || line >= starts.length || col < 0) return null;
  return { sc, offset: starts[line] + col };
}
const lineStartsCache = /* @__PURE__ */ new WeakMap();
function lineStartsOfScript(sc) {
  const hit = lineStartsCache.get(sc);
  if (hit && hit.source === sc.source) return hit.starts;
  const starts = lineStartOffsets(sc.source);
  lineStartsCache.set(sc, { source: sc.source, starts });
  return starts;
}
const ROLE_TEXT = {
  last: "调用栈上最后一次写入",
  "on-stack": "在调用栈上",
  branch: "在调用栈上的分支里（这次走没走要断点确认）",
  "called-before": "发请求前调用过",
  used: "写进的对象发请求前被用到",
  callback: "回调里写入",
  "after-call": "在发请求那一行之后（这次还没执行到）",
  // 2026-12-04 用户（mytokencap 的 code）：「为什么这里写发请求时不在调用栈上，是什么意思」。这一类只是没法从调用栈确认，不是说不是这里：把「未确认」写在前面
  elsewhere: "未确认是这次请求用的（发请求时不在调用栈上）"
};
const ROLE_TIP = {
  "called-before": "这一行所在的函数在发请求之前就执行完返回了，所以请求发出那一刻的调用栈上没有它；调用它的函数还在调用栈上，调完它才去发的请求。隔了几层的写出中间经过的函数。标了「静态推断」的：有一层调用只是按名字对上的，或者在这次不一定走过的分支里，或者它是传给别的函数的回调。要看它这次算出的值，在这一行下断点再发一次请求",
  used: "这一行把字段写进一个存起来的对象（页面加载时就算好的、几个函数共用的）。写它的代码发请求时早就执行完了，所以调用栈上没有它；调用栈上的函数在发请求之前用到了这个对象。这是静态推断：用到这个对象不等于这次请求用了这个字段。在这一行下断点再发一次请求确认（页面加载时执行的那种，要刷新页面才会停）",
  callback: "这一处所在的函数是传给别的函数的回调（请求拦截器、beforeSend 之类）。它在发请求之前被调用、改完就返回了，所以请求发出那一刻的调用栈上没有它；是不是这次请求用的，在这一行下断点再发一次请求确认",
  elsewhere: "请求发出那一刻，浏览器记下的调用栈（从发出请求的那一行往上，含异步的上一段）里没有这一行所在的函数，也没看出调用栈上的函数在发请求之前调用过它。这不是说不是这里：可能是更早调用过、已经返回的函数，也可能是别的请求用的。在这一行下断点再发一次请求确认"
};
const PROV_SCRIPT_MAX = 6;
const PROV_EXTRA_MAX = 4;
function mayWriteField(sc, field, ignoreCase) {
  const esc2 = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(?:^|[^\\w$])[\"'`]?" + esc2 + "[\"'`]?\\s*(?:[:=,)\\]]|\\+)", ignoreCase ? "i" : "");
  return re.test(sc.source) || typeof sc.recovered === "string" && re.test(sc.recovered);
}
function definesWanted(sc, wanted) {
  const base = (u) => u.replace(/[?#].*$/, "").replace(/^.*[\\/]/, "");
  const ids = [];
  for (const w of wanted) {
    if (w.kind === "import") {
      if (base(sc.url) === base(w.source)) return true;
    } else ids.push(w.module.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  if (!ids.length) return false;
  return new RegExp(`(?:^|[,{\\s])["']?(?:` + ids.join("|") + `)["']?\\s*(?::\\s*(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)|\\([\\w$,\\s]*\\)\\s*\\{)`).test(sc.source);
}
let pageDocsKept = null;
function capturedDocuments() {
  if (pageDocsKept) return Promise.resolve(pageDocsKept);
  return new Promise((resolve) => {
    const docs = [];
    const missing = [];
    let done = false;
    const finish2 = () => {
      if (!done) {
        done = true;
        const got = { docs, missing };
        if (docs.length) pageDocsKept = got;
        resolve(got);
      }
    };
    setTimeout(finish2, 6e3);
    try {
      const iw = inspectedWindow;
      if (typeof iw.getResources !== "function") {
        finish2();
        return;
      }
      iw.getResources((resources) => {
        const listed = (resources ?? []).filter((r) => r && r.type === "document" && /^https?:/.test(String(r.url))).slice(0, 4);
        let left = listed.length;
        if (!left) {
          finish2();
          return;
        }
        for (const r of listed) {
          try {
            r.getContent((content, encoding) => {
              if (typeof content === "string" && content.length > 0 && encoding !== "base64" && content.length <= 5e6) docs.push({ url: String(r.url), content });
              else missing.push(String(r.url));
              if (--left === 0) finish2();
            });
          } catch {
            missing.push(String(r.url));
            if (--left === 0) finish2();
          }
        }
      });
    } catch {
      finish2();
    }
  });
}
let liveHtmlKept = null;
async function pageDocuments() {
  const { docs, missing } = await capturedDocuments();
  if (docs.length && !missing.length) return docs;
  if (!manualPanel || rtStatus !== "connected") return docs;
  if (!liveHtmlKept || Date.now() - liveHtmlKept.at > 3e3) liveHtmlKept = { at: Date.now(), got: await manualPanel.liveHtml() };
  const live = liveHtmlKept.got;
  if ("error" in live || !live.html) return docs;
  const noHash = (u) => u.split("#")[0];
  if (docs.length && !missing.some((u) => noHash(u) === noHash(live.url))) return docs;
  return [...docs, { url: live.url, content: live.html, live: true }];
}
const SERVER_HTML = "服务器生成页面时写进 HTML ";
const SERVER_HTML_NOTE = "页面原样带上（重新打开页面，服务器可能给一个新的）";
function liveHtmlHit(html, find) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<meta\b[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[2] !== void 0) {
      if (/\ssrc\s*=/i.test(m[1] ?? "")) continue;
      const at = find(m[2]);
      if (at >= 0) return { where: "内联脚本", code: m[2], at };
    } else {
      const at = find(m[0]);
      if (at >= 0) return { where: " meta 标签", code: m[0], at };
    }
  }
  return null;
}
const FIELD_WHERE = { query: "query 参数 ", body: "请求体字段 ", form: "表单字段 ", header: "请求头 ", cookie: "Cookie " };
const HASH_CALL = /^(md5|hex_?md5|sha1|sha256|sha512|sha3|sm3|hmac\w*|\w*hmac|sign\w*|\w*sign|signature|getSign\w*|digest|hash\w*)$/i;
const cryptoBy = /* @__PURE__ */ new Map();
async function cryptoOf(sc, restored, code) {
  const key = codeKey(sc, restored, code);
  let got = cryptoBy.get(key) ?? null;
  if (!got) {
    got = await localTry({ job: "crypto", code }, "field", "加密方式核对：分析 " + shortUrl(sc.url) + " 出错");
    if (got) {
      if (cryptoBy.size >= 24) cryptoBy.delete(cryptoBy.keys().next().value);
      cryptoBy.set(key, got);
    }
  }
  return got;
}
const DIGEST_MARK = /d76aa478|3614090360|680876936|e8c7b756|3905402710|389564586|5a827999|1518500249|6ed9eba1|1859775393|428a2f98|1116352408|71374491|1899447441|7380166f|1937774191|4914b2b9|1226093241|79cc4519|2043430169/i;
const DIGEST_PAIRS = [
  [/d76aa478|3614090360|680876936/i, /e8c7b756|3905402710|389564586/i],
  [/5a827999|1518500249/i, /6ed9eba1|1859775393/i],
  [/428a2f98|1116352408/i, /71374491|1899447441/i],
  [/7380166f|1937774191/i, /4914b2b9|1226093241/i]
];
const digestChecked = /* @__PURE__ */ new Set();
async function digestVectorsOf(sc) {
  const have = cryptoVectorsFor(sc);
  if (!manualPanel || sc.source.length > 3e6 || digestChecked.has(cvKey(sc) + ":" + (liveScriptId(sc) ?? ""))) return have;
  try {
    const cr = await cryptoOf(sc, false, sc.source);
    if (!cr) return have;
    const cands = cr.cands.filter((c) => !have.some((h) => h.at === c.at && h.label === c.label && h.result !== "failed")).slice(0, 12);
    const fns = cands.map((c, i) => ({ key: "h" + i, start: c.fn.start, end: c.fn.end, arity: c.fn.arity, names: c.fn.names }));
    if (!fns.length) return have;
    const r = await manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fns, fns.map((x) => ({ id: x.key, target: x.key, expression: "__f(__v)", names: [], value: "abc" })));
    if (!r || !r.success) return have;
    if (digestChecked.size >= 64) digestChecked.clear();
    digestChecked.add(cvKey(sc) + ":" + (liveScriptId(sc) ?? ""));
    const fresh = [];
    for (const x of r.results) {
      const c = cands[Number(x.id.slice(1))];
      if (!c || !x.ok || typeof x.value !== "string") continue;
      fresh.push(standardVectorMatch(c.algo, x.value) ? { at: c.at, label: c.label, algo: c.algo, result: "standard" } : { at: c.at, label: c.label, algo: c.algo, result: "different", got: x.value.slice(0, 130) });
    }
    if (fresh.length) cryptoVectorsBy.set(cvKey(sc), [...have.filter((h) => !fresh.some((x) => x.at === h.at && x.label === h.label)), ...fresh]);
  } catch (err) {
    rtLog("warn", "摘要核对：" + shortUrl(sc.url) + " 出错：" + String(err?.message ?? err));
  }
  return cryptoVectorsFor(sc);
}
function pageName(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url;
  }
}
async function fieldOriginLines(r, f, alive, progress) {
  const out = [];
  const v = f.value;
  const res = { lines: out, settled: false, looked: 0, pageDocs: 0, otherScripts: 0 };
  const settled = () => {
    res.settled = true;
    return res;
  };
  const twin = v.length >= 6 ? wireFieldsOf(r).find((g2) => !(g2.where === f.where && g2.path === f.path) && g2.value === v) : void 0;
  if (twin) out.push(provLine("info", "这个值与" + (FIELD_WHERE[twin.where] ?? "") + twin.path + " 的值完全相同（同一个值带了两处）"));
  const jwt = valueShape(v).jwt;
  if (jwt) {
    out.push(provLine("ok", "这是 JWT。头部和载荷只是 Base64 编码，没有加密；头部写明的签名算法是 " + (jwt.alg || "（没写）") + (jwt.algName ? "（" + jwt.algName + "）" : "") + "，签名 " + jwt.sig.length + " 个字节"));
    out.push(provLine("info", "头部："));
    out.push(bodyBlock(jwt.header, { plain: true }));
    out.push(provLine("info", "载荷："));
    out.push(bodyBlock(jwt.payload, { plain: true }));
  } else {
    const dec = decodeOnly(v);
    if (dec && (dec.text.trim().length >= 16 || /^[[{]/.test(dec.text.trim()))) {
      out.push(provHead("ok", "加密方式", "没有加密，只是编码（" + dec.steps.join(" → ") + "之后就是读得通的文本）"));
      out.push(bodyBlock(dec.text, { plain: true }));
      return settled();
    }
  }
  const inCode = (code) => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || /["'`]/.test(code[at - 1] ?? "") && /["'`\\]/.test(code[at + v.length] ?? "")) return at;
    }
    return -1;
  };
  if (v.length >= 8) {
    const around = (code, at) => ((at > 60 ? "…" : "") + code.slice(Math.max(0, at - 60), at) + (v.length > 48 ? v.slice(0, 48) + "…" : v) + code.slice(at + v.length, at + v.length + 24) + (at + v.length + 24 < code.length ? "…" : "")).replace(/\s+/g, " ");
    const lineOf = (code, at) => code.slice(0, at).split("\n").length;
    for (const sc of scripts) {
      const restored = typeof sc.recovered === "string" && !!restoredPosOf.get(sc);
      const at = inCode(sc.source);
      const rat = at < 0 && restored ? inCode(sc.recovered) : -1;
      if (at < 0 && rat < 0) continue;
      const spot = at >= 0 ? codeSpot(sc, sc.source, at, false) : codeSpot(sc, sc.recovered, rat, true);
      out.push(provClick(provHead("ok", "加密方式", "页面没有算，是写死在脚本里的常量（" + spot.text + "，点这里定位）"), "在代码里定位这个值", spot.jump));
      return settled();
    }
    for (const d of discoveredScripts.values()) {
      if (retiredScriptIds.has(d.scriptId) || typeof d.source !== "string" || d.source.length > 3e6 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
      res.otherScripts++;
      const at = inCode(d.source);
      if (at < 0) continue;
      const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
      out.push(provHead("ok", "加密方式", inline ? SERVER_HTML + "的内联脚本里（" + pageName(d.url) + " 第 " + (d.startLine + lineOf(d.source, at)) + " 行）" : "页面没有算，是" + (d.url ? "脚本 " + shortUrl(d.url) + " 里写着的（第 " + lineOf(d.source, at) + " 行；这个脚本不在左侧列表里）" : "页面运行时生成的一段脚本里写着的（eval 或 new Function 的代码）")));
      out.push(provLine("info", "原文：" + around(d.source, at)));
      if (inline) out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
    progress("正在核对「" + f.path + "」的加密方式：看它是不是写在页面的 HTML 里…");
    const docs = await pageDocuments();
    if (!alive()) return null;
    res.pageDocs = docs.length;
    for (const d of docs) {
      if (d.live) {
        const hit = liveHtmlHit(d.content, inCode);
        if (!hit) continue;
        out.push(provHead("ok", "加密方式", SERVER_HTML + "的" + hit.where + "里（" + pageName(d.url) + "）"));
        out.push(provLine("info", "原文：" + around(hit.code, hit.at)));
        out.push(provEvidence(SERVER_HTML_NOTE));
        return settled();
      }
      const at = inCode(d.content);
      if (at < 0) continue;
      out.push(provHead("ok", "加密方式", SERVER_HTML + "里（" + pageName(d.url) + " 第 " + lineOf(d.content, at) + " 行）"));
      out.push(provLine("info", "原文：" + around(d.content, at)));
      out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
  }
  if (v.length >= 8 && manualPanel) {
    progress("正在核对「" + f.path + "」的加密方式：看它是不是更早的返回内容里给的…");
    const t0 = Date.now();
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && !/^(image|font|media|stylesheet)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? "")).slice(-30).reverse();
    for (const x of earlier) {
      if (Date.now() - t0 > 2500) break;
      const got = await manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ("error" in got || got.base64Encoded) continue;
      res.looked++;
      if (inCode(got.body) < 0) continue;
      out.push(provHead("ok", "加密方式", "页面没有算，是更早的返回内容给的（" + requestLabel({ method: x.method, url: x.url }) + "）"));
      out.push(provEvidence("这个值原样出现在那次的返回内容里：是服务器给的，页面原样带上"));
      return settled();
    }
  }
  return res;
}
async function uuidGenNamed(name, except, alive) {
  const cands = scripts.filter((sc) => sc !== except && sc.source.length <= 3e6 && sc.source.includes(name) && /Math\.random|getRandomValues|randomUUID/.test(sc.source)).slice(0, 6);
  for (const sc of cands) {
    const restored = typeof sc.recovered === "string" && !!restoredPosOf.get(sc);
    const code = restored ? sc.recovered : sc.source;
    const gens = await localTry({ job: "uuid-named", code, names: [name] }, "field", "加密方式核对：在 " + shortUrl(sc.url) + " 里找 " + name + " 出错");
    if (!alive()) return null;
    if (gens?.length) return { gen: gens[0], at: { sc, code, restored } };
  }
  return null;
}
async function uuidVerdictLines(r, f, prepared, alive, progress) {
  const v = f.value.trim();
  if (!/^[0-9a-fA-F-]+$/.test(v) || v.replace(/-/g, "").length !== 32) return [];
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = [.../* @__PURE__ */ new Set([v, ...requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g2) => g2.where === f.where && g2.path === f.path).map((g2) => g2.value.trim()))])];
  for (const p of prepared.slice(0, 8)) {
    if (!p.writers.length) continue;
    progress("正在核对「" + f.path + "」的加密方式：看写进去的值是不是生成 UUID 的函数给的…");
    const got = await localTry({ job: "uuid-sources", code: p.code, offsets: p.writers.slice(0, 12).map((w) => w.start) }, "field", "加密方式核对：在 " + shortUrl(p.sc.url) + " 里找生成 UUID 的函数出错");
    if (!alive()) return null;
    for (const s of got ?? []) {
      let gen = s.gen;
      let at = { sc: p.sc, code: p.code, restored: p.restored };
      if (!gen && s.unresolved) {
        const other = await uuidGenNamed(s.unresolved, p.sc, alive);
        if (!alive()) return null;
        if (other) {
          gen = other.gen;
          at = other.at;
        }
      }
      if (!gen) continue;
      const layout = uuidLayoutAfter(gen.layout, s.transforms);
      if (vals.every((x) => uuidFits(x, layout))) return uuidLines(gen, s, layout, at, vals.length);
    }
  }
  return [];
}
function uuidLines(g2, s, layout, at, n) {
  const v = g2.layout.version;
  const head = v ? "UUID（第 " + v.digit + " 版" + (g2.random ? "，随机生成" : "") + "）" : "UUID（随机生成；这种写法没有设版本位）";
  const spot = codeSpot(at.sc, at.code, g2.start, at.restored);
  const who = g2.name || (g2.how === "randomUUID" ? "crypto.randomUUID()" : "写入位置这里的代码");
  const tr = s.transforms.map((x) => x === "upper" ? "转成大写" : x === "lower" ? "转成小写" : "去掉连字符");
  return [
    provHead("ok", "加密方式", head),
    provLink("info", "生成它的是 " + who + "（" + spot.text + "，点这里定位）" + (s.steps.length ? "：" + s.steps.join("，") : ""), "在代码里定位生成它的函数", spot.jump),
    // randomUUID、uuid 库的写法本身已经说了是第 4 版，不再重复
    provEvidence("依据：" + uuidHowText(g2) + (g2.how === "randomUUID" || g2.how === "bytes" ? "" : "——" + uuidKindText(g2)) + (tr.length ? "；生成之后又" + tr.join("、") : "") + "。" + (n > 1 ? "同一接口的 " + n + " 个值都符合" : "这个值符合") + "这个格式：" + uuidLayoutText(layout)),
    ...g2.random ? [provEvidence("它是随机生成的，不由请求里的别的值算出来：每次请求都不一样")] : []
  ];
}
async function fieldVerdictLines(r, f, prepared, origin, recorded, alive, progress, why = []) {
  const out = [...origin.lines];
  const v = f.value;
  const shape = valueShape(v);
  const fields = wireFieldsOf(r);
  const uuid = await uuidVerdictLines(r, f, prepared, alive, progress);
  if (!alive() || uuid === null) return null;
  if (uuid.length) return [...out, ...uuid];
  progress("正在核对「" + f.path + "」的加密方式：用请求里的值在本地重算…");
  await new Promise((res) => setTimeout(res, 0));
  if (!alive()) return null;
  const atoms = requestAtoms(fields, { method: r.method, url: r.url, ...r.postData !== void 0 ? { postData: r.postData } : {} }, f);
  const salts = [];
  const saltAt = /* @__PURE__ */ new Map();
  const variantsOf2 = /* @__PURE__ */ new Map();
  const findingsOf = /* @__PURE__ */ new Map();
  const allFindings = [];
  const modified = [];
  const addFindings = (sc, fs) => {
    findingsOf.set(sc, fs);
    variantsOf2.set(sc, variantsFromFindings(fs));
    if (fs.length) allFindings.push(fs);
    for (const x of fs) if (x.status === "modified" && x.modified.length) modified.push({ sc, f: x });
  };
  for (const p of prepared.slice(0, 8)) {
    const lits = await localTry({ job: "salts", code: p.code, offsets: p.writers.slice(0, 6).map((w) => w.start), hashCall: HASH_CALL.source }, "field", "加密方式核对：分析 " + shortUrl(p.sc.url) + " 出错");
    if (!alive()) return null;
    for (const x of lits ?? []) {
      if (typeof x.text !== "string" || x.text === v || salts.length >= 400) continue;
      salts.push({ label: x.from, text: x.text, kind: "salt" });
      if (x.at !== void 0 && !saltAt.has(x.text)) saltAt.set(x.text, { sc: p.sc, code: p.code, at: x.at, restored: p.restored });
    }
    const cr = await cryptoOf(p.sc, p.restored, p.code);
    if (!alive()) return null;
    if (cr) addFindings(p.sc, cr.findings);
  }
  const libs = scripts.filter((sc) => !prepared.some((x) => x.sc === sc) && sc.source.length <= 3e6 && DIGEST_MARK.test(sc.source)).map((sc) => ({ sc, odd: DIGEST_PAIRS.some(([a, b]) => a.test(sc.source) !== b.test(sc.source)) })).sort((a, b) => Number(b.odd) - Number(a.odd)).slice(0, 8).map((x) => x.sc);
  for (const sc of libs) {
    if (!cryptoBy.has(codeKey(sc, false, sc.source))) progress("正在核对「" + f.path + "」的加密方式：看 " + shortUrl(sc.url) + " 里摘要算法的常量…");
    const cr = await cryptoOf(sc, false, sc.source);
    if (!alive()) return null;
    if (cr) addFindings(sc, cr.findings);
  }
  salts.sort((a, b) => Number(/^[a-z]+$/i.test(a.text) || a.text.length < 4) - Number(/^[a-z]+$/i.test(b.text) || b.text.length < 4));
  if (shape.jwt) {
    const key = jwtKeyAmong(shape.jwt, salts);
    const at = key ? saltAt.get(key.text) : void 0;
    if (key) {
      out.push(provHead("ok", "加密方式", shape.jwt.algName + "，JWT 是页面自己签的（密钥 = " + key.label + "，消息 = 头部.载荷）"));
      if (at) {
        const spot = codeSpot(at.sc, at.code, at.at, at.restored);
        out.push(provLink("info", key.label + " 写在 " + spot.text + "（点这里定位）", "在代码里定位这个字面量", spot.jump));
      }
      out.push(provEvidence("依据：在本地重算出的签名与它的第三段一个字节不差"));
      return out;
    }
    out.push(provHead("warn", "加密方式（签名的密钥）", "不确定"));
    out.push(provEvidence(/^HS/.test(shape.jwt.alg) ? "写入位置和摘要调用附近的 " + salts.length + " 个字面量当密钥都算不出这个签名：密钥不在脚本里（通常在服务器上，JWT 是服务器签发的）" : "头部写的是 " + (shape.jwt.alg || "（没写）") + "，签名用的是私钥，页面里不会有"));
    return out;
  }
  const dg = await localTry({ job: "digest", value: v, atoms: [...atoms, ...salts], findings: allFindings, maxMs: 1500 }, "field", "加密方式核对：重算摘要出错");
  if (!alive()) return null;
  if (dg && dg.match) {
    const m = dg.match;
    out.push(provHead("ok", "加密方式", (m.hmac ? "HMAC-" : "") + m.kindName + (m.changes ? "（不是标准的：常量改过，改的地方见下面）" : "（标准的）")));
    out.push(provLine("info", "这个值 = " + m.text));
    for (const x of m.values) out.push(provLine("info", "其中 " + x));
    for (const a of m.atoms) {
      const at = a.kind === "salt" ? saltAt.get(a.text) : void 0;
      if (!at) continue;
      const spot = codeSpot(at.sc, at.code, at.at, at.restored);
      out.push(provLink("info", a.label + " 写在 " + spot.text + "（点这里定位）", "在代码里定位这个字面量", spot.jump));
    }
    for (const c of m.changes ?? []) out.push(provLine("warn", "与标准 " + m.kindName.replace("改过的 ", "") + " 不同的地方：" + c + "（别的都与标准相同：只换这几个常量就算出了线上的值）"));
    out.push(provEvidence("依据：用这次请求里的值在本地" + (m.changes ? "按改过的常量" : "按标准实现") + "重算，结果与这个值一个字符不差"));
    return out;
  }
  let cipher = null;
  if (shape.bytes && shape.bytes.length >= 8) {
    const list2 = [...prepared.map((p) => p.sc), ...scripts.filter((sc) => !prepared.some((p) => p.sc === sc) && sc.source.length <= 3e6)];
    cipher = await localDecrypt(v, list2, /* @__PURE__ */ new Set(), alive, progress, "encrypt", Date.now() + 5e3);
    if (!alive() || !cipher) return null;
    if (cipher.hit) {
      const h = cipher.hit;
      const place = cipher.site ? await codePlaceRows(cipher.site.u, { start: cipher.site.site.start, end: cipher.site.site.end, fn: cipher.site.site.fn ? cipher.site.site.fn.label : "顶层" }, "加密", "field", alive) : [];
      if (!place) return null;
      out.push(...localHitLines(cipher, "", !place.length), ...place);
      if (h.text !== null) {
        out.push(provHead("info", "解开后的明文", "", h.compressed ? { hint: "解密后还有一层 " + h.compressed + " 压缩，已经解压" } : {}));
        out.push(bodyBlock(h.text, { plain: true }));
      }
      return out;
    }
  }
  out.push(provHead("warn", "加密方式", "不确定"), ...why);
  const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
  if (recorded?.note && !why.length) out.push(provLine("info", recorded.note));
  if (recorded?.process?.length) out.push(...recorded.process);
  if (recorded?.note || why.length || during && callRec.points + callRec.seeds === 0) ;
  else if (during) {
    out.push(provLine("info", "这次请求是记录期间发的，记录着的 " + (callRec.points + callRec.seeds) + " 个函数一次都没有被调用：算它的函数不在记录着的函数里（名字被压缩了，或算法是页面自己写的），再发请求也一样。" + (callRec.seeds ? "已经在从写「" + callRec.seedField + "」的函数往里追，它们这次也没有被调用：这次请求走的不是找到的那个写入位置" : "停止记录后点「再记录」，会从这个字段的写入位置所在的函数往里追（要先在下面找到它的写入位置）")));
  }
  if (callRec.active) {
    if (!recorded?.note && !during) out.push(provLine("info", "正在记录加密调用：这次请求是开始记录之前发的。让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的这个字段"));
  } else {
    out.push(actionLink("要确定它的加密位置和算法：点这里开始记录加密调用，然后让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的这个字段", "在脚本里认出的摘要、HMAC、加密、签名函数上记录页面的调用（只读，不改页面）", () => {
      void startCallRecording();
    }));
  }
  const sized = shape.bytes ? digestsOfSize(shape.bytes.length) : [];
  if (sized.length) out.push(provEvidence("值是 " + shape.text + "：" + sized.join("、") + " 的输出是这么长，但别的 " + shape.bytes.length * 8 + " 位的值（截短的摘要、随机数、密文）也是，只凭长度定不了"));
  if (dg && dg.kinds.length) {
    out.push(provEvidence("重算摘要：用这次请求里的 " + atoms.length + " 个值" + (salts.length ? "、写入位置和摘要调用附近的 " + salts.length + " 个字面量" : "") + "，按 " + dg.kinds.join("、") + "（连同 HMAC、套两层）的常见拼法在本地算了 " + dg.tried + " 次，没有一次算出这个值" + (dg.timedOut ? "（组合太多，没试完）" : "") + "——输入里有请求之外的东西（密钥、设备信息、别的接口给的值、随机数），或者算法不是标准的"));
  }
  if (cipher) {
    out.push(provEvidence(cipher.used.length ? "当密文解：" + cipher.used.length + " 个脚本里的 " + cipher.siteCount + " 处加密调用附近的 " + cipher.literals + " 个字面量" + (cipher.live ? "、加密函数闭包里读到的 " + cipher.live + " 个值" : "") + "当密钥，按标准的 AES / SM4 / 3DES / DES / RC4 试了 " + cipher.tried + " 种组合，都解不开" + (shape.bytes && shape.bytes.length <= 32 ? "（密文只有 " + shape.bytes.length + " 个字节：这么多组合里碰巧解出几个可见字符的不算，要填充和明文加起来的证据足够才算）" : "") : "当密文解：脚本里没找到写成 x.encrypt(…) 的加密调用，没有可以试的密钥"));
  }
  const checked = [.../* @__PURE__ */ new Set([...modified.map((x) => x.sc), ...prepared.map((x) => x.sc), ...libs])].slice(0, 8);
  for (const sc of checked) {
    progress("正在核对「" + f.path + "」的加密方式：" + shortUrl(sc.url) + " 里的摘要函数用固定输入核对（只读）…");
    const vectors = await digestVectorsOf(sc);
    if (!alive()) return null;
    for (const cv of vectors) {
      if (cv.result === "failed") continue;
      const mine = (variantsOf2.get(sc) ?? []).filter((k) => k.name === "改过的 " + cv.algo);
      const hit = cv.result === "different" && cv.got ? mine.find((k) => variantMatches(k, "abc", cv.got)) : void 0;
      const known = (findingsOf.get(sc) ?? []).some((x) => x.algo === cv.algo);
      const say2 = cv.result === "standard" ? provEvidence : (t) => provLine("warn", t);
      out.push(say2(shortUrl(sc.url) + " 里的 " + cv.label + ' 在页面里用固定输入 "abc" 核对过：' + (cv.result === "standard" ? "与标准 " + cv.algo + " 相同（这个字段是不是它算的，要在写入位置下断点看）" : "结果是 " + (cv.got ?? "") + "，与标准 " + cv.algo + " 不同。" + (hit ? "改的地方是：" + hit.changes.join("；") + "——把标准实现的这几个常量换掉，本地算出的结果与页面的相同，别处没改" : mine.length ? "脚本里与标准不同的常量（" + mine.flatMap((k) => k.changes ?? []).slice(0, 4).join("；") + "）换进标准实现后，本地算出的结果与页面的仍然不同：别处也改了，改了哪里不确定" : known ? "脚本里认出的 " + cv.algo + " 常量都与标准相同，改的不是这些常量（移位、轮函数、填充或输出的写法），改了哪里不确定" : "脚本里没认出它的常量表（可能是运行时算出来的），改了哪里不确定"))));
    }
  }
  for (const x of modified.slice(0, 4)) {
    if (cryptoVectorsFor(x.sc).some((cv) => cv.algo === x.f.algo && cv.result !== "failed")) continue;
    out.push(provLine("warn", shortUrl(x.sc.url) + " 里像 " + x.f.algo + " 的" + x.f.part + "有 " + x.f.modified.length + " 个与标准不同：" + x.f.modified.slice(0, 3).map((m) => "0x" + m.expected.toString(16).padStart(8, "0") + " 写成了 0x" + m.found.toString(16).padStart(8, "0")).join("、") + "（没能在页面里用固定输入核对：改的是不是只有这几处不确定）"));
  }
  return out;
}
const cryptoCalls = [];
const CRYPTO_CALLS_MAX = 3e3;
const CALL_POINTS_MAX = 160;
const TRACE_DEPTH_MAX = 5;
const TRACE_POINTS_MAX = 160;
const callRec = {
  active: false,
  starting: false,
  points: 0,
  scripts: 0,
  seeds: 0,
  traced: 0,
  seedField: "",
  startedAt: 0,
  stoppedAt: 0,
  note: "",
  /** 盯着的浏览器自带函数（写给人看的）；hooked：其中有页面在记录前就换掉了的（盯的是换上去的函数） */
  watching: "",
  hooked: ""
};
let callRecReply = null;
let callRecBar = null;
const ENTRY_SCAN_MAX = 8e6;
const CRYPTO_ENTRY_MARK = /_createHmacHelper|_createHelper|decrypt|decipher|mod_?pow|pow(?:er)?_?mod|mod_?exp|exp_?mod|powm|md5|sha_?(?:1|224|256|384|512)|sm3|hmac|encrypt|sign(?:ature)?\b|1732584193|67452301|1779033703|6a09e667|1937774191|7380166f|909522486|36363636/i;
const entriesBy = /* @__PURE__ */ new Map();
const recPoints = [];
const recKeyTo = /* @__PURE__ */ new Map();
const recAdds = /* @__PURE__ */ new Map();
let recAddSeq = 0;
let traceSeedsFor = null;
const recKey = (sc, d, bodyStart) => (/^https?:/.test(sc.url) ? sc.url : "id:" + d.scriptId) + "#" + bodyStart;
const nestedIn = (b, a) => a.in !== void 0 && a.out !== void 0 && b.in !== void 0 && b.out !== void 0 && a.in < b.in && b.out < a.out;
function tracedPoint(sc, d, fn, label) {
  const start = cdpPosOf(sc, fn.bodyStart, d), end = cdpPosOf(sc, fn.end, d);
  if (!start || !end) return null;
  return { key: recKey(sc, d, fn.bodyStart), point: { label, kind: "traced", what: "fn", scriptId: d.scriptId, .../^https?:/.test(sc.url) ? { url: sc.url } : {}, start, end, ...fn.callees.length ? { resolve: fn.callees } : {} } };
}
function onCallRecordResponse(msg) {
  if (msg?.type === "call-record-add-response") {
    const g2 = recAdds.get(Number(msg.id));
    recAdds.delete(Number(msg.id));
    g2?.(msg.data ?? null);
    return;
  }
  const f = callRecReply;
  callRecReply = null;
  f?.(msg?.data ?? null);
}
function onCallRecordEvent(ev) {
  if (ev.kind === "call-record-rows") {
    for (const row of ev.rows) (row.kind === "native" || row.kind === "hook" ? nativeCalls : cryptoCalls).push(row);
    if (cryptoCalls.length > CRYPTO_CALLS_MAX) cryptoCalls.splice(0, cryptoCalls.length - CRYPTO_CALLS_MAX);
    if (nativeCalls.length > NATIVE_CALLS_MAX) nativeCalls.splice(0, nativeCalls.length - NATIVE_CALLS_MAX);
    scheduleExpand();
  } else if (ev.kind === "call-record-found") {
    void onCallFound(ev.point, ev.found, ev.tried);
    return;
  } else if (ev.kind === "call-record-muted") {
    const m = recPoints[ev.point];
    if (m) m.muted = ev.why;
    return;
  } else {
    callRec.active = false;
    callRec.stoppedAt = Date.now();
    callRec.note = "记录已停止（" + ev.reason + "）";
    for (const g2 of recAdds.values()) g2(null);
    recAdds.clear();
    rtLog("info", "记录加密调用已停止（" + ev.reason + "），这一次共记录 " + ev.total + " 次调用");
  }
  updateCallRecBar();
}
async function onCallFound(index, found, tried) {
  const meta = recPoints[index];
  if (!meta) return;
  meta.resolved = { found: found.length, tried };
  if (meta.depth < 0 || meta.depth >= TRACE_DEPTH_MAX || !found.length) return;
  const bySc = /* @__PURE__ */ new Map();
  for (const fd of found) {
    const at = frameScriptOffset(fd);
    if (!at || at.sc.source.length > 3e6) {
      meta.unlisted++;
      continue;
    }
    const l = bySc.get(at.sc) ?? [];
    l.push({ offset: at.offset, expr: fd.expr });
    bySc.set(at.sc, l);
  }
  const pending = [];
  for (const [sc, list2] of bySc) {
    const d = runtimeOf(sc);
    if (!d) {
      meta.unlisted += list2.length;
      continue;
    }
    const fns = await localTry({ job: "trace-fns", code: sc.source, at: list2.map((x) => ({ offset: x.offset, mode: "loc" })) }, "rec", "记录加密调用：看 " + shortUrl(sc.url) + " 里的函数出错");
    if (recPoints[index] !== meta) return;
    list2.forEach((x, k) => {
      const fn = fns?.[k] ?? null;
      if (!fn) {
        meta.unlisted++;
        return;
      }
      const tp = tracedPoint(sc, d, fn, "函数 " + (fn.name || x.expr) + "（" + shortUrl(sc.url) + "）");
      if (!tp) return;
      const known = recKeyTo.get(tp.key);
      if (known !== void 0) {
        if (known !== index && !meta.kids.includes(known)) meta.kids.push(known);
        return;
      }
      if (!pending.some((p) => p.key === tp.key)) pending.push(tp);
    });
  }
  meta.pending = pending;
  if (meta.depth === 0) await armChildren(index);
  else scheduleExpand();
}
async function armChildren(index) {
  const meta = recPoints[index];
  const list2 = (meta?.pending ?? []).filter((k) => !recKeyTo.has(k.key));
  if (!meta || !meta.pending) return;
  for (const k of meta.pending) {
    const known = recKeyTo.get(k.key);
    if (known !== void 0 && known >= 0 && known !== index && !meta.kids.includes(known)) meta.kids.push(known);
  }
  meta.pending = void 0;
  const send = list2.slice(0, Math.max(0, TRACE_POINTS_MAX - callRec.traced));
  if (!send.length || !callRec.active || !rtPort) return;
  for (const k of send) recKeyTo.set(k.key, -1);
  callRec.traced += send.length;
  const id = ++recAddSeq;
  const data = await new Promise((resolve) => {
    recAdds.set(id, resolve);
    window.setTimeout(() => {
      if (recAdds.delete(id)) resolve(null);
    }, 3e4);
    try {
      rtPort.postMessage({ type: "call-record-add", tabId: inspectedTabId, id, points: send.map((k) => k.point) });
    } catch {
      recAdds.delete(id);
      resolve(null);
    }
  });
  const base = Number(data?.base ?? -1);
  if (recPoints[index] !== meta) return;
  if (!data?.success || base < 0) {
    for (const k of send) if (recKeyTo.get(k.key) === -1) recKeyTo.delete(k.key);
    callRec.traced -= send.length;
    return;
  }
  send.forEach((k, j) => {
    const ok = !!data.points?.[j]?.ok;
    recPoints[base + j] = { label: k.point.label, kind: "traced", ok, depth: meta.depth + 1, key: k.key, armedAt: Date.now(), kids: [], unlisted: 0 };
    recKeyTo.set(k.key, base + j);
    meta.kids.push(base + j);
  });
  updateCallRecBar();
}
let recentValuesKept = null;
const requestValuesKept = /* @__PURE__ */ new WeakMap();
function requestValuesOf(r) {
  const kept = requestValuesKept.get(r);
  if (kept && kept.cookies === r.cookies) return kept.vals;
  const vals = [];
  for (const f of wireFieldsOf(r)) {
    if (vals.length >= 120) break;
    if (f.value.length >= 8 && f.value.length <= (f.where === "raw-body" ? 262144 : 8192)) vals.push(f.value);
    if (/^[0-9a-f]{16,}$/i.test(f.field)) vals.push(f.field);
  }
  requestValuesKept.set(r, { cookies: r.cookies, vals });
  return vals;
}
let expandTimer = 0;
function scheduleExpand() {
  if (expandTimer || !callRec.active) return;
  expandTimer = window.setTimeout(() => {
    expandTimer = 0;
    expandOnPath();
  }, 300);
}
function recentRequestValues() {
  const last = requests[requests.length - 1];
  const at = requests.length + ":" + (last?.requestId ?? "");
  if (recentValuesKept?.at === at) return recentValuesKept;
  const exact = /* @__PURE__ */ new Set();
  for (const r of requests.slice(-40)) for (const v of requestValuesOf(r)) exact.add(v);
  recentValuesKept = { at, exact, lower: new Set([...exact].map((v) => v.toLowerCase())), long: [...exact].filter((v) => v.length >= 16 && v.length <= 262144) };
  return recentValuesKept;
}
function inRequests(ret, vals) {
  if (typeof ret.h === "string") {
    if (ret.h.length < 16) return false;
    if (bytesForms(ret.h).some((x) => vals.exact.has(x))) return true;
    const bin = bytesString(Uint8Array.from((ret.h.match(/../g) ?? []).map((x) => parseInt(x, 16))));
    return vals.exact.has(bin) || bin.length >= 16 && vals.long.some((v) => v.length >= bin.length && v.includes(bin));
  }
  const s = ret.s ?? "";
  if (s.length < 8) return false;
  if (vals.exact.has(s) || vals.lower.has(s.toLowerCase())) return true;
  return s.length >= 16 && s.length <= 2e5 && vals.long.some((v) => v.includes(s) || s.includes(v));
}
function expandOnPath() {
  if (!callRec.active) return;
  const waiting = recPoints.map((m, i) => ({ m, i })).filter((x) => x.m?.pending?.length && x.m.depth >= 1 && !x.m.checking && !x.m.standard);
  if (!waiting.length) return;
  const vals = recentRequestValues();
  const recent = cryptoCalls.slice(-400);
  const keyOf2 = (v) => v.h !== void 0 ? "h" + v.h.toLowerCase() : "s" + (v.s ?? "");
  const fed = /* @__PURE__ */ new Set();
  const feeds = (c) => {
    for (const a of c.args) if (a.frame === 0 && (a.s ?? a.h ?? "").length >= 16) fed.add(keyOf2(a));
  };
  const direct = new Set(recent.filter((c) => c.ret && inRequests(c.ret, vals)));
  for (const c of direct) feeds(c);
  for (let round = 0; round < 3 && fed.size; round++) {
    const before = fed.size;
    for (const c of recent) if (c.ret && !direct.has(c) && fed.has(keyOf2(c.ret))) {
      direct.add(c);
      feeds(c);
    }
    if (fed.size === before) break;
  }
  for (const { m, i } of waiting) {
    const row = cryptoCalls.filter((c) => c.point === i && c.ret).slice(-6).reverse().find((c) => direct.has(c) || inRequests(c.ret, vals));
    if (!row) continue;
    m.checking = true;
    void (async () => {
      try {
        const own = row.args.filter((x) => x.frame === 0);
        const value = row.ret.s ?? row.ret.h ?? "";
        const got = own.length && value.length >= 8 ? await localTry({ job: "match-calls", value, calls: [{ id: row.seq, args: own }], findings: [], maxMs: 1200, slice: false }, "rec", "记录加密调用：核对 " + m.label + " 出错") : null;
        let std = got?.matches.find((x) => x.how === "recomputed")?.kind ?? "";
        if (!std && own.length && value.length >= 16) {
          const sources = own.filter((x) => (x.s ?? x.h ?? "").length <= 4096).map((x) => x.s !== void 0 ? { from: x.name, text: x.s, near: true } : { from: x.name, bytes: (x.h.match(/../g) ?? []).map((y) => parseInt(y, 16)), near: true });
          const cr = sources.length ? await localTry({ job: "cipher", value, sources, maxMs: 1200 }, "rec", "记录加密调用：核对 " + m.label + " 出错") : null;
          if (cr?.hit) std = cipherName(cr.hit);
        }
        if (recPoints[i] !== m) return;
        if (std) {
          m.standard = std;
          m.pending = void 0;
          return;
        }
        await armChildren(i);
      } finally {
        m.checking = false;
      }
    })();
  }
}
async function startCallRecording() {
  if (callRec.starting || callRec.active) return;
  if (rtStatus !== "connected" || !rtPort) {
    callRec.note = "要先连接调试器";
    updateCallRecBar();
    return;
  }
  callRec.starting = true;
  callRec.note = "";
  updateCallRecBar();
  try {
    const say2 = (text) => {
      callRec.note = text;
      updateCallRecBar();
    };
    const sf = traceSeedsFor;
    const seedList = [...sf?.seeds ?? []];
    if (sf && !seedList.length && sf.header) {
      for (const sc of sf.scan.filter((x) => x.source.length <= 3e6 && /headers?\b|setRequestHeader/i.test(x.source)).slice(0, 6)) {
        say2("正在 " + shortUrl(sc.url) + " 里找名字是运行时算出来的请求头写入…");
        const ws = await localTry({ job: "computed-writes", code: sc.source }, "rec", "记录加密调用：分析 " + shortUrl(sc.url) + " 出错");
        for (const w of ws ?? []) seedList.push({ sc, start: w.start, end: w.end });
      }
    }
    const seeds = [];
    const seedsBySc = /* @__PURE__ */ new Map();
    for (const s of seedList.slice(0, 24)) {
      const l = seedsBySc.get(s.sc) ?? [];
      l.push(s);
      seedsBySc.set(s.sc, l);
    }
    for (const [sc, list22] of seedsBySc) {
      const d = runtimeOf(sc);
      if (!d || sc.source.length > 3e6) continue;
      say2("正在看 " + shortUrl(sc.url) + " 里写「" + sf.field + "」的函数…");
      const fns = await localTry({ job: "trace-fns", code: sc.source, at: list22.map((s) => ({ offset: s.start, end: s.end, mode: "write" })) }, "rec", "记录加密调用：分析 " + shortUrl(sc.url) + " 出错");
      for (const fn of fns ?? []) {
        if (!fn) continue;
        const tp = tracedPoint(sc, d, fn, "写「" + sf.field + "」的函数 " + (fn.name || "(匿名函数)") + "（" + shortUrl(sc.url) + "）");
        if (tp && !seeds.some((x) => x.key === tp.key)) seeds.push({ ...tp, depth: 0 });
      }
    }
    const points = [];
    let withEntries = 0;
    const list2 = scripts.filter((sc) => sc.source.length <= ENTRY_SCAN_MAX && CRYPTO_ENTRY_MARK.test(sc.source));
    for (const sc of list2) {
      const d = runtimeOf(sc);
      if (!d) continue;
      const key = codeKey(sc, false, sc.source);
      let entries = entriesBy.get(key) ?? null;
      if (!entries) {
        say2("正在找 " + shortUrl(sc.url) + " 里的加密函数…");
        entries = await localTry({ job: "crypto-entries", code: sc.source }, "rec", "记录加密调用：分析 " + shortUrl(sc.url) + " 出错");
        if (!entries) continue;
        if (entriesBy.size >= 48) entriesBy.delete(entriesBy.keys().next().value);
        entriesBy.set(key, entries);
      }
      if (!entries.length) continue;
      withEntries++;
      const named = entries.filter((e) => e.kind === "named");
      const inner = named.length ? await localTry({ job: "trace-fns", code: sc.source, at: named.map((e) => ({ offset: e.bodyStart, mode: "body" })) }, "rec", "记录加密调用：分析 " + shortUrl(sc.url) + " 出错") : null;
      for (const e of entries) {
        const start = cdpPosOf(sc, e.bodyStart, d), end = cdpPosOf(sc, e.end, d);
        if (!start || !end) continue;
        const fn = e.kind === "named" ? inner?.[named.indexOf(e)] ?? null : null;
        const resolve = fn && fn.bodyStart === e.bodyStart && fn.callees.length ? { resolve: fn.callees } : {};
        points.push({ key: recKey(sc, d, e.bodyStart), depth: e.kind === "named" ? 1 : -1, point: { label: e.label + "（" + shortUrl(sc.url) + "）", kind: e.kind, what: e.what, scriptId: d.scriptId, .../^https?:/.test(sc.url) ? { url: sc.url } : {}, start, end, ...resolve } });
      }
    }
    const selReq = reqSelected ? requests.find((x) => x.requestId === reqSelected) : void 0;
    const wf = watchFor ?? (selReq && !points.length && !seeds.length ? { field: "", watches: watchesFor(selReq) } : null);
    const watches = wf && !(sf && sf.field === wf.field && sf.seeds.length) ? wf.watches : [];
    if (!points.length && !seeds.length && !watches.length) {
      callRec.note = !scripts.length ? "还没有脚本（先连接调试器、打开页面）" : "在 " + scripts.length + " 个脚本里没认出加密函数（CryptoJS 的入口、名字像摘要 / 加密 / 签名的函数、含摘要常量的函数都没有）" + (sf ? "，「" + sf.field + "」也没找到可以开始追的写入位置" : "。先点一个加密字段：找到它的写入位置后再开始记录，会从写它的函数往里追");
      return;
    }
    const rank = { traced: 0, helper: 1, named: 2, core: 3 };
    points.sort((a, b) => rank[a.point.kind] - rank[b.point.kind]);
    const seedKeys = new Set(seeds.map((x) => x.key));
    const all = [...seeds, ...points.filter((x) => !seedKeys.has(x.key))];
    const sent = all.slice(0, CALL_POINTS_MAX);
    const plan = { points: sent.map((x) => x.point), maxRows: CRYPTO_CALLS_MAX, maxMs: 15 * 6e4, ...watches.length ? { watches } : {} };
    say2(plan.points.length ? "正在 " + plan.points.length + " 个函数上下断点…" : "正在浏览器自带的 " + watchText(watches) + " 上下断点…");
    const data = await new Promise((resolve) => {
      callRecReply = resolve;
      window.setTimeout(() => {
        if (callRecReply === resolve) {
          callRecReply = null;
          resolve(null);
        }
      }, 3e4);
      try {
        rtPort.postMessage({ type: "call-record-start", tabId: inspectedTabId, plan });
      } catch {
        callRecReply = null;
        resolve(null);
      }
    });
    const armed = Array.isArray(data?.points) ? data.points : [];
    const ok = armed.filter((x) => x.ok).length;
    const wArmed = Array.isArray(data?.watches) ? data.watches : [];
    const wok = wArmed.filter((x) => x.ok).length;
    if (!data?.success || ok === 0 && wok === 0) {
      callRec.note = "没能开始记录：" + (data?.error ?? armed.find((x) => x.error)?.error ?? wArmed.find((x) => x.error)?.error ?? "后台没有答复");
      return;
    }
    const shift = cryptoCalls.reduce((m, c) => Math.max(m, c.seq, c.in ?? 0, c.out ?? 0), 0) + 1;
    for (const c of cryptoCalls) {
      c.seq -= shift;
      if (c.in !== void 0) c.in -= shift;
      if (c.out !== void 0) c.out -= shift;
      c.point = -1;
    }
    recPoints.length = 0;
    recKeyTo.clear();
    recentValuesKept = null;
    const now = Date.now();
    sent.forEach((x, i) => {
      recPoints.push({ label: x.point.label, kind: x.point.kind, ok: !!armed[i]?.ok, depth: x.depth, key: x.key, armedAt: now, kids: [], unlisted: 0 });
      recKeyTo.set(x.key, i);
    });
    const seedOk = sent.filter((x, i) => x.point.kind === "traced" && armed[i]?.ok).length;
    callRec.active = true;
    callRec.points = ok - seedOk;
    callRec.seeds = seedOk;
    callRec.traced = 0;
    callRec.seedField = seedOk && sf ? sf.field : "";
    callRec.scripts = withEntries;
    callRec.startedAt = now;
    callRec.stoppedAt = 0;
    callRec.note = "";
    callRec.watching = watchText(watches.filter((_, i) => wArmed[i]?.ok));
    callRec.hooked = watches.filter((_, i) => wArmed[i]?.ok && wArmed[i]?.native === false).map((w) => WATCH_TEXT[w.what]).join("、");
    rtLog("info", "开始记录加密调用：" + (callRec.points ? "在 " + withEntries + " 个脚本的 " + callRec.points + " 个加密函数上" : "没认出加密函数") + (callRec.watching ? "；盯着浏览器自带的 " + callRec.watching + (callRec.hooked ? "（" + callRec.hooked + " 页面已经换成了自己的函数，盯的是换上去的那个；刷新页面后盯浏览器自带的）" : "") : "") + (seedOk ? "；从写「" + sf.field + "」的 " + seedOk + " 个函数往里追" : "") + (ok < plan.points.length ? "（另外 " + (plan.points.length - ok) + " 个没设上断点）" : "") + (all.length > sent.length ? "（共 " + all.length + " 个，只记录前 " + sent.length + " 个）" : "") + "。让页面再发一次请求，再点新请求里的加密字段");
  } finally {
    callRec.starting = false;
    updateCallRecBar();
  }
}
function stopCallRecording() {
  try {
    rtPort?.postMessage({ type: "call-record-stop", tabId: inspectedTabId });
  } catch {
  }
}
function callRecBarEl() {
  const bar = document.createElement("div");
  bar.className = "req-rec-bar";
  callRecBar = bar;
  updateCallRecBar();
  return bar;
}
function updateCallRecBar() {
  const bar = callRecBar;
  if (!bar) return;
  const text = document.createElement("span");
  text.className = "req-rec-text";
  const btn = document.createElement("button");
  btn.className = "req-rec-btn";
  btn.title = "在脚本里认出的摘要、HMAC、加密、签名函数，和最近看的那个字段的写入位置所在的函数（认不出加密函数时从它往里追）的入口和返回处下断点，页面调用它们时只读地读参数和返回值、立刻继续（不改页面里的任何东西）。记录到的调用用来核对请求里的加密字段：返回值就是字段的值——加密位置确定；拿参数在本地重算出同样的值——算法、密钥也确定。点过请求参数、请求头、Cookie 字段、源码里又找不到写它的位置时，还会停在浏览器自带的 XMLHttpRequest.open、fetch、setRequestHeader、document.cookie 的写入上，看是哪段代码调用的（页面换掉了这些方法时也看得出来）。记录期间这些函数每调用一次页面会停一下再继续；你自己单步调试时先停止记录";
  const n = cryptoCalls.length;
  if (callRec.starting) {
    text.textContent = callRec.note || "正在找脚本里的加密函数…";
    bar.replaceChildren(text);
    return;
  }
  if (callRec.active) {
    const tracedOk = recPoints.filter((m) => m.kind === "traced" && m.depth >= 1 && m.ok).length;
    text.textContent = "正在记录加密调用（" + [callRec.points ? callRec.scripts + " 个脚本里的 " + callRec.points + " 个加密函数" : "", callRec.seeds ? "从写「" + callRec.seedField + "」的 " + callRec.seeds + " 个函数往里追" + (tracedOk ? "，已追到 " + tracedOk + " 个函数" : "") : ""].filter(Boolean).join("；") + (callRec.watching ? (callRec.points || callRec.seeds ? "；" : "") + "盯着浏览器自带的 " + callRec.watching : "") + "），已记录 " + n + " 次" + (nativeCalls.length ? "，停在浏览器自带的函数上 " + nativeCalls.length + " 次" : "") + "。" + (callRec.hooked ? "页面已经把 " + callRec.hooked + " 换成了自己的函数：要看是哪段代码调用浏览器自带的那个，记录着的时候刷新页面。" : "") + "让页面再发一次请求（重新搜索、翻页或刷新页面），再点新请求里的加密字段；返回内容是加密的，点新的那条请求看「返回内容」";
    btn.textContent = "停止记录";
    btn.addEventListener("click", stopCallRecording);
  } else {
    text.textContent = (n ? "已记录 " + n + " 次加密调用。" : "") + (nativeCalls.length ? "停在浏览器自带的函数上 " + nativeCalls.length + " 次。" : "") + (callRec.note ? callRec.note : n ? "" : "加密方式、加密位置核对不出来时：点右边开始记录，再让页面发一次请求");
    btn.textContent = n ? "再记录" : "记录加密调用";
    btn.addEventListener("click", () => {
      void startCallRecording();
    });
  }
  bar.replaceChildren(text, btn);
}
const nativeCalls = [];
const NATIVE_CALLS_MAX = 400;
let watchFor = null;
const WATCH_TEXT = { "xhr-open": "XMLHttpRequest.open", fetch: "fetch", "set-header": "setRequestHeader", cookie: "document.cookie 的写入" };
function watchesFor(r) {
  const secret = splitSecretFields(wireFieldsOf(r)).secret.map((x) => x.f);
  const names = (where) => [...new Set(secret.filter((g2) => g2.where === where).map((g2) => g2.field))].slice(0, 12);
  const out = [{ what: "xhr-open" }, { what: "fetch" }];
  const hs = names("header"), cs = names("cookie");
  if (hs.length) out.push({ what: "set-header", names: hs });
  if (cs.length) out.push({ what: "cookie", names: cs });
  return out;
}
const watchText = (ws) => ws.map((w) => WATCH_TEXT[w.what] + (w.names?.length ? "（" + w.names.join("、") + "）" : "")).join("、");
const srcWaiters = /* @__PURE__ */ new Map();
let srcSeq = 0;
function fetchScriptSource(scriptId) {
  return new Promise((resolve) => {
    if (!rtPort) {
      resolve(null);
      return;
    }
    const id = ++srcSeq;
    srcWaiters.set(id, resolve);
    window.setTimeout(() => {
      if (srcWaiters.delete(id)) resolve(null);
    }, 1e4);
    try {
      rtPort.postMessage({ type: "debugger-get-source", tabId: inspectedTabId, scriptId, id });
    } catch {
      srcWaiters.delete(id);
      resolve(null);
    }
  });
}
function onScriptSourceResponse(msg) {
  const g2 = srcWaiters.get(Number(msg.id));
  srcWaiters.delete(Number(msg.id));
  g2?.(typeof msg.data?.source === "string" && msg.data.source ? msg.data.source : null);
}
const vmSpotsBy = /* @__PURE__ */ new Map();
async function vmOfFrame(fr, alive) {
  const ds = discoveredScripts.get(fr.scriptId);
  let src = ds && typeof ds.source === "string" && ds.source ? ds.source : null;
  if (src === null) {
    src = await fetchScriptSource(fr.scriptId);
    if (!alive()) return void 0;
  }
  if (!src || src.length > ENTRY_SCAN_MAX) return void 0;
  const key = fr.scriptId + ":" + src.length;
  let spots = vmSpotsBy.get(key);
  if (!spots) {
    const got = await localTry({ job: "vm-interpreters", code: src }, "field", "JSVMP：分析 " + (fr.url ? shortUrl(fr.url) : "没有地址的脚本") + " 出错");
    if (!alive() || !got) return void 0;
    spots = got;
    if (vmSpotsBy.size >= 24) vmSpotsBy.delete(vmSpotsBy.keys().next().value);
    vmSpotsBy.set(key, spots);
  }
  const starts = lineStartOffsets(src);
  const sl = ds?.startLine ?? 0;
  const line = fr.lineNumber - sl;
  const col = fr.lineNumber === sl ? fr.columnNumber - (ds?.startColumn ?? 0) : fr.columnNumber;
  if (line < 0 || line >= starts.length || col < 0) return void 0;
  const off = starts[line] + col;
  return spots.find((s) => {
    const g2 = s.fn ?? s.loop;
    return off >= g2.start && off <= g2.end;
  }) ?? null;
}
const DISPATCH_TEXT = { switch: "switch 分发", table: "处理函数表分发", "if-tree": "if 判断树分发" };
async function vmBelow(c, upTo, alive) {
  for (let i = 0; i <= Math.min(upTo, 3, c.frames.length - 1); i++) {
    const s = await vmOfFrame(c.frames[i], alive);
    if (!alive()) return void 0;
    if (s) return { frame: i, spot: s };
  }
  return null;
}
function vmText(c, v, did) {
  const s = v.spot;
  return "帧 #" + v.frame + "（" + nativeFrameText(c.frames[v.frame]) + "）在一个 JSVMP 解释器里：函数 " + (s.fnName || "(匿名函数)") + "，" + DISPATCH_TEXT[s.dispatch] + "，" + s.handlers + " 个处理分支" + (s.programLength ? "，字节码 " + s.programLength + " 个" : "") + "。" + did + "是解释器一条条执行字节码做的，算法不以源码的形式出现";
}
function nativeFrameText(fr) {
  if (frameScriptOffset(fr)) return frameSpot(fr).text;
  const ds = discoveredScripts.get(fr.scriptId);
  const size = ds && typeof ds.source === "string" && ds.source ? "，" + ds.source.length.toLocaleString() + " 个字符" : "";
  return (fr.url ? shortUrl(fr.url) : "没有地址的脚本（eval 之类生成的" + size + "）") + " 第 " + (fr.lineNumber + 1) + " 行第 " + (fr.columnNumber + 1) + " 列 · " + (fr.functionName || "(匿名函数)");
}
function nativeFrameRow(fr, tag, strong) {
  if (frameScriptOffset(fr)) return callFrameRow(fr, tag, strong);
  const row = document.createElement("div");
  row.className = "req-writer" + (strong ? " role-last" : "");
  const tg = document.createElement("span");
  tg.className = "req-tag" + (strong ? "" : " lib");
  tg.textContent = tag;
  const loc = document.createElement("span");
  loc.className = "req-loc";
  loc.textContent = nativeFrameText(fr);
  row.append(tg, loc);
  row.title = "在 DevTools 的 Sources 里定位这一处";
  row.addEventListener("click", () => jumpToFrame(fr));
  return row;
}
function hookedAs(c, fr) {
  if (!fr?.fn || !c.hooked?.length) return [];
  return c.hooked.filter((h) => h.scriptId === fr.scriptId && h.lineNumber === fr.fn.lineNumber && h.columnNumber === fr.fn.columnNumber).map((h) => h.name.replace(".prototype", ""));
}
const argStrings = (c, frame) => c.args.filter((a) => a.frame === frame && a.name.startsWith("arguments[") && a.s !== void 0).map((a) => a.s);
function withoutParam(url, name) {
  const q = url.indexOf("?");
  if (q < 0) return null;
  const h = url.indexOf("#", q);
  const end = h < 0 ? url.length : h;
  const parts = url.slice(q + 1, end).split("&");
  const i = parts.findIndex((p) => {
    const k = p.split("=")[0];
    try {
      return k === name || decodeURIComponent(k) === name;
    } catch {
      return k === name;
    }
  });
  if (i < 0) return null;
  const raw = parts[i];
  parts.splice(i, 1);
  return { bare: url.slice(0, q) + (parts.length ? "?" + parts.join("&") : "") + url.slice(end), raw };
}
function sameUrl(s, full) {
  if (s === full) return true;
  if (s.length < 4 || !full.endsWith(s)) return false;
  return s.startsWith("/") || full[full.length - s.length - 1] === "/";
}
function matchQuery(r, f) {
  const cut = withoutParam(r.url, f.field);
  if (!cut) return null;
  const full = (s) => s.includes(cut.raw) || f.value.length >= 8 && s.includes(f.value);
  const before = (c) => c.time <= r.time + 1e3 && r.time - c.time < 6e4;
  const adderOf = (c) => {
    for (let i = 0; i < (c.read ?? 0); i++) {
      const as = argStrings(c, i);
      if (as.some((s) => sameUrl(s, cut.bare)) && !as.some(full)) return i;
    }
    return -1;
  };
  const natives = nativeCalls.filter((c) => c.kind === "native" && (c.what === "xhr-open" || c.what === "fetch") && before(c)).sort((a, b) => b.time - a.time);
  const nat = natives.find((c) => c.args.some((a) => a.s !== void 0 && full(a.s)));
  if (nat) {
    const adder = adderOf(nat);
    return { c: nat, adder, hookedFrame: adder, full: true };
  }
  for (const c of natives) {
    if (c.time > r.time + 200) continue;
    const adder = adderOf(c);
    if (adder >= 0) return { c, adder, hookedFrame: adder, full: false };
  }
  const hook = nativeCalls.filter((c) => c.kind === "hook" && before(c) && argStrings(c, 0).some((s) => sameUrl(s, cut.bare))).sort((a, b) => b.time - a.time)[0];
  return hook ? { c: hook, adder: 0, hookedFrame: 0 } : null;
}
function openOf(r) {
  const forms = [r.url, ...wireFieldsOf(r).filter((g2) => g2.where === "query").map((g2) => withoutParam(r.url, g2.field)?.bare).filter((x) => !!x)];
  return nativeCalls.filter((c) => c.kind === "native" && (c.what === "xhr-open" || c.what === "fetch") && c.time <= r.time + 1e3 && r.time - c.time < 6e4).sort((a, b) => b.time - a.time).find((c) => c.args.some((a) => a.s !== void 0 && a.name.startsWith("arguments[") && forms.some((u) => sameUrl(a.s, u)))) ?? null;
}
const firstHooked = (c, from) => {
  for (let i = from; i < c.frames.length; i++) if (hookedAs(c, c.frames[i]).length) return i;
  return -1;
};
function matchHeader(r, f) {
  if (f.value.length < 4) return null;
  const name = f.field.toLowerCase();
  const named = nativeCalls.filter((x) => x.what === "set-header" && x.time <= r.time + 1e3 && r.time - x.time < 6e4 && (x.names ?? []).some((n) => n.toLowerCase() === name));
  const c = named.filter((x) => x.args.some((a) => a.s === f.value)).sort((a, b) => b.time - a.time)[0];
  if (c) return { c, adder: -1, hookedFrame: firstHooked(c, c.kind === "hook" ? 1 : 0), exact: true };
  const open = openOf(r);
  if (!open) return null;
  const between = named.filter((x) => x.time >= open.time && x.time <= r.time + 1e3);
  return between.length === 1 ? { c: between[0], adder: -1, hookedFrame: firstHooked(between[0], between[0].kind === "hook" ? 1 : 0), exact: false } : null;
}
function matchCookie(r, f) {
  const named = (c2) => c2.names?.length === 1 && c2.names[0] === f.field || c2.args.some((a) => a.s !== void 0 && a.s.startsWith(f.field + "="));
  const rows = nativeCalls.filter((c2) => c2.what === "cookie" && c2.time <= r.time + 1e3 && named(c2));
  if (!rows.length) return null;
  const has = (c2) => f.value.length >= 6 && c2.args.some((a) => a.s !== void 0 && (a.s === f.value || a.s.startsWith(f.field + "=" + f.value)));
  const exact = rows.filter(has).sort((a, b) => b.time - a.time)[0];
  const c = exact ?? rows.sort((a, b) => b.time - a.time)[0];
  return { c, adder: -1, hookedFrame: firstHooked(c, 0), count: rows.length, exact: !!exact };
}
function scriptCookieNames() {
  const out = /* @__PURE__ */ new Set();
  for (const c of nativeCalls) {
    if (c.what !== "cookie") continue;
    if (c.names?.length === 1) out.add(c.names[0]);
    else for (const n of c.names ?? []) if (c.args.some((a) => a.s !== void 0 && a.s.startsWith(n + "="))) out.add(n);
  }
  return [...out];
}
function riverMarkers(r) {
  const out = [];
  let specific = 0;
  const setters = [...cookieSetters.entries()].flatMap(([name, l]) => l.map((s) => ({ name, ...s })));
  const doc412 = setters.find((s) => s.status === 412 && s.document);
  const req412 = doc412 ? null : requests.find((x) => x.type === "Document" && x.status === 412);
  if (doc412) out.push("页面文档返回 412，同时用 Set-Cookie 发了 " + doc412.name + "（" + shortUrl(doc412.url) + "）");
  else if (req412) out.push("页面文档返回 412（" + shortUrl(req412.url) + "）");
  const ts = [...discoveredScripts.values()].find((d) => typeof d.source === "string" && d.source.length <= 4e6 && /\$_ts\s*\.\s*(?:nsd|cd)\s*=/.test(d.source));
  if (ts) {
    out.push("页面脚本给 $_ts.nsd / $_ts.cd 赋值（" + (ts.url ? shortUrl(ts.url) : "没有地址的脚本") + "）");
    specific++;
  }
  for (const n of scriptCookieNames()) {
    const pair = [...cookieSetters.keys()].find((m) => m !== n && m.length === n.length && m.length >= 6 && m.slice(0, -1) === n.slice(0, -1));
    if (pair) {
      out.push("页面脚本写的 Cookie " + n + " 和服务器用 Set-Cookie 发的 " + pair + " 成对（名字只差最后一个字符）");
      break;
    }
  }
  const secret = splitSecretFields(wireFieldsOf(r)).secret.map((x) => x.f);
  const changed = [];
  for (const g2 of secret) {
    const m = g2.where === "query" ? matchQuery(r, g2) : g2.where === "header" ? matchHeader(r, g2) : null;
    if (m && m.hookedFrame >= 0 && hookedAs(m.c, m.c.frames[m.hookedFrame]).length) changed.push((g2.where === "query" ? "地址参数 " : "请求头 ") + g2.field);
  }
  if (changed.length) out.push("页面换上去的 XMLHttpRequest 方法给请求加了" + changed.join("、"));
  return { all: out, specific };
}
async function nativeFieldLines(r, f, alive) {
  const lines = [];
  const why = [];
  let found = false;
  const stack = (c, tag, strong, top) => {
    lines.push(provHead("info", "这一次的调用栈", "", { hint: "点一行定位；第 0 帧是" + (c.what === "cookie" ? "写 document.cookie 的代码" : "调用浏览器自带的 " + WATCH_TEXT[c.what] + " 的代码") }));
    c.frames.slice(0, Math.max(6, top + 2)).forEach((fr, i) => lines.push(nativeFrameRow(fr, tag(i), strong(i))));
  };
  const hookedLine = (c, fr) => {
    const names = hookedAs(c, fr);
    const all = (c.hooked ?? []).filter((h) => h.scriptId === fr.scriptId && fr.fn && h.lineNumber === fr.fn.lineNumber && h.columnNumber === fr.fn.columnNumber);
    return "页面把 " + names.join("、") + " 换成了自己的函数（" + nativeFrameText({ ...fr, lineNumber: all[0]?.lineNumber ?? fr.lineNumber, columnNumber: all[0]?.columnNumber ?? fr.columnNumber }).replace(/ · .*$/, "") + " 开始的函数" + (names.length > 1 ? "，这几个是同一段代码造出的函数" : "") + "）";
  };
  if (f.where === "query") {
    const m = matchQuery(r, f);
    if (m && m.c.kind === "native") {
      const c = m.c;
      const label = WATCH_TEXT[c.what];
      const hk = m.adder >= 0 ? hookedAs(c, c.frames[m.adder]) : [];
      found = true;
      if (m.adder >= 0) {
        lines.push(provHead("ok", "加上这个参数的位置", hk.length ? "页面换上去的 " + hk[0] : nativeFrameText(c.frames[m.adder])));
        const caller = c.frames[m.adder + 1];
        lines.push(provLine("ok", (caller ? "调用它的代码（帧 #" + (m.adder + 1) + "，" + nativeFrameText(caller) + "）" : "调用它的代码") + "传的地址里还没有「" + f.field + "」，发出去的请求地址里有" + (m.full ? "（帧 #0 调用浏览器自带的 " + label + " 时，帧里读到的地址已经带着它）" : "（" + label + " 的地址在调用时就定了）") + "：这个参数是" + (hk.length ? "页面换上去的这个函数" : "帧 #" + m.adder + " 的函数") + (m.adder > 0 ? "和它调用的函数" : "") + "在调用浏览器自带的 " + label + " 之前加的，不是调用它的代码加的"));
        if (hk.length) lines.push(provLine("info", hookedLine(c, c.frames[m.adder])));
      } else {
        lines.push(provHead("ok", "调用浏览器自带的 " + label + " 的位置", nativeFrameText(c.frames[0])));
        lines.push(provLine("info", "这一次调用时，帧里读到的地址已经带着「" + f.field + "」"));
      }
      const vm = await vmBelow(c, m.adder > 0 ? m.adder - 1 : 0, alive);
      if (vm === void 0 && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, "把这个参数加进地址、调用 " + label + " ");
        why.push(provEvidence(t + "，加密方式核对不了"));
      }
      stack(
        c,
        (i) => i === 0 ? "调用浏览器自带的 " + label + "（地址里已经有这个参数）" : i === m.adder ? "加上参数" + (hk.length ? "：页面换上去的 " + hk[0] : "") : i === m.adder + 1 ? "传的地址里还没有这个参数" : i < m.adder ? "加参数的函数里面" : "再往上 #" + i,
        (i) => i === m.adder || m.adder < 0 && i === 0,
        m.adder + 1
      );
    } else if (m) {
      const c = m.c;
      const hk = hookedAs(c, c.frames[0]);
      found = true;
      lines.push(provHead("ok", "加上这个参数的位置", "页面换上去的 " + (hk[0] ?? "XMLHttpRequest 方法")));
      lines.push(provLine("ok", "调用它的代码（帧 #1" + (c.frames[1] ? "，" + nativeFrameText(c.frames[1]) : "") + "）传的地址里还没有「" + f.field + "」：这个参数是页面换上去的这个函数（或它调用的函数）加的，不是调用它的代码加的"));
      if (hk.length) lines.push(provLine("info", hookedLine(c, c.frames[0])));
      lines.push(provLine("info", "页面在开始记录之前就换掉了这个方法，浏览器自带的那个这次盯不到：记录着的时候刷新页面，再让页面发一次这个请求，能看到调用浏览器自带的 open 的那一处（在不在 JSVMP 解释器里要看那一处）"));
      stack(c, (i) => i === 0 ? "页面换上去的函数（刚进入）" : i === 1 ? "传的地址里还没有这个参数" : "再往上 #" + i, (i) => i === 0, 1);
    }
  } else if (f.where === "header") {
    const m = matchHeader(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      const at = c.kind === "hook" ? 1 : 0;
      found = true;
      lines.push(provHead("ok", "设这个请求头的位置", nativeFrameText(c.frames[at] ?? c.frames[0])));
      lines.push(provLine("ok", "帧 #" + at + " 调用" + (c.kind === "hook" ? "页面换上去的" : "浏览器自带的") + " setRequestHeader 设了「" + f.field + "」，" + (m.exact ? "调用栈上读到的值就是这次请求里的值" : "这次请求的 open 之后、发出之前只有这一次设这个请求头（调用栈上没读到值）")));
      if (k >= 0) {
        const hk = hookedAs(c, c.frames[k]);
        lines.push(provLine("ok", "这时在页面换上去的 " + hk.join(" / ") + " 里（帧 #" + k + "）" + (c.frames[k + 1] ? "：调用它的代码（帧 #" + (k + 1) + "，" + nativeFrameText(c.frames[k + 1]) + "）没有设这个请求头" : "")));
        lines.push(provLine("info", hookedLine(c, c.frames[k])));
      }
      const vm = await vmBelow(c, k > 0 ? k - 1 : at, alive);
      if (vm === void 0 && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, "设这个请求头");
        why.push(provEvidence(t + "，加密方式核对不了"));
      }
      stack(
        c,
        (i) => i === at ? "调用 setRequestHeader 设这个请求头" : i === k ? "页面换上去的 " + hookedAs(c, c.frames[k]).join(" / ") : i === k + 1 && k >= 0 ? "调用的是换上去的函数" : i < at ? "页面换上去的 setRequestHeader（刚进入）" : "再往上 #" + i,
        (i) => i === at || i === k,
        Math.max(k + 1, at)
      );
    }
  } else if (f.where === "cookie") {
    const set = cookieSetBy(f.field);
    const last = set[set.length - 1];
    if (last) {
      found = true;
      lines.push(provHead("ok", "Cookie 来源", "服务器用 Set-Cookie 发的"));
      lines.push(provEvidence(shortUrl(last.url) + " 的响应（状态 " + last.status + "，" + (last.document ? "文档请求" : last.type) + "）用 Set-Cookie 设的" + (set.length > 1 ? "（一共 " + set.length + " 个响应设过它）" : "") + (last.httpOnly ? "，HttpOnly：页面脚本读不到也改不了" : "，页面脚本也能改写它")));
    }
    const m = matchCookie(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      found = true;
      lines.push(provHead("ok", "写这个 Cookie 的位置", nativeFrameText(c.frames[0])));
      lines.push(provLine("ok", "页面脚本写了「" + f.field + "」：记录期间停到 " + m.count + " 次浏览器自带的 document.cookie 写入（帧 #0 是写它的代码）" + (m.exact ? "，这次请求带的值就是其中一次写的" : "")));
      if (k >= 0) lines.push(provLine("info", "这一次是在页面换上去的 " + hookedAs(c, c.frames[k]).join(" / ") + " 里写的（帧 #" + k + "）"));
      const vm = await vmBelow(c, k > 0 ? k - 1 : 0, alive);
      if (vm === void 0 && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, "写这个 Cookie ");
        why.push(provEvidence(t + "，加密方式核对不了"));
      }
      stack(c, (i) => i === 0 ? "写 document.cookie" : i === k ? "页面换上去的 " + hookedAs(c, c.frames[k]).join(" / ") : "再往上 #" + i, (i) => i === 0, Math.max(k, 0));
    }
  }
  if (f.where === "query" || f.where === "header" || f.where === "cookie") {
    const mk = riverMarkers(r);
    if (mk.all.length >= 2 && mk.specific >= 1) lines.push(provLine("info", "这些做法与瑞数（River Security）的防护相符（看到 " + mk.all.length + " 个互相独立的标志，其中 " + mk.specific + " 个是它特有的；两个以上、且有它特有的才这样认）：" + mk.all.join("；")));
  }
  return { lines, why, found };
}
const quoteShort = (s) => JSON.stringify(s.length > 60 ? s.slice(0, 60) + "…" : s);
const fmtAgo = (ms) => ms < 1e3 ? Math.round(ms) + " 毫秒" : (ms / 1e3).toFixed(1) + " 秒";
async function verbatimSpot(v) {
  if (v.length < 8) return null;
  const inCode = (code) => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || /["'`]/.test(code[at - 1] ?? "") && /["'`\\]/.test(code[at + v.length] ?? "")) return at;
    }
    return -1;
  };
  const around = (code, at) => ((at > 40 ? "…" : "") + code.slice(Math.max(0, at - 40), at) + (v.length > 40 ? v.slice(0, 40) + "…" : v) + code.slice(at + v.length, at + v.length + 16)).replace(/\s+/g, " ");
  const lineOf = (code, at) => code.slice(0, at).split("\n").length;
  for (const sc of scripts) {
    const at = inCode(sc.source);
    if (at < 0) continue;
    const spot = codeSpot(sc, sc.source, at, false);
    return { text: "原样写在脚本里（" + spot.text + "，点这里定位）：" + around(sc.source, at), jump: spot.jump };
  }
  for (const d of discoveredScripts.values()) {
    if (retiredScriptIds.has(d.scriptId) || typeof d.source !== "string" || d.source.length > 3e6) continue;
    const at = inCode(d.source);
    if (at < 0) continue;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    return { text: (inline ? "是" + SERVER_HTML + "的内联脚本里的（" + pageName(d.url) + " 第 " + (d.startLine + lineOf(d.source, at)) + " 行）" : d.url ? "原样写在脚本 " + shortUrl(d.url) + " 里" : "原样写在页面运行时生成的一段脚本里") + "：" + around(d.source, at) };
  }
  for (const d of await pageDocuments()) {
    if (d.live) {
      const hit = liveHtmlHit(d.content, inCode);
      if (hit) return { text: "是" + SERVER_HTML + "的" + hit.where + "里的（" + pageName(d.url) + "）：" + around(hit.code, hit.at) };
      continue;
    }
    const at = inCode(d.content);
    if (at >= 0) return { text: "是" + SERVER_HTML + "里的（" + pageName(d.url) + " 第 " + lineOf(d.content, at) + " 行）：" + around(d.content, at) };
  }
  return null;
}
const scriptLabel = (sc) => sc.url ? shortUrl(sc.url) : "没有地址的脚本（eval 之类生成的，" + sc.source.length.toLocaleString() + " 个字符）";
function frameSpot(fr) {
  const fn = fr.functionName || "(匿名函数)";
  const at = frameScriptOffset(fr);
  if (!at) return { text: (fr.url ? shortUrl(fr.url) : "没有地址的脚本") + " 第 " + (fr.lineNumber + 1) + " 行 · " + fn, code: null };
  const sc = at.sc;
  const pm = restoredPosOf.get(sc);
  const rec = typeof sc.recovered === "string" && pm ? sc.recovered : null;
  const g2 = rec !== null ? mapRange(pm, "input-to-gen", at.offset, at.offset + 1, rec)?.start ?? -1 : -1;
  if (rec !== null && g2 >= 0) {
    let line = 1;
    for (let i = rec.indexOf("\n"); i >= 0 && i < g2; i = rec.indexOf("\n", i + 1)) line++;
    const ls2 = rec.lastIndexOf("\n", g2 - 1) + 1;
    const le2 = rec.indexOf("\n", g2);
    return { text: scriptLabel(sc) + " 还原后第 " + line + " 行 · " + fn, code: rec.slice(ls2, le2 < 0 ? rec.length : le2).trim().slice(0, 240) };
  }
  const starts = lineStartsOfScript(sc);
  const ln = lineForOffset(starts, at.offset);
  const ls = ln >= 0 ? starts[ln] : 0;
  const le = ln >= 0 && ln + 1 < starts.length ? starts[ln + 1] : sc.source.length;
  return { text: scriptLabel(sc) + " 第 " + (ln + 1) + " 行" + (le - ls > 500 ? "第 " + (at.offset - ls + 1) + " 列" : "") + " · " + fn, code: sc.source.slice(at.offset, at.offset + 160).replace(/\s+/g, " ") };
}
const jumpToFrame = (fr) => {
  void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
    if (why) setStatus("定位：" + why);
  });
};
function callFrameRow(fr, tag, strong) {
  const row = document.createElement("div");
  row.className = "req-writer" + (strong ? " role-last" : "");
  const tg = document.createElement("span");
  tg.className = "req-tag" + (strong ? "" : " lib");
  tg.textContent = tag;
  const loc = document.createElement("span");
  loc.className = "req-loc";
  const spot = frameSpot(fr);
  loc.textContent = spot.text;
  if (spot.code === null) {
    row.append(tg, loc);
    row.style.cursor = "default";
    return row;
  }
  const code = document.createElement("code");
  code.className = "req-writer-code";
  code.textContent = spot.code;
  row.append(tg, loc, code);
  row.title = "在代码里定位这一行";
  row.addEventListener("click", () => jumpToFrame(fr));
  return row;
}
function outermostHolder(c, a) {
  const same2 = (x) => a.s !== void 0 ? x.s === a.s : x.h !== void 0 && x.h === a.h;
  const read = c.read ?? 1;
  let k = a.frame;
  while (k + 1 < read && c.args.some((x) => x.frame === k + 1 && same2(x))) k++;
  if (k + 1 >= read && k + 1 < c.frames.length) return null;
  return { frame: k, names: c.args.filter((x) => x.frame === k && same2(x)).map((x) => x.name.split(".")[0]) };
}
function frameOfCall(c, o, from) {
  const o0 = o.frames[0];
  if (!o0) return -1;
  const same2 = (a, b) => a.scriptId === b.scriptId && a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;
  for (let d = from; d < c.frames.length; d++) {
    const fr = c.frames[d];
    if (fr.scriptId !== o0.scriptId || fr.functionName !== o0.functionName) continue;
    const n = Math.min(o.frames.length - 1, c.frames.length - d - 1);
    let ok = true;
    for (let k = 1; k <= n && ok; k++) ok = same2(o.frames[k], c.frames[d + k]);
    if (ok) return d;
  }
  return -1;
}
function libraryLayers(c, outer2) {
  if (c.kind === "traced" || !c.frames[0]) return 0;
  let at = 0;
  for (const o of outer2) {
    if (o.kind === "traced") break;
    const d = frameOfCall(c, o, at + 1);
    if (d < 0 || c.frames.slice(at + 1, d).some((fr) => fr.scriptId !== c.frames[0].scriptId)) break;
    at = d;
  }
  return at;
}
async function callStackRows(c, marks, alive, produced = false, word = "加密", owner = "field", through = 0) {
  const out = [];
  const first = c.frames[0];
  if (!first) return { rows: out, place: null };
  const made = [];
  for (const m of marks) {
    const h = outermostHolder(c, m.value);
    if (!h) continue;
    let inside2 = false;
    if (h.frame >= 1) {
      const at = frameScriptOffset(c.frames[h.frame]);
      const ps = at && at.sc.source.length <= 3e6 ? await localTry({ job: "fn-params", code: at.sc.source, offsets: [at.offset] }, owner, word + "位置：看 " + shortUrl(at.sc.url) + " 里函数的参数出错") : null;
      if (!alive()) return null;
      const names = ps?.[0] ?? null;
      if (!names) continue;
      inside2 = !h.names.some((n) => names.includes(n));
    }
    const frame = inside2 ? h.frame : h.frame + 1;
    if (frame < c.frames.length && frame > through) made.push({ what: m.what, verb: m.verb, frame, inside: inside2 });
  }
  let biz = through > 0 ? Math.min(through + 1, c.frames.length - 1) : produced ? -1 : c.frames.findIndex((fr, i) => i > 0 && (fr.url !== first.url || fr.scriptId !== first.scriptId));
  if (biz < 0 && !produced && c.frames.length > 2) {
    const ats = c.frames.slice(0, 10).map((fr) => frameScriptOffset(fr));
    const sc0 = ats[0]?.sc;
    if (sc0 && sc0.source.length <= 3e6 && ats.every((a) => !a || a.sc === sc0)) {
      const mods = await localTry({ job: "module-at", code: sc0.source, offsets: ats.map((a) => a ? a.offset : -1) }, owner, word + "位置：看 " + shortUrl(sc0.url) + " 里的模块出错");
      if (!alive()) return null;
      const m0 = mods?.[0];
      if (m0) biz = ats.findIndex((a, i) => i > 0 && !!a && (a.offset < m0.start || a.offset >= m0.end));
    }
  }
  if (biz < 0) biz = c.frames.length > 1 ? 1 : 0;
  const top = made.length ? Math.max(...made.map((x) => x.frame)) : biz;
  out.push(provHead("info", "这次" + word + "调用的调用栈", "", { hint: "点一行在代码里定位；" + word + "位置标在行上" }));
  c.frames.slice(0, Math.max(10, top + 2)).forEach((fr, i) => {
    const here = made.filter((x) => x.frame === i);
    const tag = here.length ? word + "位置：" + here.map((x) => x.what + (x.inside ? "在这个函数里" : "在这一行") + x.verb).join("，") : !made.length && i === biz ? produced ? word + "位置：这里调用了它" : word + "位置：这里调用了" + word : i === 0 ? produced ? "算出这个值的函数" : word + "函数" : i < top ? i < biz ? word + "函数内部" : "原样传下去" : "再往上 #" + i;
    out.push(callFrameRow(fr, tag, here.length > 0 || !made.length && i === biz));
  });
  return { rows: out, place: c.frames[made.length ? made[0].frame : biz] ?? null };
}
function placeHead(word, fr) {
  const spot = frameSpot(fr);
  const h = provHead("ok", word + "位置", spot.text);
  return spot.code === null ? h : provClick(h, "在代码里定位这一行", () => jumpToFrame(fr));
}
function literalNear(c, text) {
  if (text.length < 2 || text.length > 200) return null;
  for (let i = 0; i < Math.min(6, c.frames.length); i++) {
    const at = frameScriptOffset(c.frames[i]);
    if (!at) continue;
    const win = at.sc.source.slice(Math.max(0, at.offset - 600), at.offset + 600);
    if (['"', "'", "`"].some((q) => win.includes(q + text + q))) return "原样写在" + (i === 0 ? "这个函数" : "调用栈往上第 " + i + " 帧") + "那一处的代码里（" + shortUrl(at.sc.url) + " · " + (c.frames[i].functionName || "(匿名函数)") + "，见下面的调用栈）";
  }
  return null;
}
function producedBy(text, c) {
  if (text.length < 8) return null;
  let best = null;
  for (const x of cryptoCalls) {
    if (x === c || x.ret?.s !== text || x.time > c.time + 50) continue;
    if (!best || x.time > best.time || x.time === best.time && x.seq > best.seq) best = x;
  }
  return best;
}
async function explainCallValue(what, a, as, atoms, alive, c) {
  const out = [];
  const who = what.startsWith("参数") ? "（" : "（变量 " + a.name + (a.frame > 0 ? "，往上第 " + a.frame + " 帧" : "") + "，";
  if (a.h !== void 0) {
    out.push(provLine("info", what + who + a.h.length / 2 + " 个字节，下面是十六进制）："));
    out.push(bodyBlock(a.h, { encoded: true }));
    return out;
  }
  const s = a.s ?? "";
  const parts = await localTry({ job: "explain-text", text: s, atoms: atoms.filter((x) => x.kind !== "salt").map((x) => ({ label: x.label, text: x.text })) }, "field", "加密方式核对：拆 " + what + " 出错") ?? [{ text: s }];
  if (!alive()) return null;
  const labelled = parts.some((p) => p.label);
  const whatSp = /[!-~]$/.test(what) ? what + " " : what;
  out.push(provLine("info", what + who + s.length + " 个字符" + (as === "latin1" ? "，每个字符当一个字节" : "") + "）" + (labelled ? " = " + parts.map((p) => p.label ?? quoteShort(p.text)).join(" + ") : "：")));
  out.push(bodyBlock(s, { plain: true }));
  let unknown = 0;
  for (const p of parts.filter((x) => !x.label).slice(0, 4)) {
    const spot = p.text.length >= 8 ? await verbatimSpot(p.text) : null;
    if (!alive()) return null;
    const whole = parts.length === 1 ? whatSp : "其中 " + quoteShort(p.text) + " ";
    const by = spot ? null : producedBy(p.text, c);
    const near = spot || by ? null : literalNear(c, p.text);
    if (spot) out.push(spot.jump ? provLink("info", "其中 " + quoteShort(p.text) + " " + spot.text, "在代码里定位这个值", spot.jump) : provLine("info", "其中 " + quoteShort(p.text) + " " + spot.text));
    else if (by) {
      const own = by.args.filter((x) => x.frame === 0 && x.s !== void 0).slice(0, 3);
      const fr = by.frames[0];
      out.push(provLink(
        "ok",
        whole + "是 " + by.label + " 返回的（这次调用之前 " + fmtAgo(Math.max(0, c.time - by.time)) + "，点这里定位）" + (own.length ? "；传给它的值：" + own.map((x) => x.name + " = " + quoteShort(x.s ?? "") + (atoms.find((t2) => t2.text === x.s) ? "（" + atoms.find((t2) => t2.text === x.s).label + "）" : "")).join("，") : ""),
        "在代码里定位这个函数",
        () => {
          if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
            if (why) setStatus("定位：" + why);
          });
        }
      ));
    } else if (near) out.push(provLine("info", "其中 " + quoteShort(p.text) + " " + near));
    else if (p.text.length >= 8) unknown++;
  }
  if (unknown) {
    const pointed = !!outermostHolder(c, a);
    out.push(provLine("info", labelled || parts.length > 1 ? "其余对不上的部分不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的" : whatSp + "不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的" + (pointed ? "（怎么算的，看下面调用栈里标着「" + whatSp + "在…」的那一行）" : "（是从更上面的调用一路传下来的，看下面的调用栈）")));
  }
  return out;
}
async function processLines(c, alive) {
  const constBy = /* @__PURE__ */ new Map();
  const constsOf = async (sc) => {
    let m = constBy.get(sc);
    if (m) return m;
    m = /* @__PURE__ */ new Map();
    constBy.set(sc, m);
    if (sc.source.length > 3e6) return m;
    const cr = await cryptoOf(sc, false, sc.source);
    for (const f of cr?.findings ?? []) {
      if (f.status === "partial" || f.note) continue;
      const note = findingNote(f).replace(/^识别：/, "");
      for (const b of /* @__PURE__ */ new Set([...f.usedIn ?? [], ...f.fn?.body !== void 0 ? [f.fn.body] : []])) {
        const a = m.get(b) ?? [];
        if (!a.includes(note) && a.length < 3) a.push(note);
        m.set(b, a);
      }
    }
    return m;
  };
  const usesBy = /* @__PURE__ */ new Map();
  const usesOf = async (row) => {
    const at = /#(\d+)$/.exec(recPoints[row.point]?.key ?? "");
    const sc = row.frames[0] ? frameScriptOffset(row.frames[0])?.sc : null;
    if (!at || !sc) return;
    const m = await constsOf(sc);
    const notes = m.get(Number(at[1])) ?? m.get(Number(at[1]) - 1) ?? [];
    if (notes.length) usesBy.set(row.point, "函数里用到 " + notes.join("、"));
  };
  const seenPoints = /* @__PURE__ */ new Set();
  for (const x of [c, ...cryptoCalls.filter((y) => y.out !== void 0 && nestedIn(y, c))]) {
    if (seenPoints.has(x.point) || seenPoints.size >= 40) continue;
    seenPoints.add(x.point);
    await usesOf(x);
    if (!alive()) return [];
  }
  const nameOf = (label) => label.replace(/（[^（）]*）$/, "").replace(/（对外叫 [^（）]*）$/, "").replace(/^函数 /, "");
  const byId2 = /* @__PURE__ */ new Map();
  const tree = (top2, depth) => {
    byId2.set(top2.seq, top2);
    const inside2 = depth < 3 ? cryptoCalls.filter((x) => x.out !== void 0 && nestedIn(x, top2)) : [];
    const direct = inside2.filter((x) => !inside2.some((o) => o !== x && nestedIn(x, o))).sort((a, b) => (a.in ?? 0) - (b.in ?? 0));
    const m = recPoints[top2.point];
    const kidsMeta = (m?.kids ?? []).map((i) => recPoints[i]).filter((k) => !!k);
    const hot = kidsMeta.filter((k) => k.muted === "hot");
    const state = depth === 0 ? "" : m?.standard ? "是" + (/^[A-Za-z]/.test(m.standard) ? " " : "") + m.standard + "（标准的：拿它的参数在本地重算过）" : m?.resolved && m.resolved.found === 0 ? "它里面没有再调用页面自己的函数：怎么算的就写在这个函数里" : hot.length ? "它里面的 " + hot.slice(0, 3).map((k) => nameOf(k.label)).join("、") + " 调用太频繁（在循环里），没有逐次记录" : kidsMeta.length && !direct.length && kidsMeta.some((k) => k.ok && k.armedAt > top2.time) ? "它里面调用的函数是这次调用之后才开始记录的，页面再发一次请求后这里会接着往里写" : m?.pending?.length ? "它里面还调用了 " + m.pending.length + " 个页面函数，没有往里记录（它的结果没有原样传给后面的步骤）" : "";
    const inner = [usesBy.get(top2.point) ?? "", state].filter(Boolean).join("；");
    return {
      id: top2.seq,
      name: nameOf(top2.label),
      args: [...top2.args.filter((a) => a.frame === 0 && !a.big).map((a) => ({ name: a.name, ...a.s !== void 0 ? { s: a.s } : { h: a.h ?? "" }, ...a.at !== void 0 ? { at: a.at } : {} })), ...(top2.lits ?? []).map((l) => ({ name: l.name, lit: l.text, at: l.at }))],
      ...top2.ret && !top2.ret.big ? { ret: top2.ret.s !== void 0 ? { s: top2.ret.s } : { h: top2.ret.h ?? "" } } : {},
      ...top2.note ? { note: top2.note } : {},
      ...direct.length ? { kids: direct.slice(0, 60).map((x) => tree(x, depth + 1)) } : {},
      ...inner ? { inner } : {}
    };
  };
  const top = tree(c, 0);
  if (!top.kids?.length) return [];
  const others = cryptoCalls.filter((x) => x.point === c.point && x !== c && x.out !== void 0).slice(-3).map((x) => tree(x, 0)).filter((x) => x.kids?.length);
  const src = frameScriptOffset(c.frames[0])?.sc.source ?? "";
  const proc = describeCall(top, others, (text) => text.length >= 2 && text.length <= 200 && (src.includes(JSON.stringify(text)) || src.includes("'" + text + "'")));
  if (!proc) return [];
  const out = [provHead("info", "加密过程", nameOf(c.label), { hint: "这次调用里实际发生的，按先后；点一步在代码里定位" })];
  for (const x of proc.inputs) out.push(provLine("info", "输入：" + x));
  if (usesBy.has(c.point)) out.push(provLine("info", nameOf(c.label) + " 自己的" + usesBy.get(c.point)));
  for (const st of proc.steps) {
    const row = byId2.get(st.id);
    const fr = row?.frames[0];
    const line = provLink("info", st.n + ". " + st.text, "在代码里定位这个函数", () => {
      if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
        if (why) setStatus("定位：" + why);
      });
    });
    line.dataset.role = "step";
    if (st.depth > 0) line.style.paddingLeft = st.depth * 18 + "px";
    out.push(line);
  }
  if (proc.output) out.push(provLine(proc.outputComplete ? "ok" : "info", "输出：" + proc.output));
  else out.push(provLine("info", "输出：对不上上面任何一步的结果（最后一段是在这个函数自己里面算的，或者算它的函数没有记录到）"));
  const tail = [];
  if (proc.folded) tail.push("另有 " + proc.folded + " 次调用只是换写法（文字 ↔ 字节、十六进制、Base64、把几段接起来），已经并进上面各步");
  if (others.length) tail.push("「每次相同 / 每次不同」是和同一个函数的另外 " + others.length + " 次调用比出来的");
  tail.push("每一步写的都是这次调用里记录到的值，按值对出来的；函数里面具体怎么算，点那一步看代码");
  out.push(provEvidence(tail.join("；")));
  return out;
}
function traceStatusLine(c) {
  const m = recPoints[c.point];
  if (!m || m.depth < 0 || m.standard) return null;
  const again = callRec.active ? "让页面再发一次请求，再点新请求里的这个字段，会接着往里追" : "记录已停止，点「再记录」接着追";
  if (m.pending?.length) return provLine("info", "往里追：它调用的 " + m.pending.length + " 个页面函数正在加进来记录；" + again);
  if (!m.resolved) return recPoints[c.point]?.kind === "named" || m.kind === "traced" ? provLine("info", "往里追：它调用了哪些函数，要等它下一次被调用时求；" + again) : null;
  if (m.resolved.found === 0) return provLine("ok", "它里面没有再调用页面自己的函数（代码里列出的 " + m.resolved.tried + " 处调用，运行时求出来都是浏览器自带的函数，或求不出来）：这个值最早是从这个函数里出来的（是它算的，或者它把手里的数据换成了这个写法——看它的代码和传给它的值）");
  const kids = m.kids.map((i) => recPoints[i]).filter((k) => !!k);
  if (!kids.length) return provLine("info", "它调用的 " + m.resolved.found + " 个页面函数没能加进来记录" + (m.unlisted ? "（" + m.unlisted + " 个所在的脚本不在左侧列表里，或对不上函数）" : m.depth >= TRACE_DEPTH_MAX ? "（已经往里追了 " + m.depth + " 层）" : "（记录的函数到了上限）") + "：再往里定不了");
  if (kids.some((k) => k.ok && k.armedAt > c.time)) return provLine("info", "往里追：它调用的 " + kids.length + " 个页面函数是这次调用之后才开始记录的；" + again);
  const inside2 = cryptoCalls.filter((x) => nestedIn(x, c)).length;
  const hot = kids.filter((k) => k.muted === "hot" || k.muted === "dull");
  const failed = kids.filter((k) => !k.ok);
  return provLine(hot.length || failed.length || m.unlisted ? "info" : "ok", "它调用的 " + kids.length + " 个页面函数也记录了（这次调用期间进了 " + inside2 + " 次），没有一个返回这个值：这个值最早是从这个函数里出来的（是它算的，或者它把手里的数据换成了这个写法——看它的代码和传给它的值）" + (hot.length ? "；其中 " + hot.length + " 个调用太频繁或一直不返回字符串、没有一直记录（" + hot.slice(0, 3).map((k) => k.label).join("、") + "），是它们算的话这里看不到" : "") + (failed.length ? "；" + failed.length + " 个没设上断点" : "") + (m.unlisted ? "；另有 " + m.unlisted + " 个所在的脚本不在左侧列表里，没有记录" : ""));
}
async function rsaLines(rsa, c, r, when, alive) {
  const out = [];
  const pad = rsa.padding;
  const e = BigInt("0x" + rsa.e);
  const eBits = e.toString(2).length;
  const priv = eBits > 64 || pad.kind === "pkcs1-sig";
  const padText = pad.kind === "pkcs1-enc" ? "PKCS#1 v1.5 填充" : pad.kind === "oaep" ? "OAEP 填充（" + pad.hash + "，标签为空）" : pad.kind === "pkcs1-sig" ? "PKCS#1 v1.5 签名填充" + (pad.digest ? "（摘要是 " + pad.digest + "）" : "") : "没有填充（明文的字节直接当整数）";
  out.push(pad.kind === "unknown" ? provHead("warn", "加密方式", "RSA " + (priv ? "私钥运算" : "公钥加密") + "，填充不确定") : provHead("ok", "加密方式", "RSA " + (priv ? "私钥运算（签名）" : "公钥加密") + "，" + padText + (rsa.reversed ? "（不是标准的：明文是倒过来放进去的）" : pad.kind === "none" ? "" : "（标准的）")));
  if (pad.kind === "unknown") out.push(provEvidence("模幂是确定的（见下面的依据）；底数按模的长度写开，对不上 PKCS#1 v1.5、OAEP（SHA-1 / SHA-256，空标签），也不是直接的明文：填充是页面自己的，或用了别的摘要、带标签的 OAEP"));
  out.push(provLine("info", "这个值 = 底数^e mod n，写成 " + rsa.output + "。模 n：" + rsa.bits + " 位；指数 e：" + (eBits <= 53 ? Number(e) + "（0x" + rsa.e + "）" : eBits + " 位")));
  if (pad.kind !== "unknown") {
    out.push(provHead("info", pad.kind === "pkcs1-sig" ? "填充里的内容" + (pad.digest ? "（" + pad.digest + " 摘要）" : "") : "明文", "", rsa.reversed ? { hint: "填充里是倒着放的，这里已经正过来" } : {}));
    out.push(bodyBlock(rsa.text ?? rsa.hex, rsa.text !== null ? { plain: true } : { encoded: true }));
  }
  const onStack = c.frames.map((fr) => frameScriptOffset(fr)?.sc).filter((x) => !!x);
  const order = [.../* @__PURE__ */ new Set([...onStack, ...scripts])].filter((sc) => sc.source.length <= 3e6).slice(0, 40);
  let keyLine = null;
  for (const sc of order) {
    const spot = await localTry({ job: "rsa-key-spot", code: sc.source, n: rsa.n }, "field", "加密方式核对：在 " + shortUrl(sc.url) + " 里找公钥出错");
    if (!alive()) return null;
    if (!spot) continue;
    const at = codeSpot(sc, sc.source, spot.start, false);
    keyLine = provLink("info", "公钥：写在 " + at.text + " 的字面量里（" + (spot.how === "der" ? "Base64 的公钥，解开后里面的模" : "十六进制的模，") + "与记录到的模相同；点这里定位）", "在代码里定位这个字面量", at.jump);
    break;
  }
  if (!keyLine && manualPanel) {
    const t0 = Date.now();
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && !/^(image|font|media|stylesheet|script)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? "")).slice(-30).reverse();
    for (const x of earlier) {
      if (Date.now() - t0 > 2500) break;
      const got = await manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ("error" in got || got.base64Encoded || got.body.length > 3e6) continue;
      const spot = await localTry({ job: "rsa-key-spot", code: got.body, n: rsa.n }, "field", "加密方式核对：在返回内容里找公钥出错");
      if (!alive()) return null;
      if (spot) {
        keyLine = provLine("info", "公钥：是更早的返回内容给的（" + requestLabel({ method: x.method, url: x.url }) + "；" + (spot.how === "der" ? "里面 Base64 的公钥解开后的模" : "里面十六进制的模") + "与记录到的模相同）");
        break;
      }
    }
  }
  out.push(keyLine ?? provLine("info", "公钥：脚本的字面量和更早的返回内容里都没找到这个模（是运行时拼出来或算出来的）。模（十六进制）："));
  if (!keyLine) out.push(bodyBlock(rsa.n, { encoded: true }));
  const shape = pad.kind === "pkcs1-enc" ? "底数按模的长度写开是 00 02 + " + pad.random + " 个非零的随机字节 + 00 + 明文" : pad.kind === "pkcs1-sig" ? "底数按模的长度写开是 00 01 + " + pad.fill + " 个 FF + 00 + 内容" : pad.kind === "oaep" ? "底数按 OAEP 用 MGF1（" + pad.hash + "）解开，数据块开头是空标签的 " + pad.hash + " 摘要，后面是 00…01 + 明文" : pad.kind === "none" ? "底数的字节直接就是明文" : "";
  out.push(provEvidence("依据：" + when + "页面调用了 " + c.label + "。记录到的底数（" + rsa.names.base + "）、指数（" + rsa.names.e + "）、模（" + rsa.names.n + "）在本地用大整数重算 底数^e mod n，结果与它的返回值相同；返回值写成 " + rsa.output + " 就是这个值" + (shape ? "；" + shape : "") + (pad.kind === "pkcs1-enc" || pad.kind === "oaep" ? "。同样的明文每次的值都不同，是因为填充里有随机字节" : "")));
  return out;
}
const sm2KeysBy = /* @__PURE__ */ new Map();
async function sm2KeysInScripts(alive) {
  const out = [];
  const codes = [];
  for (const sc of scripts) {
    if (sc.source.length > 3e6 || codes.length >= 80) continue;
    codes.push({ key: codeKey(sc, false, sc.source), code: sc.source, label: shortUrl(sc.url), spot: (o) => codeSpot(sc, sc.source, o, false) });
  }
  for (const d of discoveredScripts.values()) {
    if (codes.length >= 120 || retiredScriptIds.has(d.scriptId) || typeof d.source !== "string" || d.source.length > 3e6 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
    const src = d.source;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    codes.push({
      key: "d:" + d.scriptId + ":" + src.length,
      code: src,
      label: d.url ? pageName(d.url) : "运行时生成的脚本",
      spot: (o) => ({ text: inline ? "页面 HTML 里的内联脚本（" + pageName(d.url) + " 第 " + (d.startLine + src.slice(0, o).split("\n").length) + " 行）" : d.url ? shortUrl(d.url) + " 第 " + src.slice(0, o).split("\n").length + " 行" : "页面运行时生成的一段脚本" })
    });
  }
  let budget = 6e7;
  for (const c of codes) {
    let spots = sm2KeysBy.get(c.key);
    if (!spots) {
      if ((budget -= c.code.length) < 0) break;
      spots = await localTry({ job: "sm2-keys", code: c.code }, "field", "加密方式核对：在 " + c.label + " 里找 SM2 公钥出错") ?? [];
      if (!alive()) return null;
      if (sm2KeysBy.size >= 200) sm2KeysBy.delete(sm2KeysBy.keys().next().value);
      sm2KeysBy.set(c.key, spots);
    }
    const fresh = spots.filter((s, i) => !out.some((k) => k.key === s.key) && spots.findIndex((x) => x.key === s.key) === i).slice(0, 4 - out.length);
    if (!fresh.length) continue;
    const uses = await localTry({ job: "sm2-key-uses", code: c.code, starts: fresh.map((s) => s.start) }, "field", "加密方式核对：看 " + c.label + " 里的公钥传给了谁出错") ?? [];
    if (!alive()) return null;
    fresh.forEach((s, i) => {
      const at = c.spot(s.start);
      out.push({ key: s.key, text: at.text, ...at.jump ? { jump: at.jump } : {}, uses: (uses[i] ?? []).map((u) => {
        const us = c.spot(u.start);
        return { name: u.name, text: u.text, at: us.text, ...us.jump ? { jump: us.jump } : {} };
      }) });
    });
    if (out.length >= 4) break;
  }
  return out;
}
function sm2KeyInCall(c) {
  for (const a of [...c.args].sort((x, y) => x.frame - y.frame)) {
    const k = a.s !== void 0 ? sm2PointHex(a.s) : a.h !== void 0 ? sm2PointHex(a.h) : null;
    if (k) return { key: k, name: a.name + (a.frame > 0 ? "（往上第 " + a.frame + " 帧）" : "") };
  }
  return null;
}
async function sm2VerdictLines(c, ver, note, during, alive, progress) {
  const out = [];
  const n = c.plainLen;
  const order = c.der ? "C1C3C2" : ver?.v.order ?? null;
  const enc2 = c.encoding === "Base64" ? " Base64" : "十六进制";
  out.push(provHead("ok", "加密方式", "SM2 公钥加密（国密）" + (order ? "，" + order + " 排列" : "")));
  if (c.der) out.push(provLine("info", "这个值 = GM/T 0009 的 ASN.1（DER）写法 SEQUENCE { C1 的 x, C1 的 y, C3, C2 }，写成" + enc2));
  else if (order) out.push(provLine("info", "这个值 = " + (c.prefix04 ? "04 + " : "") + (order === "C1C2C3" ? "C1 + C2 + C3" : "C1 + C3 + C2") + "，写成" + enc2));
  progress("正在核对 SM2 的公钥：在脚本里找 SM2 曲线上的点…");
  const keys = await sm2KeysInScripts(alive);
  if (!keys) return null;
  const used = ver ? sm2KeyInCall(ver.outer ?? ver.call) : null;
  const usedAt = used ? keys.find((k) => k.key === used.key) ?? null : null;
  const rows = [];
  const clicks = [];
  if (used) {
    rows.push("公钥：65 字节，十六进制 " + used.key + "——加密时传进去的（" + (ver.outer ?? ver.call).label + " 的参数 " + used.name + "）" + (usedAt ? "，写在 " + usedAt.text + (usedAt.jump ? "（点这里定位）" : "") : "；脚本的字面量里没有它（是运行时拼出来的或从接口取的）"));
    if (usedAt?.jump) clicks.push({ prefix: "公钥：", jump: usedAt.jump });
  } else if (keys.length === 1) {
    rows.push("公钥：65 字节，十六进制 " + keys[0].key + "——SM2 曲线上的点，写在 " + keys[0].text + (keys[0].jump ? "（点这里定位）" : "") + "；脚本里只有这一个");
    if (keys[0].jump) clicks.push({ prefix: "公钥：", jump: keys[0].jump });
  } else {
    keys.forEach((k, i) => {
      rows.push("公钥 " + (i + 1) + "：65 字节，十六进制 " + k.key + "——SM2 曲线上的点，写在 " + k.text + (k.jump ? "（点这里定位）" : ""));
      if (k.jump) clicks.push({ prefix: "公钥 " + (i + 1) + "：", jump: k.jump });
    });
  }
  rows.push("C1：64 字节，十六进制 " + c.x1 + c.y1 + "——曲线上的点 k·G" + (c.prefix04 ? "（04 后面的 64 个字节）" : ""));
  const tailHex = (from, to) => [...c.tail.subarray(from, to)].map((b) => (b < 16 ? "0" : "") + b.toString(16)).join("");
  if (order) {
    const c3 = order === "C1C3C2" ? [0, 32] : [n, n + 32];
    const c2 = order === "C1C3C2" ? [32, 32 + n] : [0, n];
    const r2 = "C2：" + n + " 字节，十六进制 " + tailHex(c2[0], c2[1]) + "——明文 ⊕ KDF(x2 ‖ y2)，和明文一样长";
    const r3 = "C3：32 字节，十六进制 " + tailHex(c3[0], c3[1]) + "——SM3(x2 ‖ 明文 ‖ y2)";
    rows.push(...order === "C1C2C3" ? [r2, r3] : [r3, r2]);
  } else rows.push("C3 和 C2：" + (32 + n) + " 字节，十六进制 " + tailHex(0, 32 + n) + "——32 个字节的 SM3 摘要 C3，和 " + n + " 个字节的 C2（和明文一样长）");
  const box = paramBox(rows);
  for (const k of clicks) {
    const row = Array.from(box.children).find((x) => x.textContent?.startsWith(k.prefix));
    if (row) provClick(row, "在代码里定位这个公钥", k.jump);
  }
  out.push(box);
  if (!used && keys.length > 1) out.push(provLine("info", "脚本里有 " + keys.length + " 个 SM2 公钥（曲线上的点），这次用的是哪一个不确定"));
  for (const k of (ver ? [] : keys).slice(0, 2)) {
    for (const u of k.uses.slice(0, 2)) {
      const text = (keys.length > 1 ? "公钥 " + (keys.indexOf(k) + 1) : "这个公钥") + (u.name ? "（" + u.name + "）" : "") + "传给了 " + u.text + "（" + u.at + (u.jump ? "，点这里定位" : "") + "）";
      out.push(u.jump ? provLink("info", text, "在代码里定位这一处调用", u.jump) : provLine("info", text));
    }
  }
  if (ver) {
    const t = utf8TextOf(ver.v.plain);
    out.push(provHead("info", "明文", ""));
    out.push(bodyBlock(t ?? [...ver.v.plain].map((b) => (b < 16 ? "0" : "") + b.toString(16)).join(""), t !== null ? { plain: true } : { encoded: true }));
    out.push(provEvidence("依据：" + ver.when + "页面调用了 " + ver.call.label + "，记录到的输入" + (ver.v.from === "c3" ? "是 x2 ‖ 明文 ‖ y2" : "以 x2 ‖ y2 开头") + "，(x2, y2) 在 SM2 曲线上。用它在本地按标准的 KDF（SM3）算出 " + n + " 个字节的密钥流，与 C2 异或得出明文，再算 SM3(x2 ‖ 明文 ‖ y2)，与 C3 一个字节不差；C1 也在曲线上"));
    return out;
  }
  if (!c.der) out.push(provHead("warn", "C3 和 C2 的先后", "不确定", { hint: "只看值分不出来：C3 是摘要，C2 是明文异或出来的，都像随机的字节；没有私钥，明文也解不开" }));
  if (note) out.push(provLine("info", note));
  else if (callRec.active) out.push(provLine("info", during ? "这次请求是记录期间发的，记录到的调用里没有 SM2 加密内部的 SM3 调用" : "正在记录加密调用：这次请求是开始记录之前发的。让页面再发一次这个请求，再点新请求里的这个字段"));
  else out.push(actionLink((c.der ? "要看到明文" : "要核对 C3 和 C2 的先后、看到明文") + "：点这里开始记录加密调用，然后让页面再发一次这个请求，再点新请求里的这个字段", "在脚本里认出的加密函数和它里面的 SM3 上记录页面的调用（只读，不改页面）", () => {
    void startCallRecording();
  }));
  out.push(provEvidence("依据：" + (c.der ? "ASN.1 里的 x、y" : c.prefix04 ? "04 后面的 64 个字节当坐标 (x, y)" : "开头的 64 个字节当坐标 (x, y)") + "，满足 SM2 推荐曲线的方程 y² = x³ + ax + b (mod p)。随机的 64 个字节碰巧落在这条曲线上的机会约 2^-255，所以这是 SM2 加密的 C1 = k·G；k 是每次加密现取的随机数，同样的明文每次的值都不同"));
  return out;
}
async function recordedVerdictLines(r, f, alive, progress) {
  const out = [];
  const res = { lines: out, settled: false, note: "" };
  if (!cryptoCalls.length) return res;
  progress("正在核对「" + f.path + "」的加密方式：对记录到的 " + cryptoCalls.length + " 次加密调用…");
  const byIdEarly = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const before = cryptoCalls.filter((c) => c.time <= r.time + 300).sort((a, b) => b.time - a.time || b.seq - a.seq);
  const after = cryptoCalls.filter((c) => c.time > r.time + 300).sort((a, b) => a.time - b.time || a.seq - b.seq);
  const inner = (c) => Number(c.kind === "core");
  const calls = [...before, ...after].sort((a, b) => inner(a) - inner(b)).slice(0, 800).map((c) => ({ id: c.seq, args: c.args, ...c.ret ? { ret: c.ret } : {} }));
  for (const x of calls) {
    const row = byIdEarly.get(x.id);
    if (row && row.kind !== "core") x.args = x.args.map((a) => a.frame === 0 ? a : { name: a.name, frame: a.frame });
  }
  const byId2 = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const findings = [...cryptoBy.values()].map((c) => c.findings).filter((x) => x.length);
  const v = isBinaryString(f.value) ? f.value : f.value.trim();
  const hexish = /^[0-9a-f]+$/i.test(v);
  const search = await localTry({ job: "match-calls", value: v, calls, findings, maxMs: 2500, slice: hexish && v.length % 2 === 0 && !digestsOfSize(v.length / 2).length }, "field", "加密方式核对：对记录到的加密调用出错");
  if (!alive()) return null;
  const atoms = requestAtoms(wireFieldsOf(r), { method: r.method, url: r.url, ...r.postData !== void 0 ? { postData: r.postData } : {} }, f);
  const when = (c) => c.time <= r.time + 300 ? "发这次请求之前 " + fmtAgo(Math.max(0, r.time - c.time)) : "发这次请求之后 " + fmtAgo(c.time - r.time) + "（同样的输入又算了一次）";
  const formula = (m, c) => {
    const name = (m.hmac ? "HMAC-" : "") + m.kind;
    const arg = (i) => i === void 0 ? "" : "变量 " + (c.args[i]?.name ?? "?");
    return name + "(" + (m.hmac ? "密钥 = " + arg(m.key) + "，消息 = " + arg(m.msg) : arg(m.msg)) + ")" + (m.slice ? " 的十六进制（共 " + m.slice.of + " 个字符）的第 " + (m.slice.from + 1) + "～" + m.slice.to + " 个字符" : "，写成" + (/^[A-Za-z]/.test(m.output ?? "") ? " " : "") + m.output);
  };
  const keysShown = /* @__PURE__ */ new Set();
  const inputs = async (m, c) => {
    const msg = m.msg !== void 0 ? c.args[m.msg] : void 0;
    const key = m.key !== void 0 ? c.args[m.key] : void 0;
    if (msg) {
      const l = await explainCallValue("消息", msg, m.msgAs, atoms, alive, c);
      if (!l) return false;
      out.push(...l);
    }
    const kt = key ? key.s !== void 0 ? "s" + key.s : "h" + key.h : "";
    if (key && keysShown.has(kt)) out.push(provLine("info", "密钥与上面的是同一个"));
    else if (key) {
      keysShown.add(kt);
      const l = await explainCallValue("密钥", key, m.keyAs, atoms, alive, c);
      if (!l) return false;
      out.push(...l);
    }
    for (const ch of m.changes ?? []) out.push(provLine("warn", "与标准 " + (m.kind ?? "").replace("改过的 ", "") + " 不同的地方：" + ch + "（别的都与标准相同：只换这几个常量就算出了线上的值）"));
    return true;
  };
  const sm2c = parseSm2Cipher(v);
  let sm2v = null;
  if (sm2c) {
    const seen = /* @__PURE__ */ new Set();
    const sm2In = [];
    const owners = [];
    for (const c of [...before, ...after].slice(0, 800)) {
      for (const a of c.args) {
        if (a.h === void 0 || a.h.length < 128 || seen.has(a.h)) continue;
        seen.add(a.h);
        sm2In.push(a.h);
        owners.push(c);
      }
    }
    if (sm2In.length) progress("正在核对「" + f.path + "」：用记录到的 SM3 输入核对 SM2 的密文…");
    const got = sm2In.length ? await localTry({ job: "sm2-match", value: v, inputs: sm2In }, "field", "加密方式核对：用记录到的 SM3 输入核对 SM2 的密文出错") : null;
    if (!alive()) return null;
    const call = got ? owners[got.index] : void 0;
    if (got && call) {
      const outer22 = cryptoCalls.filter((x) => x !== call && x.what === "cipher" && x.in !== void 0 && call.in !== void 0 && x.in < call.in && (x.out === void 0 || call.in < x.out) && call.time - x.time < 5e3).sort((a, b) => (b.in ?? 0) - (a.in ?? 0))[0] ?? null;
      sm2v = { v: got, call, outer: outer22, when: when(call) };
    }
  }
  const sm2Note = "记录到 " + cryptoCalls.length + " 次加密调用，里面没有 SM2 加密内部的 SM3 调用（输入是 x2 ‖ 明文 ‖ y2、或以 x2 ‖ y2 开头的那种）：C3 和 C2 的先后、明文核对不了" + (callRec.startedAt > r.time ? "。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求" : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? "。这次请求是停止记录之后发的：点记录期间发的那一次请求，或点「再记录」后让页面再发一次" : "（页面里算 SM3 的函数没认出来，或没有记录到）");
  const bigCalls = [...before, ...after].filter((c) => c.ret?.big && c.ret.h).slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h })), ret: c.ret.h }));
  const rsa = bigCalls.length ? await localTry({ job: "rsa-match", value: v, calls: bigCalls, maxMs: 2e3 }, "field", "加密方式核对：重算记录到的模幂出错") : null;
  if (!alive()) return null;
  const rsaCall = rsa ? byId2.get(rsa.id) ?? null : null;
  const matches = search?.matches ?? [];
  const recomputed = matches.find((m) => m.how === "recomputed");
  const returnedAll = matches.filter((m) => m.how !== "recomputed").map((m) => ({ m, c: byId2.get(m.id) })).filter((x) => !!x.c);
  let innermost = returnedAll[0] ?? null;
  let outer2 = [];
  if (innermost) {
    const first = innermost.c;
    const root = returnedAll.filter((x) => x.c === first || nestedIn(first, x.c)).sort((a, b) => (a.c.in ?? 0) - (b.c.in ?? 0))[0];
    const within = returnedAll.filter((x) => x.c === root.c || nestedIn(x.c, root.c)).sort((a, b) => (a.c.out ?? 1e15) - (b.c.out ?? 1e15));
    innermost = within[0] ?? innermost;
    const me = innermost.c;
    outer2 = returnedAll.filter((x) => x.c !== me && nestedIn(me, x.c)).map((x) => x.c).sort((a, b) => (b.in ?? 0) - (a.in ?? 0));
  }
  const returned = innermost?.m;
  let shown = null;
  let produced = false;
  let through = 0;
  let placeAt = -1;
  const marksOf = (m, c) => [
    ...m.msg !== void 0 && c.args[m.msg] ? [{ what: "消息", verb: "拼成", value: c.args[m.msg] }] : [],
    ...m.key !== void 0 && c.args[m.key] ? [{ what: "密钥", verb: "给出", value: c.args[m.key] }] : []
  ];
  let shownMarks = [];
  if (sm2v && sm2c) {
    const l = await sm2VerdictLines(sm2c, sm2v, "", false, alive, progress);
    if (!l) return null;
    out.push(...l);
    shown = sm2v.outer ?? sm2v.call;
    res.settled = true;
    res.located = true;
  } else if (recomputed) {
    const c = byId2.get(recomputed.id);
    shown = c;
    const name = (recomputed.hmac ? "HMAC-" : "") + recomputed.kind;
    out.push(provHead("ok", "加密方式", name + (recomputed.changes ? "（不是标准的：常量改过，改的地方见下面）" : "（标准的）")));
    out.push(provLine("info", "这个值 = " + formula(recomputed, c)));
    if (!await inputs(recomputed, c)) return null;
    out.push(provEvidence("依据：" + when(c) + "页面调用了 " + c.label + "，拿当时记录到的参数在本地" + (recomputed.changes ? "按改过的常量" : "按标准实现") + "重算，" + (recomputed.slice ? "结果里取出来的一段与这个值一个字符不差" : "结果与这个值一个字符不差")));
    shownMarks = marksOf(recomputed, c);
    res.settled = true;
  } else if (rsa && rsaCall) {
    shown = rsaCall;
    const l = await rsaLines(rsa, rsaCall, r, when(rsaCall), alive);
    if (!l) return null;
    out.push(...l);
    res.settled = rsa.padding.kind !== "unknown";
    res.located = true;
    if (!res.settled) res.note = "RSA 的模幂核对上了，填充对不上已知的几种";
  } else if (returned) {
    const c = byId2.get(returned.id);
    shown = c;
    placeAt = out.length;
    out.push(provHead("ok", "加密位置", c.label));
    out.push(provEvidence("依据：" + when(c) + (c.frames.length > 1 ? "页面从这一处调用了 " : "页面调用了 ") + c.label + "，" + (returned.how === "returned" ? "它的返回值就是这个值" : returned.how === "returned-bytes" && returned.output === BINARY_OUTPUT ? "它返回的字节原样就是这段请求体" : returned.how === "returned-bytes" ? "它返回的字节写成" + (/^[A-Za-z]/.test(returned.output ?? "") ? " " : "") + returned.output + "就是这个值" : "这个值是它的返回值里的一段")));
    const sources = c.args.filter((a) => (a.s ?? a.h ?? "").length <= 4096).map((a) => a.s !== void 0 ? { from: "记录到的变量 " + a.name, text: a.s, near: true } : { from: "记录到的变量 " + a.name, bytes: (a.h.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true });
    const shape = valueShape(v);
    if (c.what === "cipher" && sources.length && shape.bytes && shape.bytes.length >= 8) {
      const cr = await localTry({ job: "cipher", value: v, sources, maxMs: 1500 }, "field", "加密方式核对：用记录到的参数解密出错");
      if (!alive()) return null;
      if (cr?.hit) {
        const h = cr.hit;
        out.push(provHead("ok", "加密方式", cipherName(h) + (h.padding && h.padding !== "None" ? "，填充 " + (h.padding === "Zero" ? "补 0" : h.padding) : "")));
        out.push(...hitDetails(h));
        if (h.text !== null) {
          out.push(provHead("info", "解开后的明文", ""));
          out.push(bodyBlock(h.text, { plain: true }));
        }
        res.settled = true;
      }
    }
    res.located = true;
    produced = c.kind === "traced" || c.kind === "named";
    through = libraryLayers(c, outer2);
    for (const o of outer2.slice(0, 3)) {
      const own = o.args.filter((a) => a.frame === 0 && a.s !== void 0 && a.s.length >= 4).slice(0, 3);
      const fr = o.frames[0];
      const texts = [];
      for (const a of own) {
        const parts = await localTry({ job: "explain-text", text: a.s, atoms: atoms.filter((x) => x.kind !== "salt").map((x) => ({ label: x.label, text: x.text })) }, "field", "加密方式核对：拆参数出错") ?? [{ text: a.s }];
        if (!alive()) return null;
        texts.push(a.name + " = " + quoteShort(a.s) + (parts.some((x) => x.label) ? "（= " + parts.map((x) => x.label ?? quoteShort(x.text)).join(" + ") + "）" : ""));
      }
      out.push(provLink(
        "info",
        "往外一层：" + o.label + " 也返回这个值（上面那次调用是在它执行期间发生的，点这里定位）" + (texts.length ? "；传给它的值：" + texts.join("，") : ""),
        "在代码里定位这个函数",
        () => {
          if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
            if (why) setStatus("定位：" + why);
          });
        }
      ));
    }
    if (!res.settled && sm2c) res.note = sm2Note;
    else if (!res.settled) {
      res.note = (produced ? c.label + " 不是认出的标准算法入口；" : "") + "拿这次调用的参数按标准的" + (search?.kinds.length ? " " + search.kinds.join("、") + "（连同 HMAC）" : "摘要") + "重算不出这个值" + (c.what === "cipher" ? "，当密文用这些参数当密钥也解不开" : "") + (produced ? "：算法是页面自己写的，或在标准算法外面又处理过（它的代码见上面「加密位置」里标着「算出这个值的函数」的那一行）" : "");
      const procTop = outer2.length ? outer2[outer2.length - 1] : c;
      if (produced) {
        try {
          res.process = await processLines(procTop, alive);
          if (!alive()) return null;
        } catch (e) {
          rtLog("warn", "写加密过程出错：" + String(e?.message ?? e));
        }
      }
      if (res.process?.length) res.note = procTop.label + " 不是认出的标准算法入口，拿记录到的参数按标准的" + (search?.kinds.length ? " " + search.kinds.join("、") + "（连同 HMAC）" : "摘要") + "重算不出这个值" + (c.what === "cipher" || procTop.what === "cipher" ? "，当密文用这些参数当密钥也解不开" : "") + "：叫不出它是哪种算法。它这次是怎么算的，见下面的加密过程";
      const st = traceStatusLine(c);
      if (st && (!res.process?.length || /最早是从这个函数里出来的/.test(st.textContent ?? ""))) out.push(st);
      const own = c.args.filter((a) => a.frame === 0);
      const list2 = (own.length ? own : c.args).slice(0, 6);
      out.push(provLine("info", list2.length ? "这次调用传给它的值（" + list2.length + " 个）：" : "这次调用没有读到传给它的字符串或字节（参数是对象、数字，或没有参数）"));
      for (const a of list2) {
        if (a.s !== void 0 && a.s.length >= 4) {
          const l = await explainCallValue("参数 " + a.name, a, void 0, atoms, alive, c);
          if (!l) return null;
          out.push(...l);
          if (a.s.length >= 8 && shownMarks.length < 3) shownMarks.push({ what: "参数 " + a.name + " ", verb: "给出", value: a });
        } else {
          out.push(provLine("info", "参数 " + a.name + (a.frame > 0 ? "（往上第 " + a.frame + " 帧）" : "") + (a.h !== void 0 ? "（" + a.h.length / 2 + " 个字节，十六进制）" : "（" + (a.s ?? "").length + " 个字符）") + "："));
          out.push(bodyBlock(a.h ?? a.s ?? "", a.h !== void 0 ? { encoded: true } : { plain: true }));
        }
      }
    }
  } else if (sm2c) res.note = sm2Note;
  else {
    const n = before.length;
    res.note = "记录到 " + cryptoCalls.length + " 次加密调用（发这次请求之前的 " + n + " 次）：没有哪一次的返回值是这个值" + (search?.kinds.length ? "，拿它们的参数按标准的 " + search.kinds.join("、") + "（连同 HMAC）重算也算不出" : "") + (search?.timedOut ? "（调用太多，没对完）" : "") + (callRec.startedAt > r.time ? "。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求" : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? "。这次请求是停止记录之后发的，算它的那几次调用没有记录：点记录期间发的那一次请求，或点「再记录」后让页面再发一次" : "。算它的函数不在记录着的函数里（名字被压缩了、算法是页面自己写的），或者算出来之后又处理过" + (callRec.seeds ? "；正在从写「" + callRec.seedField + "」的函数往里追（已追到 " + recPoints.filter((m) => m.kind === "traced" && m.depth >= 1 && m.ok).length + " 个函数）：每发一次请求追深一层，让页面再发一次，再点新请求里的这个字段" : callRec.active ? "" : "；点「再记录」会从这个字段的写入位置所在的函数往里追"));
  }
  if (shown) {
    const st = await callStackRows(shown, shownMarks, alive, produced && !through, "加密", "field", through);
    if (!st) return null;
    if (st.place && shown.frames.length > 1) {
      if (placeAt >= 0) out[placeAt] = placeHead("加密", st.place);
      else out.push(placeHead("加密", st.place));
    }
    out.push(...st.rows);
  }
  if (/^[0-9a-f]{16,}$/i.test(f.field) && !/[.[]/.test(f.path)) {
    const ns = await localTry({ job: "match-calls", value: f.field, calls, findings, maxMs: 2500, slice: true }, "field", "加密方式核对：对字段的名字出错");
    if (!alive()) return null;
    const m = ns?.matches.find((x) => x.how === "recomputed");
    const c = m ? byId2.get(m.id) : void 0;
    if (m && c) {
      res.nameComputed = true;
      out.push(provLine("ok", "这个字段的名字「" + f.field + "」也是算出来的：" + formula(m, c) + "（" + when(c) + "的另一次调用，同样在本地重算核对过）"));
      if (!await inputs(m, c)) return null;
      if (c !== shown) {
        const st = await callStackRows(c, marksOf(m, c), alive);
        if (!st) return null;
        out.push(...st.rows);
      }
    }
  }
  return res;
}
async function showFieldProvenance(r, f, out) {
  const seq = ++provSeq;
  dropLocalJobs("field");
  out.replaceChildren(provLine("info", "正在找写「" + f.path + "」的位置…"));
  if (f.where === "query" || f.where === "header" || f.where === "cookie") watchFor = { field: f.field, watches: watchesFor(r) };
  const lines = [];
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g2) => g2.where === f.where && g2.path === f.path).map((g2) => g2.value));
  const shapes = fieldShapes(vals);
  lines.push(provHead("info", "值", valueShape(f.value).text));
  lines.push(bodyBlock(f.value, { encoded: true }));
  const distinct2 = [...new Set(vals)];
  if (vals.length > 1) {
    lines.push(provLine("info", distinct2.length === 1 ? "同一接口的 " + vals.length + " 次请求里这个值都相同" : "同一接口的 " + vals.length + " 次请求里有 " + distinct2.length + " 个不同的值（" + shapes.map((s) => s.shape + " ×" + s.count).join("；") + "），另外的："));
    for (const v of distinct2.filter((v2) => v2 !== f.value).slice(0, 3)) lines.push(bodyBlock(v, { encoded: true }));
  }
  let verdictAt = lines.length;
  out.replaceChildren(...lines, provLine("info", "正在核对「" + f.path + "」的加密方式…"));
  const origin = await fieldOriginLines(r, f, () => seq === provSeq, (text) => {
    if (seq === provSeq) out.replaceChildren(...lines, provLine("info", text));
  });
  if (seq !== provSeq || !origin) return;
  if (origin.settled) lines.push(...origin.lines);
  let recorded = null;
  let sm2Settled = false;
  if (!origin.settled) {
    recorded = await recordedVerdictLines(r, f, () => seq === provSeq, (text) => {
      if (seq === provSeq) out.replaceChildren(...lines, provLine("info", text));
    });
    if (seq !== provSeq || !recorded) return;
    const sm2c = recorded.settled ? null : parseSm2Cipher(isBinaryString(f.value) ? "" : f.value);
    if (sm2c) {
      const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
      const l = await sm2VerdictLines(sm2c, null, recorded.note, during, () => seq === provSeq, (text) => {
        if (seq === provSeq) out.replaceChildren(...lines, provLine("info", text));
      });
      if (seq !== provSeq || !l) return;
      lines.push(...l);
      sm2Settled = true;
    }
    lines.push(...recorded.lines);
    verdictAt = lines.length;
  }
  const settledEarly = origin.settled || !!recorded?.settled || sm2Settled;
  const headEnd = lines.length;
  out.replaceChildren(...lines, provLine("info", "正在找写「" + f.path + "」的位置…"));
  const vmHits = f.value.length >= 4 ? vmPanel?.countMatches(f.value) ?? 0 : 0;
  if (vmHits > 0) {
    const l = provLine("ok", "虚拟机记录里有 " + vmHits + " 条含这个值：点这里查看、往回追");
    l.style.cursor = "pointer";
    l.addEventListener("click", () => vmPanel?.search(f.value));
    lines.push(l);
  }
  if (new Set(shapes.map((s) => s.shape.split(" · ")[0])).size > 1 && ![...new Set(vals)].slice(0, 20).every((x) => !isBinaryString(x) && !!parseSm2Cipher(x.trim()))) {
    lines.push(provLine("warn", "同一字段有不止一种长度：可能有不止一条写入路径（例如签名后又被包装函数改写、重试时换了值）。每一种都要对到实际发出的请求，再决定用哪一种"));
  }
  for (const snap of pauseSnaps) {
    const sc = scripts.find((x) => x.url === snap.url);
    for (const e of matchPauseValues(snap.id, snap.values, label, [f])) {
      const ln = sc && e.declStart >= 0 ? sc.source.slice(0, e.declStart).split("\n").length : 0;
      const how = e.match === "exact" ? "与它相同" : e.match === "value-in-field" ? "是它的一部分" : "包含它";
      lines.push(provLine("ok", "断点时变量 " + e.original + "（" + shortUrl(snap.url) + (ln ? " 第 " + ln + " 行声明" : "") + "）的值" + how));
    }
  }
  const nat = f.where === "query" || f.where === "header" || f.where === "cookie" ? await nativeFieldLines(r, f, () => seq === provSeq) : null;
  if (seq !== provSeq) return;
  if (nat?.lines.length) {
    lines.push(...nat.lines);
    out.replaceChildren(...lines, provLine("info", "正在找写「" + f.path + "」的位置…"));
  }
  const byScript = /* @__PURE__ */ new Map();
  r.frames.forEach((fr, i) => {
    const at = frameScriptOffset(fr);
    if (!at) return;
    const e = byScript.get(at.sc) ?? { scriptId: fr.scriptId, stack: [] };
    e.stack.push({ frame: i, offset: at.offset });
    byScript.set(at.sc, e);
  });
  const pausedAt = /* @__PURE__ */ new Map();
  for (const p of pauseTrail) {
    if (p.time > r.time) continue;
    for (const fr of p.frames) {
      const at = frameScriptOffset(fr);
      if (!at) continue;
      const list2 = pausedAt.get(at.sc) ?? [];
      list2.push(at.offset);
      pausedAt.set(at.sc, list2);
    }
  }
  const prepared = [];
  const prepare = async (sc, scriptId, rawStack, offStack) => {
    if (typeof sc.recovered !== "string") {
      const others = [...viewInFlight.keys()].filter((x) => x !== sc).length;
      out.replaceChildren(...lines.slice(0, headEnd), provLine("info", "正在生成 " + shortUrl(sc.url) + " 的还原视图（混淆的字段名要先解码" + (others ? "；另外 " + others + " 个脚本的也在生成或者排着" : "") + "）…"));
      try {
        await ensureRestoredView(sc);
      } catch (err) {
        rtLog("warn", "字段溯源：生成还原视图失败：" + String(err?.message ?? err));
      }
      if (seq !== provSeq) return false;
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === "string" && !!pm;
    const code = restored ? sc.recovered : sc.source;
    const wk = codeKey(sc, restored, code) + ":" + f.where + ":" + f.field;
    let writers = writersBy.get(wk) ?? null;
    if (!writers) {
      out.replaceChildren(...lines.slice(0, headEnd), provLine("info", "正在 " + shortUrl(sc.url) + " 里找写「" + f.path + "」的位置…"));
      writers = await localTry({ job: "field-writers", code, field: f.field, header: f.where === "header", cookie: f.where === "cookie" }, "field", "字段溯源：分析 " + shortUrl(sc.url) + " 出错");
      if (seq !== provSeq) return false;
      if (!writers) return true;
      if (writersBy.size >= 64) writersBy.delete(writersBy.keys().next().value);
      writersBy.set(wk, writers);
    }
    const stack = rawStack.map((s) => ({ frame: s.frame, offset: restored ? mapRange(pm, "input-to-gen", s.offset, s.offset + 1, code)?.start ?? -1 : s.offset })).filter((s) => s.offset >= 0);
    const paused = (pausedAt.get(sc) ?? []).map((o) => restored ? mapRange(pm, "input-to-gen", o, o + 1, code)?.start ?? -1 : o).filter((o) => o >= 0);
    prepared.push({ sc, scriptId, restored, code, stack, paused, writers, offStack });
    return true;
  };
  const firstScripts = [...byScript].slice(0, PROV_SCRIPT_MAX);
  ensureRestoredViews(firstScripts.map(([sc]) => sc));
  for (const [sc, e] of firstScripts) if (!await prepare(sc, e.scriptId, e.stack, false)) return;
  const relate = async () => {
    const list2 = prepared.map((p) => ({ label: shortUrl(p.sc.url) + (p.restored ? " 还原后" : " "), url: p.sc.url, code: p.code, stack: p.stack }));
    out.replaceChildren(...lines.slice(0, headEnd), provLine("info", "正在按这次请求的调用栈核对找到的写入位置…"));
    const got = await localTry({ job: "relate-writers", scripts: list2, field: f.field, header: f.where === "header", cookie: f.where === "cookie" }, "field", "字段溯源：按调用栈给写入位置分类时出错");
    if (seq !== provSeq) return null;
    return got ?? { related: prepared.map((x) => x.writers.map((w) => ({ ...w, role: "elsewhere", frame: null }))), wanted: [] };
  };
  let res;
  {
    const got = await relate();
    if (!got) return;
    res = got;
  }
  const confirmed = () => res.related.some((ws) => ws.some((w) => w.role === "last" || w.role === "on-stack" || w.role === "called-before"));
  let extraLeft = PROV_EXTRA_MAX;
  let skipped = 0;
  if (byScript.size > 0 && !confirmed()) {
    const more = (sc) => {
      const e = byScript.get(sc);
      return prepare(sc, e?.scriptId ?? liveScriptId(sc) ?? "", e?.stack ?? [], !e);
    };
    const rest = scripts.filter((sc) => !prepared.some((p) => p.sc === sc));
    const withField = rest.filter((sc) => mayWriteField(sc, f.field, f.where === "header"));
    const rank = (sc) => byScript.has(sc) ? 0 : res.wanted.length && definesWanted(sc, res.wanted) ? 1 : 2;
    const ranked = withField.map((sc) => ({ sc, r: rank(sc) })).sort((a, b) => a.r - b.r).map((x) => x.sc);
    skipped = Math.max(0, ranked.length - extraLeft);
    ensureRestoredViews(ranked.slice(0, extraLeft));
    for (const sc of ranked.slice(0, extraLeft)) {
      if (!await more(sc)) return;
      extraLeft--;
    }
    if (extraLeft < PROV_EXTRA_MAX) {
      const got = await relate();
      if (!got) return;
      res = got;
    }
    if (!confirmed() && res.wanted.length && extraLeft > 0) {
      const bridges = rest.filter((sc) => !prepared.some((p) => p.sc === sc) && definesWanted(sc, res.wanted)).slice(0, Math.min(2, extraLeft));
      ensureRestoredViews(bridges);
      for (const sc of bridges) {
        if (!await more(sc)) return;
        extraLeft--;
      }
      if (bridges.length) {
        const got = await relate();
        if (!got) return;
        res = got;
      }
    }
  }
  if (seq !== provSeq) return;
  const verdictPending = settledEarly ? null : provLine("info", "正在核对「" + f.path + "」的加密方式…");
  if (verdictPending) lines.splice(verdictAt, 0, verdictPending);
  const found = [];
  prepared.forEach((p, i) => {
    for (const w of res.related[i]) {
      const pausedIn = !!w.fn && p.paused.some((o) => o >= w.fn.start && o <= w.fn.end);
      found.push({ sc: p.sc, scriptId: p.scriptId, w, restored: p.restored, offStack: p.offStack, ...pausedIn ? { pausedIn } : {} });
    }
  });
  const lasts = found.filter((x) => x.w.role === "last").sort((a, b) => (a.w.frame ?? 99) - (b.w.frame ?? 99));
  for (const x of lasts.slice(1)) x.w = { ...x.w, role: "on-stack" };
  const order = { last: 0, "on-stack": 1, branch: 2, "called-before": 3, used: 4, callback: 5, "after-call": 6, elsewhere: 7 };
  found.sort((a, b) => order[a.w.role] - order[b.w.role] || Number(!!b.pausedIn) - Number(!!a.pausedIn) || Number(!!b.w.certain) - Number(!!a.w.certain) || Number(a.offStack) - Number(b.offStack) || (a.w.through?.length ?? 0) - (b.w.through?.length ?? 0) || (a.w.frame ?? 99) - (b.w.frame ?? 99));
  {
    const seeds = [];
    for (const x of found.slice(0, 8)) {
      const pm = restoredPosOf.get(x.sc);
      const o = x.restored && pm ? mapRange(pm, "gen-to-input", x.w.start, x.w.end, x.sc.source) : { start: x.w.start, end: x.w.end };
      if (o && o.start >= 0) seeds.push({ sc: x.sc, start: o.start, end: o.end });
    }
    traceSeedsFor = { field: f.field, header: f.where === "header", seeds, scan: prepared.filter((x) => !x.offStack).map((x) => x.sc) };
  }
  const extra = prepared.filter((p) => p.offStack).length;
  const onStack = prepared.length - extra;
  const searched = (byScript.size <= onStack ? "在这次请求调用栈上的 " + byScript.size + " 个脚本" : "这次请求调用栈上有 " + byScript.size + " 个脚本，在" + (onStack === PROV_SCRIPT_MAX ? "离发请求最近的 " + PROV_SCRIPT_MAX + " 个" : "其中 " + onStack + " 个")) + (extra ? "、另外 " + extra + " 个不在调用栈上的脚本" : "") + (skipped ? "（还有 " + skipped + " 个像是写了这个字段的脚本没看）" : "") + "里";
  if (byScript.size === 0) {
    if (!nat?.found) lines.push(provHead("warn", "写入位置", "找不到"), provEvidence("这次请求调用栈上的脚本都不在左侧列表里"));
  } else if (found.length === 0 && recorded?.nameComputed) lines.push(provHead("info", "写入位置", "见上面「加密位置」的调用栈"));
  else if (found.length === 0 && nat?.found) ;
  else if (found.length === 0) lines.push(provHead("warn", "写入位置", "没找到"), provEvidence(searched + "没找到写「" + f.field + "」的代码：字段名可能是运行时拼出来的、还没解码（在发请求的位置下断点，解码后再看），也可能是浏览器或别的脚本加的" + (f.where === "query" || f.where === "header" || f.where === "cookie" ? "。开始记录加密调用、再刷新页面让它发一次这个请求：会停在浏览器自带的 " + (f.where === "query" ? "XMLHttpRequest.open、fetch" : f.where === "header" ? "setRequestHeader" : "document.cookie 的写入") + " 上，看是哪段代码加的" : "")));
  else {
    lines.push(provHead("info", "写入位置", "", { hint: "点一行在还原后代码里定位", tip: searched + "找" }));
    if (f.where === "header" && !found.some((x) => x.w.toHeader)) {
      lines.push(provLine("warn", "没找到明确写进请求头的代码（x.headers[…]、headers: { … }、setRequestHeader…）：下面只是同名属性的写入，可能和这个请求头无关"));
    } else if (f.where === "header" && found.length === 1) {
      lines.push(provEvidence((extra ? "找过的脚本里" : "调用栈上的脚本里") + "只有这一处把「" + f.field + "」写进请求头"));
    }
  }
  for (const x of found.slice(0, 40)) {
    const row = document.createElement("div");
    row.className = "req-writer role-" + x.w.role;
    const tag = document.createElement("span");
    tag.className = "req-tag" + (x.w.role === "elsewhere" || x.w.role === "after-call" ? " lib" : "");
    const calledBy = x.w.role === "called-before" ? (x.w.certain ? "" : "（静态推断）") + "（帧 #" + x.w.frame + " " + (x.w.via || "(匿名函数)") + (x.w.through?.length ? "，经 " + x.w.through.join(" → ") + " 调到这里" : "") + (x.w.callScript ? "，在 " + x.w.callScript + "第 " + x.w.callLine + " 行" : "") + (x.w.calledAs ? "，调用时用的名字是 " + x.w.calledAs : "") + (x.w.callbackOf ? "，是它传给 " + x.w.callbackOf + " 的回调" : "") + "）" : x.w.role === "used" ? "（静态推断）（帧 #" + x.w.frame + " " + (x.w.via || "(匿名函数)") + " 用到了 " + x.w.object + "）" : null;
    tag.textContent = ROLE_TEXT[x.w.role] + (calledBy !== null ? calledBy : x.w.role === "callback" ? "（传给 " + (x.w.via || "别的函数") + "，发请求前执行完已返回）" : x.w.frame !== null && x.w.role !== "last" && x.w.role !== "elsewhere" ? "（帧 #" + x.w.frame + (x.w.via ? " " + x.w.via : "") + "）" : x.w.role === "last" ? "（帧 #" + x.w.frame + "）" : "");
    if (ROLE_TIP[x.w.role]) tag.title = ROLE_TIP[x.w.role];
    if (x.pausedIn) {
      tag.classList.remove("lib");
      tag.textContent += " · 发请求前断点停过这个函数";
    }
    const loc = document.createElement("span");
    loc.className = "req-loc";
    loc.textContent = shortUrl(x.sc.url) + (x.restored ? " 还原后第 " : " 第 ") + x.w.line + " 行" + (x.w.fn ? " · " + (x.w.fn.name || "(匿名函数)") : " · 顶层");
    const code = document.createElement("code");
    code.className = "req-writer-code";
    code.textContent = x.w.text;
    row.append(tag, loc, code);
    row.title = "在还原后代码里定位这一行";
    row.addEventListener("click", () => {
      const pm = restoredPosOf.get(x.sc);
      const o = x.restored && pm ? mapRange(pm, "gen-to-input", x.w.start, x.w.start + 1, x.sc.source)?.start ?? -1 : x.w.start;
      if (o < 0) {
        setStatus("这一处对不回原文");
        return;
      }
      const starts = lineStartOffsets(x.sc.source);
      let ln = 0;
      while (ln + 1 < starts.length && starts[ln + 1] <= o) ln++;
      const ds = discoveredScripts.get(x.scriptId);
      const sl = ds?.startLine ?? x.sc.startLine ?? 0;
      const col = o - starts[ln] + (ln === 0 ? ds?.startColumn ?? x.sc.startColumn ?? 0 : 0);
      void jumpToFunction({ scriptId: x.scriptId, lineNumber: ln + sl, columnNumber: col }, true).then((why) => {
        if (why) setStatus("定位写入位置：" + why);
      });
    });
    lines.push(row);
  }
  if (found.length > 40) lines.push(provLine("info", "……共 " + found.length + " 处，只列前 40 处"));
  out.replaceChildren(...lines);
  if (!verdictPending) return;
  const verdict = await fieldVerdictLines(r, f, prepared, origin, recorded, () => seq === provSeq, (text) => {
    if (seq === provSeq) verdictPending.textContent = text;
  }, nat?.why ?? []);
  if (seq !== provSeq || !verdict) return;
  verdictPending.replaceWith(...verdict);
}
async function showBodyProvenance(r, f, out) {
  const seq = ++provSeq;
  dropLocalJobs("field");
  const alive = () => seq === provSeq;
  const bin = isBinaryString(f.value);
  const bytes = bin ? latin1Bytes$1(f.value) : null;
  const lines = [];
  lines.push(provHead("info", "值", bytes ? binaryFacts(bytes) : valueShape(f.value).text));
  lines.push(bodyBlock(bytes ? hexDump(bytes) : f.value, { encoded: true }));
  if (r.postDataTruncated) lines.push(provLine("warn", "正文超过 32 KB，这里只有前 32 KB：解出来的明文也只有前面一段，或者解不出来"));
  const progress = (text) => {
    if (alive()) out.replaceChildren(...lines, provLine("info", text));
  };
  progress("正在核对请求体…");
  const recorded = await recordedVerdictLines(r, f, alive, progress);
  if (!alive() || !recorded) return;
  lines.push(...recorded.lines);
  if (recorded.located) {
    if (!recorded.settled) lines.push(provHead("warn", "加密方式", "不确定"), ...recorded.note ? [provEvidence(recorded.note)] : [], ...recorded.process ?? []);
    out.replaceChildren(...lines);
    return;
  }
  if (!bin) {
    const dec = decodeOnly(f.value.trim());
    if (dec) {
      lines.push(provHead("ok", "加密方式", "没有加密，只是编码（" + dec.steps.join(" → ") + "之后就是读得通的文本）"));
      lines.push(bodyBlock(dec.text, { plain: true }));
      out.replaceChildren(...lines);
      return;
    }
  }
  const near = [];
  for (const fr of r.frames) {
    const at = frameScriptOffset(fr);
    if (at && !near.includes(at.sc)) near.push(at.sc);
  }
  if (activeScript && !near.includes(activeScript)) near.push(activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3e6);
  const local = await localDecrypt(f.value, [...near.slice(0, 6), ...others], /* @__PURE__ */ new Set(), alive, progress, "encrypt", Date.now() + 5e3);
  if (!alive() || !local) return;
  if (local.hit && !local.hit.ivUnknown) {
    const h = local.hit;
    const place = local.site ? await codePlaceRows(local.site.u, { start: local.site.site.start, end: local.site.site.end, fn: local.site.site.fn ? local.site.site.fn.label : "顶层" }, "加密", "field", alive) : [];
    if (!alive() || !place) return;
    lines.push(...localHitLines(local, "", !place.length), ...place);
    if (h.text !== null) {
      lines.push(provHead("info", "解开后的明文", "", h.compressed ? { hint: "解密后还有一层 " + h.compressed + " 压缩，已经解压" } : {}));
      lines.push(bodyBlock(h.text, { plain: true }));
    }
    out.replaceChildren(...lines);
    return;
  }
  progress("正在找页面里的解密函数（请求体和返回内容常用同一套加解密）…");
  const cands = await decryptCandsIn(near, others, "field", alive, progress);
  if (!alive() || !cands) return;
  const got = cands.length && f.value.length <= 512 * 1024 ? await tryDecryptCands(f.value, cands, "field", alive, progress) : { hit: null, tries: [] };
  if (!alive() || !got) return;
  if (got.hit) {
    const h = got.hit;
    lines.push(provHead("ok", "明文", "", { hint: candHitHint(h, "请求体") }));
    lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
    lines.push(provHead("warn", "加密方式", "不确定"), provEvidence("上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法" + (local.used.length ? "；在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 " + local.tried + " 种组合，都解不开" : "")));
  } else {
    lines.push(provHead("warn", "加密方式", "不确定"));
    lines.push(provEvidence("没解出来。" + (local.used.length ? "在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 " + local.tried + " 种组合（" + local.siteCount + " 处加密调用附近的 " + local.literals + " 个字面量" + (local.live ? "、加密函数闭包里的 " + local.live + " 个值" : "") + "当密钥），都解不开" : "脚本里没找到写成 x.encrypt(…) 的加密调用，没有可以在本地试的密钥") + "；" + (cands.length ? "页面里的解密函数试了 " + Math.min(cands.length, 16) + " 个，都没解出明文：" + got.tries.slice(0, 4).join("；") : "页面里没找到解密函数（名字像 decrypt，或里面调用了 x.decrypt(…)）")));
  }
  const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
  if (recorded.note) lines.push(provLine("info", recorded.note));
  else if (during) lines.push(provLine("info", "这次请求是记录期间发的，记录着的 " + (callRec.points + callRec.seeds) + " 个函数一次都没有被调用：加密它的函数不在记录着的函数里（名字被压缩了，或算法是页面自己写的），再发请求也一样"));
  if (callRec.active) {
    if (!recorded.note && !during) lines.push(provLine("info", "正在记录加密调用：这次请求是开始记录之前发的。让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的「(正文)」，记录到的那次加密调用就是加密位置"));
  } else lines.push(actionLink("要确定它的加密位置：点这里开始记录加密调用，然后让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的「(正文)」", "在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）", () => {
    void startCallRecording();
  }));
  out.replaceChildren(...lines);
}
let respSeq = 0;
function liveScriptId(sc) {
  const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  return live?.scriptId ?? sc.scriptId;
}
function decryptArgs(value, form) {
  return form ? JSON.stringify([{ [BYTES_KEY]: form, v: Array.from(latin1Bytes$1(value)) }]) : JSON.stringify([value]);
}
async function decryptInSandbox(sc, o, rStart, value, owner = "resp") {
  if (typeof sc.recovered !== "string") {
    try {
      await refreshRestoredView(sc);
    } catch {
    }
  }
  const pm = restoredPosOf.get(sc);
  if (typeof sc.recovered !== "string" || !pm) return { reason: "没有还原视图" };
  const rs = rStart ?? mapRange(pm, "input-to-gen", o.start, o.start + 1, sc.recovered)?.start;
  if (rs === void 0) return { reason: "在还原后代码里找不到这个函数" };
  const plan = await localTry({ job: "export-plan", code: sc.recovered, at: rs + 1 }, owner, "解密函数：切出它的代码出错");
  if (!plan) return { reason: "没能切出这个函数" };
  if (!plan.ok) return { reason: plan.message };
  const forms = isBinaryString(value) ? ["ArrayBuffer", "Uint8Array"] : [null];
  const { values, reasons } = await exportValuesFor(sc, plan, { args: decryptArgs(value, forms[0]), expected: "null" });
  const missing = missingExternals(plan, values).map((x) => x.name + (reasons.get(x.name) ? "：" + reasons.get(x.name) : ""));
  let last = { reason: "沙箱没有返回结果" };
  for (const form of forms) {
    const args = decryptArgs(value, form);
    const res = await callSandbox("export-run", { code: buildExportCheck(plan, values, [args]) });
    const r0 = Array.isArray(res) ? res[0] : null;
    if (!r0) {
      last = { reason: "沙箱没有返回结果" };
      continue;
    }
    if (!r0.ok) {
      last = { reason: "沙箱里报错：" + String(r0.error).slice(0, 120) + (missing.length ? "（没读到页面里的 " + missing.join("；") + "）" : "") };
      continue;
    }
    last = { out: r0.value ?? "undefined", args };
    let v;
    try {
      v = JSON.parse(last.out);
    } catch {
      v = void 0;
    }
    if (readablePlain(typeof v === "string" ? v : v !== void 0 ? JSON.stringify(v) : "", value).readable) return last;
  }
  return last;
}
const FORMAT_RESP_KEY = "ob_recover_format_response";
const formatRespBox = document.getElementById("opt-format-response");
if (formatRespBox) formatRespBox.checked = localStorage.getItem(FORMAT_RESP_KEY) !== "0";
function formatResponseOn() {
  return formatRespBox ? formatRespBox.checked : localStorage.getItem(FORMAT_RESP_KEY) !== "0";
}
const bodyBlocks = /* @__PURE__ */ new Set();
formatRespBox?.addEventListener("change", () => {
  localStorage.setItem(FORMAT_RESP_KEY, formatRespBox.checked ? "1" : "0");
  for (const b of [...bodyBlocks]) {
    if (b.el.isConnected) b.render();
    else bodyBlocks.delete(b);
  }
});
const BODY_LINES = 12;
const BODY_LINES_PLAIN = 20;
const BODY_LINE_CHARS = 2e3;
const BODY_OPEN_MAX = 2e5;
function bodyBlock(text, o = {}) {
  const pre = document.createElement("pre");
  pre.className = "req-body-text" + (o.plain ? " plain" : "");
  let open = false;
  let pretty;
  const render = () => {
    let shown = text;
    if (!o.encoded && formatResponseOn()) {
      if (pretty === void 0) {
        pretty = null;
        const s = text.trim();
        if (s.startsWith("{") || s.startsWith("[")) {
          try {
            pretty = JSON.stringify(JSON.parse(s), null, 2);
          } catch {
          }
        }
      }
      if (pretty !== null) shown = pretty;
    }
    pre.classList.toggle("open", open);
    pre.scrollTop = 0;
    if (open) {
      pre.textContent = shown.length > BODY_OPEN_MAX ? shown.slice(0, BODY_OPEN_MAX) + "\n…（其余 " + (shown.length - BODY_OPEN_MAX) + " 个字符没有显示）" : shown;
      pre.title = "在框里滚动查看全部；点一下内容收起";
      return;
    }
    const max = o.encoded ? 1 : o.plain ? BODY_LINES_PLAIN : BODY_LINES;
    const head = [];
    let at = 0;
    let more = false;
    while (head.length < max) {
      const nl = shown.indexOf("\n", at);
      const line = nl < 0 ? shown.slice(at, at + BODY_LINE_CHARS + 1) : shown.slice(at, Math.min(nl, at + BODY_LINE_CHARS + 1));
      head.push(line.length > BODY_LINE_CHARS ? line.slice(0, BODY_LINE_CHARS) + "…" : line);
      if (nl < 0) {
        at = shown.length;
        break;
      }
      at = nl + 1;
    }
    if (at < shown.length) more = true;
    pre.textContent = head.join("\n") + (more ? o.encoded ? " …" : "\n…" : "");
    pre.title = "显示不下的用省略号表示，点一下展开全部（共 " + shown.length + " 个字符）";
  };
  pre.addEventListener("click", (e) => {
    if (e.target === pre && (e.offsetX >= pre.clientWidth || e.offsetY >= pre.clientHeight)) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && pre.contains(sel.anchorNode)) return;
    open = !open;
    render();
  });
  render();
  bodyBlocks.add({ el: pre, render });
  if (bodyBlocks.size > 8) {
    for (const b of [...bodyBlocks]) if (!b.el.isConnected && b.el !== pre) bodyBlocks.delete(b);
  }
  return pre;
}
function localKey(sc, restored, code) {
  return sc.url + ":" + code.length + (restored ? ":r" : ":o");
}
function codeKey(sc, restored, code) {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = Math.imul(h, 31) + code.charCodeAt(i) | 0;
  return localKey(sc, restored, code) + ":" + h;
}
const newLane = () => ({ queue: [], running: null, worker: null, jobTimer: null, idleTimer: null });
const localLanes = { resp: newLane(), field: newLane(), rec: newLane() };
let localWorkerBroken = false;
let localWorkerAnswered = false;
let localJobId = 0;
const LOCAL_JOB_TIMEOUT_MS = 3e4;
const LOCAL_IDLE_MS = 12e4;
const LOCAL_CANCELLED = "已取消";
function stopLocalWorker(lane) {
  if (lane.jobTimer !== null) {
    clearTimeout(lane.jobTimer);
    lane.jobTimer = null;
  }
  if (lane.idleTimer !== null) {
    clearTimeout(lane.idleTimer);
    lane.idleTimer = null;
  }
  if (lane.worker) {
    try {
      lane.worker.terminate();
    } catch {
    }
    lane.worker = null;
  }
}
function failLocalRunning(lane, why) {
  const p = lane.running;
  lane.running = null;
  stopLocalWorker(lane);
  if (p) p.reject(new Error(why));
}
function pumpLocalJobs(lane) {
  if (lane.running || !lane.queue.length) return;
  const p = lane.queue.shift();
  lane.running = p;
  if (lane.idleTimer !== null) {
    clearTimeout(lane.idleTimer);
    lane.idleTimer = null;
  }
  if (!localWorkerBroken && !lane.worker) {
    try {
      const w = new Worker(new URL(
        /* @vite-ignore */
        "/assets/decoder-analysis.worker-DT22-QYe.js",
        import.meta.url
      ), { type: "module" });
      w.onmessage = (ev) => {
        const d = ev.data;
        const cur = lane.running;
        if (lane.worker !== w || !cur || d?.id !== cur.id) return;
        localWorkerAnswered = true;
        lane.running = null;
        if (lane.jobTimer !== null) {
          clearTimeout(lane.jobTimer);
          lane.jobTimer = null;
        }
        if (d.ok) cur.resolve(d.result);
        else cur.reject(new Error(String(d.error ?? "Worker 没有返回结果")));
        if (!lane.queue.length) lane.idleTimer = window.setTimeout(() => {
          if (!lane.running && !lane.queue.length) stopLocalWorker(lane);
        }, LOCAL_IDLE_MS);
        pumpLocalJobs(lane);
      };
      w.onerror = (e) => {
        if (lane.worker !== w) return;
        const cur = lane.running;
        lane.running = null;
        stopLocalWorker(lane);
        if (!localWorkerAnswered) {
          localWorkerBroken = true;
          rtLog("warn", "本地分析的 Worker 开不了（" + String(e?.message ?? "未知错误") + "），改在面板的主线程上算");
          if (cur) lane.queue.unshift(cur);
        } else if (cur) cur.reject(new Error("Worker 出错：" + String(e?.message ?? "未知错误")));
        pumpLocalJobs(lane);
      };
      lane.worker = w;
    } catch {
      localWorkerBroken = true;
    }
  }
  if (localWorkerBroken || !lane.worker) {
    setTimeout(() => {
      if (lane.running !== p) return;
      lane.running = null;
      try {
        p.resolve(runLocalJob(p.job));
      } catch (err) {
        p.reject(err instanceof Error ? err : new Error(String(err)));
      }
      pumpLocalJobs(lane);
    }, 0);
    return;
  }
  lane.jobTimer = window.setTimeout(() => {
    failLocalRunning(lane, "超过 " + LOCAL_JOB_TIMEOUT_MS / 1e3 + " 秒没算完");
    pumpLocalJobs(lane);
  }, LOCAL_JOB_TIMEOUT_MS);
  try {
    lane.worker.postMessage({ id: p.id, op: "local-analysis", params: p.job });
  } catch (err) {
    failLocalRunning(lane, "向 Worker 发送失败：" + String(err?.message ?? err));
    pumpLocalJobs(lane);
  }
}
function localJob(job, owner) {
  const lane = localLanes[owner];
  return new Promise((resolve, reject2) => {
    lane.queue.push({ id: ++localJobId, job, resolve, reject: reject2 });
    pumpLocalJobs(lane);
  });
}
async function localTry(job, owner, what) {
  try {
    return await localJob(job, owner);
  } catch (err) {
    const m = String(err?.message ?? err);
    if (m !== LOCAL_CANCELLED) rtLog("warn", what + "：" + m);
    return null;
  }
}
function dropLocalJobs(owner) {
  const lane = localLanes[owner];
  for (const p of lane.queue.splice(0)) p.reject(new Error(LOCAL_CANCELLED));
  if (lane.running) failLocalRunning(lane, LOCAL_CANCELLED);
}
const sitesBy = /* @__PURE__ */ new Map();
async function localDecrypt(value, list2, skip, alive, progress, kind = "decrypt", deadline = Infinity) {
  const word = kind === "encrypt" ? "加密" : "解密";
  const owner = kind === "encrypt" ? "field" : "resp";
  const res = { hit: null, site: null, used: [], kind, siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null };
  const literals = [];
  const left = (ms) => Math.max(200, Math.min(ms, deadline - Date.now()));
  for (const sc of list2) {
    if (res.used.length >= 8 || Date.now() > deadline) break;
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === "string" && !!pm;
    const code = restored ? sc.recovered : sc.source;
    const key = localKey(sc, restored, code);
    if (skip.has(key) || code.length > 3e6 || !(kind === "encrypt" ? /encrypt|encipher/i : /decrypt|decipher/i).test(code)) continue;
    skip.add(key);
    const ck = codeKey(sc, restored, code) + ":" + kind;
    let got = sitesBy.get(ck) ?? null;
    if (!got) {
      progress("正在 " + shortUrl(sc.url) + " 里找" + word + "的调用…");
      got = await localTry({ job: "sites", code, kind }, owner, "本地" + word + "核对：分析 " + shortUrl(sc.url) + " 出错");
      if (!alive()) return null;
      if (!got) continue;
      if (sitesBy.size >= 24) sitesBy.delete(sitesBy.keys().next().value);
      sitesBy.set(ck, got);
    }
    if (!got.sites.length) continue;
    const idx = res.used.length;
    res.used.push({ sc, restored, code, sites: got.sites });
    res.siteCount += got.sites.length;
    for (const l of got.literals) literals.push({ ...l, script: String(idx) });
  }
  if (!res.used.length) return res;
  res.literals = literals.length;
  const count = (s) => {
    res.tried += s.stats.tried;
    res.keys = Math.max(res.keys, s.stats.keys + s.stats.passphrases);
  };
  progress("正在用脚本里的 " + literals.length + " 个字面量当密钥，在本地按标准算法试…");
  const first = await localTry({ job: "cipher", value, sources: literals, maxMs: left(3e3) }, owner, "本地" + word + "核对：试密钥出错");
  if (!alive()) return null;
  if (first) count(first);
  let hit = first ? first.hit : null;
  const live = [];
  if ((!hit || hit.ivUnknown) && manualPanel) {
    let asked = 0;
    for (let ui = 0; ui < res.used.length && asked < 3 && Date.now() <= deadline; ui++) {
      const u = res.used[ui];
      const fns = [];
      const kept = [];
      const picked = u.sites.map((s, si) => ({ s, si })).filter((x) => x.s.fn && x.s.score >= 3).slice(0, 8);
      if (!picked.length) continue;
      const flat = picked.flatMap((x) => [x.s.fn, ...x.s.fn.outer]);
      let raw = flat;
      if (u.restored) {
        const back = flat.map((fn) => mapRange(restoredPosOf.get(u.sc), "gen-to-input", fn.start, fn.end, u.sc.source));
        const asks = back.filter((o) => !!o).map((o) => ({ start: o.start, end: o.end }));
        const got2 = asks.length ? await localTry({ job: "fn-ranges", code: u.sc.source, ranges: asks }, owner, "本地" + word + "核对：分析 " + shortUrl(u.sc.url) + " 出错") : [];
        if (!alive()) return null;
        if (!got2) continue;
        let k = 0;
        raw = back.map((o) => o ? got2[k++] ?? null : null);
      }
      let at = 0;
      for (const x of picked) {
        const mine = raw.slice(at, at + 1 + x.s.fn.outer.length);
        at += mine.length;
        if (kept.length >= 4) continue;
        const fn = mine[0];
        const i = kept.length;
        const deep = x.s.score >= 6 ? { deep: true } : {};
        if (fn) fns.push({ key: "f" + i, start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, ...deep });
        const fallback = [];
        mine.slice(1).forEach((of, j) => {
          if (!of) return;
          fns.push({ key: "f" + i + "o" + j, start: of.start, end: of.end, arity: of.arity, names: of.names, ...deep });
          fallback.push("f" + i + "o" + j);
        });
        if (!fn && !fallback.length) continue;
        kept.push({ s: x.s, si: x.si, fallback });
      }
      if (!fns.length) continue;
      const probes = kept.flatMap((k, i) => closureProbes(k.s, PAGE_SECRETS_FN).map((p) => ({ ...p, target: "f" + i, fallback: k.fallback, id: "f" + i + ":" + p.id, tag: ui + "#" + k.si })));
      const binArg = isBinaryString(value) ? Array.from(latin1Bytes$1(value)) : null;
      const calls = kept.flatMap((k, i) => kind === "decrypt" && k.s.fn.params === 1 && value.length <= 512 * 1024 ? [{ id: "f" + i + ":direct", target: "f" + i, expression: binArg ? "__f(" + bytesArgCode("ArrayBuffer", "__v") + ")" : "__f(__v)", names: [], value: binArg ?? value }] : []);
      progress("正在读 " + shortUrl(u.sc.url) + " 里" + word + "函数闭包里的值（只读）…");
      const r = await manualPanel.closureEval({ url: u.sc.url, source: u.sc.source, scriptId: liveScriptId(u.sc) }, fns, [...probes.map((p) => ({ id: p.id, target: p.target, fallback: p.fallback, expression: p.expression, names: p.names })), ...calls]);
      if (!alive()) return null;
      if (!r) continue;
      asked++;
      if (!r.success) {
        res.notes.push(shortUrl(u.sc.url) + "：" + (r.error ?? "读不到闭包"));
        continue;
      }
      kept.forEach((k, i) => {
        if ((r.targets["f" + i]?.found ?? 0) === 0 && !k.fallback.some((key) => (r.targets[key]?.found ?? 0) > 0)) res.notes.push(shortUrl(u.sc.url) + " 的 " + k.s.fn.label + "：页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）");
      });
      let got = 0;
      for (const x of r.results) {
        const p = probes.find((y) => y.id === x.id);
        if (p) {
          if (x.ok) for (const s of sourcesFromPage(x.value, p.what)) {
            live.push({ ...s, script: p.tag });
            got++;
          }
          continue;
        }
        const i = Number(/^f(\d+):direct$/.exec(x.id)?.[1] ?? -1);
        if (x.ok && kept[i] && !res.direct && x.value != null) res.direct = { at: { u, site: kept[i].s }, out: x.value };
      }
      if (!got) continue;
      progress("正在用" + word + "函数闭包里读到的 " + live.length + " 个值当密钥，在本地按标准算法试…");
      const again = await localTry({ job: "cipher", value, sources: [...live, ...literals], maxMs: left(3e3) }, owner, "本地" + word + "核对：试密钥出错");
      if (!alive()) return null;
      if (!again) continue;
      count(again);
      if (again.hit && (!again.hit.ivUnknown || !hit)) hit = again.hit;
      if (hit && !hit.ivUnknown) break;
    }
  }
  res.live = live.length;
  res.hit = hit;
  if (hit) {
    const [ui, si] = String(hit.key.source.script ?? "").split("#");
    const u = res.used[Number(ui)];
    if (u) res.site = { u, site: si !== void 0 ? u.sites[Number(si)] : u.sites[0] };
  }
  return res;
}
function codeSpot(sc, code, offset, restored) {
  const line = code.slice(0, offset).split("\n").length;
  return {
    text: shortUrl(sc.url) + (restored ? " 还原后第 " : " 第 ") + line + " 行",
    jump: () => {
      const pm = restoredPosOf.get(sc);
      const o = restored && pm ? mapRange(pm, "gen-to-input", offset, offset + 1, sc.source)?.start ?? -1 : offset;
      if (o < 0) {
        setStatus("这一处对不回原文");
        return;
      }
      const starts = lineStartOffsets(sc.source);
      let ln = 0;
      while (ln + 1 < starts.length && starts[ln + 1] <= o) ln++;
      const scriptId = liveScriptId(sc) ?? "";
      const ds = discoveredScripts.get(scriptId);
      const col = o - starts[ln] + (ln === 0 ? ds?.startColumn ?? sc.startColumn ?? 0 : 0);
      void jumpToFunction({ scriptId, lineNumber: ln + (ds?.startLine ?? sc.startLine ?? 0), columnNumber: col }, true).then((why) => {
        if (why) setStatus("定位：" + why);
      });
    }
  };
}
function provLink(cls, text, tip, onClick) {
  return provClick(provLine(cls, text), tip, onClick);
}
function actionLink(text, tip, onClick) {
  const l = provLink("info", text, tip, onClick);
  l.dataset.role = "action";
  return l;
}
function hitDetails(h) {
  const rows = [];
  let ev = null;
  for (const d of describeHit(h)) {
    if (d.startsWith("密文：") && !h.derived) continue;
    if (d.startsWith("填充：") && h.padding && h.padding !== "None") continue;
    if (d.startsWith("依据：")) ev = provEvidence(d);
    else rows.push(d);
  }
  const out = rows.length ? [paramBox(rows)] : [];
  if (ev) out.push(ev);
  return out;
}
function paramBox(lines) {
  const box = document.createElement("div");
  box.className = "req-params";
  box.dataset.role = "params";
  const span2 = (cls, text) => {
    const x = document.createElement("span");
    x.className = cls;
    x.textContent = text;
    return x;
  };
  for (const line of lines) {
    const row = provLine("info", "");
    row.dataset.role = "param";
    const cut = line.indexOf("：");
    const label = cut > 0 && cut <= 12 ? line.slice(0, cut + 1) : "";
    const rest = line.slice(label.length);
    if (label) row.append(span2("pk", label));
    const val = span2("pv", "");
    const m = /^(\d+ 字节)，("(?:[^"\\]|\\.)*")（(十六进制 [0-9a-f]+)）([\s\S]*)$/.exec(rest);
    const hex = m ? null : /^(\d+ 字节)，(十六进制) ([0-9a-f]+)([\s\S]*)$/.exec(rest);
    const quoted = /^("(?:[^"\\]|\\.)*")(——[\s\S]*)$/.exec(rest);
    if (m) val.append(span2("pm", m[1]), span2("px", "，"), span2("pt", m[2]), span2("px", "（"), span2("pm", m[3]), span2("px", "）"), span2("pm", m[4]));
    else if (hex) val.append(span2("pm", hex[1]), span2("px", "，"), span2("pm", hex[2]), span2("px", " "), span2("pt", hex[3]), span2("pm", hex[4]));
    else if (quoted) val.append(span2("pt", quoted[1]), span2("pm", quoted[2]));
    else val.append(span2("pn", rest));
    row.append(val);
    box.append(row);
  }
  return box;
}
function localHitLines(local, path, withSite = true) {
  const h = local.hit;
  const out = [];
  out.push(provHead("ok", "加密方式" + (path && path !== "(正文)" ? "（" + path + "）" : ""), cipherName(h) + (h.padding && h.padding !== "None" ? "，填充 " + (h.padding === "Zero" ? "补 0" : h.padding) : "") + (h.ivUnknown ? "（IV 没找到，明文少开头的一个分组）" : "")));
  const det = hitDetails(h);
  const ev = det.filter((x) => x.dataset.role === "ev");
  out.push(...det.filter((x) => x.dataset.role !== "ev"));
  for (const [what, m] of [["密钥", h.key], ["IV", h.iv]]) {
    const s = m?.source;
    const [ui, si] = String(s?.script ?? "").split("#");
    const u = local.used[Number(ui)];
    if (!s || !u || si !== void 0 || s.at === void 0) continue;
    const spot = codeSpot(u.sc, u.code, s.at, u.restored);
    const line = out.flatMap((x) => x.dataset.role === "params" ? Array.from(x.children) : [x]).find((x) => x.dataset.role !== "head" && x.textContent?.startsWith(what + "："));
    if (line) {
      const more = document.createElement("span");
      more.className = "pm";
      more.textContent = "写在 " + spot.text + "（点这里定位）";
      const comma = document.createElement("span");
      comma.className = "px";
      comma.textContent = "，";
      (line.querySelector(".pv") ?? line).append(comma, more);
      provClick(line, "在代码里定位这个字面量", spot.jump);
    } else out.push(provLink("info", what + " 写在 " + spot.text + "（点这里定位）", "在代码里定位这个字面量", spot.jump));
  }
  if (local.site && withSite) {
    const { u, site } = local.site;
    const spot = codeSpot(u.sc, u.code, site.start, u.restored);
    out.push(provLink(
      "info",
      "页面里的" + (local.kind === "encrypt" ? "加密" : "解密") + "调用：" + spot.text + (site.fn ? " · " + site.fn.label : " · 顶层") + "：" + site.callee + "(" + site.args.map((a) => a.text.length > 40 ? a.text.slice(0, 40) + "…" : a.text).join(", ") + ")（点这里定位）",
      "在代码里定位这一处调用",
      spot.jump
    ));
  }
  out.push(...ev);
  return out;
}
function recordedDecryptCall(value, r) {
  if (value.length < 16 || !cryptoCalls.length) return null;
  const bytes = isBinaryString(value) ? latin1Bytes$1(value) : valueShape(value).bytes;
  const hex = bytes && bytes.length >= 16 && bytes.length <= 1e6 ? Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") : null;
  const same2 = (a) => a.s === value || hex !== null && a.h !== void 0 && (a.h === hex || a.h.length === 2 * 65536 && hex.startsWith(a.h));
  const hits = [];
  for (const c of cryptoCalls) {
    const arg = c.args.find((a) => a.frame === 0 && same2(a)) ?? c.args.find(same2);
    if (arg) hits.push({ c, arg });
  }
  if (!hits.length) return null;
  const first = hits.filter((x) => x.c.time >= r.time - 50).sort((a, b) => a.c.time - b.c.time)[0] ?? hits.slice().sort((a, b) => b.c.time - a.c.time)[0];
  const near = hits.filter((x) => Math.abs(x.c.time - first.c.time) < 150);
  near.sort((a, b) => Number(b.c.what === "decipher") - Number(a.c.what === "decipher") || Number(b.arg.frame === 0) - Number(a.arg.frame === 0) || (b.c.in ?? 0) - (a.c.in ?? 0));
  return near[0];
}
const labelInText = (label) => (/^[\u4e00-\u9fff]/.test(label) ? "" : " ") + label + (/[\u4e00-\u9fff）]$/.test(label) ? "" : " ");
function keyOrigin(h, r) {
  const hex = Array.from(h.key.bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const text = h.key.source.text;
  const asText = h.key.how === "UTF-8 文本" ? new TextDecoder().decode(h.key.bytes) : void 0;
  const row = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 12e4 && c.ret && !c.ret.big && (c.ret.s !== void 0 && c.ret.s.length >= 8 && (c.ret.s === text || c.ret.s === asText) || c.ret.h === hex)).sort((a, b) => (a.out ?? a.in ?? 0) - (b.out ?? b.in ?? 0) || a.time - b.time)[0];
  return row ? { hit: h, row, role: "ret" } : null;
}
async function recordedKeyDecrypt(value, r, alive) {
  const rows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 12e4).sort((a, b) => a.time - b.time || a.seq - b.seq);
  if (!rows.length) return null;
  const seen = /* @__PURE__ */ new Set();
  const cands = [];
  const add = (row, role, name, v) => {
    if (v.big || cands.length >= 80) return;
    const lab = labelInText(row.label);
    const from = role === "ret" ? "记录到的" + lab + "这次的返回值" : "记录到的变量 " + name + "（传给" + lab + "的）";
    if (v.s !== void 0) {
      if (v.s.length < 8 || v.s.length > 128 || v.s === value || seen.has("s" + v.s)) return;
      seen.add("s" + v.s);
      cands.push({ src: { from, text: v.s, near: true }, row, role });
    } else if (v.h !== void 0) {
      const n = v.h.length / 2;
      if (![8, 16, 24, 32].includes(n) || seen.has("h" + v.h)) return;
      seen.add("h" + v.h);
      cands.push({ src: { from, bytes: (v.h.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }, row, role });
    }
  };
  for (const c of rows) if (c.ret) add(c, "ret", "", c.ret);
  for (const c of rows) for (const a of c.args) add(c, "arg", a.name, a);
  if (!cands.length) return null;
  const cr = await localTry({ job: "cipher", value, sources: cands.map((x) => x.src), maxMs: 3e3 }, "resp", "返回数据解密：用记录到的值当密钥解出错");
  if (!alive()) return null;
  const h = cr?.hit;
  if (!h || h.ivUnknown || h.text === null) return null;
  const k = h.key.source;
  const hex = Array.from(h.key.bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const hit = cands.find((x) => x.src.from === k.from && (k.text !== void 0 ? x.src.text === k.text : true)) ?? cands.find((x) => x.src.text !== void 0 && x.src.text === k.text || x.src.bytes !== void 0 && Array.from(x.src.bytes, (b) => b.toString(16).padStart(2, "0")).join("") === hex);
  return hit ? { hit: h, row: hit.row, role: hit.role } : null;
}
async function keyLayerLines(e, key, r, alive) {
  const keyHex = Array.from(key.hit.key.bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const keyText = key.hit.key.source.text;
  const pows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 12e4 && c.ret?.big && c.ret.h);
  const bigCalls = pows.slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h })), ret: c.ret.h }));
  const rsa = bigCalls.length ? await localTry({ job: "rsa-decrypt-calls", value: e.value, calls: bigCalls, maxMs: 2e3 }, "resp", "返回数据解密：重算记录到的模幂出错") : null;
  if (!alive()) return null;
  const facts = encodingFacts(e.value);
  if (rsa && (rsa.hex === keyHex || keyText !== void 0 && rsa.text === keyText)) {
    const pad = rsa.padding;
    const padText = pad.kind === "pkcs1-enc" ? "PKCS#1 v1.5 填充" : pad.kind === "oaep" ? "OAEP 填充（" + pad.hash + "，标签为空）" : pad.kind === "pkcs1-sig" ? "PKCS#1 v1.5 签名填充（用公钥解开的）" : "没有填充";
    const shape = pad.kind === "pkcs1-enc" ? "00 02 + " + pad.random + " 个非零的随机字节 + 00 + " + rsa.hex.length / 2 + " 个字节" : pad.kind === "oaep" ? "OAEP 的块（用 MGF1 解开掩码，标签的摘要对得上），里面是 " + rsa.hex.length / 2 + " 个字节" : "";
    const used = rsa.ids.map((id) => pows.find((c) => c.seq === id)).filter((c) => !!c);
    const label = used[0]?.label ?? "模幂函数";
    return [
      provHead("ok", "加密方式（" + e.path + "）", "RSA（" + rsa.bits + " 位），" + padText + "：用私钥解开，就是上面那把密钥"),
      provEvidence("依据：把 " + e.path + "（" + facts + "）当成一个整数，用发这次请求之后记录到的 " + rsa.ids.length + " 次模幂调用（" + label + "）的指数和模在本地重算，结果和页面那" + (rsa.crt ? "两" : "一") + "次算出来的一样" + (rsa.crt ? "；这两次的模是两个素数，相乘正好 " + rsa.bits + " 位——私钥按中国剩余定理分成两半算，合起来" : "；算出来") + "是 " + (shape || "明文") + "，这 " + rsa.hex.length / 2 + " 个字节就是上面的密钥")
    ];
  }
  const arg = key.role === "ret" ? key.row.args.find((a) => a.s === e.value) : void 0;
  if (arg) {
    return [
      provHead("warn", "加密方式（" + e.path + "）", "不确定"),
      provEvidence("记录到的事实：" + key.row.label + " 这次拿 " + e.path + "（变量 " + arg.name + "）算出了上面那把密钥。它里面没有记录到可以在本地重算核对的运算，由此定不了它用的是什么算法")
    ];
  }
  return null;
}
function recordHintLine() {
  return callRec.active ? provLine("info", "正在记录加密、解密调用：让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新的那条请求——记录到的那次解密调用的调用栈就是确定的解密位置") : actionLink("要确定这次返回内容实际经过的是哪几层：点这里开始记录加密、解密调用，然后让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新的那条请求", "在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）", () => {
    void startCallRecording();
  });
}
function codeRow(src, start, end, tag, where, strong) {
  const row = document.createElement("div");
  row.className = "req-writer" + (strong ? " role-last" : "");
  const tg = document.createElement("span");
  tg.className = "req-tag" + (strong ? "" : " lib");
  tg.textContent = tag;
  const loc = document.createElement("span");
  loc.className = "req-loc";
  const spot = codeSpot(src.sc, src.code, start, src.restored);
  const ls = src.code.lastIndexOf("\n", start - 1) + 1;
  const le = src.code.indexOf("\n", start);
  loc.textContent = spot.text + ((le < 0 ? src.code.length : le) - ls > 500 ? "第 " + (start - ls + 1) + " 列" : "") + " · " + where;
  const code = document.createElement("code");
  code.className = "req-writer-code";
  code.textContent = src.code.slice(start, Math.min(end, start + 200)).replace(/\s+/g, " ");
  row.append(tg, loc, code);
  row.title = "在代码里定位这一行";
  row.addEventListener("click", spot.jump);
  return row;
}
async function codePlaceRows(src, at, word, owner, alive, isCall2 = true) {
  if (src.code.length > 3e6) return [];
  const res = await localTry({ job: "call-chain", code: src.code, offset: at.start }, owner, word + "位置：分析 " + shortUrl(src.sc.url) + " 出错");
  if (!alive()) return null;
  if (!res || !res.rows.length) return [];
  const all = res.rows.map((row) => ({ src, row }));
  if (res.imports.length) {
    const mentions = (text) => res.imports.some((w) => typeof w.id === "number" ? text.includes("(" + w.id + ")") && /webpack/i.test(text) : text.includes('"' + w.id + '"') || text.includes("'" + w.id + "'"));
    let n = 0;
    for (const sc of scripts) {
      if (sc === src.sc || sc.source.length > 3e6 || !mentions(sc.source)) continue;
      if (++n > 4) break;
      const more = await localTry({ job: "call-chain", code: sc.source, imports: res.imports }, owner, word + "位置：分析 " + shortUrl(sc.url) + " 出错");
      if (!alive()) return null;
      for (const row of more?.rows ?? []) all.push({ src: { sc, code: sc.source, restored: false }, row });
    }
  }
  const ek = (row) => row.exported ? row.exported.id + "\n" + row.exported.name : "";
  const called = new Set(all.filter((x) => x.row.how !== "export" && x.row.exported).map((x) => ek(x.row)));
  const list2 = all.filter((x) => x.row.how !== "export" || !called.has(ek(x.row))).sort((a, b) => a.row.depth - b.row.depth);
  const out = [provHead("info", word + "位置", "", { hint: "点一行在代码里定位", tip: "脚本里写着的调用关系：" + word + "调用所在的函数、调用它的地方、再往外" })];
  for (const { src: s, row } of list2) {
    if (row.how === "fn") {
      out.push(codeRow(src, at.start, at.end, word + "位置：" + (isCall2 ? "这里调用了" + word : "解出明文的函数"), at.fn, true));
      continue;
    }
    const where = (row.fn ?? "不在函数里（加载时执行）") + (row.passedTo ? (row.how === "callback" ? "——" + row.callee + " 是传给 " : "——它是传给 ") + row.passedTo + " 的回调" : "");
    const tag = row.how === "call" ? "调用 " + row.callee : row.how === "callback" ? row.callee + " 是回调" : row.how === "byname" ? "按名字找的 x." + row.callee + "(…)" : row.how === "export" ? row.callee + " 从这里导出" : row.callee + " 被当值传出去";
    out.push(codeRow(s, row.start, row.end, tag, where + (row.how === "export" ? "（模块 " + row.exported.id + " 的 " + row.exported.name + "；引入它的地方没找到）" : ""), false));
  }
  const notes = [];
  const groups = /* @__PURE__ */ new Map();
  for (const { row } of list2) {
    if (row.how !== "call" && row.how !== "byname") continue;
    const g2 = groups.get(row.depth + "\n" + row.callee) ?? { n: 0, total: 0, byname: row.how === "byname" };
    g2.n++;
    g2.total += row.exported ? 0 : row.total;
    groups.set(row.depth + "\n" + row.callee, g2);
  }
  for (const [k, g2] of groups) {
    const name = k.split("\n")[1];
    if (g2.byname) notes.push(name + " 是对象的属性，谁调用它按作用域定不了：上面是写成 x." + name + "(…) 的调用，同名的别的函数的调用也在里面");
    else if (g2.n > 1 || g2.total > g2.n) notes.push(name + " 有 " + Math.max(g2.n, g2.total) + " 处调用" + (g2.total > g2.n ? "（只列了 " + g2.n + " 处）" : ""));
  }
  if (notes.length) out.push(provEvidence(notes.slice(0, 4).join("；") + (notes.some((x) => / 处调用/.test(x)) ? "。有几处调用的：这次经过的是哪一处，脚本里看不出来" : "")));
  return out;
}
function renderResponseSection(r) {
  const { box, body } = reqSection("返回内容", "原始返回内容；加密的先用脚本里、解密函数闭包里找到的密钥在本地按标准算法解，解不出再在页面里找解密函数解一次");
  box.classList.add("req-resp");
  const out = document.createElement("div");
  out.className = "req-prov";
  body.appendChild(out);
  void showResponse(r, out);
  return box;
}
const respDone = /* @__PURE__ */ new Map();
function ensureRecBar(out) {
  setTimeout(() => {
    if (out.isConnected && !(callRecBar && callRecBar.isConnected)) out.before(callRecBarEl());
  }, 0);
}
function respWorld() {
  return scripts.length + ":" + scripts.reduce((n, sc) => n + (typeof sc.recovered === "string" ? 1 : 0), 0) + ":" + pauseSnaps.length + ":" + (activeScript ? activeScript.url : "");
}
formatRespBox?.addEventListener("change", () => respDone.clear());
const candsBy = /* @__PURE__ */ new Map();
const refsBy = /* @__PURE__ */ new Map();
function plainTextOf(plain, json) {
  if (json === void 0) return plain;
  try {
    JSON.parse(plain);
    return plain;
  } catch {
    return JSON.stringify(json);
  }
}
function candHitHint(h, path) {
  const p = /^[\x21-\x7e]/.test(path) ? " " + path + " " : path;
  return h.source === "page" ? "页面里用 " + h.ref + " 解" + p + "得到（" + h.where + "）；" + shortUrl(h.sc.url) + " · " + h.c.why : "用 " + h.ref + " 在沙箱里解" + p + "得到（页面里只读调用被 V8 拒绝：切出了它和它依赖的代码，它用到的页面里的值已读取）；" + shortUrl(h.sc.url) + " · " + h.c.why;
}
async function decryptCandsIn(near, others, owner, alive, progress) {
  const cands = [];
  const list2 = [...near.slice(0, 6), ...others];
  ensureRestoredViews(near.slice(0, 6));
  for (let i = 0; i < list2.length && cands.length < 48; i++) {
    const sc = list2[i];
    if (i < Math.min(near.length, 6) && typeof sc.recovered !== "string") {
      try {
        await ensureRestoredView(sc);
      } catch (err) {
        rtLog("warn", "找解密函数：生成还原视图失败：" + String(err?.message ?? err));
      }
      if (!alive()) return null;
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === "string" && !!pm;
    const code = restored ? sc.recovered : sc.source;
    if (!/de(crypt|cipher|code)|unseal|unpack|解密/i.test(code)) continue;
    const ck = codeKey(sc, restored, code);
    let found = candsBy.get(ck) ?? null;
    if (!found) {
      progress("正在 " + shortUrl(sc.url) + " 里找解密函数…");
      found = await localTry({ job: "decrypt-cands", code }, owner, "找解密函数：分析 " + shortUrl(sc.url) + " 出错");
      if (!alive()) return null;
      if (!found) continue;
      if (candsBy.size >= 48) candsBy.delete(candsBy.keys().next().value);
      candsBy.set(ck, found);
    }
    for (const c of found) {
      const o = restored ? mapRange(pm, "gen-to-input", c.start, c.end, sc.source) : { start: c.start, end: c.end };
      if (o) cands.push({ sc, c, o, ...restored ? { rStart: c.start } : {}, order: i });
    }
  }
  cands.sort((a, b) => a.c.rank - b.c.rank || Number(a.c.params !== 1) - Number(b.c.params !== 1) || a.order - b.order || a.c.start - b.c.start);
  return cands.slice(0, 16).map(({ order: _, ...x }) => x);
}
async function callByLocation(x, value, owner, alive) {
  if (!manualPanel) return { reason: "没有连接调试器" };
  const sc = x.sc;
  const fa = await localTry({ job: "fn-ranges", code: sc.source, ranges: [{ start: x.o.start, end: x.o.end }] }, owner, "找解密函数：分析 " + shortUrl(sc.url) + " 出错");
  if (!alive()) return { reason: "已经在看别的" };
  const fn = fa?.[0];
  if (!fn) return { reason: "原文里对不上这个函数" };
  const bin = isBinaryString(value);
  const r = await manualPanel.closureEval(
    { url: sc.url, source: sc.source, scriptId: liveScriptId(sc) },
    [{ key: "f", start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, deep: true }],
    [{ id: "call", target: "f", expression: pageJsonExpression(bin ? "__f(" + bytesArgCode("ArrayBuffer", "__v") + ")" : "__f(__v)"), names: [], value: bin ? Array.from(latin1Bytes$1(value)) : value }]
  );
  if (!r || !r.success) return { reason: "页面里按定义位置找函数失败" + (r?.error ? "：" + r.error : "") };
  if ((r.targets.f?.found ?? 0) === 0) return { reason: "页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）" };
  const res = r.results.find((y) => y.id === "call");
  if (res?.ok && typeof res.value === "string") return { out: res.value, reason: "" };
  if (res?.sideEffect) return { reason: "页面里只读调用被 V8 拒绝（它认为可能有副作用）" };
  return { reason: /ob-not-data/.test(res?.error ?? "") ? "结果不是纯数据" : "页面里调用它出错：" + (res?.error ?? "没有结果").slice(0, 120) };
}
async function tryDecryptCands(value, cands, owner, alive, progress) {
  if (!manualPanel) return { hit: null, tries: ["没有连接调试器"] };
  const bin = isBinaryString(value);
  const argCode = bin ? bytesArgCode("ArrayBuffer", JSON.stringify(Array.from(latin1Bytes$1(value)))) : void 0;
  const tries = [];
  let sandboxLeft = 4;
  const byScript = /* @__PURE__ */ new Map();
  for (const x of cands.slice(0, 16)) byScript.set(x.sc, [...byScript.get(x.sc) ?? [], x]);
  for (const [sc, list2] of byScript) {
    const rk = codeKey(sc, false, sc.source);
    const need = list2.filter((x) => !refsBy.has(rk + ":" + x.o.start + ":" + x.o.end));
    if (need.length) {
      const refs = await localTry({ job: "outside-refs", code: sc.source, items: need.map((x) => ({ start: x.o.start, end: x.o.end })) }, owner, "找解密函数：分析 " + shortUrl(sc.url) + " 出错");
      if (!alive()) return null;
      if (!refs) {
        for (const x of list2) tries.push(x.c.label + "：没能分析它所在的脚本");
        continue;
      }
      if (refsBy.size >= 400) refsBy.clear();
      need.forEach((x, i) => refsBy.set(rk + ":" + x.o.start + ":" + x.o.end, refs[i]));
    }
    progress("正在页面里试 " + shortUrl(sc.url) + " 里的解密函数（只读）…");
    let res;
    try {
      res = await manualPanel.tryDecrypt({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, list2.map((x) => ({ label: x.c.label, start: x.o.start, end: x.o.end, ...refsBy.get(rk + ":" + x.o.start + ":" + x.o.end) })), value, alive, argCode);
    } catch (e) {
      if (!alive()) return null;
      for (const x of list2) tries.push(x.c.label + "：页面里调用出错：" + errText(e));
      continue;
    }
    if (!alive()) return null;
    for (let i = 0; i < res.length; i++) {
      const t = res[i];
      const x = list2[i];
      let source = "page";
      let args = decryptArgs(value, bin ? "ArrayBuffer" : null);
      if (t.out === void 0 && t.unreachable) {
        progress("正在按定义位置找页面里的 " + x.c.label + "，只读地调用它…");
        let d;
        try {
          d = await callByLocation(x, value, owner, alive);
        } catch (e) {
          d = { reason: "按定义位置调用出错：" + errText(e) };
        }
        if (!alive()) return null;
        if (d.out !== void 0) {
          t.out = d.out;
          t.where = "按定义位置找到页面里的这个函数";
        } else t.reason = d.reason;
      }
      if (t.out === void 0 && /副作用/.test(t.reason ?? "") && sandboxLeft > 0) {
        sandboxLeft--;
        progress("正在沙箱里解：页面里只读调用 " + x.c.label + " 被 V8 拒绝，切出它和它依赖的代码、读它用到的页面里的值…");
        let sb;
        try {
          sb = await decryptInSandbox(sc, x.o, x.rStart, value, owner);
        } catch (e) {
          sb = { reason: errText(e) };
        }
        if (!alive()) return null;
        if (sb.out !== void 0) {
          t.out = sb.out;
          t.where = "沙箱";
          source = "sandbox";
          if (sb.args) args = sb.args;
        } else t.reason = (t.reason ?? "") + "；沙箱里也没解成：" + sb.reason;
      }
      if (t.out === void 0) {
        tries.push(x.c.label + "：" + (t.reason ?? "没做成"));
        continue;
      }
      let v;
      try {
        v = JSON.parse(t.out);
      } catch {
        v = void 0;
      }
      const plain = typeof v === "string" ? v : v !== void 0 ? JSON.stringify(v) : "";
      const rd = readablePlain(plain, value);
      if (!rd.readable) {
        tries.push(x.c.label + "：解出来的不像明文" + (source === "sandbox" ? "（沙箱）" : ""));
        continue;
      }
      return { hit: { sc, c: x.c, o: x.o, rStart: x.rStart, out: t.out, plain, json: typeof v === "string" ? rd.json : v, where: t.where ?? "", ref: t.ref ?? x.c.label, source, args }, tries };
    }
  }
  return { hit: null, tries };
}
function errText(e) {
  return String(e?.message ?? e).split("\n")[0].slice(0, 160);
}
async function showResponse(r, out) {
  const mine = respSeq + 1;
  try {
    await showResponseIn(r, out);
  } catch (e) {
    if (respSeq !== mine) return;
    rtLog("warn", "返回内容：分析出错：" + errText(e));
    const last = out.lastElementChild;
    if (last && /^正在/.test(last.textContent ?? "")) last.remove();
    out.append(provLine("warn", "分析返回内容时出错，没做完：" + errText(e)));
    ensureRecBar(out);
  }
}
async function showResponseIn(r, out) {
  const seq = ++respSeq;
  dropLocalJobs("resp");
  const doneKey = r.requestId + "\n" + r.url;
  for (const [k, d] of respDone) if (!requests.includes(d.r)) respDone.delete(k);
  const done = respDone.get(doneKey);
  if (done && (done.final || done.world === respWorld())) {
    out.replaceChildren(...done.lines);
    if (done.enc) ensureRecBar(out);
    return;
  }
  if (!manualPanel) {
    out.replaceChildren(provLine("warn", "没有连接调试器"));
    return;
  }
  out.replaceChildren(provLine("info", "正在读取返回内容…"));
  let got = await manualPanel.responseBody(r.requestId, r.url);
  if (seq !== respSeq) return;
  for (const wait of [800, 1500, 2500, 3500]) {
    if (!("error" in got) || !/No data found|No resource with given identifier/i.test(got.error) || Date.now() - r.time > 6e4) break;
    out.replaceChildren(provLine("info", "正在等返回内容（请求还没收完）…"));
    await new Promise((res) => setTimeout(res, wait));
    if (seq !== respSeq) return;
    got = await manualPanel.responseBody(r.requestId, r.url);
    if (seq !== respSeq) return;
  }
  if ("error" in got) {
    out.replaceChildren(provLine("warn", "读不到返回内容：" + got.error.split("\n")[0].slice(0, 160) + "（请求还没完成；XHR 要等处理函数执行完浏览器才交出，停在处理函数里时继续执行后再看；或者浏览器已经丢掉了较早的返回内容）"));
    return;
  }
  const lines = [];
  let enc2 = false;
  const finish2 = (final, ...extra) => {
    const all = [...lines, ...extra];
    out.replaceChildren(...all);
    respDone.delete(doneKey);
    if (respDone.size >= 20) respDone.delete(respDone.keys().next().value);
    respDone.set(doneKey, { r, lines: all, final, world: respWorld(), enc: enc2 });
  };
  let body = got.body;
  let bin = null;
  let fmt2 = null;
  if (got.base64Encoded) {
    bin = base64ToBytes(got.body);
    fmt2 = bin ? knownBinaryFormat(bin, r.mimeType ?? "") : null;
    const text = bin && !fmt2 ? utf8TextOf(bin) : null;
    if (text !== null) {
      body = text;
      bin = null;
    }
  }
  const sha = await sha256Hex(bin ?? body);
  if (seq !== respSeq) return;
  lines.push(provLine("info", [r.status ? "状态 " + r.status : "", r.mimeType || "", (bin ? "二进制 " + bin.length + " 个字节" : body.length + " 个字符") + (got.truncated ? "（只取了前 2 MB）" : ""), "SHA-256 " + sha.slice(0, 16) + "…"].filter(Boolean).join(" · ")));
  if (got.via) lines.push(provLine("info", "返回内容：" + got.via));
  if (got.base64Encoded && !bin && body === got.body) {
    lines.push(provLine("warn", "二进制内容，调试器给的 Base64 解不开"));
    finish2(true);
    return;
  }
  if (fmt2) {
    lines.push(provLine("info", "二进制内容：" + fmt2 + "，不是密文，不在这里解"));
    finish2(true);
    return;
  }
  let info;
  if (bin) {
    lines.push(bodyBlock(hexDump(bin), { encoded: true }));
    info = { kind: "encoded", encoded: [{ path: "(正文)", value: bytesString(bin), guess: "二进制" }] };
    lines.push(provLine("warn", "看起来加密过：" + binaryFacts(bin)));
  } else {
    info = classifyPayload(body);
    if (info.kind !== "empty") lines.push(bodyBlock(body, { encoded: info.kind === "encoded" }));
    if (info.encoded.length === 0) {
      lines.push(provLine("info", info.kind === "json" ? "是普通 JSON，没有看起来加密的字段" : info.kind === "empty" ? "返回内容是空的" : "是普通文本"));
      finish2(true);
      return;
    }
    lines.push(provLine("warn", "看起来加密或编码过的部分：" + info.encoded.slice(0, 4).map((e) => e.path + "（" + encodingFacts(e.value) + "）").join("；")));
  }
  out.replaceChildren(...lines, provLine("info", "正在找页面里的解密函数…"));
  const near = [];
  for (const fr of r.frames) {
    const at = frameScriptOffset(fr);
    if (at && !near.includes(at.sc)) near.push(at.sc);
  }
  if (activeScript && !near.includes(activeScript)) near.push(activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3e6);
  const value = info.encoded[0].value;
  const pairLines = (plain, json, note) => {
    const res = [];
    let paired2 = null;
    for (const snap of pauseSnaps) {
      const sc = scripts.find((x) => x.url === snap.url);
      for (const v of snap.values) {
        const same2 = v.fields && json && typeof json === "object" && !Array.isArray(json) ? Object.keys(v.fields).length >= 2 && Object.entries(v.fields).every(([k, x]) => String(json[k]) === x) : !v.truncated && v.value === plain;
        if (!same2) continue;
        const ln = sc && v.declStart >= 0 ? sc.source.slice(0, v.declStart).split("\n").length : 0;
        res.push(provLine("ok", "断点时变量 " + v.name + "（" + shortUrl(snap.url) + (ln ? " 第 " + ln + " 行声明" : "") + "）的值就是这段明文" + note));
        if (!paired2 && !v.fields) paired2 = "断点时变量 " + v.name;
      }
    }
    return { lines: res, paired: paired2 };
  };
  const localSeen = /* @__PURE__ */ new Set();
  const progress = (text) => {
    if (seq === respSeq) out.replaceChildren(...lines, provLine("info", text));
  };
  let recPlace = null;
  let recKey2 = null;
  const showLocal = async (local2) => {
    const h2 = local2.hit;
    if (!recKey2 && cryptoCalls.length) {
      recKey2 = keyOrigin(h2, r);
      if (recKey2 && !/返回值$/.test(h2.key.source.from)) h2.key.source.from += "，它就是" + labelInText(recKey2.row.label) + "这次的返回值";
    }
    progress("解出来了（" + cipherName(h2) + "），正在按调用关系找解密位置…");
    const place2 = recPlace ?? (local2.site ? await codePlaceRows(local2.site.u, { start: local2.site.site.start, end: local2.site.site.end, fn: local2.site.site.fn ? local2.site.site.fn.label : "顶层" }, "解密", "resp", () => seq === respSeq) : []);
    if (seq !== respSeq || !place2) return;
    lines.push(...localHitLines(local2, info.encoded[0].path, !place2.length), ...place2);
    if (!recPlace) lines.push(recordHintLine());
    if (h2.text !== null) {
      lines.push(provHead("info", "明文", "", h2.compressed ? { hint: "解密后还有一层 " + h2.compressed + " 压缩，已经解压" } : {}));
      lines.push(bodyBlock(h2.text, { plain: true }));
      let json;
      try {
        json = JSON.parse(h2.text);
      } catch {
        json = void 0;
      }
      lines.push(...pairLines(h2.text, json, "：本地解出的与页面一致").lines);
    } else {
      lines.push(provLine("info", "明文不是文本（" + (h2.inflated ?? h2.plain).length + " 字节的二进制" + (h2.compressed ? "，解密后还有一层 " + h2.compressed + " 压缩，已经解压" : "") + "）：开头 " + Array.from((h2.inflated ?? h2.plain).subarray(0, 24), (b) => b.toString(16).padStart(2, "0")).join(" ")));
    }
    const again = [{ from: h2.key.source.from, bytes: h2.key.bytes, near: true }, ...h2.derived && h2.key.source.text ? [{ from: h2.key.source.from, text: h2.key.source.text, near: true }] : [], ...h2.iv ? [{ from: h2.iv.source.from, bytes: h2.iv.bytes, near: true }] : []];
    for (const e of info.encoded.slice(1, 4)) {
      const layer = recKey2 ? await keyLayerLines(e, recKey2, r, () => seq === respSeq) : null;
      if (seq !== respSeq) return;
      if (layer) {
        lines.push(...layer);
        continue;
      }
      const x = (await localTry({ job: "cipher", value: e.value, sources: again, maxMs: 500 }, "resp", "返回数据解密：试密钥出错"))?.hit ?? null;
      if (seq !== respSeq) return;
      if (x && x.text !== null && cipherName(x) === cipherName(h2)) {
        lines.push(provLine("ok", e.path + " 用同一把密钥解出来（" + cipherName(x) + "）："));
        lines.push(bodyBlock(x.text, { plain: true }));
      } else lines.push(provLine("warn", e.path + " 用这把密钥解不出来：不确定它是怎么来的"));
    }
    const btn2 = document.createElement("button");
    btn2.className = "btn btn-sm";
    btn2.textContent = "导出解密代码";
    btn2.title = "导出一个能单独运行的 Node.js 文件（只用自带的 crypto）：算法、密钥、IV 就是上面确定下来的这些，不依赖页面里的代码";
    btn2.addEventListener("click", () => {
      const ex = nodeDecryptCode(h2, requestLabel({ method: r.method, url: r.url }) + " 的返回内容" + (info.encoded[0].path === "(正文)" ? "" : " 里的 " + info.encoded[0].path));
      if (ex.unsupported) {
        showExport("导出解密代码", [{ kind: "warn", text: ex.unsupported }], null);
        return;
      }
      showExport("导出解密代码", [{ kind: "ok", text: cipherName(h2) + "：已经用这段代码用的算法、密钥在本地解出了这次的返回内容" }, { kind: "info", text: "用法：node " + ex.name + " <存着密文的文件>，或在别的代码里 require 它调用 decrypt(密文字符串)" }], { name: ex.name, text: ex.text });
    });
    lines.push(btn2);
    if (local2.notes.length) lines.push(provLine("info", local2.notes.slice(0, 4).join("；")));
    finish2(!h2.ivUnknown);
  };
  const localNote = (ls) => {
    const sum = (f) => ls.reduce((n, l) => n + f(l), 0);
    const notes = ls.flatMap((l) => l.notes);
    if (!sum((l) => l.used.length)) return "脚本里没找到写成 x.decrypt(…) 的解密调用，没有可以在本地试的密钥";
    return "在本地按标准的 AES / SM4 / 3DES / DES / RC4 试过：" + sum((l) => l.used.length) + " 个脚本里的 " + sum((l) => l.siteCount) + " 处解密调用附近的 " + sum((l) => l.literals) + " 个字面量" + (sum((l) => l.live) ? "、解密函数闭包里读到的 " + sum((l) => l.live) + " 个值" : "") + "，" + sum((l) => l.tried) + " 种组合都解不出（密钥是调用时才算出来的，或者算法不是标准的）" + (notes.length ? "；" + notes.slice(0, 3).join("；") : "");
  };
  let dec;
  if (bin) dec = null;
  else if (value.length <= 1e5) dec = decodeOnly(value);
  else {
    try {
      dec = await localJob({ job: "decode-only", value }, "resp");
    } catch {
      if (seq !== respSeq) return;
      dec = decodeOnly(value);
    }
    if (seq !== respSeq) return;
  }
  if (dec) {
    lines.push(provHead("ok", "加密方式" + (info.encoded[0].path !== "(正文)" ? "（" + info.encoded[0].path + "）" : ""), "没有加密，只是编码（" + dec.steps.join(" → ") + "之后就是读得通的文本）"));
    lines.push(bodyBlock(dec.text, { plain: true }));
    let json;
    try {
      json = JSON.parse(dec.text);
    } catch {
      json = void 0;
    }
    lines.push(...pairLines(dec.text, json, "：本地解码的与页面一致").lines);
    finish2(true);
    return;
  }
  enc2 = true;
  ensureRecBar(out);
  const rec = recordedDecryptCall(value, r);
  let recPlain = null;
  if (rec) {
    const { c, arg } = rec;
    const st = await callStackRows(c, [], () => seq === respSeq, false, "解密", "resp");
    if (seq !== respSeq || !st) return;
    const from = !!st.place && c.frames.length > 1;
    recPlace = [
      from ? placeHead("解密", st.place) : provHead("ok", "解密位置", c.label),
      provEvidence("依据：" + (c.time >= r.time - 50 ? "发这次请求之后 " + fmtAgo(Math.max(0, c.time - r.time)) : "更早的一次请求返回过同样的密文，那时") + (from ? "页面从这一处调用了 " : "页面调用了 ") + c.label + "，" + (arg.frame === 0 ? "传给它的" : "调用它的那几层里的") + "变量 " + arg.name + " 就是这段密文" + (arg.s === void 0 ? "（解码后的字节）" : "")),
      ...st.rows
    ];
    const sources = c.args.filter((a) => a !== arg && (a.s ?? a.h ?? "").length >= 1 && (a.s ?? a.h ?? "").length <= 4096).map((a) => a.s !== void 0 ? { from: "记录到的变量 " + a.name, text: a.s, near: true } : { from: "记录到的变量 " + a.name, bytes: (a.h.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true });
    if (sources.length) {
      progress("正在用记录到的那次解密调用的参数当密钥，在本地按标准算法解…");
      const cr = await localTry({ job: "cipher", value, sources, maxMs: 2e3 }, "resp", "返回数据解密：用记录到的参数解密出错");
      if (seq !== respSeq) return;
      if (cr?.hit && !cr.hit.ivUnknown) {
        await showLocal({ hit: cr.hit, site: null, used: [], kind: "decrypt", notes: [] });
        return;
      }
    }
    const rs = c.ret?.s;
    const rd = typeof rs === "string" ? readablePlain(rs, value) : null;
    if (rs !== void 0 && rd?.readable) recPlain = { text: rs, json: rd.json, label: c.label };
  }
  if (cryptoCalls.length) {
    progress("正在用发这次请求之后记录到的调用里的值当密钥，在本地按标准算法解…");
    recKey2 = await recordedKeyDecrypt(value, r, () => seq === respSeq);
    if (seq !== respSeq) return;
    if (recKey2) {
      if (!recPlace) {
        const kc = recKey2.row;
        const st = await callStackRows(kc, [], () => seq === respSeq, false, "解密", "resp");
        if (seq !== respSeq || !st) return;
        const from = !!st.place && kc.frames.length > 1;
        recPlace = [
          from ? placeHead("解密", st.place) : provHead("ok", "解密位置", kc.label),
          provEvidence("依据：发这次请求之后 " + fmtAgo(Math.max(0, kc.time - r.time)) + (from ? "页面从这一处调用了 " : "页面调用了 ") + kc.label + "，" + (recKey2.role === "ret" ? "它的返回值" : "传给它的值") + "就是解这段密文的密钥"),
          ...st.rows
        ];
      }
      await showLocal({ hit: recKey2.hit, site: null, used: [], kind: "decrypt", notes: [] });
      return;
    }
  }
  const local = await localDecrypt(value, [...near.slice(0, 6), ...others], localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !local) return;
  if (local.hit && !local.hit.ivUnknown) {
    await showLocal(local);
    return;
  }
  if (recPlain) {
    lines.push(provHead("ok", "明文", "", { hint: "记录到的这次解密调用（" + recPlain.label + "）返回的" }));
    lines.push(bodyBlock(plainTextOf(recPlain.text, recPlain.json), { plain: true }));
    lines.push(provHead("warn", "加密方式", "不确定"), provEvidence("上面的明文是页面自己的解密函数这次返回的，由此看不出它用的是什么算法；" + localNote([local])));
    lines.push(...recPlace ?? [], ...pairLines(recPlain.text, recPlain.json, "").lines);
    finish2(false);
    return;
  }
  progress("正在找页面里的解密函数…");
  const cands = await decryptCandsIn(near, others, "resp", () => seq === respSeq, progress);
  if (seq !== respSeq || !cands) return;
  const more = await localDecrypt(value, near.slice(0, 6), localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !more) return;
  if (more.hit && !more.hit.ivUnknown) {
    await showLocal(more);
    return;
  }
  const locals = [local, more];
  const partial = locals.find((l) => l.hit) ?? null;
  const direct = local.direct ?? more.direct;
  if (cands.length === 0 && !direct) {
    if (partial) {
      await showLocal(partial);
      return;
    }
    finish2(false, provHead("warn", "加密方式", "不确定"), provEvidence("没解出来。" + localNote(locals) + "。在调用栈上的脚本和当前脚本里也没找到解密函数（名字像 decrypt / decode，或里面调用了 AES.decrypt 一类的函数）。可以在处理返回内容的地方下断点，看是哪个函数把它变成明文的"));
    return;
  }
  if (value.length > 512 * 1024) {
    if (partial) {
      await showLocal(partial);
      return;
    }
    finish2(false, provLine("warn", "加密的部分太大（超过 512 KB），不在页面里试。" + localNote(locals)));
    return;
  }
  const tries = [];
  let hit = null;
  if (direct && direct.at.site.fn) {
    const { u, site } = direct.at;
    const fn = site.fn;
    const v = direct.out;
    const plain = typeof v === "string" ? v : JSON.stringify(v);
    const rd = readablePlain(plain, value);
    const o = u.restored ? mapRange(restoredPosOf.get(u.sc), "gen-to-input", fn.start, fn.end, u.sc.source) : { start: fn.start, end: fn.end };
    if (rd.readable && o) {
      hit = { sc: u.sc, c: { label: fn.label, at: fn.start, start: fn.start, end: fn.end, why: "里面调用了 " + site.callee, rank: 1, params: fn.params }, o, ...u.restored ? { rStart: fn.start } : {}, out: JSON.stringify(v), plain, json: typeof v === "string" ? rd.json : v, where: "按定义位置找到页面里的这个函数", ref: fn.label, source: "page", args: decryptArgs(value, bin ? "ArrayBuffer" : null) };
    } else tries.push(fn.label + "：解出来的不像明文");
  }
  if (!hit) {
    const got2 = await tryDecryptCands(value, cands, "resp", () => seq === respSeq, progress);
    if (seq !== respSeq || !got2) return;
    hit = got2.hit;
    tries.push(...got2.tries);
  }
  if (!hit) {
    if (partial) {
      await showLocal(partial);
      return;
    }
    finish2(false, provHead("warn", "加密方式", "不确定"), provEvidence("没解出来。" + localNote(locals) + "。页面里的函数试了 " + Math.min(cands.length, 16) + " 个候选，都没解出明文：" + tries.slice(0, 6).join("；")), ...recPlace ?? [recordHintLine()]);
    return;
  }
  const h = hit;
  lines.push(provHead("ok", "明文", "", { hint: candHitHint(h, info.encoded[0].path === "(正文)" ? "返回内容" : info.encoded[0].path) }));
  lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
  if (partial) lines.push(...localHitLines(partial, info.encoded[0].path));
  else lines.push(provHead("warn", "加密方式", "不确定"), provEvidence("上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法；" + localNote(locals)));
  const place = recPlace ?? await codePlaceRows({ sc: h.sc, code: h.sc.source, restored: false }, { start: h.o.start, end: h.o.end, fn: h.c.label }, "解密", "resp", () => seq === respSeq, false);
  if (seq !== respSeq || !place) return;
  lines.push(...place);
  if (!recPlace) lines.push(recordHintLine());
  const pairs = pairLines(h.plain, h.json, h.source === "sandbox" ? "：沙箱解出的与页面一致" : "");
  lines.push(...pairs.lines);
  const paired = pairs.paired;
  const btn = document.createElement("button");
  btn.className = "btn btn-sm";
  btn.textContent = "导出解密函数";
  btn.title = "导出 " + h.ref + " 和它依赖的代码；用这次的返回内容和页面解出的明文核对";
  btn.addEventListener("click", () => {
    void (async () => {
      if (typeof h.sc.recovered !== "string") {
        setStatus("正在生成 " + shortUrl(h.sc.url) + " 的还原视图…");
        try {
          await refreshRestoredView(h.sc);
        } catch (err) {
          setStatus("生成还原视图失败：" + String(err?.message ?? err));
          return;
        }
      }
      const pm = restoredPosOf.get(h.sc);
      const rs = h.rStart ?? (pm && typeof h.sc.recovered === "string" ? mapRange(pm, "input-to-gen", h.o.start, h.o.start + 1, h.sc.recovered)?.start : void 0);
      if (rs === void 0 || typeof h.sc.recovered !== "string") {
        setStatus("在还原后代码里找不到这个函数");
        return;
      }
      void exportFunctionAt(h.sc, rs + 1, { args: h.args, expected: h.out, source: h.source === "page" ? "page" : paired ? "pause" : "sandbox", ...paired ? { note: paired } : {} });
    })();
  });
  lines.push(btn);
  if (tries.length) lines.push(provLine("info", "其他候选：" + tries.slice(0, 6).join("；")));
  finish2(false);
}
function renderRequestDetail(r) {
  if (!reqDetailEl) return;
  const kids = [];
  const head = document.createElement("div");
  head.className = "req-head";
  const mb = document.createElement("span");
  mb.className = "req-badge method m-" + r.method.toLowerCase();
  mb.textContent = r.method;
  head.appendChild(mb);
  if (reqTypeLabel(r.type, r.mimeType)) {
    const k = document.createElement("span");
    k.className = "req-badge kind";
    k.textContent = reqTypeLabel(r.type, r.mimeType);
    head.appendChild(k);
  }
  const hu = document.createElement("span");
  hu.className = "req-head-url";
  hu.textContent = r.url;
  head.appendChild(hu);
  if (r.status) {
    const st = document.createElement("span");
    st.className = "req-badge status s" + String(r.status)[0];
    st.textContent = String(r.status);
    head.appendChild(st);
  }
  kids.push(head);
  kids.push(renderRequestFields(r));
  if (r.httpOnlyCookies?.length) {
    const names = r.httpOnlyCookies.slice(0, 12).map((n) => {
      const by = cookieSetBy(n);
      const last = by[by.length - 1];
      return n + (last ? "（" + shortUrl(last.url) + " 的响应设的）" : "");
    });
    kids.push(provLine("info", "另外带了 " + r.httpOnlyCookies.length + " 个 HttpOnly 的 Cookie：" + names.join("、") + (r.httpOnlyCookies.length > 12 ? " 等" : "") + "。HttpOnly 的 Cookie 只能由服务器用 Set-Cookie 设，页面脚本读不到也改不了，不是页面算出来的"));
  }
  kids.push(renderResponseSection(r));
  const stack = reqSection("调用栈", "点一帧在还原后代码里定位；「Sources」在源代码面板里打开这一行，在那里下断点，下次发这个请求时停下，插件会解码那个函数", r.frames.length || void 0);
  kids.push(stack.box);
  if (r.frames.length === 0) {
    stack.body.appendChild(provLine("info muted", "没有调用栈：不是页面脚本发出的，或调试器连接之前就发出了"));
    reqDetailEl.replaceChildren(...kids);
    return;
  }
  const stackKids = [];
  const biz = r.frames.findIndex((fr) => !!fr.url && !LIB_URL.test(fr.url));
  r.frames.forEach((fr, i) => {
    if (fr.async) {
      const a = document.createElement("div");
      a.className = "req-async";
      a.textContent = "—— 异步（" + fr.async + "）之前 ——";
      stackKids.push(a);
    }
    const row = document.createElement("div");
    row.className = "req-frame";
    const tags = [];
    if (i === 0) tags.push(["发出请求", "req-tag"]);
    if (i === biz) tags.push(["业务代码", "req-tag"]);
    if (fr.url && LIB_URL.test(fr.url)) tags.push(["库", "req-tag lib"]);
    for (const [t, c] of tags) {
      const sp = document.createElement("span");
      sp.className = c;
      sp.textContent = t;
      row.appendChild(sp);
    }
    const fn = document.createElement("span");
    fn.className = "req-fn";
    fn.textContent = fr.functionName || "(匿名)";
    const loc = document.createElement("span");
    loc.className = "req-loc";
    loc.textContent = (fr.url ? shortUrl(fr.url) : "VM" + fr.scriptId) + ":" + (fr.lineNumber + 1) + ":" + (fr.columnNumber + 1);
    loc.title = fr.url;
    row.append(fn, loc);
    row.title = "在还原后代码里定位这一行";
    row.addEventListener("click", () => {
      void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
        if (why) {
          setStatus("定位请求的调用栈：" + why);
          rtLog("info", "定位请求的调用栈：" + why);
        }
      });
    });
    if (fr.url) {
      const src = document.createElement("button");
      src.className = "btn btn-sm req-src";
      src.textContent = "Sources";
      src.title = "在 DevTools 的源代码面板里打开这一行（在那里下断点）";
      src.addEventListener("click", (e) => {
        e.stopPropagation();
        chrome.devtools.panels.openResource(fr.url, fr.lineNumber, fr.columnNumber, () => setStatus("已在「源代码」面板打开 " + shortUrl(fr.url) + ":" + (fr.lineNumber + 1) + "，可以在这里下断点"));
      });
      row.appendChild(src);
    }
    stackKids.push(row);
  });
  stack.body.append(...stackKids);
  reqDetailEl.replaceChildren(...kids);
}
function clearPauseRows() {
  for (const pre of [codeOriginal, codeRecovered]) {
    pre.querySelectorAll(".code-row.pause-line").forEach((r) => r.classList.remove("pause-line"));
    refreshGutterMarks(pre);
  }
}
function markPauseRow(pre, lineIdx, scroll) {
  if (lineIdx < 0) return false;
  revealLine(pre, lineIdx);
  const row = paneRow(pre, lineIdx);
  if (!row) return false;
  row.classList.add("pause-line");
  refreshGutterMarks(pre);
  if (scroll) scrollToPauseRow(pre, scroll === "soft");
  return true;
}
const pendingPauseScroll = /* @__PURE__ */ new Set();
let visibleWait = 0;
function waitPanelVisible() {
  if (visibleWait) return;
  const tick = () => {
    visibleWait = 0;
    pauseLog("visible-wait tick: pending=" + pendingPauseScroll.size + " Lh=" + codeOriginal.clientHeight);
    if (pendingPauseScroll.size === 0) return;
    let still = false;
    const panelHidden = codeOriginal.clientHeight === 0 && codeRecovered.clientHeight === 0;
    for (const pre of [...pendingPauseScroll]) {
      if (pre.clientHeight > 0) {
        pauseLog(paneName(pre) + " visible again → scroll");
        scrollToPauseRow(pre);
      } else if (panelHidden) still = true;
    }
    if (still) visibleWait = requestAnimationFrame(tick);
  };
  visibleWait = requestAnimationFrame(tick);
  pauseLog("visible-wait scheduled");
}
const pauseDebug = [];
function pauseLog(msg) {
  pauseDebug.push(Math.round(performance.now()) + " " + msg);
  if (pauseDebug.length > 60) pauseDebug.shift();
}
const paneName = (pre) => pre === codeOriginal ? "L" : "R";
let pauseSeq = 0;
const pauseScrolled = /* @__PURE__ */ new Map();
function scrollToPauseRow(pre, soft = false) {
  const row = pre.querySelector("tr.code-row.pause-line");
  if (!row) {
    pauseLog(paneName(pre) + " scroll: no marked row");
    return;
  }
  if (pre.clientHeight === 0) {
    pendingPauseScroll.add(pre);
    pauseLog(paneName(pre) + " scroll: hidden → pending");
    waitPanelVisible();
    return;
  }
  pendingPauseScroll.delete(pre);
  const last = pauseScrolled.get(pre);
  if (soft && last && last.seq === pauseSeq && Math.abs(pre.scrollTop - last.top) > 4) {
    pauseLog(paneName(pre) + " scroll: user moved away → keep");
    return;
  }
  scrollRowToCenter(pre, row);
  pauseScrolled.set(pre, { seq: pauseSeq, top: pre.scrollTop });
}
function scrollRowToCenter(pre, row) {
  const panels = document.getElementById("code-panels");
  if (panels) panels.dataset.syncHold = "1";
  const pr = pre.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const before = pre.scrollTop;
  pre.scrollTop += rr.top - pr.top - (pre.clientHeight - rr.height) / 2;
  pre.scrollLeft = 0;
  pauseLog(paneName(pre) + " scroll: h=" + pre.clientHeight + " rowTop=" + Math.round(rr.top - pr.top) + " rowH=" + Math.round(rr.height) + " " + Math.round(before) + "→" + Math.round(pre.scrollTop));
  if (panels) requestAnimationFrame(() => requestAnimationFrame(() => {
    delete panels.dataset.syncHold;
  }));
}
const pauseResizeObserver = new ResizeObserver((entries) => {
  for (const e of entries) {
    const pre = e.target;
    pauseLog(paneName(pre) + " resize: h=" + pre.clientHeight + " pending=" + pendingPauseScroll.has(pre) + " mark=" + !!pauseMark + " top=" + Math.round(pre.scrollTop));
    if (!pauseMark) {
      pendingPauseScroll.delete(pre);
      continue;
    }
    if (pre.clientHeight === 0) {
      if (pre.querySelector("tr.code-row.pause-line")) pendingPauseScroll.add(pre);
      continue;
    }
    if (pendingPauseScroll.has(pre)) scrollToPauseRow(pre);
  }
});
pauseResizeObserver.observe(codeOriginal);
pauseResizeObserver.observe(codeRecovered);
function applyPauseMark(script, scroll) {
  clearPauseRows();
  markBreakpointRows(script);
  const none = { original: false, recovered: false };
  if (!pauseMark || !script || script !== activeScript || !isPauseScript(script)) return none;
  const offset = pauseMark.offset;
  const s = script;
  let leftLine = -1;
  if (s._formatted) leftLine = lineForOffset(s._formattedOrigins, offset);
  else leftLine = lineForOffset(lineStartOffsets(script.source), offset);
  const rightLine = typeof script.recovered === "string" ? lineForOffset(s._recoveredOrigins, offset) : -1;
  const marked = { original: markPauseRow(codeOriginal, leftLine, scroll), recovered: markPauseRow(codeRecovered, rightLine, scroll) };
  decorateInline();
  return marked;
}
function revealPause(frame, early = false) {
  const script = discoveredScripts.get(frame.scriptId);
  if (!script || !script.source) {
    pauseMark = null;
    clearPauseRows();
    return;
  }
  const sl = script.startLine ?? 0;
  const sc = script.startColumn ?? 0;
  const line = frame.location.lineNumber - sl;
  const col = frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber;
  const starts = lineStartOffsets(script.source);
  if (line < 0 || line >= starts.length || col < 0) {
    pauseMark = null;
    clearPauseRows();
    return;
  }
  pauseMark = { url: script.url, source: script.source, offset: starts[line] + col };
  updateBackToPause();
  pauseLog("reveal: Lh=" + codeOriginal.clientHeight + " Rh=" + codeRecovered.clientHeight);
  const searching = !!document.querySelector(".code-panel.searching");
  const r = applyPauseMark(activeScript, searching ? false : early ? true : "soft");
  if (early) return;
  if (searching) rtLog("info", "搜索框开着：断点行已标出，没有自动跳转（关掉搜索框后可在 Sources 里继续操作）");
  if (!isPauseScript(activeScript)) rtLog("info", "断点所在脚本不是当前选中的脚本，未跳转（选中它后会自动标出断点行）");
  else if (!r.original || !r.recovered) rtLog("info", "断点行：" + (r.original ? "" : "左栏未能定位；") + (r.recovered ? "" : "右栏未能定位（还没有还原视图或这一行没有对应位置）"));
}
const HIGHLIGHT_MAX_LINES = 2e4;
const renderSeqOf = /* @__PURE__ */ new WeakMap();
const BG_QUIET_MS = 250;
const BG_SLICE_MS = 10;
let lastUserInput = 0;
{
  const mark = () => {
    lastUserInput = performance.now();
  };
  for (const type of ["wheel", "scroll", "pointerdown", "keydown", "touchmove"]) window.addEventListener(type, mark, { capture: true, passive: true });
  window.addEventListener("pointermove", (e) => {
    if (e.buttons) mark();
  }, { capture: true, passive: true });
}
function runInBackground(onScreen, alive, step) {
  const inputPending = () => {
    try {
      return !!navigator.scheduling?.isInputPending?.({ includeContinuous: true });
    } catch {
      return false;
    }
  };
  const tick = () => {
    if (!alive()) return;
    const vis = onScreen();
    if (vis) {
      const quiet = performance.now() - lastUserInput;
      if (quiet < BG_QUIET_MS) {
        setTimeout(tick, BG_QUIET_MS - quiet + 20);
        return;
      }
    }
    const t0 = performance.now();
    const budget = vis ? BG_SLICE_MS : 30;
    let more = true;
    while (more && performance.now() - t0 < budget && !(vis && inputPending())) more = step();
    if (!more) return;
    if (vis && typeof requestIdleCallback === "function") requestIdleCallback(tick, { timeout: 500 });
    else setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
}
function highlightLater(pre, lines, seq) {
  const live = () => renderSeqOf.get(pre) === seq && pre.isConnected;
  const nChunks = Math.ceil(lines.length / CODE_CHUNK_ROWS);
  const f = fillers.get(pre);
  const filler = f && f.seq === seq ? f : null;
  const html = filler ? filler.colored : new Array(nChunks);
  const hasColor = filler ? filler.hasColor : new Uint8Array(nChunks);
  let state = HIGHLIGHT_START;
  let c = 0;
  let chunkEls = null;
  let rowH = 20;
  let top = 0;
  const onScroll = () => {
    top = pre.scrollTop;
  };
  const done = new Uint8Array(nChunks);
  let left = nChunks;
  const nearest = () => {
    const here = Math.max(0, Math.min(nChunks - 1, Math.floor(top / rowH / CODE_CHUNK_ROWS)));
    for (let d = 0; d < nChunks; d++) {
      if (here - d >= 0 && !done[here - d]) return here - d;
      if (here + d < nChunks && !done[here + d]) return here + d;
    }
    return -1;
  };
  const finish2 = () => {
    pre.removeEventListener("scroll", onScroll);
    refreshTextMarks(pre);
  };
  const step = () => {
    if (c < nChunks) {
      const r = highlightLinesFrom(lines.slice(c * CODE_CHUNK_ROWS, (c + 1) * CODE_CHUNK_ROWS), state);
      html[c] = r.html;
      state = r.state;
      c++;
      return true;
    }
    if (!chunkEls) {
      chunkEls = filler ? filler.chunks : Array.from(pre.getElementsByClassName("code-chunk"));
      rowH = pre.querySelector("tr.code-row")?.offsetHeight || 20;
      top = pre.scrollTop;
      pre.addEventListener("scroll", onScroll, { passive: true });
    }
    const ci = left > 0 ? nearest() : -1;
    if (ci < 0) {
      finish2();
      return false;
    }
    done[ci] = 1;
    left--;
    if (filler && !filler.filled[ci]) {
      fillChunk(pre, filler, ci);
    } else if (!hasColor[ci]) {
      const h = html[ci];
      const tds = chunkEls[ci]?.querySelectorAll(".line-code");
      if (tds && h) {
        for (let j = 0; j < tds.length && j < h.length; j++) {
          const td = tds[j];
          td.innerHTML = h[j];
          if (td.hasAttribute("data-inline")) placeInlineMarker(td);
        }
        addWordMarks(chunkEls[ci]);
      }
      hasColor[ci] = 1;
    }
    html[ci] = void 0;
    if (left === 0) {
      finish2();
      return false;
    }
    return true;
  };
  runInBackground(
    () => pre.clientHeight > 0,
    () => {
      if (live()) return true;
      pre.removeEventListener("scroll", onScroll);
      return false;
    },
    step
  );
}
function refreshTextMarks(pre) {
  try {
    for (const [id, st] of Object.entries(searchStates)) {
      if (st.pre === pre && st.input.value && st.input.closest(".code-panel")?.classList.contains("searching")) doSearch(id, false);
    }
  } catch {
  }
  if (pre === codeRecovered && activeScript) markSandboxValues(activeScript);
}
const CODE_CHUNK_ROWS = 200;
const CHUNK_WATCH_MIN_ROWS = 3e3;
const chunkWatchers = /* @__PURE__ */ new WeakMap();
function watchChunks(pre) {
  chunkWatchers.get(pre)?.disconnect();
  const io = new IntersectionObserver((entries) => {
    const f = fillers.get(pre);
    for (const e of entries) {
      const el = e.target;
      if (e.isIntersecting && f && el.classList.contains("ph")) {
        const ci = Number(el.dataset.c);
        if (f.chunks[ci] === el) fillChunk(pre, f, ci);
      }
      el.classList.toggle("cv-off", !e.isIntersecting);
    }
  }, { root: pre, rootMargin: "2000px 0px 2000px 0px" });
  for (const c of pre.getElementsByClassName("code-chunk")) io.observe(c);
  chunkWatchers.set(pre, io);
}
const HIGHLIGHT_MAX_CHARS = 2e6;
const PROGRESSIVE_MIN_ROWS = HIGHLIGHT_MAX_LINES;
const fillers = /* @__PURE__ */ new WeakMap();
function codeRowHtml(i, gutterWidth, cell) {
  return `<tr class="code-row" data-ln="${i}"><td class="line-num">${String(i + 1).padStart(gutterWidth, " ")}</td><td class="line-code">${cell}</td></tr>`;
}
function fillChunk(pre, f, ci) {
  if (f.filled[ci] || fillers.get(pre) !== f) return;
  const chunk = f.chunks[ci];
  if (!chunk || chunk.parentNode !== pre) return;
  const c = ci * CODE_CHUNK_ROWS;
  const n = Math.min(CODE_CHUNK_ROWS, f.lines.length - c);
  const col = f.colored[ci];
  let html = '<table class="code-table"><tbody>';
  for (let i = c; i < c + n; i++) html += codeRowHtml(i, f.gutterWidth, col ? col[i - c] : esc(f.lines[i]));
  chunk.innerHTML = html + "</tbody></table>";
  chunk.classList.remove("ph");
  f.filled[ci] = 1;
  if (col) {
    f.colored[ci] = void 0;
    f.hasColor[ci] = 1;
  }
  chunkFilled(pre, ci);
  const dec = inlineDecorators.get(pre);
  if (dec) {
    const rows = chunk.firstElementChild.tBodies[0].rows;
    for (let k = 0; k < rows.length; k++) dec(rows[k]);
  }
  addWordMarks(chunk);
}
function renderCodeWithLineNumbers(pre, code, fold) {
  try {
    for (const st of Object.values(searchStates)) if (st.pre === pre) {
      st.matches = [];
      st.marks = [];
      st.current = -1;
    }
  } catch {
  }
  pauseLog(paneName(pre) + " render: h=" + pre.clientHeight + " top=" + Math.round(pre.scrollTop));
  const lines = code.split("\n");
  const gutterWidth = String(lines.length).length;
  const small = lines.length <= HIGHLIGHT_MAX_LINES && code.length <= HIGHLIGHT_MAX_CHARS;
  const hlSeq = (renderSeqOf.get(pre) ?? 0) + 1;
  renderSeqOf.set(pre, hlSeq);
  inlineDecorators.delete(pre);
  let maxCols = 0;
  for (const l of lines) {
    let cols = 0;
    for (let k = 0; k < l.length; k++) {
      const ch = l.charCodeAt(k);
      cols += ch === 9 ? 2 - cols % 2 : ch > 11903 ? 2 : 1;
    }
    if (cols > maxCols) maxCols = cols;
  }
  pre.style.setProperty("--code-min-w", `calc(${gutterWidth}ch + 21px + ${maxCols}ch + 32px)`);
  const big2 = lines.length > CHUNK_WATCH_MIN_ROWS;
  if (lines.length > PROGRESSIVE_MIN_ROWS) {
    const nChunks = Math.ceil(lines.length / CODE_CHUNK_ROWS);
    let html = "";
    for (let ci = 0; ci < nChunks; ci++) {
      const n = Math.min(CODE_CHUNK_ROWS, lines.length - ci * CODE_CHUNK_ROWS);
      html += `<div class="code-chunk cv-off ph" data-c="${ci}" style="contain-intrinsic-block-size:auto calc(${n} * 1.6em)"></div>`;
    }
    pre.innerHTML = html;
    const chunks = Array.from(pre.children);
    const f = { seq: hlSeq, lines, gutterWidth, chunks, filled: new Uint8Array(nChunks), colored: new Array(nChunks), hasColor: new Uint8Array(nChunks) };
    fillers.set(pre, f);
    watchChunks(pre);
    codeRendered(pre, code, fold, { chunks, per: CODE_CHUNK_ROWS, fill: (ci) => fillChunk(pre, f, ci) });
    fillChunk(pre, f, 0);
  } else {
    fillers.delete(pre);
    const hl = small ? highlightLines(lines) : lines.map(esc);
    let html = "";
    for (let c = 0; c < lines.length; c += CODE_CHUNK_ROWS) {
      const n = Math.min(CODE_CHUNK_ROWS, lines.length - c);
      html += `<div class="code-chunk${big2 ? " cv-off" : ""}" style="contain-intrinsic-block-size:auto calc(${n} * 1.6em)"><table class="code-table"><tbody>`;
      for (let i = c; i < c + n; i++) html += codeRowHtml(i, gutterWidth, hl[i]);
      html += "</tbody></table></div>";
    }
    pre.innerHTML = html;
    if (big2) watchChunks(pre);
    codeRendered(pre, code, fold);
  }
  if (!small) highlightLater(pre, lines, hlSeq);
  try {
    for (const [id, st] of Object.entries(searchStates)) {
      if (st.pre === pre && st.input.value && st.input.closest(".code-panel")?.classList.contains("searching")) doSearch(id, false);
    }
  } catch {
  }
}
const WORD_HL = "ob-word";
let wordShown = null;
function clearSelHighlights() {
  wordShown = null;
  globalThis.CSS?.highlights?.delete(WORD_HL);
}
function wordRangesIn(root, word, out) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![a-zA-Z0-9_$])${escaped}(?![a-zA-Z0-9_$])`, "g");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
    const text = tn.data;
    if (text.indexOf(word) < 0) continue;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(new StaticRange({ startContainer: tn, startOffset: m.index, endContainer: tn, endOffset: m.index + m[0].length }));
  }
}
function highlightWordInPre(pres, word) {
  const reg = globalThis.CSS?.highlights;
  const HighlightCtor = globalThis.Highlight;
  if (!reg || !HighlightCtor) return;
  wordShown = word;
  const ranges = [];
  for (const pre of pres) wordRangesIn(pre, word, ranges);
  const h = new HighlightCtor();
  for (const r of ranges) h.add(r);
  reg.set(WORD_HL, h);
}
function addWordMarks(el) {
  if (!wordShown) return;
  const h = globalThis.CSS?.highlights?.get(WORD_HL);
  if (!h) return;
  const ranges = [];
  wordRangesIn(el, wordShown, ranges);
  for (const r of ranges) h.add(r);
}
let selTimer = null;
document.addEventListener("selectionchange", () => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    clearSelHighlights();
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const word = sel.toString().trim();
    if (!word || word.length < 2 || word.length > 60 || /\s/.test(word)) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
    highlightWordInPre([codeOriginal, codeRecovered], word);
  }, 150);
});
const searchStates = {
  original: {
    input: document.getElementById("search-original"),
    countEl: document.getElementById("search-count-original"),
    pre: codeOriginal,
    matches: [],
    marks: [],
    current: -1,
    total: 0
  },
  recovered: {
    input: document.getElementById("search-recovered"),
    countEl: document.getElementById("search-count-recovered"),
    pre: codeRecovered,
    matches: [],
    marks: [],
    current: -1,
    total: 0
  }
};
const MAX_SEARCH_MARKS = 2e3;
const searchedQuery = /* @__PURE__ */ new Map();
function doSearch(id, reveal = true) {
  const state = searchStates[id];
  clearSearch(id);
  const query = state.input.value;
  searchedQuery.set(id, query);
  if (!query) {
    state.countEl.textContent = "";
    return;
  }
  const lowerQ = query.toLowerCase();
  let total = 0;
  const code = paneCodeText(state.pre);
  const lineTexts = code !== null ? code.split("\n") : null;
  const cells = lineTexts ? null : state.pre.querySelectorAll(".line-code");
  const nCells = lineTexts ? lineTexts.length : cells.length;
  for (let ci = 0; ci < nCells; ci++) {
    const text = lineTexts ? lineTexts[ci] : cells[ci].textContent || "";
    const lower = text.toLowerCase();
    const hay = lower.length === text.length ? lower : text;
    const needle = lower.length === text.length ? lowerQ : query;
    let idx = hay.indexOf(needle);
    if (idx < 0) continue;
    const positions = [];
    while (idx !== -1) {
      positions.push(idx);
      idx = hay.indexOf(needle, idx + needle.length);
    }
    total += positions.length;
    if (state.matches.length >= MAX_SEARCH_MARKS) continue;
    const cell = lineTexts ? paneRow(state.pre, ci)?.cells[1] : cells[ci];
    if (!cell) continue;
    const take = positions.slice(0, MAX_SEARCH_MARKS - state.matches.length);
    const nodes = [];
    const starts = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let off = 0;
    for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
      nodes.push(tn);
      starts.push(off);
      off += tn.length;
    }
    const firsts = [];
    for (let pi = take.length - 1; pi >= 0; pi--) {
      const p = take[pi];
      const end = p + needle.length;
      let first = null;
      for (let ni = nodes.length - 1; ni >= 0; ni--) {
        const ns = starts[ni];
        const ne = ns + nodes[ni].length;
        const a = Math.max(p, ns) - ns;
        const b = Math.min(end, ne) - ns;
        if (a >= b) continue;
        let mid = nodes[ni];
        if (b < mid.length) mid.splitText(b);
        if (a > 0) mid = mid.splitText(a);
        const mark = document.createElement("span");
        mark.className = "search-highlight";
        mid.parentNode.replaceChild(mark, mid);
        mark.appendChild(mid);
        state.marks.push(mark);
        first = mark;
      }
      if (first) firsts.push(first);
    }
    state.matches.push(...firsts.reverse());
  }
  refreshBraceHighlight();
  state.total = total;
  if (state.matches.length === 0) {
    state.countEl.textContent = "无结果";
    return;
  }
  state.current = 0;
  state.matches[0].classList.add("current");
  if (reveal) revealMatch(state.matches[0]);
  renderSearchCount(state);
}
function renderSearchCount(state) {
  state.countEl.textContent = state.total > state.matches.length ? `${state.current + 1}/${state.matches.length}+（共 ${state.total}）` : `${state.current + 1}/${state.matches.length}`;
}
function onePaneLayout() {
  const l = document.getElementById("code-panels")?.dataset.layout;
  return l === "tabs" || l === "source";
}
function sourceLayout() {
  return document.getElementById("code-panels")?.dataset.layout === "source";
}
function revealMatch(mark) {
  const pre = mark.closest("pre");
  const row = mark.closest("tr.code-row");
  if (pre && row) revealLine(pre, Number(row.dataset.ln));
  mark.scrollIntoView({ block: "center", inline: "center", behavior: "auto" });
  if (pre && row && syncOn() && !onePaneLayout()) {
    const other = pre === codeOriginal ? codeRecovered : codeOriginal;
    const pr = pre.getBoundingClientRect();
    alignPaneTo(other, rowOrigin(pre, Number(row.dataset.ln)), row.getBoundingClientRect().top - pr.top);
  }
}
function syncOn() {
  return document.getElementById("btn-sync-scroll")?.getAttribute("aria-pressed") === "true";
}
function originsOf(pre) {
  const sc = activeScript;
  if (!sc) return null;
  if (pre === codeOriginal) return sc._formatted ? sc._formattedOrigins ?? null : lineStartOffsets(sc.source);
  return typeof sc.recovered === "string" ? sc._recoveredOrigins ?? null : null;
}
function rowOrigin(pre, ln) {
  const o = originsOf(pre);
  if (!o) return -1;
  for (let i = ln; i < Math.min(o.length, ln + 50); i++) if (o[i] >= 0) return o[i];
  return -1;
}
function alignPaneTo(to, origin, dy) {
  if (origin < 0 || to.clientHeight === 0 || pendingPauseScroll.has(to)) return false;
  const o = originsOf(to);
  const i = o ? lineForOffset(o, origin) : -1;
  if (i < 0) return false;
  revealLine(to, i);
  const row = paneRow(to, i);
  if (!row) return false;
  const panels = document.getElementById("code-panels");
  if (panels) panels.dataset.syncHold = "1";
  const pr = to.getBoundingClientRect();
  to.scrollTop += row.getBoundingClientRect().top - pr.top - dy;
  if (panels) requestAnimationFrame(() => requestAnimationFrame(() => {
    delete panels.dataset.syncHold;
  }));
  return true;
}
function searchAnchor(pre) {
  if (pre.clientHeight === 0) return null;
  for (const st of Object.values(searchStates)) {
    if (st.pre !== pre || !st.input.closest(".code-panel")?.classList.contains("searching")) continue;
    const m = st.matches[st.current];
    const row = m && m.isConnected ? m.closest("tr.code-row") : null;
    if (!row) continue;
    const pr = pre.getBoundingClientRect();
    const dy = row.getBoundingClientRect().top - pr.top;
    if (dy < 0 || dy > pre.clientHeight) continue;
    const origin = rowOrigin(pre, Number(row.dataset.ln));
    if (origin >= 0) return { origin, dy };
  }
  return null;
}
function alignToSearch() {
  if (onePaneLayout()) return false;
  for (const pre of [codeOriginal, codeRecovered]) {
    const a = searchAnchor(pre);
    if (a) return alignPaneTo(pre === codeOriginal ? codeRecovered : codeOriginal, a.origin, a.dy);
  }
  return false;
}
globalThis.__obAlignToSearch = alignToSearch;
function paneAnchor(pre) {
  if (pre.clientHeight === 0) return null;
  const sa = searchAnchor(pre);
  if (sa) return sa;
  const pr = pre.getBoundingClientRect();
  const x = pr.left + Math.min(pr.width / 2, 120);
  for (let y = pr.top + 2; y < pr.top + Math.min(pr.height, 200); y += 6) {
    const row = document.elementsFromPoint(x, y).map((e) => e.closest("tr.code-row")).find((r) => !!r && pre.contains(r));
    if (!row) continue;
    const origin = rowOrigin(pre, Number(row.dataset.ln));
    if (origin < 0) continue;
    return { origin, dy: row.getBoundingClientRect().top - pr.top };
  }
  return null;
}
globalThis.__obPaneAnchor = paneAnchor;
globalThis.__obPaneAlign = (to, a) => alignPaneTo(to, a.origin, a.dy);
function clearSearch(id) {
  const state = searchStates[id];
  state.total = 0;
  if (state.marks.length === 0) {
    state.matches = [];
    state.current = -1;
    return;
  }
  for (const mark of state.marks) {
    const parent = mark.parentNode;
    if (parent && mark.isConnected) {
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    }
  }
  state.matches = [];
  state.marks = [];
  state.current = -1;
  refreshBraceHighlight();
}
function navigateSearch(id, dir) {
  const state = searchStates[id];
  if (state.matches.length > 0 && !state.matches[0].isConnected) {
    doSearch(id);
    return;
  }
  if (state.matches.length === 0) return;
  state.matches[state.current]?.classList.remove("current");
  if (dir === "next") {
    state.current = (state.current + 1) % state.matches.length;
  } else {
    state.current = (state.current - 1 + state.matches.length) % state.matches.length;
  }
  state.matches[state.current].classList.add("current");
  revealMatch(state.matches[state.current]);
  renderSearchCount(state);
}
for (const [id, state] of Object.entries(searchStates)) {
  let timer;
  state.input.addEventListener("input", (e) => {
    clearTimeout(timer);
    if (e.isComposing) return;
    const v = state.input.value;
    if (v.length === 1 && paneLineCount(state.pre) > 2e4) {
      clearSearch(id);
      searchedQuery.delete(id);
      state.countEl.textContent = "";
      return;
    }
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener("compositionend", () => {
    clearTimeout(timer);
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (e.isComposing) return;
      e.preventDefault();
      clearTimeout(timer);
      if (state.matches.length === 0 || !state.matches[0].isConnected || searchedQuery.get(id) !== state.input.value) doSearch(id);
      else navigateSearch(id, e.shiftKey ? "prev" : "next");
    }
    if (e.key === "Escape") {
      state.input.value = "";
      clearSearch(id);
      state.countEl.textContent = "";
      e.preventDefault();
      e.stopPropagation();
      state.input.blur();
      closeSearchBox(id, true);
    }
  });
}
{
  document.addEventListener("mousedown", (e) => {
    const row = e.target?.closest?.("tr.code-row");
    if (e.button !== 0 || !row || !(codeOriginal.contains(row) || codeRecovered.contains(row))) return;
    for (const [id, st] of Object.entries(searchStates)) {
      if (!st.input.closest(".code-panel")?.classList.contains("searching")) continue;
      st.input.value = "";
      clearSearch(id);
      searchedQuery.delete(id);
      st.countEl.textContent = "";
      closeSearchBox(id, false);
    }
  }, true);
}
document.querySelectorAll(".search-nav").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.target;
    const dir = btn.dataset.dir;
    navigateSearch(target, dir);
  });
});
let lastPane = null;
codeOriginal.addEventListener("focus", () => {
  lastPane = "original";
});
codeRecovered.addEventListener("focus", () => {
  lastPane = "recovered";
});
function openSearch() {
  const recoveredVisible = codeRecovered.textContent && codeRecovered.textContent !== '点击 "还原" 按钮处理该脚本';
  let id = lastPane ?? (recoveredVisible ? "recovered" : "original");
  if (searchStates[id].pre.clientHeight === 0 && searchStates[id === "recovered" ? "original" : "recovered"].pre.clientHeight > 0) id = id === "recovered" ? "original" : "recovered";
  const other = id === "recovered" ? "original" : "recovered";
  closeSearchBox(other, false);
  const target = searchStates[id];
  target.input.closest(".code-panel")?.classList.add("searching");
  target.input.focus();
  target.input.select();
}
function closeSearchBox(id, refocus) {
  const state = searchStates[id];
  const panel = state.input.closest(".code-panel");
  if (!panel || !panel.classList.contains("searching")) return;
  panel.classList.remove("searching");
  if (refocus) setTimeout(() => state.pre.focus({ preventScroll: true }), 0);
}
function openSearchWithSelection() {
  for (const [id, pre] of [["original", codeOriginal], ["recovered", codeRecovered]]) {
    const sel = paneSelection(pre);
    if (!sel) continue;
    const text = sel.text;
    if (!text.trim() || text.includes("\n") || text.length > 200) return false;
    closeSearchBox(id === "recovered" ? "original" : "recovered", false);
    const st = searchStates[id];
    st.input.closest(".code-panel")?.classList.add("searching");
    st.input.value = text;
    lastPane = id;
    hideSelTip();
    doSearch(id, false);
    const at = matchAtPosition(st, sel.from.line, sel.from.col);
    if (at >= 0 && at !== st.current) {
      st.matches[st.current]?.classList.remove("current");
      st.current = at;
      st.matches[at].classList.add("current");
      renderSearchCount(st);
    }
    st.input.focus({ preventScroll: true });
    st.input.select();
    return true;
  }
  return false;
}
function matchAtPosition(st, line, col) {
  let after = -1;
  for (let i = 0; i < st.matches.length; i++) {
    const m = st.matches[i];
    const row = m.closest("tr.code-row");
    if (!row) continue;
    const ln = Number(row.dataset.ln);
    if (ln < line) continue;
    const td = row.cells[1];
    const r = document.createRange();
    r.setStart(td, 0);
    r.setEnd(m, 0);
    const c = r.toString().length;
    if (ln === line && c === col) return i;
    if (after < 0 && (ln > line || c > col)) after = i;
  }
  return after;
}
document.addEventListener("keydown", (e) => {
  const isSlash = e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey;
  const isFind = (e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F");
  if (!isSlash && !isFind) return;
  const tag = e.target?.tagName;
  if (isSlash && (tag === "INPUT" || tag === "TEXTAREA")) return;
  e.preventDefault();
  if (!openSearchWithSelection()) openSearch();
});
function setupResize(handle, getTarget, direction, min, max, siblingEl) {
  let startX = 0;
  let startSize = 0;
  let siblingStartSize = 0;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const vert = !!siblingEl && handle.parentElement?.dataset.layout === "col";
    const pos2 = (ev) => vert ? ev.clientY : ev.clientX;
    const lo = vert ? 90 : min;
    startX = pos2(e);
    const target = getTarget();
    startSize = vert ? target.getBoundingClientRect().height : target.getBoundingClientRect().width;
    if (siblingEl) siblingStartSize = vert ? siblingEl.getBoundingClientRect().height : siblingEl.getBoundingClientRect().width;
    handle.classList.add("dragging");
    const total = startSize + siblingStartSize;
    const sizeAt = (ev) => {
      const upper = siblingEl ? Math.min(max, total - lo) : max;
      return Math.max(lo, Math.min(upper, startSize + (pos2(ev) - startX)));
    };
    startDrag(e, {
      cursor: vert ? "row-resize" : "col-resize",
      axis: vert ? "y" : "x",
      guideAt: (ev) => startX + (sizeAt(ev) - startSize),
      commit: (ev) => {
        const newSize = sizeAt(ev);
        if (direction === "width") {
          target.style.width = newSize + "px";
        } else if (siblingEl) {
          target.style.flex = `${newSize} 1 0px`;
          siblingEl.style.flex = `${total - newSize} 1 0px`;
        }
      },
      onEnd: () => handle.classList.remove("dragging")
    });
  });
}
const sidebarEl = document.getElementById("sidebar");
const resizeSidebar = document.getElementById("resize-sidebar");
setupResize(resizeSidebar, () => sidebarEl, "width", 120, 600);
const panelOriginal = document.getElementById("panel-original");
const panelRecovered = document.getElementById("panel-recovered");
const resizePanels = document.getElementById("resize-panels");
setupResize(resizePanels, () => panelOriginal, "flex", 100, 2e3, panelRecovered);
const contextMenu = document.getElementById("context-menu");
const ctxLocate = document.getElementById("ctx-locate");
const ctxCopy = document.getElementById("ctx-copy");
const ctxToRecovered = document.getElementById("ctx-to-recovered");
const ctxToOriginal = document.getElementById("ctx-to-original");
const ctxExport = document.getElementById("ctx-export");
let ctxPane = null;
codeOriginal.addEventListener("contextmenu", handleContextMenu);
codeRecovered.addEventListener("contextmenu", handleContextMenu);
function handleContextMenu(e) {
  const pre = e.currentTarget;
  const ln = activeScript ? gutterLineAt(pre, e) : -1;
  ctxBpSet.hidden = ctxBpRemove.hidden = ln < 0;
  if (ln >= 0 && activeScript) {
    e.preventDefault();
    ctxPane = pre;
    ctxBpLine = ln;
    hideSelTip();
    for (const it of [ctxLocate, ctxToRecovered, ctxToOriginal, ctxExport, ctxCopy]) it.hidden = true;
    const has = bpsOnPaneLine(pre, activeScript, ln).length > 0;
    const off = paneLineOffset(pre, activeScript, ln);
    ctxBpSet.textContent = "● 下断点（第 " + (ln + 1) + " 行）";
    ctxBpSet.classList.toggle("disabled", has || off < 0);
    ctxBpSet.title = off < 0 ? "这一行没有对应的原文位置（例如插件加的注释），换一行下断点" : has ? "这一行已经有插件下的断点" : "在这一行下断点：页面运行到这里时暂停，插件自动分析这一处。断点下在插件自己的调试会话里，DevTools「源代码」的断点列表里看不到";
    const toSources = !has && !!activeScript.url && /^(https?|file):/i.test(activeScript.url) && off >= 0;
    ctxBpRemoveMode = has ? "own" : toSources ? "sources" : "none";
    ctxBpRemove.textContent = has ? "○ 放开断点" : "○ 放开断点（在「源代码」里放开）";
    ctxBpRemove.title = has ? "放开这一行上由插件下的断点" : "「源代码」面板下的断点属于 DevTools 自己的调试连接，插件看不到也删不掉。点这里在「源代码」里打开这一行，点行号上的蓝色标记放开（Ctrl+F8 停用全部断点）";
    ctxBpRemove.classList.toggle("disabled", ctxBpRemoveMode === "none");
    showContextMenuAt(e);
    return;
  }
  ctxLocate.hidden = ctxCopy.hidden = false;
  const sel = paneSelection(pre);
  if (!sel || !sel.text.trim()) {
    contextMenu.classList.remove("visible");
    ctxPane = null;
    return;
  }
  e.preventDefault();
  ctxPane = pre;
  hideSelTip();
  ctxToRecovered.hidden = pre !== codeOriginal;
  ctxToOriginal.hidden = pre !== codeRecovered || sourceLayout();
  ctxExport.hidden = pre !== codeRecovered;
  ctxToRecovered.classList.toggle("disabled", !(activeScript && typeof activeScript.recovered === "string"));
  showContextMenuAt(e);
}
function showContextMenuAt(e) {
  contextMenu.classList.add("visible");
  const w = contextMenu.offsetWidth || 160;
  const h = contextMenu.offsetHeight || 60;
  contextMenu.style.left = Math.min(e.clientX, window.innerWidth - w - 4) + "px";
  contextMenu.style.top = Math.min(e.clientY, window.innerHeight - h - 4) + "px";
}
const ctxBpSet = document.getElementById("ctx-bp-set");
const ctxBpRemove = document.getElementById("ctx-bp-remove");
let ctxBpLine = -1;
let ctxBpRemoveMode = "none";
const userBreakpoints = [];
let bpReqSeq = 0;
const bpPending = /* @__PURE__ */ new Map();
function bpRequest(cmd) {
  return new Promise((resolve) => {
    const port = rtPort;
    if (!port) {
      resolve({ ok: false, error: "和后台的连接断了，稍后再试" });
      return;
    }
    const requestId = ++bpReqSeq;
    const timer = setTimeout(() => {
      bpPending.delete(requestId);
      resolve({ ok: false, error: "后台没有回应" });
    }, 8e3);
    bpPending.set(requestId, (r) => {
      clearTimeout(timer);
      bpPending.delete(requestId);
      resolve(r);
    });
    try {
      port.postMessage({ ...cmd, tabId: inspectedTabId, requestId });
    } catch {
      clearTimeout(timer);
      bpPending.delete(requestId);
      resolve({ ok: false, error: "和后台的连接断了，稍后再试" });
    }
  });
}
function gutterLineAt(pre, e) {
  const target = e.target;
  const row = target?.closest?.("tr.code-row");
  if (!row || !pre.contains(row)) return -1;
  if (!target?.closest?.("td.line-num")) {
    const cell = row.querySelector("td.line-num");
    const gw = cell ? cell.getBoundingClientRect().width : 0;
    if (!gw || e.clientX - pre.getBoundingClientRect().left > gw) return -1;
  }
  const ln = Number(row.dataset.ln);
  return Number.isInteger(ln) && ln >= 0 ? ln : -1;
}
function paneOrigins(pre, sc) {
  const s = sc;
  if (pre === codeOriginal) return s._formatted ? s._formattedOrigins : lineStartOffsets(sc.source);
  return typeof sc.recovered === "string" ? s._recoveredOrigins : void 0;
}
function paneLineOffset(pre, sc, ln) {
  const origins = paneOrigins(pre, sc);
  if (!origins) return -1;
  for (let i = ln; i < Math.min(origins.length, ln + 8); i++) if (origins[i] >= 0) return origins[i];
  return -1;
}
function runtimeOf(sc) {
  return [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
}
function bpOffset(sc, b, d, starts) {
  if (b.url ? b.url !== sc.url : b.scriptHash ? !d || d.hash !== b.scriptHash : !d || d.scriptId !== b.scriptId) return -1;
  const sl = d?.startLine ?? sc.startLine ?? 0;
  const scol = d?.startColumn ?? sc.startColumn ?? 0;
  const rl = b.lineNumber - sl;
  if (rl < 0 || rl >= starts.length) return -1;
  const rc = rl === 0 ? b.columnNumber - scol : b.columnNumber;
  return rc < 0 ? -1 : Math.min(sc.source.length, starts[rl] + rc);
}
function bpsOnPaneLine(pre, sc, ln) {
  const origins = paneOrigins(pre, sc);
  if (!origins || !userBreakpoints.length) return [];
  const d = runtimeOf(sc);
  const starts = lineStartOffsets(sc.source);
  return userBreakpoints.filter((b) => {
    const off = bpOffset(sc, b, d, starts);
    return off >= 0 && lineForOffset(origins, off) === ln;
  });
}
function markBreakpointRows(script) {
  for (const pre of [codeOriginal, codeRecovered]) pre.querySelectorAll("tr.code-row.bp-line").forEach((r) => r.classList.remove("bp-line"));
  if (script && script === activeScript && userBreakpoints.length) {
    const d = runtimeOf(script);
    const starts = lineStartOffsets(script.source);
    const offs = userBreakpoints.map((b) => bpOffset(script, b, d, starts)).filter((o) => o >= 0);
    for (const pre of [codeOriginal, codeRecovered]) {
      const origins = paneOrigins(pre, script);
      if (!origins) continue;
      for (const off of offs) {
        const ln = lineForOffset(origins, off);
        if (ln >= 0) paneRow(pre, ln)?.classList.add("bp-line");
      }
    }
  }
  refreshGutterMarks(codeOriginal);
  refreshGutterMarks(codeRecovered);
}
function cdpPosOf(sc, off, d) {
  const starts = lineStartOffsets(sc.source);
  const line = lineForOffset(starts, off);
  if (line < 0) return null;
  const col = off - starts[line];
  return { lineNumber: line + (d?.startLine ?? sc.startLine ?? 0), columnNumber: line === 0 ? col + (d?.startColumn ?? sc.startColumn ?? 0) : col };
}
function openLineInSources(pre, ln) {
  const sc = activeScript;
  if (!pre || !sc || ln < 0 || !sc.url) return;
  const off = paneLineOffset(pre, sc, ln);
  const pos2 = off >= 0 ? cdpPosOf(sc, off, runtimeOf(sc)) : null;
  if (!pos2) return;
  chrome.devtools.panels.openResource(sc.url, pos2.lineNumber, pos2.columnNumber, () => setStatus("已在「源代码」面板打开 " + shortUrl(sc.url) + " 第 " + (pos2.lineNumber + 1) + " 行：点行号上的蓝色标记放开断点（Ctrl+F8 停用全部断点）。那里下的断点属于 DevTools 自己，插件放不开"));
}
async function setBreakpointAtLine(pre, ln) {
  const sc = activeScript;
  if (!pre || !sc || ln < 0) return;
  const off = paneLineOffset(pre, sc, ln);
  if (off < 0) {
    setStatus("这一行没有对应的原文位置（例如插件加的注释），换一行下断点");
    return;
  }
  if (rtStatus !== "connected") {
    setStatus("调试器没有连接：先连接调试器再下断点");
    return;
  }
  const d = runtimeOf(sc);
  const pos2 = cdpPosOf(sc, off, d);
  if (!pos2) return;
  const { lineNumber, columnNumber } = pos2;
  const byUrl = !!sc.url && /^(https?|file):/i.test(sc.url);
  if (!byUrl && !d) {
    setStatus("这个脚本不在当前页面里（刷新前的旧文件或历史记录），下不了断点");
    return;
  }
  const target = byUrl ? { url: sc.url } : d.hash ? { scriptHash: d.hash } : { scriptId: d.scriptId };
  const r = await bpRequest({ type: "debugger-set-breakpoint", ...target, lineNumber, columnNumber });
  const where = (sc.url ? shortUrl(sc.url) : "动态脚本") + " 第 " + (ln + 1) + " 行";
  if (!r.ok || !r.data?.breakpointId) {
    const why = String(r.error ?? "没有返回断点编号");
    setStatus(/already exists/i.test(why) ? "这一处已经有插件下的断点了" : "下断点失败：" + why);
    if (!/already exists/i.test(why)) rtLog("warn", "下断点失败（" + where + "）：" + why);
    return;
  }
  const loc = r.data.location && (!d || r.data.location.scriptId === d.scriptId) ? r.data.location : null;
  userBreakpoints.push({ id: String(r.data.breakpointId), url: byUrl ? sc.url : "", scriptHash: !byUrl && d?.hash ? d.hash : "", scriptId: d?.scriptId ?? "", lineNumber: loc ? loc.lineNumber : lineNumber, columnNumber: loc ? loc.columnNumber : columnNumber });
  markBreakpointRows(activeScript);
  setStatus("已下断点：" + where + "。页面运行到这里会暂停，插件自动分析这一处（这个断点在「源代码」的断点列表里看不到，右键行号放开）");
  rtLog("info", "已下断点：" + where + (byUrl ? "（按地址，刷新页面后仍有效）" : "（按脚本内容）"));
}
async function removeBreakpointsAtLine(pre, ln) {
  const sc = activeScript;
  if (!pre || !sc || ln < 0) return;
  const list2 = bpsOnPaneLine(pre, sc, ln);
  if (!list2.length) return;
  const wasHit = rtIsPaused && list2.some((b) => rtHitBreakpoints.includes(b.id));
  pauseLog("remove-bp: start n=" + list2.length + " wasHit=" + wasHit);
  for (const b of list2) {
    const r = await bpRequest({ type: "debugger-remove-breakpoint", breakpointId: b.id });
    const i = userBreakpoints.indexOf(b);
    if (i >= 0) userBreakpoints.splice(i, 1);
    if (!r.ok) rtLog("warn", "放开断点时后台报错（断点可能已经不在了）：" + r.error);
  }
  pauseLog("remove-bp: removed");
  markBreakpointRows(activeScript);
  const where = (sc.url ? shortUrl(sc.url) : "动态脚本") + " 第 " + (ln + 1) + " 行的断点";
  if (wasHit && rtIsPaused && rtPort) {
    rtPort.postMessage({ type: "debugger-resume", tabId: inspectedTabId });
    setStatus("已放开 " + where + "，页面继续执行");
  } else setStatus("已放开 " + where);
}
ctxBpSet.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  void setBreakpointAtLine(ctxPane, ctxBpLine);
});
ctxBpRemove.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  if (ctxBpRemoveMode === "sources") openLineInSources(ctxPane, ctxBpLine);
  else void removeBreakpointsAtLine(ctxPane, ctxBpLine);
});
contextMenu.addEventListener("mousedown", (e) => e.preventDefault());
document.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") contextMenu.classList.remove("visible");
});
function strippedFind(source, ws, we, text, near) {
  const want = text.replace(/\s+/g, "");
  if (!want) return -1;
  const idx = [];
  let stripped = "";
  const end = Math.min(source.length, we);
  for (let i = Math.max(0, ws); i < end; i++) {
    const c = source.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    stripped += source[i];
    idx.push(i);
  }
  let best = -1;
  let bestD = Infinity;
  for (let p = stripped.indexOf(want); p >= 0; p = stripped.indexOf(want, p + 1)) {
    const d = Math.abs(idx[p] - near);
    if (d < bestD) {
      bestD = d;
      best = idx[p];
    }
  }
  return best;
}
function selectionToOriginal(pre) {
  const sc = activeScript;
  if (!sc) return null;
  const sel = paneSelection(pre);
  if (!sel || !sel.text.trim()) return null;
  const origins = sel.origins;
  if (!Array.isArray(origins)) return null;
  const lead = sel.text.length - sel.text.trimStart().length;
  if (pre === codeOriginal && sel.code === sc.source) {
    const o = (origins[sel.from.line] ?? -1) + sel.from.col;
    return o >= 0 ? { sc, offset: o + lead, exact: true } : null;
  }
  let i = sel.from.line;
  while (i >= 0 && !(origins[i] >= 0)) i--;
  if (i < 0) return null;
  let j = sel.to.line + 1;
  while (j < origins.length && !(origins[j] >= 0)) j++;
  const ws = origins[i];
  const we = Math.min(Math.max(j < origins.length ? origins[j] : sc.source.length, ws + 1), ws + 2e5);
  const near = pre === codeOriginal && i === sel.from.line ? ws + sel.fromLineText.slice(0, sel.from.col).replace(/\s+/g, "").length : ws;
  const hit = strippedFind(sc.source, ws, we, sel.text, near);
  return hit >= 0 ? { sc, offset: hit, exact: true } : { sc, offset: near, exact: false };
}
function selectionOriginalRange(pre) {
  const sc = activeScript;
  if (!sc) return null;
  const sel = paneSelection(pre);
  if (!sel || !sel.text.trim()) return null;
  const lead = sel.text.length - sel.text.trimStart().length;
  const trail = sel.text.length - sel.text.trimEnd().length;
  const fs0 = sel.fromOffset + lead;
  const fe0 = sel.toOffset - trail;
  if (pre === codeOriginal && sel.code === sc.source) return { sc, s: fs0, e: fe0, exact: true };
  const pm = pre === codeOriginal ? formattedPosOf.get(sc) : restoredPosOf.get(sc);
  const current = pre === codeOriginal ? sel.code === sc._formatted : sel.code === sc.recovered;
  if (pm && current) {
    const r = mapRange(pm, "gen-to-input", fs0, fe0, sc.source, pre === codeRecovered ? decodedExtendOf(sc) : void 0);
    if (r) return { sc, s: r.start, e: r.end, exact: r.exact };
  }
  const o = selectionToOriginal(pre);
  return o ? { sc, s: o.offset, e: o.offset + Math.max(1, fe0 - fs0), exact: false } : null;
}
function originalRangeInPane(to, sc, s, e) {
  const code = paneCodeText(to);
  if (code === null) return null;
  if (to === codeOriginal && code === sc.source) return { start: s, end: e, exact: true };
  const pm = to === codeOriginal ? formattedPosOf.get(sc) : restoredPosOf.get(sc);
  const current = to === codeOriginal ? code === sc._formatted : code === sc.recovered;
  if (!pm || !current) return null;
  return mapRange(pm, "input-to-gen", s, e, code);
}
const LOCATE_HL = "ob-locate";
let locatePane = null;
function markLocate(pre, start, end) {
  const reg = globalThis.CSS?.highlights;
  const HighlightCtor = globalThis.Highlight;
  const ranges = paneRanges(pre, start, end);
  if (!ranges.length) return false;
  if (reg && HighlightCtor) {
    reg.set(LOCATE_HL, new HighlightCtor(...ranges.map((r) => new StaticRange({ startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset }))));
    locatePane = pre;
  }
  const rect = ranges[0].getBoundingClientRect();
  const pr = pre.getBoundingClientRect();
  const gutter = pre.querySelector("td.line-num")?.getBoundingClientRect().width ?? 0;
  const left = pr.left + gutter;
  if (rect.width > 0 && (rect.left < left || rect.right > pr.left + pre.clientWidth)) {
    pre.scrollLeft += rect.left + rect.width / 2 - (left + (pre.clientWidth - gutter) / 2);
  }
  return true;
}
function clearLocate(pre) {
  if (pre && locatePane !== pre) return;
  globalThis.CSS?.highlights?.delete(LOCATE_HL);
  locatePane = null;
}
function openInSources(sc, offset, exact) {
  const starts = lineStartOffsets(sc.source);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  const line = lo;
  const col = Math.max(0, offset - starts[lo]);
  const sl = sc.startLine ?? 0;
  const scol = sc.startColumn ?? 0;
  const docLine = sl + line;
  const docCol = line === 0 ? scol + col : col;
  if (!sc.url) {
    setStatus("这段代码是动态执行的（没有 URL），「源代码」面板里没有对应的文件");
    rtLog("info", "定位到源代码：这段脚本没有 URL（eval 等动态执行的代码），打不开");
    return;
  }
  chrome.devtools.panels.openResource(sc.url, docLine, docCol, () => {
    const where = shortUrl(sc.url) + ":" + (docLine + 1) + ":" + (docCol + 1);
    setStatus("已在「源代码」面板定位到 " + where + (exact ? "" : "（这一行对应的位置）"));
    rtLog("info", "定位到源代码：" + where + (exact ? "" : "（右栏这段解码或改过名，按这一行对应的原文位置定位）"));
  });
}
ctxLocate.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  const pre = ctxPane;
  if (!pre) return;
  const r = selectionOriginalRange(pre);
  if (!r) {
    setStatus("没能把选中的位置对应到原文");
    return;
  }
  openInSources(r.sc, r.s, r.exact);
});
async function ensurePaneVisible(pre) {
  const panels = document.getElementById("code-panels");
  if (!panels || pre.clientHeight > 0) return;
  const id = pre === codeOriginal ? "original" : "recovered";
  if (panels.dataset.layout === "tabs") document.querySelector(`.ed-tab[data-target='${id}']`)?.click();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}
async function locateInOtherPane(from) {
  const r = selectionOriginalRange(from);
  if (!r) {
    setStatus("没能把选中的位置对应到原文");
    return;
  }
  const sc = r.sc;
  const to = from === codeOriginal ? codeRecovered : codeOriginal;
  const toName = to === codeRecovered ? "还原后代码" : "原始代码";
  if (to === codeRecovered && typeof sc.recovered !== "string") {
    setStatus("还没有还原后的代码：先点「还原」或在断点处自动解码");
    return;
  }
  await ensurePaneVisible(to);
  const range2 = originalRangeInPane(to, r.sc, r.s, r.e);
  let line = range2 ? paneLineAt(to, range2.start) : -1;
  if (line < 0) line = to === codeRecovered ? lineForOffset(sc._recoveredOrigins, r.s) : sc._formatted ? lineForOffset(sc._formattedOrigins, r.s) : lineForOffset(lineStartOffsets(sc.source), r.s);
  if (line < 0 || !flashRow(to, line, true)) {
    setStatus("没能在" + toName + "里找到对应的行");
    return;
  }
  clearLocate();
  const marked = !!range2 && markLocate(to, range2.start, range2.end);
  setStatus("已在" + toName + "定位到第 " + (line + 1) + " 行" + (marked ? r.exact && range2.exact ? "，对应的代码已高亮" : "，高亮的是包含它的那一段" : "（按这一行对应的原文位置）"));
}
ctxToRecovered.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  if (ctxPane === codeOriginal && !ctxToRecovered.classList.contains("disabled")) void locateInOtherPane(codeOriginal);
});
ctxToOriginal.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  if (ctxPane === codeRecovered) void locateInOtherPane(codeRecovered);
});
ctxExport.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  if (ctxPane !== codeRecovered) return;
  const sel = paneSelection(codeRecovered);
  const sc = activeScript;
  if (!sel || !sc || sel.code !== sc.recovered) {
    setStatus("右栏的代码已经变了，请重新选中");
    return;
  }
  void exportFunctionAt(sc, sel.fromOffset + (sel.text.length - sel.text.trimStart().length));
});
const exportDialog = document.getElementById("export-dialog");
const exportTitle = document.getElementById("export-title");
const exportStatus = document.getElementById("export-status");
const exportCode = document.getElementById("export-code");
let exportFile = null;
let exportSeq = 0;
function showExport(title, lines, file) {
  exportTitle.textContent = title;
  exportStatus.replaceChildren(...lines.map((l) => {
    const d = document.createElement("div");
    d.className = l.kind;
    d.textContent = l.text;
    return d;
  }));
  exportFile = file;
  exportCode.textContent = file ? file.text : "";
  document.getElementById("export-copy").disabled = !file;
  document.getElementById("export-download").disabled = !file;
  exportDialog.hidden = false;
}
document.getElementById("export-close").addEventListener("click", () => {
  exportDialog.hidden = true;
  exportSeq++;
});
exportDialog.addEventListener("mousedown", (e) => {
  if (e.target === exportDialog) {
    exportDialog.hidden = true;
    exportSeq++;
  }
});
document.getElementById("export-copy").addEventListener("click", () => {
  if (!exportFile) return;
  void navigator.clipboard.writeText(exportFile.text).then(() => setStatus("已复制导出的文件"), () => {
    const r = document.createRange();
    r.selectNodeContents(exportCode);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    document.execCommand("copy");
    setStatus("已复制导出的文件");
  });
});
document.getElementById("export-download").addEventListener("click", () => {
  if (!exportFile) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([exportFile.text], { type: "text/javascript" }));
  a.download = exportFile.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1e3);
});
function describeExternal(x) {
  return x.uses.length && x.uses[0] !== x.name ? x.name + "（" + x.uses.join("、") + "）" : x.name;
}
async function exportValuesFor(sc, plan, known) {
  const pm = restoredPosOf.get(sc);
  const fnR = pm ? mapRange(pm, "gen-to-input", plan.target.start, plan.target.end, sc.source) : null;
  const origOf = (x) => {
    if (x.kind === "global" || !pm || x.declStart < 0) return x.name;
    const r = mapRange(pm, "gen-to-input", x.declStart, x.declStart + 1, sc.source);
    const m = r ? /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(sc.source.slice(r.start, r.start + 200)) : null;
    return m ? m[0] : x.name;
  };
  const reads = plan.externals.map((x) => ({ x, orig: origOf(x) }));
  const probe = fnR && manualPanel ? await manualPanel.exportProbe({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fnR.start, fnR.end, reads.map((r) => ({ name: r.orig, kind: r.x.kind })), known) : null;
  const values = {};
  const reasons = /* @__PURE__ */ new Map();
  for (const r of reads) {
    const v = probe?.values[r.orig];
    if (v && "json" in v) values[r.x.name] = v.json;
    else if (v) reasons.set(r.x.name, v.reason);
  }
  return { fnR, probe, values, reasons };
}
async function exportFunctionAt(sc, offset, known) {
  const seq = ++exportSeq;
  const code = sc.recovered;
  const plan = planFunctionExport(code, offset);
  if (!plan.ok) {
    showExport("导出函数", [{ kind: "bad", text: plan.message }], null);
    return;
  }
  const title = "导出 " + plan.target.label;
  showExport(title, [{ kind: "info", text: "正在切出代码、读取断点时的值…" }], null);
  const { fnR, probe, values, reasons } = await exportValuesFor(sc, plan, known);
  if (seq !== exportSeq) return;
  const cases = probe && probe.args !== null ? [{ args: probe.args, ...probe.expected !== null ? { expected: probe.expected } : {} }] : [];
  const line = fnR ? sc.source.slice(0, fnR.start).split("\n").length : 0;
  const text = buildExportFile(plan, values, cases, sc.url + (line ? " 第 " + line + " 行" : ""));
  const file = { name: exportFileName(plan), text };
  const lines = [];
  const deps = plan.pieces.filter((p) => p.name !== plan.target.label && p.name !== plan.target.methodKey).map((p) => p.name);
  lines.push({ kind: "info", text: "切出 " + plan.pieces.length + " 段代码" + (deps.length ? "（依赖：" + deps.slice(0, 12).join("、") + (deps.length > 12 ? " 等" : "") + "）" : "") + (plan.renamed.length ? "；同名改名：" + plan.renamed.map((r) => r.from + " → " + r.to).join("、") : "") });
  const got = plan.externals.filter((x) => x.name in values);
  if (got.length) lines.push({ kind: "info", text: "断点时页面里的值写进了文件：" + got.map((x) => x.name).join("、") });
  const missing = missingExternals(plan, values);
  if (missing.length) lines.push({ kind: "warn", text: "缺页面环境，导出的代码还不能单独运行：" + missing.map((x) => describeExternal(x) + (reasons.has(x.name) ? "——" + reasons.get(x.name) : "")).join("；") });
  if (!fnR) lines.push({ kind: "warn", text: "右栏这段对不回原文，没法在页面里读值核对" });
  else if (!probe) lines.push({ kind: "warn", text: "没有暂停：在这个函数里下断点，停下后再导出，插件会读这次调用的输入、在页面里算出结果来核对" });
  else {
    if (probe.argsError) lines.push({ kind: "warn", text: probe.argsError });
    if (probe.expectedError) lines.push({ kind: "warn", text: probe.expectedError });
  }
  if (probe && probe.args !== null && probe.expected !== null) {
    try {
      const res = await callSandbox("export-run", { code: buildExportCheck(plan, values, [probe.args]) });
      if (seq !== exportSeq) return;
      const r0 = Array.isArray(res) ? res[0] : null;
      if (!r0) lines.push({ kind: "bad", text: "沙箱没有返回结果" });
      else if (!r0.ok) lines.push({ kind: "bad", text: "❌ 导出的代码在沙箱里报错：" + String(r0.error).slice(0, 200) + (missing.length ? "（缺的页面环境见上）" : "") });
      else if ((r0.value ?? "undefined") === probe.expected && known?.source === "sandbox") lines.push({ kind: "warn", text: "这组输入输出是沙箱算的（页面里只读调用解密函数被 V8 拒绝，例如用了 atob），不是页面算的：这里只说明导出的文件能单独算出同样的结果。在处理返回的地方下断点，断点时的变量与这段明文一致时，才算与页面核对过" });
      else if ((r0.value ?? "undefined") === probe.expected && known?.source === "pause") lines.push({ kind: "ok", text: "✅ 核对通过：" + (known.note ?? "断点时的变量") + "（页面算出的明文）与导出的代码在沙箱里算出的结果一致" });
      else if ((r0.value ?? "undefined") === probe.expected) lines.push({ kind: "ok", text: "✅ 核对通过：" + (probe.frame ?? "") + " 这次调用的输入，导出的代码在沙箱里算出的结果与页面一致" });
      else lines.push({ kind: "bad", text: "❌ 结果不一致：页面 " + probe.expected.slice(0, 120) + "，导出的代码 " + String(r0.value).slice(0, 120) });
    } catch (e) {
      lines.push({ kind: "bad", text: "沙箱运行失败：" + String(e?.message ?? e) });
    }
  }
  showExport(title, lines, file);
  rtLog("info", title + "：" + lines.map((l) => l.text).join(" / "));
}
ctxCopy.addEventListener("click", () => {
  contextMenu.classList.remove("visible");
  document.execCommand("copy");
});
const rtTabIdEl = document.getElementById("rt-tab-id");
const rtDebuggerEl = document.getElementById("rt-debugger-status");
const rtRuntimeEl = document.getElementById("rt-runtime-status");
const rtPauseEl = document.getElementById("rt-pause-status");
const rtScriptIdEl = document.getElementById("rt-script-id");
const rtFunctionEl = document.getElementById("rt-function-name");
const rtLocationEl = document.getElementById("rt-location");
const rtLogEl = document.getElementById("runtime-log");
const btnRtConnect = document.getElementById("btn-rt-connect");
const btnRtDisconnect = document.getElementById("btn-rt-disconnect");
const btnRtResume = document.getElementById("btn-rt-resume");
const btnRtClear = document.getElementById("btn-rt-clear");
const inspectedWindow = chrome.devtools.inspectedWindow;
const inspectedTabId = inspectedWindow.tabId;
let rtPort = null;
let vmPanel = null;
let wasmPanel = null;
let rtStatus = "disconnected";
let rtIsPaused = false;
let rtHitBreakpoints = [];
let connectWanted = false;
let connectAcked = false;
let connectTimer = null;
rtTabIdEl.textContent = String(inspectedTabId);
connectPort();
function connectPort() {
  if (rtPort) {
    try {
      rtPort.disconnect();
    } catch {
    }
    rtPort = null;
  }
  rtPort = chrome.runtime.connect({ name: `ob-recover-panel-${inspectedTabId}` });
  rtPort.onMessage.addListener((msg) => {
    if (msg.type === "debugger-event") {
      handleDebuggerEvent(msg);
    } else if (msg.type === "breakpoint-response") {
      bpPending.get(Number(msg.requestId))?.({ ok: !!msg.ok, data: msg.data, error: msg.error });
    } else if (msg.type === "pong") ;
    else if (typeof msg.type === "string" && (msg.type.startsWith("manual-capture-") || msg.type.startsWith("network-")) && msg.type.endsWith("-response")) {
      manualPanel?.handleResponse(msg);
    } else if (typeof msg.type === "string" && msg.type.startsWith("vm-trace-") && msg.type.endsWith("-response")) {
      vmPanel?.handleResponse(msg);
    } else if (msg.type === "call-record-start-response" || msg.type === "call-record-add-response") {
      onCallRecordResponse(msg);
    } else if (msg.type === "get-source-response" && typeof msg.id === "number") {
      onScriptSourceResponse(msg);
    }
  });
  const port = rtPort;
  rtPort.onDisconnect.addListener(() => {
    if (rtPort !== port) return;
    rtPort = null;
    if (callRec.active) {
      callRec.active = false;
      callRec.note = "记录已停止（后台断开了）";
      updateCallRecBar();
    }
    rtLog("warn", "Background 已断开，正在重连...");
    setTimeout(connectPort, connectWanted ? 50 : 1e3);
  });
  rtPort.postMessage({ type: "debugger-get-status", tabId: inspectedTabId });
  if (connectWanted) rtPort.postMessage({ type: "debugger-connect", tabId: inspectedTabId });
}
function sendConnect() {
  if (!rtPort) {
    connectPort();
    return;
  }
  try {
    rtPort.postMessage({ type: "debugger-connect", tabId: inspectedTabId });
  } catch {
    rtPort = null;
    connectPort();
  }
}
function requestConnect() {
  if (rtStatus === "connected") return;
  connectWanted = true;
  connectAcked = false;
  rtStatus = "connecting";
  updateRtStatusUI();
  rtLog("info", `正在连接 tab ${inspectedTabId}...`);
  sendConnect();
  if (connectTimer !== null) clearTimeout(connectTimer);
  let tries = 0;
  let toldBusy = false;
  const check = () => {
    connectTimer = null;
    if (!connectWanted) return;
    if (connectAcked) {
      if (!toldBusy) {
        toldBusy = true;
        rtLog("warn", "已发出连接，页面还没有答复：页面可能正忙（在执行很长的脚本）。连上后这里会显示「已连接」");
      }
      connectTimer = window.setTimeout(check, 5e3);
      return;
    }
    if (tries < 3) {
      tries++;
      rtLog("warn", `后台还没有答复，再发一次连接请求（第 ${tries} 次）`);
      sendConnect();
      connectTimer = window.setTimeout(check, 3e3);
      return;
    }
    connectWanted = false;
    rtStatus = "error";
    updateRtStatusUI();
    rtLog("error", "连接没有成功：后台一直没有答复。请再点一次「连接」；还不行就关掉 DevTools 重新打开");
    setStatus("连接没有成功：后台没有答复，请再点一次「连接」");
  };
  connectTimer = window.setTimeout(check, 3e3);
}
setInterval(() => {
  try {
    rtPort?.postMessage({ type: "ping" });
  } catch {
  }
}, 2e4);
window.addEventListener("unload", () => {
  analysisClient.dispose();
});
function handleDebuggerEvent(msg) {
  const ev = msg.event;
  switch (ev.kind) {
    case "status-changed": {
      if (connectWanted) {
        if (ev.status === "disconnected" && !ev.error) break;
        connectAcked = true;
        if (ev.status !== "connecting") {
          connectWanted = false;
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
        }
      }
      rtStatus = ev.status;
      ev.status === "connected";
      if (ev.status !== "connected" && userBreakpoints.length) {
        userBreakpoints.length = 0;
        markBreakpointRows(activeScript);
      }
      if (ev.status === "connected") sendSkipDebuggerSetting();
      updateRtStatusUI();
      if (ev.error) rtLog("error", `状态: ${ev.status} — ${ev.error}`);
      else rtLog("info", `状态: ${ev.status}`);
      break;
    }
    case "paused": {
      rtIsPaused = true;
      rtHitBreakpoints = Array.isArray(ev.info?.hitBreakpoints) ? ev.info.hitBreakpoints : [];
      rtPausedScriptId = ev.info?.callFrames?.[0]?.location?.scriptId ?? null;
      if (Array.isArray(ev.info?.callFrames)) {
        pauseTrail.push({ time: Date.now(), frames: ev.info.callFrames.slice(0, 16).map((f) => ({ scriptId: String(f.location?.scriptId ?? ""), lineNumber: f.location?.lineNumber ?? 0, columnNumber: f.location?.columnNumber ?? 0 })) });
        if (pauseTrail.length > 300) pauseTrail.splice(0, pauseTrail.length - 300);
      }
      pauseLog("event: paused");
      pauseSeq++;
      updateRtPauseUI(ev.info);
      {
        const top = ev.info?.callFrames?.[0];
        if (top?.location?.scriptId) revealPause({ scriptId: String(top.location.scriptId), location: { lineNumber: top.location.lineNumber ?? 0, columnNumber: top.location.columnNumber ?? 0 } }, true);
      }
      manualPanel?.onPaused(ev.info);
      selEvalPauseChanged();
      break;
    }
    case "resumed": {
      pauseLog("event: resumed");
      rtIsPaused = false;
      rtHitBreakpoints = [];
      rtPausedScriptId = null;
      rtPauseEl.textContent = "运行中";
      rtPauseEl.className = "rt-value rt-badge running";
      rtScriptIdEl.textContent = "—";
      rtFunctionEl.textContent = "—";
      rtLocationEl.textContent = "—";
      btnRtResume.disabled = true;
      btnRtResume.hidden = true;
      updateRtStatusUI();
      rtLog("event", "▶ 执行已恢复");
      manualPanel?.onResumed();
      selEvalPauseChanged();
      break;
    }
    case "script-parsed": {
      const url = ev.info.url ? ev.info.url.split("/").pop() || ev.info.url : "(inline)";
      rtLog("event", `脚本已解析: [${ev.info.scriptId}] ${url}`);
      break;
    }
    case "context-created": {
      rtRuntimeEl.textContent = "已启用";
      rtRuntimeEl.className = "rt-value rt-badge enabled";
      rtLog("event", `执行上下文已创建: ${ev.context?.origin || ""}`);
      break;
    }
    case "log": {
      rtLog(ev.level, ev.message);
      break;
    }
    case "antidebug-anonymous": {
      rtLog("warn", "页面在用 Function / eval 生成的匿名脚本执行 debugger（反调试）。插件每次停一下立刻继续，定时出现的会按内容设为不再暂停；要完全不停，请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」");
      const banner = document.getElementById("antidebug-banner");
      if (banner && !antidebugBannerClosed) banner.hidden = false;
      break;
    }
    case "antidebug-hold": {
      const hold = document.getElementById("antidebug-hold");
      const cnt = document.getElementById("antidebug-hold-count");
      if (cnt) cnt.textContent = ev.seconds + " 秒内 " + ev.count + " 次" + (ev.recursion ? "，是递归生成的" : "");
      if (hold) hold.hidden = false;
      const banner = document.getElementById("antidebug-banner");
      if (banner) banner.hidden = true;
      break;
    }
    case "antidebug-released": {
      const hold = document.getElementById("antidebug-hold");
      if (hold) hold.hidden = true;
      break;
    }
    case "antidebug-storm": {
      rtLog("warn", `页面在 ${ev.seconds} 秒内 ${ev.count} 次执行匿名脚本里的 debugger（反调试）。请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」，然后刷新页面`);
      const banner = document.getElementById("antidebug-banner");
      if (banner) banner.hidden = false;
      break;
    }
    case "script-discovered": {
      handleScriptDiscovered(ev.script);
      break;
    }
    case "network-request": {
      onNetworkRequest(ev.request);
      break;
    }
    case "network-request-extra": {
      onRequestCookies(ev.requestId, ev.cookies, ev.httpOnly);
      break;
    }
    case "network-response": {
      const r = requests.find((x) => x.requestId === ev.requestId);
      if (r) {
        const was = reqCatOf(r);
        r.status = ev.status;
        r.mimeType = ev.mimeType;
        if (reqCatOf(r) !== was) {
          reqRowOf.delete(r);
          scheduleRequests();
        }
      }
      break;
    }
    case "network-set-cookie": {
      onSetCookie(ev);
      break;
    }
    case "page-reset": {
      handlePageReset(ev.reason);
      break;
    }
    case "manual-capture": {
      manualPanel?.onRecord(ev.record);
      break;
    }
    // 2026-12-04 路线第 6 项：虚拟机记录
    case "vm-trace-rows":
    case "vm-trace-need-reader":
    case "vm-trace-stopped": {
      vmPanel?.onEvent(ev);
      break;
    }
    // 2026-12-05 记录加密调用
    case "call-record-rows":
    case "call-record-found":
    case "call-record-muted":
    case "call-record-stopped": {
      onCallRecordEvent(ev);
      break;
    }
    // 2026-12-04 路线第 7 项：页面编译了一个 WASM 模块
    case "wasm-module": {
      void wasmPanel?.onModule(ev);
      break;
    }
  }
}
function updateRtStatusUI() {
  const labels = {
    disconnected: "未连接",
    connecting: "连接中...",
    connected: "已连接",
    error: "错误"
  };
  rtDebuggerEl.textContent = labels[rtStatus] || rtStatus;
  rtDebuggerEl.className = `rt-value rt-badge ${rtStatus}`;
  const isConnected = rtStatus === "connected";
  btnRtConnect.disabled = isConnected || rtStatus === "connecting";
  btnRtDisconnect.disabled = !isConnected;
  btnRtConnect.hidden = isConnected;
  btnRtDisconnect.hidden = !isConnected;
  if (isConnected) {
    rtRuntimeEl.textContent = "已启用";
    rtRuntimeEl.className = "rt-value rt-badge enabled";
  } else {
    rtRuntimeEl.textContent = "—";
    rtRuntimeEl.className = "rt-value rt-badge";
    rtIsPaused = false;
    manualPanel?.onResumed();
    rtPauseEl.textContent = "—";
    rtPauseEl.className = "rt-value rt-badge";
    btnRtResume.disabled = true;
    btnRtResume.hidden = true;
  }
  renderRtPill();
}
function renderRtPill() {
  const pill = document.getElementById("btn-rt-details");
  if (!pill) return;
  const paused = rtStatus === "connected" && rtIsPaused;
  pill.dataset.state = paused ? "paused" : rtStatus;
  if (paused) {
    rtDebuggerEl.textContent = "已暂停";
    rtDebuggerEl.className = "rt-value rt-badge paused";
  }
  pill.title = (paused ? rtPauseEl.textContent : rtDebuggerEl.textContent) + "（点击展开详情：Script ID / 函数 / 位置 / 日志）";
}
function updateRtPauseUI(info) {
  rtPauseEl.textContent = `已暂停 (${info.reason})`;
  rtPauseEl.className = "rt-value rt-badge paused";
  const topFrame = info.callFrames[0];
  if (topFrame) {
    rtScriptIdEl.textContent = topFrame.location.scriptId || "—";
    rtFunctionEl.textContent = topFrame.functionName || "(anonymous)";
    rtLocationEl.textContent = `L${topFrame.location.lineNumber + 1}:C${topFrame.location.columnNumber}`;
  }
  btnRtResume.disabled = false;
  btnRtResume.hidden = false;
  renderRtPill();
  rtLog("paused", `⏸ 已暂停 (${info.reason})`);
  info.callFrames.forEach((cf, i) => {
    const fn = cf.functionName || "(anonymous)";
    const loc = `L${cf.location.lineNumber + 1}:C${cf.location.columnNumber}`;
    const url = cf.url ? cf.url.split("/").pop() || cf.url : `script:${cf.location.scriptId}`;
    rtLog("info", `  ${i === 0 ? "▶" : " "} ${fn} @ ${url} ${loc}`);
  });
}
btnRtConnect.addEventListener("click", () => requestConnect());
{
  const early = window.__obEarly;
  if (early) {
    early.ready = true;
    setTimeout(() => {
      if (early.connect) {
        early.connect = false;
        requestConnect();
      }
    }, 0);
  }
}
btnRtDisconnect.addEventListener("click", () => {
  if (!rtPort) return;
  rtPort.postMessage({ type: "debugger-disconnect", tabId: inspectedTabId });
});
btnRtResume.addEventListener("click", () => {
  if (!rtPort || !rtIsPaused) return;
  rtPort.postMessage({ type: "debugger-resume", tabId: inspectedTabId });
});
btnRtClear.addEventListener("click", () => {
  rtLogEl.innerHTML = "";
});
function rtLog(level, message) {
  const now = /* @__PURE__ */ new Date();
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
  const entry = document.createElement("div");
  entry.className = `rt-log-entry ${level}`;
  entry.innerHTML = `<span class="rt-time">${time}</span><span class="rt-msg">${esc(message)}</span>`;
  rtLogEl.appendChild(entry);
  while (rtLogEl.children.length > 300) {
    rtLogEl.removeChild(rtLogEl.firstChild);
  }
  rtLogEl.scrollTop = rtLogEl.scrollHeight;
}
const decTotalEl = document.getElementById("dec-total");
const decAnalyzedEl = document.getElementById("dec-analyzed");
const decCandidatesEl = document.getElementById("dec-candidates");
const decHighEl = document.getElementById("dec-high");
const decCallsEl = document.getElementById("dec-calls");
const decoderListEl = document.getElementById("decoder-list");
const btnRefreshEl = document.getElementById("btn-refresh-discovery");
btnRefreshEl.addEventListener("click", () => {
  void refreshDecoderDiscovery();
});
function handleScriptDiscovered(script) {
  discoveredScripts.set(script.scriptId, script);
  retiredScriptIds.delete(script.scriptId);
  rtLog("info", `发现脚本 [${script.scriptId}]: ${script.url || "(inline)"}`);
  const existingScript = scripts.find((s) => s.url === script.url && s.source === script.source);
  if (existingScript) {
    existingScript.scriptId = script.scriptId;
    existingScript.startLine = script.startLine;
    existingScript.startColumn = script.startColumn;
  }
  if (!script.source) {
    rtLog("warn", `脚本 ${script.scriptId} 源码为空`);
    scheduleDecoderList();
    return;
  }
  const selected = !!activeScript && activeScript.url === script.url;
  if (!existingScript && scriptResource(script.url) && !script.startLine && !script.startColumn) {
    void navGate.then(() => {
      if (discoveredScripts.get(script.scriptId) !== script || !script.source || scripts.some((s) => s.url === script.url)) return;
      addScript(script.url, script.source, script.scriptId);
    });
  }
  if (!script.url && !selected) {
    const first = anonSourceFirst.get(script.source);
    if (first !== void 0 && first !== script.scriptId && discoveredScripts.has(first)) {
      anonDuplicates++;
      if (anonDuplicates === 1 || anonDuplicates % 100 === 0) rtLog("info", `匿名脚本 ${script.scriptId} 与脚本 ${first} 内容相同，不重复分析（已跳过 ${anonDuplicates} 段；选中或断点停在里面时再分析）`);
      scheduleDecoderList();
      return;
    }
    anonSourceFirst.set(script.source, script.scriptId);
  }
  void analyzeAndMerge(script, false, selected);
}
function prioritizeActiveAnalysis() {
  if (!activeScript) return;
  for (const d of discoveredScripts.values()) if (d.url === activeScript.url && !d.analyzed) bringAnalysisToFront(d.scriptId);
}
async function analyzeAndMerge(script, force, priority = false) {
  const outcome = await analysisClient.analyze(
    { scriptId: script.scriptId, source: script.source, scriptUrl: script.url },
    { force, priority }
  );
  if (discoveredScripts.get(script.scriptId) !== script) return;
  for (let i = allCandidates.length - 1; i >= 0; i--) {
    if (candidateScript.get(allCandidates[i]) === script) allCandidates.splice(i, 1);
  }
  script.analyzed = false;
  if (outcome.kind === "error") {
    script.analysisError = outcome.error;
    if (outcome.error.startsWith(QUEUE_FULL)) {
      overflowWaiting.set(script.scriptId, script);
      rtLog("info", `脚本 ${script.scriptId} 分析队列已满，空出位置后自动分析`);
      scheduleDecoderList();
      return;
    }
    rtLog("error", `脚本 ${script.scriptId} 分析失败: ${outcome.error}`);
    scheduleDecoderList();
    return;
  }
  const result = outcome.result;
  script.discoveryResult = result;
  if (!script.url && Array.isArray(result?.candidates) && result.candidates.some((c) => c.confidence === "high")) ensureDynamicListed(script);
  if (!result.analyzed) {
    script.analyzed = false;
    script.analysisError = result.error ?? "分析失败（未给出原因）";
    rtLog("error", `脚本 ${script.scriptId} 分析失败: ${result.error}`);
    scheduleDecoderList();
    return;
  }
  script.analyzed = true;
  script.analysisError = void 0;
  for (const cand of result.candidates) {
    allCandidates.push(cand);
    candidateScript.set(cand, script);
  }
  rtLog("info", `分析完成: ${result.candidates.length} 个候选解码器`);
  scheduleDecoderList();
  manualPanel?.onScriptAnalyzed(script.scriptId);
  tryDecodeWithoutPause();
}
let decoderDirty = false;
let decoderTimer = null;
const DECODER_LIST_MAX = 200;
function decoderPaneVisible() {
  const dock = document.getElementById("dock");
  const pane = document.querySelector(".dock-pane[data-pane=decoder]");
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === "true";
}
function scheduleDecoderList() {
  decoderDirty = true;
  if (decoderTimer !== null) return;
  decoderTimer = window.setTimeout(() => {
    decoderTimer = null;
    updateDecoderStats();
    if (decoderPaneVisible()) {
      decoderDirty = false;
      renderDecoderList();
    }
  }, 800);
}
{
  const dock = document.getElementById("dock");
  if (dock) new MutationObserver(() => {
    if (decoderDirty && decoderPaneVisible()) {
      decoderDirty = false;
      updateDecoderStats();
      renderDecoderList();
    }
  }).observe(dock, { attributes: true, subtree: true, attributeFilter: ["data-open", "data-pane", "hidden"] });
}
function updateDecoderStats() {
  const analyzed = Array.from(discoveredScripts.values()).filter((s) => s.analyzed).length;
  const high = allCandidates.filter((c) => c.confidence === "high").length;
  const totalCalls = allCandidates.reduce((sum, c) => sum + (c.callSitesTotal ?? c.callSites.length), 0);
  decTotalEl.textContent = String(discoveredScripts.size);
  decAnalyzedEl.textContent = String(analyzed);
  decCandidatesEl.textContent = String(allCandidates.length);
  decHighEl.textContent = String(high);
  decCallsEl.textContent = String(totalCalls);
}
function renderDecoderList() {
  decoderListEl.innerHTML = "";
  if (allCandidates.length === 0) {
    decoderListEl.innerHTML = '<div class="empty-state">未发现候选解码函数</div>';
    return;
  }
  const sorted = [...allCandidates].sort((a, b) => {
    const order = { high: 3, medium: 2, low: 1 };
    return order[b.confidence] - order[a.confidence];
  });
  for (const cand of sorted.slice(0, DECODER_LIST_MAX)) {
    const card = document.createElement("div");
    card.className = "decoder-card";
    const header = document.createElement("div");
    header.className = "decoder-card-header";
    let built = false;
    header.onclick = () => {
      if (!built) {
        card.appendChild(decoderCardBody(cand));
        built = true;
      }
      card.classList.toggle("open");
    };
    const left = document.createElement("div");
    left.className = "decoder-card-left";
    const name = document.createElement("span");
    name.className = "decoder-name";
    name.textContent = cand.name || "(anonymous)";
    const badges = document.createElement("div");
    badges.className = "decoder-badges";
    const confBadge = document.createElement("span");
    confBadge.className = `decoder-badge ${cand.confidence}`;
    confBadge.textContent = cand.confidence;
    const callBadge = document.createElement("span");
    callBadge.className = "decoder-badge";
    callBadge.textContent = `${cand.callCount} calls`;
    callBadge.style.background = "#3a3a5a";
    callBadge.style.color = "#a0a0e0";
    badges.appendChild(confBadge);
    badges.appendChild(callBadge);
    left.appendChild(name);
    left.appendChild(badges);
    const toggle = document.createElement("span");
    toggle.className = "decoder-toggle";
    toggle.textContent = "▶";
    header.appendChild(left);
    header.appendChild(toggle);
    card.appendChild(header);
    decoderListEl.appendChild(card);
  }
  if (sorted.length > DECODER_LIST_MAX) {
    const more = document.createElement("div");
    more.className = "empty-state";
    more.textContent = "只列出可信度最高的 " + DECODER_LIST_MAX + " 个，还有 " + (sorted.length - DECODER_LIST_MAX) + " 个候选没有列出";
    decoderListEl.appendChild(more);
  }
}
function decoderCardBody(cand) {
  const body = document.createElement("div");
  body.className = "decoder-card-body";
  body.innerHTML += `
      <div class="decoder-info-row"><strong>类型:</strong> ${cand.kind}</div>
      <div class="decoder-info-row"><strong>参数:</strong> ${cand.paramCount} (${cand.paramNames.join(", ")})</div>
      <div class="decoder-info-row"><strong>位置:</strong> ${cand.location.startLine}:${cand.location.startColumn}</div>
    `;
  if (cand.evidence.length > 0) {
    const evSection = document.createElement("div");
    evSection.className = "decoder-evidence";
    evSection.innerHTML = '<div class="decoder-evidence-title">识别依据:</div>';
    const evList = document.createElement("ul");
    evList.className = "evidence-list";
    for (const ev of cand.evidence) {
      const li = document.createElement("li");
      li.textContent = ev;
      evList.appendChild(li);
    }
    evSection.appendChild(evList);
    body.appendChild(evSection);
  }
  if (cand.dependencies.length > 0) {
    const depsSection = document.createElement("div");
    depsSection.className = "decoder-deps";
    depsSection.innerHTML = '<div class="decoder-evidence-title">依赖:</div>';
    for (const dep of cand.dependencies) {
      const depItem = document.createElement("div");
      depItem.className = "dep-item";
      depItem.innerHTML = `<code>${dep.name}</code> — ${dep.description}`;
      depsSection.appendChild(depItem);
    }
    body.appendChild(depsSection);
  }
  const callTotal = cand.callSitesTotal ?? cand.callSites.length;
  if (cand.callSites.length > 0) {
    const callsSection = document.createElement("div");
    callsSection.className = "decoder-calls";
    callsSection.innerHTML = `<div class="decoder-evidence-title">调用位置 (${callTotal}):</div>`;
    const limit = Math.min(5, cand.callSites.length);
    for (let i = 0; i < limit; i++) {
      const site = cand.callSites[i];
      const callItem = document.createElement("div");
      callItem.className = "call-item";
      callItem.innerHTML = `${site.location.startLine}:${site.location.startColumn} — <code>${site.callText}</code>`;
      callsSection.appendChild(callItem);
    }
    if (callTotal > limit) {
      callsSection.innerHTML += `<div class="call-item" style="color:#606060">... 还有 ${callTotal - limit} 个</div>`;
    }
    body.appendChild(callsSection);
  }
  return body;
}
async function refreshDecoderDiscovery() {
  allCandidates.length = 0;
  scheduleDecoderList();
  for (const script of discoveredScripts.values()) {
    if (script.source) {
      script.analyzed = false;
      script.analysisError = void 0;
      await analyzeAndMerge(script, true);
    }
  }
  scheduleDecoderList();
  rtLog("info", "已刷新解码器发现列表");
}
const retiredScriptIds = /* @__PURE__ */ new Set();
function currentValidationScripts() {
  const out = [];
  for (const s of discoveredScripts.values()) {
    if (!s.source || retiredScriptIds.has(s.scriptId)) continue;
    out.push({ scriptId: s.scriptId, source: s.source, url: s.url, startLine: s.startLine, startColumn: s.startColumn });
  }
  return out;
}
let manualPanel = null;
function allCaptures() {
  return manualPanel ? manualPanel.getCaptures() : [];
}
const MIN_CONF_KEY = "ob_recover_min_confidence";
const minConfSel = document.getElementById("opt-min-confidence");
let minConfidence = localStorage.getItem(MIN_CONF_KEY) === "medium" ? "medium" : "high";
if (minConfSel) minConfSel.value = minConfidence;
minConfSel?.addEventListener("change", () => {
  minConfidence = minConfSel.value === "medium" ? "medium" : "high";
  localStorage.setItem(MIN_CONF_KEY, minConfidence);
  rtLog("info", "解码函数门槛：" + (minConfidence === "medium" ? "高和中等可信度" : "只用高可信度") + "（下一次断点起生效）");
});
function resolveSelectedRuntimeScript(script) {
  if (!script) return { kind: "none-selected", message: "请先在左侧选择脚本。" };
  const live = Array.from(discoveredScripts.values()).filter((d) => !retiredScriptIds.has(d.scriptId) && d.url === script.url);
  const same2 = live.filter((d) => d.source === script.source);
  if (same2.length === 0) {
    const retired = Array.from(discoveredScripts.values()).some((d) => retiredScriptIds.has(d.scriptId) && d.url === script.url && d.source === script.source);
    return {
      kind: "missing",
      message: retired ? `所选脚本 ${shortUrl(script.url)} 属于刷新前的旧文档，已过期。请等待新文档中的脚本被调试器发现后重新选择。` : live.length > 0 ? `当前文档中 ${shortUrl(script.url)} 的运行时源码与所选内容不一致（同 URL 不同源码）。` : `调试器尚未在当前文档中看到 ${shortUrl(script.url)}。请确认已连接调试器，必要时刷新页面。`
    };
  }
  if (same2.length > 1) {
    return { kind: "ambiguous", message: `当前文档中有 ${same2.length} 个 URL 与源码都相同的脚本（${same2.map((d) => d.scriptId).join("、")}），无法唯一确定。` };
  }
  const runtime = same2[0];
  if (runtime.analysisError) return { kind: "analysis-failed", message: `所选脚本 ${runtime.scriptId} 静态分析失败：${runtime.analysisError}。可点击刷新重新分析。` };
  if (!runtime.analyzed) {
    const t = latestAnalysisTask.get(runtime.scriptId);
    return { kind: "not-analyzed", message: `所选脚本 ${runtime.scriptId} 尚未完成静态分析（${t ? t.status : "未提交"}）。` };
  }
  return { kind: "ok", runtime };
}
function tryDecodeWithoutPause() {
  try {
    if (rtStatus !== "connected") return;
    const r = resolveSelectedRuntimeScript(activeScript);
    if (r.kind === "ok") manualPanel?.decodeWithoutPause(r.runtime.scriptId);
  } catch {
  }
}
function handlePageReset(reason) {
  if (!reason.startsWith("page")) return;
  for (let i = userBreakpoints.length - 1; i >= 0; i--) if (!userBreakpoints[i].url && !userBreakpoints[i].scriptHash) userBreakpoints.splice(i, 1);
  rtLog("warn", "页面已刷新或跳转：刷新前的脚本编号作废，等新文档的脚本重新发现");
  let doc;
  for (let i = requests.length - 1; i >= 0 && !doc; i--) if (requests[i].type === "Document") doc = requests[i];
  clearRequests(doc && Date.now() - doc.time < 3e4 ? doc : void 0);
  cryptoCalls.length = 0;
  nativeCalls.length = 0;
  if (callRec.active) callRec.hooked = "";
  recentValuesKept = null;
  pageDocsKept = null;
  liveHtmlKept = null;
  updateCallRecBar();
  cryptoVectorsBy.clear();
  for (const id of discoveredScripts.keys()) retiredScriptIds.add(id);
  manualPanel?.onPageReset();
  vmPanel?.onPageReset();
  wasmPanel?.onPageReset();
  analysisClient.cancelAll("页面已刷新，分析任务已取消");
  discoveredScripts.clear();
  overflowWaiting.clear();
  anonSourceFirst.clear();
  anonDuplicates = 0;
  allCandidates.length = 0;
  scheduleDecoderList();
}
function liveScriptOf(sc) {
  if (rtStatus !== "connected") return { d: null, why: "先连接调试器" };
  const live = [...discoveredScripts.values()].filter((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  if (live.length === 1) return { d: live[0], why: "" };
  return { d: null, why: live.length ? "当前文档里有 " + live.length + " 个 URL 与源码都相同的脚本，无法确定是哪一个" : "调试器还没在当前文档里看到这个脚本（必要时刷新页面）" };
}
vmPanel = initVmPanel({
  tabId: inspectedTabId,
  getPort: () => rtPort,
  selected: () => {
    const sc = activeScript;
    if (!sc) return null;
    const { d, why } = liveScriptOf(sc);
    return { name: shortUrl(sc.url), runtimeId: d ? d.scriptId : null, why, interpreters: sc._interpreters ?? [], startLine: d?.startLine ?? 0, startColumn: d?.startColumn ?? 0, noView: typeof sc.recovered !== "string" };
  },
  reader: (req) => {
    const ds = discoveredScripts.get(req.scriptId);
    if (!ds || typeof ds.source !== "string") return { error: "面板没有这个脚本的源码（脚本 " + req.scriptId + "）" };
    const sl = ds.startLine ?? 0, scol = ds.startColumn ?? 0;
    const line = req.lineNumber - sl;
    const col = line === 0 ? req.columnNumber - scol : req.columnNumber;
    const starts = lineStartOffsets(ds.source);
    if (line < 0 || line >= starts.length || col < 0) return { error: "位置不在这个脚本里" };
    const { ast } = getScriptAst({ scriptId: ds.scriptId, source: ds.source, url: ds.url, startLine: sl, startColumn: scol });
    if (!ast) return { error: "脚本源码解析不了" };
    const sc = scripts.find((x) => x.url === ds.url && x.source === ds.source);
    const r = buildCallReader(ds.source, ast, starts[line] + col, sc?._interpreters ?? []);
    return "error" in r ? r : { expr: r.expr, resultExpr: r.resultExpr, parts: r.parts };
  },
  jump: (loc) => jumpToFunction(loc, true),
  showPane: () => {
    document.querySelector('.dock-tab[data-pane="vm"]')?.click();
  },
  log: (level, message) => rtLog(level, message),
  wasmName: (sid) => wasmPanel?.shortName(sid) ?? "wasm#" + sid,
  onWasmRows: () => wasmPanel?.refresh()
});
wasmPanel = initWasmPanel({
  calls: (sid) => vmPanel?.wasmCalls(sid) ?? [],
  showVmPane: () => {
    document.querySelector('.dock-tab[data-pane="vm"]')?.click();
  },
  log: (level, message) => rtLog(level, message)
});
manualPanel = initManualPanel({
  tabId: inspectedTabId,
  prioritizeAnalysis: (scriptId) => bringAnalysisToFront(scriptId),
  getPort: () => rtPort,
  getScript: (id) => discoveredScripts.get(id),
  isRetired: (id) => retiredScriptIds.has(id),
  getMinConfidence: () => minConfidence,
  log: (level, message) => rtLog(level, message),
  // M 行：验证、预检、位置级替换（脚本身份、源码版本、当前绑定、唯一调用位置的核对都在 applyVerified 里），完成后返回结果说明
  revealPause: (frame) => revealPause(frame),
  clearPause: () => {
    pauseMark = null;
    updateBackToPause();
    pendingPauseScroll.clear();
    clearPauseRows();
    inlinePause = null;
    branchPause = null;
    decorateInline();
  },
  // Phase 6：这次走了哪些分支
  showBranches: (url, info) => {
    branchPause = { url, ...info };
    decorateInline();
  },
  getConditionTexts: (url) => {
    const sc = scripts.find((x) => x.url === url && x._conditionTexts);
    return new Map(Object.entries(sc?._conditionTexts ?? {}));
  },
  // 第 3 项：断点时为 eval 字符串里的调用查到的值，按脚本 URL 记下，构建还原视图时带上
  setEvalEvidence: (url, list2) => {
    evalEvidenceByUrl.set(url, list2);
  },
  // Phase 5：断点处的变量值，与页面发出的请求对照
  setPauseValues: (url, data) => recordPauseValues(url, data),
  // 定值：断点处读到的值按声明位置记下（整个页面期间保留），只显示还原视图认出的加密相关定值
  setConstValues: (url, list2) => {
    let m = constValuesByUrl.get(url);
    if (!m) {
      m = /* @__PURE__ */ new Map();
      constValuesByUrl.set(url, m);
    }
    const sc = scripts.find((x) => x.url === url && (x._cryptoConstants || x._fixedBindings));
    const fixedAt = sc ? fixedDeclsOf(sc) : /* @__PURE__ */ new Set();
    let fresh = false;
    for (const v of list2) {
      if (fixedAt.has(v.declStart) && !v.truncated && m.get(v.declStart)?.value !== v.value) fresh = true;
      if (m.size < 5e3 || m.has(v.declStart)) m.set(v.declStart, { value: v.value, kind: v.kind, truncated: v.truncated });
    }
    decorateInline();
    if (fresh) scheduleSemanticRefresh(url);
    if (sc) void noteLoadValues(sc, list2).catch((e) => rtLog("warn", "跨页面加载比较定值失败：" + String(e?.message ?? e)));
  },
  // 2026-12-04 页面全局变量（Gas = "headers"……）：断点时读到的值，还原视图把读取处换成值
  setGlobalValues: (url, list2, gone) => recordGlobalValues(url, list2, gone),
  // 断点时两栏行尾显示变量此刻的值
  showPauseValues: (url, info) => {
    inlinePause = {
      url,
      start: info.start,
      end: info.end,
      nested: info.nested,
      map: new Map(info.values.map((v) => [v.name, v.text])),
      full: new Map(info.values.map((v) => [v.name, v.full ?? v.text])),
      refs: new Map(info.values.filter((v) => v.objectId && typeof v.pauseId === "number").map((v) => [v.name, { objectId: v.objectId, pauseId: v.pauseId }]))
    };
    pauseLog("inline values: " + info.values.length);
    decorateInline();
  },
  // T 行：沙箱预解码在扩展的沙箱页里执行（与被调试页面隔离）
  sandboxDecode: (code) => callSandbox("sandbox-decode", { code }),
  selectPausedScript: (scriptId) => selectPausedScript(scriptId),
  showPausedScript: async (scriptId) => {
    const sc = pausedScriptListed(scriptId);
    if (!sc) return;
    selectPausedScript(scriptId);
    if (typeof sc.recovered === "string") return;
    try {
      await refreshRestoredView(sc);
    } catch (e) {
      rtLog("warn", "生成断点所在脚本的右栏失败：" + String(e?.message ?? e));
    }
  },
  autoApply: (scriptId) => applyVerified(scriptId ? pausedScriptListed(scriptId) ?? void 0 : void 0)
});
globalThis.__obRecoverPanel = {
  // 2026-12-06：每个 Cookie 名字是哪些返回用 Set-Cookie 设的（cookieSetBy 的全部内容，给核对脚本看）
  setCookieNames: () => Object.fromEntries([...cookieSetters.keys()].map((k) => [k, cookieSetBy(k)])),
  // 列表现在列哪些类型（设置里勾的），每个请求算哪一类
  requestTypes: () => ({ shown: [...reqTypes], cats: requests.map((r) => ({ url: r.url.slice(0, 160), type: r.type, cat: reqCatOf(r), initiator: r.initiatorType ?? "" })) }),
  // 记录加密调用：状态与每次调用的概况（只含函数、时间、读用了多久、各有几个值，不含值本身）
  /** 核对用：最新一条地址里有 pat 的请求、它的参数 name，和每次停在 open / fetch 上时各帧的字符串对不对得上（只有是非和长度，没有值） */
  nativeProbe: (pat, name) => {
    const r = [...requests].reverse().find((x) => x.url.includes(pat));
    if (!r) return null;
    const cut = withoutParam(r.url, name);
    const f = wireFieldsOf(r).find((g2) => g2.where === "query" && g2.field === name);
    return { reqTime: r.time % 1e5, cut: !!cut, rawLen: cut?.raw.length ?? 0, valueLen: f?.value.length ?? 0, rows: nativeCalls.filter((c) => c.what === "xhr-open" || c.what === "fetch").map((c) => ({ kind: c.kind, t: c.time % 1e5, frames: c.frames.slice(0, 8).map((_, i) => {
      const all = c.args.filter((x) => x.frame === i && x.s !== void 0).map((x) => x.s);
      const args = argStrings(c, i);
      return { i, n: all.length, args: args.length, name: all.some((x) => x.includes(name + "=")), raw: !!cut && all.some((x) => x.includes(cut.raw)), value: !!f && f.value.length >= 8 && all.some((x) => x.includes(f.value)), bare: !!cut && args.some((x) => sameUrl(x, cut.bare)), path: all.some((x) => x.includes(new URL(r.url).pathname)), lens: all.map((x) => x.length).slice(0, 8) };
    }) })) };
  },
  /** 停在浏览器自带的函数上记到的调用（只有形状：帧数、读到几个字符串、换掉了几个方法、条件里的名字） */
  nativeCalls: () => nativeCalls.map((c) => ({ kind: c.kind, what: c.what, time: c.time, frames: c.frames.length, top: c.frames.slice(0, 4).map((f) => (f.url ? "url" : "nourl") + ":" + (f.functionName || "(anon)").length), read: c.read ?? 0, strings: c.args.length, hooked: c.hooked?.length ?? 0, names: c.names ?? [], paused: c.paused ?? 0 })),
  callRecordState: () => ({ ...callRec, trace: recPoints.map((m, i) => ({ i, label: m.label, kind: m.kind, ok: m.ok, depth: m.depth, standard: m.standard ?? null, resolved: m.resolved ?? null, pending: m.pending?.length ?? 0, kids: m.kids, unlisted: m.unlisted, muted: m.muted ?? null })), calls: cryptoCalls.map((c) => ({ seq: c.seq, time: c.time, point: c.point, in: c.in ?? 0, out: c.out ?? 0, label: c.label, kind: c.kind, what: c.what, frames: c.frames.length, read: c.read ?? 0, args: c.args.length, ret: c.ret ? c.ret.s !== void 0 ? "s" + c.ret.s.length : "h" + (c.ret.h ?? "").length : null, note: c.note ?? null, paused: c.paused ?? 0 })) }),
  // Phase 5：当前的命名证据与计划（只含字段名、请求、长度与匹配方式，不含原值）
  semanticState: () => ({ snaps: pauseSnaps.length, wire: wireRequests.length, structural: [...structuralByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), evidence: [...nameEvidenceByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), plans: [...nameEvidenceByUrl.keys()].map((url) => ({ url, plan: semanticPlanFor(url) })) }),
  /**
   * 2026-11-30 诊断（用户：真实站点 _0x1c0044 不再改名 requestBody）：断点快照与记下的请求的形状，以及对象字段与请求正文顶层字段是否逐一相等。
   * 只返回变量名、字段名、长度与布尔结果，不返回任何值（真实站点的值不离开面板）。
   */
  /** 2026-12-01 诊断：CDP 发现的脚本摘要（编号、地址、大小、是否动态、分析状态、候选数、看起来是否 OB 混淆；不含源码内容） */
  discovered: () => [...discoveredScripts.values()].map((d) => ({
    scriptId: d.scriptId,
    url: d.url,
    size: d.source ? d.source.length : 0,
    dynamic: d.isDynamic,
    analyzed: d.analyzed,
    error: d.analysisError ?? null,
    candidates: d.discoveryResult?.candidates?.length ?? null,
    ob: !!d.source && /_0x[0-9a-f]{4,}\(/.test(d.source.slice(0, 2e5)),
    inList: scripts.some((s) => s.url === d.url && s.source === d.source)
  })),
  /** 验收用：某一栏的选区（paneSelection 的结果摘要） */
  paneSel: (w) => {
    const s2 = paneSelection(w === "recovered" ? codeRecovered : codeOriginal);
    return s2 ? { text: s2.text.slice(0, 30), from: s2.from, to: s2.to } : null;
  },
  semanticDebug: () => {
    const top = (w) => new Map(w.fields.filter((f) => (f.where === "body" || f.where === "form") && f.path === f.field).map((f) => [f.field, f.value]));
    return {
      snaps: pauseSnaps.map((s) => ({ id: s.id, url: s.url, vars: s.values.map((v) => ({ name: v.name, scope: v.scope, declStart: v.declStart, len: v.value.length, truncated: !!v.truncated, fields: v.fields ? Object.keys(v.fields) : void 0 })) })),
      wire: wireRequests.map((w) => ({ label: w.label, fields: w.fields.map((f) => ({ where: f.where, path: f.path, len: f.value.length })) })),
      compare: pauseSnaps.flatMap((s) => s.values.filter((v) => v.fields).flatMap((v) => wireRequests.map((w) => {
        const t = top(w);
        return { snap: s.id, name: v.name, request: w.label, fields: Object.entries(v.fields).map(([k, x]) => ({ k, inWire: t.has(k), equal: t.get(k) === x, len: x.length, wireLen: t.has(k) ? t.get(k).length : null })) };
      }))),
      scalarHits: pauseSnaps.flatMap((s) => s.values.filter((v) => !v.fields && v.value.length >= 8).flatMap((v) => wireRequests.flatMap((w) => w.fields.filter((f) => f.value === v.value).map((f) => ({ snap: s.id, name: v.name, request: w.label, where: f.where, path: f.path })))))
    };
  },
  /** 还原视图每次重算的记录（诊断用） */
  viewLog: () => viewLog.map((x) => ({ ...x })),
  /** 按参数留着的还原视图：条数、估计字节数、命中 / 没命中 / 参数写不成 JSON 而没复用的次数（只读） */
  viewCacheState: () => ({ entries: viewCache.size, bytes: viewCacheBytes, ...viewCacheStats }),
  /** 断点跳转的诊断记录（只读） */
  getPauseDebug() {
    return [...pauseDebug];
  },
  /** R 行：当前高亮的一对大括号（只读，供验收） */
  activeBraces,
  /** 改进 2：某一栏可折叠 / 已折叠的行（只读，供验收） */
  foldState: (which) => foldState(which === "original" ? codeOriginal : codeRecovered),
  /** 改进 1：处于 Ctrl+A 整栏选中的栏 */
  allSelectedPane,
  /** 定值：当前脚本认出的加密相关定值与已读到的值（只读，供验收） */
  constState: () => {
    const sc = activeScript;
    const m = sc ? constValuesByUrl.get(sc.url) : null;
    return { consts: sc?._cryptoConstants ?? [], known: (sc?._cryptoConstants ?? []).filter((c) => m?.has(c.declStart)).length };
  },
  /** 改进 3、5：某一栏里离栏顶 dy 像素处那一行的原文偏移（只读，供验收） */
  rowOriginAt(which, dy) {
    const pre = which === "original" ? codeOriginal : codeRecovered;
    const pr = pre.getBoundingClientRect();
    const row = document.elementsFromPoint(pr.left + Math.min(pr.width / 2, 120), pr.top + dy).map((e) => e.closest("tr.code-row")).find((r) => !!r && pre.contains(r));
    return row ? rowOrigin(pre, Number(row.dataset.ln)) : -1;
  },
  /** 改进 3、5：另一栏里与原文偏移 origin 对应的行（与对齐用的是同一个映射） */
  mappedOrigin(which, origin) {
    const pre = which === "original" ? codeOriginal : codeRecovered;
    const o = originsOf(pre);
    const i = o ? lineForOffset(o, origin) : -1;
    return i >= 0 ? rowOrigin(pre, i) : -1;
  },
  /** 验收用：按正常流程把一段代码渲染进左栏或右栏（例如把大文件重复到 3 万行测搜索），返回渲染耗时（含排版） */
  renderPaneForTest(which, code, foldKey) {
    const pre = which === "original" ? codeOriginal : codeRecovered;
    const t0 = performance.now();
    renderCodeWithLineNumbers(pre, code, foldKey ? { key: foldKey, origins: lineStartOffsets(code) } : void 0);
    pre.getBoundingClientRect();
    void pre.scrollHeight;
    return Math.round(performance.now() - t0);
  },
  /** 只读：对当前全部观测做一次验证与预检，返回候选数与拒绝原因计数（供验收与排查，不应用任何替换） */
  async dryRunSummary() {
    const scripts2 = currentValidationScripts();
    const caps = allCaptures();
    const report = validateCaptures(caps, scripts2);
    const dry = await dryRunReplacements(report, scripts2);
    const codes = {};
    const samples = [];
    for (const r of dry.rejections) for (const x of r.reasons) {
      codes[x.code] = (codes[x.code] || 0) + 1;
      if (samples.length < 8) samples.push(x.code + ": " + String(r.callText ?? "") + " — " + x.message);
    }
    return { captures: caps.length, groups: report.summary.groups, byStatus: report.summary.byStatus, candidates: dry.candidates.length, rejections: dry.rejections.length, codes, samples };
  },
  /** 最近 20 次 onNavigated 的文档身份判定（只读，供验收与排查） */
  getNavigationLog() {
    return navLog.map((e) => ({ ...e }));
  },
  /** 验收用（只读）：当前脚本还原视图的全部转换（种类、原文、替换结果、行列），与转换报告同源、不截断 */
  transforms: () => (activeScript?.transforms ?? []).map((t) => ({ kind: t.kind ?? "", rule: t.rule ?? "", original: String(t.original), replaced: String(t.replaced), line: t.line, column: t.column })),
  /** 选中的脚本是否已唯一对上当前文档的运行时脚本、静态分析是否完成（验收脚本等它就绪） */
  resolveSelected() {
    const r = resolveSelectedRuntimeScript(activeScript);
    return r.kind === "ok" ? { kind: "ok", scriptId: r.runtime.scriptId } : r;
  }
};
function fmtPos(p) {
  return p.lineNumber < 0 ? "未知" : `${p.lineNumber + 1}:${p.columnNumber + 1}`;
}
let applying = false;
const applyQueued = [];
async function applyVerified(target) {
  if (!target && !activeScript) return "没有选中的脚本，未自动应用";
  const script = target ?? activeScript;
  if (applying) {
    return new Promise((resolve) => {
      const q = applyQueued.find((x) => x.target === script);
      if (q) q.waiters.push(resolve);
      else applyQueued.push({ target: script, waiters: [resolve] });
    });
  }
  applying = true;
  try {
    const tA0 = performance.now();
    const scripts2 = currentValidationScripts();
    const report = validateCaptures(allCaptures(), scripts2);
    const tA1 = performance.now();
    const dryRunResult = await dryRunReplacements(report, scripts2);
    const tA2 = performance.now();
    const resolvedScripts = scripts2.filter((s) => s.url === script.url && s.source === script.source);
    if (resolvedScripts.length !== 1) {
      return resolvedScripts.length === 0 ? "当前选中的脚本没有对应的运行时脚本（URL 与源码都相同的已发现脚本）：可能调试器未连接、页面已刷新，或脚本内容与运行时不一致。不做任何替换，请连接调试器并刷新页面后重试。" : `当前选中的脚本对应 ${resolvedScripts.length} 个运行时脚本（URL 与源码都相同），无法唯一确定，不做任何替换。`;
    }
    script.scriptId = resolvedScripts[0].scriptId;
    script.startLine = resolvedScripts[0].startLine;
    script.startColumn = resolvedScripts[0].startColumn;
    const scriptCandidates = dryRunResult.candidates.filter((c) => c.scriptId === script.scriptId);
    const scriptRejections = dryRunResult.rejections.filter((r) => r.scriptId === script.scriptId);
    if (scriptCandidates.length === 0) {
      const lines2 = [`当前脚本没有可替换的候选（${scriptRejections.length} 个被拒绝）`];
      if (scriptRejections.length > 0) {
        lines2.push("");
        lines2.push("拒绝原因：");
        const reasonCounts = /* @__PURE__ */ new Map();
        for (const r of scriptRejections) {
          for (const reason of r.reasons) {
            reasonCounts.set(reason.code, (reasonCounts.get(reason.code) || 0) + 1);
          }
        }
        for (const [code, count] of reasonCounts.entries()) {
          lines2.push(`  ${code}: ${count} 项`);
        }
      }
      return lines2.join("\n");
    }
    const validationScript = {
      scriptId: script.scriptId,
      source: script.source,
      url: script.url,
      startLine: script.startLine,
      startColumn: script.startColumn
    };
    const { view } = await refreshRestoredView(script, { script: validationScript, dry: dryRunResult, note: "" });
    rtLog("info", "应用耗时：验证 " + Math.round(tA1 - tA0) + "ms，预检 " + Math.round(tA2 - tA1) + "ms，还原视图与渲染 " + Math.round(performance.now() - tA2) + "ms");
    const result = view.runtime;
    const lines = [
      `✅ Phase 4 位置级替换完成`,
      `脚本: ${shortUrl(script.url)} [${script.scriptId}]${activeScript === script ? "" : "（当前预览的是其他脚本）"}`,
      ``,
      `替换数量: ${result.applied.length} / ${scriptCandidates.length}`,
      `拒绝数量: ${result.rejected.length}`,
      ``
    ];
    if (result.applied.length > 0) {
      lines.push("已替换：");
      for (const a of result.applied.slice(0, 10)) {
        lines.push(`  ${fmtPos(a.position)}: ${a.original} → ${a.replaced}`);
      }
      if (result.applied.length > 10) {
        lines.push(`  …还有 ${result.applied.length - 10} 处替换`);
      }
      lines.push("");
    }
    if (result.rejected.length > 0) {
      lines.push("拒绝原因：");
      const reasonCounts = /* @__PURE__ */ new Map();
      for (const r of result.rejected) {
        for (const reason of r.reasons) {
          reasonCounts.set(reason.code, (reasonCounts.get(reason.code) || 0) + 1);
        }
      }
      for (const [code, count] of reasonCounts.entries()) {
        lines.push(`  ${code}: ${count} 项`);
      }
      lines.push("");
      lines.push("被拒绝的调用（前5个）：");
      for (const r of result.rejected.slice(0, 5)) {
        const reason = r.reasons[0];
        lines.push(`  ${fmtPos(r.position)}: ${r.callText} — ${reason?.message || reason?.code}`);
      }
    }
    lines.push("");
    lines.push("注意：原始源码保持不变，替换结果仅用于查看和复制。");
    setStatus(`✅ 已替换 ${result.applied.length} 处`);
    saveScriptsToCache();
    return lines.join("\n");
  } catch (e) {
    setStatus(`❌ Phase 4 替换失败: ${e?.message ?? e}`);
    return `应用替换失败：${e?.message ?? e}`;
  } finally {
    applying = false;
    const next = applyQueued.shift();
    if (next) {
      const done = (s) => {
        for (const w of next.waiters) w(s);
      };
      applyVerified(next.target).then(done, (e) => done(`应用替换失败：${e?.message ?? e}`));
    }
  }
}
