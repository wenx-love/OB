/**
 * 2026-12-26 用户（mashangpa 第 10 题，选中 hoo 点「复现代码」）：「明明是标准的SHA256」，给出的却是一段还缺 sha256 的代码。
 * sha256 是脚本自己的立即执行函数挂到全局上的，从代码上看不出它是哪个函数；页面停着的时候，它就在内存里。
 *
 * 从停着的那一帧里取到的函数对象出发，只读地看：它定义在哪、闭包里的变量现在是什么、对象上有哪些属性。要看哪些由面板定（core/live-code.ts）。
 *   - 读对象用 Runtime.getProperties（不执行页面代码，getter 只给描述）；在页面里求值的几处 throwOnSideEffect 固定为 true；
 *   - 同一个对象每次读到的句柄都不同，在页面里用 === 比出是不是同一个，编上号；
 *   - V8 每次只读求值都要过一遍它检查过的函数，问得越多每次越慢：一轮要问的合成一次问。
 */
import type { LiveAnswer, LiveAsk, LiveNode, LiveOp, LiveProp, LiveProps, LiveReply, LiveValue } from '../../core/live-types.js';
import { nativeName } from '../../core/native-name.js';
import { BUILTIN_OBJECTS, builtinNamed, pathCode, type BuiltinPath } from '../../core/builtin-paths.js';

type Send = (method: string, params?: any) => Promise<any>;
/** 浏览器给的单件对象：类名 → 它在全局里的名字 */
const HOST: Record<string, string> = { Window: 'window', HTMLDocument: 'document', Document: 'document', Navigator: 'navigator', Location: 'location', Screen: 'screen', History: 'history', Performance: 'performance', Crypto: 'crypto' };
const VARS_MAX = 4000, JSON_MAX = 4_000_000, ENTRIES_MAX = 5000;

/** 下面几个用 ...xs，不用 arguments：V8 的只读检查不让建那个对象 */
/** 几组对象各自比：lists 每项是 [已经编过号的有几个, 一共几个]，后面依次是各组的（编过号的在前）；给出每个新来的和组里前面哪一个是同一个 */
const SAME = 'function (lists, ...xs) { var out = [], k, i, j, hit, n, at = 0; for (k = 0; k < lists.length; k++) { n = lists[k][1]; for (i = lists[k][0]; i < n; i++) { hit = -1; for (j = 0; j < i; j++) if (xs[at + j] === xs[at + i]) { hit = j; break; } out[out.length] = hit; } at += n; } return out; }';
/** 沿着几条路径取全局里的东西，看哪一条取到的就是它；this 是要认的那个 */
const AT_PATH = 'function (paths) { var i, j, o, k; for (i = 0; i < paths.length; i++) { o = globalThis; for (j = 0; j < paths[i].length && o !== undefined && o !== null; j++) { k = paths[i][j]; o = o[k[0] === "@" ? Symbol[k.slice(2)] : k]; } if (o === this) return i; } return -1; }';
/** 很多个对象一次认：每个是第几条路径上的，不是的 -1 */
const ALL_AT = 'function (paths, ...xs) { var out = [], at = [], i, j, o; for (i = 0; i < paths.length; i++) { o = globalThis; for (j = 0; j < paths[i].length && o !== undefined && o !== null; j++) o = o[paths[i][j]]; at[at.length] = o; } for (i = 0; i < xs.length; i++) { o = -1; for (j = 0; j < at.length; j++) if (at[j] === xs[i]) { o = j; break; } out[out.length] = o; } return out; }';
/** 从 V8 列的作用域（[[Scopes]]，里层的在前；一项是 { description, object }）里取名字，全局的不看。lists：每个函数的名字；后面依次是它们的作用域。依次是有没有、值 */
const FROM_SCOPES = 'function (lists, ...xs) { var out = [], s, k, i, j, has; for (k = 0; k < xs.length; k++) { s = xs[k]; for (i = 0; i < lists[k].length; i++) { has = false; for (j = 0; j < s.length; j++) if (s[j].description !== "Global" && lists[k][i] in s[j].object) { has = true; out[out.length] = 1; out[out.length] = s[j].object[lists[k][i]]; break; } if (!has) { out[out.length] = 0; out[out.length] = 0; } } } return out; }';
const NAME = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
/** 这些名字现在的值，写成一个数组：依次是有没有、值 */
const namesExpr = (names: string[]): string => '[' + names.map((n) => (n === 'this' ? '1, this' : 'typeof ' + n + ' === "undefined" ? ' + JSON.stringify(n) + ' in globalThis ? 1 : 0 : 1, typeof ' + n + ' === "undefined" ? void 0 : ' + n)).join(', ') + ']';
interface Obj { objectId: string; remote: any; props?: Promise<{ result: any[]; internal: any[] }>; node?: LiveNode; /** 原型的编号，没有的 null */ up?: number | null }
interface Session { id: number; group: string; frame: { callFrameId: string; alive(): boolean }; objs: Obj[]; buckets: Map<string, number[]>; /** 认过的句柄（属性读过一次就留着，同一个句柄会再问到）→ 编号 */ seen: Map<any, number>; /** 读过的全局变量（停着的时候不会变） */ globals: Map<string, any>; dataFn: string }

