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
import type { SecretSource } from './cipher-search.js';
import { utf8Bytes, hexBytes, base64Bytes, type CipherMode, type Padding } from './algo-kit.js';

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
  /** 调用里写明的 iv、mode、padding（静态求得出来的才有，见 declaredOptions） */
  declared?: DeclaredOptions;
}

/** 调用里写明的一个 iv：求出来的字节，和从写法一路追到写死的值的每一步（显示用） */
export interface DeclaredIv {
  bytes: number[];
  /** 写成的字符串（Utf8 / Hex / Base64.parse 的参数、直接写的字符串）：导出代码照原样写回去 */
  text?: string;
  /** iv = CryptoJS.enc.Utf8.parse(SECRET_ID)；SECRET_ID = "…" */
  steps: string[];
  /** iv 的值在原文里的位置 */
  at: number;
}

/**
 * 2026-12-07 用户报告（离线，只给实现和一段密文）：加密调用写明了 {iv: CryptoJS.enc.Utf8.parse(…), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7}，
 * 面板却把 IV 和一堆字面量一起当候选试，明文不是 JSON、别的候选也读得通，结论写成「IV：没找到」。
 * 这里把调用参数里的选项对象（有 iv / mode / padding 的那个）静态求出来：只认写死的——字面量、只赋值一次的变量、它们用 + 拼起来的，
 * 和 X.enc.Utf8 / Hex / Base64 / Latin1.parse(…)、字节数组。求不出来的不给（cipher-search 照旧当候选试）。
 */
