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
  fn: { start: number; end: number; label: string; params: number; arity: number; names: string[] } | null;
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
}

const CIPHER_NAME = /^(AES|DES|TripleDES|DES3|SM4|sm4|RC4|RC4Drop|Rabbit|RabbitLegacy|Blowfish)$/;
const DECRYPT_CALL = /^(decrypt\w*|\w*Decrypt|decipher\w*|doDecrypt|privateDecrypt)$/;
const MAX_READS = 48;

function fnLabel(f: NodePath<t.Function>): string {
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
 * 它用到的外面的名字、各参数能不能在闭包里求值。按 score 从大到小
 */
export function decryptSites(ast: File): DecryptSite[] {
  const out: DecryptSite[] = [];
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
      if (!name || !DECRYPT_CALL.test(name) || p.node.start == null || p.node.end == null) return;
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
      const first = p.node.arguments[0];
      const firstFromParam = !!fnNode && ((t.isIdentifier(first) && fnNode.params.some((x) => t.isIdentifier(x, { name: first.name }))) || (t.isMemberExpression(first) && t.isIdentifier(first.object) && fnNode.params.some((x) => t.isIdentifier(x, { name: (first.object as t.Identifier).name }))));
      let parses = false;
      f?.traverse({ CallExpression(q: NodePath<t.CallExpression>) { const cc = q.node.callee; if (t.isMemberExpression(cc) && t.isIdentifier(cc.object, { name: 'JSON' }) && t.isIdentifier(cc.property, { name: 'parse' })) parses = true; } } as any);
      const label = f ? fnLabel(f) : '';
      const score = (cipher ? 4 : 0) + (args.slice(1).some((a) => !a.local) ? 3 : 0) + (firstFromParam ? 1 : 0) + (parses ? 2 : 0) + (f && DECRYPT_CALL.test(label) ? 1 : 0)
        // 库内部的转发：每个参数都是原样传下去的形参
        - (args.length >= 3 && args.every((a) => a.local && a.names.length === 0) && !cipher ? 3 : 0);
      out.push({
        fn: fnNode && f ? { start: fnNode.start!, end: fnNode.end!, label, params, ...fnIdentity(f) } : null,
        start: p.node.start, end: p.node.end,
        callee: '', cipher, args, reads, score,
        _callee: [c.start!, c.end!],
      } as DecryptSite & { _callee: [number, number] });
    },
  } as any);
  return out.sort((a, b) => b.score - a.score || a.start - b.start);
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
    out.push({ id: 'arg:' + i, expression: wrap(a.text), names: a.names, what: '解密调用的第 ' + (i + 1) + ' 个参数 ' + (a.text.length > 60 ? a.text.slice(0, 60) + '…' : a.text) });
  });
  for (const r of site.reads) {
    const e = r.kind === 'call0' ? r.name + '()' : r.name;
    out.push({ id: (r.kind === 'call0' ? 'call:' : 'var:') + r.name, expression: wrap(e), names: r.closure ? [r.name] : [], what: r.kind === 'call0' ? e + ' 的返回值（' + label + ' 用到的函数）' : label + ' 用到的外层变量 ' + r.name });
  }
  return out;
}
