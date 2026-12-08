/**
 * 2026-12-05 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」。
 *
 * 不碰页面的部分：在脚本里找解密的调用（x.AES.decrypt(…)、sm4.decrypt(…)、名字像解密的函数），对每一处给出
 *   - 包着它的函数（面板按定义位置在页面里找到活着的函数对象）；
 *   - 它用到的、声明在函数外面的名字（闭包里的变量；没有参数的函数可以只读地调用一次看返回值）——密钥常常就在这里；
 *   - 解密调用的各个参数：不涉及这个函数自己的参数和局部变量的，可以在闭包里只读求值；
 *   - 附近的字面量（同一个模块里的、被引用的声明里的）。
 * 这些东西只是候选：拿去用本地的标准实现解那段密文（cipher-search.ts），解得出才算数。
 *
 * Skill：references/response-decode-playbook.md（找第一个消费返回内容的地方，按层还原）；
 * references/crypto-patterns.md（密钥、IV 可能来自配置字段的切片、拼接，不一定直接写着）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import type { SecretSource, DeclaredCall } from './cipher-search.js';
import { utf8Bytes, hexBytes, base64Bytes, type CipherMode, type CipherName } from './algo-kit.js';

export interface ClosureRead {
  /** 声明在函数外面的名字 */
  name: string;
  /** data：读它的值；call0：它是没有参数的函数，只读调用一次看返回值 */
  kind: 'data' | 'call0';
  /** 在闭包里（要按名字传进去）；false = 脚本顶层的 var / function，是全局，直接读得到 */
  closure: boolean;
}

export interface DecryptArg {
  /** 参数的原文 */
  text: string;
  /** 用到的闭包里的名字 */
  names: string[];
  /** 用到了这个函数自己的参数或局部变量：没有停在这个函数里就求不出来 */
  local: boolean;
}

export interface DecryptSite {
  /** 包着它的函数；写在脚本顶层的为 null */
  fn: {
    start: number; end: number; label: string; params: number; arity: number; names: string[];
    /**
     * 包着它的外层函数（由内到外，最多 3 个，不超过 200 KB 的）。解密调用常常写在调用时才创建的匿名函数里（回调、被打包器内联的函数），
     * 页面里没有常驻的函数对象；外层的函数看得到同一批闭包变量，可以从它那里读
     */
    outer: { start: number; end: number; arity: number; names: string[] }[];
  } | null;
  /** 找的是解密的调用还是加密的调用（请求里的加密字段） */
  kind: 'decrypt' | 'encrypt';
  /** 解密调用在原文里的范围 */
  start: number;
  end: number;
  /** 调用的写法（截短）：i.a.AES.decrypt */
  callee: string;
  /** 写法里带的算法名（AES、DES、TripleDES、SM4、RC4……）；没有为 null */
  cipher: string | null;
  args: DecryptArg[];
  /** 这个函数用到的外面的名字（含它调用的函数再用到的，最多 3 层） */
  reads: ClosureRead[];
  /** 越大越像业务代码里解返回内容的地方（库内部的转发排在后面） */
  score: number;
  /** 认得的加密库调用里写明的 iv、模式和这处调用的密钥（静态求，见 declaredOptions）；别的调用没有 */
  declared?: DeclaredOptions;
}

/** 调用里写明的 iv：求出来的字节（按库实际用的长度），和从写法一路追到写死的值的每一步（显示用） */
export interface DeclaredIv {
  bytes: number[];
  /** 写成的字符串（Utf8 / Hex / Base64.parse 的参数、sm-crypto 的十六进制）：导出代码照原样写回去 */
  text?: string;
  /** iv = CryptoJS.enc.Utf8.parse(SECRET_ID)；SECRET_ID = "…" */
  steps: string[];
  /** iv 的值在原文里的位置 */
  at: number;
}

/** 认得的加密库：参数的意思、模式的默认值、iv 怎么读，都按库自己的规矩 */
export type CryptoLib = 'CryptoJS' | 'sm-crypto' | 'WebCrypto';

/**
 * 2026-12-07 用户报告（离线，只给实现和一段密文）：加密调用写明了 {iv: CryptoJS.enc.Utf8.parse(…), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7}，
 * 面板却把 IV 和一堆字面量一起当候选试，明文不是 JSON、别的候选也读得通，结论写成「IV：没找到」。
 * 这里把认得的加密库调用的选项和密钥静态求出来：只认写死的——字面量、只赋值一次的变量、它们用 + 拼起来的，
 * 和 X.enc.Utf8 / Hex / Base64 / Latin1.parse(…)、字节数组；指着对象的变量还要每一处引用都只是读。
 * 求不出来的照实标出来（iv: null）：cipher-search 要知道还有哪些调用的 iv 不知道，才能说这段密文的 IV 就是写明的那个。
 */
export interface DeclaredOptions {
  /** 调用的写法（CryptoJS.AES.encrypt） */
  call: string;
  lib: CryptoLib;
  /** 调用的算法；WebCrypto 的 name 求不出来时没有 */
  alg?: CipherName;
  /** 实际用的模式（写明的；没写按库的默认：CryptoJS 是 CBC，sm-crypto 是 ECB）；求不出来时没有 */
  mode?: CipherMode | 'GCM';
  /**
   * 静态求出来的 iv；null：要用 iv 可求不出来（是参数、变量后来改过、选项对象后面展开了别的对象……）；
   * 没有：这处调用不用另给的 iv（ECB），或者没写 iv（要 iv 的模式会抛错）
   */
  iv?: DeclaredIv | null;
  /** 这处调用的密钥（静态求出来的字节）；求不出来时没有 */
  key?: number[];
}

const CIPHER_NAME = /^(AES|DES|TripleDES|DES3|SM4|sm4|RC4|RC4Drop|Rabbit|RabbitLegacy|Blowfish)$/;
const DECRYPT_CALL = /^(decrypt\w*|\w*Decrypt|decipher\w*|doDecrypt|privateDecrypt)$/;
/** 请求里的加密字段是反过来的：找加密的调用，密钥同样在它附近、在它的闭包里 */
const ENCRYPT_CALL = /^(encrypt\w*|\w*Encrypt|encipher\w*|doEncrypt)$/;
const MAX_READS = 48;

export function fnLabel(f: NodePath<t.Function>): string {
  const n = f.node as any;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (t.isIdentifier(l)) return l.name;
    if (t.isMemberExpression(l) && !l.computed && t.isIdentifier(l.property)) return l.property.name;
  }
  const key = f.isObjectMethod() || f.isClassMethod() ? n.key : p?.isObjectProperty() ? p.node.key : null;
  if (key && t.isIdentifier(key)) return key.name;
  if (key && t.isStringLiteral(key)) return key.value;
  return '(匿名函数)';
}

/**
 * 页面里这个函数对象的 length 和 name 会是什么（面板据此先粗筛，再比源码）。
 * name 按语言规定的推断：自己的名字；匿名函数赋给变量、写成对象的属性时是变量名、属性名；赋给 a.b 的没有名字。
 * 推断不了的（计算出来的属性名）names 为空，要靠只按参数个数筛
 */
export function fnIdentity(f: NodePath<t.Function>): { arity: number; names: string[] } {
  const n = f.node as any;
  let arity = 0;
  for (const p of f.node.params) { if (t.isAssignmentPattern(p) || t.isRestElement(p)) break; arity++; }
  const keyName = (k: t.Node, computed: boolean): string | null => (!computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : t.isNumericLiteral(k) ? String(k.value) : null);
  if (n.id && t.isIdentifier(n.id)) return { arity, names: [n.id.name] };
  if (f.isObjectMethod() || f.isClassMethod()) {
    const k = keyName(n.key, !!n.computed);
    return { arity, names: k === null ? [] : [n.kind === 'get' || n.kind === 'set' ? n.kind + ' ' + k : k] };
  }
  const p = f.parentPath;
  let name: string | null = '';
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) name = p.node.id.name;
  else if (p?.isAssignmentExpression() && p.node.right === n && t.isIdentifier(p.node.left)) name = p.node.left.name;
  else if (p?.isAssignmentPattern() && p.node.right === n && t.isIdentifier(p.node.left)) name = p.node.left.name;
  else if ((p?.isObjectProperty() || p?.isClassProperty()) && (p.node as any).value === n) name = keyName((p.node as any).key, !!(p.node as any).computed);
  else if (p?.isExportDefaultDeclaration()) name = 'default';
  return { arity, names: name === null ? [] : name === '' ? [''] : [name, ''] };
}

const inside = (b: Binding, f: t.Node): boolean => { const s = b.identifier.start ?? -1; return s >= f.start! && s < f.end!; };
/** 声明是函数时，它有几个参数；不是函数返回 -1 */
function fnParams(b: Binding): number {
  const p = b.path;
  if (p.isFunctionDeclaration()) return p.node.params.length;
  if (p.isVariableDeclarator()) { const i = p.node.init; if (i && (t.isFunctionExpression(i) || t.isArrowFunctionExpression(i))) return i.params.length; }
  return -1;
}
function fnBodyPath(b: Binding): NodePath<t.Function> | null {
  const p = b.path;
  if (p.isFunctionDeclaration()) return p as NodePath<t.Function>;
  if (p.isVariableDeclarator()) { const i = p.get('init') as NodePath; if (i.isFunctionExpression() || i.isArrowFunctionExpression()) return i as NodePath<t.Function>; }
  return null;
}

/** 这段代码里引用到的、声明在 root 之外的名字 */
function outerRefs(at: NodePath, root: t.Node): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const see = (p: NodePath<t.Identifier>): void => {
    if (!p.isReferencedIdentifier()) return;
    const b = p.scope.getBinding(p.node.name);
    if (b && !inside(b, root) && !out.has(p.node.name)) out.set(p.node.name, b);
  };
  if (at.isIdentifier()) see(at as NodePath<t.Identifier>);
  at.traverse({ Identifier: see } as any);
  return out;
}

/**
 * 脚本里解密的调用。只看 x.decrypt(…) 一类的成员调用和名字像解密的函数调用；每一处连同包着它的函数、
 * 它用到的外面的名字、各参数能不能在闭包里求值。按 score 从大到小。kind 为 encrypt 时找的是加密的调用（请求里的加密字段用）
 */
