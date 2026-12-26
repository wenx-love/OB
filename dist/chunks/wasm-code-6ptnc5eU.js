const SAMPLE = 64;
function longText(s) {
  let sample = "";
  for (let i = 0; i < SAMPLE && s.length > 0; i++) sample += s[Math.floor(i * (s.length - 1) / (SAMPLE - 1))];
  return { n: s.length, sample };
}
const sameLong = (a, b) => a.n === b.n && a.sample === b.sample;
function wasmModuleName(url) {
  if (/^data:/i.test(url)) return "内嵌的 WASM 模块";
  if (!/^https?:/i.test(url)) return "WASM 模块";
  const tail = url.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "";
  try {
    return tail ? decodeURIComponent(tail) : "WASM 模块";
  } catch {
    return tail;
  }
}
function wasmFrameUrl(url) {
  if (!/^data:/i.test(url) || url.length <= 120) return url;
  let h = 2166136261;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return "data:（内嵌的 WASM 模块，" + url.length + " 个字符，" + (h >>> 0).toString(16) + "）";
}
function wasmBytesKey(bytes) {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return "bytes:" + bytes.length + ":" + (h >>> 0).toString(16);
}
function wasmPauseAt(params) {
  const top = params?.callFrames?.[0];
  if (!isWasmFrame(top)) return null;
  const loc = top.location ?? {};
  return String(loc.scriptId ?? "") + ":" + Number(loc.columnNumber ?? -1);
}
const noHits = (params) => !(Array.isArray(params?.hitBreakpoints) && params.hitBreakpoints.length > 0);
class WasmLeftovers {
  at = /* @__PURE__ */ new Map();
  temp = /* @__PURE__ */ new Set();
  add(scriptId, cols) {
    let s = this.at.get(scriptId);
    if (!s) {
      s = /* @__PURE__ */ new Set();
      this.at.set(scriptId, s);
    }
    for (const c of cols) s.add(c);
  }
  /** 不再算留下的（记录又在这一处下好了自己的断点） */
  drop(scriptId, col) {
    const s = this.at.get(scriptId);
    if (!s) return;
    s.delete(col);
    if (!s.size) this.at.delete(scriptId);
  }
  get size() {
    let n = 0;
    for (const s of this.at.values()) n += s.size;
    return n;
  }
  has(scriptId) {
    return this.at.has(scriptId);
  }
  /** 停在留下的某一处（没有命中本会话的断点，或命中的只是清的时候临时下的） */
  matches(params) {
    const at = wasmPauseAt(params);
    if (!at) return false;
    const hits = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    if (!hits.every((h) => this.temp.has(h))) return false;
    const i = at.lastIndexOf(":");
    return this.at.get(at.slice(0, i))?.has(Number(at.slice(i + 1))) ?? false;
  }
  /** 调试器重新报上了这个脚本：每一处再下一个、再撤掉（撤完才从记着的里去掉，清的过程中停下也认得） */
  async sweep(send, scriptId) {
    const cols = this.at.get(scriptId);
    if (!cols) return;
    for (const col of [...cols]) {
      let id = "";
      try {
        const r = await send("Debugger.setBreakpoint", { location: { scriptId, lineNumber: 0, columnNumber: col } });
        id = String(r?.breakpointId ?? "");
        if (id) {
          this.temp.add(id);
          await send("Debugger.removeBreakpoint", { breakpointId: id });
        }
      } catch {
      }
      if (id) this.temp.delete(id);
      this.drop(scriptId, col);
    }
  }
  clear() {
    this.at.clear();
    this.temp.clear();
  }
}
const isWasmFrame = (f) => Array.isArray(f?.scopeChain) && f.scopeChain.some((s) => s?.type === "wasm-expression-stack");
async function valueOf(send, o) {
  if (!o) return null;
  if (o.type === "number") return { type: "f64", text: String(o.unserializableValue ?? o.value) };
  if (o.type === "bigint") return { type: "i64", text: String(o.unserializableValue ?? o.description ?? "").replace(/n$/, "") };
  if (o.subtype !== "wasmvalue" || !o.objectId) return null;
  const pr = await send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true });
  const list = Array.isArray(pr?.result) ? pr.result : [];
  const type = String(list.find((x) => x?.name === "type")?.value?.value ?? o.description ?? "");
  const v = list.find((x) => x?.name === "value")?.value;
  if (!v) return null;
  if (v.type === "number") return { type, text: String(v.unserializableValue ?? v.value) };
  if (v.type === "bigint") return { type, text: String(v.unserializableValue ?? v.description ?? "").replace(/n$/, "") };
  if (v.type === "string") return { type, text: String(v.value) };
  return { type, text: String(v.description ?? v.type) };
}
async function scopeProps(send, frame, type) {
  const s = (frame?.scopeChain ?? []).find((x) => x?.type === type);
  if (!s?.object?.objectId) return null;
  const pr = await send("Runtime.getProperties", { objectId: s.object.objectId, ownProperties: true });
  return Array.isArray(pr?.result) ? pr.result : null;
}
async function wasmParams(send, frame, n) {
  if (n <= 0) return [];
  const list = await scopeProps(send, frame, "local");
  if (!list) return [];
  return Promise.all(list.slice(0, n).map((x) => valueOf(send, x?.value).catch(() => null)));
}
async function wasmStackTop(send, frame, n) {
  if (n <= 0) return [];
  const list = await scopeProps(send, frame, "wasm-expression-stack");
  const st = list?.find((x) => x?.name === "stack")?.value;
  if (!st?.objectId) return [];
  const pr = await send("Runtime.getProperties", { objectId: st.objectId, ownProperties: true });
  const items = (Array.isArray(pr?.result) ? pr.result : []).filter((x) => /^\d+$/.test(String(x?.name))).sort((a, b) => Number(a.name) - Number(b.name));
  return Promise.all(items.slice(Math.max(0, items.length - n)).map((x) => valueOf(send, x?.value).catch(() => null)));
}
async function wasmMemory(send, frame) {
  const list = await scopeProps(send, frame, "module");
  const mems = list?.find((x) => x?.name === "memories")?.value;
  if (!mems?.objectId) return null;
  const pr = await send("Runtime.getProperties", { objectId: mems.objectId, ownProperties: true });
  const first = (Array.isArray(pr?.result) ? pr.result : []).find((x) => x?.value?.objectId && x.value.className === "Memory");
  return first?.value?.objectId ?? null;
}
function wasmBreakpoints(m, keep) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const f of m.funcs) {
    if (seen.has(f.index) || !keep(f)) continue;
    seen.add(f.index);
    const exits = f.exits.filter((x) => x !== f.entry);
    out.push({ f, at: f.entry, role: exits.length === f.exits.length ? "entry" : "both" });
    for (const x of exits) out.push({ f, at: x, role: "exit" });
  }
  return out;
}
const WASM_RUNTIME = /^(?:_?_?wbindgen|__wbg_|__externref|stack(?:Save|Restore|Alloc)$|_?initialize$|__wasm_call_ctors$|_?malloc$|_?free$|_?realloc$|_?calloc$|_?emscripten_|__errno_location$|_?fflush$|setThrew$|dynCall_|__getTypeName$|__embind_|_start$|__cxa_|__funcs_on_exit$|__stdio_exit$|__set_stack_limits$|run$|resume$|getsp$)/;
function valueLifecycle(cur, prev) {
  const n = cur.length;
  const distinct = new Set(cur).size;
  const loads = prev.filter((p) => p.length > 0);
  const base = { n, distinct, prevLoads: loads.length };
  if (n >= 2 && distinct === n) {
    return { kind: "per-request", ...base, prevPerRequest: loads.filter((p) => p.length >= 2 && new Set(p).size === p.length).length };
  }
  if (distinct > 1) return { kind: "mixed", ...base };
  if (n === 0) return { kind: "single", ...base };
  const v = cur[0];
  const steady = loads.filter((p) => new Set(p).size === 1);
  if (!steady.length) return { kind: n >= 2 ? "per-load-unknown" : "single", ...base };
  const same = steady.filter((p) => p[0] === v).length;
  if (same === steady.length) return { kind: "constant", ...base, prevLoads: steady.length, prevSame: same };
  const steadyWithin = n >= 2 || steady.some((p) => p.length >= 2);
  return { kind: steadyWithin ? "per-load" : "differs-from-prev", ...base, prevLoads: steady.length, prevSame: same };
}
const STEADY_REQUESTS = 3;
function neverChanged(v, cur, prev, requests) {
  return requests >= STEADY_REQUESTS && cur.every((x) => x === v) && prev.every((p) => p.every((x) => x === v));
}
const SHARED_MAX_LEN = 2048;
function sharedBlock(values, minLen = 12) {
  const uniq = [...new Set(values)].filter((v) => v.length > 0);
  if (uniq.length < 2 || uniq.some((v) => v.length > SHARED_MAX_LEN)) return null;
  const first = uniq[0];
  const shortest = uniq.reduce((a, b) => b.length < a.length ? b : a);
  const floor = Math.max(minLen, Math.ceil(shortest.length / 6));
  if (shortest.length < floor) return null;
  const others = uniq.filter((v) => v !== shortest);
  const common = (L) => {
    for (let i = 0; i + L <= shortest.length; i++) {
      const s = shortest.slice(i, i + L);
      if (others.every((v) => v.includes(s))) return s;
    }
    return null;
  };
  let lo = floor, hi = shortest.length;
  let best = common(lo);
  if (!best) return null;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    const got = common(mid);
    if (got) {
      best = got;
      lo = mid;
    } else hi = mid - 1;
  }
  const start = first.indexOf(best);
  return { text: best, start, end: start + best.length, of: first.length };
}
function msTimestampNear(value, at) {
  if (!/^1\d{12}$/.test(value)) return null;
  const d = Number(value) - at;
  return Math.abs(d) < 864e5 ? d : null;
}
function msTimestampParam(url, at) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let hit = null;
  u.searchParams.forEach((value, name) => {
    const d = hit ? null : msTimestampNear(value, at);
    if (d !== null) hit = { name, value, delta: d };
  });
  return hit;
}
function setCookieExpiry(line, now) {
  const attrs = line.split(";").slice(1).map((s) => s.trim());
  for (const a of attrs) {
    const m = /^max-age\s*=\s*(-?\d+)$/i.exec(a);
    if (m) return now + Number(m[1]) * 1e3;
  }
  for (const a of attrs) {
    const m = /^expires\s*=\s*(.+)$/i.exec(a);
    if (m) {
      const t = Date.parse(m[1]);
      if (Number.isFinite(t)) return t;
    }
  }
  return null;
}
function expiryText(until, from) {
  const d = new Date(until);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const ms = until - from;
  if (ms <= 0) return "到 " + day + "（已过期，用来删掉它）";
  const days = ms / 864e5;
  const span = days >= 365 * 1.5 ? "约 " + Math.round(days / 365) + " 年" : days >= 60 ? "约 " + Math.round(days / 30) + " 个月" : days >= 2 ? "约 " + Math.round(days) + " 天" : ms >= 72e5 ? "约 " + Math.round(ms / 36e5) + " 小时" : "约 " + Math.max(1, Math.round(ms / 6e4)) + " 分钟";
  return "到 " + day + "（" + span + "）";
}
const HELD_RUN_MS = 3e3;
function heldBefore(spans, t, run = HELD_RUN_MS) {
  let held = 0, ran = 0, cur = t;
  for (let k = spans.length - 2; k >= 0; k -= 2) {
    const a = spans[k];
    if (!(a < cur)) continue;
    const b = Math.min(spans[k + 1], cur);
    ran += cur - b;
    if (ran >= run) break;
    held += b - a;
    cur = a;
  }
  return held;
}
const STOPS_BACK_MS = 2e4;
const STOPS_MAX = 2e3;
function stopsBefore(spans, t, back = STOPS_BACK_MS, max = STOPS_MAX) {
  const rev = [];
  for (let k = spans.length - 2; k >= 0 && rev.length < max * 2; k -= 2) {
    const a = spans[k];
    if (!(a < t)) continue;
    const b = Math.min(spans[k + 1], t);
    if (b <= t - back) break;
    rev.push(b - t, Math.max(a, t - back) - t);
  }
  return rev.reverse();
}
function heldPulled(d, held) {
  if (!d.length) return [];
  const lo = Math.min(...d);
  return d.map((x, i) => {
    const h = held[i];
    return typeof h === "number" && h > 0 ? Math.max(x - h, lo) : x;
  });
}
const isWs = (c) => c === 32 || c === 10 || c === 9 || c === 12;
const SLASH = 47, GT = 62;
const RAW_TEXT = /* @__PURE__ */ new Set(["script", "style", "xmp", "iframe", "noembed", "noframes", "noscript", "textarea", "title"]);
const NAMED_REFS = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const LEGACY_REFS = /* @__PURE__ */ new Set(["amp", "lt", "gt", "quot", "nbsp"]);
const C1_REMAP = {
  128: 8364,
  130: 8218,
  131: 402,
  132: 8222,
  133: 8230,
  134: 8224,
  135: 8225,
  136: 710,
  137: 8240,
  138: 352,
  139: 8249,
  140: 338,
  142: 381,
  145: 8216,
  146: 8217,
  147: 8220,
  148: 8221,
  149: 8226,
  150: 8211,
  151: 8212,
  152: 732,
  153: 8482,
  154: 353,
  155: 8250,
  156: 339,
  158: 382,
  159: 376
};
function decodeAttr(s) {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*)(;?))/g, (m, hex, dec, name, semi, at, str) => {
    if (hex !== void 0 || dec !== void 0) {
      let cp = hex !== void 0 ? parseInt(hex, 16) : parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp === 0 || cp > 1114111 || cp >= 55296 && cp <= 57343) return "�";
      cp = C1_REMAP[cp] ?? cp;
      return String.fromCodePoint(cp);
    }
    if (semi && NAMED_REFS[name] !== void 0) return NAMED_REFS[name];
    if (!semi && LEGACY_REFS.has(name) && str[at + m.length] !== "=") return NAMED_REFS[name];
    return m;
  });
}
function htmlTags(input) {
  const html = input.replace(/\r\n?/g, "\n");
  const n = html.length;
  const out = [];
  let i = 0;
  let dash = -2, bang = -2;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    const c1 = html[lt + 1] ?? "";
    if (html.startsWith("<!--", lt)) {
      const a = lt + 4;
      if (html[a] === ">") {
        i = a + 1;
        continue;
      }
      if (html.startsWith("->", a)) {
        i = a + 2;
        continue;
      }
      if (dash !== -1 && dash < a) dash = html.indexOf("-->", a);
      if (bang !== -1 && bang < a) bang = html.indexOf("--!>", a);
      if (dash < 0 && bang < 0) break;
      i = bang < 0 || dash >= 0 && dash < bang ? dash + 3 : bang + 4;
      continue;
    }
    if (c1 === "!" || c1 === "?" || c1 === "/") {
      const gt = html.indexOf(">", lt + 2);
      if (gt < 0) break;
      i = gt + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(c1)) {
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    for (let c; j < n && !isWs(c = html.charCodeAt(j)) && c !== SLASH && c !== GT; ) j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs = {};
    for (; ; ) {
      for (let c; j < n && (isWs(c = html.charCodeAt(j)) || c === SLASH); ) j++;
      if (j >= n || html[j] === ">") break;
      let k = j + 1;
      for (let c; k < n && !isWs(c = html.charCodeAt(k)) && c !== SLASH && c !== GT && c !== 61; ) k++;
      const an = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && isWs(html.charCodeAt(j))) j++;
      let av = "";
      if (html[j] === "=") {
        j++;
        while (j < n && isWs(html.charCodeAt(j))) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const e = html.indexOf(q, j + 1);
          av = html.slice(j + 1, e < 0 ? n : e);
          j = e < 0 ? n : e + 1;
        } else {
          let e = j;
          for (let c; e < n && !isWs(c = html.charCodeAt(e)) && c !== GT; ) e++;
          av = html.slice(j, e);
          j = e;
        }
      }
      if (!(an in attrs)) attrs[an] = decodeAttr(av);
    }
    if (j >= n) break;
    j++;
    const tag = { name, attrs };
    out.push(tag);
    if (name === "plaintext") break;
    if (RAW_TEXT.has(name)) {
      const re = new RegExp("</" + name + "(?=[\\t\\n\\f />])", "gi");
      re.lastIndex = j;
      const m = re.exec(html);
      if (name === "script") tag.text = html.slice(j, m ? m.index : n);
      if (!m) break;
      const gt = html.indexOf(">", m.index);
      i = gt < 0 ? n : gt + 1;
      continue;
    }
    i = j;
  }
  return out;
}
function rmScriptSrcs(html, base) {
  return rmSrcsOf(htmlTags(html), base);
}
function rmSrcsOf(tags, base) {
  const out = [];
  let docBase = base;
  let based = false;
  for (const t of tags) {
    if (t.name === "base" && !based && t.attrs.href !== void 0) {
      based = true;
      try {
        docBase = new URL(t.attrs.href.trim(), base).href;
      } catch {
      }
      continue;
    }
    if (t.name !== "script" || t.attrs.r !== "m" || !t.attrs.src) continue;
    let url = t.attrs.src.trim();
    try {
      url = new URL(url, docBase).href;
    } catch {
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}
const noHash = (u) => {
  const i = u.indexOf("#");
  return i < 0 ? u : u.slice(0, i);
};
const RM_ATTR = /[\s"'/]r\s*=\s*["']?m["'\s/>]/i;
function riverPage(html, base) {
  if (!RM_ATTR.test(html)) return null;
  const tags = htmlTags(html);
  const mark = tags.some((t) => t.name === "script" && t.attrs.src === void 0 && (t.attrs.r === "m" || /\$(?:_ts|_ss)\b/.test(t.text ?? "")) || t.name === "meta" && t.attrs.r === "m");
  if (!mark) return null;
  const srcs = rmSrcsOf(tags, base);
  return srcs.length ? srcs : null;
}
function binaryString(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
function utf8Text(b) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
  } catch {
    return null;
  }
}
const TEXT_TYPE = /^(text\/|application\/(json|xml)\b|[^;]*\+(json|xml)\b)/i;
function multipartParts(body, contentType) {
  const bin = binaryString(body);
  const b = /;\s*boundary=(?:"([^"]+)"|([^\s;,]+))/i.exec(contentType);
  const boundary = b?.[1] ?? b?.[2] ?? /^--([^\r\n]{1,200})\r\n/.exec(bin)?.[1];
  if (!boundary) return null;
  const mark = "--" + boundary;
  let at = bin.startsWith(mark) ? 0 : bin.indexOf("\r\n" + mark) + 2;
  if (at === 1) return null;
  const out = [];
  while (at >= 0 && !bin.startsWith("--", at + mark.length) && out.length < 1e3) {
    const head = bin.indexOf("\r\n", at + mark.length), blank = head < 0 ? -1 : bin.indexOf("\r\n\r\n", head);
    if (blank < 0) break;
    const next = bin.indexOf("\r\n" + mark, blank + 4), end = next < 0 ? bin.length : next;
    const headers = new TextDecoder().decode(body.subarray(head, blank));
    const where = /^content-disposition:(.*)$/im.exec(headers)?.[1] ?? "";
    const n = /;\s*name=(?:"([^"]*)"|([^\s;]+))/i.exec(where), f = /;\s*filename\*?=(?:"([^"]*)"|([^\s;]+))/i.exec(where);
    const content = body.subarray(blank + 4, end);
    const isText = !f || (f[1] ?? f[2]) === "blob" && TEXT_TYPE.test(/^content-type:\s*(.*)$/im.exec(headers)?.[1] ?? "");
    const text = isText ? utf8Text(content) : null;
    if (n) out.push({ name: (n[1] ?? n[2]).replace(/%(22|0D|0A)/gi, (_m, x) => String.fromCharCode(parseInt(x, 16))), ...text !== null ? { text } : {}, length: content.length, file: !!f });
    at = next < 0 ? -1 : next + 2;
  }
  return out.length ? out : null;
}
function textFieldsJson(parts) {
  const m = /* @__PURE__ */ new Map();
  for (const p of parts) if (p.text !== void 0) m.set(p.name, [...m.get(p.name) ?? [], p.text]);
  return "{" + [...m].map(([k, v]) => JSON.stringify(k) + ":" + JSON.stringify(v.length > 1 ? v : v[0])).join(",") + "}";
}
function mediaType(v) {
  const t = String(v ?? "").split(/[;,]/)[0].trim().toLowerCase();
  return /^[\w!#$&^.+-]{1,100}\/[\w!#$&^.+-]{1,100}$/.test(t) ? t : void 0;
}
function paramNamesOf(q) {
  const out = [];
  q.forEach((_v, k) => {
    if (!out.includes(k)) out.push(k);
  });
  return out;
}
function bodyNamesOf(body, contentType) {
  if (!body) return [];
  const parts = mediaType(contentType) === "multipart/form-data" ? multipartParts(new TextEncoder().encode(body), contentType) : null;
  if (parts) return [...new Set(parts.map((p) => p.name))].slice(0, 50);
  const t = body.trim();
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t);
      return o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).slice(0, 50) : [];
    } catch {
      return [];
    }
  }
  if (/x-www-form-urlencoded/i.test(contentType) || /^[\w.%\-[\]]+=[^\s]*$/.test(t)) {
    try {
      return paramNamesOf(new URLSearchParams(t)).slice(0, 50);
    } catch {
      return [];
    }
  }
  return [];
}
function observedRequest(r) {
  let u;
  try {
    u = new URL(r.url);
  } catch {
    return null;
  }
  if (!/^(https?|wss?):$/.test(u.protocol)) return null;
  const ct = r.headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  const bodyNames = bodyNamesOf(r.body, ct), contentType = mediaType(ct);
  return {
    method: r.method || "GET",
    type: r.type || "Other",
    host: u.host,
    path: u.pathname.replace(/;[^/]*/g, ""),
    ...contentType ? { contentType } : {},
    paramNames: paramNamesOf(u.searchParams).slice(0, 50),
    headerNames: r.headers.map((h) => h.name).slice(0, 50),
    ...bodyNames.length ? { bodyNames } : {}
  };
}
const SAMPLE_MAX = 10;
const SAMPLE_BODY_MAX = 16 * 1024;
const SAMPLE_RESPONSE_MAX = 1024 * 1024;
const SAMPLES_MAX_BYTES = 4 * 1024 * 1024;
const enc = new TextEncoder();
function cutUtf8(s, max) {
  if (s.length * 3 <= max) return { text: s, cut: false };
  const { read } = enc.encodeInto(s, new Uint8Array(max));
  return read < s.length ? { text: s.slice(0, read), cut: true } : { text: s, cut: false };
}
const HEADERS_MAX = 100;
const HEADER_VALUE_MAX = 16 * 1024;
function secretHeaders(list) {
  const out = [];
  for (const h of Array.isArray(list) ? list : []) {
    if (!h || typeof h.name !== "string" || typeof h.value !== "string") continue;
    const name = h.name.trim();
    if (!name || name.startsWith(":") || h.value.length > HEADER_VALUE_MAX) continue;
    out.push({ name, value: h.value });
    if (out.length >= HEADERS_MAX) break;
  }
  return out;
}
const isJsonType = (type) => /[/+](x-)?json$/.test(mediaType(type) ?? "");
function parses(s) {
  try {
    JSON.parse(s.replace(/^\ufeff/, ""));
    return true;
  } catch {
    return false;
  }
}
function bodyOf(x) {
  if (x.body === void 0) return { bodyTruncated: true };
  if (!x.body?.length) return {};
  const bytes = x.body, ct = x.headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  const parts = mediaType(ct) === "multipart/form-data" ? multipartParts(bytes, ct) : null;
  const text = parts ? textFieldsJson(parts) : utf8Text(bytes);
  if (text === null) return { bodyTruncated: true };
  const files = (parts ?? []).filter((p) => p.text === void 0);
  const empty = files.filter((p) => !p.length).length, missing = x.sentLength === void 0 || x.sentLength < bytes.length ? null : x.sentLength - bytes.length;
  const length = (n) => n || (missing === null ? void 0 : !missing ? 0 : empty === 1 ? missing : void 0);
  const c = cutUtf8(text, SAMPLE_BODY_MAX);
  return {
    body: c.text,
    ...c.cut ? { bodyTruncated: true } : {},
    ...files.length ? { binaryFields: files.map((p) => {
      const n = length(p.length);
      return { name: p.name, ...n !== void 0 ? { length: n } : {} };
    }) } : {}
  };
}
function sampleOf(x) {
  if (x.type !== "XHR" && x.type !== "Fetch") return null;
  const o = observedRequest({ method: x.method, type: x.type, url: x.url, headers: x.headers, body: null });
  if (!o || !x.response.trim() || !(isJsonType(x.responseType) || parses(x.response))) return null;
  const sent = secretHeaders(x.sent?.length ? x.sent : x.headers).filter((h) => h.name.toLowerCase() !== "cookie");
  const r = cutUtf8(x.response, SAMPLE_RESPONSE_MAX), type = mediaType(x.responseType), q = cutUtf8(new URL(x.url).search.slice(1), SAMPLE_BODY_MAX);
  return {
    id: x.id,
    order: x.order,
    host: o.host,
    method: o.method,
    path: o.path,
    paramNames: o.paramNames,
    ...q.text ? { query: q.text } : {},
    ...q.cut ? { queryTruncated: true } : {},
    ...o.contentType ? { contentType: o.contentType } : {},
    ...bodyOf(x),
    status: x.status,
    ...type ? { responseContentType: type } : {},
    response: r.text,
    ...r.cut ? { responseTruncated: true } : {},
    ...sent.length ? { headers: sent } : {}
  };
}
function without(query, names) {
  const named = (p) => {
    const n = p.split("=")[0];
    try {
      return names.includes(decodeURIComponent(n));
    } catch {
      return names.includes(n);
    }
  };
  return names.length ? query.split("&").filter((p) => !named(p)).join("&") : query;
}
function plain(s, added, opened) {
  const query = without(String(s.query ?? ""), added), names = new Set(added.map((x) => x.toLowerCase()));
  const headers = secretHeaders(s.headers).filter((h) => !names.has(h.name.toLowerCase()));
  return {
    method: String(s.method),
    path: String(s.path),
    paramNames: (s.paramNames ?? []).map(String),
    ...query ? { query } : {},
    ...s.queryTruncated ? { queryTruncated: true } : {},
    ...s.contentType ? { contentType: String(s.contentType) } : {},
    ...s.body !== void 0 ? { body: String(s.body) } : {},
    ...s.bodyTruncated ? { bodyTruncated: true } : {},
    ...s.binaryFields?.length ? { binaryFields: s.binaryFields } : {},
    status: Number(s.status),
    ...s.responseContentType ? { responseContentType: String(s.responseContentType) } : {},
    response: String(s.response),
    ...s.responseTruncated ? { responseTruncated: true } : {},
    ...headers.length ? { headers } : {},
    ...opened ? { opened: true } : {}
  };
}
const sizeOf = (s) => enc.encode((s.query ?? "") + (s.body ?? "")).length + enc.encode(s.response).length + (s.headers ?? []).reduce((n, h) => n + h.name.length + h.value.length, 0);
const notWhole = (s) => !!(s.queryTruncated || s.bodyTruncated || s.responseTruncated);
function fieldsOf(s, added) {
  const out = /* @__PURE__ */ new Map();
  const put = (k, v) => {
    out.set(k, out.has(k) ? out.get(k) + "\n" + v : v);
  };
  const form = (text, tag) => {
    for (const p of text.split("&")) if (p) {
      const i = p.indexOf("=");
      put(tag + (i < 0 ? p : p.slice(0, i)), i < 0 ? "" : p.slice(i + 1));
    }
  };
  form(without(String(s.query ?? ""), added), "?");
  const body = s.body ?? "";
  if (!body) return out;
  let json;
  try {
    json = JSON.parse(body);
  } catch {
  }
  if (json && typeof json === "object" && !Array.isArray(json)) for (const [k, v] of Object.entries(json)) put(k, JSON.stringify(v));
  else if (json === void 0 && s.contentType === "application/x-www-form-urlencoded") form(body, "");
  else put("(正文)", body);
  return out;
}
function partnerOf(s, list, added) {
  const mine = fieldsOf(s, added);
  let best = null;
  for (const x of list) {
    if (x === s || x.id === s.id || x.host !== s.host || x.method !== s.method || x.path !== s.path) continue;
    const f = fieldsOf(x, added), names = /* @__PURE__ */ new Set([...mine.keys(), ...f.keys()]);
    let diff = 0, renamed = 0;
    for (const n of names) {
      if (!mine.has(n) || !f.has(n)) renamed++;
      else if (mine.get(n) !== f.get(n)) diff++;
    }
    const rank = [diff || renamed ? 0 : 1, renamed, diff, Math.abs(x.order - s.order), x.order];
    const i = best ? rank.findIndex((n, k) => n !== best.rank[k]) : 0;
    if (!best || i >= 0 && rank[i] < best.rank[i]) best = { x, rank };
  }
  return best?.x ?? null;
}
function pickSamples(list, clicked, opened, added = []) {
  const sorted = [...list].sort((a, b) => a.order - b.order), all = [];
  const want = opened ?? (clicked ? sorted.find((s) => s.path === clicked.path && s.host === clicked.host) : void 0);
  for (const s of sorted) {
    if (s.path !== want?.path) {
      if (!all.some((x) => x.path === s.path)) all.push(s);
    } else if (s.host === want.host && !all.includes(want)) all.push(want);
  }
  if (want && !all.includes(want)) all.push(want);
  const kept = [];
  let room = SAMPLE_MAX - (want ? 1 : 0), left = SAMPLES_MAX_BYTES - (want ? sizeOf(want) : 0);
  let stopped = null;
  for (const s of all) {
    const size2 = s === want || stopped ? 0 : sizeOf(s);
    if (s !== want) {
      if (stopped) continue;
      if (!room || size2 > left) {
        stopped = { front: kept.length, by: room ? "bytes" : "count" };
        continue;
      }
      room--;
      left -= size2;
    }
    kept.push(s);
  }
  const more = /* @__PURE__ */ new Map();
  let dropped = 0;
  for (const s of want && kept.includes(want) ? [want, ...kept.filter((x) => x !== want)] : kept) {
    const x = partnerOf(s, sorted, added);
    if (!x) continue;
    const size2 = sizeOf(x);
    if (size2 > left) {
      dropped++;
      continue;
    }
    left -= size2;
    more.set(s, x);
  }
  const samples = [...kept, ...kept.flatMap((s) => more.get(s) ?? [])].map((s) => plain(s, added, !!opened && s.id === opened.id));
  return { samples, first: kept.length, total: all.length, stopped, dropped, clicked: want?.id ?? null };
}
function parseSetCookie(v) {
  const semi = v.indexOf(";");
  const pair = semi < 0 ? v : v.slice(0, semi);
  const rest = semi < 0 ? "" : v.slice(semi);
  const eq = pair.indexOf("=");
  const c = eq < 0 ? { name: "", value: pair.trim(), rest } : { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), rest };
  return c.name || c.value ? c : null;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function cookieDate(s) {
  const tokens = s.split(/[\x09\x20-\x2F\x3B-\x40\x5B-\x60\x7B-\x7E]+/).filter(Boolean);
  let time = null;
  let day = null, month = null, year = null;
  for (const tok of tokens) {
    let m;
    if (!time && (m = /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\D[\s\S]*)?$/.exec(tok))) {
      time = [+m[1], +m[2], +m[3]];
      continue;
    }
    if (day === null && (m = /^(\d{1,2})(?:\D[\s\S]*)?$/.exec(tok))) {
      day = +m[1];
      continue;
    }
    const mon = MONTHS.indexOf(tok.slice(0, 3).toLowerCase());
    if (month === null && mon >= 0) {
      month = mon;
      continue;
    }
    if (year === null && (m = /^(\d{2,4})(?:\D[\s\S]*)?$/.exec(tok))) {
      year = +m[1];
      continue;
    }
  }
  if (year !== null && year >= 70 && year <= 99) year += 1900;
  else if (year !== null && year <= 69) year += 2e3;
  if (!time || day === null || month === null || year === null) return null;
  if (day < 1 || day > 31 || year < 1601 || time[0] > 23 || time[1] > 59 || time[2] > 59) return null;
  const t = Date.UTC(year, month, day, time[0], time[1], time[2]);
  return new Date(t).getUTCDate() === day ? t : null;
}
function defaultPath(url) {
  let p;
  try {
    p = new URL(url).pathname;
  } catch {
    return "/";
  }
  if (!p.startsWith("/")) return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
function setCookieAttrs(rest) {
  const out = { maxAge: null, expires: null, path: null, domain: null };
  for (const part of rest.split(";")) {
    const eq = part.indexOf("=");
    const k = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const v = eq < 0 ? "" : part.slice(eq + 1).trim();
    if (k === "max-age" && /^-?\d+$/.test(v)) out.maxAge = Number(v);
    else if (k === "expires") {
      const t = cookieDate(v);
      if (t !== null) out.expires = t;
    } else if (k === "path") out.path = v.startsWith("/") ? v : null;
    else if (k === "domain" && v) out.domain = v.toLowerCase().replace(/^\./, "");
  }
  return out;
}
function isDeletion(c, now) {
  const a = setCookieAttrs(c.rest);
  if (a.maxAge !== null) return a.maxAge <= 0;
  return a.expires !== null && a.expires <= now;
}
const FN_SOURCE_MAX = 2e5;
const PREVIEW_SRC = 'var D=2000;function P(v,d){var t=typeof v;if(t==="string")return v.length>D?["s",v.slice(0,D),v.length]:["s",v];if(t==="number")return["n",String(v)];if(t==="boolean")return["b",v];if(t==="undefined")return["u"];if(v===null)return["z"];if(t==="bigint")return["g",String(v)];if(t==="symbol")return["y"];if(t==="function")return["f",String(v.name)];if(Array.isArray(v)){if(d)return["a",v.length];var o=[],n=Math.min(v.length,64);for(var i=0;i<n;i++)o.push(P(v[i],1));return["a",v.length,o];}if(ArrayBuffer.isView(v)&&typeof v.length==="number"){var q=[],m=Math.min(v.length,512);for(var j=0;j<m;j++)q.push(v[j]);return["t",Object.prototype.toString.call(v),v.length,q];}return["o",Object.prototype.toString.call(v)];}function T(f){try{return P(f())}catch(e){return["x",String(e&&e.message||e).slice(0,120)]}}function L(f){try{var A=f(),o=[],n=Math.min(A.length,32);for(var i=0;i<n;i++)o.push(P(A[i]));return o}catch(e){return[["x",String(e&&e.message||e).slice(0,120)]]}}';
const thunk = (expr) => "function(){return (" + expr + ")}";
function readerExpression(parts) {
  const recv = parts.receiver === null ? '["u"]' : "T(" + thunk(parts.receiver) + ")";
  const args = parts.spread !== null ? "L(" + thunk(parts.spread) + ")" : parts.args === null ? '[["x","参数里有 ... 展开，不读"]]' : "[" + parts.args.map((a) => a === "" ? '["x","这个参数含时间或随机数，重新求值会变，不读"]' : "T(" + thunk(a) + ")").join(",") + "]";
  const pc = parts.pc ? ",pc:T(" + thunk(parts.pc) + ")" : "";
  return "(function(){" + PREVIEW_SRC + "return JSON.stringify({r:" + recv + ",a:" + args + pc + "})})()";
}
const ENTRY_READER = "(function(){" + PREVIEW_SRC + "var a=arguments;return JSON.stringify({r:T(function(){return this}),a:L(function(){return a})})}).call(this)";
function resultExpression(expr) {
  return "(function(){" + PREVIEW_SRC + "return JSON.stringify(T(" + thunk(expr) + "))})()";
}
function dispatchExpression(vm) {
  const s = vm.stack;
  const top = s ? "T(" + thunk(s + "[" + s + ".length-1]") + "),T(" + thunk(s + "[" + s + ".length-2]") + "),T(" + thunk(s + ".length") + ")" : '["u"],["u"],["u"]';
  return "(function(){" + PREVIEW_SRC + "return JSON.stringify([T(" + thunk(vm.pc) + "),T(" + thunk(vm.opcode) + ")," + top + "])})()";
}
function rangeCondition(pc, from, to) {
  const parts = [];
  if (from !== null) parts.push("(" + pc + ")>=" + from);
  if (to !== null) parts.push("(" + pc + ")<=" + to);
  return parts.length ? parts.join("&&") : void 0;
}
const isSpot = (m) => m.kind !== "enter" && m.kind !== "exit";
const GROUP = "ob-recover-finish";
const PLACES = 4;
const EXITS = 24;
const MAX_CHARS = 4e6;
const AWAIT_MS = 6e5;
const message = (e) => String(e?.message ?? e);
const callersOf = (frames, from) => frames.slice(from).map((f) => (f.scriptId ?? f.location.scriptId) + ":" + f.location.lineNumber + ":" + f.location.columnNumber).join(" ");
const samePlace = (a, b) => a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;
async function readJsonOf(send, json, o) {
  const within = (text) => text.length <= MAX_CHARS ? { json: text } : { unreadable: "结果太大（" + text.length + " 个字符）" };
  if (!o || o.type === "undefined") return { json: "undefined" };
  if (o.type === "string" || o.type === "boolean" || o.subtype === "null") return within(JSON.stringify(o.value ?? null));
  if (o.type === "number") return { json: typeof o.value === "number" ? JSON.stringify(o.value) : "null" };
  if (o.type !== "object" || !o.objectId) return { unreadable: "结果不是纯数据（函数、类实例或页面对象）" };
  const r = await send("Runtime.callFunctionOn", { objectId: o.objectId, functionDeclaration: json, returnByValue: true, silent: true, throwOnSideEffect: true });
  if (r?.exceptionDetails || typeof r?.result?.value !== "string") return { unreadable: "结果不是纯数据（函数、类实例或页面对象）" };
  return within(r.result.value);
}
async function readText(send, callFrameId, expression) {
  const r = await send("Debugger.evaluateOnCallFrame", { callFrameId, expression, silent: true, throwOnSideEffect: true, returnByValue: true });
  if (r?.exceptionDetails) return null;
  return r?.result?.type === "string" ? String(r.result.value) : r?.result?.type === "undefined" ? "undefined" : null;
}
class CallFinisher {
  constructor(send, hooks) {
    this.send = send;
    this.hooks = hooks;
  }
  job = null;
  /** 现在停着的是第几次（自己在读的那一次）；页面继续了、换了就不是了 */
  reading = 0;
  active() {
    return this.job !== null;
  }
  /** 下好断点、让页面继续。samePause：还停在点「复现代码」时的那一次 */
  async start(spec, samePause) {
    await this.cancel();
    const job = { spec, marks: /* @__PURE__ */ new Map(), timer: null, ended: false, heldOnce: false, waiting: false, called: !spec.call, verified: !spec.call, enterAt: null, own: /* @__PURE__ */ new Map(), old: null };
    this.job = job;
    const fail = async (reason) => {
      await this.close(job);
      return { ok: false, reason };
    };
    const GONE = { ok: false, reason: "已经取消了" };
    const placesIn = async (r, type) => {
      for (const x of [r, ...r.or ?? []]) {
        let places = [];
        try {
          places = (await this.send("Debugger.getPossibleBreakpoints", { start: { scriptId: spec.scriptId, ...x.start }, end: { scriptId: spec.scriptId, ...x.end }, restrictToFunction: true }))?.locations ?? [];
        } catch {
        }
        if (type) places = places.filter((p) => p.type === type);
        if (places.length) return places;
      }
      return [];
    };
    const put = async (p, mark) => {
      if (job.ended) return "no";
      try {
        const b = await this.send("Debugger.setBreakpoint", { location: { scriptId: spec.scriptId, lineNumber: p.lineNumber, columnNumber: p.columnNumber } });
        if (job.ended) {
          await this.send("Debugger.removeBreakpoint", { breakpointId: b.breakpointId }).catch(() => void 0);
          return "no";
        }
        job.marks.set(String(b.breakpointId), mark);
        return "set";
      } catch (e) {
        return /already exists/.test(message(e)) ? "taken" : "no";
      }
    };
    const c = spec.call;
    if (c) {
      const p = (await placesIn(c.enter, "call"))[0];
      if (!p) return fail("这次调用的位置放不下断点");
      if (samePlace(p, c.stopped)) job.called = job.verified = true;
      else {
        job.enterAt = { lineNumber: p.lineNumber, columnNumber: p.columnNumber };
        if (await put(p, { kind: "enter" }) === "no") return fail("这次调用的位置放不下断点");
      }
    }
    let taken = false, main = 0;
    for (const s of spec.spots) {
      for (const p of (await placesIn(s, s.kind === "return" ? "return" : void 0)).slice(0, PLACES)) {
        const r = await put(p, s);
        if (r === "set") {
          if (s.kind !== "thrown") main++;
          break;
        }
        if (r === "taken") taken = true;
      }
      if (job.ended) return GONE;
    }
    if (!main) return fail(taken ? "这一句后面正在记录加密调用，放不下断点：先停止记录再点" : "这一句走完以后先到的地方放不下断点");
    if (!job.called) for (const x of c.exits.slice(0, EXITS)) for (const p of (await placesIn(x, "return")).slice(-1)) await put(p, { kind: "exit" });
    await this.remember(job, spec.frame).catch(() => void 0);
    if (!samePause()) return fail("暂停已经变了，请重新选中");
    if (job.ended) return GONE;
    this.arm(job, spec.timeoutMs);
    job.waiting = true;
    try {
      await this.hooks.resume();
    } catch (e) {
      return fail("没能让页面继续运行：" + message(e));
    }
    return { ok: true };
  }
  /** 这次停是不是这里等的。是的话先拿着（返回 true），读完自己交出去 */
  onPaused(params) {
    const job = this.job;
    if (!job?.waiting || job.ended) return false;
    const at = params?.callFrames?.[0]?.location;
    const spot = !job.called && job.enterAt && at?.scriptId === job.spec.scriptId && samePlace(at, job.enterAt) ? { kind: "enter" } : (params?.hitBreakpoints ?? []).map((h) => job.marks.get(String(h))).find((s) => s);
    if (!spot) return false;
    const stop = ++this.reading;
    void this.atStop(job, params, spot, stop).catch(() => {
      if (stop === this.reading) this.handBack(job, params);
    });
    return true;
  }
  /** 页面继续了（不是这里放行的：用户在 DevTools 里按的） */
  onResumed() {
    this.reading++;
  }
  reset(reason) {
    const job = this.job;
    this.reading++;
    if (job && !job.ended) this.finish(job, { status: "gone", reason });
  }
  /** 不等了（对话框关了、又点了别的函数）。正在读的那次停照常交回去 */
  async cancel(id) {
    const job = this.job;
    if (!job || id !== void 0 && job.spec.id !== id) return;
    await this.close(job);
  }
  // ── 停下以后 ──
  async atStop(job, params, spot, stop) {
    const over = () => stop !== this.reading;
    const frame = params?.callFrames?.[0];
    const c = job.spec.call;
    if (!job.called && c) {
      const stay = async (status) => {
        await this.unmark(job);
        if (over()) return;
        this.finish(job, { status, paused: true });
        this.deliver(job, params);
      };
      if (spot.kind === "enter") {
        let other = false, all = true;
        for (const i of job.spec.inputs) {
          const now = await this.text(frame.callFrameId, i.expr);
          if (over()) return;
          if (now === null) all = false;
          else if (now !== i.want) {
            other = true;
            break;
          }
        }
        if (job.ended) {
          this.handBack(job, params);
          return;
        }
        if (other && c.alone) return stay("changed");
        if (!other) {
          job.called = true;
          job.verified = all;
          await this.remember(job, frame.callFrameId);
          if (over()) return;
          await this.unmark(job, (m) => !isSpot(m));
          if (over()) return;
        }
      } else if (spot.kind === "exit" || !c.loop) {
        const who2 = c.alone ? null : await this.whose(job, frame.callFrameId);
        if (over()) return;
        if (job.ended) {
          this.handBack(job, params);
          return;
        }
        if (!who2 || who2.mine && !who2.other) return stay("skipped");
      }
      await this.letGo(job, params);
      return;
    }
    if (!isSpot(spot)) {
      await this.letGo(job, params);
      return;
    }
    const straight = job.spec.resumed && !spot.via && (params.callFrames?.length ?? 1) > 1 && (spot.kind === "next" || spot.kind === "return" || callersOf(params.callFrames, 1) !== job.spec.callers);
    const who = await this.whose(job, frame.callFrameId);
    if (over()) return;
    if (job.ended) {
      this.handBack(job, params);
      return;
    }
    if (who.other || straight) {
      await this.letGo(job, params);
      return;
    }
    const sure = !job.spec.loose && job.verified && (job.spec.direct || !!spot.via && who.same);
    const r = await this.result(job, frame, spot);
    if (over()) return;
    if (job.ended) {
      this.handBack(job, params);
      return;
    }
    if ("pending" in r) {
      const { pending } = r;
      await this.unmark(job);
      if (over()) return;
      await this.letGo(job, params);
      void this.whenSettled(job, pending, sure);
      return;
    }
    const outcome = "json" in r ? { status: "value", json: r.json, sure, paused: true } : "threw" in r ? { status: "threw", text: r.threw, sure, paused: true } : { status: "unreadable", reason: r.unreadable, paused: true };
    await this.unmark(job);
    if (over()) return;
    this.finish(job, outcome);
    this.deliver(job, params);
  }
  async result(job, frame, spot) {
    const { read, item } = job.spec;
    if (spot.kind === "thrown") return { threw: (spot.param && await this.text(frame.callFrameId, "String(" + spot.param + " && " + spot.param + ".message || " + spot.param + ")") || "").slice(0, 300) };
    let o;
    if (read === null) {
      o = frame.returnValue;
      if (o?.objectId && item !== void 0) o = (await this.send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true }))?.result?.find((p) => p.name === String(item))?.value;
      if (!o) return { unreadable: "没有读到这一句返回的" };
    } else {
      o = await this.value(frame.callFrameId, read);
      if (!o) return { unreadable: "存它的变量这时读不到" };
      if (!spot.via && (spot.kind === "finally" && o.type === "undefined" || await this.unchanged(job, o))) return { unreadable: (spot.kind === "finally" ? "这次调用可能抛了异常：" : "") + "存它的变量里还是原来的值" };
    }
    const r = await this.settled(job, o);
    if ("json" in r) {
      for (const e of job.spec.instead) if (await this.text(frame.callFrameId, e) === r.json) return { unreadable: "读到的和代码里写的备用值一样：它这次的结果可能是空的" };
    }
    return r;
  }
  /** 一个值写成 JSON 文字；是 Promise 的，取它完成后的 */
  async settled(job, o) {
    if (o?.subtype !== "promise") return this.data(job, o);
    const ip = (await this.send("Runtime.getProperties", { objectId: o.objectId, ownProperties: true }))?.internalProperties ?? [];
    const of = (name) => ip.find((p) => p.name === name)?.value;
    const state = of("[[PromiseState]]")?.value;
    if (state === "fulfilled") return this.data(job, of("[[PromiseResult]]"));
    if (state === "rejected") return { threw: this.errorText(of("[[PromiseResult]]")) };
    const kept = await this.send("Runtime.callFunctionOn", { objectId: o.objectId, functionDeclaration: "function () { return this; }", objectGroup: GROUP, silent: true, throwOnSideEffect: true });
    return kept?.result?.objectId ? { pending: kept.result.objectId } : { unreadable: "没有读到这一句返回的" };
  }
  async whenSettled(job, objectId, sure) {
    let outcome;
    try {
      const r = await this.send("Runtime.awaitPromise", { promiseObjectId: objectId }, AWAIT_MS);
      if (job.ended) return;
      if (r?.exceptionDetails) outcome = { status: "threw", text: this.errorText(r.exceptionDetails.exception ?? r.result), sure, paused: false };
      else {
        const d = await this.data(job, r?.result);
        outcome = "json" in d ? { status: "value", json: d.json, sure, paused: false } : { status: "unreadable", reason: d.unreadable, paused: false };
      }
    } catch (e) {
      outcome = { status: "unreadable", reason: message(e).slice(0, 160), paused: false };
    }
    if (!job.ended) this.finish(job, outcome);
  }
  data(job, o) {
    return readJsonOf(this.send, job.spec.json, o);
  }
  errorText(o) {
    return String((o?.type === "object" ? o.description : o?.value) ?? o?.description ?? "").split("\n")[0].slice(0, 300);
  }
  /** 调用以前先读一遍：参数用到的变量（走完以后拿它认是不是这一次）；没有走完这一句也到得了那里的，还有存它的变量 */
  async remember(job, callFrameId) {
    for (const { name } of job.spec.own) {
      const v = await this.value(callFrameId, name);
      if (v) job.own.set(name, v);
      else job.own.delete(name);
    }
    if (job.spec.read !== null && job.spec.spots.some((s) => !s.via && s.kind !== "thrown")) job.old = await this.value(callFrameId, job.spec.read);
  }
  /** other：一定是另一次；mine：每次执行各有一份的变量有一样的；same：参数用到的都一样，又都不是对象（对象里面的别处也能改） */
  async whose(job, callFrameId) {
    let mine = false, same = job.spec.proof;
    for (const { name, local } of job.spec.own) {
      const was = job.own.get(name), now = was && await this.value(callFrameId, name);
      if (!now) {
        same = false;
        continue;
      }
      if (!await this.equal(was, now)) return { other: true, mine, same: false };
      mine ||= local;
      if (now.objectId) same = false;
    }
    return { other: false, mine, same };
  }
  /** 还是同一个：文字、数字比值，对象看是不是同一个 */
  async equal(a, b) {
    if (a.type !== b.type || !a.objectId !== !b.objectId) return false;
    if (!a.objectId) return a.value === b.value && a.unserializableValue === b.unserializableValue;
    const r = await this.send("Runtime.callFunctionOn", { objectId: b.objectId, functionDeclaration: 'function (o) { "use strict"; return this === o; }', arguments: [{ objectId: a.objectId }], returnByValue: true, silent: true, throwOnSideEffect: true });
    return r?.result?.value === true;
  }
  async unchanged(job, now) {
    if (!job.old) return false;
    if (await this.equal(job.old, now)) return true;
    if (!job.spec.read.startsWith("({")) return false;
    const a = await this.data(job, job.old), b = await this.data(job, now);
    return "json" in a && "json" in b && a.json === b.json;
  }
  /** 在停着的帧里读一个值（对象留在自己这一组里，页面继续以后还在）；读不到 null */
  async value(callFrameId, expression) {
    const r = await this.send("Debugger.evaluateOnCallFrame", { callFrameId, expression, objectGroup: GROUP, silent: true, throwOnSideEffect: true });
    return r?.exceptionDetails ? null : r?.result ?? null;
  }
  text(callFrameId, expression) {
    return readText(this.send, callFrameId, expression);
  }
  // ── 放行、交回、收尾 ──
  rest(job, params) {
    return { ...params, hitBreakpoints: (params?.hitBreakpoints ?? []).filter((h) => !job.marks.has(String(h))) };
  }
  /** 交回正常流程：记录器、手动断点、面板照常处理，看不到这里的断点 */
  deliver(job, params) {
    const p = this.rest(job, params);
    this.reading++;
    this.hooks.deliver(p);
  }
  /** 不等了、出错了：页面不能停在没人知道的地方 */
  handBack(job, params) {
    this.deliver(job, params);
  }
  /** 不是这一次、或者不用再停着：别的断点也停在这里的交给它们，没有的继续运行 */
  async letGo(job, params) {
    const p = this.rest(job, params);
    this.reading++;
    if (p.hitBreakpoints.length) this.hooks.deliver(p);
    else await this.hooks.quiet(params?.obStop).catch(() => void 0);
  }
  arm(job, ms) {
    if (job.timer) clearTimeout(job.timer);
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
      this.finish(job, { status: "timeout", called: job.called });
      void this.unmark(job);
    }, ms);
  }
  finish(job, outcome) {
    if (job.ended) return;
    this.end(job);
    this.hooks.emit({ kind: "call-finished", id: job.spec.id, outcome });
    void this.send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => void 0);
  }
  end(job) {
    job.ended = true;
    if (job.timer) clearTimeout(job.timer);
    if (this.job === job) this.job = null;
  }
  async close(job) {
    if (!job.ended) {
      this.end(job);
      void this.send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => void 0);
    }
    await this.unmark(job);
  }
  /** 撤掉断点。编号留着：正在读的那次停交回去时要认得哪几个是这里的 */
  async unmark(job, which = () => true) {
    await Promise.all([...job.marks].filter(([, m]) => which(m)).map(([breakpointId]) => this.send("Debugger.removeBreakpoint", { breakpointId }).catch(() => void 0)));
  }
}
function nativeName(description) {
  const m = /^function ([^()]*)\(\) \{ \[native code\] \}$/.exec(description ?? "");
  return m ? m[1].trim() : null;
}
const MAX_EXPORTS = 256;
const MAX_SCAN_BODY = 2e6;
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
class R {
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
  /** 有符号 LEB128（i32、i64 常量） */
  sleb(bits) {
    let result = 0n, shift = 0n, x = 0;
    for (let i = 0; i < Math.ceil(bits / 7); i++) {
      x = this.byte();
      result |= BigInt(x & 127) << shift;
      shift += 7n;
      if ((x & 128) === 0) {
        if (x & 64) result -= 1n << shift;
        return BigInt.asIntN(bits, result);
      }
    }
    throw new Error("LEB128 太长");
  }
  skipLeb() {
    for (let i = 0; i < 10; i++) if ((this.byte() & 128) === 0) return;
    throw new Error("LEB128 太长");
  }
  vec() {
    const n = this.u32();
    if (n > 1e6) throw new Error("向量太长：" + n);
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
    this.u32();
    if (flag & 1) this.u32();
  }
  skipConstExpr() {
    for (let guard = 0; guard < 64; guard++) {
      const op = this.byte();
      if (op === 11) return;
      if (op === 65 || op === 66 || op === 35 || op === 210) this.skipLeb();
      else if (op === 67) this.p += 4;
      else if (op === 68) this.p += 8;
      else if (op === 208) this.skipLeb();
      else if (op === 253) {
        this.u32();
        this.p += 16;
      }
    }
    throw new Error("常量表达式太长");
  }
}
function skipBlockType(r) {
  const x = r.b[r.p];
  if (x === 99 || x === 100) {
    r.p++;
    r.skipLeb();
    return;
  }
  if (x >= 64 && x <= 127) {
    r.p++;
    return;
  }
  r.skipLeb();
}
function skipMemArg(r) {
  const align = r.u32();
  if (align & 64) r.u32();
  r.skipLeb();
}
function skipImmediates(r, op) {
  if (op >= 69 && op <= 196 || op === 0 || op === 1 || op === 5 || op === 11 || op === 15 || op === 26 || op === 27 || op === 209 || op === 211 || op === 213 || op === 10 || op === 25) return;
  switch (op) {
    case 2:
    case 3:
    case 4:
    case 6:
      skipBlockType(r);
      return;
    case 7:
    case 8:
    case 9:
    case 24:
    case 12:
    case 13:
    case 16:
    case 18:
    case 20:
    case 21:
    case 32:
    case 33:
    case 34:
    case 35:
    case 36:
    case 37:
    case 38:
    case 210:
    case 212:
    case 214:
      r.u32();
      return;
    case 14: {
      const n = r.vec();
      for (let i = 0; i <= n; i++) r.u32();
      return;
    }
    case 17:
    case 19:
      r.u32();
      r.u32();
      return;
    case 28: {
      const n = r.vec();
      for (let i = 0; i < n; i++) {
        const t = r.byte();
        if (t === 99 || t === 100) r.skipLeb();
      }
      return;
    }
    case 63:
    case 64:
      r.u32();
      return;
    case 65:
    case 66:
      r.skipLeb();
      return;
    case 67:
      r.p += 4;
      return;
    case 68:
      r.p += 8;
      return;
    case 208:
      r.skipLeb();
      return;
    case 252: {
      const sub = r.u32();
      if (sub <= 7) return;
      if (sub === 8) {
        r.u32();
        r.u32();
        return;
      }
      if (sub === 9 || sub === 13 || sub === 15 || sub === 16 || sub === 17) {
        r.u32();
        return;
      }
      if (sub === 10 || sub === 12 || sub === 14) {
        r.u32();
        r.u32();
        return;
      }
      if (sub === 11) {
        r.u32();
        return;
      }
      throw new Error("不认识的指令 0xfc " + sub);
    }
    case 253: {
      const sub = r.u32();
      if (sub <= 11 || sub === 92 || sub === 93) {
        skipMemArg(r);
        return;
      }
      if (sub === 12 || sub === 13) {
        r.p += 16;
        return;
      }
      if (sub >= 21 && sub <= 34) {
        r.p += 1;
        return;
      }
      if (sub >= 84 && sub <= 91) {
        skipMemArg(r);
        r.p += 1;
        return;
      }
      return;
    }
    case 254: {
      const sub = r.u32();
      if (sub === 3) {
        r.p += 1;
        return;
      }
      skipMemArg(r);
      return;
    }
    default:
      if (op >= 40 && op <= 62) {
        skipMemArg(r);
        return;
      }
      throw new Error("不认识的指令 0x" + op.toString(16));
  }
}
function scanExits(b, entry, end) {
  const last = end - 1;
  if (end - entry > MAX_SCAN_BODY) return { exits: [last], partial: true };
  const r = new R(b, entry, end);
  const exits = [];
  let depth = 0;
  try {
    while (r.p < end) {
      const at = r.p;
      const op = r.byte();
      if (op === 11) {
        if (depth === 0) {
          exits.push(at);
          return { exits, partial: at !== last };
        }
        depth--;
        continue;
      }
      if (op === 24) {
        depth--;
        r.u32();
        continue;
      }
      if (op === 2 || op === 3 || op === 4 || op === 6) depth++;
      if (op === 31) {
        depth++;
        skipBlockType(r);
        const n = r.vec();
        for (let i = 0; i < n; i++) {
          const k = r.byte();
          if (k < 2) r.u32();
          r.u32();
        }
        continue;
      }
      if (op === 15) exits.push(at);
      skipImmediates(r, op);
    }
  } catch {
  }
  return { exits: [last], partial: true };
}
function parseModule(b) {
  if (b.length < 8 || b[0] !== 0 || b[1] !== 97 || b[2] !== 115 || b[3] !== 109) throw new Error("不是 WASM 模块（开头不是 \\0asm）");
  const out = { types: [], funcType: [], imported: 0, exports: [], bodies: [], importNames: [], data: [] };
  const r = new R(b, 8);
  while (r.p < b.length) {
    const id = r.byte();
    const size2 = r.u32();
    const start = r.p;
    const end = start + size2;
    if (end > b.length) throw new Error("段越界");
    const s = new R(b, start, end);
    if (id === 1) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const form = s.byte();
        if (form !== 96) {
          out.types.push({ params: [], results: [] });
          break;
        }
        const params = Array.from({ length: s.vec() }, () => valType(s.byte()));
        const results = Array.from({ length: s.vec() }, () => valType(s.byte()));
        out.types.push({ params, results });
      }
    } else if (id === 2) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        s.name();
        const nm = s.name();
        const k = s.byte();
        if (k === 0) {
          out.funcType.push(s.u32());
          out.imported++;
          out.importNames.push(nm);
        } else if (k === 1) {
          s.byte();
          s.limits();
        } else if (k === 2) s.limits();
        else if (k === 3) {
          s.byte();
          s.byte();
        } else if (k === 4) {
          s.byte();
          s.u32();
        } else throw new Error("不认识的导入种类 " + k);
      }
    } else if (id === 3) {
      const n = s.vec();
      for (let i = 0; i < n; i++) out.funcType.push(s.u32());
    } else if (id === 7) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const name = s.name();
        const k = s.byte();
        const index = s.u32();
        if (k === 0 && out.exports.length < MAX_EXPORTS) out.exports.push({ name, index });
      }
    } else if (id === 10) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const sz = s.u32();
        const bodyStart = s.p;
        const bodyEnd = bodyStart + sz;
        const locals = [];
        const groups = s.vec();
        for (let g = 0; g < groups; g++) {
          const cnt = s.u32();
          const t = valType(s.byte());
          for (let k = 0; k < cnt && locals.length < 5e4; k++) locals.push(t);
        }
        out.bodies.push({ start: bodyStart, entry: s.p, end: bodyEnd, locals });
        s.p = bodyEnd;
      }
    } else if (id === 11) {
      const n = s.vec();
      for (let i = 0; i < n; i++) {
        const flag = s.u32();
        let address = null;
        if (flag === 0 || flag === 2) {
          if (flag === 2) s.u32();
          if (s.b[s.p] === 65) {
            const save = s.p;
            s.p++;
            const v = Number(s.sleb(32));
            if (s.b[s.p] === 11) {
              s.p++;
              address = v >>> 0;
            } else {
              s.p = save;
              s.skipConstExpr();
            }
          } else s.skipConstExpr();
        } else if (flag !== 1) break;
        const len = s.u32();
        if (s.p + len > end) break;
        out.data.push({ start: s.p, end: s.p + len, address });
        s.p += len;
      }
    }
    r.p = end;
  }
  return out;
}
function exportedFunctions(bytes) {
  const m = parseModule(bytes);
  const out = [];
  for (const e of m.exports) {
    const body = m.bodies[e.index - m.imported];
    if (!body) continue;
    const t = m.types[m.funcType[e.index]] ?? { params: [], results: [] };
    const { exits, partial } = scanExits(bytes, body.entry, body.end);
    out.push({ name: e.name, index: e.index, params: t.params, results: t.results, entry: body.entry, exits, end: body.end, ...partial ? { partial: true } : {} });
  }
  return out;
}
function wasmCallGraph(bytes) {
  const m = parseModule(bytes);
  const callees = [];
  const open = [];
  for (const body of m.bodies) {
    const out = /* @__PURE__ */ new Set();
    let o = false;
    if (body.end - body.entry > MAX_SCAN_BODY) o = true;
    else {
      const r = new R(bytes, body.entry, body.end);
      try {
        while (r.p < body.end) {
          const op = r.byte();
          if (op === 16 || op === 18) {
            out.add(r.u32());
            continue;
          }
          if (op === 17 || op === 19 || op === 20 || op === 21) o = true;
          if (op === 31) {
            skipBlockType(r);
            const n = r.vec();
            for (let i = 0; i < n; i++) {
              const k = r.byte();
              if (k < 2) r.u32();
              r.u32();
            }
            continue;
          }
          skipImmediates(r, op);
        }
      } catch {
        o = true;
      }
    }
    callees.push([...out]);
    open.push(o);
  }
  return { imported: m.imported, importNames: m.importNames, exports: m.exports, callees, open };
}
function reachedImports(g, from) {
  const imports = /* @__PURE__ */ new Set();
  if (from < g.imported) {
    imports.add(from);
    return { imports, open: false };
  }
  const seen = /* @__PURE__ */ new Set([from]);
  const todo = [from];
  let open = false;
  while (todo.length) {
    const f = todo.pop();
    const i = f - g.imported;
    if (g.open[i]) open = true;
    for (const c of g.callees[i] ?? []) {
      if (c < g.imported) {
        imports.add(c);
        continue;
      }
      if (seen.has(c)) continue;
      seen.add(c);
      todo.push(c);
    }
  }
  return { imports, open };
}
function dataHasText(bytes, text, caseless) {
  if (!text || /[^\x20-\x7e]/.test(text)) return false;
  const m = parseModule(bytes);
  const low = (c) => caseless && c >= 65 && c <= 90 ? c + 32 : c;
  const want = Array.from(caseless ? text.toLowerCase() : text, (c) => c.charCodeAt(0));
  for (const d of m.data) {
    for (let i = d.start; i + want.length <= d.end; i++) {
      if (low(bytes[i]) !== want[0]) continue;
      let k = 1;
      while (k < want.length && low(bytes[i + k]) === want[k]) k++;
      if (k === want.length) return true;
    }
  }
  return false;
}
function wasmStringTokens(bytes) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (s) => {
    if (s.length < 3 || s.length > 80 || seen.has(s) || /[^\x20-\x7e]/.test(s)) return;
    seen.add(s);
    out.push(s);
  };
  let mod;
  try {
    mod = parseModule(bytes);
  } catch {
    return out;
  }
  const scan = (run) => {
    for (const mt of run.matchAll(/%[sdvq](?:[-_.:/]%[sdvq])+/g)) add(mt[0]);
    for (const mt of run.matchAll(/[A-Za-z0-9][A-Za-z0-9.-]{2,60}\.[A-Za-z]{2,10}/g)) {
      const raw = mt[0];
      const cleaned = raw.replace(/^[0-9a-f]+/, "");
      const forms = cleaned !== raw && cleaned.length >= 4 ? [raw, cleaned] : [raw];
      for (const form of forms) {
        add(form);
        const host = form.split(".")[0];
        if (host.length >= 3 && /^[a-z][a-z0-9_-]*$/i.test(host)) add(host);
      }
    }
  };
  for (const d of mod.data) {
    let run = "";
    const flush = () => {
      if (run.length >= 4) scan(run);
      run = "";
    };
    for (let i = d.start; i < d.end; i++) {
      const c = bytes[i];
      if (c >= 32 && c <= 126) run += String.fromCharCode(c);
      else flush();
    }
    flush();
  }
  return out.slice(0, 160);
}
const BIN32 = {
  106: "add",
  107: "sub",
  108: "mul",
  109: "div_s",
  110: "div_u",
  111: "rem_s",
  112: "rem_u",
  113: "and",
  114: "or",
  115: "xor",
  116: "shl",
  117: "shr_s",
  118: "shr_u",
  119: "rotl",
  120: "rotr"
};
const CMP = ["eq", "ne", "lt_s", "lt_u", "gt_s", "gt_u", "le_s", "le_u", "ge_s", "ge_u"];
const MAX_NODES = 200;
function size(e) {
  switch (e.k) {
    case "param":
    case "const":
      return 1;
    case "un":
      return 1 + size(e.a);
    case "bin":
      return 1 + size(e.a) + size(e.b);
    case "sel":
      return 1 + size(e.c) + size(e.a) + size(e.b);
  }
}
function functionExpr(bytes, f) {
  if (f.results.length !== 1 || f.results[0] !== "i32" && f.results[0] !== "i64") return { why: f.results.length ? "返回的不是整数" : "没有返回值" };
  if (f.params.some((p) => p !== "i32" && p !== "i64")) return { why: "参数里有不是整数的" };
  const m = parseModule(bytes);
  const body = m.bodies[f.index - m.imported];
  if (!body) return { why: "没有函数体" };
  if (body.end - body.entry > 4096) return { why: "函数体太长" };
  if (body.locals.some((t) => t !== "i32" && t !== "i64")) return { why: "局部变量里有不是整数的" };
  const types = [...f.params, ...body.locals];
  const env = types.map((t, i) => i < f.params.length ? { k: "param", i, t } : { k: "const", v: 0n, t });
  const stack = [];
  const r = new R(bytes, body.entry, body.end);
  const pop = () => {
    const x = stack.pop();
    if (!x) throw new Error("栈空了");
    return x;
  };
  const push = (e) => {
    if (size(e) > MAX_NODES) throw new Error("算式太长");
    stack.push(e);
  };
  try {
    while (r.p < body.end) {
      const op = r.byte();
      if (op === 11 || op === 15) {
        if (op === 11 && r.p !== body.end) return { why: "有分支或循环" };
        const res = pop();
        return { expr: res };
      }
      if (op === 1) continue;
      if (op === 26) {
        pop();
        continue;
      }
      if (op === 27) {
        const c = pop();
        const b = pop();
        const a = pop();
        push({ k: "sel", c, a, b, t: a.t });
        continue;
      }
      if (op === 32) {
        const i = r.u32();
        const e = env[i];
        if (!e) return { why: "读了不存在的局部变量" };
        push(e);
        continue;
      }
      if (op === 33 || op === 34) {
        const i = r.u32();
        if (i >= env.length) return { why: "写了不存在的局部变量" };
        const v = pop();
        env[i] = v;
        if (op === 34) push(v);
        continue;
      }
      if (op === 65) {
        push({ k: "const", v: r.sleb(32), t: "i32" });
        continue;
      }
      if (op === 66) {
        push({ k: "const", v: r.sleb(64), t: "i64" });
        continue;
      }
      if (op === 69 || op === 80) {
        push({ k: "un", op: "eqz", a: pop(), t: "i32" });
        continue;
      }
      if (op >= 70 && op <= 79) {
        const b = pop();
        const a = pop();
        push({ k: "bin", op: CMP[op - 70], a, b, t: "i32" });
        continue;
      }
      if (op >= 81 && op <= 90) {
        const b = pop();
        const a = pop();
        push({ k: "bin", op: CMP[op - 81], a, b, t: "i32" });
        continue;
      }
      if (op >= 103 && op <= 105) {
        push({ k: "un", op: ["clz", "ctz", "popcnt"][op - 103], a: pop(), t: "i32" });
        continue;
      }
      if (op >= 106 && op <= 120) {
        const b = pop();
        const a = pop();
        push({ k: "bin", op: BIN32[op], a, b, t: "i32" });
        continue;
      }
      if (op >= 121 && op <= 123) {
        push({ k: "un", op: ["clz", "ctz", "popcnt"][op - 121], a: pop(), t: "i64" });
        continue;
      }
      if (op >= 124 && op <= 138) {
        const b = pop();
        const a = pop();
        push({ k: "bin", op: BIN32[op - 124 + 106], a, b, t: "i64" });
        continue;
      }
      if (op === 167) {
        push({ k: "un", op: "wrap", a: pop(), t: "i32" });
        continue;
      }
      if (op === 172 || op === 173) {
        push({ k: "un", op: op === 172 ? "extend_s" : "extend_u", a: pop(), t: "i64" });
        continue;
      }
      if (op >= 192 && op <= 196) {
        const a = pop();
        push({ k: "un", op: ["extend8_s", "extend16_s", "extend8_s", "extend16_s", "extend32_s"][op - 192], a, t: op <= 193 ? "i32" : "i64" });
        continue;
      }
      if (op === 2 || op === 3 || op === 4 || op === 5 || op === 12 || op === 13 || op === 14) return { why: "有分支或循环" };
      if (op === 16 || op === 17 || op === 18 || op === 19 || op === 20 || op === 21) return { why: "调用了别的函数" };
      if (op >= 40 && op <= 64 || op === 252) return { why: "读写内存" };
      if (op === 35 || op === 36) return { why: "用了全局变量" };
      if (op >= 67 && op <= 68 || op >= 91 && op <= 102 || op >= 139 && op <= 191) return { why: "有浮点运算" };
      return { why: "有不认识的指令 0x" + op.toString(16) };
    }
  } catch (e) {
    return { why: String(e?.message ?? e) };
  }
  return { why: "函数体没有结束" };
}
const bitsOf = (t) => t === "i32" ? 32 : 64;
const wrapTo = (t, v) => BigInt.asIntN(bitsOf(t), v);
const unsigned = (t, v) => BigInt.asUintN(bitsOf(t), v);
function evalExpr(e, args) {
  switch (e.k) {
    case "param":
      return wrapTo(e.t, args[e.i] ?? 0n);
    case "const":
      return wrapTo(e.t, e.v);
    case "sel":
      return evalExpr(e.c, args) !== 0n ? evalExpr(e.a, args) : evalExpr(e.b, args);
    case "un": {
      const a = evalExpr(e.a, args);
      const at = e.a.t;
      const n = bitsOf(at);
      switch (e.op) {
        case "eqz":
          return a === 0n ? 1n : 0n;
        case "clz": {
          const u = unsigned(at, a);
          let k = 0;
          for (let i = n - 1; i >= 0 && !(u >> BigInt(i) & 1n); i--) k++;
          return BigInt(k);
        }
        case "ctz": {
          const u = unsigned(at, a);
          let k = 0;
          for (let i = 0; i < n && !(u >> BigInt(i) & 1n); i++) k++;
          return BigInt(k);
        }
        case "popcnt": {
          let u = unsigned(at, a), k = 0n;
          while (u) {
            k += u & 1n;
            u >>= 1n;
          }
          return k;
        }
        case "wrap":
          return BigInt.asIntN(32, a);
        case "extend_s":
          return BigInt.asIntN(32, a);
        case "extend_u":
          return BigInt.asUintN(32, a);
        case "extend8_s":
          return wrapTo(e.t, BigInt.asIntN(8, a));
        case "extend16_s":
          return wrapTo(e.t, BigInt.asIntN(16, a));
        case "extend32_s":
          return wrapTo(e.t, BigInt.asIntN(32, a));
      }
      throw new Error("不认识的运算 " + e.op);
    }
    case "bin": {
      const a = evalExpr(e.a, args), b = evalExpr(e.b, args);
      const t = e.a.t;
      const n = bitsOf(t);
      const sh = BigInt(Number(unsigned(t, b) % BigInt(n)));
      const ua = unsigned(t, a), ub = unsigned(t, b);
      switch (e.op) {
        case "add":
          return wrapTo(t, a + b);
        case "sub":
          return wrapTo(t, a - b);
        case "mul":
          return wrapTo(t, a * b);
        case "div_s":
          if (b === 0n) throw new Error("除以 0");
          if (a === -(1n << BigInt(n - 1)) && b === -1n) throw new Error("除法溢出");
          return wrapTo(t, a / b);
        case "div_u":
          if (b === 0n) throw new Error("除以 0");
          return wrapTo(t, ua / ub);
        case "rem_s":
          if (b === 0n) throw new Error("除以 0");
          return wrapTo(t, a % b);
        case "rem_u":
          if (b === 0n) throw new Error("除以 0");
          return wrapTo(t, ua % ub);
        case "and":
          return wrapTo(t, a & b);
        case "or":
          return wrapTo(t, a | b);
        case "xor":
          return wrapTo(t, a ^ b);
        case "shl":
          return wrapTo(t, a << sh);
        case "shr_s":
          return wrapTo(t, a >> sh);
        case "shr_u":
          return wrapTo(t, ua >> sh);
        case "rotl":
          return wrapTo(t, ua << sh | ua >> (BigInt(n) - sh) % BigInt(n));
        case "rotr":
          return wrapTo(t, ua >> sh | ua << (BigInt(n) - sh) % BigInt(n));
        case "eq":
          return a === b ? 1n : 0n;
        case "ne":
          return a !== b ? 1n : 0n;
        case "lt_s":
          return a < b ? 1n : 0n;
        case "lt_u":
          return ua < ub ? 1n : 0n;
        case "gt_s":
          return a > b ? 1n : 0n;
        case "gt_u":
          return ua > ub ? 1n : 0n;
        case "le_s":
          return a <= b ? 1n : 0n;
        case "le_u":
          return ua <= ub ? 1n : 0n;
        case "ge_s":
          return a >= b ? 1n : 0n;
        case "ge_u":
          return ua >= ub ? 1n : 0n;
      }
      throw new Error("不认识的运算 " + e.op);
    }
  }
}
const SYM = {
  add: ["+", 9],
  sub: ["-", 9],
  mul: ["*", 10],
  div_s: ["/", 10],
  div_u: ["/", 10],
  rem_s: ["%", 10],
  rem_u: ["%", 10],
  and: ["&", 5],
  or: ["|", 3],
  xor: ["^", 4],
  shl: ["<<", 8],
  shr_s: [">>", 8],
  shr_u: [">>>", 8],
  eq: ["==", 6],
  ne: ["!=", 6],
  lt_s: ["<", 7],
  lt_u: ["<", 7],
  gt_s: [">", 7],
  gt_u: [">", 7],
  le_s: ["<=", 7],
  le_u: ["<=", 7],
  ge_s: [">=", 7],
  ge_u: [">=", 7]
};
const UNSIGNED = /* @__PURE__ */ new Set(["div_u", "rem_u", "lt_u", "gt_u", "le_u", "ge_u"]);
function exprText(e, names) {
  const notes = /* @__PURE__ */ new Set();
  const go = (x, outer, right) => {
    switch (x.k) {
      case "param":
        return names[x.i] ?? "参数 " + (x.i + 1);
      case "const":
        return String(x.v);
      case "sel":
        return wrapIf("(" + go(x.c, 0, false) + " ? " + go(x.a, 0, false) + " : " + go(x.b, 0, false) + ")", false);
      case "un": {
        if (x.op === "eqz") return wrapIf(go(x.a, 6, false) + " == 0", 6 < outer || right && 6 === outer);
        if (x.op === "wrap") {
          notes.add("wrap32：只留低 32 位");
          return "wrap32(" + go(x.a, 0, false) + ")";
        }
        if (x.op === "extend_s" || x.op === "extend_u") {
          if (x.op === "extend_u") notes.add("当作无符号数");
          return go(x.a, outer, right);
        }
        notes.add(x.op + "：WASM 的同名运算");
        return x.op + "(" + go(x.a, 0, false) + ")";
      }
      case "bin": {
        if (x.op === "rotl" || x.op === "rotr") {
          notes.add(x.op + "：循环" + (x.op === "rotl" ? "左" : "右") + "移");
          return x.op + "(" + go(x.a, 0, false) + ", " + go(x.b, 0, false) + ")";
        }
        const [sym, prec] = SYM[x.op];
        if (x.op === "div_s" || x.op === "div_u") notes.add("/ 是整数除法，舍去小数部分");
        if (UNSIGNED.has(x.op)) notes.add("按无符号数算");
        return wrapIf(go(x.a, prec, false) + " " + sym + " " + go(x.b, prec, true), prec < outer || right && prec === outer);
      }
    }
  };
  const wrapIf = (s, yes) => yes ? "(" + s + ")" : s;
  const text = go(e, 0, false);
  if (hasArith(e)) notes.add("按 " + (e.t === "i64" ? 64 : 32) + " 位整数算，超出时回绕");
  return { text, notes: [...notes] };
}
function hasArith(e) {
  if (e.k === "bin") return ["add", "sub", "mul", "shl"].includes(e.op) || hasArith(e.a) || hasArith(e.b);
  if (e.k === "un") return hasArith(e.a);
  if (e.k === "sel") return hasArith(e.a) || hasArith(e.b);
  return false;
}
function exprJs(e, names) {
  if (uses64(e)) return null;
  const exact = (x) => {
    switch (x.k) {
      case "param":
        return names[x.i];
      case "const":
        return String(x.v);
      case "sel":
        return "(" + truthy(x.c) + " ? " + exact(x.a) + " : " + exact(x.b) + ")";
      case "un":
        if (x.op === "eqz") return "+(" + p(exact(x.a)) + " === 0)";
        if (x.op === "clz") return "Math.clz32(" + exact(x.a) + ")";
        if (x.op === "ctz") return "(" + p(exact(x.a)) + " === 0 ? 32 : 31 - Math.clz32(" + p(exact(x.a)) + " & -" + p(exact(x.a)) + "))";
        if (x.op === "popcnt") return "popcnt32(" + exact(x.a) + ")";
        if (x.op === "extend8_s") return "(" + p(exact(x.a)) + " << 24 >> 24)";
        if (x.op === "extend16_s") return "(" + p(exact(x.a)) + " << 16 >> 16)";
        return "null";
      case "bin": {
        if (x.op === "add" || x.op === "sub") return "(" + sum(x) + ") | 0";
        const a = p(exact(x.a)), b = p(exact(x.b));
        const ua = "(" + a + " >>> 0)", ub = "(" + b + " >>> 0)";
        switch (x.op) {
          case "mul":
            return "Math.imul(" + exact(x.a) + ", " + exact(x.b) + ")";
          case "div_s":
            return "(" + a + " / " + b + " | 0)";
          case "div_u":
            return "(" + ua + " / " + ub + " | 0)";
          case "rem_s":
            return "(" + a + " % " + b + " | 0)";
          case "rem_u":
            return "(" + ua + " % " + ub + " | 0)";
          case "and":
            return "(" + a + " & " + b + ")";
          case "or":
            return "(" + a + " | " + b + ")";
          case "xor":
            return "(" + a + " ^ " + b + ")";
          case "shl":
            return "(" + a + " << " + b + ")";
          case "shr_s":
            return "(" + a + " >> " + b + ")";
          case "shr_u":
            return "(" + a + " >>> " + b + " | 0)";
          case "rotl":
            return "(" + a + " << (" + b + " & 31) | " + a + " >>> (32 - (" + b + " & 31)))";
          case "rotr":
            return "(" + a + " >>> (" + b + " & 31) | " + a + " << (32 - (" + b + " & 31)))";
          case "eq":
            return "+(" + a + " === " + b + ")";
          case "ne":
            return "+(" + a + " !== " + b + ")";
          case "lt_s":
            return "+(" + a + " < " + b + ")";
          case "gt_s":
            return "+(" + a + " > " + b + ")";
          case "le_s":
            return "+(" + a + " <= " + b + ")";
          case "ge_s":
            return "+(" + a + " >= " + b + ")";
          case "lt_u":
            return "+(" + ua + " < " + ub + ")";
          case "gt_u":
            return "+(" + ua + " > " + ub + ")";
          case "le_u":
            return "+(" + ua + " <= " + ub + ")";
          case "ge_u":
            return "+(" + ua + " >= " + ub + ")";
        }
        return "null";
      }
    }
  };
  const sum = (x) => {
    if (x.k === "bin" && (x.op === "add" || x.op === "sub")) {
      const right = x.b.k === "bin" && (x.b.op === "add" || x.b.op === "sub") ? "(" + sum(x.b) + ")" : term(x.b);
      return sum(x.a) + " " + (x.op === "add" ? "+" : "-") + " " + right;
    }
    return term(x);
  };
  const term = (x) => x.k === "param" ? names[x.i] : x.k === "const" ? x.v < 0n ? "(" + x.v + ")" : String(x.v) : p(exact(x));
  const truthy = (x) => p(exact(x)) + " !== 0";
  const p = (s) => /^[\w$.]+$/.test(s) || /^\(.*\)$/.test(s) && balanced(s.slice(1, -1)) ? s : "(" + s + ")";
  const code = exact(e);
  if (code.includes("null")) return null;
  return code;
}
function functionJs(name, e, names) {
  const body = exprJs(e, names);
  if (body === null) return null;
  const fn = /^[A-Za-z_$][\w$]*$/.test(name) ? name : "wasmExport";
  const used = names.filter((_, i) => mentions(e, i));
  return "function " + fn + "(" + names.join(", ") + ") {\n" + (used.length ? "  " + used.map((n) => n + " |= 0;").join(" ") + "\n" : "") + (body.includes("popcnt32(") ? "  const popcnt32 = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };\n" : "") + "  return " + body + ";\n}";
}
function mentions(e, i) {
  switch (e.k) {
    case "param":
      return e.i === i;
    case "const":
      return false;
    case "un":
      return mentions(e.a, i);
    case "bin":
      return mentions(e.a, i) || mentions(e.b, i);
    case "sel":
      return mentions(e.c, i) || mentions(e.a, i) || mentions(e.b, i);
  }
}
function balanced(s) {
  let d = 0;
  for (const ch of s) {
    if (ch === "(") d++;
    else if (ch === ")") {
      d--;
      if (d < 0) return false;
    }
  }
  return d === 0;
}
function uses64(e) {
  if (e.t === "i64") return true;
  if (e.k === "un") return e.a.t === "i64" || uses64(e.a);
  if (e.k === "bin") return e.a.t === "i64" || uses64(e.a) || uses64(e.b);
  if (e.k === "sel") return uses64(e.c) || uses64(e.a) || uses64(e.b);
  return false;
}
export {
  msTimestampParam as $,
  callersOf as A,
  nativeName as B,
  CallFinisher as C,
  exportedFunctions as D,
  ENTRY_READER as E,
  FN_SOURCE_MAX as F,
  wasmBytesKey as G,
  msTimestampNear as H,
  dispatchExpression as I,
  rangeCondition as J,
  reachedImports as K,
  heldPulled as L,
  wasmStringTokens as M,
  expiryText as N,
  valueLifecycle as O,
  sharedBlock as P,
  neverChanged as Q,
  rmScriptSrcs as R,
  htmlTags as S,
  secretHeaders as T,
  pickSamples as U,
  notWhole as V,
  WasmLeftovers as W,
  defaultPath as X,
  setCookieAttrs as Y,
  isDeletion as Z,
  SAMPLE_MAX as _,
  WASM_RUNTIME as a,
  utf8Text as a0,
  dataHasText as a1,
  wasmCallGraph as a2,
  functionExpr as a3,
  evalExpr as a4,
  exprText as a5,
  functionJs as a6,
  wasmFrameUrl as b,
  wasmModuleName as c,
  wasmPauseAt as d,
  wasmParams as e,
  wasmStackTop as f,
  wasmMemory as g,
  isJsonType as h,
  isWasmFrame as i,
  sampleOf as j,
  noHash as k,
  longText as l,
  heldBefore as m,
  noHits as n,
  observedRequest as o,
  parseSetCookie as p,
  stopsBefore as q,
  riverPage as r,
  sameLong as s,
  setCookieExpiry as t,
  resultExpression as u,
  readerExpression as v,
  wasmBreakpoints as w,
  samePlace as x,
  readText as y,
  readJsonOf as z
};
