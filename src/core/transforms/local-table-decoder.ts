/**
 * 模块闭包里自替换的字符串查表解码器（2026-12-22，pagination9.js）：
 *   function e(){var a=[...]; return (e=function(){return a})()}
 *   function i(n,r){var t=e(); return (i=function(n,r){return t[n-=332]})(n,r)}
 *   var u=i; ... u(2743) ...
 * 函数不在脚本顶层，不能直接按名字在全局沙箱里调用；但数组是写死的、只读，偏移固定，
 * 可以先证明再在本地算出返回值，把所有经直接声明或局部别名发出的调用换成字符串字面量。
 * 只接受上面这种没有旋转、没有其他语句和副作用的形状；认不出就保留原样。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';
import { traverse, generate } from './_common.js';
import { freshScopes, someNode } from '../quick-walk.js';
import { RunOrder, singleWrite, type SingleWrite } from '../run-order.js';
import type { SourceRange } from './_common.js';
import { tableRotationOffset } from './dispatch-order.js';

export interface LocalTableDecodeRecord {
  rule: 'pure-decoder';
  range: SourceRange;
  original: string;
  replaced: string;
}

interface TableDecoder {
  table: string[];
  offset: number;
  outerParam: number;
  helper: Binding;
  helperCall: t.CallExpression;
  rotation: number;
  rotationCall: t.Node | null;
}
interface ResolvedDecoder { decoder: TableDecoder; writes: SingleWrite[] }

const unwrap = (n: any): any => {
  let x = n;
  while (x && (t.isParenthesizedExpression(x) || t.isTSAsExpression?.(x) || t.isTSTypeAssertion?.(x))) x = x.expression;
  return x;
};

const numericValue = (n: any): number | null => {
  const x = unwrap(n);
  if (!x) return null;
  if (t.isNumericLiteral(x)) return x.value;
  if (t.isUnaryExpression(x, { operator: '-' }) && t.isNumericLiteral(x.argument)) return -x.argument.value;
  if (t.isUnaryExpression(x, { operator: '+' }) && t.isNumericLiteral(x.argument)) return x.argument.value;
  return null;
};

const compact = (n: t.Node): string => generate(n as any, { compact: true, comments: false }).code;

/** 先做一次无作用域的粗略筛选，避免每个脚本都建一遍作用域 */
function hasSelfReplacingReturn(n: any): boolean {
  if (!t.isFunctionDeclaration(n) || !n.id || !t.isBlockStatement(n.body)) return false;
  return n.body.body.some((st: any) => {
    if (!t.isReturnStatement(st)) return false;
    const r = unwrap(st.argument);
    return !!r && t.isCallExpression(r) && t.isAssignmentExpression(unwrap(r.callee), { operator: '=' });
  });
}

/** 取辅助函数返回的固定字符串数组：function e(){ var a=[...]; return (e=function(){return a})() } 或直接 return [数组] */
function arrayOfHelper(fnPath: NodePath<any>): string[] | null {
  const node = fnPath.node;
  if (!t.isFunctionDeclaration(node) || !node.id || !t.isBlockStatement(node.body)) return null;
  const ownName = node.id.name;
  let arrName: string | null = null, arr: string[] | null = null, ret: any = null;
  for (const st of node.body.body) {
    if (t.isVariableDeclaration(st)) {
      for (const d of st.declarations) {
        if (!t.isVariableDeclarator(d)) return null;
        if (t.isArrayExpression(d.init)) {
          if (arrName || !t.isIdentifier(d.id)) return null;
          if (d.init.elements.some((e) => !e || !t.isStringLiteral(e))) return null;
          arrName = d.id.name;
          arr = d.init.elements.map((e) => (e as t.StringLiteral).value);
        } else if (!t.isLiteral(d.init) && !t.isIdentifier(d.init)) return null;
      }
    } else if (t.isReturnStatement(st)) {
      if (ret) return null;
      ret = st.argument;
    } else return null;
  }
  if (!arrName || !arr || !ret) return null;
  let r = unwrap(ret);
  if (t.isCallExpression(r)) {
    if (r.arguments.length) return null;
    const callee = unwrap(r.callee);
    if (!t.isAssignmentExpression(callee, { operator: '=' }) || !t.isIdentifier(callee.left, { name: ownName }) || !t.isFunctionExpression(callee.right)) return null;
    const inner = callee.right;
    if (inner.params.length !== 0 || !t.isBlockStatement(inner.body) || inner.body.body.length !== 1) return null;
    const rr = inner.body.body[0];
    if (!t.isReturnStatement(rr)) return null;
    r = unwrap(rr.argument);
  }
  return t.isIdentifier(r, { name: arrName }) ? arr : null;
}