export function decryptSites(ast: File, kind: 'decrypt' | 'encrypt' = 'decrypt'): DecryptSite[] {
  const out: DecryptSite[] = [];
  const CALL = kind === 'encrypt' ? ENCRYPT_CALL : DECRYPT_CALL;
  const jsonFn = kind === 'encrypt' ? 'stringify' : 'parse';
  const module = ast.program.sourceType === 'module';
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      let name: string | null = null, cipher: string | null = null;
      if (t.isMemberExpression(c)) {
        name = !c.computed && t.isIdentifier(c.property) ? c.property.name : t.isStringLiteral(c.property) ? c.property.value : null;
        // x.AES.decrypt、sm4.decrypt、this.sm4.decrypt
        const o = c.object;
        const on = t.isMemberExpression(o) ? (!o.computed && t.isIdentifier(o.property) ? o.property.name : t.isStringLiteral(o.property) ? o.property.value : null) : t.isIdentifier(o) ? o.name : null;
        if (on && CIPHER_NAME.test(on)) cipher = on === 'sm4' ? 'SM4' : on === 'DES3' ? 'TripleDES' : on;
      } else if (t.isIdentifier(c)) name = c.name;
      if (!name || !CALL.test(name) || p.node.start == null || p.node.end == null) return;
      if (p.node.arguments.length === 0) return;
      const f = p.getFunctionParent() as NodePath<t.Function> | null;
      const fnNode = f?.node ?? null;
      const args: DecryptArg[] = p.get('arguments').map((a) => {
        const names: string[] = [];
        let local = false;
        const see = (ip: NodePath<t.Identifier>): void => {
          if (!ip.isReferencedIdentifier()) return;
          const b = ip.scope.getBinding(ip.node.name);
          if (!b) return;
          // 参数表达式自己里面声明的（回调的参数）不算
          const bs = b.identifier.start ?? -1;
          if (bs >= a.node.start! && bs < a.node.end!) return;
          if (fnNode && inside(b, fnNode)) { local = true; return; }
          if ((module || b.scope.block.type !== 'Program' || (b.kind !== 'var' && b.kind !== 'hoisted')) && !names.includes(ip.node.name)) names.push(ip.node.name);
        };
        if (a.isIdentifier()) see(a as NodePath<t.Identifier>);
        a.traverse({ Identifier: see, ThisExpression() { local = true; } } as any);
        return { text: '', names, local, _s: a.node.start!, _e: a.node.end! } as DecryptArg & { _s: number; _e: number };
      });
      // 这个函数用到的外面的名字，连同它调用的函数再用到的（最多 3 层）
      const reads: ClosureRead[] = [];
      if (f && fnNode) {
        const seen = new Set<string>();
        let layer: { at: NodePath; root: t.Node }[] = [{ at: f, root: fnNode }];
        for (let depth = 0; depth < 3 && layer.length && reads.length < MAX_READS; depth++) {
          const next: typeof layer = [];
          for (const { at, root } of layer) {
            for (const [nm, b] of outerRefs(at, root)) {
              if (seen.has(nm) || reads.length >= MAX_READS) continue;
              seen.add(nm);
              // 声明在目标函数里面的（它调用的内层函数用到的）不在目标函数的闭包里
              if (inside(b, fnNode)) continue;
              const params = fnParams(b);
              if (b.path.isClassDeclaration() || b.kind === 'module') continue;
              const closure = module || b.scope.block.type !== 'Program' || (b.kind !== 'var' && b.kind !== 'hoisted');
              if (params <= 0) reads.push({ name: nm, kind: params === 0 ? 'call0' : 'data', closure });
              const body = fnBodyPath(b);
              if (body) next.push({ at: body, root: body.node });
            }
          }
          layer = next;
        }
      }
      const params = fnNode ? fnNode.params.length : 0;
      const outer: { start: number; end: number; arity: number; names: string[] }[] = [];
      for (let q = (f?.parentPath?.getFunctionParent() ?? null) as NodePath<t.Function> | null; q && outer.length < 3; q = (q.parentPath?.getFunctionParent() ?? null) as NodePath<t.Function> | null) {
        if (q.node.end! - q.node.start! <= 200_000) outer.push({ start: q.node.start!, end: q.node.end!, ...fnIdentity(q) });
      }
      const first = p.node.arguments[0];
      const firstFromParam = !!fnNode && ((t.isIdentifier(first) && fnNode.params.some((x) => t.isIdentifier(x, { name: first.name }))) || (t.isMemberExpression(first) && t.isIdentifier(first.object) && fnNode.params.some((x) => t.isIdentifier(x, { name: (first.object as t.Identifier).name }))));
      let parses = false;
      f?.traverse({ CallExpression(q: NodePath<t.CallExpression>) { const cc = q.node.callee; if (t.isMemberExpression(cc) && t.isIdentifier(cc.object, { name: 'JSON' }) && t.isIdentifier(cc.property, { name: jsonFn })) parses = true; } } as any);
      const label = f ? fnLabel(f) : '';
      const declared = declaredOptions(p);
      const score =(cipher ? 4 : 0) + (args.slice(1).some((a) => !a.local) ? 3 : 0) + (firstFromParam ? 1 : 0) + (parses ? 2 : 0) + (f && CALL.test(label) ? 1 : 0)
        // 库内部的转发：每个参数都是原样传下去的形参
        - (args.length >= 3 && args.every((a) => a.local && a.names.length === 0) && !cipher ? 3 : 0);
      out.push({
        fn: fnNode && f ? { start: fnNode.start!, end: fnNode.end!, label, params, ...fnIdentity(f), outer } : null,
        kind, start: p.node.start, end: p.node.end,
        callee: '', cipher, args, reads, score,
        ...(declared ? { declared } : {}),
        _callee: [c.start!, c.end!],
      } as DecryptSite & { _callee: [number, number] });
    },
  } as any);
  return out.sort((a, b) => b.score - a.score || a.start - b.start);
}

/**
 * 范围与 [start, end) 最接近的那个函数（解密调用是在还原后的代码里找到的，位置对回原文后不一定正好落在函数的边上）：
 * 取与这个范围重合比例最大的函数，重合不到八成的不要
 */
export function fnRangeAt(ast: File, start: number, end: number): { start: number; end: number; arity: number; names: string[] } | null {
  let best: { start: number; end: number; arity: number; names: string[] } | null = null;
  let bestRatio = 0.8;
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const s = p.node.start!, e = p.node.end!;
      if (e <= start || s >= end) { if (s >= end) p.skip(); return; }
      const overlap = Math.min(e, end) - Math.max(s, start);
      const ratio = overlap / (Math.max(e, end) - Math.min(s, start));
      if (ratio > bestRatio) { bestRatio = ratio; best = { start: s, end: e, ...fnIdentity(p) }; }
    },
  } as any);
  return best;
}

/** 填上原文里的文字（decryptSites 不带原文，省得每个参数都切一次大字符串） */
export function withText(sites: DecryptSite[], code: string): DecryptSite[] {
  for (const s of sites as (DecryptSite & { _callee?: [number, number] })[]) {
    if (s._callee) { s.callee = code.slice(s._callee[0], s._callee[1]).replace(/\s+/g, ' ').slice(0, 80); delete s._callee; }
    for (const a of s.args as (DecryptArg & { _s?: number; _e?: number })[]) {
      if (a._s != null && a._e != null) { a.text = code.slice(a._s, a._e); delete a._s; delete a._e; }
    }
  }
  return sites;
}

/** 名字对得上 re 的调用（f(…)、x.f(…)）在原文里的位置 */
export function callOffsets(ast: File, re: RegExp, max = 200): number[] {
  const out: number[] = [];
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      if (out.length >= max) { p.stop(); return; }
      const c = p.node.callee;
      const name = t.isIdentifier(c) ? c.name : t.isMemberExpression(c) ? (!c.computed && t.isIdentifier(c.property) ? c.property.name : t.isStringLiteral(c.property) ? c.property.value : null) : null;
      if (name && re.test(name) && p.node.start != null) out.push(p.node.start);
    },
  } as any);
  return out;
}

/** 这些位置各自所在的模块：包着它的最外层的、不超过 200 KB 的函数；写在脚本顶层的取前后各 5000 个字符 */
export function moduleRanges(ast: File, offsets: number[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const left = new Set(offsets);
  if (!left.size) return out;
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const s = p.node.start!, e = p.node.end!;
      if (e - s > 200_000) return;
      const inside = [...left].filter((o) => o >= s && o < e);
      if (!inside.length) { p.skip(); return; }
      out.push({ start: s, end: e });
      for (const o of inside) left.delete(o);
      // 这个函数引用到的、声明在脚本顶层的名字（var KEY = "…"；function sign(){…}）：声明也算附近
      const seen = new Set<string>();
      p.traverse({
        Identifier(ip: NodePath<t.Identifier>) {
          if (seen.has(ip.node.name) || !ip.isReferencedIdentifier()) return;
          seen.add(ip.node.name);
          const b = ip.scope.getBinding(ip.node.name);
          const d = b?.path.node;
          if (b && b.scope.block.type === 'Program' && d && d.start != null && d.end != null && d.end - d.start <= 20_000 && !(d.start >= s && d.end <= e)) out.push({ start: d.start, end: d.end });
        },
      } as any);
      p.skip();
    },
  } as any);
  for (const o of left) out.push({ start: Math.max(0, o - 5000), end: o + 5000 });
  return out;
}

/** 「附近」的范围：包着解密调用的模块（最外层的、不超过 200 KB 的函数），和它引用到的外面的声明 */
export function nearRanges(ast: File, sites: DecryptSite[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const want = new Set(sites.filter((s) => s.fn).map((s) => s.fn!.start));
  const names = new Set(sites.flatMap((s) => s.reads.map((r) => r.name)));
  for (const s of sites) if (!s.fn) out.push({ start: Math.max(0, s.start - 5000), end: s.end + 5000 });
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      if (!want.has(p.node.start!)) return;
      let best: t.Node = p.node;
      for (let f = p.parentPath?.getFunctionParent(); f; f = f.parentPath?.getFunctionParent() ?? null) {
        if (f.node.end! - f.node.start! <= 200_000) best = f.node;
      }
      out.push({ start: best.start!, end: best.end! });
      // 引用到的外面的声明（顶层的 const KEY = "…"）
      for (const nm of names) {
        const b = p.scope.getBinding(nm);
        const d = b?.path.node;
        if (d && d.start != null && d.end != null && d.end - d.start <= 20_000) out.push({ start: d.start, end: d.end });
      }
    },
  } as any);
  return out;
}

/**
 * 脚本里的字面量：字符串、没有插值的模板字符串、8 / 12 / 16 / 24 / 32 个字节的数字数组。near 里的标成「附近」。
 * 远处的只留 4～256 个字符的，最多 max 个
 */
