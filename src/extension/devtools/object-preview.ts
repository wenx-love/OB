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
