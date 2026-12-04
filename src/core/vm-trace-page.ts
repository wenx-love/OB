/**
 * 2026-12-04 路线第 6 项：虚拟机记录在页面里求值的表达式（只读，throwOnSideEffect 下求值）与记录的格式。
 * 不依赖 Babel：后台（service worker）也用它。说明见 vm-trace.ts
 */

// ── 预览：在页面里只读地把值写成 JSON ──

/** ["s", 字符串, 原长（截断时才有）] | ["n", "数字"] | ["b", 布尔] | ["u"] | ["z"] | ["g", "bigint"] | ["y"] | ["f", 函数名] | ["a", 长度, 各项?] | ["t", 类型, 长度, 各项] | ["o", 类型] | ["x", 读不到的原因] */
export type Preview = [string, ...unknown[]];

/** 页面里的预览函数（只读：只读属性、建临时数组；throwOnSideEffect 下求值） */
export const PREVIEW_SRC = 'var D=2000;function P(v,d){var t=typeof v;if(t==="string")return v.length>D?["s",v.slice(0,D),v.length]:["s",v];if(t==="number")return["n",String(v)];if(t==="boolean")return["b",v];if(t==="undefined")return["u"];if(v===null)return["z"];if(t==="bigint")return["g",String(v)];if(t==="symbol")return["y"];if(t==="function")return["f",String(v.name)];if(Array.isArray(v)){if(d)return["a",v.length];var o=[],n=Math.min(v.length,64);for(var i=0;i<n;i++)o.push(P(v[i],1));return["a",v.length,o];}if(ArrayBuffer.isView(v)&&typeof v.length==="number"){var q=[],m=Math.min(v.length,512);for(var j=0;j<m;j++)q.push(v[j]);return["t",Object.prototype.toString.call(v),v.length,q];}return["o",Object.prototype.toString.call(v)];}function T(f){try{return P(f())}catch(e){return["x",String(e&&e.message||e).slice(0,120)]}}function L(f){try{var A=f(),o=[],n=Math.min(A.length,32);for(var i=0;i<n;i++)o.push(P(A[i]));return o}catch(e){return[["x",String(e&&e.message||e).slice(0,120)]]}}';

const thunk = (expr: string): string => 'function(){return (' + expr + ')}';

/** 调用点读法：调用时停下的那一帧里求值，返回 JSON：{ r: 接收者, a: [参数…], pc?: 指令指针 } */
export interface ReaderParts { receiver: string | null; args: string[] | null; spread: string | null; pc: string | null }

export function readerExpression(parts: ReaderParts): string {
  const recv = parts.receiver === null ? '["u"]' : 'T(' + thunk(parts.receiver) + ')';
  const args = parts.spread !== null ? 'L(' + thunk(parts.spread) + ')' : parts.args === null ? '[["x","参数里有 ... 展开，不读"]]' : '[' + parts.args.map((a) => (a === '' ? '["x","这个参数含时间或随机数，重新求值会变，不读"]' : 'T(' + thunk(a) + ')')).join(',') + ']';
  const pc = parts.pc ? ',pc:T(' + thunk(parts.pc) + ')' : '';
  return '(function(){' + PREVIEW_SRC + 'return JSON.stringify({r:' + recv + ',a:' + args + pc + '})})()';
}

/** 被调用的是页面自己的函数（例如页面把 btoa 换成了自己的包装）：断点停在它的入口，参数就是 this 与 arguments */
export const ENTRY_READER = '(function(){' + PREVIEW_SRC + 'var a=arguments;return JSON.stringify({r:T(function(){return this}),a:L(function(){return a})})}).call(this)';

/** 单步越过调用之后读结果 */
export function resultExpression(expr: string): string {
  return '(function(){' + PREVIEW_SRC + 'return JSON.stringify(T(' + thunk(expr) + '))})()';
}

/** 逐条记录：在取指语句处读 [pc, 操作码, 栈顶, 次栈顶, 栈深] */
export function dispatchExpression(vm: { pc: string; opcode: string; stack: string | null }): string {
  const s = vm.stack;
  const top = s ? 'T(' + thunk(s + '[' + s + '.length-1]') + '),T(' + thunk(s + '[' + s + '.length-2]') + '),T(' + thunk(s + '.length') + ')' : '["u"],["u"],["u"]';
  return '(function(){' + PREVIEW_SRC + 'return JSON.stringify([T(' + thunk(vm.pc) + '),T(' + thunk(vm.opcode) + '),' + top + '])})()';
}

/** 指令地址范围的断点条件（只读局部变量与数字比较，不调用任何函数） */
export function rangeCondition(pc: string, from: number | null, to: number | null): string | undefined {
  const parts: string[] = [];
  if (from !== null) parts.push('(' + pc + ')>=' + from);
  if (to !== null) parts.push('(' + pc + ')<=' + to);
  return parts.length ? parts.join('&&') : undefined;
}


export interface VmTraceRow {
  seq: number;
  /** 从开始记录算起的毫秒 */
  t: number;
  kind: 'native' | 'op' | 'wasm';
  /** native：函数名；op：解释器的序号 */
  label: string;
  /** 调用方（native）或取指语句（op）的位置，CDP 坐标 */
  scriptId: string;
  lineNumber: number;
  columnNumber: number;
  fn: string;
  /** 页面里读到的 JSON（native：{ r, a, pc }；op：[pc, 操作码, 栈顶, 次栈顶, 栈深]） */
  data?: string;
  /** 单步越过后读到的结果（JSON 预览） */
  result?: string;
  /** 2026-12-04 路线第 7 项（wasm）：数字参数当作内存地址读到的字节 { 参数序号: [字节…] }、返回值当地址读到的字节 */
  mem?: string;
  memResult?: string;
  error?: string;
}
