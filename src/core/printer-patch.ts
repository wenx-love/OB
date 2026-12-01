/**
 * 2026-12-01 用户：「为什么要把两个 if 语句放同一行，源代码面板中第二个 if 是换行且缩进的」。
 *
 * Babel 的代码生成把没有花括号的语句体紧跟在 if (…) / for (…) 后面：if (a) if (b) {…} else return;
 * DevTools 的 Sources 格式化（用户对照的地方）把它放到下一行并缩进。这里只改一种情况：语句体本身又是
 * if、循环、switch、try、带标签的语句时，换到下一行缩进一级；外层 if 有 else 时 else 也换行回到外层缩进。
 * else if 照旧连写；return / 表达式等简单语句照旧跟在同一行。两栏（原始、还原）都用同一个生成器，所以一起生效。
 *
 * 做法与 generator.ts 改逗号表达式相同：Babel 7.29 按节点类型从 generatorInfosMap 取打印函数，这里替换 IfStatement 的，
 * 并给 for / while / for-in / for-of / with 的打印函数套一层，第一次用到时把打印器上共用的 printBlock 换成会换行的版本。
 * 表或方法对不上（Babel 版本不同）时不改，保持原样输出。只影响换行和缩进，不改代码内容；source map 由打印器自己算。
 */
import * as t from '@babel/types';
import * as generatorNodes from '@babel/generator/lib/nodes.js';

const COMPOUND = new Set([
  'IfStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement',
  'SwitchStatement', 'TryStatement', 'LabeledStatement', 'WithStatement',
]);
const isCompound = (n: t.Node | null | undefined): boolean => !!n && COMPOUND.has(n.type);

/** 与 Babel 的 getLastStatement 相同：沿着 body 走到最内层的语句（判断悬挂 else 需要补花括号的情况） */
function lastStatement(s: any): any {
  const body = s?.body;
  return body && t.isStatement(body) ? lastStatement(body) : s;
}

const PRINTER_METHODS = ['printAndIndentOnComments', 'word', 'space', 'tokenChar', 'print', 'newline', 'indent', 'dedent', 'endsWith'];

/** 打印器原型上的 printBlock 换成「语句体是复合语句时换行缩进」的版本（只换一次） */
function patchPrintBlock(printer: any): void {
  const proto = Object.getPrototypeOf(printer);
  if (!proto || proto.__obPrintBlockPatched || typeof proto.printBlock !== 'function') return;
  const original = proto.printBlock;
  proto.printBlock = function (this: any, body: t.Statement) {
    if (isCompound(body)) {
      this.newline();
      this.indent();
      this.print(body);
      this.dedent();
      return;
    }
    return original.call(this, body);
  };
  proto.__obPrintBlockPatched = true;
}

function ifStatement(this: any, node: t.IfStatement): void {
  this.word('if');
  this.space();
  this.tokenChar(40);
  this.print(node.test);
  this.tokenChar(41);
  this.space();
  // 外层有 else、而 then 部分以 if 结尾：Babel 补一对花括号避免 else 被误配（原样保留）
  const needsBlock = !!node.alternate && t.isIfStatement(lastStatement(node.consequent));
  const ownLine = !needsBlock && isCompound(node.consequent);
  if (needsBlock) { this.tokenChar(123); this.newline(); this.indent(); }
  if (ownLine) { this.newline(); this.indent(); }
  this.printAndIndentOnComments(node.consequent);
  if (ownLine) this.dedent();
  if (needsBlock) { this.dedent(); this.newline(); this.tokenChar(125); }
  if (node.alternate) {
    // Babel 原来只在 } 后面加空格（y();else z(); 连在一起）；同一行时一律空一格
    if (ownLine) this.newline();
    else this.space();
    this.word('else');
    this.space();
    const altOwnLine = isCompound(node.alternate) && !t.isIfStatement(node.alternate);
    if (altOwnLine) { this.newline(); this.indent(); }
    this.printAndIndentOnComments(node.alternate);
    if (altOwnLine) this.dedent();
  }
}

export const nestedBodyPatchApplied: boolean = (() => {
  const infos: Map<string, any[]> | undefined = (generatorNodes as any).generatorInfosMap;
  const ifInfo = infos?.get('IfStatement');
  if (!infos || !ifInfo || typeof ifInfo[0] !== 'function') return false;
  if ((ifInfo[0] as any).__obNestedBody) return true;
  const originalIf = ifInfo[0];
  const patchedIf = function (this: any, node: any, parent: any) {
    // 打印器对不上（缺方法）时退回原样
    if (!PRINTER_METHODS.every((m) => typeof this[m] === 'function')) return originalIf.call(this, node, parent);
    return ifStatement.call(this, node);
  };
  (patchedIf as any).__obNestedBody = true;
  ifInfo[0] = patchedIf;
  for (const type of ['ForStatement', 'WhileStatement', 'ForInStatement', 'ForOfStatement', 'WithStatement']) {
    const info = infos.get(type);
    if (!info || typeof info[0] !== 'function') continue;
    const original = info[0];
    info[0] = function (this: any, node: any, parent: any) {
      patchPrintBlock(this);
      return original.call(this, node, parent);
    };
  }
  return true;
})();
