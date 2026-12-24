import * as t from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';

/** 一头取出、另一头放回，接收者必须相同。普通 push 或 shift 不是旋转。 */
export function rotationTarget(call: t.CallExpression): t.Expression | null {
  const method = (m: t.MemberExpression) => m.computed
    ? t.isStringLiteral(m.property) ? m.property.value : null
    : t.isIdentifier(m.property) ? m.property.name : null;
  const put = call.callee, take = call.arguments[0];
  if (!t.isMemberExpression(put) || call.arguments.length !== 1 || !t.isCallExpression(take) ||
      !t.isMemberExpression(take.callee) || take.arguments.length) return null;
  const a = method(put), b = method(take.callee);
  if (!((a === 'push' && b === 'shift') || (a === 'unshift' && b === 'pop'))) return null;
  return t.isNodesEquivalent(put.object, take.callee.object) ? put.object : null;
}

/** 仅用于辨认表的身份。沙箱核对数组摘要仍有独立的长度和自替换要求。 */
function stringTable(b: Binding): boolean {
  const strings = (n: t.Node | null | undefined) => t.isArrayExpression(n) && n.elements.length >= 2 && n.elements.every(e => t.isStringLiteral(e));
  if (b.path.isVariableDeclarator()) return strings(b.path.node.init);
  if (!b.path.isFunctionDeclaration() || b.path.node.params.length) return false;
  return b.path.node.body.body.some(s => t.isVariableDeclaration(s) && s.declarations.some(d => strings(d.init)));
}

/** 证明循环实际转动的是哪个实参：a.push(a.shift()) 中 a 是形参本身，或 const a = f() 取到的表。
 * 用 Babel 的绑定逐一对应，不能因为循环中另一个数组在旋转就吸收整个立即调用函数。 */
export function rotatedTable(call: NodePath<t.CallExpression>): Binding | null {
  const fn = call.node.callee;
  if (!(t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn)) || fn.async || fn.generator) return null;
  if (!call.node.arguments.some(a => t.isIdentifier(a))) return null;
  const callee = call.get('callee');
  const tables = new Set<Binding>();
  callee.traverse({
    Function(p) { p.skip(); },
    CallExpression(p) {
      const target = rotationTarget(p.node);
      if (!t.isIdentifier(target) || !p.findParent(q => q === callee || q.isLoop())?.isLoop()) return;
      let binding = p.scope.getBinding(target.name);
      if (!binding?.constant) return;
      let factory = false;
      if (binding.path.isVariableDeclarator()) {
        const init = binding.path.node.init;
        factory = t.isCallExpression(init) && init.arguments.length === 0;
        const src = factory && t.isCallExpression(init) ? init.callee : init;
        if (!t.isIdentifier(src)) return;
        binding = binding.path.scope.getBinding(src.name);
      }
      if (!binding?.constant || binding.kind !== 'param' || binding.scope !== callee.scope) return;
      const arg = call.node.arguments[fn.params.indexOf(binding.identifier)];
      if (!t.isIdentifier(arg)) return;
      const table = call.scope.getBinding(arg.name);
      if (table && table.path.isFunctionDeclaration() === factory && stringTable(table)) tables.add(table);
    },
  });
  return tables.size === 1 ? [...tables][0] : null;
}
