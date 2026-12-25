/**
 * 2026-12-05 用户（请求里的加密字段，截图里是 x-pid：32 个十六进制字符，原来写着「按形状推测：MD5（或其他 128 位摘要）」）：
 * 「加密方式我不要推测的，你自己去学摘要、加密这些或者结合Skill，我要确定的，不确定的就写着不确定，
 *   包括是魔改的算法也要确定是哪里魔改了」。
 *
 * 一个字段的值是怎么来的，只有核对得出来才写「确定」：
 *   - 摘要：用这次请求里的值（各个字段、正文、路径、排好序的参数串）和写入位置附近的字面量，按常见的拼法在本地用标准实现
 *     （algo-kit.ts）重算；算出来与线上的值一个字符不差，算法和输入的拼法就都确定了。
 *   - 改过的摘要：脚本里像标准算法的常量有几个与标准不同（crypto-detect.ts 找到的）——把标准实现的这几个常量换掉，
 *     用同一个固定输入算出来的结果与页面的函数相同，才说「改的就是这几处」；不相同就说明别处也改了，照实写不确定。
 * 长度只说明「可能是什么」（32 个十六进制字符是 16 个字节，MD5 的输出是这么长，别的 128 位的值也是），不拿它当结论。
 *
 * Skill：references/crypto-patterns.md（Fixed-input validation loop；Modified standard algorithms 先核对魔数；
 * 签名常见的拼法：固定格式、排序后的参数串、JSON 正文、竖线分隔）。
 */
import {
  type Bytes, utf8Bytes, utf8Text, hexOf, hexBytes, base64Bytes, base64Canonical, base64Of, hmac, type DigestName, DIGESTS, type ConstSwap, swappedDigest,
  MD5_SHIFTS, SWAPPABLE, initOf,
} from './algo-kit.js';
import type { CryptoFinding } from './crypto-detect.js';
import { msTimestampNear } from './value-history.js';
import type { WireField } from './semantic-names.js';

/** 值的写法：只是事实（多少个字符、怎么编码的、解码后多少字节） */
export interface ValueShape {
  /** 整个值是一段十六进制 / Base64 时解码后的字节；UUID、JWT、分成几段的不算（不当摘要、密文去核对） */
  bytes: Bytes | null;
  enc: 'hex' | 'HEX' | 'base64' | 'base64url' | null;
  text: string;
  /** 是 JWT：头部、载荷只是 Base64 编码，算法写在头部里 */
  jwt?: JwtParts;
  /** 用分隔符拼起来、其中一段是时间戳的（易盾的 fp：…:1796571030483）：时间戳的毫秒数 */
  stamp?: { ms: number };
}
/**
 * 2026-12-06 用户转来的易盾报告：fp 是 190 个字符，面板只写「190 个字符」，没说末尾那段是时间戳。
 * 用一种分隔符分成 2 到 8 段、其中一段是 10 位（秒）或 13 位（毫秒）时间戳的：各段多长、哪一段是时间戳。
 * 时间戳要与 near（发请求的时间）相差不到一天（msTimestampNear）：10 位的账号 ID（uid:1669879400）、小数（0.1765432109）不算
 */
