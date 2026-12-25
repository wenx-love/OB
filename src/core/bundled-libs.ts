/**
 * 打包在页面脚本里的加密库（2026-12-24 用户：「如果是标准的直接用 crypto-js、jsencrypt 这些写复现代码」）。
 * 复现代码切出的依赖里，库是按编号加载的模块，不叫 CryptoJS / JSEncrypt：
 *   var o = n(123)            o.AES.encrypt(…)        new o.default()
 *   var i = n.n(o)            i.a.AES.encrypt(…)      i()(…)、new i.a()
 * 只看用法：每一处都是 crypto-js 的成员，或者每一处都是建一个实例、再在实例上设 RSA 密钥，才换成 require；有一处看不出的不换。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { parseCode } from './parser.js';
import { traverse } from './transforms/_common.js';

/** crypto-js 顶层的成员：一个名字的用法全是这些（至少有一个是算法、编码）时，它就是页面加载的 crypto-js */
const CJS_ROOT = /^(AES|DES|TripleDES|RC4|RC4Drop|Rabbit|RabbitLegacy|MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160|Hmac(MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160)|PBKDF2|EvpKDF|enc|mode|pad|lib|algo|format|kdf|x64)$/;
const CJS_STRONG = /^(AES|DES|TripleDES|RC4|Rabbit|MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160|Hmac\w+|PBKDF2|EvpKDF|enc)$/;
export const cryptoJsHeads = (heads: string[]): boolean => heads.length > 0 && heads.every((h) => CJS_ROOT.test(h)) && heads.some((h) => CJS_STRONG.test(h));

/** JSEncrypt 的实例（和它的原型）上的方法 */
const JSENCRYPT_API = ['setKey', 'setPublicKey', 'setPrivateKey', 'getKey', 'getPublicKey', 'getPrivateKey', 'encrypt', 'decrypt', 'sign', 'verify', 'getPublicKeyB64', 'getPrivateKeyB64'];
/** keys：对象自己和原型上的属性名 */
export const jsencryptLike = (keys: string[]): boolean => ['setPublicKey', 'setPrivateKey', 'getPublicKey', 'encrypt', 'decrypt'].every((k) => keys.includes(k));

/** 代码里经过什么拿到库：o.default、i.a、i()；none：名字就是库 */
export type LibShape = 'none' | 'default' | 'a' | 'call' | 'a+call';
export interface BundledLib { name: string; lib: 'crypto-js' | 'jsencrypt'; shape?: LibShape }

/** lib 是拿到库的写法：写成代码里用的那个形状 */
export function shaped(lib: string, shape: LibShape = 'none'): string {
  return shape === 'none' ? lib : shape === 'call' ? '() => ' + lib : shape === 'a+call' ? 'Object.assign(() => ' + lib + ', { a: ' + lib + ' })' : '{ ' + shape + ': ' + lib + ' }';
}

interface Use { root: 'none' | 'default' | 'a' | 'call'; head?: string; made?: string[] }

const keyOf = (m: t.MemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);

/** new X() 建出的实例上调用了哪些方法；看不出实例去了哪里的 null */
function instanceMethods(made: NodePath<t.NewExpression>): string[] | null {
  const up = made.parentPath;
  if (up.isMemberExpression() && up.node.object === made.node) { const k = keyOf(up.node); return k === null ? null : [k]; }
  const id = up.isVariableDeclarator() ? up.node.id : up.isAssignmentExpression({ operator: '=' }) && up.node.right === made.node ? up.node.left : null;
  if (!t.isIdentifier(id)) return null;
  const b = made.scope.getBinding(id.name);
  if (!b) return null;
  const out: string[] = [];
  for (const r of b.referencePaths) {
    const m = r.parentPath;
    // return e.setPublicKey(k), e.encrypt(x) 之外，实例交给别人的看不出
    if (!m?.isMemberExpression() || m.node.object !== r.node) return null;
    const k = keyOf(m.node);
    if (k === null) return null;
    out.push(k);
  }
  return out;
}

