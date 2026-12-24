/**
 * OB Decoder Auto Discovery — Phase 2
 *
 * 纯静态 AST 分析，无任何代码执行。
 * 识别候选字符串解码函数，映射调用位置，分析依赖关系。
 */
import _traverse from '@babel/traverse';
import * as t from '@babel/types';
import type { Binding, NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { parseCode } from './parser.js';
import { arrayTableReads, type TableRead } from './array-tables.js';
import { rotatedTable, rotationTarget } from './string-rotation.js';

const traverse = (
  typeof _traverse === 'function' ? _traverse : (_traverse as any).default
) as typeof _traverse;

// ─────────────────────────────────────────────────────────────
// 公共类型
// ─────────────────────────────────────────────────────────────

export type DecoderConfidence = 'high' | 'medium' | 'low';

export interface SourceLoc {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  /** 字符偏移（用于精确切片） */
  start: number;
  end: number;
}

export interface ArgumentInfo {
  /** AST 节点类型 */
  nodeType: string;
  /** 字面量值（仅当 isLiteral=true 时有效） */
  value?: string | number | boolean;
  isLiteral: boolean;
}

export interface CallSiteInfo {
  scriptId?: string;
  scriptUrl?: string;
  location: SourceLoc;
  /** 调用源文本，如 `_0xdec(0x31, "abc")` */
  callText: string;
  args: ArgumentInfo[];
  /** 父节点类型，如 MemberExpression / AssignmentExpression */
  parentNodeType: string;
}

export type DependencyKind =
  | 'string-array'
  | 'helper-function'
  | 'index-offset'
  | 'closure-variable'
  | 'global-object';

export interface DependencyInfo {
  name: string;
  kind: DependencyKind;
  description: string;
}

export interface DiscoveredFunction {
  /** 函数名称；匿名时为 null */
  name: string | null;
  /** 函数定义方式 */
  kind:
    | 'FunctionDeclaration'
    | 'FunctionExpression'
    | 'ArrowFunctionExpression'
    | 'ObjectMethod'
    | 'AssignedExpression';
  paramCount: number;
  paramNames: string[];
  location: SourceLoc;
}

export interface CandidateDecoder extends DiscoveredFunction {
  confidence: DecoderConfidence;
  /** 识别依据（文字描述列表） */
  evidence: string[];
  /** 内部特征 */
  hasIndexOffset: boolean;
  hasStringArrayAccess: boolean;
  /** 依赖的字符串数组名 */
  stringArrayName: string | null;
  hasBase64: boolean;
  hasRC4: boolean;
  hasRotation: boolean;
  hasMultipleReturn: boolean;
  /** 依赖关系 */
  dependencies: DependencyInfo[];
  /** 该函数在脚本中被调用的次数 */
  callCount: number;
  /** 所有调用位置（只在 name 非 null 时完整填充）。面板收到的只有前几个，见 discoveryForPanel */
  callSites: CallSiteInfo[];
  /** discoveryForPanel 截短了 callSites 时：原来的个数 */
  callSitesTotal?: number;
}

export interface DiscoveryResult {
  scriptId?: string;
  scriptUrl?: string;
  /** 发现的所有函数定义（包括非候选） */
  functions: DiscoveredFunction[];
  /** 候选解码函数 */
  candidates: CandidateDecoder[];
  analyzed: boolean;
  error?: string;
  /** discoveryForPanel 没有传函数表时：原来的个数 */
  functionCount?: number;
}

/** 交回面板的分析结果里，每个候选留下的调用位置个数（Decoder 页的卡片只列前 5 个） */
export const PANEL_CALL_SITES = 5;

/**
 * 分析 Worker 交回面板的结果。2026-12-05 qcc：webpack 打包的大文件里，被调用几万次的函数也是候选
 * （vendor 1 MB 有 2737 个候选、12.8 万处调用，common 2 MB 有 1646 个、23 万处），整份结果序列化后 50 MB、85 MB，
 * 面板主线程收消息时光反序列化就要 0.3～0.8 秒，而且一直占着面板的内存。
 * 面板只用候选本身、调用位置的个数和每个候选的前 5 处（Decoder 页的卡片）；找调用点、规划捕获都按源码另算，不用这份列表；
 * 函数表面板不用。所以每个候选的调用位置只留前 PANEL_CALL_SITES 处（原来的个数记在 callSitesTotal），函数表只给个数。
 * 候选、置信度、识别依据、依赖与顺序都不变
 */
export function discoveryForPanel(r: DiscoveryResult): DiscoveryResult {
  return {
    ...r,
    functions: [],
    functionCount: r.functions.length,
    candidates: r.candidates.map((c) => (c.callSites.length > PANEL_CALL_SITES
      ? { ...c, callSites: c.callSites.slice(0, PANEL_CALL_SITES), callSitesTotal: c.callSites.length }
      : c)),
  };
}

// ─────────────────────────────────────────────────────────────
// 主入口
// ─────────────────────────────────────────────────────────────

/**
 * 对 JavaScript 源码进行纯静态分析，识别候选 OB 字符串解码函数。
 * 不执行任何代码。
 */
export function discoverDecoders(
  source: string,
  scriptId?: string,
  scriptUrl?: string,
): DiscoveryResult {
  try {
    const ast = parseCode(source);
    const functions = collectFunctions(ast, source);
    const { counts, rotatedReaders } = collectCallFeatures(ast);
    const fnIndex = indexFunctionNodes(ast);
    const tableReads = programTableReads(ast);
    const candidates: CandidateDecoder[] = [];

    for (const fn of functions) {
      if (!fn.name) continue; // 匿名函数暂不追踪调用位置
      const candidate = analyzeFunction(fn, ast, source, counts, fnIndex, tableReads, rotatedReaders);
      if (candidate) candidates.push(candidate);
    }

    addSelfReplacingOuters(ast, functions, candidates);

    // 对每个候选：补全调用位置
    for (const c of candidates) {
      if (c.name) {
        c.callSites = collectCallSites(ast, c.name, source, scriptId, scriptUrl);
        // 用真实调用数更新（可能比按名字统计更精确）
        c.callCount = c.callSites.length;
      }
    }

    return { scriptId, scriptUrl, functions, candidates, analyzed: true };
  } catch (err: any) {
    return {
      scriptId,
      scriptUrl,
      functions: [],
      candidates: [],
      analyzed: false,
      error: err.message,
    };
  }
}

const EXTERNAL_ROTATION = '读取的字符串数组由外部旋转语句初始化';

/**
 * 2026-12-02 政采云湖南站（o.alicdn.com …/jquery.min.js）：自替换解码函数
 * function d(I,a){var B=E();return d=function(F,y){…解码…},d(I,a);}。解码特征都在内层函数里，外层只取数组、把自己换掉；
 * 调用全经局部别名（var w8 = d; w8(fn.CS)），按名字数不到调用次数，外层评不上候选，只有内层（中等）是候选，
 * 而别名指向的是外层声明的绑定，调用点证明不了。内层赋值改写的正是外层自己的名字时，把外层也列为候选，特征沿用内层；
 * 内层有字符串数组访问和索引偏移时外层记为高可信（obfuscator.io 自替换解码函数的形状）
 */
function addSelfReplacingOuters(ast: File, functions: DiscoveredFunction[], candidates: CandidateDecoder[]): void {
  const inner = candidates.filter((c) => c.kind === 'AssignedExpression' && c.name);
  if (inner.length === 0) return;
  const byStart = new Map(inner.map((c) => [c.location.start, c]));
  const rank = (c: DecoderConfidence): number => (c === 'high' ? 2 : c === 'medium' ? 1 : 0);
  traverse(ast, {
    AssignmentExpression(p) {
      const c = p.node.start == null ? undefined : byStart.get(p.node.start);
      if (!c || !t.isIdentifier(p.node.left) || p.node.left.name !== c.name) return;
      const outer = p.getFunctionParent();
      if (!outer) return;
      const on = outer.node;
      let kind: DiscoveredFunction['kind'] | null = null;
      let declNode: t.Node | null = null;
      if (t.isFunctionDeclaration(on) && on.id?.name === c.name) { kind = 'FunctionDeclaration'; declNode = on; }
      else if (t.isFunctionExpression(on) && outer.parentPath?.isVariableDeclarator() && t.isIdentifier(outer.parentPath.node.id) && outer.parentPath.node.id.name === c.name) {
        kind = 'FunctionExpression';
        declNode = outer.parentPath.node;
      }
      if (!kind || !declNode || declNode.start == null) return;
      // 内层赋值改写的必须正是外层声明的那个绑定
      const b = p.scope.getBinding(c.name);
      if (!b || b.path.node !== declNode) return;
      const fn = functions.find((x) => x.kind === kind && x.location.start === declNode!.start);
      if (!fn) return;
      const conf: DecoderConfidence = c.hasStringArrayAccess && c.hasIndexOffset ? 'high' : c.confidence;
      const ev = '自替换解码函数：第一次调用时把自己换成内层函数（' + c.name + ' = function …），内层有解码特征；别名调用都指向这个声明';
      const existing = candidates.find((x) => x.kind === fn.kind && x.location.start === fn.location.start);
      if (existing) {
        if (rank(conf) > rank(existing.confidence)) existing.confidence = conf;
        if (c.hasRotation && !existing.hasRotation) {
          existing.hasRotation = true;
          existing.evidence.push(EXTERNAL_ROTATION);
        }
        if (!existing.evidence.includes(ev)) existing.evidence.push(ev);
        return;
      }
      candidates.push({ ...c, ...fn, confidence: conf, evidence: [ev, ...c.evidence] });
    },
  });
}

// ─────────────────────────────────────────────────────────────
// 函数收集
// ─────────────────────────────────────────────────────────────

function collectFunctions(ast: File, source: string): DiscoveredFunction[] {
  const results: DiscoveredFunction[] = [];

  traverse(ast, {
    // function foo() {}
    FunctionDeclaration(path) {
      const node = path.node;
      results.push({
        name: node.id?.name ?? null,
        kind: 'FunctionDeclaration',
        paramCount: node.params.length,
        paramNames: node.params.map(p => (t.isIdentifier(p) ? p.name : '?')),
        location: nodeToLoc(node),
      });
    },

    // var x = function() {}  /  var x = function name() {}
    VariableDeclarator(path) {
      const node = path.node;
      if (!t.isIdentifier(node.id)) return;

      const init = node.init;
      if (!init) return;

      if (t.isFunctionExpression(init)) {
        results.push({
          name: node.id.name,
          kind: 'FunctionExpression',
          paramCount: init.params.length,
          paramNames: init.params.map(p => (t.isIdentifier(p) ? p.name : '?')),
          location: nodeToLoc(node),
        });
      } else if (t.isArrowFunctionExpression(init)) {
        results.push({
          name: node.id.name,
          kind: 'ArrowFunctionExpression',
          paramCount: init.params.length,
          paramNames: init.params.map(p => (t.isIdentifier(p) ? p.name : '?')),
          location: nodeToLoc(node),
        });
      }
    },

    // foo.bar = function() {}  /  obj = { bar: function() {} }
    AssignmentExpression(path) {
      const node = path.node;
      if (!t.isFunctionExpression(node.right) && !t.isArrowFunctionExpression(node.right)) return;
      const fn = node.right as t.FunctionExpression | t.ArrowFunctionExpression;
      let name: string | null = null;
      if (t.isIdentifier(node.left)) name = node.left.name;
      else if (t.isMemberExpression(node.left) && t.isIdentifier(node.left.property)) {
        name = node.left.property.name;
      }
      results.push({
        name,
        kind: 'AssignedExpression',
        paramCount: fn.params.length,
        paramNames: fn.params.map(p => (t.isIdentifier(p) ? p.name : '?')),
        location: nodeToLoc(node),
      });
    },

    // { method() {} }  or  { method: function() {} }
    ObjectProperty(path) {
      const node = path.node;
      const val = node.value;
      if (!t.isFunctionExpression(val) && !t.isArrowFunctionExpression(val)) return;
      let name: string | null = null;
      if (t.isIdentifier(node.key)) name = node.key.name;
      else if (t.isStringLiteral(node.key)) name = node.key.value;
      results.push({
        name,
        kind: 'ObjectMethod',
        paramCount: (val as t.FunctionExpression).params.length,
        paramNames: (val as t.FunctionExpression).params.map(p => (t.isIdentifier(p) ? p.name : '?')),
        location: nodeToLoc(node),
      });
    },
  });

  return results;
}

// ─────────────────────────────────────────────────────────────
// 函数分析（确定是否为候选解码器）
// ─────────────────────────────────────────────────────────────

function indexFunctionNodes(ast: File): Map<string, t.Function> {
  const index = new Map<string, t.Function>();
  traverse(ast, {
    FunctionDeclaration(path) {
      index.set('FunctionDeclaration:' + path.node.start, path.node);
    },
    VariableDeclarator(path) {
      const init = path.node.init;
      if (!t.isIdentifier(path.node.id)) return;
      if (t.isFunctionExpression(init)) index.set('FunctionExpression:' + path.node.start, init);
      else if (t.isArrowFunctionExpression(init)) index.set('ArrowFunctionExpression:' + path.node.start, init);
    },
    AssignmentExpression(path) {
      const right = path.node.right;
      if (t.isFunctionExpression(right) || t.isArrowFunctionExpression(right)) {
        index.set('AssignedExpression:' + path.node.start, right);
      }
    },
    ObjectProperty(path) {
      const value = path.node.value;
      if (t.isFunctionExpression(value) || t.isArrowFunctionExpression(value)) {
        index.set('ObjectMethod:' + path.node.start, value);
      }
    },
  });
  return index;
}

function analyzeFunction(
  fn: DiscoveredFunction,
  ast: File,
  source: string,
  callCounts: Map<string, number>,
  fnIndex: Map<string, t.Function>,
  tableReads: Map<t.Node, TableRead>,
  rotatedReaders: Set<t.Function>,
): CandidateDecoder | null {
  if (!fn.name) return null;

  // 找到该函数的 AST 节点
  const funcNode = fnIndex.get(fn.kind + ':' + fn.location.start) ?? findFunctionNodeByName(ast, fn.name);
  if (!funcNode) return null;

  const body = getFunctionBody(funcNode);
  if (!body) return null;

  // 2026-12-06 同花顺 chameleon：没有形参、经 arguments[…] 读实参（function Kn(){var r=arguments[t[31]];…}）
  const viaArguments = fn.paramCount === 0 && readsOwnArguments(funcNode);
  // 2026-12-07 用户（指令 C 修 1）：不是解码函数形状的不进候选（没有带值的 return、没有实参可解、工厂、转发 trampoline）
  if (notDecoderShape(funcNode, fn.paramCount, viaArguments)) return null;

  const evidence: string[] = [];
  const deps: DependencyInfo[] = [];

  // ── 特征检测 ────────────────────────────────
  const hasIndexOffset = detectIndexOffset(body, fn.paramNames);
  const { hasAccess, arrayName } = detectStringArrayAccess(funcNode, fn.paramNames);
  const hasBase64 = detectBase64(body, tableReads);
  const hasRC4 = detectRC4(funcNode);
  const externalRotation = rotatedReaders.has(funcNode);
  const hasRotation = externalRotation || detectRotation(body);
  const hasReverse = detectReverseJoin(body);
  // 自己有带值的 return（notDecoderShape 已经查过；嵌套函数里的不算）
  const hasReturn = true;
  const hasMultipleReturn = detectMultipleReturn(body);
  const callCount = callCounts.get(fn.name) ?? 0;

  // ── 积分 & 证据 ────────────────────────────────
  let score = 0;

  if (fn.paramCount >= 1 && fn.paramCount <= 3) {
    score += 1;
    evidence.push(`参数数量 ${fn.paramCount} 个（典型值 1-3）`);
  } else if (viaArguments) {
    score += 1;
    evidence.push('没有形参，经 arguments[…] 读取实参');
  }
  if (hasAccess) {
    score += 3;
    evidence.push(`函数体内存在字符串数组访问 [${arrayName ?? '?'}]`);
    if (arrayName) {
      deps.push({ name: arrayName, kind: 'string-array', description: `通过参数索引访问字符串数组 ${arrayName}` });
    }
  }
  if (hasIndexOffset) {
    score += 2;
    evidence.push('参数存在索引偏移计算（param = param - offset 或 param -= offset）');
    deps.push({ name: 'indexOffset', kind: 'index-offset', description: '索引偏移运算' });
  }
  if (hasReturn) {
    score += 1;
    evidence.push('存在 return 语句返回推断值');
  }
  if (hasBase64) {
    score += 1;
    evidence.push('存在 Base64 解码调用（atob / String.fromCharCode 模式）');
    deps.push({ name: 'atob', kind: 'global-object', description: 'Base64 解码' });
  }
  if (hasRC4) {
    score += 1;
    evidence.push('存在 RC4 特征（256 项置换表、charCodeAt 和异或）');
  }
  if (hasReverse) {
    score += 1;
    evidence.push('把字符串拆开、倒序再拼回（split → reverse → join）');
  }
  if (hasRotation) {
    score += 1;
    evidence.push(externalRotation ? EXTERNAL_ROTATION : '内部含有旋转逻辑（push/shift 循环）');
  }
  if (callCount >= 10) {
    score += 3;
    evidence.push(`被调用 ${callCount} 次（高频调用）`);
  } else if (callCount >= 3) {
    score += 1;
    evidence.push(`被调用 ${callCount} 次`);
  }

  // ── 置信度 ────────────────────────────────
  let confidence: DecoderConfidence;
  if (score >= 6) confidence = 'high';
  else if (score >= 3) confidence = 'medium';
  else return null; // 分数太低，不认为是候选
  // 2026-12-07 用户（指令 C 修 1）：自己有取指分发循环的是解释器，调用处的值是它跑的那段字节码算出来的，不是查表解码（瑞数 RS6 的 _$lG、_$_Y）。
  // 要遍历循环体，只对评上分的查
  if (hasOwnDispatchLoop(funcNode)) return null;

  // 补充：分析闭包变量（只对通过评分的候选做，需要完整遍历 AST）
  const closureVars = detectClosureVariables(funcNode, ast, fn.paramNames);
  for (const v of closureVars) {
    if (v === arrayName) continue; // 已经记录为 string-array
    deps.push({ name: v, kind: 'closure-variable', description: `引用了外部作用域变量 ${v}` });
  }

  return {
    ...fn,
    confidence,
    evidence,
    hasIndexOffset,
    hasStringArrayAccess: hasAccess,
    stringArrayName: arrayName,
    hasBase64,
    hasRC4,
    hasRotation,
    hasMultipleReturn,
    dependencies: deps,
    callCount,
    callSites: [],
  };
}

// ─────────────────────────────────────────────────────────────
// 调用位置收集
// ─────────────────────────────────────────────────────────────

/**
 * 2026-11-30 nhsa 实测（3.4 MB、303 个候选）：原来每个候选各遍历一次整棵 AST 找调用、再遍历一次找函数自己的路径，
 * 发现用了 180 秒。改为每份 AST 各遍历一次建索引：调用按「被调用的名字」（标识符名或非计算成员的属性名）分组，保持遍历顺序；
 * 函数节点 → 路径。结果与逐个遍历相同（索引来自同一次遍历的同一批路径）。
 */
const callPathIndexes = new WeakMap<File, Map<string, NodePath<t.CallExpression>[]>>();
function callPathsNamed(ast: File, name: string): NodePath<t.CallExpression>[] {
  let idx = callPathIndexes.get(ast);
  if (!idx) {
    const built = new Map<string, NodePath<t.CallExpression>[]>();
    traverse(ast, {
      CallExpression(path) {
        const callee = path.node.callee;
        const k = t.isIdentifier(callee) ? callee.name
          : t.isMemberExpression(callee) && t.isIdentifier(callee.property) && !callee.computed ? callee.property.name
          : null;
        if (k === null) return;
        const list = built.get(k);
        if (list) list.push(path); else built.set(k, [path]);
      },
    });
    callPathIndexes.set(ast, built);
    idx = built;
  }
  return idx.get(name) ?? [];
}

const functionPathIndexes = new WeakMap<File, Map<t.Node, NodePath<t.Function>>>();
function functionPathOf(ast: File, node: t.Node): NodePath<t.Function> | undefined {
  let idx = functionPathIndexes.get(ast);
  if (!idx) {
    const built = new Map<t.Node, NodePath<t.Function>>();
    traverse(ast, {
      Function(path: any) { if (!built.has(path.node)) built.set(path.node, path); },
    });
    functionPathIndexes.set(ast, built);
    idx = built;
  }
  return idx.get(node);
}

function collectCallSites(
  ast: File,
  funcName: string,
  source: string,
  scriptId?: string,
  scriptUrl?: string,
): CallSiteInfo[] {
  const sites: CallSiteInfo[] = [];

  for (const path of callPathsNamed(ast, funcName)) {
    (function (path: NodePath<t.CallExpression>) {
      const callee = path.node.callee;
      let name: string | null = null;

      if (t.isIdentifier(callee)) {
        name = callee.name;
      } else if (
        t.isMemberExpression(callee) &&
        t.isIdentifier(callee.property) &&
        !callee.computed
      ) {
        // e.g. obj.method() — 只取属性名
        name = callee.property.name;
      }

      if (name !== funcName) return;

      // 尝试通过 scope 验证绑定
      if (t.isIdentifier(callee)) {
        const binding = path.scope.getBinding(funcName);
        // binding 为 null 表示全局或找不到，仍然记录（保守策略）
        if (binding && !isFunctionBinding(binding)) return;
      }

      const args: ArgumentInfo[] = path.node.arguments.map(arg => {
        if (t.isStringLiteral(arg)) {
          return { nodeType: 'StringLiteral', value: arg.value, isLiteral: true };
        }
        if (t.isNumericLiteral(arg)) {
          return { nodeType: 'NumericLiteral', value: arg.value, isLiteral: true };
        }
        if (t.isBooleanLiteral(arg)) {
          return { nodeType: 'BooleanLiteral', value: arg.value, isLiteral: true };
        }
        if (
          t.isUnaryExpression(arg, { operator: '-' }) &&
          t.isNumericLiteral(arg.argument)
        ) {
          return { nodeType: 'NegativeNumeric', value: -arg.argument.value, isLiteral: true };
        }
        return { nodeType: arg.type, isLiteral: false };
      });

      const parentPath = path.parentPath;
      const parentNodeType = parentPath?.node.type ?? 'Unknown';
      const callText = safeSlice(source, path.node.start!, path.node.end!);

      sites.push({
        scriptId,
        scriptUrl,
        location: nodeToLoc(path.node),
        callText,
        args,
        parentNodeType,
      });
    })(path);
  }

  return sites;
}

// ─────────────────────────────────────────────────────────────
// 辅助检测函数
// ─────────────────────────────────────────────────────────────

/** 检测索引偏移：param = param - n  /  param -= n  /  var x = param - n */
function detectIndexOffset(body: t.Statement[], paramNames: string[]): boolean {
  let found = false;
  const visitor = {
    AssignmentExpression(path: any) {
      const node = path.node as t.AssignmentExpression;
      // param -= offset
      if (
        (node.operator === '-=' || node.operator === '+=') &&
        isNumericConst(node.right) &&
        t.isIdentifier(node.left) &&
        paramNames.includes(node.left.name)
      ) {
        found = true;
        return;
      }
      // param = param - offset
      if (
        node.operator === '=' &&
        t.isIdentifier(node.left) &&
        paramNames.includes(node.left.name) &&
        t.isBinaryExpression(node.right) &&
        (node.right.operator === '-' || node.right.operator === '+') &&
        t.isIdentifier(node.right.left) &&
        isNumericConst(node.right.right) &&
        paramNames.includes(node.right.left.name)
      ) {
        found = true;
      }
    },
    // var idx = param - offset
    VariableDeclarator(path: any) {
      const node = path.node as t.VariableDeclarator;
      if (
        node.init &&
        t.isBinaryExpression(node.init) &&
        (node.init.operator === '-' || node.init.operator === '+') &&
        t.isIdentifier(node.init.left) &&
        isNumericConst(node.init.right) &&
        paramNames.includes(node.init.left.name)
      ) {
        found = true;
      }
    },
  };
  traverseBody(body, visitor);
  return found;
}

/** 检测字符串数组访问：identifier[expression-using-param] */
/**
 * 用形参作下标读数组：arr[param]、arr[param - offset]、arr[helper(param)]。
 * 2026-12-07 用户（指令 C 修 1）：只算函数自己读（嵌套函数的同名形参不算），写（arr[i] = x、arr[i]++、delete arr[i]）不算——
 * 瑞数 RS6 的 _$_Y 里是 _$lQ[_$_G] = _$_S，原来被记成「字符串数组访问」
 */
function detectStringArrayAccess(fn: t.Function, paramNames: string[]): { hasAccess: boolean; arrayName: string | null } {
  let hasAccess = false;
  let arrayName: string | null = null;
  const writes = new Set<t.Node>();
  // walkOwn 先父后子：赋值、自增、delete 的目标先记下，轮到它自己时跳过
  walkOwn(fn, (n) => {
    if (t.isAssignmentExpression(n)) writes.add(n.left);
    else if (t.isUpdateExpression(n) || t.isUnaryExpression(n, { operator: 'delete' })) writes.add(n.argument);
    if (!t.isMemberExpression(n) || !n.computed || !t.isIdentifier(n.object) || writes.has(n)) return;
    if (!isIndexExpression(n.property, paramNames)) return;
    hasAccess = true;
    if (!arrayName) arrayName = n.object.name;
  });
  return { hasAccess, arrayName };
}

/** 检测 Base64：atob / String.fromCharCode + charCodeAt。tableReads：只读数组表的读取（n[27] 读出的是 String 时，n[27].fromCharCode 也算） */
function detectBase64(body: t.Statement[], tableReads: Map<t.Node, TableRead> = new Map()): boolean {
  let found = false;
  const visitor = {
    CallExpression(path: any) {
      const node = path.node as t.CallExpression;
      if (t.isIdentifier(node.callee) && (node.callee.name === 'atob' || node.callee.name === 'btoa')) {
        found = true;
        return;
      }
      // String.fromCharCode 或 String['fromCharCode']（2026-12-02 政采云湖南站：成员名写成字符串）
      const read = t.isMemberExpression(node.callee) ? tableReads.get(node.callee.object) : undefined;
      const isString = t.isMemberExpression(node.callee) &&
        (t.isIdentifier(node.callee.object, { name: 'String' }) || (read?.element.kind === 'global' && read.element.name === 'String'));
      if (
        t.isMemberExpression(node.callee) &&
        isString &&
        ((!node.callee.computed && t.isIdentifier(node.callee.property, { name: 'fromCharCode' })) ||
          (node.callee.computed && t.isStringLiteral(node.callee.property, { value: 'fromCharCode' })))
      ) {
        found = true;
      }
    },
  };
  traverseBody(body, visitor);
  return found;
}

/** RC4 往往写在内层辅助函数里。各项证据必须在同一个函数里凑齐，不能把普通字符异或算作 RC4。 */
function detectRC4(fn: t.Function): boolean {
  let found = false;
  t.traverseFast(fn, (part) => {
    if (found || !t.isFunction(part)) return;
    let loop = false, permutation = false, byteIndex = false, charCode = false, xor = false;
    walkOwn(part, (n) => {
      if (t.isLoop(n)) loop = true;
      else if (t.isCallExpression(n) && methodTarget(n, 'charCodeAt')) charCode = true;
      else if (t.isBinaryExpression(n)) {
        if (n.operator === '^') xor = true;
        if ((n.operator === '%' && numericValue(n.right) === 256) ||
            (n.operator === '&' && numericValue(n.right) === 255)) byteIndex = true;
      } else if (t.isAssignmentExpression(n)) {
        if (n.operator === '^=') xor = true;
        // KSA 初始化 S[i] = i，或交换中的 S[i] = S[j]。
        const { left, right } = n;
        if (n.operator === '=' && t.isMemberExpression(left) && left.computed &&
            ((t.isIdentifier(right) && t.isIdentifier(left.property, { name: right.name })) ||
             (t.isMemberExpression(right) && right.computed && t.isNodesEquivalent(left.object, right.object)))) permutation = true;
      }
    });
    found = loop && permutation && byteIndex && charCode && xor;
  });
  return found;
}

/** 检测 x.split(…).reverse().join(…)：把字符串拆开、倒序再拼回（2026-12-06 同花顺 chameleon 的 Vn） */
function detectReverseJoin(body: t.Statement[]): boolean {
  let found = false;
  const method = (n: t.Node, name: string): t.Expression | null => {
    if (!t.isCallExpression(n) || !t.isMemberExpression(n.callee)) return null;
    const prop = n.callee.property;
    const ok = n.callee.computed ? t.isStringLiteral(prop, { value: name }) : t.isIdentifier(prop, { name });
    return ok ? n.callee.object : null;
  };
  traverseBody(body, {
    CallExpression(path: any) {
      const rev = method(path.node, 'join');
      const split = rev && method(rev, 'reverse');
      if (split && method(split, 'split')) found = true;
    },
  });
  return found;
}

/** 函数自己读 arguments（不算嵌套的普通函数里的、属性名） */
function readsOwnArguments(fn: t.Function): boolean {
  let found = false;
  const walk = (n: t.Node): void => {
    if (found) return;
    if (t.isIdentifier(n, { name: 'arguments' })) { found = true; return; }
    if (t.isFunction(n) && !t.isArrowFunctionExpression(n)) return;
    const skip = ((t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) && !n.computed) ? 'property'
      : ((t.isObjectProperty(n) || t.isObjectMethod(n)) && !n.computed) ? 'key' : null;
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
      if (key === skip) continue;
      const v = (n as any)[key];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c); }
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(fn.body);
  return found;
}

