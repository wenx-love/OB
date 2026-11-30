/**
 * 按观测当作定值的对象字段（2026-11-30 用户：「_0x37c213.baseURL 我感觉可以直接自己定义一下……URL 这种比较长的，反正是个定值」）。
 *
 * 一次断点证明不了一个字段是定值（axios 的 config 每个请求都经过同一个函数，url 每次不同）。所以按多次断点累计：
 *   同一个变量（按声明位置）的同一个字段，在至少 MIN_PAUSES 次不同的暂停里读到的值完全相同、而且从来没有读到过别的值，
 *   值是非空、非数字、非布尔的字符串，才当作定值。还原视图另外要求所在函数里没有给这个字段赋值（见 restored-view.ts）。
 * 这是按观测的推断，不是证明：右栏的常量声明上写明读到几次。
 */

export interface FieldObservation {
  declStart: number;
  field: string;
  value: string;
  /** 读到这个值的暂停（编号去重：同一次暂停重复分析只算一次） */
  pauses: Set<number>;
  /** 某次暂停读到过不同的值 */
  conflict: boolean;
}

export interface ObservedField {
  declStart: number;
  field: string;
  value: string;
  pauses: number;
}

export const OBSERVED_MIN_PAUSES = 2;
/** 2026-11-30 用户：「config.method 的值是 post，这种也该定下来」。原来要求不少于 6 个字符，短值（post、json）被排除；
 * 判断是不是定值靠的是「多次暂停都相同、从没读到别的值、所在函数不写它」，与长短无关，所以只排除空字符串 */
export const OBSERVED_MIN_LENGTH = 1;

/** 把一次暂停读到的对象字段并入累计（按「声明位置|字段名」） */
export function recordFieldObservations(acc: Map<string, FieldObservation>, pause: number, values: { declStart: number; fields?: Record<string, string> }[]): void {
  for (const v of values) {
    if (!v.fields) continue;
    for (const [field, value] of Object.entries(v.fields)) {
      const k = v.declStart + '|' + field;
      const e = acc.get(k);
      if (!e) acc.set(k, { declStart: v.declStart, field, value, pauses: new Set([pause]), conflict: false });
      else {
        if (e.value !== value) e.conflict = true;
        e.pauses.add(pause);
      }
    }
  }
}

/** 满足条件、可以当作定值的字段 */
export function observedConstantFields(acc: Map<string, FieldObservation>): ObservedField[] {
  const out: ObservedField[] = [];
  for (const e of acc.values()) {
    if (e.conflict || e.pauses.size < OBSERVED_MIN_PAUSES) continue;
    if (e.value.length < OBSERVED_MIN_LENGTH || /^-?\d+(\.\d+)?$/.test(e.value) || e.value === 'true' || e.value === 'false') continue;
    if (!/^[A-Za-z_$][\w$]*$/.test(e.field)) continue;
    out.push({ declStart: e.declStart, field: e.field, value: e.value, pauses: e.pauses.size });
  }
  return out.sort((a, b) => a.declStart - b.declStart || a.field.localeCompare(b.field));
}
