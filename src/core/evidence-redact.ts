/** 证据包的请求副本。headers/cookies 可直接用面板的有序列表，也可用名字到值的映射。 */
type NamedValue = { name: string; value: string };
type Fields = readonly NamedValue[] | Readonly<Record<string, string>>;
type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
type Area = 'query' | 'header' | 'cookie' | 'body';
type Names = readonly string[] | ReadonlySet<string>;

export type EvidenceKeep = Partial<Record<Area, Names>>;
export interface EvidenceRequest {
  method: string;
  url: string;
  headers?: Fields | null;
  cookies?: Fields | null;
  /** 原始表单、JSON 文本、普通文本，或已经解析的 JSON。 */
  body?: Json;
  redacted?: readonly string[];
}

type OutputBody<T> = T extends string ? string : T extends readonly Json[] ? Json[] :
  T extends object ? Record<string, Json> : T;
type OutputFields<T> = T extends readonly NamedValue[] ? NamedValue[] :
  T extends Readonly<Record<string, string>> ? Record<string, string> : T;
type EvidenceResult<R extends EvidenceRequest> = { method: string; url: string; redacted: string[] } & {
  [K in keyof R as K extends 'headers' | 'cookies' | 'body' ? K : never]:
    K extends 'body' ? OutputBody<R[K]> : OutputFields<R[K]>;
};

/** 名字拆成小写的词：loginPwd → login pwd，db_PWD_2 → db pwd 2，devicePINCode → device pin code */
function nameWords(name: string): string[] {
  return name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
}
// 2026-12-09 7a 复核：原来按子串认（/password|pwd|pass|secret|pin/），shipping、pinyin、passport、opinion 都算密码，
// 密码又压过 keep，名字碰巧这样的算法输入会被抹掉、本地验证用不了。改成按词认。
// 12-10（DeepSeek 任务 C 找出的漏）：连写的 loginpass、devicepin、clientsecret 认词尾；password、passwd、pwd 在哪都认；
// 中文名（密码、口令）也认；secretary、bypass、compass、spin 这类普通词不算。名字先按 URL 解码再认（JSON 里的键可能还是 %E5…）
function plainName(name: string): string {
  try { return decodeURIComponent(name); } catch { return name; }
}
const PASSWORD_WORDS = new Set(['password', 'passwd', 'pwd', 'pass', 'passcode', 'passphrase', 'secret', 'pin', 'pincode']);
const PASSWORD_TAIL = /(pass|passcode|passphrase|pin|pincode|secret)$/;
const NOT_PASSWORD = new Set(['bypass', 'compass', 'trespass', 'surpass', 'overpass', 'underpass', 'spin', 'kingpin', 'hairpin', 'tailspin']);
const isPassword = (raw: string): boolean => {
  const name = plainName(raw);
  return /password|passwd|pwd|passcode|passphrase|pincode|密码|口令/i.test(name)
    || nameWords(name).some((w) => PASSWORD_WORDS.has(w) || (PASSWORD_TAIL.test(w) && !NOT_PASSWORD.has(w)));
};
/** 名字像密码（证据包里这种字段的值连 keep 也不留） */
export const isPasswordName = (name: string): boolean => isPassword(name);
// 用户名一类：原来只认整个名字（mobileNo、phoneNumber、user_name 的值整段留着），现在按词认，连写的常见几种和中文名也认。
// 请求头里 user、mobile 只在最后一个词才算（X-User、X-Mobile 算；User-Agent、X-Mobile-Version 不算）
const IDENTITY_WORDS = new Set(['username', 'user', 'uname', 'account', 'acct', 'phone', 'mobile', 'tel', 'cellphone', 'email', 'mail']);
const IDENTITY_TEXT = /username|phone|email|mobile|手机|电话|邮箱|邮件|账号|帐号|账户|帐户|用户名/i;
// 连写的：account、uname、mail 在哪都算（认错只是把没 keep 的值截成 3***2），tel 只认词尾（hotel、intel 除外），user 认词头词尾
const IDENTITY_TAIL = /(mail|account|acct|user|uname)$/;
const IDENTITY_RUN = (w: string): boolean => /account|acct|uname|mail/.test(w) || (/tel$/.test(w) && !/^(hotel|intel|motel)$/.test(w)) || /^user|user$/.test(w);
const isIdentity = (raw: string, area: Area): boolean => {
  const name = plainName(raw);
  const words = nameWords(name);
  if (area === 'header') {
    const last = words[words.length - 1];
    return /[\u4e00-\u9fff]/.test(name) ? IDENTITY_TEXT.test(name)
      : words.some((w, i) => w === 'user' || w === 'mobile' ? i === words.length - 1 || (w === 'mobile' && /^(no|num|number)$/.test(words[i + 1])) : IDENTITY_WORDS.has(w) || /username|phone|email/.test(w) || IDENTITY_RUN(w))
        || (last !== undefined && IDENTITY_TAIL.test(last) && last !== 'user');
  }
  return IDENTITY_TEXT.test(name) || words.some((w) => IDENTITY_WORDS.has(w) || IDENTITY_RUN(w));
};
/** 名字像用户名、手机号、邮箱（证据包说明文字里「名字=值」按它再抹） */
export const isIdentityName = (name: string): boolean => isIdentity(name, 'query');
const PRIVATE_HEADER = /^cookie$|token|session|auth|api[-_]?key/i;
// 像令牌的长值：标准、URL 写法的 Base64 和 JWT（. 分段）都算；= 只在末尾
const BASE64 = /^[A-Za-z0-9+/_.-]+={0,2}$/;
const LENGTH_MARK = /^<\d+ 个字符>$/;
const HEADER_MARK = /^.{0,4}…<\d+ 个字符>$/su;
const IDENTITY_MARK = /^(?:\*\*\*|.{3}\*\*\*.{2})$/su;
const PASSWORD_MARK = '<redacted>';