/** 脚本里能证明只读的数组表的读取（array-tables.ts）；证明出错就当没有 */
function programTableReads(ast: File): Map<t.Node, TableRead> {
  let out: Map<t.Node, TableRead> = new Map();
  try {
    traverse(ast, { Program(p) { out = arrayTableReads(p); p.stop(); } });
  } catch {
    out = new Map();
  }
  return out;
}

/** x.name(…) 的 x（成员名写成字符串也算）；不是这个调用时返回 null */
function methodTarget(n: t.Node | null | undefined, name: string): t.Expression | null {
  if (!t.isCallExpression(n) || !t.isMemberExpression(n.callee)) return null;
  const prop = n.callee.property;
  const ok = n.callee.computed ? t.isStringLiteral(prop, { value: name }) : t.isIdentifier(prop, { name });
  return ok ? n.callee.object : null;
}

/**
 * 检测旋转：X.push(X.shift()) 或 X.unshift(X.pop())——同一个数组，一头取出放到另一头。
 * 2026-12-07 用户（指令 C 修 1）：原来任何 push / shift 都算，瑞数 RS6 的代码生成函数到处 push 字符串，全被记成「旋转逻辑」
 */
function detectRotation(body: t.Statement[]): boolean {
  let found = false;
  traverseBody(body, {
    CallExpression(path: any) {
      if (rotationTarget(path.node)) found = true;
    },
  });
  return found;
}

