import _generate from '@babel/generator';
import type { File } from '@babel/types';

const generate = (typeof _generate === 'function' ? _generate : (_generate as any).default) as typeof _generate;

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
  for (const m of (result.rawMappings ?? []) as { generated: { line: number }; original?: { line: number; column: number } }[]) {
    const gi = m.generated.line - 1;
    if (gi < 0 || gi >= lineCount || lineOrigins[gi] !== -1 || !m.original) continue;
    const base = starts[m.original.line - 1];
    if (base === undefined) continue;
    lineOrigins[gi] = base + m.original.column;
  }
  return { code, lineOrigins };
}