function decoderOf(fnPath: NodePath<t.FunctionDeclaration>): TableDecoder | null {
  const node = fnPath.node;
  if (!node.id || !t.isBlockStatement(node.body)) return null;
  const name = node.id.name;
  let tableName: string | null = null, helperName: string | null = null, helperCall: t.CallExpression | null = null, ret: any = null;
  for (const st of node.body.body) {
    if (t.isVariableDeclaration(st)) {
      for (const d of st.declarations) {
        if (!t.isVariableDeclarator(d) || !t.isIdentifier(d.id)) return null;
        if (t.isCallExpression(d.init) && t.isIdentifier(d.init.callee) && d.init.arguments.length === 0) {
          if (tableName) return null;
          tableName = d.id.name; helperName = d.init.callee.name; helperCall = d.init;
        } else if (!t.isLiteral(d.init) && !t.isIdentifier(d.init)) return null;
      }
    } else if (t.isReturnStatement(st)) {
      if (ret) return null;
      ret = st.argument;
    } else return null;
  }
  if (!tableName || !helperName || !helperCall || !ret) return null;
  const call = unwrap(ret);
  if (!t.isCallExpression(call)) return null;
  const callee = unwrap(call.callee);
  if (!t.isAssignmentExpression(callee, { operator: '=' }) || !t.isIdentifier(callee.left, { name }) || !t.isFunctionExpression(callee.right)) return null;
  const inner = callee.right;
  if (!t.isBlockStatement(inner.body) || inner.body.body.length !== 1) return null;
  const ir = inner.body.body[0];
  if (!t.isReturnStatement(ir)) return null;
  const member = unwrap(ir.argument);
  if (!t.isMemberExpression(member) || !member.computed || !t.isIdentifier(member.object, { name: tableName })) return null;
  if (inner.params.some((x) => !t.isIdentifier(x))) return null;
  const isInnerParam = (n: t.Node): n is t.Identifier => t.isIdentifier(n) && inner.params.some((x) => t.isIdentifier(x, { name: n.name }));
  const prop = unwrap(member.property);
  let idxName: string | null = null, offset = 0;
  if (t.isAssignmentExpression(prop) && (prop.operator === '-=' || prop.operator === '+=') && isInnerParam(prop.left)) {
    const v = numericValue(prop.right); if (v === null) return null;
    idxName = prop.left.name; offset = prop.operator === '-=' ? v : -v;
  } else if (t.isBinaryExpression(prop) && (prop.operator === '-' || prop.operator === '+') && isInnerParam(prop.left)) {
    const v = numericValue(prop.right); if (v === null) return null;
    idxName = prop.left.name; offset = prop.operator === '-' ? v : -v;
  } else if (isInnerParam(prop)) {
    idxName = prop.name;
  } else return null;
  const innerIdx = inner.params.findIndex((x) => t.isIdentifier(x, { name: idxName! }));
  const arg = call.arguments[innerIdx];
  if (!arg || !t.isIdentifier(arg)) return null;
  const outerParam = node.params.findIndex((x) => t.isIdentifier(x) && x.name === arg.name);
  if (outerParam < 0) return null;
  const hb = fnPath.scope.getBinding(helperName);
  if (!hb || !t.isFunctionDeclaration(hb.path.node)) return null;
  const table = arrayOfHelper(hb.path);
  if (!table) return null;
  return { table, offset, outerParam, helper: hb, helperCall, rotation: 0, rotationCall: null };
}

function decoderOfBinding(b: Binding, decoders: Map<Binding, TableDecoder>, seen: Set<Binding>): ResolvedDecoder | null {
  const direct = decoders.get(b);
  if (direct) return { decoder: direct, writes: [] };
  if (seen.has(b) || b.constantViolations.length) return null;
  seen.add(b);
  const w = singleWrite(b);
  if (!w || !t.isIdentifier(w.value.node)) return null;
  const next = w.value.scope.getBinding(w.value.node.name);
  const rest = next ? decoderOfBinding(next, decoders, seen) : null;
  return rest ? { decoder: rest.decoder, writes: [w, ...rest.writes] } : null;
}

