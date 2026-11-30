/**
 * 断点读到的对象字段值，在右栏直接替换（适用于任何网站，只看代码位置与断点证据）。
 *
 * 2026-11-30 用户：「config.method 的值是 post，第一次就能定下来；跟之前 key、iv 的值一样直接替换，太长就省略号」
 * 「我要的不只是针对这一个网站，是对所有网站都适用的插件」。
 *
 * 规则（与网站无关）：
 *   - 同一个变量（按声明位置）的同一个字段，第一次断点读到值就直接替换；
 *   - 之后某次暂停读到不同的值（或类型不同），就撤回，右栏恢复成读取（例如 axios 的 config.url 每个请求不同）；
 *   - 只收原始类型（字符串、数字、布尔），断点时只读数据属性、不调用 getter；空字符串不换；
 *   - 还原视图另外要求：所在函数里没有写这个字段、变量本身没有被重新赋值、不是全局变量等（见 restored-view.ts）。
 * 一次断点只能说明「这次读到的是这个值」，所以右栏在函数开头写一行注释，列出按断点读到直接替换的字段与读到的次数。
 */

export type FieldKind = 'string' | 'number' | 'boolean';

export interface FieldObservation {
  declStart: number;
  field: string;
  value: string;
  kind: FieldKind;
  /** 读到这个值的暂停（编号去重：同一次暂停重复分析只算一次） */
  pauses: Set<number>;
  /** 某次暂停读到过不同的值或不同的类型 */
  conflict: boolean;
}

export interface ObservedField {
  declStart: number;
  field: string;
  value: string;
  kind: FieldKind;
  pauses: number;
}

/** 读到 1 次就替换（用户要求「第一次就能定下来」）；读到不同的值随时撤回 */
export const OBSERVED_MIN_PAUSES = 1;

/** 把一次暂停读到的对象字段并入累计（按「声明位置|字段名」）。fieldKinds 只标数字与布尔，没标的是字符串 */
export function recordFieldObservations(
  acc: Map<string, FieldObservation>,
  pause: number,
  values: { declStart: number; fields?: Record<string, string>; fieldKinds?: Record<string, 'number' | 'boolean'> }[],
): void {
  for (const v of values) {
    if (!v.fields) continue;
    for (const [field, value] of Object.entries(v.fields)) {
      const kind: FieldKind = v.fieldKinds?.[field] ?? 'string';
      const k = v.declStart + '|' + field;
      const e = acc.get(k);
      if (!e) acc.set(k, { declStart: v.declStart, field, value, kind, pauses: new Set([pause]), conflict: false });
      else {
        if (e.value !== value || e.kind !== kind) e.conflict = true;
        e.pauses.add(pause);
      }
    }
  }
}

/** 值本身能不能写成字面量 */
export function usableFieldValue(value: string, kind: FieldKind): boolean {
  if (kind === 'string') return value.length > 0;
  if (kind === 'boolean') return value === 'true' || value === 'false';
  return /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
}

/** 满足条件、可以直接替换的字段 */
export function observedConstantFields(acc: Map<string, FieldObservation>): ObservedField[] {
  const out: ObservedField[] = [];
  for (const e of acc.values()) {
    if (e.conflict || e.pauses.size < OBSERVED_MIN_PAUSES) continue;
    if (!usableFieldValue(e.value, e.kind) || !e.field) continue;
    out.push({ declStart: e.declStart, field: e.field, value: e.value, kind: e.kind, pauses: e.pauses.size });
  }
  return out.sort((a, b) => a.declStart - b.declStart || a.field.localeCompare(b.field));
}

/** 注释与日志里显示的值：太长的用省略号 */
export function fieldValueText(value: string, kind: FieldKind, max = 60): string {
  if (kind !== 'string') return value;
  return JSON.stringify(value.length > max ? value.slice(0, max) + '…' : value);
}