export function secretLiterals(ast: File, near: { start: number; end: number }[], script: string, max = 8000): SecretSource[] {
  const out: SecretSource[] = [];
  const seen = new Map<string, SecretSource>();
  const isNear = (at: number): boolean => near.some((r) => at >= r.start && at < r.end);
  let far = 0;
  const add = (text: string, at: number): void => {
    if (text.length < 1 || text.length > 512) return;
    const n = isNear(at);
    const had = seen.get(text);
    if (had) { if (n && !had.near) { had.near = true; had.at = at; } return; }
    if (!n && (text.length < 4 || text.length > 256 || ++far > max)) return;
    const s: SecretSource = { from: '字面量 ' + JSON.stringify(text.length > 48 ? text.slice(0, 48) + '…' : text), text, at, script, ...(n ? { near: true } : {}) };
    seen.set(text, s);
    out.push(s);
  };
  traverse(ast, {
    StringLiteral(p: NodePath<t.StringLiteral>) { if (p.node.start != null) add(p.node.value, p.node.start); },
    TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
      if (p.node.expressions.length === 0 && p.node.quasis.length === 1 && p.node.start != null) add(p.node.quasis[0].value.cooked ?? '', p.node.start);
    },
    ArrayExpression(p: NodePath<t.ArrayExpression>) {
      const els = p.node.elements;
      if (![8, 12, 16, 24, 32].includes(els.length) || p.node.start == null) return;
      const bytes: number[] = [];
      for (const e of els) { if (!t.isNumericLiteral(e) || !Number.isInteger(e.value) || e.value < 0 || e.value > 255) return; bytes.push(e.value); }
      if (new Set(bytes).size < 4) return;
      out.push({ from: '字面量（' + bytes.length + ' 个字节的数组）', bytes, at: p.node.start, script, ...(isNear(p.node.start) ? { near: true } : {}) });
    },
  } as any);
  return out;
}

/** 在闭包里求值用的表达式：SECRETS 是 cipher-search.ts 的 PAGE_SECRETS_FN（把值里可能是密钥的东西列出来） */
export interface ClosureProbe {
  id: string;
  /** 求值的表达式（已经包上了 SECRETS） */
  expression: string;
  /** 用到的闭包里的名字 */
  names: string[];
  /** 这个值是什么（显示用）：f 的闭包变量 a、c() 的返回值、解密调用的第 2 个参数 c() */
  what: string;
}

/** 一处解密调用要在闭包里读的东西：外面的变量、没有参数的函数的返回值、解密调用的各个参数（对象字面量按属性分开读） */
export function closureProbes(site: DecryptSite, secretsFn: string): ClosureProbe[] {
  const out: ClosureProbe[] = [];
  const label = site.fn?.label ?? '';
  const wrap = (e: string): string => '(' + secretsFn + ')(' + e + ')';
  site.args.forEach((a, i) => {
    if (i === 0 || a.local || !a.text || a.text.length > 400) return;
    out.push({ id: 'arg:' + i, expression: wrap(a.text), names: a.names, what: (site.kind === 'encrypt' ? '加密' : '解密') + '调用的第 ' + (i + 1) + ' 个参数 ' + (a.text.length > 60 ? a.text.slice(0, 60) + '…' : a.text) });
  });
  for (const r of site.reads) {
    const e = r.kind === 'call0' ? r.name + '()' : r.name;
    out.push({ id: (r.kind === 'call0' ? 'call:' : 'var:') + r.name, expression: wrap(e), names: r.closure ? [r.name] : [], what: r.kind === 'call0' ? e + ' 的返回值（' + label + ' 用到的函数）' : label + ' 用到的外层变量 ' + r.name });
  }
  return out;
}

// ── 调用里写明的 iv、模式（DeclaredOptions）──

/** 编码器：X.enc.Utf8.parse(s) 等（CryptoJS 的写法，打包改名后 .enc.Utf8.parse 照旧） */
const ENCODERS = new Set(['Utf8', 'Hex', 'Base64', 'Base64url', 'Latin1']);
const MODES: Record<string, CipherMode | 'GCM'> = { CBC: 'CBC', ECB: 'ECB', CTR: 'CTR', CTRGLADMAN: 'CTR', CFB: 'CFB', OFB: 'OFB', GCM: 'GCM' };
const BLOCK: Record<CipherName, number> = { AES: 16, SM4: 16, DES: 8, '3DES': 8 };
/** 全局对象：经典脚本顶层的 var 是它的属性 */
const GLOBAL_OBJ = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);

/** 显示用的写法（只给这里认得的几种；长字符串截短） */
function show(n: t.Node | null | undefined, depth = 0): string {
  if (!n || depth > 6) return '…';
  if (t.isIdentifier(n)) return n.name;
  if (t.isThisExpression(n)) return 'this';
  if (t.isStringLiteral(n)) return JSON.stringify(n.value.length > 48 ? n.value.slice(0, 48) + '…' : n.value);
  if (t.isNumericLiteral(n)) return String(n.value);
  if (t.isTemplateLiteral(n)) return n.expressions.length ? '`…`' : JSON.stringify(n.quasis[0].value.cooked ?? '');
  if (t.isMemberExpression(n)) return show(n.object, depth + 1) + (n.computed ? '[' + show(n.property, depth + 1) + ']' : '.' + show(n.property, depth + 1));
  if (t.isCallExpression(n) || t.isNewExpression(n)) return (t.isNewExpression(n) ? 'new ' : '') + show(n.callee as t.Node, depth + 1) + '(' + n.arguments.map((x) => show(x as t.Node, depth + 1)).join(', ') + ')';
  if (t.isBinaryExpression(n)) return show(n.left as t.Node, depth + 1) + ' ' + n.operator + ' ' + show(n.right, depth + 1);
  if (t.isArrayExpression(n)) return '[' + n.elements.length + ' 个元素]';
  if (t.isObjectExpression(n)) return '{…}';
  return '…';
}

const memberName = (m: t.MemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);
const keyName = (p: NodePath<t.ObjectProperty>): string | null => {
  const k = p.node.key;
  return t.isStringLiteral(k) ? k.value : !p.node.computed && t.isIdentifier(k) ? k.name : null;
};

/**
 * 认得的加密库调用：CryptoJS 的 X.AES / DES / TripleDES.encrypt|decrypt(数据, 密钥, cfg)，sm-crypto 的 sm4.encrypt|decrypt(数据, 密钥, options)，
 * WebCrypto 的 crypto.subtle.encrypt|decrypt(algorithm, key, data)。别的（自己包的 encrypt(…)、认不出的库）不知道参数是什么意思，不求
 */
function cryptoCall(n: t.CallExpression): { lib: CryptoLib; alg?: CipherName } | null {
  const c = n.callee;
  if (!t.isMemberExpression(c)) return null;
  const m = memberName(c);
  if (m !== 'encrypt' && m !== 'decrypt') return null;
  const o = c.object;
  const on = t.isMemberExpression(o) ? memberName(o) : t.isIdentifier(o) ? o.name : null;
  if (on === 'AES') return { lib: 'CryptoJS', alg: 'AES' };
  if (on === 'DES') return { lib: 'CryptoJS', alg: 'DES' };
  if (on === 'TripleDES') return { lib: 'CryptoJS', alg: '3DES' };
  if (on === 'sm4') return { lib: 'sm-crypto', alg: 'SM4' };
  if (on === 'subtle') return { lib: 'WebCrypto' };
  return null;
}

interface ProgramFacts {
  /** 直接调用的 eval(…)、with：哪个变量都可能被改，静态值不算数 */
  dynamic: boolean;
  /**
   * 在全局作用域里跑字符串代码：Function(…)、new Function(…)、不是直接调用的 eval（(0, eval)(…)、var e = eval、window.eval(…)）、
   * setTimeout("…")、x.constructor("…")。拿到 Function 构造函数的写法数不完（var F = Function、Function.call(…)、Reflect.construct(Function, …)、
   * var C = f.constructor、f["constr" + "uctor"](…)），所以 Function、x.constructor、名字可能是这几个的 x[k] 只要拿去用了都算（ctorEscapes）。
   * 经典脚本顶层声明的变量（var / let / const）它们都碰得到，函数里的碰不到
   */
  globalCode: boolean;
  /**
   * 写过的成员名：x.NAME = …、x["NAME"] = …、++、delete、解构和 for 的目标、Reflect.set(x, "NAME", …)、Object.defineProperty(x, "NAME", …)、
   * Object.assign(x, { NAME: … })……，x 是本脚本里只赋值一次的对象字面量、数组字面量以外的任何东西。全局对象拿到手的写法数不完
   * （var w = window、函数里的 this、(window || {})、document.defaultView），按名字看：经典脚本顶层的 var 是全局对象上的同名属性
   */
  written: Set<string>;
  /** 读出来、还可能接着改的成员名（同上）：顶层 var 指着的对象这样拿到就能改它的成员。拿去比较、判断、看类型、当函数调的不算（harmlessRead） */
  read: Set<string>;
  /** 全局对象上算出来的名字（window[k]）：只知道开头的（"cb_" + n）记开头，什么都不知道的记 '' */
  writePrefixes: string[];
  readPrefixes: string[];
  /**
   * 共用的对象（Object、JSON、console、CryptoJS 这类全局变量，它们的成员，经变量、形参转手的）上算出来的成员名（Object["free" + "ze"] = …）：
   * root 是链最前面的全局变量名，'' 是不知道
   */
  memberPrefixes: { root: string; prefix: string }[];
  /** 本脚本给 console、console.X、JSON、JSON.stringify 赋过值（window["con" + "sole"] = … 也算）：它们不算只读 */
  printReplaced: boolean;
  /**
   * Object.prototype 可能被本脚本改过：Object.prototype、x.__proto__、Object.getPrototypeOf(…) 拿去写成员、存进变量、传给函数（defineProperty……），
   * 或者用过 __defineGetter__ / __defineSetter__。改过就不信读字面量里没有的键（原型上的 getter）、JSON.stringify（原型上的 toJSON）
   */
  protoTouched: boolean;
  module: boolean;
}
const programFacts = new WeakMap<t.Node, ProgramFacts>();
const PRINT = new Set(['console', 'JSON']);
/** 读出来的值只拿去比较、判断真假、看类型、当函数调（对象调不了），或者只取它的 length、字符串方法的结果：改不了它 */
const HARMLESS_MEMBERS = new Set(['length', 'toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'trim', 'trimStart', 'trimEnd', 'indexOf', 'lastIndexOf',
  'includes', 'startsWith', 'endsWith', 'charAt', 'charCodeAt', 'codePointAt', 'slice', 'substring', 'substr', 'split', 'replace', 'replaceAll', 'match', 'search', 'padStart', 'padEnd',
  'localeCompare', 'normalize', 'at']);
