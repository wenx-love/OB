/**
 * 2026-12-04 用户（mashangpa，截图）：「我只要加密的请求头、Cookie、请求参数、请求体，你分类一下」。
 *
 * 请求里的字段按值的形状分出「看起来是页面算出来的」（摘要、密文、编码、签名、随机串）与明文（数字、时间戳、
 * MIME 类型、地址、普通单词）；整数另看名字（signedNumber）。只看形状、名字，是推测：用户点开一个字段，再看写入位置与断点时的值核对。
 * 标准请求头（Content-Type、X-Requested-With……）、统计脚本的 Cookie（百度、谷歌……）、框架的登录态与 CSRF Cookie、HttpOnly 的 Cookie
 * （页面脚本读写不到，是服务器下发的）不算。
 */
import { WireField } from './semantic-names.js';
import { isBinaryString } from './binary-payload.js';
import { base64Canonical } from './algo-kit.js';
import { prefixedUuid } from './field-verdict.js';
import { msTimestampNear } from './value-history.js';

export type SecretGroup = 'header' | 'cookie' | 'query' | 'body';

export const SECRET_GROUPS: { key: SecretGroup; label: string }[] = [
  { key: 'header', label: '请求头' },
  { key: 'cookie', label: 'Cookie' },
  { key: 'query', label: '请求参数' },
  { key: 'body', label: '请求体' },
];

export function groupOf(where: WireField['where']): SecretGroup {
  return where === 'header' ? 'header' : where === 'cookie' ? 'cookie' : where === 'query' ? 'query' : 'body';
}

/** 库或浏览器按惯例写的请求头：值是固定的说明，不是页面算出来的 */
const PLAIN_HEADERS = new Set([
  'content-type', 'x-requested-with', 'accept', 'accept-language', 'accept-encoding', 'cache-control', 'pragma',
  'if-none-match', 'if-modified-since', 'range', 'content-language', 'content-encoding',
]);
export const isPlainHeader = (name: string): boolean => PLAIN_HEADERS.has(name.toLowerCase());

/** 统计脚本（百度、谷歌、微软、Facebook、友盟、Hotjar、神策）的 Cookie：不是这个网站的签名 */
const TRACKING_COOKIE = /^(Hm_lvt_|Hm_lpvt_|HMACCOUNT|HMVT|_ga$|_ga_|_gid$|_gat|_gcl_|__utm|_clck$|_clsk$|_fbp$|_fbc$|CNZZDATA|UM_distinctid$|_hj|sensorsdata)/;
/** 常见框架的登录态与 CSRF Cookie：服务器下发的，不是页面算出来的（HttpOnly 标记不一定带着） */
const SESSION_COOKIE = /^(sessionid|PHPSESSID|JSESSIONID|ASP\.NET_SessionId|connect\.sid|laravel_session|ci_session|csrftoken|XSRF-TOKEN|_csrf|csrf_token)$/i;
export const isTrackingCookie = (name: string): boolean => TRACKING_COOKIE.test(name) || SESSION_COOKIE.test(name);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const distinct = (s: string): number => new Set(s).size;
/** MIME 类型：斜杠前面是登记过的几大类（application、text、image……）或 x- 开头的 */
const MIME_TYPE = /^(application|audio|font|example|haptics|image|message|model|multipart|text|video|x-[\w.+-]+)\/[\w.+-]+(\s*;.*)?$/i;
/**
 * 拆成词像随机串：每一段（- _ . / 隔开）按大小写、数字拆成词（getInfo → get Info，HTMLParser → HTML Parser，v1、md5 的数字跟着前面的字母），
 * 一个字母的词、后面紧跟字母的数字，合起来有 2 个以上（长的每 16 个字符 1 个）。
 * 单词拼的路径、名字（user/getInfo、playlistDetail、zh-CN）几乎没有；随机的 Base64 平均每 5 个字符就有 1 个
 */
