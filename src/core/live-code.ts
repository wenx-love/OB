/**
 * 2026-12-26 用户（mashangpa 第 10 题，选中 hoo 点「复现代码」）：「明明是标准的SHA256」。
 *
 * 从代码上切（function-export.ts）看不到运行时才接上的东西：立即执行函数挂到全局上的 sha256、X.prototype.update = …、
 * 同一段代码建出的好几个闭包、作参数传进来的函数。页面停着的时候这些都在内存里：从这次调用的那个函数对象出发，
 * 它用到哪个名字，就取那个名字此刻的值；值是函数的接着取它用到的，是对象的只取用到的属性（看不出用到哪些的整个取），
 * 直到只剩标准内置的和浏览器给的。取来的写成代码，形状和 planFunctionExport 给的一样，后面的核对、写文件不分是哪一种。
 */
import * as t from '@babel/types';
import { parseCode } from './parser.js';
import { generate } from './transforms/_common.js';
import type { FnText, NameUse } from './live-text.js';
import type { LiveAsk, LiveNode, LiveProp, LiveReply, LiveValue } from './live-types.js';
import { EXPORT_BUILTINS, pageJsonExpression, valueCode, type ExportExternal, type ExportPlan, type ExportReject, type ExportValues } from './function-export.js';
import { cryptoJsHeads, jsencryptLike } from './bundled-libs.js';
import { SM2_API, type LibName } from './repro-code.js';

/**
 * 在页面里把 this 写成 JSON。写成 JSON 会变样的不当数据，一样样取：undefined、NaN、-0、没有的下标、没有原型的；
 * 有不可枚举的属性的（babel 把类的方法定义成这样，只看 JSON 是个空对象）、类的实例和 Map 这些（原型不是普通对象的）、数组上还挂着别的的
 */
export const DATA_FN = 'function () { JSON.stringify(this, function (k, v) { var o = this[k]; if (o === undefined || typeof o === "number" && (o !== o || o === 1 / 0 || o === -1 / 0 || o === 0 && 1 / o < 0)) throw new Error("ob-not-data"); if (o && typeof o === "object") { if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer) return 0; if (typeof o.toJSON === "function" || Object.getOwnPropertySymbols(o).length) throw new Error("ob-not-data"); var p = Object.getPrototypeOf(o), a = Array.isArray(o); if (p !== null && a) p = Object.getPrototypeOf(p); if (p === null || Object.getPrototypeOf(p) !== null || Object.getOwnPropertyNames(o).length !== Object.keys(o).length + (a ? 1 : 0) || a && Object.keys(o).length !== o.length) throw new Error("ob-not-data"); } return v; }); return ' + pageJsonExpression('this') + '; }';

/** 函数的代码，names：free 里每个名字在页面里的原名；unit：它在哪份代码里（同一处声明的变量是同一个）；page：是页面的原文，不是还原后的 */
export interface LiveText extends FnText { names: string[]; unit: string; page: boolean }
export interface LivePage {
  read(ask: LiveAsk): Promise<LiveReply>;
  /** 这几个函数的代码。plain：不用还原后的，用页面的原文 */
  texts(fns: Extract<LiveNode, { kind: 'fn' }>[], plain: boolean): Promise<(LiveText | null)[]>;
}
export interface LiveRoot {
  /** 代码里叫它什么；它是对象的方法时，对象叫什么 */
  name: string;
  owner: string;
  fn: LiveValue;
  self: LiveValue | null;
  key: string | null;
  args: LiveValue[];
  /** 不是页面里的函数，是停着的那一帧里的一个表达式（live-text.ts 的 exprText）：fn 写 { ref: EXPR_REF } */
  expr?: FnText & { names: string[] };
}
export const EXPR_REF = -1;
/** args：这次调用的每个参数写成的代码；lost：没能带上的（页面对象……） */
export interface LivePlan { plan: ExportPlan; values: ExportValues; args: string[]; lost: string[]; /** 没读到的名字，为什么 */ why: Map<string, string>; /** 它是对象的方法时，那个对象在代码里叫什么 */ owner: string | null; /** 代码里的变量，和它们在页面（还原后）的代码里原来叫什么 */ named: { name: string; base: string }[]; /** 带名字的函数，和它们在页面里是哪一个 */ fns: { name: string; ref: number; params: number }[] }
export interface LiveOptions {
  /** 这几个函数不照页面的写，换成这段代码（认出是标准算法的）；libs：换上的代码里用到的库 */
  instead?: Map<number, { code: string; libs: { name: string; lib: LibName }[] }>;
  /** 页面自己的 crypto-js、jsencrypt 也照页面的写，不换成 require */
  ownLibs?: boolean;
  alive?: () => boolean;
}

const FN_MAX = 500, OBJ_MAX = 4000, CODE_MAX = 2_500_000, ROUND_MAX = 400, TIME_MAX = 25_000;
const PATCHED = ['String', 'Array', 'Number', 'Date', 'Object', 'Function', 'RegExp', 'Boolean'];
const WINDOW_NAMES = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);
const CJS_KEYS = ['lib', 'enc', 'algo'], RSA_KEYS = ['setPublicKey', 'setPrivateKey', 'getPublicKey', 'encrypt', 'decrypt'];
/** 函数自带的、不用写的 */
const FN_OWN = /^(?:length|name|arguments|caller|prototype)$/;

type End = NameUse['end'] | 'exist';
interface Task { ref: number; path: string[]; end: End; arg?: string }
interface Var { id: number; base: string; name: string; value: LiveValue; global: boolean; uses: Set<string> }
interface Obj {
  ref: number;
  node?: LiveNode;
  /** 函数的代码；null：读不懂。plain：用页面的原文 */
  text?: LiveText | null;
  plain: boolean;
  /** text.free 里的名字各自是哪个变量；null：照原样写 */
  vars?: (Var | null)[];
  /** 看过的属性（known：自己的都看过了；asked：看过没有的也在里面） */
  props: Map<string, LiveProp>;
  asked: Set<string>;
  known: boolean;
  /** 从它的原型链上找到的：属性 → 在哪个对象上 */
  via: Map<string, number>;
  proto?: LiveValue;
  /** 要写出来的属性（all：全部） */
  emit: Set<string>;
  all: boolean;
  json?: string | null;
  entries?: LiveValue[] | null;
  /** 是哪个函数自带的 prototype；不是的 -1 */
  of?: number;
  lib?: LibName | null;
  /** 打包工具的模块加载函数：用到的编号 → 模块；tables：它闭包里的变量 */
  modules?: Map<string, LiveValue | null>;
  tables?: LiveValue[];
  done: Set<string>;
}
class Need {
  nodes = new Set<number>(); texts = new Set<number>(); vars = new Set<number>(); data = new Set<number>(); entries = new Set<number>();
  /** null：自己的全部属性 */
  props = new Map<number, Set<string> | null>();
  key(ref: number, keys: string[] | null): false {
    const had = this.props.get(ref);
    if (had !== null) this.props.set(ref, keys === null ? null : new Set([...(had ?? []), ...keys]));
    return false;
  }
}
class Stop extends Error {}

