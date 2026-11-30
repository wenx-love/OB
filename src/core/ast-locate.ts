import _traverse from '@babel/traverse';
import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { CdpPosition } from './capture-plan.js';

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;

/**
 * Phase 3.2：运行时位置（CDP，行列从 0 开始）与 AST 节点之间的只读定位工具。
 * Babel 的行号从 1 开始、列号从 0 开始，这里统一换算；不修改 AST。
 */

/** 与 computeCapturePlan 一致的入口位置：函数体第一条语句起点；空函数体取右花括号 */
export function entryPositionOf(fn: t.Function): CdpPosition | null {
  if (!t.isBlockStatement(fn.body) || !fn.body.loc) return null;
  const end = fn.body.loc.end;
  const first = fn.body.body[0];
  const loc = first && first.loc ? first.loc.start : { line: end.line, column: Math.max(0, end.column - 1) };
  return { lineNumber: loc.line - 1, columnNumber: loc.column };
}

/**
 * 位置索引按 AST 对象缓存：每棵树只完整遍历一次（2026-11-28 L1 j-20261128-05：256 KB 的 qccqcc 有 89 组、90 个调用位置，
 * 逐组、逐位置各遍历一次全树，预检在 Node 里约 4.4 秒，面板里超过 25 秒）。
 * 前提：调用方不修改传入的 AST。现有调用方都用 getScriptAst 的只读缓存树；verified-replacer 在源码文本上替换后另行解析，不修改这棵树。
 */
const functionIndex = new WeakMap<File, Map<string, NodePath<t.Function>[]>>();
const callIndex = new WeakMap<File, Map<string, CallAtPosition[]>>();

/** 找出入口位置恰好等于 entry 的函数。正常只有一个；多于一个说明定位有歧义 */
export function findFunctionPathsByEntry(ast: File, entry: CdpPosition): NodePath<t.Function>[] {
  let idx = functionIndex.get(ast);
  if (!idx) {
    const built = new Map<string, NodePath<t.Function>[]>();
    traverse(ast, {
      Function(path) {
        const p = entryPositionOf(path.node);
        if (!p) return;
        const k = p.lineNumber + ':' + p.columnNumber;
        const list = built.get(k);
        if (list) list.push(path);
        else built.set(k, [path]);
      },
    });
    functionIndex.set(ast, built);
    idx = built;
  }
  return [...(idx.get(entry.lineNumber + ':' + entry.columnNumber) ?? [])];
}

/** 与 Decoder Discovery 的命名规则保持一致，用来核对「捕获记录里的函数名」和「源码里该位置的函数」是不是同一个 */
export function resolveFunctionName(path: NodePath<t.Function>): string | null {
  const node = path.node;
  const parent = path.parent;
  if (t.isFunctionDeclaration(node)) return node.id?.name ?? null;
  if (t.isVariableDeclarator(parent) && parent.init === node && t.isIdentifier(parent.id)) return parent.id.name;
  if (t.isAssignmentExpression(parent) && parent.right === node) {
    if (t.isIdentifier(parent.left)) return parent.left.name;
    if (t.isMemberExpression(parent.left) && t.isIdentifier(parent.left.property)) return parent.left.property.name;
    return null;
  }
  if (t.isObjectProperty(parent) && parent.value === node) {
    if (t.isIdentifier(parent.key)) return parent.key.name;
    if (t.isStringLiteral(parent.key)) return parent.key.value;
  }
  return null;
}

export type CallMatchKind = 'call-start' | 'member-property';

export interface CallAtPosition {
  path: NodePath<t.CallExpression>;
  kind: CallMatchKind;
}

/**
 * 找出「调用位置」对应的 CallExpression。
 * 只接受两种精确命中：调用表达式起点，或非计算成员调用（obj.fn()）的属性名起点。
 * 不按调用文本匹配：文本相同的调用可能有多个，位置才是唯一依据。
 *
 * 同一起点有多个调用（`dec(1, "a")[dec(2, "b")]("|")`、`dec(0).toString()` 的内外两层）时，只留被调用者是普通标识符的那一个。
 * 证明：起点相同的两个不同节点必然一层套一层；里层从外层起点开始，只能落在外层的被调用者里（实参在「(」之后）。
 * 所以外层的被调用者含有一个调用，不是标识符；起点相同的调用里最多一个的被调用者是标识符。
 * 所有使用方要的都是这种调用（解码函数或其别名的普通调用），外层原本就会被拒绝；运行时记录归到这一个调用后，
 * 实参、被调用者身份、区间仍由各自的检查逐项核对。没有这样的调用、或命中里有成员属性形式时照旧全部返回（A 行复测：
 * qccqcc 解密函数的调度顺序串 `_0x509bae(468,"iDPZ")[…]("|")` 原来因此保留，整段 while/switch 展不开）
 */
export function findCallPathsAt(ast: File, pos: CdpPosition): CallAtPosition[] {
  const hits = findCallPathsAtRaw(ast, pos);
  if (hits.length < 2 || hits.some((h) => h.kind !== 'call-start')) return hits;
  const plain = hits.filter((h) => t.isIdentifier(h.path.node.callee));
  return plain.length === 1 ? plain : hits;
}

function findCallPathsAtRaw(ast: File, pos: CdpPosition): CallAtPosition[] {
  let idx = callIndex.get(ast);
  if (!idx) {
    const built = new Map<string, CallAtPosition[]>();
    const add = (k: string, hit: CallAtPosition) => { const list = built.get(k); if (list) list.push(hit); else built.set(k, [hit]); };
    traverse(ast, {
      CallExpression(path) {
        const n = path.node;
        const s0 = n.loc?.start;
        if (s0) add(s0.line + ':' + s0.column, { path, kind: 'call-start' });
        const c = n.callee;
        // 与原来的逐次查找一致：调用起点和属性名起点不会重合（属性名在对象之后），所以同一个调用最多各登记一次
        if (t.isMemberExpression(c) && !c.computed && c.property.loc) add(c.property.loc.start.line + ':' + c.property.loc.start.column, { path, kind: 'member-property' });
      },
    });
    callIndex.set(ast, built);
    idx = built;
  }
  return [...(idx.get((pos.lineNumber + 1) + ':' + pos.columnNumber) ?? [])];
}
