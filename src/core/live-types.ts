/**
 * 2026-12-26 「复现代码」：从页面里的那个函数对象出发，把它跑起来要的东西一样样取下来。
 * 后台（debugger/live-read.ts）只读地取，面板（core/live-code.ts）决定要什么、写成代码。这里是两边说的话。
 */

/** 一个值。对象、函数是 ref（这次读取里的编号：同一个对象同一个编号），别的直接写成代码 */
export interface LiveValue {
  ref?: number;
  code?: string;
  /** 读不了。refused：V8 的只读检查没让过；unbound：没有这个名字；其余是报的错 */
  no?: string;
}

/** 函数定义的位置（CDP 的行列） */
export interface LiveAt { scriptId: string; lineNumber: number; columnNumber: number }

export type LiveNode =
  /** 页面自己的函数、类 */
  | { kind: 'fn'; source: string; at: LiveAt | null }
  /** 标准内置的对象、函数，在哪都有：Array.prototype.push、Math */
  | { kind: 'builtin'; path: string }
  /** 浏览器给的：name 是它在页面全局里的名字（document、btoa），没有名字的 null */
  | { kind: 'host'; name: string | null; cls: string }
  | { kind: 'bound'; target: LiveValue; self: LiveValue; args: LiveValue[] }
  /** 能直接写成代码的（日期、正则） */
  | { kind: 'code'; code: string }
  /** sub：V8 给的细分（array、map、set、typedarray……） */
  | { kind: 'object'; cls: string; sub: string };

export interface LiveProp {
  key: string;
  /** 键是 Symbol 时，它的写法 */
  symbol?: string;
  value?: LiveValue;
  get?: LiveValue;
  set?: LiveValue;
  enumerable: boolean;
}

/** keys：只要这几个属性，沿原型链找；null：它自己的全部属性 */
export interface LiveAsk {
  /** 在停着的那一帧里读这些名字 */
  names?: string[];
  nodes?: number[];
  /** 这个函数看得到的这些名字：先看它的闭包，再看页面全局 */
  vars?: { ref: number; names: string[] }[];
  props?: { ref: number; keys: string[] | null }[];
  /** 是纯数据的，写成 JSON */
  data?: number[];
  /** Map、Set 里的 */
  entries?: number[];
}
export interface LiveProps {
  proto: LiveValue;
  /** holder：这个属性在哪个对象上（它自己，或者原型链上的）；没有这个属性的不在里面 */
  props: (LiveProp & { holder: number })[];
}
export interface LiveReply {
  names: LiveValue[];
  nodes: LiveNode[];
  vars: (LiveValue & { global?: true })[][];
  props: LiveProps[];
  data: (string | null)[];
  entries: (LiveValue[] | null)[];
}
export type LiveOp =
  | { op: 'open'; frameIndex: number; pauseId: number; exprs: string[]; /** 在页面里把 this 写成 JSON 的函数（live-code.ts 的 DATA_FN） */ dataFn: string }
  | { op: 'read'; id: number; ask: LiveAsk }
  | { op: 'close'; id: number };
export type LiveAnswer = { ok: true; id: number; values?: LiveValue[]; reply?: LiveReply } | { ok: false; error: string };
/** 停着的那一帧里的一次调用，各部分怎么写（已解码的换成值）。args：只知道是哪个函数、不知道怎么调用的 null */
export interface LiveCall { frameIndex: number; pauseId: number; callee: string; self: string | null; key: string | null; args: string[] | null }