export async function planLiveExport(page: LivePage, root: LiveRoot, o: LiveOptions = {}): Promise<LivePlan | ExportReject> {
  try { return await new Live(page, root, o).run(); } catch (e) { if (e instanceof Stop) return { ok: false, message: e.message }; throw e; }
}

class Live {
  private readonly objs = new Map<number, Obj>();
  private readonly vars = new Map<string, Var>();
  private tasks: Task[] = [];
  /** 哪个函数被当成哪个对象的方法调用 */
  private readonly callers: { fn: number; self: number }[] = [];
  /** 用到的浏览器环境：名字 → 用法 */
  private readonly host = new Map<string, Set<string>>();
  /** window.xxx 里页面自己放上去的（和 Node 也有的） */
  private readonly onWindow = new Map<string, LiveValue>();
  private windowUsed = false;
  /** 照原样写的名字：不能被别的变量盖住 */
  private readonly bare = new Set<string>();
  /** 没读到的名字 */
  private readonly missing = new Map<string, ExportExternal>();
  private readonly why = new Map<string, string>();
  private readonly lost = new Set<string>();
  /** 代码里用到的属性名；和已经在内置对象上找过的 */
  private readonly members = new Set<string>();
  private readonly looked = new Set<string>();
  private readonly patches: { path: string; prop: LiveProp }[] = [];
  private readonly t0 = Date.now();
  constructor(private readonly page: LivePage, private readonly root: LiveRoot, private readonly o: LiveOptions) {}

  private obj(ref: number): Obj {
    let x = this.objs.get(ref);
    if (!x) {
      if (this.objs.size >= OBJ_MAX) throw new Stop('它牵涉到的页面对象超过 ' + OBJ_MAX + ' 个，太大了，切不出来');
      this.objs.set(ref, x = { ref, plain: false, props: new Map(), asked: new Set(), known: false, via: new Map(), emit: new Set(), all: false, done: new Set() });
    }
    return x;
  }
  private node(v: LiveValue | undefined): LiveNode | undefined { return v?.ref === undefined ? undefined : this.obj(v.ref).node; }
  private want(v: LiveValue | undefined, path: string[], end: End, arg?: string): void {
    if (v?.ref === undefined) return;
    const x = this.obj(v.ref), key = path.join('\u0000') + '\u0001' + end + (arg ?? '');
    if (x.done.has(key)) return;
    x.done.add(key);
    this.tasks.push({ ref: v.ref, path, end, ...(arg !== undefined ? { arg } : {}) });
  }

  async run(): Promise<LivePlan | ExportReject> {
    const { root } = this;
    if (root.fn.ref === undefined) throw new Stop('读不到这个函数');
    if (root.args.some((x) => x.no !== undefined)) throw new Stop('这次调用的参数没有读全');
    const fn = this.obj(root.fn.ref);
    if (root.expr) {
      fn.node = { kind: 'fn', source: root.expr.code, at: null };
      fn.text = { ...root.expr, unit: 'frame', page: true };
      this.bind(fn, (await this.page.read({ names: root.expr.names })).names);
    }
    this.want(root.fn, [], 'call');
    for (const a of root.args) this.want(a, [], 'value');
    await this.settle();
    if (fn.node?.kind !== 'fn') throw new Stop(fn.node?.kind === 'object' ? '这个函数是 Proxy，切不出来' : '它不是页面自己写的函数');
    if (!fn.text) throw new Stop('读不懂这个函数的代码');
    if (fn.text.odd) throw new Stop(fn.text.odd + '，单独切不出来');
    // 用到了 this 的，连它所在的对象一起
    const method = root.self?.ref !== undefined && root.key !== null && fn.text.self.length > 0;
    if (method) { this.want(root.self!, [root.key!], 'call'); await this.settle(); }
    await this.patched();
    return new Writer(this.objs, [...this.vars.values()], root, method, { host: this.host, onWindow: this.onWindow, windowUsed: this.windowUsed, bare: this.bare, missing: [...this.missing.values()], lost: this.lost, patches: this.patches, why: this.why }, this.o.instead ?? new Map()).write();
  }

