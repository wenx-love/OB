/**
 * 2026-12-05 用户（ccprec）：「就是那种不确定的加密方式能不能像这样写一下」「我要的是所有网站」。
 *
 * 加密函数不是标准算法时，说不出它叫什么，但记录到了它这一次调用里又调用了哪些函数、各自的参数和返回值。
 * 这里只按值对：哪个函数的参数就是前面哪一步的结果、最后的输出由哪几段拼成、哪一段是明文的长度。
 * 每一句都是这次调用里实际出现的值对出来的，不读代码、不猜；对不上的一段原样写出来。
 */

export interface ProcValue {
  name: string;
  /** 字符串 */
  s?: string;
  /** 字节（十六进制） */
  h?: string;
  /** 数字、布尔这类直接写出来的值 */
  lit?: string;
  /** 在参数里排第几（没有时按给的顺序） */
  at?: number;
  /** 对象的内容，返回时才读的 */
  held?: boolean;
}
export interface ProcCall {
  id: number;
  /** 函数名（不带脚本名） */
  name: string;
  args: ProcValue[];
  ret?: { s?: string; h?: string };
  /** 返回值没记到的原因 */
  note?: string;
  /** 参数没有都记下的原因 */
  partial?: string;
  /** 它执行期间直接调用的函数（按先后；记录到的） */
  kids?: ProcCall[];
  /** 关于它里面的调用还要说的一句（例如哪个函数调用太频繁没有逐次记录） */
  inner?: string;
}
export interface ProcStep {
  /** 第几步：1、2、3.1…… */
  n: string;
  /** 在第几层（顶层函数直接调用的是 0） */
  depth: number;
  /** 对应哪一次调用 */
  id: number;
  name: string;
  text: string;
}
export interface CallProcess {
  /** 这次调用的输入（顶层函数的参数） */
  inputs: string[];
  steps: ProcStep[];
  /** 最后的输出由什么组成；对不出来时没有 */
  output?: string;
  /** 输出的每个字节都对上了来源 */
  outputComplete: boolean;
  /** 只是转换格式（文字 ↔ 字节、十六进制、Base64、拼接）的调用有几次，已并进各步的说明 */
  folded: number;
  /** 没记到返回值的调用 */
  missing: number;
}

/** 一步里面最多写几次调用（循环里调很多次的，后面的只说次数） */
const SUB_MAX = 8;
const enc = new TextEncoder();
const hexOf = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; };
const textHex = (s: string): string => hexOf(enc.encode(s));
const bytesOfHex = (h: string): Uint8Array => { const o = new Uint8Array(h.length >> 1); for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; };
function base64Of(b: Uint8Array): string {
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let o = '';
  for (let i = 0; i < b.length; i += 3) {
    const x = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    o += T[x >> 18] + T[(x >> 12) & 63] + (i + 1 < b.length ? T[(x >> 6) & 63] : '=') + (i + 2 < b.length ? T[x & 63] : '=');
  }
  return o;
}
/** 一个值按字节算的十六进制（字符串按 UTF-8） */
const canon = (v: { s?: string; h?: string }): string | null => (v.h !== undefined ? v.h.toLowerCase() : v.s !== undefined ? textHex(v.s) : null);
/** 这段字节是不是看得懂的文字（读得通的 UTF-8 且没有控制字符） */
function readable(h: string): string | null {
  if (!h.length) return null;
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(bytesOfHex(h));
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(t) ? null : t;
  } catch { return null; }
}
const ascii = (h: string): string | null => { const t = h.length / 2 <= 64 ? readable(h) : null; return t !== null && /^[\x20-\x7e]+$/.test(t) ? t : null; };
const clip = (s: string, n = 48): string => (s.length > n ? s.slice(0, n) + '…' : s);
const dump = (h: string, n = 8): string => (h.match(/../g) ?? []).slice(0, n).join(' ') + (h.length / 2 > n ? ' …' : '');
/** 原样写一个对不上来源的值 */
function rawText(v: { s?: string; h?: string }): string {
  if (v.s !== undefined) return JSON.stringify(clip(v.s)) + (v.s.length > 48 ? '（共 ' + v.s.length + ' 个字符）' : '');
  const h = v.h ?? '';
  const t = ascii(h);
  return (t !== null ? JSON.stringify(t) : dump(h)) + '（' + h.length / 2 + ' 个字节）';
}
const sizeText = (v: { s?: string; h?: string }): string => (v.s !== undefined ? v.s.length + ' 个字符' : (v.h ?? '').length / 2 + ' 个字节');

