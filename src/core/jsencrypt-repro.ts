/**
 * 选中的就是 JSEncrypt 实例的 encrypt / decrypt（2026-12-24 用户：「如果是标准的直接用 crypto-js、jsencrypt 这些写复现代码」）：
 * 写成 require('jsencrypt')，密钥用页面里这个实例上设好的那一把。原来切出 JSEncrypt 的内部，缺一大堆打包时的名字。
 *
 * 密钥不调用页面的 getPublicKey()（V8 的只读检查常常不让）：实例的 key 里，模、指数是 jsbn 的大整数，
 * 每一位放在 [0..t-1]，每位 DB 个比特，直接读这些数，在本地写成 PEM。
 */
import { argNames, cut, lastProp, type ReproArg } from './repro-code.js';
import { jsencryptLike } from './bundled-libs.js';
import { rsaPrivatePem, rsaPublicPem } from './rsa-key.js';

/** 实例上的 encrypt / decrypt（encryptLong 这些是网站自己加的，jsencrypt 里没有）；不是的 null */
export function jsencryptMethod(callee: string, keys: string[] | null): 'encrypt' | 'decrypt' | null {
  const m = lastProp(callee);
  return keys && jsencryptLike(keys) && (m === 'encrypt' || m === 'decrypt') ? m : null;
}

/** 在页面里只读地读出密钥的几个数：[n, e, d, p, q]，每个写成「DB:符号:各位」；e 有时就是普通的数字。不调用页面的函数 */
export function jsencryptKeyExpression(instance: string): string {
  return '(function (x) { var k = x && x.key; if (!k || !k.n) return null;'
    + ' var w = function (b) { if (typeof b === "number") return String(b); if (!b || typeof b.t !== "number" || typeof b.DB !== "number") return null; var o = b.DB + ":" + b.s + ":"; for (var i = 0; i < b.t; i++) o += (i ? "," : "") + b[i]; return o; };'
    + ' return [w(k.n), w(k.e), w(k.d), w(k.p), w(k.q)]; })(' + instance + ')';
}

function bigOf(s: unknown): bigint | null {
  if (typeof s !== 'string') return null;
  if (/^\d+$/.test(s)) return BigInt(s);
  const m = /^(\d+):0:(\d+(?:,\d+)*)$/.exec(s);
  if (!m) return null;
  const bits = BigInt(m[1]);
  return m[2].split(',').reduceRight((v, d) => (v << bits) + BigInt(d), 0n);
}

/** 读到的几个数写成 PEM；没有设密钥、读不全的 null */
export function jsencryptKeyPem(json: string | null): { kind: 'public' | 'private'; pem: string; bits: number } | null {
  let v: unknown;
  try { v = json === null ? null : JSON.parse(json); } catch { return null; }
  if (!Array.isArray(v)) return null;
  const [n, e, d, p, q] = v.map(bigOf);
  if (!n || !e || n.toString(2).length < 256) return null;
  const bits = n.toString(2).length;
  if (d && p && q && p * q === n) { const pem = rsaPrivatePem({ n, e, d, p, q }); if (pem) return { kind: 'private', pem, bits }; }
  return { kind: 'public', pem: rsaPublicPem(n, e), bits };
}

export function jsencryptReproCode(method: 'encrypt' | 'decrypt', key: { kind: 'public' | 'private'; pem: string; bits: number }, c: { callee: string; args: ReproArg[]; expected: string | null; fnAt: string; callAt: string }): string {
  const enc = method === 'encrypt', keyName = key.kind === 'public' ? 'publicKey' : 'privateKey', fn = enc ? 'rsaEncrypt' : 'rsaDecrypt', p = enc ? 'text' : 'ciphertext';
  const first = c.args[0], [name] = argNames([first], keyName);
  const L = ["const JSEncrypt = require('jsencrypt');", '', ''];
  L.push('// 页面里这个 JSEncrypt 实例上设好的' + (key.kind === 'public' ? '公钥' : '私钥') + '（' + key.bits + ' 位）');
  L.push('const ' + keyName + ' = `' + key.pem + '`;');
  L.push('', '');
  L.push('// ' + cut(c.callee, 120) + '：标准 RSA ' + (enc ? '加密' : '解密') + '（PKCS#1 v1.5）' + (c.fnAt ? '（页面里的函数在 ' + c.fnAt + '）' : ''));
  if (enc) L.push('// 每次带随机数，结果每次都不同，和页面算出的不会逐字相同');
  L.push('function ' + fn + '(' + p + ') {');
  L.push('    const rsa = new JSEncrypt();');
  L.push('    rsa.' + (key.kind === 'public' ? 'setPublicKey' : 'setPrivateKey') + '(' + keyName + ');');
  L.push('    return rsa.' + method + '(' + p + ');');
  L.push('}', '', '');
  L.push('// 断点时这次调用的输入：' + cut(c.callee + '(' + c.args.map((a) => a.text).join(', ') + ')', 120) + (c.callAt ? '（' + c.callAt + '）' : ''));
  L.push('const ' + name + ' = ' + JSON.stringify(first.value) + ';' + (name !== first.text.trim() ? ' // 原文：' + cut(first.text.replace(/\s+/g, ' '), 80) : ''));
  L.push('');
  L.push('console.log(' + fn + '(' + name + '));');
  if (c.expected !== null) L.push('// 页面' + (enc ? '这次算出的（每次都不同）' : '算出的') + '：' + cut(c.expected, 2000));
  return L.join('\n') + '\n';
}
