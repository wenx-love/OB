/**
 * 面板挑「要看哪些脚本」时，用的是源码上的快速文本检查：像不像写了这个字段、像不像定义了这个全局函数。
 * 真正的分析在语法树上做，那里键名已经是解出来的。
 *
 * 引号里的名字，每个字也可以写成转义的：\xHH、\uHHHH、\u{H…}。混淆器常这样写对象的键，比如 o['\x6d'] = …、
 * window['\x72\x65\x71'] = …，页面跑起来和 o['m'] 一样。这里给那几个文本检查补上这种写法。
 *
 * 2026-12-15（猿人学 match/1）：eval 出来的 request 里写的是 _0x5d83a3['\x6d'] = …。已经有确认的写入时，面板只看像是写了这个字段的
 * 定义脚本，结果没认出它写了 m，定义 request 的脚本就没被拿来看。
 */

/** 源码里有转义的字（\x 或 \u）：没有就不用再跑认转义写法的正则 */
export function hasEscapes(src: string): boolean {
  return src.includes('\\x') || src.includes('\\u');
}

const RE_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** 一个字在引号里可能的写法（正则源码）：它自己，或者 \xHH（码点小于 256 时）、\uHHHH、\u{H…}。十六进制的字母大小写都行 */
function charForms(c: string): string[] {
  const code = c.charCodeAt(0);
  const hex = code.toString(16);
  const anyCase = (h: string): string => h.replace(/[a-f]/g, (d) => '[' + d + d.toUpperCase() + ']');
  const out = [c.replace(RE_SPECIAL, '\\$&')];
  if (code < 0x100) out.push('\\\\x' + anyCase(hex.padStart(2, '0')));
  out.push('\\\\u' + anyCase(hex.padStart(4, '0')), '\\\\u\\{0*' + anyCase(hex) + '\\}');
  return out;
}

/** 引号里的这个名字（不含引号）的正则源码：每个字是它自己，或者转义的写法。ignoreCase：大小写都算（请求头名） */
export function quotedNameSource(name: string, ignoreCase = false): string {
  let out = '';
  for (const ch of name.split('')) {
    const variants = new Set([ch]);
    if (ignoreCase) for (const v of [ch.toLowerCase(), ch.toUpperCase()]) if (v.length === 1) variants.add(v);
    const forms = new Set<string>();
    for (const v of variants) for (const f of charForms(v)) forms.add(f);
    out += '(?:' + [...forms].join('|') + ')';
  }
  return out;
}

/** 这段代码里像是有写这个字段的代码（name: / name = / "name", / &name=）。面板原来就用这一条 */
export function plainFieldWrite(text: string, field: string, ignoreCase: boolean): boolean {
  const esc = field.replace(RE_SPECIAL, '\\$&');
  return new RegExp('(?:^|[^\\w$])["\'`]?' + esc + '["\'`]?\\s*(?:[:=,)\\]]|\\+)', ignoreCase ? 'i' : '').test(text);
}

/**
 * 键名里有转义字的写法：'\x6d': …、['\x6d'] = …、"\u006d",。结尾和 plainFieldWrite 一样（: = , ) ] +）。
 * 2026-12-26（mashangpa 第 10 题）：拼在地址里的也认：'\x26\x74'（"&t"）、'\x26\x74\x3d'（"&t="）。
 * 键名的字全是原样的写法 plainFieldWrite 都认得（引号本身就算它前面那个分隔的字），所以这里认出来的一定带转义字
 */
export function escapedFieldWrite(text: string, field: string, ignoreCase: boolean): boolean {
  return hasEscapes(text) && new RegExp('["\'`](?:' + quotedNameSource('?') + '|' + quotedNameSource('&') + ')?' + quotedNameSource(field, ignoreCase) + '(?:["\'`]\\s*(?:[:=,)\\]]|\\+)|' + quotedNameSource('=') + ')').test(text);
}

/**
 * 这段代码里定义了这几个全局函数之一：function X(…)、window.X = …、window['X'] = …、X = function …、var X = …、class X。
 * 2026-12-15（6d）：先只看名字出现没有（约 0.2 ms/MB），出现了才用后面那个慢的（约 5 ms/MB），因为面板主线程上要看几十 MB 的脚本。
 * 2026-12-15（7b）：window['\x72\x65…'] = … 这种键名写成转义字的，源码里有这几个名字里的字的转义写法时，单独看这一种写法。
 * 别的几种写法里的名字是标识符，混淆器不这样转义。转义写法也不并进那个慢的正则
 */
export function definesGlobalIn(src: string, names: string[]): boolean {
  if (!names.length) return false;
  const alt = '(?:' + names.map((n) => n.replace(/\$/g, '\\$')).join('|') + ')';
  if (new RegExp(alt).test(src) && new RegExp('(?:^|[^\\w$.])function\\s*\\*?\\s*' + alt + '\\s*\\(|(?:^|[^\\w$])(?:window|self|globalThis|top)\\s*(?:\\.\\s*' + alt + '|\\[\\s*["\']' + alt + '["\']\\s*\\])\\s*=(?!=)'
    + '|(?:^|[^\\w$.])' + alt + '\\s*=\\s*(?:async\\b\\s*)?(?:function\\b|\\(|[\\w$]+\\s*=>)|(?:^|[^\\w$.])(?:var|let|const)\\s+' + alt + '\\s*=|(?:^|[^\\w$.])class\\s+' + alt + '\\b').test(src)) return true;
  // 几乎每个真脚本里都有 \x 或 \u，只看有没有转义字挡不住什么。先看这几个名字里的字有没有转义写法（从 \ 开始扫，约 0.3 ms/MB）：
  // 没有的话，转义写的这几个名字一定没有。没混淆的大脚本到这里就停了
  if (!escapesOfNames(names).test(src)) return false;
  // 再扫一遍「[ 引号 名字 引号 ] =」（约 0.8 ms/MB），找到了才往回看前面是不是 window 这几个。
  // 整段用「window[…」开头的正则扫要约 2.5 ms/MB，indexOf 找「window[」那几个字也要约 2.6 ms/MB
  const re = new RegExp('\\[\\s*["\'](?:' + names.map((n) => quotedNameSource(n)).join('|') + ')["\']\\s*\\]\\s*=(?!=)', 'g');
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let j = m.index;
    while (j > 0 && /\s/.test(src[j - 1])) j--;
    for (const g of GLOBAL_OBJECT_NAMES) {
      const k = j - g.length;
      if (k >= 0 && src.startsWith(g, k) && (k === 0 || !/[\w$]/.test(src[k - 1]))) return true;
    }
  }
  return false;
}
const GLOBAL_OBJECT_NAMES = ['window', 'self', 'globalThis', 'top'];

/** 这几个名字里的字的转义写法（\xHH、\uHHHH、\u{H}，十六进制大小写都行）有没有出现：用来先挡掉不可能有转义写的这几个名字的源码 */
function escapesOfNames(names: string[]): RegExp {
  const codes = [...new Set(names.join('').split('').map((c) => c.charCodeAt(0)))];
  const h = codes.map((c) => c.toString(16));
  const h2 = codes.filter((c) => c < 0x100).map((c) => c.toString(16).padStart(2, '0'));
  return new RegExp('\\\\(?:' + (h2.length ? 'x(?:' + h2.join('|') + ')|' : '') + 'u(?:' + h.map((x) => x.padStart(4, '0')).join('|') + ')|u\\{0*(?:' + h.join('|') + ')\\})', 'i');
}
