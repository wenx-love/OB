/** 脚本里换过顺序的 Base64 字母表：拆信封（field-verdict-lines.ts）、搜算法步骤（field-custom.ts）都用 */
import { base64Tables } from '../../../core/value-envelope.js';
import { scripts } from './script-store.js';
import type { Script } from './types.js';

/** 各个脚本原文里换过顺序的 Base64 字母表（value-envelope.ts 的 base64Tables）：按脚本记着，源码换了重找。11 MB 的脚本找一遍十几毫秒 */
const base64TablesOf = new WeakMap<Script, { len: number; tables: { table: string; at: number }[] }>();
export function scriptBase64Tables(): { sc: Script; table: string; at: number }[] {
  const out: { sc: Script; table: string; at: number }[] = [];
  for (const sc of scripts) {
    let c = base64TablesOf.get(sc);
    if (!c || c.len !== sc.source.length) { c = { len: sc.source.length, tables: base64Tables(sc.source) }; base64TablesOf.set(sc, c); }
    for (const x of c.tables) if (!out.some((y) => y.table === x.table)) out.push({ sc, table: x.table, at: x.at });
  }
  return out;
}
