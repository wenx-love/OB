/**
 * 摘要函数起名（2026-12-26 用户，mashangpa 第 10 题，断点停在 xoo、里面调用 hoo：「第10题SHA256加密这里的加密函数名为什么没有语义转换？」）。
 * 原来只有调用加密库做 AES / RSA 的函数起名（api-roles.ts）；摘要只在常量那一行写说明，函数还叫 hoo、fn9。
 *
 * 按代码结构，不看网站：
 *   ① 函数体里有标准摘要的初始值（crypto-detect.ts）：它就是算法本体 → md5Hash；常量、先后、移位和标准不同的 → md5Modified；
 *      用 this 存状态的（构造函数）→ Sha256Hasher。同时有几种不同算法的不起名。
 *   ② 返回某个摘要的结果的函数（return sha256(x)、return CryptoJS.MD5(x).toString()、return 上面起了名的函数(…)），一层层往外：
 *      参数原样传进去 → sha256Hash；先交给传进来的回调处理 → sha256OfCallback；先过另一个摘要 → sha256OfMd5；拼好消息再算 → sha256Sign。
 * 只改看不出意思的名字（saysNothing）：getSign、hex_md5 这些是作者写的，比起出来的名字说得清楚。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverseWhere } from './quick-walk.js';
import type { CryptoFinding } from './crypto-detect.js';

/** 三个字母以内、但看得懂的名字 */
const WORDS = new Set(('add aes all api arg arr asc b64 bin bit buf cat cbc cmd crc cut dec def del des doc ecb enc end err ext fix fmt fns get has hex hub img init ins int key len lib log ' +
  'low mac map max md5 min mix mod new now num obj off opt out pad pay pid pop put pwd raw rc4 ref reg req res rot rsa run sdk seq set sha sig sm2 sm3 sm4 sort str sub sum tag tea tmp top try uid url use utf val var vm web xhr xor zip').split(' '));
/** 名字看不出意思：混淆出来的（_0x…）、三个字母以内又不是常见的词、只用几个长得像的字母排出来的（OOXX、xooo、lIlI） */
export function saysNothing(name: string): boolean {
  if (/(?:^|_)0x[0-9a-f]+$/i.test(name)) return true;
  const s = name.replace(/^[_$]+|[_$]+$/g, '');
  if (/^[oO0qQxX]+$/.test(s) || /^[iIlL1]+$/.test(s)) return true;
  return s.length <= 3 && !WORDS.has(s.toLowerCase());
}

/** 有初始值的摘要：算法名 → 起名用的。SHA-224 和 SHA-256、SHA-384 和 SHA-512 是同一套算法，只有初始值不同 */
const CORE: Record<string, string> = { MD5: 'md5', 'SHA-1': 'sha1', 'SHA-224': 'sha256', 'SHA-256': 'sha256', 'SHA-384': 'sha512', 'SHA-512': 'sha512', SM3: 'sm3' };
/** 按名字认的摘要：md5(x)、hex_md5(x)、CryptoJS.SHA256(x)、x.HmacSHA1(…) */
const BY_NAME = /^(?:hex|b64|str|rstr)?_?(hmac)?_?(md5|sha_?1|sha_?224|sha_?256|sha_?384|sha_?512|sm3|ripemd_?160)$/i;
const SHOWN: Record<string, string> = { md5: 'MD5', sha1: 'SHA-1', sha224: 'SHA-224', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512', sm3: 'SM3', ripemd160: 'RIPEMD-160' };

/** base：起名用的（sha256、md5Modified、hmacSha256）；text：写给人看的（SHA-256、改过的 MD5） */
interface Digest { base: string; text: string; hmac?: boolean }
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1);

function byName(name: string | null): Digest | null {
  const m = name ? BY_NAME.exec(name) : null;
  if (!m) return null;
  const algo = m[2].toLowerCase().replace('_', '');
  return m[1] ? { base: 'hmac' + cap(algo), text: 'HMAC-' + SHOWN[algo], hmac: true } : { base: algo, text: SHOWN[algo] };
}

/** 这个函数体里的摘要；几种不同的、只找到一部分的给 null */
function coreOf(found: CryptoFinding[], all: CryptoFinding[]): Digest | null {
  const init = found.filter((f) => CORE[f.algo] && f.part.startsWith('初始值') && f.status !== 'partial');
  const kinds = new Set(init.map((f) => CORE[f.algo]));
  if (kinds.size !== 1) return null;
  const algo = [...kinds][0], body = init[0].fn!.body;
  // 轮常量表写在外面、这个函数里用到的，也要看改没改
  const own = all.filter((f) => CORE[f.algo] === algo && (f.fn?.start === init[0].fn!.start || (body !== undefined && f.usedIn?.includes(body))));
  const changed = own.some((f) => f.status === 'modified' || f.startsWith !== undefined || f.shifts !== undefined);
  return changed ? { base: algo + 'Modified', text: '改过的 ' + SHOWN[algo] } : { base: algo, text: SHOWN[algo] };
}

export interface DigestNameTools {
  /** 这个函数的名字绑定（函数声明、var f = function、只赋过一次的 f = function） */
  bindingOf(fn: NodePath): Binding | undefined;
  /** 函数返回的就是这次调用的结果（或它换了编码）：给出那个函数的名字绑定 */
  returning(call: NodePath): Binding | undefined;
  /** 成员链上最后那个名字 */
  lastName(n: t.Node): string | null;
  /** 只换编码的函数名（encodeURIComponent、hex2b64……） */
  converts(name: string): boolean;
  record(b: Binding, name: string, fact: string): void;
}

