/**
 * 2026-12-03 路线第 8 项（docs/ROADMAP.md）：返回数据解密——请求的返回内容看不懂时，找页面里的解密函数，在页面里只读地解一次，明文显示在请求旁边。
 *
 * Skill：references/response-decode-playbook.md——先固定原始返回内容的身份（长度、SHA-256、类型、截断的样本），再找第一个消费它的地方，
 * 按层还原（解压、Base64、重新映射、JSON 解析……）；在抓到的原始内容上核对最终的本地解码。别把「只是编码或压缩」当成加密。
 * 这里是不碰页面的部分：给返回内容分类、找出看起来加密的字段、在代码里找解密函数的候选、判断解出来的东西是不是明文。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { guessByShape, publishedNames } from './crypto-detect.js';
import { base64Canonical } from './algo-kit.js';
import { randomWords } from './request-secrets.js';

export interface EncodedField {
  /** JSON 里的路径（a.b、list[0]）；整个返回内容是 (正文) */
  path: string;
  value: string;
  /** 按形状推测 */
  guess: string;
}

export interface PayloadInfo {
  /** json：能按 JSON 解析；encoded：整段看起来是编码或加密的（Base64、十六进制）；text：普通文本；empty：空 */
  kind: 'json' | 'encoded' | 'text' | 'empty';
  /** 看起来加密或编码过的部分：kind 为 encoded 时是整段，json 时是其中的字符串字段 */
  encoded: EncodedField[];
}

const WHOLE = '(正文)';

/**
 * 斜杠开头的是 Base64，不是路径。2026-12-17 剑鱼标讯 searchList：随机的密文 64 次里有 1 次正好以 / 开头，data 被当成路径、没认出是密文，
 * 只剩 secretKey 当成要解的，解出来的密钥写成了明文。规则和请求那边的一样（request-secrets.ts，2026-12-15）；没有 + = 的，斜杠比随机的多得多的还是路径（/group1/M00/00/1F/…）
 */
function slashBase64(v: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
  const likely = /[+=]/.test(v) || ((v.match(/\//g) ?? []).length <= 2 + v.length / 16 && (v.length >= 40 || randomWords(v)));
  return likely && !!base64Canonical(v);
}

/** 一个字符串看起来是加密或编码过的数据：够长、没有空白、全是 Base64 或十六进制字符，而且不是普通单词或地址 */
export function looksEncoded(v: string): boolean {
  if (v.length < 24 || /\s/.test(v)) return false;
  if (/^https?:|\.(js|css|png|jpg|html?)$/i.test(v) || (v.startsWith('/') && !slashBase64(v))) return false;
  const hex = /^[0-9a-f]+$/i.test(v) && v.length % 2 === 0;
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/.test(v) || /^[A-Za-z0-9_-]+={0,2}$/.test(v);
  if (!hex && !b64) return false;
  // 全是字母、看起来像标识符或单词拼接（camelCase、下划线）的不算
  if (!hex && /^[A-Za-z_]+$/.test(v)) return false;
  // Base64 里应当大小写字母、数字都有
  if (!hex && !(/[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v))) return false;
  return true;
}

/** 给返回内容分类，找出看起来加密的部分 */
export function classifyPayload(text: string): PayloadInfo {
  const s = text.trim();
  if (!s) return { kind: 'empty', encoded: [] };
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const json = JSON.parse(s);
      const encoded: EncodedField[] = [];
      const walk = (v: unknown, path: string, depth: number) => {
        if (depth > 6 || encoded.length >= 20) return;
        if (typeof v === 'string') { if (looksEncoded(v)) encoded.push({ path: path || WHOLE, value: v, guess: guessByShape(v) ?? '编码过的数据' }); return; }
        if (Array.isArray(v)) { v.slice(0, 50).forEach((x, i) => walk(x, path + '[' + i + ']', depth + 1)); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? path + '.' + k : k, depth + 1);
      };
      walk(json, '', 0);
      // 长的在前（多半是业务数据）
      encoded.sort((a, b) => b.value.length - a.value.length);
      return { kind: 'json', encoded };
    } catch { /* 不是 JSON */ }
  }
  const unq = s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
  if (looksEncoded(unq)) return { kind: 'encoded', encoded: [{ path: WHOLE, value: unq, guess: guessByShape(unq) ?? '编码过的数据' }] };
  return { kind: 'text', encoded: [] };
}

/** 编码过的输入解码后大约多少个字节：十六进制一半，Base64 四分之三，别的（二进制，每个字符一个字节）按字符数 */
function encodedBytes(input: string): number {
  const v = input.trim();
  if (v.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(v)) return v.length / 2;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return Math.floor((v.replace(/=+$/, '').length * 3) / 4);
  return v.length;
}
/** JSON 里有没有实在的内容：至少一个非空的字符串、数字或布尔值（全是空串、空数组、空对象、null 的不算） */
function hasContent(json: unknown): boolean {
  let seen = 0;
  const walk = (x: unknown, depth: number): boolean => {
    if (++seen > 2000 || depth > 12) return false;
    if (typeof x === 'string') return x.trim().length > 0;
    if (typeof x === 'number' || typeof x === 'boolean') return true;
    if (Array.isArray(x)) return x.some((y) => walk(y, depth + 1));
    if (x && typeof x === 'object') return Object.values(x).some((y) => walk(y, depth + 1));
    return false;
  };
  return walk(json, 0);
}
/**
 * 解出来的东西是不是明文：能按 JSON 解析成对象或数组，或者几乎全是可打印字符（而且和输入不同）。
 * 2026-12-06 国家医保局：12016 个字节的密文，地图库里的 decodeStyle（解 protobuf 的）「解」出 {"styles":[],"version":"","N9t":""}，
 * 当成了明文。两条：JSON 里全是空值的不算；输入解码后有 256 个字节以上、而解出来的不到它的八分之一的不算
 * （分组密码不会把数据缩成那么小；压缩过的明文解压后只会更大）
 */
export function readablePlain(out: string, input: string): { readable: boolean; json?: unknown } {
  if (typeof out !== 'string' || !out || out === input) return { readable: false };
  const n = encodedBytes(input);
  if (n >= 256 && new TextEncoder().encode(out).length * 8 < n) return { readable: false };
  const s = out.trim();
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const json = JSON.parse(s);
      if (json && typeof json === 'object') {
        // 2026-12-06 仿 jianyu360 的页面：JSEncrypt 里解 Base64 的函数（v.decode）把密文「解」成一串 0–255 的数（字节数组，或写成 {"0":…} 的 Uint8Array），
        // 那只是解码后的字节，不是明文
        const items = Array.isArray(json) ? json : Object.keys(json).every((k, i) => k === String(i)) ? Object.values(json) : null;
        if (items && items.length >= 16 && items.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 255)) return { readable: false };
        return hasContent(json) ? { readable: true, json } : { readable: false };
      }
    } catch { /* 不是 JSON */ }
  }
  let ok = 0;
  for (const ch of out) { const c = ch.codePointAt(0)!; if ((c >= 0x20 && c < 0x7f) || c === 9 || c === 10 || c === 13 || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef)) ok++; }
  const chars = [...out].length;
  return { readable: chars >= 4 && ok / chars >= 0.95 && !looksEncoded(out) };
}