interface Known { label: string; bytes: number; text: boolean }
type KnownMap = Map<string, Known>;

/**
 * 把一次调用的过程写出来。
 * @param top 这一次调用（kids 是它执行期间直接调用的函数，可以再带各自的 kids）
 * @param others 同一个函数的另外几次调用（用来看哪一步每次相同、哪一步同样的参数结果却不同）
 * @param inCode 这段文字是不是原样写在脚本里的字面量（可以不给）
 */
export function describeCall(top: ProcCall, others: ProcCall[] = [], inCode?: (text: string) => boolean): CallProcess | null {
  if (!top.kids?.length) return null;
  const known: KnownMap = new Map();
  const inputs: string[] = [];
  for (const a of ordered(top.args)) {
    if (a.lit !== undefined) { inputs.push('参数 ' + a.name + ' = ' + a.lit); continue; }
    const h = canon(a);
    if (!h) continue;
    learn(known, h, '参数 ' + a.name, a.s !== undefined);
    inputs.push('参数 ' + a.name + (a.held ? '（返回时读的）' : '') + '：' + rawText(a));
  }
  if (top.partial) inputs.push('（' + top.partial + '）');
  const st = { steps: [] as ProcStep[], folded: 0, missing: 0 };
  walk(top, others, known, '', 0, st, inCode);
  if (!st.steps.length && !st.folded) return null;
  // 输出由什么组成
  let output: string | undefined;
  let complete = false;
  const oh = top.ret ? canon(top.ret) : null;
  if (oh) {
    const whole = known.get(oh);
    if (whole) { output = whole.label; complete = true; }
    else {
      const coded = top.ret!.s !== undefined ? [...known.entries()].map(([h, k]) => ({ k, how: codecOf(h, top.ret!.s!) })).find((y) => y.how) : undefined;
      if (coded) { output = coded.k.label + '（写成' + coded.how + '）'; complete = true; }
      else {
        const parts = segments(oh, known, 8);
        if (parts.some((p) => p.hit)) { complete = parts.every((p) => p.known); output = parts.map((p) => p.text).join(' + '); }
      }
    }
    if (output) output = sizeText(top.ret!) + ' = ' + output;
  }
  return { inputs, steps: st.steps, ...(output ? { output } : {}), outputComplete: complete, folded: st.folded, missing: st.missing };
}

function learn(known: KnownMap, h: string | null, label: string, text: boolean): void {
  if (h && h.length >= 2 && !known.has(h)) known.set(h, { label, bytes: h.length / 2, text });
}
/** 一个参数是什么：前面的结果、顶层的参数、某个值的长度，都不是就原样写 */
function say(v: ProcValue, known: KnownMap, inCode?: (text: string) => boolean): string {
  if (v.lit !== undefined) return v.lit;
  const h = canon(v);
  if (!h) return '(没记到)';
  const k = known.get(h);
  if (k) return k.label + (k.text && v.h !== undefined && /^参数 /.test(k.label) ? ' 的 UTF-8 字节' : '');
  const len = lengthOf(h, known);
  if (len) return len;
  if (v.s !== undefined && inCode?.(v.s)) return JSON.stringify(clip(v.s)) + '（写在代码里）';
  // 由前面的值接成的（签名常见：路径 + 请求体 + 时间 + 盐）：对上的段至少 8 个字节，段数不多才这样写
  const parts = segments(h, known, 16);
  if (parts.length >= 2 && parts.length <= 9 && parts.some((x) => x.hit)) return parts.map((x) => x.text).join(' + ');
  return rawText(v);
}

