/**
 * 2026-12-17 用户（剑鱼标讯 searchList，返回内容的密文有二十多万个字符）：记录加密调用时一个字符串最多记 20 万个字符（外面几层的变量 2 万个），
 * 再长的原来什么都不留，拿着整段密文的那次解密调用就认不出来。太长的改成记它的样子：一共多少个字符、均匀取出的 64 个字符。
 * 拿一段已知的长文本（返回内容里的密文）来比，两样都一样就是同一段
 */
export interface LongText { n: number; sample: string }
const SAMPLE = 64;
/** 不超过 64 个字符的，取出来的就是全部 */
export function longText(s: string): LongText {
  let sample = '';
  for (let i = 0; i < SAMPLE && s.length > 0; i++) sample += s[Math.floor((i * (s.length - 1)) / (SAMPLE - 1))];
  return { n: s.length, sample };
}
export const sameLong = (a: LongText, b: LongText): boolean => a.n === b.n && a.sample === b.sample;
