/**
 * 2026-12-10 用户（截图：面板左边的「请求」列表）：「右键请求，可以选择复制 Python 请求或者复制 Fetch 发请求（按钮名字你自己取一下），
 * Python 我已经给你例子了」。用户给的例子：
 *
 *   import requests
 *
 *
 *   headers = {
 *       "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
 *   }
 *   cookies = {
 *       "PSTM": "1629808491"
 *   }
 *   params = {
 *       "wd": "feapder"
 *   }
 *   response = requests.get('https://www.baidu.com/s', headers=headers, cookies=cookies, params=params)
 *
 *   #如果返回的是JSON格式的
 *   print(response.json())
 *   # 如果返回的不是JSON格式的
 *   print(response.text)
 *
 * 发出去的要和浏览器发的一个字节不差（正文、地址算了签名时也对得上）。JSON 的正文写成字典 data = {...}，再照用户自己案例里的写法转回去：
 * 浏览器发的是紧凑的（JSON.stringify 的样子）用 json.dumps(data, ensure_ascii=False, separators=(",", ":"))，和 requests 的 json= 写出来的一样的用 json=data，
 * 两样都和原来的不一样（多了空格、\/ 这样的转义）照原样写成字符串。地址参数、表单拆成字典以后 requests 重新编码出来和原来的不一样的，也照原样，不拆。
 * fetch 照 Chrome「以 fetch 格式复制」的写法，后面接上打印返回的内容：在控制台里粘贴就能再发一次（Cookie 由浏览器带上）。
 * 纯函数，不碰浏览器：面板把请求的各项整理好交进来（core 不认识面板的数据结构）
 */

export interface CopyHeader { name: string; value: string }

export interface CopyRequestIn {
  method: string;
  url: string;
  /** 请求头（名字不分大小写已经去重；Cookie 不在这里，在 cookies） */
  headers: CopyHeader[];
  cookies: CopyHeader[];
  /** 带了、但这次取不到值的 Cookie 的名字（HttpOnly 的，没连接时）：写成注释 */
  cookiesWithoutValue?: string[];
  /** 请求正文 */
  body?: string;
  /** 正文是二进制（每个字符一个字节） */
  binary?: boolean;
  /** 正文太长，只有前一部分 */
  truncated?: boolean;
}

/**
 * 请求头：浏览器实际发出的（requestWillBeSentExtraInfo，Accept-Language、Origin 这些发请求时还没有的也在）在前，
 * 发请求时就知道的（requestWillBeSent）补上；名字不分大小写去重，名字的写法优先用发请求时的（Content-Type 而不是 HTTP/2 的 content-type）
 */
export function copyHeaders(sent: CopyHeader[] | undefined, known: CopyHeader[] | undefined): CopyHeader[] {
  const by = new Map<string, CopyHeader>();
  for (const h of sent ?? []) if (!by.has(h.name.toLowerCase())) by.set(h.name.toLowerCase(), { name: h.name, value: h.value });
  for (const h of known ?? []) {
    const k = h.name.toLowerCase();
    const had = by.get(k);
    by.set(k, had ? { name: h.name, value: had.value } : { name: h.name, value: h.value });
  }
  return [...by.values()].filter((h) => h.name && !h.name.startsWith(':') && h.name.toLowerCase() !== 'cookie');
}

// ── Python ──

/** Python 的字符串字面量（双引号或单引号）；中文照写，控制字符转义 */
export function pyStr(s: string, q: '"' | "'" = '"'): string {
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === q) out += '\\' + q;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20 || c === 0x7f) out += '\\x' + c.toString(16).padStart(2, '0');
    else if (c >= 0xd800 && c <= 0xdfff) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + q;
}

/** 字节（每个字符一个字节）写成 Python 的 b'…' */
export function pyBytes(s: string): string {
  let out = "b'";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i) & 0xff;
    if (c === 0x5c) out += '\\\\';
    else if (c === 0x27) out += "\\'";
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c >= 0x20 && c < 0x7f) out += String.fromCharCode(c);
    else out += '\\x' + c.toString(16).padStart(2, '0');
  }
  return out + "'";
}

const NUM = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const STR = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

/**
 * Python 的 json.dumps 写一个字符串。ascii：同 ensure_ascii=True（默认，requests 的 json= 用它：0x7f 以上写成 \uXXXX）；
 * 不然同 ensure_ascii=False（中文照写）。ensure_ascii=False 时遇到单独的代理项写不出来（转成 UTF-8 会出错）：null
 */