export interface DecryptCandidate {
  /** 显示用的名字 */
  label: string;
  /** 函数名在代码里的位置 */
  at: number;
  /** 函数的范围 */
  start: number;
  end: number;
  /** 为什么认为它是解密函数 */
  why: string;
  /** 先试哪个：0 名字（自己的或对外的）里有 decrypt / decipher / 解密；1 里面调用了 .decrypt(…)；2 名字像 decode、unpack 这类 */
  rank: number;
  /** 参数个数（解返回内容的函数多半只收这一个参数；库里的 decrypt(cipher, data, key, cfg) 收好几个） */
  params: number;
}

const DECRYPT_NAME = /(de(crypt|cipher|code)|unseal|unpack|解密)/i;
/** 不是解密：浏览器自带的解码 */
const NOT_DECRYPT = /^(decodeURI|decodeURIComponent|decode_?uri|htmlDecode|decodeHtml|unescape)$/i;
const CIPHERS = /^(AES|DES|TripleDES|SM4|RC4|Rabbit|RabbitLegacy|Blowfish)$/;

function fnName(f: NodePath<t.Function>): { name: string; at: number } | null {
  const n = f.node as any;
  if (n.id && t.isIdentifier(n.id)) return { name: n.id.name, at: n.id.start };
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return { name: p.node.id.name, at: p.node.id.start! };
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (t.isIdentifier(l)) return { name: l.name, at: l.start! };
    if (t.isMemberExpression(l) && !l.computed && t.isIdentifier(l.property)) return { name: l.property.name, at: l.property.start! };
    if (t.isMemberExpression(l) && t.isStringLiteral(l.property)) return { name: l.property.value, at: l.property.start! };
  }
  const key = f.isObjectMethod() ? n.key : p?.isObjectProperty() ? p.node.key : null;
  if (key && t.isIdentifier(key)) return { name: key.name, at: key.start ?? 0 };
  if (key && t.isStringLiteral(key)) return { name: key.value, at: key.start ?? 0 };
  return null;
}

/**
 * 代码里解密函数的候选：名字像解密的函数（AESDecrypt、decryptData、decode……），以及函数体里调用了
 * CryptoJS.AES.decrypt 一类、或 x.decrypt(…)（JSEncrypt）的有名字的函数。只收至少一个参数的
 */