function harmlessRead(q: NodePath): boolean {
  const up = q.parentPath;
  if (!up) return false;
  if ((up.isCallExpression() || up.isOptionalCallExpression() || up.isNewExpression()) && up.node.callee === q.node) return true;
  if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === q.node) {
    const m = memberName(up.node as t.MemberExpression);
    if (m === 'length') return !written(up);
    if (m === null || !HARMLESS_MEMBERS.has(m)) return false;
    const call = up.parentPath;
    return !!call && (call.isCallExpression() || call.isOptionalCallExpression()) && call.node.callee === up.node;
  }
  return inertUse(q);
}
/** 只拿来比较、判断真假、看类型，或者单独一句：值本身没被拿去用 */
function inertUse(q: NodePath): boolean {
  const up = q.parentPath;
  if (!up) return false;
  if (up.isBinaryExpression() && /^(===|!==|==|!=|<|<=|>|>=|instanceof|in)$/.test(up.node.operator)) return true;
  if (up.isUnaryExpression() && /^(typeof|!|void)$/.test(up.node.operator)) return true;
  if (up.isExpressionStatement()) return true;
  if (up.isLogicalExpression({ operator: '&&' }) && up.node.left === q.node) return true;
  if ((up.isIfStatement() || up.isWhileStatement() || up.isDoWhileStatement() || up.isForStatement() || up.isConditionalExpression()) && (up.node as { test?: t.Node | null }).test === q.node) return true;
  return (up.isSwitchStatement() && up.node.discriminant === q.node) || (up.isSwitchCase() && up.node.test === q.node);
}
/**
 * window[k] 的 k：写死的开头（"cb_" + n、`cb_${n}`，或者只赋值一次、初值是这种写法的变量）；不知道的 ''。
 * 变量是经典脚本顶层的、又被按名字写过或者脚本里有全局字符串代码的，也不知道（F 要先看完整个脚本）
 */
function keyPrefix(q: NodePath, n: t.Node, F: ProgramFacts, depth = 0): string {
  if (t.isStringLiteral(n)) return n.value;
  if (t.isTemplateLiteral(n)) return n.quasis[0]?.value.cooked ?? '';
  if (t.isBinaryExpression(n) && n.operator === '+') return keyPrefix(q, n.left as t.Node, F, depth);
  if (!t.isIdentifier(n) || depth > 4) return '';
  const b = q.scope.getBinding(n.name);
  if (!b?.constant || !b.path.isVariableDeclarator() || !b.path.node.init) return '';
  if (b.path.parentPath?.parentPath?.isProgram() && !F.module && (F.globalCode || F.written.has(n.name))) return '';
  return keyPrefix(b.path, b.path.node.init, F, depth + 1);
}
const hits = (name: string, prefixes: string[]): boolean => prefixes.some((p) => name.startsWith(p));
const stringish = (n: t.Node | undefined): boolean => !!n && (t.isStringLiteral(n) || t.isTemplateLiteral(n) || (t.isBinaryExpression(n) && n.operator === '+'));
/** 拿到手就能在全局作用域里跑字符串代码的成员名：x.constructor（函数的是 Function）、window.Function、window.eval */
const CODE_RUNNERS = ['constructor', 'Function', 'eval'];
/**
 * 交给 Function / eval 也跑不出代码的参数：数字、true / false、null、函数和类（转成字符串是一段不调用的声明，eval 不跑不是字符串的）、
 * 只有数据的对象字面量（转成 "[object Object]"）
 */
function inertArg(n: t.Node): boolean {
  if (t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n) || t.isFunctionExpression(n) || t.isArrowFunctionExpression(n) || t.isClassExpression(n)) return true;
  return t.isObjectExpression(n) && n.properties.every((x) => t.isObjectProperty(x) && !x.computed
    && !/^(toString|valueOf|__proto__)$/.test(t.isIdentifier(x.key) ? x.key.name : t.isStringLiteral(x.key) ? x.key.value : ''));
}
const callOf = (c: NodePath | null | undefined, callee: t.Node): c is NodePath<t.CallExpression | t.OptionalCallExpression | t.NewExpression> =>
  !!c && (c.isCallExpression() || c.isOptionalCallExpression() || c.isNewExpression()) && c.node.callee === callee;
/**
 * q 的值可能是 Function 构造函数（或 eval）：这样用它能不能跑字符串代码。带着可能是代码的参数调用、new；读 .call / .apply / .bind、别的成员；
 * 赋给变量、传参、放进数组对象、返回……都算。只比较、看类型、判断真假、单独一句、读 .prototype / .name / .length、写它的成员、
 * 不带参数（或只带 inertArg）调用的不算。
 * callsOnly：名字一点不知道的 x[k]，和 window[k](…) 一样只算带着字符串代码的调用（x[k]("…")、x[k].call(null, "…")、
 * 只赋值一次、初值是字符串的变量也算）；拿去存、传，参数是别的值（JSONP 的 window[cb](data)）的不算
 */