function walk(top: ProcCall, peers: ProcCall[], known: KnownMap, prefix: string, depth: number, st: { steps: ProcStep[]; folded: number; missing: number }, inCode?: (text: string) => boolean): void {
  const kids = top.kids ?? [];
  /** 与这次调用对得上的另外几次（调用的函数、先后都一样） */
  const same = peers.filter((o) => (o.kids ?? []).length === kids.length && (o.kids ?? []).every((k, i) => k.name === kids[i].name));
  let n = 0, shown = 0, skipped = 0;
  kids.forEach((k, idx) => {
    const args = ordered(k.args);
    const told = (a: ProcValue): string => say(a, known, inCode);
    if (!k.ret) {
      st.missing++;
      n++;
      st.steps.push({ n: prefix + n, depth, id: k.id, name: k.name, text: k.name + '（' + args.map(told).join('，') + '）：返回值没记到' + (k.note || k.partial ? '（' + [k.note, k.partial].filter(Boolean).join('；') + '）' : '') });
      return;
    }
    const rh = canon(k.ret)!;
    const vals = args.filter((a) => a.lit === undefined).map((a) => ({ a, h: canon(a) })).filter((x): x is { a: ProcValue; h: string } => !!x.h);
    const isText = k.ret.s !== undefined;
    // ① 只是换了写法：结果和某个参数是同样的字节（文字 ↔ 字节），或是它的十六进制 / Base64
    const eq = vals.find((x) => x.h === rh);
    if (eq) { st.folded++; learn(known, rh, told(eq.a), eq.a.s !== undefined); return; }
    const coded = isText ? vals.map((x) => ({ x, how: codecOf(x.h, k.ret!.s!) })).find((y) => y.how) : undefined;
    if (coded) { st.folded++; learn(known, rh, told(coded.x.a) + '（写成' + coded.how + '）', true); return; }
    // ② 只是把参数依次接起来
    if (vals.length >= 2 && vals.map((x) => x.h).join('') === rh) {
      st.folded++;
      const allRaw = vals.every((x) => !known.has(x.h) && !lengthOf(x.h, known));
      const t = allRaw && rh.length / 2 <= 64 ? readable(rh) : null;
      const fixed = variance(idx, k, same) === '每次相同' ? '，每次相同' : '';
      learn(known, rh, t !== null ? JSON.stringify(t) + '（由 ' + vals.length + ' 段接成' + fixed + '）' : vals.map((x) => withSize(told(x.a), x.h)).join(' + '), false);
      return;
    }
    // ③ 真正算了东西的一步
    n++;
    if (shown >= SUB_MAX && depth > 0) { skipped++; learn(known, rh, '第 ' + prefix + n + ' 步的结果', isText); return; }
    shown++;
    const notes: string[] = [];
    const longest = vals.reduce((m, x) => Math.max(m, x.h.length), 0);
    if (!isText && longest === rh.length && rh.length >= 64) notes.push('与输入一样长');
    const vary = variance(idx, k, same);
    if (vary) notes.push(vary);
    if (k.inner) notes.push(k.inner);
    if (k.partial) notes.push(k.partial);
    st.steps.push({ n: prefix + n, depth, id: k.id, name: k.name, text: k.name + '（' + args.map(told).join('，') + '） → ' + sizeText(k.ret) + '：' + (isText ? JSON.stringify(clip(k.ret.s!)) : dump(rh)) + (notes.length ? '（' + notes.join('；') + '）' : '') });
    // 它里面的调用：先写里面，再把它的结果记成「第 n 步的结果」
    if (k.kids?.length) walk(k, same.map((p) => p.kids![idx]), known, prefix + n + '.', depth + 1, st, inCode);
    const inner = known.get(rh);
    if (inner && k.kids?.length && st.steps.length) {
      const me = st.steps.find((s) => s.id === k.id && s.n === prefix + n);
      if (me && /^第 /.test(inner.label)) me.text += '，就是' + inner.label;
    }
    known.set(rh, { label: '第 ' + prefix + n + ' 步的结果', bytes: rh.length / 2, text: isText });
  });
  if (skipped) st.steps.push({ n: prefix + '…', depth, id: top.id, name: top.name, text: '后面还有 ' + skipped + ' 次调用（同样的写法），没有逐次列出' });
}

