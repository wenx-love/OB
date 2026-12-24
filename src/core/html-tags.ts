/**
 * 读 HTML 里的标签（从 ruishu-round.ts 移出来的，2026-12-17）：不带 @babel/parser，后台（cdp-client）也能用。
 * 后台要看每个 HTML 文档是不是瑞数的页面（riverPage）
 */

// ── 响应体按浏览器的规矩读（cf 审查低 8、低 9） ──

/** HTML 的空白（换行已经统一成 \n）：空格、制表、换行、换页。按字符的编号比，不用正则：大页面要一个字符一个字符地看 */
const isWs = (c: number): boolean => c === 32 || c === 10 || c === 9 || c === 12;
/** 「/」和「>」 */
const SLASH = 47, GT = 62;
/** 内容原样当文字、里面的「<」不算标签的元素（脚本开着时 noscript 也是） */
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title']);
const NAMED_REFS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
/** 不带分号也认的旧式命名引用（这几个里 apos 不是） */
const LEGACY_REFS = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp']);
/** 数字引用落在 0x80–0x9F 的，按 windows-1252 换（HTML 规范的表；不在表里的照原样） */
const C1_REMAP: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};

/**
 * 属性值里的字符引用按浏览器还原。数字引用：带不带分号都认；0、超出 0x10FFFF、代理区换成 U+FFFD（原来 String.fromCodePoint 直接抛错，
 * 导出没反应——cf 低 9）。命名引用只认 amp、lt、gt、quot、apos、nbsp；旧式的不带分号也认，但后面紧跟字母数字或「=」时照原样（属性值里的规矩）。
 * 别的命名引用照原样（瑞数的 meta 里没有）
 */
export function decodeAttr(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*)(;?))/g, (m: string, hex: string | undefined, dec: string | undefined, name: string | undefined, semi: string, at: number, str: string) => {
    if (hex !== undefined || dec !== undefined) {
      let cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
      if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
      cp = C1_REMAP[cp] ?? cp;
      return String.fromCodePoint(cp);
    }
    if (semi && NAMED_REFS[name!] !== undefined) return NAMED_REFS[name!];
    if (!semi && LEGACY_REFS.has(name!) && str[at + m.length] !== '=') return NAMED_REFS[name!];
    return m;
  });
}

export interface HtmlTag { name: string; attrs: Record<string, string>; text?: string }

/**
 * 响应体里的开始标签（按出现的先后），像浏览器那样跳过注释、script / style 这类原样文本里的内容；script 带上它的内容。
 * 注释按 HTML 规范收尾：「<!-->」「<!--->」到此为止，否则到第一个「-->」或「--!>」，都没有就到结尾
 * （cf 低 8：原来只认「-->」，<!--> 后面的 r='m' 外链会被当成注释吞掉，绕过「多于一个 r='m' 不导出」）。
 * 属性按规范的属性状态读（引号里的「>」不算收尾），值里的字符引用还原；同名属性取第一个（浏览器也是）
 */