function ctorEscapes(q: NodePath, callsOnly = false): boolean {
  const up = q.parentPath;
  if (!up) return false;
  const args = (c: NodePath<t.CallExpression | t.OptionalCallExpression | t.NewExpression>): NodePath[] => c.get('arguments') as NodePath[];
  if (callOf(up, q.node)) return callsOnly ? args(up).some(codeArg) : !(up.node.arguments as t.Node[]).every(inertArg);
  if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === q.node) {
    if (written(up)) return false;
    const m = memberName(up.node as t.MemberExpression);
    if (m === 'call' || m === 'apply' || m === 'bind') {
      if (!callsOnly) return true;
      const c = up.parentPath;
      if (!callOf(c, up.node)) return false;
      const rest = args(c).slice(1);
      // x[k].apply(null, ["…"])
      return m === 'apply' ? rest.some((a) => a.isArrayExpression() && (a.get('elements') as NodePath[]).some((e) => !!e.node && codeArg(e))) : rest.some(codeArg);
    }
    return !callsOnly && !(m !== null && /^(prototype|name|length)$/.test(m));
  }
  return !callsOnly && !inertUse(q);
}
/** 可能是一段代码的参数：写死的字符串（拼起来的、模板），或者只赋值一次、初值是这种的变量 */
function codeArg(a: NodePath): boolean {
  if (stringish(a.node)) return true;
  if (!a.isIdentifier()) return false;
  const b = a.scope.getBinding(a.node.name);
  return !!b?.constant && b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id) && stringish(b.path.node.init ?? undefined);
}
/** Object.prototype 这类拿到手只读一个成员（.hasOwnProperty、.toString，再拿去 .call）或者拿去比较：改不了它 */
function protoHarmless(q: NodePath): boolean {
  const up = q.parentPath;
  if (up && (up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === q.node) {
    const m = memberName(up.node as t.MemberExpression);
    return m !== null && !written(up) && !/^(__defineGetter__|__defineSetter__|__proto__)$/.test(m);
  }
  return inertUse(q);
}
/**
 * root.name（console.log、JSON.stringify、Object.freeze、CryptoJS.enc.Hex.stringify）可能被本脚本换过：按名字写过这个成员、
 * root 本身被换过（console = …、window["con" + "sole"] = …），或者共用对象上算出来的成员名对得上（root 是 '' 时哪个都算）
 */
function replacedMember(F: ProgramFacts, root: string, name: string): boolean {
  return F.written.has(name) || (root !== '' && (F.written.has(root) || hits(root, F.writePrefixes)))
    || F.memberPrefixes.some((m) => (m.root === '' || root === '' || m.root === root) && name.startsWith(m.prefix));
}

/** 整个脚本只看一遍（大脚本里成千上万处调用共用） */
function factsOf(p: NodePath): ProgramFacts {
  const prog = p.scope.getProgramParent().path;
  const had = programFacts.get(prog.node);
  if (had) return had;
  const F: ProgramFacts = { dynamic: false, globalCode: false, written: new Set(), read: new Set(), writePrefixes: [], readPrefixes: [], memberPrefixes: [],
    printReplaced: false, protoTouched: false, module: (prog.node as t.Program).sourceType === 'module' };
  /** 算出来的名字，看完整个脚本再求开头（keyPrefix 要用 written、globalCode） */
  const keys: { q: NodePath; n: t.Node; write: boolean }[] = [];
  /** 共用对象上算出来的成员名（写），同上 */
  const memberKeys: { q: NodePath; n: t.Node; root: string }[] = [];
  /** 名字算出来的 x[k]、Reflect.get(x, k)，拿去用了（ctorEscapes）：名字可能是 constructor / Function / eval 的，就是拿到了 Function 或 eval */
  const ctorKeys: { q: NodePath; n: t.Node }[] = [];
  const unbound = (q: NodePath, name: string): boolean => !q.scope.hasBinding(name, { noGlobals: true });

  /** 对象、数组字面量里的各个值（套着的字面量往里拆） */
  const literalValues = (lit: NodePath, out: NodePath[]): void => {
    const kids = lit.isObjectExpression() ? (lit.get('properties') as NodePath[]).filter((x) => x.isObjectProperty()).map((x) => x.get('value') as NodePath)
      : lit.isArrayExpression() ? (lit.get('elements') as NodePath[]).filter((x) => !!x.node) : [];
    for (const k of kids) if (k.isObjectExpression() || k.isArrayExpression()) literalValues(k, out); else out.push(k);
  };
  /** 形参在看得见的调用处收到的实参：立即调用的 (function (g) {…})(this)、.call(x, …)，有名字的函数按名字直接调的 */
  const argsFor = (b: Binding): NodePath[] => {
    const fn = b.scope.path;
    if (!fn.isFunction()) return [];
    const idx = (fn.node.params as t.Node[]).indexOf(b.path.node);
    if (idx < 0) return [];
    const calls: { c: NodePath<t.CallExpression>; at: number }[] = [];
    const up = fn.parentPath;
    if (up?.isCallExpression() && up.node.callee === fn.node) calls.push({ c: up, at: idx });
    const callIt = up?.parentPath;
    if (up?.isMemberExpression() && up.node.object === fn.node && memberName(up.node) === 'call' && callIt?.isCallExpression() && callIt.node.callee === up.node) calls.push({ c: callIt, at: idx + 1 });
    const id = fn.isFunctionDeclaration() ? fn.node.id : up?.isVariableDeclarator() && up.node.init === fn.node && t.isIdentifier(up.node.id) ? up.node.id : null;
    const fb = id ? (fn.isFunctionDeclaration() ? fn.parentPath : up)?.scope.getBinding(id.name) : undefined;
    for (const r of fb?.referencePaths ?? []) {
      const c = r.parentPath;
      if (c?.isCallExpression() && c.node.callee === r.node) calls.push({ c, at: idx });
    }
    return calls.map(({ c, at }) => (c.get('arguments') as NodePath[])[at]).filter((a): a is NodePath => !!a?.node && !a.isSpreadElement());
  };
  /** 变量看得见的取值：声明时的初值（解构字面量的，字面量里的各个值）、后来 = 的、重复声明的初值，形参看 argsFor */
  const valuesOf = (b: Binding): NodePath[] => {
    const out: NodePath[] = [];
    const decl = (d: NodePath): void => {
      if (!d.isVariableDeclarator()) return;
      const init = d.get('init') as NodePath;
      if (!init.node) return;
      if (t.isIdentifier(d.node.id)) out.push(init);
      else if (init.isObjectExpression() || init.isArrayExpression()) literalValues(init, out);
    };
    decl(b.path);
    if (b.kind === 'param') out.push(...argsFor(b));
    for (const c of b.constantViolations) {
      if (c.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(c.node.left)) out.push(c.get('right') as NodePath);
      else decl(c);
    }
    return out;
  };
  /** n 是 base 认得的东西，或者只经过 (a || b)、a ? b : c、(a, b)、(x = a)、变量、形参转手的（每个变量只看一遍） */
  const via = (q: NodePath, n: t.Node | null | undefined, base: (q: NodePath, n: t.Node) => boolean, memo: Map<Binding, boolean>, depth = 0): boolean => {
    if (!n || depth > 8) return false;
    if (base(q, n)) return true;
    if (t.isLogicalExpression(n)) return via(q, n.left, base, memo, depth + 1) || via(q, n.right, base, memo, depth + 1);
    if (t.isConditionalExpression(n)) return via(q, n.consequent, base, memo, depth + 1) || via(q, n.alternate, base, memo, depth + 1);
    if (t.isSequenceExpression(n)) return via(q, n.expressions[n.expressions.length - 1], base, memo, depth + 1);
    if (t.isAssignmentExpression(n) && n.operator === '=') return via(q, n.right, base, memo, depth + 1);
    if (!t.isIdentifier(n)) return false;
    const b = q.scope.getBinding(n.name);
    if (!b) return false;
    let v = memo.get(b);
    if (v === undefined) {
      memo.set(b, false);
      v = valuesOf(b).some((x) => via(x, x.node, base, memo, depth + 1));
      memo.set(b, v);
    }
    return v;
  };
  const memoGlobal = new Map<Binding, boolean>(), memoShared = new Map<Binding, boolean>(), memoObject = new Map<Binding, boolean>();
  /** this 是全局对象：经典脚本顶层；非严格模式下直接调用的函数（(function(){ … })()、.call(null / undefined / 全局对象)）里，箭头函数跟外层 */
  const thisIsGlobal = (q: NodePath): boolean => {
    let f = q.getFunctionParent();
    while (f?.isArrowFunctionExpression()) f = f.parentPath?.getFunctionParent() ?? null;
    if (!f) return true;
    if (q.isInStrictMode()) return false;
    const up = f.parentPath;
    if (up?.isCallExpression() && up.node.callee === f.node) return true;
    const c = up?.parentPath;
    if (!(up?.isMemberExpression() && up.node.object === f.node && /^(call|apply)$/.test(memberName(up.node) ?? '') && c?.isCallExpression() && c.node.callee === up.node)) return false;
    const a0 = c.node.arguments[0] as t.Node | undefined;
    return !a0 || t.isNullLiteral(a0) || t.isIdentifier(a0, { name: 'undefined' }) || isGlobalObj(c, a0);
  };
  /**
   * 全局对象：window、self、globalThis、top、parent、frames、x.defaultView、window.self 这类、thisIsGlobal 的 this，
   * 以及经变量（var w = window、var { w } = { w: window }）、形参（(function (g) {…})(this)）转手的
   */
  const globalBase = (q: NodePath, n: t.Node): boolean => (t.isIdentifier(n) && GLOBAL_OBJ.has(n.name) && unbound(q, n.name)) || (t.isThisExpression(n) && thisIsGlobal(q))
    || (t.isMemberExpression(n) && (memberName(n) === 'defaultView' || (GLOBAL_OBJ.has(memberName(n) ?? '') && isGlobalObj(q, n.object))));
  const isGlobalObj = (q: NodePath, n: t.Node | null | undefined): boolean => via(q, n, globalBase, memoGlobal);
  /** 共用的对象：全局对象、全局变量（Object、JSON、console、CryptoJS……）、它们的成员，或者经变量、形参转手的这些 */
  const sharedBase = (q: NodePath, n: t.Node): boolean => isGlobalObj(q, n) || (t.isIdentifier(n) && n.name !== 'undefined' && n.name !== 'arguments' && unbound(q, n.name))
    || (t.isMemberExpression(n) && memberName(n) !== null && sharedObj(q, n.object));
  const sharedObj = (q: NodePath, n: t.Node | null | undefined): boolean => via(q, n, sharedBase, memoShared);
  /** 成员链最前面的全局变量名（window.Object.x 是 Object）；经变量转手的、不知道的 '' */
  const rootOf = (q: NodePath, n: t.Node): string => {
    const names: string[] = [];
    let cur = n;
    while (t.isMemberExpression(cur) && memberName(cur) !== null) { names.unshift(memberName(cur)!); cur = cur.object; }
    if (!t.isIdentifier(cur) || !unbound(q, cur.name)) return '';
    return GLOBAL_OBJ.has(cur.name) ? names[0] ?? '' : cur.name;
  };
  /** Object 构造函数：Object、window.Object、x.constructor（对象字面量的 constructor 就是它），或者经变量转手的 */
  const objectBase = (q: NodePath, n: t.Node): boolean => (t.isIdentifier(n, { name: 'Object' }) && unbound(q, 'Object'))
    || (t.isMemberExpression(n) && (memberName(n) === 'constructor' || (memberName(n) === 'Object' && isGlobalObj(q, n.object))));
  const objectCtor = (q: NodePath, n: t.Node): boolean => via(q, n, objectBase, memoObject);
  /** 本函数里只赋值一次的对象、数组字面量（var o = {}，不是解构出来的）：不会是全局对象 */
  const localObj = (q: NodePath, n: t.Node): boolean => {
    if (!t.isIdentifier(n)) return false;
    const b = q.scope.getBinding(n.name);
    const init = b?.constant && b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id) ? b.path.node.init : null;
    return !!init && (t.isObjectExpression(init) || t.isArrayExpression(init));
  };
  const printTarget = (q: NodePath, n: t.Node): boolean => (t.isIdentifier(n) && PRINT.has(n.name) && unbound(q, n.name)) || (t.isMemberExpression(n) && PRINT.has(memberName(n) ?? ''));
  const member = (q: NodePath<t.MemberExpression | t.OptionalMemberExpression>): void => {
    const n = q.node as t.MemberExpression;
    const k = memberName(n);
    const w = written(q);
    if (w && printTarget(q, n.object)) F.printReplaced = true;
    if (k === 'eval') F.globalCode = true;
    // x.constructor、window.Function：存下来、带参数调、.call / .apply / .bind
    if ((k === 'constructor' || k === 'Function') && !w && ctorEscapes(q)) F.globalCode = true;
    // Object.prototype、x.__proto__ 拿去改、存、传
    if (!w && ((k === 'prototype' && objectCtor(q, n.object)) || k === '__proto__') && !protoHarmless(q)) F.protoTouched = true;
    if (k === '__defineGetter__' || k === '__defineSetter__') F.protoTouched = true;
    if (k === null) {
      if (t.isNumericLiteral(n.property)) return;
      if (!w && ctorEscapes(q)) ctorKeys.push({ q, n: n.property });
      if (isGlobalObj(q, n.object)) {
        if (w || !harmlessRead(q)) keys.push({ q, n: n.property, write: w });
        // window["ev" + "al"]("…")
        const call = q.parentPath;
        if (call?.isCallExpression() && call.node.callee === n && stringish(call.node.arguments[0] as t.Node)) F.globalCode = true;
      } else if (w && sharedObj(q, n.object)) memberKeys.push({ q, n: n.property, root: rootOf(q, n.object) });
      return;
    }
    if (localObj(q, n.object)) return;
    if (w) F.written.add(k); else if (!harmlessRead(q)) F.read.add(k);
  };
  const call = (q: NodePath<t.CallExpression | t.NewExpression>): void => {
    const c = q.node.callee;
    const args = q.node.arguments as t.Node[];
    if (q.isCallExpression() && t.isIdentifier(c, { name: 'eval' }) && unbound(q, 'eval')) F.dynamic = true;
    const name = t.isIdentifier(c) ? (unbound(q, c.name) ? c.name : null) : t.isMemberExpression(c) ? memberName(c) : null;
    if (name === 'Function') F.globalCode = true;
    if ((name === 'setTimeout' || name === 'setInterval' || name === 'execScript' || name === 'constructor') && stringish(args[0])) F.globalCode = true;
    const m = t.isMemberExpression(c) ? memberName(c) : null;
    if (!m) return;
    const a0 = args[0];
    // Object.getPrototypeOf(…)、Reflect.getPrototypeOf(…)：拿到原型去改、存、传
    if (m === 'getPrototypeOf' && !protoHarmless(q)) F.protoTouched = true;
    // x.__defineGetter__("X", …)：在 x 上装 getter / setter，x 可能是 Object.prototype、全局对象
    if ((m === '__defineGetter__' || m === '__defineSetter__') && a0) {
      const target = (c as t.MemberExpression).object;
      if (t.isStringLiteral(a0)) F.written.add(a0.value);
      else if (isGlobalObj(q, target)) keys.push({ q, n: a0, write: true });
      else memberKeys.push({ q, n: a0, root: '' });
      return;
    }
    // Reflect.get(x, "X")、Object.getOwnPropertyDescriptor(x, "X")：按名字读；Object.values(window)、entries：哪个都读到了
    if (/^(get|getOwnPropertyDescriptor)$/.test(m) && args.length >= 2) {
      if (ctorEscapes(q)) ctorKeys.push({ q, n: args[1] });
      if (t.isStringLiteral(args[1])) { if (!localObj(q, a0)) F.read.add(args[1].value); } else if (isGlobalObj(q, a0)) keys.push({ q, n: args[1], write: false });
      return;
    }
    if (/^(values|entries|getOwnPropertyDescriptors)$/.test(m) && a0 && isGlobalObj(q, a0)) { F.readPrefixes.push(''); return; }
    // Object.defineProperty(x, "X", …)、Reflect.set(x, "X", …)、Object.assign(x, { X })、$.extend(x, { X })
    if (!/^(defineProperty|defineProperties|set|assign|extend|merge)$/.test(m) || args.length < 2 || (m === 'set' && args.length < 3)) return;
    if (printTarget(q, a0)) F.printReplaced = true;
    const global = isGlobalObj(q, a0);
    if (!global && localObj(q, a0)) return;
    const shared = !global && sharedObj(q, a0);
    const unknownKey = (): void => {
      if (global) F.writePrefixes.push(''); else if (shared) F.memberPrefixes.push({ root: rootOf(q, a0), prefix: '' });
    };
    if (m === 'defineProperty' || m === 'set') {
      if (t.isStringLiteral(args[1])) F.written.add(args[1].value);
      else if (global) keys.push({ q, n: args[1], write: true });
      else if (shared) memberKeys.push({ q, n: args[1], root: rootOf(q, a0) });
      return;
    }
    for (const a of args.slice(1)) {
      if (!t.isObjectExpression(a)) { unknownKey(); continue; }
      for (const x of a.properties) {
        const k = t.isSpreadElement(x) ? null : t.isStringLiteral(x.key) ? x.key.value : !x.computed && t.isIdentifier(x.key) ? x.key.name : null;
        if (k !== null) F.written.add(k); else unknownKey();
      }
    }
  };
  prog.traverse({
    WithStatement() { F.dynamic = true; },
    CallExpression: call,
    NewExpression: call,
    Identifier(q: NodePath<t.Identifier>) {
      const name = q.node.name;
      if ((name !== 'eval' && name !== 'Function') || !q.isReferencedIdentifier() || !unbound(q, name)) return;
      // 不是直接调用的 eval：var e = eval、(0, eval)(…)、[eval][0](…)
      if (name === 'eval') {
        const up = q.parentPath;
        if (!(up?.isCallExpression() && up.node.callee === q.node)) F.globalCode = true;
        return;
      }
      // Function 拿去用了：var F = Function、Reflect.construct(Function, …)、Function.call(…)
      if (ctorEscapes(q)) F.globalCode = true;
    },
    AssignmentExpression(q: NodePath<t.AssignmentExpression>) {
      if (printTarget(q, q.node.left)) F.printReplaced = true;
      // 给没声明的名字赋值（Object = …、Uint8Array = …）：写的是全局对象上的同名属性
      if (t.isIdentifier(q.node.left) && unbound(q, q.node.left.name)) F.written.add(q.node.left.name);
    },
    MemberExpression: member,
    OptionalMemberExpression: member,
  } as any);
  // 名字可能是 constructor / Function / eval 的 x[k]（一点不知道的只算带参数的调用）：先定 globalCode，keyPrefix 要看它
  for (const k of ctorKeys) {
    if (F.globalCode) break;
    const pre = keyPrefix(k.q, k.n, F);
    if (CODE_RUNNERS.some((r) => r.startsWith(pre)) && ctorEscapes(k.q, pre === '')) F.globalCode = true;
  }
  for (const k of keys) (k.write ? F.writePrefixes : F.readPrefixes).push(keyPrefix(k.q, k.n, F));
  for (const k of memberKeys) F.memberPrefixes.push({ root: k.root, prefix: keyPrefix(k.q, k.n, F) });
  if ([...PRINT].some((r) => F.written.has(r) || hits(r, F.writePrefixes))) F.printReplaced = true;
  programFacts.set(prog.node, F);
  return F;
}