type Rule = 'password' | 'keep' | 'cookie' | 'header' | 'identity' | 'ordinary';

function mask(value: string, rule: Rule, recorded = false): string {
  if (rule === 'password') return PASSWORD_MARK;
  if (rule === 'keep') return value;
  if (rule === 'cookie') return recorded && LENGTH_MARK.test(value) ? value : '<' + [...value].length + ' 个字符>';
  if (rule === 'header') {
    if (recorded && HEADER_MARK.test(value)) return value;
    const chars = [...value];
    // 12-10 Codex 任务 D：短值留前 4 个字等于整个露出来；12 个字符以上才留开头（最多露三分之一）
    return (chars.length >= 12 ? chars.slice(0, 4).join('') : '') + '…<' + chars.length + ' 个字符>';
  }
  if (rule === 'identity') {
    const chars = [...value];
    return chars.length <= 5 ? '***' : chars.slice(0, 3).join('') + '***' + chars.slice(-2).join('');
  }
  return value.length >= 32 && BASE64.test(value) ? '<' + value.length + ' 个字符>' : value;
}

function fieldPath(parent: string, name: string): string {
  return /^[\w$-]+$/.test(name) ? parent + '.' + name : parent + '[' + JSON.stringify(name) + ']';
}

/** 只用 URLSearchParams 解单个槽（含 + 和损坏的百分号转义），不拿它重新序列化整条 URL。 */
function decodePart(raw: string): string {
  return new URLSearchParams('v=' + raw).get('v')!;
}

interface FormStyle { plus: boolean; lowerHex: boolean }
function formStyle(raw: string, fallback: FormStyle): FormStyle {
  const space = raw.match(/\+|%20/)?.[0];
  const escape = raw.match(/%(?:[a-f][\da-f]|\d[a-f])/i)?.[0];
  return {
    plus: space === undefined ? fallback.plus : space === '+',
    lowerHex: escape === undefined ? fallback.lowerHex : escape === escape.toLowerCase(),
  };
}