/** 函数自己的节点，先父后子；不进嵌套的函数（箭头函数也是另一个函数） */
function walkOwn(fn: t.Function, visit: (n: t.Node) => void): void {
  const walk = (n: t.Node): void => {
    visit(n);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
      const v = (n as any)[key];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string' && !t.isFunction(c)) walk(c); }
      else if (v && typeof v.type === 'string' && !t.isFunction(v)) walk(v);
    }
  };
  walk(fn.body);
}

/** 函数自己的 return（不算嵌套函数里的），以及自己声明的函数名（function f(){}、var f = function(){}）、自己赋值过的名字 */
function ownShape(fn: t.Function): { returns: t.ReturnStatement[]; localFns: Set<string>; assigned: Set<string> } {
  const returns: t.ReturnStatement[] = [];
  const localFns = new Set<string>();
  const assigned = new Set<string>();
  const block = t.isBlockStatement(fn.body) ? fn.body : null;
  // 嵌套的函数声明不进 walkOwn：在这里先记名字（只看函数体里的语句和块，不进嵌套函数）
  const declsIn = (stmts: t.Statement[]): void => {
    for (const s of stmts) {
      if (t.isFunctionDeclaration(s) && s.id) localFns.add(s.id.name);
      else if (t.isBlockStatement(s)) declsIn(s.body);
    }
  };
  if (block) declsIn(block.body);
  walkOwn(fn, (n) => {
    if (t.isReturnStatement(n)) returns.push(n);
    else if (t.isVariableDeclarator(n) && t.isIdentifier(n.id) && (t.isFunctionExpression(n.init) || t.isArrowFunctionExpression(n.init))) localFns.add(n.id.name);
    else if (t.isAssignmentExpression(n) && t.isIdentifier(n.left)) assigned.add(n.left.name);
  });
  return { returns, localFns, assigned };
}

