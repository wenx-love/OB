import * as t from '@babel/types';
import _traverse from '@babel/traverse';
import _generate from '@babel/generator';
// 没有花括号的语句体又是 if / 循环等时换行缩进（与 DevTools 格式化一致）
import '../printer-patch.js';
import type { TransformRecord } from '../../types/index.js';

export const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;
export const generate = (typeof _generate === 'function' ? _generate : (_generate as any).default) as typeof _generate;

/** 节点在输入源码中的偏移区间；节点由前一步生成、没有位置时为 null */
export interface SourceRange {
  start: number | null;
  end: number | null;
}

export function rec(node: t.Node, original: string, replaced: string): TransformRecord {
  return {
    line: node.loc?.start.line ?? 0,
    column: node.loc?.start.column ?? 0,
    original,
    replaced,
    source: 'ast-transform',
  };
}

export { t };
export type { TransformRecord };