/** 用户名露出的两端连原始拼法一并保留，如 %41、%2f、+ 或直接写入的中文。 */
function identitySpelling(raw: string, masked: string): string | undefined {
  if (masked === '***') return masked;
  const chars: string[] = [];
  const utf8 = new TextEncoder();
  try {
    for (const [part] of raw.matchAll(/(?:%[\da-f]{2})+|./gisu)) {
      if (part[0] !== '%' || part.length < 3) {
        chars.push(part);
        continue;
      }
      let start = 0;
      for (const c of decodeURIComponent(part)) {
        const end = start + utf8.encode(c).length * 3;
        chars.push(part.slice(start, end));
        start = end;
      }
    }
  } catch {
    return undefined;
  }
  const spelling = chars.slice(0, 3).join('') + '***' + chars.slice(-2).join('');
  return decodePart(spelling) === masked ? spelling : undefined;
}

type Edit = (area: Area, name: string, value: string) => string;
function redactPairs(raw: string, area: 'query' | 'body', edit: Edit): string {
  const style = formStyle(raw, { plus: area === 'body', lowerHex: false });
  return raw.split('&').map(pair => {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const original = eq < 0 ? '' : pair.slice(eq + 1);
    const name = decodePart(key);
    const value = decodePart(original);
    const next = edit(area, name, value);
    if (next === value) return pair;
    const visible = isIdentity(name, area) && !isPassword(name) ? identitySpelling(original, next) : undefined;
    if (visible !== undefined) return key + '=' + visible;
    const local = formStyle(original, style);
    let encoded = encodeURIComponent(next);
    if (local.plus) encoded = encoded.replace(/%20/g, '+');
    if (local.lowerHex) encoded = encoded.replace(/%[\dA-F]{2}/g, hex => hex.toLowerCase());
    return key + '=' + encoded;
  }).join('&');
}

function redactUrl(url: string, edit: Edit): string {
  const query = url.indexOf('?');
  const hash = url.indexOf('#');
  if (query < 0 || (hash >= 0 && hash < query)) return url;
  const end = hash < 0 ? url.length : hash;
  return url.slice(0, query + 1) + redactPairs(url.slice(query + 1, end), 'query', edit) + url.slice(end);
}

function mapFields(fields: Fields | null, transform: (name: string, value: string) => string): Fields | null {
  if (fields === null) return null;
  if (Array.isArray(fields)) return fields.map(({ name, value }: NamedValue) => ({ name, value: transform(name, value) }));
  return Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, transform(name, value)]));
}

function contentTypeOf(headers: Fields | null | undefined): string {
  if (!headers) return '';
  const value = Array.isArray(headers)
    ? headers.find((h: NamedValue) => h.name.toLowerCase() === 'content-type')?.value
    : Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
  return (value ?? '').split(';', 1)[0].trim().toLowerCase();
}

/** keep.header 可保留原始 Cookie 头，但其中明确命名的密码槽仍服从密码规则。 */
function keptCookieHeader(value: string): string {
  return value.split(';').map(pair => {
    let eq = pair.indexOf('='), sep = 1;
    if (eq < 0) { eq = pair.search(/%3d/i); sep = 3; }
    return eq >= 0 && isPassword(pair.slice(0, eq).trim()) ? pair.slice(0, eq + sep) + PASSWORD_MARK : pair;
  }).join(';');
}

type BodyRule = (name: string | undefined, keptParent: boolean) => Rule;
type Replace = (path: string, before: unknown, after: string) => string;

interface BodySlot { name?: string; path: string; kept: boolean; formName?: string }
const BODY: BodySlot = { path: 'body', kept: false };

// 表单名值列表可直接传入，也可作为 JSON 文本传入。名字可能在 value 后面，条目也可能有附加属性。
function formNames(value: Json): (string | undefined)[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(v => v && typeof v === 'object' && Object.hasOwn(v, 'name') &&
    typeof v.name === 'string' && Object.hasOwn(v, 'value') ? v.name : undefined);
}

function bodyChild(parent: BodySlot, kept: boolean, key: number | string, names?: (string | undefined)[]): BodySlot {
  if (typeof key === 'number') {
    return { name: parent.name, path: parent.path + '[' + key + ']', kept, formName: parent === BODY ? names?.[key] : undefined };
  }
  if (parent.formName !== undefined && key === 'value') return { name: parent.formName, path: fieldPath('body', parent.formName), kept };
  return { name: key, path: fieldPath(parent.path, key), kept: kept || (key === 'name' && parent.formName !== undefined) };
}