/** 转发 trampoline（指令 C 修 1 原文）：只有 var x = [N…]、Array.prototype.push.apply(x, arguments)、return F.apply(this, x)；或只有 return F.apply(this, arguments) */
function isForwardingTrampoline(fn: t.Function): boolean {
  if (!t.isBlockStatement(fn.body)) return false;
  const st = fn.body.body;
  const applyThis = (e: t.Node | null | undefined, arg: (a: t.Node) => boolean): boolean => {
    const target = methodTarget(e, 'apply');
    const c = e as t.CallExpression;
    return !!target && c.arguments.length === 2 && t.isThisExpression(c.arguments[0]) && arg(c.arguments[1]);
  };
  const isArguments = (a: t.Node): boolean => t.isIdentifier(a, { name: 'arguments' });
  if (st.length === 1 && t.isReturnStatement(st[0])) return applyThis(st[0].argument, isArguments);
  const arrays = new Set<string>();
  let pushed = false;
  for (let i = 0; i < st.length; i++) {
    const s = st[i];
    if (t.isVariableDeclaration(s) && s.declarations.every((d) => t.isIdentifier(d.id) && t.isArrayExpression(d.init) && d.init.elements.every((e) => t.isNumericLiteral(e)))) {
      for (const d of s.declarations) arrays.add((d.id as t.Identifier).name);
      continue;
    }
    if (t.isExpressionStatement(s)) {
      // Array.prototype.push.apply(x, arguments)
      const e = s.expression;
      const push = methodTarget(e, 'apply');
      const isProtoPush = t.isMemberExpression(push) && !push.computed && t.isIdentifier(push.property, { name: 'push' })
        && t.isMemberExpression(push.object) && !push.object.computed && t.isIdentifier(push.object.object, { name: 'Array' }) && t.isIdentifier(push.object.property, { name: 'prototype' });
      const args = (e as t.CallExpression).arguments ?? [];
      if (!isProtoPush || args.length !== 2 || !t.isIdentifier(args[0]) || !arrays.has(args[0].name) || !isArguments(args[1])) return false;
      pushed = true;
      continue;
    }
    return i === st.length - 1 && pushed && t.isReturnStatement(s) && applyThis(s.argument, (a) => t.isIdentifier(a) && arrays.has(a.name));
  }
  return false;
}

