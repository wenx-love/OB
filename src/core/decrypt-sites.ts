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
import { traverseWhere, walk, walkUp } from './quick-walk.js';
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
  /**
   * 2026-12-08 用户定的 (d)：iv 的值经过顶层变量里放的对象、经典脚本顶层 var / let 放的字符串和数字（topLabel）——
   * 别的代码能改它们，这里只看得见这一个脚本。照样给值、照样拿它解，结论标「可能」，这是原因
   */
  maybe?: string;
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
  if (p.isVariableDeclarator()) { const i = p.get('init') as unknown as NodePath; if (i.isFunctionExpression() || i.isArrowFunctionExpression()) return i as NodePath<t.Function>; }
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
  const named = (n: any): boolean => {
    if (n.type !== 'CallExpression') return false;
    const c = n.callee, name = t.isMemberExpression(c) ? (!c.computed && t.isIdentifier(c.property) ? c.property.name : t.isStringLiteral(c.property) ? c.property.value : null) : t.isIdentifier(c) ? c.name : null;
    return !!name && CALL.test(name);
  };
  traverseWhere(ast, named, {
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
  walk(ast, (n: t.Node) => {
      if (n.type !== 'CallExpression' || out.length >= max) return;
      const c = n.callee;
      const name = t.isIdentifier(c) ? c.name : t.isMemberExpression(c) ? (!c.computed && t.isIdentifier(c.property) ? c.property.name : t.isStringLiteral(c.property) ? c.property.value : null) : null;
      if (name && re.test(name) && n.start != null) out.push(n.start);
  });
  return out;
}

/** 这些位置各自所在的模块：包着它的最外层的、不超过 200 KB 的函数；写在脚本顶层的取前后各 5000 个字符 */
export function moduleRanges(ast: File, offsets: number[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const left = new Set(offsets);
  if (!left.size) return out;
  traverseWhere(ast, (n) => t.isFunction(n) && n.end! - n.start! <= 200_000 && offsets.some((o) => o >= n.start! && o < n.end!), {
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
  traverseWhere(ast, (n) => t.isFunction(n) && want.has(n.start!), {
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
  walk(ast, (n: t.Node) => {
    if (n.start == null) return;
    if (n.type === 'StringLiteral') add(n.value, n.start);
    else if (n.type === 'TemplateLiteral') {
      if (n.expressions.length === 0 && n.quasis.length === 1) add(n.quasis[0].value.cooked ?? '', n.start);
    } else if (n.type === 'ArrayExpression') {
      const els = n.elements;
      if (![8, 12, 16, 24, 32].includes(els.length)) return;
      const bytes: number[] = [];
      for (const e of els) { if (!t.isNumericLiteral(e) || !Number.isInteger(e.value) || e.value < 0 || e.value > 255) return; bytes.push(e.value); }
      if (new Set(bytes).size < 4) return;
      out.push({ from: '字面量（' + bytes.length + ' 个字节的数组）', bytes, at: n.start, script, ...(isNear(n.start) ? { near: true } : {}) });
    }
  });
  return out;
}

/**
 * 2026-12-14（match/1：Date.parse(new Date()) + (16798545 + -72936737 + 156138192)）：near 里的整数字面量，和只由数字字面量加减乘成的式子
 * （混淆器常把一个数拆成几段写）算出来的值；式子只取最外面那层。给第 5 步的搜索认「减去 / 加上的数」：4～16 位，去掉正负号，
 * 离 offsets 近的在前，最多 max 个
 */
export function numberLiterals(ast: File, near: { start: number; end: number }[], offsets: number[], max = 64): string[] {
  const isNear = (at: number): boolean => near.some((r) => at >= r.start && at < r.end);
  const fold = (n: t.Node, depth = 0): number | null => {
    if (depth > 12) return null;
    if (t.isNumericLiteral(n)) return n.value;
    if (t.isUnaryExpression(n) && (n.operator === '-' || n.operator === '+')) { const v = fold(n.argument, depth + 1); return v === null ? null : n.operator === '-' ? -v : v; }
    if (t.isParenthesizedExpression(n)) return fold(n.expression, depth + 1);
    if (t.isBinaryExpression(n) && (n.operator === '+' || n.operator === '-' || n.operator === '*')) {
      const a = fold(n.left, depth + 1), b = fold(n.right, depth + 1);
      if (a === null || b === null) return null;
      return n.operator === '+' ? a + b : n.operator === '-' ? a - b : a * b;
    }
    return null;
  };
  const found: { text: string; at: number }[] = [];
  const keep = (v: number | null, at: number): void => {
    if (v === null || !Number.isSafeInteger(v) || Math.abs(v) < 1000 || Math.abs(v) >= 1e16) return;
    found.push({ text: String(Math.abs(v)), at });
  };
  walkUp(ast, (n, up) => {
    if (n.start == null) return;
    if (n.type === 'NumericLiteral') { if (isNear(n.start)) keep((n as t.NumericLiteral).value, n.start); }
    else if (n.type === 'BinaryExpression') {
      if (!isNear(n.start)) return;
      // 外面那层也算得出来的：这一层只是一部分（A + B + C 里的 A + B），不收
      if (up && (t.isBinaryExpression(up) || t.isUnaryExpression(up) || t.isParenthesizedExpression(up)) && fold(up) !== null) return;
      keep(fold(n), n.start);
    }
  });
  const dist = (at: number): number => Math.min(Infinity, ...offsets.map((o) => Math.abs(o - at)));
  const out: string[] = [];
  for (const x of found.sort((a, b) => dist(a.at) - dist(b.at))) { if (!out.includes(x.text)) out.push(x.text); if (out.length >= max) break; }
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
  /**
   * 2026-12-08（用户定：回到 ec47d5d 的默认拒绝，只给 54 找出的 21 处误伤按各自的写法开最小的口子）：
   * globalCode 是开了口子以后的值，globalCodeRaw 是照 ec47d5d 都算的值（口子里的写法也算跑了代码）。
   * 顶层变量里放对象的（IV 标「可能」）看 globalCode；放字符串、数字的看 globalCodeRaw
   */
  globalCodeRaw: boolean;
  /** writePrefixes 里去掉写进去的是当场写的函数的（window[cb] = function(){…}）：printCall 看 printFn 的条件时用 */
  plainWritePrefixes: string[];
  /**
   * 不认得的对象上的写：x[k] = …、Object.defineProperty(x, k, …)、Object.assign(x, y)，x 不是本函数的字面量、全局对象、共用对象，k 不是数。
   * 原型、库方法（console.log、JSON.stringify、Hex.stringify、Object.freeze）的口子只在没有它们时才开：
   * 这种写可能经认不出的别名改了 Object.prototype 或库方法，ec47d5d 当时是被口子里的写法顺带挡住的
   */
  unknownWrites: boolean;
  /** console / JSON 可能被换成了当场写的函数（window[k] = function(){…}，k 不知道）：printCall 还要看 Function.prototype、Object.prototype 上有没有装同名的方法 */
  printFn: boolean;
  /**
   * 改写迹象（2026-12-08 用户定）：跑字符串代码（globalCodeRaw、setTimeout(code)、setTimeout`…`、window[k](…)）、往 script 元素里写代码、document.write 写跑得了代码的 HTML
   * （2026-12-09 收窄：只设外部地址的 script 元素、写不带代码的 HTML 不算，见 scriptEl、inertHtml）、
   * 不认得的对象上算出来的名字的写（getGlobal()[k] = …）。经典脚本顶层 var / let 放的字符串、数字当 IV 的，看见了就不给值
   */
  signs: boolean;
  /** 换掉了库方法、内置函数（CryptoJS.enc.Utf8.parse = …、unescape = …）：哪种 IV 都可能被改出别的值，都不给 */
  libReplaced: boolean;
  /**
   * 封闭脚本（2026-12-09 用户选 (b)）：碰不到页面，看不见的代码没有入口。经典脚本顶层 const、模块顶层放的字符串、数字，只有封闭才标定了。
   * 页面上能跑看不见的代码的入口数不完（innerHTML 写 <img onerror>、href = "javascript:…"、setAttribute("on…")，经 .call、Reflect、别名、
   * jQuery 的 html / append 这些库方法……，5d 的 adv-h、h2、h3、h4、c），所以按白名单认：
   * ① 没声明的名字只用 CLOSED_GLOBALS 里的（加密库、纯内置的）；typeof X 不算用；require("字面量")、module.exports、exports.X 可以；
   *   window / self / globalThis 只许整句 window.NAME = 值 往上放自己的东西（NAME 写死、不是内置、加密库、入口的名字，不以 on 开头）；
   * ② this 只在严格模式的函数（类里面、模块、"use strict"）里，或者 ES 模块顶层；
   * ③ 成员名、键名、字符串里没有 CLOSED_DENY_NAMES（constructor、__proto__、getPrototypeOf、eval、Function、setTimeout……；类的 constructor 方法除外）；
   * ④ 计算出来的成员名都求得出（不在 ③ 里），或者一定是数（numKey），或者是 Symbol.X；
   * ⑤ 没有 with、直接 eval、import(…)、整个拿 import.meta，内置构造函数的 prototype 只读一个成员，没有改写迹象、没动过原型
   */
  closed: boolean;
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
  // 口子开不开都照 ec47d5d 算（globalCodeRaw）：这里的名字决定 window[k]、共用对象上写了什么，函数里的配置也看它
  if (b.path.parentPath?.parentPath?.isProgram() && !F.module && (F.globalCodeRaw || F.written.has(n.name))) return '';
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
  const args = (c: NodePath<t.CallExpression | t.OptionalCallExpression | t.NewExpression>): NodePath[] => c.get('arguments') as unknown as NodePath[];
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
      return m === 'apply' ? rest.some((a) => a.isArrayExpression() && (a.get('elements') as unknown as NodePath[]).some((e) => !!e.node && codeArg(e))) : rest.some(codeArg);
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
function replacedMember(F: ProgramFacts, root: string, name: string, plain = false): boolean {
  return F.written.has(name) || (root !== '' && (F.written.has(root) || hits(root, plain ? F.plainWritePrefixes : F.writePrefixes)))
    || F.memberPrefixes.some((m) => (m.root === '' || root === '' || m.root === root) && name.startsWith(m.prefix));
}

/** 函数自带的成员（Function.call、Function.constructor 这类拿到手能跑代码，或者是函数本来就有的）：别的名字（isBuffer）函数上本来没有 */
const FN_MEMBERS = new Set(['length', 'name', 'prototype', 'arguments', 'caller', 'apply', 'bind', 'call', 'toString', 'constructor', '__defineGetter__', '__defineSetter__',
  'hasOwnProperty', '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf', 'propertyIsEnumerable', 'valueOf', '__proto__', 'toLocaleString']);
/** 换掉了就会改出别的 IV 的库方法、内置函数的名字（CryptoJS.enc.Utf8.parse = …、unescape = …）：脚本里看见了，哪种 IV 都不给值（libReplaced） */
const LIB_FNS = new Set(['parse', 'stringify', 'encrypt', 'decrypt', 'toString', 'charCodeAt', 'fromCharCode', 'charAt', 'codePointAt', 'fromCodePoint', 'concat', 'slice', 'substr',
  'substring', 'split', 'join', 'unescape', 'escape', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'atob', 'btoa', 'encode', 'decode', 'clamp']);
/** LIB_FNS 里是全局函数的（window.unescape）：写在全局对象上的，只有这几个名字算换了内置函数（window.encrypt = … 是脚本自己放的函数） */
const GLOBAL_FNS = new Set(['unescape', 'escape', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'atob', 'btoa']);
/** 拼出来的键（U["pa" + "rse"]）写成这些名字的，当换了库方法、内置函数：LIB_FNS，加上 console、Object 上常用的 */
const SENSITIVE = new Set([...LIB_FNS, 'log', 'info', 'warn', 'error', 'debug', 'dir', 'table', 'trace', 'freeze', 'isFrozen', 'seal', 'assign', 'keys', 'values', 'entries',
  'getPrototypeOf', 'setPrototypeOf', 'defineProperty', 'create', 'apply', 'call', 'bind']);
/** 加密流程里靠得住的全局对象：var x = window.N || {} 的 N 是这几个的，x.NAME = … 照常算写 */
const LIB_ROOTS = new Set(['console', 'JSON', 'Object', 'Function', 'Reflect', 'CryptoJS', 'Uint8Array', 'Array', 'String', 'Symbol', 'Math', 'sm4', 'smCrypto', 'crypto']);
/** 第一个参数是字符串时当代码跑的计时器 */
const TIMERS = new Set(['setTimeout', 'setInterval', 'setImmediate', 'execScript']);
/** 一定是数的成员名：x[i - 1]、x[n >>> 2]、x[-1]、x[i++]（不会是 constructor、__proto__ 这类名字） */
const numericKey = (n: t.Node): boolean => t.isNumericLiteral(n) || t.isUpdateExpression(n) || (t.isUnaryExpression(n) && /^[-+~]$/.test(n.operator))
  || (t.isBinaryExpression(n) && /^(-|\*|\/|%|\*\*|<<|>>|>>>|&|\||\^)$/.test(n.operator));
/** inertArg，再加上一元运算的结果（+x、-x、!x、~x、void x 是数、布尔、undefined） */
const inertArgX = (n: t.Node): boolean => inertArg(n) || (t.isUnaryExpression(n) && /^([-+!~]|void)$/.test(n.operator));
/** 对象字面量、类成员写死的键名 */
const literalKey = (n: t.Node): string | null => {
  if (!(t.isObjectProperty(n) || t.isObjectMethod(n) || t.isClassMethod(n) || t.isClassProperty(n)) || n.computed) return null;
  return t.isIdentifier(n.key) ? n.key.name : t.isStringLiteral(n.key) ? n.key.value : null;
};

// ── 2026-12-09 用户的决定 2（script 元素的迹象收窄成往 script 元素里写代码）、选 (b)（封闭脚本 ProgramFacts.closed）用的 ──
/** script 元素上写了就是往里写代码的成员 */
const CODE_PROPS = new Set(['text', 'textContent', 'innerText', 'innerHTML', 'outerHTML', 'outerText', 'nodeValue', 'data']);
/** script 元素上读出来能拿到它里面的节点、属性、所在文档、原型的成员 */
const EL_RISKY_READS = new Set(['attributes', 'firstChild', 'lastChild', 'childNodes', 'children', 'firstElementChild', 'lastElementChild', 'shadowRoot', 'ownerDocument',
  '__proto__', 'constructor', 'content', 'getRootNode']);
/** 把元素放进页面的方法 */
const EL_INSERT = new Set(['appendChild', 'insertBefore', 'append', 'prepend', 'replaceChild', 'after', 'before', 'replaceWith', 'insertAdjacentElement']);
/** 元素当参数、只拿去比一比的方法 */
const EL_QUERY = new Set(['contains', 'compareDocumentPosition', 'isSameNode', 'isEqualNode']);
/** script 元素上调了也写不进代码的方法 */
const EL_SAFE_CALLS = new Set(['addEventListener', 'removeEventListener', 'getAttribute', 'hasAttribute', 'remove']);
/** 浏览器当 JavaScript 跑的 type（不是这些的，插进页面时不开始，以后往里写代码还会跑） */
const JS_TYPE = /^(?:(?:text|application)\/(?:x-)?(?:javascript|ecmascript)|text\/jscript|module)?$/;
/** 地址这样开头的，内容就是代码 */
const BAD_SCHEMES = ['javascript:', 'data:', 'blob:'];
/** 封闭脚本（ProgramFacts.closed）可以用的全局名字：加密库（LIB_ROOTS 去掉 Function、Reflect）、纯内置的构造函数和函数 */
const CLOSED_GLOBALS = new Set([...[...LIB_ROOTS].filter((x) => x !== 'Function' && x !== 'Reflect'),
  'Math', 'JSON', 'Date', 'String', 'Number', 'Boolean', 'Array', 'Object', 'RegExp', 'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'BigInt',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'ArrayBuffer', 'DataView', 'TextEncoder', 'TextDecoder', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent',
  'escape', 'unescape', 'btoa', 'atob', 'console', 'undefined', 'NaN', 'Infinity', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'crypto', 'arguments']);
/** 封闭脚本里不许出现的名字（成员名、键名、字符串）：拿得到 Function、全局对象、原型的，跑字符串代码的 */
const CLOSED_DENY_NAMES = new Set(['constructor', '__proto__', 'prepareStackTrace', 'captureStackTrace', 'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors', 'getOwnPropertyNames', 'getOwnPropertySymbols', '__lookupGetter__', '__lookupSetter__', '__defineGetter__', '__defineSetter__', 'caller',
  'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate', 'execScript', 'globalThis', 'window', 'self']);
/** window.NAME = 值 往全局上放自己的东西时，NAME 不能是这些（再加上 CLOSED_GLOBALS、CLOSED_DENY_NAMES、on…） */
const EXPORT_DENY = new Set(['location', 'document', 'open', 'name', 'top', 'parent', 'frames', 'opener', 'history', 'navigator', 'status', 'require', 'module', 'exports', 'define']);
/** 原型上装了 getter / setter 就能截住 script 元素的构造函数 */
const DOM_CTORS = /^(?:HTML\w*Element|SVG\w*Element|Element|Node|EventTarget|Document|DocumentFragment|CharacterData|Text|ShadowRoot)$/;
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
/** document 上一定在页面里的元素：document.head / body / documentElement；按 id、选择器找到的；按标签、类名找到的一串里的第几个 */
const DOC_PARTS = new Set(['head', 'body', 'documentElement']);
const DOC_FINDS = new Set(['getElementById', 'querySelector']);
const DOC_LISTS = new Set(['getElementsByTagName', 'getElementsByClassName', 'getElementsByName', 'querySelectorAll']);
type Pre = { s: string; done: boolean };
/** 开头接上后面（几选一 × 几选一）；太多了算不知道 */
const joinPre = (a: Pre[], b: Pre[]): Pre[] | null => {
  const out: Pre[] = [];
  for (const x of a) {
    if (!x.done) { out.push(x); continue; }
    for (const y of b) out.push({ s: x.s + y.s, done: y.done });
  }
  return out.length > 64 ? null : out;
};
/** 浏览器解析地址时去掉的：开头的空白、控制字符，中间的 tab、换行；协议名不分大小写 */
const urlStart = (s: string): string => s.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '').toLowerCase();
/**
 * 写进页面的 HTML 跑不了代码（5d 定的三条）：没有 <script（不分大小写）；没有 =（onerror=、href=javascript: 都要带 =）；
 * 每个 < 在下一个 < 之前都有 > 收尾（document.write("<scr") 再 document.write("ipt>…") 拼不出标签）
 */
const inertHtml = (s: string): boolean => {
  if (/<script/i.test(s) || s.includes('=')) return false;
  for (let i = s.indexOf('<'); i >= 0; i = s.indexOf('<', i + 1)) {
    const close = s.indexOf('>', i), next = s.indexOf('<', i + 1);
    if (close < 0 || (next >= 0 && next < close)) return false;
  }
  return true;
};

/** 整个脚本只看一遍（大脚本里成千上万处调用共用） */
function factsOf(p: NodePath): ProgramFacts {
  const prog = p.scope.getProgramParent().path;
  const had = programFacts.get(prog.node);
  if (had) return had;
  const F: ProgramFacts = { dynamic: false, globalCode: false, globalCodeRaw: false, written: new Set(), read: new Set(), writePrefixes: [], plainWritePrefixes: [], readPrefixes: [],
    memberPrefixes: [], printReplaced: false, printFn: false, protoTouched: false, unknownWrites: false, signs: false, libReplaced: false, closed: false, module: (prog.node as t.Program).sourceType === 'module' };
  /** 算出来的名字，看完整个脚本再求开头（keyPrefix 要用 written、globalCodeRaw）。fn：写进去的是新写的函数（window[cb] = function(){…}） */
  const keys: { q: NodePath; n: t.Node; write: boolean; fn?: boolean }[] = [];
  /** 共用对象上算出来的成员名（写），同上。style：写在 X.style[k] 上的，看完整个脚本再定算不算 */
  const memberKeys: { q: NodePath; n: t.Node; root: string; style?: boolean }[] = [];
  /** 名字算出来的 x[k]、Reflect.get(x, k)，拿去用了（ctorEscapes）：名字可能是 constructor / Function / eval 的，就是拿到了 Function 或 eval */
  const ctorKeys: { q: NodePath; n: t.Node }[] = [];
  /** window[k](…)：k 可能是 eval、setTimeout 这类的，是改写迹象（看完整个脚本再求开头） */
  const globalCalls: { q: NodePath; n: t.Node }[] = [];
  /** 共用对象上按名字写的库方法名（CryptoJS.enc.Utf8.parse = …）：链头不是本脚本自己放的全局变量才是迹象 */
  const libWrites: { root: string; name: string }[] = [];
  /**
   * 2026-12-08 的口子（54 找出的误伤，各按自己的写法）：ec47d5d 算跑了代码、动了原型的写法，这几条条件看完整个脚本都成立才不算。
   * globalCodeRaw 照样记：经典脚本顶层放字符串、数字的变量看它（ec47d5d 原样），口子只给放对象的（结论标「可能」）
   */
  const codeUnless: (() => boolean)[] = [];
  const protoUnless: (() => boolean)[] = [];
  /** 看完整个脚本才定的写：经典脚本顶层 var 的字面量（同名的全局属性被换过才算）、var x = window.N || {} 上的 */
  const later: (() => void)[] = [];
  /** 原型、库方法、名字的写都定了以后才判的（script 元素那几条） */
  const afterAll: (() => void)[] = [];
  /** 脚本里有没有：setPrototypeOf、new.target、Proxy、键名叫 style / toString 的字面量或类成员 */
  let setProto = false, newTarget = false, proxy = false, styleKey = false, toStringKey = false;
  /** 拿 DOM 构造函数的原型去写、存、传（HTMLScriptElement.prototype、x.constructor.prototype）：script 元素的 src 这类 setter 可能被换了 */
  let domProto = false;
  /** unknownWrites 里可能写在全局对象上的（改写迹象）：严格模式的函数、方法里 this[k] = … 的不算 */
  let aliasWrite = false;
  /** console / JSON 当值拿去用了（放进字面量 { style: console }、[console]、传给函数）：再有不认得的对象上算出来的名字的写，就可能写到它们的成员上 */
  let printEscape = false;
  /** this[k] = …，this 是严格模式函数的 this（直接调用时是 undefined），或者方法的 this（对象字面量、类的方法，X.m = function、X.prototype.m = function） */
  const methodThis = (q: NodePath, target: t.Node): boolean => {
    if (!t.isThisExpression(target)) return false;
    let f = q.getFunctionParent();
    while (f?.isArrowFunctionExpression()) f = f.parentPath?.getFunctionParent() ?? null;
    if (!f) return false;
    if (q.isInStrictMode() || f.isObjectMethod() || f.isClassMethod() || f.isClassPrivateMethod()) return true;
    const up = f.parentPath;
    return (!!up?.isObjectProperty() && up.node.value === f.node) || (!!up?.isAssignmentExpression({ operator: '=' }) && up.node.right === f.node && t.isMemberExpression(up.node.left));
  };
  const unknownWrite = (q: NodePath, target: t.Node): void => { F.unknownWrites = true; if (!methodThis(q, target)) aliasWrite = true; };
  const unbound = (q: NodePath, name: string): boolean => !q.scope.hasBinding(name, { noGlobals: true });
  const code = (): void => { F.globalCode = true; F.globalCodeRaw = true; };
  const codeIf = (ok: () => boolean): void => { F.globalCodeRaw = true; codeUnless.push(ok); };
  /**
   * (0, eval)("1")：间接调用全局的 eval，跑的是一个看得见、只有一个字面量的代码（数字、不带转义的引号串、true / false / null、void 0），什么也改不了。
   * 只认这一种（2026-12-09）：模板串、拼接、变量、直接 eval、new Function、setTimeout(字符串) 照旧算；
   * 脚本自己写过 eval（window.eval = …）、不认得的对象上有算出来的名字的写，照旧算跑字符串代码
   */
  const inertIndirectEval = (q: NodePath): boolean => {
    const seq = q.parentPath;
    if (!seq?.isSequenceExpression()) return false;
    const xs = seq.node.expressions;
    if (xs[xs.length - 1] !== q.node || !xs.slice(0, -1).every((x) => t.isLiteral(x) && !t.isTemplateLiteral(x))) return false;
    const call = seq.parentPath;
    if (!call?.isCallExpression() || call.node.callee !== seq.node || call.node.arguments.length !== 1) return false;
    const a = call.node.arguments[0];
    if (!t.isStringLiteral(a)) return false;
    const src = a.value.trim().replace(/;$/, '').trim();
    if (!/^(?:\d+(?:\.\d+)?|"[^"\\\r\n]*"|'[^'\\\r\n]*'|true|false|null|void 0)$/.test(src)) return false;
    later.push(() => { if (replacedName('eval') || F.unknownWrites) code(); });
    return true;
  };
  const wp = (pre: string, fn = false): void => { F.writePrefixes.push(pre); if (!fn) F.plainWritePrefixes.push(pre); };
  /** 按名字、算出来的名字写过叫 name 的成员（哪个对象上都算） */
  const nameWritten = (name: string): boolean => F.written.has(name) || hits(name, F.writePrefixes) || F.memberPrefixes.some((m) => name.startsWith(m.prefix));

  /** 对象、数组字面量里的各个值（套着的字面量往里拆） */
  const literalValues = (lit: NodePath, out: NodePath[]): void => {
    const kids = lit.isObjectExpression() ? (lit.get('properties') as unknown as NodePath[]).filter((x) => x.isObjectProperty()).map((x) => x.get('value') as unknown as NodePath)
      : lit.isArrayExpression() ? (lit.get('elements') as unknown as NodePath[]).filter((x) => !!x.node) : [];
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
    return calls.map(({ c, at }) => (c.get('arguments') as unknown as NodePath[])[at]).filter((a): a is NodePath => !!a?.node && !a.isSpreadElement());
  };
  /** 变量看得见的取值：声明时的初值（解构字面量的，字面量里的各个值）、后来 = 的、重复声明的初值，形参看 argsFor */
  const valuesOf = (b: Binding): NodePath[] => {
    const out: NodePath[] = [];
    const decl = (d: NodePath): void => {
      if (!d.isVariableDeclarator()) return;
      const init = d.get('init') as unknown as NodePath;
      if (!init.node) return;
      if (t.isIdentifier(d.node.id)) out.push(init);
      else if (init.isObjectExpression() || init.isArrayExpression()) literalValues(init, out);
    };
    decl(b.path);
    if (b.kind === 'param') out.push(...argsFor(b));
    for (const c of b.constantViolations) {
      if (c.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(c.node.left)) out.push(c.get('right') as unknown as NodePath);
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
  /**
   * localObj 里经典脚本顶层 var 的（var c = {}）：它也是全局对象上的同名属性，window.c = console 以后 c 就是 console 了。
   * 返回变量名（看完整个脚本，这个名字被写过才把它上面的写当真）
   */
  const topVarLiteral = (q: NodePath, n: t.Node): string | null => {
    if (F.module || !t.isIdentifier(n)) return null;
    const b = q.scope.getBinding(n.name);
    const decl = b?.path.parentPath;
    return decl?.isVariableDeclaration() && decl.node.kind === 'var' && decl.parentPath?.isProgram() ? n.name : null;
  };
  const replacedName = (name: string): boolean => F.written.has(name) || hits(name, F.writePrefixes);
  /** 解构里 name 在哪：最外层那一项的键名；在数组解构、算出来的键、...rest 下面的 null；不在里面的 undefined */
  const patternKey = (pat: t.Node, name: string): string | null | undefined => {
    const has = (x: t.Node | null | undefined): boolean => !!x && (t.isIdentifier(x) ? x.name === name : t.isAssignmentPattern(x) ? has(x.left) : t.isRestElement(x) ? has(x.argument)
      : t.isObjectPattern(x) ? x.properties.some((pp) => has(t.isRestElement(pp) ? pp : (pp.value as t.Node))) : t.isArrayPattern(x) ? x.elements.some((e) => has(e)) : false);
    if (!t.isObjectPattern(pat)) return has(pat) ? null : undefined;
    for (const pp of pat.properties) {
      if (t.isRestElement(pp)) { if (has(pp)) return null; continue; }
      if (!has(pp.value as t.Node)) continue;
      return !pp.computed && t.isIdentifier(pp.key) ? pp.key.name : t.isStringLiteral(pp.key) ? pp.key.value : null;
    }
    return undefined;
  };
  /** 函数 return 出来的（不进里面套的函数；箭头函数的表达式体就是它）：有一个是库对象就算 */
  const returnsRoot = (fn: NodePath, depth: number): string => {
    if (!fn.isFunction()) return '';
    const body = fn.get('body') as unknown as NodePath;
    if (!body.isBlockStatement()) return libRoot(body, depth);
    let r = '';
    body.traverse({
      Function(x: NodePath) { x.skip(); },
      ReturnStatement(x: NodePath<t.ReturnStatement>) { if (!r) r = libRoot(x.get('argument') as unknown as NodePath, depth); },
    });
    return r;
  };
  /**
   * 库对象的根：require("…")、import 进来的（还有 __importDefault(require("…"))）是 '*'；LIB_ROOTS 里的全局变量（CryptoJS、JSON、Object……）是它的名字；
   * 成员链上有 enc、Utf8 这类名字的（X.enc.Utf8，求值时不管 X 是谁都认）是最前面的全局变量名。经成员、变量、解构（可以套：var { Hex: H } = CryptoJS.enc、
   * var { enc: { Utf8 } } = CryptoJS、var { JSON: J } = window）、形参、数组和对象字面量（[CryptoJS][0]）、立即调用或脚本自己声明的函数的返回值转手的照样认。不是库对象的 ''
   */
  const libRoot = (p: NodePath | null | undefined, depth = 0): string => {
    const n = p?.node;
    if (!p || !n || depth > 8) return '';
    if (requireCall(n) || (t.isCallExpression(n) && n.arguments.length === 1 && requireCall(n.arguments[0]))) return '*';
    if (p.isLogicalExpression()) return libRoot(p.get('left'), depth + 1) || libRoot(p.get('right'), depth + 1);
    if (p.isConditionalExpression()) return libRoot(p.get('consequent'), depth + 1) || libRoot(p.get('alternate'), depth + 1);
    if (p.isSequenceExpression()) { const xs = p.get('expressions'); return libRoot(xs[xs.length - 1], depth + 1); }
    if (p.isAssignmentExpression({ operator: '=' })) return libRoot(p.get('right') as unknown as NodePath, depth + 1);
    if (p.isCallExpression()) {
      const c = p.get('callee') as unknown as NodePath;
      let fn: NodePath | null = c.isFunctionExpression() || c.isArrowFunctionExpression() ? c : null;
      if (!fn && c.isIdentifier()) {
        const b = c.scope.getBinding(c.node.name);
        if (b?.constant && b.path.isFunctionDeclaration()) fn = b.path;
        else if (b?.constant && b.path.isVariableDeclarator()) { const i = b.path.get('init') as unknown as NodePath; if (i.isFunctionExpression() || i.isArrowFunctionExpression()) fn = i; }
      }
      return fn ? returnsRoot(fn, depth + 1) : '';
    }
    if (p.isMemberExpression() || p.isOptionalMemberExpression()) {
      const m = n as t.MemberExpression;
      const o = p.get('object') as unknown as NodePath;
      const k = memberName(m);
      if (isGlobalObj(p, m.object)) return k !== null && LIB_ROOTS.has(k) ? k : '';
      if (o.isArrayExpression()) {
        const el = t.isNumericLiteral(m.property) ? (o.get('elements') as unknown as NodePath[])[m.property.value] : undefined;
        return el?.node && !el.isSpreadElement() ? libRoot(el, depth + 1) : '';
      }
      if (o.isObjectExpression()) {
        const pr = (o.get('properties') as unknown as NodePath[]).find((x) => x.isObjectProperty() && !x.node.computed && (t.isIdentifier(x.node.key, { name: k ?? '' }) || t.isStringLiteral(x.node.key, { value: k ?? '' })));
        return pr ? libRoot(pr.get('value') as unknown as NodePath, depth + 1) : '';
      }
      const r = libRoot(o, depth + 1);
      if (r || (k !== 'enc' && !ENCODERS.has(k ?? ''))) return r;
      let cur: t.Node = n;
      while (t.isMemberExpression(cur) || t.isOptionalMemberExpression(cur)) cur = cur.object;
      return t.isIdentifier(cur) && unbound(p, cur.name) && !GLOBAL_OBJ.has(cur.name) ? cur.name : '';
    }
    if (!p.isIdentifier()) return '';
    const name = p.node.name;
    if (unbound(p, name)) return LIB_ROOTS.has(name) ? name : '';
    const b = p.scope.getBinding(name);
    if (!b) return '';
    if (b.kind === 'module') return '*';
    if (b.kind === 'param') {
      for (const a of argsFor(b)) { const r = libRoot(a, depth + 1); if (r) return r; }
      return '';
    }
    const d = b.path;
    if (!b.constant || !d.isVariableDeclarator() || !d.node.init) return '';
    const init = d.get('init') as unknown as NodePath;
    if (t.isIdentifier(d.node.id)) return libRoot(init, depth + 1);
    const top = patternKey(d.node.id, name);
    if (top === undefined) return '';
    if (isGlobalObj(init, init.node)) return top !== null && LIB_ROOTS.has(top) ? top : '';
    return libRoot(init, depth + 1);
  };
  /** 脚本自己建的对象：只赋值一次的对象、数组字面量（localObj），方法里的 this，自己声明的函数、类 */
  const ownObj = (q: NodePath, n: t.Node): boolean => {
    if (localObj(q, n) || (t.isThisExpression(n) && methodThis(q, n))) return true;
    if (!t.isIdentifier(n)) return false;
    const b = q.scope.getBinding(n.name);
    if (!b?.constant) return false;
    if (b.kind === 'hoisted' || b.path.isClassDeclaration()) return true;
    const init = b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id) ? b.path.node.init : null;
    return t.isFunction(init) || t.isClassExpression(init);
  };
  /** 拼出来、求得出值的键（"pa" + "rse"、const k = "parse" 的 k）；写成字面量的不算 */
  const evalKey = (p: NodePath | undefined): string | null => {
    if (!p?.node || p.isStringLiteral() || p.isNumericLiteral()) return null;
    const v = p.evaluate();
    return v.confident && typeof v.value === 'string' ? v.value : null;
  };
  /** 往 obj 上用拼出来的键写库方法、内置函数的名字（U["pa" + "rse"] = …、J["string" + "ify"] = …），obj 不是脚本自己建的：当换了库函数 */
  const sensitiveWrite = (q: NodePath, obj: t.Node, p: NodePath | undefined): void => {
    const k = evalKey(p);
    if (k !== null && SENSITIVE.has(k) && !ownObj(q, obj)) F.libReplaced = true;
  };
  /** 加密库的全局变量：往它们的任何成员上写都算换了库（CryptoJS.AES = { … }）；console、JSON 这些只看 LIB_FNS 里的名字 */
  const CRYPTO_ROOTS = new Set(['CryptoJS', 'sm4', 'smCrypto']);
  /**
   * 往 o 上按名字写成员 k：换的是库方法、内置函数的（CryptoJS.enc.Utf8.parse = …、window.unescape = …）记下来。
   * require、import 来的库对象，往哪个成员上写都算（CryptoJS.enc.Utf8 = { … }、CryptoJS.algo.AES.createEncryptor = …）。
   * 已知局限（2026-12-09 用户定）：来历解析不了的对象（随便一个函数调用的结果、形参）上按名字写 parse / stringify 不算换了库，函数里的 IV 照样定了；
   * 一律降级会让真实打包脚本里大批函数内的 IV 从定了变成可能
   */
  const libWrite = (o: NodePath, k: string | null): void => {
    if (isGlobalObj(o, o.node)) { if (k !== null && GLOBAL_FNS.has(k)) F.libReplaced = true; return; }
    const r = libRoot(o);
    if (r === '*') F.libReplaced = true;
    else if (r !== '' && k !== null && (LIB_FNS.has(k) || CRYPTO_ROOTS.has(r) || !LIB_ROOTS.has(r))) libWrites.push({ root: r, name: k });
  };
  /** var x = window.N || {}、var x = window.N：x 是页面上别的脚本放的全局对象 N（或者新建的空对象）。返回 N */
  const foreignOf = (q: NodePath, n: t.Node): string | null => {
    if (!t.isIdentifier(n)) return null;
    const b = q.scope.getBinding(n.name);
    if (!b?.constant || !b.path.isVariableDeclarator()) return null;
    let init = b.path.node.init;
    if (t.isLogicalExpression(init, { operator: '||' }) && t.isObjectExpression(init.right) && init.right.properties.length === 0) init = init.left;
    if (!t.isMemberExpression(init) || !isGlobalObj(b.path, init.object)) return null;
    return memberName(init);
  };
  const printTarget = (q: NodePath, n: t.Node): boolean => (t.isIdentifier(n) && PRINT.has(n.name) && unbound(q, n.name)) || (t.isMemberExpression(n) && PRINT.has(memberName(n) ?? ''));
  /** 写进去的是当场写的函数（window[cb] = function(data){…}） */
  const fnValue = (q: NodePath): boolean => {
    const a = q.parentPath;
    return !!a?.isAssignmentExpression({ operator: '=' }) && a.node.left === q.node && (t.isFunctionExpression(a.node.right) || t.isArrowFunctionExpression(a.node.right));
  };
  /** 本脚本经典脚本顶层的函数声明被按名字换过（window.noop = …） */
  const topFnReplaced = (fb: Binding): boolean => !F.module && !!fb.path.parentPath?.isProgram() && replacedName(fb.identifier.name);
  /** 函数里有没有用 arguments（形参可能经 arguments 拿去别处） */
  const usesArguments = (fn: NodePath): boolean => {
    let u = false;
    fn.traverse({ Identifier(x: NodePath<t.Identifier>) { if (x.node.name === 'arguments') { u = true; x.stop(); } } } as any);
    return u;
  };
  /** 可能是函数的第一个参数：当场写的函数、函数声明或初值是函数的变量、.bind(…) 出来的 */
  const fnArg = (q: NodePath, a: t.Node | undefined): boolean => {
    if (!a) return false;
    if (t.isFunctionExpression(a) || t.isArrowFunctionExpression(a)) return true;
    if (t.isCallExpression(a) && t.isMemberExpression(a.callee) && memberName(a.callee) === 'bind') return true;
    if (!t.isIdentifier(a)) return false;
    const b = q.scope.getBinding(a.name);
    return !!b && (b.path.isFunctionDeclaration() || (b.constant && b.path.isVariableDeclarator() && (t.isFunctionExpression(b.path.node.init) || t.isArrowFunctionExpression(b.path.node.init))));
  };

  /**
   * x.constructor 拿去用了（ctorEscapes），只是下面几种用法的（2026-12-08 口子，54 找出的误伤）：返回看完整个脚本再判的条件；别的用法返回 null。
   * ① 存进函数里的变量 V（var V = q、V = q、V = A && q，V 别处只这样赋过值），V 的每一处引用都只是：比较、判断、看类型；
   *   不带参数或只带 inertArgX 调用、new；Reflect.construct(…, …, V) 的第三个参数；X.toString.call(V)（或者 var T = X.toString 以后 T.call(V)）；
   *   读 .prototype / .name / .length（jQuery 的 isPlainObject、Babel 的 _createSuper、lodash 的 initCloneByTag）
   * ② new x.constructor(f)：f 是函数声明，只被调用、只当 x.constructor(…) 的参数（Promise 实现里的 new this.constructor(noop)）
   * ③ 当本脚本函数声明的参数，那个形参只拿去比较、判断、看类型，函数里不用 arguments（axios 的 isUndefined(val.constructor)）
   * ④ 读一个函数上本来没有的成员（val.constructor.isBuffer）
   */
  const ctorUse = (q: NodePath): (() => boolean) | null => {
    const ctorLike = (n: t.Node | null | undefined): boolean => (t.isMemberExpression(n) && memberName(n) === 'constructor') || (t.isLogicalExpression(n, { operator: '&&' }) && ctorLike(n.right));
    // ①
    let v: NodePath = q;
    if (q.parentPath?.isLogicalExpression({ operator: '&&' }) && q.parentPath.node.right === q.node) v = q.parentPath;
    const up = v.parentPath;
    const id = up?.isVariableDeclarator() && up.node.init === v.node ? up.node.id : up?.isAssignmentExpression({ operator: '=' }) && up.node.right === v.node ? up.node.left : null;
    if (id) {
      if (!t.isIdentifier(id)) return null;
      const b = up!.scope.getBinding(id.name);
      if (!b || !b.path.isVariableDeclarator() || !b.path.getFunctionParent() || (b.path.node.init && !ctorLike(b.path.node.init))) return null;
      if (!b.constantViolations.every((c) => (c.isAssignmentExpression({ operator: '=' }) && ctorLike(c.node.right)) || (c.isVariableDeclarator() && (!c.node.init || ctorLike(c.node.init))))) return null;
      const conds: (() => boolean)[] = [];
      for (const r of b.referencePaths) {
        const c = ctorSink(r);
        if (!c) return null;
        conds.push(c);
      }
      return () => conds.every((c) => c());
    }
    // ②
    const call = q.parentPath;
    if (callOf(call, q.node)) {
      const fns: Binding[] = [];
      for (const a of call.node.arguments as t.Node[]) {
        if (inertArgX(a)) continue;
        const fb = t.isIdentifier(a) ? call.scope.getBinding(a.name) : undefined;
        if (!fb?.constant || !fb.path.isFunctionDeclaration()) return null;
        const onlyCalled = fb.referencePaths.every((r) => {
          const c = r.parentPath;
          if (callOf(c, r.node)) return true;
          return !!c && (c.isCallExpression() || c.isNewExpression()) && (c.node.arguments as t.Node[]).includes(r.node) && t.isMemberExpression(c.node.callee) && memberName(c.node.callee) === 'constructor';
        });
        if (!onlyCalled) return null;
        fns.push(fb);
      }
      return () => !replacedMember(F, 'Function', 'toString') && !F.protoTouched && !F.unknownWrites && !fns.some(topFnReplaced);
    }
    // ③
    if (call?.isCallExpression() && (call.node.arguments as t.Node[]).includes(q.node)) {
      if (!t.isIdentifier(call.node.callee)) return null;
      const fb = call.scope.getBinding(call.node.callee.name);
      const fn = fb?.path;
      if (!fb?.constant || !fn?.isFunctionDeclaration()) return null;
      const param = fn.node.params[(call.node.arguments as t.Node[]).indexOf(q.node)];
      const pb = t.isIdentifier(param) ? fn.scope.getBinding(param.name) : undefined;
      if (!pb?.constant || !pb.referencePaths.every((r) => inertUse(r)) || usesArguments(fn)) return null;
      return () => !topFnReplaced(fb);
    }
    // ④
    if ((call?.isMemberExpression() || call?.isOptionalMemberExpression()) && call.node.object === q.node && !written(call)) {
      const m = memberName(call.node as t.MemberExpression);
      if (m !== null && !FN_MEMBERS.has(m)) return () => !replacedMember(F, 'Function', m) && !F.protoTouched && !F.unknownWrites;
    }
    return null;
  };
  /** ① 里 V 的一处引用：认得的用法返回条件，别的 null */
  const ctorSink = (r: NodePath): (() => boolean) | null => {
    const yes = (): boolean => true;
    if (inertUse(r)) return yes;
    const c = r.parentPath;
    if (!c) return null;
    if (callOf(c, r.node)) return (c.node.arguments as t.Node[]).every(inertArgX) ? yes : null;
    if ((c.isMemberExpression() || c.isOptionalMemberExpression()) && c.node.object === r.node) {
      return !written(c) && /^(prototype|name|length)$/.test(memberName(c.node as t.MemberExpression) ?? '') ? yes : null;
    }
    if (!c.isCallExpression() || !t.isMemberExpression(c.node.callee)) return null;
    const callee = c.node.callee;
    const args = c.node.arguments as t.Node[];
    // Reflect.construct(Super, arguments, V)：V 只当 new.target（脚本里不读 new.target）
    if (memberName(callee) === 'construct' && t.isIdentifier(callee.object, { name: 'Reflect' }) && unbound(c, 'Reflect') && args.length === 3 && args[2] === r.node) {
      return () => !replacedMember(F, 'Reflect', 'construct') && !newTarget;
    }
    // X.toString.call(V)、var T = X.toString; T.call(V)：拿到的是 V 的源码
    if (memberName(callee) === 'call' && args.length === 1 && args[0] === r.node) {
      const T = callee.object;
      let ts = t.isMemberExpression(T) && memberName(T) === 'toString';
      if (!ts && t.isIdentifier(T)) {
        const tb = c.scope.getBinding(T.name);
        ts = !!tb?.constant && tb.path.isVariableDeclarator() && t.isMemberExpression(tb.path.node.init) && memberName(tb.path.node.init) === 'toString';
      }
      if (ts) return () => !nameWritten('toString') && !nameWritten('call') && !toStringKey && !F.unknownWrites;
    }
    return null;
  };
  /** Vue 组件的 props: { onClick: Function }：容器没被用过，或者只直接传给没声明的全局变量的方法（Vue.component("x", C)），那个全局变量没被本脚本换过 */
  const propsType = (q: NodePath): (() => boolean) | null => {
    const prop = q.parentPath;
    if (!prop?.isObjectProperty() || prop.node.value !== q.node || prop.node.computed) return null;
    const props = prop.parentPath;
    const holder = props?.parentPath;
    if (!props?.isObjectExpression() || !holder?.isObjectProperty() || holder.node.value !== props.node || literalKey(holder.node) !== 'props') return null;
    const box = holder.parentPath;
    const decl = box?.parentPath;
    if (!box?.isObjectExpression() || !decl?.isVariableDeclarator() || decl.node.init !== box.node || !t.isIdentifier(decl.node.id)) return null;
    const b = decl.scope.getBinding(decl.node.id.name);
    if (!b?.constant) return null;
    const roots: string[] = [];
    for (const r of b.referencePaths) {
      const c = r.parentPath;
      if (!c?.isCallExpression() || !(c.node.arguments as t.Node[]).includes(r.node)) return null;
      const root = chainRoot(c.node.callee as t.Node);
      if (!root || !unbound(c, root) || GLOBAL_OBJ.has(root)) return null;
      roots.push(root);
    }
    return () => !roots.some(replacedName);
  };
  /** while (Object.getPrototypeOf(p) !== null) p = Object.getPrototypeOf(p)：原型存进函数里的变量，只拿去再求原型、比较（redux 的 isPlainObject） */
  const protoLoop = (q: NodePath): (() => boolean) | null => {
    const up = q.parentPath;
    if (!up?.isAssignmentExpression({ operator: '=' }) || up.node.right !== q.node || !t.isIdentifier(up.node.left)) return null;
    const name = up.node.left.name;
    const b = up.scope.getBinding(name);
    if (!b || !b.path.isVariableDeclarator() || !b.path.getFunctionParent()) return null;
    const gp = (n: t.Node | null | undefined): boolean => t.isCallExpression(n) && t.isMemberExpression(n.callee) && memberName(n.callee) === 'getPrototypeOf' && n.arguments.length === 1
      && t.isIdentifier(n.callee.object) && /^(Object|Reflect)$/.test(n.callee.object.name) && unbound(up, n.callee.object.name);
    if (!b.constantViolations.every((c) => c.isAssignmentExpression({ operator: '=' }) && gp(c.node.right))) return null;
    const ok = (r: NodePath): boolean => {
      if (inertUse(r)) return true;
      const c = r.parentPath;
      if (!c || !gp(c.node) || (c.node as t.CallExpression).arguments[0] !== r.node) return false;
      const cu = c.parentPath;
      return inertUse(c) || (!!cu?.isAssignmentExpression({ operator: '=' }) && cu.node.right === c.node && t.isIdentifier(cu.node.left) && cu.scope.getBinding(cu.node.left.name) === b);
    };
    if (!b.referencePaths.every(ok)) return null;
    return () => !replacedMember(F, 'Object', 'getPrototypeOf') && !replacedMember(F, 'Reflect', 'getPrototypeOf') && !F.unknownWrites;
  };
  /** !!Object.prototype.__defineGetter__、typeof x.__defineSetter__：只看有没有 */
  const getterProbe = (x: NodePath | null | undefined): boolean => !!x && (x.isMemberExpression() || x.isOptionalMemberExpression())
    && /^(__defineGetter__|__defineSetter__)$/.test(memberName(x.node as t.MemberExpression) ?? '') && !written(x) && inertUse(x);

  /**
   * 值可能是哪几个串开头（几选一；done：整个串就是它）：字面量、模板串、拼接、条件、|| / && / ??、逗号、只赋值一次的变量。
   * 经典脚本顶层的 var 不跟（全局对象上按名字改得了）；形参、函数调用的结果不跟。不知道的 null
   */
  const prefixes = (p: NodePath | null | undefined, depth = 0): Pre[] | null => {
    const n = p?.node;
    if (!p || !n || depth > 8) return null;
    if (t.isStringLiteral(n)) return [{ s: n.value, done: true }];
    if (t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return [{ s: String(n.value), done: true }];
    if (t.isNullLiteral(n)) return [{ s: 'null', done: true }];
    if (t.isTemplateLiteral(n)) {
      let acc: Pre[] | null = [{ s: n.quasis[0].value.cooked ?? '', done: true }];
      for (let i = 0; i < n.expressions.length && acc; i++) {
        acc = joinPre(acc, prefixes(p.get(`expressions.${i}`) as unknown as NodePath, depth + 1) ?? [{ s: '', done: false }]);
        if (acc) acc = joinPre(acc, [{ s: n.quasis[i + 1].value.cooked ?? '', done: true }]);
      }
      return acc;
    }
    if (t.isBinaryExpression(n, { operator: '+' })) {
      const l = prefixes(p.get('left') as unknown as NodePath, depth + 1);
      return l && joinPre(l, prefixes(p.get('right') as unknown as NodePath, depth + 1) ?? [{ s: '', done: false }]);
    }
    if (t.isConditionalExpression(n) || t.isLogicalExpression(n)) {
      const two = t.isConditionalExpression(n) ? ['consequent', 'alternate'] : ['left', 'right'];
      const a = prefixes(p.get(two[0]) as unknown as NodePath, depth + 1);
      const b = a && prefixes(p.get(two[1]) as unknown as NodePath, depth + 1);
      return a && b ? [...a, ...b] : null;
    }
    if (t.isSequenceExpression(n)) return prefixes(p.get(`expressions.${n.expressions.length - 1}`) as unknown as NodePath, depth + 1);
    if (t.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b?.constant || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id) || !b.path.node.init) return null;
      if (!F.module && b.kind === 'var' && b.scope.path.isProgram()) return null;
      return prefixes(b.path.get('init') as unknown as NodePath, depth + 1);
    }
    return null;
  };
  /** 求得出的唯一一个串；求不出、可能是好几个的 null */
  const strOf = (p: NodePath | null | undefined): string | null => {
    const ps = prefixes(p);
    return ps?.length === 1 && ps[0].done ? ps[0].s : null;
  };
  /** 地址里不会是代码：每一种可能的开头都求得出，不是 javascript: / data: / blob:（也不会接成它们） */
  const safeUrl = (p: NodePath | null | undefined): boolean => {
    const ps = prefixes(p);
    return !!ps && ps.every(({ s: v, done }) => {
      const u = urlStart(v);
      if (BAD_SCHEMES.some((x) => u.startsWith(x))) return false;
      return done || (u !== '' && !BAD_SCHEMES.some((x) => x.startsWith(u)));
    });
  };
  /** 写进页面的 HTML 跑不了代码：每一种可能的值都求得出，都过 inertHtml */
  const safeHtml = (p: NodePath | null | undefined): boolean => {
    const ps = prefixes(p);
    return !!ps && ps.every((x) => x.done && inertHtml(x.s));
  };
  const isDoc = (p: NodePath): boolean => (p.isIdentifier({ name: 'document' }) && unbound(p, 'document'))
    || (p.isMemberExpression() && memberName(p.node) === 'document' && isGlobalObj(p, p.node.object));
  /**
   * 一定在页面里的元素：document.head / body / documentElement、document.getElementById / querySelector(…)、document.getElementsByTagName(…)[i]、
   * document.scripts[i]、它们的 parentNode，经只赋值一次的变量、|| / ?: 两边都是。names：用到的成员名（被按名字写过就不算）；vars：经过的经典脚本顶层 var
   */
  const connected = (p: NodePath, names: string[], vars: string[], depth = 0): boolean => {
    const n = p.node;
    if (!n || depth > 6) return false;
    if (t.isLogicalExpression(n)) return connected(p.get('left') as unknown as NodePath, names, vars, depth + 1) && connected(p.get('right') as unknown as NodePath, names, vars, depth + 1);
    if (t.isConditionalExpression(n)) return connected(p.get('consequent') as unknown as NodePath, names, vars, depth + 1) && connected(p.get('alternate') as unknown as NodePath, names, vars, depth + 1);
    if (t.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b?.constant || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id) || !b.path.node.init) return false;
      if (!F.module && b.kind === 'var' && b.scope.path.isProgram()) vars.push(n.name);
      return connected(b.path.get('init') as unknown as NodePath, names, vars, depth + 1);
    }
    if (t.isMemberExpression(n)) {
      const k = memberName(n);
      const o = p.get('object') as unknown as NodePath;
      if (k !== null && DOC_PARTS.has(k) && isDoc(o)) { names.push(k); return true; }
      if ((k === 'parentNode' || k === 'parentElement') && connected(o, names, vars, depth + 1)) { names.push(k); return true; }
      if (n.computed && t.isNumericLiteral(n.property)) {
        const on = o.node;
        if (t.isCallExpression(on) && t.isMemberExpression(on.callee)) {
          const fn = memberName(on.callee);
          if (fn !== null && DOC_LISTS.has(fn) && isDoc(o.get('callee.object') as unknown as NodePath)) { names.push(fn); return true; }
        }
        if (t.isMemberExpression(on) && memberName(on) === 'scripts' && isDoc(o.get('object') as unknown as NodePath)) { names.push('scripts'); return true; }
      }
      return false;
    }
    if (t.isCallExpression(n) && t.isMemberExpression(n.callee)) {
      const fn = memberName(n.callee);
      if (fn !== null && DOC_FINDS.has(fn) && isDoc(p.get('callee.object') as unknown as NodePath)) { names.push(fn); return true; }
    }
    return false;
  };
  /** 调用的结果没拿去用 */
  const discarded = (p: NodePath): boolean => {
    const up = p.parentPath;
    if (!up) return false;
    if (up.isExpressionStatement() || up.isUnaryExpression({ operator: 'void' })) return true;
    if (up.isSequenceExpression()) { const xs = up.node.expressions; return xs[xs.length - 1] !== p.node || discarded(up); }
    if (up.isLogicalExpression() && up.node.right === p.node) return discarded(up);
    if (up.isConditionalExpression() && up.node.test !== p.node) return discarded(up);
    return false;
  };
  /** a 自己就是一句（a; 或者 x, a, y;）：那一句 */
  const stmtOf = (a: NodePath): NodePath | null => {
    const up = a.parentPath;
    if (up?.isExpressionStatement()) return up;
    if (up?.isSequenceExpression() && up.parentPath?.isExpressionStatement()) return up.parentPath;
    return null;
  };
  const jsType = (v: NodePath): boolean => { const x = strOf(v); return x !== null && JS_TYPE.test(x.trim().toLowerCase()); };
  type ElUse = { kind: 'ok' | 'src' | 'insert'; at?: NodePath } | null;
  /** script 元素的成员：s.src = 地址、s.type = …、s.async = …、s.setAttribute(…)、读 s.parentNode……（见 scriptEl） */
  const elMember = (mp: NodePath<t.MemberExpression>): ElUse => {
    const k = mp.node.computed ? strOf(mp.get('property') as unknown as NodePath) : memberName(mp.node);
    const a = mp.parentPath;
    if (k === null || !a) return null;
    const ok: ElUse = { kind: 'ok' };
    if (a.isAssignmentExpression() && a.node.left === mp.node) {
      const eq = a.node.operator === '=';
      const v = a.get('right') as unknown as NodePath;
      if (CODE_PROPS.has(k) || k === 'language' || k === '__proto__') return null;
      if (k === 'src') return eq && safeUrl(v) ? { kind: 'src', at: a } : null;
      if (k === 'type') return eq && jsType(v) ? ok : null;
      // on… 属性赋字符串浏览器不编译（只认函数）；别的成员写了也不是代码
      return ok;
    }
    if (written(mp)) return null;
    if (a.isCallExpression() && a.node.callee === mp.node) {
      if (EL_SAFE_CALLS.has(k)) return ok;
      if (k !== 'setAttribute' && k !== 'removeAttribute') return null;
      const name = strOf(a.get('arguments.0') as unknown as NodePath)?.toLowerCase() ?? null;
      if (name === null) return null;
      if (k === 'removeAttribute') return name === 'src' ? null : ok;
      const v = a.get('arguments.1') as unknown as NodePath;
      if (name === 'src') return safeUrl(v) ? { kind: 'src', at: a } : null;
      if (name === 'type') return jsType(v) ? ok : null;
      return name === 'language' || name.startsWith('on') ? null : ok;
    }
    return EL_RISKY_READS.has(k) ? null : ok;
  };
  /** script 元素的变量用到的一处（见 scriptEl）；别的用法 null */
  const elUse = (r: NodePath, names: string[], vars: string[]): ElUse => {
    const up = r.parentPath;
    const ok: ElUse = { kind: 'ok' };
    if (!up) return null;
    if (up.isExpressionStatement()) return ok;
    if (up.isBinaryExpression() && /^(?:===|!==|==|!=)$/.test(up.node.operator)) return ok;
    if (up.isUnaryExpression() && /^(?:!|typeof|void)$/.test(up.node.operator)) return ok;
    if ((up.isIfStatement() || up.isWhileStatement() || up.isDoWhileStatement() || up.isForStatement() || up.isConditionalExpression()) && (up.node as { test?: t.Node | null }).test === r.node) return ok;
    if (up.isLogicalExpression({ operator: '&&' }) && up.node.left === r.node) return ok;
    if (up.isMemberExpression() && up.node.object === r.node) return elMember(up);
    if (up.isCallExpression() && t.isMemberExpression(up.node.callee) && up.node.arguments.some((x) => x === r.node)) {
      const m = memberName(up.node.callee);
      if (m !== null && EL_QUERY.has(m)) return ok;
      if (m !== null && (EL_INSERT.has(m) || m === 'removeChild') && discarded(up)) {
        names.push(m);
        if (m === 'removeChild') return ok;
        return connected(up.get('callee.object') as unknown as NodePath, names, vars) ? { kind: 'insert' } : null;
      }
    }
    return null;
  };
  /**
   * 2026-12-09 用户定（决定 2）：document.createElement("script") 只设外部地址的不算改写迹象。q 是那个 createElement 调用，认的样子：
   * - 元素放进一个变量（var s = …、s = …;），这个变量只这样赋过这一次值；
   * - 每处用到它的地方都是：写 src（地址开头求得出、不是 javascript: / data: / blob:）、type（JavaScript 的类型）、on…、别的不写代码的成员；
   *   setAttribute（名字求得出，src、type 同上，不是 on…）、removeAttribute（不是 src）、addEventListener、getAttribute、hasAttribute、remove；
   *   读不拿到它里面的节点、属性、文档、原型的成员；比较、判断、看类型；
   *   当 appendChild / insertBefore 这类方法的参数放进一定在页面里的元素（connected），返回值不用；removeChild 拿出来，返回值不用；
   * - 放进页面的每一处都和创建它的那句在同一个函数、同一串语句里，在一句直接设 src 的语句之后：放进去时就开始加载外部地址，以后再往里写代码也不跑；
   * - 经典脚本顶层的 var 还得没有按名字读写过（全局对象上拿得到）；用到的成员名、经过的顶层 var 没有按名字写过，DOM 原型、Object.prototype 没动过。
   * 写 text / textContent / innerHTML、appendChild 文本、append、算不出的成员名、交给别的函数、Object.assign：都算往里写代码。只设 src 不放进页面的不跑，也不算
   */
  const scriptEl = (q: NodePath): boolean => {
    const up = q.parentPath;
    let id: t.Node | null | undefined = null;
    let stmt: NodePath | null | undefined = null;
    if (up?.isVariableDeclarator() && up.node.init === q.node) { id = up.node.id; stmt = up.parentPath; }
    else if (up?.isAssignmentExpression({ operator: '=' }) && up.node.right === q.node && up.parentPath?.isExpressionStatement()) { id = up.node.left; stmt = up.parentPath; }
    if (!up || !t.isIdentifier(id) || !stmt?.parentPath || typeof stmt.key !== 'number' || !stmt.listKey) return false;
    const b = up.scope.getBinding(id.name);
    if (!b || !b.path.isVariableDeclarator()) return false;
    const once = up.isVariableDeclarator() ? b.path.node === up.node && b.constantViolations.length === 0
      : !b.path.node.init && b.constantViolations.length === 1 && b.constantViolations[0].node === up.node;
    if (!once) return false;
    const box = stmt.parentPath.node, list = stmt.listKey, at0 = stmt.key, fn = stmt.getFunctionParent()?.node ?? null;
    const at = (r: NodePath): number => {
      const x = r.findParent((y) => y.parentPath?.node === box && y.listKey === list);
      return x && typeof x.key === 'number' ? x.key : -1;
    };
    let srcAt = Infinity;
    const inserts: NodePath[] = [];
    const names: string[] = [], vars: string[] = [];
    for (const r of b.referencePaths) {
      const u = elUse(r, names, vars);
      if (!u) return false;
      if (u.kind === 'insert') inserts.push(r);
      if (u.kind === 'src' && u.at) {
        const es = stmtOf(u.at);
        if (es && es.parentPath?.node === box && es.listKey === list && typeof es.key === 'number' && es.key > at0) srcAt = Math.min(srcAt, es.key);
      }
    }
    for (const r of inserts) if ((r.getFunctionParent()?.node ?? null) !== fn || at(r) <= srcAt) return false;
    const top = !F.module && b.kind === 'var' && b.scope.path.isProgram() ? id.name : null;
    afterAll.push(() => {
      const exposed = top !== null && (F.written.has(top) || F.read.has(top) || hits(top, F.writePrefixes) || hits(top, F.readPrefixes));
      if (exposed || vars.some(replacedName) || names.some(nameWritten) || domProto || setProto || F.protoTouched) F.signs = true;
    });
    return true;
  };
  // ── 封闭脚本（ProgramFacts.closed）。open：已经知道不封闭，后面的都不用再看 ──
  let open = false;
  /** 一定是数的键：数字字面量、除 + 以外的算术、两边都是数的 +、++ / --、-x / +x / ~x、初值是数而且只做数的运算的变量（for 的 i） */
  const numKey = (p: NodePath, seen: Set<Binding> = new Set(), depth = 0): boolean => {
    const n = p.node;
    if (!n || depth > 8) return false;
    if (t.isNumericLiteral(n) || t.isBigIntLiteral(n) || t.isUpdateExpression(n)) return true;
    if (t.isUnaryExpression(n)) return /^[-+~]$/.test(n.operator);
    if (t.isBinaryExpression(n)) {
      if (n.operator !== '+') return /^(?:-|\*|\/|%|\*\*|<<|>>|>>>|&|\||\^)$/.test(n.operator);
      return numKey(p.get('left') as unknown as NodePath, seen, depth + 1) && numKey(p.get('right') as unknown as NodePath, seen, depth + 1);
    }
    if (t.isConditionalExpression(n)) return numKey(p.get('consequent') as unknown as NodePath, seen, depth + 1) && numKey(p.get('alternate') as unknown as NodePath, seen, depth + 1);
    if (t.isSequenceExpression(n)) return numKey(p.get(`expressions.${n.expressions.length - 1}`) as unknown as NodePath, seen, depth + 1);
    if (!t.isIdentifier(n)) return false;
    const b = p.scope.getBinding(n.name);
    if (!b || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id)) return false;
    // for (const k of …)、for (var k in …)：值是一个个取出来的
    const decl = b.path.parentPath;
    if (decl?.parentPath && (decl.parentPath.isForInStatement() || decl.parentPath.isForOfStatement()) && decl.parentPath.node.left === decl.node) return false;
    if (seen.has(b)) return true;
    seen.add(b);
    const init = b.path.get('init') as unknown as NodePath;
    if (init.node && !numKey(init, seen, depth + 1)) return false;
    return b.constantViolations.every((c) => c.isUpdateExpression() || (c.isAssignmentExpression() && t.isIdentifier(c.node.left)
      && /^(?:=|\+=|-=|\*=|\/=|%=|<<=|>>=|>>>=|&=|\|=|\^=|\*\*=)$/.test(c.node.operator)
      && ((c.node.operator !== '=' && c.node.operator !== '+=') || numKey(c.get('right') as unknown as NodePath, seen, depth + 1))));
  };
  /** 没声明的名字 name 在 q 这样用，封闭脚本里可以：见 ProgramFacts.closed ① */
  const closedGlobal = (q: NodePath, name: string): boolean => {
    const up = q.parentPath;
    if (up?.isUnaryExpression({ operator: 'typeof' })) return true;
    if (CLOSED_GLOBALS.has(name)) return true;
    const mem = up?.isMemberExpression() && up.node.object === q.node ? memberName(up.node) : null;
    if (name === 'require') return !!up?.isCallExpression() && up.node.callee === q.node && up.node.arguments.length === 1 && t.isStringLiteral(up.node.arguments[0]);
    if (name === 'exports') return mem !== null;
    if (name === 'module') return mem === 'exports';
    if (name === 'window' || name === 'self' || name === 'globalThis') {
      const a = up?.parentPath;
      return mem !== null && !CLOSED_GLOBALS.has(mem) && !CLOSED_DENY_NAMES.has(mem) && !EXPORT_DENY.has(mem) && !/^on/i.test(mem)
        && !!a?.isAssignmentExpression({ operator: '=' }) && a.node.left === up!.node && !!a.parentPath?.isExpressionStatement();
    }
    return false;
  };

  const member = (q: NodePath<t.MemberExpression | t.OptionalMemberExpression>): void => {
    const n = q.node as t.MemberExpression;
    const k = memberName(n);
    const w = written(q);
    if (w && printTarget(q, n.object)) F.printReplaced = true;
    const kk = k ?? (n.computed ? strOf(q.get('property') as unknown as NodePath) : null);
    // 封闭脚本：成员名不在 CLOSED_DENY_NAMES 里；算出来的名字求得出、一定是数、是 Symbol.X；内置构造函数的 prototype 只读一个成员
    if (!open) {
      if (kk !== null) { if (CLOSED_DENY_NAMES.has(kk)) open = true; }
      else if (n.computed && !numKey(q.get('property') as unknown as NodePath)
        && !(t.isMemberExpression(n.property) && !n.property.computed && t.isIdentifier(n.property.object, { name: 'Symbol' }) && unbound(q, 'Symbol'))) open = true;
      if (kk === 'prototype' && t.isIdentifier(n.object) && unbound(q, n.object.name)) {
        const up = q.parentPath;
        if (!(up?.isMemberExpression() && up.node.object === n && memberName(up.node) !== null && !written(up))) open = true;
      }
    }
    // HTMLScriptElement.prototype、x.constructor.prototype 拿去写、存、传（只读它的一个成员的不算）
    if (kk === 'prototype') {
      const o = n.object;
      const on = t.isIdentifier(o) ? (unbound(q, o.name) ? o.name : null) : t.isMemberExpression(o) ? memberName(o) : null;
      if (on !== null && (DOM_CTORS.test(on) || on === 'constructor')) {
        const up = q.parentPath;
        if (!(up?.isMemberExpression() && up.node.object === n && memberName(up.node) !== null && !written(up))) domProto = true;
      }
    }
    if (k === 'eval') code();
    if (k === 'setPrototypeOf') setProto = true;
    // window.setTimeout(…) 这类：第一个参数不一定是函数的，是改写迹象
    if (k !== null && TIMERS.has(k) && !w && !(callOf(q.parentPath, n) && fnArg(q, (q.parentPath!.node as t.CallExpression).arguments[0] as t.Node))) F.signs = true;
    // x.constructor、window.Function：存下来、带参数调、.call / .apply / .bind
    if ((k === 'constructor' || k === 'Function') && !w && ctorEscapes(q)) {
      const ok = k === 'constructor' ? ctorUse(q) : null;
      if (ok) codeIf(ok); else code();
    }
    // Object.prototype、x.__proto__ 拿去改、存、传（!!Object.prototype.__defineGetter__ 只看有没有的不算）
    if (!w && ((k === 'prototype' && objectCtor(q, n.object)) || k === '__proto__') && !protoHarmless(q)) {
      if (k === 'prototype' && getterProbe(q.parentPath)) protoUnless.push(() => !F.unknownWrites); else F.protoTouched = true;
    }
    if (k === '__defineGetter__' || k === '__defineSetter__') {
      if (getterProbe(q)) protoUnless.push(() => !F.unknownWrites); else F.protoTouched = true;
    }
    if (k === null) {
      if (t.isNumericLiteral(n.property)) return;
      if (w) { sensitiveWrite(q, n.object, q.get('property') as unknown as NodePath); libWrite(q.get('object') as unknown as NodePath, null); }
      if (!w && ctorEscapes(q)) ctorKeys.push({ q, n: n.property });
      if (isGlobalObj(q, n.object)) {
        if (w || !harmlessRead(q)) keys.push({ q, n: n.property, write: w, fn: w && fnValue(q) });
        // window["ev" + "al"]("…")
        const call = q.parentPath;
        if (call?.isCallExpression() && call.node.callee === n) {
          if (stringish(call.node.arguments[0] as t.Node)) code();
          globalCalls.push({ q, n: n.property });
        }
      } else if (w && sharedObj(q, n.object)) {
        const o = n.object;
        memberKeys.push({ q, n: n.property, root: rootOf(q, o), ...(t.isMemberExpression(o) && memberName(o) === 'style' && !isGlobalObj(q, o.object) ? { style: true } : {}) });
      } else if (w && !numericKey(n.property)) {
        const top = topVarLiteral(q, n.object);
        if (top) later.push(() => { if (replacedName(top)) memberKeys.push({ q, n: n.property, root: '' }); });
        else if (!localObj(q, n.object)) unknownWrite(q, n.object);
      }
      return;
    }
    if (localObj(q, n.object)) {
      // 经典脚本顶层 var 的字面量：同名的全局属性被换过（window.c = console）才算写在别的对象上
      const top = topVarLiteral(q, n.object);
      if (top) later.push(() => { if (replacedName(top)) { if (w) F.written.add(k); else if (!harmlessRead(q)) F.read.add(k); } });
      return;
    }
    // var qs = window.qs || {}; qs.stringify = …：页面上别的脚本放的对象（或者新建的空对象）。那个全局名字被本脚本换过、是靠得住的库，才算写在它们上
    const N = foreignOf(q, n.object);
    if (N !== null) {
      later.push(() => { if (F.unknownWrites || LIB_ROOTS.has(N) || replacedName(N)) { if (w) F.written.add(k); else if (!harmlessRead(q)) F.read.add(k); } });
      return;
    }
    if (w) {
      F.written.add(k);
      libWrite(q.get('object') as unknown as NodePath, k);
    } else if (!harmlessRead(q)) F.read.add(k);
  };
  const call = (q: NodePath<t.CallExpression | t.NewExpression>): void => {
    const c = q.node.callee;
    const args = q.node.arguments as t.Node[];
    // 直接调用的 eval：名字叫 eval 的就算（var eval = window.eval 以后 eval("…") 也是直接调用，改得了这个函数里的变量）
    if (q.isCallExpression() && t.isIdentifier(c, { name: 'eval' })) F.dynamic = true;
    if (t.isImport(c)) open = true;
    const name = t.isIdentifier(c) ? (unbound(q, c.name) ? c.name : null) : t.isMemberExpression(c) ? memberName(c) : null;
    if (name === 'Function') code();
    if ((name === 'setTimeout' || name === 'setInterval' || name === 'execScript' || name === 'constructor') && stringish(args[0])) code();
    const m = t.isMemberExpression(c) ? memberName(c) : null;
    if (!m) return;
    const a0 = args[0];
    // 往 script 元素里写代码、document.write 写跑得了代码的 HTML：改写迹象（2026-12-09 收窄，见 scriptEl、inertHtml）。
    // 标签写死不是 script 的不算；标签求得出是 script（"scr" + "ipt"）、求不出的照旧算；createElementNS 只认 XHTML 的
    if ((m === 'createElement' || m === 'createElementNS') && args.length >= 1) {
      const ns = m === 'createElementNS';
      const tag = args[ns ? 1 : 0];
      if (!t.isStringLiteral(tag)) { const v = strOf(q.get(`arguments.${ns ? 1 : 0}`) as unknown as NodePath); if (v === null || v.toLowerCase() === 'script') F.signs = true; }
      else if (tag.value.toLowerCase() === 'script') {
        const ok = args.length === (ns ? 2 : 1) && (!ns || strOf(q.get('arguments.0') as unknown as NodePath) === XHTML_NS) && scriptEl(q);
        if (!ok) F.signs = true;
      }
    }
    if ((m === 'write' || m === 'writeln') && t.isMemberExpression(c) && (t.isIdentifier(c.object, { name: 'document' }) || (t.isMemberExpression(c.object) && memberName(c.object) === 'document'))) {
      if (!args.every((_, i) => safeHtml(q.get(`arguments.${i}`) as unknown as NodePath))) F.signs = true;
    }
    // Object.getPrototypeOf(…)、Reflect.getPrototypeOf(…)：拿到原型去改、存、传
    if (m === 'getPrototypeOf' && !protoHarmless(q)) {
      const ok = protoLoop(q);
      if (ok) protoUnless.push(ok); else F.protoTouched = true;
    }
    // Object.getOwnPropertyDescriptor(Object, "prototype").value、Reflect.get(Object, "prototype")、Object.getOwnPropertyDescriptors(Object)：拿到的就是 Object.prototype
    if (a0 && objectCtor(q, a0)) {
      const protoKey = args.length >= 2 && (!t.isStringLiteral(args[1]) || args[1].value === 'prototype');
      if (((m === 'getOwnPropertyDescriptor' && protoKey) || m === 'getOwnPropertyDescriptors') && !inertUse(q)) F.protoTouched = true;
      if (m === 'get' && protoKey && !protoHarmless(q)) F.protoTouched = true;
    }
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
      if (t.isStringLiteral(args[1])) {
        const k = args[1].value;
        if (!localObj(q, a0)) F.read.add(k);
        else { const top = topVarLiteral(q, a0); if (top) later.push(() => { if (replacedName(top)) F.read.add(k); }); }
      } else if (isGlobalObj(q, a0)) keys.push({ q, n: args[1], write: false });
      return;
    }
    if (/^(values|entries|getOwnPropertyDescriptors)$/.test(m) && a0 && isGlobalObj(q, a0)) { F.readPrefixes.push(''); return; }
    // Object.defineProperty(x, "X", …)、Reflect.set(x, "X", …)、Object.assign(x, { X })、$.extend(x, { X })
    if (!/^(defineProperty|defineProperties|set|assign|extend|merge)$/.test(m) || args.length < 2 || (m === 'set' && args.length < 3)) return;
    if (printTarget(q, a0)) F.printReplaced = true;
    const global = isGlobalObj(q, a0);
    libWrite((q.get('arguments') as unknown as NodePath[])[0], null);
    const effects = (global: boolean, shared: boolean, root: string): void => {
      const unknownKey = (): void => {
        if (global) wp(''); else if (shared) F.memberPrefixes.push({ root, prefix: '' }); else unknownWrite(q, a0);
      };
      const named = (k: string): void => {
        F.written.add(k);
        libWrite((q.get('arguments') as unknown as NodePath[])[0], k);
      };
      if (m === 'defineProperty' || m === 'set') {
        sensitiveWrite(q, a0, (q.get('arguments') as unknown as NodePath[])[1]);
        if (t.isStringLiteral(args[1])) named(args[1].value);
        else if (global) keys.push({ q, n: args[1], write: true });
        else if (shared) memberKeys.push({ q, n: args[1], root });
        else if (!numericKey(args[1])) unknownWrite(q, a0);
        return;
      }
      for (const a of args.slice(1)) {
        if (!t.isObjectExpression(a)) { unknownKey(); continue; }
        for (const x of a.properties) {
          const k = t.isSpreadElement(x) ? null : t.isStringLiteral(x.key) ? x.key.value : !x.computed && t.isIdentifier(x.key) ? x.key.name : null;
          if (k === null && !t.isSpreadElement(x) && x.computed) {
            const kp = (q.get('arguments') as unknown as NodePath[]).flatMap((ap) => (ap.isObjectExpression() ? (ap.get('properties') as unknown as NodePath[]) : [])).find((pp) => pp.node === x);
            sensitiveWrite(q, a0, kp?.get('key') as unknown as NodePath | undefined);
          }
          if (k !== null) named(k); else unknownKey();
        }
      }
    };
    if (!global && localObj(q, a0)) {
      // 经典脚本顶层 var 的字面量：同名的全局属性被换过才算写在别的对象上（当成不知道是谁的共用对象）
      const top = topVarLiteral(q, a0);
      if (top) later.push(() => { if (replacedName(top)) effects(false, true, ''); });
      return;
    }
    const shared = !global && sharedObj(q, a0);
    effects(global, shared, shared ? rootOf(q, a0) : '');
  };
  /** 对象字面量、类成员的键名：叫 style、toString 的记下来 */
  const keyed = (q: NodePath): void => {
    const k = literalKey(q.node);
    // 封闭脚本：键名不在 CLOSED_DENY_NAMES 里（类的 constructor 方法除外）；解构里算出来的键同成员名
    if (!open && k !== null && CLOSED_DENY_NAMES.has(k) && !(t.isClassMethod(q.node) && q.node.kind === 'constructor')) open = true;
    if (!open && q.isObjectProperty() && q.node.computed && q.parentPath?.isObjectPattern()) {
      const key = strOf(q.get('key') as unknown as NodePath);
      if (key === null ? !numKey(q.get('key') as unknown as NodePath) : CLOSED_DENY_NAMES.has(key)) open = true;
    }
    if (k === 'style') styleKey = true;
    if (k === 'toString') toStringKey = true;
  };
  prog.traverse({
    WithStatement() { F.dynamic = true; },
    CallExpression: call,
    NewExpression: call,
    MetaProperty(q: NodePath<t.MetaProperty>) {
      if (q.node.meta.name === 'new' && q.node.property.name === 'target') newTarget = true;
      // import.meta 只许读一个写死名字的成员（import.meta.url）
      if (q.node.meta.name === 'import' && !(q.parentPath?.isMemberExpression() && q.parentPath.node.object === q.node && !q.parentPath.node.computed && !written(q.parentPath))) open = true;
    },
    ImportExpression() { open = true; },
    StringLiteral(q: NodePath<t.StringLiteral>) { if (!open && CLOSED_DENY_NAMES.has(q.node.value)) open = true; },
    TemplateLiteral(q: NodePath<t.TemplateLiteral>) { if (!open && q.node.quasis.some((x) => CLOSED_DENY_NAMES.has(x.value.cooked ?? ''))) open = true; },
    // 封闭脚本：this 只在严格模式的函数里（类里面、"use strict"、模块），或者 ES 模块顶层
    ThisExpression(q: NodePath<t.ThisExpression>) {
      if (open) return;
      const fn = q.findParent((x) => (x.isFunction() && !x.isArrowFunctionExpression()) || x.isClassProperty() || x.isClassPrivateProperty() || x.isStaticBlock() || x.isClassAccessorProperty());
      if (fn ? !q.isInStrictMode() : !F.module) open = true;
    },
    ObjectProperty: keyed,
    ObjectMethod: keyed,
    ClassMethod: keyed,
    ClassProperty: keyed,
    Identifier(q: NodePath<t.Identifier>) {
      const name = q.node.name;
      if (!open && (q.isReferencedIdentifier() || written(q)) && unbound(q, name) && !closedGlobal(q, name)) open = true;
      if ((name !== 'eval' && name !== 'Function' && name !== 'Proxy' && !TIMERS.has(name) && !PRINT.has(name)) || !q.isReferencedIdentifier() || !unbound(q, name)) return;
      if (name === 'Proxy') proxy = true;
      if (PRINT.has(name)) {
        const up = q.parentPath;
        if (!((up?.isMemberExpression() || up?.isOptionalMemberExpression()) && up.node.object === q.node) && !inertUse(q)) printEscape = true;
        return;
      }
      // setTimeout(code)、setTimeout`…`、setTimeout.call(…)：第一个参数不一定是函数
      if (TIMERS.has(name)) {
        const up = q.parentPath;
        if (!(callOf(up, q.node) && fnArg(q, (up!.node as t.CallExpression).arguments[0] as t.Node))) F.signs = true;
        return;
      }
      if (name !== 'eval' && name !== 'Function') return;
      // 不是直接调用的 eval：var e = eval、(0, eval)(…)、[eval][0](…)。(0, eval)("1") 这种跑的是看得见、只有字面量的代码，什么也改不了，不算
      if (name === 'eval') {
        const up = q.parentPath;
        if (!(up?.isCallExpression() && up.node.callee === q.node) && !inertIndirectEval(q)) code();
        return;
      }
      // Function 拿去用了：var F = Function、Reflect.construct(Function, …)、Function.call(…)（Vue 组件 props 的类型不算）
      if (ctorEscapes(q)) {
        const ok = propsType(q);
        if (ok) codeIf(ok); else code();
      }
    },
    AssignmentExpression(q: NodePath<t.AssignmentExpression>) {
      if (printTarget(q, q.node.left)) F.printReplaced = true;
      // 给没声明的名字赋值（Object = …、Uint8Array = …）：写的是全局对象上的同名属性。换的是 unescape 这类内置函数的，是改写迹象
      if (t.isIdentifier(q.node.left) && unbound(q, q.node.left.name)) {
        F.written.add(q.node.left.name);
        if (GLOBAL_FNS.has(q.node.left.name)) F.libReplaced = true;
      }
    },
    MemberExpression: member,
    OptionalMemberExpression: member,
  } as any);
  // 名字可能是 constructor / Function / eval 的 x[k]（一点不知道的只算带参数的调用）
  for (const k of ctorKeys) {
    const pre = keyPrefix(k.q, k.n, F);
    if (!CODE_RUNNERS.some((r) => r.startsWith(pre)) || !ctorEscapes(k.q, pre === '')) continue;
    // 名字只能是写死的几个之一、又都不是 constructor / Function / eval（el[on ? "addEventListener" : "removeEventListener"](…)）
    const names = condNames(k.n);
    const obj = k.q.isMemberExpression() ? k.q.node.object : null;
    if (names && !names.some((x) => CODE_RUNNERS.includes(x))) codeIf(() => !names.some(nameWritten) && !F.unknownWrites);
    // console[level](…)：console 没被换过、原型没动过，名字是哪个都拿不到 Function / eval
    else if (t.isIdentifier(obj, { name: 'console' }) && unbound(k.q, 'console')) {
      codeIf(() => !F.printReplaced && !replacedName('console') && !F.protoTouched && !setProto && !F.written.has('__proto__')
        && !CODE_RUNNERS.some((r) => replacedMember(F, 'console', r)) && !F.unknownWrites);
    } else code();
  }
  for (const k of keys) {
    const pre = keyPrefix(k.q, k.n, F);
    if (k.write) wp(pre, k.fn); else F.readPrefixes.push(pre);
  }
  for (const g of globalCalls) {
    const pre = keyPrefix(g.q, g.n, F);
    if ([...CODE_RUNNERS, ...TIMERS].some((r) => r.startsWith(pre))) F.signs = true;
  }
  for (const f of later) f();
  const styles: typeof memberKeys = [];
  for (const k of memberKeys) if (k.style) styles.push(k); else F.memberPrefixes.push({ root: k.root, prefix: keyPrefix(k.q, k.n, F) });
  // el.style[k] = v（css(el, k, v) 这种）：写的是元素的样式。叫 style 的成员没被别的东西占着才算
  const styleOk = !nameWritten('style') && !prog.scope.hasOwnBinding('style') && !styleKey && !proxy && !F.unknownWrites;
  for (const k of styles) if (!styleOk) F.memberPrefixes.push({ root: k.root, prefix: keyPrefix(k.q, k.n, F) });
  if ([...PRINT].some((r) => F.written.has(r) || hits(r, F.plainWritePrefixes)) || (printEscape && F.unknownWrites)) F.printReplaced = true;
  if ([...PRINT].some((r) => hits(r, F.writePrefixes))) F.printFn = true;
  if (protoUnless.some((ok) => !ok())) F.protoTouched = true;
  if (codeUnless.some((ok) => !ok())) F.globalCode = true;
  // 换掉了库方法、内置函数（CryptoJS.enc.Utf8.parse = …、unescape = …、window["unes" + "cape"] = …）。名字一点不知道的（JSONP 的 window[cb] = function…）不算
  // 写在全局对象上的只认全局内置函数名；别的共用对象上算出来的键，模块自己的 exports、module 不算
  if (libWrites.some((x) => x.root !== '' && !replacedName(x.root) && !prog.scope.hasOwnBinding(x.root))
    || [...GLOBAL_FNS].some((x) => F.writePrefixes.some((pre) => pre !== '' && x.startsWith(pre)))
    || [...LIB_FNS].some((x) => F.memberPrefixes.some((m) => m.root !== '' && m.root !== 'exports' && m.root !== 'module' && !replacedName(m.root) && x.startsWith(m.prefix)))) F.libReplaced = true;
  for (const f of afterAll) f();
  if (F.globalCodeRaw || F.dynamic || aliasWrite) F.signs = true;
  F.closed = !open && !F.signs && !F.dynamic && !F.globalCodeRaw && !F.protoTouched && !setProto && !F.libReplaced;
  programFacts.set(prog.node, F);
  return F;
}
/** k 只能是写死的几个字符串之一（on ? "addEventListener" : "removeEventListener"，可以套）：这几个名字；别的 null */
function condNames(n: t.Node): string[] | null {
  if (t.isStringLiteral(n)) return [n.value];
  if (!t.isConditionalExpression(n)) return null;
  const a = condNames(n.consequent), b = condNames(n.alternate);
  return a && b ? [...a, ...b] : null;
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
  if (primitiveValue(b) ? facts.globalCodeRaw : facts.globalCode) return true;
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
    if (decl.node.kind !== 'const' && (primitiveValue(b) ? facts.globalCodeRaw : facts.globalCode)) return false;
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
    v = !exposedObject(b) && b.referencePaths.every((r) => cryptoRead(r, b));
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
  if (m === null || facts.printReplaced) return false;
  // window[k] = function(){…}（k 不知道）：console / JSON 可能成了这个函数，它的 X 是 Function.prototype、Object.prototype 上的——那里没装过同名的才算
  const fnOk = facts.printFn && !replacedMember(facts, 'Function', m, true) && !facts.protoTouched && !facts.unknownWrites;
  if ((facts.printFn && !fnOk) || replacedMember(facts, c.object.name, m, fnOk)) return false;
  if (c.object.name === 'console') return true;
  return c.object.name === 'JSON' && m === 'stringify' && pp.node.arguments.length === 1 && !facts.protoTouched && !facts.written.has('toJSON');
}
/** 成员链最前面的变量名（CryptoJS.enc.Hex.stringify 是 CryptoJS），不是变量的 '' */
function chainRoot(n: t.Node): string {
  while (t.isMemberExpression(n)) n = n.object;
  return t.isIdentifier(n) ? n.name : '';
}
/**
 * X.enc.Hex.stringify 的链头：没声明的全局变量照原样；只赋值一次、初值是全局变量的本地别名（var r = CryptoJS）换成那个全局变量；
 * 初值是对象字面量的（var r = { enc: { Hex: { stringify: … } } }）是自己写的，null；别的不知道，''
 */
function aliasRoot(q: NodePath, name: string): string | null {
  if (name === '') return '';
  const b = q.scope.getBinding(name);
  if (!b) return name;
  if (!b.constant || !b.path.isVariableDeclarator()) return '';
  const init = b.path.node.init;
  if (t.isObjectExpression(init)) return null;
  return t.isIdentifier(init) && !b.path.scope.hasBinding(init.name, { noGlobals: true }) ? init.name : '';
}
/** r 是变量 b 的一处引用：只是读（b 不传的，按 ec47d5d 看） */
function cryptoRead(r: NodePath, b?: Binding): boolean {
  const pp = r.parentPath;
  if (!pp) return false;
  if ((pp.isCallExpression() || pp.isNewExpression()) && (pp.node.arguments as t.Node[]).includes(r.node)) {
    if (pp.isCallExpression() && (cryptoCall(pp.node) || printCall(pp))) return true;
    const c = pp.node.callee;
    if (/(^|\.)Uint8Array(\.from)?$/.test(show(c as t.Node)) && pp.node.arguments.length === 1) return true;
    // X.enc.Hex.stringify(x)：本脚本换过这个方法的（CryptoJS.enc.Hex.stringify = …）不算
    if (!(pp.isCallExpression() && t.isMemberExpression(c) && memberName(c) === 'stringify' && t.isMemberExpression(c.object) && ENCODERS.has(memberName(c.object) ?? ''))) return false;
    const F = factsOf(pp);
    const name = chainRoot(c);
    const root = aliasRoot(pp, name);
    if (root === null) return false;
    // 顶层变量里放的对象（IV 已经标「可能」）：链头被写过不算数（同一个文件里的 crypto-js 自己写 root.CryptoJS = …）
    if (b && topLabel(b)?.why) return !F.written.has('stringify') && !F.memberPrefixes.some((m) => (m.root === '' || root === '' || m.root === root) && 'stringify'.startsWith(m.prefix));
    if (replacedMember(F, root, 'stringify')) return false;
    // 经别名换了链头才认的：不认得的对象上有算出来的名字的写，就照 ec47d5d 不认
    return root === name || !replacedMember(F, name, 'stringify') || !F.unknownWrites;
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
 * 经典脚本顶层 const 放字符串、数字的标不标「可能」。2026-12-09 用户定：标「定了」（const 的绑定改不了，别的脚本重新声明会 SyntaxError、赋值会 TypeError）。
 * 脚本里有改写迹象的照样不给值：看不见的那段代码改不了 const，可它能把用这个 IV 的函数、库换掉
 */
const CONST_PRIM_MAYBE = false;
/** (d) 的原因 */
const TOP_OBJ_PAGE = '写在经典脚本顶层的对象，页面上别的代码能改';
const TOP_PRIM_PAGE = '写在经典脚本顶层的变量里，页面上别的代码能把它整个换掉';
const TOP_CONST_PAGE = '写在经典脚本顶层，页面上别的代码读得到它所在的作用域';
const TOP_OBJ_MODULE = '写在模块顶层的对象，只建一次、一直留着，拿到它的代码都能改';
const TOP_OPEN = '脚本碰得到页面（全局对象、document、别的库、算不出名字的成员……），经它们跑的看不见的代码可能换掉用这个 IV 的函数';
/**
 * 求值时跨过的顶层变量（constInit、memberValue 记；declaredOptions 看 iv 的那份和选项对象的那份）：why 是标「可能」的原因（空的不标，定了）；
 * prim 是经典脚本顶层放的字符串、数字（var / let，还有不标「可能」的 const），脚本里有改写迹象就不给值
 */
type TopMark = { why: string; prim: boolean };
const pageSteps = new WeakMap<string[], TopMark>();
const markSteps = (steps: string[], m: TopMark | null): void => {
  if (!m) return;
  const had = pageSteps.get(steps);
  pageSteps.set(steps, had ? { why: had.why || m.why, prim: had.prim || m.prim } : m);
};
/** 只赋值一次的变量的初值（经 var a = b 转手的看最后那个）是字符串、数字这种原始值 */
function primitiveValue(b: Binding): boolean {
  if (!b.path.isVariableDeclarator()) return false;
  let n: t.Node | null | undefined = b.path.node.init;
  let sc = b.path.scope;
  for (let i = 0; i < 6 && t.isIdentifier(n); i++) {
    const x = sc.getBinding(n.name);
    if (!x?.path.isVariableDeclarator()) return false;
    sc = x.path.scope;
    n = x.path.node.init;
  }
  return !!n && primitiveInit(n);
}
const requireCall = (n: t.Node | null | undefined): boolean => t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'require' }) && n.arguments.length === 1 && t.isStringLiteral(n.arguments[0]);
const cjsAt = new WeakMap<t.Node, number>();
/**
 * CommonJS 模块（2026-12-08 用户定）：这个声明之前，顶层（不在 if、try、&&、?: 里）有 require("…") 单独成句或者当变量的初值，require 没声明。
 * 当经典脚本跑、页面上没有全局 require 时那一句就抛错，后面的顶层赋值都不执行：写明的值用得上，就是包在打包器、Node 的函数里跑的。
 * 脚本自己放过全局的 require（require = …、x.require = …、window["req" + "uire"]、defineProperty(x, "require", …)）、
 * 不认得的对象上有算出来的名字的写、跑字符串代码、直接 eval / with 的不算。module.exports = … 单独出现不算（UMD 在浏览器里是经典脚本）
 */
function cjsBefore(prog: NodePath<t.Program>, decl: t.Node): boolean {
  let at = cjsAt.get(prog.node);
  if (at === undefined) {
    at = -1;
    const F = factsOf(prog);
    if (!prog.scope.hasBinding('require', { noGlobals: true }) && !F.dynamic && !F.globalCodeRaw && !F.unknownWrites && !F.signs && !F.written.has('require') && !hits('require', F.writePrefixes)) {
      at = prog.node.body.findIndex((x) => (t.isExpressionStatement(x) && requireCall(x.expression)) || (t.isVariableDeclaration(x) && x.declarations.some((d) => requireCall(d.init))));
    }
    cjsAt.set(prog.node, at);
  }
  return at >= 0 && at < prog.node.body.indexOf(decl as t.Statement);
}
/**
 * 2026-12-08 用户定的 (d)，两个轴：
 * - 模块（ES 模块，或者 cjsBefore 认出的 CommonJS）：顶层变量放对象的标「可能」，放字符串、数字的标定了；
 * - 经典脚本：顶层的 var / let 都标「可能」（放字符串、数字的，脚本里有改写迹象就不给值）；const 放对象的标「可能」，放原始值的看 CONST_PRIM_MAYBE
 *   （2026-12-09 起不标「可能」，有改写迹象照样不给值）。
 * - 2026-12-09 用户选 (b)：模块、经典脚本 const 放的原始值，脚本不封闭（ProgramFacts.closed）的也标「可能」。
 * 函数里的变量每次调用新建，不算
 */
function topLabel(b: Binding): TopMark | null {
  const decl = b.path.parentPath;
  const prog = decl?.parentPath;
  if (!decl?.isVariableDeclaration() || !prog?.isProgram() || !b.path.isVariableDeclarator()) return null;
  const prim = primitiveValue(b);
  // 2026-12-09 用户选 (b)：模块顶层、经典脚本顶层 const 放的原始值，脚本封闭（ProgramFacts.closed）才定了，不封闭的标「可能」
  const closed = factsOf(b.path).closed;
  if (prog.node.sourceType === 'module' || cjsBefore(prog, decl.node)) return !prim ? { why: TOP_OBJ_MODULE, prim: false } : closed ? null : { why: TOP_OPEN, prim: false };
  if (!prim) return { why: TOP_OBJ_PAGE, prim: false };
  if (decl.node.kind !== 'const') return { why: TOP_PRIM_PAGE, prim: true };
  if (CONST_PRIM_MAYBE) return { why: TOP_CONST_PAGE, prim: false };
  // 有改写迹象的照样不给值（prim: true）
  return closed ? { why: '', prim: true } : { why: TOP_OPEN, prim: true };
}

/**
 * 沿着只赋值一次的变量（stableBinding）找到写死的初值；每跨一次在 steps 里记一笔。不是变量的原样返回；追不下去返回 null。
 * ro：初值是对象时还要它只被读过（onlyReadByCrypto）。编码器、mode 这类库里的对象不用（ro = false）。
 * 跨过经典脚本顶层的 var / let 时把 steps 记进 pageSteps
 */
function constInit(p: NodePath, steps: string[], ro = true): NodePath | null {
  let cur = p;
  for (let i = 0; i < 6 && cur.isIdentifier(); i++) {
    const b = cur.scope.getBinding(cur.node.name);
    if (!b || !stableBinding(b, cur)) return null;
    markSteps(steps, topLabel(b));
    const init = b.path.get('init') as unknown as NodePath;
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
    cur = cur.get('object') as unknown as NodePath;
  }
  if (!cur.isIdentifier()) return null;
  const b = cur.scope.getBinding(cur.node.name);
  const lit = b && stableBinding(b, cur) ? literalOf(b) : null;
  // Object.freeze 过的：自己的成员谁也改不了（套在里面的对象没冻上，要照常看）
  if (!lit || !((names.length === 1 && lit.frozen) || memberReadOnly(b!))) return null;
  // 顶层变量里放的对象：别的代码能改它
  markSteps(steps, topLabel(b!));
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
  const init = b.path.get('init') as unknown as NodePath;
  if (init.isObjectExpression()) return { obj: init, frozen: false };
  if (!init.isCallExpression() || init.node.arguments.length !== 1) return null;
  const c = init.node.callee;
  const a = init.get('arguments.0') as unknown as NodePath;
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
    const l = constAtom(q.get('left') as unknown as NodePath, steps, depth + 1);
    if (l === null) return null;
    const r = constAtom(q.get('right') as unknown as NodePath, steps, depth + 1);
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

/**
 * 写成了自己的对象字面量（var enc = { Utf8: { parse: … } }）：不是加密库的编码器。
 * 库对象、编码器存在顶层变量里（var CryptoJS = require("crypto-js")、var r = CryptoJS）不是 IV 的值，不标「可能」（2026-12-08 用户的表只看 IV 的值）
 */
function ownObject(p: NodePath, _steps: string[]): boolean {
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
  const ep = constInit(q.get('callee.object') as unknown as NodePath, steps, false);
  if (!ep?.isMemberExpression()) return null;
  const enc = memberName(ep.node);
  if (!enc || !ENCODERS.has(enc)) return null;
  const encObj = constInit(ep.get('object') as unknown as NodePath, steps, false);
  if (!encObj?.isMemberExpression() || memberName(encObj.node) !== 'enc' || ownObject(encObj.get('object') as unknown as NodePath, steps)) return null;
  const s = constString(q.get('arguments.0') as unknown as NodePath, steps);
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
    const a = constInit(q.get('arguments.0') as unknown as NodePath, steps);
    const b = a && a.isArrayExpression() ? byteArray(a.node) : null;
    return b ? { bytes: b } : null;
  }
  if (t.isCallExpression(n) && t.isMemberExpression(n.callee) && memberName(n.callee) === 'encode' && t.isNewExpression(n.callee.object)
    && t.isIdentifier(n.callee.object.callee, { name: 'TextEncoder' }) && n.arguments.length === 1) {
    const s = constString(q.get('arguments.0') as unknown as NodePath, steps);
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
  const ps = o.get('properties') as unknown as NodePath[];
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
    if (k === name) return x.get('value') as unknown as NodePath;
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
  const args = p.get('arguments') as unknown as NodePath[];
  const key = keyValue(lib.lib, lib.lib === 'WebCrypto' ? undefined : args[1]);
  if (key === 'passphrase') return undefined;
  const out: DeclaredOptions = { call: show(p.node.callee as t.Node), lib: lib.lib, ...(lib.alg ? { alg: lib.alg } : {}), ...(key ? { key } : {}) };
  const optArg = lib.lib === 'WebCrypto' ? args[0] : args[2];
  // 没有选项：CryptoJS 是 CBC（没有 iv 会抛错），sm-crypto 是 ECB
  if (!optArg?.node) return { ...out, mode: lib.lib === 'sm-crypto' ? 'ECB' : 'CBC' };
  // 选项对象本身经过经典脚本顶层的 var / let（var opts = { iv: … }）：别的脚本能改 opts.iv
  const optSteps: string[] = [];
  const o = constInit(optArg, optSteps);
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
  const m1 = pageSteps.get(steps), m2 = pageSteps.get(optSteps);
  const mark = m1 ?? m2;
  const why = m1?.why || m2?.why;
  const facts = factsOf(p);
  // 换掉了库方法、内置函数：哪种 IV 都可能被改出别的值；经典脚本顶层放的字符串、数字（var / let / const），脚本里有改写迹象：不给值。
  // 已知局限（2026-12-09 用户定，P2，既有问题、不是这一轮带进来的）：函数里的局部 IV 不看改写迹象。看不见的代码（字符串代码、往 script 元素里写的代码）
  // 换掉 encrypt 或库函数时，这里照样给值、标定了，值可能是错的（5d 的对抗里函数内局部两行 96 例，ef510a0 上一样）
  if (facts.libReplaced || (mark?.prim && facts.signs)) return { ...out, iv: null };
  out.iv = { bytes, ...(r.text !== undefined ? { text: r.text } : {}), steps: ivP.isIdentifier() ? steps : [show(ivP.node), ...steps], at: ivP.node.start ?? p.node.start!,
    ...(why ? { maybe: why } : {}) };
  return out;
}

/**
 * 调用里写明的 iv → 来源（declared：写它的那处调用的算法、模式、密钥，和同一个脚本里 iv 求不出来的调用）。
 * cipher-search 只在这把密钥就是那处调用的密钥、用到这把密钥的调用写明的 iv 都求出来了时，才把它当成这段密文的 IV
 */
export function declaredSources(sites: DecryptSite[]): SecretSource[] {
  const facts = (d: DeclaredOptions): Omit<DeclaredCall, 'call' | 'open'> => ({ ...(d.alg ? { alg: d.alg } : {}), ...(d.mode ? { mode: d.mode } : {}), ...(d.key ? { key: d.key } : {}) });
  const found: { s: DecryptSite; d: DeclaredOptions; iv: DeclaredIv; maybe?: string }[] = [];
  const seen = new Map<string, (typeof found)[number]>();
  for (const s of sites) {
    const d = s.declared;
    if (!d?.iv) continue;
    const k = JSON.stringify([d.iv.bytes, d.alg, d.mode, d.key]);
    const had = seen.get(k);
    // 同样的 iv、算法、模式、密钥写了几处：有一处是 (d) 的，这个 iv 就只是可能
    if (had) { had.maybe ??= d.iv.maybe; continue; }
    const f = { s, d, iv: d.iv, ...(d.iv.maybe ? { maybe: d.iv.maybe } : {}) };
    seen.set(k, f);
    found.push(f);
  }
  if (!found.length) return [];
  const unknown = sites.filter((s) => s.declared?.iv === null).map((s) => facts(s.declared!));
  // 太多、带不完的：当成有一处什么都不知道的调用（写明的哪个都不能说就是这段密文的 IV）
  const open: DeclaredCall['open'] = unknown.length > 64 || found.length > 32 ? [{}] : unknown;
  return found.slice(0, 32).map(({ s, d, iv, maybe }) => ({
    from: (s.kind === 'encrypt' ? '加密' : '解密') + '调用 ' + d.call + ' 写明的 iv：' + iv.steps.join('；'),
    bytes: iv.bytes, ...(iv.text !== undefined ? { text: iv.text } : {}), near: true, at: iv.at,
    declared: { call: d.call, ...facts(d), open }, ...(maybe ? { maybe } : {}),
  }));
}