export function htmlTags(input: string): HtmlTag[] {
  const html = input.replace(/\r\n?/g, '\n');
  const n = html.length;
  const out: HtmlTag[] = [];
  let i = 0;
  // 下一个「-->」「--!>」在哪里（-1：后面没有了）。找过的留着：每个注释都往后找到底的话，注释多的大页面要卡好几秒（2026-12-17）
  let dash = -2, bang = -2;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    const c1 = html[lt + 1] ?? '';
    if (html.startsWith('<!--', lt)) {
      const a = lt + 4;
      if (html[a] === '>') { i = a + 1; continue; }
      if (html.startsWith('->', a)) { i = a + 2; continue; }
      if (dash !== -1 && dash < a) dash = html.indexOf('-->', a);
      if (bang !== -1 && bang < a) bang = html.indexOf('--!>', a);
      if (dash < 0 && bang < 0) break;
      i = bang < 0 || (dash >= 0 && dash < bang) ? dash + 3 : bang + 4;
      continue;
    }
    // <!DOCTYPE …>、<![CDATA[…]]>、<?…>（浏览器当假注释）和结束标签：到下一个「>」
    if (c1 === '!' || c1 === '?' || c1 === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt < 0) break;
      i = gt + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(c1)) { i = lt + 1; continue; }
    let j = lt + 1;
    for (let c; j < n && !isWs((c = html.charCodeAt(j))) && c !== SLASH && c !== GT; ) j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs: Record<string, string> = {};
    for (;;) {
      for (let c; j < n && (isWs((c = html.charCodeAt(j))) || c === SLASH); ) j++;
      if (j >= n || html[j] === '>') break;
      let k = j + 1;
      for (let c; k < n && !isWs((c = html.charCodeAt(k))) && c !== SLASH && c !== GT && c !== 61; ) k++;
      const an = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && isWs(html.charCodeAt(j))) j++;
      let av = '';
      if (html[j] === '=') {
        j++;
        while (j < n && isWs(html.charCodeAt(j))) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const e = html.indexOf(q, j + 1);
          av = html.slice(j + 1, e < 0 ? n : e);
          j = e < 0 ? n : e + 1;
        } else {
          let e = j;
          for (let c; e < n && !isWs((c = html.charCodeAt(e))) && c !== GT; ) e++;
          av = html.slice(j, e);
          j = e;
        }
      }
      if (!(an in attrs)) attrs[an] = decodeAttr(av);
    }
    // 标签没收尾就到了结尾：浏览器丢掉它
    if (j >= n) break;
    j++;
    const tag: HtmlTag = { name, attrs };
    out.push(tag);
    if (name === 'plaintext') break;
    if (RAW_TEXT.has(name)) {
      const re = new RegExp('</' + name + '(?=[\\t\\n\\f />])', 'gi');
      re.lastIndex = j;
      const m = re.exec(html);
      if (name === 'script') tag.text = html.slice(j, m ? m.index : n);
      if (!m) break;
      const gt = html.indexOf('>', m.index);
      i = gt < 0 ? n : gt + 1;
      continue;
    }
    i = j;
  }
  return out;
}

/**
 * 响应体里 r='m' 的外链脚本（按文档的基准地址补全，去重；注释、原样文本里的不算：浏览器不执行它们，例如 IE 的条件注释）。
 * 基准地址按 HTML 规范：第一个带 href 的 <base>（按页面地址补全），没有就是页面地址。浏览器准备脚本时才补全 src，
 * 所以只管它后面的脚本（cf 新发现 11：原来不看 <base href>）
 */
export function rmScriptSrcs(html: string, base: string): string[] { return rmSrcsOf(htmlTags(html), base); }
function rmSrcsOf(tags: HtmlTag[], base: string): string[] {
  const out: string[] = [];
  let docBase = base;
  let based = false;
  for (const t of tags) {
    if (t.name === 'base' && !based && t.attrs.href !== undefined) {
      based = true;
      try { docBase = new URL(t.attrs.href.trim(), base).href; } catch { /* <base href> 补不全：用页面地址 */ }
      continue;
    }
    if (t.name !== 'script' || t.attrs.r !== 'm' || !t.attrs.src) continue;
    let url = t.attrs.src.trim();
    try { url = new URL(url, docBase).href; } catch { /* 地址不完整：照原样 */ }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/** 去掉地址里的 #片段（请求不带它，CDP 的 request.url 也没有） */
export const noHash = (u: string): string => { const i = u.indexOf('#'); return i < 0 ? u : u.slice(0, i); };

/** 有没有 r="m"（先用它挡掉不相干的页面，不用把整份 HTML 的标签都读一遍） */
const RM_ATTR = /[\s"'/]r\s*=\s*["']?m["'\s/>]/i;
/**
 * 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」。这一页是不是瑞数的：响应体里有 r="m" 的外链脚本，另外还要有一处独立的标志——
 * 内联脚本里有 $_ts 或 $_ss，或者有 r="m" 的内联脚本、meta。不看状态码（第一次打开返回 412、202、404、200 的都有），不看是哪个网站。
 * 标签要从响应体里找：解析时保护脚本就把它们从 DOM 里删了。
 * 是：返回 r="m" 外链的地址（按文档的基准地址补全）；不是：null
 */
export function riverPage(html: string, base: string): string[] | null {
  if (!RM_ATTR.test(html)) return null;
  const tags = htmlTags(html);
  const mark = tags.some((t) => (t.name === 'script' && t.attrs.src === undefined && (t.attrs.r === 'm' || /\$(?:_ts|_ss)\b/.test(t.text ?? ''))) || (t.name === 'meta' && t.attrs.r === 'm'));
  if (!mark) return null;
  const srcs = rmSrcsOf(tags, base);
  return srcs.length ? srcs : null;
}