/** 原地把能证明的调用换成字符串字面量；返回改动记录 */
export function inlineLocalTableDecoders(ast: File): LocalTableDecodeRecord[] {
  if (!someNode(ast.program, hasSelfReplacingReturn)) return [];
  freshScopes(ast);
  const decoders = new Map<Binding, TableDecoder>();
  traverse(ast, {
    FunctionDeclaration(p: NodePath<t.FunctionDeclaration>) {
      const name = p.node.id?.name;
      if (!name) return;
      const binding = p.scope.getBinding(name);
      if (!binding || binding.path.node !== p.node) return;
      const d = decoderOf(p);
      if (d) decoders.set(binding, d);
    },
  });
  if (!decoders.size) return [];
  // 表工厂只允许被自己的解码函数记下数组，以及被证明只是在旋转它的外部初始化调用一次；
  // 数组还会被别处拿到或改动、旋转形状证明不了，就不替换（不能把未旋转的表当成运行时的表）。
  const helperCalls = new Set<t.Node>();
  for (const d of decoders.values()) helperCalls.add(d.helperCall);
  for (const [binding, d] of [...decoders]) {
    const holder = d.helper.path.isFunctionDeclaration() ? d.helper.path.node : null;
    let ok = !!holder && d.helper.constantViolations.every((v) =>
      v.node.start != null && v.node.end != null && holder.start != null && holder.end != null &&
      v.node.start >= holder.start && v.node.end <= holder.end);
    let rotation: { offset: number; call: t.Node } | null = null;
    if (ok) for (const ref of d.helper.referencePaths) {
      const par = ref.parentPath;
      if (par && helperCalls.has(par.node)) continue;
      if (par?.isCallExpression() && par.node.arguments.length === 1 && par.node.arguments[0] === ref.node && par.node.callee !== ref.node) {
        const off = tableRotationOffset(par as NodePath<t.CallExpression>, binding, d.table, d.offset);
        if (off === null || rotation) { ok = false; break; }
        rotation = { offset: off, call: par.node };
        continue;
      }
      ok = false;
      break;
    }
    if (!ok) {
      decoders.delete(binding);
      continue;
    }
    if (rotation) {
      d.rotation = rotation.offset;
      d.rotationCall = rotation.call;
    }
  }
  if (!decoders.size) return [];
  const order = new RunOrder();
  const todo: { p: NodePath<t.CallExpression>; lit: t.StringLiteral; range: SourceRange; original: string; replaced: string }[] = [];
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isIdentifier(c) || p.node.arguments.length !== 1) return;
      const arg = numericValue(p.node.arguments[0]);
      if (arg === null) return;
      const b = p.scope.getBinding(c.name);
      if (!b) return;
      const resolved = decoderOfBinding(b, decoders, new Set());
      if (!resolved || !resolved.writes.every((w) => order.after(w, p))) return;
      const d = resolved.decoder;
      // 旋转初始化本身还用解码函数算校验和：那几次调用发生在数组转好以前，保持原样（随后由死代码清理识别并删除旋转）
      if (d.rotationCall && p.findParent((q) => q.node === d.rotationCall)) return;
      const index = arg - d.offset;
      if (!Number.isInteger(index) || index < 0 || index >= d.table.length) return;
      const value = d.table[(index + d.rotation) % d.table.length];
      if (typeof value !== 'string') return;
      const lit = t.stringLiteral(value);
      lit.start = p.node.start ?? null;
      lit.end = p.node.end ?? null;
      lit.loc = p.node.loc ?? null;
      const original = compact(p.node);
      todo.push({ p, lit, range: { start: p.node.start ?? null, end: p.node.end ?? null }, original, replaced: compact(lit) });
    },
  });
  const out: LocalTableDecodeRecord[] = [];
  for (const { p, lit, range, original, replaced } of todo) {
    if (!p.node) continue;
    p.replaceWith(lit);
    out.push({ rule: 'pure-decoder', range, original, replaced });
  }
  return out;
}