export interface DeclaredOptions {
  /** 调用的写法（CryptoJS.AES.encrypt） */
  call: string;
  /** 一个写成字符串的 iv 可能有两种读法（十六进制、UTF-8），都给 */
  ivs: DeclaredIv[];
  mode?: CipherMode | 'GCM';
  padding?: Padding;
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

// ── 调用里写明的 iv、mode、padding（DeclaredOptions）──

/** 编码器的 parse：X.enc.Utf8.parse(s) 等。名字是 CryptoJS 的写法，打包改名后末尾的这两段照旧 */
const ENCODERS = new Set(['Utf8', 'Hex', 'Base64', 'Base64url', 'Latin1']);
const MODES: Record<string, CipherMode | 'GCM'> = { CBC: 'CBC', ECB: 'ECB', CTR: 'CTR', CTRGLADMAN: 'CTR', CFB: 'CFB', OFB: 'OFB', GCM: 'GCM' };
const IV_LENS = new Set([8, 12, 16]);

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
 * 这处引用会不会改到变量指着的对象：通过它给成员赋值、删成员、调它（或它的成员）上的方法（iv.concat(…)、arr.fill(…)），
 * 或者把它当 Object.assign / Object.defineProperty 的第一个参数
 */
function writesThrough(r: NodePath): boolean {
  const pp = r.parentPath;
  if (pp?.isCallExpression() && pp.node.arguments[0] === r.node && /(^|\.)(assign|defineProperty|defineProperties|setPrototypeOf)$/.test(show(pp.node.callee as t.Node))) return true;
  let cur: NodePath = r;
  while (cur.parentPath?.isMemberExpression() && cur.parentPath.node.object === cur.node) cur = cur.parentPath;
  if (cur === r) return false;
  const up = cur.parentPath;
  return !!up && ((up.isAssignmentExpression() && up.node.left === cur.node) || up.isUpdateExpression() || (up.isUnaryExpression() && up.node.operator === 'delete')
    || ((up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === cur.node && t.isMemberExpression(cur.node) && MUTATORS.has(memberName(cur.node) ?? '')));
}
/** 会改自己的方法：WordArray 的 concat、clamp，数组、类型化数组的这些 */
const MUTATORS = new Set(['concat', 'clamp', 'set', 'fill', 'push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'sort', 'copyWithin']);

/**
 * 沿着只赋值一次的变量（const，或者声明后再没改过的 var / let；不是解构、不是参数）找到写死的初值；每跨一次在 steps 里记一笔。
 * 不是变量的原样返回；追不下去返回 null
 */
function constInit(p: NodePath, steps: string[]): NodePath | null {
  let cur = p;
  for (let i = 0; i < 6 && cur.isIdentifier(); i++) {
    const b = cur.scope.getBinding(cur.node.name);
    if (!b || !b.constant || !b.path.isVariableDeclarator() || !t.isIdentifier(b.path.node.id)) return null;
    const init = b.path.get('init') as NodePath;
    if (!init.node) return null;
    // 变量没再赋值，可它指着的对象可能被改过：opts.iv = …、Object.assign(opts, …)、iv.concat(…)（WordArray 的 concat 改的是自己）——写明的就不算数
    if (!t.isStringLiteral(init.node) && !t.isNumericLiteral(init.node) && !t.isTemplateLiteral(init.node) && !t.isBinaryExpression(init.node) && b.referencePaths.some(writesThrough)) return null;
    steps.push(cur.node.name + ' = ' + show(init.node));
    cur = init;
  }
  return cur.isIdentifier() ? null : cur;
}

/** 写死的字符串：字面量、没有插值的模板、只赋值一次的变量、用 + 拼起来的（数字只在和字符串相加时算） */
function constString(p: NodePath, steps: string[], depth = 0): string | null {
  const v = constAtom(p, steps, depth);
  return typeof v === 'string' ? v : null;
}
function constAtom(p: NodePath, steps: string[], depth: number): string | number | null {
  if (depth > 8) return null;
  const q = constInit(p, steps);
  if (!q) return null;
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

/** 一种读法：字节，和写成的字符串（Utf8 / Hex / Base64.parse 的参数、直接写的字符串；导出代码照原样写回去用） */
type IvReading = { bytes: number[]; text?: string };

/** 写成 iv 的那个表达式 → 字节（可能不止一种读法）。认不得的返回空 */
function constIvBytes(p: NodePath, steps: string[]): IvReading[] {
  const q = constInit(p, steps);
  if (!q) return [];
  const n = q.node;
  // X.enc.Utf8.parse("…")、Hex / Base64 / Latin1.parse(…)；编码器也可以先存在变量里（var U = X.enc.Utf8; U.parse(…)）
  if (t.isCallExpression(n) && t.isMemberExpression(n.callee) && memberName(n.callee) === 'parse' && n.arguments.length >= 1) {
    const ep = constInit(q.get('callee.object') as NodePath, steps);
    const enc = ep && ep.isMemberExpression() ? memberName(ep.node) : null;
    if (!enc || !ENCODERS.has(enc)) return [];
    const s = constString(q.get('arguments.0') as NodePath, steps);
    if (s === null) return [];
    if (enc === 'Utf8') return [{ bytes: [...utf8Bytes(s)], text: s }];
    if (enc === 'Latin1') return [...s].every((c) => c.charCodeAt(0) < 256) ? [{ bytes: [...s].map((c) => c.charCodeAt(0)) }] : [];
    const b = enc === 'Hex' ? hexBytes(s) : base64Bytes(s);
    return b ? [{ bytes: [...b], text: s }] : [];
  }
  // [1, 2, …]、new Uint8Array([…])、Uint8Array.from([…])
  if (t.isArrayExpression(n)) { const b = byteArray(n); return b ? [{ bytes: b }] : []; }
  if ((t.isNewExpression(n) || t.isCallExpression(n)) && /(^|\.)Uint8Array(\.from)?$/.test(show(n.callee as t.Node)) && n.arguments.length === 1) {
    const a = constInit(q.get('arguments.0') as NodePath, steps);
    const b = a && a.isArrayExpression() ? byteArray(a.node) : null;
    return b ? [{ bytes: b }] : [];
  }
  // 直接写成字符串的（sm-crypto 的 iv 是十六进制）：库怎么读看不出来，十六进制、UTF-8 两种读法都给
  const s = constString(q, steps);
  if (s === null) return [];
  const h = hexBytes(s);
  return [...(h && h.length ? [{ bytes: [...h], text: s }] : []), { bytes: [...utf8Bytes(s)], text: s }];
}

/** mode / padding 写的是什么：X.mode.CBC 取最后一段；写成字符串的（'cbc'、'pkcs#7'）取字符串 */
function constWord(p: NodePath): string | null {
  const q = constInit(p, []);
  if (!q) return null;
  if (q.isMemberExpression()) return memberName(q.node);
  return constString(q, []);
}
function modeOf(w: string | null): CipherMode | 'GCM' | undefined {
  if (!w) return undefined;
  const u = w.toUpperCase();
  return MODES[u] ?? MODES[/^AES-(CBC|CTR|GCM)$/.exec(u)?.[1] ?? ''];
}
function paddingOf(w: string | null): Padding | undefined {
  if (!w) return undefined;
  const u = w.toLowerCase().replace(/[^a-z0-9]/g, '');
  return u === 'pkcs7' || u === 'pkcs5' ? 'PKCS7' : u === 'zeropadding' || u === 'zero' ? 'Zero' : u === 'nopadding' || u === 'none' ? 'None'
    : u === 'iso10126' ? 'ISO 10126' : u === 'ansix923' ? 'ANSI X.923' : undefined;
}

/** 调用参数里写明的选项：第一个带 iv / mode / padding 的对象字面量（也可以先存在只赋值一次的变量里） */
function declaredOptions(p: NodePath<t.CallExpression>): DeclaredOptions | undefined {
  // 先看第 2 个起的参数（CryptoJS 的 cfg、sm4 的 options）；第 1 个最后看（WebCrypto 的 algorithm 在第 1 个；
  // CryptoJS 第 1 个参数可以是 {ciphertext, iv}，那个 iv 解密时不用）
  const all = p.get('arguments') as NodePath[];
  for (const a of [...all.slice(1), ...all.slice(0, 1)]) {
    const o = constInit(a, []);
    if (!o || !o.isObjectExpression()) continue;
    const props = (o.get('properties') as NodePath[]).filter((x) => x.isObjectProperty()) as NodePath<t.ObjectProperty>[];
    const prop = (re: RegExp) => props.find((x) => { const k = keyName(x); return k !== null && re.test(k); });
    const ivP = prop(/^iv$/i), modeP = prop(/^mode$/i), padP = prop(/^padding$/i);
    if (!ivP && !modeP && !padP) continue;
    const out: DeclaredOptions = { call: show(p.node.callee as t.Node), ivs: [] };
    if (ivP) {
      const v = ivP.get('value') as NodePath;
      const steps: string[] = [];
      const found = constIvBytes(v, steps).filter((r) => IV_LENS.has(r.bytes.length));
      for (const r of found) out.ivs.push({ ...r, steps: v.isIdentifier() ? steps : [show(v.node), ...steps], at: v.node.start ?? p.node.start! });
    }
    // WebCrypto 把模式写在 name 里：{ name: 'AES-CBC', iv }
    const nameP = modeP ? null : prop(/^name$/);
    const mode = modeOf(modeP ? constWord(modeP.get('value') as NodePath) : nameP ? constWord(nameP.get('value') as NodePath) : null);
    if (mode) out.mode = mode;
    const padding = paddingOf(padP ? constWord(padP.get('value') as NodePath) : null);
    if (padding) out.padding = padding;
    if (out.ivs.length || out.mode || out.padding) return out;
  }
  return undefined;
}

/**
 * 调用里写明的 iv → 来源（role: 'iv'，带着同一个选项对象里写明的 mode、padding）。cipher-search 先用它们解 CBC 的第一个分组，
 * 通得过就是它；同样的字节只给一次
 */
export function declaredSources(sites: DecryptSite[]): SecretSource[] {
  const out: SecretSource[] = [];
  const seen = new Set<string>();
  for (const s of sites) {
    const d = s.declared;
    if (!d) continue;
    for (const iv of d.ivs) {
      const k = iv.bytes.join(',');
      if (seen.has(k) || out.length >= 32) continue;
      seen.add(k);
      out.push({
        from: (s.kind === 'encrypt' ? '加密' : '解密') + '调用 ' + d.call + ' 写明的 iv：' + iv.steps.join('；'),
        bytes: iv.bytes, ...(iv.text !== undefined ? { text: iv.text } : {}), near: true, at: iv.at, role: 'iv',
        ...(d.mode ? { mode: d.mode } : {}), ...(d.padding ? { padding: d.padding } : {}),
      });
    }
  }
  return out;
}
