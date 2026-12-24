/**
 * 写成文字的小工具：地址、大小、时间、取随机编号
 */

export function longestLine(text: string): number {
  let max = 0;
  let from = 0;
  for (;;) {
    const i = text.indexOf('\n', from);
    const end = i < 0 ? text.length : i;
    if (end - from > max) max = end - from;
    if (i < 0) return max;
    from = i + 1;
  }
}
export function fnv32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// ── 工具 ──
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    // 取文件名 + query 参数（combo 类 URL 靠 query 区分）
    const pathname = u.pathname;
    const filename = pathname.split('/').pop() || pathname;
    const query = u.search ? u.search.slice(0, 60) : '';
    const display = filename + query;
    return display.length > 80 ? display.slice(0, 77) + '...' : display;
  } catch {
    return url.length > 80 ? url.slice(0, 77) + '...' : url;
  }
}
export function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, '0')).join('');
export const waitUntil = async (fn: () => boolean, ms: number): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
};
/** 同一页面：来源 + 路径（不管查询参数和 #） */
export const pageKeyOf = (u: string): string => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u.split(/[?#]/)[0]; } };
export const hostOf = (u: string): string => { try { return new URL(u).host; } catch { return ''; } };
/** 像一段数据的文字（JSON、a=b&c=d）：密钥、盐不会写成这样 */
export function dataText(s: string): boolean {
  if (/^\s*[{[]/.test(s)) { try { JSON.parse(s); return true; } catch { return false; } }
  return /^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)+$/.test(s);
}
/** 页面的名字：域名加路径（不带参数） */
export function pageName(url: string): string { try { const u = new URL(url); return u.host + u.pathname; } catch { return url; } }
/** 秒数写成「3 秒」「5 分 2 秒」「2 小时 3 分」 */
export function fmtSeconds(s: number): string {
  if (s < 60) return s + ' 秒';
  if (s < 3600) return Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '');
  if (s < 86400 * 2) return Math.floor(s / 3600) + ' 小时' + (Math.floor(s / 60) % 60 ? ' ' + (Math.floor(s / 60) % 60) + ' 分' : '');
  return Math.floor(s / 86400) + ' 天';
}
export const quoteShort = (s: string): string => JSON.stringify(s.length > 60 ? s.slice(0, 60) + '…' : s);
export const fmtAgo = (ms: number): string => (ms < 1000 ? Math.round(ms) + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒');
export const hexText = (b: ArrayLike<number>): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/**
 * 记录到的一个参数（消息、密钥……）：参数框里的一行（值本身、长度、变量名），拼成它的式子（"appCode=" + 请求体字段 data.appCode + …），
 * 和框下面的说明（其中哪一段写在脚本里、是哪个函数返回的、其余是调用时算出来的）
 */
/** 字符串不是按 UTF-8 转成字节时补的话（每个字符一个字节；2026-12-14 match/1：每个字符两个字节） */
export const bytesAsText = (as: string | undefined): string => (as === 'latin1' ? '，每个字符当一个字节' : as === 'utf16le' ? '，按 UTF-16 转成字节（每个字符两个字节，低位在前）' : '');
/**
 * 2026-12-06 用户（jianyu360 searchList）：返回 { antiEncrypt: 1, data, secretKey }——secretKey 是 RSA 密文，页面用私钥解出 16 个字符，
 * 再拿它当 AES-CTR 的密钥解 data（解密在隐藏的同源 iframe 里，AES 用的是浏览器自带的 crypto.subtle）。「插件分析不出来…我要的是所有网站都能解出来」。
 * 这种密钥是收到返回内容之后页面才算出来的，脚本里、闭包里都没有；但算它的那次调用（这里是 JSEncrypt 的 decrypt）记录到了。
 * 做法（不认站点、不认函数名）：发这次请求之后记录到的调用里出现过的值（返回值、参数）逐个当密钥，在本地按标准算法解；
 * 解出整段读得通的文本才算（和别的本地核对同一个标准），结论里写明这把密钥是哪次调用的返回值（或参数）。
 */
/** 把调用的名字放进一句话里：名字两头是汉字、括号的不加空格（「函数 decrypt（jsencrypt.min.js）」） */
export const labelInText = (label: string): string => (/^[\u4e00-\u9fff]/.test(label) ? '' : ' ') + label + (/[\u4e00-\u9fff）]$/.test(label) ? '' : ' ');
/** 出错的原因：第一行，最多 160 个字符 */
export function errText(e: unknown): string {
  return String((e as any)?.message ?? e).split('\n')[0].slice(0, 160);
}
export function fmtPos(p: { lineNumber: number; columnNumber: number }): string {
  return p.lineNumber < 0 ? '未知' : `${p.lineNumber + 1}:${p.columnNumber + 1}`;
}