/** 按原文位置改 JSON。保留未命中的转义、空白、重复键及 JS 无法精确表示的数字。调用方先用 JSON.parse 验证语法。 */
function redactJsonText(text: string, bodyRule: BodyRule, replace: Replace, names?: (string | undefined)[]): string {
  const tokens = text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
  const take = () => tokens.next().value!;
  const stack: { slot: BodySlot; object: boolean; kept: boolean; index: number }[] = [];
  const pieces: string[] = [];
  let copied = 0;
  function write(start: number, end: number, value: string): void {
    pieces.push(text.slice(copied, start), JSON.stringify(value));
    copied = end;
  }
  for (let step = tokens.next(); !step.done; step = tokens.next()) {
    let first = step.value;
    if (first[0] === ',') continue;
    if (first[0] === '}' || first[0] === ']') { stack.pop(); continue; }
    const parent = stack.at(-1);
    let slot = BODY;
    if (parent) {
      if (parent.object) {
        slot = bodyChild(parent.slot, parent.kept, JSON.parse(first[0]));
        take(); // 冒号
        first = take();
      } else {
        slot = bodyChild(parent.slot, parent.kept, parent.index++, names);
      }
    }
    const token = first[0];
    const rule = bodyRule(slot.name, slot.kept);
    if (token !== '{' && token !== '[') {
      const string = token[0] === '"';
      if (!string && rule !== 'password' && !(rule === 'identity' && /^-?\d/.test(token))) continue;
      const before: string = string ? JSON.parse(token) : token;
      const after = replace(slot.path, before, mask(before, rule));
      if (after !== before) write(first.index, first.index + token.length, after);
      continue;
    }
    if (rule === 'password') {
      let depth = 1;
      let last = first;
      while (depth) {
        last = take();
        if (last[0] === '{' || last[0] === '[') depth++;
        if (last[0] === '}' || last[0] === ']') depth--;
      }
      write(first.index, last.index + 1, replace(slot.path, undefined, PASSWORD_MARK));
    } else {
      stack.push({ slot, object: token === '{', kept: rule === 'keep', index: 0 });
    }
  }
  return pieces.length ? pieces.join('') + text.slice(copied) : text;
}

/** 复制已解析的 JSON。显式遍历栈也能处理抓取长度限制内的深层正文。 */
function redactJsonValue(root: Json, bodyRule: BodyRule, replace: Replace): Json {
  const names = formNames(root);
  const active = new Set<object>();
  const stack: { input: object; output: Json[] | Record<string, Json>; entries: Iterator<[string, Json]>; slot: BodySlot; kept: boolean }[] = [];
  function copy(value: Json, slot: BodySlot): Json {
    const rule = bodyRule(slot.name, slot.kept);
    if (rule === 'password') return replace(slot.path, value, PASSWORD_MARK);
    if (value !== null && typeof value === 'object') {
      if (active.has(value)) throw new TypeError('证据正文含循环引用，无法表示为 JSON');
      active.add(value);
      const output = Array.isArray(value) ? [] : {};
      stack.push({ input: value, output, entries: Object.entries(value).values(), slot, kept: rule === 'keep' });
      return output;
    }
    if (typeof value === 'string' || (typeof value === 'number' && rule === 'identity')) {
      return replace(slot.path, value, mask(String(value), rule));
    }
    return value;
  }
  const result = copy(root, BODY);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const item = frame.entries.next();
    if (item.done) { active.delete(frame.input); stack.pop(); continue; }
    const [key, value] = item.value;
    const slot = bodyChild(frame.slot, frame.kept, Array.isArray(frame.input) ? Number(key) : key, names);
    // 包括名为 __proto__ 的普通数据字段，按输入顺序创建。
    Object.defineProperty(frame.output, key, { value: copy(value, slot), enumerable: true, writable: true, configurable: true });
  }
  return result;
}

/**
 * 返回请求副本。redacted 只列实际改变的字段路径，同名参数各自处理、路径去重。
 * 密码名优先于 keep。header 的 keep 忽略大小写，其余按原名匹配。字符数取 Unicode 码点数。
 */