/** 写在解构、for…of / for…in 的目标位置上：会被赋值 */
function patternTarget(q: NodePath): boolean {
  const up = q.parentPath;
  return !!up && (up.isArrayPattern() || up.isRestElement() || (up.isObjectProperty() && up.node.value === q.node && !!up.parentPath?.isObjectPattern())
    || (up.isAssignmentPattern() && up.node.left === q.node) || ((up.isForOfStatement() || up.isForInStatement()) && up.node.left === q.node));
}
/** 这个位置会被写：赋值的左边、++ / --、delete、解构和 for 的目标 */
function written(q: NodePath): boolean {
  const up = q.parentPath;
  return !!up && ((up.isAssignmentExpression() && up.node.left === q.node) || up.isUpdateExpression() || (up.isUnaryExpression() && up.node.operator === 'delete') || patternTarget(q));
}

/**
 * 变量指着的对象别处也能拿到：导出的（别的模块拿得到）；经典脚本顶层声明的，脚本里有在全局作用域跑的字符串代码；
 * 经典脚本顶层的 var，按名字读出来可能接着改的（x.NAME.iv = …，x 可能就是全局对象）、写过的、window[算出来的名字] 可能是它的
 */
function exposedObject(b: Binding): boolean {
  const decl = b.path.parentPath;
  if (decl?.parentPath?.isExportNamedDeclaration() || decl?.parentPath?.isExportDefaultDeclaration()) return true;
  if (!decl?.isVariableDeclaration() || !decl.parentPath?.isProgram()) return false;
  const facts = factsOf(b.path);
  if (facts.module) return false;
  if (facts.globalCode) return true;
  if (decl.node.kind !== 'var') return false;
  const name = b.identifier.name;
  return facts.written.has(name) || facts.read.has(name) || hits(name, facts.writePrefixes) || hits(name, facts.readPrefixes);
}

/**
 * 这个变量的值静态看就是声明时给的：只赋值一次（const，或者声明后再没改过的 var / let；不是解构、不是参数）；脚本里没有直接的 eval / with；
 * var 要写在函数体或脚本的最外层（条件分支、循环里的不一定执行过），同一层里用在声明之后（变量提升，之前还是 undefined）。
 * 经典脚本顶层声明的：脚本里有在全局作用域跑的字符串代码时，var / let 都可能被它改；var 还是全局对象的属性，按名字有过写入（x.NAME = …）、
 * window[算出来的名字] 可能是它的，都不算。页面上别的脚本也能改经典脚本顶层的变量，这里只看得见这一个脚本
 */
function stableBinding(b: Binding, use: NodePath): boolean {
  if (!b.constant || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id)) return false;
  const facts = factsOf(use);
  if (facts.dynamic) return false;
  const decl = b.path.parentPath;
  if (!decl?.isVariableDeclaration()) return false;
  const holder = decl.parentPath;
  const atProgram = !!holder?.isProgram();
  if (atProgram && !facts.module) {
    const name = b.path.node.id.name;
    if (facts.globalCode && decl.node.kind !== 'const') return false;
    if (decl.node.kind === 'var' && (facts.written.has(name) || hits(name, facts.writePrefixes))) return false;
  }
  if (decl.node.kind !== 'var') return true;
  if (!atProgram && !(holder?.isBlockStatement() && holder.parentPath?.isFunction())) return false;
  return !(use.getFunctionParent()?.node === b.path.getFunctionParent()?.node && (use.node.start ?? 0) < (b.path.node.end ?? 0));
}

const readOnly = new WeakMap<Binding, boolean>();
/**
 * 变量指着的对象（选项对象、WordArray、字节数组）有没有可能被改过：每一处引用都只是读才算没改——
 * 当认得的加密调用的参数、当直接写在这种调用参数里的对象字面量的属性值（或者存在同样只这么用的变量里）、x.toString(…)、X.enc.Y.stringify(x)、
 * 拷进 new Uint8Array(x)、console.log(x)、JSON.stringify(x)。别的用法（传给别的函数、存到别处、读出成员来用……）都当它可能被改过；
 * 别处也拿得到这个对象的（exposedObject）也是。每个变量只看一遍
 */
function onlyReadByCrypto(b: Binding): boolean {
  let v = readOnly.get(b);
  if (v === undefined) {
    readOnly.set(b, false);
    v = !exposedObject(b) && b.referencePaths.every(cryptoRead);
    readOnly.set(b, v);
  }
  return v;
}
/**
 * console.X(…)、JSON.stringify(x)（不带 replacer：replacer 拿得到每个值）：只读，不改参数。本脚本换过它们的不算（replacedMember）；
 * JSON.stringify 还会调原型上的 toJSON：本脚本动过 Object.prototype、写过叫 toJSON 的成员的也不算
 */
function printCall(pp: NodePath<t.CallExpression>): boolean {
  const c = pp.node.callee;
  if (!t.isMemberExpression(c) || !t.isIdentifier(c.object) || pp.scope.hasBinding(c.object.name, { noGlobals: true })) return false;
  const m = memberName(c);
  const facts = factsOf(pp);
  if (m === null || facts.printReplaced || replacedMember(facts, c.object.name, m)) return false;
  if (c.object.name === 'console') return true;
  return c.object.name === 'JSON' && m === 'stringify' && pp.node.arguments.length === 1 && !facts.protoTouched && !facts.written.has('toJSON');
}
/** 成员链最前面的变量名（CryptoJS.enc.Hex.stringify 是 CryptoJS），不是变量的 '' */
function chainRoot(n: t.Node): string {
  while (t.isMemberExpression(n)) n = n.object;
  return t.isIdentifier(n) ? n.name : '';
}
function cryptoRead(r: NodePath): boolean {
  const pp = r.parentPath;
  if (!pp) return false;
  if ((pp.isCallExpression() || pp.isNewExpression()) && (pp.node.arguments as t.Node[]).includes(r.node)) {
    if (pp.isCallExpression() && (cryptoCall(pp.node) || printCall(pp))) return true;
    const c = pp.node.callee;
    if (/(^|\.)Uint8Array(\.from)?$/.test(show(c as t.Node)) && pp.node.arguments.length === 1) return true;
    // X.enc.Hex.stringify(x)：本脚本换过这个方法的（CryptoJS.enc.Hex.stringify = …）不算
    return pp.isCallExpression() && t.isMemberExpression(c) && memberName(c) === 'stringify' && t.isMemberExpression(c.object) && ENCODERS.has(memberName(c.object) ?? '')
      && !replacedMember(factsOf(pp), chainRoot(c), 'stringify');
  }
  if (pp.isMemberExpression() && pp.node.object === r.node) {
    const call = pp.parentPath;
    return memberName(pp.node) === 'toString' && !!call?.isCallExpression() && call.node.callee === pp.node;
  }
  if (pp.isObjectProperty() && pp.node.value === r.node) {
    const obj = pp.parentPath;
    const up = obj?.parentPath;
    if (!obj?.isObjectExpression() || !up) return false;
    if (up.isCallExpression() && (up.node.arguments as t.Node[]).includes(obj.node)) return !!cryptoCall(up.node);
    if (up.isVariableDeclarator() && up.node.init === obj.node && t.isIdentifier(up.node.id)) {
      const ob = up.scope.getBinding(up.node.id.name);
      return !!ob && ob.constant && onlyReadByCrypto(ob);
    }
  }
  return false;
}

/** 字符串、数字、拼起来的：值不会被改，只要变量没再赋值 */
const primitiveInit = (n: t.Node): boolean => t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isTemplateLiteral(n) || t.isBinaryExpression(n);

/**
 * 沿着只赋值一次的变量（stableBinding）找到写死的初值；每跨一次在 steps 里记一笔。不是变量的原样返回；追不下去返回 null。
 * ro：初值是对象时还要它只被读过（onlyReadByCrypto）。编码器、mode 这类库里的对象不用（ro = false）
 */
