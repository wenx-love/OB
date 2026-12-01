import _generate from '@babel/generator';
// 没有花括号的语句体又是 if / 循环等时换行缩进（与 DevTools 格式化一致）
import './printer-patch.js';
import type { File } from '@babel/types';
import * as generatorNodes from '@babel/generator/lib/nodes.js';

const generate = (typeof _generate === 'function' ? _generate : (_generate as any).default) as typeof _generate;

/**
 * 2026-11-30 用户：「把逗号表达式每一项放一行」。像 Chrome Sources 的格式化那样，`a(), b(), c()` 写成
 *   a(),
 *     b(),
 *     c()
 * 后面各项比语句多缩进一级。for (…; …; …) 头部里的保持一行。只改换行和缩进，不增删任何记号；紧凑模式下换行照常变成空格。
 * Babel 7.29 按节点类型从 generatorInfosMap 取打印函数（以 printMethod.bind(printer, node, parent) 调用），这里替换逗号表达式的那一个。
 */
{
  const infos: Map<string, any[]> | undefined = (generatorNodes as any).generatorInfosMap;
  const seq = infos?.get('SequenceExpression');
  if (seq && typeof seq[0] === 'function') {
    const original = seq[0];
    seq[0] = function (this: any, node: any, parent: any) {
      const inForHead = !!parent && (parent.type === 'ForStatement' || parent.type === 'ForInStatement' || parent.type === 'ForOfStatement');
      // (0, obj.m)(…) / (0, eval)(…)：改变 this 或间接调用的惯用写法，保持一行
      const thisIdiom = node.expressions?.length === 2 && node.expressions[0].type === 'NumericLiteral';
      if (inForHead || thisIdiom || !node.expressions || node.expressions.length < 2 || typeof this.printList !== 'function') return original.call(this, node, parent);
      this.printList(node.expressions, false, false, true, function (this: any, occurrenceCount: number, last: boolean) {
        this.tokenChar(44, occurrenceCount);
        if (!last) this.newline(1);
      });
    };
  }
}

export interface GenerateOptions {
  /** 是否保留注释（默认 true） */
  comments?: boolean;
  /** 缩进字符（默认 2 空格） */
  indent?: string;
}

/**
 * 从 AST 生成 JavaScript 代码。
 */
export function generateCode(ast: File, options: GenerateOptions = {}): string {
  const { comments = true, indent = '  ' } = options;

  const result = generate(ast, {
    comments,
    jsescOption: { minimal: true },
    retainLines: false,
    compact: false,
  } as any);  // Babel Generator 类型不完整，使用 any

  return result.code;
}

/** 行首偏移。按 ECMAScript 行终止符分行（LF、CRLF、单独的 CR、U+2028、U+2029），与 Babel loc 一致 */
export function lineStartOffsets(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue; // CRLF 在 LF 处换行
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) out.push(i + 1);
  }
  return out;
}

export interface GeneratedWithOrigins {
  code: string;
  /**
   * 生成代码每一行（下标 = 行号 - 1）上第一个有位置的片段在输入源码中的偏移；整行都没有位置时为 -1。
   * 用于把输入源码里的位置（例如断点）对到生成代码的行。
   */
  lineOrigins: number[];
  /**
   * 2026-12-01：完整的位置映射，成对排列 [生成代码偏移, 输入源码偏移, …]（按生成顺序，来自 Babel 的位置映射：每个有位置的节点的起点）。
   * 两栏互相定位时用它找到选中的那一段在另一栏的确切位置
   */
  positions: Int32Array;
}

/**
 * 与 generateCode 相同的输出，同时给出每一行对应的输入位置（来自 Babel 的位置映射，不改变生成结果）。
 * input 必须是 ast 解析时的源码文本。
 */
export function generateCodeWithLineOrigins(ast: File, input: string, options: GenerateOptions = {}): GeneratedWithOrigins {
  const { comments = true, indent = '  ' } = options;
  void indent;
  const result: any = generate(ast, {
    comments,
    jsescOption: { minimal: true },
    retainLines: false,
    compact: false,
    sourceMaps: true,
    sourceFileName: 'input.js',
  } as any);
  const code: string = result.code;
  const starts = lineStartOffsets(input);
  const lineCount = lineStartOffsets(code).length;
  const lineOrigins = new Array<number>(lineCount).fill(-1);
  const genStarts = lineStartOffsets(code);
  const raw = (result.rawMappings ?? []) as { generated: { line: number; column: number }; original?: { line: number; column: number } }[];
  const positions = new Int32Array(raw.length * 2);
  let n = 0;
  let lastGen = -1;
  for (const m of raw) {
    const gi = m.generated.line - 1;
    if (gi < 0 || gi >= lineCount || !m.original) continue;
    const base = starts[m.original.line - 1];
    if (base === undefined) continue;
    const inputOffset = base + m.original.column;
    if (lineOrigins[gi] === -1) lineOrigins[gi] = inputOffset;
    const gen = genStarts[gi] + m.generated.column;
    // 同一个生成位置只留第一条
    if (gen === lastGen) continue;
    lastGen = gen;
    positions[n++] = gen;
    positions[n++] = inputOffset;
  }
  return { code, lineOrigins, positions: positions.slice(0, n) };
}