function pyJsonStr(s: string, ascii: boolean): string | null {
  let out = '"';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k], c = s.charCodeAt(k);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (c < 0x20 || (ascii && c > 0x7e)) out += '\\u' + c.toString(16).padStart(4, '0');
    else if (c >= 0xd800 && c <= 0xdbff && k + 1 < s.length && s.charCodeAt(k + 1) >= 0xdc00 && s.charCodeAt(k + 1) <= 0xdfff) { out += ch + s[k + 1]; k++; }
    else if (c >= 0xd800 && c <= 0xdfff) return null;
    else out += ch;
  }
  return out + '"';
}

/** Python 的 repr(float)（json.dumps 写小数用它）：最短能还原的数字；小数点的位置 decpt <= -4 或 > 16 时写成指数（1e-05、1e+16），整数后面加 .0 */
export function pyFloat(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'Infinity' : '-Infinity';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const sign = x < 0 ? '-' : '';
  const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(Math.abs(x).toExponential());
  if (!m) return String(x);
  const digits = m[1] + (m[2] ?? '');
  const decpt = Number(m[3]) + 1;
  if (decpt <= -4 || decpt > 16) {
    const e = decpt - 1;
    return sign + digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '') + 'e' + (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
  }
  if (decpt <= 0) return sign + '0.' + '0'.repeat(-decpt) + digits;
  if (decpt >= digits.length) return sign + digits + '0'.repeat(decpt - digits.length) + '.0';
  return sign + digits.slice(0, decpt) + '.' + digits.slice(decpt);
}

/**
 * JSON 文本 → literal：Python 的字面量，样子同 json.dumps(indent=4)（数字照原文写，不经过 JS 的数：19 位的编号不丢精度；
 * true / false / null 写成 True / False / None；字符串按 Python 的写法重新转义，JSON 的 \/ 在 Python 里不是转义）；
 * compact：这个字面量在 Python 里 json.dumps(data, ensure_ascii=False, separators=(",", ":")) 写出来的；
 * ascii：json.dumps(data)（requests 的 json= 发的）写出来的。名字重复的对象（Python 的字典只留最后一个）、写不出来的字符串：这两样是 null。
 * 不是 JSON 时整个是 null
 */
export interface JsonPy { literal: string; compact: string | null; ascii: string | null }
export function jsonPy(text: string): JsonPy | null {
  let i = 0;
  let compactOk = true, asciiOk = true;
  const ws = (): void => { while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++; };
  const bad = (): never => { throw new SyntaxError('json'); };
  const str = (): string => {
    STR.lastIndex = i;
    const m = STR.exec(text);
    if (!m) return bad();
    i += m[0].length;
    return JSON.parse(m[0]) as string;
  };
  type V = { lit: string; c: string; a: string };
  const strV = (s: string): V => {
    const c = pyJsonStr(s, false);
    if (c === null) compactOk = false;
    return { lit: pyStr(s), c: c ?? '', a: pyJsonStr(s, true)! };
  };
  const value = (ind: string, depth: number): V => {
    if (depth > 200) bad();
    ws();
    const ch = text[i];
    if (ch === '{' || ch === '[') {
      const obj = ch === '{', close = obj ? '}' : ']';
      i++;
      ws();
      if (text[i] === close) { i++; const e = obj ? '{}' : '[]'; return { lit: e, c: e, a: e }; }
      const lits: string[] = [], cs: string[] = [], as: string[] = [];
      const keys = new Set<string>();
      for (;;) {
        ws();
        let k: V | null = null;
        if (obj) {
          if (text[i] !== '"') bad();
          const name = str();
          if (keys.has(name)) compactOk = asciiOk = false;
          keys.add(name);
          k = strV(name);
          ws();
          if (text[i] !== ':') bad();
          i++;
        }
        const v = value(ind + '    ', depth + 1);
        lits.push(ind + '    ' + (k ? k.lit + ': ' : '') + v.lit);
        cs.push((k ? k.c + ':' : '') + v.c);
        as.push((k ? k.a + ': ' : '') + v.a);
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === close) { i++; break; }
        bad();
      }
      const open = obj ? '{' : '[';
      return { lit: open + '\n' + lits.join(',\n') + '\n' + ind + close, c: open + cs.join(',') + close, a: open + as.join(', ') + close };
    }
    if (ch === '"') return strV(str());
    if (text.startsWith('true', i)) { i += 4; return { lit: 'True', c: 'true', a: 'true' }; }
    if (text.startsWith('false', i)) { i += 5; return { lit: 'False', c: 'false', a: 'false' }; }
    if (text.startsWith('null', i)) { i += 4; return { lit: 'None', c: 'null', a: 'null' }; }
    NUM.lastIndex = i;
    const m = NUM.exec(text);
    if (!m) return bad();
    i += m[0].length;
    // Python 里有小数点或指数的是 float（json.dumps 按 repr 写），不然是 int（-0 写成 0）
    const py = /[.eE]/.test(m[0]) ? pyFloat(Number(m[0])) : BigInt(m[0]).toString();
    return { lit: m[0], c: py, a: py };
  };
  try {
    const out = value('', 0);
    ws();
    if (i !== text.length) return null;
    return { literal: out.lit, compact: compactOk ? out.c : null, ascii: asciiOk ? out.a : null };
  } catch {
    return null;
  }
}