function constInit(p: NodePath, steps: string[], ro = true): NodePath | null {
  let cur = p;
  for (let i = 0; i < 6 && cur.isIdentifier(); i++) {
    const b = cur.scope.getBinding(cur.node.name);
    if (!b || !stableBinding(b, cur)) return null;
    const init = b.path.get('init') as NodePath;
    if (!init.node) return null;
    if (ro && !primitiveInit(init.node) && !onlyReadByCrypto(b)) return null;
    steps.push(cur.node.name + ' = ' + show(init.node));
    cur = init;
  }
  return cur.isIdentifier() ? null : cur;
}

/**
 * 配置对象的成员：cfg.iv、CONFIG.aes.iv、cfg["iv"]——只赋值一次的变量指着的对象字面量，这个对象只被读过成员（memberReadOnly），
 * 取最后一次写的那个键。求出来的是写在字面量里的值（再交给 constAtom 往下追）
 */
function memberValue(q: NodePath<t.MemberExpression | t.OptionalMemberExpression>, steps: string[]): NodePath | null {
  const names: string[] = [];
  let cur: NodePath = q;
  while (cur.isMemberExpression() || cur.isOptionalMemberExpression()) {
    const k = memberName(cur.node as t.MemberExpression);
    if (k === null || names.length >= 4) return null;
    names.unshift(k);
    cur = cur.get('object') as NodePath;
  }
  if (!cur.isIdentifier()) return null;
  const b = cur.scope.getBinding(cur.node.name);
  const lit = b && stableBinding(b, cur) ? literalOf(b) : null;
  // Object.freeze 过的：自己的成员谁也改不了（套在里面的对象没冻上，要照常看）
  if (!lit || !((names.length === 1 && lit.frozen) || memberReadOnly(b!))) return null;
  let v: NodePath = lit.obj;
  for (const k of names) {
    if (!v.isObjectExpression()) return null;
    const x = lastProp(v, k);
    if (!x) return null;
    v = x;
  }
  steps.push(show(q.node) + ' = ' + show(v.node));
  return v;
}

/** 配置对象的字面量：var cfg = { … }，或者 Object.freeze({ … })（本脚本没换过 Object.freeze 才算冻上了） */
function literalOf(b: Binding): { obj: NodePath<t.ObjectExpression>; frozen: boolean } | null {
  const init = b.path.get('init') as NodePath;
  if (init.isObjectExpression()) return { obj: init, frozen: false };
  if (!init.isCallExpression() || init.node.arguments.length !== 1) return null;
  const c = init.node.callee;
  const a = init.get('arguments.0') as NodePath;
  if (!t.isMemberExpression(c) || !t.isIdentifier(c.object, { name: 'Object' }) || memberName(c) !== 'freeze' || init.scope.hasBinding('Object', { noGlobals: true }) || !a.isObjectExpression()) return null;
  return { obj: a, frozen: !replacedMember(factsOf(init), 'Object', 'freeze') };
}
/** 字面量里键名是 __proto__ 的（定了原型，原型上的 getter 读一下就会跑） */
const hasProto = (o: t.ObjectExpression): boolean => o.properties.some((x) => !t.isSpreadElement(x) && ((t.isIdentifier(x.key) && x.key.name === '__proto__') || (t.isStringLiteral(x.key) && x.key.value === '__proto__')));
/** 原型上拿到这些会改对象、拿回对象本身或者调它自己的方法（valueOf 返回 this，__defineGetter__ 装 getter，toLocaleString 调 this.toString） */
const PROTO_UNSAFE = new Set(['__proto__', '__defineGetter__', '__defineSetter__', 'valueOf', 'constructor', 'toLocaleString']);
/** 只有数据：没有方法、getter / setter、展开、toJSON / __proto__ 这种键（JSON.stringify 会调 toJSON 和 getter） */
function plainData(o: t.ObjectExpression): boolean {
  return o.properties.every((x) => t.isObjectProperty(x) && !x.computed && !(t.isIdentifier(x.key) && /^(toJSON|__proto__)$/.test(x.key.name))
    && !(t.isStringLiteral(x.key) && /^(toJSON|__proto__)$/.test(x.key.value)) && (!t.isObjectExpression(x.value) || plainData(x.value)));
}
/** getter / setter，或者叫 length、字符串方法名的方法（别处读 x.cfg.length、调 x.cfg.trim() 不算改它，前提是这些不是它自己的代码） */
function harmlessMembersAreData(o: t.ObjectExpression): boolean {
  return o.properties.every((x) => {
    if (t.isSpreadElement(x)) return true;
    const k = t.isIdentifier(x.key) && !x.computed ? x.key.name : t.isStringLiteral(x.key) ? x.key.value : null;
    if (t.isObjectMethod(x)) return x.kind === 'method' && (k === null ? false : !HARMLESS_MEMBERS.has(k));
    return !(k !== null && HARMLESS_MEMBERS.has(k) && (t.isFunctionExpression(x.value) || t.isArrowFunctionExpression(x.value)));
  });
}

const memberRO = new WeakMap<Binding, boolean>();
/**
 * 配置对象有没有可能被改过：初值是对象字面量，每一处引用都是一路读成员、读到写死的原始值（字符串、数字……）为止，
 * 那个成员不被写（赋值、++、delete、解构的目标）；读字面量里没有的键（原型上的）、整个对象交给 console.log / JSON.stringify 也算读。
 * 整个对象拿去用（传给函数、存到别处、展开）、读到对象或函数（cfg.init()）都当它可能被改过；别处也拿得到的（exposedObject）也是。每个变量只看一遍
 */
function memberReadOnly(b: Binding): boolean {
  let v = memberRO.get(b);
  if (v === undefined) {
    memberRO.set(b, false);
    const lit = literalOf(b);
    v = !!lit && harmlessMembersAreData(lit.obj.node) && !exposedObject(b) && b.referencePaths.every((r) => primitiveRead(r, lit.obj));
    memberRO.set(b, v);
  }
  return v;
}
function primitiveRead(r: NodePath, obj: NodePath<t.ObjectExpression>): boolean {
  const pc = r.parentPath;
  if (pc?.isCallExpression() && (pc.node.arguments as t.Node[]).includes(r.node)) return printCall(pc) && plainData(obj.node);
  let cur = r;
  let v: NodePath = obj;
  for (let i = 0; i < 4; i++) {
    const pp = cur.parentPath;
    if (!(pp?.isMemberExpression() || pp?.isOptionalMemberExpression()) || (pp.node as t.MemberExpression).object !== cur.node) return false;
    const k = memberName(pp.node as t.MemberExpression);
    if (k === null || !v.isObjectExpression()) return false;
    const x = lastProp(v, k);
    if (x === null) return false;
    // 字面量里没有的键：读到的是原型上的，改不了这个对象（页面按这个名字在原型上装过东西的、动过 Object.prototype 的、会拿回对象本身的除外）
    if (x === undefined) return !written(pp) && !PROTO_UNSAFE.has(k) && !hasProto(v.node) && !factsOf(pp).written.has(k) && !factsOf(pp).protoTouched;
    cur = pp;
    if (x.isObjectExpression()) { v = x; continue; }
    if (written(pp)) return false;
    const q = constInit(x, []);
    return !!q && (primitiveInit(q.node) || t.isBooleanLiteral(q.node) || t.isNullLiteral(q.node));
  }
  return false;
}

/** 写死的字符串：字面量、没有插值的模板、只赋值一次的变量、配置对象的成员、用 + 拼起来的（数字只在和字符串相加时算） */
function constString(p: NodePath, steps: string[], depth = 0): string | null {
  const v = constAtom(p, steps, depth);
  return typeof v === 'string' ? v : null;
}
function constAtom(p: NodePath, steps: string[], depth: number): string | number | null {
  if (depth > 8) return null;
  const q = constInit(p, steps);
  if (!q) return null;
  if (q.isMemberExpression() || q.isOptionalMemberExpression()) {
    const v = memberValue(q as NodePath<t.MemberExpression | t.OptionalMemberExpression>, steps);
    return v ? constAtom(v, steps, depth + 1) : null;
  }
  const n = q.node;
  if (t.isStringLiteral(n) || t.isNumericLiteral(n)) return n.value;
  if (t.isTemplateLiteral(n)) return n.expressions.length === 0 ? n.quasis[0].value.cooked ?? null : null;
  if (t.isBinaryExpression(n) && n.operator === '+') {
    const l = constAtom(q.get('left') as NodePath, steps, depth + 1);
    if (l === null) return null;
    const r = constAtom(q.get('right') as NodePath, steps, depth + 1);
    if (r === null) return null;
    return typeof l === 'number' && typeof r === 'number' ? l + r : String(l) + String(r);
  }
  return null;
}

/** 字节数组字面量：每个元素都是 0～255 的整数 */
function byteArray(n: t.ArrayExpression): number[] | null {
  const out: number[] = [];
  for (const e of n.elements) { if (!t.isNumericLiteral(e) || !Number.isInteger(e.value) || e.value < 0 || e.value > 255) return null; out.push(e.value); }
  return out;
}

/** 一种读法：字节，和写成的字符串（导出代码照原样写回去用） */
type IvReading = { bytes: number[]; text?: string };

/** 写成了自己的对象字面量（var enc = { Utf8: { parse: … } }）：不是加密库的编码器 */
function ownObject(p: NodePath): boolean {
  const q = constInit(p, [], false);
  return !!q && q.isObjectExpression();
}

/**
 * X.enc.Utf8 / Hex / Base64 / Base64url / Latin1.parse(写死的字符串) → 字节。编码器要写成 X.enc.Y（也可以先存在变量里），X 不能是自己写的对象字面量。
 * CryptoJS 的 Base64 只认标准字母表（- _ 当成 0），Base64url 只认 - _：用了另一套字母表的不求
 */
function encoderParse(q: NodePath, steps: string[]): IvReading | null {
  const n = q.node;
  if (!t.isCallExpression(n) || !t.isMemberExpression(n.callee) || memberName(n.callee) !== 'parse' || n.arguments.length < 1) return null;
  const ep = constInit(q.get('callee.object') as NodePath, steps, false);
  if (!ep?.isMemberExpression()) return null;
  const enc = memberName(ep.node);
  if (!enc || !ENCODERS.has(enc)) return null;
  const encObj = constInit(ep.get('object') as NodePath, steps, false);
  if (!encObj?.isMemberExpression() || memberName(encObj.node) !== 'enc' || ownObject(encObj.get('object') as NodePath)) return null;
  const s = constString(q.get('arguments.0') as NodePath, steps);
  if (s === null) return null;
  if (enc === 'Utf8') return { bytes: [...utf8Bytes(s)], text: s };
  if (enc === 'Latin1') return [...s].every((c) => c.charCodeAt(0) < 256) ? { bytes: [...s].map((c) => c.charCodeAt(0)) } : null;
  if (enc === 'Hex') { const h = hexBytes(s); return h ? { bytes: [...h], text: s } : null; }
  if (!(enc === 'Base64' ? /^[A-Za-z0-9+/]*={0,2}$/ : /^[A-Za-z0-9_-]*={0,2}$/).test(s)) return null;
  const b = base64Bytes(s);
  return b ? { bytes: [...b], text: s } : null;
}