/**
 * 解释器的取指分发循环：函数自己有一个循环，循环里取一条指令 v = A[p++]（或 A[++p]、A.charCodeAt(p++)），
 * 再拿 v 和数字字面量比较（if 树、switch 的 case）至少 16 次。控制流平坦化的 switch 用字符串标签，不算
 */
function hasOwnDispatchLoop(fn: t.Function): boolean {
  const isFetch = (e: t.Node | null | undefined): boolean => {
    if (t.isMemberExpression(e) && e.computed && t.isUpdateExpression(e.property, { operator: '++' })) return true;
    const s = methodTarget(e, 'charCodeAt');
    return !!s && t.isUpdateExpression((e as t.CallExpression).arguments[0], { operator: '++' });
  };
  const CMP = new Set(['===', '==', '!==', '!=', '<', '<=', '>', '>=']);
  const inLoop = (body: t.Node, visit: (n: t.Node) => void): void => {
    const walk = (n: t.Node): void => {
      visit(n);
      for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
        const v = (n as any)[key];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string' && !t.isFunction(c)) walk(c); }
        else if (v && typeof v.type === 'string' && !t.isFunction(v)) walk(v);
      }
    };
    walk(body);
  };
  let found = false;
  walkOwn(fn, (n) => {
    if (found || !(t.isWhileStatement(n) || t.isDoWhileStatement(n) || t.isForStatement(n))) return;
    const fetched = new Set<string>();
    let cmp = 0;
    inLoop(n.body, (x) => {
      if (t.isAssignmentExpression(x, { operator: '=' }) && t.isIdentifier(x.left) && isFetch(x.right)) fetched.add(x.left.name);
      else if (t.isVariableDeclarator(x) && t.isIdentifier(x.id) && isFetch(x.init)) fetched.add(x.id.name);
      else if (t.isSwitchStatement(x) && isFetch(x.discriminant)) cmp += x.cases.filter((c) => t.isNumericLiteral(c.test)).length;
    });
    if (!fetched.size && cmp < 16) return;
    inLoop(n.body, (x) => {
      if (t.isBinaryExpression(x) && CMP.has(x.operator)
        && ((t.isIdentifier(x.left) && fetched.has(x.left.name) && t.isNumericLiteral(x.right)) || (t.isIdentifier(x.right) && fetched.has(x.right.name) && t.isNumericLiteral(x.left)))) cmp++;
      else if (t.isSwitchStatement(x) && t.isIdentifier(x.discriminant) && fetched.has(x.discriminant.name)) cmp += x.cases.filter((c) => t.isNumericLiteral(c.test)).length;
    });
    if (cmp >= 16) found = true;
  });
  return found;
}