export function randomWords(v: string): boolean {
  let n = 0, odd = 0;
  for (const part of v.split(/[^A-Za-z0-9]+/)) {
    const words = part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [];
    n += part.length;
    words.forEach((w, i) => {
      const next = words[i + 1];
      if (/^\d/.test(w)) { if (next !== undefined) odd++; } else if (w.length === 1 && !(next !== undefined && /^\d/.test(next))) odd++;
    });
  }
  return odd >= Math.max(2, n / 16);
}

/**
 * 值看起来是页面算出来的（加密、摘要、编码、签名、随机串）时给一个短标签，否则 null
 */
export function secretShape(value: string, depth = 0): string | null {
  let v = value.trim();
  // 「Bearer xxx」：看后面的令牌
  const auth = /^(Bearer|Basic|Token)\s+(\S+)$/i.exec(v);
  if (auth) v = auth[2];
  // 地址编码过的（%2B%3D）：解开再看
  if (/%[0-9A-Fa-f]{2}/.test(v)) { try { const d = decodeURIComponent(v); if (d !== v) return secretShape(d, depth + 1); } catch { /* 保持原样 */ } }
  if (v.length < 8) return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return null; // 数字、时间戳
  if (/^[\d\s,.:;|_/-]+$/.test(v)) return null; // 几个数字或时间戳连在一起、日期
  if (/^(true|false|null|undefined|NaN)$/i.test(v)) return null;
  if (MIME_TYPE.test(v)) return null; // MIME 类型
  // 一个斜杠隔开的相对路径（user/getInfo、music/playlistDetail）。2026-12-15 网易云 weapi 的 params（64 个字符的 Base64）：原来带 i 的
  // MIME 规则兼管这件事，Base64 里唯一的 / 前面正好只有字母时也中，收进了「其余明文字段」（100 个里约 3 个）。
  // 只有字母、数字、+ /（Base64 写得出来的）的，还要不带 +（路径里没有，MIME 类型上面认过了）、拆成词不像随机串；带别的字符的照旧
  if (/^[a-z]+\/[\w.+-]+(\s*;.*)?$/i.test(v) && (/[^A-Za-z0-9+/]/.test(v) || (!v.includes('+') && !randomWords(v)))) return null;
  // 地址、路径。2026-12-07 gdtv.cn：Base64 的签名也会以 / 开头（64 个里有一个），原来当成路径、收进了明文字段。
  // 以 / 开头、按 Base64 解得开、没有 ? . # &、没有一段是小写的词（api、user 这类），并且带 + 或 =（或 40 个字符以上、大小写字母和数字都有：
  // 48 个字节的密文、HMAC-SHA384 写成 Base64 末尾没有 =，cf 复核；或者没有 - _、拆成词像随机串：2026-12-15，不到 40 个字符、
  // 不带 + = 的原来都当成路径，16–29 个字节的随机值 100 个里约 1 个）的不是路径
  const b64Slash = /^\//.test(v) && v.length >= 16 && !/[?.#&]/.test(v) && !v.split('/').some((s) => /^[a-z]{3,}$/.test(s))
    && (/[+=]/.test(v) || (v.length >= 40 && /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v)) || (!/[-_]/.test(v) && randomWords(v))) && !!base64Canonical(v);
  if (/^(https?:|\/\/|\/)/i.test(v) && !b64Slash) return null;
  if (/^[{[]/.test(v)) return null; // JSON 文本
  if (UUID.test(v)) return 'UUID';
  // 2026-12-07 gdtv.cn 的 x-itouchtv-device-id（WEB_ 后面接一个 UUID）：原来落到下面按 Base64 的字符集认，标成了 Base64
  const pu = prefixedUuid(v);
  if (pu) return 'UUID（' + pu.prefix + ' 开头）';
  // JWT 的头部是 JSON，Base64 之后以 eyJ 开头（2026-12-06 易盾的 cb：两段之间碰巧有两个 . 的随机串被标成了 JWT，点开又不是）
  if (/^eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(v)) return 'JWT';
  if (/\s/.test(v)) return null; // 带空白的是文字
  // 2026-12-06 公安部（app.mps.gov.cn 的 searchIndex.jsp?callback=jQuery…）：jQuery 的 JSONP 回调名——"jQuery" + 版本号和 Math.random() 里的数字
  // + "_" + 从 Date.now() 起的计数，jQuery 自己生成的，不是加密
  if (/^jQuery\d{8,}_\d{10,}$/.test(v)) return null;
  if (/^[0-9a-f]+$/i.test(v) && v.length >= 16 && /[a-f]/i.test(v)) return v.length + ' 位十六进制';
  const letters = /^[A-Za-z]+$/.test(v);
  // 只有字母的：能按 Base64 解开（编码器写得出来的）标 Base64，与「值」那一行一致（9d 复核 B1）
  if (letters) return v.length >= 24 && distinct(v) >= 14 && /[a-z]/.test(v) && /[A-Z]/.test(v) ? (base64Canonical(v) ? 'Base64' : '随机串') : null;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(v) || /^[A-Za-z0-9_-]+={0,2}$/.test(v)) {
    const b64ish = /[+/=]/.test(v) || (/\d/.test(v) && /[A-Za-z]/.test(v));
    if (v.length >= 12 && b64ish && distinct(v) >= 8 && !/^[a-z]+(-[a-z]+)+$/i.test(v)) return base64Canonical(v) ? 'Base64' : /[+/=]/.test(v) ? '编码串' : '随机串'; // 带 + / = 却解不开的（长度不对）不说是 Base64 // 只有字母数字的分不清是 Base64 还是随机串：能按 Base64 解开的标 Base64，与点开后「值」那一行一致（9d 复核 T1，易盾的 dt）
    return null;
  }
  // 用分隔符拼起来的：有一段像算出来的就算
  if (depth < 2 && /[|,;:.~*]/.test(v)) {
    for (const part of v.split(/[|,;:.~*]/)) { const s = secretShape(part, depth + 1); if (s) return '拼接（含' + s + '）'; }
    return null;
  }
  if (v.length >= 16 && distinct(v) >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v)) return '编码串';
  return null;
}

