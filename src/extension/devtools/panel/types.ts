/**
 * 共享状态用到的数据形状（只有类型，没有代码）
 */
import type { CallRecordFound } from '../../debugger/types.js';

export interface Script {
  url: string;
  source: string;
  size: number;
  recovered?: string;
  transforms?: any[];
  stats?: any;
  // Phase 4: 位置级替换需要的字段
  scriptId?: string;
  startLine?: number;
  startColumn?: number;
}
// 2026-11-28（L1 j-20261128-04）：onNavigated 在同一文档内的地址变化（history.pushState、hash）也会触发，
// 而 qccqcc 的「下一页」正是 pushState。文档和脚本都没变，旧代码却清空了列表和选中，运行器因此在面板内预检之前停止。
// 现在先读被检查页面的文档身份（performance.timeOrigin 与 location.href）。只有读取成功、location.href 等于 onNavigated 报告的新地址、
// 并且 timeOrigin 等于记录值时，才算同一文档、保留列表；其余情况（读不到、读到旧文档、timeOrigin 不同）一律按新文档清空。
// 只在初始化与导航时更新身份，避免旧文档的响应回调把新文档身份提前写进旧列表。
// 判定是异步的：判定完成之前到达的脚本先排在 navGate 之后，免得新文档的同 URL 脚本被当作旧列表里的重复项丢掉。
export interface DocIdentity { timeOrigin: number; href: string }
export interface ReportRow { loc: string; exact: boolean; tag: string; rule: string; orig: string; repl: string }
export type LoadRec = { h: string; loads: string[]; differs: boolean };
/**
 * 页面的 HTML 文档：主页面和内嵌的页面，最多 4 个，按加载时的原文。用 DevTools 的资源接口读，不在页面里执行代码。
 * live：原文读不到，用的是页面现在的 HTML（DOM 序列化的结果）。行号对不上原文，页面脚本也可能改过 DOM，所以只认 liveHtmlHit 里的那几处。
 */
export interface PageDoc { url: string; content: string; live?: boolean }
/** 往里追的起点：最近看的那个字段的写入位置（原文里的范围）。没找到按名字的写入时（名字是算出来的请求头），在 scan 的脚本里找名字是运行时算的请求头写入 */
/** pre：2026-12-06 同花顺，不用暂停就在它的闭包里求出来的、它调用的函数（开始记录时直接加进来，第一次请求就记得到） */
export interface TraceSeed { sc: Script; start: number; end: number; pre?: CallRecordFound[]; chain?: ChainArm[] }
/** 值一路返回出来的一个函数（key：记录加密调用时它的那个点）和它调用的、在闭包里求出了定义位置的函数：记录时直接加进来 */
export interface ChainArm { key: string; callees: CallRecordFound[] }