/**
 * 2026-12-07 用户（指令 C 修 1）：瑞数 RS6 的 13 轮每轮 8–9 个假候选，逐个看过——随机数发生器的工厂、洗牌、解释器本体、
 * 读下一个字符码、代码生成函数；证据多半来自嵌套函数里的 return、任意的 push、对数组的写。
 * 解码函数的调用处拿到的是解出来的值，所以它自己要返回一个值、要有实参可解。下面几种不是解码函数（返回原因，是解码函数的形状返回 null）：
 *  - 自己（不算嵌套函数）没有带值的 return：调用处拿到的是 undefined；
 *  - 没有形参、也不读 arguments：调用处没有实参可解（没有形参、经 arguments[…] 读实参的照常算）；
 *  - 带值的 return 全都返回函数（函数表达式、本函数里声明而且没再赋值的函数）：造函数的工厂；
 *  - 转发 trampoline（指令原文的形状）。
 * 取指分发循环（解释器）要遍历循环体，放在评分之后再查：notInterpreter
 */
function notDecoderShape(fn: t.Function, paramCount: number, readsArguments: boolean): string | null {
  const { returns, localFns, assigned } = ownShape(fn);
  const valued = returns.filter((r) => r.argument);
  if (!valued.length) return '自己没有带值的 return';
  if (paramCount === 0 && !readsArguments) return '没有形参，也不读 arguments';
  const isFn = (e: t.Node): boolean => t.isFunctionExpression(e) || t.isArrowFunctionExpression(e) || (t.isIdentifier(e) && localFns.has(e.name) && !assigned.has(e.name));
  if (valued.every((r) => isFn(r.argument!))) return '返回的全是函数（工厂）';
  if (isForwardingTrampoline(fn)) return '转发 trampoline';
  return null;
}

