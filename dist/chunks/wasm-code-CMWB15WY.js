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
  dataHasText as A,
  neverChanged as B,
  functionExpr as C,
  evalExpr as D,
  ENTRY_READER as E,
  FN_SOURCE_MAX as F,
  exprText as G,
  functionJs as H,
  wasmCallGraph as I,
  msTimestampParam as J,
  WasmLeftovers as W,
  WASM_RUNTIME as a,
  wasmFrameUrl as b,
  wasmModuleName as c,
  wasmPauseAt as d,
  wasmParams as e,
  wasmStackTop as f,
  wasmMemory as g,
  readerExpression as h,
  isWasmFrame as i,
  exportedFunctions as j,
  wasmBytesKey as k,
  dispatchExpression as l,
  rangeCondition as m,
  noHits as n,
  msTimestampNear as o,
  parseSetCookie as p,
  reachedImports as q,
  resultExpression as r,
  setCookieExpiry as s,
  defaultPath as t,
  setCookieAttrs as u,
  isDeletion as v,
  wasmBreakpoints as w,
  expiryText as x,
  valueLifecycle as y,
  sharedBlock as z
};
