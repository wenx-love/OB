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
export {
  ENTRY_READER as E,
  FN_SOURCE_MAX as F,
  readerExpression as a,
  rangeCondition as b,
  sharedBlock as c,
  dispatchExpression as d,
  expiryText as e,
  msTimestampParam as m,
  resultExpression as r,
  setCookieExpiry as s,
  valueLifecycle as v
};
