/**
 * 2026-12-01 用户：「对象改成一行就一个值，键加粗」。
 * 后台把 V8 的对象预览拼成一行（{id: "…", type: "decrypt", …}，类实例前面带类名，Map 是 {"a" => 1}）。
 * 这里按顶层逗号拆成「键、值」，提示框里一行一个，键加粗。字符串、括号里的逗号不拆；拆不开就返回 null（照原样一行显示）。
 */
export interface ObjectPreviewEntry {
  key: string;
  /** 键与值之间的写法：': '（对象）或 ' => '（Map） */
  sep: string;
  value: string;
}
export interface ObjectPreviewParts {
  /** 类名（普通对象为空） */
  head: string;
  entries: ObjectPreviewEntry[];
  /** 预览里还有没列出的属性（…） */
  more: boolean;
}

/** 顶层逗号拆分：跳过引号里的内容（含转义）、成对的括号 */
function splitTop(s: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { if (--depth < 0) return null; }
    else if (ch === ',' && depth === 0) { out.push(s.slice(from, i)); from = i + 1; }
  }
  if (quote || depth !== 0) return null;
  out.push(s.slice(from));
  return out;
}

/** 一项「键: 值」或「键 => 值」：在顶层（不在引号、括号里）找第一个分隔 */
function splitEntry(part: string): ObjectPreviewEntry | null {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && ch === ':' && part[i + 1] === ' ') return { key: part.slice(0, i), sep: ': ', value: part.slice(i + 2) };
    else if (depth === 0 && part.startsWith(' => ', i)) return { key: part.slice(0, i), sep: ' => ', value: part.slice(i + 4) };
  }
  return null;
}

export function splitObjectPreview(text: string): ObjectPreviewParts | null {
  const m = /^(?:([A-Za-z_$][\w$.]*) )?\{/.exec(text);
  if (!m || !text.endsWith('}')) return null;
  const inner = text.slice(m[0].length, -1);
  if (!inner.trim()) return null;
  const parts = splitTop(inner);
  if (!parts) return null;
  const entries: ObjectPreviewEntry[] = [];
  let more = false;
  for (const raw of parts) {
    const p = raw.trim();
    if (p === '…') { more = true; continue; }
    const e = splitEntry(p);
    if (!e || !e.key) return null;
    entries.push(e);
  }
  if (entries.length === 0) return null;
  return { head: m[1] ?? '', entries, more };
}

/** 复制用的文字：与提示框里看到的一样，一行一个 */
export function objectPreviewLines(p: ObjectPreviewParts): string {
  const rows = p.entries.map((e, i) => '  ' + e.key + e.sep + e.value + (i < p.entries.length - 1 || p.more ? ',' : ''));
  if (p.more) rows.push('  …');
  return (p.head ? p.head + ' ' : '') + '{\n' + rows.join('\n') + '\n}';
}

/**
 * 2026-12-02 用户：「悬停在上面时，对象的话能不能显示完整，不用省略号」。悬停改用完整写法后，值里会有嵌套的对象和数组：
 * 对象一行一个键（每一层都是），数组里有对象或数组时一行一个元素，只有简单值的数组仍写在一行。
 */
export type StructParts =
  | { kind: 'object'; head: string; entries: ObjectPreviewEntry[]; more: boolean }
  | { kind: 'array'; head: string; items: string[]; more: boolean };

/** 数组写法 (n) [a, b, …] 或 [a, b]：按顶层逗号拆成元素 */
export function splitArrayPreview(text: string): { head: string; items: string[]; more: boolean } | null {
  const m = /^(?:\((\d+)\) )?\[/.exec(text);
  if (!m || !text.endsWith(']')) return null;
  const inner = text.slice(m[0].length, -1);
  if (!inner.trim()) return null;
  const parts = splitTop(inner);
  if (!parts) return null;
  const items: string[] = [];
  let more = false;
  for (const raw of parts) {
    const p = raw.trim();
    if (p === '…') { more = true; continue; }
    if (!p) return null;
    items.push(p);
  }
  return { head: m[1] ? '(' + m[1] + ')' : '', items, more };
}

export function parseStruct(text: string): StructParts | null {
  const o = splitObjectPreview(text);
  if (o) return { kind: 'object', ...o };
  const a = splitArrayPreview(text);
  return a ? { kind: 'array', ...a } : null;
}

/** 数组要不要一行一个元素：元素里有对象或数组 */
export function arrayNeedsRows(s: StructParts): boolean {
  return s.kind === 'array' && s.items.some((x) => parseStruct(x) !== null);
}

/** 复制用的文字：与提示框里看到的排法相同（每层缩进两格） */
export function structLines(text: string, indent = ''): string {
  const s = parseStruct(text);
  if (!s || (s.kind === 'array' && !arrayNeedsRows(s))) return text;
  const inner = indent + '  ';
  const vals = s.kind === 'object' ? s.entries.map((e) => e.key + e.sep + structLines(e.value, inner)) : s.items.map((x) => structLines(x, inner));
  if (s.more) vals.push('…');
  const head = s.head ? s.head + ' ' : '';
  const [open, close] = s.kind === 'object' ? ['{', '}'] : ['[', ']'];
  return head + open + '\n' + vals.map((v) => inner + v).join(',\n') + '\n' + indent + close;
}

/** 收起时显示的短值：里面的对象写成 {…}、数组写成 (n) […]，长字符串和长值截短 */
function shortValue(v: string): string {
  const s = parseStruct(v);
  if (s) return (s.head ? s.head + ' ' : '') + (s.kind === 'object' ? '{…}' : '[…]');
  if (/^["']/.test(v) && v.length > 26) return v.slice(0, 22) + '…' + v[0];
  return v.length > 30 ? v.slice(0, 27) + '…' : v;
}

/**
 * 2026-12-02 用户：「对象里面的对象、数组这些显示的时候先收起来，点击才能查看」。收起时那一行显示的摘要（与 DevTools 相同的写法）：
 * {键: 值, 键: 值, …}、(n) [值, 值, …]，里面的对象、数组写成 {…} / […]，总长约 maxLen 个字符，放不下的写成 …
 */
export function structSummary(s: StructParts, maxLen = 60): string {
  const parts = s.kind === 'object' ? s.entries.map((e) => e.key + e.sep + shortValue(e.value)) : s.items.map(shortValue);
  let body = '';
  let i = 0;
  for (; i < parts.length; i++) {
    const next = (body ? body + ', ' : '') + parts[i];
    if (next.length > maxLen && i > 0) break;
    body = next;
  }
  const more = i < parts.length || s.more;
  const [open, close] = s.kind === 'object' ? ['{', '}'] : ['[', ']'];
  return (s.head ? s.head + ' ' : '') + open + body + (more ? (body ? ', …' : '…') : '') + close;
}
