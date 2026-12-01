/**
 * 作用域里的 eval：哪些名字可能被按字符串引用（2026-12-01 用户：「语义转换还得改进」——qccqcc 请求函数所在的 IIFE 里有 eval，
 * 原来整个函数的变量一律不改名，KM、IV、TimesTamp、加密函数都还是 _0x…）。
 *
 * 只有「直接 eval」（eval(…)，callee 就是没被遮蔽的 eval 这个名字）能看到局部变量：
 *   - 参数是字符串字面量：解析它，里面出现的标识符都记下来（这些名字不能改，新名字也不能用它们）；
 *     字符串解析不了、里面还有 eval / with：看不清，整个函数不改名；
 *   - 参数不是字面量（运行时拼出来的代码）、或者有 with：看不清，整个函数不改名。
 * 间接 eval（(0, eval)(…)、window.eval(…)、var e = eval; e(…)）只在全局作用域执行，看不到局部变量，不影响改名。
 */
import * as t from '@babel/types';
import { parseCode } from './parser.js';

export interface EvalScopeInfo {
  /** 有看不清的动态代码（非字面量的直接 eval、with、字符串里还有 eval / with、字符串解析不了） */
  unknown: boolean;
  /** 字面量 eval 字符串里出现的标识符名 */
  names: Set<string>;
}

const literalCache = new Map<string, EvalScopeInfo>();

/** 一个字面量 eval 字符串：里面的标识符；解析不了或还有 eval / with 时 unknown */
export function evalStringInfo(code: string): EvalScopeInfo {
  const hit = literalCache.get(code);
  if (hit) return hit;
  const out: EvalScopeInfo = { unknown: false, names: new Set() };
  try {
    const ast = parseCode(code);
    t.traverseFast(ast as any, (n: any) => {
      if (t.isWithStatement(n)) out.unknown = true;
      else if (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' })) out.unknown = true;
      else if (t.isIdentifier(n)) out.names.add(n.name);
    });
  } catch {
    out.unknown = true;
  }
  if (literalCache.size > 500) literalCache.clear();
  literalCache.set(code, out);
  return out;
}

/** 直接 eval 调用（callee 是 eval 这个名字；是否被局部遮蔽由调用方用作用域判断） */
export function isDirectEvalCall(n: t.Node): n is t.CallExpression {
  return t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' });
}

const nodeCache = new WeakMap<t.Node, EvalScopeInfo>();

/** 一段代码（通常是函数体，含嵌套函数）里的 eval / with 汇总 */
export function evalScopeInfo(node: t.Node): EvalScopeInfo {
  const hit = nodeCache.get(node);
  if (hit) return hit;
  const out: EvalScopeInfo = { unknown: false, names: new Set() };
  t.traverseFast(node as any, (n: any) => {
    if (out.unknown) return;
    if (t.isWithStatement(n)) { out.unknown = true; return; }
    if (!isDirectEvalCall(n)) return;
    const arg = n.arguments[0];
    if (n.arguments.length !== 1 || !t.isStringLiteral(arg)) { out.unknown = true; return; }
    const info = evalStringInfo(arg.value);
    if (info.unknown) { out.unknown = true; return; }
    for (const x of info.names) out.names.add(x);
  });
  nodeCache.set(node, out);
  return out;
}