/** JSON 文本写成 Python 的字面量（见 jsonPy）；不是 JSON 时 null */
export function jsonToPython(text: string): string | null {
  return jsonPy(text)?.literal ?? null;
}

/** Python 的 urllib.parse.quote_plus(s, safe='')：只留 A-Z a-z 0-9 _ . - ~，空格写成 +，别的按 UTF-8 写成 %XX（大写） */
function quotePlus(s: string): string | null {
  try {
    return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
  } catch {
    return null;
  }
}

/**
 * k=v&k=v 拆成名字和值（+ 是空格，%XX 按 UTF-8）。requests 用字典重新编码（urlencode）出来要和原来的一个字符不差才拆：
 * 名字重复、有不带 = 的、编码写法不一样（%20、没转义的 / :）都不拆，照原样用
 */
export function splitForm(q: string): [string, string][] | null {
  if (!q) return null;
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const part of q.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) return null;
    let k: string, v: string;
    try {
      k = decodeURIComponent(part.slice(0, eq).replace(/\+/g, ' '));
      v = decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
    } catch {
      return null;
    }
    if (seen.has(k)) return null;
    seen.add(k);
    out.push([k, v]);
  }
  const again = out.map(([k, v]) => { const a = quotePlus(k), b = quotePlus(v); return a === null || b === null ? null : a + '=' + b; });
  return again.every((x) => x !== null) && again.join('&') === q ? out : null;
}

/** 字典写成 Python 的样子（每项一行，缩进 4 个空格）；more：放在最后的注释行 */
function pyDict(items: [string, string][], more: string[] = []): string {
  if (!items.length && !more.length) return '{}';
  const lines = items.map(([k, v]) => '    ' + pyStr(k) + ': ' + pyStr(v));
  const body = lines.join(',\n') + (lines.length && more.length ? ',' : '') + (more.length ? (lines.length ? '\n' : '') + more.map((m) => '    ' + m).join('\n') : '');
  return '{\n' + body + '\n}';
}

/** 不写进 Python 的请求头：Cookie 单独写；Host、Content-Length 由 requests 算；Accept-Encoding 要是带 br、zstd，requests 解不开 */
const PY_SKIP = new Set(['cookie', 'host', 'content-length', 'accept-encoding']);

/** 按名字排，不分大小写（HTTP/2 实际发出的请求头名字是小写的，和发请求时的写法混在一起） */
const byName = (a: CopyHeader, b: CopyHeader): number => { const x = a.name.toLowerCase(), y = b.name.toLowerCase(); return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0; };