/** 检测是否存在多个 return 分支 */
function detectMultipleReturn(body: t.Statement[]): boolean {
  let count = 0;
  traverseBody(body, { ReturnStatement() { count++; } });
  return count > 1;
}

/** 检测闭包变量（函数体内引用了外部作用域的变量） */
function detectClosureVariables(funcNode: t.Node, ast: File, paramNames: string[]): string[] {
  const vars = new Set<string>();

  // 找到该函数的 path 来使用 scope（按索引直接取，不再为每个候选遍历整棵 AST）
  const found = functionPathOf(ast, funcNode);
  if (found) {
    (function (path: any) {
      const ownBindings = new Set<string>([...paramNames]);
      // 收集函数内部声明的变量
      for (const [name] of Object.entries(path.scope.bindings || {})) {
        ownBindings.add(name);
      }

      // 遍历函数体内所有 Identifier 使用
      path.traverse({
        Identifier(innerPath: any) {
          const name: string = innerPath.node.name;
          if (ownBindings.has(name)) return;
          // 不是全局内置
          if (GLOBAL_BUILTINS.has(name)) return;
          // 检查是否是外部绑定
          const binding = path.scope.getBinding(name);
          if (!binding) {
            // 找不到绑定 → 可能是闭包变量或全局
            // 只记录非常见全局
            if (!KNOWN_GLOBALS.has(name)) vars.add(name);
          } else if (binding.scope !== path.scope) {
            // 绑定在外部作用域
            vars.add(name);
          }
        },
      });

    })(found);
  }

  return [...vars];
}

// ─────────────────────────────────────────────────────────────
// 调用统计
// ─────────────────────────────────────────────────────────────

/** 一次遍历统计调用次数并定位外部旋转的字符串表。 */
function collectCallFeatures(ast: File) {
  const counts = new Map<string, number>();
  const tables = new Set<Binding>();
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      if (t.isIdentifier(callee)) counts.set(callee.name, (counts.get(callee.name) ?? 0) + 1);
      else if (t.isFunctionExpression(callee) || t.isArrowFunctionExpression(callee)) {
        const table = rotatedTable(path);
        if (table) tables.add(table);
      }
    },
  });

  // 从表沿引用走到 const m = R(); m[i]。只跟随不变的表别名，调用解码器的业务函数不继承标记。
  const rotatedReaders = new Set<t.Function>();
  for (const table of tables) {
    for (const ref of table.referencePaths) {
      let value = ref;
      if (table.path.isFunctionDeclaration()) {
        const call = ref.parentPath;
        if (!call?.isCallExpression() || call.node.callee !== ref.node || call.node.arguments.length) continue;
        value = call;
      }
      const use = value.parentPath;
      if (use?.isVariableDeclarator() && use.node.init === value.node && t.isIdentifier(use.node.id)) {
        const alias = use.scope.getBinding(use.node.id.name);
        if (alias?.constant && alias.path.node === use.node) tables.add(alias);
      } else if (use?.isMemberExpression() && use.node.object === value.node && use.node.computed && use.isReferenced()) {
        const reader = use.getFunctionParent();
        if (reader) rotatedReaders.add(reader.node);
      }
    }
  }
  return { counts, rotatedReaders };
}

// ─────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────