/** 一段代码里名字 name 的每一处用法；有看不出的 null */
function usesIn(ast: t.File, name: string, getter: boolean): Use[] | null {
  const out: Use[] = [];
  let unclear = false;
  traverse(ast, {
    Identifier(p: NodePath<t.Identifier>) {
      if (unclear || p.node.name !== name || !p.isReferencedIdentifier() || p.scope.getBinding(name)) return;
      let at: NodePath = p, root: Use['root'] = 'none';
      const up = p.parentPath;
      const k = up?.isMemberExpression() && up.node.object === p.node ? keyOf(up.node) : null;
      if (getter) {
        if (k === 'a') { at = up!; root = 'a'; }
        else if (up?.isCallExpression() && up.node.callee === p.node && !up.node.arguments.length) { at = up; root = 'call'; }
        else { unclear = true; return; }
      } else if (k === 'default') { at = up!; root = 'default'; }
      const next = at.parentPath;
      if (next?.isNewExpression() && next.node.callee === at.node) {
        const made = instanceMethods(next);
        if (made) out.push({ root, made }); else unclear = true;
      } else if (next?.isMemberExpression() && next.node.object === at.node && keyOf(next.node) !== null) out.push({ root, head: keyOf(next.node)! });
      else unclear = true;
    },
  } as any);
  return unclear ? null : out;
}

/**
 * pieces：切出的依赖；loaders：没读到值的名字（打包工具的模块加载函数是其中之一）。
 * drop：换成 require 以后不用再切进文件的依赖
 */
export function bundledLibs(pieces: { name: string; code: string }[], loaders: Set<string>): { libs: BundledLib[]; drop: Set<string> } {
  const libs: BundledLib[] = [], drop = new Set<string>();
  const ID = '[A-Za-z_$][\\w$]*', module = new RegExp('^(?:var|let|const) (' + ID + ') = (' + ID + ')\\((\\d+|"[^"\\\\]*"|\'[^\'\\\\]*\')\\);?$'), getter = new RegExp('^(?:var|let|const) (' + ID + ') = (' + ID + ')\\.n\\((' + ID + ')\\);?$');
  const modules = new Set<string>(), getters = new Map<string, string>();
  for (const p of pieces) { const m = module.exec(p.code.trim()); if (m && m[1] === p.name && loaders.has(m[2])) modules.add(p.name); }
  for (const p of pieces) { const m = getter.exec(p.code.trim()); if (m && m[1] === p.name && loaders.has(m[2]) && modules.has(m[3])) getters.set(p.name, m[3]); }
  if (!modules.size) return { libs, drop };
  const parsed = new Map<string, t.File | null>();
  const astOf = (code: string): t.File | null => {
    let a = parsed.get(code);
    if (a === undefined) { try { a = parseCode(code) as t.File; } catch { a = null; } parsed.set(code, a); }
    return a;
  };
  /** 除了自己的声明（和取它的 n.n(o)）以外的用法 */
  const uses = (name: string): Use[] | null => {
    const out: Use[] = [];
    for (const p of pieces) {
      if (p.name === name || getters.get(p.name) === name || !p.code.includes(name)) continue;
      const ast = astOf(p.code), got = ast && usesIn(ast, name, getters.has(name));
      if (!got) return null;
      out.push(...got);
    }
    return out;
  };
  for (const name of [...modules, ...getters.keys()]) {
    const all = uses(name);
    if (!all?.length) continue;
    const roots = new Set(all.map((u) => u.root));
    const shape: LibShape | null = roots.size === 1 ? all[0].root : getters.has(name) ? 'a+call' : null;
    if (!shape) continue;
    const lib = all.every((u) => u.head !== undefined) && cryptoJsHeads(all.map((u) => u.head!)) ? 'crypto-js'
      : all.every((u) => u.made?.every((k) => JSENCRYPT_API.includes(k)) && u.made.some((k) => /^set(?:Public|Private)?Key$/.test(k))) ? 'jsencrypt' : null;
    if (!lib) continue;
    libs.push({ name, lib, ...(shape === 'none' ? {} : { shape }) });
    drop.add(name);
  }
  // var o = n(123) 只给 n.n(o) 用的：跟着去掉
  for (const o of modules) {
    if (drop.has(o)) continue;
    const from = [...getters].filter(([, of]) => of === o).map(([g]) => g);
    if (from.length && from.every((g) => drop.has(g)) && uses(o)?.length === 0) drop.add(o);
  }
  return { libs, drop };
}