  // ── 取 ──
  private async settle(): Promise<void> {
    for (let round = 0; this.tasks.length; round++) {
      if (this.o.alive && !this.o.alive()) throw new Stop('已经在做别的');
      if (round > ROUND_MAX || Date.now() - this.t0 > TIME_MAX) throw new Stop('它牵涉到的页面代码太多，没能都取下来');
      const need = new Need(), later: Task[] = [], batch = this.tasks;
      this.tasks = [];
      for (const k of batch) if (!this.step(k, need)) later.push(k);
      this.tasks.push(...later);
      if (later.length) await this.load(need);
    }
  }
  private async load(need: Need): Promise<void> {
    if (need.texts.size) {
      for (const plain of [false, true]) {
        const some = [...need.texts].map((r) => this.obj(r)).filter((x) => x.plain === plain);
        if (!some.length) continue;
        const got = await this.page.texts(some.map((x) => x.node as Extract<LiveNode, { kind: 'fn' }>), plain);
        some.forEach((x, i) => { x.text = got[i]; });
      }
      const all = [...this.objs.values()].filter((x) => x.text);
      if (all.length > FN_MAX) throw new Stop('它牵涉到的页面函数超过 ' + FN_MAX + ' 个，太大了，切不出来');
      if (all.reduce((n, x) => n + x.text!.code.length, 0) > CODE_MAX) throw new Stop('它牵涉到的页面代码太多，切不出来');
    }
    const vars = [...need.vars].map((r) => this.obj(r)), props = [...need.props], ask = {
      nodes: [...need.nodes], data: [...need.data], entries: [...need.entries],
      vars: vars.map((x) => ({ ref: x.ref, names: x.text!.names })), props: props.map(([ref, keys]) => ({ ref, keys: keys && [...keys] })),
    };
    if (!Object.values(ask).some((x) => x.length)) return;
    const r = await this.page.read(ask);
    ask.nodes.forEach((ref, i) => { this.obj(ref).node = r.nodes[i]; });
    ask.data.forEach((ref, i) => { this.obj(ref).json = r.data[i]; });
    ask.entries.forEach((ref, i) => { this.obj(ref).entries = r.entries[i]; });
    vars.forEach((x, i) => { if (x.modules) x.tables = r.vars[i]; else this.bind(x, r.vars[i]); });
    props.forEach(([ref, keys], i) => {
      const x = this.obj(ref), got = r.props[i];
      x.proto = got.proto;
      if (!keys) x.known = true;
      for (const k of keys ?? []) x.asked.add(k);
      for (const p of got.props) { this.obj(p.holder).props.set(p.symbol ?? p.key, p); if (p.holder !== ref) x.via.set(p.key, p.holder); }
    });
  }
  /** 一件事做完了没有；还缺什么记在 need 里 */
  private step(k: Task, need: Need): boolean {
    const x = this.obj(k.ref), n = x.node;
    if (!n) { need.nodes.add(k.ref); return false; }
    if (this.o.instead?.has(k.ref) || n.kind === 'builtin' || n.kind === 'code') return true;
    if (n.kind === 'host') {
      if (n.name === 'window' && (k.path.length || k.end === 'typeof' || k.end === 'write')) return this.windowUse(k, need);
      if (n.name !== null) this.hostUse(n.name, k.path);
      return true;
    }
    if (n.kind === 'bound') { this.want(n.target, [], 'value'); for (const v of [n.self, ...n.args]) this.want(v, [], 'value'); return true; }
    if (n.kind === 'fn') {
      if (x.text === undefined) { need.texts.add(k.ref); return false; }
      if (x.text === null) return true;
      if (x.modules === undefined && isLoader(x.text)) x.modules = new Map();
    }
    if (!this.o.ownLibs && x.lib === undefined) { const seen = this.library(x, k, need); if (!seen) return false; }
    if (x.lib) return true;
    if (x.modules) { if (k.end === 'call' && !k.path.length) return this.moduleUse(x, k.arg, need); }
    else if (n.kind === 'fn' && x.vars === undefined) { need.vars.add(k.ref); return false; }
    // class A extends B：B 是类的原型
    if (n.kind === 'fn' && x.text!.base) { if (x.proto === undefined) return need.key(x.ref, []); this.want(x.proto, [], 'new'); }
    if (k.end === 'exist' || (!k.path.length && (k.end === 'typeof' || k.end === 'write'))) return this.exists(x, need);
    // 数组、Map 这些，用到它的哪个属性都要连里面的东西一起
    if (k.path.length && !(n.kind === 'object' && n.sub)) return this.member(x, k, need);
    if (n.kind === 'object') return this.whole(x, n, need);
    return k.end === 'call' || this.wholeFn(x, k.end === 'new', need);
  }
  /** x.path… */
  private member(x: Obj, k: Task, need: Need): boolean {
    const key = k.path[0], last = k.path.length === 1;
    if (last && k.end === 'write') return this.exists(x, need);
    if (!x.known && !x.asked.has(key)) return need.key(x.ref, [key]);
    if (x.known && !x.props.has(key) && !x.asked.has(key)) return need.key(x.ref, [key]);
    this.want({ ref: x.ref }, [], 'exist');
    const on = x.props.has(key) ? x : x.via.has(key) ? this.obj(x.via.get(key)!) : null, p = on?.props.get(key);
    // 页面里也没有：和页面一样是 undefined
    if (!on || !p) return true;
    if (on !== x) {
      if (!on.node) { need.nodes.add(on.ref); return false; }
      // 内置的方法（hasOwnProperty、toString）看的是整个对象；函数的 call、apply 不看
      if (on.node.kind !== 'fn' && on.node.kind !== 'object') { if (x.node!.kind === 'object') this.want({ ref: x.ref }, [], 'value'); return true; }
      this.want({ ref: on.ref }, [], 'exist');
    }
    on.emit.add(key);
    if (p.get || p.set) { this.method(p.get, x.ref); this.method(p.set, x.ref); }
    else if (last && k.end === 'call') this.method(p.value, x.ref, k.arg);
    else this.want(p.value, k.path.slice(1), k.end, k.arg);
    return true;
  }
  /** v 是 self 这个对象的方法：它的代码，和它从 this 上取的 */
  private method(v: LiveValue | undefined, self: number, arg?: string): void {
    if (v?.ref === undefined) return;
    this.want(v, [], 'call', arg);
    if (this.callers.some((c) => c.fn === v.ref && c.self === self)) return;
    this.callers.push({ fn: v.ref, self });
    const f = this.obj(v.ref);
    if (f.text && f.vars) this.passThis(f.text, self);
  }
  private passThis(text: LiveText, self: number): void { for (const u of text.self) this.want({ ref: self }, u.path, u.end, u.arg); }
  /** 只要它在：知道它的原型，是哪个函数自带的 prototype */
  private exists(x: Obj, need: Need): boolean {
    if (x.node!.kind !== 'object') return true;
    if (x.proto === undefined) return need.key(x.ref, []);
    this.want(x.proto, [], 'exist');
    return this.owned(x, need);
  }
  /** x 是不是某个函数自带的 prototype（constructor 是它，它的 prototype 又是 x） */
  private owned(x: Obj, need: Need): boolean {
    if (x.of !== undefined) return true;
    if (!x.known && !x.asked.has('constructor')) return need.key(x.ref, ['constructor']);
    const c = x.props.get('constructor')?.value;
    if (c?.ref === undefined) { x.of = -1; return true; }
    const f = this.obj(c.ref);
    if (!f.node) { need.nodes.add(c.ref); return false; }
    if (f.node.kind !== 'fn') { x.of = -1; return true; }
    if (!f.known && !f.asked.has('prototype')) return need.key(c.ref, ['prototype']);
    x.of = f.props.get('prototype')?.value?.ref === x.ref ? c.ref : -1;
    if (x.of >= 0) this.want(c, [], 'call');
    return true;
  }
  /** 对象上（原型链上）的值：函数可能被当方法调用 */
  private each(x: Obj, skip: RegExp | null): void {
    x.all = true;
    for (const p of x.props.values()) {
      if (skip && !p.symbol && skip.test(p.key)) continue;
      if (p.get || p.set) { this.method(p.get, x.ref); this.method(p.set, x.ref); } else { this.want(p.value, [], 'value'); this.method(p.value, x.ref); }
    }
  }
  private whole(x: Obj, n: Extract<LiveNode, { kind: 'object' }>, need: Need): boolean {
    if (n.sub === 'map' || n.sub === 'set') {
      if (x.entries === undefined) { need.entries.add(x.ref); return false; }
      for (const v of x.entries ?? []) this.want(v, [], 'value');
      return true;
    }
    if (n.sub === '' ? n.cls === 'Object' : /^(?:array|typedarray|arraybuffer)$/.test(n.sub)) {
      if (x.json === undefined) { need.data.add(x.ref); return false; }
      if (x.json !== null) return true;
    }
    // Promise、WeakMap、Proxy 这些取不出来
    if (n.sub && n.sub !== 'array' && n.sub !== 'error') return true;
    if (!x.known) return need.key(x.ref, null);
    this.each(x, n.sub === 'array' ? /^length$/ : null);
    this.want(x.proto, [], 'value');
    return n.sub ? true : this.owned(x, need);
  }
  private wholeFn(x: Obj, made: boolean, need: Need): boolean {
    if (!x.known) return need.key(x.ref, null);
    this.each(x, FN_OWN);
    this.want(x.proto, [], 'value');
    const pv = x.props.get('prototype')?.value;
    if (pv?.ref === undefined) return true;
    const p = this.obj(pv.ref);
    if (!p.node) { need.nodes.add(p.ref); return false; }
    if (p.node.kind !== 'object') return true;
    if (!p.known) return need.key(p.ref, null);
    // 当值传走的普通函数：prototype 上没有东西的不带
    const up = this.node(p.proto);
    if (p.proto?.ref !== undefined && !up) { need.nodes.add(p.proto.ref); return false; }
    if (made || [...p.props.values()].some((q) => q.key !== 'constructor' || q.symbol) || !(up?.kind === 'builtin' && up.path === 'Object.prototype')) this.want(pv, [], 'value');
    else p.of = x.ref;
    return true;
  }
  /** 页面加载的 crypto-js、jsencrypt：用户本地有，写成 require。看过了 true（x.lib 是哪一个） */
  private library(x: Obj, k: Task, need: Need): boolean {
    if (x.node!.kind === 'object' || k.path.length) {
      if (k.path.length && SM2_API.includes(k.path[0])) {
        if (!x.known && !SM2_API.every((a) => x.asked.has(a))) return need.key(x.ref, SM2_API);
        x.lib = SM2_API.filter((a) => x.props.has(a)).length >= 4 ? 'sm-crypto' : null;
        return true;
      }
      if (!k.path.length || !cryptoJsHeads([k.path[0]])) return true;
      if (!x.known && !CJS_KEYS.every((a) => x.asked.has(a))) return need.key(x.ref, CJS_KEYS);
      x.lib = CJS_KEYS.every((a) => x.props.get(a)?.value?.ref !== undefined) ? 'crypto-js' : null;
      return true;
    }
    if (k.end !== 'new') return true;
    if (!x.known && !x.asked.has('prototype')) return need.key(x.ref, ['prototype']);
    const pv = x.props.get('prototype')?.value;
    if (pv?.ref === undefined) { x.lib = null; return true; }
    const p = this.obj(pv.ref);
    if (!RSA_KEYS.every((a) => p.asked.has(a))) return need.key(p.ref, RSA_KEYS);
    x.lib = jsencryptLike(RSA_KEYS.filter((a) => p.props.has(a) || p.via.has(a))) ? 'jsencrypt' : null;
    return true;
  }
  /** webpack 的 n(123)：加载过的模块留在它闭包里的一个表里，找哪个变量[编号].exports 有值 */
  private moduleUse(x: Obj, id: string | undefined, need: Need): boolean {
    if (id === undefined) { this.lost.add('按编号加载模块的函数，编号是算出来的'); return true; }
    if (x.modules!.has(id)) return true;
    if (!x.tables) { need.vars.add(x.ref); return false; }
    const key = String(JSON.parse(id)), refs = [...new Set(x.tables.flatMap((v) => (v.ref === undefined || v.ref === x.ref ? [] : [v.ref])))];
    const fresh = refs.filter((r) => !this.obj(r).node);
    if (fresh.length) { for (const r of fresh) need.nodes.add(r); return false; }
    const tables = refs.map((r) => this.obj(r)).filter((q) => q.node!.kind === 'object'), unseen = tables.filter((q) => !q.asked.has(key));
    if (unseen.length) { for (const q of unseen) need.key(q.ref, [key]); return false; }
    for (const q of tables) {
      const m = q.props.get(key)?.value;
      if (m?.ref === undefined) continue;
      const mod = this.obj(m.ref);
      if (!mod.node) { need.nodes.add(m.ref); return false; }
      if (mod.node.kind !== 'object') continue;
      if (!mod.asked.has('exports')) return need.key(m.ref, ['exports']);
      const e = mod.props.get('exports')?.value;
      if (!e) continue;
      x.modules!.set(id, e);
      this.want(e, [], 'value');
      return true;
    }
    x.modules!.set(id, null);
    this.lost.add('还没有加载的模块 ' + id);
    return true;
  }