function nodeToLoc(node: t.Node): SourceLoc {
  const loc = node.loc;
  return {
    startLine: loc?.start.line ?? 0,
    startColumn: loc?.start.column ?? 0,
    endLine: loc?.end.line ?? 0,
    endColumn: loc?.end.column ?? 0,
    start: node.start ?? 0,
    end: node.end ?? 0,
  };
}

function safeSlice(source: string, start: number, end: number): string {
  if (start < 0 || end > source.length || start >= end) return '';
  const s = source.slice(start, end);
  return s.length > 200 ? s.slice(0, 197) + '...' : s;
}

/** 数值常量（含负号）：索引偏移必须是常量；`param + 变量` 是普通运算，不是偏移 */
function isNumericConst(node: t.Node): boolean {
  return numericValue(node) !== null;
}

function numericValue(node: t.Node): number | null {
  if (t.isNumericLiteral(node)) return node.value;
  if (t.isParenthesizedExpression(node)) return numericValue(node.expression);
  if (t.isUnaryExpression(node) && (node.operator === '-' || node.operator === '+')) {
    const v = numericValue(node.argument);
    return v === null ? null : node.operator === '-' ? -v : v;
  }
  // 2026-12-02 政采云湖南站：obfuscator.io 的 numbersToExpressions 把常量写成 -0x1fcc+0x72f+0x1*0x19ba，仍是常量
  if (t.isBinaryExpression(node) && (node.operator === '+' || node.operator === '-' || node.operator === '*')) {
    const a = numericValue(node.left);
    if (a === null) return null;
    const b = numericValue(node.right);
    if (b === null) return null;
    return node.operator === '+' ? a + b : node.operator === '-' ? a - b : a * b;
  }
  return null;
}

/**
 * 字符串数组的下标：只能是「参数」与「常量」的加减（或以参数为实参的调用）。
 * 含位运算、取模、成员访问、非参数变量的下标属于哈希/查表等数值计算，不是字符串解码。
 */
function isIndexExpression(node: t.Node, paramNames: string[]): boolean {
  if (!expressionUsesParams(node, paramNames)) return false;
  return isArithmeticIndex(node, paramNames);
}

function isArithmeticIndex(node: t.Node, paramNames: string[]): boolean {
  if (t.isIdentifier(node)) return paramNames.includes(node.name);
  if (isNumericConst(node)) return true;
  if (t.isBinaryExpression(node)) {
    return (
      (node.operator === '+' || node.operator === '-') &&
      isArithmeticIndex(node.left, paramNames) &&
      isArithmeticIndex(node.right, paramNames)
    );
  }
  if (t.isCallExpression(node)) return true; // arr[helper(i)]：实参是否用到参数已由 expressionUsesParams 检查
  return false;
}

/** 检查表达式是否引用了任意一个参数名 */
function expressionUsesParams(node: t.Node, paramNames: string[]): boolean {
  if (paramNames.length === 0) return false;
  if (t.isIdentifier(node)) return paramNames.includes(node.name);
  if (t.isBinaryExpression(node)) {
    return expressionUsesParams(node.left, paramNames) || expressionUsesParams(node.right, paramNames);
  }
  if (t.isCallExpression(node)) {
    return node.arguments.some(a => expressionUsesParams(a as t.Node, paramNames));
  }
  return false;
}

/** 找到指定名称函数的节点（只找一个） */
function findFunctionNodeByName(ast: File, name: string): t.Function | null {
  let found: t.Function | null = null;
  traverse(ast, {
    FunctionDeclaration(path) {
      if (path.node.id?.name === name && !found) { found = path.node; path.skip(); }
    },
    VariableDeclarator(path) {
      if (
        t.isIdentifier(path.node.id, { name }) &&
        (t.isFunctionExpression(path.node.init) || t.isArrowFunctionExpression(path.node.init)) &&
        !found
      ) {
        found = path.node.init as t.Function;
        path.skip();
      }
    },
    AssignmentExpression(path) {
      const node = path.node;
      if (
        (t.isIdentifier(node.left, { name }) ||
          (t.isMemberExpression(node.left) && t.isIdentifier(node.left.property, { name }))) &&
        (t.isFunctionExpression(node.right) || t.isArrowFunctionExpression(node.right)) &&
        !found
      ) {
        found = node.right as t.Function;
        path.skip();
      }
    },
  });
  return found;
}

/** 获取函数体语句列表 */
function getFunctionBody(funcNode: t.Function): t.Statement[] | null {
  if (!t.isBlockStatement(funcNode.body)) return null;
  return funcNode.body.body;
}

/** 判断 binding 是否指向函数定义 */
function isFunctionBinding(binding: any): boolean {
  if (!binding) return false;
  if (binding.kind === 'hoisted') return true; // FunctionDeclaration
  if (binding.kind === 'const' || binding.kind === 'var' || binding.kind === 'let') {
    const init = binding.path?.node?.init;
    if (init && (t.isFunctionExpression(init) || t.isArrowFunctionExpression(init))) return true;
  }
  return false;
}

/** 对函数体语句列表做简单的 visitor 遍历（不需要完整的 scope 信息） */
function traverseBody(stmts: t.Statement[], visitor: Record<string, (path: any) => void>): void {
  for (const stmt of stmts) {
    t.traverseFast(stmt, (node) => {
      const fn = visitor[node.type];
      if (fn) fn({ node });
    });
  }
}

// 常见全局内置，不当作闭包变量
const GLOBAL_BUILTINS = new Set([
  'undefined', 'null', 'true', 'false', 'NaN', 'Infinity',
  'atob', 'btoa', 'escape', 'unescape', 'encodeURIComponent', 'decodeURIComponent',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'String', 'Number', 'Boolean', 'Array', 'Object', 'Function',
  'Math', 'Date', 'RegExp', 'JSON', 'Error', 'TypeError', 'RangeError',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Symbol',
  'Uint8Array', 'ArrayBuffer', 'TextEncoder', 'TextDecoder',
  'console', 'window', 'global', 'globalThis', 'self',
]);

const KNOWN_GLOBALS = new Set([
  ...GLOBAL_BUILTINS,
  'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
  'XMLHttpRequest', 'fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'crypto',
  'module', 'exports', 'require', '__dirname', '__filename',
]);