/** all：这份代码里认出的算法常量（detectCryptoConstants 的结果） */
export function nameDigestFunctions(ast: File, all: CryptoFinding[], tools: DigestNameTools): void {
  const known = new Map<Binding, Digest>();
  const todo: Binding[] = [];
  const learn = (b: Binding, d: Digest): void => { if (!known.has(b)) { known.set(b, d); todo.push(b); } };
  const give = (b: Binding, name: string, fact: string): void => { if (saysNothing(b.identifier.name)) tools.record(b, name, fact); };

  // ① 算法本体
  const byFn = new Map<number, CryptoFinding[]>();
  for (const f of all) if (f.fn && CORE[f.algo]) byFn.set(f.fn.start, [...(byFn.get(f.fn.start) ?? []), f]);
  const cores = new Map<number, Digest>();
  for (const [start, fs] of byFn) { const d = coreOf(fs, all); if (d) cores.set(start, d); }
  if (cores.size) traverseWhere(ast, (n) => t.isFunction(n) && typeof n.start === 'number' && cores.has(n.start), {
    Function(p: NodePath<t.Function>) {
      const d = cores.get(p.node.start ?? -1), b = d && tools.bindingOf(p);
      if (!d || !b) return;
      const fact = '函数体里有 ' + d.text.replace('改过的 ', '') + ' 的初始值' + (d.base.endsWith('Modified') ? '，和标准的不一样（改过的）' : '');
      // 用 this 存状态的是构造函数：new 出来以后 update、hex，调用它不直接得到摘要，不往外起名
      let state = false;
      p.traverse({ Function(q: NodePath) { if (!q.isArrowFunctionExpression()) q.skip(); }, ThisExpression(q: NodePath) { if (q.parentPath?.isMemberExpression() && q.parentPath.parentPath?.isAssignmentExpression()) state = true; } } as any);
      if (state) { give(b, cap(d.base) + 'Hasher', fact); return; }
      learn(b, d);
      give(b, d.base.endsWith('Modified') ? d.base : d.base + 'Hash', fact);
    },
  } as any);

  /** 这次调用的是哪个摘要 */
  const digestOf = (p: NodePath): Digest | null => {
    const n = p.node;
    if (!t.isCallExpression(n) && !t.isOptionalCallExpression(n)) return null;
    const b = t.isIdentifier(n.callee) ? p.scope.getBinding(n.callee.name) : undefined;
    return (b && known.get(b)) ?? (n.arguments.length && !t.isImport(n.callee) && !t.isSuper(n.callee) ? byName(tools.lastName(n.callee)) : null);
  };
  // ② 返回它的结果的函数
  const seen = new Set<t.Node>();
  const wrap = (call: NodePath): void => {
    const d = digestOf(call);
    if (!d || seen.has(call.node)) return;
    seen.add(call.node);
    const w = tools.returning(call);
    if (!w || known.has(w)) return;
    const fn = call.getFunctionParent()!;
    let inner: Digest | null = null, callback = false, built = !!d.hmac;
    for (const a of call.get('arguments') as unknown as NodePath[]) {
      const look = (q: NodePath): void => {
        const n = q.node;
        if (t.isFunction(n)) return;
        if (t.isCallExpression(n) || t.isOptionalCallExpression(n)) {
          const name = t.isExpression(n.callee) ? tools.lastName(n.callee) : null, cb = t.isIdentifier(n.callee) ? q.scope.getBinding(n.callee.name) : undefined;
          inner ??= digestOf(q);
          if (cb?.kind === 'param' && cb.scope === fn.scope) callback = true;
          else if (!name || !tools.converts(name)) built = true;
        } else if (t.isBinaryExpression(n, { operator: '+' }) || (t.isTemplateLiteral(n) && n.expressions.length > 0) || t.isObjectExpression(n) || t.isArrayExpression(n)) built = true;
        for (const k of t.VISITOR_KEYS[n.type] ?? []) for (const c of [q.get(k)].flat() as NodePath[]) if (c.node) look(c);
      };
      look(a);
    }
    const from: Digest | null = inner;
    learn(w, { base: d.base, text: d.text, hmac: d.hmac });
    if (from) give(w, d.base + 'Of' + cap((from as Digest).base), '返回 ' + d.text + ' 的结果，消息先算过一次 ' + (from as Digest).text);
    else if (callback) give(w, d.base + 'OfCallback', '返回 ' + d.text + ' 的结果，消息先交给传进来的函数处理');
    else if (built) give(w, d.base + 'Sign', '拼好消息，返回它的 ' + d.text + ' 结果');
    else give(w, d.base + 'Hash', '返回 ' + d.text + ' 的结果');
  };
  // 里层先起名：算法本体、按名字认的（全局的 sha256、CryptoJS.MD5），再沿调用处往外
  const named: NodePath[] = [];
  traverseWhere(ast, (n) => (n.type === 'CallExpression' || n.type === 'OptionalCallExpression') && n.arguments.length > 0 && !!byName(tools.lastName(n.callee)), {
    'CallExpression|OptionalCallExpression'(p: NodePath) { if (t.isExpression((p.node as t.CallExpression).callee) && byName(tools.lastName((p.node as t.CallExpression).callee))) named.push(p); },
  } as any);
  const drain = (): void => {
    for (let k = 0; todo.length && k < 200; k++) {
      const b = todo.shift()!;
      for (const r of b.referencePaths) if (r.parentPath && (r.parentPath.isCallExpression() || r.parentPath.isOptionalCallExpression()) && r.key === 'callee') wrap(r.parentPath);
    }
  };
  drain();
  for (const p of named) wrap(p);
  drain();
}