/**
 * 2026-12-06 用户转来的易盾报告（dun.163.com/trial/jigsaw）：JSONP 请求（<script src="…?callback=__JSONP_x_3">）的回调名被列成「加密字段」，
 * getconf 的 JSONP 返回内容在脚本列表里，其中的 dt 被说成「写死在脚本里的常量」。
 * JSONP 的返回内容就是调用回调的一句话（__JSONP_x_3({...})，前面可能有 /**\/、typeof x === "function" &&、x && 、try{）：
 * 地址里有一个参数的值正是返回内容开头调用的函数名时，这个请求是 JSONP，那个参数是回调名。都不满足时 null
 */
export function jsonpCallback(url: string, response: string): { param: string; name: string } | null {
  let q: URLSearchParams;
  try { q = new URL(url).searchParams; } catch { return null; }
  let s = response.slice(0, 600).replace(/^\uFEFF/, '');
  // 开头的空白、注释、分号、try{
  for (let i = 0; i < 6; i++) {
    const t = s.replace(/^\s+/, '').replace(/^\/\*[\s\S]*?\*\//, '').replace(/^\/\/[^\n]*\n/, '').replace(/^;/, '').replace(/^try\s*\{/, '');
    if (t === s) break;
    s = t;
  }
  s = s.replace(/^typeof\s+([\w$.]+)\s*[!=]==?\s*(['"])(function|undefined)\2\s*&&\s*/, '').replace(/^[\w$.]+\s*&&\s*/, '')
    // window["cb"](…)
    .replace(/^(?:window|self|globalThis)\[(['"])([A-Za-z_$][\w$]*)\1\]/, '$2').replace(/^(window|self|globalThis)\.(?=[A-Za-z_$])/, '');
  // 回调的参数是数据（对象、数组、字符串、数字、true / false / null）：widget.js?onload=init 返回的 init(); 不算（9d 复核 J1）
  const m = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(\s*(?:[{\["'\d-]|true\b|false\b|null\b)/.exec(s);
  if (!m) return null;
  const name = m[1];
  let hit: { param: string; name: string } | null = null;
  q.forEach((value, param) => { if (!hit && (value === name || value === 'window.' + name)) hit = { param, name }; });
  return hit;
}

/**
 * 2026-12-07 用户：「响应内容如果是 JSONP 格式的，设置里也勾选了格式化，但还是没有格式化」。返回内容格式化原来只认 { [ 开头的。
 * JSONP 的返回内容拆成三段：开头（前面的注释、分号、try{、typeof x === "function" &&、x &&，和回调名、左括号）、
 * 参数（JSON 对象或数组，解析好的值）、结尾（右括号、分号、}catch(e){}）。参数解析不了、写法不是这样的返回 null。
 * 只看写法不看地址：格式化只改空白，用不着确定是不是回调
 */
const JSONP_HEAD = new RegExp(
  '^\\uFEFF?(?:\\s|\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*\\n|;|try\\s*\\{)*' +
  '(?:typeof\\s+[\\w$.]+\\s*[!=]==?\\s*([\'"])(?:function|undefined)\\1\\s*&&\\s*)?(?:[\\w$.]+\\s*&&\\s*)?' +
  '(?:(?:window|self|globalThis)\\[([\'"])[A-Za-z_$][\\w$]*\\2\\]|[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*)\\s*\\(\\s*(?=[{[])',
);
const JSONP_TAIL = /\s*\)\s*;?\s*(?:\}\s*catch\s*\(\s*[\w$]+\s*\)\s*\{[^{}]*\}\s*;?\s*)?$/;
export function jsonpParts(text: string): { head: string; value: unknown; tail: string } | null {
  const m = JSONP_HEAD.exec(text.slice(0, 600));
  if (!m) return null;
  const head = m[0];
  // 结尾只在最后 300 个字符里找（返回内容可能有几 MB）
  const from = Math.max(head.length, text.length - 300);
  const t = JSONP_TAIL.exec(text.slice(from));
  if (!t) return null;
  let value: unknown;
  try { value = JSON.parse(text.slice(head.length, from + t.index)); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  return { head, value, tail: text.slice(from + t.index) };
}

/**
 * 2026-12-06 用户（spa14.scrape.center，截图）：「这里没有记录加密调用这个按钮我怎么点？」地址参数 sign=598862006 是 9 位整数，
 * 按形状算成了明文：「加密字段」是 0 个，记录加密调用的按钮也就没有。名字说它是签名、令牌、摘要的整数（6 位以上）也算。
 * 看名字的最后一个词：apiSign、x-api-sign、HMACSign 算；signTime、sign_type 是签名用的时间、类型，不算
 */
const SIGNED_WORDS = new Set(['sign', 'signature', 'sig', 'token', 'hash', 'digest', 'checksum', 'crc', 'encrypt', 'encrypted', 'enc', 'cipher', 'ciphertext', 'secret']);
export function signedNumber(f: WireField): string | null {
  const v = f.value.trim();
  if (!/^-?\d{6,}$/.test(v)) return null;
  const words = (f.field || f.path).split(/[-_.\s]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  const last = (words.pop() ?? '').toLowerCase().replace(/\d+$/, '');
  return SIGNED_WORDS.has(last) ? v.replace(/^-/, '').length + ' 位数字' : null;
}

/**
 * 这个字段看起来是页面算出来的时给标签；标准请求头、统计 Cookie 不算。
 * 整段请求体（raw-body，面板只在正文拆不出 JSON、表单字段时给）：是二进制的标「二进制」，否则按形状（整段 Base64、十六进制……）。
 * 2026-12-05 ccprec：请求体整段是二进制密文，原来不列成字段，「加密字段」里什么都没有
 */
export function secretTag(f: WireField): string | null {
  if (f.where === 'raw-body') return isBinaryString(f.value) ? '二进制' : secretShape(f.value);
  if (f.where === 'header' && isPlainHeader(f.path)) return null;
  if (f.where === 'cookie' && isTrackingCookie(f.path)) return null;
  return secretShape(f.value) ?? signedNumber(f);
}

/**
 * 2026-12-07 用户（gdtv.cn 的 news 接口，五个 x-itouchtv-* 请求头）：签名、密钥、设备 ID、时间戳要分开，不能只有「加密字段」和「其余明文字段」两类：
 * x-itouchtv-device-id（WEB_ 接 UUID）被标成 Base64 密文；x-itouchtv-ca-key（32 位数字）、x-itouchtv-ca-timestamp（13 位数字）
 * 和普通请求头一起收在「其余明文字段」里。
 * 这里只按名字、值的样子分，不下结论：
 *   - secret（签名 / 摘要候选）：值看起来是算出来的（secretTag）；
 *   - 值的样子就是算出来的（64 个以上的十六进制字符、40 个以上的 Base64）、名字里有 enc、sign、token 这类词的，不按名字分（下面两类都不算）；
 *   - key（密钥候选）：名字的最后一个词是 key、appKey、accessKey、ak 这类，值是一段带数字、不带空白的串。可能是签名用的 AppKey，也可能只是标识；
 *     签名真正用的密钥要由「加密方式」核对出来（gdtv 的签名密钥就不是它）；
 *   - device（设备 ID）：名字里有 device、udid、uuid 这类词，值是 UUID（可以带 WEB_ 这样的前缀）、一串数字或十六进制；
 *   - timestamp（时间戳）：10 位（秒）、13 位（毫秒）数字，和发请求的时间相差不到一天；
 *   - 其余是普通字段。
 */
export type FieldKind = 'secret' | 'key' | 'device' | 'id' | 'captcha' | 'timestamp' | 'plain';
export const FIELD_KINDS: { key: 'key' | 'device' | 'id' | 'captcha' | 'timestamp'; label: string; tip: string }[] = [
  { key: 'key', label: '密钥候选', tip: '名字是 key、appKey、accessKey 这类的：可能是签名用的 AppKey，也可能只是标识；签名真正用的密钥看签名字段的「加密方式」' },
  { key: 'device', label: '设备 ID', tip: 'UUID（可以带 WEB_ 这样的前缀），名字是 device、udid 这类的：同一次页面加载里一般不变，不是密文' },
  { key: 'id', label: '请求 ID', tip: '名字是 requestId、traceId 这类、值是 UUID、十六进制或随机串的：按名字和值的样子归的，一般是每个请求随机生成的编号，不是签名。点开看值和写入位置' },
  { key: 'captcha', label: '人机验证票据', tip: '名字里有 captcha 这类词、值看起来是算出来的：按名字归的，一般是人机验证（验证码、工作量证明）得到的票据，单独发，和签名是两回事。点开看值和写入位置' },
  { key: 'timestamp', label: '时间戳', tip: '10 位（秒）、13 位（毫秒）的数字，和发请求的时间相差不到一天' },
];
/** 名字拆成词：x-itouchtv-ca-key → x itouchtv ca key；appKey → app Key */
const wordsOf = (name: string): string[] => name.split(/[-_.\s]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean).map((w) => w.toLowerCase());
const KEY_WORDS = new Set(['key', 'appkey', 'apikey', 'accesskey', 'accesskeyid', 'ak', 'keyid', 'secretid', 'clientkey']);
const APP_KEY_WORDS = new Set([...KEY_WORDS].filter((w) => w !== 'key'));
/** 名字里有这些词的是密文、签名、令牌，不按名字归成密钥候选、设备 ID */
const CIPHER_WORDS = new Set(['enc', 'encrypt', 'encrypted', 'sec', 'sign', 'signature', 'sig', 'token', 'cipher', 'crypt', 'crypto', 'hmac', 'hash', 'digest', 'nonce']);
/** 值的样子就是算出来的：64 个以上的十六进制字符；40 个以上、大小写字母和数字都有、按 Base64 解得开的 */
function strongSecret(v: string): boolean {
  // WEB_ 接 UUID 也是 40 个字符、大小写字母和数字都有、按 URL 写法的 Base64 解得开
  if (UUID.test(v) || prefixedUuid(v)) return false;
  if (/^[0-9a-f]{64,}$/i.test(v) && /[a-f]/i.test(v)) return true;
  return v.length >= 40 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v) && !!base64Canonical(v);
}
const DEVICE_WORDS = new Set(['device', 'deviceid', 'devid', 'did', 'udid', 'uuid', 'imei', 'visitorid']);
/**
 * 2026-12-08 用户（birdreport 的 requestid、x-captcha-ticket，和 sign 一样是 32 位十六进制，都列在「加密字段」里）：
 * 「requestid = UUID / 随机 ID」「x-captcha-ticket = 独立 POW / 验证码票据，不要混进 sign 公式」。
 * 请求 ID：名字的最后一个词（或最后两个词连起来）是这些；人机验证票据：名字里有这些词
 */
const ID_WORDS = new Set(['requestid', 'reqid', 'traceid', 'spanid', 'msgid', 'messageid', 'transid', 'transactionid', 'correlationid']);
const CAPTCHA_WORDS = new Set(['captcha', 'recaptcha', 'hcaptcha', 'geetest', 'turnstile']);
/** 去掉了 - 的 UUID（第 4 版：第 13 个字符是 4，第 17 个是 8、9、a、b） */
const UUID_BARE = /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/i;
function nameHas(f: WireField, set: Set<string>, lastOnly: boolean): boolean {
  const w = wordsOf(f.field || f.path);
  if (!w.length) return false;
  const last = w[w.length - 1], two = w.length >= 2 ? w[w.length - 2] + last : last;
  if (set.has(last) || set.has(two)) return true;
  return !lastOnly && w.some((x) => set.has(x));
}
/** 发请求时间附近的 10 位（秒）、13 位（毫秒）时间戳：单位；不是的给 null */
export function timestampUnit(value: string, near: number): '秒' | '毫秒' | null {
  const v = value.trim();
  if (/^\d{13}$/.test(v)) return msTimestampNear(v, near) !== null ? '毫秒' : null;
  if (/^\d{10}$/.test(v)) return msTimestampNear(v + '000', near) !== null ? '秒' : null;
  return null;
}
export function fieldKind(f: WireField, near?: number): { kind: FieldKind; tag: string | null } {
  if (f.where === 'raw-body') { const t = secretTag(f); return t ? { kind: 'secret', tag: t } : { kind: 'plain', tag: null }; }
  if (f.where === 'header' && isPlainHeader(f.path)) return { kind: 'plain', tag: null };
  if (f.where === 'cookie' && isTrackingCookie(f.path)) return { kind: 'plain', tag: null };
  // 人机验证票据：名字里有 captcha 这类词（captchaToken 这种带 token 的也算），值看起来是算出来的（本来会列进「加密字段」的）。
  // 验证码图片的地址、用户输入的几个字符、时间戳不算
  if (nameHas(f, CAPTCHA_WORDS, false)) { const t = secretTag(f); if (t) return { kind: 'captcha', tag: t }; }
  const v = f.value.trim();
  const signed = signedNumber(f);
  if (signed) return { kind: 'secret', tag: signed };
  const unit = near === undefined ? null : timestampUnit(v, near);
  if (unit) return { kind: 'timestamp', tag: unit + '时间戳' };
  // 2026-12-07 cf 复核：网易云的 encSecKey（RSA 密文，256 个十六进制字符）、encryptKey、aesKey 原来按名字归成了密钥候选，
  // x-device-sign、deviceToken 归成了设备 ID。值的样子就是算出来的、名字里有 enc、sign、token 这类词的，都不按名字分
  if (!strongSecret(v) && !nameHas(f, CIPHER_WORDS, false)) {
    const pu = prefixedUuid(v);
    const idLike = !!pu || UUID.test(v);
    // 密钥候选：要有数字（sortKey=createTime 这类不算）；UUID 只在名字是 appKey、apiKey 这类时算（Idempotency-Key 不算）
    if (v.length >= 6 && v.length <= 256 && !/\s/.test(v) && /\d/.test(v) && (idLike ? nameHas(f, APP_KEY_WORDS, true) : nameHas(f, KEY_WORDS, true))) return { kind: 'key', tag: /^\d+$/.test(v) ? v.length + ' 位数字' : secretShape(v) ?? v.length + ' 个字符' };
    // 设备 ID：名字是 device、udid 这类，值是常见的设备 ID 的样子（UUID、带前缀的 UUID、一串数字、十六进制）
    if (nameHas(f, DEVICE_WORDS, false)) {
      if (pu) return { kind: 'device', tag: 'UUID（' + pu.prefix + ' 开头）' };
      if (UUID.test(v)) return { kind: 'device', tag: 'UUID' };
      if (/^\d{8,32}$/.test(v)) return { kind: 'device', tag: v.length + ' 位数字' };
      if (/^[0-9a-f]{16,64}$/i.test(v)) return { kind: 'device', tag: v.length + ' 位十六进制' };
    }
    // 请求 ID：名字是 requestId、traceId 这类，值是 UUID、一串十六进制、或不带空白的随机串
    if (nameHas(f, ID_WORDS, true)) {
      if (pu) return { kind: 'id', tag: 'UUID（' + pu.prefix + ' 开头）' };
      if (UUID.test(v)) return { kind: 'id', tag: 'UUID' };
      if (UUID_BARE.test(v)) return { kind: 'id', tag: 'UUID（去掉了 -）' };
      if (/^[0-9a-f]{16,64}$/i.test(v)) return { kind: 'id', tag: v.length + ' 位十六进制' };
      if (/^[A-Za-z0-9_-]{16,64}$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)) return { kind: 'id', tag: v.length + ' 个字符的随机串' };
    }
  }
  const tag = secretTag(f);
  return tag ? { kind: 'secret', tag } : { kind: 'plain', tag: null };
}

export interface FieldKinds {
  secret: { f: WireField; tag: string }[];
  key: { f: WireField; tag: string }[];
  device: { f: WireField; tag: string }[];
  id: { f: WireField; tag: string }[];
  captcha: { f: WireField; tag: string }[];
  timestamp: { f: WireField; tag: string }[];
  plain: WireField[];
}
/** 按种类分开（near：发请求的时间，认时间戳用；不给就不认时间戳）。各类都按组（请求头、Cookie、请求参数、请求体）的先后，组里保持原来的顺序 */
export function classifyFields(fields: WireField[], near?: number): FieldKinds {
  const out: FieldKinds = { secret: [], key: [], device: [], id: [], captcha: [], timestamp: [], plain: [] };
  for (const f of fields) {
    const k = fieldKind(f, near);
    if (k.kind === 'plain' || !k.tag) out.plain.push(f);
    else out[k.kind].push({ f, tag: k.tag });
  }
  const order = (w: WireField['where']) => SECRET_GROUPS.findIndex((g) => g.key === groupOf(w));
  for (const list of [out.secret, out.key, out.device, out.id, out.captcha, out.timestamp]) list.sort((a, b) => order(a.f.where) - order(b.f.where));
  out.plain.sort((a, b) => order(a.where) - order(b.where));
  return out;
}

/** 按组分开：签名 / 摘要候选在 secret，其余（密钥候选、设备 ID、请求 ID、人机验证票据、时间戳、普通字段）在 plain（都按组的先后，组里保持原来的顺序） */
export function splitSecretFields(fields: WireField[], near?: number): { secret: { f: WireField; tag: string }[]; plain: WireField[] } {
  const k = classifyFields(fields, near);
  const order = (w: WireField['where']) => SECRET_GROUPS.findIndex((g) => g.key === groupOf(w));
  const plain = [...k.key, ...k.device, ...k.id, ...k.captcha, ...k.timestamp].map((x) => x.f).concat(k.plain).sort((a, b) => order(a.where) - order(b.where));
  return { secret: k.secret, plain };
}