export function pythonCode(r: CopyRequestIn): string {
  const L: string[] = [];
  const args: string[] = [];
  let useJson = false;
  const headers = r.headers.filter((h) => !h.name.startsWith(':') && !PY_SKIP.has(h.name.toLowerCase())).sort(byName);
  if (headers.length) {
    L.push('headers = ' + pyDict(headers.map((h) => [h.name, h.value])));
    args.push('headers=headers');
  }
  const noValue = r.cookiesWithoutValue ?? [];
  if (r.cookies.length || noValue.length) {
    const notes = noValue.map((n) => '# ' + pyStr(n) + ': "",  # HttpOnly 的 Cookie，这次没取到值（先点「连接」再复制，或者从浏览器里抄）');
    L.push('cookies = ' + pyDict(r.cookies.map((c) => [c.name, c.value]), notes));
    args.push('cookies=cookies');
  }
  // 地址参数：拆成 params（重新编码一字不差时），不然照原样留在地址里
  const noHash = r.url.split('#')[0];
  const qi = noHash.indexOf('?');
  const params = qi >= 0 ? splitForm(noHash.slice(qi + 1)) : null;
  const url = params ? noHash.slice(0, qi) : noHash;
  if (params) {
    L.push('params = ' + pyDict(params));
    args.push('params=params');
  }
  const method = r.method.toUpperCase();
  const sends = method !== 'GET' && method !== 'HEAD';
  if (r.truncated && sends && (r.body === undefined || r.body === '')) L.push('# 这个请求带着正文，面板没有记下（太大）：下面没有写 data');
  if (r.body !== undefined && r.body !== '' && sends) {
    if (r.truncated) L.push('# 正文太长，面板只存了前一部分：下面的 data 不完整');
    const ct = (r.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '').toLowerCase();
    const json = !r.binary && /json/.test(ct) ? jsonPy(r.body) : null;
    const form = !r.binary && json === null && /x-www-form-urlencoded/.test(ct) ? splitForm(r.body) : null;
    if (r.binary) {
      L.push('data = ' + pyBytes(r.body));
      args.push('data=data');
    } else if (json && json.compact === r.body) {
      L.push('data = ' + json.literal);
      L.push('data = json.dumps(data, ensure_ascii=False, separators=(",", ":"))');
      args.push('data=data.encode("utf-8")');
      useJson = true;
    } else if (json && json.ascii === r.body) {
      L.push('data = ' + json.literal);
      args.push('json=data');
    } else if (form) {
      L.push('data = ' + pyDict(form));
      args.push('data=data');
    } else {
      if (json) L.push('# 正文照原样发：写成字典再用 json.dumps 转回去和原来的不一样（空格、转义、数字的写法）');
      L.push('data = ' + pyStr(r.body));
      // 有中文的字符串 requests 按 Latin-1 发会出错：转成 UTF-8 的字节
      args.push(/[^\x00-\x7f]/.test(r.body) ? 'data=data.encode("utf-8")' : 'data=data');
    }
  }
  const simple = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'].includes(method);
  const call = simple ? 'requests.' + method.toLowerCase() + '(' + pyStr(url, "'") : 'requests.request(' + pyStr(method, "'") + ', ' + pyStr(url, "'");
  L.push('response = ' + call + (args.length ? ', ' + args.join(', ') : '') + ')');
  L.push('', '#如果返回的是JSON格式的', 'print(response.json())', '# 如果返回的不是JSON格式的', 'print(response.text)', '');
  return [...(useJson ? ['import json', ''] : []), 'import requests', '', '', ...L].join('\n');
}

// ── fetch ──

/** 浏览器不让 fetch 自己设的请求头（Fetch 标准的 forbidden header name），设了也不发；Referer 写成 referrer */
const FETCH_SKIP = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length',
  'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via', 'user-agent']);

export function fetchCode(r: CopyRequestIn): string {
  const method = r.method.toUpperCase();
  const url = r.url.split('#')[0];
  const headers = r.headers
    .map((h) => ({ name: h.name.toLowerCase(), value: h.value }))
    .filter((h) => !h.name.startsWith(':') && !h.name.startsWith('sec-') && !h.name.startsWith('proxy-') && !FETCH_SKIP.has(h.name))
    .sort(byName);
  const referrer = r.headers.find((h) => h.name.toLowerCase() === 'referer')?.value;
  const hasBody = r.body !== undefined && r.body !== '' && method !== 'GET' && method !== 'HEAD';
  const body = !hasBody ? 'null' : r.binary ? 'new Uint8Array([' + Array.from(r.body!, (c) => c.charCodeAt(0) & 0xff).join(', ') + '])' : JSON.stringify(r.body);
  const L: string[] = [];
  if (hasBody && r.truncated) L.push('// 正文太长，面板只存了前一部分：下面的 body 不完整');
  else if (r.truncated && method !== 'GET' && method !== 'HEAD') L.push('// 这个请求带着正文，面板没有记下（太大）：下面的 body 是 null');
  L.push('fetch(' + JSON.stringify(url) + ', {');
  L.push(headers.length ? '  "headers": {\n' + headers.map((h) => '    ' + JSON.stringify(h.name) + ': ' + JSON.stringify(h.value)).join(',\n') + '\n  },' : '  "headers": {},');
  if (referrer) L.push('  "referrer": ' + JSON.stringify(referrer) + ',');
  L.push('  "body": ' + body + ',');
  L.push('  "method": ' + JSON.stringify(method) + ',');
  L.push('  "mode": "cors",');
  L.push('  "credentials": "include"');
  L.push('}).then((res) => res.text()).then((text) => console.log(text));');
  return L.join('\n') + '\n';
}