const messageOf = (r: any): string => String(r.exceptionDetails?.exception?.description || r.exceptionDetails?.text || '求值出错');
const reasonOf = (text: string): string => (text.includes('Possible side-effect in debug-evaluate') ? 'refused' : /is not defined/.test(text) ? 'unbound' : text.split('\n')[0].slice(0, 160));

export class LiveReader {
  private at: Session | null = null;
  private seq = 0;
  /** 同一次读取里的几问依次做：编号是一起编的 */
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly send: Send, private readonly frame: (frameIndex: number, pauseId: number) => { callFrameId: string; alive(): boolean } | { error: string }) {}

  run(op: LiveOp): Promise<LiveAnswer> {
    const p = this.queue.then(() => this.answer(op));
    this.queue = p;
    return p;
  }

  private async answer(op: LiveOp): Promise<LiveAnswer> {
    try {
      if (op.op === 'close') { if (this.at?.id === op.id) this.release(); return { ok: true, id: op.id }; }
      if (op.op === 'open') {
        this.release();
        const frame = this.frame(op.frameIndex, op.pauseId);
        if ('error' in frame) return { ok: false, error: frame.error };
        const id = ++this.seq, s: Session = this.at = { id, group: 'ob-recover-live-' + id, frame, objs: [], buckets: new Map(), seen: new Map(), globals: new Map(), dataFn: op.dataFn };
        const got: any[] = [];
        for (const e of op.exprs) got.push(await this.inFrame(s, e));
        const values = await this.intern(s, got);
        if (!frame.alive()) { this.release(); return { ok: false, error: '暂停已经变了，请重新选中' }; }
        return { ok: true, id, values };
      }
      const s = this.at;
      if (!s || s.id !== op.id) return { ok: false, error: '这次读取已经结束了' };
      const reply = await this.read(s, op.ask);
      return s.frame.alive() ? { ok: true, id: s.id, reply } : { ok: false, error: '读到一半，页面继续运行了' };
    } catch (e: any) { return { ok: false, error: String(e?.message ?? e).slice(0, 200) }; }
  }
  /** 放掉取到的对象，页面才能回收它们 */
  release(): void {
    const s = this.at;
    this.at = null;
    if (s) this.send('Runtime.releaseObjectGroup', { objectGroup: s.group }).catch(() => { /* 页面已经没了 */ });
  }

  private async inFrame(s: Session, expression: string): Promise<any> {
    let r: any;
    try { r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: s.frame.callFrameId, expression, objectGroup: s.group, silent: true, throwOnSideEffect: true }); } catch (e: any) { return { no: reasonOf(String(e?.message ?? e)) }; }
    return r.exceptionDetails ? { no: reasonOf(messageOf(r)) } : r.result;
  }
  private async call(s: Session, objectId: string, fn: string, args: any[], byValue: boolean): Promise<{ value: any } | { no: string }> {
    let r: any;
    try { r = await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: fn, arguments: args, objectGroup: s.group, returnByValue: byValue, silent: true, throwOnSideEffect: true }); } catch (e: any) { return { no: reasonOf(String(e?.message ?? e)) }; }
    return r.exceptionDetails ? { no: reasonOf(messageOf(r)) } : { value: byValue ? r.result?.value : r.result };
  }
  /** 数组（或者 V8 列作用域的那种）里的各项 */
  private async items(objectId: string): Promise<any[]> {
    const r = await this.send('Runtime.getProperties', { objectId, ownProperties: true });
    return (r.result ?? []).filter((p: any) => /^\d+$/.test(p.name) && p.value).sort((a: any, b: any) => Number(a.name) - Number(b.name)).map((p: any) => p.value);
  }

  // ── 编号 ──
  private async intern(s: Session, remotes: any[]): Promise<LiveValue[]> {
    const out: LiveValue[] = [], groups = new Map<string, { at: number; remote: any }[]>();
    remotes.forEach((r, i) => {
      if (!r || r.no !== undefined) { out[i] = { no: r?.no ?? '没有读到' }; return; }
      if (r.objectId && r.type !== 'symbol') {
        const was = s.seen.get(r);
        if (was !== undefined) { out[i] = { ref: was }; return; }
        // 同一个对象的这几样都相同：只和相同的比
        const key = [r.type, r.subtype ?? '', r.className ?? '', r.description ?? ''].join('|');
        groups.set(key, [...(groups.get(key) ?? []), { at: i, remote: r }]);
        return;
      }
      out[i] = { code: r.type === 'undefined' ? 'undefined' : r.unserializableValue ?? (r.type === 'symbol' ? symbolCode(r.description) : r.subtype === 'null' ? 'null' : JSON.stringify(r.value)) };
    });
    const all = [...groups].map(([key, list]) => ({ key, list, known: s.buckets.get(key) ?? [] })), many = all.filter((g) => g.known.length + g.list.length > 1);
    let same: number[] = [], next = 0;
    if (many.length) {
      const r = await this.call(s, many[0].list[0].remote.objectId, SAME, [{ value: many.map((g) => [g.known.length, g.known.length + g.list.length]) }, ...many.flatMap((g) => [...g.known.map((k) => ({ objectId: s.objs[k].objectId })), ...g.list.map((x) => ({ objectId: x.remote.objectId }))])], true);
      if ('no' in r || !Array.isArray(r.value)) throw new Error('比不出页面里的几个对象是不是同一个' + ('no' in r ? '：' + r.no : ''));
      same = r.value;
    }
    for (const { key, list, known } of all) {
      const refs = [...known], compared = known.length + list.length > 1;
      for (const x of list) {
        const hit = compared ? same[next++] : -1;
        let ref = hit >= 0 ? refs[hit] : -1;
        if (ref < 0) { ref = s.objs.length; s.objs.push({ objectId: x.remote.objectId, remote: x.remote }); known.push(ref); }
        refs.push(ref);
        s.seen.set(x.remote, ref);
        out[x.at] = { ref };
      }
      s.buckets.set(key, known);
    }
    return out;
  }
  private props(s: Session, ref: number): Promise<{ result: any[]; internal: any[] }> {
    const o = s.objs[ref];
    return o.props ??= this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true }).then((r) => ({ result: (r.result ?? []).filter((p: any) => p.isOwn !== false), internal: r.internalProperties ?? [] }));
  }
  /** 这几个对象的原型（up）认好 */
  private async ups(s: Session, refs: number[]): Promise<void> {
    const fresh = [...new Set(refs)].filter((r) => s.objs[r].up === undefined);
    if (!fresh.length) return;
    const protos = await Promise.all(fresh.map((r) => this.inner(s, r, '[[Prototype]]'))), got = await this.intern(s, protos.map((p) => (p?.objectId ? p : null)));
    fresh.forEach((r, i) => { s.objs[r].up = got[i].ref ?? null; });
  }
  private async inner(s: Session, ref: number, name: string): Promise<any> { return (await this.props(s, ref)).internal.find((p) => p.name === name)?.value; }

  // ── 是什么 ──
  private async nodes(s: Session, refs: number[]): Promise<LiveNode[]> {
    const fresh = [...new Set(refs)].filter((r) => !s.objs[r].node), objects = fresh.filter((r) => s.objs[r].remote.type !== 'function');
    if (objects.length) {
      const r = await this.call(s, s.objs[objects[0]].objectId, ALL_AT, [{ value: BUILTIN_OBJECTS.map((p) => p.keys) }, ...objects.map((x) => ({ objectId: s.objs[x].objectId }))], true);
      if (!('no' in r) && Array.isArray(r.value)) objects.forEach((x, i) => { const p = BUILTIN_OBJECTS[r.value[i]]; if (p) s.objs[x].node = p.keys[0] === 'globalThis' ? { kind: 'host', name: 'window', cls: 'Window' } : { kind: 'builtin', path: pathCode(p) }; });
    }
    await this.ups(s, objects.filter((r) => !s.objs[r].node && !s.objs[r].remote.subtype));
    for (const ref of fresh) await this.node(s, ref);
    return refs.map((r) => s.objs[r].node!);
  }
  private async node(s: Session, ref: number, depth = 0): Promise<LiveNode> {
    const o = s.objs[ref];
    return o.node ??= o.remote.type === 'function' ? await this.fnNode(s, ref) : await this.objectNode(s, ref, depth);
  }
  private async fnNode(s: Session, ref: number): Promise<LiveNode> {
    const { remote, objectId } = s.objs[ref], source = String(remote.description ?? ''), name = nativeName(source);
    if (remote.subtype === 'proxy') return { kind: 'object', cls: 'Proxy', sub: 'proxy' };
    if (name === null) {
      const at = await this.inner(s, ref, '[[FunctionLocation]]');
      return { kind: 'fn', source, at: at?.value ?? null };
    }
    const target = await this.inner(s, ref, '[[TargetFunction]]');
    if (target) {
      const args = await this.inner(s, ref, '[[BoundArgs]]'), [t, self, ...rest] = await this.intern(s, [target, (await this.inner(s, ref, '[[BoundThis]]')) ?? { type: 'undefined' }, ...(args?.objectId ? await this.items(args.objectId) : [])]);
      return { kind: 'bound', target: t, self, args: rest };
    }
    const known = builtinNamed(name), own = NAME.test(name) && !known.some((p) => p.keys.length === 1 && p.keys[0] === name) ? [{ keys: [name] }] : [], paths: BuiltinPath[] = [...known, ...own];
    const r = paths.length ? await this.call(s, objectId, AT_PATH, [{ value: paths.map((p) => p.keys) }], true) : { value: -1 }, hit = 'no' in r ? undefined : paths[r.value];
    if (hit && known.includes(hit)) return { kind: 'builtin', path: pathCode(hit) };
    if (hit) return { kind: 'host', name, cls: 'Function' };
    // 页面把全局里的换掉了，手里留着原来的：这个名字的标准函数只有一个，就是它
    return known.length === 1 ? { kind: 'builtin', path: pathCode(known[0]) } : { kind: 'host', name: null, cls: name || 'Function' };
  }
  private async objectNode(s: Session, ref: number, depth: number): Promise<LiveNode> {
    const { remote, objectId } = s.objs[ref], cls = String(remote.className ?? ''), sub = String(remote.subtype ?? '');
    if (sub === 'node') return { kind: 'host', name: HOST[cls] ?? null, cls };
    if (sub === 'regexp') return { kind: 'code', code: String(remote.description) };
    if (sub === 'date') { const r = await this.call(s, objectId, 'function () { return +this; }', [], true); return 'no' in r ? { kind: 'object', cls, sub } : { kind: 'code', code: 'new Date(' + (r.value ?? 'NaN') + ')' }; }
    if (sub) return { kind: 'object', cls, sub };
    // 浏览器给的对象：原型链上有哪一层的 constructor 是浏览器自带的、又不是标准内置的
    if (depth < 12) {
      const { result } = await this.props(s, ref), made = result.find((p) => p.name === 'constructor')?.value;
      const native = made?.type === 'function' ? nativeName(String(made.description ?? '')) : null;
      if (native && !builtinNamed(native).some((p) => p.keys.length === 1)) return { kind: 'host', name: HOST[cls] ?? null, cls: native };
      await this.ups(s, [ref]);
      const proto = s.objs[ref].up;
      if (proto != null) {
        const [up] = await this.nodes(s, [proto]);
        if (up.kind === 'host') return { kind: 'host', name: HOST[cls] ?? null, cls };
      }
    }
    return { kind: 'object', cls, sub };
  }

  // ── 闭包、全局、属性 ──
  /** 每个函数的闭包里这些名字现在的值；闭包里没有的看全局 */
  private async vars(s: Session, asks: { ref: number; names: string[] }[]): Promise<{ remotes: any[]; global: boolean[] }[]> {
    const out = asks.map((a) => ({ remotes: a.names.map((): any => null), global: a.names.map(() => false) })), scopes = await Promise.all(asks.map((a) => (a.names.length ? this.inner(s, a.ref, '[[Scopes]]') : null)));
    const left: { a: number; i: number; name: string }[] = [], miss = (a: number, i: number): void => { const name = asks[a].names[i]; if (NAME.test(name)) left.push({ a, i, name }); else out[a].remotes[i] = { no: 'unbound' }; };
    const read = async (some: number[]): Promise<void> => {
      if (!some.length) return;
      const r = await this.call(s, scopes[some[0]].objectId, FROM_SCOPES, [{ value: some.map((a) => asks[a].names) }, ...some.map((a) => ({ objectId: scopes[a].objectId }))], false);
      if ('no' in r) {
        // 其中一个读它要执行页面代码：分开读，只留下它
        if (some.length === 1) out[some[0]].remotes.fill(r); else for (const a of some) await read([a]);
        return;
      }
      const got = await this.items(r.value.objectId);
      let k = 0;
      for (const a of some) asks[a].names.forEach((_, i) => { if (got[k]?.value === 1) out[a].remotes[i] = got[k + 1]; else miss(a, i); k += 2; });
    };
    await read(asks.flatMap((_, a) => (scopes[a]?.objectId ? [a] : [])));
    asks.forEach((x, a) => { if (!scopes[a]?.objectId) x.names.forEach((_, i) => miss(a, i)); });
    const fresh = [...new Set(left.map((x) => x.name))].filter((n) => !s.globals.has(n));
    if (fresh.length) await this.globals(s, s.objs[asks[left[0].a].ref].objectId, fresh);
    for (const x of left) { out[x.a].remotes[x.i] = s.globals.get(x.name); out[x.a].global[x.i] = !('no' in s.globals.get(x.name)) || s.globals.get(x.name).no === 'unbound'; }
    return out;
  }
  private async globals(s: Session, objectId: string, names: string[]): Promise<void> {
    const g = await this.call(s, objectId, 'function () { return ' + namesExpr(names) + '; }', [], false);
    if ('no' in g) {
      if (names.length === 1) s.globals.set(names[0], g); else for (const n of names) await this.globals(s, objectId, [n]);
      return;
    }
    const list = await this.items(g.value.objectId);
    names.forEach((n, k) => s.globals.set(n, list[k * 2]?.value === 1 ? list[k * 2 + 1] : { no: 'unbound' }));
  }
  private async frameNames(s: Session, names: string[]): Promise<any[]> {
    if (!names.length) return [];
    const r = await this.inFrame(s, namesExpr(names));
    if (r.no !== undefined) return names.length === 1 ? [r] : (await Promise.all(names.map((n) => this.frameNames(s, [n])))).flat();
    const list = await this.items(r.objectId);
    return names.map((_, i) => (list[i * 2]?.value === 1 ? list[i * 2 + 1] : { no: 'unbound' }));
  }
  private async propsOf(s: Session, asks: { ref: number; keys: string[] | null }[]): Promise<LiveProps[]> {
    const own = await Promise.all(asks.map((a) => this.props(s, a.ref))), raw = asks.map((): { p: any; holder: number }[] => []);
    // 沿着原型链找；同一层的一起往上走
    let look = asks.flatMap((a, k) => (a.keys ?? []).map((key, i) => ({ k, i, key, at: a.ref })));
    asks.forEach((a, k) => { if (!a.keys) raw[k] = own[k].result.map((p) => ({ p, holder: a.ref })); });
    for (let up = 0; up < 20 && look.length; up++) {
      const at = new Map(await Promise.all([...new Set(look.map((x) => x.at))].map(async (r) => [r, new Map((await this.props(s, r)).result.filter((p) => !p.symbol).map((p) => [String(p.name), p]))] as const)));
      look = look.filter((x) => { const p = at.get(x.at)!.get(x.key); if (p) raw[x.k][x.i] = { p, holder: x.at }; return !p; });
      await this.ups(s, look.map((x) => x.at));
      look = look.flatMap((x) => { const to = s.objs[x.at].up; return to == null ? [] : [{ ...x, at: to }]; });
    }
    const none = { type: 'undefined' }, found = raw.map((r) => r.filter(Boolean));
    await this.ups(s, asks.map((a) => a.ref));
    const vals = await this.intern(s, found.flatMap((r) => r.flatMap(({ p }) => [p.value ?? none, p.get ?? none, p.set ?? none])));
    let n = 0;
    return asks.map((a, k) => ({
      proto: s.objs[a.ref].up == null ? { code: own[k].internal.some((x) => x.name === '[[Prototype]]') ? 'null' : 'undefined' } : { ref: s.objs[a.ref].up! },
      props: found[k].map(({ p, holder }) => {
        const [value, get, set] = [vals[n++], vals[n++], vals[n++]], out: LiveProp = { key: String(p.name), enumerable: !!p.enumerable, ...(p.symbol ? { symbol: symbolCode(p.symbol.description) } : {}) };
        return { ...out, holder, ...(p.get || p.set ? { get, set } : { value }) };
      }),
    }));
  }
  private async read(s: Session, ask: LiveAsk): Promise<LiveReply> {
    const names = await this.intern(s, await this.frameNames(s, ask.names ?? [])), nodes = await this.nodes(s, ask.nodes ?? []);
    const vars: LiveReply['vars'] = [];
    const got = await this.vars(s, (ask.vars ?? []).slice(0, VARS_MAX)), flat = await this.intern(s, got.flatMap((g) => g.remotes));
    let k = 0;
    for (const g of got) vars.push(g.remotes.map((_, i) => ({ ...flat[k++], ...(g.global[i] ? { global: true as const } : {}) })));
    const props = await this.propsOf(s, ask.props ?? []), data: (string | null)[] = [], entries: (LiveValue[] | null)[] = [];
    for (const ref of ask.data ?? []) { const r = await this.call(s, s.objs[ref].objectId, s.dataFn, [], true); data.push('no' in r || typeof r.value !== 'string' || r.value.length > JSON_MAX ? null : r.value); }
    for (const ref of ask.entries ?? []) {
      const r = await this.call(s, s.objs[ref].objectId, 'function () { var out = []; if (this.size > ' + ENTRIES_MAX + ') return null; this.forEach(function (v, k) { out[out.length] = k; out[out.length] = v; }); return out; }', [], false);
      entries.push('no' in r || !r.value?.objectId ? null : await this.intern(s, await this.items(r.value.objectId)));
    }
    return { names, nodes, vars, props, data, entries };
  }
}

function symbolCode(description: unknown): string {
  const text = /^Symbol\((.*)\)$/s.exec(String(description ?? ''))?.[1] ?? '';
  return /^Symbol\.\w+$/.test(text) ? text : 'Symbol(' + JSON.stringify(text) + ')';
}
