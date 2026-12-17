/**
 * multipart/form-data 的请求体拆成一个个字段（2026-12-17 用户：「multipart 的文本字段」照存，
 * 「multipart 的二进制字段（文件上传）不存，只记字段名和长度」）。
 * 按字节拆：文件的内容可以是任何字节，先当文字解码就拆坏了。不带别的依赖，后台能用
 */

/** text：文本字段的值，文件和不是文字的没有；length：内容有几个字节；file：带文件名的 */
export interface FormPart { name: string; text?: string; length: number; file: boolean }

/** 每个字节一个字符 */
function binaryString(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
/** 是 UTF-8 的文字就解出来，不是的给 null */
export function utf8Text(b: Uint8Array): string | null {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b); } catch { return null; }
}
/** 脚本用 new Blob([JSON.stringify(x)], { type: 'application/json' }) 放进去的：文件名是浏览器补的 blob，内容是文字，不是上传的文件 */
const TEXT_TYPE = /^(text\/|application\/(json|xml)\b|[^;]*\+(json|xml)\b)/i;

/**
 * contentType：请求头 Content-Type 的原文，分隔串（boundary）写在里面；没写的看正文第一行。不是 multipart 的样子给 null。
 * 字段名里的引号、换行浏览器写成 %22、%0D、%0A，还原
 */
export function multipartParts(body: Uint8Array, contentType: string): FormPart[] | null {
  const bin = binaryString(body);
  const b = /;\s*boundary=(?:"([^"]+)"|([^\s;,]+))/i.exec(contentType);
  const boundary = b?.[1] ?? b?.[2] ?? /^--([^\r\n]{1,200})\r\n/.exec(bin)?.[1];
  if (!boundary) return null;
  const mark = '--' + boundary;
  let at = bin.startsWith(mark) ? 0 : bin.indexOf('\r\n' + mark) + 2;
  if (at === 1) return null;
  const out: FormPart[] = [];
  while (at >= 0 && !bin.startsWith('--', at + mark.length) && out.length < 1000) {
    const head = bin.indexOf('\r\n', at + mark.length), blank = head < 0 ? -1 : bin.indexOf('\r\n\r\n', head);
    if (blank < 0) break;
    const next = bin.indexOf('\r\n' + mark, blank + 4), end = next < 0 ? bin.length : next;
    const headers = new TextDecoder().decode(body.subarray(head, blank));
    const where = /^content-disposition:(.*)$/im.exec(headers)?.[1] ?? '';
    const n = /;\s*name=(?:"([^"]*)"|([^\s;]+))/i.exec(where), f = /;\s*filename\*?=(?:"([^"]*)"|([^\s;]+))/i.exec(where);
    const content = body.subarray(blank + 4, end);
    const isText = !f || ((f[1] ?? f[2]) === 'blob' && TEXT_TYPE.test(/^content-type:\s*(.*)$/im.exec(headers)?.[1] ?? ''));
    const text = isText ? utf8Text(content) : null;
    if (n) out.push({ name: (n[1] ?? n[2]).replace(/%(22|0D|0A)/gi, (_m, x) => String.fromCharCode(parseInt(x, 16))), ...(text !== null ? { text } : {}), length: content.length, file: !!f });
    at = next < 0 ? -1 : next + 2;
  }
  return out.length ? out : null;
}

/** 文本字段写成一段 JSON：{"字段名":"值"}，同名的几个写成数组。照出现的先后拼（放进对象的话，数字样子的名字会被排到前面） */
export function textFieldsJson(parts: readonly FormPart[]): string {
  const m = new Map<string, string[]>();
  for (const p of parts) if (p.text !== undefined) m.set(p.name, [...(m.get(p.name) ?? []), p.text]);
  return '{' + [...m].map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v.length > 1 ? v : v[0])).join(',') + '}';
}
