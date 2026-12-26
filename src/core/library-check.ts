/**
 * 2026-12-26 用户：「用到 jsencrypt、sm-crypto 的代码仍然不核对，因为插件里没有这两个库。这个能给插件装上能核对吗？」
 * 写成 require 的复现代码，用的是用户本地 npm 的库；页面用的是它自己打包的那一份，可能改过。两份在沙箱里对一对：
 *   - 结果固定的（解密、验签、SM3、SM4）：同样的输入各算一次，逐字比；
 *   - 每次都不同的（RSA 加密、SM2 加密、SM2 签名）：换一对临时的密钥，页面的代码加密、npm 的解开，解出来就是原来的输入；签名的由 npm 的验。
 * 这里只写程序（字符串），在沙箱里跑的是面板（panel/live-export.ts）。密钥每次现生成，不写进给用户的代码。
 */
import { rsaPrivatePem, rsaPublicPem } from './rsa-key.js';

/** same：两份一样；null：没有比成（why）。got：npm 的那一份算出的（JSON） */
export interface LibVerdict { same: boolean | null; why?: string; got?: string }

/** npm 的库是 UMD 写法的一个文件：在沙箱里拿到它导出的 */
export const umdValue = (source: string): string => '(function (src) { var m = { exports: {} }, w = { crypto: typeof crypto === "undefined" ? undefined : crypto }; new Function("module", "exports", "window", "self", "navigator", "document", src)(m, m.exports, w, w, { appName: "Netscape" }, undefined); return m.exports; })(' + JSON.stringify(source) + ')';