/**
 * hidden：给了就把被换掉的原值收进去（证据包里的说明文字按值再抹一遍：面板的话里可能引了某个 Cookie、令牌的值）。
 * 结果的形状不变。
 */
export type HiddenSink = Set<string> | ((value: string, path: string) => void);
export function redactForEvidence<R extends EvidenceRequest>(r: R, keep?: EvidenceKeep, hidden?: HiddenSink): EvidenceResult<R>;
export function redactForEvidence(r: EvidenceRequest, keep: EvidenceKeep = {}, hidden?: HiddenSink): EvidenceRequest & { redacted: string[] } {
  const kept: Record<Area, Set<string>> = {
    query: new Set(keep.query), body: new Set(keep.body), cookie: new Set(keep.cookie),
    header: new Set(Array.from(keep.header ?? [], name => name.toLowerCase())),
  };
  const previous = new Set(r.redacted);
  const changed = new Set<string>();
  function ruleFor(area: Area, name: string | undefined, keptParent = false): Rule {
    if (name === undefined) return 'ordinary';
    if (isPassword(name)) return 'password';
    if (keptParent || kept[area].has(area === 'header' ? name.toLowerCase() : name)) return 'keep';
    if (area === 'cookie') return 'cookie';
    if (area === 'header' && PRIVATE_HEADER.test(name)) return 'header';
    return isIdentity(name, area) ? 'identity' : 'ordinary';
  }
  function replace(path: string, before: unknown, after: string): string {
    if (hidden && before !== after && before !== null && before !== undefined) {
      if (typeof hidden === 'function') hidden(String(before), path); else hidden.add(String(before));
    }
    // 只沿用当前仍可见的打码记录。上游带来的旧路径不会让新明文免检，也不会凭空出现在结果里。
    if (before !== after || (previous.has(path) &&
      (after.includes(PASSWORD_MARK) || LENGTH_MARK.test(after) || HEADER_MARK.test(after) || IDENTITY_MARK.test(after)))) {
      changed.add(path);
    }
    return after;
  }
  const edit: Edit = (area, name, value) => {
    const path = fieldPath(area, name);
    const rule = ruleFor(area, name);
    const next = rule === 'keep' && area === 'header' && name.toLowerCase() === 'cookie'
      ? keptCookieHeader(value) : mask(value, rule, previous.has(path));
    return replace(path, value, next);
  };
  const bodyRule: BodyRule = (name, keptParent) => ruleFor('body', name, keptParent);

  function body(value: Json): Json {
    if (typeof value !== 'string') return redactJsonValue(value, bodyRule, replace);
    if (value === '') return value;
    if (previous.has('body') && (LENGTH_MARK.test(value) || value === PASSWORD_MARK)) return replace('body', value, value);
    const mime = contentTypeOf(r.headers);
    if (mime.startsWith('multipart/') || /^--[^\r\n]+\r?\ncontent-disposition:\s*form-data/i.test(value)) {
      return replace('body', value, PASSWORD_MARK);
    }
    const first = value.trimStart()[0];
    if (mime === 'application/json' || mime.endsWith('+json') || first === '{' || first === '[' || first === '"') {
      let parsed: Json;
      try { parsed = JSON.parse(value); } catch { return replace('body', value, PASSWORD_MARK); }
      return redactJsonText(value, bodyRule, replace, formNames(parsed));
    }
    // 整段 Base64 的填充 = 属于值；优先于表单分隔符。
    const whole = mask(value, 'ordinary');
    if (whole !== value) return replace('body', value, whole);
    if (mime !== 'application/x-www-form-urlencoded' && !/[=&]/.test(value)) return replace('body', value, whole);
    return redactPairs(value, 'body', edit);
  }

  return {
    method: r.method,
    url: redactUrl(r.url, edit),
    ...(r.headers === undefined ? {} : { headers: mapFields(r.headers, (k, v) => edit('header', k, v)) }),
    ...(r.cookies === undefined ? {} : { cookies: mapFields(r.cookies, (k, v) => edit('cookie', k, v)) }),
    ...(r.body === undefined ? {} : { body: body(r.body) }),
    redacted: [...changed].sort(),
  };
}
