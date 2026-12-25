/** 命名空间别名只改变还原视图。保留原对象、属性初始化和方法调用的接收者。
 * 用绑定区分同名变量；没有声明的名字才以字符串为身份。全局数据属性在其他脚本里不被
 * 改写是显示时明确标注的假设，不把这类对象计入 provenObjects。
 */
import * as t from '@babel/types';
import type { NodePath, Scope } from '@babel/traverse';
import type { ImplicitGlobalAssignment } from '../dead-decoder.js';
import { walk } from '../quick-walk.js';
import { functionOf, global, identity, keyOf, nameStability, type Init, type Member, type SymbolKey } from './name-stability.js';
import { isWriteContext, type ObjectRejection } from './read-only-objects.js';

type Candidate = Member & { path: NodePath<Init>; value: t.ObjectExpression; scope: Scope; afterRotation: boolean };
type AliasCandidate = Member & { sourceRef: t.Identifier; sourceSymbol: SymbolKey };
/** 要在页面里核对的一条：object.key 此刻是不是就是 target（都是脚本顶层或全局的名字） */
export type AliasCheck = { object: t.Identifier; key: string; target: t.Identifier };
/** node：换上去的名字（之后右栏改名时跟着变） */
type Read = { member: t.MemberExpression; node: t.Identifier; check?: AliasCheck };
type Applied = { id: t.Identifier; init: Init; global: boolean; reads: Read[] };

const empty = (n: t.Node | null | undefined): n is t.ObjectExpression => t.isObjectExpression(n) && !n.properties.length;
/** 读取写在别的函数里（不是赋值所在的、包着赋值的函数）：什么时候执行静态看不出来。同一个函数里写在赋值前面的不算 */
const elsewhere = (read: NodePath, init: NodePath): boolean => { const fn = read.getFunctionParent(); return !!fn && !init.findParent((p) => p === fn || p.node === fn.node); };
const namespace = (n: t.Node | null | undefined): n is t.ObjectExpression => t.isObjectExpression(n) &&
  (!n.properties.length || n.properties.some((p) => t.isObjectProperty(p) && t.isIdentifier(p.value)));

/**
 * holds：这一条在页面里核对过、两边此刻相等。反调试代码常写 Function("…" + 参数)()，内容要到运行时才拼出来，静态证明不了它不碰别名；
 * 只差这一点的读取列在 checks 里交给面板只读核对，核对通过才换，没有连页面时照旧保留（2026-12-24 mashangpa 第 7 题 dd.a）。
 * 2026-12-25 用户（第 9 题）：「dd.aa就是CryptoJS，这里为什么没有显示」——webpack 打包的，dd = {aa: CryptoJS} 写在模块函数里，读它的函数在赋值前面。
 * 原来只收写在脚本最外层的赋值；这种静态看不出先后，同样到页面里核对（本脚本里只有这一处赋值才核对）
 */