export interface RsaPair { publicPem: string; privatePem: string; /** 模数，十六进制 */ n: string }
/** 现生成一对和页面的一样长的 RSA 密钥；这个长度生成不了的 null */
export async function rsaPair(bits: number): Promise<RsaPair | null> {
  try {
    const made = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', made.privateKey);
    const big = (s: string | undefined): bigint => BigInt('0x' + [...atob(s!.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
    const [n, e, d, p, q] = [jwk.n, jwk.e, jwk.d, jwk.p, jwk.q].map(big), privatePem = rsaPrivatePem({ n, e, d, p, q });
    return privatePem ? { publicPem: rsaPublicPem(n, e), privatePem, n: n.toString(16) } : null;
  } catch { return null; }
}

const js = (v: unknown): string => JSON.stringify(v) ?? 'undefined';
/** 两边算出的比一比；都是空的（没有解出来）说明不了什么 */
const COMPARE = 'function (page, mine) { var a = JSON.stringify(page), b = JSON.stringify(mine), none = function (v) { return v === null || v === undefined || v === "" || v === false || Array.isArray(v) && !v.length; }; return none(page) && none(mine) ? { same: null, why: "用这次的输入，两边都没有算出结果" } : { same: a === b, got: b }; }';

/** 只用 npm 的算一次（和页面真的算出来的比）。call：在 lib 上怎么调用 */
export const npmOnly = (npm: string, call: string): string => 'function __ob_lib() { var lib = ' + npm + '; return { same: null, got: JSON.stringify(' + call + ') }; }';

/**
 * 页面里的 JSEncrypt 实例（owner）的 encrypt / decrypt（callee）。
 * 加密：实例上的模数换成临时那一把的（按 jsbn 的写法，每一位 DB 个比特，和 jsencrypt-repro.ts 读的是同一处），页面的代码别的都不变
 */
export function rsaInstanceCheck(o: { method: 'encrypt' | 'decrypt'; owner: string; callee: string; npm: string; pem: string; input: string; pair: RsaPair | null }): string {
  const head = 'function __ob_lib() { var J = ' + o.npm + ', text = ' + js(o.input) + ', real = ' + o.callee + '(text), mine = new J(); mine.setKey(' + js(o.pem) + '); ';
  if (o.method === 'decrypt') return head + 'return (' + COMPARE + ')(real, mine.decrypt(text)); }';
  return head + `var own = mine.encrypt(text), k = ${o.owner}.key, n = k.n, e = k.e, c;
  if (typeof real !== "string" || typeof own !== "string") return typeof real === typeof own ? { same: null, why: "用这次的输入，两边都没有算出密文" } : { same: false };
  var big = Object.create(Object.getPrototypeOf(n)), v = BigInt("0x" + ${js(o.pair!.n)}), w = BigInt(n.DB), at = 0;
  while (v > 0n) { big[at++] = Number(v & (1n << w) - 1n); v >>= w; }
  big.t = at; big.s = 0;
  k.n = big; k.e = 65537;
  try { c = ${o.callee}(text); } finally { k.n = n; k.e = e; }
  var open = new J(); open.setPrivateKey(${js(o.pair!.privatePem)});
  return { same: typeof c === "string" && real.length === own.length && open.decrypt(c) === text };
}`;
}

/** 核对库本身用的文字：有中文，看得出按什么编码 */
const SAMPLE = 'ob 核对 123';
/** 页面的 JSEncrypt（ctor）和 npm 的互相解：切出的函数自己建实例的 */
export function rsaClassCheck(ctor: string, npm: string, pair: RsaPair): string {
  return `function __ob_lib() { var J = ${npm}, P = ${ctor}, text = ${js(SAMPLE)}, a = new P(), b = new J(), c = new J(), d = new P();
  a.setPublicKey(${js(pair.publicPem)}); b.setPrivateKey(${js(pair.privatePem)}); c.setPublicKey(${js(pair.publicPem)}); d.setPrivateKey(${js(pair.privatePem)});
  return { same: b.decrypt(a.encrypt(text)) === text && d.decrypt(c.encrypt(text)) === text };
}`;
}

/** sm-crypto 的一次调用（callee(...args)）。sm2 的加密、签名每次不同；别的逐字比。args：每个参数的代码 */
export function smCallCheck(o: { obj: 'sm2' | 'sm3' | 'sm4'; method: string | null; callee: string; npm: string; args: string }): string {
  const mine = o.method === null ? 'S' : 'S.' + o.method, head = 'function __ob_lib() { var S = ' + o.npm + ', a = ' + o.args + '; ';
  // 公钥照页面给的写法：压缩的给压缩的
  if (o.obj === 'sm2' && o.method === 'doEncrypt') return head + 'var kp = S.generateKeyPairHex(), msg = a[0]; a[1] = typeof a[1] === "string" && a[1].length === 66 ? S.compressPublicKeyHex(kp.publicKey) : kp.publicKey; var c = ' + o.callee + '(...a); return { same: typeof c === "string" && JSON.stringify(S.doDecrypt(c, kp.privateKey, a[2], { output: typeof msg === "string" ? "string" : "array" })) === JSON.stringify(typeof msg === "string" ? msg : Array.from(msg)) }; }';
  if (o.obj === 'sm2' && o.method === 'doSignature') return head + 'var sig = ' + o.callee + '(...a); return { same: typeof sig === "string" && S.doVerifySignature(a[0], sig, S.getPublicKeyFromPrivateKey(a[1]), a[2]) === true }; }';
  return head + 'return (' + COMPARE + ')(' + o.callee + '(...a), ' + mine + '(...a)); }';
}

/** 切出的函数里面用到的 sm2 的这几个方法：和 npm 的互相加解密、签名验签。at：代码里 sm2 怎么写 */
export function sm2Check(at: string, npm: string, methods: string[]): string | null {
  const uses = new Set(methods), test: string[] = [];
  for (const mode of [0, 1]) {
    if (uses.has('doEncrypt')) test.push('S.doDecrypt(P.doEncrypt(text, kp.publicKey, ' + mode + '), kp.privateKey, ' + mode + ') === text');
    if (uses.has('doDecrypt')) test.push('P.doDecrypt(S.doEncrypt(text, kp.publicKey, ' + mode + '), kp.privateKey, ' + mode + ') === text');
  }
  if (uses.has('doSignature')) test.push('S.doVerifySignature(text, P.doSignature(text, kp.privateKey, { hash: true }), kp.publicKey, { hash: true }) === true');
  if (uses.has('doVerifySignature')) test.push('P.doVerifySignature(text, S.doSignature(text, kp.privateKey, { hash: true }), kp.publicKey, { hash: true }) === true');
  return test.length ? 'function __ob_lib() { var S = ' + npm + ', P = ' + at + ', text = ' + js(SAMPLE) + ', kp = S.generateKeyPairHex(); return { same: ' + test.join(' && ') + ' }; }' : null;
}
