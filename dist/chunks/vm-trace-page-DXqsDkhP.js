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
  dispatchExpression as d,
  resultExpression as r
};