export function stampedParts(v: string, near: number): { sep: string; lens: number[]; index: number; ms: number; unit: '秒' | '毫秒' } | null {
  for (const sep of [':', '|', '_', ',', ';', '~', '.', '-', '#', '&']) {
    if (!v.includes(sep)) continue;
    const parts = v.split(sep);
    if (parts.length < 2 || parts.length > 8) continue;
    // 全是数字、用 . 分的是小数或版本号
    if (sep === '.' && parts.every((x) => /^\d+$/.test(x))) continue;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!/^\d{10}$|^\d{13}$/.test(p)) continue;
      const ms = p.length === 13 ? Number(p) : Number(p) * 1000;
      if (msTimestampNear(String(ms), near) === null) continue;
      return { sep, lens: parts.map((x) => x.length), index: i, ms, unit: p.length === 13 ? '毫秒' : '秒' };
    }
  }
  return null;
}
const two = (n: number): string => String(n).padStart(2, '0');
/** 本地时间：2026-12-06 23:30:30 */
export function localTime(ms: number): string {
  const d = new Date(ms);
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
}
/** JWT 的三段：头部和载荷解码后的 JSON 文本、头部写的算法、被签名的那一段（头部.载荷）、签名的字节 */
export interface JwtParts { header: string; payload: string; alg: string; algName: string | null; signed: string; sig: Bytes }
const JWT_ALG: Record<string, string> = {
  HS256: 'HMAC-SHA-256', HS384: 'HMAC-SHA-384', HS512: 'HMAC-SHA-512',
  RS256: 'RSA（PKCS#1 v1.5）加 SHA-256', RS384: 'RSA（PKCS#1 v1.5）加 SHA-384', RS512: 'RSA（PKCS#1 v1.5）加 SHA-512',
  PS256: 'RSA-PSS 加 SHA-256', PS384: 'RSA-PSS 加 SHA-384', PS512: 'RSA-PSS 加 SHA-512',
  ES256: 'ECDSA（P-256）加 SHA-256', ES384: 'ECDSA（P-384）加 SHA-384', ES512: 'ECDSA（P-521）加 SHA-512', EdDSA: 'EdDSA', none: '没有签名',
};
function jwtOf(v: string): JwtParts | null {
  const m = /^(?:Bearer\s+)?(eyJ[A-Za-z0-9_-]+)\.(eyJ[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/i.exec(v);
  if (!m) return null;
  const part = (x: string): string | null => { const b = base64Bytes(x); const t = b ? utf8Text(b) : null; if (t === null) return null; try { const o = JSON.parse(t); return o && typeof o === 'object' ? t : null; } catch { return null; } };
  const header = part(m[1]), payload = part(m[2]);
  if (header === null || payload === null) return null;
  const alg = String((JSON.parse(header) as { alg?: unknown }).alg ?? '');
  return { header, payload, alg, algName: JWT_ALG[alg] ?? null, signed: m[1] + '.' + m[2], sig: (m[3] ? base64Bytes(m[3]) : null) ?? new Uint8Array(0) };
}
/** JWT 用 HMAC 签名时：这些字面量里有没有哪个当密钥正好算出它的签名（有：这个 JWT 是页面自己签的，密钥就是它） */
export function jwtKeyAmong(jwt: JwtParts, salts: Atom[]): Atom | null {
  const algo = ({ HS256: 'SHA-256', HS384: 'SHA-384', HS512: 'SHA-512' } as Record<string, DigestName>)[jwt.alg];
  if (!algo || jwt.sig.length !== DIGESTS[algo].size) return null;
  const msg = utf8Bytes(jwt.signed);
  for (const a of salts) {
    if (!a.text.length || a.text.length > 512) continue;
    const keys = [utf8Bytes(a.text), ...(base64Bytes(a.text) && a.text.length >= 16 ? [base64Bytes(a.text)!] : [])];
    for (const k of keys) { const d = hmac(algo, k, msg); if (d.every((x, i) => x === jwt.sig[i])) return a; }
  }
  return null;
}
/** near：发这个请求的时间（毫秒）。给了才认分段里的时间戳 */
/** 前面带一小段字母前缀（WEB_、android-、ios）的 UUID：前缀和版本位；不是的给 null */
export function prefixedUuid(value: string): { prefix: string; version: string } | null {
  const m = /^([A-Za-z][A-Za-z0-9]{0,15}[_-]?)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-([0-9a-fA-F])[0-9a-fA-F]{3}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.exec(value.trim());
  return m ? { prefix: m[1], version: m[3] } : null;
}
export function valueShape(value: string, near?: number): ValueShape {
  const v = value.trim();
  // UUID 的写法：8-4-4-4-12；第三段的第一位是版本
  const uu = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-([0-9a-fA-F])[0-9a-fA-F]{3}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.exec(v);
  if (uu) return { bytes: null, enc: null, text: '36 个字符，UUID 的写法（32 个十六进制字符分成 5 段）' + (uu[1] === '4' ? '，版本位是 4：按 UUID 的规范，这一版是随机生成的' : /[1-8]/.test(uu[1]) ? '，版本位是 ' + uu[1] : '') };
  // 2026-12-07 gdtv.cn 的 x-itouchtv-device-id：「WEB_」后面接一个 UUID，共 40 个字符。字母、数字、_、- 都在 Base64 的 URL 写法里，
  // 原来按 Base64 解成了 30 个字节，写成「Base64（URL 写法）」，像是密文
  const pu = prefixedUuid(v);
  if (pu) return { bytes: null, enc: null, text: v.length + ' 个字符，「' + pu.prefix + '」后面接一个 UUID（32 个十六进制字符分成 5 段）' + (pu.version === '4' ? '，版本位是 4：按 UUID 的规范，这一版是随机生成的' : /[1-8]/.test(pu.version) ? '，版本位是 ' + pu.version : '') };
  const jwt = jwtOf(v);
  if (jwt) return { bytes: null, enc: null, text: v.length + ' 个字符，' + (/^Bearer\s/i.test(v) ? 'Bearer 后面是 ' : '') + 'JWT 的写法（三段 Base64 用 . 连着：头部、载荷、签名）', jwt };
  // 几段十六进制用 - : . 连着：不是一整段编码
  const segs = v.split(/[-:.]/);
  if (segs.length >= 3 && segs.every((x) => /^[0-9a-fA-F]{4,}$/.test(x)) && /[a-fA-F]/.test(v) && v.length - segs.length + 1 >= 24) {
    return { bytes: null, enc: null, text: v.length + ' 个字符，' + segs.length + ' 段十六进制用「' + v[segs[0].length] + '」连着（各段 ' + segs.map((x) => x.length).join('、') + ' 个字符）' };
  }
  if (/^\d+$/.test(v)) {
    // 2026-12-07 gdtv 的 X-ITOUCHTV-Ca-Timestamp：整个值就是一个时间戳（13 位毫秒、10 位秒），与 near（发请求的时间）差不到一天。原来只写「13 个字符，全是数字」
    const ms = near === undefined ? null : v.length === 13 ? Number(v) : v.length === 10 ? Number(v) * 1000 : null;
    if (ms !== null && near !== undefined && msTimestampNear(String(ms), near) !== null) return { bytes: null, enc: null, text: v.length + ' 个字符，' + (v.length === 13 ? '毫秒' : '秒级') + '时间戳（' + localTime(ms) + '）', stamp: { ms } };
    return { bytes: null, enc: null, text: v.length + ' 个字符，全是数字' };
  }
  const hx = v.length >= 8 ? hexBytes(v) : null;
  if (hx) return { bytes: hx, enc: /[A-F]/.test(v) && !/[a-f]/.test(v) ? 'HEX' : 'hex', text: v.length + ' 个字符，十六进制' + (/[A-F]/.test(v) && !/[a-f]/.test(v) ? '（大写）' : '') + '，' + hx.length + ' 个字节' };
  const b = v.length >= 12 ? base64Canonical(v) : null;
  if (b) return { bytes: b, enc: /[-_]/.test(v) ? 'base64url' : 'base64', text: v.length + ' 个字符，Base64' + (/[-_]/.test(v) ? '（URL 写法）' : '') + '，解码后 ' + b.length + ' 个字节' };
  const st = near === undefined ? null : stampedParts(v, near);
  if (st) {
    const parts = st.lens.map((n, i) => (i === st.index ? '第 ' + (i + 1) + ' 段是' + st.unit + '时间戳（' + localTime(st.ms) + '）' : '第 ' + (i + 1) + ' 段 ' + n + ' 个字符'));
    return { bytes: null, enc: null, text: v.length + ' 个字符，用「' + st.sep + '」分成 ' + st.lens.length + ' 段：' + parts.join('，'), stamp: { ms: st.ms } };
  }
  return { bytes: null, enc: null, text: v.length + ' 个字符' };
}

/** 输出是这么多字节的标准摘要（只用来决定去重算哪几种，不是结论） */
const BY_SIZE: Record<number, DigestName[]> = { 4: ['CRC32'], 16: ['MD5'], 20: ['SHA-1'], 28: ['SHA-224'], 32: ['SHA-256', 'SM3'], 48: ['SHA-384'], 64: ['SHA-512'] };
export function digestsOfSize(bytes: number): DigestName[] { return BY_SIZE[bytes] ?? []; }
/** 2026-12-25：输出同样长、少见的几种。常见的都对不上才试，另给时间，不占常见的 */
const RARE: Record<number, DigestName[]> = { 20: ['RIPEMD-160'], 32: ['SHA3-256', 'Keccak-256'], 64: ['SHA3-512', 'Keccak-512'] };
export function rareDigests(bytes: number): DigestName[] { return RARE[bytes] ?? []; }
const RARE_MS = 500;
/**
 * 2026-12-25：十六进制的值也可能是摘要里截取的一段（md5(x).substr(0, 20)、sha256(x).slice(0, 32)）。
 * 至少 8 个字节（16 个字符、64 位）才算：几十万次重算里碰巧相同的可能可以不计
 */
const MIN_CUT_BYTES = 8;
const CUT_FROM: DigestName[] = ['MD5', 'SHA-1', 'SHA-256', 'SM3', 'SHA-224', 'SHA-384', 'SHA-512'];
export const cutDigests = (bytes: number): DigestName[] => (bytes < MIN_CUT_BYTES ? [] : CUT_FROM.filter((n) => DIGESTS[n].size > bytes));
/** 这个值的长度值不值得拿摘要去重算：正好是一种摘要的长度，或者是十六进制、可能是截取的一段 */
export function canBeDigest(shape: ValueShape): boolean {
  const n = shape.bytes?.length ?? 0;
  return !!shape.enc && (!!digestsOfSize(n).length || ((shape.enc === 'hex' || shape.enc === 'HEX') && !!cutDigests(n).length));
}

/** 要重算的一种摘要：标准的，或把几个常量换掉的 */
export interface DigestKind {
  name: string;
  fn: (m: Bytes) => Bytes;
  size: number;
  /** HMAC 用的分组长度 */
  block: number;
  /** 改过的：改了哪几处（显示用） */
  changes?: string[];
  /** 2026-12-14（match/1）改过的：是哪种标准算法、换了哪几个常量（第 5 步写进管线的摘要那一步，换一页时照样能算） */
  alg?: DigestName;
  swaps?: ConstSwap[];
  /** 2026-12-25：改过的 MD5 左移位数（16 个） */
  shifts?: number[];
}
const kindOf = (n: DigestName): DigestKind => ({ name: n, fn: DIGESTS[n].fn, size: DIGESTS[n].size, block: DIGESTS[n].block });
function hmacWith(k: DigestKind, key: Bytes, msg: Bytes): Bytes {
  let kk = key.length > k.block ? k.fn(key) : key;
  if (kk.length < k.block) { const p = new Uint8Array(k.block); p.set(kk); kk = p; }
  const i = new Uint8Array(k.block + msg.length), o = new Uint8Array(k.block + k.size);
  for (let x = 0; x < k.block; x++) { i[x] = kk[x] ^ 0x36; o[x] = kk[x] ^ 0x5c; }
  i.set(msg, k.block);
  o.set(k.fn(i), k.block);
  return k.fn(o);
}

/** 和标准不一样、可以换成代码里的写法拿去算的 */
export const isChanged = (f: CryptoFinding): boolean => (f.status === 'modified' && f.modified.length > 0) || !!f.order || !!f.shifts;

const hex8 = (n: number): string => '0x' + (n >>> 0).toString(16).padStart(8, '0');
/**
 * 脚本里像标准摘要、但有常量与标准不同的：把标准实现的这些常量换成脚本里的，得到一个可以在本地算的变体。
 * 同一个函数里同一种算法的几组常量（轮常量、初始值）合成一个变体。只支持常量是参数的那几种（MD5、SHA-1、SHA-256、SM3）
 */
export function variantsFromFindings(findings: CryptoFinding[]): DigestKind[] {
  const out: DigestKind[] = [];
  const groups = new Map<string, CryptoFinding[]>();
  for (const f of findings) {
    if (!isChanged(f) || !SWAPPABLE.includes(f.algo as DigestName)) continue;
    const k = f.algo + '@' + (f.fn ? f.fn.start : -1);
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  // 2026-12-25：轮常量和初始值写在不同的函数里、都改过的：各算各的之外，合在一起的也试
  for (const algo of SWAPPABLE) { const own = [...groups].filter(([k]) => k.startsWith(algo + '@')); if (own.length > 1) groups.set(algo + '@all', own.flatMap(([, l]) => l)); }
  for (const [k, list] of groups) {
    const algo = k.split('@')[0] as DigestName;
    const swaps: ConstSwap[] = [];
    const changes: string[] = [];
    for (const f of list) for (const m of f.modified) {
      swaps.push({ from: m.expected >>> 0, to: m.found >>> 0, ...(m.text ? { text: m.text } : {}) });
      changes.push(f.part + '里的 ' + hex8(m.expected) + ' 改成了 ' + (m.text ? m.text + '（按 32 位算是 ' + hex8(m.found) + '）' : hex8(m.found)));
    }
    // 2026-12-25：初始值换了先后的，按位置换成代码里的；左移位数改过的（同一个脚本里各处记的是同一份）
    for (const f of list) if (f.order) {
      initOf(algo).forEach((v, i) => { if ((v >>> 0) !== f.order![i]) swaps.push({ from: v >>> 0, to: f.order![i] }); });
      changes.push(f.part + '的先后和标准不同，依次是 ' + f.order.map(hex8).join('、'));
    }
    const shifts = list.find((f) => f.shifts)?.shifts;
    if (shifts) changes.push('左移的位数是 ' + shifts.join('、') + '（标准是 ' + MD5_SHIFTS.join('、') + '）');
    // 同一个标准值换成两种不同的：说不清是哪一种，不试
    if (swaps.some((x) => swaps.some((y) => x.from === y.from && x.to !== y.to))) continue;
    const fn = swappedDigest(algo, swaps, shifts);
    if (!fn || out.some((x) => x.alg === algo && JSON.stringify([x.swaps, x.shifts]) === JSON.stringify([swaps, shifts]))) continue;
    const std = DIGESTS[algo];
    out.push({ name: '改过的 ' + algo, fn, size: std.size, block: std.block, changes, alg: algo, swaps, ...(shifts ? { shifts } : {}) });
  }
  return out;
}

/** 页面的函数对固定输入算出的结果（十六进制或 Base64）与这个变体在本地算的是不是相同 */
export function variantMatches(k: DigestKind, input: string, got: string): boolean {
  const d = k.fn(utf8Bytes(input));
  const g = got.trim();
  return g.toLowerCase() === hexOf(d) || g === base64Of(d);
}

/** 重算用的一个值 */
export interface Atom {
  /** 它是什么：query 参数 ts、请求体原文、字面量 "abc"（第 12 行） */
  label: string;
  text: string;
  /** salt：脚本里的字面量（密钥、盐）；canon：由参数拼出来的串 */
  kind: 'field' | 'whole' | 'canon' | 'salt';
  /** 2026-12-10（mashangpa 第 4 题）写成管线用。field：哪个字段、在哪；canon 里「只把值连起来」的：是哪几个字段的值、按什么先后 */
  name?: string;
  where?: string;
  fields?: string[];
  order?: 'sorted' | 'given';
  /** 2026-12-24（导出签名函数，sign-export.ts）：whole、canon 是怎么从请求得到的，换一个请求照着再拼一次 */
  how?: AtomHow;
}
/**
 * list：参数拼成一串（join：'k=v&' 之间有 &，'k=v' 之间没有，'kv' 名字和值直接连，'v' 只有值；skipEmpty：去掉空值）；
 * body、search：请求体、查询串的原文，without：去掉要算的这个字段；别的是整段的地址、路径、方法
 */
export type AtomHow =
  | { k: 'list'; from: 'query' | 'body' | 'both'; order: 'sorted' | 'given'; join: 'k=v&' | 'k=v' | 'kv' | 'v'; skipEmpty?: true }
  | { k: 'body' | 'search'; without?: true }
  | { k: 'path' | 'path+search' | 'url' | 'method' };

const SKIP_HEADERS = /^(user-agent|accept|accept-.*|content-type|content-length|referer|origin|host|connection|cache-control|pragma|sec-.*|upgrade-insecure-requests|x-requested-with|if-.*|range|dnt|priority)$/i;
const WHERE: Record<string, string> = { query: 'query 参数 ', body: '请求体字段 ', form: '表单字段 ', header: '请求头 ', cookie: 'Cookie ' };

/**
 * 这次请求里可以拿来重算的值：别的字段的值、正文原文、查询串、路径、整个地址，和由参数拼出来的串
 * （按名字排序的 k=v&k=v、去掉空值的、只拼值的、原来顺序的、k=v 之间不加 & 的；都不含这个字段自己）
 * 2026-12-06 kugou（complexsearch 的 signature）：MD5(字面量 + 参数按名字排序拼成 k=vk=v + 同一个字面量)，k=v 之间什么都不加。
 * 原来只有 k=v&k=v 和 kv 直接连，重算不出来，就写了「不确定」
 */
export function requestAtoms(fields: WireField[], req: { method: string; url: string; postData?: string }, self: WireField): Atom[] {
  const out: Atom[] = [];
  const seen = new Set<string>();
  const add = (label: string, text: string, kind: Atom['kind'], more: Partial<Atom> = {}): void => {
    if (!text || text.length > 65536 || seen.has(text) || text === self.value) return;
    seen.add(text);
    out.push({ label, text, kind, ...more });
  };
  const isSelf = (f: WireField): boolean => f.where === self.where && f.path === self.path;
  const params = fields.filter((f) => (f.where === 'query' || f.where === 'body' || f.where === 'form') && !isSelf(f) && !/[.[]/.test(f.path));
  // 由参数拼出来的串：查询串的、正文的、两处合起来的
  const sets: [string, WireField[], 'query' | 'body' | 'both'][] = [];
  const q = params.filter((f) => f.where === 'query'), b = params.filter((f) => f.where !== 'query');
  if (q.length) sets.push(['query 参数', q, 'query']);
  if (b.length) sets.push(['请求体字段', b, 'body']);
  if (q.length && b.length) sets.push(['query 参数和请求体字段', params, 'both']);
  /** k=vk=v 的几种：等整段的值（正文原文、查询串、路径、地址）都加完再加 */
  const joined: [string, string, AtomHow][] = [];
  for (const [what, list, from] of sets) {
    const how = (order: 'sorted' | 'given', join: 'k=v&' | 'k=v' | 'kv' | 'v', skipEmpty = false): { how: AtomHow } => ({ how: { k: 'list', from, order, join, ...(skipEmpty ? { skipEmpty: true as const } : {}) } });
    const sorted = [...list].sort((x, y) => (x.field < y.field ? -1 : x.field > y.field ? 1 : 0));
    const nonEmpty = sorted.filter((f) => f.value !== '');
    add(what + '按名字排序拼成 k=v&k=v', sorted.map((f) => f.field + '=' + f.value).join('&'), 'canon', how('sorted', 'k=v&'));
    if (nonEmpty.length !== sorted.length) add(what + '（去掉空值）按名字排序拼成 k=v&k=v', nonEmpty.map((f) => f.field + '=' + f.value).join('&'), 'canon', how('sorted', 'k=v&', true));
    add(what + '按名字排序、名字和值直接连起来', sorted.map((f) => f.field + f.value).join(''), 'canon', how('sorted', 'kv'));
    add(what + '按名字排序、只把值连起来', sorted.map((f) => f.value).join(''), 'canon', { fields: sorted.map((f) => f.path), order: 'sorted', ...how('sorted', 'v') });
    add(what + '按原来的顺序拼成 k=v&k=v', list.map((f) => f.field + '=' + f.value).join('&'), 'canon', how('given', 'k=v&'));
    add(what + '按原来的顺序、只把值连起来', list.map((f) => f.value).join(''), 'canon', { fields: list.map((f) => f.path), order: 'given', ...how('given', 'v') });
    joined.push([what + '按名字排序拼成 k=vk=v', sorted.map((f) => f.field + '=' + f.value).join(''), how('sorted', 'k=v').how]);
    if (nonEmpty.length !== sorted.length) joined.push([what + '（去掉空值）按名字排序拼成 k=vk=v', nonEmpty.map((f) => f.field + '=' + f.value).join(''), how('sorted', 'k=v', true).how]);
    joined.push([what + '按原来的顺序拼成 k=vk=v', list.map((f) => f.field + '=' + f.value).join(''), how('given', 'k=v').how]);
  }
  let u: URL | null = null;
  try { u = new URL(req.url); } catch { u = null; }
  if (req.postData) {
    add('请求体原文', req.postData, 'whole', { how: { k: 'body' } });
    // 正文是 JSON、这个字段在正文里：去掉它之后的 JSON
    if (self.where === 'body' && !/[.[]/.test(self.path)) {
      try { const o = JSON.parse(req.postData); if (o && typeof o === 'object' && !Array.isArray(o) && self.field in o) { delete o[self.field]; add('请求体（JSON）去掉 ' + self.field + ' 之后', JSON.stringify(o), 'canon', { how: { k: 'body', without: true } }); } } catch { /* 不是 JSON */ }
    }
  }
  if (u) {
    if (u.search.length > 1) {
      add('查询串原文', u.search.slice(1), 'whole', { how: { k: 'search' } });
      if (self.where === 'query') add('查询串去掉 ' + self.field + ' 之后', u.search.slice(1).split('&').filter((p) => p.split('=')[0] !== self.field).join('&'), 'canon', { how: { k: 'search', without: true } });
    }
    add('路径', u.pathname, 'whole', { how: { k: 'path' } });
    add('路径加查询串', u.pathname + u.search, 'whole', { how: { k: 'path+search' } });
    add('完整地址', req.url, 'whole', { how: { k: 'url' } });
  }
  // 排在整段的值后面、各个字段的值前面：recomputeDigest 的 HMAC、三段的拼法只用前 6 个不是字段的值（wholes），这 6 个与原来相同
  // （审查：放在拼好的参数串后面时，没有空值的请求里第 6 个原来是请求体原文或路径，MD5(请求体 + 时间戳 + 密钥) 就算不出了）
  for (const [label, text, how] of joined) add(label, text, 'canon', { how });
  // 各个字段的值：参数在前，自己加的请求头其次，Cookie 最后
  const rest = fields.filter((f) => !isSelf(f) && f.value !== '' && f.where !== 'raw-body');
  const rank = (f: WireField): number => (f.where === 'header' ? (SKIP_HEADERS.test(f.field) ? 9 : 1) : f.where === 'cookie' ? 2 : 0);
  let cookies = 0;
  for (const f of [...rest].sort((x, y) => rank(x) - rank(y))) {
    if (rank(f) === 9 || (f.where === 'cookie' && ++cookies > 8)) continue;
    if (f.value.length > 4096) continue;
    add((WHERE[f.where] ?? '') + f.path, f.value, 'field', { name: f.path, where: f.where });
  }
  add('请求方法', req.method.toUpperCase(), 'whole', { how: { k: 'method' } });
  return out;
}

export interface DigestMatch {
  kind: DigestKind;
  /** HMAC：密钥是哪个值 */
  hmacKey?: Atom;
  /** 输入是怎么拼出来的：各段按顺序（sep 是字面写在中间的分隔符） */
  parts: (Atom | { sep: string })[];
  /** 套了两层：里面一层的摘要（十六进制）再做外面这一层；tail：里面一层的十六进制后面再接的值 */
  inner?: { kind: DigestKind; upper: boolean; tail?: Atom };
  /** 输出怎么写的 */
  output: string;
  /** 只取了摘要十六进制的一段 */
  slice?: { from: number; to: number };
}

export interface DigestSearch {
  match: DigestMatch | null;
  /** 重算了哪几种摘要（按输出的长度定的） */
  kinds: string[];
  tried: number;
  ms: number;
  timedOut: boolean;
}

const SEPS = ['', '&', '|', ':', ',', '_', '-', '.', '#', '/', '\n'];

/**
 * 盐里像密钥的在前：16～128 个字符、大小写字母和数字都有、不同的字符多；长度是密钥常见的 16、24、32、44、48、64 个字符的再往前。
 * 带空白的、只有小写字母的（普通单词）、中间夹着引号、括号、=、: 这类分隔符的（配置的一整行，里面的值另有一个片段）在后。
 * 同样像的保持原来的先后
 */
export function keyLike(salts: Atom[]): Atom[] {
  const score = (t: string): number => {
    if (/\s/.test(t) || t.length < 8 || t.length > 256) return -10;
    let s = t.length >= 16 && t.length <= 128 ? 2 : 0;
    if (/[A-Z]/.test(t)) s++;
    if (/[a-z]/.test(t)) s++;
    if (/\d/.test(t)) s++;
    if (new Set(t).size >= 10) s++;
    if (/^[a-z]+$/.test(t)) s -= 3;
    if ([16, 24, 32, 44, 48, 64].includes(t.length)) s++;
    if (/["'`,;[\]{}()<>:]|=(?!=*$)/.test(t)) s -= 2;
    return s;
  };
  return salts.map((a, i) => ({ a, i, s: score(a.text) })).sort((x, y) => y.s - x.s || x.i - y.i).map((x) => x.a);
}
const SALT_SEPS = ['', '&', '|', ':', '_'];

/** 只有 %s 占位、各占位之间是同一个分隔符的格式模板（如 %s-%s-%s-%s-%s-%s-%s） */
function sprintfTemplateOf(text: string): { places: number; sep: string } | null {
  if (text.length > 120 || !text.includes('%s')) return null;
  const parts = text.split('%s');
  const places = parts.length - 1;
  if (places < 2 || places > 12 || parts[0] || parts[parts.length - 1]) return null;
  const sep = parts[1];
  if (!sep || sep.length > 4 || parts.slice(1, -1).some((x) => x !== sep)) return null;
  return { places, sep };
}

/** 保序子集（按原子原来的先后，不重排）：从 items 里挑 1..maxLen 个 */
function orderedSubsets<T>(items: T[], maxLen: number): T[][] {
  const out: T[][] = [];
  const walk = (start: number, cur: T[]): void => {
    if (cur.length) out.push([...cur]);
    if (cur.length >= maxLen) return;
    for (let i = start; i < items.length; i++) { cur.push(items[i]); walk(i + 1, cur); cur.pop(); }
  };
  walk(0, []);
  return out;
}

/**
 * 用 atoms（请求里的值、参数拼出来的串、脚本里的字面量）按常见的拼法重算，找出与 value 完全相同的一种。
 * 找到了算法和输入就都是确定的；没找到只说明「不是这些值按这些拼法算的」。extra：脚本里改过常量的变体，一并试。
 * maxMs 是每一遍（常见的、少见的、截取的）各自的时间；totalMs：几遍加起来最多多少毫秒（不给就不限）
 */
export function recomputeDigest(value: string, atoms: Atom[], extra: DigestKind[] = [], given: { maxMs?: number; totalMs?: number; shapes?: readonly string[][] } = {}): DigestSearch {
  const until = given.totalMs === undefined ? Infinity : Date.now() + given.totalMs, opts = { ...given, until };
  const shape = valueShape(value);
  if (!shape.bytes || !shape.enc) return { match: null, kinds: [], tried: 0, ms: 0, timedOut: false };
  const n = shape.bytes.length, hexed = shape.enc === 'hex' || shape.enc === 'HEX';
  // 输出正好这么长的；十六进制且只有 8 个字节（16 个字符）时，最常见的是 MD5 的十六进制里取的一段
  const whole: TryKind[] = [...digestsOfSize(n).map(kindOf), ...extra.filter((k) => k.size === n)].map((k) => ({ k, sliced: false }));
  if (hexed && n === 8) whole.push({ k: kindOf('MD5'), sliced: true }, ...extra.filter((k) => k.size === 16).map((k) => ({ k, sliced: true })));
  let first = digestPass(value, shape, atoms, whole, opts);
  const rare: TryKind[] = first.match ? [] : rareDigests(n).map((x) => ({ k: kindOf(x), sliced: false }));
  const plus = (b: DigestSearch): DigestSearch => ({ match: b.match, kinds: [...first.kinds, ...b.kinds], tried: first.tried + b.tried, ms: first.ms + b.ms, timedOut: first.timedOut || b.timedOut });
  if (rare.length) first = plus(digestPass(value, shape, atoms, rare, { ...opts, maxMs: Math.min(opts.maxMs ?? 1500, RARE_MS) }));
  if (first.match || !hexed || Date.now() > until) return first;
  // 2026-12-25：整段的都对不上，再试更长的摘要里截取的一段。另给时间，不占整段的：普通的 MD5 签名找得和以前一样快
  const had = new Set(whole.map((x) => x.k.name));
  const cut: TryKind[] = [...cutDigests(n).map(kindOf), ...(cutDigests(n).length ? extra.filter((k) => k.size > n) : [])].filter((k) => !had.has(k.name)).map((k) => ({ k, sliced: true }));
  if (!cut.length) return first;
  const maxMs = opts.maxMs ?? 1500;
  return plus(digestPass(value, shape, atoms, cut, { ...opts, maxMs: whole.length ? Math.min(maxMs, 800) : maxMs }));
}
interface TryKind { k: DigestKind; sliced: boolean }
/** 用这几种摘要把各种拼法试一遍 */
function digestPass(value: string, shape: ValueShape, atoms: Atom[], kinds: TryKind[], opts: { maxMs?: number; until: number; shapes?: readonly string[][] }): DigestSearch {
  let t0 = Date.now();
  const began = t0;
  const maxMs = opts.maxMs ?? 1500;
  const res: DigestSearch = { match: null, kinds: [], tried: 0, ms: 0, timedOut: false };
  const done = (m: DigestMatch | null): DigestSearch => { res.match = m; res.ms = Date.now() - began; return res; };
  if (!shape.bytes || !shape.enc) return done(null);
  const want = shape.bytes, n = want.length;
  res.kinds = kinds.map((x) => x.k.name + (x.sliced ? '（取一段）' : ''));
  if (!kinds.length) return done(null);
  const output = shape.enc === 'hex' ? '十六进制（小写）' : shape.enc === 'HEX' ? '十六进制（大写）' : shape.enc === 'base64url' ? 'Base64（URL 写法）' : 'Base64';
  const wantHex = hexOf(want);
  const same = (d: Bytes): boolean => { for (let i = 0; i < n; i++) if (d[i] !== want[i]) return false; return true; };
  const enc = new Map<Atom, Bytes>();
  const B = (a: Atom): Bytes => { let b = enc.get(a); if (!b) { b = utf8Bytes(a.text); enc.set(a, b); } return b; };
  const sepB = new Map(SEPS.map((s) => [s, utf8Bytes(s)]));
  const join = (parts: (Atom | { sep: string })[]): Bytes => {
    let len = 0;
    const bs = parts.map((p) => { const b = 'sep' in p ? sepB.get(p.sep) ?? utf8Bytes(p.sep) : B(p); len += b.length; return b; });
    const o = new Uint8Array(len);
    let at = 0;
    for (const b of bs) { o.set(b, at); at += b.length; }
    return o;
  };
  let ticks = 0;
  // 一次要算好几种摘要的（截取的那一遍，里面有慢的 SHA-512）勤看钟，不然会超出给它的时间一大截
  const every = kinds.length > 3 || opts.until !== Infinity ? 15 : 255;
  const late = (): boolean => { if ((++ticks & every) === 0) { const now = Date.now(); if (now - t0 > maxMs || now > opts.until) res.timedOut = true; } return res.timedOut; };
  /** 这段输入用每一种摘要算一次（可以带 HMAC 的密钥、套两层） */
  const tryMsg = (parts: (Atom | { sep: string })[], msg: Bytes, hmacKey?: Atom): DigestMatch | null => {
    for (const { k, sliced } of kinds) {
      res.tried++;
      const d = hmacKey ? hmacWith(k, B(hmacKey), msg) : k.fn(msg);
      if (!sliced) { if (same(d)) return { kind: k, parts, output, ...(hmacKey ? { hmacKey } : {}) }; continue; }
      const at = hexOf(d).indexOf(wantHex);
      if (at >= 0) return { kind: k, parts, output, slice: { from: at, to: at + wantHex.length }, ...(hmacKey ? { hmacKey } : {}) };
    }
    return null;
  };
  const tryParts = (parts: (Atom | { sep: string })[]): DigestMatch | null => tryMsg(parts, join(parts));
  const inners: DigestKind[] = [kindOf('MD5'), kindOf('SHA-1'), kindOf('SHA-256')];
  /** 里面一层的十六进制（小写、大写）再做外面一层 */
  const tryDouble = (parts: (Atom | { sep: string })[], tail?: Atom): DigestMatch | null => {
    const msg = join(parts);
    for (const ik of inners) for (const upper of [false, true]) {
      const h = hexOf(ik.fn(msg));
      const text = utf8Bytes(upper ? h.toUpperCase() : h);
      const m = tryMsg(parts, tail ? (() => { const t = B(tail); const o = new Uint8Array(text.length + t.length); o.set(text); o.set(t, text.length); return o; })() : text);
      if (m) return { ...m, inner: { kind: ik, upper, ...(tail ? { tail } : {}) } };
    }
    return null;
  };
  const fields = atoms.filter((a) => a.kind !== 'salt');
  const salts = atoms.filter((a) => a.kind === 'salt').slice(0, 240);
  const small = fields.filter((a) => a.kind === 'field' && a.text.length <= 256).slice(0, 12);
  // 整段的值（正文原文、路径、拼好的参数串）：两段、三段的拼法里各最多用一个
  const wholes = fields.filter((a) => a.kind !== 'field' && a.text.length <= 8192).slice(0, 6);
  let m: DigestMatch | null;
  /**
   * 按行拼的签名串（API 网关的写法：请求方法、地址、时间戳……一行一个，末尾可能还有一个换行），直接取摘要或 HMAC。
   * 2026-12-07 gdtv.cn 的 X-ITOUCHTV-Ca-Signature = Base64(HMAC-SHA256(密钥, "GET\n" + 完整地址 + "\n" + 毫秒时间戳 + "\n"))，
   * 密钥是 WASM 内存里的一个串（不是请求头里的 X-ITOUCHTV-Ca-Key）。原来的拼法最多两段，三段的只用 ''、&、| 这些连，算不出。
   * 地址必有；另取一到两个短的值（时间戳在前）或请求体，排列各种先后；请求方法只放在最前。密钥：请求里的短值、像密钥的盐（最多 40 个）。
   * 最多约 840 种消息，自己限时 700 毫秒（不算进整体的超时，超了接着试后面的拼法）
   */
  const lineHead = fields.find((a) => a.label === '请求方法');
  const lineUrls = ['完整地址', '路径加查询串', '路径'].map((l) => fields.find((a) => a.label === l)).filter((a): a is Atom => !!a);
  const stamped = small.filter((a) => /^\d{10}(?:\d{3})?$/.test(a.text));
  const lineRest = [...stamped, ...small.filter((a) => !stamped.includes(a)), ...fields.filter((a) => a.label === '请求体原文' && a.text.length <= 8192)].slice(0, 5);
  const lineKeys = [...small.filter((a) => a.text.length >= 6 && a.text.length <= 128), ...keyLike(salts).slice(0, 40)];
  const tryLines = (): DigestMatch | null => {
    if (!lineUrls.length || !lineRest.length) return null;
    const deadline = Math.min(Date.now() + 700, opts.until);
    const orders: Atom[][] = [];
    for (const u of lineUrls) {
      for (const a of lineRest) orders.push([u, a], [a, u]);
      for (const a of lineRest) for (const b of lineRest) if (a !== b) orders.push([u, a, b], [a, u, b], [a, b, u]);
    }
    for (const seq of orders) for (const head of lineHead ? [true, false] : [false]) for (const tail of [true, false]) {
      const list = head ? [lineHead!, ...seq] : seq;
      const parts: (Atom | { sep: string })[] = [];
      list.forEach((a, i) => { if (i) parts.push({ sep: '\n' }); parts.push(a); });
      if (tail) parts.push({ sep: '\n' });
      const msg = join(parts);
      let hit = tryMsg(parts, msg);
      if (hit) return hit;
      for (const key of lineKeys) { if (!list.includes(key) && (hit = tryMsg(parts, msg, key))) return hit; }
      if (Date.now() > deadline) return null;
    }
    return null;
  };
  /**
   * 2026-12-25（zfcg 的 sign = MD5(SHA1(`${时间戳}_${路径}_字面量`) 的十六进制)）：照代码里读出的拼接（core/string-shapes.ts）填空位：
   * 字面量、分隔符都照代码，空位里填这次请求里的值，一层、两层都试。空位越多，拿来填的值越少。自己限时 700 毫秒，不占后面的时间
   */
  const tryShapes = (shapes: readonly string[][]): DigestMatch | null => {
    const deadline = Math.min(Date.now() + 700, opts.until), rest = fields.filter((a) => !stamped.includes(a) && a.text.length <= 8192);
    const main = rest.filter((a) => a.kind === 'whole' && a.how && ['path', 'body', 'search'].includes(a.how.k) && !('without' in a.how)), short = small.filter((a) => !stamped.includes(a));
    const uniq = (l: Atom[], max: number): Atom[] => [...new Set(l)].slice(0, max);
    const fill = [[], uniq([...stamped, ...rest], 60), uniq([...stamped, ...main, ...rest], 40), uniq([...stamped, ...main, ...short, ...rest], 14), uniq([...stamped, ...main, ...short], 7), uniq([...stamped, ...main, ...short], 5)];
    const litOf = (x: string): (Atom | { sep: string })[] => (!x ? [] : x.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 ? [salts.find((a) => a.text === x) ?? { label: '字面量 ' + JSON.stringify(x), text: x, kind: 'salt' }] : [{ sep: x }]);
    for (const texts of shapes) {
      const lits = texts.map(litOf), from = fill[texts.length - 1] ?? [], holes = texts.length - 1;
      if (!holes || !from.length) continue;
      for (let i = 0, all = from.length ** holes; i < all; i++) {
        const parts = [...lits[0]];
        for (let h = 0, k = i; h < holes; h++, k = Math.floor(k / from.length)) parts.push(from[k % from.length], ...lits[h + 1]);
        const hit = tryParts(parts) ?? tryDouble(parts);
        if (hit) return hit;
        if ((i & 63) === 0 && Date.now() > deadline) return null;
      }
    }
    return null;
  };
  // ① 单个值
  for (const a of fields) { if ((m = tryParts([a]))) return done(m); }
  // 请求里有像时间戳的短值（10、13 位数字）时，按行拼的签名串先试：它限时，后面加盐、两段、HMAC 的组合多，放在后面可能等不到
  if (stamped.length && (m = tryLines())) return done(m);
  if (opts.shapes?.length) {
    const at = Date.now();
    if ((m = tryShapes(opts.shapes))) return done(m);
    t0 += Date.now() - at;
  }
  // ② 值加盐：盐在前、在后、两头；常见的 &key=盐
  for (const a of fields) for (const s of salts) {
    for (const sep of SALT_SEPS) {
      if ((m = tryParts(sep ? [a, { sep }, s] : [a, s])) || (m = tryParts(sep ? [s, { sep }, a] : [s, a]))) return done(m);
    }
    if ((m = tryParts([s, a, s])) || (m = tryParts([a, { sep: '&key=' }, s])) || (m = tryParts([a, { sep: '&secret=' }, s])) || (m = tryParts([a, { sep: 'key=' }, s]))) return done(m);
    if (late()) return done(null);
  }
  // ③ 两个值
  for (const a of fields) for (const b of fields) {
    if (a === b) continue;
    for (const sep of SEPS) { if ((m = tryParts(sep ? [a, { sep }, b] : [a, b]))) return done(m); }
    if (late()) return done(null);
  }
  // ④a 2026-12-23 waimaoxia 登录接口 sign（Go WASM 的 sign(username, fingerprint, captchaKey, "", "", "")）：
  // HMAC-SHA256(密钥 = "waimaoxia.net-" + 请求字段 username + "-" + token + "-" + captcha_key + "---"，消息 = "waimaoxia")。
  // 密钥是「字面量模板 + 若干请求字段按顺序拼起来、缺的参数留空分隔符」，消息是另一个字面量。
  // WASM 数据里的常量统一作为 salt 传进来；模板（%s-%s-…）如果也在，就直接按占位符个数算尾部空参数。
  const compositeFields = small.filter((a) => a.kind === 'field' && (a.where === 'body' || a.where === 'form' || a.where === 'query') && a.text.length >= 1 && a.text.length <= 256).slice(0, 6);
  const literalSalts = salts.filter((a) => a.text.length >= 2 && a.text.length <= 128 && !a.text.includes('%') && !/[\s\x00-\x1f]/.test(a.text));
  const compositeTemplates: { places: number; sep: string }[] = [];
  for (const a of salts) {
    const tpl = sprintfTemplateOf(a.text);
    if (tpl && !compositeTemplates.some((x) => x.places === tpl.places && x.sep === tpl.sep)) compositeTemplates.push(tpl);
  }
  // 有关联的字面量对优先（Go 会把相同前缀共享：waimaoxia 与 waimaoxia.net；或域名与首段）
  const literalPairs: [Atom, Atom][] = [];
  for (const prefix of literalSalts) for (const message of literalSalts) {
    if (prefix === message || message.text.length > 64) continue;
    if (prefix.text.includes(message.text) || message.text.includes(prefix.text)) literalPairs.push([prefix, message]);
  }
  const compositeSubsets = orderedSubsets(compositeFields, Math.min(4, compositeFields.length));
  const tryCompositeHmac = (): DigestMatch | null => {
    if (!literalPairs.length || !compositeSubsets.length) return null;
    const attempt = (prefix: Atom, message: Atom, sep: string, trailing: number, fs: Atom[]): DigestMatch | null => {
      const keyText = prefix.text + sep + fs.map((f) => f.text).join(sep) + (sep ? sep.repeat(trailing) : '');
      const qsep = JSON.stringify(sep);
      const keyLabel = prefix.label + ' + ' + qsep + ' + ' + fs.map((f) => f.label).join(' + ' + qsep + ' + ') + (trailing && sep ? ' + ' + JSON.stringify(sep.repeat(trailing)) : '');
      const keyAtom: Atom = { label: keyLabel, text: keyText, kind: 'canon' };
      return tryMsg([message], B(message), keyAtom);
    };
    if (compositeTemplates.length) {
      for (const [prefix, message] of literalPairs) for (const tpl of compositeTemplates) for (const fs of compositeSubsets) {
        if (fs.length > tpl.places - 1) continue;
        const hit = attempt(prefix, message, tpl.sep, tpl.places - 1 - fs.length, fs);
        if (hit) return hit;
        if (late()) return null;
      }
      return null;
    }
    for (const [prefix, message] of literalPairs) for (const sep of ['-', '_', ':', '|', '.', '&', '']) for (const fs of compositeSubsets) {
      for (let trailing = 0; trailing <= 4; trailing++) {
        if (!sep && trailing) continue;
        const hit = attempt(prefix, message, sep, trailing, fs);
        if (hit) return hit;
        if (late()) return null;
      }
    }
    return null;
  };
  if ((m = tryCompositeHmac())) return done(m);
  // ④ HMAC：密钥是脚本里的字面量或请求里的短值
  const hmacParts = [...small, ...wholes];
  for (const key of [...salts.slice(0, 80), ...small.filter((a) => a.text.length >= 6 && a.text.length <= 128)]) {
    for (const a of fields) { if (a !== key && (m = tryMsg([a], B(a), key))) return done(m); }
    for (const a of hmacParts) for (const b of hmacParts) {
      if (a === b || a === key || b === key || (a.kind !== 'field' && b.kind !== 'field')) continue;
      for (const sep of ['', '&', '\n']) { const parts = sep ? [a, { sep }, b] : [a, b]; if ((m = tryMsg(parts, join(parts), key))) return done(m); }
    }
    if (late()) return done(null);
  }
  if (!stamped.length && (m = tryLines())) return done(m);
  // ⑤ 套两层：摘要的十六进制再做一次，或后面再接盐
  for (const a of fields) {
    if ((m = tryDouble([a]))) return done(m);
    for (const s of salts.slice(0, 60)) { if ((m = tryDouble([a], s)) || (m = tryDouble([a, s])) || (m = tryDouble([s, a]))) return done(m); }
    if (late()) return done(null);
  }
  // ⑥ 三个值（只用短的字段和盐）
  const three = [...small, ...wholes, ...salts.slice(0, 24)];
  const count = (k: (a: Atom) => boolean, ...xs: Atom[]): number => xs.filter(k).length;
  for (const a of three) for (const b of three) {
    if (a === b) continue;
    for (const c of three) {
      if (c === a || c === b || count((x) => x.kind === 'salt', a, b, c) > 1 || count((x) => x.kind === 'canon' || x.kind === 'whole', a, b, c) > 1) continue;
      for (const sep of ['', '&', '|', ':', ',', '_']) { if ((m = tryParts(sep ? [a, { sep }, b, { sep }, c] : [a, b, c]))) return done(m); }
      if (late()) return done(null);
    }
  }
  return done(null);
}

const quote = (s: string): string => JSON.stringify(s.length > 80 ? s.slice(0, 80) + '…' : s);
/** 输入的写法：query 参数 ts + "&" + 字面量 "abc" */
export function formulaText(m: DigestMatch): string {
  const input = m.parts.map((p) => ('sep' in p ? quote(p.sep) : p.label)).join(' + ');
  const inner = m.inner ? m.inner.kind.name + '(' + input + ') 的十六进制（' + (m.inner.upper ? '大写' : '小写') + '）' + (m.inner.tail ? ' + ' + m.inner.tail.label : '') : input;
  const call = m.hmacKey ? 'HMAC-' + m.kind.name + '(密钥 = ' + m.hmacKey.label + '，消息 = ' + inner + ')' : m.kind.name + '(' + inner + ')';
  return call + (m.slice ? ' 的十六进制的第 ' + (m.slice.from + 1) + '～' + m.slice.to + ' 个字符' : '') + '，写成' + (/^[A-Za-z]/.test(m.output) ? ' ' : '') + m.output;
}

/**
 * 2026-12-07 用户：「把加密相关参数的放一个框里包括要加密的消息什么的」。实际送进摘要的消息（各段照顺序拼起来；套了两层时是里面一层的输入）
 * 和 HMAC 的密钥，给参数框用
 */
export function formulaInput(m: DigestMatch): { message: string; key?: string; inner?: boolean } {
  const message = m.parts.map((p) => ('sep' in p ? p.sep : p.text)).join('');
  return { message, ...(m.hmacKey ? { key: m.hmacKey.text } : {}), ...(m.inner ? { inner: true } : {}) };
}

/** 各段的值（核对时照着拼） */
export function formulaValues(m: DigestMatch): string[] {
  const out: string[] = [];
  for (const p of [...m.parts, ...(m.inner?.tail ? [m.inner.tail] : []), ...(m.hmacKey ? [m.hmacKey] : [])]) if (!('sep' in p) && p.kind !== 'salt') out.push(p.label + ' = ' + quote(p.text));
  return out;
}

/** 一个固定输入用标准实现算出的结果（给「页面的函数与标准一不一样」做对照） */
export function standardDigestHex(algo: string, input: string): string | null {
  const d = (DIGESTS as Record<string, { fn: (m: Bytes) => Bytes } | undefined>)[algo];
  return d ? hexOf(d.fn(utf8Bytes(input))) : null;
}