const withSize = (label: string, h: string): string => (/个字节|个字符/.test(label) ? label : label + '（' + h.length / 2 + ' 个字节）');
function ordered(args: ProcValue[]): ProcValue[] {
  return args.map((a, i) => ({ a, i })).sort((x, y) => (x.a.at ?? x.i) - (y.a.at ?? y.i) || x.i - y.i).map((x) => x.a);
}
/** 字节 → 这个字符串：十六进制 / Base64 */
function codecOf(h: string, s: string): string | null {
  if (h.length < 8) return null;
  if (s === h) return '十六进制';
  if (s === h.toUpperCase()) return '十六进制（大写）';
  const b = base64Of(bytesOfHex(h));
  if (s === b) return ' Base64';
  if (s === b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')) return ' Base64（URL 写法）';
  return null;
}
/** 2 / 4 / 8 个字节正好是某个已知值的字节数（大端或小端） */
function lengthOf(h: string, known: KnownMap): string | null {
  const n = h.length / 2;
  if (n !== 2 && n !== 4 && n !== 8) return null;
  const b = bytesOfHex(h);
  let be = 0, le = 0;
  for (let i = 0; i < n; i++) { be = be * 256 + b[i]; le = le * 256 + b[n - 1 - i]; }
  for (const k of known.values()) {
    // 太短的长度（几个字节）容易碰巧相同：要 16 个字节以上才算
    if (k.bytes < 16) continue;
    if (k.bytes === be) return k.label + ' 的字节数 ' + be + '（' + n + ' 个字节，大端）';
    if (k.bytes === le) return k.label + ' 的字节数 ' + le + '（' + n + ' 个字节，小端）';
  }
  return null;
}
/** 把输出切成一段段：每一处取对得上的最长的已知值；对不上的原样 */
function segments(oh: string, known: KnownMap, min: number): { text: string; known: boolean; hit?: boolean }[] {
  const list = [...known.entries()].filter(([h]) => h.length >= min).sort((a, b) => b[0].length - a[0].length);
  const out: { text: string; known: boolean; hit?: boolean }[] = [];
  let gap = '';
  const flush = (): void => {
    if (!gap) return;
    const len = lengthOf(gap, known);
    const t = ascii(gap);
    out.push(len ? { text: len, known: true } : t !== null ? { text: JSON.stringify(t), known: gap.length >= 8 } : { text: dump(gap) + '（' + gap.length / 2 + ' 个字节，对不上来源）', known: false });
    gap = '';
  };
  for (let o = 0; o < oh.length;) {
    // 太短的已知值不拿来切（容易碰巧相同）：min 是最短要几个十六进制字符
    const hit = list.find(([h]) => oh.startsWith(h, o));
    if (hit) { flush(); out.push({ text: min >= 16 ? hit[1].label : withSize(hit[1].label, hit[0]), known: true, hit: true }); o += hit[0].length; } else { gap += oh.substr(o, 2); o += 2; }
  }
  flush();
  return out;
}
/** 这一步在另外几次调用里：结果每次相同，还是参数相同结果却不同 */
function variance(idx: number, k: ProcCall, peers: ProcCall[]): string | null {
  if (!peers.length || !k.ret) return null;
  const sig = (c: ProcCall): string => ordered(c.args).map((a) => a.lit ?? canon(a) ?? '').join('|');
  const rets = peers.map((p) => p.kids![idx]).filter((c) => !!c?.ret);
  if (!rets.length) return null;
  const mine = canon(k.ret);
  if (rets.every((c) => canon(c.ret!) === mine)) return '每次相同';
  return [k, ...rets].every((c) => !c.partial && sig(c) === sig(k)) ? '同样的参数每次结果不同：随机数，或用了时间这类会变的值' : null;
}