  // ── 名字 ──
  private bind(x: Obj, got: LiveReply['vars'][number]): void {
    const text = x.text!;
    // 还原后的代码里有个名字在它的闭包里找不到：两边对不上，改用页面的原文
    if (!text.page && text.free.some((f, i) => f.decl >= 0 && got[i].no === 'unbound')) { x.plain = true; x.text = undefined; return; }
    x.vars = text.free.map((f, i) => this.variable(f, text.names[i], text.unit, got[i]));
    for (const m of text.members) this.members.add(m);
    for (const u of text.own) this.want({ ref: x.ref }, u.path, u.end, u.arg);
    for (const c of this.callers) if (c.fn === x.ref) this.passThis(text, c.self);
  }
  private variable(f: LiveText['free'][number], orig: string, unit: string, v: LiveReply['vars'][number][number]): Var | null {
    if (v.no !== undefined || (v.global && orig === 'console')) {
      this.bare.add(f.name);
      // 页面里也没有的全局名字：和页面一样，跑到那里就是没有
      if (v.no === undefined || (v.no === 'unbound' && f.decl < 0)) return null;
      const had = this.missing.get(f.name) ?? { name: f.name, kind: f.decl < 0 ? 'global' as const : 'closure' as const, declStart: -1, uses: [] };
      had.uses = [...new Set([...had.uses, ...f.uses.map((u) => [f.name, ...u.path].join('.'))])].slice(0, 8);
      this.missing.set(f.name, had);
      this.why.set(f.name, v.no === 'refused' ? 'V8 认为读它会有副作用，没有读' : v.no === 'unbound' ? '页面里现在没有这个名字' : v.no);
      return null;
    }
    const key = (v.global ? 'g:' + orig : unit + ':' + (f.decl >= 0 ? f.decl : orig)) + '|' + (v.ref ?? v.code);
    let one = this.vars.get(key);
    if (!one) this.vars.set(key, one = { id: this.vars.size, base: f.name, name: '', value: v.ref !== undefined ? { ref: v.ref } : { code: v.code }, global: !!v.global, uses: new Set() });
    for (const u of f.uses) { one.uses.add(u.path.join('.')); this.want(v, u.path, u.end, u.arg); }
    return one;
  }
  private hostUse(name: string, path: string[]): void {
    if (EXPORT_BUILTINS.has(name)) { this.bare.add(name); return; }
    this.host.set(name, new Set([...(this.host.get(name) ?? []), [name, ...path].join('.')]));
  }
  /** window.xxx：页面自己放上去的一起带走，浏览器给的算环境 */
  private windowUse(k: Task, need: Need): boolean {
    const key = k.path[0], x = this.obj(k.ref), rest = k.path.slice(1);
    this.windowUsed = true;
    if (!k.path.length || (k.end === 'write' && !rest.length)) return true;
    if (WINDOW_NAMES.has(key)) { if (rest.length) this.want({ ref: k.ref }, rest, k.end, k.arg); else if (k.end === 'value') this.hostUse('window', [key]); return true; }
    if (!x.asked.has(key)) return need.key(k.ref, [key]);
    const p = x.props.get(key);
    if (!p && !x.via.has(key)) return true;
    if (!p || p.get) { this.hostUse('window', k.path); return true; }
    const v = p.value!, n = this.node(v);
    if (v.ref !== undefined && !n) { need.nodes.add(v.ref); return false; }
    if (n?.kind === 'host' && !(n.name !== null && EXPORT_BUILTINS.has(n.name))) { this.hostUse('window', k.path); return true; }
    this.onWindow.set(key, v);
    this.want(v, rest, k.end, k.arg);
    return true;
  }
  /** 页面给内置对象加的方法（String.prototype.format），取来的代码里用到了的 */
  private async patched(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      const fresh = [...this.members].filter((m) => !this.looked.has(m));
      if (!fresh.length) return;
      for (const m of fresh) this.looked.add(m);
      const spots = PATCHED.flatMap((p) => { const o = (globalThis as any)[p]; return [{ path: p, own: o }, { path: p + '.prototype', own: o.prototype }]; });
      const at = (await this.page.read({ names: spots.map((s) => s.path) })).names;
      const ask = spots.flatMap((s, j) => { const keys = fresh.filter((m) => !(m in s.own)); return at[j]?.ref !== undefined && keys.length ? [{ path: s.path, ref: at[j].ref!, keys }] : []; });
      const got = (await this.page.read({ props: ask.map((a) => ({ ref: a.ref, keys: a.keys })) })).props;
      ask.forEach((a, j) => {
        for (const p of got[j].props) {
          if (p.holder !== a.ref || (p.value?.ref === undefined && !p.get)) continue;
          this.patches.push({ path: a.path, prop: p });
          for (const v of [p.value, p.get, p.set]) this.want(v, [], 'call');
        }
      });
      await this.settle();
    }
  }
}
/** webpack 的模块加载函数：t[e].call(r.exports, r, r.exports, n)、e[t](r, r.exports, n) */
const isLoader = (x: LiveText): boolean => x.kind !== 'class' && x.code.length < 3000 && /\.call\(\s*[\w$]+\.exports|\]\(\s*[\w$]+,\s*[\w$]+\.exports/.test(x.code);

interface Around { host: Map<string, Set<string>>; onWindow: Map<string, LiveValue>; windowUsed: boolean; bare: Set<string>; missing: ExportExternal[]; lost: Set<string>; patches: { path: string; prop: LiveProp }[]; why: Map<string, string> }

/** 取来的写成代码：值，函数，函数的 prototype，对象，最后是互相指着的 */
class Writer {
  /** 对象、函数 → 用哪个变量写它 */
  private readonly home = new Map<number, Var>();
  private readonly extras: Var[] = [];
  private readonly pieces: ExportPlan['pieces'] = [];
  private readonly ready = new Set<number>();
  private readonly doing = new Set<number>();
  /** 等都建好了再写的赋值 */
  private readonly links: (() => string | null)[] = [];
  /** 照页面原文写的函数：不重新排版（有的会检查自己的格式） */
  private readonly raw: string[] = [];
  private main!: Var;
  constructor(private readonly objs: Map<number, Obj>, private readonly vars: Var[], private readonly root: LiveRoot, private readonly method: boolean, private readonly a: Around, private readonly instead: NonNullable<LiveOptions['instead']>) {}

  private at(v: LiveValue | undefined): Obj | undefined { return v?.ref === undefined ? undefined : this.objs.get(v.ref); }
  private say(name: string, code: string): void { this.pieces.push({ name, code, start: this.pieces.length }); }
  private extra(base: string, ref: number): Var { const v: Var = { id: this.vars.length + this.extras.length, base: t.isValidIdentifier(base) ? base : 'value', name: '', value: { ref }, global: false, uses: new Set() }; this.extras.push(v); this.home.set(ref, v); return v; }
  /** 它的属性要不要写：换成库的、换了代码的、写成 JSON 的不用 */
  private open(x: Obj): boolean { return !!x.node && !x.lib && !this.instead.has(x.ref) && x.json == null; }
  /** 要写出来的属性 */
  private shown(x: Obj): LiveProp[] {
    const fn = x.node?.kind === 'fn', f = x.of! >= 0 ? this.objs.get(x.of!) : fn ? x : undefined;
    if (!fn && x.node?.kind !== 'object') return [];
    return [...x.props].filter(([id, p]) => (x.all || x.emit.has(id)) && (p.symbol || !(fn ? FN_OWN.test(p.key) : f && p.key === 'constructor')) && !(f?.text?.kind === 'class' && f.node?.kind === 'fn' && this.inClass(f.node, p))).map(([, p]) => p);
  }
  /** 类的代码里已经写着的方法 */
  private inClass(cls: Extract<LiveNode, { kind: 'fn' }>, p: LiveProp): boolean {
    return [p.value, p.get, p.set].some((v) => { const f = this.at(v)?.node; return f?.kind === 'fn' && f.at?.scriptId === cls.at?.scriptId && cls.source.includes(f.source); });
  }

  write(): LivePlan {
    const { root, a } = this, fnRef = root.fn.ref!, objs = [...this.objs.values()];
    this.homes();
    const renamed = this.names(), all = [...this.vars, ...this.extras], externals: ExportExternal[] = [...a.missing], values: ExportValues = {}, libs: NonNullable<ExportPlan['libs']> = [];
    // window 上只用到页面自己放的：写成一个普通对象，不算浏览器环境
    const asObject = a.windowUsed && !a.host.has('window');
    for (const [name, uses] of a.host) externals.push({ name, kind: 'global', declStart: -1, uses: [...uses].slice(0, 8) });
    const mine = (v: Var): boolean => v.value.ref === undefined || this.home.get(v.value.ref) === v;
    for (const v of all) {
      const x = this.at(v.value), kind = v.global ? 'global' as const : 'closure' as const;
      if (x?.lib) { externals.push({ name: v.name, kind, declStart: -1, uses: [...v.uses].filter(Boolean).map((u) => v.name + '.' + u).slice(0, 8) }); libs.push({ name: v.name, lib: x.lib, ...(x.lib === 'sm-crypto' ? { member: 'sm2' } : {}) }); continue; }
      const value = !x ? v.value.code! : mine(v) && x.json != null && !this.instead.has(x.ref) ? x.json : null;
      if (value !== null) { externals.push({ name: v.name, kind, declStart: -1, uses: [] }); values[v.name] = value; }
    }
    for (const i of this.instead.values()) for (const l of i.libs) if (!libs.some((y) => y.name === l.name)) { libs.push(l); externals.push({ name: l.name, kind: 'global', declStart: -1, uses: [] }); }
    // 函数
    const fns = all.filter((v) => { const x = this.at(v.value); return !!x && mine(v) && !x.lib && (x.node?.kind === 'fn' || this.instead.has(x.ref)); });
    fns.sort((p, q) => Number(p === this.main) - Number(q === this.main));
    const sayFn = (v: Var): void => {
      const x = this.at(v.value)!, i = this.instead.get(x.ref);
      if (this.ready.has(x.ref)) return;
      this.ready.add(x.ref);
      if (x.modules) return;
      if (!i && !(x.text && x.vars)) { externals.push({ name: v.name, kind: 'closure', declStart: -1, uses: [] }); a.why.set(v.name, '读不懂它的代码'); return; }
      // class A extends B：B 要先有
      if (!i && x.text!.kind === 'class') for (const w of [x.proto, ...x.vars!.map((y) => y?.value)]) { const h = w?.ref !== undefined ? this.home.get(w.ref) : undefined; if (h && fns.includes(h)) sayFn(h); }
      const code = i ? i.code : this.fnCode(x);
      this.say(v.name, i || (x.text!.kind === 'function' && x.text!.decl) ? code.replace(/^((?:async )?function\*?) ?(?=\()/, (_, head) => head + ' ' + v.name) : 'var ' + v.name + ' = ' + code + ';');
    };
    for (const v of fns) sayFn(v);
    for (const v of fns) { const x = this.at(v.value)!; if (x.modules) this.say(v.name, 'var ' + v.name + ' = ' + this.loader(x, v.name) + ';'); }
    for (const v of fns) if (!this.instead.has(v.value.ref!)) this.proto(v.value.ref!);
    for (const v of fns) {
      const x = this.at(v.value)!, p = this.at(x.props.get('prototype')?.value);
      if (this.instead.has(x.ref)) continue;
      const lines = [...(p?.of === x.ref ? this.shown(p).map((q) => this.setProp(v.name + '.prototype', q, true)) : []), ...this.shown(x).map((q) => this.setProp(v.name, q, false))].filter((l): l is string => l !== null);
      if (lines.length) this.say(v.name, lines.join('\n'));
    }
    // 对象；同一个值的别的名字
    for (const v of all) {
      const x = this.at(v.value);
      if (!x || x.lib || v.name === '') continue;
      if (mine(v)) { if ((x.node?.kind === 'object' || x.node?.kind === 'bound') && x.json == null) this.define(v); if (this.ready.has(x.ref) || x.json != null) continue; }
      if (x.node?.kind === 'host' && x.node.name === 'window' && asObject) continue;
      const c = this.ref(v.value, v.name);
      if (c !== null && c !== v.name) this.say(v.name, 'var ' + v.name + ' = ' + c + ';');
    }
    const patches = a.patches.map((p) => this.setProp(p.path, p.prop, true)).filter((l): l is string => l !== null);
    if (patches.length) this.say('patched', patches.join('\n'));
    if (a.windowUsed) {
      const list = [...a.onWindow].map(([k, v]) => ({ k, c: this.ref(v, 'window.' + k) ?? 'undefined' }));
      const more = [...new Set(all.filter((v) => { const n = this.at(v.value)?.node; return n?.kind === 'host' && n.name === 'window' && v.name !== 'window'; }).map((v) => v.name))];
      if (asObject) this.say('window', ['var window = { ' + list.map(({ k, c }) => JSON.stringify(k) + ': ' + c).join(', ') + ' };', ...more.map((x) => 'var ' + x + ' = window;')].join('\n'));
      else if (list.length) this.say('window', list.map(({ k, c }) => 'window[' + JSON.stringify(k) + '] = ' + c + ';').join('\n'));
    }
    const args = root.args.map((v, i) => this.ref(v, 'arg' + (i + 1)) ?? 'undefined');
    for (let i = 0; i < this.links.length; i++) { const l = this.links[i](); if (l !== null) this.say('links', l); }
    const text = this.objs.get(fnRef)!.text!, callee = this.method ? this.home.get(root.self!.ref!)!.name + keyCode(root.key!) : this.main.name, texts = objs.filter((x) => x.text && x.vars);
    return {
      plan: {
        ok: true, target: { label: callee, callee, thisArg: null, form: 'variable', start: text.start, end: text.end, ...(text.async ? { async: true as const } : {}) },
        pieces: this.pieces.map((p) => ({ ...p, code: this.raw.some((r) => p.code.includes(r)) ? p.code : tidy(p.code) })), externals, strict: texts.every((x) => x.text!.strict), renamed, ...(libs.length ? { libs } : {}),
      },
      values, args, lost: [...a.lost], why: a.why, owner: this.method ? this.home.get(root.self!.ref!)!.name : null, named: this.vars.map((v) => ({ name: v.name, base: v.base })),
      fns: fns.flatMap((v) => { const x = this.at(v.value)!; return x.text && x.text.kind !== 'class' && !x.modules && !this.instead.has(x.ref) ? [{ name: v.name, ref: x.ref, params: x.text.params }] : []; }),
    };
  }
  /** 谁要一个名字：代码里用到的变量，这个函数自己（它所在的对象），被几处引用的，后面还要往上赋值的 */
  private homes(): void {
    const { root, home } = this, own = (ref: number, base: string): Var => { const v = this.vars.find((x) => x.value.ref === ref && x.base === base); if (v) { home.set(ref, v); return v; } return this.extra(base, ref); };
    this.main = this.method ? own(root.self!.ref!, root.owner) : own(root.fn.ref!, root.name);
    for (const v of this.vars) if (v.value.ref !== undefined && !home.has(v.value.ref) && !(this.at(v.value)!.of! >= 0)) home.set(v.value.ref, v);
    for (const x of this.objs.values()) if (x.lib && !home.has(x.ref)) this.extra({ 'crypto-js': 'CryptoJS', jsencrypt: 'JSEncrypt', 'sm-crypto': 'sm2' }[x.lib], x.ref);
    const count = new Map<number, number>();
    /** by：这个引用算几处。写不出「从哪里取到它」的地方（参数、Map 里的）算两处：对象得有名字 */
    const refer = (v: LiveValue | undefined, key: string, by = 1): void => {
      const x = this.at(v), k = x?.node?.kind;
      if (x && x.of! >= 0 && !home.has(x.of!)) this.extra(this.objs.get(x.of!)!.text?.name || 'Class', x.of!);
      if (!x || home.has(x.ref) || x.of! >= 0 || (k !== 'fn' && k !== 'object' && k !== 'bound')) return;
      const n = (count.get(x.ref) ?? 0) + (by === 2 && (k === 'fn' || x.json != null) ? 1 : by);
      count.set(x.ref, n);
      if (n > 1) this.extra(key, x.ref);
    };
    for (const x of this.objs.values()) {
      if (!this.open(x)) continue;
      for (const p of this.shown(x)) for (const v of [p.value, p.get, p.set]) refer(v, p.key);
      for (const v of x.entries ?? []) refer(v, 'item', 2);
      for (const v of x.modules?.values() ?? []) refer(v ?? undefined, 'mod', 2);
      if (x.node?.kind === 'bound') for (const v of [x.node.target, x.node.self, ...x.node.args]) refer(v, 'bound', 2);
      if (x.text?.base && this.at(x.proto)?.node?.kind === 'fn' && !home.has(x.proto!.ref!)) this.extra(x.text.base.name, x.proto!.ref!);
      // Object.create(原型) 里的原型
      if (x.node?.kind === 'object') refer(x.proto, 'proto', 2);
      if (x.of! >= 0 && this.shown(x).length) refer({ ref: x.ref }, 'proto');
    }
    for (const x of this.objs.values()) if (x.node?.kind === 'fn' && x.all && !home.has(x.ref) && this.open(x) && this.shown(x).length) this.extra(x.text?.name || 'fn', x.ref);
    for (const v of this.a.onWindow.values()) refer(v, 'value', 2);
    for (const p of this.a.patches) for (const v of [p.prop.value, p.prop.get, p.prop.set]) refer(v, p.prop.key);
    root.args.forEach((v, i) => {
      const x = this.at(v);
      // 参数是函数的：单独写一个，const args = [xooo, …] 看得清
      if (x?.node?.kind === 'fn' && x.text && !x.lib && !home.has(x.ref)) this.extra(x.text.name || 'arg' + (i + 1), x.ref); else refer(v, 'arg' + (i + 1), 2);
    });
  }
  /** 起名：照原来的，重名的后面加数字 */
  private names(): ExportPlan['renamed'] {
    const idents = new Set<string>(['require', 'module', 'exports', 'console', 'args', 'result']), taken = new Set<string>(['require', 'module', 'exports', 'console', 'args', ...this.a.bare, ...this.a.host.keys()]), renamed: ExportPlan['renamed'] = [];
    if (this.a.windowUsed) taken.add('window');
    for (const i of this.instead.values()) for (const l of i.libs) taken.add(l.name);
    for (const x of this.objs.values()) for (const m of (x.text?.code ?? '').matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) idents.add(m[0]);
    const rest: Var[] = [];
    for (const v of [...this.vars, ...this.extras]) {
      const n = this.at(v.value)?.node;
      // 内置的、浏览器给的，用的就是它自己的名字
      if ((n?.kind === 'builtin' && n.path === v.base) || (n?.kind === 'host' && (n.name === v.base || (n.name === 'window' && WINDOW_NAMES.has(v.base))))) { v.name = v.base; taken.add(v.base); } else rest.push(v);
    }
    rest.sort((p, q) => Number(q === this.main) - Number(p === this.main) || Number(q.global) - Number(p.global) || p.id - q.id);
    for (const v of rest) {
      v.name = v.base;
      if (taken.has(v.base)) { let i = 2; while (taken.has(v.base + i) || idents.has(v.base + i)) i++; v.name = v.base + i; if (!this.extras.includes(v)) renamed.push({ from: v.base, to: v.name }); }
      taken.add(v.name);
    }
    return renamed;
  }
  /** 函数的代码，外面的变量改了名的跟着改 */
  private fnCode(x: Obj): string {
    const text = x.text!;
    if (text.odd && x !== this.objs.get(this.root.fn.ref!)) this.a.lost.add((this.home.get(x.ref)?.name || text.name || '一个函数') + '（' + text.odd + '）');
    let code = text.code;
    const edits = text.free.flatMap((f, i) => { const v = x.vars![i]; return v && v.name !== f.name ? f.at.map((a): { start: number; end: number; short?: true; from: string; to: string } => ({ ...a, from: f.name, to: v.name })) : []; }).concat(text.base ? [{ ...text.base, from: '', to: this.ref(x.proto, text.name) ?? 'Object' }] : []).sort((p, q) => q.start - p.start);
    for (const e of edits) code = code.slice(0, e.start) + (e.short ? e.from + ': ' : '') + e.to + code.slice(e.end);
    if (text.page) this.raw.push(code);
    return code;
  }
  private loader(x: Obj, at: string): string { return 'function (id) { return { ' + [...x.modules!].map(([id, v]) => id + ': ' + ((v && this.ref(v, at)) ?? 'undefined')).join(', ') + ' }[id]; }'; }
  /**
   * 这个值在代码里怎么写。at：写在哪里（inline 的对象后面还要从这里往上赋值）；正在写的（互相指着的）null，等都写好了再赋值
   */
  private ref(v: LiveValue | undefined, at: string): string | null {
    const x = this.at(v);
    if (!x) return v?.code ?? 'undefined';
    if (x.of! >= 0) { const f = this.home.get(x.of!); if (f) this.proto(x.of!); return f ? f.name + '.prototype' : 'undefined'; }
    const n = x.node, h = this.home.get(x.ref);
    if (n?.kind === 'builtin') return n.path;
    if (n?.kind === 'code') return n.code;
    if (n?.kind === 'host') { if (n.name === null) this.a.lost.add(at + '（' + n.cls + '）'); return n.name ?? 'undefined'; }
    if (this.doing.has(x.ref)) return null;
    if (!h) return this.create(x, at);
    if (!x.lib && x.json == null) this.define(h);
    return h.name;
  }
  /** 写出这个变量；要用到的先写 */
  private define(v: Var): void {
    const ref = v.value.ref!;
    if (this.ready.has(ref)) return;
    const code = this.create(this.objs.get(ref)!, v.name);
    this.ready.add(ref);
    this.say(v.name, 'var ' + v.name + ' = ' + code + ';');
  }
  private create(x: Obj, at: string): string {
    const n = x.node, i = this.instead.get(x.ref), one = (v: LiveValue | undefined): string => this.ref(v, at) ?? 'undefined';
    if (i) return '(' + i.code + ')';
    if (n?.kind === 'fn') return x.modules ? this.loader(x, at) : x.text && x.vars ? this.fnCode(x) : 'undefined';
    if (n?.kind === 'bound') return one(n.target) + '.bind(' + [n.self, ...n.args].map(one).join(', ') + ')';
    if (n?.kind !== 'object') return 'undefined';
    if (x.json != null) return valueCode(x.json);
    if ((n.sub === 'map' || n.sub === 'set') && x.entries) {
      const e = x.entries.map(one), list = n.sub === 'set' ? e.filter((_, k) => k % 2 === 0) : e.filter((_, k) => k % 2 === 0).map((k, j) => '[' + k + ', ' + e[j * 2 + 1] + ']');
      return 'new ' + (n.sub === 'set' ? 'Set' : 'Map') + '([' + list.join(', ') + '])';
    }
    const hidden = this.hidden(x);
    if (hidden) { this.a.lost.add(at + '（它的类有私有字段 ' + hidden + '，从外面读不到）'); return 'undefined'; }
    if (n.sub === 'error') return 'new Error(' + (x.props.get('message')?.value?.code ?? '') + ')';
    if (n.sub && n.sub !== 'array') { this.a.lost.add(at + '（' + n.cls + '）'); return 'undefined'; }
    this.doing.add(x.ref);
    const later = (p: LiveProp): void => { this.links.push(() => this.setProp(at, p, false)); }, list: string[] = [];
    let out: string;
    if (n.sub === 'array') {
      const size = Math.max(0, ...this.shown(x).filter((p) => /^\d+$/.test(p.key)).map((p) => Number(p.key) + 1));
      for (let k = 0; k < Math.min(size, 200_000); k++) list.push('undefined');
      for (const p of this.shown(x)) {
        if (p.key === 'length' && !p.symbol) continue;
        const c = /^\d+$/.test(p.key) && !p.get ? this.ref(p.value, at + keyCode(p.key)) : null;
        if (c === null) later(p); else list[Number(p.key)] = c;
      }
      out = '[' + list.join(', ') + ']';
    } else {
      for (const p of this.shown(x)) {
        const c = p.get || p.set || !p.enumerable ? null : this.ref(p.value, at + (p.symbol ? '[' + p.symbol + ']' : keyCode(p.key)));
        if (c === null) later(p); else list.push((p.symbol ? '[' + p.symbol + ']' : p.key === '__proto__' ? '["__proto__"]' : JSON.stringify(p.key)) + ': ' + c);
      }
      const lit = list.length ? '{ ' + list.join(', ') + ' }' : '{}', up = this.at(x.proto)?.node;
      const base = !x.proto || (up?.kind === 'builtin' && up.path === 'Object.prototype') ? null : x.proto.ref === undefined ? 'null' : this.ref(x.proto, at) ?? 'null';
      out = base === null ? lit : list.length ? 'Object.assign(Object.create(' + base + '), ' + lit + ')' : 'Object.create(' + base + ')';
    }
    this.doing.delete(x.ref);
    return out;
  }
  /** 它是有私有字段的类建出来的：哪个字段 */
  private hidden(x: Obj): string | null {
    for (let p = this.at(x.proto), i = 0; p && i < 20; p = this.at(p.proto), i++) { const c = p.of! >= 0 ? this.objs.get(p.of!) : undefined; if (c?.text?.secret.length) return c.text.secret[0]; }
    return null;
  }
  /** on.key = 值；值现在还写不出来的排到最后，null */
  private setProp(on: string, p: LiveProp, plain: boolean): string | null {
    const key = p.symbol ?? JSON.stringify(p.key), to = on + (p.symbol ? '[' + p.symbol + ']' : keyCode(p.key));
    const of = (v: LiveValue | undefined): string | null => this.ref(v, to);
    if (p.get || p.set) return 'Object.defineProperty(' + on + ', ' + key + ', { ' + (p.get?.ref !== undefined ? 'get: ' + of(p.get) + ', ' : '') + (p.set?.ref !== undefined ? 'set: ' + of(p.set) + ', ' : '') + 'enumerable: ' + p.enumerable + ', configurable: true });';
    const c = of(p.value);
    if (c === null) { this.links.push(() => this.setProp(on, p, plain)); return null; }
    return plain || p.enumerable ? to + ' = ' + c + ';' : 'Object.defineProperty(' + on + ', ' + key + ', { value: ' + c + ', writable: true, configurable: true });';
  }
  /** 函数的 prototype 换过的（继承、F.prototype = {…}）：先换好，再往上放东西、拿它建对象 */
  private readonly proved = new Set<number>();
  private proto(ref: number): void {
    const x = this.objs.get(ref)!, name = this.home.get(ref)?.name;
    if (this.proved.has(ref) || !name) return;
    this.proved.add(ref);
    const builtin = (v: LiveValue | undefined, path: string): boolean => { const n = this.at(v)?.node; return !v || !n || (n.kind === 'builtin' && n.path === path); };
    const pv = x.props.get('prototype')?.value, p = this.at(pv), cls = x.text?.kind === 'class';
    if (x.all && !cls && this.at(x.proto)?.node?.kind === 'fn') { const c = this.ref(x.proto, name); if (c) this.say(name, 'Object.setPrototypeOf(' + name + ', ' + c + ');'); }
    if (!p || cls || x.text?.kind === 'arrow' || p.node?.kind !== 'object') return;
    if (p.of === ref) {
      if (builtin(p.proto, 'Object.prototype')) return;
      const c = this.ref(p.proto, name + '.prototype');
      if (c) this.say(name, name + '.prototype = Object.create(' + c + ');\n' + name + '.prototype.constructor = ' + name + ';');
    } else if (p.all || p.emit.size) { const c = this.ref(pv, name + '.prototype'); if (c) this.say(name, name + '.prototype = ' + c + ';'); }
  }
}
const keyCode = (k: string): string => (t.isValidIdentifier(k, false) ? '.' + k : '[' + JSON.stringify(k) + ']');

/** 还原后的代码是从里层取出来的，缩进照新的位置排 */
function tidy(code: string): string {
  try { return generate(parseCode(code) as any, { comments: true, jsescOption: { minimal: true } } as any).code; } catch { return code; }
}
