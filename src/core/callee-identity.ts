/**
 * Phase 4.7 第 3 步 I2：调用点的被调用者是否就是被捕获的函数（含别名链与自替换包装）。
 *
 * 替换一个调用点需要两类证据：
 *   - 运行时：捕获记录的调用位置（调用方栈帧）就是这个调用点，说明这次调用确实进入了被捕获的函数。
 *     预检只对记录里的 callLocations 逐个检查，这一条由调用方保证。
 *   - 静态（本模块）：这个调用点的被调用者在任何一次执行中都只能指向被捕获的函数，或一个以相同参数委托给它的包装。
 *
 * 接受的形状：
 *   1. 直接调用：标识符的绑定就是被捕获的函数（函数声明或 var f = function），且只在函数自身内部被重新赋值。
 *   2. 别名链：标识符经 `var X = Y`（每一层都在函数作用域内、没有被重新赋值或重复声明）解析到形状 1 或 3 的根绑定。
 *      全局（Program 作用域）别名不接受：其他脚本可以改写同名的 window 属性。
 *   3. 自替换包装（jsjiami / OB 常见）：被捕获的是函数表达式 F，根绑定是函数声明 R，且
 *        - R 的唯一一次重新赋值就是 `R = F`，位于 R 自身体内；
 *        - R 的函数体以 `return R = F, R(p1, …, pn)` 结束，p1…pn 是 R 的全部形参、顺序不变；
 *        - R 的形参只在 F 内部被改写（因此委托时传入的仍是原参数）。
 *      这样，经 R 的调用要么直接进入 F 的某个实例，要么由 R 以相同参数委托给 F 的新实例。
 *      不同实例的返回值是否一致，属于验证层（同参数一致观测、静态特征）的判断，不在这里假设。
 */
import type { NodePath, Binding } from '@babel/traverse';
import * as t from '@babel/types';
import { functionOfBinding, reassignedOutside } from './replacement-safety.js';

export type CalleeIdentity =
  | { ok: true; via: 'direct' | 'alias' | 'self-replacing' | 'alias+self-replacing'; chain: string[] }
  | { ok: false; code: string; message: string };

const MAX_ALIAS_DEPTH = 16;

/** 形状 3：root 是 fn 的自替换包装 */
export function isSelfReplacingWrapper(root: Binding, fn: NodePath<t.Function>): boolean {
  const outer = root.path;
  if (!outer.isFunctionDeclaration() || !outer.node.id) return false;
  const name = outer.node.id.name;
  const assign = fn.parentPath;
  if (!assign || !assign.isAssignmentExpression({ operator: '=' })) return false;
  const left = assign.node.left;
  if (!t.isIdentifier(left, { name }) || assign.scope.getBinding(name) !== root) return false;
  if (root.constantViolations.length !== 1 || root.constantViolations[0].node !== assign.node) return false;
  if (!assign.findParent((p) => p.node === outer.node)) return false;

  // return R = F, R(p1, …, pn) 是外层函数体的最后一条语句
  const body = outer.node.body.body;
  const last = body[body.length - 1];
  if (!t.isReturnStatement(last) || !t.isSequenceExpression(last.argument)) return false;
  const seq = last.argument.expressions;
  if (seq.length !== 2 || seq[0] !== assign.node) return false;
  const call = seq[1];
  if (!t.isCallExpression(call) || !t.isIdentifier(call.callee, { name })) return false;
  const params = outer.node.params;
  if (!params.every((p) => t.isIdentifier(p))) return false;
  if (call.arguments.length !== params.length) return false;
  for (let i = 0; i < params.length; i++) {
    const a = call.arguments[i];
    const pname = (params[i] as t.Identifier).name;
    if (!t.isIdentifier(a, { name: pname })) return false;
    const pb = outer.scope.getBinding(pname);
    if (!pb || pb.kind !== 'param') return false;
    // 形参只能在 F 内部被改写：F 只有在被调用之后才执行，委托时传入的仍是原参数
    if (pb.constantViolations.some((v) => !v.findParent((p) => p.node === fn.node))) return false;
  }
  return true;
}

/** 根绑定是否指向 fn（形状 1 或 3） */
function rootMatches(root: Binding, fn: NodePath<t.Function>): 'direct' | 'self-replacing' | null {
  const target = functionOfBinding(root);
  if (target && target.node === fn.node) return reassignedOutside(root, target) ? null : 'direct';
  if (isSelfReplacingWrapper(root, fn)) return 'self-replacing';
  return null;
}

/**
 * 判断 callPath 的被调用者（必须是普通标识符）是否只能指向 fn。
 * fn 是按捕获记录的入口位置在同一份 AST 中唯一定位到的函数。
 */
export function resolveCalleeIdentity(callPath: NodePath<t.CallExpression>, fn: NodePath<t.Function>): CalleeIdentity {
  const callee = callPath.node.callee;
  if (!t.isIdentifier(callee)) return { ok: false, code: 'callee-not-identifier', message: `被调用者是 ${callee.type}，不是普通标识符，不进入替换候选` };
  const first = callPath.scope.getBinding(callee.name);
  if (!first) return { ok: false, code: 'callee-binding-unresolved', message: `${callee.name} 在该调用点的作用域里无法解析` };
  let binding: Binding = first;
  const chain = [callee.name];
  const seen = new Set<Binding>();
  for (let depth = 0; depth <= MAX_ALIAS_DEPTH; depth++) {
    const direct = functionOfBinding(binding);
    if (direct && direct.node === fn.node && reassignedOutside(binding, direct)) {
      const name = chain[chain.length - 1];
      return { ok: false, code: 'binding-reassigned', message: `${name} 在函数外部被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const m = rootMatches(binding, fn);
    if (m) {
      const via = chain.length === 1 ? m : m === 'direct' ? 'alias' : 'alias+self-replacing';
      return { ok: true, via, chain };
    }
    // 不是根：只接受函数作用域内、未被改写的 var X = Y
    if (seen.has(binding)) return { ok: false, code: 'callee-alias-cycle', message: `别名链 ${chain.join(' → ')} 出现循环` };
    seen.add(binding);
    const p: NodePath = binding.path;
    const name = chain[chain.length - 1];
    if (p.isVariableDeclarator() && binding.scope.path.isProgram()) {
      return { ok: false, code: 'callee-alias-global', message: `别名 ${name} 声明在全局作用域：其他脚本可以改写同名的 window 属性，无法确认它指向被捕获的函数` };
    }
    if (!p.isVariableDeclarator() || !t.isIdentifier(p.node.init)) {
      return { ok: false, code: functionOfBinding(binding) ? 'callee-binding-mismatch' : 'callee-binding-unresolved',
        message: chain.length === 1
          ? `${name} 不是被捕获函数的绑定，也不是 var ${name} = <标识符> 形式的别名，无法确认它指向被捕获的函数`
          : `别名链 ${chain.join(' → ')} 的末端 ${name} 既不是被捕获的函数，也不是可证明的自替换包装` };
    }
    if (binding.constantViolations.length > 0) {
      return { ok: false, code: 'callee-alias-reassigned', message: `别名 ${name} 被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const next = p.node.init.name;
    const nb: Binding | undefined = p.scope.getBinding(next);
    if (!nb) return { ok: false, code: 'callee-binding-unresolved', message: `别名链 ${chain.join(' → ')} → ${next}：${next} 无法解析` };
    chain.push(next);
    binding = nb;
  }
  return { ok: false, code: 'callee-alias-too-deep', message: `别名链超过 ${MAX_ALIAS_DEPTH} 层：${chain.slice(0, 5).join(' → ')} …` };
}