/** 写成字节的：[1, 2, …]、new Uint8Array([…])、Uint8Array.from([…])、new TextEncoder().encode("…") */
function bytesValue(q: NodePath, steps: string[]): IvReading | null {
  const n = q.node;
  if (t.isArrayExpression(n)) { const b = byteArray(n); return b ? { bytes: b } : null; }
  if ((t.isNewExpression(n) || t.isCallExpression(n)) && /(^|\.)Uint8Array(\.from)?$/.test(show(n.callee as t.Node)) && n.arguments.length === 1) {
    const a = constInit(q.get('arguments.0') as NodePath, steps);
    const b = a && a.isArrayExpression() ? byteArray(a.node) : null;
    return b ? { bytes: b } : null;
  }
  if (t.isCallExpression(n) && t.isMemberExpression(n.callee) && memberName(n.callee) === 'encode' && t.isNewExpression(n.callee.object)
    && t.isIdentifier(n.callee.object.callee, { name: 'TextEncoder' }) && n.arguments.length === 1) {
    const s = constString(q.get('arguments.0') as NodePath, steps);
    return s === null ? null : { bytes: [...utf8Bytes(s)], text: s };
  }
  return null;
}

/** 这处调用的 iv：CryptoJS 只认编码器 parse 出来的 WordArray（写成字符串、数组会抛错）；sm-crypto 是十六进制字符串或字节数组；WebCrypto 是字节 */
function ivValue(lib: CryptoLib, v: NodePath, steps: string[]): IvReading | null {
  const q = constInit(v, steps);
  if (!q) return null;
  if (lib === 'CryptoJS') return encoderParse(q, steps);
  const b = bytesValue(q, steps);
  if (b || lib === 'WebCrypto') return b;
  const s = constString(q, steps);
  const h = s === null ? null : hexBytes(s);
  return h ? { bytes: [...h], text: s! } : null;
}

/** 这处调用的密钥：静态求出来的字节；CryptoJS 写成字符串的是口令（IV 由口令和盐派生，写明的 iv 不用）；WebCrypto 的 CryptoKey、求不出来的 null */
function keyValue(lib: CryptoLib, k: NodePath | undefined): number[] | 'passphrase' | null {
  if (!k?.node || lib === 'WebCrypto') return null;
  const q = constInit(k, []);
  if (!q) return null;
  if (lib === 'CryptoJS') return constString(q, []) !== null ? 'passphrase' : encoderParse(q, [])?.bytes ?? null;
  const b = bytesValue(q, []);
  if (b) return b.bytes;
  const s = constString(q, []);
  const h = s === null ? null : hexBytes(s);
  return h && h.length === 16 ? [...h] : null;
}

/** mode 写的是什么：写成字符串的（也可以是配置对象的成员）取字符串；X.mode.CBC 取最后一段 */
function constWord(p: NodePath): string | null {
  const q = constInit(p, [], false);
  if (!q) return null;
  const s = constString(q, []);
  if (s !== null || !q.isMemberExpression()) return s;
  return memberName(q.node);
}
function modeOf(w: string | null): CipherMode | 'GCM' | undefined {
  if (!w) return undefined;
  const u = w.toUpperCase();
  return MODES[u] ?? MODES[/^AES-(CBC|CTR|GCM)$/.exec(u)?.[1] ?? ''];
}

/**
 * 选项对象里某个键最后一次写的值。后面再有展开（...x）、算出来的键、同名的 getter / setter 时求不出来（null）——
 * 运行时用的是后面那个；没写 undefined（写了展开的，键可能在展开的对象里：null）
 */
function lastProp(o: NodePath<t.ObjectExpression>, name: string): NodePath | null | undefined {
  const ps = o.get('properties') as NodePath[];
  for (let i = ps.length - 1; i >= 0; i--) {
    const x = ps[i];
    if (x.isSpreadElement()) return null;
    if (x.isObjectMethod()) {
      const k = !x.node.computed && t.isIdentifier(x.node.key) ? x.node.key.name : t.isStringLiteral(x.node.key) ? x.node.key.value : null;
      if (k === null || k === name) return null;
      continue;
    }
    if (!x.isObjectProperty()) continue;
    const k = keyName(x as NodePath<t.ObjectProperty>);
    if (k === null) return null;
    if (k === name) return x.get('value') as NodePath;
  }
  return undefined;
}

/**
 * 认得的加密库调用里写明的 iv、模式，和这处调用的密钥（都是静态求的，求不出来的照实标出来）。
 * CryptoJS：X.AES.encrypt(数据, 密钥, cfg)——密钥写成字符串是口令（写明的 iv 不用，不给）；cfg 里没写 mode 是 CBC，没写 iv 时 CBC 会抛错；
 *   iv 比分组长只用开头一个分组，短的右边补 0（不看 sigBytes）。
 * sm-crypto：sm4.encrypt(数据, 密钥, options)——mode 正好是 'cbc' 才是 CBC，别的（不写、写 'CBC'）都是 ECB；iv 字符串按十六进制读。
 * WebCrypto：crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, data)——key 是 CryptoKey，求不出来；CTR 的计数器写在 counter 里。
 */
function declaredOptions(p: NodePath<t.CallExpression>): DeclaredOptions | undefined {
  const lib = cryptoCall(p.node);
  if (!lib) return undefined;
  const args = p.get('arguments') as NodePath[];
  const key = keyValue(lib.lib, lib.lib === 'WebCrypto' ? undefined : args[1]);
  if (key === 'passphrase') return undefined;
  const out: DeclaredOptions = { call: show(p.node.callee as t.Node), lib: lib.lib, ...(lib.alg ? { alg: lib.alg } : {}), ...(key ? { key } : {}) };
  const optArg = lib.lib === 'WebCrypto' ? args[0] : args[2];
  // 没有选项：CryptoJS 是 CBC（没有 iv 会抛错），sm-crypto 是 ECB
  if (!optArg?.node) return { ...out, mode: lib.lib === 'sm-crypto' ? 'ECB' : 'CBC' };
  const o = constInit(optArg, []);
  // WebCrypto 的算法写成字符串（"RSA-OAEP"）：没有地方放 iv，要 iv 的算法这么写会抛错
  if (lib.lib === 'WebCrypto' && o && constString(o, []) !== null) return out;
  if (!o?.isObjectExpression()) return { ...out, iv: null };
  const ob = o as NodePath<t.ObjectExpression>;
  if (lib.lib === 'WebCrypto') {
    const nameP = lastProp(ob, 'name');
    const mode = nameP ? modeOf(constWord(nameP)) : undefined;
    if (mode) { out.mode = mode; out.alg = 'AES'; }
  } else {
    const modeP = lastProp(ob, 'mode');
    if (modeP === undefined) out.mode = lib.lib === 'CryptoJS' ? 'CBC' : 'ECB';
    else if (modeP !== null) {
      // sm-crypto 的 mode 是字符串：求不出字符串的（opts.mode 这类）不知道是哪个
      const s = lib.lib === 'sm-crypto' ? constString(modeP, []) : null;
      const mode = lib.lib === 'sm-crypto' ? (s === null ? undefined : s === 'cbc' ? 'CBC' : 'ECB') : modeOf(constWord(modeP));
      if (mode) out.mode = mode;
    }
  }
  if (out.mode === 'ECB') return out;
  const ivP = lastProp(ob, lib.lib === 'WebCrypto' && out.mode === 'CTR' ? 'counter' : 'iv');
  // 没写 iv：要 iv 的模式会抛错，这处调用加不出要 iv 的密文
  if (ivP === undefined) return out;
  const steps: string[] = [];
  const r = ivP && ivValue(lib.lib, ivP, steps);
  if (!ivP || !r) return { ...out, iv: null };
  let bytes = r.bytes;
  if (lib.lib === 'CryptoJS' && out.alg) {
    const bs = BLOCK[out.alg];
    if (bytes.length > bs) { bytes = bytes.slice(0, bs); steps.push('CryptoJS 只用开头的 ' + bs + ' 个字节'); }
    else if (bytes.length < bs) { bytes = [...bytes, ...new Array<number>(bs - bytes.length).fill(0)]; steps.push('不到 ' + bs + ' 个字节，CryptoJS 在右边补 0'); }
  }
  out.iv = { bytes, ...(r.text !== undefined ? { text: r.text } : {}), steps: ivP.isIdentifier() ? steps : [show(ivP.node), ...steps], at: ivP.node.start ?? p.node.start! };
  return out;
}

/**
 * 调用里写明的 iv → 来源（declared：写它的那处调用的算法、模式、密钥，和同一个脚本里 iv 求不出来的调用）。
 * cipher-search 只在这把密钥就是那处调用的密钥、用到这把密钥的调用写明的 iv 都求出来了时，才把它当成这段密文的 IV
 */
export function declaredSources(sites: DecryptSite[]): SecretSource[] {
  const facts = (d: DeclaredOptions): Omit<DeclaredCall, 'call' | 'open'> => ({ ...(d.alg ? { alg: d.alg } : {}), ...(d.mode ? { mode: d.mode } : {}), ...(d.key ? { key: d.key } : {}) });
  const found: { s: DecryptSite; d: DeclaredOptions; iv: DeclaredIv }[] = [];
  const seen = new Set<string>();
  for (const s of sites) {
    const d = s.declared;
    if (!d?.iv) continue;
    const k = JSON.stringify([d.iv.bytes, d.alg, d.mode, d.key]);
    if (!seen.has(k)) { seen.add(k); found.push({ s, d, iv: d.iv }); }
  }
  if (!found.length) return [];
  const unknown = sites.filter((s) => s.declared?.iv === null).map((s) => facts(s.declared!));
  // 太多、带不完的：当成有一处什么都不知道的调用（写明的哪个都不能说就是这段密文的 IV）
  const open: DeclaredCall['open'] = unknown.length > 64 || found.length > 32 ? [{}] : unknown;
  return found.slice(0, 32).map(({ s, d, iv }) => ({
    from: (s.kind === 'encrypt' ? '加密' : '解密') + '调用 ' + d.call + ' 写明的 iv：' + iv.steps.join('；'),
    bytes: iv.bytes, ...(iv.text !== undefined ? { text: iv.text } : {}), near: true, at: iv.at,
    declared: { call: d.call, ...facts(d), open },
  }));
}