export function inlineNamespaceAlias(ast: t.File, globals: ImplicitGlobalAssignment[], holds: (c: AliasCheck) => boolean = () => false) {
  const applied: Applied[] = [], rejected: ObjectRejection[] = [], checks: AliasCheck[] = [];
  const names = new Set<string>();
  const targets = new Set<string>();
  /** 名字 → 直接以它赋值的名字（A = B 记在 B 下） */
  const aliasedBy = new Map<string, Set<string>>();
  walk(ast, (n) => {
    if (t.isAssignmentExpression(n) && t.isMemberExpression(n.left) && t.isIdentifier(n.right)) targets.add(n.right.name);
    const obj = t.isVariableDeclarator(n) ? n.init : t.isAssignmentExpression(n) ? n.right : null;
    const id = t.isVariableDeclarator(n) ? n.id : t.isAssignmentExpression(n, { operator: '=' }) ? n.left : null;
    if (!t.isIdentifier(id)) return;
    if (namespace(obj)) {
      names.add(id.name);
      for (const prop of obj.properties) if (t.isObjectProperty(prop) && t.isIdentifier(prop.value)) targets.add(prop.value.name);
    } else if (t.isIdentifier(obj)) {
      if (!aliasedBy.has(obj.name)) aliasedBy.set(obj.name, new Set());
      aliasedBy.get(obj.name)!.add(id.name);
    }
  });
  // 对象名 → 别名 → 别名的别名：只把确实以对象字面量初始化的名字的别名链加入候选
  if (!names.size || !targets.size) return { applied, rejected, checks };
  // Set 边遍历边加：后加进来的名字同样会走到
  for (const source of names) for (const id of aliasedBy.get(source) ?? []) names.add(id);
  const candidates: Candidate[] = [];
  const aliases: AliasCandidate[] = [];
  const { refs, unsafeReceivers, orderOf, initialized, risk, ready } = nameStability(ast, globals, names, targets, ({ path, scope, afterRotation, ...m }, value) => {
    // 这里只按名字收集；绑定、执行顺序和改写在下面分组时核对
    if (t.isIdentifier(value) && names.has(value.name)) aliases.push({ ...m, sourceRef: value, sourceSymbol: identity(scope, value.name) });
    else if (namespace(value)) candidates.push({ ...m, path, scope, afterRotation, value });
  });

  // 对象名 → 直接别名 → 别名的别名；别名沿用来源对象的属性表，但每条读取还要在自己的赋值之后。
  const bySource = new Map<SymbolKey, AliasCandidate[]>();
  for (const a of aliases) {
    const list = bySource.get(a.sourceSymbol) ?? [];
    list.push(a);
    bySource.set(a.sourceSymbol, list);
  }

  for (const c of candidates) {
    const group: Member[] = [c];
    const parentOf = new Map<Member, Member>();
    const aliasRefs = new Set<t.Node>();
    const seenSymbols = new Set<SymbolKey>([c.symbol]);
    let groupBad = false;
    for (let i = 0; i < group.length && !groupBad; i++) {
      for (const a of bySource.get(group[i].symbol) ?? []) {
        if (seenSymbols.has(a.symbol)) { groupBad = true; break; }
        seenSymbols.add(a.symbol);
        parentOf.set(a, group[i]);
        aliasRefs.add(a.sourceRef);
        group.push(a);
      }
    }
    const uses = refs.get(c.symbol) ?? [];
    if (!uses.length && group.length === 1) continue;
    const order = orderOf(c.body);
    const at = order.index.get(c.init);
    if (at === undefined) continue;
    const { id, value, init } = c;
    const rejectedSeen = new Map<Member, Set<string>>();
    const reject = (who: Member, reason: string, code: ObjectRejection['code'] = 'namespace-alias') => {
      let seen = rejectedSeen.get(who);
      if (!seen) rejectedSeen.set(who, seen = new Set());
      if (seen.has(reason)) return;
      seen.add(reason);
      rejected.push({
        object: who.id.name, objectRange: { start: who.init.start ?? null, end: who.init.end ?? null },
        line: who.id.loc?.start.line ?? 0, column: who.id.loc?.start.column ?? -1, code, message: '别名保留：' + reason,
      });
    };
    if (groupBad) { reject(c, '别名链有循环或重复目标'); continue; }
    const props = new Map<string, { target: t.Identifier; at: number }>();
    const values = new Map<string, t.Node>();
    const setup = new Set<t.MemberExpression>();
    function add(key: string | null, v: t.Node, i: number) {
      if (key === null || key === '__proto__' || values.has(key)) return false;
      values.set(key, v);
      if (t.isIdentifier(v)) props.set(key, { target: v, at: i });
      return true;
    }
    let invalid = !value.properties.every((p) => {
      if (t.isSpreadElement(p) || p.computed || (t.isObjectMethod(p) && p.kind !== 'method')) return false;
      const key = t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) || t.isNumericLiteral(p.key) ? String(p.key.value) : null;
      return add(key, t.isObjectMethod(p) ? p : p.value, at);
    });
    if (empty(value)) {
      for (let i = at + 1; i < order.items.length; i++) {
        const a = order.items[i];
        if (!t.isAssignmentExpression(a, { operator: '=' }) || !t.isMemberExpression(a.left) || !t.isIdentifier(a.left.object, { name: id.name })) break;
        if (!add(keyOf(a.left), a.right, i)) { invalid = true; break; }
        setup.add(a.left);
      }
    }
    if (invalid) { reject(c, '对象包含动态、重复或非普通属性', 'non-plain-literal'); continue; }
    if (!props.size) continue;
    // 先核对对象和每个别名自身的绑定是否稳定、是否按先后顺序建立别名
    let groupDoubt: string | undefined;
    for (const who of group) {
      const why = risk(who.symbol, who);
      if (why && !why.open) { reject(who, why.reason); groupBad = true; break; }
      groupDoubt ??= why?.reason ?? (who.inner ? who.id.name + ' 的赋值写在函数里，看不出什么时候执行' : undefined);
      if (who !== c) {
        if (who.body !== c.body) { reject(who, '别名和对象不在同一段执行列表里'); groupBad = true; break; }
        const parent = parentOf.get(who);
        const selfAt = order.index.get(who.init), parentAt = parent ? order.index.get(parent.init) : undefined;
        if (selfAt === undefined || parentAt === undefined || selfAt <= parentAt) { reject(who, '别名赋值可能在对象初始化之前执行'); groupBad = true; break; }
      }
    }
    if (groupBad) continue;
    const found: { memberCand: Member; path: NodePath<t.MemberExpression>; target: string; check?: AliasCheck; doubt?: string }[] = [];
    const groupChecks: AliasCheck[] = [];
    for (const memberCand of group) {
      if (invalid) break;
      const ownUses = refs.get(memberCand.symbol) ?? [];
      const ownAt = order.index.get(memberCand.init)!;
      for (const r of ownUses) {
        if (aliasRefs.has(r.node)) continue;
        const m = r.parentPath;
        if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== r.node) {
          reject(memberCand, '对象本身被传出或参与运算', 'escapes'); invalid = true; break;
        }
        if (m.isMemberExpression() && setup.has(m.node)) continue;
        const key = keyOf(m.node);
        if (key === null || isWriteContext(m)) {
          reject(memberCand, key === null ? '对象使用动态键' : '属性 ' + key + ' 被写入或删除', 'written'); invalid = true; break;
        }
        const prop = props.get(key);
        const up = m.parentPath;
        const receiver = ((up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === m.node) ||
          (up.isTaggedTemplateExpression() && up.node.tag === m.node);
        if (receiver) {
          const v = values.get(key);
          if (!v) { reject(memberCand, '调用继承方法可能传出或改写对象', 'escapes'); invalid = true; break; }
          const fn = functionOf(v, c.scope);
          if (fn && unsafeReceivers.has(fn)) { reject(memberCand, key + ' 可能通过 this 改写或传出对象', 'function-uses-this'); invalid = true; break; }
          reject(memberCand, key + ' 作为方法调用，保留 this'); continue;
        }
        if (!prop) continue;
        const name = prop.target.name, source = identity(c.scope, name);
        const checkable = global(memberCand.symbol) && global(source) && ast.program.sourceType === 'script';
        const when = m.isMemberExpression() && (ready(m, order, Math.max(prop.at, ownAt), memberCand === c && c.afterRotation ? at - 1 : -1) ||
          (!!c.inner && checkable && elsewhere(m, c.path) && '读取它的函数可能在赋值之前就被调用'));
        if (!when) { reject(memberCand, key + ' 是可选访问或可能在初始化前读取'); continue; }
        if (source === c.symbol || source === memberCand.symbol || !t.isValidIdentifier(name) || name === 'arguments' || identity(m.scope, name) !== source) {
          reject(memberCand, name + ' 无法解析到相同绑定'); continue;
        }
        const why = risk(source);
        if (why && !why.open) { reject(memberCand, why.reason); continue; }
        if (!initialized(source, c, prop.at)) { reject(memberCand, name + ' 的 var 初值可能尚未执行'); continue; }
        // 只差查不清的动态代码：两边都是全局读得到的名字时，到页面里核对此刻的值
        const doubt = groupDoubt ?? why?.reason ?? (typeof when === 'string' ? when : undefined);
        let check: AliasCheck | undefined;
        if (doubt) {
          if (!checkable) { reject(memberCand, doubt); continue; }
          check = groupChecks.find((x) => x.object === memberCand.id && x.key === key);
          if (!check) groupChecks.push(check = { object: memberCand.id, key, target: prop.target });
        }
        found.push({ memberCand, path: m as NodePath<t.MemberExpression>, target: name, check, doubt });
      }
    }
    if (invalid) continue;
    checks.push(...groupChecks);
    // 所有用到它的地方都看过、没有改写和传出，才拿去核对（后面还有 dd.a = other 的不用问页面）
    const held = new Set(groupChecks.filter((x) => holds(x)));
    const pending = found.filter(({ memberCand, target, check, doubt }) => {
      if (!check || held.has(check)) return true;
      reject(memberCand, doubt + '，还没有在页面里核对到 ' + memberCand.id.name + '.' + check.key + ' 就是 ' + target);
      return false;
    });
    if (!pending.length) continue;
    const readsBy = new Map<Member, Read[]>();
    for (const { memberCand, path, target, check } of pending) {
      const member = path.node;
      // 继承每个读取点的位置，而非声明处的位置；保留裸值的参数、初始化、返回等上下文。
      const node = t.inherits(t.identifier(target), member);
      path.replaceWith(node);
      const list = readsBy.get(memberCand) ?? [];
      list.push({ member, node, ...(check ? { check } : {}) });
      readsBy.set(memberCand, list);
    }
    for (const [memberCand, reads] of readsBy) {
      applied.push({
        id: memberCand.id, init: memberCand.init,
        global: global(memberCand.symbol) || reads.some((r) => global(identity(c.scope, r.node.name))),
        reads,
      });
    }
  }
  return { applied, rejected, checks };
}