export function decryptCandidates(ast: File): DecryptCandidate[] {
  const out = new Map<number, DecryptCandidate>();
  const add = (f: NodePath<t.Function>, why: string, rank: number): void => {
    const nm = fnName(f);
    if (!nm || f.node.params.length === 0 || f.node.start == null || f.node.end == null || NOT_DECRYPT.test(nm.name)) return;
    const had = out.get(f.node.start);
    if (!had || had.rank > rank) out.set(f.node.start, { label: nm.name, at: nm.at, start: f.node.start, end: f.node.end, why, rank, params: f.node.params.length });
  };
  const strong = (name: string): number => (/de(crypt|cipher)|解密/i.test(name) ? 0 : 2);
  // 2026-12-05 ccprec：解密函数压缩后叫 k，只在 { decrypt: k } 里有名字（crypto-detect.ts 的 publishedNames）
  const pub = publishedNames(ast);
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const nm = fnName(p);
      if (nm && DECRYPT_NAME.test(nm.name)) { add(p, '名字像解密函数', strong(nm.name)); return; }
      const al = p.node.start != null ? (pub.get(p.node.start) ?? []).find((x) => DECRYPT_NAME.test(x) && !NOT_DECRYPT.test(x)) : undefined;
      if (al) add(p, '对外叫 ' + al + '（名字像解密函数）', strong(al));
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isMemberExpression(c) || c.computed || !t.isIdentifier(c.property, { name: 'decrypt' })) return;
      const lib = t.isMemberExpression(c.object) && !c.object.computed && t.isIdentifier(c.object.property) && CIPHERS.test(c.object.property.name) ? c.object.property.name : null;
      // 往外找第一个有名字的函数
      for (let f = p.getFunctionParent(); f; f = f.parentPath?.getFunctionParent() ?? null) {
        if (fnName(f)) { add(f, lib ? '里面调用了 ' + lib + '.decrypt' : '里面调用了 .decrypt(…)', 1); break; }
      }
    },
  } as any);
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.start - b.start);
}

/** 十六进制的 SHA-256（返回内容的身份，Skill：先固定原始内容） */
export async function sha256Hex(text: string | Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', (typeof text === 'string' ? new TextEncoder().encode(text) : text) as BufferSource);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 从函数外面（别的帧、全局）取到这个函数的写法：声明或变量的名字、赋值左边的写法、对象字面量里的方法写成 对象.键。
 * 原文 [s, e) 对应的函数（范围里最外层的）；取不到时 null
 */
export function outsideRefFor(ast: File, source: string, s: number, e: number): string | null {
  return outsideRefsFor(ast, source, [{ start: s, end: e }])[0].ref;
}

export interface OutsideRef {
  /** 从函数外面取到它的写法；取不到时 null */
  ref: string | null;
  /** 范围里嵌套的函数（只留最外面的）：定义位置落在这些里面的不是这个函数自己 */
  nested: { start: number; end: number }[];
}

/**
 * 几个函数一起算（整棵语法树只走一遍；一个个算时每个候选都要走一遍，840 KB 的脚本每遍 0.4 秒）。
 * nested 与 function-export.ts 的 offsetDirectlyIn 判断的是同一件事，结果是普通数据，可以在线程之间传
 */
export function outsideRefsFor(ast: File, source: string, items: { start: number; end: number }[]): OutsideRef[] {
  const fns: (NodePath<t.Function> | null)[] = items.map(() => null);
  const nested: { start: number; end: number }[][] = items.map(() => []);
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (n.start < it.start || n.end > it.end) continue;
        const cur = fns[i];
        if (!cur || n.start < cur.node.start!) fns[i] = p;
        // 先序遍历：外层的函数先到，已经被收下的范围包住的不用再收
        if (n.start > it.start && !nested[i].some((x) => n.start! >= x.start && n.end! <= x.end)) nested[i].push({ start: n.start, end: n.end });
      }
    },
  } as any);
  return items.map((_, i) => ({ ref: fns[i] ? refOfFunction(fns[i]!, source) : null, nested: nested[i] }));
}

function refOfFunction(f: NodePath<t.Function>, source: string): string | null {
  const n = f.node as any;
  const text = (x: t.Node): string => source.slice(x.start!, x.end!);
  const p = f.parentPath;
  if (f.isFunctionDeclaration() && n.id) return n.id.name;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id) && p.node.init === n) return p.node.id.name;
  if (p?.isAssignmentExpression() && p.node.right === n) return t.isIdentifier(p.node.left) || t.isMemberExpression(p.node.left) ? text(p.node.left) : null;
  const prop = f.isObjectMethod() ? f : p?.isObjectProperty() && p.node.value === n ? p : null;
  if (!prop) return null;
  const pn = prop.node as t.ObjectProperty | t.ObjectMethod;
  const key = !pn.computed && t.isIdentifier(pn.key) ? pn.key.name : t.isStringLiteral(pn.key) ? pn.key.value : null;
  if (key === null) return null;
  const obj = prop.parentPath;
  const holder = obj?.parentPath;
  let base: string | null = null;
  if (holder?.isVariableDeclarator() && t.isIdentifier(holder.node.id) && holder.node.init === obj!.node) base = holder.node.id.name;
  else if (holder?.isAssignmentExpression() && holder.node.right === obj!.node && (t.isIdentifier(holder.node.left) || t.isMemberExpression(holder.node.left))) base = text(holder.node.left);
  if (!base) return null;
  return t.isValidIdentifier(key) ? base + '.' + key : base + '[' + JSON.stringify(key) + ']';
}
