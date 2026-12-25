import * as t from '@babel/types';
import type { File } from '@babel/types';
import { traverse, generate, rec, type TransformRecord } from './_common.js';

/** 折出来的数、字符串留着原来那个式子的位置（2026-12-25：没有位置的数，识别加密常量时会跳过） */
function at<T extends t.Node>(n: T, from: t.Node): T { n.start = from.start; n.end = from.end; n.loc = from.loc; return n; }

export function constantFolding(ast: File): { count: number; transforms: TransformRecord[] } {
  const transforms: TransformRecord[] = [];
  let count = 0;

  traverse(ast, {
    BinaryExpression(path) {
      const result = path.evaluate();
      if (!result.confident) return;
      const val = result.value;

      let before: string;
      try {
        before = generate(path.node, { compact: true }).code;
      } catch {
        before = '(expression)';
      }

      if (typeof val === 'string') {
        transforms.push(rec(path.node, before, JSON.stringify(val)));
        path.replaceWith(at(t.stringLiteral(val), path.node));
        count++;
      } else if (typeof val === 'number' && Number.isFinite(val)) {
        transforms.push(rec(path.node, before, String(val)));
        if (val < 0) {
          path.replaceWith(at(t.unaryExpression('-', at(t.numericLiteral(-val), path.node)), path.node));
        } else {
          path.replaceWith(at(t.numericLiteral(val), path.node));
        }
        count++;
      } else if (typeof val === 'boolean') {
        transforms.push(rec(path.node, before, String(val)));
        path.replaceWith(at(t.booleanLiteral(val), path.node));
        count++;
      }
    },
  });

  return { count, transforms };
}
